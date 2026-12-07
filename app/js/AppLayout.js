/**
 * @file app/js/AppLayout.js
 * Application shell chrome: header action bar, footer status bar & coordinate jumper,
 * and sheet-aware context menu targeting.
 * AppLayout.init() fills the shared `dom` registry (state.js).
 */

import { cycleFocus, escapeHtml, formatCellHtml, formatThousands, formatCompactBytes, copyToClipboard } from './utils.js';
import { Glyph } from './Glyph.js';
import './Menus.js';
import { dom, getSheet, getCsvHandle, pwa, formatShortcut, settings, env } from './state.js';
import { QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.js';
import { ACTION_BAR_SECTIONS, ACTION_BAR_ALWAYS_VISIBLE_MID, parseCellNumber, isNumeric } from '../core/catalog.js';
import { DialogManager, SettingDialog } from './Dialogs.js';
import { Notification, triggerAppInstall } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';

let isEditingCoords = false;
let lastFooterPreviewKey = '';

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
      macroPane: byId('macro-pane'),
      fileInfoPane: byId('file-info-pane'),
      filterPane: byId('filter-pane'),
      recentFilesPane: byId('recent-files-pane'),
      filterBtn: null,
      dialog: byId('dialog'),
      palette: byId('palette'),
      cellDialog: byId('cell-dialog'),
      contextMenu: document.createElement('ui-cmenu'),
      footer: {
        preview: byId('footer-preview'),
        left: byId('footer-left'),
        center: byId('footer-center'),
        filter: byId('footer-filter'),
        right: byId('footer-right'),
        lock: byId('lock'),
      },
    });

    DialogManager.init(dom.dialog);
    dom.palette.commands = commands;
    dom.palette.filterCommand = (id) => {
      if (id === 'installApp') return pwa.getState().canInstall;
      if (id === 'emptyString') return Boolean(settings.preserveQuotedEmpty);
      if (id === 'copyShareLink') return Boolean(getCsvHandle()?.remoteUrl);
      if (id === 'clearFilters') return Boolean(dom.filterPane?.getStatus?.().ruleCount > 0);
      if (id === 'toggleFilterPause') {
        const st = dom.filterPane?.getStatus?.();
        return Boolean(st && (st.active || st.paused));
      }
      if (id === 'extractFiltered') {
        const st = dom.filterPane?.getStatus?.();
        return Boolean(st && (st.active || st.paused) && st.matchCount > 0);
      }
      return true;
    };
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
    if (csvHandle?.isSaving) return;
    if (csvHandle && csvHandle.readId > 0 && !csvHandle.isFirstChunkLoaded && !csvHandle.isReadComplete) return;
    dom.cellDialog?.open();
  });
  lock.addEventListener('click', () => getSheet()?.unlock());
  if (dom.footer.filter) {
    dom.footer.filter.addEventListener('click', (e) => {
      if (e.target.closest('.footer-filter-clear')) {
        e.stopPropagation();
        dom.filterPane?.clearAll?.();
        return;
      }
      dom.filterPane?.open?.();
    });
  }
  if (dom.footer.preview) {
    dom.footer.preview.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      if (action === 'settings') {
        SettingDialog.show();
      } else if (action === 'load-full') {
        getCsvHandle()?.loadFullFile?.();
      } else if (action === 'retry') {
        const csvHandle = getCsvHandle();
        if (csvHandle?.remoteUrl) csvHandle.loadUrl(csvHandle.remoteUrl, true);
      }
    });
  }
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
  const html = formatCellHtml(str, true);
  if (!str.includes('\n')) return html;
  const rowCount = str.split('\n').length;
  return `<span class="footer-rows-badge">${formatThousands(rowCount)} rows</span>${html}`;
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
  let gapRows = 0, unloadedRows = 0;
  const isIndexed = Boolean(sheet.df.isIndexed);
  for (let vy = yMin; vy <= yLimit; vy++) {
    const actualY = sheet.getRowIndex(vy);
    if (actualY < 0 || actualY >= sheet.df.height) continue;
    if (sheet.isPreviewGapRow?.(actualY)) {
      gapRows++;
      continue;
    }
    if (isIndexed && !sheet.df.isRowLoaded(actualY)) {
      unloadedRows++;
      continue;
    }
    for (let x = xMin; x <= xLimit; x++) {
      const val = displayCellValue(isIndexed ? sheet.df.peek(x, actualY) : sheet.df.get(x, actualY));
      if (val === '') continue;
      nonEmpty++;
      const num = parseCellNumber(val);
      if (num !== null) {
        numCount++;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
    }
  }
  const effectiveCount = Math.max(0, count - gapRows * (r.xmax - r.xmin + 1));
  if (unloadedRows > 0) return { count: effectiveCount, unloaded: true, capped: false };
  return { count: effectiveCount, empty: effectiveCount - nonEmpty, numCount, sum, avg: numCount > 0 ? sum / numCount : 0, min, max, capped: false };
}

