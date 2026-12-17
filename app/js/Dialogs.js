/**
 * @file app/js/Dialogs.js
 * Modal dialog manager (#dialog), Settings dialog, About dialog (<ui-about>),
 * and Cell Preview / Editor layover dialog (<ui-cell-dialog>).
 */

import { dom, getSheet, getCsvHandle, isPreserveQuotedEmpty, Setting, settings } from './state.js';
import { pwa, GITHUB_REPO_URL, getNewIssueUrl, getAppShare, env } from './platform.js';
import { ModalCoordinator, defineEl, bindOverlayKeys, getFocusableElements, emitChange, formatThousands, formatCompactBytes, getTodayIsoDate, clamp, isImeComposing, insertAtCursor, escapeHtml, copyToClipboard, normalizeRemoteCsvUrl, buildNanoCellLink } from './utils.js';
import { QUOTED_EMPTY_CELL, displayCellValue } from '../core/Dataframe.ts';
import { isUrl } from '../core/catalog.ts';
import { Glyph, createCheckboxRow } from './Glyph.js';
import { ListInput, NumInput } from './Control.js';
import { Notification, copyWithFeedback } from './Notification.js';
import { recentFilesStore, RECENT_DB_NAME } from './RecentFilesStore.js';

function buildDialogCard({ tag = 'div', title, desc = '', descHtml = '', bodyHtml = '', actionsHtml = '', role = '', wrap = true }) {
  const inner = `
    <${tag} class="remote-dialog-panel"${tag === 'form' ? ' novalidate' : ''}${role ? ` role="${role}" aria-label="${escapeHtml(title)}"` : ''}>
      <h2 class="remote-dialog-title">${escapeHtml(title)}</h2>
      <p class="remote-dialog-desc">${descHtml || escapeHtml(desc)}</p>
      ${bodyHtml}
      <div class="remote-dialog-actions">${actionsHtml}</div>
    </${tag}>
  `;
  const root = document.createElement('div');
  if (wrap) {
    root.className = 'remote-dialog-wrap';
    root.innerHTML = inner;
    return { root, panel: root.firstElementChild, actions: root.querySelector('.remote-dialog-actions') };
  }
  root.innerHTML = inner;
  const panel = root.firstElementChild;
  return { root: panel, panel, actions: panel.querySelector('.remote-dialog-actions') };
}

export class DialogManager {
  static container = null;

  static init(container) {
    this.container = container;
    this.handleOverlayKey = bindOverlayKeys(container, {
      onEscape: () => this.close(),
      getFocusables: () => this.getFocusableElements(),
      scrollContainer: container,
    });
  }

  static _clear() {
    this.container.lastFocused = null;
    this.container.innerHTML = '';
    this.container.toggleAttribute('open', false);
  }

  static open(element, { closeButton = true, autoFocus = true } = {}) {
    if (this.isBusy) this._clear();
    ModalCoordinator.activate(this);
    document.activeElement?.blur();
    getSheet()?.finder?.close?.();

    this.container.toggleAttribute('open', true);
    this.container.appendChild(element);

    if (closeButton) {
      this.container.appendChild(new Glyph('off', {
        id: 'close-dialog',
        variant: 'reject',
        title: 'Close (Esc)',
        onClick: () => this.close(),
      }));
    }

    const firstFocusable = autoFocus ? this.getFocusableElements()[0] : null;
    if (firstFocusable) {
      this.container.lastFocused = firstFocusable;
      setTimeout(() => firstFocusable.focus(), 0);
    }
  }

  static close() {
    if (!this.isBusy) return;
    this._clear();
    ModalCoordinator.deactivate(this);
  }

  static get isBusy() { return Boolean(this.container?.hasAttribute('open')); }

  static getFocusableElements() {
    return getFocusableElements(this.container);
  }
}

