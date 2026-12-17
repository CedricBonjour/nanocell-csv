import { Dataframe, detectHasHeader } from '../core/Dataframe.ts';
import { IndexedDataframe } from '../core/IndexedDataframe.ts';
import {
  CsvSerializer,
  CsvChunkWriter,
  normalizeDelimiter,
  normalizeQuoteChar,
  normalizeEscapeMode,
  normalizeNullToken,
  normalizeCommentChar,
  normalizePreserveQuotedEmptyMode,
  normalizeLineTerminator,
  parseCustomDelimiter,
  supportsBom,
  formatEncodingLabel,
} from '../core/Csv.ts';
import { dom, getSheet, settings } from './state.js';
import {
  downloadBlob,
  formatThousands,
  extractHost,
  extractLinkParam,
  hasLinkParam,
  normalizeRemoteCsvUrl,
  deriveRemoteFileName,
  buildNanoCellLink,
  formatCompactBytes,
} from './utils.js';
import { Notification, copyWithFeedback, showBrowserCompatibilityNotice } from './Notification.js';
import { DialogManager, RemoteErrorDialog, LargeFileEditDialog } from './Dialogs.js';
import { recentFilesStore } from './RecentFilesStore.js';

const WRITE_CHUNK_ROWS = 2000;
const INDEX_BLOCK_STRIDE = 64;

const PARTIAL_LOAD_DEFAULTS = Object.freeze({
  _syntheticRowCount: 0,
  _sampledChunks: 0,
  _totalPreviewChunks: 0,
  _localPreviewBytes: 0,
  _knownOversized: false,
  _streamInterrupted: false,
});

const READ_RESET_DEFAULTS = Object.freeze({
  isFirstChunkLoaded: false,
  isReadComplete: false,
  viewOnly: false,
  isIndexedMode: false,
  _localLoadMode: 'auto',
  _forceReadOnly: null,
  _indexedDf: null,
  _readProgressText: null,
  _loadingEditUpgrade: false,
  _showIndexedToast: false,
  _dialectModified: false,
  _parseDialectDirty: false,
  _parsedDelimiter: null,
  _hasHeaderModified: false,
  _headerEvaluated: false,
  _eolSeen: false,
  ...PARTIAL_LOAD_DEFAULTS,
});

const SESSION_DEFAULTS = Object.freeze({
  handle: null,
  file: null,
  remoteUrl: null,
  remoteMeta: null,
  _suggestedFileName: null,
  _recentEntryId: null,
  _isSampleLoad: false,
  _pendingDialectKeep: null,
  _metadataConfirmed: false,
  ...READ_RESET_DEFAULTS,
});

const EXPORT_FORMATS = {
  csv: { ext: 'csv', mime: 'text/csv' },
  tsv: { ext: 'tsv', mime: 'text/tab-separated-values' },
  json: { ext: 'json', mime: 'application/json' },
  md: { ext: 'md', mime: 'text/markdown' },
};

export class CsvHandle {
  static openPickerOptions = {
    types: [{
      description: 'Delimited text & data files',
      accept: {
        'text/csv': ['.csv', '.tsv', '.tab', '.psv', '.dsv'],
        'text/plain': ['.txt', '.dat', '.log'],
      },
    }],
    excludeAcceptAllOption: false,
  };

  static pickerOptions = {
    types: [{ description: 'csv (Comma Separated Value) ', accept: { 'text/csv': ['.csv', '.tsv', '.txt'] } }]
  };

  static getDefaultDialect() {
    const encoding = String(settings.encoding || 'utf-8').toLowerCase();
    const rawDelimiter = settings.delimiter === 'CUSTOM'
      ? (parseCustomDelimiter(settings.customDelimiter) || ',')
      : (settings.delimiter || ',');
    return {
      encoding,
      delimiter: normalizeDelimiter(rawDelimiter),
      quoteChar: normalizeQuoteChar(settings.quoteChar),
      escapeMode: normalizeEscapeMode(settings.escapeMode),
      nullToken: normalizeNullToken(settings.nullToken),
      commentChar: normalizeCommentChar(settings.commentChar),
      parseSepDirective: Boolean(settings.parseSepDirective),
      skipMetadataHeaders: Boolean(settings.skipMetadataHeaders),
      preserveQuotedEmpty: normalizePreserveQuotedEmptyMode(settings.preserveQuotedEmpty) === 'on',
      hasHeader: false,
      lineTerminator: normalizeLineTerminator(settings.lineTerminator || 'CRLF'),
      trailingNewline: Boolean(settings.trailingNewline),
      hasBom: Boolean(settings.hasBom) && supportsBom(encoding),
      allowNewlinesOnSave: settings.allowNewlinesOnSave !== false,
      fixedWidth: Math.max(0, Number(settings.fixedWidthSize) || 0),
    };
  }

  constructor(options = {}) {
    this.win = options.window !== undefined ? options.window : (globalThis.window ?? null);
    this.doc = options.document !== undefined ? options.document : (globalThis.document ?? null);
    Object.assign(this, SESSION_DEFAULTS);
    this.isSaving = false;
    this._saveProgressText = null;
    this.dialect = CsvHandle.getDefaultDialect();
    this.readId = 0;
    this._seqId = 0;
    this._writeId = 0;
    this._writeWaiter = null;
    this._launchingHandle = null;
    this._pendingRemote = null;
    this._pendingProgressText = null;
    this._metadataPrompt = null;
    this._recentStore = options.recentStore !== undefined ? options.recentStore : recentFilesStore;
    const ownWorker = options.worker === undefined && typeof Worker !== 'undefined';
    this.worker = options.worker !== undefined
      ? options.worker
      : (ownWorker ? new Worker(new URL('./csvWorker.js', import.meta.url), { type: 'module' }) : null);
    this._canWorkerWrite = options.workerWrites !== undefined ? Boolean(options.workerWrites) : ownWorker;
    this.worker?.addEventListener('message', (event) => {
      const msg = event?.data;
      const cmd = msg?.cmd;
      if (cmd === 'chunk_loaded') this.onChunkLoaded(msg);
      else if (cmd === 'read_progress') this.onReadProgress(msg);
      else if (cmd === 'read_error') this.onReadError(msg);
      else if (cmd === 'index_ready') this.onIndexReady(msg);
      else if (cmd === 'index_progress') this.onIndexProgress(msg);
      else if (cmd === 'index_complete') this.onIndexComplete(msg);
      else if (cmd === 'block_loaded') this.onBlockLoaded(msg);
      else if (this._writeWaiter && (cmd === 'write_ready' || cmd === 'write_chunk_ready' || cmd === 'write_fallback' || cmd === 'write_error')) {
        if (msg.writeId !== undefined && msg.writeId !== this._writeWaiter.writeId) return;
        const waiter = this._writeWaiter;
        this._writeWaiter = null;
        waiter.resolve(msg);
      }
    });
    this.worker?.addEventListener('error', (event) => {
      if (this._writeWaiter) {
        const waiter = this._writeWaiter;
        this._writeWaiter = null;
        waiter.reject(new Error(event?.message || 'Background CSV worker encountered an error.'));
      }
      this._onReadWorkerError(event);
    });
  }

  get detectedEncoding() {
    return this.dialect?.encoding || 'utf-8';
  }

  get detectedSeparator() {
    return this.dialect?.delimiter || ',';
  }

  get sourceDelimiter() {
    return this._parsedDelimiter || this.getEditableDialect().delimiter;
  }

  get progressStatusText() {
    return this._saveProgressText || this._pendingProgressText || this._readProgressText || null;
  }

