/**
 * @file app/js/Sheet.js
 * Unified <ui-sheet> spreadsheet web component: virtualized table DOM rendering,
 * viewport & range selection, inline cell editing, clipboard operations, and mouse/key routing.
 */

import { Dataframe, orderRange, QUOTED_EMPTY_CELL, PREVIEW_GAP_CELL, isPreviewGapRow, displayCellValue, detectHasHeader } from '../core/Dataframe.ts';
import { classifyCell } from '../core/catalog.ts';
import { CsvParser, CsvSerializer, SeparatorDetector } from '../core/Csv.ts';
import { dom, getCsvHandle, isPreserveQuotedEmpty, Setting, settings } from './state.js';
import { env } from './platform.js';
import { ModalCoordinator, defineEl, formatCellHtml, formatThousands, getTodayIsoDate, clamp, isImeComposing, insertAtCursor } from './utils.js';
import { updateFooter } from './AppLayout.js';
import { FinderDialog } from './SheetOverlays.js';
import { Notification, copyWithFeedback } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';
import { SheetInputController } from './SheetInput.js';

const LOCK_META = {
  'view-only': {
    label: 'View-only',
    message: 'File is in View-Only mode. Edits are disabled.',
    footerTitle: (isRemote) => (isRemote ? 'Locked (view-only remote preview)' : 'Locked (view-only mode)'),
    filterMessage: 'Filter is not available in Fast Preview mode.',
  },
  'indexed-readonly': {
    label: 'Large file (Read-Only)',
    message: 'File is streaming in Large File Read-Only mode. Click the lock icon to load in Edit mode.',
    footerTitle: 'Large file Read-Only (streaming from disk) — click to load full file in Edit mode',
    filterMessage: 'Filtering requires loading the full file into memory. Click the lock icon to load in Edit mode.',
  },
  loading: {
    label: 'Loading...',
    message: 'File is still loading. Edits are disabled until loading finishes.',
    footerTitle: 'Locked (loading file...)',
    filterMessage: 'File is still loading. Please wait until loading finishes.',
  },
  saving: {
    label: 'Saving...',
    message: 'File is saving. Edits are temporarily disabled.',
    footerTitle: 'Locked (saving file...)',
    filterMessage: 'File is currently saving. Please wait until saving finishes.',
  },
  'read-only': {
    label: 'Read-only',
    message: 'File is in Read-Only mode. Click the lock icon to unlock.',
    footerTitle: 'Locked (read-only mode — click to unlock)',
  },
  filter: {
    label: 'Filtered (locked)',
    message: 'File is locked while a filter is active.',
    footerTitle: 'Locked (filter active — click to open Filter pane)',
  },
};

function maxCellLineChars(raw) {
  if (!raw || raw === QUOTED_EMPTY_CELL) return 0;
  const len = Math.min(raw.length, 300);
  const nlIdx = raw.indexOf('\n');
  if (nlIdx === -1 || nlIdx >= len) return len;
  let max = 0, lineLen = 0;
  for (let i = 0; i < len; i++) {
    const code = raw.charCodeAt(i);
    if (code === 10 || code === 13) {
      if (lineLen > max) max = lineLen;
      lineLen = 0;
    } else {
      lineLen++;
    }
  }
  return lineLen > max ? lineLen : max;
}

export class Sheet extends HTMLElement {
  constructor() {
    super();
    this._initialized = false;
    this.df = new Dataframe();
    this.viewOnly = false;
    this.readOnly = false;
    this.isLoading = false;
    this.isSaving = false;
    this._syncingGridSettings = false;
    this._rowHeaderColEl = null;
    this._colEls = [];
    this._lastObservedSize = '';
    this._selectedCells = [];
    this._input = new SheetInputController(this);
    this._resetDocumentState();
  }

