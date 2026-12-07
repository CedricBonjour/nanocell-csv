import { Dataframe } from '../core/Dataframe.js';
import { IndexedDataframe } from '../core/IndexedDataframe.js';
import {
  CsvSerializer,
  CsvChunkWriter,
  HeaderDetector,
  TextCodec,
  normalizeDelimiter,
  normalizeLineTerminator,
  supportsBom,
  formatEncodingLabel,
} from '../core/Csv.js';
import { dom, getSheet, settings } from './state.js';
import {
  downloadBlob,
  copyToClipboard,
  formatThousands,
  extractLinkParam,
  hasLinkParam,
  normalizeRemoteCsvUrl,
  deriveRemoteFileName,
  buildNanoCellLink,
  formatCompactBytes,
} from './utils.js';
import { Notification, showBrowserCompatibilityNotice } from './Notification.js';
import { DialogManager, RemoteErrorDialog, LargeFileEditDialog } from './Dialogs.js';
import { recentFilesStore } from './RecentFilesStore.js';
import CsvWorker from './csvWorker.js?worker';
import CsvWriteWorker from './csvWriteWorker.js?worker';

export { extractLinkParam };

const WRITE_CHUNK_ROWS = 2000;
const INDEX_BLOCK_STRIDE = 64;

const EXPORT_FORMATS = {
  csv: { ext: 'csv', mime: 'text/csv' },
  tsv: { ext: 'tsv', mime: 'text/tab-separated-values' },
  json: { ext: 'json', mime: 'application/json' },
  md: { ext: 'md', mime: 'text/markdown' },
};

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
    this.handle = null;
    this.file = null;
    this.remoteUrl = null;
    this.remoteMeta = null;
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this.viewOnly = false;
    this.isIndexedMode = false;
    this.isSaving = false;
    this._localLoadMode = 'auto';
    this._forceReadOnly = null;
    this._indexedDf = null;
    this._loadingEditUpgrade = false;
    this._showIndexedToast = false;
    this._readProgressText = null;
    this._saveProgressText = null;
    this.detectedEncoding = 'utf-8';
    this.detectedSeparator = ',';
    this.dialect = CsvHandle.getDefaultDialect();
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._pendingDialectKeep = null;
    this._eolSeen = false;
    this.readId = 0;
    this._writeId = 0;
    this._writeWaiter = null;
    this._launchingHandle = null;
    this._receivedMessageHandle = null;
    this._suggestedFileName = null;
    this._rollbackState = null;
    this._recentStore = options.recentStore !== undefined ? options.recentStore : recentFilesStore;
    this._recentEntryId = null;
    this._isSampleLoad = false;
    this._resetPartialLoadState();
    this.worker = options.worker !== undefined ? options.worker : (typeof Worker !== 'undefined' ? new CsvWorker() : null);
    this.worker?.addEventListener('message', (event) => {
      const cmd = event?.data?.cmd;
      if (cmd === 'chunk_loaded') this.onChunkLoaded(event.data);
      else if (cmd === 'read_progress') this.onReadProgress(event.data);
      else if (cmd === 'read_error') this.onReadError(event.data);
      else if (cmd === 'index_ready') this.onIndexReady(event.data);
      else if (cmd === 'index_progress') this.onIndexProgress(event.data);
      else if (cmd === 'index_complete') this.onIndexComplete(event.data);
      else if (cmd === 'block_loaded') this.onBlockLoaded(event.data);
    });
    this.worker?.addEventListener('error', (event) => {
      this._onReadWorkerError(event);
    });
    this.writeWorker = options.writeWorker !== undefined ? options.writeWorker : (typeof Worker !== 'undefined' ? new CsvWriteWorker() : null);
    this.writeWorker?.addEventListener('message', (event) => {
      const msg = event?.data;
      const waiter = this._writeWaiter;
      if (!waiter || !msg) return;
      if (msg.writeId !== undefined && msg.writeId !== waiter.writeId) return;
      this._writeWaiter = null;
      waiter.resolve(msg);
    });
    this.writeWorker?.addEventListener('error', (event) => {
      const waiter = this._writeWaiter;
      if (!waiter) return;
      this._writeWaiter = null;
      waiter.reject(new Error(event?.message || 'Background write worker encountered an error.'));
    });
  }

  get progressStatusText() {
    return this._saveProgressText || this._readProgressText || null;
  }

  get hasFile() {
    return Boolean(this.file || this.handle || this.remoteUrl);
  }

  _clearRemoteState() {
    this.remoteUrl = null;
    this.remoteMeta = null;
  }

  _snapshotRollbackState(shouldRestoreLocation = false) {
    let prevLocationHref = null;
    if (shouldRestoreLocation) {
      try {
        prevLocationHref = (this.win?.location?.pathname || '/app/') + (this.win?.location?.search || '');
      } catch {}
    }
    return {
      handle: this.handle,
      file: this.file,
      remoteUrl: this.remoteUrl,
      remoteMeta: this.remoteMeta ? { ...this.remoteMeta } : null,
      localLoadMode: this._localLoadMode,
      forceReadOnly: this._forceReadOnly,
      isIndexedMode: this.isIndexedMode,
      indexedDf: this._indexedDf,
      viewOnly: this.viewOnly,
      isFirstChunkLoaded: this.isFirstChunkLoaded,
      isReadComplete: this.isReadComplete,
      suggestedFileName: this._suggestedFileName,
      dialect: this.dialect ? { ...this.dialect } : CsvHandle.getDefaultDialect(),
      detectedEncoding: this.detectedEncoding,
      detectedSeparator: this.detectedSeparator,
      dialectModified: this._dialectModified,
      hasHeaderModified: this._hasHeaderModified,
      headerEvaluated: this._headerEvaluated,
      eolSeen: this._eolSeen,
      syntheticRowCount: this._syntheticRowCount,
      sampledChunks: this._sampledChunks,
      totalPreviewChunks: this._totalPreviewChunks,
      localPreviewBytes: this._localPreviewBytes,
      knownOversized: this._knownOversized,
      streamInterrupted: this._streamInterrupted,
      recentEntryId: this._recentEntryId,
      isSampleLoad: this._isSampleLoad,
      docTitle: this.doc ? this.doc.title : null,
      prevLocationHref,
    };
  }

  _restoreRollbackState() {
    const snap = this._rollbackState;
    this._rollbackState = null;
    if (!snap) return false;

    this.handle = snap.handle;
    this.file = snap.file;
    this.remoteUrl = snap.remoteUrl;
    this.remoteMeta = snap.remoteMeta ? { ...snap.remoteMeta } : null;
    this._localLoadMode = snap.localLoadMode;
    this._forceReadOnly = snap.forceReadOnly;
    this.isIndexedMode = snap.isIndexedMode;
    this._indexedDf = snap.indexedDf;
    this.viewOnly = snap.viewOnly;
    this.isFirstChunkLoaded = snap.isFirstChunkLoaded;
    this.isReadComplete = snap.isReadComplete;
    this._suggestedFileName = snap.suggestedFileName;
    this.dialect = snap.dialect ? { ...snap.dialect } : CsvHandle.getDefaultDialect();
    this.detectedEncoding = snap.detectedEncoding;
    this.detectedSeparator = snap.detectedSeparator;
    this._dialectModified = snap.dialectModified;
    this._hasHeaderModified = snap.hasHeaderModified;
    this._headerEvaluated = snap.headerEvaluated;
    this._eolSeen = snap.eolSeen;
    this._syntheticRowCount = snap.syntheticRowCount;
    this._sampledChunks = snap.sampledChunks;
    this._totalPreviewChunks = snap.totalPreviewChunks;
    this._localPreviewBytes = snap.localPreviewBytes;
    this._knownOversized = snap.knownOversized;
    this._streamInterrupted = snap.streamInterrupted;
    this._recentEntryId = snap.recentEntryId ?? null;
    this._isSampleLoad = Boolean(snap.isSampleLoad);
    this._readProgressText = null;
    this._pendingDialectKeep = null;
    if (this.doc && snap.docTitle !== null) this.doc.title = snap.docTitle;
    if (snap.prevLocationHref !== null) {
      try {
        this.win?.history?.replaceState?.(null, '', snap.prevLocationHref);
      } catch {}
    }
    if (snap.isIndexedMode && snap.file && this.worker) {
      this._pendingDialectKeep = (snap.dialectModified || snap.hasHeaderModified)
        ? {
            ...(snap.dialectModified ? { lineTerminator: snap.dialect.lineTerminator, fixedWidth: snap.dialect.fixedWidth, isStrict: snap.dialect.isStrict } : {}),
            ...(snap.hasHeaderModified ? { hasHeader: snap.dialect.hasHeader } : {}),
          }
        : null;
      this.readIndexed(snap.file, {
        encoding: snap.dialectModified ? snap.dialect.encoding : null,
        delimiter: snap.dialectModified ? snap.dialect.delimiter : null,
      });
    }
    return true;
  }

  _onReadWorkerError(event) {
    if (this.readId <= 0 || this.isReadComplete) return;
    const message = event?.message || 'Background CSV worker encountered an error.';
    if (this.remoteUrl) {
      this.onReadError({
        readId: this.readId,
        url: this.remoteUrl,
        code: 'worker_error',
        message,
      });
      return;
    }
    this.isReadComplete = true;
    this._readProgressText = null;
    this._loadingEditUpgrade = false;
    this._pendingDialectKeep = null;
    getSheet()?.finishLoading?.({ trim: false });
    dom.fileInfoPane?.refresh?.();
    Notification.error(message, 'Worker Error');
  }

  _resetPartialLoadState() {
    this._syntheticRowCount = 0;
    this._sampledChunks = 0;
    this._totalPreviewChunks = 0;
    this._localPreviewBytes = 0;
    this._knownOversized = false;
    this._streamInterrupted = false;
  }

  getPartialLoadInfo(sheet = getSheet()) {
    if (!this.viewOnly && !this._streamInterrupted) return null;
    if (!sheet?.df || sheet.df.height <= 0) return null;
    const isRemote = Boolean(this.remoteUrl);
    if (!isRemote && !this.file && !this.handle) return null;

    let kind = 'local-range';
    if (this._streamInterrupted) {
      kind = 'remote-interrupted';
    } else if (isRemote) {
      kind = this.remoteMeta?.mode === 'range' ? 'remote-range' : 'remote-truncated';
    }

    let sourceDomain = null;
    if (this.remoteUrl) {
      try {
        sourceDomain = new URL(this.remoteUrl).hostname.replace(/^www\./i, '') || null;
      } catch {}
    }

    let totalSize = isRemote
      ? (this.remoteMeta?.size ?? null)
      : (this.file?.size ?? null);
    const bytesLoaded = isRemote
      ? (this.remoteMeta?.bytesTransferred || null)
      : (this._localPreviewBytes || null);
    const displayedRows = Math.max(0, (sheet.df.height || 0) - this._syntheticRowCount);
    const parsedLimit = Number(settings.editMaxFileSize);
    const editMaxFileSizeMb = (Number.isFinite(parsedLimit) && parsedLimit > 0) ? parsedLimit : 10;

    if (isRemote && totalSize !== null) {
      if ((bytesLoaded && totalSize < bytesLoaded) || (kind === 'remote-truncated' && !this._knownOversized && totalSize <= editMaxFileSizeMb * 1_000_000)) {
        totalSize = null;
      }
    }

    return {
      readId: this.readId,
      kind,
      isRemote,
      isComplete: Boolean(this.isReadComplete),
      totalSize,
      bytesLoaded,
      displayedRows,
      sampledChunks: this._sampledChunks,
      totalChunks: this._totalPreviewChunks,
      knownOversized: this._knownOversized,
      editMaxFileSizeMb,
      sourceUrl: this.remoteUrl || null,
      sourceDomain,
    };
  }

  _cleanRemoteQueryParam() {
    try {
      const search = this.win?.location?.search || '';
      if (hasLinkParam(search)) {
        this.win?.history?.replaceState?.(null, '', this.win.location.pathname || '/app/');
      }
    } catch {}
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

  _warnIfSaving() {
    if (!this.isSaving) return false;
    Notification.warning('File is currently saving. Please wait until saving finishes.', 'Saving');
    return true;
  }

  _warnIfBusy() {
    return this._warnIfLoading() || this._warnIfSaving();
  }

  _warnIfIndexedReadOnly(title = 'Large File Read-Only') {
    if (!this.isIndexedMode) return false;
    Notification.warning(
      'File is streaming in Large File Read-Only mode. Click the lock icon in the footer to load in Edit mode.',
      title
    );
    return true;
  }

  confirmIfUnsaved(action, force = false) {
    const sheet = getSheet();
    this._commitActiveEdit(sheet);
    return (sheet && !sheet.df.isSaved && !force)
      ? Notification.choice('Changes will be lost ? ', action)
      : action();
  }

  _recordActiveRecent({ isPartial = false, cols = null, rows = null } = {}) {
    if (!this._recentStore || this._isSampleLoad) return;
    const expectedReadId = this.readId;

    if (this.remoteUrl) {
      const url = this.remoteUrl;
      const originalUrl = this.remoteMeta?.originalUrl || url;
      const name = this.remoteMeta?.name || deriveRemoteFileName(url);
      const size = typeof this.remoteMeta?.size === 'number'
        ? this.remoteMeta.size
        : (typeof this.file?.size === 'number' ? this.file.size : null);
      Promise.resolve(this._recentStore.recordOnline({
        url,
        originalUrl,
        name,
        size,
        cols,
        rows: isPartial ? null : rows,
        isPartial: Boolean(isPartial),
      })).then((entry) => {
        if (entry && this.readId === expectedReadId && this.remoteUrl === url) {
          this._recentEntryId = entry.id;
          dom.recentFilesPane?.refresh?.();
        }
      }).catch(() => {});
      return;
    }

    if (this.handle && typeof this.handle.getFile === 'function') {
      const activeHandle = this.handle;
      const name = this.file?.name || activeHandle.name || 'untitled.csv';
      const size = typeof this.file?.size === 'number' ? this.file.size : null;
      Promise.resolve(this._recentStore.recordLocal({
        handle: activeHandle,
        file: this.file,
        name,
        size,
        cols,
        rows: isPartial ? null : rows,
        isPartial: Boolean(isPartial),
      })).then((entry) => {
        if (entry && this.readId === expectedReadId && this.handle === activeHandle) {
          this._recentEntryId = entry.id;
          dom.recentFilesPane?.refresh?.();
        }
      }).catch(() => {});
    }
  }

  loadFile(file, handle = null, force = false, { localMode = 'auto', isSample = false } = {}) {
    if (!file) return;
    if (this._warnIfSaving()) return;
    return this.confirmIfUnsaved(() => {
      this._clearRemoteState();
      this._cleanRemoteQueryParam();
      this._recentEntryId = null;
      this._isSampleLoad = Boolean(isSample);
      this.handle = handle;
      this.file = file;
      if (this.doc) this.doc.title = file.name || 'csv';
      if (localMode === 'indexed') {
        this.readIndexed(file);
      } else {
        this.read(file, { localMode });
      }
    }, force);
  }

  loadUrl(rawUrl, force = false, { updateLocation = false } = {}) {
    if (this._warnIfSaving()) return false;
    const norm = normalizeRemoteCsvUrl(rawUrl, { allowImplicitScheme: true });
    if (!norm) {
      Notification.warning('Invalid URL. Only public http:// and https:// CSV URLs are supported.', 'Invalid URL', 4000);
      return false;
    }
    return this.confirmIfUnsaved(() => {
      if (!this._rollbackState) {
        this._rollbackState = this._snapshotRollbackState(updateLocation);
      }
      const initialName = deriveRemoteFileName(norm.url);
      this._recentEntryId = null;
      this._isSampleLoad = false;
      this.handle = null;
      this.file = null;
      this._localLoadMode = 'auto';
      this._forceReadOnly = null;
      this.isIndexedMode = false;
      this._indexedDf = null;
      this.remoteUrl = norm.url;
      this.remoteMeta = {
        url: norm.url,
        originalUrl: norm.originalUrl,
        name: initialName,
        size: null,
        lastModified: null,
        mode: null,
        truncated: false,
        bytesTransferred: 0,
      };
      this._suggestedFileName = initialName;
      if (this.doc) this.doc.title = initialName;
      if (updateLocation) {
        try {
          const basePath = this.win?.location?.pathname || '/app/';
          this.win?.history?.replaceState?.(null, '', `${basePath}?link=${encodeURIComponent(norm.url)}`);
        } catch {}
      }
      this.readUrl(norm.url);
    }, force);
  }

  async copyShareLink() {
    if (!this.remoteUrl) {
      Notification.quick('No remote URL is currently open.');
      return false;
    }
    const shareUrl = buildNanoCellLink(this.remoteUrl, this.win?.location?.origin);
    if (await copyToClipboard(shareUrl)) {
      Notification.quick('Copied shareable NanoCell ?link= URL', 2500, 'success');
      return true;
    }
    Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
    return false;
  }

  async launchFile(handle, force = false, { localMode = 'auto' } = {}) {
    if (!handle || typeof handle.getFile !== 'function' || this._launchingHandle === handle) return;
    if (this._warnIfSaving()) return;
    return this.confirmIfUnsaved(async () => {
      if (this._launchingHandle === handle) return;
      this._launchingHandle = handle;
      try {
        this.loadFile(await handle.getFile(), handle, true, { localMode });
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
      this.loadFile(file, null, true, { isSample: true });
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
        const data = event?.data;
        if (!data || typeof data !== 'object') return;
        const expectedOrigin = win.location?.origin;
        if (expectedOrigin && expectedOrigin !== 'null' && event.origin && event.origin !== expectedOrigin) return;
        if (data.type === 'nanocell:load-extracted' && (!win.opener || event.source === win.opener)) {
          this.loadExtractedData(data);
          return;
        }
        const fileHandle = data.fileHandle;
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
        if (file) {
          this.loadFile(file, null);
          return;
        }
        const uriList = event.dataTransfer?.getData?.('text/uri-list') || event.dataTransfer?.getData?.('text/plain') || '';
        const droppedLine = uriList
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line && !line.startsWith('#'));
        if (droppedLine && /^https?:\/\//i.test(droppedLine)) {
          const norm = normalizeRemoteCsvUrl(droppedLine, { allowImplicitScheme: false });
          if (norm) this.loadUrl(norm.url, false, { updateLocation: true });
        }
      });
    }

    if (win.location?.search) {
      const linkUrl = extractLinkParam(win.location.search);
      if (linkUrl) {
        this.loadUrl(linkUrl, true);
      } else if (hasLinkParam(win.location.search)) {
        Notification.warning('Invalid URL in ?link= parameter. Only public http:// and https:// URLs are supported.', 'Invalid Link', 4500);
      } else {
        const params = new URLSearchParams(win.location.search);
        const sample = params.get('sample');
        if (sample) this.loadSample(sample);
        if (params.has('shared')) {
          this.consumeSharedFile(win);
        }
      }
    }

    const extractMatch = /^#extract=([a-z0-9-]+)$/i.exec(win.location?.hash || '');
    if (extractMatch) {
      this._claimExtractedSheet(extractMatch[1], win);
    }

    try { win.opener?.postMessage?.({ type: 'nanocell:ready' }, '*'); } catch {}
  }

  _claimExtractedSheet(token, win = this.win) {
    try {
      const cleanUrl = (win?.location?.pathname || '/app/') + (win?.location?.search || '');
      win?.history?.replaceState?.(null, '', cleanUrl);
    } catch {}
    const BC = win?.BroadcastChannel ?? globalThis.BroadcastChannel;
    if (typeof BC !== 'function') return;
    const channel = new BC('nanocell-extract');
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeoutId);
      try { channel.close(); } catch {}
    };
    channel.onmessage = (event) => {
      const data = event?.data;
      if (settled || !data || data.type !== 'nanocell:extract-payload' || data.token !== token) return;
      settled = true;
      cleanup();
      this.loadExtractedData(data);
    };
    const timeoutId = setTimeout(cleanup, 15000);
    channel.postMessage({ type: 'nanocell:extract-claim', token });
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

  onReadProgress(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    if (this.remoteMeta) {
      if (data.fileName) {
        this.remoteMeta.name = data.fileName;
        this._suggestedFileName = data.fileName;
        if (this.doc) this.doc.title = data.fileName;
      }
      if (data.totalSize !== undefined) this.remoteMeta.size = data.totalSize;
      if (data.lastModified != null) this.remoteMeta.lastModified = data.lastModified;
      if (data.remoteMode) this.remoteMeta.mode = data.remoteMode;
    }
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (footerCenter && !this.isFirstChunkLoaded) {
      if (data.phase === 'probing') {
        footerCenter.textContent = 'Connecting...';
      } else if (data.phase === 'sampling') {
        footerCenter.textContent = data.totalSize
          ? `Sampling ${formatCompactBytes(data.totalSize)}...`
          : 'Sampling remote CSV...';
      } else if (data.phase === 'streaming') {
        footerCenter.textContent = data.bytesLoaded > 0
          ? `Streaming ${formatCompactBytes(data.bytesLoaded)}...`
          : 'Downloading...';
      }
    }
    dom.fileInfoPane?.refresh?.();
  }

  onReadError(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    const failedUrl = data.url || this.remoteUrl || '';
    this.isReadComplete = true;

    if (!this.isFirstChunkLoaded) {
      if (!this._restoreRollbackState()) {
        this._clearRemoteState();
        this._resetPartialLoadState();
        this._recentEntryId = null;
        if (this.doc) this.doc.title = this.file?.name || this.handle?.name || 'csv';
      }
      getSheet()?.refresh?.();
      if (dom.cellDialog?.isOpen) dom.cellDialog.syncFromSheet?.();
    } else {
      this._rollbackState = null;
      this._streamInterrupted = true;
      getSheet()?.finishLoading?.({ trim: false });
      const activeSheet = getSheet();
      this._recordActiveRecent({ isPartial: true, cols: activeSheet?.df?.width ?? null, rows: null });
    }
    dom.fileInfoPane?.refresh?.();
    dom.recentFilesPane?.refresh?.();

    if (DialogManager.container) {
      RemoteErrorDialog.show({
        code: data.code,
        url: failedUrl,
        status: data.status,
        statusText: data.statusText,
        message: data.message,
        onRetry: failedUrl ? () => this.loadUrl(failedUrl, true) : null,
      });
    } else {
      const title = data.code === 'cors_or_network' ? 'CORS / Network Error' : 'Remote Load Error';
      Notification.error(data.message || 'Could not load remote CSV.', title);
    }
  }

  onChunkLoaded(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (footerCenter) {
      if (typeof data.status === 'number' && data.status >= 0) {
        footerCenter.innerHTML = `${Math.round(data.status * 100)}%`;
      } else if (data.bytesLoaded > 0) {
        footerCenter.textContent = `Streaming ${formatCompactBytes(data.bytesLoaded)}...`;
      }
    }

    if (data.viewOnly !== undefined) {
      this.viewOnly = Boolean(data.viewOnly);
    }
    const dividerCount = Number(data.dividerCount) || 0;
    if (dividerCount > 0) this._syntheticRowCount += dividerCount;
    if (data.sampledChunks != null) this._sampledChunks = Number(data.sampledChunks) || 0;
    if (data.totalChunks != null) this._totalPreviewChunks = Number(data.totalChunks) || 0;
    if (!this.remoteUrl && data.bytesLoaded != null) {
      this._localPreviewBytes = Number(data.bytesLoaded) || 0;
    }
    if (data.knownOversized) this._knownOversized = true;
    if (this.remoteMeta) {
      if (data.fileName) {
        this.remoteMeta.name = data.fileName;
        this._suggestedFileName = data.fileName;
        if (this.doc) this.doc.title = data.fileName;
      }
      if (data.totalSize !== undefined) this.remoteMeta.size = data.totalSize;
      if (data.lastModified != null) this.remoteMeta.lastModified = data.lastModified;
      if (data.remoteMode) this.remoteMeta.mode = data.remoteMode;
      if (data.truncated !== undefined) this.remoteMeta.truncated = Boolean(data.truncated);
      if (data.bytesTransferred != null) this.remoteMeta.bytesTransferred = data.bytesTransferred;
    }

    const isFirst = data.isFirstChunk || (!this.isFirstChunkLoaded && data.chunk != null);
    const isComplete = (typeof data.status === 'number' && data.status >= 1) || Boolean(data.isComplete);
    if (!isComplete && !this.viewOnly) {
      if (typeof data.status === 'number' && data.status >= 0) {
        this._readProgressText = `Loading ${Math.round(data.status * 100)}%...`;
      } else if (data.bytesLoaded > 0) {
        this._readProgressText = `Streaming ${formatCompactBytes(data.bytesLoaded)}...`;
      }
    } else if (isComplete) {
      this._readProgressText = null;
    }
    let sheet;

    if (isFirst) {
      this._rollbackState = null;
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
      const resolvedReadOnly = !this.viewOnly && (
        this._forceReadOnly !== null ? Boolean(this._forceReadOnly) : Boolean(settings.readOnlyOnOpen)
      );
      sheet = getSheet();
      sheet?.loadDataframe(df, {
        viewOnly: this.viewOnly,
        indexedReadOnly: false,
        readOnly: resolvedReadOnly,
        isLoading: !isComplete,
      });
      if (!isComplete && this.remoteUrl) {
        this._recordActiveRecent({ isPartial: true, cols: df.width, rows: null });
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
      if (sheet && this.viewOnly && !sheet.viewOnly) {
        sheet.viewOnly = true;
        sheet.readOnly = false;
        sheet.syncLock?.({ silent: true });
      }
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
      if (data.cachedBytes && this.remoteUrl && !this.viewOnly && typeof File === 'function') {
        const cachedName = this.remoteMeta?.name || deriveRemoteFileName(this.remoteUrl);
        this.file = new File([data.cachedBytes], cachedName, {
          type: 'text/csv',
          lastModified: this.remoteMeta?.lastModified || Date.now(),
        });
      }
      if (sheet) this.onReadComplete(sheet);
      const isPartial = Boolean(this.viewOnly || this._streamInterrupted);
      this._recordActiveRecent({
        isPartial,
        cols: sheet?.df?.width ?? null,
        rows: isPartial ? null : (sheet?.df?.height ?? null),
      });
      dom.fileInfoPane?.refresh?.();
      dom.recentFilesPane?.refresh?.();

      if (this._loadingEditUpgrade && !this.viewOnly && sheet?.df) {
        this._loadingEditUpgrade = false;
        Notification.quick(
          `Loaded full file in Edit mode (${formatThousands(sheet.df.height)} rows)`,
          3000,
          'success'
        );
      } else {
        this._loadingEditUpgrade = false;
      }
    }
  }

  onReadComplete(sheet = getSheet()) {
    if (!sheet) return;
    const trimmed = sheet.finishLoading({ trim: Boolean(settings.trim) });
    if (trimmed && !this._hasHeaderModified) {
      const detected = HeaderDetector.detect(sheet.df.data);
      if (detected !== Boolean(sheet.df.hasHeader)) {
        this.setHasHeader(detected, { userInitiated: false });
      }
    }
  }

  onIndexReady(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    this._rollbackState = null;
    this.isFirstChunkLoaded = true;
    this.viewOnly = false;
    this.isIndexedMode = true;
    this._localLoadMode = 'indexed';
    this._readProgressText = data.isComplete
      ? null
      : `Indexing ${Math.round((Number(data.status) || 0) * 100)}%...`;

    const defaults = CsvHandle.getDefaultDialect();
    const kept = this._pendingDialectKeep;
    this._pendingDialectKeep = null;
    this._eolSeen = Boolean(data.eol);
    const encoding = data.encoding || defaults.encoding;
    const firstBlockRows = data.firstBlockRows?.length > 0 ? data.firstBlockRows : [['']];
    const hasHeader = kept?.hasHeader !== undefined
      ? Boolean(kept.hasHeader)
      : HeaderDetector.detect(firstBlockRows);
    this._hasHeaderModified = kept?.hasHeader !== undefined;
    this._headerEvaluated = true;
    this._applyDialect({
      encoding,
      delimiter: data.sep || defaults.delimiter,
      lineTerminator: kept?.lineTerminator ?? data.eol ?? defaults.lineTerminator,
      hasBom: data.hasBom !== undefined ? Boolean(data.hasBom) : false,
      hasHeader,
      fixedWidth: kept?.fixedWidth ?? defaults.fixedWidth,
      isStrict: kept?.isStrict ?? defaults.isStrict,
    }, Boolean(kept?.lineTerminator !== undefined || kept?.fixedWidth !== undefined || kept?.isStrict !== undefined));

    const currentReadId = this.readId;
    const df = new IndexedDataframe({
      stride: data.stride || INDEX_BLOCK_STRIDE,
      totalRows: data.totalRows,
      colCount: data.colCount,
      indexedBlocks: data.indexedBlocks,
      hasHeader,
      firstBlockRows,
      onRequestBlock: (blockIndex) => {
        if (this.readId === currentReadId && this.isIndexedMode) {
          this.postToWorker('fetch_block', { readId: currentReadId, blockIndex });
        }
      },
    });
    if (data.isComplete) {
      df.updateIndexProgress({ isComplete: true });
    }
    this._indexedDf = df;

    const sheet = getSheet();
    sheet?.loadDataframe(df, {
      viewOnly: false,
      indexedReadOnly: true,
      readOnly: false,
      isLoading: false,
    });
    dom.fileInfoPane?.refresh?.();
    this._recordActiveRecent({
      isPartial: !data.isComplete,
      cols: data.colCount ?? df.width,
      rows: data.isComplete ? (data.totalRows ?? df.height) : null,
    });
  }

  onIndexProgress(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    if (!this._indexedDf) return;
    this._indexedDf.updateIndexProgress({
      totalRows: data.totalRows,
      colCount: data.colCount,
      indexedBlocks: data.indexedBlocks,
      isComplete: false,
    });
    this._readProgressText = `Indexing ${Math.round((Number(data.status) || 0) * 100)}%...`;
    const sheet = getSheet();
    sheet?.refreshScrollbars?.();
    sheet?.refresh?.();
  }

  onIndexComplete(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    this.isReadComplete = true;
    this._readProgressText = null;
    if (this._indexedDf) {
      this._indexedDf.updateIndexProgress({
        totalRows: data.totalRows,
        colCount: data.colCount,
        indexedBlocks: data.indexedBlocks,
        isComplete: true,
      });
    }
    const sheet = getSheet();
    sheet?.refreshScrollbars?.();
    sheet?.refresh?.();
    dom.fileInfoPane?.refresh?.();
    this._recordActiveRecent({
      isPartial: false,
      cols: data.colCount ?? this._indexedDf?.width ?? null,
      rows: data.totalRows ?? this._indexedDf?.height ?? null,
    });

    if (this._showIndexedToast) {
      this._showIndexedToast = false;
      Notification.info(
        `Streaming full file in Read-Only mode (${formatThousands(data.totalRows)} rows) — click lock icon to edit.`,
        'Large File Read-Only',
        4500
      );
    }
  }

  onBlockLoaded(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    if (!this._indexedDf) return;
    this._indexedDf.setBlock(data.blockIndex, data.rows || []);
    getSheet()?.refresh?.();
    if (dom.cellDialog?.isOpen) dom.cellDialog.syncFromSheet?.();
  }

  readIndexed(file, overrides = {}) {
    if (this.worker && this.readId > 0 && (!this.isReadComplete || this.isIndexedMode)) {
      this.postToWorker('abort', {});
    }
    this._rollbackState = null;
    const currentReadId = ++this.readId;
    this.file = file;
    this._suggestedFileName = null;
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this.viewOnly = false;
    this.isIndexedMode = true;
    this._localLoadMode = 'indexed';
    this._forceReadOnly = null;
    this._indexedDf = null;
    this._loadingEditUpgrade = false;
    this._readProgressText = 'Indexing...';
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._eolSeen = false;
    this._resetPartialLoadState();

    const defaults = CsvHandle.getDefaultDialect();
    const initialEncoding = overrides.encoding ? String(overrides.encoding).toLowerCase() : 'utf-8';
    const initialSep = overrides.delimiter ? normalizeDelimiter(overrides.delimiter) : ',';
    this._applyDialect({
      ...defaults,
      encoding: initialEncoding,
      delimiter: initialSep,
      hasBom: false,
    }, false);

    this.postToWorker('index_local', {
      readId: currentReadId,
      file,
      stride: INDEX_BLOCK_STRIDE,
      trimUnquoted: Boolean(settings.trimUnquoted),
      preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
      encodingOverride: overrides.encoding ?? null,
      delimiterOverride: overrides.delimiter ?? null,
    });
  }

  _captureUserDialectOverrides() {
    if (!this._dialectModified && !this._hasHeaderModified) {
      return { encoding: null, delimiter: null, keepExtra: null };
    }
    const current = this.getEditableDialect();
    return {
      encoding: this._dialectModified ? current.encoding : null,
      delimiter: this._dialectModified ? current.delimiter : null,
      keepExtra: {
        ...(this._dialectModified ? { lineTerminator: current.lineTerminator, fixedWidth: current.fixedWidth, isStrict: current.isStrict } : {}),
        ...(this._hasHeaderModified ? { hasHeader: current.hasHeader } : {}),
      },
    };
  }

  /**
   * Tier 1 (Sampled Preview) -> Tier 2 (Large File Indexed Read-Only streaming, no prompt).
   */
  async loadFullFile() {
    if (this._warnIfBusy()) return false;
    if (this.remoteUrl || !this.viewOnly || (!this.handle && !this.file)) return false;
    try {
      const file = this.handle !== null ? await this.handle.getFile() : this.file;
      if (!file) return false;
      const { encoding, delimiter, keepExtra } = this._captureUserDialectOverrides();
      this._pendingDialectKeep = keepExtra;
      this._showIndexedToast = true;
      this.readIndexed(file, { encoding, delimiter });
      return true;
    } catch (err) {
      this._pendingDialectKeep = null;
      this._showIndexedToast = false;
      console.error('Failed to index full local file:', err);
      Notification.error(err?.message || 'Could not load full local file.');
      return false;
    }
  }

  /**
   * Tier 2 (Large File Indexed Read-Only) -> Tier 3 (Full In-Memory Edit Mode).
   * Prompts with LargeFileEditDialog for every file in Indexed Read-Only mode unless "Don't ask again" is set.
   */
  requestEditModeFromIndexed() {
    if (!this.isIndexedMode || this._warnIfBusy()) return false;
    const proceed = () => this._loadLocalInFullEditMode();
    if (!settings.skipLargeEditPrompt && DialogManager.container) {
      LargeFileEditDialog.show({
        fileSize: this.file?.size ?? null,
        onConfirm: proceed,
      });
      return true;
    }
    return proceed();
  }

  async _loadLocalInFullEditMode() {
    if (this._warnIfBusy()) return false;
    if (this.remoteUrl || (!this.handle && !this.file)) return false;
    try {
      const file = this.handle !== null ? await this.handle.getFile() : this.file;
      if (!file) return false;
      const { encoding, delimiter, keepExtra } = this._captureUserDialectOverrides();
      this._pendingDialectKeep = keepExtra;
      this._loadingEditUpgrade = true;
      this.read(file, { localMode: 'full', forceReadOnly: false, encoding, delimiter });
      return true;
    } catch (err) {
      this._pendingDialectKeep = null;
      this._loadingEditUpgrade = false;
      console.error('Failed to load full file in Edit mode:', err);
      Notification.error(err?.message || 'Could not load full file in Edit mode.');
      return false;
    }
  }

  read(file, overrides = {}) {
    if (this.worker && this.readId > 0 && (!this.isReadComplete || this.isIndexedMode)) {
      this.postToWorker('abort', {});
    }
    this._rollbackState = null;
    const currentReadId = ++this.readId;
    this.file = file;
    this._suggestedFileName = null;
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this.isIndexedMode = false;
    this._indexedDf = null;
    this._showIndexedToast = false;
    this._readProgressText = null;
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._eolSeen = false;
    this._resetPartialLoadState();

    const localMode = overrides.localMode ?? 'auto';
    this._localLoadMode = localMode === 'full' ? 'full' : 'auto';
    this._forceReadOnly = overrides.forceReadOnly !== undefined ? overrides.forceReadOnly : null;

    const defaults = CsvHandle.getDefaultDialect();
    const initialEncoding = overrides.encoding ? String(overrides.encoding).toLowerCase() : 'utf-8';
    const initialSep = overrides.delimiter ? normalizeDelimiter(overrides.delimiter) : ',';
    this._applyDialect({
      ...defaults,
      encoding: initialEncoding,
      delimiter: initialSep,
      hasBom: false,
    }, false);
    this.viewOnly = this._localLoadMode !== 'full'
      && ((file?.size ? file.size / 1000000 : 0) > Number(settings.editMaxFileSize));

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

  readUrl(url, overrides = {}) {
    if (this.worker && this.readId > 0 && (!this.isReadComplete || this.isIndexedMode)) {
      this.postToWorker('abort', {});
    }
    const currentReadId = ++this.readId;
    this.handle = null;
    this.file = null;
    this.isIndexedMode = false;
    this._indexedDf = null;
    this._localLoadMode = 'auto';
    this._forceReadOnly = null;
    this._loadingEditUpgrade = false;
    this._showIndexedToast = false;
    this._readProgressText = null;
    this.remoteUrl = url;
    if (!this.remoteMeta || this.remoteMeta.url !== url) {
      const name = deriveRemoteFileName(url);
      this.remoteMeta = {
        url,
        originalUrl: url,
        name,
        size: null,
        lastModified: null,
        mode: null,
        truncated: false,
        bytesTransferred: 0,
      };
      this._suggestedFileName = name;
    }
    this.isFirstChunkLoaded = false;
    this.isReadComplete = false;
    this.viewOnly = false;
    this._dialectModified = false;
    this._hasHeaderModified = false;
    this._headerEvaluated = false;
    this._eolSeen = false;
    this._resetPartialLoadState();
    const defaults = CsvHandle.getDefaultDialect();
    const initialEncoding = overrides.encoding ? String(overrides.encoding).toLowerCase() : 'utf-8';
    const initialSep = overrides.delimiter ? normalizeDelimiter(overrides.delimiter) : ',';
    this._applyDialect({
      ...defaults,
      encoding: initialEncoding,
      delimiter: initialSep,
      hasBom: false,
    }, false);
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (footerCenter) footerCenter.textContent = 'Connecting...';

    this.postToWorker('read_url', {
      readId: currentReadId,
      url,
      editMaxFileSize: Number(settings.editMaxFileSize),
      previewChunks: settings.previewChunks,
      previewRows: settings.previewRows,
      trimUnquoted: Boolean(settings.trimUnquoted),
      preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
      encodingOverride: overrides.encoding ?? null,
      delimiterOverride: overrides.delimiter ?? null,
    });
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

  async _withPicker(method, onPicked, onFallback, extraOptions = null) {
    const win = this.win;
    if (typeof win?.[method] !== 'function') {
      showBrowserCompatibilityNotice();
      return onFallback();
    }
    let picked;
    try {
      const opts = extraOptions ? { ...CsvHandle.pickerOptions, ...extraOptions } : CsvHandle.pickerOptions;
      picked = await win[method](opts);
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
    if (this._warnIfSaving()) return;
    if (this.handle === null && this.file === null && !this.remoteUrl) {
      return Notification.quick('No file to reload from.');
    }
    const preservedMode = this._localLoadMode;
    return this.confirmIfUnsaved(
      () => {
        if (this.handle !== null) return this.launchFile(this.handle, true, { localMode: preservedMode });
        if (this.remoteUrl) return this.loadUrl(this.remoteUrl, true);
        return this.loadFile(this.file, null, true, { localMode: preservedMode });
      },
      force
    );
  }

  reparse(overrides = {}, force = false) {
    if (this._warnIfSaving()) return;
    if (this.handle === null && this.file === null && !this.remoteUrl) {
      return Notification.quick('No file to re-parse.');
    }
    const preservedMode = this._localLoadMode;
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
        if (this.handle !== null) {
          const file = await this.handle.getFile();
          if (!file) return;
          this._pendingDialectKeep = keepExtra;
          if (preservedMode === 'indexed') {
            this.readIndexed(file, { encoding: nextEncoding, delimiter: nextDelimiter });
          } else {
            this.read(file, { localMode: preservedMode, encoding: nextEncoding, delimiter: nextDelimiter });
          }
          return;
        }
        if (this.file !== null) {
          this._pendingDialectKeep = keepExtra;
          if (preservedMode === 'indexed') {
            this.readIndexed(this.file, { encoding: nextEncoding, delimiter: nextDelimiter });
          } else {
            const effectiveMode = this.remoteUrl ? 'full' : preservedMode;
            this.read(this.file, { localMode: effectiveMode, encoding: nextEncoding, delimiter: nextDelimiter });
          }
          return;
        }
        if (this.remoteUrl) {
          this._pendingDialectKeep = keepExtra;
          this.readUrl(this.remoteUrl, { encoding: nextEncoding, delimiter: nextDelimiter });
        }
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

  _postToWriteWorker(writeId, cmd, data) {
    return new Promise((resolve, reject) => {
      this._writeWaiter = { writeId, resolve, reject };
      try {
        this.writeWorker.postMessage({ cmd, data });
      } catch (err) {
        this._writeWaiter = null;
        reject(err);
      }
    });
  }

  _abortWriteWorker(writeId) {
    if (this._writeWaiter && (!writeId || this._writeWaiter.writeId === writeId)) {
      this._writeWaiter = null;
    }
    try {
      this.writeWorker?.postMessage({ cmd: 'write_abort', data: { writeId } });
    } catch {}
  }

  async _runChunkedWritePass(matrix, dialect, onEncodedChunk, { preferBinaryUtf8 = true, onProgress = null } = {}) {
    const totalRows = matrix.length;
    const totalChunks = Math.max(1, Math.ceil(totalRows / WRITE_CHUNK_ROWS));

    if (this.writeWorker) {
      const writeId = ++this._writeId;
      try {
        const initRes = await this._postToWriteWorker(writeId, 'write_init', {
          writeId,
          dialect,
          preferBinaryUtf8,
        });
        if (initRes?.cmd === 'write_error') {
          throw new Error(initRes.message || 'Write worker initialization failed');
        }

        let lastRes = null;
        for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
          const start = chunkIndex * WRITE_CHUNK_ROWS;
          const end = Math.min(totalRows, start + WRITE_CHUNK_ROWS);
          const rows = totalRows > 0 ? matrix.slice(start, end) : [];
          const isFirst = chunkIndex === 0;
          const isLast = chunkIndex === totalChunks - 1;
          const res = await this._postToWriteWorker(writeId, 'write_chunk', {
            writeId,
            chunkIndex,
            rows,
            isFirst,
            isLast,
          });
          if (res?.cmd === 'write_fallback') {
            return {
              needsRestart: true,
              unrepresentableSample: res.unrepresentableSample,
            };
          }
          if (res?.cmd === 'write_error') {
            throw new Error(res.message || 'Failed to serialize CSV chunk');
          }
          await onEncodedChunk(res.payload, { chunkIndex, isFirst, isLast });
          lastRes = res;
          if (totalChunks > 1) {
            onProgress?.((chunkIndex + 1) / totalChunks);
          }
        }

        return {
          needsRestart: false,
          appliedEncoding: lastRes?.appliedEncoding || dialect.encoding,
          appliedHasBom: Boolean(lastRes?.appliedHasBom),
          fallbackUsed: Boolean(lastRes?.fallbackUsed),
          unrepresentableSample: lastRes?.unrepresentableSample,
        };
      } catch (err) {
        this._abortWriteWorker(writeId);
        throw err;
      }
    }

    // Headless / no-Worker fallback using the identical CsvChunkWriter logic
    const writer = new CsvChunkWriter(dialect, { preferBinaryUtf8 });
    let lastRes = null;
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * WRITE_CHUNK_ROWS;
      const end = Math.min(totalRows, start + WRITE_CHUNK_ROWS);
      const rows = totalRows > 0 ? matrix.slice(start, end) : [];
      const isFirst = chunkIndex === 0;
      const isLast = chunkIndex === totalChunks - 1;
      const res = writer.encodeChunk(rows, { isFirst, isLast });
      if (res.needsRestart) {
        return {
          needsRestart: true,
          unrepresentableSample: res.unrepresentableSample,
        };
      }
      await onEncodedChunk(res.payload, { chunkIndex, isFirst, isLast });
      lastRes = res;
      if (totalChunks > 1) {
        onProgress?.((chunkIndex + 1) / totalChunks);
      }
    }

    return {
      needsRestart: false,
      appliedEncoding: lastRes?.appliedEncoding || dialect.encoding,
      appliedHasBom: Boolean(lastRes?.appliedHasBom),
      fallbackUsed: Boolean(lastRes?.fallbackUsed),
      unrepresentableSample: lastRes?.unrepresentableSample,
    };
  }

  async _streamWriteToSink(matrix, saveOptions, { writeChunk, resetSink, preferBinaryUtf8 = true, onProgress = null }) {
    const baseDialect = this.getEffectiveDialect(saveOptions);
    const dialect = {
      ...baseDialect,
      preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
    };
    let result = await this._runChunkedWritePass(matrix, dialect, writeChunk, { preferBinaryUtf8, onProgress });
    let fallbackSample = result.unrepresentableSample;
    let fallbackUsed = Boolean(result.fallbackUsed);

    if (result.needsRestart) {
      await resetSink?.();
      fallbackUsed = true;
      const utf8Dialect = { ...dialect, encoding: 'utf-8', hasBom: false };
      result = await this._runChunkedWritePass(matrix, utf8Dialect, writeChunk, { preferBinaryUtf8, onProgress });
    }

    if (fallbackUsed) {
      const charHint = fallbackSample ? ` ("${fallbackSample}")` : '';
      Notification.warning(
        `Some characters${charHint} cannot be represented in ${formatEncodingLabel(dialect.encoding)}. Saved as UTF-8 instead.`,
        'Encoding Fallback',
        4500
      );
    }

    const appliedDialect = {
      ...dialect,
      encoding: result.appliedEncoding,
      hasBom: result.appliedHasBom,
    };
    return { appliedDialect, fallbackUsed };
  }

  _beginSavingState(sheet) {
    this.isSaving = true;
    this._saveProgressText = null;
    if (sheet) {
      sheet.isSaving = true;
      sheet.syncLock?.({ silent: true });
    }
    dom.fileInfoPane?.refresh?.();
  }

  _updateSaveProgress(sheet, ratio) {
    const pct = Math.min(99, Math.max(1, Math.round(ratio * 100)));
    this._saveProgressText = `Saving ${pct}%...`;
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (footerCenter) footerCenter.textContent = this._saveProgressText;
    sheet?.updateFooter?.();
  }

  _endSavingState(sheet) {
    this.isSaving = false;
    this._saveProgressText = null;
    if (sheet) {
      sheet.isSaving = false;
      sheet.syncLock?.({ silent: true });
      sheet.refresh?.();
    }
    dom.fileInfoPane?.refresh?.();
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
    if (this.viewOnly || this._warnIfIndexedReadOnly('Save Disabled') || this._warnIfBusy()) return;
    this._commitActiveEdit();
    const suggested = this.file?.name || this._suggestedFileName || this.remoteMeta?.name;
    const extra = !this.handle && suggested ? { suggestedName: suggested } : null;
    return this._withPicker('showSaveFilePicker', async (handle) => {
      await this.save({ ...options, targetHandle: handle });
    }, () => this.exportDownload(undefined, undefined, options), extra);
  }

  async saveWithDefaults() {
    return await this.save({ useDefaults: true });
  }

  async save(options = {}) {
    if (this.viewOnly || this._warnIfIndexedReadOnly('Save Disabled') || this._warnIfBusy()) return;
    const sheet = getSheet();
    this._commitActiveEdit(sheet);
    const targetHandle = options.targetHandle ?? this.handle;
    if (targetHandle === null) return await this.saveAs(options);
    if (typeof targetHandle?.createWritable !== 'function') {
      showBrowserCompatibilityNotice();
      return this.exportDownload(undefined, undefined, options);
    }
    if (!sheet) return;

    let writableStream = null;
    const preferBinaryUtf8 = Boolean(
      this.writeWorker &&
      typeof FileSystemFileHandle !== 'undefined' &&
      targetHandle instanceof FileSystemFileHandle
    );

    this._beginSavingState(sheet);
    try {
      const { appliedDialect } = await this._streamWriteToSink(sheet.df.data, options, {
        preferBinaryUtf8,
        onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
        writeChunk: async (payload) => {
          if (!writableStream) {
            writableStream = await targetHandle.createWritable();
          }
          await writableStream.write(payload);
        },
        resetSink: async () => {
          if (writableStream) {
            try { await writableStream.abort?.(); } catch {}
            writableStream = null;
          }
        },
      });
      if (!writableStream) {
        writableStream = await targetHandle.createWritable();
      }
      await writableStream.close();
      writableStream = null;
      this.handle = targetHandle;
      this._clearRemoteState();
      this._resetPartialLoadState();
      this._cleanRemoteQueryParam();
      this._applyDialect(appliedDialect, false);
      this.file = await targetHandle.getFile();
      if ((this.file?.size ? this.file.size / 1_000_000 : 0) > Number(settings.editMaxFileSize)) {
        this._localLoadMode = 'full';
      }
      if (this.doc) this.doc.title = this.file.name;
      sheet.df.isSaved = true;
      this._isSampleLoad = false;
      this._recordActiveRecent({
        isPartial: false,
        cols: sheet.df.width,
        rows: sheet.df.height,
      });
    } catch (err) {
      if (writableStream) {
        try { await writableStream.abort?.(); } catch {}
      }
      console.error('Error saving file:', err);
      Notification.confirm(err);
    } finally {
      this._endSavingState(sheet);
    }
  }

  exportDownload(blob, filename, saveOptions = {}) {
    const sheet = getSheet();
    const doc = this.doc;
    if (!sheet || !doc) return;
    if (!blob && (this._warnIfIndexedReadOnly('Export Disabled') || this._warnIfBusy())) return;
    this._commitActiveEdit(sheet);

    const markSaved = saveOptions.markSaved ?? !blob;
    const finishDownload = (outBlob, appliedDialect) => {
      const outName = filename || this.file?.name || this._suggestedFileName || 'export.csv';
      downloadBlob(outBlob, outName, doc);
      if (appliedDialect) this._applyDialect(appliedDialect, false);
      if (markSaved) {
        sheet.df.isSaved = true;
        sheet.refresh();
      }
      Notification.quick(markSaved ? `File saved as ${outName}` : `Exported ${outName}`);
    };

    if (!blob && this.writeWorker) {
      return (async () => {
        const parts = [];
        this._beginSavingState(sheet);
        try {
          const { appliedDialect } = await this._streamWriteToSink(sheet.df.data, saveOptions, {
            preferBinaryUtf8: true,
            onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
            writeChunk: async (payload) => { parts.push(payload); },
            resetSink: async () => { parts.length = 0; },
          });
          const outBlob = new Blob(parts, { type: `text/csv;charset=${appliedDialect.encoding};` });
          finishDownload(outBlob, appliedDialect);
        } catch (err) {
          console.error('Error downloading file:', err);
          Notification.confirm(err);
        } finally {
          this._endSavingState(sheet);
        }
      })();
    }

    try {
      let appliedDialect = null;
      if (!blob) {
        const res = this._encodeForSave(sheet.df.data, saveOptions);
        appliedDialect = res.appliedDialect;
        blob = new Blob([res.payload], { type: `text/csv;charset=${appliedDialect.encoding};` });
      }
      finishDownload(blob, appliedDialect);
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

  _getBaseFilename(fallback = 'export', includeSuggested = false) {
    const raw = this.file?.name || (includeSuggested ? this._suggestedFileName : '') || '';
    return raw ? raw.replace(/\.[^.]+$/, '') : fallback;
  }

  _exportAs(format, pretty = true) {
    if (this._warnIfIndexedReadOnly('Export Disabled') || this._warnIfBusy()) return;
    const sheet = getSheet();
    if (!sheet?.df) return Notification.quick('No active data to export.');
    this._commitActiveEdit(sheet);
    const { ext, mime } = EXPORT_FORMATS[format] || EXPORT_FORMATS.csv;
    const content = CsvHandle.formatData(format, sheet.df.data, pretty);
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    this.exportDownload(blob, `${this._getBaseFilename()}.${ext}`);
  }

  exportJson(pretty = true) { this._exportAs('json', pretty); }
  exportTsv() { this._exportAs('tsv'); }
  exportMarkdown() { this._exportAs('md'); }

  _buildFilteredFilename() {
    const base = this._getBaseFilename('', true);
    return base ? `${base}_filtered.csv` : 'filtered.csv';
  }

  buildFilteredMatrix(sheet, rowIndices) {
    if (!sheet?.df || !Array.isArray(rowIndices)) return [];
    const out = [];
    if (sheet.hasHeader && sheet.df.height > 0 && sheet.df.data[0]) {
      out.push([...sheet.df.data[0]]);
    }
    for (let i = 0; i < rowIndices.length; i++) {
      const row = sheet.df.data[rowIndices[i]];
      if (row) out.push([...row]);
    }
    return out;
  }

  extractToNewSheet(rowIndices) {
    const sheet = getSheet();
    if (!sheet?.df || !rowIndices?.length) return false;
    const rows = this.buildFilteredMatrix(sheet, rowIndices);
    if (rows.length === 0) return false;

    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      type: 'nanocell:load-extracted',
      token,
      rows,
      hasHeader: Boolean(sheet.hasHeader),
      dialect: this.getEditableDialect(),
      title: this._buildFilteredFilename(),
    };

    const BC = this.win?.BroadcastChannel ?? globalThis.BroadcastChannel;
    const rawOrigin = this.win?.location?.origin;
    const targetOrigin = rawOrigin && rawOrigin !== 'null' ? rawOrigin : '*';
    let delivered = false;
    let channel = null;
    let popupWarnTimer = null;

    const cleanup = (deferClose = false) => {
      this.win?.removeEventListener?.('message', onWindowMessage);
      clearTimeout(timeoutId);
      clearTimeout(popupWarnTimer);
      if (channel) {
        const ch = channel;
        channel = null;
        if (deferClose) setTimeout(() => { try { ch.close(); } catch {} }, 100);
        else try { ch.close(); } catch {}
      }
    };

    if (typeof BC === 'function') {
      channel = new BC('nanocell-extract');
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (delivered || !msg || msg.type !== 'nanocell:extract-claim' || msg.token !== token) return;
        delivered = true;
        try {
          channel.postMessage({ ...payload, type: 'nanocell:extract-payload' });
        } catch (err) {
          console.error('Failed to broadcast extracted data:', err);
        }
        cleanup(true);
      };
    }

    let child = null;
    const onWindowMessage = (event) => {
      if (delivered || !child || event.source !== child || event.data?.type !== 'nanocell:ready') return;
      if (targetOrigin !== '*' && event.origin && event.origin !== targetOrigin) return;
      delivered = true;
      cleanup();
      try {
        child.postMessage(payload, targetOrigin);
      } catch (err) {
        console.error('Failed to send extracted data to new window:', err);
      }
    };
    const timeoutId = setTimeout(cleanup, 30000);
    this.win?.addEventListener?.('message', onWindowMessage);

    child = this.win?.open?.(`/app/#extract=${token}`, '_blank') ?? null;
    if (!child) {
      const warnPopupBlocked = () => Notification.warning(
        'Popup was blocked by your browser. Allow popups for this site, or use Export CSV / Keep Matching.',
        'Extract to New Sheet',
        4500
      );
      if (!channel) {
        cleanup();
        warnPopupBlocked();
        return false;
      }
      // In embedded webviews and standalone PWAs, window.open() may open a tab asynchronously while returning null.
      popupWarnTimer = setTimeout(() => {
        if (!delivered) warnPopupBlocked();
      }, 1000);
    }
    return true;
  }

  loadExtractedData({ rows, hasHeader = false, dialect = null, title = 'filtered.csv' } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return false;
    const sheet = getSheet();
    if (!sheet) return false;
    this._rollbackState = null;
    this._recentEntryId = null;
    this._isSampleLoad = false;
    this._clearRemoteState();
    this._resetPartialLoadState();
    this.handle = null;
    this.file = null;
    this.viewOnly = false;
    this.isIndexedMode = false;
    this._indexedDf = null;
    this._localLoadMode = 'auto';
    this._forceReadOnly = null;
    this.isFirstChunkLoaded = true;
    this.isReadComplete = true;
    this._suggestedFileName = title || 'filtered.csv';
    if (this.doc) this.doc.title = this._suggestedFileName;
    const baseDialect = dialect ? { ...CsvHandle.getDefaultDialect(), ...dialect } : CsvHandle.getDefaultDialect();
    this._hasHeaderModified = true;
    this._headerEvaluated = true;
    this._applyDialect({ ...baseDialect, hasHeader: Boolean(hasHeader) }, Boolean(dialect));
    const df = new Dataframe(rows, { hasHeader: Boolean(hasHeader) });
    sheet.loadDataframe(df, { viewOnly: false, indexedReadOnly: false, readOnly: false, isLoading: false });
    sheet.df.isSaved = false;
    sheet.refresh();
    const dataRows = Math.max(0, df.height - (hasHeader ? 1 : 0));
    Notification.quick(`Extracted ${formatThousands(dataRows)} row${dataRows === 1 ? '' : 's'} to new sheet`, 3000, 'success');
    return true;
  }

  async exportFilteredCsv(rowIndices) {
    if (this._warnIfIndexedReadOnly('Export Disabled') || this._warnIfBusy()) return false;
    const sheet = getSheet();
    if (!sheet?.df || !rowIndices?.length) return false;
    const rows = this.buildFilteredMatrix(sheet, rowIndices);
    if (rows.length === 0) return false;

    const filename = this._buildFilteredFilename();
    const downloadFallback = async () => {
      const parts = [];
      this._beginSavingState(sheet);
      try {
        const { appliedDialect } = await this._streamWriteToSink(rows, {}, {
          preferBinaryUtf8: true,
          onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
          writeChunk: async (payload) => { parts.push(payload); },
          resetSink: async () => { parts.length = 0; },
        });
        const blob = new Blob(parts, { type: `text/csv;charset=${appliedDialect.encoding};` });
        this.exportDownload(blob, filename, { markSaved: false });
        return true;
      } catch (err) {
        console.error('Error exporting filtered CSV:', err);
        Notification.confirm(err);
        return false;
      } finally {
        this._endSavingState(sheet);
      }
    };

    if (typeof this.win?.showSaveFilePicker === 'function') {
      let picked;
      try {
        picked = await this.win.showSaveFilePicker({ ...CsvHandle.pickerOptions, suggestedName: filename });
      } catch (err) {
        if (err?.name === 'AbortError') return false;
        return await downloadFallback();
      }
      let writable = null;
      const preferBinaryUtf8 = Boolean(
        this.writeWorker &&
        typeof FileSystemFileHandle !== 'undefined' &&
        picked instanceof FileSystemFileHandle
      );
      this._beginSavingState(sheet);
      try {
        await this._streamWriteToSink(rows, {}, {
          preferBinaryUtf8,
          onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
          writeChunk: async (payload) => {
            if (!writable) writable = await picked.createWritable();
            await writable.write(payload);
          },
          resetSink: async () => {
            if (writable) {
              try { await writable.abort?.(); } catch {}
              writable = null;
            }
          },
        });
        if (!writable) writable = await picked.createWritable();
        await writable.close();
        writable = null;
        Notification.quick(
          `Exported ${formatThousands(rowIndices.length)} filtered row${rowIndices.length === 1 ? '' : 's'} to ${picked.name || filename}`,
          3000,
          'success'
        );
        return true;
      } catch (err) {
        if (writable) { try { await writable.abort?.(); } catch {} }
        console.error('Error exporting filtered CSV:', err);
        Notification.confirm(err);
        return false;
      } finally {
        this._endSavingState(sheet);
      }
    }
    return await downloadFallback();
  }

  async shareFile(format = 'csv') {
    if (this._warnIfIndexedReadOnly('Share Disabled') || this._warnIfBusy()) return false;
    const sheet = getSheet();
    if (!sheet?.df) return Notification.quick('No active data to share.');
    this._commitActiveEdit(sheet);
    const nav = this.win?.navigator ?? globalThis.navigator;
    const { ext, mime: mimeType } = EXPORT_FORMATS[format] || EXPORT_FORMATS.csv;
    const filename = (format === 'csv' && this.file?.name) ? this.file.name : `${this._getBaseFilename()}.${ext}`;

    let payloadParts;
    let textContent = '';
    if (format === 'csv') {
      if (this.writeWorker) {
        const parts = [];
        this._beginSavingState(sheet);
        try {
          await this._streamWriteToSink(sheet.df.data, {}, {
            preferBinaryUtf8: true,
            onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
            writeChunk: async (chunk) => { parts.push(chunk); },
            resetSink: async () => { parts.length = 0; },
          });
        } finally {
          this._endSavingState(sheet);
        }
        payloadParts = parts;
      } else {
        const res = this._encodeForSave(sheet.df.data);
        payloadParts = [res.payload];
        textContent = typeof res.payload === 'string'
          ? res.payload
          : CsvHandle.serializeMatrix(sheet.df.data, res.appliedDialect);
      }
    } else {
      textContent = CsvHandle.formatData(format, sheet.df.data);
      payloadParts = [textContent];
    }

    if (typeof nav?.share === 'function') {
      try {
        if (typeof File === 'function') {
          const shareFileObj = new File(payloadParts, filename, { type: mimeType });
          if (typeof nav.canShare !== 'function' || nav.canShare({ files: [shareFileObj] })) {
            await nav.share({ files: [shareFileObj], title: filename });
            return true;
          }
        }
        const shareText = textContent || await new Blob(payloadParts).text();
        await nav.share({ title: filename, text: shareText });
        return true;
      } catch (err) {
        if (err?.name === 'AbortError') return false;
      }
    }

    const blob = new Blob(payloadParts, { type: `${mimeType};charset=utf-8` });
    this.exportDownload(blob, filename);
    return true;
  }

  async _copyFormatted(message, format) {
    const sheet = getSheet();
    if (!sheet) return;
    if (sheet.df?.isIndexed) {
      const range = sheet.getOrderedRange();
      if (!sheet.df.hasCachedRange(range.ymin, range.ymax)) {
        Notification.warning(
          'Selection spans uncached rows in Large File Read-Only mode. Copy visible rows or click the lock icon to load in Edit mode.',
          'Copy'
        );
        return;
      }
    }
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
    if (sheet.isIndexedReadOnly) {
      sheet.warnIfLocked('Copy Distinct');
      return;
    }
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