  get isLoading() {
    return Boolean(this._pendingRemote) || (this.readId > 0 && !this.isReadComplete);
  }

  get hasFile() {
    return Boolean(this.file || this.handle || this.remoteUrl);
  }

  _nextReadId() {
    this._seqId = Math.max(this._seqId, this.readId) + 1;
    return this._seqId;
  }

  _clearRemoteState() {
    this.remoteUrl = null;
    this.remoteMeta = null;
  }

  _createRemoteMeta(url, originalUrl, name) {
    return {
      url,
      originalUrl,
      name,
      size: null,
      lastModified: null,
      mode: null,
      truncated: false,
      bytesTransferred: 0,
    };
  }

  _syncRemoteMeta(data, meta = this.remoteMeta, syncDoc = true) {
    if (!meta) return;
    if (data.fileName) {
      meta.name = data.fileName;
      if (syncDoc) {
        this._suggestedFileName = data.fileName;
        if (this.doc) this.doc.title = data.fileName;
      }
    }
    if (data.totalSize !== undefined) meta.size = data.totalSize;
    if (data.lastModified != null) meta.lastModified = data.lastModified;
    if (data.remoteMode) meta.mode = data.remoteMode;
    if (data.truncated !== undefined) meta.truncated = Boolean(data.truncated);
    if (data.bytesTransferred != null) meta.bytesTransferred = data.bytesTransferred;
  }

  _setFooterProgress(text, asHtml = false) {
    const footerCenter = this.doc?.getElementById?.('footer-center');
    if (!footerCenter) return;
    if (asHtml) footerCenter.innerHTML = text;
    else footerCenter.textContent = text;
  }

  _resolvePreserveModeForRead(overrides, kept = this._pendingDialectKeep) {
    if (overrides?.preserveQuotedEmpty !== undefined) {
      return overrides.preserveQuotedEmpty ? 'on' : 'off';
    }
    if (kept?.preserveQuotedEmpty !== undefined) {
      return kept.preserveQuotedEmpty ? 'on' : 'off';
    }
    return normalizePreserveQuotedEmptyMode(settings.preserveQuotedEmpty);
  }

  _initReadDialect(overrides) {
    const defaults = CsvHandle.getDefaultDialect();
    const kept = this._pendingDialectKeep;
    this._applyDialect({
      ...defaults,
      encoding: overrides?.encoding ? String(overrides.encoding).toLowerCase() : 'utf-8',
      delimiter: overrides?.delimiter ? normalizeDelimiter(overrides.delimiter) : ',',
      quoteChar: overrides?.quoteChar !== undefined
        ? normalizeQuoteChar(overrides.quoteChar)
        : (kept?.quoteChar ?? defaults.quoteChar),
      escapeMode: overrides?.escapeMode ?? kept?.escapeMode ?? defaults.escapeMode,
      nullToken: overrides?.nullToken !== undefined
        ? normalizeNullToken(overrides.nullToken)
        : (kept?.nullToken ?? defaults.nullToken),
      commentChar: overrides?.commentChar !== undefined
        ? normalizeCommentChar(overrides.commentChar)
        : (kept?.commentChar ?? defaults.commentChar),
      parseSepDirective: overrides?.parseSepDirective !== undefined
        ? Boolean(overrides.parseSepDirective)
        : (kept?.parseSepDirective ?? defaults.parseSepDirective),
      skipMetadataHeaders: overrides?.skipMetadataHeaders !== undefined
        ? Boolean(overrides.skipMetadataHeaders)
        : (kept?.skipMetadataHeaders ?? defaults.skipMetadataHeaders),
      preserveQuotedEmpty: overrides?.preserveQuotedEmpty ?? kept?.preserveQuotedEmpty ?? defaults.preserveQuotedEmpty,
      trailingNewline: kept?.trailingNewline ?? defaults.trailingNewline,
      allowNewlinesOnSave: kept?.allowNewlinesOnSave ?? defaults.allowNewlinesOnSave,
      fixedWidth: kept?.fixedWidth ?? defaults.fixedWidth,
      hasBom: false,
    }, false);
  }

  _commitPendingRemote() {
    const pending = this._pendingRemote;
    if (!pending) return;
    this._pendingRemote = null;
    this._pendingProgressText = null;
    const { readId, url, meta, updateLocation, overrides } = pending;
    Object.assign(this, SESSION_DEFAULTS, {
      remoteUrl: url,
      remoteMeta: meta,
      _suggestedFileName: meta.name,
      _pendingDialectKeep: overrides?.keepExtra ?? null,
    });
    this.readId = readId;
    this._initReadDialect(overrides);
    if (this.doc) this.doc.title = meta.name;
    if (updateLocation) {
      try {
        const basePath = this.win?.location?.pathname || '/app/';
        this.win?.history?.replaceState?.(null, '', `${basePath}?link=${encodeURIComponent(url)}`);
      } catch {}
    }
  }

  _presentRemoteError(data, failedUrl, updateLocation = false) {
    if (DialogManager.container) {
      RemoteErrorDialog.show({
        code: data.code,
        url: failedUrl,
        status: data.status,
        statusText: data.statusText,
        message: data.message,
        onRetry: failedUrl ? () => this.loadUrl(failedUrl, true, { updateLocation }) : null,
      });
    } else {
      const title = data.code === 'cors_or_network' ? 'CORS / Network Error' : 'Remote Load Error';
      Notification.error(data.message || 'Could not load remote CSV.', title);
    }
  }

  _onReadWorkerError(event) {
    const message = event?.message || 'Background CSV worker encountered an error.';
    const remote = this._pendingRemote || (this.readId > 0 && !this.isReadComplete && this.remoteUrl
      ? { readId: this.readId, url: this.remoteUrl }
      : null);
    if (remote) {
      this.onReadError({ readId: remote.readId, url: remote.url, code: 'worker_error', message });
      return;
    }
    if (this.readId <= 0 || this.isReadComplete) return;
    this.isReadComplete = true;
    this._readProgressText = null;
    this._loadingEditUpgrade = false;
    this._pendingDialectKeep = null;
    getSheet()?.finishLoading?.({ trim: false });
    dom.fileInfoPane?.refresh?.();
    Notification.error(message, 'Worker Error');
  }

  _resetPartialLoadState() {
    Object.assign(this, PARTIAL_LOAD_DEFAULTS);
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

    const sourceDomain = this.remoteUrl ? (extractHost(this.remoteUrl) || null) : null;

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
    const quoteChar = normalizeQuoteChar(next.quoteChar);
    const escapeMode = normalizeEscapeMode(next.escapeMode);
    const nullToken = normalizeNullToken(next.nullToken);
    const commentChar = normalizeCommentChar(next.commentChar);
    const parseSepDirective = Boolean(next.parseSepDirective);
    const skipMetadataHeaders = Boolean(next.skipMetadataHeaders);
    const preserveQuotedEmpty = Boolean(next.preserveQuotedEmpty);
    const lineTerminator = normalizeLineTerminator(next.lineTerminator || 'CRLF');
    const trailingNewline = Boolean(next.trailingNewline);
    const hasBom = Boolean(next.hasBom) && supportsBom(encoding);
    const hasHeader = Boolean(next.hasHeader);
    const allowNewlinesOnSave = next.allowNewlinesOnSave !== false;
    const fixedWidth = Math.max(0, Number(next.fixedWidth ?? 0) || 0);
    const prev = this.dialect;

    this.dialect = {
      encoding,
      delimiter,
      quoteChar,
      escapeMode,
      nullToken,
      commentChar,
      parseSepDirective,
      skipMetadataHeaders,
      preserveQuotedEmpty,
      hasHeader,
      lineTerminator,
      trailingNewline,
      hasBom,
      allowNewlinesOnSave,
      fixedWidth,
    };
    if (markModified) this._dialectModified = true;
    if (prev) {
      const preserveChanged = prev.preserveQuotedEmpty !== preserveQuotedEmpty;
      if (
        prev.delimiter !== delimiter ||
        prev.quoteChar !== quoteChar ||
        prev.escapeMode !== escapeMode ||
        preserveChanged
      ) {
        if (preserveChanged || (prev.delimiter !== delimiter && !this._parsedDelimiter)) {
          dom.macroPane?.syncWithSheet?.();
        }
        getSheet()?.refresh?.();
      }
    }
    dom.fileInfoPane?.refresh?.();
  }

