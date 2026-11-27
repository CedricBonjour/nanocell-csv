/**
 * @file app/js/AppLayout.js
 * Application shell chrome: header action bar, footer status bar & coordinate jumper,
 * command palette (<ui-command-palette>) and context menu (<ui-cmenu>).
 * AppLayout.init() fills the shared `dom` registry (state.js).
 */

import { defineEl, cycleFocus, bindOverlayKeys, escapeHtml, fuzzyScore, formatThousands, clamp, copyToClipboard } from './utils.js';
import { Glyph } from './Glyph.js';
import { dom, getSheet, getCsvHandle, pwa, formatShortcut, settings, env } from './state.js';
import { QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.js';
import { DialogManager } from './Dialogs.js';
import { Notification, triggerAppInstall } from './Notification.js';

let isEditingCoords = false;

export class AppLayout {
  static init(commands) {
    const byId = (id) => document.getElementById(id);
    Object.assign(dom, {
      header: byId('header'),
      body: document.body,
      content: byId('content'),
      mainContainer: byId('main-container'),
      popupStack: byId('popup-stack'),
      validationPane: byId('validation-pane'),
      macroPane: byId('macro-pane'),
      fileInfoPane: byId('file-info-pane'),
      dialog: byId('dialog'),
      palette: byId('palette'),
      cellDialog: byId('cell-dialog'),
      contextMenu: document.createElement('ui-cmenu'),
      footer: {
        left: byId('footer-left'),
        center: byId('footer-center'),
        right: byId('footer-right'),
        lock: byId('lock'),
      },
    });

    DialogManager.init(dom.dialog);
    dom.palette.commands = commands;
    dom.contextMenu.commands = commands;
    dom.body.appendChild(dom.contextMenu);
    initFooterEvents();
    buildMenu(commands);
  }
}

function initFooterEvents() {
  const { left, center, lock } = dom.footer;
  left.title = 'Click to jump to cell';
  left.addEventListener('click', (e) => {
    if (!e.target.closest('.coord-editor')) startCoordEdit();
  });
  center.title = 'Click to inspect or edit cell';
  center.addEventListener('click', async (e) => {
    const statEl = e.target.closest('.footer-stat[data-stat-value]');
    if (statEl) {
      e.stopPropagation();
      const { statLabel, statValue } = statEl.dataset;
      if (await copyToClipboard(statValue)) {
        Notification.quick(`Copied ${statLabel}: ${statValue}`);
      }
      return;
    }
    const csvHandle = getCsvHandle();
    if (csvHandle && csvHandle.readId > 0 && !csvHandle.isFirstChunkLoaded && !csvHandle.isReadComplete) return;
    dom.cellDialog?.open();
  });
  lock.addEventListener('click', () => getSheet()?.unlock());
}

export function startCoordEdit(sheet = getSheet()) {
  const footer = dom.footer;
  if (!sheet || isEditingCoords) return;
  isEditingCoords = true;

  const currentCol = sheet.x + 1;
  const currentRow = sheet.y + 1;

  footer.left.classList.add('editing');
  footer.left.innerHTML = `
    <span class="coord-editor">
      <input type="number" class="coord-input coord-col" min="1" value="${currentCol}" aria-label="Column" title="Column" />
      <span class="coord-sep">:</span>
      <input type="number" class="coord-input coord-row" min="1" value="${currentRow}" aria-label="Row" title="Row" />
      <ui-glyph icon="arrow_right" class="coord-go-btn" title="Go to cell (Enter)"></ui-glyph>
    </span>
  `;

  const inputCol = footer.left.querySelector('.coord-col');
  const inputRow = footer.left.querySelector('.coord-row');
  const goBtn = footer.left.querySelector('.coord-go-btn');
  const container = footer.left.querySelector('.coord-editor');

  let committed = false;
  const finish = (apply) => {
    if (committed) return;
    committed = true;
    isEditingCoords = false;
    footer.left.classList.remove('editing');
    if (apply) {
      const col = Math.max(1, parseInt(inputCol.value, 10) || currentCol);
      const row = Math.max(1, parseInt(inputRow.value, 10) || currentRow);
      sheet.focusCell(col - 1, row - 1);
      sheet.refresh();
    }
    updateFooter(sheet);
  };

  const focusables = [inputCol, inputRow, goBtn];
  container.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.stopPropagation();
      cycleFocus(e, focusables);
      document.activeElement.select();
    } else if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === 'Enter');
    }
  });

  goBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); finish(true); });
  container.addEventListener('click', (e) => e.stopPropagation());
  container.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!committed && !container.contains(document.activeElement)) finish(true);
    }, 100);
  });

  inputCol.focus();
  inputCol.select();
}