const SETTING_HELP = {
  theme: {
    description: 'Color palette applied across the grid, side drawers, and dialogs. You can also cycle themes anytime with Alt+T.',
  },
  font: {
    description: 'Base font size (in pixels) used in the spreadsheet grid. Changing it automatically recalculates visible rows and columns.',
  },
  gridMode: {
    description: 'Controls how many rows and columns are rendered in the viewport. Auto fills the window dynamically; Manual uses fixed Rows and Cols counts.',
    useCase: 'Switch to Manual if you want a fixed-size grid regardless of window resizing.',
  },
  rows: {
    description: 'Fixed number of visible rows in the grid when Grid Sizing is set to Manual.',
  },
  cols: {
    description: 'Fixed number of visible columns in the grid when Grid Sizing is set to Manual.',
  },
  colSizing: {
    description: 'Distributes column widths across the viewport. Equal gives every column the same width; Smart sizes each column proportionally to its content.',
    useCase: 'Use Smart when tables mix short IDs or flags with long text descriptions.',
  },
  actionBar: {
    description: 'Shows or hides the top toolbar. Toggle anytime with Ctrl+M.',
    useCase: 'Hide it for maximum vertical grid space when working primarily with keyboard shortcuts and the Command Palette (Ctrl+P).',
  },
  shortcutHints: {
    description: 'Displays keyboard shortcut badges on tooltips and UI controls.',
  },
  highlightNonCompliant: {
    description: 'Highlights cells in warning color when their text contains the active delimiter, active quote character, embedded line returns, or (in Backslash modes) backslashes (\\).',
    useCase: 'Helps spot values that require quoting or could break naive line-by-line scripts and legacy CSV importers.',
    example: 'Widget, Pro  |  He said "Hi"  |  Line 1\\nLine 2',
  },
  encoding: {
    description: 'Default character encoding for new sheets and fallback when encoding cannot be auto-detected. Opened files preserve their detected encoding in File Info (Ctrl+I).',
    useCase: 'Keep UTF-8 for modern tools, or set Windows-1252 / Shift-JIS / GB18030 if you routinely create files for legacy regional software.',
  },
  delimiter: {
    description: 'Default column separator for new sheets. Opened files auto-detect and keep their own delimiter (including Ctrl-A \\x01 for Hive) in File Info (Ctrl+I).',
    useCase: 'Use Comma (,) for RFC 4180, Semicolon (;) for European Excel, Tab (TAB) for TSV, Pipe (|) / Caret (^) / Tilde (~) / Colon (:) for ETL dumps, Ctrl-A (\\x01) for Apache Hive, or Custom... for any 1-byte/hex separator.',
    example: 'Comma: a,b,c  |  Pipe: a|b|c  |  Hive Ctrl-A: a\\x01b\\x01c',
  },
  customDelimiter: {
    description: 'Custom single-character separator or hex control code (\\xHH, e.g. \\x1F Unit Separator) used when Default delimiter is set to Custom....',
    useCase: 'Ideal for legacy ERP, mainframe, or proprietary data warehouse dumps using non-standard field separators.',
    example: '\\x1F (ASCII Unit Separator)  |  #  |  $',
  },
  quoteChar: {
    description: 'Default quote character used to wrap fields containing delimiters or line breaks. Can be changed per file in File Info (Ctrl+I).',
    useCase: 'Keep Double (") for RFC 4180, Excel, PostgreSQL, and Pandas. Use Single (\') for Snowflake/SQL exports with FIELD_OPTIONALLY_ENCLOSED_BY=\'\\\'\', or None for unquoted Hive/Hadoop Ctrl-A dumps.',
    example: 'Double: "Hello, world"  |  Single: \'Hello, world\'  |  None: raw text',
  },
  escapeMode: {
    description: 'Default escape character standard for both reading and writing quotes and special characters. Explicit and predictable; can be changed per file in File Info (Ctrl+I).',
    useCase: 'Use RFC 4180 ("") for Excel, PostgreSQL, Pandas, DuckDB, and BigQuery. Use Backslash (\\" \\\\) for Apache Spark and Snowflake (preserves Windows paths like C:\\new\\table). Use Backslash + C (\\n \\t) for MySQL SELECT INTO OUTFILE and Apache Hive where \\n, \\r, \\t, \\0 are decoded.',
    example: 'RFC 4180:      "He said ""Hi"""  (C:\\new stays literal)\nBackslash:     "He said \\"Hi\\""  (C:\\new stays literal)\nBackslash + C: "Line 1\\nLine 2"  (\\n -> newline, \\t -> tab)',
  },
  nullToken: {
    description: 'Explicit string token representing SQL NULL on read and empty cells on write. Can be changed per file in File Info (Ctrl+I).',
    useCase: 'Keep Empty (,,) for RFC 4180, Excel, and PostgreSQL. Set \\N for MySQL LOAD DATA / SELECT INTO OUTFILE and Apache Hive/Trino dumps so unquoted \\N reads as empty NULL while quoted "\\N" stays literal text.',
    example: '1,\\N,"\\N"  ->  1, [empty NULL], literal "\\N"',
  },
  preserveQuotedEmpty: {
    description: 'Controls whether unquoted empty fields (,,) are kept distinct from quoted empty strings (,"",) on read, display, macros, and save. Can be toggled per file in File Info (Ctrl+I).',
    useCase: 'Keep Off for RFC 4180 and QUOTE_ALL exports. Set Auto (detect "") for PostgreSQL COPY CSV workflows (automatically activates when a file mixes unquoted fields with ,"") or On to always preserve "".',
    example: '1,,""  ->  col 2 = blank (NULL), col 3 = empty string ("")',
  },
  commentChar: {
    description: 'Skips lines beginning with this prefix (ignoring leading spaces) during CSV parsing and large-file indexing. Can be changed per file in File Info (Ctrl+I).',
    useCase: 'Keep None for RFC 4180. Set # for Pandas / scientific metadata headers, or // / -- for annotated ETL and SQL exports.',
    example: '# Generated 2026-01-01\\nid,value\\n1,42  ->  starts at id,value',
  },
  lineTerminator: {
    description: 'Default row line ending for new sheets (CRLF or LF). Opened files preserve their detected line ending in File Info (Ctrl+I).',
    useCase: 'Use CRLF (\\r\\n) for RFC 4180 and Windows tools; use LF (\\n) for Linux, macOS, Git, dbt, and Unix pipelines.',
  },
  trailingNewline: {
    description: 'Appends a single final line ending after the last row when saving. Off by default per RFC 4180; can be toggled per file in File Info (Ctrl+I).',
    useCase: 'Turn On for POSIX/Linux CLI tools (wc -l, cat, awk), Git diffs ("No newline at end of file"), and dbt seed CSVs.',
  },
  hasBom: {
    description: 'Prepends a UTF-8 or UTF-16 Byte Order Mark (BOM) when saving new sheets. Opened files preserve whether a BOM was present unless changed in File Info (Ctrl+I).',
    useCase: 'Turn On if colleagues open UTF-8 files with accents or CJK text by double-clicking in Excel on Windows.',
  },
  allowNewlinesOnSave: {
    description: 'Controls whether cells containing embedded line breaks (\\n or \\r) are allowed when saving. Can be toggled per file in File Info (Ctrl+I).',
    useCase: 'Turn Off as a pre-save guardrail for line-oriented tools (awk, grep, legacy ETL/ERP loaders). Saving aborts with exact (Row, Col) coordinates if any multi-line cell exists.',
    example: 'Off -> Save aborts: "Line return in value is not authorized on save (Row 14, Col 3)"',
  },
  fixedWidthSize: {
    description: 'Minimum character width per serialized column (0 disables padding). Shorter cells are left-padded with spaces on save.',
    useCase: 'Useful for human-readable aligned plain-text tables or fixed-column legacy imports.',
    example: 'Min size 5:  1,22  ->      1,   22',
  },
  forceDefaultSave: {
    description: 'When On, pressing Ctrl+S always saves using CSV File Defaults instead of the opened file\'s detected dialect. You can still save with the file\'s own dialect via Save inside File Info (Ctrl+I).',
    useCase: 'Ideal for teams standardizing every export to a single company format (e.g. UTF-8, Comma, RFC 4180, LF).',
  },
  readOnlyOnOpen: {
    description: 'Opens every file in locked Read-Only mode so accidental edits or Ctrl+S overwrites are prevented until you explicitly unlock via the footer lock icon.',
    useCase: 'Recommended when inspecting production exports or shared company CSVs.',
  },
  trim: {
    description: 'Automatically deletes completely empty rows and columns when opening a file.',
    useCase: 'Handy for messy Excel exports that include hundreds of trailing blank rows or empty separator columns.',
  },
  trimUnquoted: {
    description: 'Strips leading and trailing spaces and tabs from unquoted fields when parsing a file. Off by default to preserve spaces verbatim per RFC 4180.',
    useCase: 'Turn On if you frequently open hand-typed or space-padded CSVs. Spaces inside quotes (" b ") are always preserved.',
    example: 'Off (RFC 4180): a, b ,c  ->  ["a", " b ", "c"]\nOn:             a, b ,c  ->  ["a", "b", "c"]',
  },
  parseSepDirective: {
    description: 'Recognizes and strips an Excel sep=<char> directive on line 1 (e.g. sep=;) and uses that character as the file delimiter. Off by default per RFC 4180; can be toggled per file in File Info (Ctrl+I).',
    useCase: 'Turn On when opening CSVs generated by SAP, Salesforce, or European BI tools that prepend sep=; for Microsoft Excel.',
    example: 'sep=;\\nName;Amount\\nAlice;42  ->  opens with ; delimiter starting at Name;Amount',
  },
  skipMetadataHeaders: {
    description: 'Automatically detects and removes leading metadata preamble rows on open — blank lines, comment lines (#, ##, //, --), and report title or key-value banners above the table — and prompts you to Confirm or Cancel (restore). Off by default per RFC 4180; can be toggled per file in File Info (Ctrl+I).',
    useCase: 'Ideal for SAP, Salesforce, QuickBooks, bank statements, scientific/VCF files, and BI exports that prepend report titles or export dates above the column headers.',
    example: 'Monthly Sales Report\\nGenerated: 2026-04-01\\n\\nDate,Customer,Amount\\n2026-04-01,Alice,150.00\\n  ->  starts cleanly at Date,Customer,Amount',
  },
  editMaxFileSize: {
    description: 'File size threshold (in MB) above which local and remote files open in fast Read-Only preview instead of loading fully into memory.',
    useCase: 'Increase if you have ample RAM and want to edit larger files directly; keep around 10–32 MB for instant startup on multi-GB files.',
  },
  previewChunks: {
    description: 'Number of evenly spaced sample slices fetched across a large file in fast View-Only preview mode.',
    useCase: 'Increase to inspect more points across huge files (start, middle slices, and end) at the cost of slightly more bytes read.',
  },
  previewRows: {
    description: 'Number of rows displayed from each sampled preview chunk in View-Only mode.',
  },
  sortNumbers: {
    description: 'Controls how numeric cells are ordered relative to text when sorting a column (Ctrl+L) or copying distinct values.',
    useCase: 'Use Before text or After text for numeric ordering (2 before 10). Use As text for string codes, leading-zero ZIP codes, or pure alphabetical sorting.',
    example: 'Before text: 2, 10, "Apple"\nAfter text:  "Apple", 2, 10\nAs text:     "10", "2", "Apple"',
  },
  copyPasteHtml: {
    description: 'Includes an HTML table on copy (preserving multi-line cells and headers) and parses HTML tables on paste.',
    useCase: 'Turn On when moving data back and forth with Excel, Google Sheets, Notion, or web pages.',
  },
  copyIncludeHeaders: {
    description: 'Automatically prepends the header row of the selected columns whenever you copy cells (Ctrl+C).',
    useCase: 'Convenient when pasting small subsets into emails, tickets, or SQL scratchpads with column names intact.',
  },
  booleanFormat: {
    description: 'Target true/false representation used by the Format Booleans validation rule and cleaning macros.',
    useCase: 'Match your destination system (e.g. true/false for SQL/JSON, 1/0 for legacy databases, Yes/No for reports).',
    example: 'Yes / 1 / On  ->  true (or 1, TRUE, Yes, etc.)',
  },
  commaReplacement: {
    description: 'Replacement character used by the Replace Text Commas cleaning rule (pure numbers are skipped). Automatically balances spaces around spaced commas while keeping tight commas compact.',
    useCase: 'Useful before feeding CSVs into legacy parsers that split blindly on commas.',
    example: 'Dash (-): "Stripe, Inc."  ->  "Stripe - Inc."\n          "a,b"           ->  "a-b"',
  },
};