  _hydrateDialectFromWorker(data, sampleRows, { alwaysEvaluated = false } = {}) {
    const defaults = CsvHandle.getDefaultDialect();
    const kept = this._pendingDialectKeep;
    this._pendingDialectKeep = null;
    this._eolSeen = Boolean(data.eol);
    const hasHeader = kept?.hasHeader !== undefined
      ? Boolean(kept.hasHeader)
      : detectHasHeader(sampleRows);
    this._hasHeaderModified = kept?.hasHeader !== undefined;
    this._headerEvaluated = alwaysEvaluated || kept?.hasHeader !== undefined || sampleRows.length >= 2;
    const markModified = Boolean(
      kept && (
        kept.quoteChar !== undefined ||
        kept.escapeMode !== undefined ||
        kept.nullToken !== undefined ||
        kept.commentChar !== undefined ||
        kept.parseSepDirective !== undefined ||
        kept.skipMetadataHeaders !== undefined ||
        kept.preserveQuotedEmpty !== undefined ||
        kept.lineTerminator !== undefined ||
        kept.trailingNewline !== undefined ||
        kept.allowNewlinesOnSave !== undefined ||
        kept.fixedWidth !== undefined
      )
    );
    const parsedDelimiter = normalizeDelimiter(data.sep || defaults.delimiter);
    this._parsedDelimiter = parsedDelimiter;
    const resolvedPreserveEmpty = kept?.preserveQuotedEmpty !== undefined
      ? Boolean(kept.preserveQuotedEmpty)
      : (data.preserveQuotedEmpty !== undefined
        ? Boolean(data.preserveQuotedEmpty)
        : (this.dialect?.preserveQuotedEmpty ?? defaults.preserveQuotedEmpty));
    this._applyDialect({
      encoding: data.encoding || defaults.encoding,
      delimiter: parsedDelimiter,
      quoteChar: kept?.quoteChar ?? this.dialect?.quoteChar ?? defaults.quoteChar,
      escapeMode: kept?.escapeMode ?? this.dialect?.escapeMode ?? defaults.escapeMode,
      nullToken: kept?.nullToken ?? this.dialect?.nullToken ?? defaults.nullToken,
      commentChar: kept?.commentChar ?? this.dialect?.commentChar ?? defaults.commentChar,
      parseSepDirective: kept?.parseSepDirective ?? this.dialect?.parseSepDirective ?? defaults.parseSepDirective,
      skipMetadataHeaders: kept?.skipMetadataHeaders ?? this.dialect?.skipMetadataHeaders ?? defaults.skipMetadataHeaders,
      preserveQuotedEmpty: resolvedPreserveEmpty,
      hasHeader,
      lineTerminator: kept?.lineTerminator ?? data.eol ?? defaults.lineTerminator,
      trailingNewline: kept?.trailingNewline ?? defaults.trailingNewline,
      hasBom: data.hasBom !== undefined ? Boolean(data.hasBom) : false,
      allowNewlinesOnSave: kept?.allowNewlinesOnSave ?? defaults.allowNewlinesOnSave,
      fixedWidth: kept?.fixedWidth ?? defaults.fixedWidth,
    }, markModified);
    return hasHeader;
  }

  _syncSheetHeader(val) {
    const sheet = getSheet();
    if (!sheet) return;
    if (typeof sheet.setHasHeader === 'function') sheet.setHasHeader(val, { syncHandle: false });
    else if (sheet.df) sheet.df.hasHeader = val;
  }

  setHasHeader(val, { userInitiated = true, syncSheet = true } = {}) {
    const next = Boolean(val);
    if (userInitiated) this._hasHeaderModified = true;
    this.dialect = { ...this.dialect, hasHeader: next };
    if (syncSheet) this._syncSheetHeader(next);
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
    const current = this.getEditableDialect();
    this.dialect = current;
    const merged = { ...current, ...patch };
    if (patch.encoding !== undefined && !supportsBom(merged.encoding)) {
      merged.hasBom = false;
    }
    if (
      this.hasFile && (
        (patch.encoding !== undefined && String(merged.encoding || 'utf-8').toLowerCase() !== current.encoding) ||
        (patch.delimiter !== undefined && normalizeDelimiter(merged.delimiter) !== current.delimiter) ||
        (patch.quoteChar !== undefined && normalizeQuoteChar(merged.quoteChar) !== current.quoteChar) ||
        (patch.escapeMode !== undefined && normalizeEscapeMode(merged.escapeMode) !== current.escapeMode) ||
        (patch.nullToken !== undefined && normalizeNullToken(merged.nullToken) !== current.nullToken) ||
        (patch.commentChar !== undefined && normalizeCommentChar(merged.commentChar) !== current.commentChar) ||
        (patch.parseSepDirective !== undefined && Boolean(merged.parseSepDirective) !== current.parseSepDirective) ||
        (patch.skipMetadataHeaders !== undefined && Boolean(merged.skipMetadataHeaders) !== current.skipMetadataHeaders) ||
        (patch.preserveQuotedEmpty !== undefined && Boolean(merged.preserveQuotedEmpty) && !current.preserveQuotedEmpty)
      )
    ) {
      this._parseDialectDirty = true;
    }
    const headerChanged = patch.hasHeader !== undefined;
    if (headerChanged) this._hasHeaderModified = true;
    this._applyDialect(merged, true);
    if (headerChanged) this._syncSheetHeader(merged.hasHeader);
    return this.dialect;
  }

  resetDialectToDefaults() {
    const current = this.getEditableDialect();
    this.dialect = current;
    const sheet = getSheet();
    const hasHeader = Boolean(sheet?.hasHeader ?? sheet?.df?.hasHeader ?? current.hasHeader);
    const next = { ...CsvHandle.getDefaultDialect(), hasHeader };
    if (
      this.hasFile && (
        next.encoding !== current.encoding ||
        next.delimiter !== current.delimiter ||
        next.quoteChar !== current.quoteChar ||
        next.escapeMode !== current.escapeMode ||
        next.nullToken !== current.nullToken ||
        next.commentChar !== current.commentChar ||
        next.parseSepDirective !== current.parseSepDirective ||
        next.skipMetadataHeaders !== current.skipMetadataHeaders ||
        (next.preserveQuotedEmpty && !current.preserveQuotedEmpty)
      )
    ) {
      this._parseDialectDirty = true;
    }
    this._applyDialect(next, true);
    return this.dialect;
  }

  _commitActiveEdit(sheet = getSheet()) {
    if (sheet?.isEditing) sheet.commitEdit();
  }