function formatFooterPreviewHtml(value) {
  if (!value) return '';
  if (value === QUOTED_EMPTY_CELL) {
    return settings.preserveQuotedEmpty ? '<span class="empty-string-badge">empty string</span>' : '';
  }
  const str = String(value);
  const escaped = str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll(' ', '<span class="cell-space-dot">&bull;</span>');
  if (!str.includes('\n')) return escaped;
  const rowCount = str.split('\n').length;
  const inlineLines = escaped.replaceAll('\n', '<span class="footer-newline-mark">&crarr;</span>');
  return `<span class="footer-rows-badge">${formatThousands(rowCount)} rows</span>${inlineLines}`;
}

const MAX_SELECTION_STATS_CELLS = 50_000;

export function formatStatNumber(num) {
  if (!Number.isFinite(num)) return '';
  if (num === 0) return '0';
  const clean = Number(num.toPrecision(12));
  if (Math.abs(clean) >= 1e12 || Math.abs(clean) < 1e-4) {
    return Number(clean.toPrecision(6)).toString();
  }
  const str = Number.isInteger(clean) ? String(clean) : String(Number(clean.toFixed(4)));
  return formatThousands(str);
}

export function computeSelectionStats(sheet) {
  const r = sheet.getOrderedRange();
  const count = (r.xmax - r.xmin + 1) * (r.ymax - r.ymin + 1);
  const xMin = Math.max(0, r.xmin);
  const yMin = Math.max(0, r.ymin);
  const xLimit = Math.min(r.xmax, sheet.df.width - 1);
  const yLimit = Math.min(r.ymax, sheet.rowCount - 1);
  const scanned = (xLimit >= xMin && yLimit >= yMin)
    ? (xLimit - xMin + 1) * (yLimit - yMin + 1)
    : 0;
  if (scanned > MAX_SELECTION_STATS_CELLS) return { count, capped: true };

  let nonEmpty = 0, numCount = 0, sum = 0, min = Infinity, max = -Infinity;
  for (let vy = yMin; vy <= yLimit; vy++) {
    const actualY = sheet.getRowIndex(vy);
    if (actualY < 0 || actualY >= sheet.df.height) continue;
    for (let x = xMin; x <= xLimit; x++) {
      const val = displayCellValue(sheet.df.get(x, actualY));
      if (val === '') continue;
      nonEmpty++;
      const trimmed = val.trim();
      if (trimmed !== '') {
        const num = Number(trimmed);
        if (Number.isFinite(num)) {
          numCount++;
          sum += num;
          if (num < min) min = num;
          if (num > max) max = num;
        }
      }
    }
  }
  return { count, empty: count - nonEmpty, numCount, sum, avg: numCount > 0 ? sum / numCount : 0, min, max, capped: false };
}

function formatSelectionStatsHtml(stats) {
  const stat = (sym, label, display, raw) =>
    `<span class="footer-stat" data-stat-label="${label}" data-stat-value="${escapeHtml(raw)}" title="${label}: ${escapeHtml(display)} (click to copy)"><span class="footer-stat-sym">${sym}</span>${escapeHtml(display)}</span>`;

  const items = [stat('#', 'Count', formatThousands(stats.count), String(stats.count))];
  if (stats.capped) {
    items.push(`<span class="footer-stat footer-stat-muted" title="Selection exceeds ${formatThousands(MAX_SELECTION_STATS_CELLS)} cells">&gt;50k</span>`);
    return items.join('');
  }
  items.push(
    stat('∅', 'Empty', formatThousands(stats.empty), String(stats.empty)),
    stat('n', 'Numeric', formatThousands(stats.numCount), String(stats.numCount)),
  );
  if (stats.numCount > 0) {
    const rawNum = (n) => String(n === 0 ? 0 : Number(n.toPrecision(12)));
    items.push(
      stat('Σ', 'Sum', formatStatNumber(stats.sum), rawNum(stats.sum)),
      stat('μ', 'Average', formatStatNumber(stats.avg), rawNum(stats.avg)),
      stat('↓', 'Min', formatStatNumber(stats.min), rawNum(stats.min)),
      stat('↑', 'Max', formatStatNumber(stats.max), rawNum(stats.max)),
    );
  }
  return items.join('');
}

