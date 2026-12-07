import appStyleCss from '../app/style.css?inline';
import { formatCellHtml } from '../app/js/utils.js';
import { Glyph } from '../app/js/Glyph.js';
import { formatShortcut, env } from '../app/js/platform.js';
import {
  THEMES,
  ACTION_BAR_SECTIONS,
  ACTION_BAR_ALWAYS_VISIBLE_MID,
  buildCommandCatalog,
  classifyCell,
} from '../app/core/catalog.js';

const SAMPLE_APP_URL = '/app/?sample=base-sample.csv';
const START_ROW = 17; // 1-based CSV row (Charles)
const FRAME_THEME_TOKENS = ['bg1', 'bg2', 'border', 'txt', 'txt-soft', 'red', 'yellow', 'green', 'active'];
const COMMAND_CATALOG = buildCommandCatalog({ isMobile: env.isMobile });

const COL_WIDTHS = [42, 108, 148, 124, 86, 118, 178, 94, 134];
const TABLE_MIN_WIDTH = COL_WIDTHS.reduce((sum, w) => sum + w, 0) + COL_WIDTHS.length + 1;

const PREVIEW_OVERRIDE_CSS = `
:host {
  display: block;
  width: 100%;
}

.preview-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  font-family: var(--font-family-ui);
  font-size: var(--app-font-size, 13px);
  line-height: 1.4;
  background-color: var(--bg1);
  color: var(--txt);
  user-select: none;
  text-align: left;
  cursor: pointer;
}

.preview-shell header {
  flex-wrap: nowrap;
  height: 36px;
  min-height: 36px;
  padding: 0 8px;
  overflow-x: auto;
  scrollbar-width: none;
}

.preview-shell header::-webkit-scrollbar {
  display: none;
}

.preview-shell .header-center {
  flex-wrap: nowrap;
}

.preview-sheet-scroll {
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  background-color: var(--bg2);
}

.preview-shell .sheet {
  width: max(100%, ${TABLE_MIN_WIDTH}px);
  height: auto;
  flex: none;
  touch-action: pan-x pan-y;
}

.preview-shell .sheet table {
  width: 100%;
  height: auto;
  flex: none;
  background-color: var(--border);
}

.preview-shell .sheet th {
  overflow: hidden;
  white-space: nowrap;
  position: relative;
  font-weight: normal;
  padding: 0 6px;
}

.preview-shell .sheet tbody tr {
  height: 26px;
}

.preview-shell .sheet td {
  height: 26px;
  cursor: pointer;
}

.preview-shell .footer-status {
  height: 36px;
  min-height: 36px;
  padding: 0 8px;
  gap: 8px;
}

.preview-shell #footer-center {
  margin: 0;
  padding: 0;
  cursor: default;
  overflow-x: auto;
  scrollbar-width: none;
}

.preview-shell #footer-center::-webkit-scrollbar {
  display: none;
}

.preview-shell #footer-center:hover {
  background-color: transparent;
  color: var(--txt-soft);
}

.preview-theme-bar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  vertical-align: middle;
}

.preview-theme-btn {
  height: 22px;
  padding: 0 7px;
  font-family: var(--font-family-mono);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--txt-soft);
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.preview-theme-btn:hover {
  background-color: var(--bg2);
  border-color: var(--border);
  color: var(--txt);
}

.preview-theme-btn.active {
  background-color: var(--bg2);
  border-color: var(--active);
  color: var(--active);
  font-weight: 600;
}

@media (max-width: 640px) {
  .preview-shell header {
    display: none;
  }
}
`;

function openSampleApp() {
  window.open(SAMPLE_APP_URL, '_blank', 'noopener');
}