  _warnIfLoading() {
    if (!this.isLoading) return false;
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
      this._metadataConfirmed = false;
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
      this.readUrl(norm.url, {}, { originalUrl: norm.originalUrl, updateLocation });
    }, force);
  }

  async copyShareLink() {
    if (!this.remoteUrl) {
      Notification.quick('No remote URL is currently open.');
      return false;
    }
    const shareUrl = buildNanoCellLink(this.remoteUrl, this.win?.location?.origin);
    return copyWithFeedback(shareUrl, 'Copied shareable NanoCell ?link= URL', { duration: 2500, type: 'success' });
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
    const pending = (this._pendingRemote && data.readId === this._pendingRemote.readId) ? this._pendingRemote : null;
    if (!pending && data.readId !== undefined && data.readId !== this.readId) return;
    this._syncRemoteMeta(data, pending ? pending.meta : this.remoteMeta, !pending);
    if (pending || !this.isFirstChunkLoaded) {
      let progressText = null;
      if (data.phase === 'probing') {
        progressText = 'Connecting...';
      } else if (data.phase === 'sampling') {
        progressText = data.totalSize ? `Sampling ${formatCompactBytes(data.totalSize)}...` : 'Sampling remote CSV...';
      } else if (data.phase === 'streaming') {
        progressText = data.bytesLoaded > 0 ? `Streaming ${formatCompactBytes(data.bytesLoaded)}...` : 'Downloading...';
      }
      if (progressText) {
        if (pending) this._pendingProgressText = progressText;
        this._setFooterProgress(progressText);
      }
    }
    dom.fileInfoPane?.refresh?.();
  }

  onReadError(data) {
    const pending = (this._pendingRemote && data.readId === this._pendingRemote.readId) ? this._pendingRemote : null;
    if (!pending && data.readId !== undefined && data.readId !== this.readId) return;

    if (pending) {
      this._pendingRemote = null;
      this._pendingProgressText = null;
      const failedUrl = data.url || pending.url || '';
      if (this.isIndexedMode && !this.isReadComplete && this.file && this.worker) {
        const { keepExtra, ...dialectOverrides } = this._captureUserDialectOverrides();
        this._reopenLocal({
          mode: 'indexed',
          dialectOverrides,
          keepExtra,
        });
      }
      const sheet = getSheet();
      if (sheet?.updateFooter) sheet.updateFooter();
      else this._setFooterProgress('');
      sheet?.refresh?.();
      if (dom.cellDialog?.isOpen) dom.cellDialog.syncFromSheet?.();
      dom.fileInfoPane?.refresh?.();
      dom.recentFilesPane?.refresh?.();
      this._presentRemoteError(data, failedUrl, pending.updateLocation);
      return;
    }

    const failedUrl = data.url || this.remoteUrl || '';
    this.isReadComplete = true;
    this._readProgressText = null;
    this._streamInterrupted = true;
    const activeSheet = getSheet();
    activeSheet?.finishLoading?.({ trim: false });
    this._recordActiveRecent({ isPartial: true, cols: activeSheet?.df?.width ?? null, rows: null });
    dom.fileInfoPane?.refresh?.();
    dom.recentFilesPane?.refresh?.();
    this._presentRemoteError(data, failedUrl, false);
  }

  onChunkLoaded(data) {
    if (this._pendingRemote && data.readId === this._pendingRemote.readId) {
      this._commitPendingRemote();
    }
    if (data.readId !== undefined && data.readId !== this.readId) return;
    if (typeof data.status === 'number' && data.status >= 0) {
      this._setFooterProgress(`${Math.round(data.status * 100)}%`, true);
    } else if (data.bytesLoaded > 0) {
      this._setFooterProgress(`Streaming ${formatCompactBytes(data.bytesLoaded)}...`);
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
    this._syncRemoteMeta(data);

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
      this.isFirstChunkLoaded = true;
      const initialRows = data.chunk?.length > 0 ? data.chunk : [['']];
      const hasHeader = this._hydrateDialectFromWorker(data, initialRows);
      const df = new Dataframe(initialRows, { hasHeader });
      const resolvedReadOnly = !this.viewOnly && (
        this._forceReadOnly !== null ? Boolean(this._forceReadOnly) : Boolean(settings.readOnlyOnOpen)
      );
      sheet = getSheet();
      sheet?.loadDataframe(df, {
        viewOnly: this.viewOnly,
        readOnly: resolvedReadOnly,
        isLoading: !isComplete,
      });
      if (!isComplete && this.remoteUrl) {
        this._recordActiveRecent({ isPartial: true, cols: df.width, rows: null });
      }
      if (data.metadataRowsSkipped > 0 && !this._metadataConfirmed) {
        this._promptMetadataHeaderRemoval(data.metadataRowsSkipped);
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
          const detected = detectHasHeader(sheet.df.data);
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
      const detected = detectHasHeader(sheet.df.data);
      if (detected !== Boolean(sheet.df.hasHeader)) {
        this.setHasHeader(detected, { userInitiated: false });
      }
    }
  }

  onIndexReady(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    this.isFirstChunkLoaded = true;
    this.viewOnly = false;
    this.isIndexedMode = true;
    this._localLoadMode = 'indexed';
    this._readProgressText = data.isComplete
      ? null
      : `Indexing ${Math.round((Number(data.status) || 0) * 100)}%...`;

    const firstBlockRows = data.firstBlockRows?.length > 0 ? data.firstBlockRows : [['']];
    const hasHeader = this._hydrateDialectFromWorker(data, firstBlockRows, { alwaysEvaluated: true });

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
      readOnly: false,
      isLoading: false,
    });
    dom.fileInfoPane?.refresh?.();
    this._recordActiveRecent({
      isPartial: !data.isComplete,
      cols: data.colCount ?? df.width,
      rows: data.isComplete ? (data.totalRows ?? df.height) : null,
    });
    if (data.metadataRowsSkipped > 0 && !this._metadataConfirmed) {
      this._promptMetadataHeaderRemoval(data.metadataRowsSkipped);
    }
  }

  _dismissMetadataPrompt() {
    if (!this._metadataPrompt) return;
    const prompt = this._metadataPrompt;
    this._metadataPrompt = null;
    prompt.dismiss?.();
  }

  _promptMetadataHeaderRemoval(count) {
    const n = Number(count) || 0;
    if (n <= 0 || !this.hasFile) return;
    this._dismissMetadataPrompt();
    const promptReadId = this.readId;
    const msg = `Removed ${n} metadata header ${n === 1 ? 'row' : 'rows'}. Confirm to keep, or cancel to restore.`;
    const prompt = new Notification(msg, {
      mode: 'choice',
      type: 'info',
      title: 'Metadata Header Rows',
      okText: 'Confirm',
      cancelText: 'Cancel',
      defaultFocus: 'ok',
      onConfirm: () => {
        if (this._metadataPrompt === prompt) this._metadataPrompt = null;
        if (this.readId === promptReadId) this._metadataConfirmed = true;
      },
      onCancel: () => {
        if (this._metadataPrompt === prompt) this._metadataPrompt = null;
        if (this.readId !== promptReadId || !this.hasFile) return;
        this.reparse({
          skipMetadataHeaders: false,
          ...(this._dialectModified ? {} : { encoding: null, delimiter: null }),
        });
      },
    }).show();
    this._metadataPrompt = prompt;
  }

  _syncDetectedEncoding(encoding, hasBom) {
    if (!encoding || !this.dialect) return;
    const normalized = String(encoding).toLowerCase();
    const nextBom = hasBom !== undefined ? Boolean(hasBom) : this.dialect.hasBom;
    if (normalized === this.dialect.encoding && nextBom === this.dialect.hasBom) return;
    this._applyDialect({
      ...this.dialect,
      encoding: normalized,
      hasBom: nextBom,
    }, this._dialectModified);
  }

  onIndexProgress(data) {
    if (data.readId !== undefined && data.readId !== this.readId) return;
    if (!this._indexedDf) return;
    this._syncDetectedEncoding(data.encoding, data.hasBom);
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
    this._syncDetectedEncoding(data.encoding, data.hasBom);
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
    this._syncDetectedEncoding(data.encoding, data.hasBom);
    this._indexedDf.setBlock(data.blockIndex, data.rows || []);
    getSheet()?.refresh?.();
    if (dom.cellDialog?.isOpen) dom.cellDialog.syncFromSheet?.();
  }

  _beginReadSession(overrides = {}, patch = {}) {
    if (this.worker && (this._pendingRemote || (this.readId > 0 && (!this.isReadComplete || this.isIndexedMode)))) {
      this.postToWorker('abort', {});
    }
    this._dismissMetadataPrompt();
    this._pendingRemote = null;
    this._pendingProgressText = null;
    const currentReadId = (this.readId = this._nextReadId());
    Object.assign(this, READ_RESET_DEFAULTS, patch);
    this._initReadDialect(overrides);
    return { currentReadId, initialEncoding: this.dialect.encoding, initialSep: this.dialect.delimiter };
  }

  readIndexed(file, overrides = {}) {
    const preserveQuotedEmptyMode = this._resolvePreserveModeForRead(overrides);
    const { currentReadId } = this._beginReadSession(overrides, {
      file,
      _suggestedFileName: null,
      isIndexedMode: true,
      _localLoadMode: 'indexed',
      _showIndexedToast: Boolean(overrides.showIndexedToast),
      _readProgressText: 'Indexing...',
    });

    this.postToWorker('index_local', {
      readId: currentReadId,
      file,
      stride: INDEX_BLOCK_STRIDE,
      trimUnquoted: Boolean(settings.trimUnquoted),
      quoteChar: this.dialect.quoteChar,
      escapeMode: this.dialect.escapeMode,
      nullToken: this.dialect.nullToken,
      commentChar: this.dialect.commentChar,
      parseSepDirective: this.dialect.parseSepDirective,
      skipMetadataHeaders: this.dialect.skipMetadataHeaders,
      preserveQuotedEmpty: this.dialect.preserveQuotedEmpty,
      preserveQuotedEmptyMode,
      encodingOverride: overrides.encoding ?? null,
      delimiterOverride: overrides.delimiter ?? null,
    });
  }

  _captureUserDialectOverrides() {
    if (!this._dialectModified && !this._hasHeaderModified) {
      return {
        encoding: null,
        delimiter: null,
        quoteChar: undefined,
        escapeMode: undefined,
        nullToken: undefined,
        commentChar: undefined,
        parseSepDirective: undefined,
        skipMetadataHeaders: undefined,
        preserveQuotedEmpty: undefined,
        keepExtra: null,
      };
    }
    const current = this.getEditableDialect();
    return {
      encoding: this._dialectModified ? current.encoding : null,
      delimiter: this._dialectModified ? current.delimiter : null,
      quoteChar: this._dialectModified ? current.quoteChar : undefined,
      escapeMode: this._dialectModified ? current.escapeMode : undefined,
      nullToken: this._dialectModified ? current.nullToken : undefined,
      commentChar: this._dialectModified ? current.commentChar : undefined,
      parseSepDirective: this._dialectModified ? current.parseSepDirective : undefined,
      skipMetadataHeaders: this._dialectModified ? current.skipMetadataHeaders : undefined,
      preserveQuotedEmpty: this._dialectModified ? current.preserveQuotedEmpty : undefined,
      keepExtra: {
        ...(this._dialectModified ? {
          quoteChar: current.quoteChar,
          escapeMode: current.escapeMode,
          nullToken: current.nullToken,
          commentChar: current.commentChar,
          parseSepDirective: current.parseSepDirective,
          skipMetadataHeaders: current.skipMetadataHeaders,
          preserveQuotedEmpty: current.preserveQuotedEmpty,
          lineTerminator: current.lineTerminator,
          trailingNewline: current.trailingNewline,
          allowNewlinesOnSave: current.allowNewlinesOnSave,
          fixedWidth: current.fixedWidth,
        } : {}),
        ...(this._hasHeaderModified ? { hasHeader: current.hasHeader } : {}),
      },
    };
  }

  async _reopenLocal({ mode = 'auto', forceReadOnly, dialectOverrides = null, keepExtra = null, loadingEditUpgrade = false, showIndexedToast = false, errorMsg = 'Could not load file.' } = {}) {
    try {
      const file = this.handle !== null ? await this.handle.getFile() : this.file;
      if (!file) return false;
      this._pendingDialectKeep = keepExtra;
      const base = dialectOverrides || {};
      if (mode === 'indexed') {
        this.readIndexed(file, { ...base, showIndexedToast });
      } else {
        this.read(file, {
          localMode: mode,
          loadingEditUpgrade,
          ...(forceReadOnly !== undefined ? { forceReadOnly } : {}),
          ...base,
        });
      }
      return true;
    } catch (err) {
      this._pendingDialectKeep = null;
      this._loadingEditUpgrade = false;
      this._showIndexedToast = false;
      console.error(errorMsg, err);
      Notification.error(err?.message || errorMsg);
      return false;
    }
  }

  /**
   * Tier 1 (Sampled Preview) -> Tier 2 (Large File Indexed Read-Only streaming, no prompt).
   */
  async loadFullFile() {
    if (this._warnIfBusy() || this.remoteUrl || !this.viewOnly || (!this.handle && !this.file)) return false;
    const { keepExtra, ...dialectOverrides } = this._captureUserDialectOverrides();
    return this._reopenLocal({
      mode: 'indexed',
      dialectOverrides,
      keepExtra,
      showIndexedToast: true,
      errorMsg: 'Could not load full local file.',
    });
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
    if (this._warnIfBusy() || this.remoteUrl || (!this.handle && !this.file)) return false;
    const { keepExtra, ...dialectOverrides } = this._captureUserDialectOverrides();
    return this._reopenLocal({
      mode: 'full',
      forceReadOnly: false,
      dialectOverrides,
      keepExtra,
      loadingEditUpgrade: true,
      errorMsg: 'Could not load full file in Edit mode.',
    });
  }

  read(file, overrides = {}) {
    const localMode = overrides.localMode === 'full' ? 'full' : 'auto';
    const viewOnly = localMode !== 'full'
      && ((file?.size ? file.size / 1000000 : 0) > Number(settings.editMaxFileSize));
    const preserveQuotedEmptyMode = this._resolvePreserveModeForRead(overrides);
    const { currentReadId, initialEncoding, initialSep } = this._beginReadSession(overrides, {
      file,
      _suggestedFileName: null,
      _localLoadMode: localMode,
      _forceReadOnly: overrides.forceReadOnly !== undefined ? overrides.forceReadOnly : null,
      _loadingEditUpgrade: Boolean(overrides.loadingEditUpgrade),
      viewOnly,
    });

    if (!file || file.size == 0) {
      this.onChunkLoaded({
        cmd: 'chunk_loaded', readId: currentReadId, status: 1.0, chunk: [[]],
        chunkId: 1, isFirstChunk: true, isComplete: true, viewOnly: this.viewOnly,
        sep: initialSep, encoding: initialEncoding, hasBom: false, eol: null,
        preserveQuotedEmpty: this.dialect.preserveQuotedEmpty,
      });
    } else {
      this.postToWorker('read', {
        readId: currentReadId, file, viewOnly: this.viewOnly,
        previewChunks: settings.previewChunks, previewRows: settings.previewRows,
        trimUnquoted: Boolean(settings.trimUnquoted),
        quoteChar: this.dialect.quoteChar,
        escapeMode: this.dialect.escapeMode,
        nullToken: this.dialect.nullToken,
        commentChar: this.dialect.commentChar,
        parseSepDirective: this.dialect.parseSepDirective,
        skipMetadataHeaders: this.dialect.skipMetadataHeaders,
        preserveQuotedEmpty: this.dialect.preserveQuotedEmpty,
        preserveQuotedEmptyMode,
        encodingOverride: overrides.encoding ?? null,
        delimiterOverride: overrides.delimiter ?? null,
      });
    }
  }

  readUrl(url, overrides = {}, { originalUrl = null, updateLocation = false } = {}) {
    if (this.worker && !this._pendingRemote && this.readId > 0 && !this.isReadComplete && !this.isIndexedMode) {
      this.postToWorker('abort', {});
    }
    this._dismissMetadataPrompt();
    const currentReadId = this._nextReadId();
    const resolvedOriginal = originalUrl || (this.remoteMeta?.url === url ? this.remoteMeta.originalUrl : null) || url;
    const initialName = (this.remoteMeta?.url === url && this.remoteMeta.name) ? this.remoteMeta.name : deriveRemoteFileName(url);
    const keepExtra = overrides.keepExtra !== undefined ? overrides.keepExtra : this._pendingDialectKeep;
    this._pendingDialectKeep = null;
    const defaults = CsvHandle.getDefaultDialect();
    const quoteChar = overrides.quoteChar !== undefined
      ? normalizeQuoteChar(overrides.quoteChar)
      : (keepExtra?.quoteChar ?? defaults.quoteChar);
    const escapeMode = normalizeEscapeMode(overrides.escapeMode ?? keepExtra?.escapeMode ?? defaults.escapeMode);
    const nullToken = overrides.nullToken !== undefined
      ? normalizeNullToken(overrides.nullToken)
      : (keepExtra?.nullToken ?? defaults.nullToken);
    const commentChar = overrides.commentChar !== undefined
      ? normalizeCommentChar(overrides.commentChar)
      : (keepExtra?.commentChar ?? defaults.commentChar);
    const parseSepDirective = overrides.parseSepDirective !== undefined
      ? Boolean(overrides.parseSepDirective)
      : (keepExtra?.parseSepDirective ?? defaults.parseSepDirective);
    const skipMetadataHeaders = overrides.skipMetadataHeaders !== undefined
      ? Boolean(overrides.skipMetadataHeaders)
      : (keepExtra?.skipMetadataHeaders ?? defaults.skipMetadataHeaders);
    const preserveQuotedEmptyMode = this._resolvePreserveModeForRead(overrides, keepExtra);
    const preserveQuotedEmpty = preserveQuotedEmptyMode === 'on';
    this._pendingRemote = {
      readId: currentReadId,
      url,
      meta: this._createRemoteMeta(url, resolvedOriginal, initialName),
      updateLocation: Boolean(updateLocation),
      overrides: {
        ...overrides,
        quoteChar,
        escapeMode,
        nullToken,
        commentChar,
        parseSepDirective,
        skipMetadataHeaders,
        preserveQuotedEmpty,
        keepExtra,
      },
    };
    this._pendingProgressText = 'Connecting...';
    this._setFooterProgress('Connecting...');

    this.postToWorker('read_url', {
      readId: currentReadId,
      url,
      editMaxFileSize: Number(settings.editMaxFileSize),
      previewChunks: settings.previewChunks,
      previewRows: settings.previewRows,
      trimUnquoted: Boolean(settings.trimUnquoted),
      quoteChar,
      escapeMode,
      nullToken,
      commentChar,
      parseSepDirective,
      skipMetadataHeaders,
      preserveQuotedEmpty,
      preserveQuotedEmptyMode,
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
    input.accept = '.csv,.tsv,.tab,.txt,.dat,.psv,.dsv,.log,text/csv,text/tab-separated-values,text/plain';
    input.hidden = true;
    input.onchange = (event) => {
      const file = event.target?.files?.[0];
      if (file) this.loadFile(file, null);
      input.remove?.();
    };
    doc.body?.appendChild(input);
    input.click?.();
  }

  async _withPicker(method, onPicked, onFallback, extraOptions = null, { notifyCompat = true, errorTitle } = {}) {
    const win = this.win;
    if (typeof win?.[method] !== 'function') {
      if (notifyCompat) showBrowserCompatibilityNotice();
      return onFallback();
    }
    let picked;
    try {
      const opts = extraOptions ? { ...CsvHandle.pickerOptions, ...extraOptions } : CsvHandle.pickerOptions;
      picked = await win[method](opts);
    } catch (err) {
      if (err?.name === 'AbortError') return false;
      if (notifyCompat) showBrowserCompatibilityNotice();
      return onFallback();
    }
    try {
      return await onPicked(picked);
    } catch (err) {
      console.error('An unexpected error occurred:', err);
      Notification.error(err?.message || 'An unexpected file operation error occurred.', errorTitle);
      return false;
    }
  }

  async open() {
    return this._withPicker(
      'showOpenFilePicker',
      ([fileHandle]) => this.launchFile(fileHandle),
      () => this.openFallback(),
      CsvHandle.openPickerOptions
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
    if (!this.hasFile) {
      return Notification.quick('No file to re-parse.');
    }
    const preservedMode = this._localLoadMode;
    const current = this.getEditableDialect();
    const useAuto = Boolean(overrides.autoDetect);
    const encoding = useAuto ? null : (overrides.encoding !== undefined ? overrides.encoding : current.encoding);
    const delimiter = useAuto ? null : (overrides.delimiter !== undefined ? overrides.delimiter : current.delimiter);
    const quoteChar = useAuto ? undefined : (overrides.quoteChar !== undefined ? normalizeQuoteChar(overrides.quoteChar) : current.quoteChar);
    const escapeMode = useAuto ? undefined : (overrides.escapeMode !== undefined ? normalizeEscapeMode(overrides.escapeMode) : current.escapeMode);
    const nullToken = useAuto ? undefined : (overrides.nullToken !== undefined ? normalizeNullToken(overrides.nullToken) : current.nullToken);
    const commentChar = useAuto ? undefined : (overrides.commentChar !== undefined ? normalizeCommentChar(overrides.commentChar) : current.commentChar);
    const parseSepDirective = useAuto ? undefined : (overrides.parseSepDirective !== undefined ? Boolean(overrides.parseSepDirective) : current.parseSepDirective);
    const skipMetadataHeaders = useAuto ? undefined : (overrides.skipMetadataHeaders !== undefined ? Boolean(overrides.skipMetadataHeaders) : current.skipMetadataHeaders);
    const preserveQuotedEmpty = useAuto ? undefined : (overrides.preserveQuotedEmpty !== undefined ? Boolean(overrides.preserveQuotedEmpty) : current.preserveQuotedEmpty);
    const baseKeep = useAuto ? null : this._captureUserDialectOverrides().keepExtra;
    const hasExplicit = !useAuto && (
      overrides.quoteChar !== undefined ||
      overrides.escapeMode !== undefined ||
      overrides.nullToken !== undefined ||
      overrides.commentChar !== undefined ||
      overrides.parseSepDirective !== undefined ||
      overrides.skipMetadataHeaders !== undefined ||
      overrides.preserveQuotedEmpty !== undefined
    );
    const keepExtra = useAuto ? null : (
      (baseKeep || hasExplicit)
        ? {
            ...baseKeep,
            ...(overrides.quoteChar !== undefined ? { quoteChar } : {}),
            ...(overrides.escapeMode !== undefined ? { escapeMode } : {}),
            ...(overrides.nullToken !== undefined ? { nullToken } : {}),
            ...(overrides.commentChar !== undefined ? { commentChar } : {}),
            ...(overrides.parseSepDirective !== undefined ? { parseSepDirective } : {}),
            ...(overrides.skipMetadataHeaders !== undefined ? { skipMetadataHeaders } : {}),
            ...(overrides.preserveQuotedEmpty !== undefined ? { preserveQuotedEmpty } : {}),
          }
        : null
    );
    const dialectOverrides = {
      encoding,
      delimiter,
      ...(quoteChar !== undefined ? { quoteChar } : {}),
      ...(escapeMode !== undefined ? { escapeMode } : {}),
      ...(nullToken !== undefined ? { nullToken } : {}),
      ...(commentChar !== undefined ? { commentChar } : {}),
      ...(parseSepDirective !== undefined ? { parseSepDirective } : {}),
      ...(skipMetadataHeaders !== undefined ? { skipMetadataHeaders } : {}),
      ...(preserveQuotedEmpty !== undefined ? { preserveQuotedEmpty } : {}),
    };

    return this.confirmIfUnsaved(async () => {
      this._metadataConfirmed = false;
      if (this.handle !== null || this.file !== null) {
        const mode = preservedMode === 'indexed' ? 'indexed' : (this.remoteUrl ? 'full' : preservedMode);
        await this._reopenLocal({
          mode,
          dialectOverrides,
          keepExtra,
          errorMsg: 'Could not re-parse file.',
        });
        return;
      }
      if (this.remoteUrl) {
        this.readUrl(this.remoteUrl, { ...dialectOverrides, keepExtra });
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
        this.worker.postMessage({ cmd, data });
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
      this.worker?.postMessage({ cmd: 'write_abort', data: { writeId } });
    } catch {}
  }

  _buildWriteDialect(saveOptions = {}) {
    return this.getEffectiveDialect(saveOptions);
  }

  _warnEncodingFallback(requestedEncoding, sample) {
    const charHint = sample ? ` ("${sample}")` : '';
    Notification.warning(
      `Some characters${charHint} cannot be represented in ${formatEncodingLabel(requestedEncoding)}. Saved as UTF-8 instead.`,
      'Encoding Fallback',
      4500
    );
  }

  async _runChunkedWritePass(matrix, dialect, onEncodedChunk, { preferBinaryUtf8 = true, onProgress = null } = {}) {
    const totalRows = matrix.length;
    const totalChunks = Math.max(1, Math.ceil(totalRows / WRITE_CHUNK_ROWS));
    const useWorker = Boolean(this._canWorkerWrite && this.worker);
    const writeId = useWorker ? ++this._writeId : 0;
    let localWriter = null;

    try {
      if (useWorker) {
        const initRes = await this._postToWriteWorker(writeId, 'write_init', {
          writeId,
          dialect,
          preferBinaryUtf8,
        });
        if (initRes?.cmd === 'write_error') {
          throw new Error(initRes.message || 'Write worker initialization failed');
        }
      } else {
        localWriter = new CsvChunkWriter(dialect, { preferBinaryUtf8 });
      }

      let lastRes = null;
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * WRITE_CHUNK_ROWS;
        const rows = totalRows > 0 ? matrix.slice(start, Math.min(totalRows, start + WRITE_CHUNK_ROWS)) : [];
        const isFirst = chunkIndex === 0;
        const isLast = chunkIndex === totalChunks - 1;
        const res = useWorker
          ? await this._postToWriteWorker(writeId, 'write_chunk', { writeId, chunkIndex, rows, isFirst, isLast })
          : localWriter.encodeChunk(rows, { isFirst, isLast });

        if (res?.cmd === 'write_fallback' || res?.needsRestart) {
          return { needsRestart: true, unrepresentableSample: res.unrepresentableSample };
        }
        if (res?.cmd === 'write_error') {
          throw new Error(res.message || 'Failed to serialize CSV chunk');
        }
        await onEncodedChunk(res.payload, { chunkIndex, isFirst, isLast });
        lastRes = res;
        if (totalChunks > 1) onProgress?.((chunkIndex + 1) / totalChunks);
      }

      return {
        needsRestart: false,
        appliedEncoding: lastRes?.appliedEncoding || dialect.encoding,
        appliedHasBom: Boolean(lastRes?.appliedHasBom),
        fallbackUsed: Boolean(lastRes?.fallbackUsed),
        unrepresentableSample: lastRes?.unrepresentableSample,
      };
    } catch (err) {
      if (useWorker) this._abortWriteWorker(writeId);
      throw err;
    }
  }

  async _streamWriteToSink(matrix, saveOptions, { writeChunk, resetSink, preferBinaryUtf8 = true, onProgress = null }) {
    const dialect = this._buildWriteDialect(saveOptions);
    let result = await this._runChunkedWritePass(matrix, dialect, writeChunk, { preferBinaryUtf8, onProgress });
    let fallbackSample = result.unrepresentableSample;
    let fallbackUsed = Boolean(result.fallbackUsed);

    if (result.needsRestart) {
      await resetSink?.();
      fallbackUsed = true;
      result = await this._runChunkedWritePass(
        matrix,
        { ...dialect, encoding: 'utf-8', hasBom: false },
        writeChunk,
        { preferBinaryUtf8, onProgress }
      );
    }

    if (fallbackUsed) this._warnEncodingFallback(dialect.encoding, fallbackSample);

    return {
      appliedDialect: { ...dialect, encoding: result.appliedEncoding, hasBom: result.appliedHasBom },
      fallbackUsed,
    };
  }

  _encodeSingleChunkSync(matrix, saveOptions = {}) {
    const dialect = this._buildWriteDialect(saveOptions);
    const res = new CsvChunkWriter(dialect, { preferBinaryUtf8: false }).encodeChunk(matrix, { isFirst: true, isLast: true });
    if (res.fallbackUsed) this._warnEncodingFallback(dialect.encoding, res.unrepresentableSample);
    return {
      payload: res.payload,
      appliedDialect: { ...dialect, encoding: res.appliedEncoding, hasBom: res.appliedHasBom },
    };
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
    if (sheet?.updateFooter) sheet.updateFooter();
    else this._setFooterProgress(this._saveProgressText);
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

  async _writeToFileHandle(targetHandle, sheet, matrix, saveOptions = {}, onWritten = null) {
    let writableStream = null;
    const preferBinaryUtf8 = Boolean(
      this._canWorkerWrite &&
      this.worker &&
      typeof FileSystemFileHandle !== 'undefined' &&
      targetHandle instanceof FileSystemFileHandle
    );

    this._beginSavingState(sheet);
    try {
      const res = await this._streamWriteToSink(matrix, saveOptions, {
        preferBinaryUtf8,
        onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
        writeChunk: async (payload) => {
          if (!writableStream) writableStream = await targetHandle.createWritable();
          await writableStream.write(payload);
        },
        resetSink: async () => {
          if (writableStream) {
            try { await writableStream.abort?.(); } catch {}
            writableStream = null;
          }
        },
      });
      if (!writableStream) writableStream = await targetHandle.createWritable();
      await writableStream.close();
      writableStream = null;
      if (onWritten) await onWritten(res);
      return res;
    } catch (err) {
      if (writableStream) {
        try { await writableStream.abort?.(); } catch {}
      }
      throw err;
    } finally {
      this._endSavingState(sheet);
    }
  }

  async _writeToBlobParts(sheet, matrix, saveOptions = {}) {
    const parts = [];
    this._beginSavingState(sheet);
    try {
      const res = await this._streamWriteToSink(matrix, saveOptions, {
        preferBinaryUtf8: true,
        onProgress: (ratio) => this._updateSaveProgress(sheet, ratio),
        writeChunk: async (payload) => { parts.push(payload); },
        resetSink: async () => { parts.length = 0; },
      });
      return { parts, ...res };
    } finally {
      this._endSavingState(sheet);
    }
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

    try {
      await this._writeToFileHandle(targetHandle, sheet, sheet.df.data, options, async ({ appliedDialect }) => {
        this.handle = targetHandle;
        this._clearRemoteState();
        this._resetPartialLoadState();
        this._cleanRemoteQueryParam();
        this._parseDialectDirty = false;
        this._parsedDelimiter = normalizeDelimiter(appliedDialect.delimiter);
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
      });
    } catch (err) {
      console.error('Error saving file:', err);
      Notification.error(err?.message || String(err), 'Save Failed');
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
      if (markSaved) {
        this._parseDialectDirty = false;
        if (appliedDialect) this._parsedDelimiter = normalizeDelimiter(appliedDialect.delimiter);
      }
      if (appliedDialect) this._applyDialect(appliedDialect, false);
      if (markSaved) {
        sheet.df.isSaved = true;
        sheet.refresh();
      }
      Notification.quick(markSaved ? `File saved as ${outName}` : `Exported ${outName}`);
    };

    if (!blob && this._canWorkerWrite && this.worker) {
      return (async () => {
        try {
          const { parts, appliedDialect } = await this._writeToBlobParts(sheet, sheet.df.data, saveOptions);
          finishDownload(new Blob(parts, { type: `text/csv;charset=${appliedDialect.encoding};` }), appliedDialect);
        } catch (err) {
          console.error('Error downloading file:', err);
          Notification.error(err?.message || String(err), 'Save Failed');
        }
      })();
    }

    try {
      let appliedDialect = null;
      if (!blob) {
        const res = this._encodeSingleChunkSync(sheet.df.data, saveOptions);
        appliedDialect = res.appliedDialect;
        blob = new Blob([res.payload], { type: `text/csv;charset=${appliedDialect.encoding};` });
      }
      finishDownload(blob, appliedDialect);
    } catch (err) {
      console.error('Error downloading file:', err);
      Notification.error(err?.message || String(err), 'Save Failed');
    }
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
    const dialect = this.getEditableDialect();
    try {
      const content = CsvSerializer.format(format, sheet.df.data, {
        pretty,
        hasHeader: Boolean(sheet.hasHeader ?? sheet.df.hasHeader),
        preserveQuotedEmpty: Boolean(dialect.preserveQuotedEmpty),
        csvDialect: format === 'csv' ? dialect : undefined,
      });
      const blob = new Blob([content], { type: `${mime};charset=utf-8` });
      this.exportDownload(blob, `${this._getBaseFilename()}.${ext}`);
    } catch (err) {
      console.error('Error exporting file:', err);
      Notification.error(err?.message || String(err), 'Export Failed');
      return false;
    }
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

    const BC = this.win?.BroadcastChannel ?? globalThis.BroadcastChannel;
    if (typeof BC !== 'function') return false;

    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      type: 'nanocell:extract-payload',
      token,
      rows,
      hasHeader: Boolean(sheet.hasHeader),
      dialect: this.getEditableDialect(),
      title: this._buildFilteredFilename(),
    };

    let delivered = false;
    let channel = new BC('nanocell-extract');
    let popupWarnTimer = null;

    const cleanup = (deferClose = false) => {
      clearTimeout(timeoutId);
      clearTimeout(popupWarnTimer);
      if (channel) {
        const ch = channel;
        channel = null;
        if (deferClose) setTimeout(() => { try { ch.close(); } catch {} }, 100);
        else try { ch.close(); } catch {}
      }
    };

    channel.onmessage = (event) => {
      const msg = event?.data;
      if (delivered || !msg || msg.type !== 'nanocell:extract-claim' || msg.token !== token) return;
      delivered = true;
      try {
        channel.postMessage(payload);
      } catch (err) {
        console.error('Failed to broadcast extracted data:', err);
      }
      cleanup(true);
    };

    const timeoutId = setTimeout(cleanup, 30000);
    const child = this.win?.open?.(`/app/#extract=${token}`, '_blank') ?? null;
    if (!child) {
      // In embedded webviews and standalone PWAs, window.open() may open a tab asynchronously while returning null.
      popupWarnTimer = setTimeout(() => {
        if (!delivered) {
          Notification.warning(
            'Popup was blocked by your browser. Allow popups for this site, or use Export CSV / Keep Matching.',
            'Extract to New Sheet',
            4500
          );
        }
      }, 1000);
    }
    return true;
  }

  loadExtractedData({ rows, hasHeader = false, dialect = null, title = 'filtered.csv' } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return false;
    const sheet = getSheet();
    if (!sheet) return false;
    this._dismissMetadataPrompt();
    this._pendingRemote = null;
    this._pendingProgressText = null;
    Object.assign(this, SESSION_DEFAULTS, {
      isFirstChunkLoaded: true,
      isReadComplete: true,
      _suggestedFileName: title || 'filtered.csv',
      _hasHeaderModified: true,
      _headerEvaluated: true,
    });
    if (this.doc) this.doc.title = this._suggestedFileName;
    const baseDialect = dialect ? { ...CsvHandle.getDefaultDialect(), ...dialect } : CsvHandle.getDefaultDialect();
    this._parsedDelimiter = dialect?.delimiter ? normalizeDelimiter(dialect.delimiter) : null;
    this._applyDialect({ ...baseDialect, hasHeader: Boolean(hasHeader) }, Boolean(dialect));
    const df = new Dataframe(rows, { hasHeader: Boolean(hasHeader) });
    sheet.loadDataframe(df, { viewOnly: false, readOnly: false, isLoading: false });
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
    return this._withPicker(
      'showSaveFilePicker',
      async (picked) => {
        await this._writeToFileHandle(picked, sheet, rows, {});
        Notification.quick(
          `Exported ${formatThousands(rowIndices.length)} filtered row${rowIndices.length === 1 ? '' : 's'} to ${picked.name || filename}`,
          3000,
          'success'
        );
        return true;
      },
      async () => {
        try {
          const { parts, appliedDialect } = await this._writeToBlobParts(sheet, rows, {});
          this.exportDownload(new Blob(parts, { type: `text/csv;charset=${appliedDialect.encoding};` }), filename, { markSaved: false });
          return true;
        } catch (err) {
          console.error('Error exporting filtered CSV:', err);
          Notification.error(err?.message || String(err), 'Export Failed');
          return false;
        }
      },
      { suggestedName: filename },
      { notifyCompat: false, errorTitle: 'Export Failed' }
    );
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
    try {
      if (format === 'csv') {
        const { parts } = await this._writeToBlobParts(sheet, sheet.df.data, {});
        payloadParts = parts;
      } else {
        textContent = CsvSerializer.format(format, sheet.df.data, {
          pretty: true,
          hasHeader: Boolean(sheet.hasHeader ?? sheet.df.hasHeader),
          preserveQuotedEmpty: Boolean(this.getEditableDialect().preserveQuotedEmpty),
        });
        payloadParts = [textContent];
      }
    } catch (err) {
      console.error('Error sharing file:', err);
      Notification.error(err?.message || String(err), 'Share Failed');
      return false;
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
}