  connectedCallback() {
    if (!this._initialized) return;
    this._input.attach();
    this._resizeObserver?.observe(this);
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.id = 'sheet';

    this.table = document.createElement('table');
    this.finder = new FinderDialog(this);

    this.inputField = document.createElement('textarea');
    this.inputField.rows = 1;
    this.inputField.spellcheck = false;
    this.inputField.setAttribute('aria-label', 'Cell editor');

    this.appendChild(this.table);

    this.bindEvents();
    this._input.mount();

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(this._resizeRafId);
        this._resizeRafId = requestAnimationFrame(() => {
          this._resizeRafId = null;
          const rect = this.getBoundingClientRect();
          const sizeKey = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
          const sizeChanged = sizeKey !== this._lastObservedSize;
          this._lastObservedSize = sizeKey;
          if (sizeChanged && settings.gridMode === 'auto') {
            if (this.isEditing) {
              this._pendingViewportUpdate = true;
              this.applyColumnWidths();
              this.refreshScrollbars();
              this._syncEditorSize();
            } else {
              this.updateViewportLayout();
            }
          } else {
            this.applyColumnWidths();
            this.refreshScrollbars();
            if (this.isEditing) this._syncEditorSize();
          }
        });
      });
      this._resizeObserver.observe(this);
    }
  }

  _resetEditorElement() {
    const field = this.inputField;
    if (!field) return;
    field.parentNode?.classList?.remove('editing');
    field.classList.remove('expand-up');
    field.style.height = '';
    field.style.padding = '';
    field.style.lineHeight = '';
    field.style.overflowY = '';
    field.value = '';
  }

  _resetDocumentState() {
    if (this.isEditing) this._resetEditorElement();
    this.isEditing = false;
    this.cancelEditOnBlur = false;
    this._input.reset();
    this._pendingViewportUpdate = false;

    this.filterRows = null;
    this.filteredCols = new Set();
    this.finder?.reset();
    dom.contextMenu?.hide?.();
    dom.cellDialog?.close?.();

    this._x = this._y = this._baseX = this._baseY = 0;
    this.rangeEnd = undefined;
    this.expandedCol = null;
    this._colWidthKey = '';
    if (this._initialized) this.clearSelectionHighlight();
    this.viewCols = settings.cols || 7;
    this.viewRows = settings.rows || 25;
    SideDrawerPane.notify('reset');
  }

  loadDataframe(df = new Dataframe(), { viewOnly = false, readOnly = false, isLoading = false } = {}) {
    this.init();
    this._resetDocumentState();
    this.df = df;
    const isIndexed = this.isIndexedReadOnly;
    this.viewOnly = !isIndexed && Boolean(viewOnly || df.lock);
    this.readOnly = !this.viewOnly && !isIndexed && Boolean(readOnly);
    this.isLoading = Boolean(isLoading);
    this.isSaving = false;
    this.syncLock({ silent: true });
    if (this.isLoading) this.df.isSaved = true;
    this.updateViewportLayout(true);
    return this;
  }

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
    this.updateViewportLayout();
    this.refreshScrollbars();
    this.refresh();
    return trimmed;
  }

  get rows() { return this.table.rows; }
  get hasHeader() { return Boolean(this.df?.hasHeader); }
  set hasHeader(val) { this.setHasHeader(val); }

  setHasHeader(val, { syncHandle = true } = {}) {
    const next = Boolean(val);
    if (this.df) this.df.hasHeader = next;
    if (syncHandle) getCsvHandle()?.setHasHeader?.(next, { userInitiated: true, syncSheet: false });
    SideDrawerPane.notify('syncWithSheet');
    this.refresh();
  }
  get width() { return this.rows[0] ? this.rows[0].cells.length - 1 : this.viewCols; }
  get height() { return this.rows.length - 1; }
  get rowCount() { return this.filterRows ? this.filterRows.length : this.df.height; }
  get maxCol() { return this.df.lock ? Math.max(0, this.df.width - 1) : Infinity; }
  get maxRow() { return this.df.lock ? Math.max(0, this.rowCount - 1) : Infinity; }
  get maxBaseX() { return this.df.lock ? Math.max(0, this.df.width - this.width) : Infinity; }
  get maxBaseY() { return this.df.lock ? Math.max(0, this.rowCount - this.height) : Infinity; }

  get x() { return this._x; }
  set x(col) {
    if (this.isEditing) this.commitEdit();
    this.rangeEnd = undefined;
    this._x = clamp(col, 0, this.maxCol);
  }

  get y() { return this._y; }
  set y(row) {
    if (this.isEditing) this.commitEdit();
    this.rangeEnd = undefined;
    this._y = clamp(row, 0, this.maxRow);
  }

  get baseX() { return this._baseX; }
  set baseX(col) {
    const next = clamp(col, 0, this.maxBaseX);
    if (next !== this._baseX) { this._baseX = next; this.refresh(); }
  }

  get baseY() { return this._baseY; }
  set baseY(row) {
    const next = clamp(row, 0, this.maxBaseY);
    if (next !== this._baseY) { this._baseY = next; this.refresh(); }
  }

  // --- Virtualized Table Rendering & Layout Sizing ---

  isPreviewGapRow(actualY) {
    if (!this.viewOnly || actualY < 0 || actualY >= this.df.height) return false;
    return isPreviewGapRow(this.df.data?.[actualY]);
  }

  getFirstPreviewGapRow() {
    if (!this.viewOnly || !this.df?.data) return -1;
    const rows = this.df.data;
    const h = this.df.height;
    if (this._previewFirstGapCache?.rows === rows && this._previewFirstGapCache.height === h) {
      return this._previewFirstGapCache.index;
    }
    let idx = -1;
    for (let r = 0; r < h; r++) {
      if (isPreviewGapRow(rows[r])) {
        idx = r;
        break;
      }
    }
    this._previewFirstGapCache = { rows, height: h, index: idx };
    return idx;
  }

  getRowHeaderWidth() {
    const fontSize = settings.font || 13;
    let maxRowNum;
    if (this.viewOnly) {
      const firstGap = this.getFirstPreviewGapRow();
      maxRowNum = Math.max(firstGap >= 0 ? firstGap : this.df.height, 1);
    } else {
      maxRowNum = Math.max(this.df.height, this.baseY + (this.viewRows || 25), 1);
    }
    const digits = String(maxRowNum).length;
    return Math.max(36, Math.ceil(digits * fontSize * 0.6) + 12);
  }

  sampleColChars(colIdx, includeVisible = false) {
    if (this.df.lock && colIdx >= this.df.width) return { maxChars: 0, hasContent: false };
    const readCell = this.df.isIndexed ? (x, y) => this.df.peek(x, y) : (x, y) => this.df.get(x, y);
    const headerVal = this.hasHeader ? displayCellValue(readCell(colIdx, 0)) : '';
    let hasContent = headerVal.length > 0;
    let maxChars = maxCellLineChars(headerVal || String(colIdx + 1));

    const h = this.df.height;
    const startRow = this.hasHeader ? 1 : 0;
    const dataRows = h - startRow;
    if (dataRows > 0 && colIdx < this.df.width) {
      if (this.df.isIndexed) {
        const block0Limit = Math.min(h, this.df.stride || 64);
        for (let r = startRow; r < block0Limit; r++) {
          const c = maxCellLineChars(readCell(colIdx, r));
          if (c > 0) hasContent = true;
          if (c > maxChars) maxChars = c;
        }
      } else {
        const samples = Math.min(dataRows, 64);
        const step = dataRows / samples;
        for (let s = 0; s < samples; s++) {
          const r = startRow + Math.floor(s * step);
          if (this.isPreviewGapRow(r)) continue;
          const c = maxCellLineChars(readCell(colIdx, r));
          if (c > 0) hasContent = true;
          if (c > maxChars) maxChars = c;
        }
      }
    }

    if (includeVisible && colIdx < this.df.width) {
      for (let vy = 0; vy < this.height; vy++) {
        const actualY = this.getRowIndex(this.baseY + vy);
        if (actualY >= 0 && actualY < h && !this.isPreviewGapRow(actualY)) {
          const c = maxCellLineChars(readCell(colIdx, actualY));
          if (c > 0) hasContent = true;
          if (c > maxChars) maxChars = c;
        }
      }
    }

    return { maxChars, hasContent };
  }

  _estimateColPx(colIdx, fontSize, minColPx, maxColPx) {
    const { maxChars, hasContent } = this.sampleColChars(colIdx, false);
    return hasContent
      ? clamp(Math.ceil(maxChars * fontSize * 0.62) + 12, minColPx, maxColPx)
      : minColPx;
  }

  applyColumnWidths() {
    const rowHeaderPx = this.getRowHeaderWidth();
    const headerRow = this.rows[0];
    const n = this._colEls.length;
    const isSmart = settings.colSizing === 'smart';
    const hasSpotlight = this.expandedCol !== null;
    const fontSize = settings.font || 13;
    const sheetWidth = this.clientWidth || 800;
    const spotlightKey = hasSpotlight ? `${this.expandedCol}:${this.baseY}:${this.filterRows?.length ?? -1}` : '';
    const widthKey = `${rowHeaderPx}|${n}|${isSmart ? 1 : 0}|${spotlightKey}|${fontSize}|${sheetWidth}|${this.baseX}|${this.df.lock ? 1 : 0}|${this.df.width}|${this.df.height}|${this.df.historyVersion}:${this.df.undoStack.length}:${this.df.redoStack.length}|${this.hasHeader ? 1 : 0}`;
    if (widthKey === this._colWidthKey) return;
    this._colWidthKey = widthKey;

    const rowHeaderWidthStr = `${rowHeaderPx}px`;
    if (this._rowHeaderColEl) this._rowHeaderColEl.style.width = rowHeaderWidthStr;
    if (headerRow?.cells[0]) headerRow.cells[0].style.width = rowHeaderWidthStr;

    if (n === 0) return;

    if (!isSmart && !hasSpotlight) {
      for (let i = 0; i < n; i++) {
        this._colEls[i].style.width = '';
        if (headerRow?.cells[i + 1]) headerRow.cells[i + 1].style.width = '';
      }
      return;
    }

    const minColPx = Math.max(44, Math.round(fontSize * 3.5));
    const maxColPx = Math.round(fontSize * 28);
    const availPx = Math.max(n * 40, sheetWidth - rowHeaderPx - (n + 2));
    const equalPx = availPx / n;
    const weights = new Array(n);

    for (let i = 0; i < n; i++) {
      const colIdx = this.baseX + i;
      if (this.df.lock && colIdx >= this.df.width) {
        weights[i] = Math.max(36, Math.round(minColPx * 0.8));
      } else if (isSmart) {
        weights[i] = this._estimateColPx(colIdx, fontSize, minColPx, maxColPx);
      } else {
        weights[i] = equalPx;
      }
    }

    if (hasSpotlight && n > 1) {
      const spotViewIdx = this.expandedCol - this.baseX;
      if (spotViewIdx >= 0 && spotViewIdx < n) {
        const { maxChars, hasContent } = this.sampleColChars(this.expandedCol, true);
        let weightSum = 0;
        for (let i = 0; i < n; i++) weightSum += weights[i];
        const normalColPx = weightSum > 0 ? (weights[spotViewIdx] / weightSum) * availPx : equalPx;

        const maxSpotPx = Math.max(minColPx, Math.min(Math.round(availPx * 0.5), availPx - (n - 1) * 40));
        const contentPx = hasContent ? Math.ceil(maxChars * fontSize * 0.62) + 20 : 0;
        const spotPx = contentPx > normalColPx * 1.15
          ? clamp(contentPx, minColPx, maxSpotPx)
          : maxSpotPx;

        const remainingAvail = Math.max((n - 1) * 40, availPx - spotPx);
        let siblingSum = 0;
        for (let i = 0; i < n; i++) {
          if (i !== spotViewIdx) siblingSum += weights[i];
        }
        weights[spotViewIdx] = spotPx;
        const scale = siblingSum > 0 ? remainingAvail / siblingSum : 1;
        for (let i = 0; i < n; i++) {
          if (i !== spotViewIdx) weights[i] = Math.max(40, weights[i] * scale);
        }
      }
    }

    let totalWeight = 0;
    for (let i = 0; i < n; i++) totalWeight += weights[i];
    if (totalWeight <= 0) totalWeight = 1;

    let assignedPx = 0;
    for (let i = 0; i < n; i++) {
      const colPx = (i === n - 1)
        ? Math.max(36, availPx - assignedPx)
        : Math.max(36, Math.round((availPx * weights[i]) / totalWeight));
      assignedPx += colPx;
      const widthStr = `${colPx}px`;
      this._colEls[i].style.width = widthStr;
      if (headerRow?.cells[i + 1]) headerRow.cells[i + 1].style.width = widthStr;
    }
  }

  updateViewportLayout(forceReload = false) {
    if (this._syncingGridSettings) return;
    let nextRows = settings.rows;
    let nextCols = settings.cols;

    if (settings.gridMode === 'auto') {
      const rect = this.getBoundingClientRect?.() || { width: 0, height: 0 };
      if (rect.width > 0 && rect.height > 0) {
        const { min: minRows, max: maxRows } = Setting.getDef('rows');
        const { min: minCols, max: maxCols } = Setting.getDef('cols');
        this._lastObservedSize = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
        const fontSize = settings.font || 13;
        const targetRowPx = Math.max(22, Math.round(fontSize * 1.95));
        nextRows = clamp(Math.floor((rect.height - 25) / targetRowPx), minRows, maxRows);

        const rowHeaderPx = this.getRowHeaderWidth();
        const availW = Math.max(120, rect.width - rowHeaderPx);
        let targetColPx = Math.max(110, Math.round(fontSize * 9.5));

        if (settings.colSizing === 'smart' && this.df.width > 0) {
          const sampleCols = Math.min(this.df.width, 20);
          const minColPx = Math.max(44, Math.round(fontSize * 3.5));
          const maxColPx = Math.round(fontSize * 28);
          let sumPx = 0;
          for (let c = 0; c < sampleCols; c++) {
            sumPx += this._estimateColPx(c, fontSize, minColPx, maxColPx);
          }
          targetColPx = clamp(Math.round(sumPx / sampleCols), 95, 220);
        }

        nextCols = clamp(Math.floor(availW / targetColPx), minCols, maxCols);
      }
    }

    if (forceReload || nextRows !== this.viewRows || nextCols !== this.viewCols || !this.rows[0]) {
      this.viewRows = nextRows;
      this.viewCols = nextCols;
      this.reload();
    } else {
      this.applyColumnWidths();
      this.refresh();
    }
  }

  toggleCornerLayout() {
    const shouldApplySmart = settings.colSizing === 'equal' && this.expandedCol === null;
    this.expandedCol = null;
    this.rangeEnd = undefined;

    const nextColSizing = shouldApplySmart ? 'smart' : 'equal';
    if (settings.colSizing !== nextColSizing) {
      settings.colSizing = nextColSizing;
    } else {
      this.updateViewportLayout(true);
    }
    this.refreshSelection(false);
  }

  reload() {
    this._colWidthKey = '';
    this.table.innerHTML = '';
    const colgroup = document.createElement('colgroup');
    this._rowHeaderColEl = document.createElement('col');
    this._rowHeaderColEl.className = 'col-row-header';
    colgroup.appendChild(this._rowHeaderColEl);
    this._colEls = [];
    for (let x = 0; x < this.viewCols; x++) {
      const colEl = document.createElement('col');
      colgroup.appendChild(colEl);
      this._colEls.push(colEl);
    }
    this.table.appendChild(colgroup);

    for (let y = 0; y < this.viewRows + 1; y++) {
      const tr = document.createElement('tr');
      this.table.appendChild(tr);
      for (let x = 0; x < this.viewCols + 1; x++) {
        const cell = document.createElement('td');
        cell.colOffset = x - 1;
        cell.rowOffset = y - 1;

        if (x === 0 || y === 0) cell.classList.add('cell-header');
        if (y === 0) cell.classList.add('col-header');
        if (x === 0) cell.classList.add('row-header');
        if (x === 0 && y === 0) cell.title = 'Click to select all • Double-click to toggle Smart/Equal column widths';
        if (y > 0 && x > 0) cell.appendChild(document.createElement('div'));
        tr.appendChild(cell);
      }
    }

    if (this.df.lock) {
      this._baseX = Math.min(this._baseX, this.maxBaseX);
      this._baseY = Math.min(this._baseY, this.maxBaseY);
    }
    this.applyColumnWidths();
    this.refresh();
    this.refreshSelection(false);
  }

  refresh() {
    cancelAnimationFrame(this._refreshRafId);
    this._refreshRafId = requestAnimationFrame(() => {
      this._refreshRafId = null;
      this.applyColumnWidths();
      if (this.df.isIndexed && this.height > 0) {
        this.df.prefetchRows(this.baseY, this.baseY + this.height - 1);
      }
      const effDialect = getCsvHandle()?.getEffectiveDialect?.();
      const activeSep = effDialect?.delimiter || ',';
      const activeQuoteChar = effDialect?.quoteChar ?? '"';
      const activeEscapeMode = effDialect?.escapeMode || 'rfc';
      const firstGapRow = this.viewOnly ? this.getFirstPreviewGapRow() : -1;
      for (let x = 0; x < this.width; x++) this.renderColHeader(x);
      for (let y = 0; y < this.height; y++) {
        const actualY = this.getRowIndex(this.baseY + y);
        const isGap = this.isPreviewGapRow(actualY);
        const rowEl = this.rows[y + 1];
        rowEl?.classList.toggle('is-header-row', this.hasHeader && actualY === 0);
        rowEl?.classList.toggle('is-gap-row', isGap);
        this.renderRowHeader(y, actualY, isGap, firstGapRow);
        for (let x = 0; x < this.width; x++) {
          this.renderCell(rowEl.cells[x + 1], this.baseX + x, actualY, activeSep, isGap, activeEscapeMode, activeQuoteChar);
        }
      }
      const activeCell = this.getActiveCellElement();
      if (this.isEditing && activeCell) {
        this._attachActiveEditor(activeCell);
        this._syncEditorSize(activeCell);
      } else if (!this.isEditing) {
        this._syncDormantEditor();
      }
      this.syncToolbarColumns();
      this.refreshScrollbars();
      updateFooter(this);
    });
  }

  /** Keep the open find toolbar and filter drawer column pickers within the current sheet width. */
  syncToolbarColumns() {
    if (this.finder.isOpen) this.finder.syncColBounds(false);
    dom.filterPane?.syncColumnOptions?.();
  }

  getColumnOptions({ minCols = 0 } = {}) {
    const width = Math.max(minCols, this.df?.width || 0);
    const hasHeader = Boolean(this.hasHeader);
    const opts = [];
    for (let c = 0; c < width; c++) {
      const header = hasHeader && this.df ? displayCellValue(this.df.get(c, 0)).trim() : '';
      opts.push({
        value: String(c),
        label: header ? `${c + 1}: ${header}` : `Col ${c + 1}`,
      });
    }
    return opts;
  }

  refreshScrollbars() {
    this._input.refreshScrollbars();
  }
  updateFooter() { updateFooter(this); }

  renderCell(
    cellEl,
    x,
    y,
    activeSep = getCsvHandle()?.getEffectiveDialect?.()?.delimiter || ',',
    isGap = false,
    activeEscapeMode = getCsvHandle()?.getEffectiveDialect?.()?.escapeMode || 'rfc',
    activeQuoteChar = getCsvHandle()?.getEffectiveDialect?.()?.quoteChar ?? '"'
  ) {
    const contentDiv = cellEl?.firstChild;
    if (!contentDiv) return;
    if (isGap) {
      const isDataCol = x >= 0 && x < this.df.width;
      contentDiv.className = isDataCol ? 'preview-gap' : '';
      contentDiv.textContent = isDataCol ? PREVIEW_GAP_CELL : '';
      return;
    }
    if (this.df.isIndexed && y >= 0 && y < this.df.height && !this.df.isRowLoaded(y)) {
      contentDiv.className = 'cell-loading';
      contentDiv.textContent = '…';
      return;
    }
    const value = (y >= 0 && y < this.df.height) ? this.df.get(x, y) : '';
    if (!value || value === QUOTED_EMPTY_CELL) {
      contentDiv.className = (value === QUOTED_EMPTY_CELL && isPreserveQuotedEmpty()) ? 'empty-string' : '';
      contentDiv.textContent = '';
      return;
    }

    contentDiv.className = classifyCell(value, {
      activeSep,
      quoteChar: activeQuoteChar,
      escapeMode: activeEscapeMode,
      highlightNonCompliant: Boolean(settings.highlightNonCompliant),
    });
    if (!value.includes('&') && !value.includes('<') && !value.includes('\n')) {
      contentDiv.textContent = value;
    } else {
      contentDiv.innerHTML = formatCellHtml(value);
    }
  }

  renderColHeader(viewX) {
    const cell = this.rows[0]?.cells[viewX + 1];
    if (!cell) return;
    const colIndex = this.baseX + viewX;
    if (this.df.lock && colIndex >= this.df.width) {
      cell.textContent = '';
      cell.classList.remove('col-spotlight', 'col-filtered');
      return;
    }
    const showPinnedNames = this.hasHeader && (this.baseY > 0 || this.filterRows !== null);
    const headerText = showPinnedNames ? displayCellValue(this.df.get(colIndex, 0)) : '';
    cell.textContent = headerText.length > 0 ? headerText : colIndex + 1;
    cell.classList.toggle('col-spotlight', this.expandedCol != null && colIndex === this.expandedCol);
    cell.classList.toggle('col-filtered', Boolean(this.filteredCols?.has(colIndex)));
  }

  renderRowHeader(viewY, actualY, isGap = false, firstGapRow = this.viewOnly ? this.getFirstPreviewGapRow() : -1) {
    const cell = this.rows[viewY + 1]?.cells[0];
    if (!cell) return;
    if (actualY === undefined) {
      cell.textContent = String(this.baseY + viewY + 1);
      return;
    }
    if (actualY < 0) {
      cell.textContent = '';
      return;
    }
    if (this.viewOnly) {
      if (isGap) {
        cell.textContent = '';
      } else if (firstGapRow >= 0 && actualY > firstGapRow) {
        cell.textContent = '#';
      } else {
        cell.textContent = String(actualY + 1);
      }
      return;
    }
    cell.textContent = String(actualY + 1);
  }

  // --- Events & Filtering ---

  bindEvents() {
    this.inputField.addEventListener('compositionstart', () => {
      this._activateDormantEdit();
    });
    this.inputField.addEventListener('beforeinput', (event) => {
      if (this.isEditing) return;
      const type = event.inputType || '';
      if (this.df.lock || type === 'insertLineBreak' || type === 'insertParagraph') {
        if (event.cancelable) event.preventDefault();
        return;
      }
      if (type === 'insertText' || type === 'insertCompositionText' || type === 'insertReplacementText') {
        this._activateDormantEdit();
      }
    });
    this.inputField.addEventListener('input', () => {
      if (this.isEditing) {
        this._syncEditorSize();
      } else if (
        !this.df.lock &&
        this.inputField.value &&
        this.inputField.value !== '\n' &&
        this.inputField.value !== '\r\n'
      ) {
        this._activateDormantEdit();
      } else {
        this.inputField.value = '';
      }
    });
    this.inputField.addEventListener('focusout', () => this.commitEdit());
    this.inputField.addEventListener('keydown', (event) => {
      if (isImeComposing(event)) return;
      if (!this.isEditing) return;

      const key = event.key.toUpperCase();
      if (key === 'ENTER' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        const draftValue = this.inputField.value;
        const selectionStart = this.inputField.selectionStart ?? draftValue.length;
        const selectionEnd = this.inputField.selectionEnd ?? draftValue.length;
        this.cancelEditOnBlur = true;
        this.commitEdit();
        dom.cellDialog?.open({ draftValue, selectionStart, selectionEnd });
        return;
      }
      if (key === 'ENTER' && event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        insertAtCursor(this.inputField, '\n');
        this._syncEditorSize();
        return;
      }
      if (key === 'ENTER' && event.shiftKey) {
        event.stopPropagation();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ';') {
        event.preventDefault();
        event.stopPropagation();
        this.insertDate();
        this._syncEditorSize();
        return;
      }
      if (key === 'ESCAPE') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelEditOnBlur = true;
        this.commitEdit();
        this._syncDormantEditor();
        return;
      }
      if (key === 'ARROWUP' || key === 'ARROWDOWN') {
        const val = this.inputField.value;
        const selStart = this.inputField.selectionStart ?? 0;
        const selEnd = this.inputField.selectionEnd ?? 0;
        const hasModifierOrSelection =
          event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || selStart !== selEnd;
        const atBoundary = !hasModifierOrSelection && (
          key === 'ARROWUP'
            ? (selStart === 0 || val.lastIndexOf('\n', selStart - 1) === -1)
            : val.indexOf('\n', selEnd) === -1
        );
        if (!atBoundary) {
          event.stopPropagation();
          return;
        }
      }
      if (key === 'ENTER' || key === 'TAB' || key === 'ARROWUP' || key === 'ARROWDOWN') {
        event.stopPropagation();
        event.preventDefault();
        this.commitEdit();
        if (key === 'TAB') this.moveCursor(this._x + (event.shiftKey ? -1 : 1), this._y, { extend: false });
        else if (key === 'ARROWUP') this.moveCursor(this._x, this._y - 1, { extend: false });
        else this.moveCursor(this._x, this._y + 1, { extend: false });
        this.refresh();
      }
    });
  }

  _isCellPopulated(col, viewRow) {
    if (col < 0 || col >= this.df.width || viewRow < 0 || viewRow >= this.rowCount) return false;
    const actualY = this.getRowIndex(viewRow);
    if (actualY < 0 || actualY >= this.df.height) return false;
    const val = this.df.get(col, actualY);
    return val !== '' && val !== QUOTED_EMPTY_CELL;
  }

  findDataBoundary(startX, startY, dx, dy) {
    const isHoriz = dx !== 0;
    const step = isHoriz ? dx : dy;
    const pos = isHoriz ? startX : startY;
    const maxData = Math.max(0, (isHoriz ? this.df.width : this.rowCount) - 1);
    const limit = step < 0 ? 0 : Math.max(pos, maxData);
    if (pos === limit) return { x: startX, y: startY };
    if (this.df.isIndexed && !isHoriz) {
      return { x: startX, y: step < 0 ? 0 : maxData };
    }

    const populated = (p) => (isHoriz ? this._isCellPopulated(p, startY) : this._isCellPopulated(startX, p));
    const curPop = populated(pos);
    const nextPop = populated(pos + step);
    let target;

    if (curPop && nextPop) {
      target = pos + step;
      while (target !== limit && populated(target + step)) target += step;
    } else {
      target = step < 0 ? Math.min(pos - 1, maxData) : pos + 1;
      while (target !== limit && !populated(target)) {
        if (step > 0 && target > maxData) { target = limit; break; }
        target += step;
      }
      if (step < 0 && target < 0) target = 0;
    }
    return isHoriz ? { x: target, y: startY } : { x: startX, y: target };
  }

  handleKeyDown(event, key, ctrlDown, shift, alt) {
    const pageRows = this.height || settings.rows;
    const pageCols = this.width || settings.cols;
    const maxX = Math.max(0, this.df.width - 1);
    const maxY = Math.max(0, this.rowCount - 1);
    const head = shift ? this.getSelectionHead() : { x: this._x, y: this._y };

    if (key === 'PAGEUP' || key === 'PAGEDOWN') {
      event.preventDefault();
      if (alt) {
        const nextX = key === 'PAGEUP'
          ? Math.max(0, head.x - pageCols)
          : Math.min(Math.max(head.x, maxX), head.x + pageCols);
        this.moveCursor(nextX, head.y, { extend: shift });
      } else {
        const nextY = key === 'PAGEUP'
          ? Math.max(0, head.y - pageRows)
          : Math.min(Math.max(head.y, maxY), head.y + pageRows);
        this.moveCursor(head.x, nextY, { extend: shift });
      }
      return true;
    }
    if (key === 'HOME') {
      event.preventDefault();
      this.moveCursor(0, ctrlDown ? 0 : head.y, { extend: shift });
      return true;
    }
    if (key === 'END') {
      event.preventDefault();
      const targetX = ctrlDown ? maxX : Math.max(head.x, maxX);
      const targetY = ctrlDown ? maxY : head.y;
      this.moveCursor(targetX, targetY, { extend: shift });
      return true;
    }
    if (key === 'F2' || key === 'ENTER') {
      event.preventDefault();
      if (!this.df.lock) this.startEdit();
      return true;
    }
    if (key === 'TAB') {
      event.preventDefault();
      this.moveCursor(this._x + (shift ? -1 : 1), this._y, { extend: false });
      return true;
    }
    if (key === 'ARROWUP' || key === 'ARROWDOWN' || key === 'ARROWLEFT' || key === 'ARROWRIGHT') {
      event.preventDefault();
      const dx = key === 'ARROWLEFT' ? -1 : (key === 'ARROWRIGHT' ? 1 : 0);
      const dy = key === 'ARROWUP' ? -1 : (key === 'ARROWDOWN' ? 1 : 0);
      if (ctrlDown) {
        const boundary = this.findDataBoundary(head.x, head.y, dx, dy);
        this.moveCursor(boundary.x, boundary.y, { extend: shift });
      } else {
        this.moveCursor(head.x + dx, head.y + dy, { extend: shift });
      }
      return true;
    }
    const isAltGraph = Boolean(event.getModifierState?.('AltGraph'));
    const isMacOptionChar = env.isMac && alt && !event.ctrlKey && !event.metaKey;
    const isPrintableOrDead =
      event.key === 'Dead' ||
      event.key === 'Process' ||
      (event.key.length === 1 && ((!ctrlDown && !alt) || isAltGraph || isMacOptionChar) && !event.metaKey);
    if (isPrintableOrDead) {
      if (!this.df.lock) {
        this.startEdit('');
      }
      return true;
    }
    return false;
  }

  getRowIndex(viewY) {
    if (!this.filterRows) return (this.df.lock && viewY >= this.df.height) ? -1 : viewY;
    return (viewY >= 0 && viewY < this.filterRows.length) ? this.filterRows[viewY] : -1;
  }

  getViewRowIndex(actualY) {
    if (!this.filterRows) return actualY;
    return this.filterRows.indexOf(actualY);
  }

  // --- Read-only state: single owner of df.lock ---

  get isIndexedReadOnly() {
    return Boolean(this.df?.isIndexed);
  }

  get lockReason() {
    if (this.viewOnly) return 'view-only';
    if (this.isLoading) return 'loading';
    if (this.isSaving) return 'saving';
    if (this.isIndexedReadOnly) return 'indexed-readonly';
    if (this.filterRows !== null) return 'filter';
    if (this.readOnly) return 'read-only';
    return null;
  }

  get lockInfo() {
    const reason = this.lockReason;
    return reason ? LOCK_META[reason] : null;
  }

  syncLock({ silent = false } = {}) {
    const wasLocked = Boolean(this.df.lock);
    const isLocked = this.lockReason !== null;
    this.df.lock = isLocked;
    if (isLocked && !this.isEditing && this.inputField.parentNode) {
      this.inputField.remove();
    }
    if (silent) return;
    if (isLocked && !wasLocked) {
      this._baseX = Math.min(this._baseX, this.maxBaseX);
      this._baseY = Math.min(this._baseY, this.maxBaseY);
      this.clampSelection();
    } else if (wasLocked !== isLocked) {
      this.refresh();
    }
  }

  warnIfLocked(title) {
    const info = this.lockInfo;
    if (info) Notification.warning(info.message, title);
    return info !== null;
  }

  unlock() {
    if (this.lockReason === 'read-only') {
      this.readOnly = false;
      this.syncLock();
      this.updateFooter();
      return true;
    }
    if (this.lockReason === 'indexed-readonly') {
      getCsvHandle()?.requestEditModeFromIndexed?.();
      return false;
    }
    if (this.lockReason === 'filter') {
      dom.filterPane?.open();
      Notification.quick('Filter is active — pause or clear filters to edit', 2500);
      return false;
    }
    this.warnIfLocked('Locked');
    return false;
  }

  setFilteredRows(rowIndices, activeCols = [], { preserveFocus = false } = {}) {
    if (!rowIndices) return this.clearFilter({ preserveFocus });
    const anchorActualY = preserveFocus ? this.getRowIndex(this.y) : -1;
    const anchorX = this.x;

    this.filterRows = rowIndices;
    this.filteredCols = new Set(activeCols);
    this.syncLock({ silent: true });

    if (preserveFocus && anchorActualY >= 0 && rowIndices.length > 0) {
      let nextViewY = rowIndices.indexOf(anchorActualY);
      if (nextViewY === -1) {
        nextViewY = rowIndices.findIndex(y => y > anchorActualY);
        if (nextViewY === -1) nextViewY = rowIndices.length - 1;
      }
      this._x = clamp(anchorX, 0, this.maxCol);
      this._y = clamp(nextViewY, 0, this.maxRow);
      this.rangeEnd = undefined;
      this._baseX = Math.min(this._baseX, this.maxBaseX);
      this._baseY = clamp(this._baseY, 0, this.maxBaseY);
      this.scrollToSelection({ x: this._x, y: this._y });
    } else {
      this._baseX = Math.min(this._baseX, this.maxBaseX);
      this._baseY = 0;
      this._y = 0;
      this._x = clamp(this._x, 0, this.maxCol);
      this.rangeEnd = undefined;
    }

    this.refresh();
    this.refreshSelection(true);
    if (this.finder.isOpen && this.finder.query) this.finder.find(true);
  }

  clearFilter({ preserveFocus = false } = {}) {
    if (this.filterRows === null && (!this.filteredCols || this.filteredCols.size === 0)) return;
    const anchorActualY = preserveFocus ? this.getRowIndex(this.y) : -1;
    const anchorX = this.x;

    this.filterRows = null;
    this.filteredCols = new Set();
    this.syncLock({ silent: true });

    if (preserveFocus && anchorActualY >= 0) {
      const targetY = clamp(anchorActualY, 0, Math.max(0, this.df.height - 1));
      const targetX = clamp(anchorX, 0, Math.max(0, this.df.width - 1));
      this._x = targetX;
      this._y = targetY;
      this.rangeEnd = undefined;
      this.scrollToSelection({ x: targetX, y: targetY });
      this.refresh();
      this.refreshSelection(true);
    } else {
      this.refresh();
      this.refreshSelection(false);
    }
    if (this.finder.isOpen && this.finder.query) this.finder.find(true);
  }

  _applyFilteredRowMutation(rowIndices, mutateFn) {
    const reason = this.lockReason;
    if (!rowIndices?.length || (reason !== null && reason !== 'filter')) return 0;
    const prevRows = this.filterRows;
    const prevCols = this.filteredCols;
    this.filterRows = null;
    this.filteredCols = new Set();
    this.syncLock({ silent: true });
    const changed = mutateFn();
    if (changed === 0) {
      this.filterRows = prevRows;
      this.filteredCols = prevCols;
      this.syncLock({ silent: true });
      return 0;
    }
    this.clampSelection(true);
    this.syncToolbarColumns();
    dom.macroPane?.syncWithSheet?.();
    if (this.finder.isOpen && this.finder.query) this.finder.find(true);
    return changed;
  }

  deleteFilteredRows(rowIndices) {
    return this._applyFilteredRowMutation(rowIndices, () => this.df.deleteRowIndices(rowIndices));
  }

  keepFilteredRows(rowIndices) {
    return this._applyFilteredRowMutation(rowIndices, () => this.df.keepRowIndices(rowIndices, this.hasHeader));
  }

  openFilter(colIndex) { dom.filterPane?.open(colIndex); }

  // --- Selection & Viewport ---

  getOrderedRange() {
    const end = this.rangeEnd || this;
    return orderRange({ xmin: this.x, xmax: end.x, ymin: this.y, ymax: end.y });
  }

  getSelectedMatrix() {
    const range = this.getOrderedRange();
    if (!this.filterRows) return this.df.slice(range);
    const rows = [];
    for (let y = range.ymin; y <= range.ymax; y++) {
      const actualY = this.getRowIndex(y);
      if (actualY < 0) continue;
      const row = [];
      for (let x = range.xmin; x <= range.xmax; x++) row.push(this.df.get(x, actualY));
      rows.push(row);
    }
    return rows;
  }

  getSelectionHead() {
    return this.rangeEnd ? { x: this.rangeEnd.x, y: this.rangeEnd.y } : { x: this._x, y: this._y };
  }

  moveCursor(nextX, nextY, { extend = false, scroll = true } = {}) {
    if (this.isEditing) this.commitEdit();
    const cx = clamp(nextX, 0, this.maxCol);
    const cy = clamp(nextY, 0, this.maxRow);
    if (extend) {
      this.rangeEnd = (cx === this._x && cy === this._y) ? undefined : { x: cx, y: cy };
    } else {
      this._x = cx;
      this._y = cy;
      this.rangeEnd = undefined;
    }
    this.refreshSelection(scroll);
  }

  selectRange(x, y, endX, endY, scrollIntoView = false) {
    this.x = x;
    this.y = y;
    const clampedEndX = endX !== undefined ? clamp(endX, 0, this.maxCol) : undefined;
    const clampedEndY = endY !== undefined ? clamp(endY, 0, this.maxRow) : undefined;
    this.rangeEnd = (clampedEndX !== undefined && clampedEndY !== undefined && (clampedEndX !== this.x || clampedEndY !== this.y))
      ? { x: clampedEndX, y: clampedEndY }
      : undefined;
    this.refreshSelection(scrollIntoView);
  }

  focusCell(x, y) { this.selectRange(x, y, undefined, undefined, true); }
  selectAll() { this.selectRange(0, 0, this.df.width - 1, Math.max(0, this.rowCount - 1), false); }
  selectCol(startCol, endCol = startCol) { this.selectRange(startCol, 0, endCol, Math.max(0, this.rowCount - 1), false); }
  selectRow(startRow, endRow = startRow) { this.selectRange(0, startRow, Math.max(0, this.df.width - 1), endRow, false); }

  isCellInView(x, y) {
    return x >= this.baseX && y >= this.baseY && x < this.baseX + this.width && y < this.baseY + this.height;
  }

  getActiveCellElement() {
    if (this.isCellInView(this.x, this.y)) {
      return this.rows[this.y - this.baseY + 1]?.cells[this.x - this.baseX + 1];
    }
    if (this.rangeEnd) {
      const range = this.getOrderedRange();
      const vxEnd = this.baseX + this.width, vyEnd = this.baseY + this.height;
      const rx = (this.baseX < range.xmin && vxEnd > range.xmin) ? range.xmin : (this.baseX > range.xmin && this.baseX <= range.xmax ? this.baseX : undefined);
      const ry = (this.baseY < range.ymin && vyEnd > range.ymin) ? range.ymin : (this.baseY > range.ymin && this.baseY <= range.ymax ? this.baseY : undefined);
      if (rx !== undefined && ry !== undefined) {
        return this.rows[ry - this.baseY + 1]?.cells[rx - this.baseX + 1];
      }
    }
    return undefined;
  }

  scrollToSelection(target = this.getSelectionHead()) {
    if (target.x < this.baseX) this.baseX = target.x;
    else if (target.x >= this.baseX + this.width) this.baseX = target.x - this.width + 1;

    if (target.y < this.baseY) this.baseY = target.y;
    else if (target.y >= this.baseY + this.height) this.baseY = target.y - this.height + 1;
  }

  clearSelectionHighlight() {
    if (this._selectedCells.length > 0) {
      for (const cell of this._selectedCells) cell.classList.remove('selected');
      this._selectedCells.length = 0;
    } else {
      for (const cell of this.querySelectorAll('.selected')) cell.classList.remove('selected');
    }
  }

  refreshSelection(scrollIntoView = true) {
    if (scrollIntoView) this.scrollToSelection();
    cancelAnimationFrame(this._selectionRafId);
    this._selectionRafId = requestAnimationFrame(() => {
      this._selectionRafId = null;
      this.clearSelectionHighlight();
      if (scrollIntoView) this.scrollToSelection();
      this.refreshScrollbars();

      const range = this.getOrderedRange();
      const xStart = Math.max(0, range.xmin - this.baseX);
      const xEnd = Math.min(this.width - 1, range.xmax - this.baseX);
      const yStart = Math.max(0, range.ymin - this.baseY);
      const yEnd = Math.min(this.height - 1, range.ymax - this.baseY);

      for (let x = xStart; x <= xEnd; x++) {
        const colHeader = this.rows[0]?.cells[x + 1];
        if (colHeader) {
          colHeader.classList.add('selected');
          this._selectedCells.push(colHeader);
        }
        for (let y = yStart; y <= yEnd; y++) {
          const cell = this.rows[y + 1]?.cells[x + 1];
          if (cell) {
            cell.classList.add('selected');
            this._selectedCells.push(cell);
          }
        }
      }
      for (let y = yStart; y <= yEnd; y++) {
        const rowHeader = this.rows[y + 1]?.cells[0];
        if (rowHeader) {
          rowHeader.classList.add('selected');
          this._selectedCells.push(rowHeader);
        }
      }
      updateFooter(this);
      dom.filterPane?.syncFocusedRow?.();
      this._syncDormantEditor();
    });
  }

  _setManualGrid(nextRows, nextCols) {
    this._syncingGridSettings = true;
    try {
      settings.rows = nextRows;
      settings.cols = nextCols;
      if (settings.gridMode !== 'manual') settings.gridMode = 'manual';
    } finally {
      this._syncingGridSettings = false;
    }
    this.updateViewportLayout(true);
  }

  // --- Inline Cell Editing, Clipboard & Mutations ---

  _canClaimDormantFocus() {
    if (env.isMobile || this.isEditing || this.df.lock || !this.isConnected) return false;
    if (ModalCoordinator.active || dom.contextMenu?.isOpen) return false;
    const activeEl = document.activeElement;
    if (!activeEl || activeEl === document.body || activeEl === document.documentElement) {
      const sel = globalThis.getSelection?.();
      if (sel && sel.toString().length > 0 && sel.anchorNode && !this.contains(sel.anchorNode)) {
        return false;
      }
      return true;
    }
    return this.contains(activeEl);
  }

  _attachActiveEditor(cell) {
    const prevParent = this.inputField.parentNode;
    if (prevParent && prevParent !== cell) prevParent.classList?.remove('editing');
    if (prevParent !== cell) cell.appendChild(this.inputField);
    cell.classList.add('editing');
  }

  _syncDormantEditor() {
    if (!this._canClaimDormantFocus()) return;
    const cell = this.isCellInView(this.x, this.y)
      ? this.rows[this.y - this.baseY + 1]?.cells[this.x - this.baseX + 1]
      : null;
    if (!cell) return;
    if (this.inputField.value !== '') this.inputField.value = '';
    if (this.inputField.parentNode !== cell) cell.appendChild(this.inputField);
    if (document.activeElement !== this.inputField) {
      this.inputField.focus({ preventScroll: true });
    }
  }

  _activateDormantEdit() {
    if (this.isEditing || this.df.lock) return false;
    if (!this.isCellInView(this.x, this.y)) this.scrollToSelection({ x: this.x, y: this.y });
    const cell = this.getActiveCellElement();
    if (!cell) return false;
    this.isEditing = true;
    this.cancelEditOnBlur = false;
    this._attachActiveEditor(cell);
    this._syncEditorSize(cell);
    return true;
  }

  _syncEditorSize(cellEl = this.inputField.parentNode) {
    if (!this.isEditing || !cellEl || cellEl.tagName !== 'TD') return;
    const fontSize = settings.font || 13;
    const lineHeight = Math.round(fontSize * 1.35);
    const cellH = cellEl.clientHeight || 24;
    const padY = Math.max(2, Math.floor((cellH - lineHeight - 2) / 2));

    this.inputField.style.lineHeight = `${lineHeight}px`;
    this.inputField.style.padding = `${padY}px 6px`;
    this.inputField.style.height = `${cellH}px`;

    const neededH = this.inputField.scrollHeight + 2;
    const sheetRect = this.getBoundingClientRect();
    const cellRect = cellEl.getBoundingClientRect();
    const availDown = Math.max(cellH, Math.floor(sheetRect.bottom - cellRect.top - 4));
    const availUp = Math.max(cellH, Math.floor(cellRect.bottom - sheetRect.top - 26));
    const expandUp = neededH > cellH + 2 && availDown < 72 && availUp > availDown;
    const maxH = Math.max(cellH, Math.min(200, expandUp ? availUp : availDown));

    this.inputField.classList.toggle('expand-up', expandUp);
    if (neededH > cellH + 2) {
      this.inputField.style.height = `${Math.min(neededH, maxH)}px`;
      this.inputField.style.overflowY = neededH > maxH ? 'auto' : 'hidden';
    } else {
      this.inputField.style.height = '100%';
      this.inputField.style.overflowY = 'hidden';
    }
  }

  startEdit(initialText) {
    if (this.df.lock) return;
    if (!this.isCellInView(this.x, this.y)) this.scrollToSelection({ x: this.x, y: this.y });
    const cell = this.getActiveCellElement();
    if (!cell) return;
    const actualY = this.getRowIndex(this.y);
    this.isEditing = true;
    this.cancelEditOnBlur = false;
    const currentVal = actualY >= 0 ? displayCellValue(this.df.get(this.x, actualY)) : '';
    this.inputField.value = initialText !== undefined ? initialText : currentVal;
    this._attachActiveEditor(cell);
    this._syncEditorSize(cell);
    this.inputField.focus({ preventScroll: true });
    const end = this.inputField.value.length;
    this.inputField.setSelectionRange(end, end);
  }

  commitEdit() {
    if (!this.isEditing) return;
    this.isEditing = false;
    const value = this.inputField.value;
    const cancelled = this.cancelEditOnBlur;
    this.cancelEditOnBlur = false;
    this._resetEditorElement();
    if (!cancelled) {
      this.editSelection(value);
      const activeCell = this.getActiveCellElement();
      if (!this.rangeEnd && activeCell) {
        this.renderCell(activeCell, this.x, this.getRowIndex(this.y));
      } else {
        this.refresh();
      }
      this.syncToolbarColumns();
      updateFooter(this);
    }
    if (this._pendingViewportUpdate) {
      this._pendingViewportUpdate = false;
      this.updateViewportLayout();
    }
  }

  getCopyMatrix({ forStructuredFormat = false } = {}) {
    const range = this.getOrderedRange();
    const firstActualY = this.getRowIndex(range.ymin);
    let matrix = this.getSelectedMatrix();
    const wantHeader = this.hasHeader && (Boolean(settings.copyIncludeHeaders) || forStructuredFormat);
    if (wantHeader && firstActualY > 0 && this.df.height > 0) {
      const headerRow = this.df.slice({ xmin: range.xmin, xmax: range.xmax, ymin: 0, ymax: 0 })[0];
      if (headerRow) matrix = [headerRow, ...matrix];
    }
    const hasHeader = this.hasHeader && (firstActualY === 0 || (wantHeader && matrix.length > 0));
    return { matrix, hasHeader };
  }

  getDistinctSelectionValues(options = {}) {
    return this.df.getDistinctValues(this.getOrderedRange(), {
      rowIndices: this.filterRows,
      numberSort: settings.sortNumbers,
      ...options,
    });
  }

  _ensureIndexedSelectionCached(title = 'Copy') {
    if (!this.df?.isIndexed) return true;
    const range = this.getOrderedRange();
    if (this.df.hasCachedRange(range.ymin, range.ymax)) return true;
    Notification.warning(
      'Selection spans uncached rows in Large File Read-Only mode. Copy visible rows or click the lock icon to load in Edit mode.',
      title
    );
    return false;
  }

  copySelectionData() {
    if (!this._ensureIndexedSelectionCached('Copy')) return { text: '', html: '' };
    const { matrix, hasHeader } = this.getCopyMatrix();
    const serializer = new CsvSerializer({ delimiter: '\t', preserveQuotedEmpty: isPreserveQuotedEmpty() });
    const text = serializer.serialize(matrix);
    const cellCount = matrix.length * (matrix[0]?.length || 0);
    const html = (Boolean(settings.copyPasteHtml) && cellCount > 1)
      ? serializer.serializeHtml(matrix, { hasHeader })
      : '';
    return { text, html };
  }

  async copyFormatted(format, message) {
    if (!this._ensureIndexedSelectionCached('Copy')) return false;
    const forStructuredFormat = format === 'json' || format === 'md';
    const { matrix, hasHeader } = this.getCopyMatrix({ forStructuredFormat });
    const baseCsvDialect = format === 'csv'
      ? (getCsvHandle()?.getEditableDialect?.() ?? getCsvHandle()?.constructor.getDefaultDialect?.())
      : undefined;
    const text = CsvSerializer.format(format, matrix, {
      pretty: true,
      hasHeader,
      preserveQuotedEmpty: isPreserveQuotedEmpty(),
      csvDialect: baseCsvDialect ? { ...baseCsvDialect, allowNewlinesOnSave: true } : undefined,
    });
    return copyWithFeedback(text, message, { html: format === 'html' ? text : '' });
  }

  async copyDistinct() {
    if (this.isIndexedReadOnly) {
      this.warnIfLocked('Copy Distinct');
      return false;
    }
    const result = this.getDistinctSelectionValues();
    if (result.exceeded === 'cells') {
      Notification.warning(
        `Selection has ${formatThousands(result.scannedCells)} cells (max ${formatThousands(result.limit)} for Copy Distinct Values).`,
        'Selection Too Large'
      );
      return false;
    }
    if (result.exceeded === 'distinct') {
      Notification.warning(
        `Selection exceeds the maximum of ${formatThousands(result.limit)} distinct values.`,
        'Too Many Distinct Values'
      );
      return false;
    }
    const count = result.values.length;
    return copyWithFeedback(
      result.values.join('\n'),
      `Copied ${formatThousands(count)} distinct value${count === 1 ? '' : 's'} to clipboard`
    );
  }

  cutSelectionData() {
    if (this.df.lock) return { text: '', html: '' };
    const data = this.copySelectionData();
    this.deleteSelection();
    return data;
  }

  pasteClipboard(rawText, rawHtml) {
    if (this.df.lock) return;
    if (settings.copyPasteHtml && rawHtml) {
      const htmlMatrix = CsvParser.parseHtmlTable(rawHtml, {
        preserveQuotedEmpty: isPreserveQuotedEmpty(),
      });
      if (htmlMatrix?.length > 0) {
        this.paste(htmlMatrix);
        return;
      }
    }
    if (rawText) this.pasteText(rawText);
  }

  pasteText(rawText) {
    if (!rawText || this.df.lock) return;
    const delimiter = rawText.includes('\t') ? '\t' : SeparatorDetector.detect(rawText);
    const matrix = new CsvParser({
      delimiter,
      trimUnquotedWhitespace: Boolean(settings.trimUnquoted),
      preserveQuotedEmpty: isPreserveQuotedEmpty(),
    }).parse(rawText);
    if (matrix.length > 0) this.paste(matrix);
  }

  insertDate() {
    if (this.warnIfLocked('Insert Date')) return;
    const todayStr = getTodayIsoDate();
    if (this.isEditing) {
      const start = this.inputField.selectionStart || 0;
      const end = this.inputField.selectionEnd || 0;
      this.inputField.value = this.inputField.value.slice(0, start) + todayStr + this.inputField.value.slice(end);
      this.inputField.selectionStart = this.inputField.selectionEnd = start + todayStr.length;
    } else {
      this.editSelection(todayStr);
      this.refresh();
    }
  }

  editSelection(value) {
    const prevVer = this.df.historyVersion;
    this.df.editRange(this.getOrderedRange(), value);
    this.df.setLastRepeat(() => { this.editSelection(value); this.refresh(); }, prevVer);
  }
  deleteSelection() {
    if (this.warnIfLocked('Delete')) return;
    this.editSelection('');
    this.refresh();
  }
  setEmptyString() {
    if (this.warnIfLocked('Empty String')) return;
    this.editSelection(QUOTED_EMPTY_CELL);
    this.refresh();
  }

  _offsetSelection(dx, dy) {
    if (!dx && !dy) return;
    const end = this.rangeEnd ? { x: this.rangeEnd.x + dx, y: this.rangeEnd.y + dy } : undefined;
    this._x = Math.max(0, this._x + dx);
    this._y = Math.max(0, this._y + dy);
    this.rangeEnd = end;
  }

  _applyAxisEdit(lockTitle, repeatFn, mutateFn, scrollToCursor = true) {
    if (this.warnIfLocked(lockTitle)) return;
    const r = this.getOrderedRange();
    const prevVer = this.df.historyVersion;
    const afterCommit = mutateFn(r);
    if (afterCommit === false) return;
    if (afterCommit && this.df.historyVersion > prevVer) {
      afterCommit();
      this.df.setLastRepeat(repeatFn, prevVer);
    }
    this.refresh();
    this.refreshSelection(scrollToCursor);
  }

  _duplicateAxis(isRow) {
    this._applyAxisEdit(isRow ? 'Duplicate Row' : 'Duplicate Col', () => this._duplicateAxis(isRow), (r) => {
      const start = isRow ? r.ymin : r.xmin;
      const limit = isRow ? this.df.height : this.df.width;
      const count = Math.min(isRow ? r.ymax : r.xmax, limit - 1) - start + 1;
      if (count <= 0) return false;
      isRow ? this.df.duplicateRows(start, count) : this.df.duplicateCols(start, count);
      return () => this._offsetSelection(isRow ? 0 : count, isRow ? count : 0);
    });
  }

  duplicateRows() { this._duplicateAxis(true); }
  duplicateCols() { this._duplicateAxis(false); }

  _deleteAxis(isRow) {
    this._applyAxisEdit(isRow ? 'Delete Row' : 'Delete Col', () => this._deleteAxis(isRow), (r) => {
      isRow ? this.df.deleteRows(r.ymin, r.ymax - r.ymin + 1) : this.df.deleteCols(r.xmin, r.xmax - r.xmin + 1);
      return () => {
        if (isRow) {
          this._y = Math.min(r.ymin, Math.max(0, this.df.height - 1));
          if (this.rangeEnd) this.rangeEnd = this.rangeEnd.x === this.x ? undefined : { x: this.rangeEnd.x, y: this._y };
        } else {
          this._x = Math.min(r.xmin, Math.max(0, this.df.width - 1));
          if (this.rangeEnd) this.rangeEnd = this.rangeEnd.y === this.y ? undefined : { x: this._x, y: this.rangeEnd.y };
        }
      };
    }, false);
  }

  deleteRows() { this._deleteAxis(true); }
  deleteCols() { this._deleteAxis(false); }

  mergeCols() {
    if (this.warnIfLocked('Merge Columns')) return false;
    const r = this.getOrderedRange();
    const colSpan = r.xmax - r.xmin + 1;
    const isFullColumns = r.ymin === 0 && r.ymax >= Math.max(0, this.rowCount - 1);
    const dataColSpan = r.xmin >= 0 && r.xmin < this.df.width
      ? Math.min(r.xmax, this.df.width - 1) - r.xmin + 1
      : 0;
    const message = 'Select at least two data columns in full (all rows) to merge them into one column.';
    if (colSpan < 2 || dataColSpan < 2 || !isFullColumns) {
      Notification.warning(message, 'Merge Columns');
      return false;
    }
    if (!this.df.mergeCols(r.xmin, colSpan)) {
      Notification.warning(message, 'Merge Columns');
      return false;
    }
    this._x = r.xmin;
    this._y = r.ymin;
    this.rangeEnd = r.ymax > r.ymin ? { x: r.xmin, y: r.ymax } : undefined;
    this.clampSelection(false);
    return true;
  }

  _afterHistoryStep() {
    const maxCol = Math.max(0, this.df.width - 1);
    const maxRow = Math.max(0, this.rowCount - 1);
    const needsClamp =
      this._x > maxCol ||
      this._y > maxRow ||
      (this.rangeEnd && (this.rangeEnd.x > maxCol || this.rangeEnd.y > maxRow));
    if (needsClamp) {
      this.clampSelection();
    } else {
      this.refresh();
    }
    this.syncToolbarColumns();
    SideDrawerPane.notify('syncWithSheet');
  }

  undo() {
    if (this.warnIfLocked('Undo')) return;
    if (!this.df.undo()) return;
    this._afterHistoryStep();
  }

  redo() {
    if (this.warnIfLocked('Redo')) return;
    if (!this.df.redo()) return;
    this._afterHistoryStep();
  }
  toggleHasHeader() { this.setHasHeader(!this.hasHeader); }

  displayAllCols() {
    const { min: minRows, max: maxRows } = Setting.getDef('rows');
    const { min: minCols, max: maxCols } = Setting.getDef('cols');
    const rawCols = this.df.width;
    const targetCols = clamp(rawCols + 1, minCols, maxCols);

    const isAlreadyFitted =
      settings.gridMode === 'manual' &&
      this.viewCols === targetCols &&
      this.baseX === 0 &&
      this.expandedCol === null;

    this.expandedCol = null;
    if (isAlreadyFitted) {
      settings.gridMode = 'auto';
      return;
    }

    this._baseX = 0;
    this._setManualGrid(clamp(this.viewRows, minRows, maxRows), targetCols);
    if (rawCols > maxCols) {
      Notification.quick(`Showing ${maxCols} of ${rawCols} columns (max)`, 1800);
    }
  }

  expand() {
    if (this.warnIfLocked('Expand')) return;
    if (this.rangeEnd) {
      this.df.fillSeries(this.getOrderedRange());
      this.refresh();
    }
  }

  shift(direction) {
    this._applyAxisEdit('Shift', () => this.shift(direction), (r) => {
      const moved = (direction === 'up' || direction === 'down')
        ? this.df.shiftRows(r.ymin, r.ymax - r.ymin + 1, direction)
        : ((direction === 'left' || direction === 'right') && this.df.shiftCols(r.xmin, r.xmax - r.xmin + 1, direction));
      if (!moved) return null;
      const dx = direction === 'right' ? 1 : (direction === 'left' ? -1 : 0);
      const dy = direction === 'down' ? 1 : (direction === 'up' ? -1 : 0);
      return () => this._offsetSelection(dx, dy);
    });
  }

  insert(direction) {
    this._applyAxisEdit('Insert', () => this.insert(direction), (r) => {
      if (direction === 'up' || direction === 'down') this.df.insertRow(direction === 'up' ? r.ymin : r.ymax + 1);
      else if (direction === 'left' || direction === 'right') this.df.insertCol(direction === 'left' ? r.xmin : r.xmax + 1);
      return () => this._offsetSelection(direction === 'left' ? 1 : 0, direction === 'up' ? 1 : 0);
    });
  }

  transposeSelection() {
    if (this.warnIfLocked('Transpose')) return;
    const r = this.getOrderedRange();
    const isWholeSheet = !this.rangeEnd || (r.xmin === 0 && r.ymin === 0 && r.xmax >= this.df.width - 1 && r.ymax >= this.df.height - 1);
    if (isWholeSheet) {
      const prevHasHeader = this.hasHeader;
      const nextHasHeader = detectHasHeader(Dataframe.transpose2D(this.df.data));
      this.df.runTransaction('Transpose', () => {
        this.df.transpose();
        if (prevHasHeader !== nextHasHeader) {
          this.df.record(
            () => { this.setHasHeader(nextHasHeader); },
            () => { this.setHasHeader(prevHasHeader); }
          );
        }
      });
      this.focusCell(
        Math.min(this.y, Math.max(0, this.df.width - 1)),
        Math.min(this.x, Math.max(0, this.df.height - 1))
      );
      this.refresh();
      return;
    }
    const range = this.getOrderedRange();
    this.df.transpose(range);
    this.selectRange(
      range.xmin,
      range.ymin,
      range.xmin + (range.ymax - range.ymin),
      range.ymin + (range.xmax - range.xmin),
      false
    );
    this.refresh();
  }

  round(integer = true) {
    if (this.warnIfLocked('Round')) return;
    const prevVer = this.df.historyVersion;
    this.df.roundRange(this.getOrderedRange(), integer);
    this.df.setLastRepeat(() => this.round(integer), prevVer);
    this.refresh();
  }

  paste(matrix) {
    if (this.df.lock) return;
    const range = this.getOrderedRange();
    const prevVer = this.df.historyVersion;
    this.df.pasteMatrix(range.xmin, range.ymin, matrix);
    this.df.setLastRepeat(() => this.paste(matrix), prevVer);
    this.refresh();
  }

  sort(colIndex = this.x, ascending = true) {
    if (this.warnIfLocked('Sort')) return;
    this.df.sort(colIndex, {
      ascending,
      hasHeader: this.hasHeader,
      numberSort: settings.sortNumbers,
    });
    this.refresh();
  }

  find(isAdvanced = false) {
    if (this.isIndexedReadOnly) {
      this.warnIfLocked('Find');
      return;
    }
    this.finder.open(displayCellValue(this.df.get(this.x, this.getRowIndex(this.y))), isAdvanced);
  }

  clampSelection(scrollIntoView = true) {
    const maxCol = Math.max(0, this.df.width - 1);
    const maxRow = Math.max(0, this.rowCount - 1);
    this._x = clamp(this._x, 0, maxCol);
    this._y = clamp(this._y, 0, maxRow);
    if (this.rangeEnd) {
      const rx = clamp(this.rangeEnd.x, 0, maxCol);
      const ry = clamp(this.rangeEnd.y, 0, maxRow);
      this.rangeEnd = (rx === this._x && ry === this._y) ? undefined : { x: rx, y: ry };
    }
    this.refresh();
    this.refreshSelection(scrollIntoView);
  }

  goToOccurrence(forward = true) {
    if (this.isIndexedReadOnly) {
      this.warnIfLocked('Find');
      return;
    }
    if (!this.df || this.df.width === 0 || this.df.height === 0) return;
    const next = this.df.goToMatching({ x: this.x, y: this.y }, forward ? 1 : -1, this.filterRows);
    if (!next) Notification.quick('No match');
    else this.focusCell(next.x, next.y);
  }

  disconnectedCallback() {
    this._resizeObserver?.disconnect();
    this._input.destroy();
    cancelAnimationFrame(this._resizeRafId);
    cancelAnimationFrame(this._refreshRafId);
    cancelAnimationFrame(this._selectionRafId);
    this._resizeRafId = this._refreshRafId = this._selectionRafId = null;
  }
}

defineEl('ui-sheet', Sheet);
