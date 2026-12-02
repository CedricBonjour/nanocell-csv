/**
 * @file app/js/SheetOverlays.js
 * Floating top-right sheet toolbars: Find & Replace (<ui-finder>) and Column Filter (<ui-filter>).
 */

import { defineEl, bindOverlayKeys, clamp } from './utils.js';
import { dom, formatShortcut } from './state.js';
import { displayCellValue } from '../core/Dataframe.js';
import './Glyph.js';
import { NumInput } from './Control.js';
import { Notification } from './Notification.js';

const isCtrlKey = (event, key) => (event.ctrlKey || event.metaKey) && event.key.toUpperCase() === key;

class FloatingToolbar extends HTMLElement {
  constructor(sheet) {
    super();
    this.sheet = sheet;
    this.classList.add('floating-panel');
    bindOverlayKeys(this, {
      onEscape: () => this.close(),
      getFocusables: () => this.getFocusableElements(),
      ownsKeyboard: true,
    });
    this.colInput = new NumInput(1, 1, 999, 'linear', 'sm');
    this.colInput.setAttribute('aria-label', 'Column number');
    this.colInput.setAttribute('title', 'Column number');
  }

  get isOpen() { return this.classList.contains('open'); }
  get matchCase() { return this.caseBtn.active; }

  show() {
    if (this.parentNode !== dom.popupStack) dom.popupStack?.appendChild(this);
    this.classList.toggle('open', true);
    return this;
  }

  close() {
    this.classList.toggle('open', false);
    return this;
  }

  getColIndex() {
    const df = this.sheet.df;
    const colVal = Number(this.colInput.value);
    return clamp((isNaN(colVal) ? 1 : colVal) - 1, 0, df.width - 1);
  }

  updateColTitle() {
    const df = this.sheet.df;
    const colIndex = this.getColIndex();
    const headerVal = this.sheet.hasHeader ? displayCellValue(df.get(colIndex, 0)).trim() : '';
    const title = headerVal || `Column ${colIndex + 1}`;
    this.colTitle.textContent = title;
    this.colTitle.setAttribute('title', headerVal ? `Column ${colIndex + 1}: ${headerVal}` : `Column ${colIndex + 1}`);
  }

  syncColBounds(resetToActiveCol = false, colIndex = null) {
    const maxCols = Math.max(1, this.sheet.df.width);
    const prevVal = Number(this.colInput.value) || 1;
    this.colInput.min = 1;
    this.colInput.max = maxCols;
    const targetCol = (colIndex != null && colIndex >= 0) ? colIndex + 1 : (resetToActiveCol ? this.sheet.x + 1 : prevVal);
    const nextVal = clamp(targetCol, 1, maxCols);
    this.colInput.value = nextVal;
    this.updateColTitle();
    return nextVal !== prevVal;
  }

  bindColInputSync(onClampedChange) {
    const syncNow = (commitEdit = false) => {
      if (commitEdit && this.sheet.isEditing) this.sheet.commitEdit();
      if (this.syncColBounds(false)) onClampedChange();
    };
    this.addEventListener('mouseenter', () => syncNow(false));
    this.colInput.addEventListener('focusin', () => syncNow(true));
  }
}