export class SettingDialog {
  static showHelpPopup(host, setting) {
    const info = SETTING_HELP[setting.key];
    if (!info || !host) return;
    host.querySelector('.setting-help-backdrop')?.remove();

    const backdrop = document.createElement('div');
    backdrop.className = 'setting-help-backdrop';
    backdrop.innerHTML = `
      <div class="setting-help-popup floating-panel" role="dialog" aria-modal="true" aria-label="${escapeHtml(setting.name)}">
        <div class="setting-help-header">
          <h3 class="setting-help-title">${escapeHtml(setting.name)}</h3>
          <ui-glyph icon="off" variant="reject" class="setting-help-close" title="Close (Esc)"></ui-glyph>
        </div>
        <p class="setting-help-desc">${escapeHtml(info.description)}</p>
        ${info.useCase ? `<div class="setting-help-block"><div class="setting-help-label">Typical use case</div><p class="setting-help-text">${escapeHtml(info.useCase)}</p></div>` : ''}
        ${info.example ? `<div class="setting-help-block"><div class="setting-help-label">Example</div><pre class="setting-help-example">${escapeHtml(info.example)}</pre></div>` : ''}
      </div>
    `;

    const close = () => {
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
    };
    const onKeyDown = (e) => {
      if (!backdrop.isConnected) {
        window.removeEventListener('keydown', onKeyDown, true);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
    backdrop.querySelector('.setting-help-close')?.addEventListener('click', close);
    window.addEventListener('keydown', onKeyDown, true);
    host.appendChild(backdrop);
  }

  static buildRow(setting, onHelp) {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const label = document.createElement('span');
    label.className = 'setting-label';
    label.textContent = setting.name;
    row.appendChild(label);

    let input;
    if (typeof setting.defaultValue === 'boolean') {
      input = new Glyph('', {
        variant: 'checkbox',
        checked: Boolean(settings[setting.key]),
        title: setting.name,
        onToggle: (checked) => {
          settings[setting.key] = checked;
          emitChange(input);
        },
      });
    } else if (setting.type === 'text') {
      input = document.createElement('input');
      input.type = 'text';
      input.className = 'ctrl-input setting-text-input';
      if (setting.maxLength) input.maxLength = setting.maxLength;
      if (setting.placeholder) input.placeholder = setting.placeholder;
      input.setAttribute('aria-label', setting.name);
      input.value = settings[setting.key] ?? setting.defaultValue ?? '';
      input.onchange = (e) => {
        settings[setting.key] = e.target.value;
        e.target.value = settings[setting.key];
      };
    } else {
      if (setting.list) input = new ListInput(setting.list);
      else if (typeof setting.defaultValue === 'number') input = new NumInput(settings[setting.key] ?? setting.defaultValue, setting.min ?? 0, setting.max ?? Infinity, setting.stepMode);

      if (input) {
        input.value = settings[setting.key];
        input.onchange = (e) => { settings[setting.key] = e.target.value; };
      } else {
        input = document.createElement('span');
        input.textContent = settings[setting.key];
      }
    }

    row.addEventListener('click', (e) => {
      if (!input.contains(e.target)) onHelp?.(setting);
    });

    row.appendChild(input);
    return row;
  }

  static show() {
    const content = document.createElement('div');
    content.className = 'stg-container';
    content.innerHTML = `
      <div class="stg-header"><h1>Settings</h1></div>
      <div class="stg-body"></div>
      <div class="stg-footer">
        <ui-glyph icon="reset_settings" class="btn-reset-settings" title="Reset to default settings"></ui-glyph>
      </div>
    `;

    const body = content.querySelector('.stg-body');
    const openHelp = (setting) => SettingDialog.showHelpPopup(content, setting);
    content.querySelector('.btn-reset-settings').onclick = () => {
      Setting.resetDefault();
      SettingDialog.show();
    };

    let currentSection = null;
    const conditionalRows = [];
    const syncVisibility = () => {
      for (const { row, visibleWhen } of conditionalRows) {
        row.hidden = !visibleWhen();
      }
    };

    for (const def of Setting.list) {
      if (def.hidden) continue;
      if (def.title) {
        currentSection = document.createElement('div');
        currentSection.className = 'settings-section';
        currentSection.innerHTML = `<h3 class="settings-section-header">${escapeHtml(def.title)}</h3>`;
        body.appendChild(currentSection);
      } else if (def.subhead && currentSection) {
        const sub = document.createElement('div');
        sub.className = 'settings-subhead';
        sub.textContent = def.subhead;
        currentSection.appendChild(sub);
      } else if (def.key && currentSection) {
        const row = SettingDialog.buildRow(def, openHelp);
        if (typeof def.visibleWhen === 'function') {
          conditionalRows.push({ row, visibleWhen: def.visibleWhen });
        }
        currentSection.appendChild(row);
      }
    }

    body.addEventListener('change', syncVisibility);
    syncVisibility();

    DialogManager.open(content);
  }
}

// --- About Dialog (<ui-about>) ---

const RESET_WARNINGS = [
  'Reset all settings to defaults',
  'Delete all custom macros and opened file history',
  'Clear cached files and offline data',
];

export class AboutDialog extends HTMLElement {
  constructor() {
    super();
    this.version = __APP_VERSION__;
    this.isStandalone = pwa.getState().isStandalone;
    this.renderMain();
  }

  renderMain() {
    const { data, targets } = getAppShare();
    const shareTargetsHtml = targets.map((t, idx) => (
      t.copyFirst
        ? `<ui-glyph icon="${t.icon}" data-action="copy-target" data-target-idx="${idx}" title="Copy for ${escapeHtml(t.label)}"></ui-glyph>`
        : `<a href="${escapeHtml(t.href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(t.label)}" aria-label="${escapeHtml(t.label)}">
             <ui-glyph icon="${t.icon}" role="presentation" tabindex="-1"></ui-glyph>
           </a>`
    )).join('');

    this.innerHTML = `
      <div class="about-brand" role="img" aria-label="NanoCell CSV Editor">
        <img src="/logo.svg" alt="" aria-hidden="true" />
        <span>NanoCell</span>
        <span class="about-brand-sub">CSV Editor</span>
      </div>
      <div class="about-version-container">
        <h3>${this.version}</h3>
        ${this.isStandalone ? '<span class="about-mode-badge">(Desktop App)</span>' : ''}
      </div>
      <div class="about-footer">
        <div class="about-footer-glyphs">
          <ui-glyph icon="copy" class="about-copy-btn" title="Copy version"></ui-glyph>
          <ui-glyph icon="share" class="about-share-btn" title="Share NanoCell" aria-expanded="false" aria-controls="about-share"></ui-glyph>
          <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" title="GitHub Repository">
            <ui-glyph icon="logo_github" role="presentation" tabindex="-1"></ui-glyph>
          </a>
          <a href="${getNewIssueUrl(this.version)}" target="_blank" rel="noopener noreferrer" title="Bug Report">
            <ui-glyph icon="bug" role="presentation" tabindex="-1"></ui-glyph>
          </a>
          <ui-glyph icon="reload_file" class="about-reset-btn" title="Clear cache & reload latest version"></ui-glyph>
        </div>
        <div id="about-share" class="floating-panel" role="group" aria-label="Share NanoCell" hidden>
          <output></output>
          <ui-glyph icon="link" data-action="copy-link" title="Copy Link"></ui-glyph>
          ${env.supportsWebShare ? '<ui-glyph icon="share" data-action="web-share" title="Share via device"></ui-glyph>' : ''}
          ${shareTargetsHtml}
        </div>
        <ui-button href="${escapeHtml(data.url)}" target="_blank">www.nanocell-csv.com</ui-button>
      </div>
    `;

    const copyBtn = this.querySelector('.about-copy-btn');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const textToCopy = `Nanocell CSV Editor-${this.version}`;
        await copyWithFeedback(textToCopy, `Copied: ${textToCopy}`, { onSuccess: () => copyBtn.flash('on', 1500) });
      };
    }

    const shareBtn = this.querySelector('.about-share-btn');
    const panel = this.querySelector('#about-share');
    const copyLinkBtn = panel.querySelector('[data-action="copy-link"]');
    const status = panel.querySelector('output');
    const setOpen = (open) => {
      panel.hidden = !open;
      shareBtn.active = open;
      shareBtn.setAttribute('aria-expanded', String(open));
      status.textContent = '';
      if (open) copyLinkBtn.focus();
    };
    shareBtn.onclick = () => setOpen(panel.hidden);
    this.onclick = (event) => {
      if (panel.isConnected && !panel.hidden && !shareBtn.contains(event.target) && !panel.contains(event.target)) {
        setOpen(false);
      }
    };
    bindOverlayKeys(panel, {
      getFocusables: () => getFocusableElements(panel),
      ownsKeyboard: true,
      onEscape: () => {
        setOpen(false);
        shareBtn.focus();
      },
    });
    const copyShare = async (btn, target = null) => {
      const text = target ? `${data.text} ${data.url}` : data.url;
      if (!(await copyToClipboard(text))) {
        status.textContent = 'Clipboard copy blocked';
        return;
      }
      btn?.flash('on', 1200);
      if (target) {
        status.innerHTML = `Copied. Paste in <a href="${escapeHtml(target.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(target.label)}</a>.`;
      } else {
        status.textContent = 'Link copied';
      }
    };
    panel.addEventListener('click', async (event) => {
      const btn = event.target.closest('ui-glyph[data-action]');
      if (!btn) return;
      const { action, targetIdx } = btn.dataset;
      if (action === 'copy-link') {
        await copyShare(btn);
      } else if (action === 'copy-target') {
        const target = targets[Number(targetIdx)];
        if (target) await copyShare(btn, target);
      } else if (action === 'web-share') {
        status.textContent = '';
        try {
          await navigator.share(data);
        } catch (err) {
          if (err?.name !== 'AbortError') status.textContent = 'Sharing failed. Try Copy Link.';
        }
      }
    });

    const resetBtn = this.querySelector('.about-reset-btn');
    if (resetBtn) {
      resetBtn.onclick = () => this.handleResetRequest(resetBtn);
    }
  }

