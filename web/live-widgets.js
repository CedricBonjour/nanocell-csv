/**
 * @file web/live-widgets.js
 * Shadow-DOM showcase wrappers around NanoCell's real UI components and
 * validation rule registry (<nc-live-remote-links>, <nc-live-validation-pane>,
 * <nc-live-command-palette>, <nc-live-context-menu>, <nc-live-currency-split>)
 * for the landing page.
 */

import appCss from '../app/style.css?inline';
import {
  VALIDATION_RULE_DEFS,
  buildCommandCatalog,
  classifyCell,
  formatRuleLabel,
  formatRuleDescription,
} from '../app/core/catalog.ts';
import { renderRuleCardsHtml } from '../app/js/Menus.js';
import '../app/js/Glyph.js';
import { defineEl, escapeHtml, applyShadowStyles } from '../app/js/utils.js';
import { env, formatShortcut } from '../app/js/platform.js';

const WIDGET_SHADOW_OVERRIDES = `
  :host {
    display: block;
    text-align: left;
  }
  .nc-stage {
    display: flex;
    flex-direction: column;
    height: 100%;
    font-family: var(--font-family-ui);
    font-size: 13px;
    line-height: 1.4;
    color: var(--txt);
    background-color: var(--bg1);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    user-select: none;
    position: relative;
    box-sizing: border-box;
  }
  .nc-stage *, .nc-stage *::before, .nc-stage *::after {
    box-sizing: border-box;
  }
  .nc-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 7px 10px;
    background: var(--bg1);
    border-bottom: 1px solid var(--border);
  }
  .nc-bar-group {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 5px;
  }
  .nc-pill {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border);
    background: var(--bg2);
    color: var(--txt-soft);
    font-family: var(--font-family-ui);
    font-size: 11px;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 6px;
    cursor: pointer;
    line-height: 1.3;
    transition: border-color 0.14s ease, color 0.14s ease, background-color 0.14s ease;
  }
  .nc-pill ui-glyph {
    width: 13px;
    height: 13px;
    padding: 0;
    flex-shrink: 0;
  }
  .nc-pill[data-filter="preview"] ui-glyph::before {
    background-color: var(--yellow);
  }
  .nc-pill[data-filter="editable"] ui-glyph::before {
    background-color: var(--green);
  }
  .nc-pill:hover {
    border-color: var(--active);
    color: var(--txt);
  }
  .nc-pill.active {
    background: color-mix(in srgb, var(--active) 18%, var(--bg2));
    border-color: var(--active);
    color: var(--txt);
  }

  /* Inline ContextMenu (<ui-cmenu>) */
  .nc-cmenu-stage {
    flex: 1;
    min-height: 0;
    padding: 10px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    background: var(--bg2);
    overflow-y: auto;
  }
  ui-cmenu {
    position: relative !important;
    top: auto !important;
    left: auto !important;
    display: block !important;
    flex-shrink: 0;
    z-index: 1;
    width: 245px;
    max-width: 100%;
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.28);
  }

  /* Inline CommandPalette (<ui-command-palette>) */
  .nc-palette-mount {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  ui-command-palette {
    position: relative !important;
    inset: auto !important;
    display: flex !important;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    z-index: 1;
  }
  .cmd-palette-backdrop {
    display: none !important;
  }
  .cmd-palette-modal {
    position: relative !important;
    top: auto !important;
    left: auto !important;
    transform: none !important;
    margin: 0 !important;
    width: 100% !important;
    max-width: 100% !important;
    flex: 1;
    min-height: 0;
    height: 100%;
    border: none !important;
    border-radius: 0 !important;
    box-shadow: none !important;
  }
  .cmd-palette-list {
    flex: 1;
    min-height: 0;
    max-height: none;
    background: var(--modal-bg);
  }
  .cmd-palette-input {
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    background: var(--bg2);
    caret-color: var(--txt);
    user-select: text;
    outline: none;
  }
  .cmd-palette-input:focus {
    border-color: var(--active);
  }

  /* Inline ValidationPane */
  .nc-val-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    width: 100%;
    height: 100%;
    background: var(--modal-bg);
  }
  .nc-val-pane .drawer-content {
    flex: 1;
    min-height: 0;
  }
  .nc-val-pane .validation-rule-card {
    cursor: pointer;
    padding: 7px 10px;
  }
  .nc-val-pane .validation-rule-title {
    color: var(--txt);
  }
  .nc-val-detail {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .nc-val-detail-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 10px;
    background: var(--bg1);
    border-bottom: 1px solid var(--border);
  }
  .nc-val-back-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px 3px 5px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg2);
    color: var(--txt);
    font-family: var(--font-family-ui);
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: border-color 0.14s ease, background-color 0.14s ease;
  }
  .nc-val-back-btn:hover {
    border-color: var(--active);
    background: color-mix(in srgb, var(--active) 14%, var(--bg2));
  }
  .nc-val-detail-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    white-space: normal;
    padding: 16px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    background: var(--bg2);
  }
  .nc-val-detail-head {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .nc-val-detail-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--txt);
    flex: 1;
    min-width: 0;
  }
  .nc-val-detail-shortcut {
    font-family: var(--font-family-mono);
    font-size: 11px;
    color: var(--txt-soft);
    background: var(--bg1);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 2px 6px;
    white-space: nowrap;
  }
  .nc-val-detail-desc {
    margin: 0;
    font-size: 13px;
    line-height: 1.55;
    color: var(--txt-soft);
    overflow-wrap: break-word;
  }
  .nc-val-detail-title, .nc-val-example {
    overflow-wrap: break-word;
  }
  .nc-val-example {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg1);
    border: 1px solid var(--border);
    font-family: var(--font-family-mono);
    font-size: 12px;
  }
  .nc-val-example-label {
    font-family: var(--font-family-ui);
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--txt-soft);
  }
  .nc-val-example-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .nc-val-old {
    color: var(--red);
    text-decoration: line-through;
    opacity: 0.9;
  }
  .nc-val-arrow {
    color: var(--txt-soft);
  }
  .nc-val-new {
    color: var(--green);
    font-weight: 600;
  }

  /* Inline Currency Split Sheet (<nc-live-currency-split>) */
  .nc-sheet-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    background: var(--bg2);
  }
  .nc-sheet-scroll table {
    width: 100%;
    height: auto;
    border-collapse: separate;
    border-spacing: 0;
    table-layout: fixed;
    font-family: var(--font-family-mono);
    font-size: 12.5px;
    background: var(--bg2);
  }
  .nc-sheet-scroll col.col-row-header {
    width: 36px;
  }
  .nc-sheet-scroll thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    height: 26px;
    padding: 0 7px;
    background: var(--bg1);
    color: var(--txt);
    font-weight: 700;
    text-align: left;
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    background-clip: padding-box;
  }
  .nc-sheet-scroll tbody td {
    height: 25px;
    padding: 0 7px;
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nc-sheet-scroll th:last-child,
  .nc-sheet-scroll td:last-child {
    border-right: none;
  }
  .nc-sheet-scroll tbody tr:last-child td {
    border-bottom: none;
  }
  .nc-sheet-scroll tbody td.row-header {
    background: var(--bg1);
    color: var(--txt-soft);
    text-align: center;
    padding: 0 4px;
  }
  .nc-sheet-scroll td > div {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nc-sheet-scroll td > div.num {
    color: var(--num-txt);
    text-align: right;
  }
  .nc-sheet-scroll td > div.non-compliant {
    color: var(--yellow);
  }
  .nc-sheet-scroll td.nc-iso-col > div {
    color: var(--green);
    font-weight: 600;
    text-align: center;
  }

  /* Inline Remote CSV Links (<nc-live-remote-links>) */
  .nc-remote-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    width: 100%;
    height: 100%;
    background: var(--modal-bg);
  }
  .nc-remote-pane .drawer-content {
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-color: var(--border) var(--bg1);
  }
  .nc-remote-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .nc-remote-card {
    text-decoration: none;
    color: inherit;
    padding: 7px 10px;
    gap: 9px;
  }
  .nc-remote-card > * {
    pointer-events: none;
  }
  .nc-remote-icon {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: var(--bg1);
    border: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
    padding: 4px;
  }
  .nc-remote-icon img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }
  .nc-remote-icon-mono {
    display: block;
    width: 100%;
    height: 100%;
    background-color: var(--txt);
    opacity: 0.9;
    -webkit-mask: var(--logo-url) center / contain no-repeat;
    mask: var(--logo-url) center / contain no-repeat;
  }
  .nc-remote-icon.is-placeholder ui-glyph {
    width: 16px;
    height: 16px;
    padding: 0;
  }
  .nc-remote-icon.is-placeholder ui-glyph::before {
    background-color: var(--txt-soft);
    opacity: 0.65;
  }
  .nc-remote-card:focus,
  .nc-remote-card:hover {
    text-decoration: none;
    border-color: var(--border);
    box-shadow: none;
    outline: none;
  }
  .nc-remote-card.is-hovered {
    border-color: var(--blue);
    background-color: color-mix(in srgb, var(--blue) 6%, var(--bg2));
  }
  .nc-remote-card:focus-visible {
    border-color: var(--active);
    box-shadow: 0 0 0 1px var(--active);
    outline: none;
  }
  .nc-remote-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .nc-remote-card .validation-rule-title {
    color: var(--txt);
  }
  .nc-remote-domain {
    font-family: var(--font-family-mono);
    font-size: 11px;
    color: var(--txt-soft);
  }
  .nc-remote-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    border-radius: 4px;
    font-family: var(--font-family-mono);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.3;
    flex-shrink: 0;
    white-space: nowrap;
    color: var(--txt-soft);
    background: var(--bg1);
    border: 1px solid var(--border);
  }
`;

