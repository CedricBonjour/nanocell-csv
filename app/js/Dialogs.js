/**
 * @file app/js/Dialogs.js
 * Modal dialog manager (#dialog), Settings dialog, About dialog (<ui-about>),
 * and Cell Preview / Editor layover dialog (<ui-cell-dialog>).
 */

import { dom, getSheet, getCsvHandle, Setting, settings, pwa, GITHUB_REPO_URL, getNewIssueUrl, env } from './state.js';
import { defineEl, bindOverlayKeys, getFocusableElements, emitChange, copyToClipboard, formatThousands, formatCompactBytes, getTodayIsoDate, clamp, isImeComposing, insertAtCursor, escapeHtml, normalizeRemoteCsvUrl, buildNanoCellLink } from './utils.js';
import { QUOTED_EMPTY_CELL, displayCellValue, isUrl } from '../core/Dataframe.js';
import { Glyph } from './Glyph.js';
import { ListInput, NumInput } from './Control.js';
import { Notification } from './Notification.js';
import { recentFilesStore, RECENT_DB_NAME } from './RecentFilesStore.js';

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

  static open(element, { closeButton = true, autoFocus = true } = {}) {
    this.close();
    dom.cellDialog?.close();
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
    const wasOpen = this.isBusy;
    this.container.lastFocused = null;
    this.container.innerHTML = '';
    this.container.toggleAttribute('open', false);
    if (wasOpen) getSheet()?._syncDormantEditor?.();
  }

  static get isBusy() { return this.container.hasAttribute('open'); }

  static getFocusableElements() {
    return getFocusableElements(this.container);
  }

}

