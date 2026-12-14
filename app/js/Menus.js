/**
 * @file app/js/Menus.js
 * App-runtime-free UI menu & list widgets shared between /app/ and /web/:
 * - <ui-command-palette> (CommandPalette)
 * - <ui-cmenu> (ContextMenu)
 * - renderRuleCardsHtml() for validation rule lists
 */

import { defineEl, bindOverlayKeys, escapeHtml, fuzzyScore, clamp } from './utils.js';
import { Glyph } from './Glyph.js';
import { formatShortcut } from './platform.js';
import { formatRuleLabel, formatRuleDescription } from '../core/catalog.js';

export function renderRuleCardsHtml(rules, { pinnedIds = [], ruleOptions, showArrow = true, showDesc = true } = {}) {
  const pinnedSet = new Set(Array.isArray(pinnedIds) ? pinnedIds : []);
  const orderedRules = pinnedSet.size > 0
    ? [...rules.filter(r => pinnedSet.has(r.id)), ...rules.filter(r => !pinnedSet.has(r.id))]
    : rules;
  return orderedRules.map(rule => `
    <div class="validation-rule-card${pinnedSet.has(rule.id) ? ' pinned' : ''}" data-rule-id="${rule.id}">
      <ui-glyph icon="${rule.icon}" variant="static"></ui-glyph>
      <div class="validation-rule-body">
        <div class="validation-rule-title truncate">${escapeHtml(formatRuleLabel(rule, ruleOptions))}</div>
        ${showDesc ? `<div class="validation-rule-desc">${escapeHtml(formatRuleDescription(rule, ruleOptions))}</div>` : ''}
      </div>
      ${showArrow ? '<ui-glyph icon="arrow_right" variant="static" size="xs" class="glyph-dim"></ui-glyph>' : ''}
    </div>
  `).join('');
}

// --- Command Palette (<ui-command-palette>) ---

export class CommandPalette extends HTMLElement {
  constructor() {
    super();
    this.commands = {};
    this.selectedIndex = 0;
    this.filteredCommands = [];
    this.inline = false;
    this.filterCommand = null;
    this.onOpen = null;
    this.onClose = null;
  }

  connectedCallback() {
    if (this._initialized) return;
    this._initialized = true;

    this.setAttribute('role', 'dialog');
    this.setAttribute('aria-modal', 'true');
    this.innerHTML = `
      <div class="cmd-palette-backdrop"></div>
      <div class="cmd-palette-modal floating-panel">
        <div class="cmd-palette-header">
          <input type="text" class="cmd-palette-input" placeholder="Type a command or search..." />
          <ui-glyph icon="off" variant="close" class="cmd-palette-close" title="Close (Esc)"></ui-glyph>
        </div>
        <ul class="cmd-palette-list" role="listbox"></ul>
        <div class="cmd-palette-footer">
          <span><kbd>&uarr;</kbd><kbd>&darr;</kbd> Navigate</span>
          <span><kbd>&crarr;</kbd> Select</span>
          <span><kbd>Esc</kbd> Dismiss</span>
        </div>
      </div>
    `;
    this.classList.toggle('open', false);

    this.inputEl = this.querySelector('input');
    this.listEl = this.querySelector('.cmd-palette-list');
    this.closeBtn = this.querySelector('.cmd-palette-close');

    this.querySelector('.cmd-palette-backdrop').addEventListener('click', () => this.close());
    this.closeBtn.addEventListener('click', () => this.close());
    this.inputEl.addEventListener('input', () => this.filterCommands());
    this.handleOverlayKey = bindOverlayKeys(this, {
      onEscape: () => this.close(),
      getFocusables: () => [this.inputEl, this.closeBtn],
      resumeFocus: false,
    });
    this.addEventListener('keydown', (e) => this.handleListKeys(e));
  }

  get isOpen() { return this.classList.contains('open'); }

  getCommands() {
    const entries = Object.entries(this.commands);
    const filtered = typeof this.filterCommand === 'function'
      ? entries.filter(([id, cmd]) => this.filterCommand(id, cmd))
      : entries;
    return filtered.map(([id, cmd]) => ({
      id,
      label: cmd.label || id,
      description: cmd.description || cmd.label || id,
      shortcut: formatShortcut(cmd),
      run: cmd.run,
    }));
  }

