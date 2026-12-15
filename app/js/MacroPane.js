/**
 * @file app/js/MacroPane.js
 * Unified macros drawer (<ui-macro-pane>): Multi-Step & Single-Step macros,
 * macro editor, and three-tier validation preview.
 */

import { getSheet, isPreserveQuotedEmpty, settings } from './state.js';
import { formatShortcut } from './platform.js';
import { defineEl, escapeHtml, clamp } from './utils.js';
import './Glyph.js';
import './Control.js';
import { renderRuleCardsHtml as buildRuleCardsHtml } from './Menus.js';
import { Notification } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';
import {
  DEFAULT_MACROS,
  formatRuleLabel,
  formatRuleDescription,
} from '../core/catalog.ts';
import {
  DataValidator,
  VALIDATION_RULES,
  VALIDATION_RULE_MAP,
  NON_VISUAL_ONLY_RE,
  summarizePrecisionLoss,
} from '../core/DataValidator.ts';
import { QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.ts';

const ITEM_HEIGHT = 44;

function promptPrecisionLoss(summary, onConfirm, onCancel) {
  const { count, sample } = summary;
  const msg = count === 1 && sample
    ? `Value "${sample.oldValue}" has 3 or more decimal places and will be rounded to "${sample.newValue}" (precision loss). Apply macro anyway?`
    : `${count} values have 3 or more decimal places${sample ? ` (e.g. "${sample.oldValue}" → "${sample.newValue}")` : ''} and will be rounded to 2 decimals (precision loss). Apply macro anyway?`;
  return new Notification(msg, {
    mode: 'choice',
    type: 'warning',
    title: 'Precision Loss Warning',
    okText: 'Apply',
    cancelText: 'Cancel',
    defaultFocus: 'cancel',
    onConfirm,
    onCancel,
  }).show();
}

function getValidationOptions(extra) {
  const base = {
    commaReplacement: settings.commaReplacement,
    booleanFormat: settings.booleanFormat,
    preserveQuotedEmpty: isPreserveQuotedEmpty(),
  };
  return extra ? { ...base, ...extra } : base;
}

function renderRuleCardsHtml(showDesc = true) {
  return buildRuleCardsHtml(VALIDATION_RULES, {
    ruleOptions: getValidationOptions(),
    showArrow: true,
    showDesc,
  });
}

export class MacroPane extends SideDrawerPane {

  constructor() {
    super();
    this.view = 'home';
    // Single-step validation preview state
    this.items = [];
    this.colItems = [];
    this.currentRule = null;
    this.currentCol = null;
    this.selectedItem = null;
    this.emptyMessage = '';
    this._currencySplitColMap = new Map();
    this._precisionLossConfirmed = false;
    // Multi-step macro editor state
    this.editingIdx = null;
    this._dragIdx = null;
    this._savingInternal = false;
    this._pendingConfirmNotice = null;
  }

  _dismissPendingConfirm() {
    if (this._pendingConfirmNotice) {
      this._pendingConfirmNotice.dismiss();
      this._pendingConfirmNotice = null;
    }
  }

  _clearValidationState() {
    this._dismissPendingConfirm();
    this.items = [];
    this.colItems = [];
    this.currentRule = null;
    this.currentCol = null;
    this.selectedItem = null;
    this.emptyMessage = '';
    this._currencySplitColMap.clear();
    this._precisionLossConfirmed = false;
  }

  close() {
    this._dismissPendingConfirm();
    this._precisionLossConfirmed = false;
    super.close();
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.renderShell(
      'Macros',
      `
        <ui-glyph icon="done_all" class="accept-all-btn" hidden title="Accept all proposed edits"></ui-glyph>
        <ui-glyph icon="macro" class="macro-header-run-btn" hidden title="Run macro"></ui-glyph>
        <ui-glyph icon="bin" variant="reject" class="macro-header-del-btn" hidden title="Delete macro"></ui-glyph>
      `,
      `
        <div class="macro-home-view">
          <div class="drawer-section" data-section="multi">
            <div class="drawer-section-header">
              <span class="drawer-label">Multi-Step</span>
              <ui-glyph icon="add" class="macro-add-btn" title="New multi-step macro"></ui-glyph>
            </div>
            <div class="validation-rules-view" id="macro-list-view"></div>
          </div>
          <div class="drawer-section" data-section="single">
            <div class="drawer-section-header">
              <span class="drawer-label">Single-Step</span>
            </div>
            <div class="validation-rules-view" id="validation-rules-view"></div>
          </div>
        </div>
        <div class="macro-edit-view" hidden>
          <div class="macro-field">
            <label class="drawer-label" for="macro-title-input">Title</label>
            <input type="text" id="macro-title-input" class="macro-input" placeholder="Macro title" />
          </div>
          <div class="macro-field">
            <label class="drawer-label" for="macro-desc-input">Description</label>
            <textarea id="macro-desc-input" class="macro-input macro-textarea" rows="4" placeholder="Macro description"></textarea>
          </div>
          <div class="drawer-section-header">
            <span class="drawer-label">Steps</span>
            <ui-glyph icon="add" class="macro-add-step-btn" title="Add step"></ui-glyph>
          </div>
          <div class="validation-columns-view macro-steps-list"></div>
        </div>
        <div class="validation-rules-view" hidden id="macro-pick-view"></div>
        <div class="validation-columns-view" hidden id="validation-columns-view"></div>
        <div class="validation-detail-view" hidden>
          <div class="validation-virtual-spacer">
            <div class="validation-virtual-content"></div>
          </div>
        </div>
      `
    );

    this.acceptAllBtn = this.querySelector('.accept-all-btn');
    this.headerRunBtn = this.querySelector('.macro-header-run-btn');
    this.headerDelBtn = this.querySelector('.macro-header-del-btn');
    this.ruleDescEl = document.createElement('div');
    this.ruleDescEl.className = 'macro-rule-desc-section';
    this.ruleDescEl.hidden = true;
    this.contentContainer.before(this.ruleDescEl);
    this.homeView = this.querySelector('.macro-home-view');
    this.addBtn = this.querySelector('.macro-add-btn');
    this.listView = this.querySelector('#macro-list-view');
    this.rulesView = this.querySelector('#validation-rules-view');
    this.editView = this.querySelector('.macro-edit-view');
    this.pickView = this.querySelector('#macro-pick-view');
    this.columnsView = this.querySelector('#validation-columns-view');
    this.detailView = this.querySelector('.validation-detail-view');
    this.virtualSpacer = this.querySelector('.validation-virtual-spacer');
    this.virtualContent = this.querySelector('.validation-virtual-content');
    this.titleInput = this.querySelector('#macro-title-input');
    this.descInput = this.querySelector('#macro-desc-input');
    this.addStepBtn = this.querySelector('.macro-add-step-btn');
    this.stepsList = this.querySelector('.macro-steps-list');

    this.acceptAllBtn.addEventListener('click', () => this.resolveScope(true));
    this.addBtn.addEventListener('click', () => this.createMacro());
    this.headerRunBtn.addEventListener('click', () => {
      if (this.editingIdx !== null) this.runMacro(this.editingIdx);
    });
    this.headerDelBtn.addEventListener('click', () => {
      if (this.editingIdx !== null) this.deleteMacro(this.editingIdx);
    });
    this.addStepBtn.addEventListener('click', () => this.showPick());

    this.contentContainer.addEventListener('scroll', () => {
      if (this.view === 'detail') this.renderVirtualWindow();
    }, { passive: true });

    const syncMetaInputs = () => this.updateCurrentMacro(current => ({
      ...current,
      title: this.titleInput.value ?? current.title,
      description: this.descInput.value ?? current.description,
    }));

    this.titleInput.addEventListener('input', syncMetaInputs);
    this.descInput.addEventListener('input', syncMetaInputs);

    this.listView.addEventListener('click', (e) => {
      const runBtn = e.target.closest('.macro-run-btn');
      if (runBtn) {
        e.stopPropagation();
        const idx = parseInt(runBtn.dataset.macroIdx, 10);
        if (!Number.isNaN(idx)) this.runMacro(idx);
        return;
      }
      const card = e.target.closest('.macro-card');
      if (card) {
        const idx = parseInt(card.dataset.macroIdx, 10);
        if (!Number.isNaN(idx)) this.showEdit(idx);
      }
    });

    this.rulesView.addEventListener('click', (e) => {
      const ruleId = e.target.closest('.validation-rule-card')?.dataset.ruleId;
      if (ruleId) this.runRule(ruleId);
    });

    this.stepsList.addEventListener('click', (e) => {
      const btn = e.target.closest('ui-glyph:not([variant="static"])');
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      const stepIdx = parseInt(btn.dataset.stepIdx, 10);
      if (Number.isNaN(stepIdx)) return;
      if (btn.classList.contains('step-up-btn')) this.moveStep(stepIdx, stepIdx - 1);
      else if (btn.classList.contains('step-down-btn')) this.moveStep(stepIdx, stepIdx + 1);
      else if (btn.classList.contains('step-del-btn')) this.removeStep(stepIdx);
    });

    const clearDragClasses = () => {
      for (const el of this.stepsList.querySelectorAll('.macro-step-card')) {
        el.classList.remove('dragging', 'drag-over', 'drag-over-above');
      }
    };

    const getDropTarget = (card, clientY) => {
      const hoveredIdx = card ? parseInt(card.dataset.stepIdx, 10) : NaN;
      if (Number.isNaN(hoveredIdx) || this._dragIdx === null || hoveredIdx === this._dragIdx) return null;
      const rect = card.getBoundingClientRect();
      const isTop = hoveredIdx === 0 && this._dragIdx > 0 && (this._dragIdx === 1 || clientY < rect.top + rect.height / 2);
      const toIdx = isTop ? 0 : (this._dragIdx < hoveredIdx ? hoveredIdx : hoveredIdx + 1);
      return toIdx !== this._dragIdx ? { card, toIdx, isTop } : null;
    };

    this.stepsList.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.macro-step-card');
      if (!card) return;
      this._dragIdx = parseInt(card.dataset.stepIdx, 10);
      card.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(this._dragIdx)); } catch {}
      }
    });

    this.stepsList.addEventListener('dragover', (e) => {
      const card = e.target.closest('.macro-step-card');
      if (!card || this._dragIdx === null) return;
      e.preventDefault();
      const target = getDropTarget(card, e.clientY);
      for (const el of this.stepsList.querySelectorAll('.macro-step-card')) {
        const match = Boolean(target && el === target.card);
        el.classList.toggle('drag-over', match && !target.isTop);
        el.classList.toggle('drag-over-above', match && target.isTop);
      }
    });

    this.stepsList.addEventListener('drop', (e) => {
      e.preventDefault();
      const target = getDropTarget(e.target.closest('.macro-step-card'), e.clientY);
      const fromIdx = this._dragIdx;
      this._dragIdx = null;
      clearDragClasses();
      if (target && fromIdx !== null) this.moveStep(fromIdx, target.toIdx);
    });

    this.stepsList.addEventListener('dragend', () => {
      this._dragIdx = null;
      clearDragClasses();
    });

    this.pickView.addEventListener('click', (e) => {
      const ruleId = e.target.closest('.validation-rule-card')?.dataset.ruleId;
      if (ruleId) this.addStep(ruleId);
    });

    this.columnsView.addEventListener('click', (e) => {
      const btn = e.target.closest('ui-glyph:not([variant="static"])');
      if (btn) {
        e.stopPropagation();
        const col = parseInt(btn.dataset.col, 10);
        if (!Number.isNaN(col)) {
          if (btn.classList.contains('col-inspect-btn')) this.showDetail(col);
          else this.resolveItems(this.getPendingItems(col), btn.variant !== 'reject');
        }
        return;
      }
      const card = e.target.closest('.validation-col-card');
      if (card) {
        const col = parseInt(card.dataset.col, 10);
        if (!Number.isNaN(col)) this.showDetail(col);
      }
    });

    this.virtualContent.addEventListener('click', (e) => {
      const card = e.target.closest('.validation-item');
      const item = card ? this.colItems[parseInt(card.dataset.idx, 10)] : null;
      if (!item) return;

      const btn = e.target.closest('ui-glyph:not([variant="static"])');
      if (btn) {
        e.stopPropagation();
        this.resolveItems([item], btn.variant !== 'reject');
        return;
      }

      if (e.target.closest('.dup-origin-link') && item.dupOfY !== undefined) {
        e.stopPropagation();
        const sheet = getSheet();
        sheet.selectRange(0, item.dupOfY, Math.max(0, sheet.df.width - 1), item.dupOfY, true);
        return;
      }

      this.handleItemClick(item, card);
    });

    this.showHome();
  }

  // --- Shared Navigation & View State ---

  toggle(section = null) {
    if (this.isOpen) {
      if (this.view === 'home') this.close();
      else this.showHome(section);
    } else {
      this.show();
      this.showHome(section);
    }
  }

  handleBack() {
    if (this.view === 'macro-pick') this.showEdit(this.editingIdx);
    else if (this.view === 'macro-edit') this.showHome();
    else if (this.view === 'detail' && !this.currentRule?.skipColumns) this.showColumns();
    else if (this.view === 'detail' || this.view === 'columns') this.showHome();
    else this.close();
  }

  setView(mode, title, { badgeCount = null, scopeLabel = '' } = {}) {
    this.view = mode;
    const isHome = mode === 'home';
    const isEdit = mode === 'macro-edit';
    const isRuleView = (mode === 'columns' || mode === 'detail') && Boolean(this.currentRule);
    const showBadge = badgeCount !== null && badgeCount >= 0;
    this.updateHeader({ title, showBack: !isHome, badgeCount, showBadge });
    this.acceptAllBtn.hidden = true;
    if (scopeLabel) this.acceptAllBtn.label = `Accept all ${scopeLabel}`;
    this.headerRunBtn.hidden = !isEdit;
    this.headerDelBtn.hidden = !isEdit;
    if (isRuleView) {
      this.ruleDescEl.textContent = formatRuleDescription(this.currentRule, getValidationOptions());
    }
    this.ruleDescEl.hidden = !isRuleView;
    this.homeView.hidden = !isHome;
    this.editView.hidden = !isEdit;
    this.pickView.hidden = mode !== 'macro-pick';
    this.columnsView.hidden = mode !== 'columns';
    this.detailView.hidden = mode !== 'detail';
    if (this.contentContainer) this.contentContainer.scrollTop = 0;
  }

  syncPendingCount(count) {
    const hasPending = count > 0;
    this.updateBadge(count, hasPending);
    this.acceptAllBtn.hidden = !hasPending;
  }

  _renderHomeLists() {
    const macros = this.getMacros();
    if (macros.length === 0) {
      this.listView.innerHTML = `<div class="empty-state">No multi-step macros configured. Click + to create one.</div>`;
    } else {
      this.listView.innerHTML = macros.map((macro, idx) => `
        <div class="validation-rule-card macro-card" data-macro-idx="${idx}">
          <ui-glyph icon="macro" class="macro-run-btn" title="Run macro" data-macro-idx="${idx}"></ui-glyph>
          <div class="validation-rule-body">
            <div class="macro-title-row">
              <span class="validation-rule-title truncate">${escapeHtml(macro.title || 'Untitled Macro')}</span>
              <span class="ui-badge">${Array.isArray(macro.steps) ? macro.steps.length : 0}</span>
            </div>
            <div class="validation-rule-desc">${escapeHtml(macro.description || '')}</div>
          </div>
        </div>
      `).join('');
    }
    this.rulesView.innerHTML = renderRuleCardsHtml(false);
  }

  showHome(section = null) {
    this.init();
    this._clearValidationState();
    this.editingIdx = null;
    this.setView('home', 'Macros');
    this._renderHomeLists();
    if (section === 'single') {
      const singleSection = this.homeView.querySelector('[data-section="single"]');
      if (singleSection) {
        requestAnimationFrame(() => singleSection.scrollIntoView({ block: 'start' }));
      }
    }
  }

  reset() {
    this._clearValidationState();
    if (this._initialized && (this.view === 'columns' || this.view === 'detail')) {
      this.showHome();
    }
  }

  syncWithSheet() {
    if (!this._initialized) return;
    if (!this.isOpen || (this.view !== 'columns' && this.view !== 'detail') || !this.currentRule) {
      this._clearValidationState();
      return;
    }
    this._dismissPendingConfirm();
    const sheet = getSheet();
    const prevCol = this.currentCol;
    const prevView = this.view;
    const { proposals } = DataValidator.runRule(sheet.df, this.currentRule.id, getValidationOptions());
    this.items = proposals || [];
    this._currencySplitColMap.clear();
    if (prevView === 'detail' && (this.currentRule.skipColumns || (prevCol !== null && prevCol < sheet.df.width))) {
      this.showDetail(this.currentRule.skipColumns ? null : prevCol);
    } else {
      this.showColumns();
    }
  }

  refreshFromSettings() {
    if (!this._initialized || this._savingInternal) return;
    if (this.view === 'home') {
      this._renderHomeLists();
    } else if (this.view === 'macro-edit' && this.editingIdx !== null) {
      const macros = this.getMacros();
      if (this.editingIdx >= 0 && this.editingIdx < macros.length) this.renderEditSteps();
      else this.showHome();
    } else if (this.view === 'macro-pick') {
      this.showPick();
    } else if (this.isOpen && (this.view === 'columns' || this.view === 'detail')) {
      if (this.currentRule?.id === 'text_commas' || this.currentRule?.id === 'booleans') {
        this.runRule(this.currentRule.id);
      }
    }
  }

  // --- Single-Step Macro (Validation Rule) Execution & Preview ---

  getColHeader(colIndex) {
    const sheet = getSheet();
    if (!sheet?.hasHeader) return `col_${colIndex + 1}`;
    return displayCellValue(sheet.df.get(colIndex, 0)).trim() || `col_${colIndex + 1}`;
  }

  getPendingItems(colIndex = null) {
    return this.items.filter(item =>
      (item.status === 'pending' || !item.status) && (colIndex === null || item.x === colIndex)
    );
  }

  getColumnGroups() {
    const groupsMap = new Map();
    for (const item of this.getPendingItems()) {
      let group = groupsMap.get(item.x);
      if (!group) {
        group = { x: item.x, header: this.getColHeader(item.x), items: [] };
        groupsMap.set(item.x, group);
      }
      group.items.push(item);
    }
    return Array.from(groupsMap.values()).sort((a, b) => a.x - b.x);
  }

  runRule(ruleId) {
    this.init();
    const sheet = getSheet();
    if (sheet.warnIfLocked('Macros')) return;

    const rule = VALIDATION_RULE_MAP.get(ruleId);
    if (!rule) return;

    this._dismissPendingConfirm();
    const { proposals, reason } = DataValidator.runRule(sheet.df, ruleId, getValidationOptions());
    if (ruleId === 'headers' && !sheet.hasHeader) {
      this.emptyMessage = `Header row is disabled for this file (press ${formatShortcut({ key: 'B', ctrl: true })} to enable).`;
    } else if (reason === 'coexistence') {
      this.emptyMessage = "Both 'dd-mm-YYYY' and 'mm-dd-YYYY' formats coexist in the file.";
    } else if (reason === 'ambiguous') {
      this.emptyMessage = 'Cannot determine date format with certainty: no date has a digit over 12.';
    } else if (ruleId === 'duplicate_rows') {
      this.emptyMessage = 'No duplicate rows left.';
    } else if (ruleId === 'empty_rows_cols') {
      this.emptyMessage = 'No empty rows or columns left.';
    } else if (ruleId === 'comment_rows_hash' || ruleId === 'comment_rows_slash') {
      this.emptyMessage = 'No comment rows left.';
    } else {
      this.emptyMessage = 'No transformations left.';
    }

    this.currentRule = rule;
    this.items = proposals || [];
    this._currencySplitColMap.clear();
    this._precisionLossConfirmed = false;
    this.show();
    if (rule.skipColumns) this.showDetail(null);
    else this.showColumns();
  }

  applyRuleToColumns(ruleId, cols) {
    return this.applyRuleToScope(ruleId, { cols, label: cols?.length === 1 ? 'column' : 'columns' });
  }

  applyRuleToScope(ruleId, scope) {
    const sheet = getSheet();
    if (!sheet || sheet.warnIfLocked('Format')) return 0;

    const rule = VALIDATION_RULE_MAP.get(ruleId);
    if (!rule || !scope) return 0;

    const hasCols = Array.isArray(scope.cols) && scope.cols.length > 0;
    const hasRange = Boolean(scope.range);
    if (!hasCols && !hasRange) {
      Notification.quick('No changes needed');
      return 0;
    }

    const scopeOpts = hasRange ? { range: scope.range } : { cols: scope.cols };
    const scopeLabel = scope.label || (hasRange ? 'selection' : 'column');

    this._dismissPendingConfirm();
    const opts = getValidationOptions(scopeOpts);
    const ruleLabel = formatRuleLabel(rule, opts);
    const { proposals, reason } = DataValidator.runRule(sheet.df, ruleId, opts);

    if (reason === 'coexistence') {
      Notification.warning(`Both 'dd-mm-YYYY' and 'mm-dd-YYYY' formats coexist in this ${scopeLabel}.`, ruleLabel, 4500);
      return 0;
    }
    if (reason === 'ambiguous') {
      Notification.warning('Cannot determine date format with certainty: no date has a digit over 12.', ruleLabel, 4500);
      return 0;
    }
    if (!proposals || proposals.length === 0) {
      Notification.quick(reason === 'no_dates' ? `No dates found in ${scopeLabel}` : 'No changes needed');
      return 0;
    }

    const applyDirect = (targetSheet, items) => {
      if (!items?.length) {
        Notification.quick('No changes needed');
        return 0;
      }
      DataValidator.applyProposals(targetSheet.df, ruleId, items, items);
      targetSheet.clampSelection(false);
      targetSheet.syncToolbarColumns?.();
      this.syncWithSheet();
      Notification.quick(`${ruleLabel}: updated ${items.length} cell${items.length === 1 ? '' : 's'}`);
      return items.length;
    };

    const loss = summarizePrecisionLoss(proposals);
    if (loss.count > 0) {
      this._pendingConfirmNotice = promptPrecisionLoss(
        loss,
        () => {
          this._pendingConfirmNotice = null;
          const liveSheet = getSheet();
          if (!liveSheet || liveSheet.warnIfLocked('Format')) return;
          const fresh = DataValidator.runRule(liveSheet.df, ruleId, getValidationOptions(scopeOpts)).proposals;
          applyDirect(liveSheet, fresh);
        },
        () => {
          this._pendingConfirmNotice = null;
          Notification.quick(`${ruleLabel}: cancelled`);
        }
      );
      return 0;
    }

    return applyDirect(sheet, proposals);
  }

  _colCardHtml(col, header, count) {
    return `
      <div class="validation-col-card" data-col="${col}">
        <div class="validation-col-info">
          <span class="validation-col-label truncate">Col ${col + 1}: ${escapeHtml(header)}</span>
          <span class="ui-badge">${count}</span>
        </div>
        <div class="btn-group">
          <ui-glyph icon="on" class="col-accept-btn" title="Accept column ${col + 1}" data-col="${col}"></ui-glyph>
          <ui-glyph icon="off" variant="reject" title="Reject column ${col + 1}" data-col="${col}"></ui-glyph>
          <ui-glyph icon="arrow_right" class="col-inspect-btn" title="Inspect individual corrections" data-col="${col}"></ui-glyph>
        </div>
      </div>
    `;
  }

  resolveScope(accept = true) {
    if (this.view === 'columns' || (this.view === 'detail' && this.currentCol === null)) {
      this.resolveItems(this.getPendingItems(), accept);
    } else if (this.view === 'detail' && this.currentCol !== null) {
      this.resolveItems(this.getPendingItems(this.currentCol), accept);
    }
  }

  showColumns() {
    this.init();
    this.currentCol = this.selectedItem = null;
    this.setView('columns', this.currentRule ? formatRuleLabel(this.currentRule, getValidationOptions()) : 'Columns', {
      scopeLabel: 'across all columns',
    });
    this.renderColumns();
  }

  renderColumns() {
    const groups = this.getColumnGroups();
    const totalPending = groups.reduce((sum, g) => sum + g.items.length, 0);
    this.syncPendingCount(totalPending);

    if (groups.length === 0) {
      this.columnsView.innerHTML = `<div class="empty-state">${escapeHtml(this.emptyMessage || 'No transformations left.')}</div>`;
      return;
    }

    this.columnsView.innerHTML = groups.map(g => this._colCardHtml(g.x, g.header, g.items.length)).join('');
  }

  showDetail(colIndex = null) {
    this.init();
    this.currentCol = colIndex;
    const title = colIndex === null
      ? (this.currentRule ? formatRuleLabel(this.currentRule, getValidationOptions()) : 'Macros')
      : `Col ${colIndex + 1}: ${this.getColHeader(colIndex)}`;
    const scopeLabel = colIndex === null
      ? (this.currentRule?.id === 'duplicate_rows'
        ? 'duplicate rows'
        : (this.currentRule?.id === 'empty_rows_cols'
          ? 'empty rows & columns'
          : (this.currentRule?.id === 'comment_rows_hash' || this.currentRule?.id === 'comment_rows_slash'
            ? 'comment rows'
            : 'corrections across sheet')))
      : `corrections in Col ${colIndex + 1}`;
    this.setView('detail', title, { scopeLabel });
    this.renderDetail();
  }

  renderDetail() {
    this.colItems = this.getPendingItems(this.currentCol);
    const hasPending = this.colItems.length > 0;
    this.syncPendingCount(this.colItems.length);

    if (!hasPending) {
      this.virtualSpacer.style.height = 'auto';
      this.virtualContent.style.transform = 'translateY(0px)';
      this.virtualContent.innerHTML = `<div class="empty-state">${escapeHtml(this.emptyMessage || 'No transformations left.')}</div>`;
      return;
    }

    this.virtualSpacer.style.height = `${this.colItems.length * ITEM_HEIGHT}px`;
    this._lastRenderStart = this._lastRenderEnd = -1;
    this.renderVirtualWindow();
  }

  resolveItems(itemsList, accept) {
    if (!itemsList?.length) return;
    if (!accept) {
      for (const item of itemsList) item.status = 'rejected';
      this._renderAfterResolve();
      return;
    }

    const sheet = getSheet();
    if (sheet.warnIfLocked('Macros')) return;

    if (!this._precisionLossConfirmed) {
      const loss = summarizePrecisionLoss(itemsList);
      if (loss.count > 0) {
        const ruleId = this.currentRule?.id;
        this._dismissPendingConfirm();
        this._pendingConfirmNotice = promptPrecisionLoss(
          loss,
          () => {
            this._pendingConfirmNotice = null;
            if (this.currentRule?.id !== ruleId) return;
            this._precisionLossConfirmed = true;
            const stillPending = itemsList.filter(item => item.status === 'pending' || !item.status);
            if (stillPending.length) this._applyAcceptedItems(stillPending);
          },
          () => {
            this._pendingConfirmNotice = null;
          }
        );
        return;
      }
    }

    this._applyAcceptedItems(itemsList);
  }

  _applyAcceptedItems(itemsList) {
    const sheet = getSheet();
    if (sheet.warnIfLocked('Macros')) return;
    DataValidator.applyProposals(sheet.df, this.currentRule.id, itemsList, this.items, this._currencySplitColMap);
    sheet.clampSelection();
    sheet.syncToolbarColumns?.();
    for (const item of itemsList) item.status = 'accepted';
    this._renderAfterResolve();
  }

  _renderAfterResolve() {
    if (this.view === 'detail') this.renderDetail();
    else if (this.view === 'columns') this.renderColumns();
  }

  renderVirtualWindow() {
    const total = this.colItems.length;
    if (total === 0) {
      this.virtualContent.innerHTML = '';
      this.virtualContent.style.transform = 'translateY(0px)';
      return;
    }

    const scrollTop = this.contentContainer ? this.contentContainer.scrollTop : 0;
    const containerHeight = this.contentContainer.clientHeight || 600;
    const startIndex = clamp(Math.floor(scrollTop / ITEM_HEIGHT), 0, total - 1);
    const endIndex = Math.min(total, Math.ceil((scrollTop + containerHeight) / ITEM_HEIGHT));
    const renderStart = Math.max(0, startIndex - 5);
    const renderEnd = Math.min(total, endIndex + 5);

    this.virtualContent.style.transform = `translateY(${renderStart * ITEM_HEIGHT}px)`;
    if (this._lastRenderStart === renderStart && this._lastRenderEnd === renderEnd && this._lastSelected === this.selectedItem) return;
    this._lastRenderStart = renderStart;
    this._lastRenderEnd = renderEnd;
    this._lastSelected = this.selectedItem;

    const renderCard = (idx, isSelected, diffHtml, acceptIcon, acceptTitle, rejectTitle) => `
      <div class="validation-item ${isSelected ? 'selected' : ''}" data-idx="${idx}">
        <div class="validation-item-diff">${diffHtml}</div>
        <div class="btn-group">
          <ui-glyph icon="${acceptIcon}" title="${acceptTitle}"></ui-glyph>
          <ui-glyph icon="off" variant="reject" title="${rejectTitle}"></ui-glyph>
        </div>
      </div>
    `;

    let html = '';
    for (let i = renderStart; i < renderEnd; i++) {
      const item = this.colItems[i];
      const selected = this.selectedItem === item;
      if (item.isRowDeletion) {
        const hasDup = item.dupOfY !== undefined;
        const originRow = (item.dupOfY ?? 0) + 1;
        const deletionLabel = item.deleteLabel || 'empty row';
        const tag = hasDup
          ? `<span class="validation-iso-tag dup-origin-link" title="Go to Row ${originRow}">dup of row ${originRow}</span>`
          : `<span class="validation-iso-tag">${escapeHtml(deletionLabel)}</span>`;
        html += renderCard(i, selected, `<span class="diff-old">Row ${item.y + 1}</span>${tag}`, 'bin', hasDup ? 'Remove duplicate row' : `Remove ${deletionLabel}`, 'Keep row');
      } else if (item.isColDeletion) {
        html += renderCard(i, selected, `<span class="diff-old">Col ${item.x + 1}</span><span class="validation-iso-tag">empty column</span>`, 'bin', 'Remove empty column', 'Keep column');
      } else {
        const diffHtml = `
          ${this.currentCol === null ? `<span class="validation-iso-tag">Col ${item.x + 1}</span>` : ''}
          <span class="diff-old truncate" title="${escapeHtml(item.oldValue)}">${this.formatValue(item.oldValue)}</span>
          <span class="diff-arrow">&rarr;</span>
          <span class="diff-new truncate" title="${escapeHtml(item.newValue)}">${this.formatValue(item.newValue)}</span>
          ${item.iso3 ? `<span class="validation-iso-tag">${escapeHtml(item.iso3)}</span>` : ''}
        `;
        html += renderCard(i, selected, diffHtml, 'on', 'Accept edit', 'Reject edit');
      }
    }
    this.virtualContent.innerHTML = html;
  }

  handleItemClick(item, cardEl) {
    this.selectedItem = item;
    for (const card of this.virtualContent.querySelectorAll('.validation-item')) {
      card.classList.toggle('selected', card === cardEl);
    }
    const sheet = getSheet();
    if (item.isRowDeletion) {
      sheet.selectRange(0, item.y, Math.max(0, sheet.df.width - 1), item.y, true);
    } else if (item.isColDeletion) {
      sheet.selectRange(item.x, 0, item.x, Math.max(0, sheet.df.height - 1), true);
    } else {
      sheet.focusCell(item.x, item.y);
    }
  }

  formatValue(value) {
    if (!value) return '<em>empty</em>';
    if (value === QUOTED_EMPTY_CELL && isPreserveQuotedEmpty()) {
      return '<span class="empty-string-badge">empty string</span>';
    }
    if (NON_VISUAL_ONLY_RE.test(value)) {
      const visible = value
        .replaceAll('\r', '\\r')
        .replaceAll('\n', '\\n')
        .replaceAll('\t', '\\t')
        .replaceAll('\u00A0', '\\u00A0')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u0000-\u001F\u007F-\u009F]/g, c => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
        .replaceAll(' ', '␣');
      return escapeHtml(visible);
    }
    return escapeHtml(value).replaceAll('\n', '\\n');
  }

  // --- Multi-Step Macro CRUD & Execution ---

  getMacros() {
    if (!Array.isArray(settings.macros)) {
      return DEFAULT_MACROS.map(m => ({ ...m, steps: [...m.steps] }));
    }
    return settings.macros;
  }

  saveMacros(macros) {
    this._savingInternal = true;
    settings.macros = macros.map(m => ({
      id: String(m.id || `macro_${Date.now()}`),
      title: String(m.title ?? ''),
      description: String(m.description ?? ''),
      steps: Array.isArray(m.steps) ? m.steps.map(String) : [],
    }));
    this._savingInternal = false;
  }

  createMacro() {
    const macros = [...this.getMacros()];
    const newMacro = {
      id: `macro_${Date.now()}`,
      title: 'New Macro',
      description: 'Custom multi-step macro',
      steps: [],
    };
    macros.push(newMacro);
    this.saveMacros(macros);
    this.showEdit(macros.length - 1);
    setTimeout(() => {
      this.titleInput.focus();
      this.titleInput.select();
    }, 0);
  }

  deleteMacro(idx) {
    const macros = [...this.getMacros()];
    if (idx < 0 || idx >= macros.length) return;
    macros.splice(idx, 1);
    this.saveMacros(macros);
    this.showHome();
  }

  showEdit(idx) {
    this.init();
    this._dismissPendingConfirm();
    const macros = this.getMacros();
    if (idx === null || idx < 0 || idx >= macros.length) return this.showHome();
    this.editingIdx = idx;
    const macro = macros[idx];
    this.setView('macro-edit', 'Edit Macro');
    this.titleInput.value = macro.title || '';
    this.descInput.value = macro.description || '';
    this.renderEditSteps();
  }

  renderEditSteps() {
    if (this.editingIdx === null) return;
    const macros = this.getMacros();
    const macro = macros[this.editingIdx];
    if (!macro) return;
    const steps = Array.isArray(macro.steps) ? macro.steps : [];

    if (steps.length === 0) {
      this.stepsList.innerHTML = `<div class="empty-state">No steps yet. Click "+" to add a single-step macro.</div>`;
      return;
    }

    const ruleOpts = getValidationOptions();
    this.stepsList.innerHTML = steps.map((stepId, stepIdx) => {
      const rule = VALIDATION_RULE_MAP.get(stepId);
      const label = rule ? formatRuleLabel(rule, ruleOpts) : stepId;
      const icon = rule ? rule.icon : 'replace';
      return `
        <div class="validation-col-card macro-step-card" draggable="true" data-step-idx="${stepIdx}">
          <div class="validation-col-info">
            <span class="ui-badge">${stepIdx + 1}</span>
            <ui-glyph icon="${icon}" variant="static"></ui-glyph>
            <span class="validation-rule-title truncate">${escapeHtml(label)}</span>
          </div>
          <div class="btn-group">
            <ui-glyph icon="arrow_up" class="step-up-btn" title="Move step up" data-step-idx="${stepIdx}" ${stepIdx === 0 ? 'disabled' : ''}></ui-glyph>
            <ui-glyph icon="arrow_down" class="step-down-btn" title="Move step down" data-step-idx="${stepIdx}" ${stepIdx === steps.length - 1 ? 'disabled' : ''}></ui-glyph>
            <ui-glyph icon="bin" variant="reject" class="step-del-btn" title="Remove step" data-step-idx="${stepIdx}"></ui-glyph>
          </div>
        </div>
      `;
    }).join('');
  }

  showPick() {
    this.init();
    if (this.editingIdx === null) return this.showHome();
    this.setView('macro-pick', 'Add Step');
    this.pickView.innerHTML = renderRuleCardsHtml();
  }

  updateCurrentMacro(mutator) {
    if (this.editingIdx === null) return false;
    const macros = [...this.getMacros()];
    const current = macros[this.editingIdx];
    if (!current) return false;
    const updated = mutator(current);
    if (!updated) return false;
    macros[this.editingIdx] = updated;
    this.saveMacros(macros);
    return true;
  }

  addStep(ruleId) {
    if (this.updateCurrentMacro(m => ({ ...m, steps: Array.isArray(m.steps) ? [...m.steps, ruleId] : [ruleId] }))) {
      this.showEdit(this.editingIdx);
    }
  }

  removeStep(stepIdx) {
    if (this.updateCurrentMacro(m => {
      if (!Array.isArray(m.steps) || stepIdx < 0 || stepIdx >= m.steps.length) return null;
      const steps = [...m.steps];
      steps.splice(stepIdx, 1);
      return { ...m, steps };
    })) {
      this.renderEditSteps();
    }
  }

  moveStep(fromIdx, toIdx) {
    if (this.updateCurrentMacro(m => {
      if (!Array.isArray(m.steps) || fromIdx < 0 || fromIdx >= m.steps.length || toIdx < 0 || toIdx >= m.steps.length || fromIdx === toIdx) return null;
      const steps = [...m.steps];
      const [moved] = steps.splice(fromIdx, 1);
      steps.splice(toIdx, 0, moved);
      return { ...m, steps };
    })) {
      this.renderEditSteps();
    }
  }

  runMacro(idx) {
    const sheet = getSheet();
    if (sheet.warnIfLocked('Macros')) return;

    const macros = this.getMacros();
    const macro = macros[idx];
    if (!macro) return;
    const steps = Array.isArray(macro.steps) ? macro.steps : [];
    if (steps.length === 0) {
      return Notification.info(`Macro "${macro.title || 'Untitled'}" has no steps.`, 'Macros');
    }

    this._dismissPendingConfirm();
    const title = macro.title || 'Macro';
    const finish = (targetSheet, totalChanges) => {
      targetSheet.clampSelection();
      this._clearValidationState();
      if (totalChanges > 0) {
        Notification.quick(`${title}: applied ${totalChanges} change${totalChanges === 1 ? '' : 's'}`);
      } else {
        Notification.quick(`${title}: no changes needed`);
      }
    };

    const res = DataValidator.executeMacro(sheet.df, steps, getValidationOptions({ abortOnPrecisionLoss: true }));
    if (res.precisionLoss) {
      this._pendingConfirmNotice = promptPrecisionLoss(
        res.precisionLoss,
        () => {
          this._pendingConfirmNotice = null;
          const liveSheet = getSheet();
          if (!liveSheet || liveSheet.warnIfLocked('Macros')) return;
          const confirmed = DataValidator.executeMacro(liveSheet.df, steps, getValidationOptions());
          finish(liveSheet, confirmed.totalChanges);
        },
        () => {
          this._pendingConfirmNotice = null;
          Notification.quick(`${title}: cancelled`);
        }
      );
      return 0;
    }

    finish(sheet, res.totalChanges);
    return res.totalChanges;
  }
}

defineEl('ui-macro-pane', MacroPane);