const CONTEXT_MODES = [
  {
    id: 'col',
    label: 'Column Header',
    header: 'col : amount',
    targetCol: 3,
    targetCols: [3],
    items: ['copyTsv', 'copyHtml', 'copyMarkdown', 'copyCsv', 'copyDistinct', 'filter', 'sortAscending', 'sortDescending', 'format', 'insertLeft', 'insertRight', 'duplicateCol', 'shiftLeft', 'shiftRight', 'deleteCol'],
  },
  {
    id: 'selection',
    label: 'Range Selection',
    header: 'selection',
    targetCol: 2,
    targetCols: [2],
    items: ['copyTsv', 'copyHtml', 'copyMarkdown', 'copyCsv', 'copyDistinct', 'filter', 'format', 'integer', 'decimal', 'expand', 'transpose', 'delete', 'duplicateRow', 'duplicateCol', 'deleteRow', 'deleteCol'],
  },
  {
    id: 'corner',
    label: 'Sheet Corner',
    header: 'sheet',
    targetCol: null,
    targetCols: [0, 1, 2, 3],
    items: ['copyTsv', 'copyHtml', 'copyMarkdown', 'copyCsv', 'copyDistinct', 'toggleActionBar', 'fixTop', 'displayAllCols', 'format', 'transpose', 'delete'],
    actionIcons: { toggleActionBar: 'checkbox_on' },
  },
  {
    id: 'format',
    label: 'Format Submenu',
    header: 'col : amount',
    targetCol: 2,
    targetCols: [2],
    items: ['copyTsv', 'copyHtml', 'copyMarkdown', 'copyCsv', 'copyDistinct', 'filter', 'sortAscending', 'sortDescending', 'format', 'insertLeft', 'insertRight', 'duplicateCol', 'shiftLeft', 'shiftRight', 'deleteCol'],
    openFormat: true,
  },
];