export class SettingDialog {
  static buildRow(setting) {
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
      row.addEventListener('click', (e) => {
        if (!input.contains(e.target)) {
          input.focus();
          input.click();
        }
      });
    } else {
      if (setting.list) input = new ListInput(setting.list);
      else if (typeof setting.defaultValue === 'number') input = new NumInput(settings[setting.key] ?? setting.defaultValue, setting.min ?? 0, setting.max ?? Infinity, setting.stepMode);

      if (input) {
        input.value = settings[setting.key];
        input.onchange = (e) => { settings[setting.key] = e.target.value; };
        row.addEventListener('click', (e) => { if (input.focus && !input.contains(e.target)) input.focus(); });
      } else {
        input = document.createElement('span');
        input.textContent = settings[setting.key];
      }
    }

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
        currentSection.innerHTML = `<h3 class="settings-section-header">${def.title}</h3>`;
        body.appendChild(currentSection);
      } else if (currentSection) {
        const row = SettingDialog.buildRow(def);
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
    this.innerHTML = `
      <div class="about-brand" role="img" aria-label="NanoCell CSV Editor">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500" fill="none" aria-hidden="true">
          <g fill="none" stroke="#48a741" stroke-width="60" stroke-linecap="round" stroke-linejoin="round">
            <path d="M 100,340 220,220 280,280 450,110"/>
            <path d="M 393.35161,350.37585 A 175,175 0 0 1 197.37649,416.90044 175,175 0 0 1 75,249.99997 175,175 0 0 1 197.37649,83.099503 175,175 0 0 1 393.35161,149.62409"/>
          </g>
        </svg>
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
          <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" title="GitHub Repository">
            <ui-glyph icon="github-logo" title="GitHub Repository" tabindex="-1"></ui-glyph>
          </a>
          <a href="${getNewIssueUrl(this.version)}" target="_blank" rel="noopener noreferrer" title="Bug Report">
            <ui-glyph icon="bug" title="Bug Report" tabindex="-1"></ui-glyph>
          </a>
          <ui-glyph icon="reload_file" class="about-reset-btn" title="Clear cache & reload latest version"></ui-glyph>
        </div>
        <ui-button href="https://www.nanocell-csv.com/" target="_blank">www.nanocell-csv.com</ui-button>
      </div>
    `;

    const copyBtn = this.querySelector('.about-copy-btn');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        const textToCopy = `Nanocell CSV Editor-${this.version}`;
        await copyToClipboard(textToCopy);
        copyBtn.flash('on', 1500);
        Notification.quick(`Copied: ${textToCopy}`);
      };
    }

    const resetBtn = this.querySelector('.about-reset-btn');
    if (resetBtn) {
      resetBtn.onclick = () => this.handleResetRequest(resetBtn);
    }
  }

  async checkResetPreconditions() {
    const sheet = getSheet();
    const csvHandle = getCsvHandle();
    const isEditingDoc = sheet.isEditing || sheet.isSaving || !sheet.df.isSaved || (csvHandle.readId > 0 && !csvHandle.isReadComplete);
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
    this.innerHTML = `
      <div class="about-reset-panel">
        <h2 class="about-reset-title">${title}</h2>
        <p class="about-reset-warning">${message}</p>
        <div class="about-reset-actions">
          <ui-glyph icon="off" variant="reject" class="about-reset-cancel" title="Back"></ui-glyph>
        </div>
      </div>
    `;
    const cancelBtn = this.querySelector('.about-reset-cancel');
    cancelBtn.onclick = () => this.renderMain();
    setTimeout(() => cancelBtn.focus(), 0);
  }

  renderConfirm() {
    this.innerHTML = `
      <div class="about-reset-panel">
        <h2 class="about-reset-title">Reset & Reload App</h2>
        <p class="about-reset-warning">
          Clear all local data and caches to reload the latest version. Please confirm:
        </p>
        <div class="about-reset-checklist">
          ${RESET_WARNINGS.map((text) => `
            <div class="about-check-row">
              <ui-glyph variant="checkbox" class="about-check-glyph" title="Acknowledge"></ui-glyph>
              <span class="about-check-label">${text}</span>
            </div>
          `).join('')}
        </div>
        <div class="about-reset-actions">
          <ui-glyph icon="off" variant="reject" class="about-reset-cancel" title="Cancel"></ui-glyph>
          <ui-glyph icon="on" class="about-reset-confirm" title="Confirm reset & reload" disabled></ui-glyph>
        </div>
      </div>
    `;

    const checklistEl = this.querySelector('.about-reset-checklist');
    const cancelBtn = this.querySelector('.about-reset-cancel');
    const confirmBtn = this.querySelector('.about-reset-confirm');
    const checkGlyphs = Array.from(checklistEl.querySelectorAll('.about-check-glyph'));
    const syncConfirm = () => { confirmBtn.disabled = !checkGlyphs.every(g => g.checked); };
    for (const glyph of checkGlyphs) glyph.onToggle = syncConfirm;

    checklistEl.addEventListener('click', (e) => {
      const row = e.target.closest('.about-check-row');
      const glyph = row?.querySelector('.about-check-glyph');
      if (glyph && e.target !== glyph) glyph.click();
    });

    cancelBtn.onclick = () => this.renderMain();
    confirmBtn.onclick = () => {
      if (checkGlyphs.every(g => g.checked)) this.executeHardReset(confirmBtn, cancelBtn);
    };

    const firstGlyph = checkGlyphs[0];
    setTimeout(() => firstGlyph?.focus(), 0);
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

const LOCK_LABELS = {
  'view-only': 'View-only',
  'indexed-readonly': 'Large file (Read-Only)',
  loading: 'Loading...',
  saving: 'Saving...',
  'read-only': 'Read-only',
  filter: 'Filtered (locked)',
};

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
    } else if (isQuotedEmpty && settings.preserveQuotedEmpty) {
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
    const lockReason = sheet?.lockReason ?? null;
    const locked = lockReason !== null;
    const isDirty = !locked && this.textareaEl.value !== this._savedValue;
    this.saveBtn.disabled = locked || !isDirty;
    this.saveBtn.label = locked
      ? `Apply disabled (${LOCK_LABELS[lockReason] || 'locked'})`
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

    const lockReason = sheet.lockReason;
    const locked = lockReason !== null;
    if (locked) {
      this.lockBadgeEl.textContent = LOCK_LABELS[lockReason] || 'Locked';
      this.lockBadgeEl.hidden = false;
    } else {
      this.lockBadgeEl.hidden = true;
    }

    this.pasteBtn.disabled = locked;
    this.pasteBtn.label = locked ? `Paste disabled (${LOCK_LABELS[lockReason] || 'locked'})` : 'Paste from clipboard';

    const raw = this._getRawCellValue(sheet);
    const isQuotedEmpty = raw === QUOTED_EMPTY_CELL;
    const displayVal = displayCellValue(raw);
    this._savedValue = displayVal;

    this.textareaEl.readOnly = locked;
    this.textareaEl.value = draftValue !== undefined ? String(draftValue) : displayVal;
    this.textareaEl.placeholder = (isQuotedEmpty && settings.preserveQuotedEmpty)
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
    const ok = await copyToClipboard(this.textareaEl.value);
    if (ok) {
      this.copyBtn.flash('on', 1200);
      Notification.quick('Copied to clipboard');
    } else {
      Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
    }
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
    dom.palette?.close();
    dom.contextMenu?.hide();
    if (DialogManager.isBusy) DialogManager.close();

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
    getSheet()?._syncDormantEditor?.();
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

    const wrap = document.createElement('div');
    wrap.className = 'remote-dialog-wrap';
    wrap.innerHTML = `
      <form class="remote-dialog-panel" novalidate>
        <h2 class="remote-dialog-title">Open CSV from URL</h2>
        <p class="remote-dialog-desc">
          Fetch a public CSV directly in your browser—100% client-side, zero proxy. Multi-GB hosts supporting HTTP byte ranges (Hugging Face, S3, R2) preview in <code>O(1)</code>.
        </p>
        <input
          type="url"
          class="remote-url-input"
          placeholder="https://example.com/dataset.csv"
          spellcheck="false"
          autocomplete="off"
          aria-label="Remote CSV URL"
        />
        <div class="remote-url-hint" hidden></div>
        <div class="remote-dialog-actions">
          <ui-button data-action="copy-link" title="Copy shareable /app/?link= URL">Copy ?link= URL</ui-button>
          <ui-button type="submit">Open CSV</ui-button>
        </div>
      </form>
    `;

    const form = wrap.querySelector('form');
    const input = wrap.querySelector('.remote-url-input');
    const hint = wrap.querySelector('.remote-url-hint');
    const copyLinkBtn = wrap.querySelector('[data-action="copy-link"]');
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
      if (await copyToClipboard(shareUrl)) {
        Notification.quick('Copied shareable NanoCell ?link= URL', 2500, 'success');
      } else {
        Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
      }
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
    const wrap = document.createElement('div');
    wrap.className = 'remote-dialog-wrap';
    wrap.innerHTML = `
      <div class="remote-dialog-panel" role="alertdialog" aria-label="${escapeHtml(title)}">
        <h2 class="remote-dialog-title">${escapeHtml(title)}</h2>
        <p class="remote-dialog-desc">${escapeHtml(desc)}</p>
        ${safeUrl ? `<div class="remote-url-box" data-selectable title="${escapeHtml(safeUrl)}">${escapeHtml(safeUrl)}</div>` : ''}
        <div class="remote-dialog-actions">
          ${safeUrl ? `<ui-button data-action="copy-url">Copy URL</ui-button>` : ''}
          ${typeof onRetry === 'function' ? `<ui-button data-action="retry">Retry</ui-button>` : ''}
          ${safeUrl && code !== 'offline' ? `<ui-button target="_blank" data-action="download">${linkLabel}</ui-button>` : ''}
        </div>
      </div>
    `;

    const downloadLink = wrap.querySelector('[data-action="download"]');
    if (downloadLink && safeUrl) {
      downloadLink.href = safeUrl;
    }

    wrap.querySelector('[data-action="copy-url"]')?.addEventListener('click', async () => {
      if (await copyToClipboard(safeUrl)) {
        Notification.quick('Copied URL to clipboard');
      } else {
        Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
      }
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

    const wrap = document.createElement('div');
    wrap.className = 'remote-dialog-wrap';
    wrap.innerHTML = `
      <div class="remote-dialog-panel" role="alertdialog" aria-label="${escapeHtml(title)}">
        <h2 class="remote-dialog-title">${escapeHtml(title)}</h2>
        <p class="remote-dialog-desc">${escapeHtml(desc)}</p>
        <details class="large-load-details">
          <summary>More</summary>
          <p>For edits on very large files, we recommend dedicated big-data tools such as DuckDB, Polars, pandas, csvkit, or Miller (mlr).</p>
        </details>
        <label class="large-load-checkbox">
          <input type="checkbox" data-field="dont-ask" />
          <span>Don't ask again</span>
        </label>
        <div class="remote-dialog-actions">
          <ui-button data-action="cancel">Cancel</ui-button>
          <ui-button data-action="confirm">Load Full File in Edit Mode</ui-button>
        </div>
      </div>
    `;

    const dontAskEl = wrap.querySelector('[data-field="dont-ask"]');
    wrap.querySelector('[data-action="cancel"]')?.addEventListener('click', () => {
      DialogManager.close();
    });
    wrap.querySelector('[data-action="confirm"]')?.addEventListener('click', () => {
      if (dontAskEl?.checked) {
        settings.skipLargeEditPrompt = true;
      }
      DialogManager.close();
      onConfirm?.();
    });

    DialogManager.open(wrap);
  }
}
