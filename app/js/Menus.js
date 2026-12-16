/**
 * @file app/js/Menus.js
 * App-runtime-free UI menu & list widgets shared between /app/ and /web/:
 * - <ui-command-palette> (CommandPalette)
 * - <ui-cmenu> (ContextMenu)
 * - renderRuleCardsHtml() for validation rule lists
 */

import { defineEl, bindOverlayKeys, ModalCoordinator, escapeHtml, fuzzyScore, clamp } from './utils.js';
import { Glyph } from './Glyph.js';
import { formatShortcut } from './platform.js';
import { FORMAT_MENU_RULES, formatRuleLabel, formatRuleMenuLabel, formatRuleDescription } from '../core/catalog.ts';

export function renderRuleCardsHtml(rules, { ruleOptions, showArrow = true, showDesc = true } = {}) {
  return rules.map(rule => `
    <div class="validation-rule-card" data-rule-id="${rule.id}">
      <ui-glyph icon="${rule.icon}" variant="static"></ui-glyph>
      <div class="validation-rule-body">
        <div class="validation-rule-title truncate">${escapeHtml(formatRuleLabel(rule, ruleOptions))}</div>
        ${showDesc ? `<div class="validation-rule-desc">${escapeHtml(formatRuleDescription(rule, ruleOptions))}</div>` : ''}
      </div>
      ${showArrow ? '<ui-glyph icon="arrow_right" variant="static" class="glyph-dim"></ui-glyph>' : ''}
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
          <ui-glyph icon="off" variant="reject" class="cmd-palette-close" title="Close (Esc)"></ui-glyph>
        </div>
        <ul class="cmd-palette-list" role="listbox"></ul>
      </div>
    `;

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

  get isOpen() { return this.hasAttribute('open'); }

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
    if (prevEl) prevEl.setAttribute('aria-selected', 'false');
    this.selectedIndex = index;
    const currentEl = this.listEl.children[index];
    if (currentEl) {
      currentEl.setAttribute('aria-selected', 'true');
      if (scrollIntoView) this._scrollOptionIntoView(currentEl);
    }
  }

  renderList() {
    if (this.filteredCommands.length === 0) {
      this.listEl.innerHTML = '<li class="empty-state">No matching commands</li>';
      return;
    }

    this.listEl.innerHTML = '';
    this.filteredCommands.forEach((cmd, idx) => {
      const li = document.createElement('li');
      const isSelected = idx === this.selectedIndex;
      li.className = 'cmd-palette-item';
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
    if (!this.inline) ModalCoordinator.activate(this);
    this.toggleAttribute('open', true);
    this.inputEl.value = '';
    this.filterCommands();
    setTimeout(() => this.inputEl.focus(), 10);
  }

  close() {
    if (this.inline || !this.isOpen) return;
    this.toggleAttribute('open', false);
    ModalCoordinator.deactivate(this);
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
      { id: 'copyTsv', icon: 'tsv_file', title: 'Copy as TSV', shortcutCommand: { key: 'C', ctrl: true } },
      { id: 'copyHtml', icon: 'table', title: 'Copy as HTML' },
      { id: 'copyMarkdown', icon: 'md_file', title: 'Copy as Markdown' },
      { id: 'copyCsv', icon: 'csv_file', title: 'Copy as CSV' },
      { id: 'copyDistinct', icon: 'distinct', title: 'Copy Distinct Values' },
    ],
  },
  { id: 'toggleActionBar', label: 'Display action bar', actions: [{ id: 'toggleActionBar', icon: 'menu', title: 'Toggle Action Bar' }] },
  { id: 'fixTop', label: 'Header row', actions: [{ id: 'fixTop', icon: 'fix_top', title: 'Toggle Header Row' }] },
  { id: 'displayAllCols', label: 'Display all columns', actions: [{ id: 'displayAllCols', icon: 'fit_width', title: 'Display All Columns' }] },
  { id: 'filter', label: 'Filter', actions: [{ id: 'filter', icon: 'filter', title: 'Filter Column', passCol: true }] },
  {
    id: 'sort', label: 'Sort',
    actions: [
      { id: 'sortAscending', icon: 'sort', title: 'Sort Ascending', passCol: true },
      { id: 'sortDescending', icon: 'sort_reverse', title: 'Sort Descending', passCol: true },
    ],
  },
  { id: 'format', label: 'Format', actions: [{ id: 'format', icon: 'arrow_right', title: 'Format', submenu: 'format' }] },
  {
    id: 'round', label: 'Round',
    actions: [
      { id: 'integer', icon: 'integer', title: 'Round to Integer' },
      { id: 'decimal', icon: 'decimal', title: 'Round to Decimal' },
    ],
  },
  { id: 'expand', label: 'Expand', actions: [{ id: 'expand', icon: 'insert', title: 'Expand Series' }] },
  { id: 'transpose', label: 'Transpose', actions: [{ id: 'transpose', icon: 'transpose', title: 'Transpose' }] },
  { id: 'date', label: 'Today', actions: [{ id: 'date', icon: 'date', title: "Insert Today's Date" }] },
  { id: 'emptyStr', label: 'Empty string', actions: [{ id: 'emptyString', icon: 'empty_string', title: 'Set to Empty String ("")' }] },
  { id: 'clear', label: 'Clear', actions: [{ id: 'delete', icon: 'clear', title: 'Clear Selection' }] },
  {
    id: 'insert', label: 'Insert', structural: true,
    actions: [
      { id: 'insertUp', icon: 'arrow_up', title: 'Insert Row Above' },
      { id: 'insertDown', icon: 'arrow_down', title: 'Insert Row Below' },
      { id: 'insertLeft', icon: 'arrow_left', title: 'Insert Col Left' },
      { id: 'insertRight', icon: 'arrow_right', title: 'Insert Col Right' },
    ],
  },
  {
    id: 'duplicate', label: 'Duplicate', structural: true,
    actions: [
      { id: 'duplicateRow', icon: 'row', title: 'Duplicate Row' },
      { id: 'duplicateCol', icon: 'col', title: 'Duplicate Col' },
    ],
  },
  {
    id: 'shift', label: 'Shift', structural: true,
    actions: [
      { id: 'shiftUp', icon: 'arrow_up', title: 'Shift Row Up' },
      { id: 'shiftDown', icon: 'arrow_down', title: 'Shift Row Down' },
      { id: 'shiftLeft', icon: 'arrow_left', title: 'Shift Col Left' },
      { id: 'shiftRight', icon: 'arrow_right', title: 'Shift Col Right' },
    ],
  },
  {
    id: 'delete', label: 'Delete', structural: true,
    actions: [
      { id: 'deleteRow', icon: 'row', title: 'Delete Row' },
      { id: 'deleteCol', icon: 'col', title: 'Delete Col' },
    ],
  },
  {
    id: 'merge', label: 'Merge', structural: true,
    actions: [
      { id: 'mergeCols', icon: 'merge', title: 'Merge Columns', commandId: 'mergeCols' },
    ],
  },
];

export class ContextMenu extends HTMLElement {
  constructor() {
    super();
    this._commands = {};
    this.inline = false;
    this.booleanFormat = 'true/false';
    this.commaReplacement = '-';
    this.headerEl = document.createElement('div');
    this.headerEl.className = 'cmenu-header';
    this.backGlyph = new Glyph('arrow_left', {
      cls: 'cmenu-back-glyph',
      title: 'Back',
    });
    this.backGlyph.hidden = true;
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
    this.formatListEl.className = 'cmenu-list';
    this.formatListEl.hidden = true;

    this.targetCol = null;
    this.targetCols = [];
    this.formatScope = null;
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

    this.formatRows = [];
    for (const rule of FORMAT_MENU_RULES) {
      const label = formatRuleMenuLabel(rule);
      const rowEl = document.createElement('div');
      rowEl.className = 'cmenu-row single-action';
      rowEl.dataset.formatId = rule.id;

      const labelEl = document.createElement('span');
      labelEl.className = 'cmenu-label';
      labelEl.textContent = label;

      const actionsEl = document.createElement('div');
      actionsEl.className = 'cmenu-actions';
      const glyph = actionsEl.appendChild(new Glyph(rule.icon, {
        cls: 'cmenu-glyph',
        title: label,
        onClick: (e) => { e.stopPropagation(); this.runFormatItem(rule); },
      }));
      rowEl.addEventListener('click', (e) => { e.stopPropagation(); this.runFormatItem(rule); });

      rowEl.append(labelEl, actionsEl);
      this.formatListEl.appendChild(rowEl);
      this.formatRows.push({ rule, labelEl, glyph });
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
      const shortcut = formatShortcut(action.shortcutCommand || this._commands[action.id]);
      action.glyph.label = shortcut ? `${action.title} (${shortcut})` : action.title;
    }
  }

  get isOpen() { return this.hasAttribute('open'); }

  connectedCallback() {
    if (!this.headerEl.parentNode) this.append(this.headerEl, this.listEl, this.formatListEl);
    if (!this.inline) this.hide();
  }

  hide() {
    if (this.inline) return;
    this.toggleAttribute('open', false);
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
    this.backGlyph.hidden = true;
    this.headerTitleEl.textContent = this._rootHeaderText;
    this.listEl.hidden = false;
    this.formatListEl.hidden = true;
    if (this.isOpen) this._positionAtAnchor();
  }

  showFormatMenu() {
    this._view = 'format';
    this.backGlyph.hidden = false;
    this.headerTitleEl.textContent = 'Format';
    const opts = { booleanFormat: this.booleanFormat, commaReplacement: this.commaReplacement };
    for (const { rule, labelEl, glyph } of this.formatRows) {
      labelEl.textContent = formatRuleMenuLabel(rule, opts);
      glyph.label = labelEl.textContent;
    }
    this.listEl.hidden = true;
    this.formatListEl.hidden = false;
    if (this.isOpen) this._positionAtAnchor();
  }

  runAction(action) {
    if (action.submenu === 'format') {
      this.showFormatMenu();
      return;
    }
    this.hide();
    const cmd = this.commands[action.id];
    if (cmd) cmd.run?.(action.passCol ? this.targetCol : undefined);
  }

  runFormatItem(rule) {
    const scope = this.formatScope || (this.targetCols.length > 0 ? { cols: [...this.targetCols] } : null);
    this.hide();
    const cmd = this.commands[rule.cmdId];
    if (cmd && scope) cmd.run?.(scope);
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
        action.glyph.hidden = !show;
        if (show) visibleActions.push(action);
      }

      const rowVisible = visibleActions.length > 0;
      row.rowEl.hidden = !rowVisible;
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

  showContext({ header = '', items = [], targetCol = null, targetCols = [], formatScope = null, view = 'main', booleanFormat, commaReplacement, actionIcons } = {}) {
    this.targetCol = targetCol;
    this.targetCols = Array.isArray(targetCols) ? targetCols : [];
    this.formatScope = formatScope ?? (this.targetCols.length > 0 ? { cols: [...this.targetCols] } : null);
    this._rootHeaderText = header;
    if (booleanFormat !== undefined) this.booleanFormat = booleanFormat;
    if (commaReplacement !== undefined) this.commaReplacement = commaReplacement;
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
    this.toggleAttribute('open', true);
    this._anchorX = x;
    this._anchorY = y;
    this._positionAtAnchor();
  }
}

defineEl('ui-command-palette', CommandPalette);
defineEl('ui-cmenu', ContextMenu);
