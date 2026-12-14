/**
 * @file app/js/AppLayout.js
 * Application shell chrome: header action bar, footer status bar & coordinate jumper,
 * and sheet-aware context menu targeting.
 * AppLayout.init() fills the shared `dom` registry (state.js).
 */

import { cycleFocus, escapeHtml, formatThousands, copyToClipboard } from './utils.js';
import { Glyph } from './Glyph.js';
import './Menus.js';
import { dom, getSheet, getCsvHandle, pwa, formatShortcut, settings, env } from './state.js';
import { QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.js';
import { ACTION_BAR_SECTIONS, ACTION_BAR_ALWAYS_VISIBLE_MID } from '../core/catalog.js';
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
      sheet: byId('sheet'),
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
    dom.palette.filterCommand = (id) =>
      (id !== 'installApp' || pwa.getState().canInstall) &&
      (id !== 'emptyString' || settings.preserveQuotedEmpty);
    dom.palette.onOpen = () => dom.cellDialog?.close();
    dom.palette.onClose = () => getSheet()?._syncDormantEditor?.();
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
  const sectionEls = ACTION_BAR_SECTIONS.map(({ cls, items }) => {
    const el = document.createElement('div');
    el.className = `header-section ${cls}`;
    for (const itemId of items) {
      const command = commands[itemId];
      const shortcut = formatShortcut(command);
      const label = command.label || command.description || itemId;
      const isMidOnly = cls === 'header-center' && !ACTION_BAR_ALWAYS_VISIBLE_MID.has(itemId);
      el.appendChild(new Glyph(command.icon || itemId, {
        cls: isMidOnly ? 'header-mid' : '',
        title: shortcut ? `${label} (${shortcut})` : label,
        onClick: () => command.run(),
      }));
    }
    dom.header.appendChild(el);
    return el;
  });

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

export function openContextMenuAt(event) {
  const menu = dom.contextMenu;
  const sheet = getSheet();
  const targetCell = event.target.closest('td, th');
  if (!menu || !sheet || !targetCell || !sheet.contains(targetCell)) return;

  const { colOffset, rowOffset } = targetCell;
  const isCorner = colOffset < 0 && rowOffset < 0;
  const isColHeader = rowOffset < 0 && colOffset >= 0;
  const isRowHeader = colOffset < 0 && rowOffset >= 0;
  const isCell = colOffset >= 0 && rowOffset >= 0;

  const prevRange = sheet.getOrderedRange();
  const maxCol = Math.max(0, sheet.df.width - 1);
  const maxRow = Math.max(0, sheet.rowCount - 1);

  let targetCol = null;
  let targetCols = [];
  let header = '';

  if (isCorner) {
    const isAllSelected = prevRange.xmin === 0 && prevRange.xmax >= maxCol && prevRange.ymin === 0 && prevRange.ymax >= maxRow;
    if (!isAllSelected) sheet.selectAll();
    header = 'sheet';
  } else if (isColHeader) {
    const col = colOffset + sheet.baseX;
    if (sheet.df.lock && col >= sheet.df.width) return;
    targetCol = col;
    const isColFullySelected = prevRange.ymin === 0 && prevRange.ymax >= maxRow && col >= prevRange.xmin && col <= prevRange.xmax;
    if (!isColFullySelected) sheet.selectCol(col);
    const curRange = sheet.getOrderedRange();
    const colMax = Math.min(curRange.xmax, sheet.df.width - 1);
    for (let x = curRange.xmin; x <= colMax; x++) targetCols.push(x);
    header = curRange.xmax > curRange.xmin
      ? `cols : ${curRange.xmin + 1}-${curRange.xmax + 1}`
      : `col : ${targetCell.innerText}`;
  } else if (isRowHeader) {
    const row = rowOffset + sheet.baseY;
    if (sheet.df.lock && row >= sheet.rowCount) return;
    const isRowFullySelected = prevRange.xmin === 0 && prevRange.xmax >= maxCol && row >= prevRange.ymin && row <= prevRange.ymax;
    if (!isRowFullySelected) sheet.selectRow(row);
    const curRange = sheet.getOrderedRange();
    header = curRange.ymax > curRange.ymin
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
    targetCol = col;
    header = isMulti ? 'selection' : 'cell';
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
  let actionIcons;

  if (hasContent) {
    visibleActions.push('copyTsv', 'copyHtml', 'copyMd', 'copyCsv');
    if (isMultiCell) visibleActions.push('copyDistinct');
  }

  if (isCorner) {
    visibleActions.push('toggleActionBar');
    if (!locked) visibleActions.push('transpose');
    visibleActions.push('fixTop', 'displayAllCols');
    actionIcons = { toggleActionBar: settings.actionBar !== false ? 'checkbox_on' : 'checkbox_off' };
  }

  if (sheet.df.height > 1 && targetCol !== null && targetCol < sheet.df.width) {
    if (isColHeader || (isCell && colSpan === 1)) {
      visibleActions.push('filter');
    }
    if (!locked && isColHeader) {
      visibleActions.push('sortAsc', 'sortDesc');
    }
  }

  if (!locked && isColHeader && targetCols.length > 0 && sheet.df.height > (sheet.hasHeader ? 1 : 0)) {
    visibleActions.push('format');
  }

  if (!locked) {
    if (hasRoundable) visibleActions.push('roundInt', 'roundDec');
    if (!isCorner && isMultiCell && hasNonEmptyString) visibleActions.push('expand');
    if (settings.preserveQuotedEmpty && hasNonQuotedEmpty) visibleActions.push('emptyStr');
    if (hasContent) visibleActions.push('clear');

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
    if ((isRowHeader || isCell) && canDuplicateRow) visibleActions.push('duplicateRow');
    if ((isColHeader || isCell) && canDuplicateCol) visibleActions.push('duplicateCol');

    const canDeleteRow = r.ymin < sheet.df.height && sheet.df.height > 1 && rowSpan < sheet.df.height;
    const canDeleteCol = r.xmin < sheet.df.width && sheet.df.width > 1 && colSpan < sheet.df.width;
    if ((isRowHeader || isCell) && canDeleteRow) visibleActions.push('deleteRow');
    if ((isColHeader || isCell) && canDeleteCol) visibleActions.push('deleteCol');

    const isFullColumns = r.ymin === 0 && r.ymax >= Math.max(0, sheet.rowCount - 1);
    const hasTwoDataCols = Math.min(r.xmax, sheet.df.width - 1) > r.xmin;
    if ((isColHeader || isCell) && colSpan > 1 && hasTwoDataCols && isFullColumns) {
      visibleActions.push('mergeCols');
    }
  }

  if (visibleActions.length === 0) {
    menu.hide();
    return;
  }

  menu.showContext({
    header,
    items: visibleActions,
    targetCol,
    targetCols,
    view: 'main',
    booleanFormat: settings.booleanFormat || 'true/false',
    actionIcons,
  });
  menu.openAtPoint(event.clientX - 2, event.clientY - 2);
}