  async checkResetPreconditions() {
    const sheet = getSheet();
    const csvHandle = getCsvHandle();
    const isEditingDoc = sheet.isEditing || sheet.isSaving || !sheet.df.isSaved || Boolean(csvHandle?.isLoading);
    if (isEditingDoc) {
      return {
        ok: false,
        title: 'Document Being Edited',
        message: 'A document is currently being edited with unsaved changes. Please save your work before resetting and reloading the application.',
      };
    }

    if (navigator.onLine === false) {
      return {
        ok: false,
        title: 'No Internet Connection',
        message: 'You are currently offline. Please connect to the internet before clearing cached files and reloading the application.',
      };
    }

    const origin = location.origin !== 'null' ? location.origin : 'https://www.nanocell-csv.com';
    const pingUrl = `${origin}/?_ping=${Date.now()}`;
    const signal = AbortSignal.timeout(5000);
    try {
      let res = await fetch(pingUrl, { method: 'HEAD', cache: 'no-store', signal });
      if (res.status === 405) res = await fetch(pingUrl, { method: 'GET', cache: 'no-store', signal });
      if (!res.ok) {
        return {
          ok: false,
          title: 'Site Unreachable',
          message: `The server responded with status ${res.status}. Cannot clear cached files while the site is unavailable.`,
        };
      }
    } catch {
      return {
        ok: false,
        title: 'Site Unreachable',
        message: 'Unable to reach the server. Please verify your internet connection and ensure the site is online before resetting.',
      };
    }

    return { ok: true };
  }

