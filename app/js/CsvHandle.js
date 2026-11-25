import { Dataframe } from '../core/Dataframe.js';
import {
  CsvSerializer,
  HeaderDetector,
  TextCodec,
  normalizeDelimiter,
  normalizeLineTerminator,
  supportsBom,
  formatEncodingLabel,
} from '../core/Csv.js';
import { dom, getSheet, settings } from './state.js';
import { downloadBlob, copyToClipboard, formatThousands } from './utils.js';
import { Notification, showBrowserCompatibilityNotice } from './Notification.js';
import CsvWorker from './csvWorker.js?worker';

export class CsvHandle {
  static pickerOptions = {
    types: [{ description: 'csv (Comma Separated Value) ', accept: { 'text/csv': ['.csv', '.tsv'] } }]
  };

  static getDefaultDialect() {
    const encoding = String(settings.encoding || 'utf-8').toLowerCase();
    return {
      encoding,
      delimiter: normalizeDelimiter(settings.delimiter || ','),
      lineTerminator: normalizeLineTerminator(settings.lineTerminator || 'CRLF'),
      hasBom: Boolean(settings.hasBom) && supportsBom(encoding),
      hasHeader: false,
      fixedWidth: Math.max(0, Number(settings.fixedWidthSize) || 0),
      isStrict: Boolean(settings.strictSave),
    };
  }

  constructor(options = {}) {
    this.win = options.window !== undefined ? options.window : (globalThis.window ?? null);
    this.doc = options.document !== undefined ? options.document : (globalThis.document ?? null);
    this.createSheet = options.createSheet;
    this.handle = null;
    this.file = null;
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this.viewOnly = false;
    this.detectedEncoding = 'utf-8';
    this.detectedSeparator = ',';
    this.dialect = CsvHandle.getDefaultDialect();
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._pendingDialectKeep = null;
    this._eolSeen = false;
    this.readId = 0;
    this._launchingHandle = null;
    this._receivedMessageHandle = null;
    this.worker = options.worker !== undefined ? options.worker : (typeof Worker !== 'undefined' ? new CsvWorker() : null);
    this.worker?.addEventListener('message', (event) => {
      if (event?.data?.cmd === 'chunk_loaded') this.onChunkLoaded(event.data);
    });
  }

  get hasFile() {
    return Boolean(this.file || this.handle);
  }

  _applyDialect(next, markModified = false) {
    const encoding = String(next.encoding || 'utf-8').toLowerCase();
    const delimiter = normalizeDelimiter(next.delimiter || ',');
    const lineTerminator = normalizeLineTerminator(next.lineTerminator || 'CRLF');
    const hasBom = Boolean(next.hasBom) && supportsBom(encoding);
    const hasHeader = Boolean(next.hasHeader);
    const fixedWidth = Math.max(0, Number(next.fixedWidth ?? 0) || 0);
    const isStrict = Boolean(next.isStrict);
    const prevSep = this.dialect?.delimiter;

    this.dialect = { encoding, delimiter, lineTerminator, hasBom, hasHeader, fixedWidth, isStrict };
    this.detectedEncoding = encoding;
    this.detectedSeparator = delimiter;
    if (markModified) this._dialectModified = true;
    if (prevSep !== undefined && prevSep !== delimiter) getSheet()?.refresh?.();
    dom.fileInfoPane?.refresh?.();
  }

  setHasHeader(val, { userInitiated = true, syncSheet = true } = {}) {
    const next = Boolean(val);
    if (userInitiated) this._hasHeaderModified = true;
    this.dialect = { ...this.dialect, hasHeader: next };
    if (syncSheet) {
      const sheet = getSheet();
      if (sheet) {
        if (typeof sheet.setHasHeader === 'function') sheet.setHasHeader(next, { syncHandle: false });
        else if (sheet.df) sheet.df.hasHeader = next;
      }
    }
    dom.fileInfoPane?.refresh?.();
    return next;
  }

  getEditableDialect() {
    if (this.hasFile || this._dialectModified || this._hasHeaderModified) return { ...this.dialect };
    const sheet = getSheet();
    const hasHeader = Boolean(sheet?.hasHeader ?? sheet?.df?.hasHeader);
    return { ...CsvHandle.getDefaultDialect(), hasHeader };
  }

