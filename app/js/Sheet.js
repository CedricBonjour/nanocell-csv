/**
 * @file app/js/Sheet.js
 * Unified <ui-sheet> spreadsheet web component: virtualized table DOM rendering,
 * viewport & range selection, inline cell editing, clipboard operations, and mouse/key routing.
 */

import { Dataframe, orderRange, QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.js';
import { classifyCell } from '../core/catalog.js';
import { CsvParser, CsvSerializer, SeparatorDetector, HeaderDetector } from '../core/Csv.js';
import { dom, getCsvHandle, Setting, settings, env } from './state.js';
import { defineEl, formatCellHtml, getTodayIsoDate, clamp, isInputElement } from './utils.js';
import { updateFooter, openContextMenuAt } from './AppLayout.js';
import { FinderDialog, FilterDialog } from './SheetOverlays.js';
import { Notification } from './Notification.js';

class Scroller extends HTMLElement {
  constructor(vertical = true) {
    super();
    this.vertical = Boolean(vertical);
    this._cachedBounds = null;
    this.classList.add(this.vertical ? 'vertical' : 'horizontal');
  }

  getBounds(sheet) {
    const rect = sheet.getBoundingClientRect();
    if (this.vertical) {
      if (!sheet.rows[1]) return null;
      const offset = sheet.rows[1].getBoundingClientRect().top;
      return { offset, start: offset - rect.top, dragSpan: Math.max(1, rect.bottom - offset), barSpan: rect.bottom - offset };
    }
    if (!sheet.rows[0]?.cells[0]) return null;
    const offset = sheet.rows[0].cells[0].getBoundingClientRect().left;
    const start = (sheet.rows[0].cells[1] || sheet.rows[0].cells[0]).getBoundingClientRect().left;
    return { offset, start, dragSpan: Math.max(1, rect.right - offset), barSpan: rect.right - start };
  }

  startDrag(sheet) { this._cachedBounds = this.getBounds(sheet); }
  endDrag() { this._cachedBounds = null; }

  dragTo(event, sheet) {
    if (!sheet) return;
    const bounds = (this._cachedBounds ||= this.getBounds(sheet));
    if (!bounds) return;
    const pt = event.touches?.[0] || event.changedTouches?.[0] || event;
    const pos = this.vertical ? pt.clientY : pt.clientX;
    const ratio = clamp((pos - bounds.offset) / bounds.dragSpan, 0, 1);
    if (this.vertical) {
      const maxScroll = sheet.df.lock ? sheet.maxBaseY : sheet.rowCount;
      sheet.baseY = Math.floor(maxScroll * ratio);
    } else {
      sheet.baseX = Math.floor((sheet.df.lock ? sheet.maxBaseX : sheet.df.width) * ratio);
    }
    sheet.refreshSelection(false);
  }

  refresh(sheet) {
    if (!sheet) return;
    const isY = this.vertical;
    const count = isY ? sheet.rowCount : sheet.df.width;
    const visible = isY
      ? (sheet.df.lock ? sheet.maxBaseY > 0 : count >= sheet.viewRows / 2)
      : (sheet.df.lock ? sheet.maxBaseX > 0 : count >= sheet.viewCols - 2);
    this.classList.toggle('hidden', !visible);
    if (!visible) return;

    const base = isY ? sheet.baseY : sheet.baseX;
    const maxScroll = sheet.df.lock ? (isY ? sheet.maxBaseY : sheet.maxBaseX) : count - 1;
    const total = Math.max(maxScroll, base, 1);
    const [lg, md] = isY ? [100, 1000] : [30, 100];
    this.setAttribute('data-size', total < lg ? 'lg' : (total < md ? 'md' : 'sm'));

    const bounds = this.getBounds(sheet);
    const start = bounds ? bounds.start : 0;
    const thumbSize = (isY ? this.offsetHeight : this.offsetWidth) || 0;
    const track = (bounds ? bounds.barSpan : 0) - thumbSize;
    this.style[isY ? 'top' : 'left'] = `${start + Math.round((track * base) / total)}px`;
  }
}

defineEl('ui-scroller', Scroller);

const LOCK_MESSAGES = {
  'view-only': 'File is in View-Only mode. Edits are disabled.',
  loading: 'File is still loading. Edits are disabled until loading finishes.',
  'read-only': 'File is in Read-Only mode. Click the lock icon to unlock.',
  filter: 'File is locked while a filter is active.',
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
    this._syncingGridSettings = false;
    this._rowHeaderColEl = null;
    this._colEls = [];
    this._lastObservedSize = '';
    this._selectedCells = [];
    this._inertiaRafId = null;
    this._globalEventsController = null;
    this._drag = {
      target: null,
      isCtrl: false,
      didDrag: false,
      mousedownCell: null,
      baseRange: null,
      mouseX: 0,
      mouseY: 0,
      scrollIntervalId: null,
    };
    this._resetDocumentState();
  }

  connectedCallback() {
    if (!this._initialized) return;
    if (!this._globalEventsController) this._bindGlobalPointerEvents();
    this._resizeObserver?.observe(this);
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.id = 'sheet';
    this.classList.add('sheet');

    this.table = document.createElement('table');
    this.finder = new FinderDialog(this);
    this.filter = new FilterDialog(this);
    this.scrollerY = new Scroller(true);
    this.scrollerX = new Scroller(false);

    this.inputField = document.createElement('textarea');
    this.inputField.rows = 1;
    this.inputField.spellcheck = false;
    this.inputField.setAttribute('aria-label', 'Cell editor');
    this.inputField.classList.add('cell-editor-dormant');

    this.appendChild(this.table);
    dom.mainContainer.append(this.scrollerY, this.scrollerX);

    this.bindEvents();
    this._bindGlobalPointerEvents();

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

  _clearDrag() {
    const d = this._drag;
    if (d.target instanceof Scroller) d.target.endDrag();
    d.target = null;
    d.isCtrl = false;
    d.didDrag = false;
    d.mousedownCell = null;
    d.baseRange = null;
    if (d.scrollIntervalId !== null) {
      clearInterval(d.scrollIntervalId);
      d.scrollIntervalId = null;
    }
  }

  _startOutOfBoundsScroll() {
    const d = this._drag;
    if (d.scrollIntervalId !== null) clearInterval(d.scrollIntervalId);
    d.scrollIntervalId = setInterval(() => {
      if (!d.target) {
        clearInterval(d.scrollIntervalId);
        d.scrollIntervalId = null;
        return;
      }
      let changed = false;
      const rect = this.getBoundingClientRect();
      if (d.mouseY <= rect.top) {
        if (this.rangeEnd) this.rangeEnd.y = this.baseY;
        this.baseY--;
        changed = true;
      }
      if (d.mouseX >= rect.right - 5) {
        if (this.rangeEnd) this.rangeEnd.x = Math.min(this.baseX + this.width - 1, this.maxCol);
        this.baseX++;
        changed = true;
      }
      if (d.mouseY >= rect.bottom) {
        if (this.rangeEnd) {
          this.rangeEnd.y = Math.min(this.baseY + this.height - 1, this.maxRow);
        }
        this.baseY++;
        changed = true;
      }
      if (d.mouseX <= rect.left + 5) {
        if (this.rangeEnd) this.rangeEnd.x = this.baseX;
        this.baseX--;
        changed = true;
      }
      if (changed) {
        d.didDrag = true;
        this.refreshSelection(false);
      }
    }, 100);
  }

  _bindGlobalPointerEvents() {
    this._globalEventsController?.abort();
    this._globalEventsController = new AbortController();
    const { signal } = this._globalEventsController;
    const d = this._drag;
    const isPrimaryMouseMod = (event) => (env.isMac ? event.metaKey : event.ctrlKey);

    document.addEventListener('contextmenu', (event) => {
      const bypassCustomMenu = env.isMac ? event.metaKey : event.ctrlKey;
      if (!bypassCustomMenu && !isInputElement(event.target)) {
        event.preventDefault();
        openContextMenuAt(event);
      }
    }, { signal });

    document.addEventListener('mouseup', (event) => {
      if (event.buttons < 1) {
        if (d.target && !(d.target instanceof Scroller)) {
          const ctrlHeld = d.isCtrl || isPrimaryMouseMod(event);
          if (d.didDrag && ctrlHeld && this.rangeEnd) {
            this.expand();
          } else if (!d.didDrag && ctrlHeld && d.mousedownCell) {
            this.selectRange(
              d.mousedownCell.colOffset + this.baseX,
              d.mousedownCell.rowOffset + this.baseY
            );
            if (d.mousedownCell.firstElementChild?.classList.contains('url')) {
              window.open(d.mousedownCell.innerText, '_blank');
            }
          }
        }
        this._clearDrag();
      }
    }, { signal });

    document.addEventListener('mousedown', (event) => {
      if (dom.contextMenu?.isOpen && !dom.contextMenu.contains(event.target)) {
        dom.contextMenu.hide();
      }
      const tag = event.target.tagName;
      if (this.isEditing && event.target === this.inputField) {
        d.target = null;
        return;
      }
      const isSheetInteraction = this.contains(event.target) || event.target instanceof Scroller;
      if (
        !isInputElement(event.target) && tag !== 'BUTTON' && tag !== 'SELECT' && tag !== 'UI-GLYPH' &&
        isSheetInteraction
      ) {
        event.preventDefault();
        if (
          document.activeElement &&
          document.activeElement !== document.body &&
          (document.activeElement !== this.inputField || this.isEditing)
        ) {
          document.activeElement.blur();
        }
      }
      if (event.button !== 0 || (env.isMac && event.ctrlKey)) return;

      if (event.target instanceof Scroller) {
        d.target = event.target;
        d.target.startDrag(this);
        return;
      }

      const cell = event.target.closest('td, th');
      if (!cell || !this.contains(cell) || this._suppressNextMouseUntil > performance.now()) {
        d.target = null;
        return;
      }

      d.isCtrl = Boolean(isPrimaryMouseMod(event));
      d.didDrag = false;
      d.mousedownCell = null;
      d.baseRange = null;

      if (cell.colOffset < 0 && cell.rowOffset < 0) {
        d.target = 'cornerHeader';
        this.selectAll();
      } else if (cell.rowOffset < 0) {
        const col = cell.colOffset + this.baseX;
        if (this.df.lock && col >= this.df.width) return;
        d.target = 'colHeader';
        this.selectCol(event.shiftKey ? this.x : col, col);
        this._startOutOfBoundsScroll();
      } else if (cell.colOffset < 0) {
        const row = cell.rowOffset + this.baseY;
        if (this.df.lock && row >= this.rowCount) return;
        d.target = 'rowHeader';
        this.selectRow(event.shiftKey ? this.y : row, row);
        this._startOutOfBoundsScroll();
      } else {
        const col = cell.colOffset + this.baseX;
        const row = cell.rowOffset + this.baseY;
        if (this.df.lock && (col >= this.df.width || row >= this.rowCount)) return;
        d.target = 'cell';
        d.mousedownCell = cell;
        const existing = (d.isCtrl && this.rangeEnd) ? this.getOrderedRange() : null;
        if (existing && col >= existing.xmin && col <= existing.xmax && row >= existing.ymin && row <= existing.ymax) {
          d.baseRange = existing;
          this._x = existing.xmin;
          this._y = existing.ymin;
          this.rangeEnd = { x: existing.xmax, y: existing.ymax };
          this.refreshSelection(false);
        } else {
          this.moveCursor(col, row, { extend: Boolean(event.shiftKey), scroll: false });
        }
        this._startOutOfBoundsScroll();
      }
    }, { signal });

    document.addEventListener('mousemove', (event) => {
      d.mouseX = event.clientX;
      d.mouseY = event.clientY;
      if (event.buttons < 1) {
        if (d.target instanceof Scroller) d.target.endDrag();
        d.target = null;
        return;
      }
      if (d.target instanceof Scroller) {
        d.target.dragTo(event, this);
      }
    }, { signal });

    document.addEventListener('touchstart', (event) => {
      if (dom.contextMenu?.isOpen && !dom.contextMenu.contains(event.target)) {
        dom.contextMenu.hide();
      }
      if (event.target instanceof Scroller) {
        event.preventDefault();
        this.stopInertia();
        d.target = event.target;
        d.target.startDrag(this);
      }
    }, { passive: false, signal });

    document.addEventListener('touchmove', (event) => {
      if (d.target instanceof Scroller) {
        event.preventDefault();
        d.target.dragTo(event, this);
      }
    }, { passive: false, signal });

    const endTouchScroller = () => {
      if (d.target instanceof Scroller) {
        d.target.endDrag();
        d.target = null;
      }
    };
    document.addEventListener('touchend', endTouchScroller, { signal });
    document.addEventListener('touchcancel', endTouchScroller, { signal });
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
    field.classList.add('cell-editor-dormant');
  }

  _resetDocumentState() {
    if (this.isEditing) this._resetEditorElement();
    this.isEditing = false;
    this.cancelEditOnBlur = false;
    this.stopInertia();
    this._clearDrag();
    this._touchState = null;
    this._suppressNextMouseUntil = 0;
    this._wheelRemX = this._wheelRemY = this._zoomRem = this._wheelLastTs = 0;
    this._pendingViewportUpdate = false;

    if (this.filter?.isOpen) this.filter.close({ silent: true });
    this.filterRows = null;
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
    dom.validationPane?.reset?.();
  }

  loadDataframe(df = new Dataframe(), { viewOnly = false, readOnly = false, isLoading = false } = {}) {
    this.init();
    this._resetDocumentState();
    this.df = df;
    this.viewOnly = Boolean(viewOnly || df.lock);
    this.readOnly = !this.viewOnly && Boolean(readOnly);
    this.isLoading = Boolean(isLoading);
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
    if (this.filterRows !== null && this.filter.isOpen) {
      this.filter.applyFilter();
    }
    dom.validationPane?.syncWithSheet?.();
    dom.fileInfoPane?.refresh?.();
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

  getRowHeaderWidth() {
    const fontSize = settings.font || 13;
    const maxRowNum = Math.max(this.df.height, this.baseY + (this.viewRows || 25), 1);
    const digits = String(maxRowNum).length;
    return Math.max(36, Math.ceil(digits * fontSize * 0.6) + 12);
  }

  sampleColChars(colIdx, includeVisible = false) {
    if (this.df.lock && colIdx >= this.df.width) return { maxChars: 0, hasContent: false };
    const headerVal = this.hasHeader ? displayCellValue(this.df.get(colIdx, 0)) : '';
    let hasContent = headerVal.length > 0;
    let maxChars = maxCellLineChars(headerVal || String(colIdx + 1));

    const h = this.df.height;
    const startRow = this.hasHeader ? 1 : 0;
    const dataRows = h - startRow;
    if (dataRows > 0 && colIdx < this.df.width) {
      const samples = Math.min(dataRows, 64);
      const step = dataRows / samples;
      for (let s = 0; s < samples; s++) {
        const r = startRow + Math.floor(s * step);
        const c = maxCellLineChars(this.df.get(colIdx, r));
        if (c > 0) hasContent = true;
        if (c > maxChars) maxChars = c;
      }
    }

    if (includeVisible && colIdx < this.df.width) {
      for (let vy = 0; vy < this.height; vy++) {
        const actualY = this.getRowIndex(this.baseY + vy);
        if (actualY >= 0 && actualY < h) {
          const c = maxCellLineChars(this.df.get(colIdx, actualY));
          if (c > 0) hasContent = true;
          if (c > maxChars) maxChars = c;
        }
      }
    }

    return { maxChars, hasContent };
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
        const { maxChars, hasContent } = this.sampleColChars(colIdx, false);
        weights[i] = hasContent
          ? clamp(Math.ceil(maxChars * fontSize * 0.62) + 12, minColPx, maxColPx)
          : minColPx;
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
            const { maxChars, hasContent } = this.sampleColChars(c, false);
            sumPx += hasContent
              ? clamp(Math.ceil(maxChars * fontSize * 0.62) + 12, minColPx, maxColPx)
              : minColPx;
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
      const activeSep = getCsvHandle()?.getEffectiveDialect?.()?.delimiter || ',';
      for (let x = 0; x < this.width; x++) this.renderColHeader(x);
      for (let y = 0; y < this.height; y++) {
        const actualY = this.getRowIndex(this.baseY + y);
        const rowEl = this.rows[y + 1];
        rowEl?.classList.toggle('is-header-row', this.hasHeader && actualY === 0);
        this.renderRowHeader(y, actualY);
        for (let x = 0; x < this.width; x++) {
          this.renderCell(rowEl.cells[x + 1], this.baseX + x, actualY, activeSep);
        }
      }
      const activeCell = this.getActiveCellElement();
      if (this.isEditing && activeCell) {
        if (this.inputField.parentNode !== activeCell) {
          activeCell.classList.add('editing');
          activeCell.appendChild(this.inputField);
        }
        this._syncEditorSize(activeCell);
      } else if (!this.isEditing) {
        this._syncDormantEditor();
      }
      this.syncToolbarColumns();
      this.refreshScrollbars();
      updateFooter(this);
    });
  }

  /** Keep the open find/filter toolbars' column pickers within the current sheet width. */
  syncToolbarColumns() {
    if (this.finder.isOpen) this.finder.syncColBounds(false);
    if (this.filter.isOpen) this.filter.syncColBounds(false);
  }

  refreshScrollbars() {
    this.scrollerY.refresh(this);
    this.scrollerX.refresh(this);
  }
  updateFooter() { updateFooter(this); }

  renderCell(cellEl, x, y, activeSep = getCsvHandle()?.getEffectiveDialect?.()?.delimiter || ',') {
    const contentDiv = cellEl?.firstChild;
    if (!contentDiv) return;
    const value = (y >= 0 && y < this.df.height) ? this.df.get(x, y) : '';
    if (!value || value === QUOTED_EMPTY_CELL) {
      contentDiv.className = (value === QUOTED_EMPTY_CELL && settings.preserveQuotedEmpty) ? 'empty-string' : '';
      contentDiv.textContent = '';
      return;
    }

    contentDiv.className = classifyCell(value, {
      activeSep,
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
      cell.classList.remove('col-spotlight');
      return;
    }
    const showPinnedNames = this.hasHeader && (this.baseY > 0 || this.filterRows !== null);
    const headerText = showPinnedNames ? displayCellValue(this.df.get(colIndex, 0)) : '';
    cell.textContent = headerText.length > 0 ? headerText : colIndex + 1;
    cell.classList.toggle('col-spotlight', this.expandedCol != null && colIndex === this.expandedCol);
  }

  renderRowHeader(viewY, actualY) {
    const cell = this.rows[viewY + 1]?.cells[0];
    if (!cell) return;
    cell.textContent = actualY !== undefined ? (actualY >= 0 ? String(actualY + 1) : '') : String(this.baseY + viewY + 1);
  }

  // --- Events & Filtering ---

  bindEvents() {
    this.addEventListener('wheel', (event) => {
      if (
        this.isEditing &&
        event.target === this.inputField &&
        this.inputField.scrollHeight > this.inputField.clientHeight
      ) {
        event.stopPropagation();
        return;
      }
      this.scroll(event);
    }, { passive: false });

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
      if (event.isComposing || event.keyCode === 229) return;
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
        const start = this.inputField.selectionStart ?? this.inputField.value.length;
        const end = this.inputField.selectionEnd ?? start;
        this.inputField.setRangeText('\n', start, end, 'end');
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

    this.addEventListener('mouseover', (event) => {
      const d = this._drag;
      if (!d.target) return;
      const td = event.target.closest('td');
      if (!td || td.colOffset === undefined || td.rowOffset === undefined) return;

      if (d.target === 'cell') {
        const endX = Math.min(td.colOffset + this.baseX, this.maxCol);
        const rawEndY = td.rowOffset + this.baseY;
        const endY = Math.min(rawEndY, this.maxRow);
        if (td !== d.mousedownCell) d.didDrag = true;
        if (d.baseRange) {
          this.rangeEnd = {
            x: endX < d.baseRange.xmin ? endX : Math.max(endX, d.baseRange.xmax),
            y: endY < d.baseRange.ymin ? endY : Math.max(endY, d.baseRange.ymax),
          };
        } else {
          this.rangeEnd = (endX === this._x && endY === this._y) ? undefined : { x: endX, y: endY };
        }
        this.refreshSelection(false);
      } else if (d.target === 'colHeader' && td.colOffset >= 0) {
        d.didDrag = true;
        this.selectCol(this.x, Math.min(td.colOffset + this.baseX, this.maxCol));
      } else if (d.target === 'rowHeader' && td.rowOffset >= 0) {
        const endY = this.filterRows
          ? Math.min(td.rowOffset + this.baseY, Math.max(0, this.filterRows.length - 1))
          : td.rowOffset + this.baseY;
        d.didDrag = true;
        this.selectRow(this.y, endY);
      }
    });

    this.addEventListener('dblclick', (event) => {
      const td = event.target.closest('td');
      if (!td || td.colOffset === undefined || td.rowOffset === undefined) return;
      if (td.colOffset >= 0 && td.rowOffset >= 0) {
        if (!this.df.lock) this.startEdit();
      } else if (td.rowOffset < 0 && td.colOffset >= 0) {
        const colIdx = this.baseX + td.colOffset;
        if (this.df.lock && colIdx >= this.df.width) return;
        this.expandedCol = this.expandedCol === colIdx ? null : colIdx;
        this.refresh();
      } else if (td.rowOffset < 0 && td.colOffset < 0) {
        this.toggleCornerLayout();
      }
    });

    this.addEventListener('touchstart', (event) => this._onTouchStart(event), { passive: true });
    this.addEventListener('touchmove', (event) => this._onTouchMove(event), { passive: false });
    this.addEventListener('touchend', (event) => this._onTouchEnd(event), { passive: true });
    this.addEventListener('touchcancel', () => { this._touchState = null; }, { passive: true });
  }

  stopInertia() {
    if (this._inertiaRafId !== null) {
      cancelAnimationFrame(this._inertiaRafId);
      this._inertiaRafId = null;
    }
  }

  _getPanCellMetrics() {
    const firstDataRow = this.rows[1];
    const rowPx = Math.max(18, firstDataRow?.offsetHeight || Math.round((settings.font || 13) * 1.95));
    const headerRow = this.rows[0];
    let colPx = 110;
    if (headerRow && headerRow.cells.length > 1) {
      const totalW = Math.max(100, (this.clientWidth || 360) - (headerRow.cells[0]?.offsetWidth || 40));
      colPx = Math.max(36, totalW / Math.max(1, headerRow.cells.length - 1));
    }
    return { colPx, rowPx };
  }

  _applyPanPixels(dxPx, dyPx, state) {
    const { colPx, rowPx } = this._getPanCellMetrics();
    state.remX += dxPx;
    state.remY += dyPx;

    const stepX = state.remX >= 0 ? Math.floor(state.remX / colPx) : Math.ceil(state.remX / colPx);
    const stepY = state.remY >= 0 ? Math.floor(state.remY / rowPx) : Math.ceil(state.remY / rowPx);

    let movedX = false;
    let movedY = false;

    if (stepX !== 0) {
      state.remX -= stepX * colPx;
      const prevX = this.baseX;
      this.baseX = prevX + stepX;
      movedX = this.baseX !== prevX;
      if (!movedX) state.remX = 0;
    }

    if (stepY !== 0) {
      state.remY -= stepY * rowPx;
      const prevY = this.baseY;
      this.baseY = prevY + stepY;
      movedY = this.baseY !== prevY;
      if (!movedY) state.remY = 0;
    }

    if (movedX || movedY) {
      this.refreshSelection(false);
    }
    return { movedX, movedY, stepX, stepY };
  }

  _onTouchStart(event) {
    const wasInertiaActive = this._inertiaRafId !== null;
    this.stopInertia();
    if (wasInertiaActive) {
      this._suppressNextMouseUntil = performance.now() + 400;
    }
    if (event.touches.length !== 1 || isInputElement(event.target)) {
      this._touchState = null;
      return;
    }
    const t = event.touches[0];
    this._touchState = {
      startX: t.clientX,
      startY: t.clientY,
      lastX: t.clientX,
      lastY: t.clientY,
      lastTime: performance.now(),
      vx: 0,
      vy: 0,
      remX: 0,
      remY: 0,
      isPanning: false,
      wasInertiaActive,
    };
  }

  _onTouchMove(event) {
    const state = this._touchState;
    if (!state || event.touches.length !== 1) return;
    const t = event.touches[0];
    const now = performance.now();
    const totalDx = state.startX - t.clientX;
    const totalDy = state.startY - t.clientY;

    if (!state.isPanning) {
      if (Math.hypot(totalDx, totalDy) < 8) return;
      state.isPanning = true;
      this._suppressNextMouseUntil = now + 500;
      this._clearDrag();
      state.lastX = t.clientX;
      state.lastY = t.clientY;
      state.lastTime = now;
      return;
    }

    if (event.cancelable) event.preventDefault();
    this._suppressNextMouseUntil = now + 500;

    const dx = state.lastX - t.clientX;
    const dy = state.lastY - t.clientY;
    const dt = Math.max(1, now - state.lastTime);

    const instVx = dx / dt;
    const instVy = dy / dt;
    state.vx = state.vx * 0.4 + instVx * 0.6;
    state.vy = state.vy * 0.4 + instVy * 0.6;
    state.lastX = t.clientX;
    state.lastY = t.clientY;
    state.lastTime = now;

    this._applyPanPixels(dx, dy, state);
  }

  _onTouchEnd() {
    const state = this._touchState;
    this._touchState = null;
    if (!state || !state.isPanning) return;

    const age = performance.now() - state.lastTime;
    if (age > 100) return;

    const speed = Math.hypot(state.vx, state.vy);
    if (speed >= 0.15) {
      this._startInertiaScroll(state.vx, state.vy);
    }
  }

  _startInertiaScroll(initialVx, initialVy) {
    this.stopInertia();
    const state = {
      vx: clamp(initialVx, -4, 4),
      vy: clamp(initialVy, -4, 4),
      remX: 0,
      remY: 0,
      lastTime: performance.now(),
    };

    const step = (now) => {
      const dt = Math.min(64, Math.max(1, now - state.lastTime));
      state.lastTime = now;

      const decay = Math.pow(0.94, dt / 16);
      state.vx *= decay;
      state.vy *= decay;

      if (Math.abs(state.vx) < 0.02) state.vx = 0;
      if (Math.abs(state.vy) < 0.02) state.vy = 0;

      if (state.vx === 0 && state.vy === 0) {
        this._inertiaRafId = null;
        return;
      }

      this._applyPanPixels(state.vx * dt, state.vy * dt, state);

      if ((this.baseX <= 0 && state.vx < 0) || (this.baseX >= this.maxBaseX && state.vx > 0)) {
        state.vx = 0;
      }
      if ((this.baseY <= 0 && state.vy < 0) || (this.baseY >= this.maxBaseY && state.vy > 0)) {
        state.vy = 0;
      }

      if (state.vx !== 0 || state.vy !== 0) {
        this._inertiaRafId = requestAnimationFrame(step);
      } else {
        this._inertiaRafId = null;
      }
    };

    this._inertiaRafId = requestAnimationFrame(step);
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

  get lockReason() {
    if (this.viewOnly) return 'view-only';
    if (this.isLoading) return 'loading';
    if (this.filterRows !== null || this.filter.isOpen) return 'filter';
    if (this.readOnly) return 'read-only';
    return null;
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
    const reason = this.lockReason;
    if (reason) Notification.warning(LOCK_MESSAGES[reason], title);
    return reason !== null;
  }

  unlock() {
    if (this.lockReason === 'read-only') {
      this.readOnly = false;
      this.syncLock();
      this.updateFooter();
      return true;
    }
    this.warnIfLocked('Locked');
    return false;
  }

  setFilter(colIndex, text, matchCase = false) {
    if (!text) return this.clearFilter();
    this.filterRows = this.df.filterColumn(colIndex, text, matchCase, this.hasHeader);
    this.syncLock();
    this.baseY = 0;
    this.y = 0;
    this.refresh();
    this.refreshSelection(true);
    if (this.finder.isOpen && this.finder.query) this.finder.find(true);
  }

  clearFilter() {
    if (this.filterRows !== null) {
      this.filterRows = null;
      this.syncLock();
      this.refresh();
      this.refreshSelection(false);
      if (this.finder.isOpen && this.finder.query) this.finder.find(true);
    }
  }

  openFilter(colIndex) { this.filter.open(colIndex); }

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

  scroll(event) {
    event.preventDefault();
    dom.contextMenu?.hide();
    if (this.isEditing) this.commitEdit();

    const now = performance.now();
    const scale = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? (this.height || settings.rows) * 16 : 1);
    const rawDx = (event.deltaX || 0) * scale;
    const rawDy = (event.deltaY || 0) * scale;

    if (event.ctrlKey) {
      if (rawDy === 0) return;
      if (now - this._wheelLastTs > 200 || (this._zoomRem !== 0 && Math.sign(rawDy) !== Math.sign(this._zoomRem))) {
        this._zoomRem = 0;
      }
      this._wheelLastTs = now;
      this._zoomRem += rawDy;
      const ZOOM_THRESHOLD = 24;
      if (Math.abs(this._zoomRem) < ZOOM_THRESHOLD) return;
      const step = this._zoomRem > 0 ? 1 : -1;
      this._zoomRem -= step * ZOOM_THRESHOLD;
      if (Math.abs(rawDy) >= ZOOM_THRESHOLD) this._zoomRem = 0;

      const { min: minRows, max: maxRows } = Setting.getDef('rows');
      const { min: minCols, max: maxCols } = Setting.getDef('cols');
      const nextRows = event.shiftKey
        ? clamp(this.viewRows + step, minRows, maxRows)
        : clamp(this.viewRows, minRows, maxRows);
      const nextCols = event.shiftKey
        ? clamp(this.viewCols, minCols, maxCols)
        : clamp(this.viewCols + step, minCols, maxCols);

      if (nextRows === this.viewRows && nextCols === this.viewCols && settings.gridMode === 'manual') {
        return;
      }

      this._setManualGrid(nextRows, nextCols);
      return;
    }

    const WHEEL_STEP_PX = 16;
    if (now - this._wheelLastTs > 150) {
      this._wheelRemX = 0;
      this._wheelRemY = 0;
    }
    this._wheelLastTs = now;

    let dx = rawDx;
    let dy = rawDy;
    if (event.altKey || (event.shiftKey && rawDx === 0)) {
      dx = rawDy;
      dy = 0;
    }

    if (dx !== 0 && this._wheelRemX !== 0 && Math.sign(dx) !== Math.sign(this._wheelRemX)) this._wheelRemX = 0;
    if (dy !== 0 && this._wheelRemY !== 0 && Math.sign(dy) !== Math.sign(this._wheelRemY)) this._wheelRemY = 0;

    this._wheelRemX += dx;
    this._wheelRemY += dy;

    const stepX = Math.trunc(this._wheelRemX / WHEEL_STEP_PX);
    const stepY = Math.trunc(this._wheelRemY / WHEEL_STEP_PX);
    if (stepX !== 0) this._wheelRemX -= stepX * WHEEL_STEP_PX;
    if (stepY !== 0) this._wheelRemY -= stepY * WHEEL_STEP_PX;

    if (stepX === 0 && stepY === 0) return;

    const prevBaseX = this.baseX;
    const prevBaseY = this.baseY;
    this.baseX += stepX;
    this.baseY += stepY;
    if (this.baseX === prevBaseX) this._wheelRemX = 0;
    if (this.baseY === prevBaseY) this._wheelRemY = 0;
    this.refresh();
    this.refreshSelection(false);
  }

  // --- Inline Cell Editing, Clipboard & Mutations ---

  _canClaimDormantFocus() {
    if (env.isMobile || this.isEditing || this.df.lock || !this.isConnected) return false;
    if (
      dom.palette?.isOpen ||
      dom.cellDialog?.isOpen ||
      dom.contextMenu?.isOpen ||
      (dom.dialog && dom.dialog.children.length > 0)
    ) {
      return false;
    }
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

  _syncDormantEditor() {
    if (!this._canClaimDormantFocus()) return;
    const cell = this.isCellInView(this.x, this.y)
      ? this.rows[this.y - this.baseY + 1]?.cells[this.x - this.baseX + 1]
      : null;
    if (!cell) return;
    this.inputField.classList.add('cell-editor-dormant');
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
    this.inputField.classList.remove('cell-editor-dormant');
    if (this.inputField.parentNode !== cell) cell.appendChild(this.inputField);
    cell.classList.add('editing');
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
    this.inputField.classList.remove('cell-editor-dormant');
    cell.classList.add('editing');
    const currentVal = actualY >= 0 ? displayCellValue(this.df.get(this.x, actualY)) : '';
    this.inputField.value = initialText !== undefined ? initialText : currentVal;
    if (this.inputField.parentNode !== cell) cell.appendChild(this.inputField);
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
      numbersFirst: Boolean(settings.sortNumbersFirst),
      ...options,
    });
  }

  copySelectionData() {
    const { matrix, hasHeader } = this.getCopyMatrix();
    const serializer = new CsvSerializer({ delimiter: '\t', preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty) });
    const text = serializer.serialize(matrix);
    const cellCount = matrix.length * (matrix[0]?.length || 0);
    const html = (Boolean(settings.copyPasteHtml) && cellCount > 1)
      ? serializer.serializeHtml(matrix, { hasHeader })
      : '';
    return { text, html };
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
        trimWhitespace: Boolean(settings.trimUnquoted),
        preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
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
      preserveQuotedEmpty: Boolean(settings.preserveQuotedEmpty),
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

  _duplicateAxis(isRow) {
    if (this.warnIfLocked(isRow ? 'Duplicate Row' : 'Duplicate Col')) return;
    const r = this.getOrderedRange();
    const prevVer = this.df.historyVersion;
    if (isRow) {
      const count = Math.min(r.ymax, this.df.height - 1) - r.ymin + 1;
      if (count <= 0) return;
      this.df.duplicateRows(r.ymin, count);
      if (this.df.historyVersion > prevVer) {
        this._y += count;
        if (this.rangeEnd) this.rangeEnd = { x: this.rangeEnd.x, y: this.rangeEnd.y + count };
        this.df.setLastRepeat(() => this._duplicateAxis(true), prevVer);
      }
    } else {
      const count = Math.min(r.xmax, this.df.width - 1) - r.xmin + 1;
      if (count <= 0) return;
      this.df.duplicateCols(r.xmin, count);
      if (this.df.historyVersion > prevVer) {
        this._x += count;
        if (this.rangeEnd) this.rangeEnd = { x: this.rangeEnd.x + count, y: this.rangeEnd.y };
        this.df.setLastRepeat(() => this._duplicateAxis(false), prevVer);
      }
    }
    this.refresh();
    this.refreshSelection();
  }

  duplicateRows() { this._duplicateAxis(true); }
  duplicateCols() { this._duplicateAxis(false); }

  _deleteAxis(isRow) {
    if (this.warnIfLocked(isRow ? 'Delete Row' : 'Delete Col')) return;
    const r = this.getOrderedRange();
    const prevVer = this.df.historyVersion;
    if (isRow) {
      this.df.deleteRows(r.ymin, r.ymax - r.ymin + 1);
      if (this.df.historyVersion > prevVer) {
        this._y = Math.min(r.ymin, Math.max(0, this.df.height - 1));
        if (this.rangeEnd) this.rangeEnd = this.rangeEnd.x === this.x ? undefined : { x: this.rangeEnd.x, y: this._y };
        this.df.setLastRepeat(() => this._deleteAxis(true), prevVer);
      }
    } else {
      this.df.deleteCols(r.xmin, r.xmax - r.xmin + 1);
      if (this.df.historyVersion > prevVer) {
        this._x = Math.min(r.xmin, Math.max(0, this.df.width - 1));
        if (this.rangeEnd) this.rangeEnd = this.rangeEnd.y === this.y ? undefined : { x: this._x, y: this.rangeEnd.y };
        this.df.setLastRepeat(() => this._deleteAxis(false), prevVer);
      }
    }
    this.refresh();
    this.refreshSelection(false);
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
    dom.validationPane.syncWithSheet();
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
    if (this.warnIfLocked('Shift')) return;
    const range = this.getOrderedRange();
    const rows = range.ymax - range.ymin + 1, cols = range.xmax - range.xmin + 1;
    const prevVer = this.df.historyVersion;
    let dx = 0, dy = 0, moved = false;

    if (direction === 0 && this.df.shiftRows(range.ymin, rows, 'up')) { dy = -1; moved = true; }
    else if (direction === 1 && this.df.shiftCols(range.xmin, cols, 'right')) { dx = 1; moved = true; }
    else if (direction === 2 && this.df.shiftRows(range.ymin, rows, 'down')) { dy = 1; moved = true; }
    else if (direction === 3 && this.df.shiftCols(range.xmin, cols, 'left')) { dx = -1; moved = true; }

    if (moved) {
      const end = this.rangeEnd ? { x: this.rangeEnd.x + dx, y: this.rangeEnd.y + dy } : undefined;
      this._x = Math.max(0, this._x + dx);
      this._y = Math.max(0, this._y + dy);
      this.rangeEnd = end;
      this.df.setLastRepeat(() => this.shift(direction), prevVer);
    }
    this.refresh();
    this.refreshSelection();
  }

  insert(direction) {
    if (this.warnIfLocked('Insert')) return;
    const range = this.getOrderedRange();
    const prevVer = this.df.historyVersion;
    if (direction === 0) this.df.insertRow(range.ymin);
    else if (direction === 1) this.df.insertCol(range.xmax + 1);
    else if (direction === 2) this.df.insertRow(range.ymax + 1);
    else if (direction === 3) this.df.insertCol(range.xmin);
    if (this.df.historyVersion > prevVer) {
      if (direction === 0) { this._y++; if (this.rangeEnd) this.rangeEnd.y++; }
      else if (direction === 3) { this._x++; if (this.rangeEnd) this.rangeEnd.x++; }
      this.df.setLastRepeat(() => this.insert(direction), prevVer);
    }
    this.refresh();
    this.refreshSelection();
  }

  transposeSelection() {
    if (this.warnIfLocked('Transpose')) return;
    const r = this.getOrderedRange();
    const isWholeSheet = !this.rangeEnd || (r.xmin === 0 && r.ymin === 0 && r.xmax >= this.df.width - 1 && r.ymax >= this.df.height - 1);
    if (isWholeSheet) {
      const prevHasHeader = this.hasHeader;
      const nextHasHeader = HeaderDetector.detect(Dataframe.transpose2D(this.df.data));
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
    this.rangeEnd = { x: range.xmin + (range.ymax - range.ymin), y: range.ymin + (range.xmax - range.xmin) };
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
      numbersFirst: Boolean(settings.sortNumbersFirst)
    });
    this.refresh();
  }

  find(isAdvanced = false) {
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
    if (!this.df || this.df.width === 0 || this.df.height === 0) return;
    const next = this.df.goToMatching({ x: this.x, y: this.y }, forward ? 1 : -1, this.filterRows);
    if (!next) Notification.quick('No match');
    else this.focusCell(next.x, next.y);
  }

  disconnectedCallback() {
    this._resizeObserver?.disconnect();
    this._globalEventsController?.abort();
    this._globalEventsController = null;
    this.stopInertia();
    this._clearDrag();
    cancelAnimationFrame(this._resizeRafId);
    cancelAnimationFrame(this._refreshRafId);
    cancelAnimationFrame(this._selectionRafId);
    this._resizeRafId = this._refreshRafId = this._selectionRafId = null;
  }
}

defineEl('ui-sheet', Sheet);