function createDemoCommands(onRun) {
  return buildCommandCatalog({ isMobile: env.isMobile, onRun });
}

function renderStage(shadowRoot, { theme, height, bodyHtml }) {
  if (shadowRoot.host) shadowRoot.host.style.height = `${height}px`;
  const stageHtml = `<div class="nc-stage" data-theme="${escapeHtml(theme)}">${bodyHtml}</div>`;
  if (applyShadowStyles(shadowRoot, [appCss, WIDGET_SHADOW_OVERRIDES])) {
    shadowRoot.innerHTML = stageHtml;
  } else {
    shadowRoot.innerHTML = `<style>${appCss}\n${WIDGET_SHADOW_OVERRIDES}</style>${stageHtml}`;
  }
}

function parseStageConfig(el) {
  return {
    theme: el.getAttribute('theme') || 'nord',
    height: parseInt(el.getAttribute('height') || '340', 10) || 340,
  };
}

class NcLiveContextMenu extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._mode = 'col';
    this._menu = null;
  }

  connectedCallback() {
    const { theme, height } = parseStageConfig(this);
    this._mode = this.getAttribute('mode') || 'col';
    const showSwitcher = this.getAttribute('switcher') !== 'false';
    const pillsHtml = CONTEXT_MODES.map(({ id, label }) =>
      `<button type="button" class="nc-pill${this._mode === id ? ' active' : ''}" data-mode="${id}">${label}</button>`
    ).join('');

    renderStage(this.shadowRoot, {
      theme,
      height,
      bodyHtml: `
        ${showSwitcher ? `
          <div class="nc-bar">
            <div class="nc-bar-group" role="group" aria-label="Context target">
              ${pillsHtml}
            </div>
          </div>
        ` : ''}
        <div class="nc-cmenu-stage"></div>
      `,
    });

    const menuStage = this.shadowRoot.querySelector('.nc-cmenu-stage');
    const menu = document.createElement('ui-cmenu');
    menu.inline = true;
    menu.setAttribute('open', '');
    menu.commands = createDemoCommands();
    menuStage.appendChild(menu);
    this._menu = menu;
    this._applyMode(this._mode);

    this.shadowRoot.querySelector('.nc-stage').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (!btn) return;
      const mode = btn.getAttribute('data-mode');
      this.shadowRoot.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      this._applyMode(mode);
    });
  }

  _applyMode(modeId) {
    this._mode = modeId;
    if (!this._menu) return;
    const cfg = CONTEXT_MODES.find((m) => m.id === modeId) || CONTEXT_MODES[0];
    this._menu.showContext({
      header: cfg.header,
      items: cfg.items,
      targetCol: cfg.targetCol,
      targetCols: cfg.targetCols,
      view: cfg.openFormat ? 'format' : 'main',
      actionIcons: cfg.actionIcons,
    });
  }
}

