/**
 * @file app/js/SheetInput.js
 * Viewport pointer, scrollbar (<ui-scroller>), drag-selection, wheel scroll/zoom,
 * and touch-pan / inertia physics companion for <ui-sheet>.
 */

import { dom, Setting, settings } from './state.js';
import { env } from './platform.js';
import { defineEl, clamp, isInputElement } from './utils.js';
import { openContextMenuAt } from './AppLayout.js';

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
    this.hidden = !visible;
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

export class SheetInputController {
  constructor(sheet) {
    this.sheet = sheet;
    this.scrollerY = null;
    this.scrollerX = null;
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
    this.reset();
  }

  mount() {
    this.scrollerY = new Scroller(true);
    this.scrollerX = new Scroller(false);
    dom.mainContainer.append(this.scrollerY, this.scrollerX);
    this._bindSheetEvents();
    this._bindGlobalPointerEvents();
  }

  attach() {
    if (!this._globalEventsController) this._bindGlobalPointerEvents();
  }

  reset() {
    this.stopInertia();
    this._clearDrag();
    this._touchState = null;
    this._suppressNextMouseUntil = 0;
    this._wheelRemX = this._wheelRemY = this._zoomRem = this._wheelLastTs = 0;
  }

  refreshScrollbars() {
    this.scrollerY?.refresh(this.sheet);
    this.scrollerX?.refresh(this.sheet);
  }

  destroy() {
    this._globalEventsController?.abort();
    this._globalEventsController = null;
    this.stopInertia();
    this._clearDrag();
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
    const sheet = this.sheet;
    const d = this._drag;
    if (d.scrollIntervalId !== null) clearInterval(d.scrollIntervalId);
    d.scrollIntervalId = setInterval(() => {
      if (!d.target) {
        clearInterval(d.scrollIntervalId);
        d.scrollIntervalId = null;
        return;
      }
      let changed = false;
      const rect = sheet.getBoundingClientRect();
      if (d.mouseY <= rect.top) {
        if (sheet.rangeEnd) sheet.rangeEnd.y = sheet.baseY;
        sheet.baseY--;
        changed = true;
      }
      if (d.mouseX >= rect.right - 5) {
        if (sheet.rangeEnd) sheet.rangeEnd.x = Math.min(sheet.baseX + sheet.width - 1, sheet.maxCol);
        sheet.baseX++;
        changed = true;
      }
      if (d.mouseY >= rect.bottom) {
        if (sheet.rangeEnd) {
          sheet.rangeEnd.y = Math.min(sheet.baseY + sheet.height - 1, sheet.maxRow);
        }
        sheet.baseY++;
        changed = true;
      }
      if (d.mouseX <= rect.left + 5) {
        if (sheet.rangeEnd) sheet.rangeEnd.x = sheet.baseX;
        sheet.baseX--;
        changed = true;
      }
      if (changed) {
        d.didDrag = true;
        sheet.refreshSelection(false);
      }
    }, 100);
  }

