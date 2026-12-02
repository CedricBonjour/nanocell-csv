/**
 * @file web/live-widgets.js
 * Shadow-DOM showcase wrappers around NanoCell's real UI components and
 * validation rule registry (<nc-live-validation-pane>, <nc-live-command-palette>,
 * <nc-live-context-menu>) for the landing page.
 */

import appCss from '../app/style.css?inline';
import {
  VALIDATION_RULE_DEFS,
  buildCommandCatalog,
  classifyCell,
  formatRuleLabel,
  formatRuleDescription,
} from '../app/core/catalog.js';
import { renderRuleCardsHtml } from '../app/js/Menus.js';
import '../app/js/Glyph.js';
import { defineEl, escapeHtml } from '../app/js/utils.js';
import { env, formatShortcut } from '../app/js/platform.js';

const WIDGET_SHADOW_OVERRIDES = `
  :host {
    display: block;
    text-align: left;
  }
  .nc-stage {
    --font-family-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, "Open Sans", "Helvetica Neue", sans-serif;
    --font-family-mono: "inconsolata", "Courier New", Courier, monospace;
    --glyph-size: 24px;
    --th-bg: var(--bg1);
    --th-txt: var(--txt-soft);
    --selected-bg: var(--bg1);
    --modal-bg: var(--bg1);
    --num-txt: var(--orange);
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
  .cmd-palette-backdrop,
  .cmd-palette-footer {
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
  .nc-val-pane .validation-pane-content {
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
  .nc-val-detail.hidden,
  .nc-val-list.hidden {
    display: none;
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
`;

const CONTEXT_MODES = [
  {
    id: 'col',
    label: 'Column Header',
    header: 'col : amount',
    targetCol: 3,
    targetCols: [3],
    items: ['copyTsv', 'copyHtml', 'copyMd', 'copyCsv', 'filter', 'sortAsc', 'sortDesc', 'format', 'insertLeft', 'insertRight', 'duplicateCol', 'shiftLeft', 'shiftRight', 'deleteCol'],
  },
  {
    id: 'selection',
    label: 'Range Selection',
    header: 'selection',
    targetCol: 2,
    targetCols: [],
    items: ['copyTsv', 'copyHtml', 'copyMd', 'copyCsv', 'copyDistinct', 'roundInt', 'roundDec', 'expand', 'clear', 'duplicateRow', 'duplicateCol', 'deleteRow', 'deleteCol'],
  },
  {
    id: 'corner',
    label: 'Sheet Corner',
    header: 'sheet',
    targetCol: null,
    targetCols: [],
    items: ['copyTsv', 'copyHtml', 'copyMd', 'copyCsv', 'toggleActionBar', 'transpose', 'fixTop', 'displayAllCols', 'clear'],
  },
  {
    id: 'format',
    label: 'Format Submenu',
    header: 'col : amount',
    targetCol: 2,
    targetCols: [2],
    items: ['copyTsv', 'copyHtml', 'copyMd', 'copyCsv', 'filter', 'sortAsc', 'sortDesc', 'format', 'insertLeft', 'insertRight', 'duplicateCol', 'shiftLeft', 'shiftRight', 'deleteCol'],
    openFormat: true,
  },
];

function createDemoCommands(onRun) {
  return buildCommandCatalog({ isMobile: env.isMobile, onRun });
}

function renderStage(shadowRoot, { theme, height, bodyHtml }) {
  shadowRoot.innerHTML = `
    <style>${appCss}\n${WIDGET_SHADOW_OVERRIDES}\n:host { height: ${height}px; }</style>
    <div class="nc-stage" data-theme="${escapeHtml(theme)}">${bodyHtml}</div>
  `;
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
    menu.classList.add('open');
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
    palette.filterCommand = (id) => id !== 'emptyString';
    palette.commands = createDemoCommands();
    mount.appendChild(palette);
    this._palette = palette;

    // Activate inline without calling palette.open() so page scroll never jumps on load
    palette.classList.add('open');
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
  dates: ['12/03/2026', '2026-03-12'],
  currency_split: ["CHF 4'500.-", '4500.00  |  CHF'],
  currency_inline: ['€1.234,56', '1234.56 EUR'],
  numbers: ['(1.250,50)', '-1250.50'],
  integers: ['1,234.80', '1235'],
  booleans: ['Yes / 0', 'true / false'],
  null_literals: ['N/A, #N/A, NULL', '(empty)'],
  clean_empty: ['"   \\t\\u200B "', '(empty)'],
  empty_rows_cols: ['Blank rows & columns', 'Removed cleanly'],
  duplicate_rows: ['Exact duplicate rows', 'Deduplicated'],
  trim_whitespace: ['  Alice   Smith  ', 'Alice Smith'],
  strip_accents: ['Genève / São Paulo', 'Geneve / Sao Paulo'],
  line_returns: ['Line 1\\nLine 2', 'Line 1 | Line 2'],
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
          <div class="nc-val-list validation-pane-content scroll">
            <div class="validation-rules-view">${rulesHtml}</div>
          </div>
          <div class="nc-val-detail hidden">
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
    this._listEl.classList.add('hidden');
    this._detailEl.classList.remove('hidden');
  }

  _showList() {
    this._detailEl.classList.add('hidden');
    this._listEl.classList.remove('hidden');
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

defineEl('nc-live-context-menu', NcLiveContextMenu);
defineEl('nc-live-command-palette', NcLiveCommandPalette);
defineEl('nc-live-validation-pane', NcLiveValidationPane);
defineEl('nc-live-currency-split', NcLiveCurrencySplit);