  filterCommands() {
    const query = this.inputEl.value.trim();
    const allCommands = this.getCommands();

    this.filteredCommands = !query ? allCommands : allCommands
      .map(command => ({
        command,
        score: Math.max(fuzzyScore(query, command.description), fuzzyScore(query, command.label) * 0.95, fuzzyScore(query, command.id) * 0.9)
      }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(item => item.command);
    this.selectedIndex = 0;
    this.renderList();
  }

  _scrollOptionIntoView(el) {
    if (!el) return;
    if (!this.inline) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    const list = this.listEl;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }

  setSelectedIndex(index, scrollIntoView = true) {
    if (index < 0 || index >= this.filteredCommands.length) return;
    const prevEl = this.listEl.children[this.selectedIndex];
    if (prevEl) {
      prevEl.classList.remove('selected');
      prevEl.setAttribute('aria-selected', 'false');
    }
    this.selectedIndex = index;
    const currentEl = this.listEl.children[index];
    if (currentEl) {
      currentEl.classList.add('selected');
      currentEl.setAttribute('aria-selected', 'true');
      if (scrollIntoView) this._scrollOptionIntoView(currentEl);
    }
  }

  renderList() {
    if (this.filteredCommands.length === 0) {
      this.listEl.innerHTML = '<li class="cmd-palette-empty">No matching commands</li>';
      return;
    }

    this.listEl.innerHTML = '';
    this.filteredCommands.forEach((cmd, idx) => {
      const li = document.createElement('li');
      const isSelected = idx === this.selectedIndex;
      li.className = `cmd-palette-item ${isSelected ? 'selected' : ''}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(isSelected));
      li.setAttribute('data-index', idx);
      li.innerHTML = `
        <span class="cmd-palette-item-label">${escapeHtml(cmd.description)}</span>
        ${cmd.shortcut ? `<span class="cmd-palette-item-shortcut">${escapeHtml(cmd.shortcut)}</span>` : ''}
      `;
      li.addEventListener('mouseenter', () => this.setSelectedIndex(idx, false));
      li.addEventListener('click', () => this.executeIndex(idx));
      this.listEl.appendChild(li);
    });

    if (this.inline) this.listEl.scrollTop = 0;
    else this._scrollOptionIntoView(this.listEl.children[this.selectedIndex]);
  }

  handleListKeys(event) {
    if (event.defaultPrevented) return;
    const len = this.filteredCommands.length;
    if (event.key === 'ArrowDown' && len > 0) {
      event.preventDefault();
      this.setSelectedIndex((this.selectedIndex + 1) % len, true);
    } else if (event.key === 'ArrowUp' && len > 0) {
      event.preventDefault();
      this.setSelectedIndex((this.selectedIndex - 1 + len) % len, true);
    } else if (event.key === 'Enter' && document.activeElement !== this.closeBtn) {
      event.preventDefault();
      this.executeIndex(this.selectedIndex);
    }
  }

  executeIndex(index) {
    const item = this.filteredCommands[index];
    if (!item) return;
    this.close();
    item.run?.();
  }

  open() {
    this.onOpen?.();
    this.classList.toggle('open', true);
    this.inputEl.value = '';
    this.filterCommands();
    setTimeout(() => this.inputEl.focus(), 10);
  }

  close() {
    if (this.inline) return;
    this.classList.toggle('open', false);
    this.onClose?.();
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }
}

// --- Context Menu (<ui-cmenu>) ---

const CMENU_ROW_DEFS = [
  {
    id: 'copy', label: 'Copy',
    actions: [
      { id: 'copyTsv', icon: 'tsv_file', title: 'Copy as TSV', commandId: 'copyTsv', shortcutCommand: { key: 'C', ctrl: true } },
      { id: 'copyHtml', icon: 'table', title: 'Copy as HTML', commandId: 'copyHtml' },
      { id: 'copyMd', icon: 'md_file', title: 'Copy as Markdown', commandId: 'copyMarkdown' },
      { id: 'copyCsv', icon: 'csv_file', title: 'Copy as CSV', commandId: 'copyCsv' },
      { id: 'copyDistinct', icon: 'distinct', title: 'Copy Distinct Values', commandId: 'copyDistinct' },
    ],
  },
  { id: 'toggleActionBar', label: 'Display action bar', actions: [{ id: 'toggleActionBar', icon: 'menu', title: 'Toggle Action Bar', commandId: 'toggleActionBar' }] },
  { id: 'transpose', label: 'Transpose', actions: [{ id: 'transpose', icon: 'transpose', title: 'Transpose Sheet', commandId: 'transpose' }] },
  { id: 'fixTop', label: 'Header row', actions: [{ id: 'fixTop', icon: 'fix_top', title: 'Toggle Header Row', commandId: 'fixTop' }] },
  { id: 'displayAllCols', label: 'Display all columns', actions: [{ id: 'displayAllCols', icon: 'fit_width', title: 'Display All Columns', commandId: 'displayAllCols' }] },
  { id: 'filter', label: 'Filter', actions: [{ id: 'filter', icon: 'filter', title: 'Filter Column', commandId: 'filter', passCol: true }] },
  {
    id: 'sort', label: 'Sort',
    actions: [
      { id: 'sortAsc', icon: 'sort', title: 'Sort Ascending', commandId: 'sortAscending', passCol: true },
      { id: 'sortDesc', icon: 'sort_reverse', title: 'Sort Descending', commandId: 'sortDescending', passCol: true },
    ],
  },
  { id: 'format', label: 'Format', actions: [{ id: 'format', icon: 'arrow_right', title: 'Format Column', submenu: 'format' }] },
  {
    id: 'round', label: 'Round',
    actions: [
      { id: 'roundInt', icon: 'integer', title: 'Round to Integer', commandId: 'integer' },
      { id: 'roundDec', icon: 'decimal', title: 'Round to Decimal', commandId: 'decimal' },
    ],
  },
  { id: 'expand', label: 'Expand', actions: [{ id: 'expand', icon: 'insert', title: 'Expand Series', commandId: 'expand' }] },
  { id: 'emptyStr', label: 'Empty string', actions: [{ id: 'emptyStr', icon: 'empty_string', title: 'Set to Empty String ("")', commandId: 'emptyString' }] },
  { id: 'clear', label: 'Clear', actions: [{ id: 'clear', icon: 'clear', title: 'Clear Selection', commandId: 'delete' }] },
  {
    id: 'insert', label: 'Insert', structural: true,
    actions: [
      { id: 'insertUp', icon: 'arrow_up', title: 'Insert Row Above', commandId: 'insertUp' },
      { id: 'insertDown', icon: 'arrow_down', title: 'Insert Row Below', commandId: 'insertDown' },
      { id: 'insertLeft', icon: 'arrow_left', title: 'Insert Col Left', commandId: 'insertLeft' },
      { id: 'insertRight', icon: 'arrow_right', title: 'Insert Col Right', commandId: 'insertRight' },
    ],
  },
  {
    id: 'duplicate', label: 'Duplicate', structural: true,
    actions: [
      { id: 'duplicateRow', icon: 'row', title: 'Duplicate Row', commandId: 'duplicateRow' },
      { id: 'duplicateCol', icon: 'col', title: 'Duplicate Col', commandId: 'duplicateCol' },
    ],
  },
  {
    id: 'shift', label: 'Shift', structural: true,
    actions: [
      { id: 'shiftUp', icon: 'arrow_up', title: 'Shift Row Up', commandId: 'shiftUp' },
      { id: 'shiftDown', icon: 'arrow_down', title: 'Shift Row Down', commandId: 'shiftDown' },
      { id: 'shiftLeft', icon: 'arrow_left', title: 'Shift Col Left', commandId: 'shiftLeft' },
      { id: 'shiftRight', icon: 'arrow_right', title: 'Shift Col Right', commandId: 'shiftRight' },
    ],
  },
  {
    id: 'delete', label: 'Delete', structural: true,
    actions: [
      { id: 'deleteRow', icon: 'row', title: 'Delete Row', commandId: 'deleteRow' },
      { id: 'deleteCol', icon: 'col', title: 'Delete Col', commandId: 'deleteCol' },
    ],
  },
  {
    id: 'merge', label: 'Merge', structural: true,
    actions: [
      { id: 'mergeCols', icon: 'merge', title: 'Merge Columns', commandId: 'mergeCols' },
    ],
  },
];

const CMENU_FORMAT_ITEMS = [
  { id: 'fmtDate', label: 'Date (yyyy-mm-dd)', icon: 'date_checker', commandId: 'validateDates' },
  { id: 'fmtCurrency', label: 'Currency', icon: 'decimal', commandId: 'validateCurrencyInline' },
  { id: 'fmtCurrencySplit', label: 'Currency (Split)', icon: 'decimal', commandId: 'validateCurrencySplit' },
  { id: 'fmtNumber', label: 'Number', icon: '123', commandId: 'validateNumbers' },
  { id: 'fmtInteger', label: 'Integer', icon: 'integer', commandId: 'validateIntegers' },
  { id: 'fmtBoolean', label: 'Boolean', icon: 'true', commandId: 'validateBooleans' },
  { id: 'fmtLowercase', label: 'Lowercase', icon: 'match_case', commandId: 'validateLowercase' },
  { id: 'fmtUppercase', label: 'Uppercase', icon: 'match_case', commandId: 'validateUppercase' },
  { id: 'fmtTrim', label: 'Trim Whitespace', icon: 'trim', commandId: 'validateWhitespace' },
];

export class ContextMenu extends HTMLElement {
  constructor() {
    super();
    this._commands = {};
    this.inline = false;
    this.booleanFormat = 'true/false';
    this.headerEl = document.createElement('div');
    this.headerEl.className = 'cmenu-header';
    this.backGlyph = new Glyph('arrow_left', {
      size: 'xs',
      cls: 'cmenu-back-glyph hidden',
      title: 'Back',
    });
    this.headerTitleEl = document.createElement('span');
    this.headerTitleEl.className = 'cmenu-header-title truncate';
    this.headerEl.append(this.backGlyph, this.headerTitleEl);
    this.headerEl.addEventListener('click', (e) => {
      if (this._view === 'format') {
        e.stopPropagation();
        this.showMainMenu();
      }
    });

    this.listEl = document.createElement('div');
    this.listEl.className = 'cmenu-list';
    this.formatListEl = document.createElement('div');
    this.formatListEl.className = 'cmenu-list hidden';

    this.targetCol = null;
    this.targetCols = [];
    this._rootHeaderText = '';
    this._view = 'main';
    this._anchorX = 4;
    this._anchorY = 4;
    this.rows = [];
    this.actionMap = new Map();

    for (const def of CMENU_ROW_DEFS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'cmenu-row';
      rowEl.dataset.rowId = def.id;

      const labelEl = document.createElement('span');
      labelEl.className = 'cmenu-label';
      labelEl.textContent = def.label;

      const actionsEl = document.createElement('div');
      actionsEl.className = 'cmenu-actions';

      const actionEntries = def.actions.map((action) => {
        const glyph = new Glyph(action.icon, {
          size: 'sm',
          cls: 'cmenu-glyph',
          title: action.title,
          onClick: (e) => {
            e.stopPropagation();
            this.runAction(action);
          },
        });
        actionsEl.appendChild(glyph);
        const entry = { ...action, glyph, visible: false };
        this.actionMap.set(action.id, entry);
        return entry;
      });

      const rowEntry = { ...def, rowEl, actions: actionEntries, activeSingleAction: null };
      rowEl.addEventListener('click', (e) => {
        if (rowEntry.activeSingleAction) {
          e.stopPropagation();
          this.runAction(rowEntry.activeSingleAction);
        }
      });

      rowEl.append(labelEl, actionsEl);
      this.listEl.appendChild(rowEl);
      this.rows.push(rowEntry);
    }

    for (const item of CMENU_FORMAT_ITEMS) {
      const rowEl = document.createElement('div');
      rowEl.className = 'cmenu-row single-action';
      rowEl.dataset.formatId = item.id;

      const labelEl = document.createElement('span');
      labelEl.className = 'cmenu-label';
      labelEl.textContent = item.label;

      const actionsEl = document.createElement('div');
      actionsEl.className = 'cmenu-actions';

      const glyph = new Glyph(item.icon, {
        size: 'sm',
        cls: 'cmenu-glyph',
        title: item.label,
        onClick: (e) => {
          e.stopPropagation();
          this.runFormatItem(item);
        },
      });
      actionsEl.appendChild(glyph);
      rowEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.runFormatItem(item);
      });

      rowEl.append(labelEl, actionsEl);
      this.formatListEl.appendChild(rowEl);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', () => this.hide());
      window.addEventListener('resize', () => this.hide());
    }
  }

  get commands() { return this._commands; }
  set commands(cmds) {
    this._commands = cmds || {};
    for (const action of this.actionMap.values()) {
      const shortcut = formatShortcut(action.shortcutCommand || this._commands[action.commandId]);
      action.glyph.label = shortcut ? `${action.title} (${shortcut})` : action.title;
    }
  }

  get isOpen() { return this.classList.contains('open'); }

  connectedCallback() {
    if (!this.headerEl.parentNode) this.append(this.headerEl, this.listEl, this.formatListEl);
    if (!this.inline) this.hide();
  }

  hide() {
    if (this.inline) return;
    this.classList.toggle('open', false);
    this._view = 'main';
  }

  _positionAtAnchor() {
    if (this.inline) return;
    const menuWidth = this.offsetWidth || 180;
    const menuHeight = this.offsetHeight || 220;
    const maxLeft = Math.max(4, (window.innerWidth || 800) - menuWidth - 4);
    const maxTop = Math.max(4, (window.innerHeight || 600) - menuHeight - 4);
    this.style.left = `${clamp(this._anchorX, 4, maxLeft)}px`;
    this.style.top = `${clamp(this._anchorY, 4, maxTop)}px`;
  }

  showMainMenu() {
    this._view = 'main';
    this.headerEl.classList.remove('has-back');
    this.backGlyph.classList.add('hidden');
    this.headerTitleEl.textContent = this._rootHeaderText;
    this.listEl.classList.remove('hidden');
    this.formatListEl.classList.add('hidden');
    if (this.isOpen) this._positionAtAnchor();
  }

  showFormatMenu() {
    this._view = 'format';
    this.headerEl.classList.add('has-back');
    this.backGlyph.classList.remove('hidden');
    this.headerTitleEl.textContent = 'Format';
    const boolRowLabel = this.formatListEl.querySelector('[data-format-id="fmtBoolean"] .cmenu-label');
    if (boolRowLabel) boolRowLabel.textContent = `Boolean (${this.booleanFormat || 'true/false'})`;
    this.listEl.classList.add('hidden');
    this.formatListEl.classList.remove('hidden');
    if (this.isOpen) this._positionAtAnchor();
  }

  runAction(action) {
    if (action.submenu === 'format') {
      this.showFormatMenu();
      return;
    }
    this.hide();
    const cmd = this.commands[action.commandId];
    if (cmd) cmd.run?.(action.passCol ? this.targetCol : undefined);
  }

  runFormatItem(item) {
    const cols = [...this.targetCols];
    this.hide();
    const cmd = this.commands[item.commandId];
    if (cmd && cols.length > 0) cmd.run?.(cols);
  }

  showItems(visibleActionIds) {
    const visibleSet = new Set(visibleActionIds);
    let hasNonStructural = false;
    let firstStructuralShown = false;

    for (const row of this.rows) {
      const visibleActions = [];
      for (const action of row.actions) {
        const show = visibleSet.has(action.id);
        action.visible = show;
        action.glyph.classList.toggle('hidden', !show);
        if (show) visibleActions.push(action);
      }

      const rowVisible = visibleActions.length > 0;
      row.rowEl.classList.toggle('hidden', !rowVisible);
      row.activeSingleAction = visibleActions.length === 1 ? visibleActions[0] : null;
      row.rowEl.classList.toggle('single-action', visibleActions.length === 1);

      const showDivider = rowVisible && Boolean(row.structural) && hasNonStructural && !firstStructuralShown;
      row.rowEl.classList.toggle('cmenu-divider', showDivider);

      if (rowVisible) {
        if (row.structural) firstStructuralShown = true;
        else hasNonStructural = true;
      }
    }
  }

  showContext({ header = '', items = [], targetCol = null, targetCols = [], view = 'main', booleanFormat, actionIcons } = {}) {
    this.targetCol = targetCol;
    this.targetCols = Array.isArray(targetCols) ? targetCols : [];
    this._rootHeaderText = header;
    if (booleanFormat !== undefined) this.booleanFormat = booleanFormat;
    if (actionIcons) {
      for (const [actionId, iconName] of Object.entries(actionIcons)) {
        const entry = this.actionMap.get(actionId);
        if (entry) entry.glyph.icon = iconName;
      }
    }
    this.showItems(items);
    if (view === 'format') this.showFormatMenu();
    else this.showMainMenu();
  }

  openAtPoint(x, y) {
    this.classList.toggle('open', true);
    this._anchorX = x;
    this._anchorY = y;
    this._positionAtAnchor();
  }
}

defineEl('ui-command-palette', CommandPalette);
defineEl('ui-cmenu', ContextMenu);