  async handleResetRequest(btnEl) {
    if (btnEl) btnEl.disabled = true;
    const check = await this.checkResetPreconditions();
    if (btnEl) btnEl.disabled = false;

    if (!check.ok) {
      Notification.warning(check.message, check.title);
      this.renderError(check.title, check.message);
      return;
    }

    this.renderConfirm();
  }

  renderError(title, message) {
    const { panel, actions } = buildDialogCard({
      title,
      desc: message,
      wrap: false,
      actionsHtml: '<ui-glyph icon="off" variant="reject" class="about-reset-cancel" title="Back"></ui-glyph>',
    });
    this.replaceChildren(panel);
    const cancelBtn = actions.querySelector('.about-reset-cancel');
    cancelBtn.onclick = () => this.renderMain();
    setTimeout(() => cancelBtn.focus(), 0);
  }

  renderConfirm() {
    const { panel, actions } = buildDialogCard({
      title: 'Reset & Reload App',
      desc: 'Clear all local data and caches to reload the latest version. Please confirm:',
      wrap: false,
      bodyHtml: '<div class="about-reset-checklist"></div>',
      actionsHtml: `
        <ui-glyph icon="off" variant="reject" class="about-reset-cancel" title="Cancel"></ui-glyph>
        <ui-glyph icon="on" class="about-reset-confirm" title="Confirm reset & reload" disabled></ui-glyph>
      `,
    });
    const checklistEl = panel.querySelector('.about-reset-checklist');
    const cancelBtn = actions.querySelector('.about-reset-cancel');
    const confirmBtn = actions.querySelector('.about-reset-confirm');
    const checkGlyphs = [];
    const syncConfirm = () => { confirmBtn.disabled = !checkGlyphs.every(g => g.checked); };
    for (const text of RESET_WARNINGS) {
      const { row, glyph } = createCheckboxRow(text, {
        title: 'Acknowledge',
        cls: 'about-check-row',
        glyphCls: 'about-check-glyph',
        labelCls: 'about-check-label',
        onToggle: syncConfirm,
      });
      checklistEl.appendChild(row);
      checkGlyphs.push(glyph);
    }
    this.replaceChildren(panel);
    cancelBtn.onclick = () => this.renderMain();
    confirmBtn.onclick = () => {
      if (checkGlyphs.every(g => g.checked)) this.executeHardReset(confirmBtn, cancelBtn);
    };
    setTimeout(() => checkGlyphs[0]?.focus(), 0);
  }

  async executeHardReset(confirmBtn, cancelBtn) {
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;

    const check = await this.checkResetPreconditions();
    if (!check.ok) {
      Notification.warning(check.message, check.title);
      this.renderError(check.title, check.message);
      return;
    }

    try { localStorage.clear(); } catch {}
    try { sessionStorage.clear(); } catch {}

    // Capability checks: these APIs are missing in some browsers / insecure contexts.
    try {
      const registrations = await navigator.serviceWorker?.getRegistrations() ?? [];
      await Promise.allSettled(registrations.map(reg => reg.unregister()));
    } catch {}

    try {
      const keys = await globalThis.caches?.keys() ?? [];
      await Promise.allSettled(keys.map(key => caches.delete(key)));
    } catch {}

    try { await recentFilesStore.clearAll(); } catch {}
    try { await recentFilesStore.closeConnection(); } catch {}

    try {
      const dbs = await indexedDB.databases?.() ?? [];
      const dbNames = new Set(dbs.map(db => db.name).filter(Boolean));
      dbNames.add(RECENT_DB_NAME);
      await Promise.allSettled([...dbNames].map(name => new Promise(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 1500);
        const req = indexedDB.deleteDatabase(name);
        req.onsuccess = done;
        req.onerror = done;
      })));
    } catch {}

    getSheet().df.isSaved = true;

    try {
      await fetch(location.href, { cache: 'reload' });
    } catch {}

    location.reload();
  }

  static show() {
    const element = new AboutDialog();
    DialogManager.open(element, { autoFocus: false });
    return element;
  }
}

defineEl('ui-about', AboutDialog);

// --- Cell Viewer & Editor Dialog (<ui-cell-dialog>) ---

export class CellDialog extends HTMLElement {
  constructor() {
    super();
    this._initialized = false;
    this._savedValue = '';
  }

  get isOpen() { return this.hasAttribute('open'); }

