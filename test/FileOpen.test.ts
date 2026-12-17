import assert from 'node:assert';
import {
  loadCsv,
  loadCsvViewOnly,
  loadRemoteCsv,
  indexLocalCsv,
  fetchIndexedBlock,
  abortCsvRead,
  createWriteWorkerHandler,
} from '../app/js/csvWorker.js';
import { CsvParser, TextCodec } from '../app/core/Csv.ts';
import { classifyCell } from '../app/core/catalog.ts';
import { getSheet, setSheet, setCsvHandle, isPreserveQuotedEmpty, getSourceDelimiter } from '../app/js/state.js';
import { Dataframe, QUOTED_EMPTY_CELL, PREVIEW_GAP_CELL } from '../app/core/Dataframe.ts';

if (typeof globalThis.HTMLElement === 'undefined') {
  (globalThis as any).HTMLElement = class {
    style = { setProperty: () => {} };
    classList = { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false };
    children: any[] = [];
    parentNode: any = null;
    appendChild(child: any) {
      if (child && typeof child === 'object') child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes: any[]) {
      for (const n of nodes) this.appendChild(n);
    }
    contains(child: any) {
      return this.children.includes(child);
    }
    setAttribute() {}
    getAttribute() { return null; }
    hasAttribute() { return false; }
    removeAttribute() {}
    toggleAttribute(_name: string, force?: boolean) { return Boolean(force); }
    addEventListener() {}
    removeEventListener() {}
    remove() {
      this.parentNode = null;
    }
    focus() {}
  };
}
if (typeof globalThis.customElements === 'undefined') {
  (globalThis as any).customElements = {
    get: () => undefined,
    define: () => {}
  };
}
if (typeof globalThis.document === 'undefined') {
  (globalThis as any).document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => new (globalThis as any).HTMLElement(),
    documentElement: { setAttribute: () => {} },
    body: new (globalThis as any).HTMLElement()
  };
}

const { CsvHandle } = await import('../app/js/CsvHandle.js');
const { Setting, settings } = await import('../app/js/state.js');

/**
 * Creates a File-like Blob with a `.name` property for headless Node testing.
 */
function createTestFile(content: string, name = 'test.csv'): File {
  const blob = new Blob([content], { type: 'text/csv' }) as any;
  blob.name = name;
  blob.lastModified = Date.now();
  return blob as File;
}

/**
 * Creates a mock FileSystemFileHandle wrapping mutable text content.
 */
function createMockFileHandle(initialContent: string, name = 'data.csv') {
  let currentContent = initialContent;
  let writtenContent: string | null = null;
  let getFileCalls = 0;

  const handle: any = {
    kind: 'file',
    name,
    async getFile() {
      getFileCalls++;
      return createTestFile(currentContent, name);
    },
    async createWritable() {
      let buffer = '';
      return {
        async write(data: string) {
          buffer += data;
        },
        async close() {
          writtenContent = buffer;
          currentContent = buffer;
        }
      };
    },
    setContent(nextContent: string) {
      currentContent = nextContent;
    },
    getWrittenContent() {
      return writtenContent;
    },
    getCallCount() {
      return getFileCalls;
    }
  };
  return handle;
}

/**
 * Creates an in-process worker adapter connected to `csvWorker.js` functions (`loadCsv` and `loadCsvViewOnly`).
 */
function createWorkerAdapter() {
  const listeners = new Set<Function>();
  const postedCommands: Array<{ cmd: string; data: any }> = [];

  const postToClient = (msg: any) => {
    for (const fn of listeners) {
      fn({ data: msg });
    }
  };

  const handleWrite = createWriteWorkerHandler(postToClient);

  const worker = {
    postedCommands,
    emitMessage(msg: any) {
      postToClient(msg);
    },
    addEventListener(type: string, fn: Function) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: Function) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(payload: { cmd: string; data: any }) {
      postedCommands.push(payload);
      const { cmd, data } = payload;
      if (cmd === 'read') {
        if (data.viewOnly) {
          loadCsvViewOnly(data, postToClient);
        } else {
          loadCsv(data, postToClient);
        }
      } else if (cmd === 'index_local') {
        indexLocalCsv(data, postToClient);
      } else if (cmd === 'fetch_block') {
        fetchIndexedBlock(data, postToClient);
      } else if (cmd === 'abort') {
        abortCsvRead();
      } else if (cmd === 'write_init' || cmd === 'write_chunk' || cmd === 'write_abort') {
        queueMicrotask(() => handleWrite(payload));
      }
    }
  };

  return worker;
}

/**
 * Creates a isolated mock browser environment (window, document, sheet container, worker) for testing CsvHandle.
 */
function createMockTestHarness(options: {
  opener?: any;
  withLaunchQueue?: boolean;
  workerWrites?: boolean;
} = {}) {
  Setting.init();
  Setting.resetDefault();

  const winListeners = new Map<string, Set<Function>>();
  let launchConsumer: ((params: any) => Promise<void> | void) | null = null;
  let lastCreatedInput: any = null;
  const footerCenter = { innerHTML: '' };

  const mockDocument: any = {
    title: 'csv',
    getElementById(id: string) {
      if (id === 'footer-center') return footerCenter;
      return null;
    },
    createElement(tag: string) {
      const el: any = {
        tagName: tag.toUpperCase(),
        type: '',
        accept: '',
        style: {},
        files: [],
        onchange: null,
        removed: false,
        clicked: false,
        click() {
          el.clicked = true;
        },
        remove() {
          el.removed = true;
        }
      };
      if (tag === 'input') {
        lastCreatedInput = el;
      }
      return el;
    },
    body: {
      children: [] as any[],
      appendChild(el: any) {
        this.children.push(el);
      }
    }
  };

  const mockWindow: any = {
    opener: options.opener || null,
    addEventListener(type: string, fn: Function) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Function) {
      winListeners.get(type)?.delete(fn);
    },
    async dispatchEvent(type: string, event: any = {}) {
      const fns = Array.from(winListeners.get(type) || []);
      for (const fn of fns) {
        await fn(event);
      }
    },
    postMessage(data: any, _targetOrigin?: string, source?: any) {
      return mockWindow.dispatchEvent('message', { data, source });
    }
  };

  if (options.withLaunchQueue !== false) {
    mockWindow.launchQueue = {
      setConsumer(fn: (params: any) => Promise<void> | void) {
        launchConsumer = fn;
      }
    };
  }

  // Initialize with default "Hello World" sheet just like initApp()
  const createMockSheet = (initialDf: Dataframe) => {
    const sheet: any = {
      df: initialDf,
      viewOnly: false,
      readOnly: false,
      isLoading: false,
      get hasHeader() {
        return Boolean(this.df?.hasHeader);
      },
      setHasHeader(val: boolean) {
        if (this.df) this.df.hasHeader = Boolean(val);
      },
      syncLock() {
        if (this.df) this.df.lock = Boolean(this.viewOnly || this.isLoading || this.readOnly);
      },
      loadDataframe(df: Dataframe, { viewOnly = false, readOnly = false, isLoading = false } = {}) {
        this.df = df;
        this.viewOnly = Boolean(viewOnly || df.lock);
        this.readOnly = !this.viewOnly && Boolean(readOnly);
        this.isLoading = Boolean(isLoading);
        this.syncLock();
        if (this.isLoading) this.df.isSaved = true;
        return this;
      },
      finishLoading({ trim = false } = {}) {
        this.isLoading = false;
        this.syncLock();
        let trimmed = false;
        if (trim && !this.viewOnly) {
          const wasLocked = this.df.lock;
          if (wasLocked) this.df.lock = false;
          this.df.trimAll();
          this.df.clearHistory();
          if (wasLocked) this.df.lock = true;
          trimmed = true;
        }
        this.df.isSaved = true;
        this.refreshScrollbars();
        this.refresh();
        return trimmed;
      },
      refreshCount: 0,
      refreshScrollbarsCount: 0,
      reloadCount: 0,
      refresh() {
        this.refreshCount++;
      },
      refreshScrollbars() {
        this.refreshScrollbarsCount++;
      },
      reload() {
        this.reloadCount++;
      }
    };
    setSheet(sheet);
    return sheet;
  };

  createMockSheet(new Dataframe([['Hello World']]));

  const worker = createWorkerAdapter();
  const csvHandle = new CsvHandle({
    window: mockWindow,
    document: mockDocument,
    worker,
    workerWrites: options.workerWrites,
  });
  setCsvHandle(csvHandle);

  return {
    csvHandle,
    mockWindow,
    mockDocument,
    worker,
    footerCenter,
    getLaunchConsumer: () => launchConsumer,
    getLastCreatedInput: () => lastCreatedInput
  };
}

/**
 * Waits until `csvHandle.isReadComplete` becomes true (or times out).
 */
async function waitForReadComplete(csvHandle: InstanceType<typeof CsvHandle>, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!csvHandle.isReadComplete) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for CsvHandle read completion');
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