export function updateFooter(sheet = getSheet()) {
  const footer = dom.footer;
  if (!sheet || !footer || isEditingCoords) return;

  const actualY = sheet.getRowIndex(sheet.y);
  const startYDisplay = actualY >= 0 ? actualY + 1 : sheet.y + 1;

  if (sheet.rangeEnd) {
    const deltaX = Math.abs(sheet.rangeEnd.x - sheet.x) + 1;
    const actualRangeY = sheet.getRowIndex(sheet.rangeEnd.y);
    const endYDisplay = actualRangeY >= 0 ? actualRangeY + 1 : sheet.rangeEnd.y + 1;
    const deltaY = Math.abs(sheet.rangeEnd.y - sheet.y) + 1;
    footer.left.innerHTML = `${sheet.x + 1}:${startYDisplay} to ${sheet.rangeEnd.x + 1}:${endYDisplay} (${deltaX}x${deltaY})`;
  } else {
    footer.left.innerHTML = `${sheet.x + 1}:${startYDisplay}`;
  }

  footer.right.innerHTML = sheet.filterRows
    ? `${sheet.df.width}:${sheet.filterRows.length} (${sheet.df.height})`
    : `${sheet.df.width}:${sheet.df.height}`;

  if (sheet.rangeEnd) {
    footer.center.classList.add('has-stats');
    footer.center.title = 'Click a stat to copy';
    footer.center.innerHTML = formatSelectionStatsHtml(computeSelectionStats(sheet));
  } else {
    footer.center.classList.remove('has-stats');
    footer.center.title = 'Click to inspect or edit cell';
    const cellValue = (actualY >= 0 && actualY < sheet.df.height) ? sheet.df.get(sheet.x, actualY) : '';
    footer.center.innerHTML = formatFooterPreviewHtml(cellValue);
  }

  const lockReason = sheet.lockReason;
  const isLocked = lockReason !== null;
  const hasFileHandle = Boolean(getCsvHandle()?.handle);

  let lockIcon = 'edit_square';
  let lockTitle = hasFileHandle ? 'Unsaved changes relative to disk' : 'New file edit';
  if (isLocked) {
    lockIcon = 'lock';
    lockTitle = lockReason === 'loading'
      ? 'Locked (loading file...)'
      : (lockReason === 'filter'
        ? 'Locked (filter active)'
        : (lockReason === 'read-only' ? 'Locked (read-only mode — click to unlock)' : 'Locked (view-only mode)'));
  } else if (hasFileHandle && sheet.df.isSaved) {
    lockIcon = 'save_disk';
    lockTitle = 'File saved (no edits ongoing)';
  }

  footer.lock.icon = lockIcon;
  footer.lock.label = lockTitle;
  footer.lock.variant = isLocked ? 'warning' : 'status';
  dom.fileInfoPane?.refresh?.();
}