class NcLiveCommandPalette extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    const { theme, height } = parseStageConfig(this);
    const initialQuery = this.getAttribute('query') || '';

    renderStage(this.shadowRoot, {
      theme,
      height,
      bodyHtml: `<div class="nc-palette-mount"></div>`,
    });

    const mount = this.shadowRoot.querySelector('.nc-palette-mount');
    const palette = document.createElement('ui-command-palette');
    palette.inline = true;
    const hiddenDemoCommands = new Set(['emptyString', 'installApp', 'clearFilters', 'toggleFilterPause', 'extractFiltered', 'copyShareLink']);
    palette.filterCommand = (id) => !hiddenDemoCommands.has(id);
    palette.commands = createDemoCommands();
    mount.appendChild(palette);
    this._palette = palette;

    // Activate inline without calling palette.open() so page scroll never jumps on load
    palette.setAttribute('open', '');
    palette.querySelector('.cmd-palette-close')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setQuery('');
    });
    this.setQuery(initialQuery);
  }

  setQuery(query) {
    if (!this._palette?.inputEl) return;
    this._palette.inputEl.value = query;
    this._palette.filterCommands();
  }
}

const VALIDATION_RULE_EXAMPLES = {
  headers: ['First Name (USD)', 'first_name_usd'],
  dates: ['25/03/2026', '2026-03-25'],
  currency_split: ["CHF 4'500.-", '4500.00  |  CHF'],
  currency_inline: ['€1.234,56', '1234.56 EUR'],
  numbers: ['(1.250,50)', '-1250.50'],
  integers: ['1,234.80', '1235'],
  booleans: ['Yes / 0', 'true / false'],
  null_literals: ['N/A, #N/A, NULL', '(empty)'],
  clean_empty: ['"   \\t\\u200B "', '(empty)'],
  empty_rows_cols: ['Blank rows & columns', 'Removed cleanly'],
  duplicate_rows: ['Exact duplicate rows', 'Deduplicated'],
  comment_rows_hash: ['# comment rows', 'Removed cleanly'],
  comment_rows_slash: ['// comment rows', 'Removed cleanly'],
  trim_whitespace: ['  Alice   Smith  ', 'Alice Smith'],
  strip_accents: ['Genève / São Paulo', 'Geneve / Sao Paulo'],
  line_returns: ['Line 1\\nLine 2', 'Line 1|Line 2'],
  double_quotes: ['Linear "Pro"', "Linear 'Pro'"],
  text_commas: ['Stripe, Inc.', 'Stripe - Inc.'],
  lowercase: ['ACME Corp', 'acme corp'],
  uppercase: ['eur / usd', 'EUR / USD'],
  titlecase: ['john doe', 'John Doe'],
};