  connectedCallback() {
    if (this._initialized) return;
    this._initialized = true;

    this.setAttribute('role', 'dialog');
    this.setAttribute('aria-modal', 'true');
    this.setAttribute('aria-label', 'Cell viewer and editor');

    this.innerHTML = `
      <div class="cell-dialog-backdrop"></div>
      <div class="cell-dialog-modal floating-panel">
        <div class="cell-dialog-header">
          <div class="cell-dialog-meta">
            <span class="cell-dialog-title truncate"></span>
            <div class="cell-dialog-badges">
              <span class="ui-badge cell-dialog-rows-badge" hidden></span>
              <span class="ui-badge cell-dialog-chars-badge" hidden></span>
              <span class="ui-badge cell-dialog-lock-badge" hidden></span>
              <a class="cell-dialog-url-link" hidden target="_blank" rel="noopener noreferrer" title="Open URL in new tab">Open link &#8599;</a>
            </div>
          </div>
          <ui-glyph icon="off" variant="reject" class="cell-dialog-close" title="Close (Esc)"></ui-glyph>
        </div>
        <div class="cell-dialog-body">
          <textarea class="cell-dialog-textarea" spellcheck="false" aria-label="Cell value"></textarea>
        </div>
        <div class="cell-dialog-footer">
          <div class="cell-dialog-actions">
            <ui-glyph icon="copy" class="cell-dialog-copy" title="Copy to clipboard"></ui-glyph>
            <ui-glyph icon="paste" class="cell-dialog-paste" title="Paste from clipboard"></ui-glyph>
            <ui-glyph icon="on" class="cell-dialog-save" title="Apply changes (${env.isMac ? '⌘↵' : 'Ctrl+Enter'})"></ui-glyph>
          </div>
          <div class="cell-dialog-hints shortcut-hints"></div>
        </div>
      </div>
    `;

    this.backdropEl = this.querySelector('.cell-dialog-backdrop');
    this.titleEl = this.querySelector('.cell-dialog-title');
    this.rowsBadgeEl = this.querySelector('.cell-dialog-rows-badge');
    this.charsBadgeEl = this.querySelector('.cell-dialog-chars-badge');
    this.lockBadgeEl = this.querySelector('.cell-dialog-lock-badge');
    this.urlLinkEl = this.querySelector('.cell-dialog-url-link');
    this.closeBtn = this.querySelector('.cell-dialog-close');
    this.textareaEl = this.querySelector('.cell-dialog-textarea');
    this.copyBtn = this.querySelector('.cell-dialog-copy');
    this.pasteBtn = this.querySelector('.cell-dialog-paste');
    this.saveBtn = this.querySelector('.cell-dialog-save');
    this.hintsEl = this.querySelector('.cell-dialog-hints');

    this.backdropEl.addEventListener('click', () => this.close());
    this.closeBtn.addEventListener('click', () => this.close());
    this.textareaEl.addEventListener('input', () => this._onTextInput());
    this.copyBtn.addEventListener('click', () => this.handleCopy());
    this.pasteBtn.addEventListener('click', () => this.handlePasteButton());
    this.saveBtn.addEventListener('click', () => this.applyEdit());

    this.handleOverlayKey = bindOverlayKeys(this, {
      onEscape: () => this.close(),
      getFocusables: () => this.getFocusableElements(),
      resumeFocus: false,
    });

    this.addEventListener('keydown', (event) => this._handleKeyDown(event));
  }

  getFocusableElements() {
    const list = [
      this.textareaEl,
      this.urlLinkEl,
      this.copyBtn,
      this.pasteBtn,
      this.saveBtn,
      this.closeBtn,
    ];
    return list.filter(el => el && !el.disabled && !el.closest('[hidden]'));
  }

  _getRawCellValue(sheet = getSheet()) {
    if (!sheet) return '';
    const actualY = sheet.getRowIndex(sheet.y);
    return (actualY >= 0 && actualY < sheet.df.height) ? sheet.df.get(sheet.x, actualY) : '';
  }

  _updateStats(text, isQuotedEmpty = false) {
    const str = String(text ?? '');
    if (str.includes('\n')) {
      const rowCount = str.split('\n').length;
      this.rowsBadgeEl.textContent = `${formatThousands(rowCount)} rows`;
      this.rowsBadgeEl.hidden = false;
    } else {
      this.rowsBadgeEl.hidden = true;
    }

    if (str.length > 0) {
      this.charsBadgeEl.textContent = `${formatThousands(str.length)} chars`;
      this.charsBadgeEl.hidden = false;
    } else if (isQuotedEmpty && isPreserveQuotedEmpty()) {
      this.charsBadgeEl.textContent = '""';
      this.charsBadgeEl.hidden = false;
    } else {
      this.charsBadgeEl.hidden = true;
    }

    if (isUrl(str)) {
      this.urlLinkEl.href = str;
      this.urlLinkEl.hidden = false;
    } else {
      this.urlLinkEl.removeAttribute('href');
      this.urlLinkEl.hidden = true;
    }
  }

  _updateDirtyState(sheet = getSheet()) {
    const lockInfo = sheet?.lockInfo ?? null;
    const locked = lockInfo !== null;
    const isDirty = !locked && this.textareaEl.value !== this._savedValue;
    this.saveBtn.disabled = locked || !isDirty;
    this.saveBtn.label = locked
      ? `Apply disabled (${lockInfo.label || 'locked'})`
      : (isDirty ? `Apply changes (${env.isMac ? '⌘↵' : 'Ctrl+Enter'})` : 'No unsaved changes');
  }

  _onTextInput() {
    const raw = this._getRawCellValue();
    this._updateStats(this.textareaEl.value, raw === QUOTED_EMPTY_CELL && this.textareaEl.value === '');
    this._updateDirtyState();
  }

  _updateFooterHints(locked) {
    const mod = env.isMac ? '⌘' : 'Ctrl+';
    const alt = env.isMac ? '⌥' : 'Alt+';
    if (locked) {
      this.hintsEl.innerHTML = `
        <span><kbd>${alt}&larr;&uarr;&darr;&rarr;</kbd> Step Cell</span>
        <span><kbd>Esc</kbd> Close</span>
      `;
    } else {
      this.hintsEl.innerHTML = `
        <span><kbd>${mod}&crarr;</kbd> Save &amp; Close</span>
        <span><kbd>${alt}&larr;&uarr;&darr;&rarr;</kbd> Save &amp; Step</span>
        <span><kbd>Esc</kbd> Close</span>
      `;
    }
  }