  getEffectiveDialect({ useDefaults = false, ignoreForceDefault = false } = {}) {
    if (useDefaults || (Boolean(settings.forceDefaultSave) && !ignoreForceDefault)) {
      const sheet = getSheet();
      const hasHeader = Boolean(sheet?.hasHeader ?? sheet?.df?.hasHeader ?? this.dialect?.hasHeader);
      return { ...CsvHandle.getDefaultDialect(), hasHeader };
    }
    return this.getEditableDialect();
  }

  updateDialect(patch) {
    if (!patch || typeof patch !== 'object') return this.getEditableDialect();
    const merged = { ...this.getEditableDialect(), ...patch };
    if (patch.encoding !== undefined && !supportsBom(merged.encoding)) {
      merged.hasBom = false;
    }
    const headerChanged = patch.hasHeader !== undefined;
    if (headerChanged) this._hasHeaderModified = true;
    this._applyDialect(merged, true);
    if (headerChanged) {
      const sheet = getSheet();
      if (sheet) {
        if (typeof sheet.setHasHeader === 'function') sheet.setHasHeader(merged.hasHeader, { syncHandle: false });
        else if (sheet.df) sheet.df.hasHeader = merged.hasHeader;
      }
    }
    return this.dialect;
  }

  resetDialectToDefaults() {
    const sheet = getSheet();
    const hasHeader = Boolean(sheet?.hasHeader ?? sheet?.df?.hasHeader ?? this.dialect?.hasHeader);
    this._applyDialect({ ...CsvHandle.getDefaultDialect(), hasHeader }, true);
    return this.dialect;
  }

  _commitActiveEdit(sheet = getSheet()) {
    if (sheet?.isEditing) sheet.commitEdit();
  }

  _isLoadingInProgress() {
    return this.readId > 0 && !this.isReadComplete;
  }

  _warnIfLoading() {
    if (!this._isLoadingInProgress()) return false;
    Notification.warning('File is still loading. Please wait until loading finishes.', 'Loading');
    return true;
  }

  confirmIfUnsaved(action, force = false) {
    const sheet = getSheet();
    this._commitActiveEdit(sheet);
    return (sheet && !sheet.df.isSaved && !force)
      ? Notification.choice('Changes will be lost ? ', action)
      : action();
  }

  loadFile(file, handle = null, force = false) {
    if (!file) return;
    return this.confirmIfUnsaved(() => {
      this.handle = handle;
      this.file = file;
      if (this.doc) this.doc.title = file.name || 'csv';
      this.read(file);
    }, force);
  }

  async launchFile(handle, force = false) {
    if (!handle || typeof handle.getFile !== 'function' || this._launchingHandle === handle) return;
    return this.confirmIfUnsaved(async () => {
      if (this._launchingHandle === handle) return;
      this._launchingHandle = handle;
      try {
        this.loadFile(await handle.getFile(), handle, true);
      } finally {
        this._launchingHandle = null;
      }
    }, force);
  }