class NcLiveValidationPane extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._scrollTop = 0;
  }

  connectedCallback() {
    const { theme, height } = parseStageConfig(this);
    const rulesHtml = renderRuleCardsHtml(VALIDATION_RULE_DEFS, { showArrow: true, showDesc: false });

    renderStage(this.shadowRoot, {
      theme,
      height,
      bodyHtml: `
        <div class="nc-val-pane">
          <div class="nc-val-list drawer-content scroll">
            <div class="validation-rules-view">${rulesHtml}</div>
          </div>
          <div class="nc-val-detail" hidden>
            <div class="nc-val-detail-bar">
              <button type="button" class="nc-val-back-btn">
                <ui-glyph icon="arrow_left" variant="static" size="xs"></ui-glyph>
                <span>Back</span>
              </button>
            </div>
            <div class="nc-val-detail-body scroll"></div>
          </div>
        </div>
      `,
    });

    this._listEl = this.shadowRoot.querySelector('.nc-val-list');
    this._detailEl = this.shadowRoot.querySelector('.nc-val-detail');
    this._detailBody = this.shadowRoot.querySelector('.nc-val-detail-body');

    this._listEl.addEventListener('click', (e) => {
      const card = e.target.closest('.validation-rule-card[data-rule-id]');
      if (!card) return;
      const rule = VALIDATION_RULE_DEFS.find((r) => r.id === card.dataset.ruleId);
      if (rule) this._showDetail(rule);
    });

    this.shadowRoot.querySelector('.nc-val-back-btn').addEventListener('click', () => this._showList());
  }

  _showDetail(rule) {
    this._scrollTop = this._listEl.scrollTop;
    const shortcut = formatShortcut(rule);
    const example = VALIDATION_RULE_EXAMPLES[rule.id];
    this._detailBody.innerHTML = `
      <div class="nc-val-detail-head">
        <ui-glyph icon="${rule.icon}" variant="static"></ui-glyph>
        <div class="nc-val-detail-title">${escapeHtml(formatRuleLabel(rule))}</div>
        ${shortcut ? `<span class="nc-val-detail-shortcut">${escapeHtml(shortcut)}</span>` : ''}
      </div>
      <p class="nc-val-detail-desc">${escapeHtml(formatRuleDescription(rule))}</p>
      ${example ? `
        <div class="nc-val-example">
          <span class="nc-val-example-label">Example</span>
          <div class="nc-val-example-row">
            <span class="nc-val-old">${escapeHtml(example[0])}</span>
            <span class="nc-val-arrow">&rarr;</span>
            <span class="nc-val-new">${escapeHtml(example[1])}</span>
          </div>
        </div>
      ` : ''}
    `;
    this._listEl.hidden = true;
    this._detailEl.hidden = false;
  }

  _showList() {
    this._detailEl.hidden = true;
    this._listEl.hidden = false;
    this._listEl.scrollTop = this._scrollTop;
  }
}

const CURRENCY_SPLIT_ROWS = [
  ['€1.234,56', '1234.56', 'EUR'],
  ['($3,200.50)', '-3200.50', 'USD'],
  ["CHF 4'500.-", '4500.00', 'CHF'],
  ['1 850,00 €', '1850.00', 'EUR'],
  ['£2,340.50', '2340.50', 'GBP'],
  ['¥185,000', '185000.00', 'JPY'],
  ["SFr. 2'400.-", '2400.00', 'CHF'],
  ['₹1,23,456.78', '123456.78', 'INR'],
  ["Fr. 9'472.73", '9472.73', 'CHF'],
  ['US$ 8,940.15', '8940.15', 'USD'],
  ['15 400,50 EUR', '15400.50', 'EUR'],
  ['(€1.420,00)', '-1420.00', 'EUR'],
  ['CA$ 1,250.00', '1250.00', 'CAD'],
  ['AU$ 640.50', '640.50', 'AUD'],
  ['R$ 3.450,00', '3450.00', 'BRL'],
  ['HK$ 12,800', '12800.00', 'HKD'],
  ['890,50 zł', '890.50', 'PLN'],
  ['kr 4 200,00', '4200.00', 'SEK'],
  ['₩ 1,450,000', '1450000.00', 'KRW'],
  ['CAD $50.00', '50.00', 'CAD'],
];