  syncFromSheet({ draftValue } = {}) {
    const sheet = getSheet();
    if (!sheet) return;

    const actualY = sheet.getRowIndex(sheet.y);
    const colNum = sheet.x + 1;
    const rowNum = actualY >= 0 ? actualY + 1 : sheet.y + 1;
    const headerVal = (sheet.hasHeader && sheet.df.height > 0)
      ? displayCellValue(sheet.df.get(sheet.x, 0)).trim()
      : '';
    const coordStr = `${colNum}:${rowNum}`;
    const fullTitle = headerVal ? `${coordStr} · ${headerVal}` : `Cell ${coordStr}`;
    this.titleEl.textContent = fullTitle;
    this.titleEl.title = fullTitle;

    const lockInfo = sheet.lockInfo;
    const locked = lockInfo !== null;
    if (locked) {
      this.lockBadgeEl.textContent = lockInfo.label || 'Locked';
      this.lockBadgeEl.hidden = false;
    } else {
      this.lockBadgeEl.hidden = true;
    }

    this.pasteBtn.disabled = locked;
    this.pasteBtn.label = locked ? `Paste disabled (${lockInfo.label || 'locked'})` : 'Paste from clipboard';

    const raw = this._getRawCellValue(sheet);
    const isQuotedEmpty = raw === QUOTED_EMPTY_CELL;
    const displayVal = displayCellValue(raw);
    this._savedValue = displayVal;

    this.textareaEl.readOnly = locked;
    this.textareaEl.value = draftValue !== undefined ? String(draftValue) : displayVal;
    this.textareaEl.placeholder = (isQuotedEmpty && isPreserveQuotedEmpty())
      ? 'Empty string ("")'
      : 'Empty cell';

    this._updateStats(this.textareaEl.value, isQuotedEmpty && this.textareaEl.value === '');
    this._updateDirtyState(sheet);
    this._updateFooterHints(locked);
  }

  applyEdit(closeAfter = false) {
    const sheet = getSheet();
    if (!sheet || sheet.warnIfLocked('Edit Cell')) return;
    const nextValue = this.textareaEl.value;
    if (nextValue !== this._savedValue) {
      sheet.editSelection(nextValue);
      sheet.refresh();
      this._savedValue = nextValue;
    }
    if (closeAfter) {
      this.close();
      return;
    }
    this._updateDirtyState(sheet);
    Notification.quick('Cell saved');
    if (!env.isMobile || document.activeElement === this.saveBtn) {
      this.textareaEl.focus();
    }
  }

  async handleCopy() {
    await copyWithFeedback(this.textareaEl.value, 'Copied to clipboard', {
      onSuccess: () => this.copyBtn.flash('on', 1200),
    });
  }

  async handlePasteButton() {
    const sheet = getSheet();
    if (!sheet || sheet.warnIfLocked('Paste')) return;

    try {
      const clip = globalThis.navigator?.clipboard;
      if (typeof clip?.readText !== 'function') throw new Error('Clipboard read unavailable');
      const text = await clip.readText();
      insertAtCursor(this.textareaEl, text);
      this._onTextInput();
      this.textareaEl.focus();
      this.pasteBtn.flash('on', 1200);
    } catch {
      this.textareaEl.focus();
      Notification.info(`Use ${env.isMac ? '⌘V' : 'Ctrl+V'} to paste from clipboard.`, 'Clipboard');
    }
  }

  _stepCell(key) {
    const sheet = getSheet();
    if (!sheet) return;
    const maxX = Math.max(0, sheet.df.width - 1);
    const maxY = Math.max(0, sheet.rowCount - 1);
    let nx = sheet.x;
    let ny = sheet.y;
    if (key === 'ARROWUP') ny = Math.max(0, ny - 1);
    else if (key === 'ARROWDOWN') ny = Math.min(maxY, ny + 1);
    else if (key === 'ARROWLEFT') nx = Math.max(0, nx - 1);
    else if (key === 'ARROWRIGHT') nx = Math.min(maxX, nx + 1);

    if (!sheet.df.lock && this.textareaEl.value !== this._savedValue) {
      sheet.editSelection(this.textareaEl.value);
      sheet.refresh();
      this._savedValue = this.textareaEl.value;
    }

    if (nx !== sheet.x || ny !== sheet.y) {
      sheet.focusCell(nx, ny);
      this.syncFromSheet();
      if (!env.isMobile) {
        const end = this.textareaEl.value.length;
        this.textareaEl.focus();
        this.textareaEl.setSelectionRange(end, end);
      }
    } else {
      this._updateDirtyState(sheet);
    }
  }

  _handleKeyDown(event) {
    if (event.defaultPrevented || isImeComposing(event)) return;
    const sheet = getSheet();
    if (!sheet) return;

    const key = event.key.toUpperCase();
    const ctrlDown = event.ctrlKey || event.metaKey;

    if (event.altKey && !ctrlDown && !event.shiftKey && key.startsWith('ARROW')) {
      event.preventDefault();
      event.stopPropagation();
      this._stepCell(key);
      return;
    }

    if (key === 'ENTER' && ctrlDown && !sheet.df.lock) {
      event.preventDefault();
      event.stopPropagation();
      this.applyEdit(true);
      return;
    }

    if (ctrlDown && event.key === ';' && !sheet.df.lock) {
      event.preventDefault();
      event.stopPropagation();
      insertAtCursor(this.textareaEl, getTodayIsoDate());
      this._onTextInput();
    }
  }

  open({ draftValue, selectionStart, selectionEnd } = {}) {
    const sheet = getSheet();
    if (!sheet) return;
    if (sheet.isEditing) sheet.commitEdit();
    ModalCoordinator.activate(this);

    this.toggleAttribute('open', true);
    this.syncFromSheet({ draftValue });

    const shouldFocusTextarea = !env.isMobile || draftValue !== undefined;
    if (shouldFocusTextarea) {
      setTimeout(() => {
        if (!this.isOpen) return;
        this.textareaEl.focus();
        const len = this.textareaEl.value.length;
        const start = selectionStart !== undefined ? clamp(selectionStart, 0, len) : len;
        const end = selectionEnd !== undefined ? clamp(selectionEnd, start, len) : start;
        this.textareaEl.setSelectionRange(start, end);
      }, 10);
    }
  }

  close() {
    if (!this.isOpen) return;
    this._savedValue = '';
    this.textareaEl.value = '';
    this.toggleAttribute('open', false);
    ModalCoordinator.deactivate(this);
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }
}

defineEl('ui-cell-dialog', CellDialog);

// --- Open Remote CSV URL Dialog & Error Fallback Dialog ---