  async loadSample(sampleName) {
    if (!sampleName || !/^[a-zA-Z0-9._-]+\.(csv|tsv)$/i.test(sampleName)) return;
    try {
      const res = await globalThis.fetch(`/csv-files/${encodeURIComponent(sampleName)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const file = new File([blob], sampleName, { type: 'text/csv', lastModified: Date.now() });
      this.loadFile(file, null, true);
    } catch (err) {
      console.error('Failed to load sample CSV:', err);
      Notification.error(`Could not load sample file "${sampleName}".`);
    }
  }

  initListeners(win = this.win) {
    if (!win) return;

    if ('launchQueue' in win && typeof win.launchQueue?.setConsumer === 'function') {
      try {
        win.launchQueue.setConsumer(async (params) => {
          const handle = params?.files?.[0];
          if (handle) await this.launchFile(handle);
        });
      } catch (err) {
        console.warn('LaunchQueue setup failed:', err);
      }
    }

    if (typeof win.addEventListener === 'function') {
      win.addEventListener('message', (event) => {
        const fileHandle = event?.data?.fileHandle;
        if (fileHandle && fileHandle !== this._receivedMessageHandle) {
          this._receivedMessageHandle = fileHandle;
          this.launchFile(fileHandle);
        }
      });

      const preventDefault = (event) => event.preventDefault();
      for (const evt of ['dragover', 'dragenter', 'dragleave']) win.addEventListener(evt, preventDefault);

      win.addEventListener('drop', async (event) => {
        event.preventDefault();
        const file = event.dataTransfer?.files?.[0];
        const item = event.dataTransfer?.items?.[0];
        if (typeof item?.getAsFileSystemHandle === 'function') {
          try {
            const handle = await item.getAsFileSystemHandle();
            if (handle && (handle.kind === 'file' || typeof handle.getFile === 'function')) {
              return await this.launchFile(handle);
            }
          } catch {}
        }
        if (file) this.loadFile(file, null);
      });
    }

    if (win.location?.search) {
      const params = new URLSearchParams(win.location.search);
      const sample = params.get('sample');
      if (sample) this.loadSample(sample);
      if (params.has('shared')) {
        this.consumeSharedFile(win);
      }
    }

    try { win.opener?.postMessage?.({ type: 'nanocell:ready' }, '*'); } catch {}
  }

  async consumeSharedFile(win = this.win) {
    const cacheStorage = win?.caches ?? globalThis.caches;
    if (typeof cacheStorage?.open !== 'function') return false;
    try {
      const cache = await cacheStorage.open('nanocell-share-target');
      const res = await cache.match('/__shared_csv__');
      if (!res) return false;
      await cache.delete('/__shared_csv__');
      try { await cacheStorage.delete?.('nanocell-share-target'); } catch {}
      try {
        const cleanUrl = win?.location?.pathname || '/app/';
        win?.history?.replaceState?.(null, '', cleanUrl);
      } catch {}
      const rawName = res.headers?.get?.('X-Nanocell-Filename');
      const fileName = rawName ? decodeURIComponent(rawName) : 'shared.csv';
      const lastModified = Number(res.headers?.get?.('X-Nanocell-Last-Modified')) || Date.now();
      const mimeType = res.headers?.get?.('Content-Type') || 'text/csv';
      const blob = await res.blob();
      const file = new File([blob], fileName, { type: mimeType, lastModified });
      this.loadFile(file, null, true);
      return true;
    } catch (err) {
      console.error('Failed to load shared file:', err);
      return false;
    }
  }

  onChunkLoaded(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (footerCenter) footerCenter.innerHTML = `${Math.round(data.status * 100)}%`;

    const isFirst = data.isFirstChunk || (!this.isFirstChunkLoaded && data.chunk != null);
    const isComplete = data.status >= 1 || Boolean(data.isComplete);
    let sheet;

    if (isFirst) {
      this.isFirstChunkLoaded = true;
      const defaults = CsvHandle.getDefaultDialect();
      const kept = this._pendingDialectKeep;
      this._pendingDialectKeep = null;
      this._eolSeen = Boolean(data.eol);
      const encoding = data.encoding || defaults.encoding;
      const initialRows = data.chunk?.length > 0 ? data.chunk : [['']];
      const hasHeader = kept?.hasHeader !== undefined
        ? Boolean(kept.hasHeader)
        : HeaderDetector.detect(initialRows);
      this._hasHeaderModified = kept?.hasHeader !== undefined;
      this._headerEvaluated = kept?.hasHeader !== undefined || initialRows.length >= 2;
      this._applyDialect({
        encoding,
        delimiter: data.sep || defaults.delimiter,
        lineTerminator: kept?.lineTerminator ?? data.eol ?? defaults.lineTerminator,
        hasBom: data.hasBom !== undefined ? Boolean(data.hasBom) : false,
        hasHeader,
        fixedWidth: kept?.fixedWidth ?? defaults.fixedWidth,
        isStrict: kept?.isStrict ?? defaults.isStrict,
      }, Boolean(kept?.lineTerminator !== undefined || kept?.fixedWidth !== undefined || kept?.isStrict !== undefined));
      const df = new Dataframe(initialRows, { hasHeader });
      df.lock = this.viewOnly;
      sheet = this.createSheet(df);
      if (!this.viewOnly && settings.readOnlyOnOpen) {
        sheet.readOnly = true;
        sheet.df.lock = true;
      }
      if (!isComplete) {
        sheet.isLoading = true;
        if (typeof sheet.syncLock === 'function') sheet.syncLock();
        else sheet.df.lock = true;
        sheet.df.isSaved = true;
      }
    } else {
      if ((data.encoding && data.encoding !== this.dialect.encoding) || (data.eol && !this._eolSeen)) {
        if (data.eol) this._eolSeen = true;
        this._applyDialect({
          ...this.dialect,
          encoding: data.encoding || this.dialect.encoding,
          hasBom: data.hasBom !== undefined ? Boolean(data.hasBom) : this.dialect.hasBom,
          lineTerminator: (!this._dialectModified && data.eol) ? data.eol : this.dialect.lineTerminator,
        }, this._dialectModified);
      }
      sheet = getSheet();
      if (sheet?.df && data.chunk?.length > 0) {
        sheet.df.appendRows(data.chunk, true);
        if (!this._headerEvaluated && !this._hasHeaderModified && sheet.df.height >= 2) {
          this._headerEvaluated = true;
          const detected = HeaderDetector.detect(sheet.df.data);
          if (detected !== Boolean(sheet.df.hasHeader)) {
            this.setHasHeader(detected, { userInitiated: false });
          }
        }
        if (!isComplete) {
          sheet.df.isSaved = true;
          sheet.refreshScrollbars();
          sheet.refresh();
        }
      }
    }

    if (isComplete) {
      this.isReadComplete = true;
      if (sheet) this.onReadComplete(sheet);
    }
  }

  onReadComplete(sheet = getSheet()) {
    if (!sheet) return;
    sheet.isLoading = false;
    if (typeof sheet.syncLock === 'function') sheet.syncLock();
    else sheet.df.lock = Boolean(this.viewOnly || sheet.readOnly);
    if (settings.trim && !this.viewOnly) {
      const wasLocked = sheet.df.lock;
      if (wasLocked) sheet.df.lock = false;
      sheet.df.trimAll();
      sheet.df.clearHistory();
      if (wasLocked) sheet.df.lock = true;
      if (!this._hasHeaderModified) {
        const detected = HeaderDetector.detect(sheet.df.data);
        if (detected !== Boolean(sheet.df.hasHeader)) {
          this.setHasHeader(detected, { userInitiated: false });
        }
      }
    }
    sheet.df.isSaved = true;
    sheet.updateViewportLayout?.();
    sheet.refreshScrollbars();
    sheet.refresh();
  }

  read(file, overrides = {}) {
    if (this.worker && this.readId > 0 && !this.isReadComplete) {
      this.postToWorker('abort', {});
    }
    const currentReadId = ++this.readId;
    this.file = file;
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._eolSeen = false;
    const defaults = CsvHandle.getDefaultDialect();
    const initialEncoding = overrides.encoding ? String(overrides.encoding).toLowerCase() : 'utf-8';
    const initialSep = overrides.delimiter ? normalizeDelimiter(overrides.delimiter) : ',';
    this._applyDialect({
      ...defaults,
      encoding: initialEncoding,
      delimiter: initialSep,
      hasBom: false,
    }, false);
    this.viewOnly = (file?.size ? file.size / 1000000 : 0) > Number(settings.editMaxFileSize);

    if (!file || file.size == 0) {
      this.onChunkLoaded({
        cmd: 'chunk_loaded', readId: currentReadId, status: 1.0, chunk: [[]],
        chunkId: 1, isFirstChunk: true, isComplete: true, viewOnly: this.viewOnly,
        sep: initialSep, encoding: initialEncoding, hasBom: false, eol: null
      });
    } else {
      this.postToWorker('read', {
        readId: currentReadId, file, viewOnly: this.viewOnly,
        previewChunks: settings.previewChunks, previewRows: settings.previewRows,
        trimUnquoted: Boolean(settings.trimUnquoted),
        preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
        encodingOverride: overrides.encoding ?? null,
        delimiterOverride: overrides.delimiter ?? null,
      });
    }
  }

  postToWorker(cmd, data) {
    this.worker?.postMessage({ cmd, data });
  }

  openFallback() {
    const doc = this.doc;
    if (typeof doc?.createElement !== 'function') return;
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain';
    input.hidden = true;
    input.onchange = (event) => {
      const file = event.target?.files?.[0];
      if (file) this.loadFile(file, null);
      input.remove?.();
    };
    doc.body?.appendChild(input);
    input.click?.();
  }

  async _withPicker(method, onPicked, onFallback) {
    const win = this.win;
    if (typeof win?.[method] !== 'function') {
      showBrowserCompatibilityNotice();
      return onFallback();
    }
    let picked;
    try {
      picked = await win[method](CsvHandle.pickerOptions);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      showBrowserCompatibilityNotice();
      return onFallback();
    }
    try {
      return await onPicked(picked);
    } catch (err) {
      console.error('An unexpected error occurred:', err);
      Notification.error(err?.message || 'An unexpected file operation error occurred.');
    }
  }

  async open() {
    return this._withPicker(
      'showOpenFilePicker',
      ([fileHandle]) => this.launchFile(fileHandle),
      () => this.openFallback()
    );
  }

  reloadFile(force = false) {
    if (this.handle === null && this.file === null) {
      return Notification.quick('No file to reload from.');
    }
    return this.confirmIfUnsaved(
      () => this.handle !== null ? this.launchFile(this.handle, true) : this.loadFile(this.file, null, true),
      force
    );
  }

  reparse(overrides = {}, force = false) {
    if (this.handle === null && this.file === null) {
      return Notification.quick('No file to re-parse.');
    }
    const current = this.getEditableDialect();
    const useAuto = Boolean(overrides.autoDetect);
    const nextEncoding = useAuto ? null : (overrides.encoding !== undefined ? overrides.encoding : current.encoding);
    const nextDelimiter = useAuto ? null : (overrides.delimiter !== undefined ? overrides.delimiter : current.delimiter);
    const keepExtra = !useAuto && (this._dialectModified || this._hasHeaderModified)
      ? {
          ...(this._dialectModified ? { lineTerminator: current.lineTerminator, fixedWidth: current.fixedWidth, isStrict: current.isStrict } : {}),
          ...(this._hasHeaderModified ? { hasHeader: current.hasHeader } : {}),
        }
      : null;

    return this.confirmIfUnsaved(async () => {
      try {
        const file = this.handle !== null ? await this.handle.getFile() : this.file;
        if (!file) return;
        this._pendingDialectKeep = keepExtra;
        this.read(file, { encoding: nextEncoding, delimiter: nextDelimiter });
      } catch (err) {
        this._pendingDialectKeep = null;
        console.error('Failed to re-parse file:', err);
        Notification.error(err?.message || 'Could not re-parse file.');
      }
    }, force);
  }

  new() {
    this.win?.open?.('/app/', '_blank', 'width=600,height=400');
  }

  _encodeForSave(matrix, saveOptions = {}) {
    const dialect = this.getEffectiveDialect(saveOptions);
    const serialized = CsvHandle.serializeMatrix(matrix, dialect);
    const encoded = TextCodec.encode(serialized, dialect.encoding, dialect.hasBom);
    if (encoded.fallbackUsed) {
      const charHint = encoded.unrepresentableSample ? ` ("${encoded.unrepresentableSample}")` : '';
      Notification.warning(
        `Some characters${charHint} cannot be represented in ${formatEncodingLabel(dialect.encoding)}. Saved as UTF-8 instead.`,
        'Encoding Fallback',
        4500
      );
    }
    const appliedDialect = {
      ...dialect,
      encoding: encoded.encoding,
      hasBom: encoded.hasBom,
    };
    return {
      payload: encoded.textPayload !== null ? encoded.textPayload : encoded.bytes,
      encoded,
      appliedDialect,
    };
  }

  async saveAs(options = {}) {
    if (this.viewOnly || this._warnIfLoading()) return;
    this._commitActiveEdit();
    return this._withPicker('showSaveFilePicker', async (handle) => {
      await this.save({ ...options, targetHandle: handle });
    }, () => this.exportDownload(undefined, undefined, options));
  }

  async saveWithDefaults() {
    return await this.save({ useDefaults: true });
  }

  async save(options = {}) {
    if (this.viewOnly || this._warnIfLoading()) return;
    const sheet = getSheet();
    this._commitActiveEdit(sheet);
    const targetHandle = options.targetHandle ?? this.handle;
    if (targetHandle === null) return await this.saveAs(options);
    if (typeof targetHandle?.createWritable !== 'function') {
      showBrowserCompatibilityNotice();
      return this.exportDownload(undefined, undefined, options);
    }
    let writableStream = null;
    try {
      if (!sheet) return;
      const { payload, appliedDialect } = this._encodeForSave(sheet.df.data, options);
      writableStream = await targetHandle.createWritable();
      await writableStream.write(payload);
      await writableStream.close();
      writableStream = null;
      this.handle = targetHandle;
      this._applyDialect(appliedDialect, false);
      this.file = await targetHandle.getFile();
      if (this.doc) this.doc.title = this.file.name;
      sheet.df.isSaved = true;
      sheet.refresh();
    } catch (err) {
      if (writableStream) {
        try { await writableStream.abort?.(); } catch {}
      }
      console.error('Error saving file:', err);
      Notification.confirm(err);
    }
  }

  exportDownload(blob, filename, saveOptions = {}) {
    const sheet = getSheet();
    const doc = this.doc;
    if (!sheet || !doc) return;
    if (!blob && this._warnIfLoading()) return;
    this._commitActiveEdit(sheet);
    try {
      const markSaved = saveOptions.markSaved ?? !blob;
      let appliedDialect = null;
      if (!blob) {
        const res = this._encodeForSave(sheet.df.data, saveOptions);
        appliedDialect = res.appliedDialect;
        blob = new Blob([res.payload], { type: `text/csv;charset=${appliedDialect.encoding};` });
      }
      filename ||= this.file?.name || 'export.csv';
      downloadBlob(blob, filename, doc);
      if (appliedDialect) this._applyDialect(appliedDialect, false);
      if (markSaved) {
        sheet.df.isSaved = true;
        sheet.refresh();
      }
      Notification.quick(markSaved ? `File saved as ${filename}` : `Exported ${filename}`);
    } catch (err) {
      console.error('Error downloading file:', err);
      Notification.confirm(err);
    }
  }

  static formatData(format, rows, pretty = true, hasHeader = Boolean(getSheet()?.hasHeader ?? getSheet()?.df?.hasHeader)) {
    if (format === 'csv') return CsvHandle.serializeMatrix(rows);
    const preserveQuotedEmpty = Boolean(settings.preserveQuotedEmpty);
    const s = new CsvSerializer(format === 'tsv' ? { delimiter: '\t', preserveQuotedEmpty } : { preserveQuotedEmpty });
    if (format === 'json') return s.serializeJson(rows, { pretty, hasHeader });
    if (format === 'md') return s.serializeMarkdown(rows, { hasHeader });
    if (format === 'html') return s.serializeHtml(rows, { hasHeader });
    return s.serialize(rows);
  }

  _exportAs(extension, mimeType, format, pretty = true) {
    if (this._warnIfLoading()) return;
    const sheet = getSheet();
    if (!sheet?.df) return Notification.quick('No active data to export.');
    this._commitActiveEdit(sheet);
    const content = CsvHandle.formatData(format, sheet.df.data, pretty);
    const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
    const baseName = this.file?.name ? this.file.name.replace(/\.[^.]+$/, '') : 'export';
    this.exportDownload(blob, `${baseName}.${extension}`);
  }

  exportJson(pretty = true) { this._exportAs('json', 'application/json', 'json', pretty); }
  exportTsv() { this._exportAs('tsv', 'text/tab-separated-values', 'tsv'); }
  exportMarkdown() { this._exportAs('md', 'text/markdown', 'md'); }

  async shareFile(format = 'csv') {
    if (this._warnIfLoading()) return false;
    const sheet = getSheet();
    if (!sheet?.df) return Notification.quick('No active data to share.');
    this._commitActiveEdit(sheet);
    const nav = this.win?.navigator ?? globalThis.navigator;
    const baseName = this.file?.name ? this.file.name.replace(/\.[^.]+$/, '') : 'export';
    const ext = format === 'tsv' ? 'tsv' : (format === 'json' ? 'json' : (format === 'md' ? 'md' : 'csv'));
    const mimeType = format === 'tsv' ? 'text/tab-separated-values'
      : (format === 'json' ? 'application/json' : (format === 'md' ? 'text/markdown' : 'text/csv'));
    const filename = (format === 'csv' && this.file?.name) ? this.file.name : `${baseName}.${ext}`;

    let payload;
    let textContent;
    if (format === 'csv') {
      const res = this._encodeForSave(sheet.df.data);
      payload = res.payload;
      textContent = typeof res.payload === 'string'
        ? res.payload
        : CsvHandle.serializeMatrix(sheet.df.data, res.appliedDialect);
    } else {
      textContent = CsvHandle.formatData(format, sheet.df.data);
      payload = textContent;
    }

    if (typeof nav?.share === 'function') {
      try {
        if (typeof File === 'function') {
          const shareFileObj = new File([payload], filename, { type: mimeType });
          if (typeof nav.canShare !== 'function' || nav.canShare({ files: [shareFileObj] })) {
            await nav.share({ files: [shareFileObj], title: filename });
            return true;
          }
        }
        await nav.share({ title: filename, text: textContent });
        return true;
      } catch (err) {
        if (err?.name === 'AbortError') return false;
      }
    }

    const blob = new Blob([payload], { type: `${mimeType};charset=utf-8` });
    this.exportDownload(blob, filename);
    return true;
  }

  async _copyFormatted(message, format) {
    const sheet = getSheet();
    if (!sheet) return;
    const forStructuredFormat = format === 'json' || format === 'md';
    const { matrix, hasHeader } = sheet.getCopyMatrix({ forStructuredFormat });
    const text = CsvHandle.formatData(format, matrix, true, hasHeader);
    const html = format === 'html' ? text : '';
    if (await copyToClipboard(text, html)) {
      Notification.quick(message);
    } else if (globalThis.navigator?.clipboard?.writeText) {
      Notification.quick('Clipboard copy not permitted by browser');
    }
  }

  async copyTsv() { return this._copyFormatted('Copied selection as TSV', 'tsv'); }
  async copyCsv() { return this._copyFormatted('Copied selection as CSV', 'csv'); }
  async copyHtml() { return this._copyFormatted('Copied selection as HTML table', 'html'); }
  async copyMarkdown() { return this._copyFormatted('Copied selection as Markdown table', 'md'); }
  async copyJson() { return this._copyFormatted('Copied selection as JSON to clipboard', 'json'); }

  async copyDistinct() {
    const sheet = getSheet();
    if (!sheet) return;
    const result = sheet.getDistinctSelectionValues();
    if (result.exceeded === 'cells') {
      return Notification.warning(
        `Selection has ${formatThousands(result.scannedCells)} cells (max ${formatThousands(result.limit)} for Copy Distinct Values).`,
        'Selection Too Large'
      );
    }
    if (result.exceeded === 'distinct') {
      return Notification.warning(
        `Selection exceeds the maximum of ${formatThousands(result.limit)} distinct values.`,
        'Too Many Distinct Values'
      );
    }
    const text = result.values.join('\n');
    if (await copyToClipboard(text)) {
      const count = result.values.length;
      Notification.quick(`Copied ${formatThousands(count)} distinct value${count === 1 ? '' : 's'} to clipboard`);
    } else if (globalThis.navigator?.clipboard?.writeText) {
      Notification.quick('Clipboard copy not permitted by browser');
    }
  }

  static serializeMatrix(matrix, dialectOverride) {
    const d = dialectOverride || CsvHandle.getDefaultDialect();
    return new CsvSerializer({
      delimiter: d.delimiter,
      lineTerminator: d.lineTerminator,
      isStrict: d.isStrict,
      fixedWidth: d.fixedWidth,
      preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty)
    }).serialize(matrix);
  }
}