  _bindGlobalPointerEvents() {
    this._globalEventsController?.abort();
    this._globalEventsController = new AbortController();
    const { signal } = this._globalEventsController;
    const sheet = this.sheet;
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
          if (d.didDrag && ctrlHeld && sheet.rangeEnd) {
            sheet.expand();
          } else if (!d.didDrag && ctrlHeld && d.mousedownCell) {
            sheet.selectRange(
              d.mousedownCell.colOffset + sheet.baseX,
              d.mousedownCell.rowOffset + sheet.baseY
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
      if (sheet.isEditing && event.target === sheet.inputField) {
        d.target = null;
        return;
      }
      const isSheetInteraction = sheet.contains(event.target) || event.target instanceof Scroller;
      if (
        !isInputElement(event.target) && tag !== 'BUTTON' && tag !== 'SELECT' && tag !== 'UI-GLYPH' &&
        isSheetInteraction
      ) {
        event.preventDefault();
        if (
          document.activeElement &&
          document.activeElement !== document.body &&
          (document.activeElement !== sheet.inputField || sheet.isEditing)
        ) {
          document.activeElement.blur();
        }
      }
      if (event.button !== 0 || (env.isMac && event.ctrlKey)) return;

      if (event.target instanceof Scroller) {
        d.target = event.target;
        d.target.startDrag(sheet);
        return;
      }

      const cell = event.target.closest('td, th');
      if (!cell || !sheet.contains(cell) || this._suppressNextMouseUntil > performance.now()) {
        d.target = null;
        return;
      }

      d.isCtrl = Boolean(isPrimaryMouseMod(event));
      d.didDrag = false;
      d.mousedownCell = null;
      d.baseRange = null;

      if (cell.colOffset < 0 && cell.rowOffset < 0) {
        d.target = 'cornerHeader';
        sheet.selectAll();
      } else if (cell.rowOffset < 0) {
        const col = cell.colOffset + sheet.baseX;
        if (sheet.df.lock && col >= sheet.df.width) return;
        d.target = 'colHeader';
        sheet.selectCol(event.shiftKey ? sheet.x : col, col);
        this._startOutOfBoundsScroll();
      } else if (cell.colOffset < 0) {
        const row = cell.rowOffset + sheet.baseY;
        if (sheet.df.lock && row >= sheet.rowCount) return;
        d.target = 'rowHeader';
        sheet.selectRow(event.shiftKey ? sheet.y : row, row);
        this._startOutOfBoundsScroll();
      } else {
        const col = cell.colOffset + sheet.baseX;
        const row = cell.rowOffset + sheet.baseY;
        if (sheet.df.lock && (col >= sheet.df.width || row >= sheet.rowCount)) return;
        d.target = 'cell';
        d.mousedownCell = cell;
        const existing = (d.isCtrl && sheet.rangeEnd) ? sheet.getOrderedRange() : null;
        if (existing && col >= existing.xmin && col <= existing.xmax && row >= existing.ymin && row <= existing.ymax) {
          d.baseRange = existing;
          sheet._x = existing.xmin;
          sheet._y = existing.ymin;
          sheet.rangeEnd = { x: existing.xmax, y: existing.ymax };
          sheet.refreshSelection(false);
        } else {
          sheet.moveCursor(col, row, { extend: Boolean(event.shiftKey), scroll: false });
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
        d.target.dragTo(event, sheet);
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
        d.target.startDrag(sheet);
      }
    }, { passive: false, signal });

    document.addEventListener('touchmove', (event) => {
      if (d.target instanceof Scroller) {
        event.preventDefault();
        d.target.dragTo(event, sheet);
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

  _bindSheetEvents() {
    const sheet = this.sheet;

    sheet.addEventListener('wheel', (event) => {
      if (
        sheet.isEditing &&
        event.target === sheet.inputField &&
        sheet.inputField.scrollHeight > sheet.inputField.clientHeight
      ) {
        event.stopPropagation();
        return;
      }
      this._onWheel(event);
    }, { passive: false });

    sheet.addEventListener('mouseover', (event) => {
      const d = this._drag;
      if (!d.target) return;
      const td = event.target.closest('td');
      if (!td || td.colOffset === undefined || td.rowOffset === undefined) return;

      if (d.target === 'cell') {
        const endX = Math.min(td.colOffset + sheet.baseX, sheet.maxCol);
        const rawEndY = td.rowOffset + sheet.baseY;
        const endY = Math.min(rawEndY, sheet.maxRow);
        if (td !== d.mousedownCell) d.didDrag = true;
        if (d.baseRange) {
          sheet.rangeEnd = {
            x: endX < d.baseRange.xmin ? endX : Math.max(endX, d.baseRange.xmax),
            y: endY < d.baseRange.ymin ? endY : Math.max(endY, d.baseRange.ymax),
          };
        } else {
          sheet.rangeEnd = (endX === sheet._x && endY === sheet._y) ? undefined : { x: endX, y: endY };
        }
        sheet.refreshSelection(false);
      } else if (d.target === 'colHeader' && td.colOffset >= 0) {
        d.didDrag = true;
        sheet.selectCol(sheet.x, Math.min(td.colOffset + sheet.baseX, sheet.maxCol));
      } else if (d.target === 'rowHeader' && td.rowOffset >= 0) {
        const endY = sheet.filterRows
          ? Math.min(td.rowOffset + sheet.baseY, Math.max(0, sheet.filterRows.length - 1))
          : td.rowOffset + sheet.baseY;
        d.didDrag = true;
        sheet.selectRow(sheet.y, endY);
      }
    });

    sheet.addEventListener('dblclick', (event) => {
      const td = event.target.closest('td');
      if (!td || td.colOffset === undefined || td.rowOffset === undefined) return;
      if (td.colOffset >= 0 && td.rowOffset >= 0) {
        if (!sheet.df.lock) sheet.startEdit();
      } else if (td.rowOffset < 0 && td.colOffset >= 0) {
        const colIdx = sheet.baseX + td.colOffset;
        if (sheet.df.lock && colIdx >= sheet.df.width) return;
        sheet.expandedCol = sheet.expandedCol === colIdx ? null : colIdx;
        sheet.refresh();
      } else if (td.rowOffset < 0 && td.colOffset < 0) {
        sheet.toggleCornerLayout();
      }
    });

    sheet.addEventListener('touchstart', (event) => this._onTouchStart(event), { passive: true });
    sheet.addEventListener('touchmove', (event) => this._onTouchMove(event), { passive: false });
    sheet.addEventListener('touchend', () => this._onTouchEnd(), { passive: true });
    sheet.addEventListener('touchcancel', () => { this._touchState = null; }, { passive: true });
  }

  _onWheel(event) {
    const sheet = this.sheet;
    event.preventDefault();
    dom.contextMenu?.hide();
    if (sheet.isEditing) sheet.commitEdit();

    const now = performance.now();
    const scale = event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? (sheet.height || settings.rows) * 16 : 1);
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
        ? clamp(sheet.viewRows + step, minRows, maxRows)
        : clamp(sheet.viewRows, minRows, maxRows);
      const nextCols = event.shiftKey
        ? clamp(sheet.viewCols, minCols, maxCols)
        : clamp(sheet.viewCols + step, minCols, maxCols);

      if (nextRows === sheet.viewRows && nextCols === sheet.viewCols && settings.gridMode === 'manual') {
        return;
      }

      sheet._setManualGrid(nextRows, nextCols);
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

    const prevBaseX = sheet.baseX;
    const prevBaseY = sheet.baseY;
    sheet.baseX += stepX;
    sheet.baseY += stepY;
    if (sheet.baseX === prevBaseX) this._wheelRemX = 0;
    if (sheet.baseY === prevBaseY) this._wheelRemY = 0;
    sheet.refresh();
    sheet.refreshSelection(false);
  }

  stopInertia() {
    if (this._inertiaRafId !== null) {
      cancelAnimationFrame(this._inertiaRafId);
      this._inertiaRafId = null;
    }
  }

  _getPanCellMetrics() {
    const sheet = this.sheet;
    const firstDataRow = sheet.rows[1];
    const rowPx = Math.max(18, firstDataRow?.offsetHeight || Math.round((settings.font || 13) * 1.95));
    const headerRow = sheet.rows[0];
    let colPx = 110;
    if (headerRow && headerRow.cells.length > 1) {
      const totalW = Math.max(100, (sheet.clientWidth || 360) - (headerRow.cells[0]?.offsetWidth || 40));
      colPx = Math.max(36, totalW / Math.max(1, headerRow.cells.length - 1));
    }
    return { colPx, rowPx };
  }

  _applyPanPixels(dxPx, dyPx, state) {
    const sheet = this.sheet;
    const { colPx, rowPx } = this._getPanCellMetrics();
    state.remX += dxPx;
    state.remY += dyPx;

    const stepX = Math.trunc(state.remX / colPx);
    const stepY = Math.trunc(state.remY / rowPx);

    let movedX = false;
    let movedY = false;

    if (stepX !== 0) {
      state.remX -= stepX * colPx;
      const prevX = sheet.baseX;
      sheet.baseX = prevX + stepX;
      movedX = sheet.baseX !== prevX;
      if (!movedX) state.remX = 0;
    }

    if (stepY !== 0) {
      state.remY -= stepY * rowPx;
      const prevY = sheet.baseY;
      sheet.baseY = prevY + stepY;
      movedY = sheet.baseY !== prevY;
      if (!movedY) state.remY = 0;
    }

    if (movedX || movedY) {
      sheet.refreshSelection(false);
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
    const sheet = this.sheet;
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

      if ((sheet.baseX <= 0 && state.vx < 0) || (sheet.baseX >= sheet.maxBaseX && state.vx > 0)) {
        state.vx = 0;
      }
      if ((sheet.baseY <= 0 && state.vy < 0) || (sheet.baseY >= sheet.maxBaseY && state.vy > 0)) {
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
}