function buildMenu(commands) {
  const menuItems = [
    'new', 'open', 'save', 'reloadFile', 'fileInfo', 'undo', 'redo', '',
    'fixTop', 'displayAllCols', 'sortAscending', 'sortDescending', 'transpose', 'date', 'integer', 'decimal', 'validateData', 'macros', 'filter', 'find', '',
    'about', 'settings', 'shortcuts'
  ];
  const alwaysVisibleMid = new Set(['fixTop', 'displayAllCols', 'sortAscending', 'sortDescending', 'filter', 'find']);

  const sectionEls = ['header-left', 'header-center', 'header-right'].map((cls) => {
    const el = document.createElement('div');
    el.className = `header-section ${cls}`;
    dom.header.appendChild(el);
    return el;
  });

  let section = 0;
  for (const itemId of menuItems) {
    if (!itemId) {
      section = Math.min(section + 1, sectionEls.length - 1);
      continue;
    }
    const container = sectionEls[section];
    const command = commands[itemId];
    const shortcut = formatShortcut(command);
    const label = command.label || command.description || itemId;
    const isMidOnly = section === 1 && !alwaysVisibleMid.has(itemId);
    container.appendChild(new Glyph(command.icon || itemId, {
      cls: isMidOnly ? 'header-mid' : '',
      title: shortcut ? `${label} (${shortcut})` : label,
      onClick: () => command.run(),
    }));
  }

  const installBtn = document.createElement('button');
  const installTitle = env.isMobile ? 'Install App' : 'Install Desktop App';
  installBtn.type = 'button';
  installBtn.id = 'menu-install-btn';
  installBtn.className = 'menu-install-btn';
  installBtn.title = installTitle;
  installBtn.setAttribute('aria-label', installTitle);
  installBtn.innerHTML = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
      <polyline points="7 10 12 15 17 10"></polyline>
      <line x1="12" y1="15" x2="12" y2="3"></line>
    </svg>
    <span>Install</span>
  `;
  installBtn.addEventListener('click', () => triggerAppInstall());
  pwa.subscribe((state) => installBtn.classList.toggle('hidden', !state.canInstall));
  sectionEls[2].appendChild(installBtn);
}

// --- Command Palette (<ui-command-palette>) ---

export class CommandPalette extends HTMLElement {
  constructor() {
    super();
    this.commands = {};
    this.selectedIndex = 0;
    this.filteredCommands = [];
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
          <input type="text" class="cmd-palette-input" placeholder="Type a command or search..." autofocus />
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
    const canInstall = pwa.getState().canInstall;
    return Object.entries(this.commands)
      .filter(([id]) => (id !== 'installApp' || canInstall) && (id !== 'emptyString' || settings.preserveQuotedEmpty))
      .map(([id, cmd]) => ({
        id,
        label: cmd.label || id,
        description: cmd.description || cmd.label || id,
        shortcut: formatShortcut(cmd),
        run: cmd.run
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
      if (scrollIntoView) currentEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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

    this.listEl.children[this.selectedIndex]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
    item.run();
  }

  open() {
    dom.cellDialog?.close();
    this.classList.toggle('open', true);
    this.inputEl.value = '';
    this.filterCommands();
    setTimeout(() => this.inputEl.focus(), 10);
  }

  close() {
    this.classList.toggle('open', false);
    getSheet()?._syncDormantEditor?.();
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }
}

// --- Context Menu (<ui-cmenu>) ---

const CMENU_ROW_DEFS = [
  {
    id: 'copy',
    label: 'Copy',
    actions: [
      { id: 'copyTsv', icon: 'tsv_file', title: 'Copy as TSV', commandId: 'copyTsv', shortcutCommand: { key: 'C', ctrl: true } },
      { id: 'copyHtml', icon: 'table', title: 'Copy as HTML', commandId: 'copyHtml' },
      { id: 'copyMd', icon: 'md_file', title: 'Copy as Markdown', commandId: 'copyMarkdown' },
      { id: 'copyCsv', icon: 'csv_file', title: 'Copy as CSV', commandId: 'copyCsv' },
      { id: 'copyDistinct', icon: 'distinct', title: 'Copy Distinct Values', commandId: 'copyDistinct' },
    ],
  },
  {
    id: 'toggleActionBar',
    label: 'Display action bar',
    actions: [
      { id: 'toggleActionBar', icon: 'menu', title: 'Toggle Action Bar', commandId: 'toggleActionBar' },
    ],
  },
  {
    id: 'transpose',
    label: 'Transpose',
    actions: [
      { id: 'transpose', icon: 'transpose', title: 'Transpose Sheet', commandId: 'transpose' },
    ],
  },
  {
    id: 'fixTop',
    label: 'Header row',
    actions: [
      { id: 'fixTop', icon: 'fix_top', title: 'Toggle Header Row', commandId: 'fixTop' },
    ],
  },
  {
    id: 'displayAllCols',
    label: 'Display all columns',
    actions: [
      { id: 'displayAllCols', icon: 'fit_width', title: 'Display All Columns', commandId: 'displayAllCols' },
    ],
  },
  {
    id: 'filter',
    label: 'Filter',
    actions: [
      { id: 'filter', icon: 'filter', title: 'Filter Column', commandId: 'filter', passCol: true },
    ],
  },
  {
    id: 'sort',
    label: 'Sort',
    actions: [
      { id: 'sortAsc', icon: 'sort', title: 'Sort Ascending', commandId: 'sortAscending', passCol: true },
      { id: 'sortDesc', icon: 'sort_reverse', title: 'Sort Descending', commandId: 'sortDescending', passCol: true },
    ],
  },
  {
    id: 'format',
    label: 'Format',
    actions: [
      { id: 'format', icon: 'arrow_right', title: 'Format Column', submenu: 'format' },
    ],
  },
  {
    id: 'round',
    label: 'Round',
    actions: [
      { id: 'roundInt', icon: 'integer', title: 'Round to Integer', commandId: 'integer' },
      { id: 'roundDec', icon: 'decimal', title: 'Round to Decimal', commandId: 'decimal' },
    ],
  },
  {
    id: 'expand',
    label: 'Expand',
    actions: [
      { id: 'expand', icon: 'insert', title: 'Expand Series', commandId: 'expand' },
    ],
  },
  {
    id: 'emptyStr',
    label: 'Empty string',
    actions: [
      { id: 'emptyStr', icon: 'empty_string', title: 'Set to Empty String ("")', commandId: 'emptyString' },
    ],
  },
  {
    id: 'clear',
    label: 'Clear',
    actions: [
      { id: 'clear', icon: 'clear', title: 'Clear Selection', commandId: 'delete' },
    ],
  },
  {
    id: 'insert',
    label: 'Insert',
    structural: true,
    actions: [
      { id: 'insertUp', icon: 'arrow_up', title: 'Insert Row Above', commandId: 'insertUp' },
      { id: 'insertDown', icon: 'arrow_down', title: 'Insert Row Below', commandId: 'insertDown' },
      { id: 'insertLeft', icon: 'arrow_left', title: 'Insert Col Left', commandId: 'insertLeft' },
      { id: 'insertRight', icon: 'arrow_right', title: 'Insert Col Right', commandId: 'insertRight' },
    ],
  },
  {
    id: 'duplicate',
    label: 'Duplicate',
    structural: true,
    actions: [
      { id: 'duplicateRow', icon: 'row', title: 'Duplicate Row', commandId: 'duplicateRow' },
      { id: 'duplicateCol', icon: 'col', title: 'Duplicate Col', commandId: 'duplicateCol' },
    ],
  },
  {
    id: 'shift',
    label: 'Shift',
    structural: true,
    actions: [
      { id: 'shiftUp', icon: 'arrow_up', title: 'Shift Row Up', commandId: 'shiftUp' },
      { id: 'shiftDown', icon: 'arrow_down', title: 'Shift Row Down', commandId: 'shiftDown' },
      { id: 'shiftLeft', icon: 'arrow_left', title: 'Shift Col Left', commandId: 'shiftLeft' },
      { id: 'shiftRight', icon: 'arrow_right', title: 'Shift Col Right', commandId: 'shiftRight' },
    ],
  },
  {
    id: 'delete',
    label: 'Delete',
    structural: true,
    actions: [
      { id: 'deleteRow', icon: 'row', title: 'Delete Row', commandId: 'deleteRow' },
      { id: 'deleteCol', icon: 'col', title: 'Delete Col', commandId: 'deleteCol' },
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
    this.hide();
  }

  hide() {
    this.classList.toggle('open', false);
    this._view = 'main';
  }

  _positionAtAnchor() {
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
    if (boolRowLabel) boolRowLabel.textContent = `Boolean (${settings.booleanFormat || 'true/false'})`;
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
    if (cmd) cmd.run(action.passCol ? this.targetCol : undefined);
  }

  runFormatItem(item) {
    const cols = [...this.targetCols];
    this.hide();
    const cmd = this.commands[item.commandId];
    if (cmd && cols.length > 0) cmd.run(cols);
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

  openAt(event) {
    const sheet = getSheet();
    const targetCell = event.target.closest('td, th');
    if (!sheet || !targetCell || !sheet.contains(targetCell)) return;

    const { colOffset, rowOffset } = targetCell;
    const isCorner = colOffset < 0 && rowOffset < 0;
    const isColHeader = rowOffset < 0 && colOffset >= 0;
    const isRowHeader = colOffset < 0 && rowOffset >= 0;
    const isCell = colOffset >= 0 && rowOffset >= 0;

    const prevRange = sheet.getOrderedRange();
    const maxCol = Math.max(0, sheet.df.width - 1);
    const maxRow = Math.max(0, sheet.rowCount - 1);

    if (isCorner) {
      this.targetCol = null;
      this.targetCols = [];
      const isAllSelected = prevRange.xmin === 0 && prevRange.xmax >= maxCol && prevRange.ymin === 0 && prevRange.ymax >= maxRow;
      if (!isAllSelected) sheet.selectAll();
      this._rootHeaderText = 'sheet';
    } else if (isColHeader) {
      const col = colOffset + sheet.baseX;
      if (sheet.df.lock && col >= sheet.df.width) return;
      this.targetCol = col;
      const isColFullySelected = prevRange.ymin === 0 && prevRange.ymax >= maxRow && col >= prevRange.xmin && col <= prevRange.xmax;
      if (!isColFullySelected) sheet.selectCol(col);
      const curRange = sheet.getOrderedRange();
      const colMax = Math.min(curRange.xmax, sheet.df.width - 1);
      this.targetCols = [];
      for (let x = curRange.xmin; x <= colMax; x++) this.targetCols.push(x);
      this._rootHeaderText = curRange.xmax > curRange.xmin
        ? `cols : ${curRange.xmin + 1}-${curRange.xmax + 1}`
        : `col : ${targetCell.innerText}`;
    } else if (isRowHeader) {
      const row = rowOffset + sheet.baseY;
      if (sheet.df.lock && row >= sheet.rowCount) return;
      this.targetCol = null;
      this.targetCols = [];
      const isRowFullySelected = prevRange.xmin === 0 && prevRange.xmax >= maxCol && row >= prevRange.ymin && row <= prevRange.ymax;
      if (!isRowFullySelected) sheet.selectRow(row);
      const curRange = sheet.getOrderedRange();
      this._rootHeaderText = curRange.ymax > curRange.ymin
        ? `rows : ${sheet.getRowIndex(curRange.ymin) + 1}-${sheet.getRowIndex(curRange.ymax) + 1}`
        : `row : ${targetCell.innerText}`;
    } else {
      const col = colOffset + sheet.baseX;
      const row = rowOffset + sheet.baseY;
      if (sheet.df.lock && (col >= sheet.df.width || row >= sheet.rowCount)) return;
      const inSelection = col >= prevRange.xmin && col <= prevRange.xmax && row >= prevRange.ymin && row <= prevRange.ymax;
      if (!inSelection) sheet.selectRange(col, row);
      const curRange = sheet.getOrderedRange();
      const isMulti = curRange.xmax > curRange.xmin || curRange.ymax > curRange.ymin;
      this.targetCol = col;
      this.targetCols = [];
      this._rootHeaderText = isMulti ? 'selection' : 'cell';
    }

    const r = sheet.getOrderedRange();
    const locked = Boolean(sheet.df.lock);
    const colSpan = r.xmax - r.xmin + 1;
    const rowSpan = r.ymax - r.ymin + 1;
    const isMultiCell = colSpan > 1 || rowSpan > 1;

    let hasContent = false;
    let hasNonEmptyString = false;
    let hasRoundable = false;
    let hasNonQuotedEmpty = false;
    let inspected = 0;
    const maxInspect = 2000;
    const yLimit = Math.min(r.ymax, Math.max(0, sheet.rowCount - 1));
    const xLimit = Math.min(r.xmax, Math.max(0, sheet.df.width - 1));

    if (r.xmax >= sheet.df.width || r.ymax >= sheet.rowCount) {
      hasNonQuotedEmpty = true;
    }

    outer: for (let y = r.ymin; y <= yLimit; y++) {
      const actualY = sheet.getRowIndex(y);
      if (actualY < 0 || actualY >= sheet.df.height) {
        hasNonQuotedEmpty = true;
        continue;
      }
      for (let x = r.xmin; x <= xLimit; x++) {
        const val = sheet.df.get(x, actualY);
        if (val !== QUOTED_EMPTY_CELL) hasNonQuotedEmpty = true;
        if (val !== '') {
          hasContent = true;
          if (val !== QUOTED_EMPTY_CELL) {
            hasNonEmptyString = true;
            const trimmed = val.trim();
            if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
              hasRoundable = true;
            }
          }
        }
        if (++inspected >= maxInspect) {
          hasContent = hasNonEmptyString = hasRoundable = hasNonQuotedEmpty = true;
          break outer;
        }
      }
    }

    const visibleActions = [];

    if (hasContent) {
      visibleActions.push('copyTsv', 'copyHtml', 'copyMd', 'copyCsv');
      if (isMultiCell) visibleActions.push('copyDistinct');
    }

    if (isCorner) {
      visibleActions.push('toggleActionBar');
      if (!locked) visibleActions.push('transpose');
      visibleActions.push('fixTop', 'displayAllCols');
      const actionBarEntry = this.actionMap.get('toggleActionBar');
      if (actionBarEntry) actionBarEntry.glyph.icon = settings.actionBar !== false ? 'checkbox_on' : 'checkbox_off';
    }

    if (sheet.df.height > 1 && this.targetCol !== null && this.targetCol < sheet.df.width) {
      if (isColHeader || (isCell && colSpan === 1)) {
        visibleActions.push('filter');
      }
      if (!locked && isColHeader) {
        visibleActions.push('sortAsc', 'sortDesc');
      }
    }

    if (!locked && isColHeader && this.targetCols.length > 0 && sheet.df.height > (sheet.hasHeader ? 1 : 0)) {
      visibleActions.push('format');
    }

    if (!locked) {
      if (hasRoundable) {
        visibleActions.push('roundInt', 'roundDec');
      }
      if (!isCorner && isMultiCell && hasNonEmptyString) {
        visibleActions.push('expand');
      }
      if (settings.preserveQuotedEmpty && hasNonQuotedEmpty) {
        visibleActions.push('emptyStr');
      }
      if (hasContent) {
        visibleActions.push('clear');
      }

      if (isRowHeader && r.ymin < sheet.df.height) {
        visibleActions.push('insertUp', 'insertDown');
        if (r.ymax < sheet.df.height) {
          if (r.ymin > 0) visibleActions.push('shiftUp');
          if (r.ymax < sheet.df.height - 1) visibleActions.push('shiftDown');
        }
      } else if (isColHeader && r.xmin < sheet.df.width) {
        visibleActions.push('insertLeft', 'insertRight');
        if (r.xmax < sheet.df.width) {
          if (r.xmin > 0) visibleActions.push('shiftLeft');
          if (r.xmax < sheet.df.width - 1) visibleActions.push('shiftRight');
        }
      }

      const canDuplicateRow = r.ymin < sheet.df.height;
      const canDuplicateCol = r.xmin < sheet.df.width;
      if ((isRowHeader || isCell) && canDuplicateRow) {
        visibleActions.push('duplicateRow');
      }
      if ((isColHeader || isCell) && canDuplicateCol) {
        visibleActions.push('duplicateCol');
      }

      const canDeleteRow = r.ymin < sheet.df.height && sheet.df.height > 1 && rowSpan < sheet.df.height;
      const canDeleteCol = r.xmin < sheet.df.width && sheet.df.width > 1 && colSpan < sheet.df.width;

      if ((isRowHeader || isCell) && canDeleteRow) {
        visibleActions.push('deleteRow');
      }
      if ((isColHeader || isCell) && canDeleteCol) {
        visibleActions.push('deleteCol');
      }
    }

    if (visibleActions.length === 0) {
      this.hide();
      return;
    }

    this.showItems(visibleActions);
    this.showMainMenu();
    this.classList.toggle('open', true);

    this._anchorX = event.clientX - 2;
    this._anchorY = event.clientY - 2;
    this._positionAtAnchor();
  }
}

defineEl('ui-command-palette', CommandPalette);
defineEl('ui-cmenu', ContextMenu);
