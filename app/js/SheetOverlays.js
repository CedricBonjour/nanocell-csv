/**
 * @file app/js/SheetOverlays.js
 * Floating top-right sheet toolbar: Find & Replace (<ui-finder>).
 */

import { defineEl, bindOverlayKeys, getFocusableElements, isImeComposing, resolveAltKey } from './utils.js';
import { dom } from './state.js';
import { formatShortcut } from './platform.js';
import './Glyph.js';
import { ListInput } from './Control.js';

const ALL_COLS_VALUE = 'all';
const isCtrlKey = (event, key) => (event.ctrlKey || event.metaKey) && event.key.toUpperCase() === key;

export class FinderDialog extends HTMLElement {
  constructor(sheet) {
    super();
    this.sheet = sheet;
    this.matches = [];
    this.query = '';
    this.lastQuery = '';
    this.currentIndex = 0;
    this.isAdvanced = false;
    this.regexError = null;
    this._colOptionsKey = '';

    this.classList.add('floating-panel');
    bindOverlayKeys(this, {
      onEscape: () => this.close(),
      getFocusables: () => getFocusableElements(this),
      ownsKeyboard: true,
    });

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
          <ui-glyph icon="arrow_left" class="prev-btn" title="Previous Match (${prevKey})"></ui-glyph>
          <ui-glyph icon="arrow_right" class="next-btn" title="Next Match (Enter)"></ui-glyph>
          <ui-glyph icon="off" class="close-btn" variant="reject" title="Close (Escape)"></ui-glyph>
        </div>
      </div>
      <div class="finder-row replace-row" hidden>
        <div class="glyph-spacer"></div>
        <ui-input class="replace-box" placeholder="Replace" label="Replace term"></ui-input>
        <div class="btn-group">
          <ui-glyph icon="find_replace" class="replace-all-btn" title="Replace All (${replaceAllKey})"></ui-glyph>
        </div>
      </div>
      <div class="finder-row col-row" hidden>
        <div class="glyph-spacer"></div>
      </div>
      <div class="finder-row finder-options-row" hidden>
        <div class="glyph-spacer"></div>
        <span class="finder-error truncate" hidden role="alert"></span>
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

    this.colSelect = new ListInput([{ value: ALL_COLS_VALUE, label: 'Everywhere' }], 'sm');
    this.colSelect.classList.add('finder-col-select');
    this.colSelect.setAttribute('aria-label', 'Search scope');
    this.colSelect.setAttribute('title', 'Search scope');
    this.colRow.appendChild(this.colSelect);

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
    this.colSelect.addEventListener('focusin', () => {
      if (this.sheet.isEditing) this.sheet.commitEdit();
      if (this.syncColBounds(false) && this.isAdvanced && this.query) this.find(true);
    });
    this.colSelect.addEventListener('change', () => {
      this.find(true);
    });
    // Ctrl+F / Ctrl+Shift+F re-targets the finder; Alt+C/W/R/A toggle options or run Replace All.
    this.addEventListener('keydown', (e) => {
      if (isImeComposing(e)) return;
      if (isCtrlKey(e, 'F')) {
        e.preventDefault();
        e.stopPropagation();
        this.sheet.find(e.shiftKey);
        return;
      }
      const isAltGraph = Boolean(e.getModifierState?.('AltGraph'));
      if (this.isAdvanced && e.altKey && !isAltGraph && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const key = resolveAltKey(e);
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

  get isOpen() { return this.hasAttribute('open'); }
  get matchCase() { return this.caseBtn.active; }
  get matchWholeCell() { return this.wholeCellBtn.active; }
  get useRegex() { return this.regexBtn.active; }

  show() {
    if (this.parentNode !== dom.popupStack) dom.popupStack?.appendChild(this);
    this.toggleAttribute('open', true);
    return this;
  }

  close() {
    this.colSelect.closeDropdown();
    this.toggleAttribute('open', false);
    return this;
  }

  getSelectedColIndex() {
    const val = this.colSelect.value;
    if (!val || val === ALL_COLS_VALUE) return null;
    const idx = Number(val);
    const width = this.sheet.df?.width || 0;
    return Number.isInteger(idx) && idx >= 0 && idx < width ? idx : null;
  }

  _buildColOptions() {
    const colOpts = this.sheet.getColumnOptions();
    const opts = [{ value: ALL_COLS_VALUE, label: 'Everywhere' }, ...colOpts];
    const key = [colOpts.length, this.sheet.hasHeader ? 1 : 0, ...colOpts.map(o => o.label)].join('\x1f');
    return { opts, key };
  }

  syncColBounds(resetToDefault = false) {
    const prevVal = this.colSelect.value ?? ALL_COLS_VALUE;
    const { opts, key } = this._buildColOptions();
    if (key !== this._colOptionsKey) {
      this._colOptionsKey = key;
      this.colSelect.setOptions(opts);
    }
    if (resetToDefault) {
      this.colSelect.value = ALL_COLS_VALUE;
    } else if (prevVal !== ALL_COLS_VALUE) {
      const idx = Number(prevVal);
      const maxCols = this.sheet.df?.width || 0;
      this.colSelect.value = (Number.isInteger(idx) && idx >= 0 && idx < maxCols)
        ? String(idx)
        : ALL_COLS_VALUE;
    }
    return this.colSelect.value !== prevVal;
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
    const colIndex = this.isAdvanced ? this.getSelectedColIndex() : null;
    const scopeRange = (colIndex !== null && df && df.height > 0 && df.width > 0)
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

  toggleReplaceRow(show = this.replaceRow.hidden) {
    const wasAdvanced = this.isAdvanced;
    this.replaceRow.hidden = !show;
    this.colRow.hidden = !show;
    this.optionsRow.hidden = !show;
    this.toggleBtn.expanded = show;
    this.isAdvanced = Boolean(show);
    if (show && !wasAdvanced) {
      this.syncColBounds(false);
    }
    if (!show) {
      this.colSelect.closeDropdown();
      const activeEl = document.activeElement;
      if (
        activeEl === this.replaceInput ||
        activeEl === this.replaceBtn ||
        activeEl === this.colSelect ||
        this.colSelect.contains(activeEl) ||
        this.optionsRow.contains(activeEl)
      ) {
        this.findInput.focus();
      }
    }
    const hasAdvancedOption = this.getSelectedColIndex() !== null || this.matchCase || this.matchWholeCell || this.useRegex;
    if (wasAdvanced !== this.isAdvanced && hasAdvancedOption && this.query) {
      this.find(true);
    }
  }

  _syncMatchView() {
    const hasError = Boolean(this.regexError);
    this.findInput.setAttribute('aria-invalid', String(hasError));
    this.errorEl.textContent = hasError ? this.regexError : '';
    this.errorEl.title = hasError ? this.regexError : '';
    this.errorEl.hidden = !hasError;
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
    this._colOptionsKey = '';
    this.colSelect.value = ALL_COLS_VALUE;
    this._syncMatchView();
  }

  open(prefill = '', isAdvanced = false) {
    this.syncColBounds(!this.isOpen);
    this.toggleReplaceRow(isAdvanced);
    if (prefill) this.findInput.value = prefill;
    this.show();
    this.findInput.focus();
    if (prefill) this.find(true);
  }
}

defineEl('ui-finder', FinderDialog);