export class FinderDialog extends FloatingToolbar {
  constructor(sheet) {
    super(sheet);
    this.matches = [];
    this.query = '';
    this.lastQuery = '';
    this.currentIndex = 0;
    this.isAdvanced = false;
    this.colEnabled = false;
    this.regexError = null;

    const toggleReplaceKey = formatShortcut({ key: 'F', ctrl: true, shift: true });
    const matchCaseKey = formatShortcut({ key: 'C', alt: true });
    const wholeCellKey = formatShortcut({ key: 'W', alt: true });
    const regexKey = formatShortcut({ key: 'R', alt: true });
    const prevKey = formatShortcut({ key: 'ENTER', shift: true });
    const replaceAllKey = formatShortcut({ key: 'A', alt: true });

    this.innerHTML = `
      <div class="finder-row">
        <ui-glyph icon="arrow_right" class="finder-toggle-btn" title="Toggle Replace (${toggleReplaceKey})"></ui-glyph>
        <ui-input class="find-box" placeholder="Find" label="Find term" badge="No match"></ui-input>
        <div class="btn-group">
          <ui-glyph icon="arrow_up" class="prev-btn" title="Previous Match (${prevKey})"></ui-glyph>
          <ui-glyph icon="arrow_down" class="next-btn" title="Next Match (Enter)"></ui-glyph>
          <ui-glyph icon="off" class="close-btn" variant="close" title="Close (Escape)"></ui-glyph>
        </div>
      </div>
      <div class="finder-row replace-row hidden">
        <div class="glyph-spacer"></div>
        <ui-input class="replace-box" placeholder="Replace" label="Replace term"></ui-input>
        <div class="btn-group">
          <ui-glyph icon="find_replace" class="replace-all-btn" variant="accept" title="Replace All (${replaceAllKey})"></ui-glyph>
        </div>
      </div>
      <div class="finder-row col-row col-disabled hidden">
        <div class="glyph-spacer"></div>
        <ui-glyph icon="checkbox_off" class="col-toggle-btn" title="Search in column only"></ui-glyph>
        <span class="filter-col-title truncate" title="Selected column header"></span>
      </div>
      <div class="finder-row finder-options-row hidden">
        <div class="glyph-spacer"></div>
        <span class="finder-error truncate hidden" role="alert"></span>
        <div class="btn-group">
          <ui-glyph icon="match_case" class="case-btn" title="Match Case (${matchCaseKey})" toggle></ui-glyph>
          <ui-glyph icon="match_whole_cell" class="whole-cell-btn" title="Match Whole Cell (${wholeCellKey})" toggle></ui-glyph>
          <ui-glyph icon="regex" class="regex-btn" title="Use Regular Expression (${regexKey})" toggle></ui-glyph>
        </div>
      </div>
    `;

    this.findBox = this.querySelector('.find-box');
    this.replaceBox = this.querySelector('.replace-box');
    this.findInput = this.findBox.inputEl;
    this.replaceInput = this.replaceBox.inputEl;
    this.matchBadge = this.findBox.badgeEl;
    this.optionsRow = this.querySelector('.finder-options-row');
    this.caseBtn = this.querySelector('.case-btn');
    this.wholeCellBtn = this.querySelector('.whole-cell-btn');
    this.regexBtn = this.querySelector('.regex-btn');
    this.errorEl = this.querySelector('.finder-error');
    this.toggleBtn = this.querySelector('.finder-toggle-btn');
    this.prevBtn = this.querySelector('.prev-btn');
    this.nextBtn = this.querySelector('.next-btn');
    this.closeBtn = this.querySelector('.close-btn');
    this.replaceRow = this.querySelector('.replace-row');
    this.replaceBtn = this.querySelector('.replace-all-btn');
    this.colRow = this.querySelector('.col-row');
    this.colToggleBtn = this.querySelector('.col-toggle-btn');
    this.colTitle = this.querySelector('.filter-col-title');
    this.colRow.insertBefore(this.colInput, this.colToggleBtn);

    this.caseBtn.onToggle = () => this.find(true);
    this.wholeCellBtn.onToggle = () => this.find(true);
    this.regexBtn.onToggle = () => this.find(true);
    this.findInput.addEventListener('input', () => this.find());
    this.matchBadge.addEventListener('click', () => this.findNext());
    this.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? this.findPrev() : this.findNext(); }
    });
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.replaceAll(); }
    });
    const toggleCol = () => {
      if (this.sheet.isEditing) this.sheet.commitEdit();
      this.syncColBounds(false);
      this.setColEnabled(!this.colEnabled, true);
    };
    this.colToggleBtn.onClick = toggleCol;
    this.colTitle.addEventListener('click', toggleCol);
    this.bindColInputSync(() => {
      if (this.isAdvanced && this.colEnabled && this.query) this.find(true);
    });
    this.colInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? this.findPrev() : this.findNext(); }
    });
    this.colInput.addEventListener('change', () => {
      this.syncColBounds(false);
      if (!this.colEnabled) this.setColEnabled(true, false);
      this.find(true);
    });
    // Ctrl+F / Ctrl+Shift+F re-targets the finder; Alt+C/W/R/A toggle options or run Replace All.
    this.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (isCtrlKey(e, 'F')) {
        e.preventDefault();
        e.stopPropagation();
        this.sheet.find(e.shiftKey);
        return;
      }
      const isAltGraph = Boolean(e.getModifierState?.('AltGraph'));
      if (this.isAdvanced && e.altKey && !isAltGraph && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        let key = e.key.toUpperCase();
        if (e.key.length === 1 && !/^[A-Z0-9]$/.test(key)) {
          const codeMatch = /^Key([A-Z])$/.exec(e.code || '');
          if (codeMatch) key = codeMatch[1];
        }
        const toggleBtn = key === 'C'
          ? this.caseBtn
          : (key === 'W' ? this.wholeCellBtn : (key === 'R' ? this.regexBtn : null));
        if (toggleBtn) {
          e.preventDefault();
          e.stopPropagation();
          toggleBtn.click();
        } else if (key === 'A') {
          e.preventDefault();
          e.stopPropagation();
          this.replaceAll();
        }
      }
    });
    this.toggleBtn.onClick = () => this.toggleReplaceRow();
    this.prevBtn.onClick = () => this.findPrev();
    this.nextBtn.onClick = () => this.findNext();
    this.closeBtn.onClick = () => this.close();
    this.replaceBtn.onClick = () => this.replaceAll();
  }

  get matchWholeCell() { return this.wholeCellBtn.active; }
  get useRegex() { return this.regexBtn.active; }

  getFocusableElements() {
    const list = [this.toggleBtn, this.findInput, this.prevBtn, this.nextBtn, this.closeBtn];
    if (this.replaceRow && !this.replaceRow.classList.contains('hidden')) list.push(this.replaceInput, this.replaceBtn);
    if (this.colRow && !this.colRow.classList.contains('hidden')) list.push(this.colInput, this.colToggleBtn);
    if (this.optionsRow && !this.optionsRow.classList.contains('hidden')) list.push(this.caseBtn, this.wholeCellBtn, this.regexBtn);
    return list.filter(el => el && !el.disabled && !el.hidden && !el.classList.contains('hidden'));
  }

  setColEnabled(enabled, recompute = true) {
    this.colEnabled = Boolean(enabled);
    if (this.colToggleBtn) {
      this.colToggleBtn.icon = this.colEnabled ? 'checkbox_on' : 'checkbox_off';
      this.colToggleBtn.classList.toggle('checked', this.colEnabled);
      this.colToggleBtn.setAttribute('aria-checked', String(this.colEnabled));
    }
    this.colRow.classList.toggle('col-disabled', !this.colEnabled);
    if (recompute) this.find(true);
  }

  validateRegex(term = this.query) {
    if (!this.isAdvanced || !this.useRegex || !term) return null;
    const flags = this.matchCase ? 'g' : 'gi';
    try {
      new RegExp(term, flags);
      if (this.matchWholeCell) new RegExp(`^(?:${term})$`, flags);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid regular expression';
    }
  }

  getSearchQuery() {
    const df = this.sheet.df;
    const colIndex = this.getColIndex();
    const scopeRange = (this.isAdvanced && this.colEnabled && df && df.height > 0 && df.width > 0)
      ? { xmin: colIndex, xmax: colIndex, ymin: 0, ymax: df.height - 1 }
      : undefined;
    const rowIndices = this.sheet.filterRows;
    return {
      term: this.query,
      caseSensitive: this.isAdvanced && this.matchCase,
      useRegex: this.isAdvanced && this.useRegex,
      matchWholeCell: this.isAdvanced && this.matchWholeCell,
      ...(scopeRange ? { scopeRange } : {}),
      ...(rowIndices ? { rowIndices } : {}),
    };
  }

  toggleReplaceRow(show = this.replaceRow.classList.contains('hidden')) {
    const wasAdvanced = this.isAdvanced;
    this.replaceRow.classList.toggle('hidden', !show);
    this.colRow.classList.toggle('hidden', !show);
    this.optionsRow.classList.toggle('hidden', !show);
    this.toggleBtn.expanded = show;
    this.isAdvanced = Boolean(show);
    if (show && !wasAdvanced) {
      this.syncColBounds(!this.colEnabled);
    }
    if (!show) {
      const activeEl = document.activeElement;
      if (
        activeEl === this.replaceInput ||
        activeEl === this.replaceBtn ||
        activeEl === this.colToggleBtn ||
        activeEl === this.colInput ||
        this.colInput.contains(activeEl) ||
        this.optionsRow.contains(activeEl)
      ) {
        this.findInput.focus();
      }
    }
    const hasAdvancedOption = this.colEnabled || this.matchCase || this.matchWholeCell || this.useRegex;
    if (wasAdvanced !== this.isAdvanced && hasAdvancedOption && this.query) {
      this.find(true);
    }
  }

  _syncMatchView() {
    const hasError = Boolean(this.regexError);
    this.findBox.classList.toggle('is-invalid', hasError);
    this.findInput.setAttribute('aria-invalid', String(hasError));
    this.errorEl.textContent = hasError ? this.regexError : '';
    this.errorEl.title = hasError ? this.regexError : '';
    this.errorEl.classList.toggle('hidden', !hasError);
    this.replaceBtn.disabled = hasError;

    this.findBox.badge = hasError
      ? 'Invalid'
      : (this.matches.length === 0 ? 'No match' : `${this.currentIndex + 1} / ${this.matches.length}`);
    if (!hasError && this.matches.length > 0) {
      const m = this.matches[this.currentIndex];
      const viewY = this.sheet.getViewRowIndex(m.y);
      if (viewY >= 0) this.sheet.focusCell(m.x, viewY);
    }
  }

  find(forceRecompute = false) {
    const activeSheet = this.sheet;
    this.query = this.findInput.value;
    const regexError = this.validateRegex(this.query);

    if (!this.query) {
      this.regexError = null;
      this.lastQuery = '';
      this.matches = [];
      this.currentIndex = 0;
    } else if (regexError) {
      this.regexError = regexError;
      this.lastQuery = '';
      this.matches = [];
      this.currentIndex = 0;
    } else if (this.lastQuery === this.query && !forceRecompute && !this.regexError) {
      if (this.matches.length > 0) this.currentIndex = (this.currentIndex + 1) % this.matches.length;
    } else {
      this.regexError = null;
      this.lastQuery = this.query;
      this.currentIndex = 0;
      this.matches = activeSheet.df.find(this.getSearchQuery());
    }
    this._syncMatchView();
  }

  findNext() { this.find(this.query !== this.findInput.value || this.matches.length === 0); }

  findPrev() {
    if (this.query !== this.findInput.value || this.matches.length === 0) return this.find(true);
    this.currentIndex = (this.currentIndex - 1 + this.matches.length) % this.matches.length;
    this._syncMatchView();
  }

  replaceAll() {
    const activeSheet = this.sheet;
    if (!this.query || activeSheet.warnIfLocked('Replace')) return;
    if (this.validateRegex(this.query)) {
      this.find(true);
      return;
    }
    activeSheet.df.replaceAll(this.getSearchQuery(), this.replaceInput.value);
    activeSheet.refresh();
    activeSheet.refreshSelection(true);
    this.find(true);
  }

  reset() {
    this.close();
    this.matches = [];
    this.lastQuery = '';
    this.currentIndex = 0;
    this.regexError = null;
    this._syncMatchView();
  }

  open(prefill = '', isAdvanced = false) {
    if (!this.isOpen) {
      this.setColEnabled(false, false);
      this.syncColBounds(true);
    } else {
      this.syncColBounds(!this.colEnabled);
    }
    this.toggleReplaceRow(isAdvanced);
    if (prefill) this.findInput.value = prefill;
    this.show();
    this.findInput.focus();
    if (prefill) this.find(true);
  }
}