function buildHeader() {
  const header = document.createElement('header');
  header.id = 'header';
  for (const { cls, items } of ACTION_BAR_SECTIONS) {
    const sectionEl = document.createElement('div');
    sectionEl.className = `header-section ${cls}`;
    for (const itemId of items) {
      const cmd = COMMAND_CATALOG[itemId];
      const shortcut = formatShortcut(cmd);
      const label = cmd?.label || cmd?.description || itemId;
      const isMidOnly = cls === 'header-center' && !ACTION_BAR_ALWAYS_VISIBLE_MID.has(itemId);
      sectionEl.appendChild(new Glyph(cmd?.icon || itemId, {
        cls: isMidOnly ? 'header-mid' : '',
        title: shortcut ? `${label} (${shortcut})` : label,
      }));
    }
    header.appendChild(sectionEl);
  }
  return header;
}

function readFallbackTable(hostEl) {
  const table = hostEl.querySelector('table.hero-fallback-table');
  if (!table) return { headers: [], slice: [], totalRows: 101 };
  const headers = Array.from(table.querySelectorAll('thead th')).slice(1).map((th) => th.textContent || '');
  const slice = Array.from(table.querySelectorAll('tbody tr')).map((tr, idx) => ({
    rowNumber: parseInt(tr.querySelector('th')?.textContent || '', 10) || (START_ROW + idx),
    cells: Array.from(tr.querySelectorAll('td')).map((td) => td.textContent || ''),
  }));
  const totalRows = parseInt(table.dataset.totalRows || '', 10) || 101;
  return { headers, slice, totalRows };
}

function buildTable(headers, slice) {
  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'preview-sheet-scroll';

  const sheet = document.createElement('div');
  sheet.className = 'sheet';

  const table = document.createElement('table');
  table.setAttribute('aria-label', 'NanoCell CSV sample data preview (rows 17 to 28)');

  const colgroup = document.createElement('colgroup');
  for (let i = 0; i < headers.length + 1; i++) {
    const col = document.createElement('col');
    if (i === 0) col.className = 'col-row-header';
    if (COL_WIDTHS[i]) col.style.width = `${COL_WIDTHS[i]}px`;
    colgroup.appendChild(col);
  }
  table.appendChild(colgroup);

  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  const cornerTh = document.createElement('th');
  cornerTh.className = 'cell-header col-header row-header';
  cornerTh.scope = 'col';
  headTr.appendChild(cornerTh);

  for (const colName of headers) {
    const th = document.createElement('th');
    th.className = 'cell-header col-header';
    th.scope = 'col';
    th.textContent = colName;
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  slice.forEach(({ rowNumber, cells }) => {
    const tr = document.createElement('tr');

    const rowHeaderTd = document.createElement('td');
    rowHeaderTd.className = 'cell-header row-header';
    rowHeaderTd.textContent = String(rowNumber);
    tr.appendChild(rowHeaderTd);

    for (let x = 0; x < headers.length; x++) {
      const value = cells[x] ?? '';
      const td = document.createElement('td');
      td.dataset.coord = `${x + 1}:${rowNumber}`;

      const div = document.createElement('div');
      if (value) {
        div.className = classifyCell(value);
        if (!value.includes('&') && !value.includes('<') && !value.includes('\n')) {
          div.textContent = value;
        } else {
          div.innerHTML = formatCellHtml(value);
        }
      }
      td.appendChild(div);
      tr.appendChild(td);
    }

    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  sheet.appendChild(table);
  scrollWrap.appendChild(sheet);
  return scrollWrap;
}

function buildFooter(totalCols, totalRows, onThemeChange) {
  const footer = document.createElement('footer');
  footer.id = 'footer';

  const left = document.createElement('div');
  left.id = 'footer-left';
  left.textContent = `1:${START_ROW}`;

  const center = document.createElement('div');
  center.id = 'footer-center';

  const themeBar = document.createElement('div');
  themeBar.className = 'preview-theme-bar';
  themeBar.setAttribute('role', 'group');
  themeBar.setAttribute('aria-label', 'Preview theme');

  const buttons = THEMES.map((theme) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preview-theme-btn';
    btn.dataset.themeOption = theme;
    btn.textContent = theme;
    btn.setAttribute('aria-pressed', String(theme === 'nord'));
    if (theme === 'nord') btn.classList.add('active');
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      buttons.forEach((b) => {
        const isSelected = b === btn;
        b.classList.toggle('active', isSelected);
        b.setAttribute('aria-pressed', String(isSelected));
      });
      onThemeChange(theme);
    });
    themeBar.appendChild(btn);
    return btn;
  });

  themeBar.addEventListener('click', (e) => e.stopPropagation());
  center.appendChild(themeBar);

  const right = document.createElement('div');
  right.id = 'footer-right';
  right.textContent = `${totalCols}:${totalRows}`;

  const lock = new Glyph('edit_square', {
    id: 'lock',
    variant: 'status',
    title: 'editing file',
  });

  const statusRow = document.createElement('div');
  statusRow.className = 'footer-status';
  statusRow.append(left, center, right, lock);
  footer.append(statusRow);
  return { footer, left };
}