class NcLiveCurrencySplit extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._split = false;
  }

  connectedCallback() {
    const { theme, height } = parseStageConfig(this);
    this._split = this.getAttribute('mode') === 'split';

    renderStage(this.shadowRoot, {
      theme,
      height,
      bodyHtml: `
        <div class="nc-bar">
          <div class="nc-bar-group" role="group" aria-label="Currency transform view">
            <button type="button" class="nc-pill${!this._split ? ' active' : ''}" data-view="raw">Raw</button>
            <button type="button" class="nc-pill${this._split ? ' active' : ''}" data-view="split">Format &amp; Split</button>
          </div>
        </div>
        <div class="nc-sheet-scroll scroll">
          <table>
            <colgroup>
              <col class="col-row-header">
              <col>
              <col>
            </colgroup>
            <thead>
              <tr>
                <th></th>
                <th>amount</th>
                <th class="nc-col2-head"></th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>
      `,
    });

    this._col2Head = this.shadowRoot.querySelector('.nc-col2-head');
    this._tbody = this.shadowRoot.querySelector('tbody');
    this._renderRows();

    this.shadowRoot.querySelector('.nc-stage').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-view]');
      if (!btn) return;
      const nextSplit = btn.getAttribute('data-view') === 'split';
      if (nextSplit === this._split) return;
      this._split = nextSplit;
      this.shadowRoot.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
      this._renderRows();
    });
  }

  _renderRows() {
    if (!this._tbody) return;
    const isSplit = this._split;
    if (this._col2Head) this._col2Head.textContent = isSplit ? 'amount_currency' : '';
    this._tbody.innerHTML = CURRENCY_SPLIT_ROWS.map(([raw, formatted, iso3], idx) => {
      const col1 = isSplit ? formatted : raw;
      const col2 = isSplit ? iso3 : '';
      const cls1 = classifyCell(col1, { activeSep: ',', highlightNonCompliant: true });
      return `
        <tr>
          <td class="row-header">${idx + 1}</td>
          <td><div${cls1 ? ` class="${cls1}"` : ''}>${escapeHtml(col1)}</div></td>
          <td${isSplit ? ' class="nc-iso-col"' : ''}><div>${escapeHtml(col2)}</div></td>
        </tr>
      `;
    }).join('');
  }
}

const REMOTE_DEMO_LINKS = [
  // --- >10 MB O(1) HTTP Range Previews ---
  {
    title: 'World Bank International Debt',
    domain: 'data360files.worldbank.org',
    size: '72.6 GB',
    mode: 'preview',
    url: 'https://data360files.worldbank.org/data360-data/data/WB_IDS/WB_IDS.csv',
  },
  {
    title: 'MIT Supercloud GPU Telemetry',
    domain: 'mit-supercloud-dataset.s3.us-west-2.amazonaws.com',
    size: '44.2 GB',
    mode: 'preview',
    url: 'https://mit-supercloud-dataset.s3.us-west-2.amazonaws.com/2022-hpca/nvidia_smi.csv',
  },
  {
    title: 'NIH DNA Sequencing Archive',
    domain: 'ftp.ncbi.nlm.nih.gov',
    size: '36.0 GB',
    mode: 'preview',
    url: 'https://ftp.ncbi.nlm.nih.gov/sra/reports/Metadata/SRA_Accessions.tab',
  },
  {
    title: 'E-Commerce Store Behavior',
    domain: 'huggingface.co',
    size: '14.8 GB',
    mode: 'preview',
    url: 'https://huggingface.co/datasets/kevykibbz/ecommerce-behavior-data-from-multi-category-store_oct-nov_2019/resolve/main/ecommerce-behavior-data-from-multi-category-store_oct-nov_2019.csv',
  },
  {
    title: 'FDA Patient Safety Reports',
    domain: 'dataverse.harvard.edu',
    size: '1.97 GB',
    mode: 'preview',
    url: 'https://dataverse.harvard.edu/api/access/datafile/4416428',
  },
  {
    title: 'NOAA Global Daily Weather (2024)',
    domain: 'noaa-ghcn-pds.s3.amazonaws.com',
    size: '1.38 GB',
    mode: 'preview',
    url: 'https://noaa-ghcn-pds.s3.amazonaws.com/csv/by_year/2024.csv',
  },
  {
    title: 'Global Tuna & Shark Catch (1950–2024)',
    domain: 'zenodo.org',
    size: '625 MB',
    mode: 'preview',
    url: 'https://zenodo.org/api/records/20834708/files/global_catch_ird_level2_1950_2024_harmonized.csv/content',
  },
  {
    title: 'France Condominium Registry',
    domain: 'static.data.gouv.fr',
    size: '453 MB',
    mode: 'preview',
    url: 'https://static.data.gouv.fr/resources/registre-national-dimmatriculation-des-coproprietes/20260105-104918/fichier-t3-2025.csv',
  },

  // --- <10 MB Editable Datasets ---
  {
    title: 'UNESCO Intangible Cultural Heritage',
    domain: 'data.unesco.org',
    size: '5.6 MB',
    mode: 'editable',
    url: 'https://data.unesco.org/api/explore/v2.1/catalog/datasets/ich001/exports/csv?lang=en&use_labels=true',
  },
  {
    title: 'NASA Meteorite Landings (45k)',
    domain: 'raw.githubusercontent.com',
    size: '3.7 MB',
    mode: 'editable',
    url: 'https://raw.githubusercontent.com/rfordatascience/tidytuesday/main/data/2019/2019-06-11/meteorites.csv',
  },
  {
    title: 'Netflix Movies & TV Shows',
    domain: 'kaggle.com',
    size: '3.4 MB',
    mode: 'editable',
    url: 'https://www.kaggle.com/api/v1/datasets/download/shivamb/netflix-shows',
  },
  {
    title: 'USGS Live Global Earthquakes (30d)',
    domain: 'earthquake.usgs.gov',
    size: '1.9 MB',
    mode: 'editable',
    url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_month.csv',
  },
  {
    title: 'CDC Leading Causes of Death (US)',
    domain: 'data.cdc.gov',
    size: '823 KB',
    mode: 'editable',
    url: 'https://data.cdc.gov/api/views/bi63-dtpu/rows.csv?accessType=DOWNLOAD',
  },
  {
    title: 'NASA Daily Solar & Weather (Paris)',
    domain: 'power.larc.nasa.gov',
    size: '677 KB',
    mode: 'editable',
    url: 'https://power.larc.nasa.gov/api/temporal/daily/point?parameters=T2M,T2M_MAX,T2M_MIN,PRECTOTCORR,ALLSKY_SFC_SW_DWN,WS10M&community=RE&longitude=2.3522&latitude=48.8566&start=19840101&end=20251231&format=CSV&header=false',
  },
  {
    title: 'EU Minimum Wages',
    domain: 'ec.europa.eu',
    size: '403 KB',
    mode: 'editable',
    url: 'https://ec.europa.eu/eurostat/api/dissemination/sdmx/2.1/data/earn_mw_cur?format=SDMX-CSV',
  },
];

