/**
 * @file app/js/Dialogs.js
 * Modal dialog manager (#dialog), Settings dialog, About dialog (<ui-about>),
 * and Cell Preview / Editor layover dialog (<ui-cell-dialog>).
 */

import { dom, getSheet, getCsvHandle, Setting, settings, pwa, getNewIssueUrl, env } from './state.js';
import { defineEl, bindOverlayKeys, getFocusableElements, copyToClipboard, formatThousands, getTodayIsoDate, clamp } from './utils.js';
import { QUOTED_EMPTY_CELL, displayCellValue, isUrl } from '../core/Dataframe.js';
import { Glyph } from './Glyph.js';
import { BoolInput, ListInput, NumInput, TagInput } from './Control.js';
import { Notification } from './Notification.js';

export class DialogManager {
  static container = null;

  static init(container) {
    this.container = container;
    this.handleOverlayKey = bindOverlayKeys(container, {
      onEscape: () => this.close(),
      getFocusables: () => this.getFocusableElements(),
    });
    // Wrapping focus back to the first control also reveals the dialog header.
    container.addEventListener('focusin', (event) => {
      if (event.target === this.getFocusableElements()[0]) container.scrollTop = 0;
    });
  }

  static open(element, { closeButton = true, autoFocus = true } = {}) {
    this.close();
    dom.cellDialog?.close();
    document.activeElement?.blur();
    getSheet().finder.close();

    this.container.classList.add('dialog-large', 'scroll');
    this.container.appendChild(element);

    if (closeButton) {
      this.container.appendChild(new Glyph('off', {
        id: 'close-dialog',
        variant: 'close',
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
    this.container.className = '';
    if (wasOpen) getSheet()?._syncDormantEditor?.();
  }

  static get isBusy() { return this.container.children.length > 0; }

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
    if (setting.tags) input = new TagInput(setting.tags, settings[setting.key]);
    else if (setting.list) input = new ListInput(setting.list);
    else if (typeof setting.defaultValue === 'number') input = new NumInput(settings[setting.key] ?? setting.defaultValue, setting.min ?? 0, setting.max ?? Infinity, setting.stepMode);
    else if (typeof setting.defaultValue === 'boolean') input = new BoolInput(settings[setting.key]);

    const isInteractive = Boolean(input);
    if (isInteractive) {
      input.value = settings[setting.key];
      input.onchange = (e) => { settings[setting.key] = e.target.value; };
      row.addEventListener('focusin', () => row.classList.add('active'));
      row.addEventListener('focusout', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('active'); });
      row.addEventListener('click', (e) => { if (input.focus && !input.contains(e.target)) input.focus(); });
    } else {
      input = document.createElement('span');
      input.textContent = settings[setting.key];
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
        row.classList.toggle('hidden', !visibleWhen());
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
  'Delete all custom macros',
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
    const theme = document.documentElement.getAttribute('data-theme') || 'nord';
    const isLightTheme = theme === 'light' || theme === 'solarized' || theme === 'slate';
    const logoSrc = isLightTheme
      ? '/brand/nanocell-logo-light-vertical.svg'
      : '/brand/nanocell-logo-dark-vertical.svg';

    this.innerHTML = `
      <img src="${logoSrc}" class="about-logo" alt="NanoCell CSV Editor" width="260" height="184" />
      <div class="about-version-container">
        <h3>${this.version}</h3>
        ${this.isStandalone ? '<span class="about-mode-badge">(Desktop App)</span>' : ''}
      </div>
      <div class="about-footer">
        <div class="about-footer-glyphs">
          <ui-glyph icon="copy" class="about-copy-btn" title="Copy version"></ui-glyph>
          <a href="${getNewIssueUrl(this.version)}" target="_blank" title="Bug Report">
            <ui-glyph icon="bug" title="Bug Report" tabindex="-1"></ui-glyph>
          </a>
          <ui-glyph icon="reload_file" class="about-reset-btn" title="Clear cache & reload latest version"></ui-glyph>
        </div>
        <a href="https://www.nanocell-csv.com/" target="_blank">https://www.nanocell-csv.com/</a>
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
    const isEditingDoc = sheet.isEditing || !sheet.df.isSaved || (csvHandle.readId > 0 && !csvHandle.isReadComplete);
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
    const checked = new Array(RESET_WARNINGS.length).fill(false);

    this.innerHTML = `
      <div class="about-reset-panel">
        <h2 class="about-reset-title">Reset & Reload App</h2>
        <p class="about-reset-warning">
          Clear all local data and caches to reload the latest version. Please confirm:
        </p>
        <div class="about-reset-checklist">
          ${RESET_WARNINGS.map((text, idx) => `
            <div class="about-check-row" data-check-idx="${idx}">
              <ui-glyph icon="checkbox_off" class="about-check-glyph" title="Acknowledge"></ui-glyph>
              <span class="about-check-label">${text}</span>
            </div>
          `).join('')}
        </div>
        <div class="about-reset-actions">
          <ui-glyph icon="off" variant="reject" class="about-reset-cancel" title="Cancel"></ui-glyph>
          <ui-glyph icon="on" variant="accept" class="about-reset-confirm" title="Confirm reset & reload" disabled></ui-glyph>
        </div>
      </div>
    `;

    const checklistEl = this.querySelector('.about-reset-checklist');
    const cancelBtn = this.querySelector('.about-reset-cancel');
    const confirmBtn = this.querySelector('.about-reset-confirm');

    checklistEl.addEventListener('click', (e) => {
      const row = e.target.closest('.about-check-row');
      if (!row) return;
      const idx = parseInt(row.dataset.checkIdx, 10);
      if (Number.isNaN(idx) || idx < 0 || idx >= checked.length) return;
      checked[idx] = !checked[idx];
      row.classList.toggle('checked', checked[idx]);
      row.querySelector('.about-check-glyph').icon = checked[idx] ? 'checkbox_on' : 'checkbox_off';
      confirmBtn.disabled = !checked.every(Boolean);
    });

    cancelBtn.onclick = () => this.renderMain();
    confirmBtn.onclick = () => {
      if (checked.every(Boolean)) this.executeHardReset(confirmBtn, cancelBtn);
    };

    const firstGlyph = checklistEl.querySelector('.about-check-glyph');
    setTimeout(() => firstGlyph.focus(), 0);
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

    try {
      const dbs = await indexedDB.databases?.() ?? [];
      await Promise.allSettled(dbs.filter(db => db.name).map(db => new Promise(resolve => {
        const req = indexedDB.deleteDatabase(db.name);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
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
  loading: 'Loading...',
  'read-only': 'Read-only',
  filter: 'Filtered (locked)',
};

export class CellDialog extends HTMLElement {
  constructor() {
    super();
    this._initialized = false;
    this._savedValue = '';
  }

  get isOpen() { return this.classList.contains('open'); }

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
              <span class="validation-badge cell-dialog-rows-badge hidden"></span>
              <span class="validation-badge cell-dialog-chars-badge hidden"></span>
              <span class="validation-badge cell-dialog-lock-badge hidden"></span>
              <a class="cell-dialog-url-link hidden" target="_blank" rel="noopener noreferrer" title="Open URL in new tab">Open link &#8599;</a>
            </div>
          </div>
          <ui-glyph icon="off" variant="close" class="cell-dialog-close" title="Close (Esc)"></ui-glyph>
        </div>
        <div class="cell-dialog-body">
          <textarea class="cell-dialog-textarea" spellcheck="false" aria-label="Cell value"></textarea>
        </div>
        <div class="cell-dialog-footer">
          <div class="cell-dialog-actions">
            <ui-glyph icon="copy" class="cell-dialog-copy" title="Copy to clipboard"></ui-glyph>
            <ui-glyph icon="paste" class="cell-dialog-paste" title="Paste from clipboard"></ui-glyph>
            <ui-glyph icon="on" variant="accept" class="cell-dialog-save" title="Apply changes (${env.isMac ? '⌘↵' : 'Ctrl+Enter'})"></ui-glyph>
          </div>
          <div class="cell-dialog-hints"></div>
        </div>
      </div>
    `;
    this.classList.toggle('open', false);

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
    return list.filter(el => el && !el.disabled && !el.hidden && !el.classList.contains('hidden'));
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
      this.rowsBadgeEl.classList.remove('hidden');
    } else {
      this.rowsBadgeEl.classList.add('hidden');
    }

    if (str.length > 0) {
      this.charsBadgeEl.textContent = `${formatThousands(str.length)} chars`;
      this.charsBadgeEl.classList.remove('hidden');
    } else if (isQuotedEmpty && settings.preserveQuotedEmpty) {
      this.charsBadgeEl.textContent = '""';
      this.charsBadgeEl.classList.remove('hidden');
    } else {
      this.charsBadgeEl.classList.add('hidden');
    }

    const trimmed = str.trim();
    if (isUrl(trimmed)) {
      this.urlLinkEl.href = trimmed;
      this.urlLinkEl.classList.remove('hidden');
    } else {
      this.urlLinkEl.removeAttribute('href');
      this.urlLinkEl.classList.add('hidden');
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
      this.lockBadgeEl.classList.remove('hidden');
    } else {
      this.lockBadgeEl.classList.add('hidden');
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
      const start = this.textareaEl.selectionStart ?? this.textareaEl.value.length;
      const end = this.textareaEl.selectionEnd ?? start;
      this.textareaEl.setRangeText(text, start, end, 'end');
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
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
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
      const todayStr = getTodayIsoDate();
      const start = this.textareaEl.selectionStart ?? this.textareaEl.value.length;
      const end = this.textareaEl.selectionEnd ?? start;
      this.textareaEl.setRangeText(todayStr, start, end, 'end');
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

    this.classList.toggle('open', true);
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
    this.classList.toggle('open', false);
    getSheet()?._syncDormantEditor?.();
  }

  toggle() {
    this.isOpen ? this.close() : this.open();
  }
}

defineEl('ui-cell-dialog', CellDialog);