function formatSelectionStatsHtml(stats) {
  const stat = (sym, label, display, raw) =>
    `<span class="footer-stat" data-stat-label="${label}" data-stat-value="${escapeHtml(raw)}" title="${label}: ${escapeHtml(display)} (click to copy)"><span class="footer-stat-sym">${sym}</span>${escapeHtml(display)}</span>`;

  const items = [stat('#', 'Count', formatThousands(stats.count), String(stats.count))];
  if (stats.capped) {
    items.push(`<span class="footer-stat footer-stat-muted" title="Selection exceeds ${formatThousands(MAX_SELECTION_STATS_CELLS)} cells">&gt;50k</span>`);
    return items.join('');
  }
  if (stats.unloaded) {
    items.push(`<span class="footer-stat footer-stat-muted" title="Selection includes uncached rows">uncached</span>`);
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

  const filterStatus = dom.filterPane?.getStatus?.();
  const showFilterPill = Boolean(filterStatus && (filterStatus.active || filterStatus.paused));
  if (dom.filterBtn) {
    dom.filterBtn.active = showFilterPill;
  }
  if (footer.filter) {
    footer.filter.hidden = !showFilterPill;
    footer.filter.classList.toggle('paused', Boolean(filterStatus?.paused));
    if (showFilterPill) {
      const labelText = filterStatus.paused
        ? `Paused (${filterStatus.activeRuleCount})`
        : String(filterStatus.activeRuleCount);
      footer.filter.title = filterStatus.paused
        ? `${filterStatus.activeRuleCount} paused filter${filterStatus.activeRuleCount === 1 ? '' : 's'} — click to open Filter pane`
        : `${filterStatus.activeRuleCount} active filter${filterStatus.activeRuleCount === 1 ? '' : 's'} (${formatThousands(filterStatus.matchCount)} of ${formatThousands(filterStatus.totalDataRows)} rows) — click to open Filter pane`;
      footer.filter.innerHTML = `
        <ui-glyph icon="filter" variant="static" size="xs"></ui-glyph>
        <span>${labelText}</span>
        <ui-glyph icon="off" size="xs" variant="close" class="footer-filter-clear" title="Clear all filters"></ui-glyph>
      `;
    } else if (footer.filter.innerHTML) {
      footer.filter.innerHTML = '';
    }
  }

  footer.right.innerHTML = sheet.filterRows
    ? `${sheet.df.width}:${sheet.filterRows.length} (${sheet.df.height})`
    : `${sheet.df.width}:${sheet.df.height}`;

  const csvHandle = getCsvHandle();
  const progressText = (sheet.isSaving || sheet.isLoading || (csvHandle?.isIndexedMode && !csvHandle.isReadComplete))
    ? csvHandle?.progressStatusText
    : null;

  if (progressText) {
    footer.center.classList.remove('has-stats');
    footer.center.title = progressText;
    footer.center.textContent = progressText;
  } else if (sheet.rangeEnd) {
    footer.center.classList.add('has-stats');
    footer.center.title = 'Click a stat to copy';
    footer.center.innerHTML = formatSelectionStatsHtml(computeSelectionStats(sheet));
  } else {
    footer.center.classList.remove('has-stats');
    const isGapRow = Boolean(sheet.isPreviewGapRow?.(actualY));
    footer.center.title = isGapRow ? 'Omitted rows in preview' : 'Click to inspect or edit cell';
    const cellValue = (!isGapRow && actualY >= 0 && actualY < sheet.df.height) ? sheet.df.get(sheet.x, actualY) : '';
    footer.center.innerHTML = formatFooterPreviewHtml(cellValue);
  }

  const lockReason = sheet.lockReason;
  const isLocked = lockReason !== null;
  const hasFileHandle = Boolean(csvHandle?.handle);
  const isRemoteFile = Boolean(csvHandle?.remoteUrl);

  let lockIcon = 'edit_square';
  let lockTitle = hasFileHandle
    ? 'Unsaved changes relative to disk'
    : (isRemoteFile ? 'Remote file (Ctrl+S saves a local copy)' : 'New file edit');
  if (isLocked) {
    lockIcon = 'lock';
    lockTitle = lockReason === 'loading'
      ? 'Locked (loading file...)'
      : (lockReason === 'saving'
        ? 'Locked (saving file...)'
        : (lockReason === 'indexed-readonly'
          ? 'Large file Read-Only (streaming from disk) — click to load full file in Edit mode'
          : (lockReason === 'filter'
            ? 'Locked (filter active — click to open Filter pane)'
            : (lockReason === 'read-only'
              ? 'Locked (read-only mode — click to unlock)'
              : (isRemoteFile ? 'Locked (view-only remote preview)' : 'Locked (view-only mode)')))));
  } else if (hasFileHandle && sheet.df.isSaved) {
    lockIcon = 'save_disk';
    lockTitle = 'File saved (no edits ongoing)';
  }

  footer.lock.icon = lockIcon;
  footer.lock.label = lockTitle;
  footer.lock.variant = isLocked ? 'warning' : 'status';
  updateFooterPreview(sheet);
  SideDrawerPane.active?.refresh?.();
}

function buildFooterPreviewCopy(info) {
  const rowsStr = formatThousands(info.displayedRows);
  const rowWord = info.displayedRows === 1 ? 'row' : 'rows';
  const limitStr = String(info.editMaxFileSizeMb);
  const sizeFromTotal = info.totalSize != null ? formatCompactBytes(info.totalSize) : null;

  if (info.kind === 'remote-interrupted') {
    const sizeLabel = sizeFromTotal
      || (info.bytesLoaded ? `${formatCompactBytes(info.bytesLoaded)} loaded` : 'Partial');
    return {
      sizeLabel,
      summaryText: `${rowsStr} ${rowWord} loaded before connection dropped — remaining rows missing.`,
      isInterrupted: true,
    };
  }

  if (info.kind === 'local-range') {
    const sizeLabel = sizeFromTotal || `>${limitStr} MB`;
    let summaryText;
    if (info.sampledChunks >= 3) {
      summaryText = `${rowsStr} sampled ${rowWord} across ${info.sampledChunks} intervals (start, middle & end) — remaining rows omitted (>${limitStr} MB limit).`;
    } else if (info.sampledChunks === 2) {
      summaryText = `${rowsStr} sampled ${rowWord} across 2 intervals (start & end) — remaining rows omitted (>${limitStr} MB limit).`;
    } else if (!info.isComplete && info.totalChunks > 1) {
      summaryText = `${rowsStr} sampled ${rowWord} (${Math.max(1, info.sampledChunks)} of ${info.totalChunks} intervals) — remaining rows omitted (>${limitStr} MB limit).`;
    } else {
      summaryText = `First ${rowsStr} ${rowWord} sampled — remaining rows omitted (>${limitStr} MB limit).`;
    }
    return { sizeLabel, summaryText, isInterrupted: false };
  }

  if (info.kind === 'remote-range') {
    const sizeLabel = sizeFromTotal || `>${limitStr} MB`;
    const fetched = info.bytesLoaded ? formatCompactBytes(info.bytesLoaded) : '';
    let summaryText;
    if (!info.isComplete && info.totalChunks > 1 && info.sampledChunks < info.totalChunks) {
      const progressPart = fetched ? `, ${fetched} fetched` : '';
      summaryText = `${rowsStr} sampled ${rowWord} (${Math.max(1, info.sampledChunks)} of ${info.totalChunks} intervals${progressPart}) — remaining rows not downloaded.`;
    } else if (info.sampledChunks >= 2) {
      const fetchedPart = fetched ? ` (${fetched} fetched)` : '';
      summaryText = `${rowsStr} sampled ${rowWord} across ${info.sampledChunks} intervals${fetchedPart} — remaining rows not downloaded.`;
    } else {
      const fetchedPart = fetched ? ` (${fetched} fetched)` : '';
      summaryText = `First ${rowsStr} ${rowWord} sampled${fetchedPart} — remaining rows not downloaded.`;
    }
    return { sizeLabel, summaryText, isInterrupted: false };
  }

  if (info.knownOversized) {
    return {
      sizeLabel: sizeFromTotal || `>${limitStr} MB`,
      summaryText: `First ${rowsStr} ${rowWord} only — rest of file not downloaded (byte-range sampling unavailable).`,
      isInterrupted: false,
    };
  }

  return {
    sizeLabel: sizeFromTotal || `>${limitStr} MB`,
    summaryText: `First ${rowsStr} ${rowWord} loaded — remaining rows skipped at ${limitStr} MB limit.`,
    isInterrupted: false,
  };
}

function updateFooterPreview(sheet = getSheet()) {
  const el = dom.footer?.preview;
  if (!el) return;
  const info = getCsvHandle()?.getPartialLoadInfo?.(sheet) ?? null;
  if (!info) {
    if (!el.hidden) {
      el.hidden = true;
      el.innerHTML = '';
      el.classList.remove('is-interrupted');
      lastFooterPreviewKey = '';
    }
    return;
  }

  const key = [
    info.readId,
    info.kind,
    info.isComplete ? 1 : 0,
    info.totalSize ?? '',
    info.bytesLoaded ?? '',
    info.displayedRows,
    info.sampledChunks,
    info.totalChunks,
    info.knownOversized ? 1 : 0,
    info.editMaxFileSizeMb,
    info.sourceUrl ?? '',
  ].join('|');

  if (key === lastFooterPreviewKey && !el.hidden) return;
  lastFooterPreviewKey = key;

  const { sizeLabel, summaryText, isInterrupted } = buildFooterPreviewCopy(info);
  const safeDownloadUrl = info.isRemote && info.sourceUrl && /^https?:\/\//i.test(info.sourceUrl)
    ? info.sourceUrl
    : null;

  const actions = [];
  if (info.isRemote && info.sourceDomain) {
    actions.push(`<span class="footer-preview-source" title="Source domain: ${escapeHtml(info.sourceDomain)}">${escapeHtml(info.sourceDomain)}</span>`);
  }
  if (isInterrupted && safeDownloadUrl) {
    actions.push(`<button type="button" class="footer-preview-btn" data-action="retry" title="Retry loading remote CSV"><ui-glyph icon="reload_file" variant="static" size="xs"></ui-glyph><span>Retry</span></button>`);
  }
  if (safeDownloadUrl) {
    const dlTitle = info.sourceDomain
      ? `Download full data file from ${info.sourceDomain}`
      : 'Download full data file';
    actions.push(`<a class="footer-preview-btn footer-preview-download" href="${escapeHtml(safeDownloadUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(dlTitle)}"><ui-glyph icon="save" variant="static" size="xs"></ui-glyph><span>Download full file</span></a>`);
  } else if (!info.isRemote) {
    actions.push(`<button type="button" class="footer-preview-btn" data-action="settings" title="Adjust editable file size limit and preview rows"><ui-glyph icon="settings" variant="static" size="xs"></ui-glyph><span>Settings</span></button>`);
    actions.push(`<button type="button" class="footer-preview-btn footer-preview-primary" data-action="load-full" title="Stream full file from disk in Read-Only mode"><ui-glyph icon="save" variant="static" size="xs"></ui-glyph><span>Load Full File</span></button>`);
  }

  el.classList.toggle('is-interrupted', isInterrupted);
  el.innerHTML = `
    <div class="footer-preview-main">
      <span class="footer-preview-badge" title="${isInterrupted ? 'Incomplete load (connection interrupted)' : 'Partial file preview (View-Only)'}">
        <ui-glyph icon="lock" variant="static" size="xs"></ui-glyph>
        <span class="footer-preview-size">${escapeHtml(sizeLabel)}</span>
      </span>
      <span class="footer-preview-text">${escapeHtml(summaryText)}</span>
    </div>
    ${actions.length ? `<div class="footer-preview-actions">${actions.join('')}</div>` : ''}
  `;
  el.hidden = false;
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
      const glyph = new Glyph(command.icon || itemId, {
        cls: isMidOnly ? 'header-mid' : '',
        title: shortcut ? `${label} (${shortcut})` : label,
        onClick: () => command.run(),
      });
      if (itemId === 'filter') dom.filterBtn = glyph;
      el.appendChild(glyph);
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
  pwa.subscribe((state) => { installBtn.hidden = !state.canInstall; });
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
          if (isNumeric(val)) {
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
    visibleActions.push('toggleActionBar', 'fixTop', 'displayAllCols');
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

  if (!locked) {
    visibleActions.push('format');
    if (hasRoundable) visibleActions.push('roundInt', 'roundDec');
    if (!isCorner && isMultiCell && hasNonEmptyString) visibleActions.push('expand');
    if (isCorner || (isMultiCell && hasContent)) visibleActions.push('transpose');
    if (isCell && !isMultiCell) visibleActions.push('date');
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
  }

  if (visibleActions.length === 0) {
    menu.hide();
    return;
  }

  const isWholeSheet = r.xmin === 0 && r.ymin === 0 && r.xmax >= sheet.df.width - 1 && r.ymax >= sheet.df.height - 1;
  let formatScope;
  if (isCorner || (isCell && isMultiCell && isWholeSheet)) {
    formatScope = { cols: Array.from({ length: sheet.df.width }, (_, i) => i), label: 'sheet' };
  } else if (isColHeader) {
    formatScope = { cols: [...targetCols], label: targetCols.length === 1 ? 'column' : 'columns' };
  } else if (isRowHeader) {
    formatScope = {
      range: { xmin: 0, xmax: Math.max(0, sheet.df.width - 1), ymin: r.ymin, ymax: r.ymax },
      label: r.ymax > r.ymin ? 'rows' : 'row',
    };
  } else {
    formatScope = {
      range: { xmin: r.xmin, xmax: r.xmax, ymin: r.ymin, ymax: r.ymax },
      label: isMultiCell ? 'selection' : 'cell',
    };
  }

  menu.showContext({
    header,
    items: visibleActions,
    targetCol,
    targetCols,
    formatScope,
    view: 'main',
    booleanFormat: settings.booleanFormat || 'true/false',
    actionIcons,
  });
  menu.openAtPoint(event.clientX - 2, event.clientY - 2);
}
