/**
 * @file app/js/FilterPane.js
 * Cumulative multi-column Filter side drawer (<ui-filter-pane>) built on SideDrawerPane.
 * Read-only filter lens (C1 model) with Pause/Resume + row-preserving edit jump,
 * multi-window Extract to New Sheet, direct Export Filtered CSV, and immediate
 * single-step undoable Keep Matching / Delete Matching row actions.
 */

import { dom, getSheet, getCsvHandle, formatShortcut } from './state.js';
import { defineEl, formatThousands, clamp, isImeComposing } from './utils.js';
import { Glyph } from './Glyph.js';
import { ListInput } from './Control.js';
import { Notification } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';
import {
  FILTER_KIND_OPTIONS,
  FILTER_OP_OPTIONS,
  getDefaultOpForKind,
  inferColumnProfile,
  computeNumberHints,
  computeDateHints,
  evaluateFilters,
} from '../core/DataFilter.js';
import { isIsoDate } from '../core/catalog.js';

const INPUT_DEBOUNCE_MS = 140;
const isCtrlQ = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toUpperCase() === 'Q';

function isRuleUntouchedDraft(rule) {
  if (!rule || rule.kind === 'blank' || rule.op === 'valid' || rule.op === 'invalid') return false;
  return !(rule.value ?? '') && !(rule.min ?? '') && !(rule.max ?? '');
}