const REMOTE_DOMAIN_LOGOS = [
  { match: /(?:^|\.)worldbank\.org$/i, src: '/ext/world-bank-logo.svg' },
  { match: /(?:^|\.)mit-supercloud-dataset\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i, src: '/ext/mit-logo.svg' },
  { match: /(?:^|\.)(?:nih\.gov|clinicaltrials\.gov)$/i, src: '/ext/nih-logo.svg' },
  { match: /(?:^|\.)huggingface\.co$/i, src: '/ext/huggingface-logo.svg' },
  { match: /(?:^|\.)harvard\.edu$/i, src: '/ext/harvard-logo.svg' },
  { match: /(?:^|\.)gouv\.fr$/i, src: '/ext/gouv-fr-logo.svg' },
  { match: /(?:^|\.)noaa-ghcn-pds\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i, src: '/ext/noaa-logo.svg' },
  { match: /(?:^|\.)zenodo\.org$/i, src: '/ext/zenodo-logo.svg' },
  { match: /(?:^|\.)unesco\.org$/i, src: '/ext/unesco-logo.svg' },
  { match: /(?:^|\.)kaggle\.com$/i, src: '/ext/kaggle-logo.svg' },
  { match: /(?:^|\.)usgs\.gov$/i, src: '/ext/usgs-logo.svg' },
  { match: /(?:^|\.)cdc\.gov$/i, src: '/ext/cdc-logo.svg' },
  { match: /(?:^|\.)nasa\.gov$/i, src: '/ext/nasa-logo.svg' },
  { match: /(?:^|\.)ec\.europa\.eu$/i, src: '/ext/eu-flag.svg' },
  { match: /(?:^|\.)(?:github\.com|githubusercontent\.com)$/i, src: '/ext/github-logo.svg', mono: true },
];

function resolveRemoteDomainLogo(domain = '') {
  return REMOTE_DOMAIN_LOGOS.find((entry) => entry.match.test(domain)) || null;
}