export class OpenUrlDialog {
  static show(initialUrl = '') {
    const csvHandle = getCsvHandle();
    const prefill = initialUrl || csvHandle?.remoteUrl || '';

    const { root: wrap, panel: form } = buildDialogCard({
      tag: 'form',
      title: 'Open CSV from URL',
      descHtml: 'Fetch a public CSV directly in your browser—100% client-side, zero proxy. Multi-GB hosts supporting HTTP byte ranges (Hugging Face, S3, R2) preview in <code>O(1)</code>.',
      bodyHtml: `
        <input type="url" class="remote-url-input" placeholder="https://example.com/dataset.csv" spellcheck="false" autocomplete="off" aria-label="Remote CSV URL" />
        <div class="remote-url-hint" hidden></div>
      `,
      actionsHtml: `
        <ui-button data-action="copy-link" title="Copy shareable /app/?link= URL">Copy ?link= URL</ui-button>
        <ui-button type="submit">Open CSV</ui-button>
      `,
    });

    const input = form.querySelector('.remote-url-input');
    const hint = form.querySelector('.remote-url-hint');
    const copyLinkBtn = form.querySelector('[data-action="copy-link"]');
    input.value = prefill;

    const syncHint = (showError = false) => {
      const val = input.value.trim();
      if (!val) {
        hint.hidden = !showError;
        hint.classList.toggle('is-error', showError);
        hint.textContent = showError ? 'Enter an http:// or https:// CSV URL.' : '';
        return null;
      }
      const norm = normalizeRemoteCsvUrl(val, { allowImplicitScheme: true });
      if (!norm) {
        hint.hidden = !showError;
        hint.classList.toggle('is-error', showError);
        hint.textContent = showError ? 'Invalid URL. Only public http:// and https:// URLs are supported.' : '';
        return null;
      }
      hint.classList.remove('is-error');
      if (norm.rewritten) {
        hint.hidden = false;
        hint.textContent = `Auto-resolving to raw CSV: ${norm.url}`;
      } else {
        hint.hidden = true;
        hint.textContent = '';
      }
      return norm;
    };

    input.addEventListener('input', () => syncHint(false));

    copyLinkBtn.addEventListener('click', async () => {
      const norm = syncHint(true);
      if (!norm) {
        input.focus();
        return;
      }
      const shareUrl = buildNanoCellLink(norm.url, globalThis.location?.origin);
      await copyWithFeedback(shareUrl, 'Copied shareable NanoCell ?link= URL', { duration: 2500, type: 'success' });
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const norm = syncHint(true);
      if (!norm) {
        input.focus();
        return;
      }
      DialogManager.close();
      getCsvHandle()?.loadUrl(norm.url, false, { updateLocation: true });
    });

    syncHint(false);
    DialogManager.open(wrap);
    setTimeout(() => {
      input.focus();
      if (prefill) input.select();
    }, 0);
  }
}

export class RemoteErrorDialog {
  static show({ code = 'unknown', url = '', status = null, statusText = '', message = '', onRetry = null } = {}) {
    const modKey = env.isMac ? '⌘O' : 'Ctrl+O';
    let title = 'Could Not Open Remote CSV';
    let desc = message || 'An unexpected error occurred while loading the remote CSV file.';
    let linkLabel = 'Download CSV &#8599;';

    if (code === 'cors_or_network') {
      title = 'Direct Browser Access Blocked (CORS)';
      desc = `This remote host blocks cross-origin browser requests (CORS). Because NanoCell runs 100% locally with zero backend proxy, your browser cannot read the file automatically. Download it in one click below, then drag & drop it into NanoCell (or press ${modKey}).`;
    } else if (code === 'offline') {
      title = 'No Internet Connection';
      desc = 'Cannot load a remote CSV URL while offline. Reconnect to the internet and retry, or open a local CSV file.';
    } else if (code === 'http_error') {
      const statusLabel = status ? `HTTP ${status}${statusText ? ` ${statusText}` : ''}` : 'HTTP Error';
      title = `Remote Server Error (${statusLabel})`;
      desc = (status === 401 || status === 403)
        ? `The server returned ${statusLabel}. If this file requires an authenticated browser session, download it directly below and drag it into NanoCell.`
        : `The remote server responded with ${statusLabel}. Verify that the URL points to a publicly accessible CSV file.`;
    } else if (code === 'html_response') {
      title = 'URL Returned a Web Page (HTML)';
      desc = 'This URL served an HTML webpage instead of raw CSV data (for example, a viewer or cloud-share page). Open the link below to download the raw CSV file, then drag & drop it into NanoCell.';
      linkLabel = 'Open Link &#8599;';
    } else if (code === 'unsupported_archive') {
      title = 'Unsupported Archive Contents';
      desc = message || 'This archive could not be extracted into a CSV or TSV file. Download it below to inspect its contents locally.';
    }

    const safeUrl = /^https?:\/\//i.test(String(url || '')) ? url : '';
    const { root: wrap } = buildDialogCard({
      title,
      desc,
      role: 'alertdialog',
      bodyHtml: safeUrl ? `<div class="remote-url-box" data-selectable title="${escapeHtml(safeUrl)}">${escapeHtml(safeUrl)}</div>` : '',
      actionsHtml: [
        safeUrl ? '<ui-button data-action="copy-url">Copy URL</ui-button>' : '',
        typeof onRetry === 'function' ? '<ui-button data-action="retry">Retry</ui-button>' : '',
        safeUrl && code !== 'offline' ? `<ui-button target="_blank" data-action="download">${linkLabel}</ui-button>` : '',
      ].join(''),
    });

    const downloadLink = wrap.querySelector('[data-action="download"]');
    if (downloadLink && safeUrl) {
      downloadLink.href = safeUrl;
    }

    wrap.querySelector('[data-action="copy-url"]')?.addEventListener('click', () => {
      copyWithFeedback(safeUrl, 'Copied URL to clipboard');
    });

    wrap.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
      DialogManager.close();
      onRetry?.();
    });

    DialogManager.open(wrap);
  }
}

export class LargeFileEditDialog {
  static show({ fileSize = null, onConfirm = null } = {}) {
    const sizeText = fileSize != null ? formatCompactBytes(fileSize) : 'large';
    const title = 'Load Full File in Edit Mode?';
    const desc = `Loading a ${sizeText} file in full may use significant memory. NanoCell can't guarantee all edit features behave safely.`;

    const { root: wrap, panel, actions } = buildDialogCard({
      title,
      desc,
      role: 'alertdialog',
      bodyHtml: `
        <details class="large-load-details">
          <summary>More</summary>
          <p>For edits on very large files, we recommend dedicated big-data tools such as DuckDB, Polars, pandas, csvkit, or Miller (mlr).</p>
        </details>
      `,
      actionsHtml: `
        <ui-button data-action="cancel">Cancel</ui-button>
        <ui-button data-action="confirm">Load Full File in Edit Mode</ui-button>
      `,
    });
    const { row: dontAskRow, glyph: dontAskEl } = createCheckboxRow("Don't ask again");
    panel.insertBefore(dontAskRow, actions);
    actions.querySelector('[data-action="cancel"]').onclick = () => DialogManager.close();
    actions.querySelector('[data-action="confirm"]').onclick = () => {
      if (dontAskEl.checked) settings.skipLargeEditPrompt = true;
      DialogManager.close();
      onConfirm?.();
    };

    DialogManager.open(wrap);
  }
}