export class FilterDialog extends FloatingToolbar {
  constructor(sheet) {
    super(sheet);

    this.innerHTML = `
      <div class="finder-row">
        <ui-input class="filter-box" placeholder="Filter column..." label="Filter text"></ui-input>
      </div>
      <div class="finder-row filter-bottom-row">
        <span class="filter-col-title truncate" title="Selected column header"></span>
        <div class="btn-group">
          <ui-glyph icon="match_case" class="case-btn" title="Match Case" toggle></ui-glyph>
          <ui-glyph icon="on" class="apply-btn" variant="accept" title="Apply Filter (Enter)"></ui-glyph>
          <ui-glyph icon="off" class="close-btn" variant="close" title="Close (Escape)"></ui-glyph>
        </div>
      </div>
    `;

    this.firstElementChild.prepend(this.colInput);

    this.colTitle = this.querySelector('.filter-col-title');
    this.filterBox = this.querySelector('.filter-box');
    this.filterInput = this.filterBox.inputEl;
    this.countBadge = this.filterBox.badgeEl;
    this.caseBtn = this.querySelector('.case-btn');
    this.applyBtn = this.querySelector('.apply-btn');
    this.closeBtn = this.querySelector('.close-btn');

    this.caseBtn.onToggle = () => { if (this.filterInput.value) this.applyFilter(); };
    // Ctrl+Q toggles the filter: inside the toolbar it closes it.
    this.addEventListener('keydown', (e) => {
      if (!isCtrlKey(e, 'Q')) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    });
    this.applyBtn.onClick = () => this.applyFilter();
    this.closeBtn.onClick = () => this.close();

    const handleEnter = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.applyFilter(); }
    };

    this.filterInput.addEventListener('keydown', handleEnter);
    this.filterInput.addEventListener('input', () => {
      if (!this.filterInput.value) {
        if (this.sheet.filterRows !== null) this.applyFilter();
        else this.filterBox.badge = '';
      }
    });
    this.colInput.addEventListener('keydown', handleEnter);
    this.bindColInputSync(() => {
      if (this.filterInput.value) this.applyFilter();
    });
    this.colInput.addEventListener('change', () => {
      this.syncColBounds(false);
      if (this.filterInput.value) this.applyFilter();
    });
  }

  getFocusableElements() {
    return [this.colInput, this.filterInput, this.caseBtn, this.applyBtn, this.closeBtn]
      .filter(el => el && !el.disabled && !el.hidden);
  }

  open(colIndex) {
    const activeSheet = this.sheet;
    if (activeSheet.viewOnly) {
      return Notification.warning('Filter is not available in Fast Preview mode.', 'Filter');
    }
    if (activeSheet.isLoading) {
      return Notification.warning('File is still loading. Please wait until loading finishes.', 'Filter');
    }
    if (activeSheet.isEditing) activeSheet.commitEdit();

    this.syncColBounds(true, colIndex);
    this.show();
    activeSheet.syncLock();
    activeSheet.updateFooter();
    if (activeSheet.filterRows === null) this.filterBox.badge = '';
    this.filterInput.focus();
    this.filterInput.select();
  }

  close({ silent = false } = {}) {
    super.close();
    this.filterBox.badge = '';
    if (silent) return;
    const activeSheet = this.sheet;
    if (activeSheet) {
      activeSheet.clearFilter();
      activeSheet.syncLock();
      activeSheet.refresh();
      activeSheet.refreshSelection(true);
    }
  }

  applyFilter() {
    const activeSheet = this.sheet;
    this.updateColTitle();
    activeSheet.setFilter(this.getColIndex(), this.filterInput.value, this.matchCase);
    if (activeSheet.filterRows === null) {
      this.filterBox.badge = '';
    } else {
      const totalDataRows = activeSheet.df.height - (activeSheet.hasHeader ? 1 : 0);
      this.filterBox.badge = `${activeSheet.filterRows.length} / ${Math.max(1, totalDataRows)}`;
    }
  }
}

defineEl('ui-finder', FinderDialog);
defineEl('ui-filter', FilterDialog);