class NcLiveRemoteLinks extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._hoveredCard = null;
    this._pointer = null;
    this._unbindHoverSync = null;
  }

  connectedCallback() {
    const { theme, height } = parseStageConfig(this);

    renderStage(this.shadowRoot, {
      theme,
      height,
      bodyHtml: `
        <div class="nc-remote-pane">
          <div class="drawer-content scroll">
            <div class="nc-remote-list"></div>
          </div>
        </div>
      `,
    });

    this._scrollEl = this.shadowRoot.querySelector('.drawer-content');
    this._listEl = this.shadowRoot.querySelector('.nc-remote-list');
    this._hoveredCard = null;
    this._pointer = null;
    this._renderItems();
    this._bindHoverSync();
  }

  disconnectedCallback() {
    this._unbindHoverSync?.();
  }

  _setHoveredCard(card) {
    if (card === this._hoveredCard) return;
    if (this._hoveredCard) this._hoveredCard.classList.remove('is-hovered');
    this._hoveredCard = card || null;
    if (this._hoveredCard) this._hoveredCard.classList.add('is-hovered');
  }

  _syncHoverFromPoint() {
    if (!this._pointer || !this._scrollEl || !this._listEl) {
      this._setHoveredCard(null);
      return;
    }
    const { x, y } = this._pointer;
    const rect = this._scrollEl.getBoundingClientRect();
    const contentRight = rect.left + this._scrollEl.clientWidth;
    const contentBottom = rect.top + this._scrollEl.clientHeight;
    if (x < rect.left || x >= contentRight || y < rect.top || y >= contentBottom) {
      this._setHoveredCard(null);
      return;
    }
    const hit = this.shadowRoot.elementFromPoint?.(x, y)?.closest?.('.nc-remote-card') || null;
    this._setHoveredCard(hit && this._listEl.contains(hit) ? hit : null);
  }

  _bindHoverSync() {
    this._unbindHoverSync?.();
    const scroller = this._scrollEl;
    if (!scroller) return;

    const onPointerMove = (e) => {
      if (e.pointerType === 'touch') return;
      this._pointer = { x: e.clientX, y: e.clientY };
      const card = e.target?.closest?.('.nc-remote-card') || null;
      this._setHoveredCard(card && this._listEl?.contains(card) ? card : null);
    };
    const onPointerLeave = () => {
      this._pointer = null;
      this._setHoveredCard(null);
    };
    const onScroll = () => {
      if (!this._pointer) return;
      this._syncHoverFromPoint();
    };
    const onBlur = () => {
      this._pointer = null;
      this._setHoveredCard(null);
    };

    scroller.addEventListener('pointerover', onPointerMove);
    scroller.addEventListener('pointermove', onPointerMove);
    scroller.addEventListener('pointerleave', onPointerLeave);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('blur', onBlur);

    this._unbindHoverSync = () => {
      scroller.removeEventListener('pointerover', onPointerMove);
      scroller.removeEventListener('pointermove', onPointerMove);
      scroller.removeEventListener('pointerleave', onPointerLeave);
      scroller.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('blur', onBlur);
      this._unbindHoverSync = null;
    };
  }

  _renderItems() {
    if (!this._listEl) return;

    this._listEl.innerHTML = REMOTE_DEMO_LINKS.map((item) => {
      const isPreview = item.mode === 'preview';
      const href = `/app/?link=${encodeURIComponent(item.url)}`;
      const modeLabel = isPreview ? 'O(1) Preview (>10 MB)' : 'Editable (≤10 MB)';
      const logo = resolveRemoteDomainLogo(item.domain);
      const iconHtml = logo
        ? (logo.mono
          ? `<span class="nc-remote-icon" aria-hidden="true"><span class="nc-remote-icon-mono" style="--logo-url: url('${escapeHtml(logo.src)}')"></span></span>`
          : `<span class="nc-remote-icon" aria-hidden="true"><img src="${escapeHtml(logo.src)}" alt="" width="20" height="20"></span>`)
        : `<span class="nc-remote-icon is-placeholder" aria-hidden="true"><ui-glyph icon="csv_file" variant="static" size="xs"></ui-glyph></span>`;

      return `
        <a class="validation-rule-card nc-remote-card" href="${escapeHtml(href)}" target="_blank" rel="noopener" title="Open ${escapeHtml(item.title)} (${escapeHtml(item.size)} — ${modeLabel})">
          ${iconHtml}
          <div class="nc-remote-body">
            <div class="validation-rule-title truncate">${escapeHtml(item.title)}</div>
            <div class="nc-remote-domain truncate">${escapeHtml(item.domain)}</div>
          </div>
          <span class="nc-remote-badge">${escapeHtml(item.size)}</span>
          <ui-glyph icon="arrow_right" variant="static" size="xs" class="glyph-dim"></ui-glyph>
        </a>
      `;
    }).join('');
  }
}

defineEl('nc-live-remote-links', NcLiveRemoteLinks);
defineEl('nc-live-context-menu', NcLiveContextMenu);
defineEl('nc-live-command-palette', NcLiveCommandPalette);
defineEl('nc-live-validation-pane', NcLiveValidationPane);
defineEl('nc-live-currency-split', NcLiveCurrencySplit);