export async function runFileOpenTests(): Promise<{ passed: number; failed: number }> {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${name}`);
      console.error(err);
    }
  }

  console.log('\n--- Running File Open Pathways & Boot Lifecycle Test Suite ---');

  // =========================================================================
  // WAY 1: OS File Association / PWA LaunchQueue (Double-clicking a CSV file)
  // =========================================================================
  await test('Way 1 (PWA LaunchQueue): Double-clicking a CSV file replaces "Hello World" sheet with parsed file', async () => {
    const { csvHandle, mockDocument, getLaunchConsumer, footerCenter } = createMockTestHarness();
    csvHandle.initListeners();

    assert.deepStrictEqual(getSheet().df.data, [['Hello World']]);
    const consumer = getLaunchConsumer();
    assert.strictEqual(typeof consumer, 'function', 'launchQueue consumer should be registered');

    const handle = createMockFileHandle('id,name,score\n1,Alice,95\n2,Bob,88\n', 'grades.csv');
    await consumer!({ files: [handle] });
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.handle, handle);
    assert.strictEqual(mockDocument.title, 'grades.csv');
    assert.strictEqual(footerCenter.innerHTML, '100%');
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'name', 'score'],
      ['1', 'Alice', '95'],
      ['2', 'Bob', '88']
    ]);
    assert.strictEqual(getSheet().df.isSaved, true);
    assert.strictEqual(getSheet().df.lock, false);
  });

  await test('Way 1 Edge Cases: Empty launchQueue params, 0-byte file, and concurrent duplicate launch protection', async () => {
    const { csvHandle, mockDocument, getLaunchConsumer } = createMockTestHarness();
    csvHandle.initListeners();
    const consumer = getLaunchConsumer()!;

    // 1. Null / empty files array should not overwrite "Hello World"
    await consumer(null);
    await consumer({ files: [] });
    assert.deepStrictEqual(getSheet().df.data, [['Hello World']]);

    // 2. Concurrent duplicate launchFile with same handle only calls getFile() once
    const slowHandle = createMockFileHandle('a,b\n1,2', 'once.csv');
    const [p1, p2] = [csvHandle.launchFile(slowHandle), csvHandle.launchFile(slowHandle)];
    await Promise.all([p1, p2]);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(slowHandle.getCallCount(), 1);
    assert.deepStrictEqual(getSheet().df.data, [['a', 'b'], ['1', '2']]);

    // 3. 0-byte empty CSV file replaces sheet with [[]] and marks read complete
    const emptyHandle = createMockFileHandle('', 'empty.csv');
    await consumer({ files: [emptyHandle] });
    await waitForReadComplete(csvHandle);
    assert.strictEqual(mockDocument.title, 'empty.csv');
    assert.deepStrictEqual(getSheet().df.data, [['']]);
    assert.strictEqual(csvHandle.isReadComplete, true);
  });

  // =========================================================================
  // WAY 2: Ctrl+O (`csvHandle.open()`) -> Loads directly in current tab
  // =========================================================================
  await test('Way 2 (Ctrl+O): showOpenFilePicker loads selected file directly in current tab', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();
    const pickedHandle = createMockFileHandle('col1,col2\nval1,val2', 'picked.csv');

    let openCalled = false;
    mockWindow.showOpenFilePicker = async () => [pickedHandle];
    mockWindow.open = () => {
      openCalled = true;
      return null;
    };

    await csvHandle.open();
    await waitForReadComplete(csvHandle);

    assert.strictEqual(openCalled, false, 'window.open should not be called by csvHandle.open()');
    assert.strictEqual(csvHandle.handle, pickedHandle);
    assert.strictEqual(mockDocument.title, 'picked.csv');
    assert.deepStrictEqual(getSheet().df.data, [
      ['col1', 'col2'],
      ['val1', 'val2']
    ]);
  });

  // =========================================================================
  // WAY 3: Ctrl+O (`csvHandle.open()`) In-Place Fallback (Standalone / Popup Blocked)
  // =========================================================================
  await test('Way 3 (Ctrl+O In-Place): Opens file in current window when window.open returns null, and ignores AbortError', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();
    const handle = createMockFileHandle('k,v\nalpha,100', 'inplace.csv');

    // First test AbortError (user cancelled file picker)
    mockWindow.showOpenFilePicker = async () => {
      const err = new Error('User cancelled');
      err.name = 'AbortError';
      throw err;
    };
    await csvHandle.open();
    assert.deepStrictEqual(getSheet().df.data, [['Hello World']]);

    // Next test standalone / popup-blocked mode where window.open returns null
    mockWindow.showOpenFilePicker = async () => [handle];
    mockWindow.open = () => null;

    await csvHandle.open();
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.handle, handle);
    assert.strictEqual(mockDocument.title, 'inplace.csv');
    assert.deepStrictEqual(getSheet().df.data, [
      ['k', 'v'],
      ['alpha', '100']
    ]);
  });

  // =========================================================================
  // WAY 4: Fallback `<input type="file">` (`csvHandle.openFallback()`)
  // =========================================================================
  await test('Way 4 (Fallback Input Picker): Uses hidden <input type="file"> when showOpenFilePicker is unsupported or throws TypeError', async () => {
    const { csvHandle, mockWindow, mockDocument, getLastCreatedInput } = createMockTestHarness();
    delete mockWindow.showOpenFilePicker;

    await csvHandle.open();
    const input = getLastCreatedInput();
    assert.ok(input, 'Fallback <input type="file"> should be created');
    assert.strictEqual(input.type, 'file');
    assert.strictEqual(input.clicked, true);

    const file = createTestFile('product,price\nBook,15.5', 'catalog.csv');
    input.onchange({ target: { files: [file] } });
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.handle, null);
    assert.strictEqual(csvHandle.file, file);
    assert.strictEqual(mockDocument.title, 'catalog.csv');
    assert.strictEqual(input.removed, true);
    assert.deepStrictEqual(getSheet().df.data, [
      ['product', 'price'],
      ['Book', '15.5']
    ]);
  });

  // =========================================================================
  // WAY 5: Drag and Drop (`drop` event with FileSystemFileHandle & File fallback)
  // =========================================================================
  await test('Way 5a (Drag & Drop with FileSystemFileHandle): Preserves file handle so Ctrl+S saves directly in-place', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();
    csvHandle.initListeners();

    const droppedHandle = createMockFileHandle('x,y\n10,20', 'dropped_handle.csv');
    let prevented = false;

    await mockWindow.dispatchEvent('drop', {
      preventDefault() {
        prevented = true;
      },
      dataTransfer: {
        items: [
          {
            async getAsFileSystemHandle() {
              return droppedHandle;
            }
          }
        ],
        files: []
      }
    });
    await waitForReadComplete(csvHandle);

    assert.strictEqual(prevented, true);
    assert.strictEqual(csvHandle.handle, droppedHandle);
    assert.strictEqual(mockDocument.title, 'dropped_handle.csv');
    assert.deepStrictEqual(getSheet().df.data, [
      ['x', 'y'],
      ['10', '20']
    ]);

    // Verify in-place save works using the preserved handle and preserves original LF line endings!
    getSheet().df.data[1][1] = '99';
    getSheet().df.isSaved = false;
    await csvHandle.save();
    assert.strictEqual(getSheet().df.isSaved, true);
    assert.strictEqual(droppedHandle.getWrittenContent(), 'x,y\n10,99');
  });

  await test('Way 5b (Drag & Drop with standard File fallback): Loads from dataTransfer.files[0] when getAsFileSystemHandle is unavailable', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();
    csvHandle.initListeners();

    const droppedFile = createTestFile('lang,year\nRust,2015', 'langs.csv');
    let dragOverPrevented = false;
    await mockWindow.dispatchEvent('dragover', {
      preventDefault() {
        dragOverPrevented = true;
      }
    });
    assert.strictEqual(dragOverPrevented, true);

    await mockWindow.dispatchEvent('drop', {
      preventDefault() {},
      dataTransfer: {
        files: [droppedFile]
      }
    });
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.handle, null);
    assert.strictEqual(csvHandle.file, droppedFile);
    assert.strictEqual(mockDocument.title, 'langs.csv');
    assert.deepStrictEqual(getSheet().df.data, [
      ['lang', 'year'],
      ['Rust', '2015']
    ]);
  });

  // =========================================================================
  // WAY 6: Reload File (`reloadFile()`), View-Only Mode, and Stale Stream Aborts
  // =========================================================================
  await test('Way 6 (reloadFile): Supports both FileSystemFileHandle and File fallback, with unsaved-changes confirmation guard', async () => {
    const { csvHandle } = createMockTestHarness();

    // 1. Reload with no file open returns quick notification
    const noFileNotif: any = csvHandle.reloadFile();
    assert.strictEqual(noFileNotif.message, 'No file to reload from.');

    // 2. Open with FileSystemFileHandle, modify disk content, and reload
    const handle = createMockFileHandle('h1,h2\nv1,v2', 'reloadable.csv');
    await csvHandle.launchFile(handle);
    await waitForReadComplete(csvHandle);
    assert.deepStrictEqual(getSheet().df.data, [['h1', 'h2'], ['v1', 'v2']]);

    // Update underlying file on disk
    handle.setContent('h1,h2\nv1_updated,v2_updated');

    // Mark sheet as having unsaved changes
    getSheet().df.data[1][0] = 'local_unsaved_edit';
    getSheet().df.isSaved = false;

    // Calling reloadFile(false) should prompt choice instead of overwriting immediately
    const choiceNotif: any = csvHandle.reloadFile(false);
    assert.strictEqual(choiceNotif.message, 'Changes will be lost ? ');
    assert.strictEqual(getSheet().df.data[1][0], 'local_unsaved_edit');

    // Confirming the prompt triggers the reload from disk
    await choiceNotif.options.onConfirm();
    await waitForReadComplete(csvHandle);
    assert.deepStrictEqual(getSheet().df.data, [
      ['h1', 'h2'],
      ['v1_updated', 'v2_updated']
    ]);
    assert.strictEqual(getSheet().df.isSaved, true);

    // 3. Reloading when opened via File fallback (handle === null, file !== null)
    const fallbackFile = createTestFile('f1,f2\n100,200', 'fallback_reload.csv');
    csvHandle.loadFile(fallbackFile, null);
    await waitForReadComplete(csvHandle);
    getSheet().df.data[1][0] = 'dirty';
    getSheet().df.isSaved = false;

    // Force reload (force = true) bypasses confirmation prompt and restores fallbackFile
    csvHandle.reloadFile(true);
    await waitForReadComplete(csvHandle);
    assert.deepStrictEqual(getSheet().df.data, [
      ['f1', 'f2'],
      ['100', '200']
    ]);
  });

  await test('View-Only Mode: Files exceeding settings.editMaxFileSize load in locked View-Only sampled mode', async () => {
    const { csvHandle } = createMockTestHarness();
    // Set max editable size to 0.0001 MB (100 bytes) so our test file triggers view-only mode
    settings.editMaxFileSize = 0.0001;
    settings.previewChunks = 2;
    settings.previewRows = 2;

    const lines = ['colA,colB'];
    for (let i = 1; i <= 30; i++) {
      lines.push(`row${i},val${i}`);
    }
    const largeFile = createTestFile(lines.join('\n'), 'large.csv');
    csvHandle.loadFile(largeFile, null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.viewOnly, true);
    assert.strictEqual(getSheet().df.lock, true);
    assert.strictEqual(getSheet().df.isSaved, true);
    assert.strictEqual(getSheet().df.data[0][0], 'colA');
  });

  await test('Race Condition Guard: Opening File B while File A is mid-stream aborts File A and ignores stale readId chunks', async () => {
    const { csvHandle, worker } = createMockTestHarness();

    // Start manual read #1 (simulating a multi-chunk file in progress)
    csvHandle.readId = 1;
    csvHandle.isFirstChunkLoaded = false;
    csvHandle.isReadComplete = false;

    worker.emitMessage({
      cmd: 'chunk_loaded',
      readId: 1,
      status: 0.5,
      chunk: [['FileA_Col1', 'FileA_Col2'], ['A1', 'A2']],
      chunkId: 1,
      isFirstChunk: true,
      isComplete: false
    });
    assert.deepStrictEqual(getSheet().df.data, [['FileA_Col1', 'FileA_Col2'], ['A1', 'A2']]);

    // Before File A finishes, user opens File B
    const fileB = createTestFile('FileB_H1,FileB_H2\nB1,B2', 'fileB.csv');
    csvHandle.loadFile(fileB, null);
    await waitForReadComplete(csvHandle);

    // Verify 'abort' was sent to the worker for File A
    assert.ok(
      worker.postedCommands.some((c) => c.cmd === 'abort'),
      'Worker should receive an abort command when a new read supersedes an in-flight read'
    );

    // Simulate a late/stale chunk from File A (readId: 1) arriving after File B (readId: 2) loaded
    worker.emitMessage({
      cmd: 'chunk_loaded',
      readId: 1,
      status: 1.0,
      chunk: [['Stale_A3', 'Stale_A4']],
      chunkId: 2,
      isFirstChunk: false,
      isComplete: true
    });

    // File B's data must remain completely uncorrupted!
    assert.deepStrictEqual(getSheet().df.data, [
      ['FileB_H1', 'FileB_H2'],
      ['B1', 'B2']
    ]);
  });

  // =========================================================================
  // WAY 7: Single-Read-Per-Chunk Guarantee & Multi-Encoding E2E Pipeline
  // =========================================================================
  function createBinaryMockFile(bytes: Uint8Array, name = 'binary.csv') {
    let sliceCalls = 0;
    let arrayBufferCalls = 0;
    let textCalls = 0;
    const slicesRequested: Array<[number, number]> = [];

    return {
      name,
      size: bytes.byteLength,
      get stats() {
        return { sliceCalls, arrayBufferCalls, textCalls, slicesRequested };
      },
      slice(start = 0, end = bytes.byteLength) {
        sliceCalls++;
        slicesRequested.push([start, end]);
        const sub = bytes.subarray(start, end);
        return {
          async arrayBuffer() {
            arrayBufferCalls++;
            return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
          },
          async text() {
            textCalls++;
            return new TextDecoder('utf-8').decode(sub);
          }
        };
      }
    } as unknown as File & {
      stats: { sliceCalls: number; arrayBufferCalls: number; textCalls: number; slicesRequested: Array<[number, number]> };
    };
  }

  function encodeLatin1Bytes(str: string): Uint8Array {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function encodeUTF16Bytes(str: string, littleEndian: boolean, withBOM: boolean): Uint8Array {
    const offset = withBOM ? 2 : 0;
    const out = new Uint8Array(str.length * 2 + offset);
    if (withBOM) {
      out[0] = littleEndian ? 0xff : 0xfe;
      out[1] = littleEndian ? 0xfe : 0xff;
    }
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (littleEndian) {
        out[offset + i * 2] = code & 0xff;
        out[offset + i * 2 + 1] = (code >> 8) & 0xff;
      } else {
        out[offset + i * 2] = (code >> 8) & 0xff;
        out[offset + i * 2 + 1] = code & 0xff;
      }
    }
    return out;
  }

  await test('Single-Read Guarantee: Normal mode and View-Only mode read each slice into RAM exactly once (zero duplicate reads)', async () => {
    const { csvHandle } = createMockTestHarness();

    // 1. Single-chunk Normal mode: 1 slice, 1 arrayBuffer read, 0 text() calls
    const win1252Bytes = encodeLatin1Bytes('Produit;Cat\xe9gorie;Prix\r\nCaf\xe9;Boisson;4.50\r\nCr\xe8me;Dessert;3.20\r\n');
    const fileNormal = createBinaryMockFile(win1252Bytes, 'french_1252.csv');
    csvHandle.loadFile(fileNormal, null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(fileNormal.stats.sliceCalls, 1, 'Normal mode must slice file once per 500KB block');
    assert.strictEqual(fileNormal.stats.arrayBufferCalls, 1, 'Normal mode must read arrayBuffer once per slice');
    assert.strictEqual(fileNormal.stats.textCalls, 0, 'slice.text() must not be called when arrayBuffer() is available');
    assert.strictEqual(csvHandle.detectedEncoding, 'windows-1252');
    assert.strictEqual(csvHandle.detectedSeparator, ';');
    assert.deepStrictEqual(getSheet().df.data, [
      ['Produit', 'Catégorie', 'Prix'],
      ['Café', 'Boisson', '4.50'],
      ['Crème', 'Dessert', '3.20']
    ]);

    // 2. View-Only mode with previewChunks = 3: exactly 3 slices, 3 arrayBuffer reads, 0 text() calls
    settings.editMaxFileSize = 0.0001; // 100 bytes
    settings.previewChunks = 3;
    settings.previewRows = 2;

    const lines = ['ID|Ville|Notes'];
    for (let i = 1; i <= 40; i++) lines.push(`${i}|Gen\xe8ve_${i}|V\xe9rifi\xe9_${i}`);
    const fileViewOnly = createBinaryMockFile(encodeLatin1Bytes(lines.join('\r\n')), 'large_1252.csv');
    csvHandle.loadFile(fileViewOnly, null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.viewOnly, true);
    assert.strictEqual(fileViewOnly.stats.sliceCalls, 3, 'View-Only mode must slice exactly previewChunks times');
    assert.strictEqual(fileViewOnly.stats.arrayBufferCalls, 3, 'View-Only mode must read arrayBuffer once per preview chunk');
    assert.strictEqual(fileViewOnly.stats.textCalls, 0);
    assert.strictEqual(csvHandle.detectedEncoding, 'windows-1252');
    assert.strictEqual(csvHandle.detectedSeparator, '|');
    assert.deepStrictEqual(getSheet().df.data[0], ['ID', 'Ville', 'Notes']);
    assert.deepStrictEqual(getSheet().df.data[1], ['1', 'Genève_1', 'Vérifié_1']);
  });

  await test('Multi-Encoding E2E: Loads UTF-8 (BOM), UTF-16LE (BOM & BOM-less), UTF-16BE (BOM & BOM-less), Windows-1251, Shift_JIS, and GB18030 into Dataframe', async () => {
    const { csvHandle } = createMockTestHarness();

    const cases: Array<{
      name: string;
      bytes: Uint8Array;
      expectedEncoding: string;
      expectedSep: string;
      expectedMatrix: string[][];
    }> = [
      {
        name: 'utf8_bom.csv',
        bytes: new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('col1,col2\n🚀,Zürich\n')]),
        expectedEncoding: 'utf-8',
        expectedSep: ',',
        expectedMatrix: [['col1', 'col2'], ['🚀', 'Zürich']]
      },
      {
        name: 'utf16le_bom.tsv',
        bytes: encodeUTF16Bytes('Name\tCity\tPrice\r\nFrançois\tZürich\t€100\r\n', true, true),
        expectedEncoding: 'utf-16le',
        expectedSep: '\t',
        expectedMatrix: [['Name', 'City', 'Price'], ['François', 'Zürich', '€100']]
      },
      {
        name: 'utf16le_nobom.csv',
        bytes: encodeUTF16Bytes('Name;City;Score\r\nRené;Genève;95\r\n', true, false),
        expectedEncoding: 'utf-16le',
        expectedSep: ';',
        expectedMatrix: [['Name', 'City', 'Score'], ['René', 'Genève', '95']]
      },
      {
        name: 'utf16be_bom.csv',
        bytes: encodeUTF16Bytes('Key|Value\r\nAlpha|Бета\r\n', false, true),
        expectedEncoding: 'utf-16be',
        expectedSep: '|',
        expectedMatrix: [['Key', 'Value'], ['Alpha', 'Бета']]
      },
      {
        name: 'utf16be_nobom.csv',
        bytes: encodeUTF16Bytes('ID,Label,Town\r\n10,Müller,München\r\n', false, false),
        expectedEncoding: 'utf-16be',
        expectedSep: ',',
        expectedMatrix: [['ID', 'Label', 'Town'], ['10', 'Müller', 'München']]
      },
      {
        name: 'cyrillic_1251.csv',
        // "Имя;Возраст;Город\r\nАлексей;30;Москва\r\n"
        bytes: new Uint8Array([
          0xc8, 0xec, 0xff, 0x3b, 0xc2, 0xee, 0xe7, 0xf0, 0xe0, 0xf1, 0xf2, 0x3b, 0xc3, 0xee, 0xf0, 0xee, 0xe4, 0x0d, 0x0a,
          0xc0, 0xeb, 0xe5, 0xea, 0xf1, 0xe5, 0xe9, 0x3b, 0x33, 0x30, 0x3b, 0xcc, 0xee, 0xf1, 0xea, 0xe2, 0xe0, 0x0d, 0x0a
        ]),
        expectedEncoding: 'windows-1251',
        expectedSep: ';',
        expectedMatrix: [['Имя', 'Возраст', 'Город'], ['Алексей', '30', 'Москва']]
      },
      {
        name: 'japanese_sjis.csv',
        // "名前,年齢,都市\r\n田中太郎,30,東京都\r\n"
        bytes: new Uint8Array([
          0x96, 0xbc, 0x91, 0x4f, 0x2c, 0x94, 0x4e, 0x97, 0xee, 0x2c, 0x93, 0x73, 0x8e, 0x73, 0x0d, 0x0a,
          0x93, 0x63, 0x92, 0x86, 0x91, 0xbe, 0x98, 0x59, 0x2c, 0x33, 0x30, 0x2c, 0x93, 0x8c, 0x8b, 0x9e, 0x93, 0x73, 0x0d, 0x0a
        ]),
        expectedEncoding: 'shift_jis',
        expectedSep: ',',
        expectedMatrix: [['名前', '年齢', '都市'], ['田中太郎', '30', '東京都']]
      },
      {
        name: 'chinese_gb18030.csv',
        // "姓名,年龄,城市\r\n张三,30,北京\r\n"
        bytes: new Uint8Array([
          0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xc4, 0xea, 0xc1, 0xe4, 0x2c, 0xb3, 0xc7, 0xca, 0xd0, 0x0d, 0x0a,
          0xd5, 0xc5, 0xc8, 0xfd, 0x2c, 0x33, 0x30, 0x2c, 0xb1, 0xb1, 0xbe, 0xa9, 0x0d, 0x0a
        ]),
        expectedEncoding: 'gb18030',
        expectedSep: ',',
        expectedMatrix: [['姓名', '年龄', '城市'], ['张三', '30', '北京']]
      }
    ];

    for (const c of cases) {
      const mockFile = createBinaryMockFile(c.bytes, c.name);
      csvHandle.loadFile(mockFile, null);
      await waitForReadComplete(csvHandle);

      assert.strictEqual(csvHandle.detectedEncoding, c.expectedEncoding, `Encoding mismatch for ${c.name}`);
      assert.strictEqual(csvHandle.detectedSeparator, c.expectedSep, `Separator mismatch for ${c.name}`);
      assert.deepStrictEqual(getSheet().df.data, c.expectedMatrix, `Dataframe content mismatch for ${c.name}`);
      assert.strictEqual(getSheet().df.isSaved, true);
      assert.strictEqual(getSheet().df.lock, false);
    }
  });

  // =========================================================================
  // WAY 8: Multi-Chunk Streaming (> 500 KB) & Boundary Integrity in Normal Mode
  // =========================================================================
  await test('Normal Mode Multi-Chunk Streaming (> 500 KB): Streams 100-row first chunk, 2000-row batches, and preserves multibyte chars split at 500,000-byte boundary', async () => {
    const { csvHandle, footerCenter } = createMockTestHarness();

    // Build a > 600 KB UTF-8 CSV (~2,500 rows) and ensure a 4-byte emoji 🚀 straddles byte 500,000
    const rows: string[] = ['id;description;amount'];
    const payload = 'Valeur_avec_accents_éèê_et_symbole_€_'.repeat(5); // ~200 bytes per row
    for (let i = 1; i <= 2600; i++) {
      rows.push(`${i};${payload}_${i};${i * 10}`);
    }
    const rawBytes = new TextEncoder().encode(rows.join('\r\n') + '\r\n');
    assert.ok(rawBytes.byteLength > 500_000, 'Test buffer must exceed 500 KB CHUNK_SIZE');

    const file = createBinaryMockFile(rawBytes, 'multichunk.csv');
    csvHandle.loadFile(file, null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(file.stats.sliceCalls, 2, '600KB file should be read in exactly 2 x 500KB slices');
    assert.strictEqual(file.stats.arrayBufferCalls, 2);
    assert.strictEqual(csvHandle.detectedSeparator, ';');
    assert.strictEqual(csvHandle.detectedEncoding, 'utf-8');
    assert.strictEqual(footerCenter.innerHTML, '100%');
    assert.strictEqual(getSheet().df.height, 2601);
    assert.strictEqual(getSheet().df.width, 3);
    assert.deepStrictEqual(getSheet().df.data[0], ['id', 'description', 'amount']);
    assert.deepStrictEqual(getSheet().df.data[2600], ['2600', `${payload}_2600`, '26000']);
  });

  await test('Normal Mode Multi-Chunk EOF Edge Case: Completes cleanly when CRLF straddles 500KB boundary or final slice yields 0 new rows', async () => {
    const { csvHandle, footerCenter } = createMockTestHarness();

    // 1. Construct a 500,001-byte buffer where the first 500,000 bytes contain 100 complete rows
    // and row 101 ends with '\r' at byte 499,999 and '\n' at byte 500,000 (in Slice 2)
    const rowStr = 'col1,col2,col3,' + 'x'.repeat(4980) + '\n'; // 4996 bytes per row
    const chunk1Str = rowStr.repeat(100); // 499,600 bytes (100 rows emitted in Slice 1)
    const padLen = 500_000 - chunk1Str.length - 1;
    const splitCrlfStr = chunk1Str + 'y'.repeat(padLen) + '\r\n'; // '\r' at 499,999, '\n' at 500,000
    assert.strictEqual(splitCrlfStr.length, 500_001);

    const fileSplitCrlf = createBinaryMockFile(new TextEncoder().encode(splitCrlfStr), 'eof_split_crlf.csv');
    csvHandle.loadFile(fileSplitCrlf, null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.isReadComplete, true);
    assert.strictEqual(footerCenter.innerHTML, '100%');
    assert.strictEqual(getSheet().df.height, 101);

    // 2. Also test loadCsv directly when Slice 1 emits exactly 100 rows (pendingRows empty)
    // and Slice 2 contains only a comment line (0 rows parsed in Slice 2)
    const exactRow5k = 'a,b,' + 'z'.repeat(4995) + '\n'; // 5000 bytes
    const exact500k = exactRow5k.repeat(100); // 500,000 bytes, 100 rows
    const withCommentEof = new TextEncoder().encode(exact500k + '# trailing comment\n');
    const emitted: any[] = [];
    await loadCsv(
      { file: createBinaryMockFile(withCommentEof, 'comment_eof.csv'), readId: 99, commentChar: '#' },
      (msg: any) => emitted.push(msg)
    );
    assert.strictEqual(emitted.length, 2);
    assert.strictEqual(emitted[0].isFirstChunk, true);
    assert.strictEqual(emitted[0].isComplete, false);
    assert.strictEqual(emitted[0].chunk.length, 100);
    assert.strictEqual(emitted[1].isComplete, true);
    assert.strictEqual(emitted[1].status, 1.0);
  });

  // =========================================================================
  // WAY 9: Read Settings (trim, trimUnquoted), Header Auto-Detection & Zero-Row Files
  // =========================================================================
  await test('Read Settings & Edge Cases: Respects trim, trimUnquoted, hasHeader auto-detection, jagged row squaring, and BOM-only files', async () => {
    const { csvHandle } = createMockTestHarness();

    // 1. trimUnquoted = false vs true, trim = true (strips trailing empty rows & cols), auto-detects header
    settings.trimUnquoted = false;
    settings.trim = true;

    const untrimmedCsv = '  A  ,  B  ,   \n  1  ,  2  ,   \n   ,   ,   \n';
    csvHandle.loadFile(createTestFile(untrimmedCsv, 'trim_test.csv'), null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(getSheet().hasHeader, true);
    assert.strictEqual(csvHandle.dialect.hasHeader, true);
    assert.deepStrictEqual(getSheet().df.data, [
      ['  A  ', '  B  '],
      ['  1  ', '  2  ']
    ]);

    // 2. Jagged rows across chunks are squared to the widest row
    settings.trim = false;
    settings.trimUnquoted = true;
    const jaggedCsv = 'h1,h2\n1,2,3,4\nx\n';
    csvHandle.loadFile(createTestFile(jaggedCsv, 'jagged.csv'), null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(getSheet().hasHeader, true);
    assert.strictEqual(getSheet().df.width, 4);
    assert.deepStrictEqual(getSheet().df.data, [
      ['h1', 'h2', '', ''],
      ['1', '2', '3', '4'],
      ['x', '', '', '']
    ]);

    // 3. Headerless numeric file auto-detects hasHeader = false
    const headerlessCsv = '10,20\n30,40\n';
    csvHandle.loadFile(createTestFile(headerlessCsv, 'numbers.csv'), null);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(getSheet().hasHeader, false);
    assert.strictEqual(csvHandle.dialect.hasHeader, false);

    // 4. Non-empty file containing ONLY a 3-byte UTF-8 BOM (0 parsed rows) initializes 1x1 [['']] Dataframe
    const bomOnlyFile = createBinaryMockFile(new Uint8Array([0xef, 0xbb, 0xbf]), 'bom_only.csv');
    csvHandle.loadFile(bomOnlyFile, null);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle.isReadComplete, true);
    assert.strictEqual(getSheet().hasHeader, false);
    assert.deepStrictEqual(getSheet().df.data, [['']]);
  });

  // =========================================================================
  // WAY 10: Comprehensive View-Only / Preview Mode (UTF-16 Odd-Byte Alignment, Divider Banners, Locks)
  // =========================================================================
  await test('View-Only Mode Comprehensive: UTF-16BE odd-byte offset alignment, "! [...] !" banners, and mutation/save locks', async () => {
    const { csvHandle } = createMockTestHarness();
    settings.editMaxFileSize = 0.0001; // 100 bytes
    settings.previewChunks = 3;
    settings.previewRows = 2;

    // Create a UTF-16BE file with BOM where total byte size / 3 is an ODD number
    // so chunk 2's raw Math.floor((iteration - 1) * (fileSize / previewChunks)) lands on an odd byte!
    const lines = ['ID;Région;Statut'];
    for (let i = 1; i <= 30; i++) {
      lines.push(`${i};Zürich_${i};Vérifié_${i}`);
    }
    const utf16beBytes = encodeUTF16Bytes(lines.join('\r\n') + '\r\n', false, true);
    const file = createBinaryMockFile(utf16beBytes, 'viewonly_utf16be.csv');

    csvHandle.loadFile(file, null);
    await waitForReadComplete(csvHandle);

    // Verify all requested slice startOffsets were even (2-byte aligned for UTF-16)
    for (const [start] of file.stats.slicesRequested) {
      assert.strictEqual(start % 2, 0, `UTF-16 slice startOffset (${start}) must be 2-byte aligned`);
    }

    assert.strictEqual(csvHandle.viewOnly, true);
    assert.strictEqual(csvHandle.detectedEncoding, 'utf-16be');
    assert.strictEqual(csvHandle.detectedSeparator, ';');

    const data = getSheet().df.data;
    // Chunk 1: 2 rows (header + row 1)
    assert.deepStrictEqual(data[0], ['ID', 'Région', 'Statut']);
    assert.deepStrictEqual(data[1], ['1', 'Zürich_1', 'Vérifié_1']);
    // Chunk 2: starts with preview gap row followed by 2 sampled middle rows
    assert.deepStrictEqual(data[2], [PREVIEW_GAP_CELL, PREVIEW_GAP_CELL, PREVIEW_GAP_CELL]);
    assert.strictEqual(data[3].length, 3);
    assert.ok(data[3][1].startsWith('Zürich_'));
    // Chunk 3: starts with preview gap row followed by last 2 rows (29 and 30)
    assert.deepStrictEqual(data[5], [PREVIEW_GAP_CELL, PREVIEW_GAP_CELL, PREVIEW_GAP_CELL]);
    assert.deepStrictEqual(data[6], ['29', 'Zürich_29', 'Vérifié_29']);
    assert.deepStrictEqual(data[7], ['30', 'Zürich_30', 'Vérifié_30']);

    // Verify View-Only mode blocks Dataframe mutations and save/saveAs
    getSheet().df.editRange({ xmin: 0, xmax: 0, ymin: 0, ymax: 0 }, 'HACKED');
    assert.strictEqual(getSheet().df.get(0, 0), 'ID', 'View-Only locked Dataframe must reject edits');
    await csvHandle.save();
    await csvHandle.saveAs();
  });

  await test('preserveQuotedEmpty & escapeMode E2E: Per-file File Info dialect seeds from defaults, updates live without silent reload, persists across reparse, and honors forceDefaultSave', async () => {
    const { csvHandle } = createMockTestHarness();
    settings.preserveQuotedEmpty = 'on';
    settings.trim = true;

    const rawCsv = 'id,nullable_col,empty_str_col\r\n1,,""\r\n2,"",\r\n';
    const handle = createMockFileHandle(rawCsv, 'pg_roundtrip.csv');
    await csvHandle.launchFile(handle);
    await waitForReadComplete(csvHandle);

    // 1. Verify parsed Dataframe distinguishes '' vs QUOTED_EMPTY_CELL and trim=true did not strip column 2 ('""')
    assert.strictEqual(isPreserveQuotedEmpty(), true);
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'nullable_col', 'empty_str_col'],
      ['1', '', QUOTED_EMPTY_CELL],
      ['2', QUOTED_EMPTY_CELL, '']
    ]);

    // 2. Save in-place and verify exact round-trip without any \0 byte written
    getSheet().df.isSaved = false;
    await csvHandle.save();
    assert.strictEqual(getSheet().df.isSaved, true);
    const written = handle.getWrittenContent();
    assert.strictEqual(written, 'id,nullable_col,empty_str_col\r\n1,,""\r\n2,"",');
    assert.strictEqual(written.includes('\0'), false, 'Saved file must never contain raw \\0 byte');

    // 3. Changing global CSV File Defaults does not overwrite the open file's per-file dialect unless forceDefaultSave is enabled
    settings.preserveQuotedEmpty = 'off';
    assert.strictEqual(isPreserveQuotedEmpty(), true, 'Open file retains its per-file preserveQuotedEmpty setting');

    // Toggling preserveQuotedEmpty per-file via updateDialect refreshes sheet without triggering a silent reload
    const callsBeforeToggle = handle.getCallCount();
    const refreshesBeforeToggle = getSheet().refreshCount;
    csvHandle.updateDialect({ preserveQuotedEmpty: false });

    assert.strictEqual(isPreserveQuotedEmpty(), false);
    assert.strictEqual(handle.getCallCount(), callsBeforeToggle, 'Toggling per-file preserveQuotedEmpty must not silent-reload file from disk');
    assert.ok(getSheet().refreshCount > refreshesBeforeToggle, 'Toggling per-file preserveQuotedEmpty should refresh the sheet view');

    // Saving while per-file preserveQuotedEmpty=false outputs unquoted empty for existing QUOTED_EMPTY_CELL
    getSheet().df.isSaved = false;
    await csvHandle.save();
    assert.strictEqual(handle.getWrittenContent(), 'id,nullable_col,empty_str_col\r\n1,,\r\n2,,');
    assert.strictEqual(handle.getWrittenContent().includes('\0'), false);

    // 4. Re-parse with per-file escapeMode='backslash' and preserveQuotedEmpty=true propagates both to csvWorker and persists
    handle.setContent('id,quote_col,empty_col\r\n1,"He said \\"Hi\\"",\r\n2,plain,""\r\n');
    csvHandle.updateDialect({ escapeMode: 'backslash', preserveQuotedEmpty: true });
    assert.strictEqual(csvHandle._parseDialectDirty, true);
    await csvHandle.reparse({}, true);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle._parseDialectDirty, false);
    assert.strictEqual(csvHandle.getEditableDialect().escapeMode, 'backslash');
    assert.strictEqual(csvHandle.getEditableDialect().preserveQuotedEmpty, true);
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'quote_col', 'empty_col'],
      ['1', 'He said "Hi"', ''],
      ['2', 'plain', QUOTED_EMPTY_CELL]
    ]);
  });

  await test('Web Share Target & Native OS Share: consumeSharedFile loads cached shared CSV and shareFile invokes navigator.share', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();

    let cacheDeleted = false;
    mockWindow.caches = {
      async open(name: string) {
        assert.strictEqual(name, 'nanocell-share-target');
        return {
          async match(key: string) {
            if (key !== '/__shared_csv__') return null;
            return new Response('item,qty\nApple,12\n', {
              headers: {
                'Content-Type': 'text/csv',
                'X-Nanocell-Filename': encodeURIComponent('shared_groceries.csv'),
                'X-Nanocell-Last-Modified': '1700000000000',
              },
            });
          },
          async delete(key: string) {
            if (key === '/__shared_csv__') cacheDeleted = true;
            return true;
          },
        };
      },
    };

    const consumed = await csvHandle.consumeSharedFile(mockWindow);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(consumed, true);
    assert.strictEqual(cacheDeleted, true);
    assert.strictEqual(mockDocument.title, 'shared_groceries.csv');
    assert.deepStrictEqual(getSheet().df.data, [
      ['item', 'qty'],
      ['Apple', '12'],
    ]);

    let sharedPayload: any = null;
    mockWindow.navigator = {
      canShare: () => true,
      async share(data: any) {
        sharedPayload = data;
      },
    };

    const sharedOk = await csvHandle.shareFile('csv');
    assert.strictEqual(sharedOk, true);
    assert.ok(sharedPayload, 'navigator.share should be called');
    assert.strictEqual(sharedPayload.title, 'shared_groceries.csv');
    assert.strictEqual(Array.isArray(sharedPayload.files), true);
    assert.strictEqual(sharedPayload.files[0].name, 'shared_groceries.csv');
  });

  await test('Open-time trim leaves clean undoStack, non-CSV exports preserve isSaved=false, and csvWorker abort+read race stops stale read #1', async () => {
    const { csvHandle } = createMockTestHarness();
    settings.trim = true;
    csvHandle.loadFile(createTestFile('a,b,\n1,2,\n,,\n', 'trimmed.csv'), null);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(getSheet().df.undoStack.length, 0, 'Open-time trimAll must not leave an undo entry');
    assert.strictEqual(getSheet().df.isSaved, true);

    // Edit and export JSON/TSV/Markdown -> isSaved must stay false
    getSheet().df.editRange({ xmin: 0, xmax: 0, ymin: 1, ymax: 1 }, '99');
    assert.strictEqual(getSheet().df.isSaved, false);
    csvHandle.exportJson();
    assert.strictEqual(getSheet().df.isSaved, false, 'exportJson must not clear unsaved state');
    csvHandle.exportTsv();
    assert.strictEqual(getSheet().df.isSaved, false, 'exportTsv must not clear unsaved state');
    csvHandle.exportMarkdown();
    assert.strictEqual(getSheet().df.isSaved, false, 'exportMarkdown must not clear unsaved state');

    // Direct CSV exportDownload fallback (no blob) DOES mark saved
    csvHandle.exportDownload(undefined, 'trimmed.csv');
    assert.strictEqual(getSheet().df.isSaved, true, 'CSV download fallback should mark saved');

    // csvWorker abort + immediate read #2 race: slow read #1 must exit upon resume without emitting chunks
    let resolveSlowSlice!: (buf: ArrayBuffer) => void;
    const slowFile: any = {
      name: 'slow.csv',
      size: 16,
      slice() {
        return {
          arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => { resolveSlowSlice = resolve; })
        };
      }
    };
    const fastFile = createTestFile('x,y\n3,4\n', 'fast.csv');
    const emitted: any[] = [];

    const read1Promise = loadCsv({ file: slowFile, readId: 101 }, (msg: any) => emitted.push(msg));
    abortCsvRead();
    const read2Promise = loadCsv({ file: fastFile, readId: 102 }, (msg: any) => emitted.push(msg));
    await read2Promise;
    resolveSlowSlice(new TextEncoder().encode('old,data\n1,2\n').buffer);
    await read1Promise;

    assert.strictEqual(emitted.some(m => m.readId === 101), false, 'Superseded read #1 must emit zero chunks after abort+read #2');
    assert.strictEqual(emitted.some(m => m.readId === 102 && m.isComplete), true, 'Read #2 must complete normally');
  });

  await test('save(), saveAs(), and exportJson() commit active inline sheet.isEditing edits before serializing', async () => {
    const { csvHandle, mockWindow } = createMockTestHarness();
    const origHandle = createMockFileHandle('a,b\n1,2', 'inline.csv');
    await csvHandle.launchFile(origHandle);
    await waitForReadComplete(csvHandle);

    const sheet = getSheet();
    let pendingVal = 'committed_save';
    sheet.isEditing = true;
    sheet.commitEdit = () => {
      sheet.df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, pendingVal);
      sheet.isEditing = false;
    };

    // 1. Ctrl+S (save) commits active inline edit before writing
    await csvHandle.save();
    assert.strictEqual(sheet.isEditing, false);
    assert.strictEqual(origHandle.getWrittenContent(), 'a,b\n1,committed_save');
    assert.strictEqual(sheet.df.isSaved, true);

    // 2. Ctrl+Shift+S (saveAs) commits active inline edit before writing to picked handle
    const saveAsHandle = createMockFileHandle('', 'inline_copy.csv');
    mockWindow.showSaveFilePicker = async () => saveAsHandle;
    pendingVal = 'committed_saveas';
    sheet.isEditing = true;
    await csvHandle.saveAs();
    assert.strictEqual(sheet.isEditing, false);
    assert.strictEqual(saveAsHandle.getWrittenContent(), 'a,b\n1,committed_saveas');

    // 3. Export commits active inline edit before serializing
    pendingVal = 'committed_json';
    sheet.isEditing = true;
    csvHandle.exportJson();
    assert.strictEqual(sheet.isEditing, false);
    assert.strictEqual(sheet.df.get(1, 1), 'committed_json');
  });

  await test('Failed saveAs() preserves previous handle, file, and title across allowNewlinesOnSave, createWritable, and write failures', async () => {
    const { csvHandle, mockWindow, mockDocument } = createMockTestHarness();
    const origHandle = createMockFileHandle('a,b\n1,2', 'orig.csv');
    await csvHandle.launchFile(origHandle);
    await waitForReadComplete(csvHandle);

    // 1. allowNewlinesOnSave=false failure during saveAs()
    getSheet().df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, 'has\nnewline');
    csvHandle.updateDialect({ allowNewlinesOnSave: false });
    const strictTarget = createMockFileHandle('', 'newline_fail.csv');
    mockWindow.showSaveFilePicker = async () => strictTarget;
    await csvHandle.saveAs();
    assert.strictEqual(csvHandle.handle, origHandle, 'allowNewlinesOnSave failure must keep original handle');
    assert.strictEqual(mockDocument.title, 'orig.csv');
    assert.strictEqual(strictTarget.getWrittenContent(), null);

    // Restore valid cell & newline-allowing dialect
    csvHandle.updateDialect({ allowNewlinesOnSave: true });
    getSheet().df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, '2');

    // 2. createWritable() rejection during saveAs()
    const deniedHandle: any = {
      kind: 'file',
      name: 'denied.csv',
      async createWritable() { throw new Error('Permission denied'); },
      async getFile() { return createTestFile('', 'denied.csv'); },
    };
    mockWindow.showSaveFilePicker = async () => deniedHandle;
    await csvHandle.saveAs();
    assert.strictEqual(csvHandle.handle, origHandle, 'createWritable failure must keep original handle');
    assert.strictEqual(mockDocument.title, 'orig.csv');

    // 3. writableStream.write() error aborts stream and preserves original handle
    let streamAborted = false;
    const writeFailHandle: any = {
      kind: 'file',
      name: 'diskfull.csv',
      async createWritable() {
        return {
          async write() { throw new Error('Disk full'); },
          async close() {},
          async abort() { streamAborted = true; },
        };
      },
      async getFile() { return createTestFile('', 'diskfull.csv'); },
    };
    mockWindow.showSaveFilePicker = async () => writeFailHandle;
    await csvHandle.saveAs();
    assert.strictEqual(streamAborted, true, 'Failed write must abort writable stream');
    assert.strictEqual(csvHandle.handle, origHandle, 'Write failure must keep original handle');
    assert.strictEqual(mockDocument.title, 'orig.csv');

    // Subsequent save() still writes to the original file handle
    getSheet().df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, '99');
    await csvHandle.save();
    assert.strictEqual(origHandle.getWrittenContent(), 'a,b\n1,99');
  });

  await test('Multi-chunk streaming locks sheet mid-stream, blocks save/export, and unlocks cleanly on onReadComplete', async () => {
    const { mockWindow, mockDocument } = createMockTestHarness();
    const listeners = new Set<Function>();
    const manualWorker = {
      addEventListener(type: string, fn: Function) { if (type === 'message') listeners.add(fn); },
      postMessage() {},
      emit(msg: any) { for (const fn of listeners) fn({ data: msg }); }
    };
    const handle = createMockFileHandle('a,b,\n1,2,\n3,4,\n', 'streamed.csv');
    const csvHandle = new CsvHandle({
      window: mockWindow,
      document: mockDocument,
      worker: manualWorker,
    });

    const prevTrim = settings.trim;
    settings.trim = true;
    try {
      await csvHandle.launchFile(handle, true);
      const readId = csvHandle.readId;

      // Chunk 1 arrives (50% loaded, not yet complete)
      manualWorker.emit({
        cmd: 'chunk_loaded',
        readId,
        status: 0.5,
        chunk: [['a', 'b', ''], ['1', '2', '']],
        chunkId: 1,
        isFirstChunk: true,
        isComplete: false,
        sep: ',',
        encoding: 'utf-8',
        hasBom: false,
        eol: '\n',
      });

      const sheet = getSheet();
      assert.strictEqual(sheet.isLoading, true, 'Sheet must be marked isLoading during partial stream');
      assert.strictEqual(sheet.df.lock, true, 'Dataframe must be locked while chunks 2..N are streaming');
      assert.strictEqual(csvHandle.isReadComplete, false);

      // Edits and save must be blocked mid-stream
      sheet.df.editRange({ xmin: 0, xmax: 0, ymin: 1, ymax: 1 }, 'MUTATED');
      assert.strictEqual(sheet.df.get(0, 1), '1', 'Mid-stream edit must be ignored while locked');
      await csvHandle.save();
      assert.strictEqual(handle.getWrittenContent(), null, 'Mid-stream save must be blocked');

      // Chunk 2 arrives (100% complete)
      manualWorker.emit({
        cmd: 'chunk_loaded',
        readId,
        status: 1.0,
        chunk: [['3', '4', ''], ['', '', '']],
        chunkId: 2,
        isFirstChunk: false,
        isComplete: true,
        sep: ',',
        encoding: 'utf-8',
        hasBom: false,
        eol: '\n',
      });

      assert.strictEqual(csvHandle.isReadComplete, true);
      assert.strictEqual(sheet.isLoading, false, 'isLoading cleared upon completion');
      assert.strictEqual(sheet.df.lock, false, 'Dataframe unlocked upon completion');
      assert.strictEqual(sheet.df.isSaved, true);
      // Open-time trimAll ran cleanly after unlocking
      assert.strictEqual(sheet.df.width, 2, 'Empty trailing column trimmed on read complete');
      assert.strictEqual(sheet.df.height, 3, 'Empty trailing row trimmed on read complete');
      assert.strictEqual(sheet.df.undoStack.length, 0, 'Open-time trim leaves clean undoStack');
    } finally {
      settings.trim = prevTrim;
    }
  });

  await test('Worker-mode chunked save (CsvHandle + createWriteWorkerHandler): Multi-chunk (>2000 rows) Windows-1252 fallback restarts cleanly as UTF-8, and chunk-2 newline guard aborts without corrupting disk', async () => {
    const { csvHandle } = createMockTestHarness({ workerWrites: true });

    const encoder = new TextEncoder();
    const toBytes = (part: string | Uint8Array): Uint8Array =>
      typeof part === 'string' ? encoder.encode(part) : part;

    let abortCount = 0;
    let lastCommittedBytes: Uint8Array | null = null;
    const initialRows = ['id,val'];
    for (let i = 1; i <= 2004; i++) initialRows.push(`${i},café_${i}`);
    const initialWin1252 = TextCodec.encode(initialRows.join('\n'), 'windows-1252', false).bytes;
    lastCommittedBytes = initialWin1252;

    const binaryHandle: any = {
      kind: 'file',
      name: 'chunked_win1252.csv',
      async getFile() {
        const blob = new Blob([lastCommittedBytes! as BlobPart], { type: 'text/csv' }) as any;
        blob.name = 'chunked_win1252.csv';
        blob.lastModified = Date.now();
        return blob as File;
      },
      async createWritable() {
        const chunks: Uint8Array[] = [];
        return {
          async write(data: string | Uint8Array) {
            chunks.push(toBytes(data));
          },
          async close() {
            const total = chunks.reduce((n, c) => n + c.byteLength, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const c of chunks) {
              merged.set(c, off);
              off += c.byteLength;
            }
            lastCommittedBytes = merged;
          },
          async abort() {
            abortCount++;
            chunks.length = 0;
          }
        };
      }
    };

    await csvHandle.launchFile(binaryHandle);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle.dialect.encoding, 'windows-1252');
    const sheet = getSheet();
    assert.strictEqual(sheet.df.height, 2005);

    // 1. Insert emoji in row 2003 (Chunk 2, after first 2000-row chunk) -> must abort legacy stream & rewrite cleanly as UTF-8
    sheet.df.editRange({ xmin: 1, xmax: 1, ymin: 2003, ymax: 2003 }, '🚀_chunk2');
    await csvHandle.save();

    assert.strictEqual(abortCount, 1, 'Chunk-2 encoding fallback must abort partial Windows-1252 stream');
    assert.strictEqual(csvHandle.dialect.encoding, 'utf-8', 'Applied dialect should reflect UTF-8 fallback');
    assert.strictEqual(csvHandle.dialect.hasBom, false);
    const savedText = new TextDecoder('utf-8', { fatal: true }).decode(lastCommittedBytes!);
    const savedLines = savedText.split('\n');
    assert.strictEqual(savedLines.length, 2005);
    assert.strictEqual(savedLines[1], '1,café_1', 'Chunk-1 accented row must be re-encoded as valid UTF-8 (no mojibake)');
    assert.strictEqual(savedLines[2003], '2003,🚀_chunk2', 'Chunk-2 emoji row must be preserved');

    // 2. Insert newline in row 2003 (Chunk 2) with allowNewlinesOnSave=false -> must abort partial stream & keep previous bytes intact
    const bytesBeforeGuard = new Uint8Array(lastCommittedBytes!);
    sheet.df.editRange({ xmin: 1, xmax: 1, ymin: 2003, ymax: 2003 }, 'lineA\nlineB');
    csvHandle.updateDialect({ allowNewlinesOnSave: false });
    await csvHandle.save();

    assert.strictEqual(abortCount, 2, 'Chunk-2 newline guard error must abort partial stream');
    assert.deepStrictEqual(lastCommittedBytes, bytesBeforeGuard, 'On-disk bytes must remain completely unmodified on aborted save');
  });

  await test('Indexed large-file reader (indexLocalCsv + fetchIndexedBlock): Preserves escapeMode=backslash, embedded newlines, and preserveQuotedEmpty=true across block boundaries', async () => {
    const csv = [
      'id,path,note,empty_col',
      '1,"Dir \\"A\\"\nLine2","",',
      '2,"C:\\\\Temp\\\\",plain,""',
      '3,a\\,b,"say \\"hi\\"",',
      '4,"multi\nline\nrow4","",""',
      '5,ok,"trail\\\\",',
      '6,"end\\"quote",val,""',
      '7,x,y,z',
      '8,"final\nrow8","",',
      '9,last,row,""'
    ].join('\n');

    const expected = new CsvParser({
      delimiter: ',',
      escapeMode: 'backslash',
      preserveQuotedEmpty: true,
    }).parse(csv);
    assert.strictEqual(expected.length, 10);

    const file = createTestFile(csv, 'indexed_backslash.csv');
    const msgs: any[] = [];
    await indexLocalCsv(
      {
        file,
        readId: 77,
        stride: 4,
        escapeMode: 'backslash',
        preserveQuotedEmpty: true,
      },
      (m: any) => msgs.push(m)
    );

    const ready = msgs.find((m) => m.cmd === 'index_ready');
    const complete = msgs.find((m) => m.cmd === 'index_complete');
    assert.ok(ready, 'index_ready must be emitted');
    assert.ok(complete, 'index_complete must be emitted');
    assert.strictEqual(complete.totalRows, 10, 'Indexed scanner must count exact rows despite embedded newlines and \\"');
    assert.strictEqual(complete.indexedBlocks, 3);
    assert.deepStrictEqual(ready.firstBlockRows, expected.slice(0, 4));

    const blockMsgs: any[] = [];
    await fetchIndexedBlock({ readId: 77, blockIndex: 1 }, (m: any) => blockMsgs.push(m));
    await fetchIndexedBlock({ readId: 77, blockIndex: 2 }, (m: any) => blockMsgs.push(m));
    assert.deepStrictEqual(blockMsgs[0].rows, expected.slice(4, 8), 'Block 1 must match full CsvParser including QUOTED_EMPTY_CELL');
    assert.deepStrictEqual(blockMsgs[1].rows, expected.slice(8, 10), 'Block 2 must match full CsvParser');
  });

  await test('Remote HTTP Range sampled preview (loadRemoteCsv): Concurrent slices keep UTF-8 BOM and encoding intact even when a jumped slice has an invalid byte', async () => {
    const encoder = new TextEncoder();
    const rowLine = '12345,café_value,Zürich_city,9876543210\n';
    const header = 'id,label,city,code\n';
    const bodyText = header + rowLine.repeat(4000); // ~160 KB
    const bodyBytes = encoder.encode(bodyText);
    const fullBytes = new Uint8Array(3 + bodyBytes.byteLength);
    fullBytes.set([0xef, 0xbb, 0xbf], 0);
    fullBytes.set(bodyBytes, 3);
    // Inject a single corrupt non-UTF-8 byte in the middle of the file (inside a jumped range slice)
    const midCorruptPos = Math.floor(fullBytes.byteLength / 2);
    fullBytes[midCorruptPos] = 0xff;

    const mockFetch = async (_url: string, init: any = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'HEAD') {
        return {
          ok: true,
          status: 200,
          url: 'https://example.test/bom.csv',
          headers: new Headers({
            'content-length': String(fullBytes.byteLength),
            'accept-ranges': 'bytes',
            'content-encoding': 'identity',
            'content-type': 'text/csv; charset=utf-8',
          }),
        };
      }
      const rangeHeader = init.headers?.Range || init.headers?.range || '';
      const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      if (!m) throw new Error(`Unexpected non-range request: ${rangeHeader}`);
      const start = Number(m[1]);
      const end = Math.min(fullBytes.byteLength - 1, Number(m[2]));
      const slice = fullBytes.slice(start, end + 1);
      return {
        ok: true,
        status: 206,
        url: 'https://example.test/bom.csv',
        headers: new Headers({
          'content-range': `bytes ${start}-${end}/${fullBytes.byteLength}`,
          'content-encoding': 'identity',
          'content-type': 'text/csv; charset=utf-8',
        }),
        async arrayBuffer() {
          return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
        },
      };
    };

    const chunks: any[] = [];
    await loadRemoteCsv(
      {
        url: 'https://example.test/bom.csv',
        readId: 88,
        editMaxFileSize: 0.05, // 50 KB -> forces Tier A HTTP Range sampling
        previewChunks: 4,
        previewRows: 5,
      },
      (msg: any) => {
        if (msg.cmd === 'chunk_loaded') chunks.push(msg);
      },
      mockFetch as any
    );

    assert.strictEqual(chunks.length, 4, 'Should emit all 4 sampled range chunks');
    for (const msg of chunks) {
      assert.strictEqual(msg.encoding, 'utf-8', `Chunk ${msg.chunkId} must keep encoding=utf-8`);
      assert.strictEqual(msg.hasBom, true, `Chunk ${msg.chunkId} must keep hasBom=true`);
    }
    assert.deepStrictEqual(chunks[0].chunk[0], ['id', 'label', 'city', 'code']);
    assert.deepStrictEqual(chunks[0].chunk[1], ['12345', 'café_value', 'Zürich_city', '9876543210']);
  });

  await test('save() clears _parseDialectDirty after converting on disk, and shareFile("csv") handles allowNewlinesOnSave=false without unhandled rejection', async () => {
    const { csvHandle } = createMockTestHarness();
    const handle = createMockFileHandle('a,b\n1,2', 'convert.csv');
    await csvHandle.launchFile(handle);
    await waitForReadComplete(csvHandle);

    csvHandle.updateDialect({ delimiter: ';' });
    assert.strictEqual(csvHandle._parseDialectDirty, true, 'Changing delimiter marks _parseDialectDirty');

    await csvHandle.save();
    assert.strictEqual(csvHandle._parseDialectDirty, false, 'Saving converted file must clear _parseDialectDirty');
    assert.strictEqual(handle.getWrittenContent(), 'a;b\n1;2');

    // Guarded shareFile('csv') must catch allowNewlinesOnSave error and resolve false cleanly
    getSheet().df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, 'multi\nline');
    csvHandle.updateDialect({ allowNewlinesOnSave: false });
    const shared = await csvHandle.shareFile('csv');
    assert.strictEqual(shared, false, 'shareFile("csv") must return false instead of throwing on newline guard');
  });

  await test('Indexed large-file reader (indexLocalCsv + fetchIndexedBlock): Multi-byte Shift_JIS (0x5C trail byte in 表), GB18030, UTF-16LE, and UTF-16BE scan checkpoints accurately across block boundaries', async () => {
    const cases: Array<{
      name: string;
      encoding: string;
      hasBom: boolean;
      escapeMode: 'rfc' | 'backslash';
      csv: string;
    }> = [
      {
        // Shift_JIS '表' encodes to 0x95 0x5C (trail byte 0x5C == ASCII backslash!).
        // In escapeMode='backslash', a naive byte scanner would mistake 0x5C before '"' for '\"' and corrupt every subsequent block.
        name: 'shift_jis',
        encoding: 'shift_jis',
        hasBom: false,
        escapeMode: 'backslash',
        csv: [
          '名前,説明,都市',
          '"表","1行目\n2行目",東京',
          '"能","C:\\\\Temp",大阪',
          '"表示",普通,京都',
          '"表","終端\\"引用",札幌',
          '田中,"表,区切り",福岡',
          '佐藤,通常,名古屋',
        ].join('\r\n'),
      },
      {
        // GB18030 with 2-byte CJK (including '丄' = 0x81 0x5C trail backslash) + multiline quoted field
        name: 'gb18030',
        encoding: 'gb18030',
        hasBom: false,
        escapeMode: 'backslash',
        csv: [
          '姓名,备注,城市',
          '"丄","第一行\n第二行",北京',
          '李四,"包含\\"引号\\"",上海',
          '王五,普通,深圳',
          '赵六,"多行\n记录",广州',
          '孙七,结束,成都',
        ].join('\n'),
      },
      {
        name: 'utf-16le',
        encoding: 'utf-16le',
        hasBom: true,
        escapeMode: 'rfc',
        csv: [
          'id,city,note',
          '1,Zürich,"line1\r\nline2"',
          '2,Genève,"say ""hi"""',
          '3,東京,plain',
          '4,Москва,"a\r\nb"',
          '5,Paris,done',
        ].join('\r\n'),
      },
      {
        name: 'utf-16be',
        encoding: 'utf-16be',
        hasBom: true,
        escapeMode: 'rfc',
        csv: [
          'id,city,note',
          '1,Zürich,"line1\r\nline2"',
          '2,Genève,"say ""hi"""',
          '3,東京,plain',
          '4,Москва,"a\r\nb"',
          '5,Paris,done',
        ].join('\r\n'),
      },
    ];

    let readSeq = 90;
    for (const c of cases) {
      const encoded = TextCodec.encode(c.csv, c.encoding, c.hasBom);
      assert.strictEqual(encoded.fallbackUsed, false, `${c.name} test fixture must encode cleanly`);
      if (c.encoding === 'shift_jis') {
        // Confirm our fixture truly exercises the 0x95 0x5C ('表') + 0x22 ('"') sequence
        let foundTrailBackslashBeforeQuote = false;
        for (let i = 0; i + 2 < encoded.bytes.length; i++) {
          if (encoded.bytes[i] === 0x95 && encoded.bytes[i + 1] === 0x5c && encoded.bytes[i + 2] === 0x22) {
            foundTrailBackslashBeforeQuote = true;
            break;
          }
        }
        assert.strictEqual(foundTrailBackslashBeforeQuote, true, 'Shift_JIS fixture must include 0x95 0x5C 0x22');
      }

      const expected = new CsvParser({ delimiter: ',', escapeMode: c.escapeMode, encoding: c.encoding }).parse(c.csv);
      const blob = new Blob([encoded.bytes as BlobPart], { type: 'text/csv' }) as any;
      blob.name = `${c.name}.csv`;
      blob.lastModified = Date.now();

      const readId = readSeq++;
      const msgs: any[] = [];
      await indexLocalCsv(
        { file: blob, readId, stride: 3, escapeMode: c.escapeMode },
        (m: any) => msgs.push(m)
      );

      const ready = msgs.find((m) => m.cmd === 'index_ready');
      const complete = msgs.find((m) => m.cmd === 'index_complete');
      assert.ok(ready && complete, `${c.name}: index_ready and index_complete must fire`);
      assert.strictEqual(complete.encoding, c.encoding, `${c.name}: detected encoding mismatch`);
      assert.strictEqual(complete.totalRows, expected.length, `${c.name}: indexed row count mismatch`);
      assert.deepStrictEqual(ready.firstBlockRows, expected.slice(0, 3), `${c.name}: block 0 mismatch`);

      const blockMsgs: any[] = [];
      await fetchIndexedBlock({ readId, blockIndex: 1 }, (m: any) => blockMsgs.push(m));
      assert.deepStrictEqual(blockMsgs[0]?.rows, expected.slice(3, 6), `${c.name}: block 1 mismatch`);
      if (expected.length > 6) {
        await fetchIndexedBlock({ readId, blockIndex: 2 }, (m: any) => blockMsgs.push(m));
        assert.deepStrictEqual(blockMsgs[1]?.rows, expected.slice(6), `${c.name}: block 2 mismatch`);
      }
    }
  });

  await test('Remote HTTP Range sampled preview (loadRemoteCsv): BOM-less UTF-8 concurrent slices stay isolated when a jumped slice hits a corrupt byte', async () => {
    const encoder = new TextEncoder();
    const rowLine = '12345,café_value,Zürich_city,9876543210\n';
    const fullBytes = encoder.encode('id,label,city,code\n' + rowLine.repeat(4000));
    // No BOM! Inject a stray corrupt byte in the middle range slice (chunk 2/3)
    fullBytes[Math.floor(fullBytes.byteLength / 2)] = 0xff;

    const mockFetch = async (_url: string, init: any = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'HEAD') {
        return {
          ok: true,
          status: 200,
          url: 'https://example.test/nobom.csv',
          headers: new Headers({
            'content-length': String(fullBytes.byteLength),
            'accept-ranges': 'bytes',
            'content-encoding': 'identity',
            'content-type': 'text/csv',
          }),
        };
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers?.Range || init.headers?.range || '');
      if (!m) throw new Error('Expected Range header');
      const start = Number(m[1]);
      const end = Math.min(fullBytes.byteLength - 1, Number(m[2]));
      const slice = fullBytes.slice(start, end + 1);
      return {
        ok: true,
        status: 206,
        url: 'https://example.test/nobom.csv',
        headers: new Headers({
          'content-range': `bytes ${start}-${end}/${fullBytes.byteLength}`,
          'content-encoding': 'identity',
          'content-type': 'text/csv',
        }),
        async arrayBuffer() {
          return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
        },
      };
    };

    const chunks: any[] = [];
    await loadRemoteCsv(
      {
        url: 'https://example.test/nobom.csv',
        readId: 89,
        editMaxFileSize: 0.05,
        previewChunks: 4,
        previewRows: 5,
      },
      (msg: any) => {
        if (msg.cmd === 'chunk_loaded') chunks.push(msg);
      },
      mockFetch as any
    );

    assert.strictEqual(chunks.length, 4);
    for (const msg of chunks) {
      assert.strictEqual(msg.encoding, 'utf-8', `BOM-less chunk ${msg.chunkId} must not flip to windows-1252`);
      assert.strictEqual(msg.hasBom, false);
    }
    // Verify the final chunk (after the corrupt mid-file slice) still decoded valid UTF-8 cleanly
    const lastDataRow = chunks[3].chunk[chunks[3].chunk.length - 1];
    assert.deepStrictEqual(lastDataRow, ['12345', 'café_value', 'Zürich_city', '9876543210']);
  });

  await test('Worker-mode exportDownload() (_writeToBlobParts) resets legacy chunks on chunk-2 fallback, manages _parseDialectDirty, and _exportAs("csv") catches allowNewlinesOnSave=false', async () => {
    const { csvHandle } = createMockTestHarness({ workerWrites: true });

    const rows = ['id,val'];
    for (let i = 1; i <= 2004; i++) rows.push(`${i},café_${i}`);
    const win1252Bytes = TextCodec.encode(rows.join('\n'), 'windows-1252', false).bytes;
    const blobFile = new Blob([win1252Bytes as BlobPart], { type: 'text/csv' }) as any;
    blobFile.name = 'dl_fallback.csv';
    blobFile.lastModified = Date.now();

    await csvHandle.loadFile(blobFile, null, true);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle.dialect.encoding, 'windows-1252');

    const sheet = getSheet();
    sheet.df.editRange({ xmin: 1, xmax: 1, ymin: 2003, ymax: 2003 }, '🚀_dl');
    csvHandle.updateDialect({ delimiter: ';' });
    assert.strictEqual(csvHandle._parseDialectDirty, true);

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    (URL as any).createObjectURL = (b: Blob) => {
      capturedBlobs.push(b);
      return 'blob:mock-test';
    };
    (URL as any).revokeObjectURL = () => {};

    try {
      await csvHandle.exportDownload();
      assert.strictEqual(capturedBlobs.length, 1, 'exportDownload must emit exactly one final Blob');
      assert.strictEqual(csvHandle._parseDialectDirty, false, 'exportDownload(markSaved=true) must clear _parseDialectDirty');
      assert.strictEqual(csvHandle.dialect.encoding, 'utf-8');

      const outBytes = new Uint8Array(await capturedBlobs[0].arrayBuffer());
      const outText = new TextDecoder('utf-8', { fatal: true }).decode(outBytes);
      const outLines = outText.split('\n');
      assert.strictEqual(outLines.length, 2005, 'resetSink must discard chunk-1 Windows-1252 bytes before UTF-8 restart');
      assert.strictEqual(outLines[1], '1;café_1');
      assert.strictEqual(outLines[2003], '2003;🚀_dl');

      // Non-saving export (markSaved=false) must NOT clear _parseDialectDirty
      csvHandle.updateDialect({ delimiter: '|' });
      assert.strictEqual(csvHandle._parseDialectDirty, true);
      csvHandle.exportDownload(new Blob(['copy']), 'copy.csv', { markSaved: false });
      assert.strictEqual(csvHandle._parseDialectDirty, true, 'exportDownload(markSaved=false) must preserve _parseDialectDirty');

      // _exportAs('csv') must catch allowNewlinesOnSave=false cleanly and return false
      sheet.df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, 'has\nnewline');
      csvHandle.updateDialect({ allowNewlinesOnSave: false });
      assert.strictEqual(csvHandle._exportAs('csv'), false, '_exportAs("csv") must catch newline guard error and return false');
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  await test('Dialect override forwarding parity: reparse(), loadFullFile(), _loadLocalInFullEditMode(), and onReadError() all preserve encoding, delimiter, escapeMode, and preserveQuotedEmpty', async () => {
    const { mockWindow, mockDocument } = createMockTestHarness();
    const posted: Array<{ cmd: string; data: any }> = [];
    const spyWorker = {
      addEventListener() {},
      removeEventListener() {},
      postMessage(payload: { cmd: string; data: any }) {
        posted.push(payload);
      },
    };
    const csvHandle = new CsvHandle({ window: mockWindow, document: mockDocument, worker: spyWorker });
    const localFile = createTestFile('a;b\n1;""\n', 'parity.csv');

    const applyOverrides = () => {
      csvHandle.file = localFile;
      csvHandle.isReadComplete = true;
      csvHandle.isSaving = false;
      csvHandle.updateDialect({
        encoding: 'windows-1252',
        delimiter: ';',
        escapeMode: 'backslash',
        preserveQuotedEmpty: true,
      });
      posted.length = 0;
    };

    const assertDialectForwarded = (label: string, expectedCmd: string) => {
      const cmd = posted.find((c) => c.cmd === expectedCmd);
      assert.ok(cmd, `${label}: expected worker cmd "${expectedCmd}"`);
      assert.strictEqual(cmd.data.encodingOverride, 'windows-1252', `${label}: missing encodingOverride`);
      assert.strictEqual(cmd.data.delimiterOverride, ';', `${label}: missing delimiterOverride`);
      assert.strictEqual(cmd.data.escapeMode, 'backslash', `${label}: missing escapeMode`);
      assert.strictEqual(cmd.data.preserveQuotedEmpty, true, `${label}: missing preserveQuotedEmpty`);
    };

    // 1. reparse()
    applyOverrides();
    await csvHandle.reparse({}, true);
    assertDialectForwarded('reparse()', 'read');

    // 2. loadFullFile() (Tier 1 viewOnly -> Tier 2 indexed)
    applyOverrides();
    csvHandle.viewOnly = true;
    await csvHandle.loadFullFile();
    assertDialectForwarded('loadFullFile()', 'index_local');

    // 3. _loadLocalInFullEditMode() (Tier 2 indexed -> Tier 3 full edit)
    applyOverrides();
    csvHandle.viewOnly = false;
    csvHandle.isIndexedMode = true;
    await csvHandle._loadLocalInFullEditMode();
    assertDialectForwarded('_loadLocalInFullEditMode()', 'read');

    // 4. onReadError() resuming interrupted indexed local read
    applyOverrides();
    csvHandle.isIndexedMode = true;
    csvHandle.isReadComplete = false;
    csvHandle.readId = 10;
    (csvHandle as any)._pendingRemote = { readId: 11, url: 'https://example.test/fail.csv', updateLocation: false };
    csvHandle.onReadError({ readId: 11, url: 'https://example.test/fail.csv', code: 'cors_or_network', message: 'Failed' });
    assertDialectForwarded('onReadError()', 'index_local');
  });

  await test('sourceDelimiter lifecycle: preserves parsed ";" delimiter when Save delimiter changes, updates on save/reparse, and falls back to editable dialect on unsaved sheets', async () => {
    const { mockWindow, mockDocument } = createMockTestHarness();
    const prevHandle = null;
    const mockSheet: any = {
      df: new Dataframe([['eur_usd'], ['1,085'], ['1,092']], { hasHeader: true }),
      hasHeader: true,
      isEditing: false,
      refresh() {},
      setHasHeader(v: boolean) { this.hasHeader = v; this.df.hasHeader = v; },
      loadDataframe(df: Dataframe) { this.df = df; this.hasHeader = df.hasHeader; },
    };
    const prevSheet = getSheet();
    setSheet(mockSheet);
    const csvHandle = new CsvHandle({ window: mockWindow, document: mockDocument, worker: null, workerWrites: false });
    setCsvHandle(csvHandle);
    try {
      // 1. Fresh unsaved sheet follows editable dialect (defaults to ',') and updates live when changed to ';'
      assert.strictEqual(csvHandle.sourceDelimiter, ',');
      assert.strictEqual(getSourceDelimiter(), ',');
      csvHandle.updateDialect({ delimiter: ';' });
      assert.strictEqual(csvHandle.sourceDelimiter, ';');
      assert.strictEqual(getSourceDelimiter(), ';');

      // 2. Hydrating a parsed ';' file pins _parsedDelimiter to ';' even if Save delimiter is switched to ',' before formatting
      csvHandle.file = createTestFile('eur_usd\n1,085\n1,092\n', 'eu.csv');
      csvHandle._hydrateDialectFromWorker({ sep: ';', encoding: 'utf-8', eol: '\n', hasBom: false }, [['eur_usd'], ['1,085']]);
      assert.strictEqual(csvHandle.detectedSeparator, ';');
      assert.strictEqual(csvHandle.sourceDelimiter, ';');
      assert.strictEqual(getSourceDelimiter(), ';');

      csvHandle.updateDialect({ delimiter: ',' });
      assert.strictEqual(csvHandle.detectedSeparator, ',', 'Editable save delimiter switched to comma');
      assert.strictEqual(csvHandle.sourceDelimiter, ';', 'sourceDelimiter must retain parsed ";" until re-parsed or saved');
      assert.strictEqual(getSourceDelimiter(), ';');

      // 3. Re-hydrating after reparse with ',' updates sourceDelimiter to ','
      csvHandle._hydrateDialectFromWorker({ sep: ',', encoding: 'utf-8', eol: '\n', hasBom: false }, [['eur_usd'], ['1,085']]);
      assert.strictEqual(csvHandle.sourceDelimiter, ',');
      assert.strictEqual(getSourceDelimiter(), ',');

      // 4. loadExtractedData with ';' dialect preserves sourceDelimiter === ';'
      (csvHandle as any).loadExtractedData({
        rows: [['eur_usd'], ['1,085']],
        hasHeader: true,
        dialect: { delimiter: ';' },
        title: 'extracted.csv',
      });
      assert.strictEqual(csvHandle.sourceDelimiter, ';');
      assert.strictEqual(getSourceDelimiter(), ';');

      // 5. Saving to disk with ',' dialect updates sourceDelimiter to ','
      const mockFileHandle = createMockFileHandle('eur_usd\n1,085\n', 'converted.csv');
      csvHandle.handle = mockFileHandle;
      csvHandle.updateDialect({ delimiter: ',' });
      assert.strictEqual(csvHandle.sourceDelimiter, ';', 'Before saving, sourceDelimiter stays ";"');
      await csvHandle.save();
      assert.strictEqual(csvHandle.sourceDelimiter, ',', 'After saving as ",", sourceDelimiter updates to ","');
      assert.strictEqual(getSourceDelimiter(), ',');
    } finally {
      setCsvHandle(prevHandle);
      setSheet(prevSheet);
    }
  });

  await test('Unquoted mid-field quotes (15" inch marks) E2E across loadCsv, indexLocalCsv/fetchIndexedBlock (all encodings + RFC "" + backslash + trimUnquoted), and loadCsvViewOnly', async () => {
    // 1. Normal loadCsv streaming on exact user TSV bug report
    const tsvContent = [
      'item_id\tproduct_name\tprice',
      'A1\t15" MacBook Sleeve\t29.99',
      'A2\t27" 4K Studio Monitor\t499.00',
      'A3\tUSB-C Cable\t12.00',
    ].join('\n');
    const loadMsgs: any[] = [];
    await loadCsv(
      { file: createTestFile(tsvContent, 'products.tsv'), readId: 301 },
      (m: any) => loadMsgs.push(m)
    );
    const loadedRows = loadMsgs.filter(m => m.cmd === 'chunk_loaded').flatMap(m => m.chunk);
    assert.strictEqual(loadMsgs.find(m => m.cmd === 'chunk_loaded')?.sep, '\t');
    assert.deepStrictEqual(loadedRows, [
      ['item_id', 'product_name', 'price'],
      ['A1', '15" MacBook Sleeve', '29.99'],
      ['A2', '27" 4K Studio Monitor', '499.00'],
      ['A3', 'USB-C Cable', '12.00'],
    ]);

    // 2. Tier 2 indexLocalCsv + fetchIndexedBlock: unquoted 15", RFC "" inside multiline quotes, stray " after close, across UTF-8, UTF-16LE, UTF-16BE, Shift_JIS, GB18030
    const indexedLines = [
      'id\tproduct\tprice',
      'A1\t15" MacBook Sleeve\t29.99',
      'A2\t"He said ""Hello,\nWorld"""\t100.00',
      'A3\t27" 4K Studio Monitor\t499.00',
      'A4\t"Pro" 15" Dock\t89.00',
      'A5\tMonitor 24"\t249.00',
      'A6\t"Empty ""quote""\r\nRow 2"\t10.00',
      'A7\tCable 6\'2"\t12.00',
      'A8\t"Line A\nLine B"\t50.00',
      'A9\tSingle 32" Display\t799.00',
      'A10\tFinal Row\t1.00',
    ];
    const indexedCsv = indexedLines.join('\r\n') + '\r\n';
    const expectedIndexed = new CsvParser({ delimiter: '\t' }).parse(indexedCsv);
    assert.strictEqual(expectedIndexed.length, 11);

    for (const [encIdx, enc] of (['utf-8', 'utf-16le', 'utf-16be', 'shift_jis', 'gb18030'] as const).entries()) {
      const encoded = TextCodec.encode(indexedCsv, enc, enc.startsWith('utf-16'));
      const blob = new Blob([encoded.bytes as BlobPart], { type: 'text/tab-separated-values' }) as any;
      blob.name = `indexed-${enc}.tsv`;
      blob.lastModified = Date.now();

      const msgs: any[] = [];
      const readId = 310 + encIdx;
      await indexLocalCsv(
        { file: blob, readId, stride: 4, encodingOverride: enc, delimiterOverride: '\t' },
        (m: any) => msgs.push(m)
      );
      const ready = msgs.find(m => m.cmd === 'index_ready');
      const complete = msgs.find(m => m.cmd === 'index_complete');
      assert.ok(ready && complete, `${enc}: must emit index_ready and index_complete`);
      assert.strictEqual(complete.totalRows, 11, `${enc}: totalRows must be 11`);
      assert.strictEqual(complete.colCount, 3, `${enc}: colCount must be 3`);

      const reconstructed: string[][] = [...ready.firstBlockRows];
      for (let blk = 1; blk < complete.indexedBlocks; blk++) {
        const blkMsgs: any[] = [];
        await fetchIndexedBlock({ readId, blockIndex: blk }, (m: any) => blkMsgs.push(m));
        const loaded = blkMsgs.find(m => m.cmd === 'block_loaded');
        assert.ok(loaded, `${enc}: block ${blk} must load`);
        reconstructed.push(...loaded.rows);
      }
      assert.deepStrictEqual(reconstructed, expectedIndexed, `${enc}: indexed blocks must match CsvParser 100%`);
    }

    // 3. indexLocalCsv with trimUnquoted=true + escapeMode=backslash mixing leading spaces before quotes, escaped quotes, and unquoted inch marks
    const bsTrimCsv = [
      'id,label,note',
      '1,  15" Monitor  ,ok',
      '2,  "quoted \\"val\\"\nline2"  ,done',
      '3,  "path\\\\",after_bs',
      '4,27" Display,  "a""b\nc"  ',
      '5,\\"escaped_start\\",end',
      '6,plain,row',
    ].join('\n') + '\n';
    const expectedBsTrim = new CsvParser({ delimiter: ',', trimUnquotedWhitespace: true, escapeMode: 'backslash' }).parse(bsTrimCsv);
    const bsMsgs: any[] = [];
    await indexLocalCsv(
      { file: createTestFile(bsTrimCsv, 'bs-trim.csv'), readId: 320, stride: 2, trimUnquoted: true, escapeMode: 'backslash' },
      (m: any) => bsMsgs.push(m)
    );
    const bsComplete = bsMsgs.find(m => m.cmd === 'index_complete');
    const bsReady = bsMsgs.find(m => m.cmd === 'index_ready');
    assert.strictEqual(bsComplete?.totalRows, 7);
    const bsAll: string[][] = [...bsReady.firstBlockRows];
    for (let blk = 1; blk < bsComplete.indexedBlocks; blk++) {
      const bm: any[] = [];
      await fetchIndexedBlock({ readId: 320, blockIndex: blk }, (m: any) => bm.push(m));
      bsAll.push(...bm.find(m => m.cmd === 'block_loaded').rows);
    }
    assert.deepStrictEqual(bsAll, expectedBsTrim, 'Indexed backslash+trimUnquoted blocks must match CsvParser');

    // 4. Tier 1 View-Only sampled preview (loadCsvViewOnly -> parseJumpedPreviewSlice / CsvParser.endedInQuotes):
    // Unpaired 15" in middle jumped chunks AND in the EOF tail chunk must NOT trigger false unbalancedA quote prepending
    const bigLines: string[] = ['item_id\tproduct_name\tprice'];
    for (let i = 1; i <= 4000; i++) {
      const name = (i % 500 === 0 || i === 3998)
        ? `${15 + (i % 10)}" Monitor Model ${i} — Extra Padding For Large Slice`
        : `Standard Cable Item ${i} — Padding Text For Multi-Chunk Sampling`;
      bigLines.push(`A${i}\t${name}\t${(i % 100).toFixed(2)}`);
    }
    const bigTsv = bigLines.join('\n') + '\n';
    const previewMsgs: any[] = [];
    await loadCsvViewOnly(
      { file: createTestFile(bigTsv, 'big-inches.tsv'), readId: 330, previewChunks: 4, previewRows: 5 },
      (m: any) => previewMsgs.push(m)
    );
    const previewChunks = previewMsgs.filter(m => m.cmd === 'chunk_loaded');
    assert.ok(previewChunks.length >= 2, 'Should emit multiple sampled preview chunks');
    assert.strictEqual(previewChunks[0].sep, '\t');
    const lastChunkRows: string[][] = previewChunks[previewChunks.length - 1].chunk;
    const row3998 = lastChunkRows.find(r => r[0] === 'A3998');
    assert.ok(row3998, 'EOF preview chunk must contain intact row A3998');
    assert.strictEqual(row3998.length, 3, 'Row A3998 with unpaired inch mark must have 3 columns');
    assert.ok(row3998[1].includes('" Monitor Model 3998'), 'Inch mark in EOF preview row must be preserved verbatim');
    assert.ok(
      lastChunkRows.every(r => r.length === 3 && !r[0].includes('\n')),
      'No rows in EOF preview chunk should be swallowed or corrupted by unpaired inch marks'
    );

    // 5. EOF jumped preview landing 1 line before closing quote of a >500 KB multiline quoted field
    //    followed by fewer intact rows than previewRows must still drop the broken trailing quote fragment
    const hugeMultilineEof = 'id,bio,city\n'
      + '1,normal,Boston\n'.repeat(1000)
      + '2,"start\n' + 'x'.repeat(550000) + '\nend of bio",Paris\n'
      + '3,Alice,London\n4,Bob,Berlin\n5,Carol,Madrid\n6,Dan,Rome\n7,Eve,Oslo\n';
    const eofFragMsgs: any[] = [];
    await loadCsvViewOnly(
      { file: createTestFile(hugeMultilineEof, 'eof-multiline-frag.csv'), readId: 331, previewChunks: 2, previewRows: 8 },
      (m: any) => { if (m.cmd === 'chunk_loaded') eofFragMsgs.push(m); }
    );
    assert.strictEqual(eofFragMsgs.length, 2);
    assert.deepStrictEqual(eofFragMsgs[1].chunk, [
      [PREVIEW_GAP_CELL, PREVIEW_GAP_CELL, PREVIEW_GAP_CELL],
      ['3', 'Alice', 'London'],
      ['4', 'Bob', 'Berlin'],
      ['5', 'Carol', 'Madrid'],
      ['6', 'Dan', 'Rome'],
      ['7', 'Eve', 'Oslo'],
    ]);
  });

  await test('Late non-UTF-8 detection (Issue #12): Remote O(1) Range Preview & Local View-Only auto-switch to Windows-1252 after pure ASCII prefix while respecting explicit UTF-8 override', async () => {
    // 1. Remote O(1) Range Preview (~220 KB): first >105 KB (2,600 rows) is pure ASCII, rest is Windows-1252
    const header = 'id,city,name,amount\n';
    const asciiRow = '1001,Boston,John Smith,100.00\n'; // 30 bytes -> 3,600 rows = 108 KB pure ASCII
    const winRow = '2501,Montréal,François Müller,150.00 €\n';
    const remoteText = header + asciiRow.repeat(3600) + winRow.repeat(3600);
    const remoteEncoded = TextCodec.encode(remoteText, 'windows-1252', false);
    assert.strictEqual(remoteEncoded.fallbackUsed, false);
    const remoteBytes = remoteEncoded.bytes;
    // Verify initial 64 KB window is 100% pure ASCII
    for (let i = 0; i < 65536; i++) {
      assert.ok(remoteBytes[i] < 0x80, `Expected pure ASCII in first 64 KB (byte ${i} = ${remoteBytes[i]})`);
    }

    const mockFetch = async (_url: string, init: any = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'HEAD') {
        return {
          ok: true,
          status: 200,
          url: 'https://example.test/late-win1252.csv',
          headers: new Headers({
            'content-length': String(remoteBytes.byteLength),
            'accept-ranges': 'bytes',
            'content-encoding': 'identity',
            'content-type': 'text/csv',
          }),
        };
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(init.headers?.Range || init.headers?.range || '');
      if (!m) throw new Error('Expected Range header');
      const start = Number(m[1]);
      const end = Math.min(remoteBytes.byteLength - 1, Number(m[2]));
      const slice = remoteBytes.slice(start, end + 1);
      return {
        ok: true,
        status: 206,
        url: 'https://example.test/late-win1252.csv',
        headers: new Headers({
          'content-range': `bytes ${start}-${end}/${remoteBytes.byteLength}`,
          'content-encoding': 'identity',
          'content-type': 'text/csv',
        }),
        async arrayBuffer() {
          return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
        },
      };
    };

    const remoteChunks: any[] = [];
    await loadRemoteCsv(
      {
        url: 'https://example.test/late-win1252.csv',
        readId: 340,
        editMaxFileSize: 0.05,
        previewChunks: 4,
        previewRows: 5,
      },
      (m: any) => { if (m.cmd === 'chunk_loaded') remoteChunks.push(m); },
      mockFetch as any
    );

    assert.strictEqual(remoteChunks.length, 4, 'Remote preview should emit all 4 chunks');
    assert.deepStrictEqual(remoteChunks[0].chunk[0], ['id', 'city', 'name', 'amount']);
    assert.deepStrictEqual(remoteChunks[0].chunk[1], ['1001', 'Boston', 'John Smith', '100.00']);
    for (const msg of remoteChunks) {
      for (const row of msg.chunk) {
        for (const cell of row) {
          assert.ok(!cell.includes('\uFFFD'), `Remote chunk ${msg.chunkId} must not contain mojibake: ${cell}`);
        }
      }
    }
    const remoteLast = remoteChunks[remoteChunks.length - 1];
    assert.strictEqual(remoteLast.encoding, 'windows-1252', 'Remote preview must update encoding to windows-1252');
    assert.strictEqual(remoteLast.hasBom, false);
    assert.deepStrictEqual(
      remoteLast.chunk[remoteLast.chunk.length - 1],
      ['2501', 'Montréal', 'François Müller', '150.00 €']
    );

    // Explicit encodingOverride='utf-8' must remain locked to utf-8 (no auto-fallback)
    const overrideChunks: any[] = [];
    await loadRemoteCsv(
      {
        url: 'https://example.test/late-win1252.csv',
        readId: 341,
        editMaxFileSize: 0.05,
        previewChunks: 4,
        previewRows: 5,
        encodingOverride: 'utf-8',
      },
      (m: any) => { if (m.cmd === 'chunk_loaded') overrideChunks.push(m); },
      mockFetch as any
    );
    assert.strictEqual(overrideChunks.length, 4);
    for (const msg of overrideChunks) {
      assert.strictEqual(msg.encoding, 'utf-8', 'Explicit encodingOverride=utf-8 must not auto-fallback');
    }

    // 2. Local View-Only Preview (>500 KB pure ASCII prefix spanning entire Chunk 1, then Windows-1252)
    const localAsciiPrefix = TextCodec.encode(header + asciiRow.repeat(20000), 'windows-1252', false).bytes; // ~600 KB
    const localWinSuffix = TextCodec.encode(winRow.repeat(16000), 'windows-1252', false).bytes; // ~624 KB
    const localCombined = new Uint8Array(localAsciiPrefix.byteLength + localWinSuffix.byteLength);
    localCombined.set(localAsciiPrefix, 0);
    localCombined.set(localWinSuffix, localAsciiPrefix.byteLength);
    const localBlob = new Blob([localCombined as BlobPart], { type: 'text/csv' }) as any;
    localBlob.name = 'late-viewonly.csv';
    localBlob.lastModified = Date.now();

    const viewChunks: any[] = [];
    await loadCsvViewOnly(
      { file: localBlob, readId: 342, previewChunks: 4, previewRows: 5 },
      (m: any) => { if (m.cmd === 'chunk_loaded') viewChunks.push(m); }
    );
    assert.strictEqual(viewChunks.length, 4);
    for (const msg of viewChunks) {
      for (const row of msg.chunk) {
        for (const cell of row) {
          assert.ok(!cell.includes('\uFFFD'), `View-only chunk ${msg.chunkId} must not contain mojibake: ${cell}`);
        }
      }
    }
    const viewLast = viewChunks[viewChunks.length - 1];
    assert.strictEqual(viewLast.encoding, 'windows-1252', 'View-only preview must update encoding to windows-1252');
    assert.deepStrictEqual(
      viewLast.chunk[viewLast.chunk.length - 1],
      ['2501', 'Montréal', 'François Müller', '150.00 €']
    );
  });

  await test('Late non-UTF-8 detection (Issue #12): Load Full File (indexLocalCsv + fetchIndexedBlock + CsvHandle) detects Windows-1252, Shift_JIS (0x5C trail), and slice-boundary 0xC3 after >2 MB ASCII prefix', async () => {
    const SLICE_BYTES = 2 * 1024 * 1024;
    const encUtf8 = new TextEncoder();

    // 1. Windows-1252 past 2 MB INDEX_SLICE_BYTES boundary — full CsvHandle.readIndexed end-to-end
    const header = 'id,city,name,amount\n';
    const asciiRow = '1001,Boston,John Smith,100.00\n'; // 30 bytes
    const asciiCount = Math.ceil((SLICE_BYTES + 4096) / asciiRow.length); // > 2 MB pure ASCII
    const winTailRows = [
      '90001,Montréal,François Müller,150.00 €',
      '90002,Genève,Chloé Noël,249.50 €',
      '90003,Zürich,Jürgen Weiß,99.00 €',
    ];
    const asciiPrefixBytes = encUtf8.encode(header + asciiRow.repeat(asciiCount));
    assert.ok(asciiPrefixBytes.byteLength > SLICE_BYTES, 'ASCII prefix must exceed 2 MB INDEX_SLICE_BYTES');
    const winTailBytes = TextCodec.encode(winTailRows.join('\n') + '\n', 'windows-1252', false).bytes;
    const fullWinBytes = new Uint8Array(asciiPrefixBytes.byteLength + winTailBytes.byteLength);
    fullWinBytes.set(asciiPrefixBytes, 0);
    fullWinBytes.set(winTailBytes, asciiPrefixBytes.byteLength);

    const winBlob = new Blob([fullWinBytes as BlobPart], { type: 'text/csv' }) as any;
    winBlob.name = 'large-late-win1252.csv';
    winBlob.lastModified = Date.now();

    const { csvHandle } = createMockTestHarness();
    csvHandle.readIndexed(winBlob);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.dialect.encoding, 'windows-1252', 'CsvHandle must sync late-detected windows-1252 encoding');
    assert.strictEqual(csvHandle.dialect.hasBom, false);
    const totalExpectedRows = 1 + asciiCount + winTailRows.length;
    const lastBlockIndex = Math.floor((totalExpectedRows - 1) / 64);
    const tailBlockMsgs: any[] = [];
    await fetchIndexedBlock({ readId: csvHandle.readId, blockIndex: lastBlockIndex }, (m: any) => tailBlockMsgs.push(m));
    const tailLoaded = tailBlockMsgs.find(m => m.cmd === 'block_loaded');
    assert.ok(tailLoaded, 'Final indexed block must load');
    assert.strictEqual(tailLoaded.encoding, 'windows-1252');
    for (const row of tailLoaded.rows) {
      for (const cell of row) {
        assert.ok(!cell.includes('\uFFFD'), `Indexed block must not contain mojibake: ${cell}`);
      }
    }
    assert.deepStrictEqual(tailLoaded.rows.slice(-3), [
      ['90001', 'Montréal', 'François Müller', '150.00 €'],
      ['90002', 'Genève', 'Chloé Noël', '249.50 €'],
      ['90003', 'Zürich', 'Jürgen Weiß', '99.00 €'],
    ]);

    // 2. Shift_JIS with '表' (0x95 0x5C trail backslash before '"') under escapeMode='backslash' appearing AFTER 2 MB pure ASCII
    const sjisTailCsv = [
      '"表","1行目\n2行目",東京',
      '"能","C:\\\\Temp",大阪',
      '"表","終端\\"引用",札幌',
    ].join('\r\n') + '\r\n';
    const sjisTailEncoded = TextCodec.encode(sjisTailCsv, 'shift_jis', false);
    assert.strictEqual(sjisTailEncoded.fallbackUsed, false);
    const sjisAsciiHeader = 'name,desc,city\r\n';
    const sjisAsciiRow = 'alpha,plain,Boston\r\n'; // 20 bytes
    const sjisAsciiCount = Math.ceil((SLICE_BYTES + 2048) / sjisAsciiRow.length);
    const sjisPrefixBytes = encUtf8.encode(sjisAsciiHeader + sjisAsciiRow.repeat(sjisAsciiCount));
    const fullSjisBytes = new Uint8Array(sjisPrefixBytes.byteLength + sjisTailEncoded.bytes.byteLength);
    fullSjisBytes.set(sjisPrefixBytes, 0);
    fullSjisBytes.set(sjisTailEncoded.bytes, sjisPrefixBytes.byteLength);

    const sjisBlob = new Blob([fullSjisBytes as BlobPart], { type: 'text/csv' }) as any;
    sjisBlob.name = 'large-late-sjis.csv';
    sjisBlob.lastModified = Date.now();

    const sjisMsgs: any[] = [];
    await indexLocalCsv(
      { file: sjisBlob, readId: 350, stride: 64, escapeMode: 'backslash' },
      (m: any) => sjisMsgs.push(m)
    );
    const sjisComplete = sjisMsgs.find(m => m.cmd === 'index_complete');
    assert.ok(sjisComplete, 'Shift_JIS index_complete must fire');
    assert.strictEqual(sjisComplete.encoding, 'shift_jis', 'Indexer must flip to shift_jis before scanning Slice 1');
    const sjisExpectedTotalRows = 1 + sjisAsciiCount + 3;
    assert.strictEqual(sjisComplete.totalRows, sjisExpectedTotalRows, 'Shift_JIS 0x5C trail byte must not corrupt row checkpoints');

    const sjisLastBlockIdx = sjisComplete.indexedBlocks - 1;
    const sjisBlockMsgs: any[] = [];
    await fetchIndexedBlock({ readId: 350, blockIndex: sjisLastBlockIdx }, (m: any) => sjisBlockMsgs.push(m));
    const sjisBlock = sjisBlockMsgs.find(m => m.cmd === 'block_loaded');
    assert.ok(sjisBlock);
    assert.deepStrictEqual(sjisBlock.rows.slice(-3), [
      ['表', '1行目\n2行目', '東京'],
      ['能', 'C:\\Temp', '大阪'],
      ['表', '終端"引用', '札幌'],
    ]);

    // 3. Slice-boundary 0xC3 at exact last byte of Slice 0 (SLICE_BYTES - 1):
    //    (a) followed by 0x20 on Slice 1 -> Windows-1252 'Ã '
    //    (b) followed by 0xA9 on Slice 1 -> UTF-8 'é'
    const makeBoundaryFile = (nextByte: number) => {
      const hdr = 'k,v\n'; // 4 bytes
      const padLine = 'a,0123456789abcdef\n'; // 19 bytes
      const prefixTarget = SLICE_BYTES - 3; // leave room for 'x,' + 0xC3 ending at SLICE_BYTES - 1
      const reps = Math.floor((prefixTarget - hdr.length) / padLine.length);
      const baseStr = hdr + padLine.repeat(reps);
      const gap = prefixTarget - baseStr.length;
      const fillerRow = gap > 0 ? ('z'.repeat(Math.max(0, gap - 1)) + '\n') : '';
      const preSlice = encUtf8.encode(baseStr + fillerRow + 'x,');
      assert.strictEqual(preSlice.byteLength, SLICE_BYTES - 1, '0xC3 must sit at exact byte SLICE_BYTES - 1');
      const tail = new Uint8Array([0xc3, nextByte, ...encUtf8.encode('end\n')]);
      const combined = new Uint8Array(preSlice.byteLength + tail.byteLength);
      combined.set(preSlice, 0);
      combined.set(tail, preSlice.byteLength);
      const blob = new Blob([combined as BlobPart], { type: 'text/csv' }) as any;
      blob.name = `boundary-${nextByte.toString(16)}.csv`;
      blob.lastModified = Date.now();
      return blob;
    };

    // (a) 0xC3 | 0x20 -> Windows-1252 'Ã end'
    const winBoundaryMsgs: any[] = [];
    await indexLocalCsv(
      { file: makeBoundaryFile(0x20), readId: 351, stride: 64 },
      (m: any) => winBoundaryMsgs.push(m)
    );
    const winBoundaryComplete = winBoundaryMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(winBoundaryComplete?.encoding, 'windows-1252', '0xC3|0x20 across slice boundary must resolve to windows-1252');
    const winBoundaryBlock: any[] = [];
    await fetchIndexedBlock({ readId: 351, blockIndex: winBoundaryComplete.indexedBlocks - 1 }, (m: any) => winBoundaryBlock.push(m));
    assert.deepStrictEqual(winBoundaryBlock[0].rows[winBoundaryBlock[0].rows.length - 1], ['x', 'Ã end']);

    // (b) 0xC3 | 0xA9 -> UTF-8 'éend'
    const utf8BoundaryMsgs: any[] = [];
    await indexLocalCsv(
      { file: makeBoundaryFile(0xa9), readId: 352, stride: 64 },
      (m: any) => utf8BoundaryMsgs.push(m)
    );
    const utf8BoundaryComplete = utf8BoundaryMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(utf8BoundaryComplete?.encoding, 'utf-8', '0xC3|0xA9 across slice boundary must stay utf-8');
    const utf8BoundaryBlock: any[] = [];
    await fetchIndexedBlock({ readId: 352, blockIndex: utf8BoundaryComplete.indexedBlocks - 1 }, (m: any) => utf8BoundaryBlock.push(m));
    assert.deepStrictEqual(utf8BoundaryBlock[0].rows[utf8BoundaryBlock[0].rows.length - 1], ['x', 'éend']);
  });

  await test('4-Byte GB18030 E2E: Open, edit with 4-byte chars, save without UTF-8 fallback, reopen, and index large files with late GB18030 detection', async () => {
    // 1. Open -> edit -> save -> reopen a GB18030 CSV containing 2-byte Hanzi + 4-byte BMP & supplementary chars
    const initialCsv = '姓名,品牌,金额,备注\r\n张三,Acme™,€150—¥200,䶵𠮷🚀\r\n李四,普通,£99,北京\r\n';
    const initialEncoded = TextCodec.encode(initialCsv, 'gb18030', false);
    assert.strictEqual(initialEncoded.fallbackUsed, false);

    let diskBytes = new Uint8Array(initialEncoded.bytes);
    const binaryHandle: any = {
      kind: 'file',
      name: 'gb18030_4byte.csv',
      async getFile() {
        const blob = new Blob([diskBytes as BlobPart], { type: 'text/csv' }) as any;
        blob.name = 'gb18030_4byte.csv';
        blob.lastModified = Date.now();
        return blob;
      },
      async createWritable() {
        const parts: Uint8Array[] = [];
        return {
          async write(chunk: Uint8Array | string) {
            parts.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk));
          },
          async close() {
            const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
            const merged = new Uint8Array(total);
            let off = 0;
            for (const p of parts) {
              merged.set(p, off);
              off += p.byteLength;
            }
            diskBytes = merged;
          },
        };
      },
    };

    const { csvHandle } = createMockTestHarness();
    await csvHandle.launchFile(binaryHandle);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.dialect.encoding, 'gb18030', 'GB18030 file with 4-byte chars must open as gb18030');
    assert.deepStrictEqual(getSheet().df.data[0], ['姓名', '品牌', '金额', '备注']);
    assert.deepStrictEqual(getSheet().df.data[1], ['张三', 'Acme™', '€150—¥200', '䶵𠮷🚀']);

    // Edit cell to add more 4-byte BMP & supplementary characters and save
    getSheet().df.editRange({ xmin: 3, xmax: 3, ymin: 2, ymax: 2 }, '©📊𠀀€—');
    await csvHandle.save();

    assert.strictEqual(csvHandle.dialect.encoding, 'gb18030', 'Saving GB18030 with 4-byte chars must NOT convert to UTF-8');
    const savedDecoded = new TextDecoder('gb18030', { fatal: true }).decode(diskBytes);
    assert.ok(savedDecoded.includes('©📊𠀀€—'), 'Saved GB18030 bytes must decode cleanly with fatal gb18030 decoder');

    // Reopen saved bytes from scratch to verify round-trip detection + decoding
    const { csvHandle: reopenHandle } = createMockTestHarness();
    await reopenHandle.launchFile(binaryHandle);
    await waitForReadComplete(reopenHandle);
    assert.strictEqual(reopenHandle.dialect.encoding, 'gb18030');
    assert.deepStrictEqual(getSheet().df.data[1], ['张三', 'Acme™', '€150—¥200', '䶵𠮷🚀']);
    assert.deepStrictEqual(getSheet().df.data[2], ['李四', '普通', '£99', '©📊𠀀€—']);

    // 2. Indexed large-file streaming (indexLocalCsv + fetchIndexedBlock):
    //    >2 MB pure-ASCII prefix followed by GB18030 with 2-byte 0x5C trail ('丄') + 4-byte chars under escapeMode='backslash'
    const SLICE_BYTES = 2 * 1024 * 1024;
    const asciiHeader = 'name,note,city\n';
    const asciiRow = 'alpha,plain_ascii,Boston\n'; // 25 bytes
    const asciiCount = Math.ceil((SLICE_BYTES + 2048) / asciiRow.length);
    const asciiPrefix = new TextEncoder().encode(asciiHeader + asciiRow.repeat(asciiCount));
    const gbTailCsv = [
      '"丄","🚀 品牌™\n第二行",北京',
      '"𠮷田","© 䶵 \\"引用\\"",上海',
    ].join('\n') + '\n';
    const gbTailEnc = TextCodec.encode(gbTailCsv, 'gb18030', false);
    assert.strictEqual(gbTailEnc.fallbackUsed, false);

    const bigGbBytes = new Uint8Array(asciiPrefix.byteLength + gbTailEnc.bytes.byteLength);
    bigGbBytes.set(asciiPrefix, 0);
    bigGbBytes.set(gbTailEnc.bytes, asciiPrefix.byteLength);
    const bigGbBlob = new Blob([bigGbBytes as BlobPart], { type: 'text/csv' }) as any;
    bigGbBlob.name = 'large-late-gb18030-4byte.csv';
    bigGbBlob.lastModified = Date.now();

    const gbMsgs: any[] = [];
    await indexLocalCsv(
      { file: bigGbBlob, readId: 360, stride: 64, escapeMode: 'backslash' },
      (m: any) => gbMsgs.push(m)
    );
    const gbComplete = gbMsgs.find(m => m.cmd === 'index_complete');
    assert.ok(gbComplete, 'GB18030 index_complete must fire');
    assert.strictEqual(gbComplete.encoding, 'gb18030', 'Late detection must resolve 4-byte GB18030 past 2 MB ASCII prefix');
    assert.strictEqual(gbComplete.totalRows, 1 + asciiCount + 2);

    const gbBlockMsgs: any[] = [];
    await fetchIndexedBlock({ readId: 360, blockIndex: gbComplete.indexedBlocks - 1 }, (m: any) => gbBlockMsgs.push(m));
    assert.deepStrictEqual(gbBlockMsgs[0].rows.slice(-2), [
      ['丄', '🚀 品牌™\n第二行', '北京'],
      ['𠮷田', '© 䶵 "引用"', '上海'],
    ]);
  });

  await test('Big-Data & Database Ecosystem E2E: RFC 4180 defaults, MySQL, PostgreSQL Auto, Spark, Snowflake, Hive, Excel sep=, Pandas comments, and POSIX EOF', async () => {
    // 1. Verify global defaults strictly conform to RFC 4180 and openPickerOptions includes .dat/.psv/.txt/.tab/.dsv/.log
    const { csvHandle: defHandle } = createMockTestHarness();
    const def = CsvHandle.getDefaultDialect();
    assert.strictEqual(def.encoding, 'utf-8');
    assert.strictEqual(def.delimiter, ',');
    assert.strictEqual(def.quoteChar, '"');
    assert.strictEqual(def.escapeMode, 'rfc');
    assert.strictEqual(def.nullToken, '');
    assert.strictEqual(def.commentChar, '');
    assert.strictEqual(def.parseSepDirective, false);
    assert.strictEqual(def.preserveQuotedEmpty, false);
    assert.strictEqual(def.lineTerminator, '\r\n');
    assert.strictEqual(def.trailingNewline, false);
    assert.strictEqual(def.hasBom, false);
    assert.strictEqual(def.allowNewlinesOnSave, true);
    assert.strictEqual(CsvHandle.openPickerOptions.excludeAcceptAllOption, false);
    const acceptedExts = Object.values(CsvHandle.openPickerOptions.types[0].accept).flat();
    for (const ext of ['.csv', '.tsv', '.tab', '.txt', '.dat', '.psv', '.dsv', '.log']) {
      assert.ok(acceptedExts.includes(ext), `openPickerOptions must accept ${ext}`);
    }
    // Verify legacy boolean coercion on settings.preserveQuotedEmpty and empty quoteChar setting
    (settings as any).preserveQuotedEmpty = true;
    assert.strictEqual(settings.preserveQuotedEmpty, 'on');
    (settings as any).preserveQuotedEmpty = false;
    assert.strictEqual(settings.preserveQuotedEmpty, 'off');
    settings.quoteChar = '';
    assert.strictEqual(settings.quoteChar, '');
    settings.quoteChar = '"';
    assert.strictEqual(defHandle.dialect.quoteChar, '"');

    // 2. MySQL E2E: backslash_c + nullToken=\N + preserveQuotedEmpty + unquoted \<LF> across loadCsv, save, and indexLocalCsv
    const mysqlRaw = 'id,nullable,empty,lit,note\n1,\\N,,"\\N",line1\\\nline2\n2,a,\\N,\\\\N,tab\\there\n';
    const { csvHandle: mysqlHandle } = createMockTestHarness();
    settings.escapeMode = 'backslash_c';
    settings.nullToken = '\\N';
    settings.preserveQuotedEmpty = 'on';
    const mysqlFileHandle = createMockFileHandle(mysqlRaw, 'mysql_dump.csv');
    await mysqlHandle.launchFile(mysqlFileHandle);
    await waitForReadComplete(mysqlHandle);
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'nullable', 'empty', 'lit', 'note'],
      ['1', '', QUOTED_EMPTY_CELL, '\\N', 'line1\nline2'],
      ['2', 'a', '', '\\N', 'tab\there'],
    ]);
    await mysqlHandle.save();
    assert.strictEqual(
      mysqlFileHandle.getWrittenContent(),
      'id,nullable,empty,lit,note\n1,\\N,"",\\\\N,line1\\nline2\n2,a,\\N,\\\\N,tab\\there'
    );
    const mysqlIdxMsgs: any[] = [];
    await indexLocalCsv(
      { file: await mysqlFileHandle.getFile(), readId: 401, stride: 2, escapeMode: 'backslash_c', nullToken: '\\N', preserveQuotedEmpty: true },
      (m: any) => mysqlIdxMsgs.push(m)
    );
    const mysqlIdxComplete = mysqlIdxMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(mysqlIdxComplete.totalRows, 3);

    // 3. PostgreSQL Auto mode: resolves true on mixed ,,"", false on QUOTE_ALL
    const pgFile = createMockFileHandle('id,null_col,empty_col\n1,,""\n2,"",ok\n', 'pg_auto.csv');
    const { csvHandle: pgHandle } = createMockTestHarness();
    settings.preserveQuotedEmpty = 'auto';
    await pgHandle.launchFile(pgFile);
    await waitForReadComplete(pgHandle);
    assert.strictEqual(pgHandle.dialect.preserveQuotedEmpty, true, 'Auto must detect PostgreSQL ,"",');
    assert.deepStrictEqual(getSheet().df.data[1], ['1', '', QUOTED_EMPTY_CELL]);

    const quoteAllFile = createMockFileHandle('"id","a","b"\n"1","","x"\n"2","y","z"\n', 'quote_all.csv');
    const { csvHandle: qaHandle } = createMockTestHarness();
    settings.preserveQuotedEmpty = 'auto';
    await qaHandle.launchFile(quoteAllFile);
    await waitForReadComplete(qaHandle);
    assert.strictEqual(qaHandle.dialect.preserveQuotedEmpty, false, 'Auto must stay false on QUOTE_ALL files');
    assert.deepStrictEqual(getSheet().df.data[1], ['1', '', 'x']);

    // 4. Spark (structural backslash preserving Windows paths) & Snowflake (single quotes + classifyCell)
    const { csvHandle: sparkHandle } = createMockTestHarness();
    settings.escapeMode = 'backslash';
    const sparkFile = createMockFileHandle('id,path,quote\n1,"C:\\new_reports\\table.csv","He said \\"Hi\\""\n', 'spark.csv');
    await sparkHandle.launchFile(sparkFile);
    await waitForReadComplete(sparkHandle);
    assert.deepStrictEqual(getSheet().df.data[1], ['1', 'C:\\new_reports\\table.csv', 'He said "Hi"']);

    const { csvHandle: sfHandle } = createMockTestHarness();
    settings.quoteChar = "'";
    settings.escapeMode = 'backslash';
    const sfFile = createMockFileHandle("id,name\n1,'O\\'Brien, Jr.'\n", 'snowflake.csv');
    await sfHandle.launchFile(sfFile);
    await waitForReadComplete(sfHandle);
    assert.deepStrictEqual(getSheet().df.data[1], ['1', "O'Brien, Jr."]);
    assert.strictEqual(classifyCell("O'Brien", { activeSep: ',', quoteChar: "'", escapeMode: 'rfc', highlightNonCompliant: true }), 'non-compliant');
    assert.strictEqual(classifyCell('15" Monitor', { activeSep: '\x01', quoteChar: '', escapeMode: 'backslash_c', highlightNonCompliant: true }), '');

    // 5. Hive Ctrl-A (\x01) auto-detection + quoteChar='' + nullToken='\N' + backslash_c
    const { csvHandle: hiveHandle } = createMockTestHarness();
    settings.quoteChar = '';
    settings.escapeMode = 'backslash_c';
    settings.nullToken = '\\N';
    const hiveRaw = 'id\x01desc\x01opt\n1\x0115" Monitor\x01\\N\n2\x01line1\\nline2\x01ok\n';
    const hiveFile = createMockFileHandle(hiveRaw, 'hive_export.dat');
    await hiveHandle.launchFile(hiveFile);
    await waitForReadComplete(hiveHandle);
    assert.strictEqual(hiveHandle.dialect.delimiter, '\x01', 'Hive Ctrl-A delimiter must auto-detect');
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'desc', 'opt'],
      ['1', '15" Monitor', ''],
      ['2', 'line1\nline2', 'ok'],
    ]);

    // 6. Excel sep=; directive across loadCsv, loadCsvViewOnly, and indexLocalCsv (with BOM)
    const sepRaw = '\uFEFFsep=;\r\nid;name;city\r\n1;Alice;Paris\r\n2;Bob;Lyon\r\n';
    const { csvHandle: sepHandle } = createMockTestHarness();
    settings.parseSepDirective = true;
    const sepFile = createMockFileHandle(sepRaw, 'excel_sep.csv');
    await sepHandle.launchFile(sepFile);
    await waitForReadComplete(sepHandle);
    assert.strictEqual(sepHandle.dialect.delimiter, ';');
    assert.deepStrictEqual(getSheet().df.data, [
      ['id', 'name', 'city'],
      ['1', 'Alice', 'Paris'],
      ['2', 'Bob', 'Lyon'],
    ]);

    const sepIdxMsgs: any[] = [];
    await indexLocalCsv(
      { file: await sepFile.getFile(), readId: 402, stride: 2, parseSepDirective: true },
      (m: any) => sepIdxMsgs.push(m)
    );
    const sepIdxReady = sepIdxMsgs.find(m => m.cmd === 'index_ready');
    const sepIdxComplete = sepIdxMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(sepIdxReady.sep, ';');
    assert.deepStrictEqual(sepIdxReady.firstBlockRows, [['id', 'name', 'city'], ['1', 'Alice', 'Paris']]);
    assert.strictEqual(sepIdxComplete.totalRows, 3);

    const sepViewMsgs: any[] = [];
    await loadCsvViewOnly(
      { file: await sepFile.getFile(), readId: 403, previewChunks: 1, previewRows: 10, parseSepDirective: true },
      (m: any) => sepViewMsgs.push(m)
    );
    assert.strictEqual(sepViewMsgs[0].sep, ';');
    assert.deepStrictEqual(sepViewMsgs[0].chunk, [['id', 'name', 'city'], ['1', 'Alice', 'Paris'], ['2', 'Bob', 'Lyon']]);

    // 7. Pandas / Scientific commentChar='#' across loadCsv and indexLocalCsv (including mid-file comment across block boundary)
    const commentLines = ['# generated metadata', 'id,val', '1,a', '2,b', '# mid-file comment', '3,c', '4,d'];
    const { csvHandle: cmtHandle } = createMockTestHarness();
    settings.commentChar = '#';
    const cmtFile = createMockFileHandle(commentLines.join('\n') + '\n', 'pandas_meta.csv');
    await cmtHandle.launchFile(cmtFile);
    await waitForReadComplete(cmtHandle);
    assert.deepStrictEqual(getSheet().df.data, [['id', 'val'], ['1', 'a'], ['2', 'b'], ['3', 'c'], ['4', 'd']]);

    const cmtIdxMsgs: any[] = [];
    await indexLocalCsv(
      { file: await cmtFile.getFile(), readId: 404, stride: 3, commentChar: '#' },
      (m: any) => cmtIdxMsgs.push(m)
    );
    const cmtIdxComplete = cmtIdxMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(cmtIdxComplete.totalRows, 5);
    const cmtBlock1: any[] = [];
    await fetchIndexedBlock({ readId: 404, blockIndex: 1 }, (m: any) => cmtBlock1.push(m));
    assert.deepStrictEqual(cmtBlock1[0].rows, [['3', 'c'], ['4', 'd']]);

    // 8. Linux CLI / dbt: LF + trailingNewline=true saves with trailing \n and reopens cleanly
    const { csvHandle: posixHandle } = createMockTestHarness();
    settings.lineTerminator = 'LF';
    settings.trailingNewline = true;
    const posixFile = createMockFileHandle('k,v\n1,a\n2,b\n', 'seed.csv');
    await posixHandle.launchFile(posixFile);
    await waitForReadComplete(posixHandle);
    await posixHandle.save();
    assert.strictEqual(posixFile.getWrittenContent(), 'k,v\n1,a\n2,b\n');
    const { csvHandle: posixReopen } = createMockTestHarness();
    await posixReopen.launchFile(posixFile);
    await waitForReadComplete(posixReopen);
    assert.deepStrictEqual(getSheet().df.data, [['k', 'v'], ['1', 'a'], ['2', 'b']]);
  });

  await test('Remove Metadata Header Rows E2E: RFC 4180 default, Confirm/Cancel prompt lifecycle, stale-prompt & unsaved-edit guards', async () => {
    // 1. Default is strictly false (RFC 4180); raw metadata rows stay intact and no prompt appears
    const euReport = [
      'Account Statement - Acme, Inc.',
      'Period: Jan 1, 2026 - Jan 31, 2026',
      'Currency: EUR',
      '',
      'Date;Description;Amount;Balance',
      '2026-01-05;Coffee;4,50;995,50',
      '2026-01-06;Lunch;12,00;983,50',
    ].join('\r\n');

    const { csvHandle: offHandle } = createMockTestHarness();
    assert.strictEqual(settings.skipMetadataHeaders, false);
    assert.strictEqual(CsvHandle.getDefaultDialect().skipMetadataHeaders, false);
    const reportHandle = createMockFileHandle(euReport, 'bank_statement.csv');
    await offHandle.launchFile(reportHandle);
    await waitForReadComplete(offHandle);
    assert.strictEqual(offHandle._metadataPrompt, null, 'No prompt when skipMetadataHeaders is off');
    assert.strictEqual(getSheet().df.height, 7, 'All 7 raw rows preserved when setting is off');

    // 2. Enable skipMetadataHeaders: strips 4 metadata rows, detects ';', detects header, stays saved, shows Confirm/Cancel prompt
    const { csvHandle } = createMockTestHarness();
    settings.skipMetadataHeaders = true;
    await csvHandle.launchFile(reportHandle);
    await waitForReadComplete(csvHandle);

    assert.strictEqual(csvHandle.dialect.delimiter, ';', 'Delimiter must resolve to ; without comma-preamble poisoning');
    assert.strictEqual(csvHandle.dialect.skipMetadataHeaders, true);
    assert.strictEqual(getSheet().df.hasHeader, true);
    assert.strictEqual(getSheet().df.isSaved, true, 'Sheet must stay clean (no unsaved prompt on close)');
    assert.deepStrictEqual(getSheet().df.data, [
      ['Date', 'Description', 'Amount', 'Balance'],
      ['2026-01-05', 'Coffee', '4,50', '995,50'],
      ['2026-01-06', 'Lunch', '12,00', '983,50'],
    ]);

    const prompt1: any = csvHandle._metadataPrompt;
    assert.ok(prompt1, 'Confirm/Cancel prompt must appear when metadata rows are removed');
    assert.strictEqual(prompt1.options.mode, 'choice');
    assert.strictEqual(prompt1.options.title, 'Metadata Header Rows');
    assert.strictEqual(prompt1.options.okText, 'Confirm');
    assert.strictEqual(prompt1.options.cancelText, 'Cancel');
    assert.ok(prompt1.message.includes('Removed 4 metadata header rows'));

    // 3. Cancel restores all 4 original metadata rows via per-file skipMetadataHeaders=false while keeping global setting true
    const waitForNextRead = async (h: InstanceType<typeof CsvHandle>, prevId: number) => {
      const t0 = Date.now();
      while (h.readId <= prevId || !h.isReadComplete) {
        if (Date.now() - t0 > 2000) throw new Error('Timed out waiting for next read completion');
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const readIdBeforeCancel = csvHandle.readId;
    prompt1.resolve(false);
    await waitForNextRead(csvHandle, readIdBeforeCancel);
    assert.strictEqual(csvHandle._metadataPrompt, null);
    assert.strictEqual(csvHandle.dialect.skipMetadataHeaders, false, 'Cancel overrides skipMetadataHeaders to false per-file');
    assert.strictEqual(settings.skipMetadataHeaders, true, 'Global setting remains true for future files');
    assert.strictEqual(getSheet().df.height, 7, 'All 4 metadata rows + 3 table rows restored');
    assert.ok(getSheet().df.data[0][0].includes('Account Statement'));

    // 4. Re-enable per-file in File Info & Re-parse strips again and shows a fresh Confirm/Cancel prompt
    csvHandle.updateDialect({ skipMetadataHeaders: true });
    assert.strictEqual(csvHandle._parseDialectDirty, true);
    await csvHandle.reparse({}, true);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle._parseDialectDirty, false);
    assert.strictEqual(getSheet().df.height, 3);
    const prompt2: any = csvHandle._metadataPrompt;
    assert.ok(prompt2, 'Fresh Confirm/Cancel prompt must appear after reparse with skipMetadataHeaders=true');

    // 5. Confirm dismisses prompt, keeps stripped table clean, marks _metadataConfirmed=true
    prompt2.resolve(true);
    assert.strictEqual(csvHandle._metadataPrompt, null);
    assert.strictEqual(csvHandle._metadataConfirmed, true);
    assert.strictEqual(getSheet().df.height, 3);
    assert.strictEqual(getSheet().df.isSaved, true);

    // 6. Singular grammar ("1 metadata header row") & no prompt on clean CSV
    const singleMetaHandle = createMockFileHandle('Report Title\nid,name,val\n1,Alice,10\n2,Bob,20\n', 'one_meta.csv');
    await csvHandle.launchFile(singleMetaHandle, true);
    await waitForReadComplete(csvHandle);
    const singularPrompt: any = csvHandle._metadataPrompt;
    assert.ok(singularPrompt?.message.includes('Removed 1 metadata header row.'));

    // Opening another clean file while old prompt is open dismisses old prompt without restoring File 1
    const cleanHandle = createMockFileHandle('id,name,val\n1,Alice,10\n2,Bob,20\n', 'clean.csv');
    await csvHandle.launchFile(cleanHandle, true);
    await waitForReadComplete(csvHandle);
    assert.strictEqual(csvHandle._metadataPrompt, null, 'Clean file must show no prompt and dismiss prior prompt');
    assert.deepStrictEqual(getSheet().df.data, [['id', 'name', 'val'], ['1', 'Alice', '10'], ['2', 'Bob', '20']]);
    // Calling stale prompt's onCancel after new file opened must be a no-op
    singularPrompt.options.onCancel?.();
    assert.deepStrictEqual(getSheet().df.data[0], ['id', 'name', 'val']);

    // 7. Late Cancel after user edited the sheet respects confirmIfUnsaved (does not silently wipe edits)
    await csvHandle.launchFile(singleMetaHandle, true);
    await waitForReadComplete(csvHandle);
    const latePrompt: any = csvHandle._metadataPrompt;
    assert.ok(latePrompt);
    getSheet().df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, 'EDITED');
    assert.strictEqual(getSheet().df.isSaved, false);
    latePrompt.resolve(false);
    // Because df.isSaved === false, confirmIfUnsaved waits for user confirmation instead of immediately wiping EDITED
    assert.strictEqual(getSheet().df.get(1, 1), 'EDITED', 'Late Cancel must not silently discard unsaved edits');
  });

  await test('Remove Metadata Header Rows E2E: Composition with parseSepDirective, View-Only Preview, Indexed Mode (multi-encoding & corrupt byte), and Remote Stream/Range', async () => {
    // 1. Composition with parseSepDirective=true (UTF-8 BOM + sep=; + 3 metadata rows) across loadCsv, loadCsvViewOnly, and indexLocalCsv
    const sepPlusMeta = '\uFEFFsep=;\r\n# Exported 2026\r\nSales Report\r\n\r\nid;name;val\r\n1;Alice;10\r\n2;Bob;20\r\n';
    const { csvHandle: compHandle } = createMockTestHarness();
    settings.parseSepDirective = true;
    settings.skipMetadataHeaders = true;
    const compFile = createMockFileHandle(sepPlusMeta, 'sep_and_meta.csv');
    await compHandle.launchFile(compFile);
    await waitForReadComplete(compHandle);
    assert.strictEqual(compHandle.dialect.delimiter, ';');
    assert.deepStrictEqual(getSheet().df.data, [['id', 'name', 'val'], ['1', 'Alice', '10'], ['2', 'Bob', '20']]);
    assert.ok(compHandle._metadataPrompt?.message.includes('Removed 3 metadata header rows'));
    (compHandle._metadataPrompt as any).resolve(true);

    const viewCompMsgs: any[] = [];
    await loadCsvViewOnly(
      { file: await compFile.getFile(), readId: 501, previewChunks: 1, previewRows: 10, parseSepDirective: true, skipMetadataHeaders: true },
      (m: any) => viewCompMsgs.push(m)
    );
    assert.strictEqual(viewCompMsgs[0].sep, ';');
    assert.strictEqual(viewCompMsgs[0].metadataRowsSkipped, 3);
    assert.deepStrictEqual(viewCompMsgs[0].chunk, [['id', 'name', 'val'], ['1', 'Alice', '10'], ['2', 'Bob', '20']]);

    const idxCompMsgs: any[] = [];
    await indexLocalCsv(
      { file: await compFile.getFile(), readId: 502, stride: 2, parseSepDirective: true, skipMetadataHeaders: true },
      (m: any) => idxCompMsgs.push(m)
    );
    const idxCompReady = idxCompMsgs.find(m => m.cmd === 'index_ready');
    const idxCompDone = idxCompMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(idxCompReady.sep, ';');
    assert.strictEqual(idxCompReady.metadataRowsSkipped, 3);
    assert.strictEqual(idxCompDone.totalRows, 3);
    assert.deepStrictEqual(idxCompReady.firstBlockRows, [['id', 'name', 'val'], ['1', 'Alice', '10']]);

    // 2. View-Only Preview Confirm -> loadFullFile() upgrade keeps skipMetadataHeaders=true without double-prompting;
    //    View-Only Preview Cancel -> restores metadata rows and loadFullFile() preserves skipMetadataHeaders=false
    const largeLines = [
      'Quarterly Ledger - Acme, Inc.',
      'Generated: 2026-04-01',
      '',
      'id;city;amount',
      ...Array.from({ length: 120 }, (_, i) => `${i + 1};Paris_${i + 1};${(i + 1) * 10},50`),
    ];
    const largeCsv = largeLines.join('\r\n') + '\r\n';
    const largeHandle = createMockFileHandle(largeCsv, 'large_report.csv');

    const { csvHandle: viewConfirmHandle } = createMockTestHarness();
    settings.skipMetadataHeaders = true;
    settings.editMaxFileSize = 0.001; // force View-Only preview
    settings.previewChunks = 2;
    settings.previewRows = 4;
    await viewConfirmHandle.launchFile(largeHandle);
    await waitForReadComplete(viewConfirmHandle);
    assert.strictEqual(viewConfirmHandle.viewOnly, true);
    assert.strictEqual(viewConfirmHandle.dialect.delimiter, ';');
    assert.deepStrictEqual(getSheet().df.data[0], ['id', 'city', 'amount']);
    assert.ok(viewConfirmHandle._metadataPrompt?.message.includes('Removed 3 metadata header rows'));
    (viewConfirmHandle._metadataPrompt as any).resolve(true);

    // Upgrade Tier 1 -> Tier 2 (Indexed): keeps stripped view, does NOT nag with a second prompt
    await viewConfirmHandle.loadFullFile();
    await waitForReadComplete(viewConfirmHandle);
    assert.strictEqual(viewConfirmHandle.isIndexedMode, true);
    assert.strictEqual(viewConfirmHandle._metadataPrompt, null, 'Already confirmed in preview — must not re-prompt on Load Full File');
    assert.strictEqual(getSheet().df.height, 121);
    assert.deepStrictEqual(getSheet().df.peek(0, 0), 'id');

    // View-Only Preview Cancel flow -> restores metadata rows & preserves skipMetadataHeaders=false into loadFullFile()
    const { csvHandle: viewCancelHandle } = createMockTestHarness();
    settings.skipMetadataHeaders = true;
    settings.editMaxFileSize = 0.001;
    settings.previewChunks = 2;
    settings.previewRows = 4;
    await viewCancelHandle.launchFile(largeHandle);
    await waitForReadComplete(viewCancelHandle);
    assert.ok(viewCancelHandle._metadataPrompt);
    const prevCancelReadId = viewCancelHandle.readId;
    viewCancelHandle._metadataPrompt.resolve(false);
    while (viewCancelHandle.readId <= prevCancelReadId || !viewCancelHandle.isReadComplete) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.strictEqual(viewCancelHandle.dialect.skipMetadataHeaders, false);
    assert.ok(getSheet().df.data[0][0].includes('Quarterly Ledger'));
    await viewCancelHandle.loadFullFile();
    await waitForReadComplete(viewCancelHandle);
    assert.strictEqual(viewCancelHandle.isIndexedMode, true);
    assert.strictEqual(getSheet().df.height, 124, 'Indexed upgrade must retain cancelled skipMetadataHeaders=false (121 + 3 rows)');

    // Indexed-mode direct open + Cancel restores metadata rows in Indexed mode
    const { csvHandle: idxCancelHandle } = createMockTestHarness();
    settings.skipMetadataHeaders = true;
    await idxCancelHandle.launchFile(largeHandle, true, { localMode: 'indexed' });
    await waitForReadComplete(idxCancelHandle);
    assert.strictEqual(idxCancelHandle.isIndexedMode, true);
    assert.strictEqual(getSheet().df.height, 121);
    assert.ok(idxCancelHandle._metadataPrompt?.message.includes('Removed 3 metadata header rows'));
    const prevIdxReadId = idxCancelHandle.readId;
    (idxCancelHandle._metadataPrompt as any).resolve(false);
    while (idxCancelHandle.readId <= prevIdxReadId || !idxCancelHandle.isReadComplete) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.strictEqual(idxCancelHandle.isIndexedMode, true);
    assert.strictEqual(idxCancelHandle.dialect.skipMetadataHeaders, false);
    assert.strictEqual(getSheet().df.height, 124, 'Indexed Cancel must restore all 124 raw rows');

    // 3. Indexed Mode multi-encoding accuracy (UTF-8 BOM with accents, Windows-1252 with € / é, UTF-16LE BOM, and corrupt 0xFF byte in preamble)
    const multiEncRows = [
      'Rapport Mensuel — Société Café (€)',
      'Période: 2026-01, Région: Île-de-France',
      '',
      'id;nom;montant',
      ...Array.from({ length: 100 }, (_, i) => `${i + 1};Client_${i + 1};${i + 1},25`),
    ].join('\r\n') + '\r\n';

    for (const [enc, bom] of [['utf-8', true], ['windows-1252', false], ['utf-16le', true]] as const) {
      const encoded = TextCodec.encode(multiEncRows, enc, bom);
      assert.strictEqual(encoded.fallbackUsed, false);
      const blob = new Blob([encoded.bytes as BlobPart], { type: 'text/csv' }) as any;
      blob.name = `meta_${enc}.csv`;
      blob.lastModified = Date.now();
      const msgs: any[] = [];
      await indexLocalCsv({ file: blob, readId: 510, stride: 32, skipMetadataHeaders: true }, (m: any) => msgs.push(m));
      const ready = msgs.find(m => m.cmd === 'index_ready');
      const done = msgs.find(m => m.cmd === 'index_complete');
      assert.strictEqual(ready.sep, ';', `${enc}: sep must be ;`);
      assert.strictEqual(ready.metadataRowsSkipped, 3, `${enc}: must skip 3 metadata rows`);
      assert.strictEqual(done.totalRows, 101, `${enc}: exact 101 table rows`);
      assert.deepStrictEqual(ready.firstBlockRows[0], ['id', 'nom', 'montant'], `${enc}: block 0 starts at exact header`);
      assert.deepStrictEqual(ready.firstBlockRows[1], ['1', 'Client_1', '1,25'], `${enc}: block 0 row 1 exact`);

      const lastBlockMsgs: any[] = [];
      await fetchIndexedBlock({ readId: 510, blockIndex: done.indexedBlocks - 1 }, (m: any) => lastBlockMsgs.push(m));
      assert.deepStrictEqual(lastBlockMsgs[0].rows[lastBlockMsgs[0].rows.length - 1], ['100', 'Client_100', '100,25'], `${enc}: last block exact`);
    }

    // Corrupt byte (0xFF -> U+FFFD) inside UTF-8 BOM metadata comment line exercises byte-exact advanceByteOffsetByRecords fallback
    const encUtf8 = new TextEncoder();
    const corruptPrefix = new Uint8Array([
      0xEF, 0xBB, 0xBF,
      ...encUtf8.encode('# Corrupt '), 0xFF, ...encUtf8.encode(' Banner\r\n'),
      ...encUtf8.encode('Subheader\r\n'),
    ]);
    const cleanBody = encUtf8.encode('id;val\r\n' + Array.from({ length: 70 }, (_, i) => `${i + 1};v${i + 1}`).join('\r\n') + '\r\n');
    const corruptBuf = new Uint8Array(corruptPrefix.byteLength + cleanBody.byteLength);
    corruptBuf.set(corruptPrefix, 0);
    corruptBuf.set(cleanBody, corruptPrefix.byteLength);
    const corruptBlob = new Blob([corruptBuf as BlobPart], { type: 'text/csv' }) as any;
    corruptBlob.name = 'corrupt_meta.csv';
    corruptBlob.lastModified = Date.now();
    const corruptMsgs: any[] = [];
    await indexLocalCsv({ file: corruptBlob, readId: 520, stride: 32, skipMetadataHeaders: true }, (m: any) => corruptMsgs.push(m));
    const corruptReady = corruptMsgs.find(m => m.cmd === 'index_ready');
    const corruptDone = corruptMsgs.find(m => m.cmd === 'index_complete');
    assert.strictEqual(corruptReady.metadataRowsSkipped, 2);
    assert.strictEqual(corruptDone.totalRows, 71);
    assert.deepStrictEqual(corruptReady.firstBlockRows[0], ['id', 'val']);
    assert.deepStrictEqual(corruptReady.firstBlockRows[1], ['1', 'v1']);
    const corruptLastBlock: any[] = [];
    await fetchIndexedBlock({ readId: 520, blockIndex: corruptDone.indexedBlocks - 1 }, (m: any) => corruptLastBlock.push(m));
    assert.deepStrictEqual(corruptLastBlock[0].rows[corruptLastBlock[0].rows.length - 1], ['70', 'v70']);

    // 4. Remote Stream with tiny 48-byte TCP chunks splitting right inside metadata preamble
    const remoteCsv = [
      'Remote Report - Acme, Inc.',
      'Generated: 2026-04-01',
      'Currency: EUR',
      '',
      'Date;Item;Price',
      '2026-04-01;Widget;19,99',
      '2026-04-02;Gadget;29,50',
    ].join('\n') + '\n';
    const remoteBytes = encUtf8.encode(remoteCsv);
    const tinyChunkFetch = async (url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Length': String(remoteBytes.byteLength), 'Content-Type': 'text/csv' },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let off = 0; off < remoteBytes.byteLength; off += 48) {
            controller.enqueue(remoteBytes.subarray(off, Math.min(remoteBytes.byteLength, off + 48)));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/csv' } });
    };

    const remoteMsgs: any[] = [];
    await loadRemoteCsv(
      { readId: 530, url: 'https://example.com/report.csv', editMaxFileSize: 10, skipMetadataHeaders: true },
      (m: any) => remoteMsgs.push(m),
      tinyChunkFetch as any
    );
    const remoteChunk = remoteMsgs.find(m => m.cmd === 'chunk_loaded');
    assert.ok(remoteChunk, 'Remote stream must emit chunk_loaded');
    assert.strictEqual(remoteChunk.sep, ';', 'Tiny-chunk remote stream must detect ; after buffering preamble');
    assert.strictEqual(remoteChunk.metadataRowsSkipped, 4);
    assert.deepStrictEqual(remoteChunk.chunk, [
      ['Date', 'Item', 'Price'],
      ['2026-04-01', 'Widget', '19,99'],
      ['2026-04-02', 'Gadget', '29,50'],
    ]);

    // 5. Remote O(1) HTTP Range Preview with metadata preamble on Slice 0
    const largeRemoteBytes = encUtf8.encode(largeCsv);
    const rangeFetch = async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Length': String(largeRemoteBytes.byteLength),
            'Accept-Ranges': 'bytes',
            'Content-Type': 'text/csv',
          },
        });
      }
      const rangeHeader = (init?.headers as Record<string, string>)?.Range || '';
      const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      const start = match ? Number(match[1]) : 0;
      const end = match ? Math.min(largeRemoteBytes.byteLength - 1, Number(match[2])) : largeRemoteBytes.byteLength - 1;
      return new Response(largeRemoteBytes.subarray(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${largeRemoteBytes.byteLength}`,
          'Content-Type': 'text/csv',
        },
      });
    };

    const rangeMsgs: any[] = [];
    await loadRemoteCsv(
      {
        readId: 531,
        url: 'https://example.com/large_report.csv',
        editMaxFileSize: 0.001,
        previewChunks: 2,
        previewRows: 4,
        skipMetadataHeaders: true,
      },
      (m: any) => rangeMsgs.push(m),
      rangeFetch as any
    );
    const rangeFirst = rangeMsgs.find(m => m.cmd === 'chunk_loaded' && m.isFirstChunk);
    const rangeLast = rangeMsgs.find(m => m.cmd === 'chunk_loaded' && m.isComplete);
    assert.ok(rangeFirst && rangeLast);
    assert.strictEqual(rangeFirst.sep, ';');
    assert.strictEqual(rangeFirst.metadataRowsSkipped, 3);
    assert.deepStrictEqual(rangeFirst.chunk[0], ['id', 'city', 'amount']);
    assert.deepStrictEqual(rangeLast.chunk[rangeLast.chunk.length - 1], ['120', 'Paris_120', '1200,50']);
  });

  return { passed, failed };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  runFileOpenTests().then((result) => {
    process.exit(result.failed > 0 ? 1 : 0);
  });
}