function syncFrameTheme(frameEl, shell, theme) {
  if (!frameEl) return;
  frameEl.dataset.theme = theme;
  const styles = getComputedStyle(shell);
  for (const token of FRAME_THEME_TOKENS) {
    const value = styles.getPropertyValue(`--${token}`).trim();
    if (value) frameEl.style.setProperty(`--hero-${token}`, value);
  }
}

export function mountHeroPreview(hostEl, frameEl) {
  if (!hostEl) return;

  const { headers, slice, totalRows } = readFallbackTable(hostEl);
  const shadow = hostEl.shadowRoot || hostEl.attachShadow({ mode: 'open' });

  const appStyle = document.createElement('style');
  appStyle.textContent = appStyleCss;

  const overrideStyle = document.createElement('style');
  overrideStyle.textContent = PREVIEW_OVERRIDE_CSS;

  const shell = document.createElement('div');
  shell.className = 'preview-shell';
  shell.setAttribute('data-theme', 'nord');

  shadow.replaceChildren(appStyle, overrideStyle, shell);
  syncFrameTheme(frameEl, shell, 'nord');

  const header = buildHeader();
  const totalCols = headers.length || 8;
  const tableWrap = buildTable(headers, slice);
  const { footer, left: footerLeft } = buildFooter(totalCols, totalRows, (theme) => {
    shell.setAttribute('data-theme', theme);
    syncFrameTheme(frameEl, shell, theme);
  });

  tableWrap.addEventListener('mouseover', (e) => {
    const td = e.target.closest('td[data-coord]');
    if (td) footerLeft.textContent = td.dataset.coord;
  });
  tableWrap.addEventListener('mouseleave', () => {
    footerLeft.textContent = `1:${START_ROW}`;
  });

  shell.append(header, tableWrap, footer);

  const windowBar = frameEl?.querySelector('.hero-window-bar');
  const windowMeta = frameEl?.querySelector('.window-meta');
  const defaultMetaText = windowMeta?.textContent || '';
  const setLaunchHint = (active) => {
    if (!windowMeta) return;
    windowMeta.textContent = active ? 'Click to open sample in editor →' : defaultMetaText;
  };

  shell.addEventListener('mouseover', (e) => {
    setLaunchHint(!e.target.closest('.preview-theme-bar'));
  });
  shell.addEventListener('mouseleave', () => setLaunchHint(false));

  shell.addEventListener('click', (e) => {
    if (e.target.closest('.preview-theme-bar')) return;
    openSampleApp();
  });

  if (windowBar) {
    windowBar.style.cursor = 'pointer';
    windowBar.addEventListener('mouseenter', () => setLaunchHint(true));
    windowBar.addEventListener('mouseleave', () => setLaunchHint(false));
    windowBar.addEventListener('click', () => openSampleApp());
  }
}