export class FilterPane extends SideDrawerPane {
  constructor() {
    super();
    this.rules = [];
    this.paused = false;
    this.lastResult = null;
    this._nextRuleId = 1;
    this._debounceTimer = null;
    this._cardMap = new Map();
    this._hintCacheKey = '';
    this._hintCache = new Map();
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.renderShell(
      'Filter',
      `
        <ui-glyph icon="edit_square" toggle class="filter-pause-btn" hidden title="Pause filters to edit sheet"></ui-glyph>
        <ui-glyph icon="clear" variant="reject" class="filter-clear-btn" hidden title="Clear all filters"></ui-glyph>
      `,
      `
        <div class="filter-pane-body">
          <div class="filter-paused-bar" hidden>
            <span class="filter-paused-text">Filters paused — sheet is editable</span>
            <button type="button" class="filter-resume-btn">Resume</button>
          </div>
          <div class="drawer-section filter-rules-section">
            <div class="drawer-section-header">
              <span class="drawer-label">Rules (AND)</span>
              <button type="button" class="drawer-btn-sm filter-add-btn">
                <ui-glyph icon="add" variant="static" size="xs"></ui-glyph>
                <span>Add</span>
              </button>
            </div>
            <div class="filter-rules-list"></div>
          </div>
        </div>
      `
    );

    this.pauseBtn = this.querySelector('.filter-pause-btn');
    this.clearBtn = this.querySelector('.filter-clear-btn');
    this.pausedBar = this.querySelector('.filter-paused-bar');
    this.resumeBtn = this.querySelector('.filter-resume-btn');
    this.addBtn = this.querySelector('.filter-add-btn');
    this.rulesListEl = this.querySelector('.filter-rules-list');

    // Sticky actions footer below scrollable contentContainer
    this.actionsFooter = document.createElement('div');
    this.actionsFooter.className = 'drawer-actions filter-actions-footer';
    this.actionsFooter.hidden = true;
    this.actionsFooter.innerHTML = `
      <button type="button" class="drawer-btn filter-edit-row-btn" hidden data-action="edit-row" title="Pause filters and jump to this row in editable mode">
        <ui-glyph icon="edit_square" variant="static" size="xs"></ui-glyph>
        <span class="filter-edit-row-label">Edit Row</span>
      </button>
      <div class="drawer-btn-row">
        <button type="button" class="drawer-btn" data-action="extract" title="Open matching rows in a new editable NanoCell window">
          <ui-glyph icon="new" variant="static" size="xs"></ui-glyph>
          <span>Extract</span>
        </button>
        <button type="button" class="drawer-btn" data-action="export" title="Save or download matching rows as a CSV file">
          <ui-glyph icon="save" variant="static" size="xs"></ui-glyph>
          <span>Export CSV</span>
        </button>
      </div>
      <div class="drawer-btn-row">
        <button type="button" class="drawer-btn" data-action="keep" title="Crop current sheet to matching rows only (undoable)">
          <ui-glyph icon="trim" variant="static" size="xs"></ui-glyph>
          <span>Keep Matching</span>
        </button>
        <button type="button" class="drawer-btn filter-delete-btn" data-action="delete" title="Delete matching rows from current sheet (undoable)">
          <ui-glyph icon="bin" variant="static" size="xs"></ui-glyph>
          <span>Delete Matching</span>
        </button>
      </div>
    `;
    this.appendChild(this.actionsFooter);

    this.editRowBtn = this.actionsFooter.querySelector('[data-action="edit-row"]');
    this.editRowLabel = this.actionsFooter.querySelector('.filter-edit-row-label');
    this.extractBtn = this.actionsFooter.querySelector('[data-action="extract"]');
    this.exportBtn = this.actionsFooter.querySelector('[data-action="export"]');
    this.keepBtn = this.actionsFooter.querySelector('[data-action="keep"]');
    this.deleteBtn = this.actionsFooter.querySelector('[data-action="delete"]');

    this.pauseBtn.onToggle = () => this.togglePause();
    this.clearBtn.onClick = () => this.clearAll();
    this.resumeBtn.addEventListener('click', () => {
      if (this.paused) this.togglePause();
    });
    this.addBtn.addEventListener('click', () => {
      const sheet = getSheet();
      this.addRule(sheet ? sheet.x : 0, { focus: true });
    });

    this.editRowBtn.addEventListener('click', () => this.editFocusedRow());
    this.extractBtn.addEventListener('click', () => this.extractToNewSheet());
    this.exportBtn.addEventListener('click', () => this.exportFilteredCsv());
    this.keepBtn.addEventListener('click', () => this.keepMatchingRows());
    this.deleteBtn.addEventListener('click', () => this.deleteMatchingRows());

    this.addEventListener('keydown', (e) => {
      if (isImeComposing(e)) return;
      if (isCtrlQ(e)) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    this.updateHeader({ title: 'Filter', showBack: false, showBadge: false });
    this._renderRulesList();
    this._syncChrome();
  }

  // --- Status & Helpers ---

  getStatus() {
    const activeRuleCount = this.lastResult?.activeRuleCount ?? 0;
    const matchCount = this.lastResult?.rowIndices ? this.lastResult.rowIndices.length : 0;
    const totalDataRows = this.lastResult?.totalDataRows ?? 0;
    const hasConfigured = activeRuleCount > 0;
    return {
      ruleCount: this.rules.length,
      activeRuleCount,
      paused: Boolean(this.paused && hasConfigured),
      active: Boolean(!this.paused && hasConfigured),
      matchCount,
      totalDataRows,
    };
  }

  _getColOptions() {
    return getSheet()?.getColumnOptions({ minCols: 1 }) || [{ value: '0', label: 'Col 1' }];
  }

  _getHintsForRule(col, kind) {
    const sheet = getSheet();
    if (!sheet?.df || (kind !== 'number' && kind !== 'date')) return {};
    const df = sheet.df;
    const verKey = `${df.width}|${df.height}|${df.historyVersion}|${sheet.hasHeader ? 1 : 0}`;
    if (verKey !== this._hintCacheKey) {
      this._hintCacheKey = verKey;
      this._hintCache.clear();
    }
    const cacheKey = `${col}:${kind}`;
    let cached = this._hintCache.get(cacheKey);
    if (!cached) {
      cached = kind === 'number' ? computeNumberHints(df, col) : computeDateHints(df, col);
      this._hintCache.set(cacheKey, cached);
    }
    return cached;
  }

  _canOpen() {
    const sheet = getSheet();
    if (!sheet) return false;
    if (sheet.viewOnly) {
      Notification.warning('Filter is not available in Fast Preview mode.', 'Filter');
      return false;
    }
    if (sheet.isIndexedReadOnly) {
      Notification.warning('Filtering requires loading the full file into memory. Click the lock icon to load in Edit mode.', 'Filter');
      return false;
    }
    if (sheet.isLoading) {
      Notification.warning('File is still loading. Please wait until loading finishes.', 'Filter');
      return false;
    }
    if (sheet.isSaving) {
      Notification.warning('File is currently saving. Please wait until saving finishes.', 'Filter');
      return false;
    }
    if (sheet.isEditing) sheet.commitEdit();
    return true;
  }

  // --- Lifecycle & Public API ---

  open(colIndex = null) {
    this.init();
    if (!this._canOpen()) return;
    const sheet = getSheet();
    const maxCol = Math.max(0, sheet.df.width - 1);
    this.show();

    if (colIndex !== null && colIndex !== undefined) {
      const targetCol = clamp(Number(colIndex) || 0, 0, maxCol);
      if (this.paused) this.paused = false;
      const existingDraft = this.rules.find(r => r.col === targetCol && r.enabled && isRuleUntouchedDraft(r));
      if (existingDraft) {
        this._evaluate({ preserveFocus: false });
        this._focusRulePrimaryInput(existingDraft.id);
      } else {
        this.addRule(targetCol, { focus: true });
      }
      return;
    }

    if (this.rules.length === 0) {
      const targetCol = clamp(sheet.x, 0, maxCol);
      this.addRule(targetCol, { focus: true });
    } else {
      this.syncColumnOptions();
      this._syncChrome();
      const firstId = this.rules[0]?.id;
      if (firstId) this._focusRulePrimaryInput(firstId);
    }
  }

  toggle() {
    this.init();
    if (this.isOpen) {
      this.close();
    } else {
      this.open(null);
    }
  }

  close() {
    if (!this._initialized) return;
    // Discard a solitary untouched draft rule so closing doesn't leave an empty stub behind
    if (this.rules.length === 1 && isRuleUntouchedDraft(this.rules[0])) {
      this.rules = [];
      this.paused = false;
      this.lastResult = null;
      this._renderRulesList();
      this._syncChrome();
    }
    super.close();
    getSheet()?._syncDormantEditor?.();
  }

  _clearRulesState() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
    this.rules = [];
    this.paused = false;
    this.lastResult = null;
  }

  reset() {
    this._clearRulesState();
    this._hintCacheKey = '';
    this._hintCache.clear();
    if (this._initialized) {
      this._renderRulesList();
      this._syncChrome();
      super.close();
    }
  }

  clearAll() {
    this._clearRulesState();
    const sheet = getSheet();
    sheet?.clearFilter({ preserveFocus: true });
    if (this._initialized) {
      this._renderRulesList();
      this._syncChrome();
    }
    sheet?.updateFooter();
  }

  togglePause({ jumpToFocused = false } = {}) {
    if (!this._initialized) return;
    const sheet = getSheet();
    if (!sheet) return;
    const hasConfigured = (this.lastResult?.activeRuleCount ?? 0) > 0;
    if (!hasConfigured && !this.paused) return;

    this.paused = !this.paused;
    if (this.paused) {
      sheet.clearFilter({ preserveFocus: true });
      this._syncChrome();
      sheet.updateFooter();
      if (jumpToFocused) {
        if (window.innerWidth <= 640) this.close();
        sheet._syncDormantEditor?.();
      }
    } else {
      if (sheet.isEditing) sheet.commitEdit();
      this._clampRulesToWidth(sheet.df.width);
      this._renderRulesList();
      this._evaluate({ preserveFocus: true });
    }
  }

  editFocusedRow() {
    if (!this.paused) {
      this.togglePause({ jumpToFocused: true });
    }
  }

  syncWithSheet() {
    if (!this._initialized || this.rules.length === 0) return;
    const sheet = getSheet();
    if (!sheet?.df) return;
    const clamped = this._clampRulesToWidth(sheet.df.width);
    this._hintCacheKey = '';
    if (clamped) {
      this._renderRulesList();
    } else {
      this.syncColumnOptions();
    }
    this._evaluate({ preserveFocus: true });
  }

  syncColumnOptions() {
    if (!this._initialized || this.rules.length === 0) return;
    const colOpts = this._getColOptions();
    for (const entry of this._cardMap.values()) {
      if (entry.colSelect) {
        entry.colSelect.setOptions(colOpts);
        entry.colSelect.value = String(entry.rule.col);
      }
    }
  }

  syncFocusedRow() {
    if (!this._initialized || !this.isOpen) return;
    const sheet = getSheet();
    const status = this.getStatus();
    if (!sheet || !status.active || status.matchCount === 0) {
      this.editRowBtn.hidden = true;
      return;
    }
    const actualY = sheet.getRowIndex(sheet.y);
    if (actualY < 0) {
      this.editRowBtn.hidden = true;
      return;
    }
    this.editRowBtn.hidden = false;
    this.editRowLabel.textContent = `Edit Row #${formatThousands(actualY + 1)}`;
  }

  refresh() {
    if (this._initialized && this.isOpen) {
      this._syncChrome();
    }
  }

  _clampRulesToWidth(width) {
    const maxCol = Math.max(0, width - 1);
    let changed = false;
    for (const rule of this.rules) {
      if (rule.col > maxCol) {
        rule.col = maxCol;
        changed = true;
      }
    }
    return changed;
  }

  // --- Rule CRUD & Evaluation ---

  addRule(colIndex = 0, { focus = false } = {}) {
    this.init();
    const sheet = getSheet();
    if (!sheet?.df) return null;
    const maxCol = Math.max(0, sheet.df.width - 1);
    const col = clamp(Number(colIndex) || 0, 0, maxCol);
    const profile = inferColumnProfile(sheet.df, col);
    const kind = profile.suggestedKind;
    const rule = {
      id: `f${this._nextRuleId++}`,
      col,
      enabled: true,
      kind,
      op: getDefaultOpForKind(kind),
      value: '',
      caseSensitive: false,
      min: '',
      max: '',
      minInclusive: true,
      maxInclusive: true,
    };
    this.rules.push(rule);
    this._renderRulesList();
    this._evaluate({ preserveFocus: false });

    const card = this._cardMap.get(rule.id)?.card;
    card?.scrollIntoView({ block: 'nearest' });
    if (focus) {
      requestAnimationFrame(() => this._focusRulePrimaryInput(rule.id));
    }
    return rule;
  }

  removeRule(ruleId) {
    const idx = this.rules.findIndex(r => r.id === ruleId);
    if (idx === -1) return;
    this.rules.splice(idx, 1);
    if (this.rules.length === 0) this.paused = false;
    this._renderRulesList();
    this._evaluate({ preserveFocus: true });
  }

  _scheduleEvaluate() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      this._evaluate({ preserveFocus: false });
    }, INPUT_DEBOUNCE_MS);
  }

  _flushEvaluate() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
    this._evaluate({ preserveFocus: false });
  }

  _evaluate({ preserveFocus = false } = {}) {
    const sheet = getSheet();
    if (!sheet?.df) return;

    const result = evaluateFilters(sheet.df, this.rules, { skipHeader: sheet.hasHeader });
    this.lastResult = result;

    if (result.activeRuleCount === 0) {
      this.paused = false;
      sheet.clearFilter({ preserveFocus });
    } else if (this.paused) {
      // Keep sheet unlocked while paused, but refresh diagnostics & counts
      sheet.clearFilter({ preserveFocus: true });
    } else {
      sheet.setFilteredRows(result.rowIndices, result.activeCols, { preserveFocus });
    }

    this._syncAllCardDiagnostics();
    this._syncChrome();
    sheet.updateFooter();
  }

  // --- C1 Smart Actions ---

  _getLiveMatchedRows() {
    const sheet = getSheet();
    if (!sheet?.df) return null;
    if (this.paused) {
      if (sheet.isEditing) sheet.commitEdit();
      this._clampRulesToWidth(sheet.df.width);
      this.lastResult = evaluateFilters(sheet.df, this.rules, { skipHeader: sheet.hasHeader });
      this._syncAllCardDiagnostics();
      this._syncChrome();
    }
    return this.lastResult?.rowIndices ?? null;
  }

  extractToNewSheet() {
    const rowIndices = this._getLiveMatchedRows();
    if (!rowIndices || rowIndices.length === 0) return;
    getCsvHandle()?.extractToNewSheet(rowIndices);
  }

  exportFilteredCsv() {
    const rowIndices = this._getLiveMatchedRows();
    if (!rowIndices || rowIndices.length === 0) return;
    getCsvHandle()?.exportFilteredCsv(rowIndices);
  }

  _mutateMatchedRows(applyFn, onZero, formatSuccess) {
    const sheet = getSheet();
    const rowIndices = this._getLiveMatchedRows();
    if (!sheet || !rowIndices || rowIndices.length === 0) return;
    if (sheet.readOnly) {
      Notification.warning('File is in Read-Only mode. Unlock the sheet before modifying rows.', 'Read-Only');
      return;
    }

    const changed = applyFn(sheet, rowIndices);
    if (changed === 0) {
      onZero();
      return;
    }

    this.rules = [];
    this.paused = false;
    this.lastResult = null;
    this._renderRulesList();
    this._syncChrome();
    sheet.updateFooter();

    const undoKey = formatShortcut({ key: 'Z', ctrl: true });
    Notification.quick(formatSuccess(changed, rowIndices.length, undoKey), 3500, 'success');
  }

  keepMatchingRows() {
    this._mutateMatchedRows(
      (sheet, rowIndices) => sheet.keepFilteredRows(rowIndices),
      () => Notification.quick('All rows already match the current filter'),
      (removed, keptCount, undoKey) =>
        `Kept ${formatThousands(keptCount)} row${keptCount === 1 ? '' : 's'}, removed ${formatThousands(removed)} (${undoKey} to undo)`
    );
  }

  deleteMatchingRows() {
    this._mutateMatchedRows(
      (sheet, rowIndices) => sheet.deleteFilteredRows(rowIndices),
      () => Notification.warning('Cannot delete every row in the sheet.', 'Delete Matching'),
      (deleted, _matched, undoKey) =>
        `Deleted ${formatThousands(deleted)} matching row${deleted === 1 ? '' : 's'} (${undoKey} to undo)`
    );
  }

  // --- DOM Rendering ---

  _renderRulesList() {
    this._cardMap.clear();
    this.rulesListEl.innerHTML = '';

    if (this.rules.length === 0) {
      this.rulesListEl.innerHTML = `
        <div class="empty-state">No filters yet. Click <strong>+ Add</strong> to filter a column.</div>
      `;
      return;
    }

    const colOpts = this._getColOptions();
    for (const rule of this.rules) {
      const entry = this._buildRuleCard(rule, colOpts);
      this._cardMap.set(rule.id, entry);
      this.rulesListEl.appendChild(entry.card);
    }
    this._syncAllCardDiagnostics();
  }

  _buildRuleCard(rule, colOpts) {
    const card = document.createElement('div');
    card.className = 'filter-rule-card';
    card.dataset.ruleId = rule.id;
    card.classList.toggle('disabled', !rule.enabled);

    // Row 1: Enable checkbox + Column selector + Remove button
    const topRow = document.createElement('div');
    topRow.className = 'filter-rule-row filter-rule-top';

    const enableGlyph = new Glyph('', {
      variant: 'checkbox',
      checked: rule.enabled,
      cls: 'filter-enable-btn',
      title: rule.enabled ? 'Disable rule' : 'Enable rule',
      onToggle: (checked) => {
        rule.enabled = checked;
        enableGlyph.label = checked ? 'Disable rule' : 'Enable rule';
        card.classList.toggle('disabled', !checked);
        this._flushEvaluate();
      },
    });

    const colSelect = new ListInput(colOpts, 'sm');
    colSelect.classList.add('filter-col-select');
    colSelect.value = String(rule.col);
    colSelect.setAttribute('aria-label', 'Filter column');

    const removeGlyph = new Glyph('off', {
      variant: 'reject',
      title: 'Remove rule',
      onClick: () => this.removeRule(rule.id),
    });

    topRow.append(enableGlyph, colSelect, removeGlyph);

    // Row 2: Kind + Operator
    const typeRow = document.createElement('div');
    typeRow.className = 'filter-rule-row filter-rule-type-row';

    const kindSelect = new ListInput([...FILTER_KIND_OPTIONS], 'sm');
    kindSelect.classList.add('filter-kind-select');
    kindSelect.value = rule.kind;
    kindSelect.setAttribute('aria-label', 'Filter type');

    const opSelect = new ListInput([...(FILTER_OP_OPTIONS[rule.kind] || [])], 'sm');
    opSelect.classList.add('filter-op-select');
    opSelect.value = rule.op;
    opSelect.setAttribute('aria-label', 'Filter operator');

    typeRow.append(kindSelect, opSelect);

    // Row 3: Dynamic value inputs
    const valueContainer = document.createElement('div');
    valueContainer.className = 'filter-rule-values';

    // Row 4: Diagnostic banner (error / warning)
    const msgEl = document.createElement('div');
    msgEl.className = 'filter-rule-msg';
    msgEl.hidden = true;

    card.append(topRow, typeRow, valueContainer, msgEl);

    const entry = { card, rule, colSelect, kindSelect, opSelect, valueContainer, msgEl, primaryInput: null };
    this._renderValueControls(entry);

    colSelect.addEventListener('change', () => {
      const nextCol = Number(colSelect.value);
      if (!Number.isNaN(nextCol) && nextCol !== rule.col) {
        rule.col = nextCol;
        if (isRuleUntouchedDraft(rule)) {
          const sheet = getSheet();
          if (sheet?.df) {
            const profile = inferColumnProfile(sheet.df, nextCol);
            if (profile.suggestedKind !== rule.kind) {
              rule.kind = profile.suggestedKind;
              rule.op = getDefaultOpForKind(rule.kind);
              kindSelect.value = rule.kind;
              opSelect.setOptions([...FILTER_OP_OPTIONS[rule.kind]]);
              opSelect.value = rule.op;
            }
          }
        }
        this._renderValueControls(entry);
        this._flushEvaluate();
      }
    });

    kindSelect.addEventListener('change', () => {
      const nextKind = kindSelect.value;
      if (nextKind && nextKind !== rule.kind) {
        rule.kind = nextKind;
        rule.op = getDefaultOpForKind(nextKind);
        rule.value = '';
        rule.min = '';
        rule.max = '';
        rule.minInclusive = true;
        rule.maxInclusive = true;
        opSelect.setOptions([...(FILTER_OP_OPTIONS[nextKind] || [])]);
        opSelect.value = rule.op;
        this._renderValueControls(entry);
        this._flushEvaluate();
      }
    });

    opSelect.addEventListener('change', () => {
      const nextOp = opSelect.value;
      if (nextOp && nextOp !== rule.op) {
        rule.op = nextOp;
        this._renderValueControls(entry);
        this._flushEvaluate();
      }
    });

    return entry;
  }

  _renderValueControls(entry) {
    const { rule, valueContainer } = entry;
    valueContainer.innerHTML = '';
    entry.primaryInput = null;

    const onEnterKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._flushEvaluate();
      }
    };

    if (rule.kind === 'blank') {
      valueContainer.hidden = true;
      return;
    }

    valueContainer.hidden = false;

    if (rule.kind === 'text') {
      const row = document.createElement('div');
      row.className = 'filter-rule-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'filter-input';
      input.value = rule.value ?? '';
      input.placeholder = rule.op === 'regex' ? 'Pattern (e.g. ^FR|DE$)' : 'Value...';
      input.setAttribute('aria-label', 'Filter text value');
      input.addEventListener('input', () => {
        rule.value = input.value;
        this._scheduleEvaluate();
      });
      input.addEventListener('keydown', onEnterKey);

      const caseBtn = new Glyph('match_case', {
        toggle: true,
        active: Boolean(rule.caseSensitive),
        title: 'Match Case',
        onToggle: (active) => {
          rule.caseSensitive = Boolean(active);
          this._flushEvaluate();
        },
      });

      row.append(input, caseBtn);
      valueContainer.appendChild(row);
      entry.primaryInput = input;
      return;
    }

    if (rule.op === 'valid' || rule.op === 'invalid') {
      const hint = document.createElement('div');
      hint.className = 'filter-rule-hint';
      if (rule.op === 'valid') {
        hint.textContent = rule.kind === 'number'
          ? 'Matches cells that are valid JS numbers.'
          : 'Matches cells that are valid yyyy-mm-dd dates.';
      } else {
        hint.textContent = rule.kind === 'number'
          ? 'Matches non-empty cells that are not JS numbers.'
          : 'Matches non-empty cells that are not yyyy-mm-dd dates.';
      }
      valueContainer.appendChild(hint);
      return;
    }

    const hints = this._getHintsForRule(rule.col, rule.kind);

    if (rule.op === 'equals') {
      const row = document.createElement('div');
      row.className = rule.kind === 'date' ? 'filter-rule-row filter-date-row' : 'filter-rule-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'filter-input';
      if (rule.kind === 'date') {
        input.placeholder = hints.minHint ? `yyyy-mm-dd (e.g. ${hints.minHint})` : 'yyyy-mm-dd';
        input.maxLength = 10;
        input.setAttribute('aria-label', 'Filter date (yyyy-mm-dd)');
      } else {
        input.inputMode = 'decimal';
        input.placeholder = hints.minHint ? `e.g. ${hints.minHint}` : 'Number...';
        input.setAttribute('aria-label', 'Filter number');
      }
      input.value = rule.value ?? '';
      input.addEventListener('input', () => {
        rule.value = input.value;
        this._scheduleEvaluate();
      });
      input.addEventListener('change', () => {
        rule.value = input.value;
        this._flushEvaluate();
      });
      input.addEventListener('keydown', onEnterKey);

      row.appendChild(input);
      if (rule.kind === 'date') {
        this._attachDatePicker(row, input, (isoDate) => {
          rule.value = isoDate;
          this._flushEvaluate();
        });
      }
      valueContainer.appendChild(row);
      entry.primaryInput = input;
      return;
    }

    // Bounds ('range' or 'outside') for 'number' or 'date'
    const isOutside = rule.op === 'outside';
    const isDate = rule.kind === 'date';
    const boundsRow = document.createElement('div');
    boundsRow.className = isDate ? 'filter-bounds-stack' : 'filter-bounds-row';

    const buildBound = (side) => {
      const isMin = side === 'min';
      const group = document.createElement('div');
      group.className = isDate ? 'filter-bound-group filter-date-row' : 'filter-bound-group';

      const opBtn = document.createElement('button');
      opBtn.type = 'button';
      opBtn.className = 'filter-bound-op';

      const syncOpBtn = () => {
        const inc = isMin ? rule.minInclusive !== false : rule.maxInclusive !== false;
        let sym;
        if (isOutside) {
          sym = isMin ? (inc ? '<' : '≤') : (inc ? '>' : '≥');
        } else {
          sym = isMin ? (inc ? '≥' : '>') : (inc ? '≤' : '<');
        }
        opBtn.textContent = sym;
        opBtn.title = `Bound operator (${sym}) — click to toggle inclusive/exclusive`;
      };
      syncOpBtn();

      opBtn.addEventListener('click', () => {
        if (isMin) rule.minInclusive = rule.minInclusive === false;
        else rule.maxInclusive = rule.maxInclusive === false;
        syncOpBtn();
        this._flushEvaluate();
      });

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'filter-input filter-bound-input';
      if (isDate) {
        input.placeholder = isMin ? 'From (yyyy-mm-dd)' : 'To (yyyy-mm-dd)';
        input.maxLength = 10;
        input.setAttribute('aria-label', isMin ? 'Start date (yyyy-mm-dd)' : 'End date (yyyy-mm-dd)');
      } else {
        input.inputMode = 'decimal';
        const hintVal = isMin ? hints.minHint : hints.maxHint;
        const baseLabel = isMin ? 'Min' : 'Max';
        input.placeholder = hintVal !== undefined ? `${baseLabel} (${hintVal})` : baseLabel;
        input.setAttribute('aria-label', isMin ? 'Lower bound' : 'Upper bound');
      }
      input.value = isMin ? (rule.min ?? '') : (rule.max ?? '');

      input.addEventListener('input', () => {
        if (isMin) rule.min = input.value;
        else rule.max = input.value;
        this._scheduleEvaluate();
      });
      input.addEventListener('change', () => {
        if (isMin) rule.min = input.value;
        else rule.max = input.value;
        this._flushEvaluate();
      });
      input.addEventListener('keydown', onEnterKey);

      group.append(opBtn, input);
      if (isDate) {
        this._attachDatePicker(group, input, (isoDate) => {
          if (isMin) rule.min = isoDate;
          else rule.max = isoDate;
          this._flushEvaluate();
        });
      }
      return { group, input };
    };

    const minBound = buildBound('min');
    const maxBound = buildBound('max');
    boundsRow.append(minBound.group, maxBound.group);
    valueContainer.appendChild(boundsRow);
    entry.primaryInput = minBound.input;

    if (isDate && (hints.minHint || hints.maxHint)) {
      const rangeHint = document.createElement('div');
      rangeHint.className = 'filter-rule-hint mono';
      rangeHint.textContent = `Column range: ${hints.minHint ?? '—'} → ${hints.maxHint ?? '—'}`;
      valueContainer.appendChild(rangeHint);
    }
  }

  _attachDatePicker(container, textInput, onPick) {
    const nativeDate = document.createElement('input');
    nativeDate.type = 'date';
    nativeDate.tabIndex = -1;
    nativeDate.setAttribute('aria-hidden', 'true');
    nativeDate.className = 'filter-native-date';
    const syncNative = () => {
      const trimmed = textInput.value.trim();
      nativeDate.value = isIsoDate(trimmed) ? trimmed : '';
    };
    syncNative();
    nativeDate.addEventListener('change', () => {
      if (!nativeDate.value) return;
      textInput.value = nativeDate.value;
      onPick(nativeDate.value);
    });
    textInput.addEventListener('input', syncNative);

    const pickerBtn = new Glyph('date', {
      cls: 'filter-date-picker-btn',
      title: 'Pick date (yyyy-mm-dd)',
      onClick: () => {
        syncNative();
        try {
          if (typeof nativeDate.showPicker === 'function') {
            nativeDate.showPicker();
            return;
          }
        } catch {}
        nativeDate.focus();
        nativeDate.click();
      },
    });
    container.append(nativeDate, pickerBtn);
  }

  _focusRulePrimaryInput(ruleId) {
    const entry = this._cardMap.get(ruleId);
    if (!entry) return;
    const target = entry.primaryInput || entry.colSelect;
    target?.focus?.();
    if (entry.primaryInput && entry.primaryInput.type === 'text') {
      entry.primaryInput.select();
    }
  }

  _syncAllCardDiagnostics() {
    const diagnostics = this.lastResult?.diagnostics;
    for (const [id, entry] of this._cardMap.entries()) {
      const diag = diagnostics?.get(id);
      const hasError = Boolean(diag?.error);
      const hasWarning = Boolean(!hasError && diag?.warning);
      entry.card.classList.toggle('has-error', hasError);
      entry.card.classList.toggle('has-warning', hasWarning);
      entry.card.classList.toggle('is-active', Boolean(diag?.active && !this.paused));

      if (hasError) {
        entry.msgEl.textContent = diag.error;
        entry.msgEl.className = 'filter-rule-msg is-error';
        entry.msgEl.hidden = false;
      } else if (hasWarning) {
        entry.msgEl.textContent = diag.warning;
        entry.msgEl.className = 'filter-rule-msg is-warning';
        entry.msgEl.hidden = false;
      } else {
        entry.msgEl.textContent = '';
        entry.msgEl.className = 'filter-rule-msg';
        entry.msgEl.hidden = true;
      }
    }
  }

  _syncChrome() {
    const sheet = getSheet();
    const status = this.getStatus();
    const hasRules = this.rules.length > 0;
    const hasConfigured = status.activeRuleCount > 0;

    // Header badge & controls
    const badgeText = hasConfigured
      ? `${formatThousands(status.matchCount)} / ${formatThousands(status.totalDataRows)}`
      : null;
    this.updateHeader({
      title: 'Filter',
      showBack: false,
      badgeCount: badgeText,
      showBadge: hasConfigured,
    });

    this.pauseBtn.hidden = !hasConfigured;
    this.pauseBtn.active = status.paused;
    this.pauseBtn.label = status.paused ? 'Resume filters' : 'Pause filters to edit sheet';
    this.clearBtn.hidden = !hasRules;
    this.pausedBar.hidden = !status.paused;

    // Sticky actions footer
    this.actionsFooter.hidden = !hasConfigured;
    if (hasConfigured) {
      const noMatches = status.matchCount === 0;
      const isReadOnly = Boolean(sheet?.readOnly);
      const totalHeight = sheet?.df?.height ?? 0;
      const hasHeader = Boolean(sheet?.hasHeader);
      const keepRemovesNone = (status.matchCount + (hasHeader ? 1 : 0)) >= totalHeight;
      const deleteRemovesAll = status.matchCount >= totalHeight;

      this.extractBtn.disabled = noMatches;
      this.extractBtn.title = noMatches
        ? 'No matching rows to extract'
        : `Open ${formatThousands(status.matchCount)} matching rows in a new NanoCell window`;

      this.exportBtn.disabled = noMatches;
      this.exportBtn.title = noMatches
        ? 'No matching rows to export'
        : `Export ${formatThousands(status.matchCount)} matching rows as CSV`;

      const resolveMutationTitle = (blocked, blockedTitle, emptyTitle, activeTitle) => {
        if (isReadOnly) return 'Unlock Read-Only mode to modify rows';
        if (noMatches) return emptyTitle;
        return blocked ? blockedTitle : activeTitle;
      };

      this.keepBtn.disabled = noMatches || isReadOnly || keepRemovesNone;
      this.keepBtn.title = resolveMutationTitle(
        keepRemovesNone,
        'All rows already match the current filter',
        'No matching rows to keep',
        `Keep only ${formatThousands(status.matchCount)} matching rows (undoable)`
      );

      this.deleteBtn.disabled = noMatches || isReadOnly || deleteRemovesAll;
      this.deleteBtn.title = resolveMutationTitle(
        deleteRemovesAll,
        'Cannot delete every row in the sheet',
        'No matching rows to delete',
        `Delete ${formatThousands(status.matchCount)} matching rows (undoable)`
      );

      this.syncFocusedRow();
    }
  }
}

defineEl('ui-filter-pane', FilterPane);
