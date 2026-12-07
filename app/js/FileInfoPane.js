/**
 * @file app/js/FileInfoPane.js
 * File metadata and live Read & Write CSV dialect editor drawer (<ui-file-info-pane>).
 */

import { getSheet, getCsvHandle, settings, env, formatShortcut } from './state.js';
import { copyToClipboard, defineEl, escapeHtml, formatCompactBytes } from './utils.js';
import './Glyph.js';
import { BoolInput, ListInput, NumInput } from './Control.js';
import { Notification } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';
import {
  formatDelimiterOption,
  formatLineTerminatorOption,
  formatEncodingLabel,
  supportsBom,
} from '../core/Csv.js';
import {
  ENCODING_OPTIONS,
  DELIMITER_OPTIONS,
  EOL_OPTIONS,
  formatDelimiterDisplay,
} from '../core/catalog.js';

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx++;
  }
  return `${val.toFixed(2)} ${units[unitIdx]} (${bytes.toLocaleString('en-US')} B)`;
}

function formatTimestamp(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildToggleableInfoRow(labelText, controlEl, isEditableFn) {
  const row = document.createElement('div');
  row.className = 'file-info-row';

  const label = document.createElement('span');
  label.className = 'file-info-label';
  label.textContent = labelText;

  const valueEl = document.createElement('span');
  valueEl.className = 'file-info-value mono';
  valueEl.setAttribute('data-selectable', '');

  controlEl.hidden = true;
  row.append(label, valueEl, controlEl);

  row.addEventListener('click', (e) => {
    if (isEditableFn() && !controlEl.disabled && controlEl.focus && !controlEl.contains(e.target)) {
      controlEl.focus();
    }
  });

  return { row, valueEl, controlEl };
}

export class FileInfoPane extends SideDrawerPane {
  constructor() {
    super();
    this._editingSettings = false;
    this._settingRows = [];
    this._copyableFileName = '';
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.renderShell(
      'File Info',
      '',
      `<div class="file-info-view"></div>`
    );

    this.infoView = this.querySelector('.file-info-view');
    this.updateHeader({ title: 'File Info', showBack: false, showBadge: false });
    this._buildDom();
  }

  _buildDom() {
    this.infoView.innerHTML = `
      <div class="drawer-section">
        <div class="drawer-section-header">
          <span class="drawer-label">Metadata</span>
        </div>
        <div class="file-info-card">
          <div class="file-info-row" data-row="name">
            <span class="file-info-label">File Name</span>
            <span class="file-info-value mono" data-selectable data-field="name"></span>
          </div>
          <div class="file-info-row" data-row="source" hidden>
            <span class="file-info-label">Source URL</span>
            <a class="file-info-value mono file-info-link" data-field="source" target="_blank" rel="noopener noreferrer"></a>
          </div>
          <div class="file-info-row" data-row="mode" hidden>
            <span class="file-info-label">Load Mode</span>
            <span class="file-info-value" data-field="mode"></span>
          </div>
          <div class="file-info-row">
            <span class="file-info-label">File Size</span>
            <span class="file-info-value mono" data-selectable data-field="size"></span>
          </div>
          <div class="file-info-row">
            <span class="file-info-label">Dimensions</span>
            <span class="file-info-value mono" data-selectable data-field="dims"></span>
          </div>
          <div class="file-info-row">
            <span class="file-info-label">Last Modified</span>
            <span class="file-info-value mono" data-selectable data-field="modified"></span>
          </div>
        </div>
      </div>
      <div class="drawer-section">
        <div class="drawer-section-header">
          <span class="drawer-label">Read &amp; Write Settings</span>
          <ui-glyph icon="edit_square" toggle class="file-info-edit-btn" title="Edit Read &amp; Write Settings"></ui-glyph>
        </div>
        <div class="file-info-card file-info-controls-card"></div>
        <div class="file-info-note" hidden></div>
      </div>
      <div class="drawer-actions" hidden>
        <div class="drawer-btn-row">
          <button type="button" class="drawer-btn" data-action="reparse" title="Reload and re-parse file using current Encoding and Delimiter">
            <ui-glyph icon="reload_file" variant="static" size="xs"></ui-glyph>
            <span>Reload</span>
          </button>
          <button type="button" class="drawer-btn" hidden data-action="copy-link" title="Copy shareable NanoCell ?link= URL">
            <ui-glyph icon="copy" variant="static" size="xs"></ui-glyph>
            <span>Copy Link</span>
          </button>
          <button type="button" class="drawer-btn" hidden data-action="share" title="Share file via native OS share sheet">
            <ui-glyph icon="open" variant="static" size="xs"></ui-glyph>
            <span>Share</span>
          </button>
        </div>
        <div class="drawer-btn-row">
          <button type="button" class="drawer-btn" data-action="set-defaults" title="Set Read &amp; Write Settings to global defaults (does not save)">
            <ui-glyph icon="reset_settings" variant="static" size="xs"></ui-glyph>
            <span>Set defaults</span>
          </button>
          <button type="button" class="drawer-btn" data-action="save">
            <ui-glyph icon="save" variant="static" size="xs"></ui-glyph>
            <span>Save</span>
          </button>
        </div>
      </div>
    `;

    this.nameRow = this.infoView.querySelector('[data-row="name"]');
    this.nameEl = this.infoView.querySelector('[data-field="name"]');
    this.sourceRow = this.infoView.querySelector('[data-row="source"]');
    this.sourceEl = this.infoView.querySelector('[data-field="source"]');
    this.modeRow = this.infoView.querySelector('[data-row="mode"]');
    this.modeEl = this.infoView.querySelector('[data-field="mode"]');
    this.sizeEl = this.infoView.querySelector('[data-field="size"]');
    this.dimsEl = this.infoView.querySelector('[data-field="dims"]');
    this.modifiedEl = this.infoView.querySelector('[data-field="modified"]');
    this.editBtn = this.infoView.querySelector('.file-info-edit-btn');
    this.noteEl = this.infoView.querySelector('.file-info-note');
    this.actionsEl = this.infoView.querySelector('.drawer-actions');
    this.reparseBtn = this.infoView.querySelector('[data-action="reparse"]');
    this.copyLinkBtn = this.infoView.querySelector('[data-action="copy-link"]');
    this.shareBtn = this.infoView.querySelector('[data-action="share"]');
    this.setDefaultsBtn = this.infoView.querySelector('[data-action="set-defaults"]');
    this.saveBtn = this.infoView.querySelector('[data-action="save"]');

    this.controlsCard = this.infoView.querySelector('.file-info-controls-card');
    const isEditable = () => Boolean(this._editingSettings);

    this.encodingInput = new ListInput([...ENCODING_OPTIONS]);
    this.delimiterInput = new ListInput([...DELIMITER_OPTIONS]);
    this.hasHeaderInput = new BoolInput(false);
    this.eolInput = new ListInput([...EOL_OPTIONS]);
    this.bomInput = new BoolInput(false);
    this.fixedWidthInput = new NumInput(0, 0, 100);
    this.strictInput = new BoolInput(false);

    this.encodingRow = buildToggleableInfoRow('Encoding', this.encodingInput, isEditable);
    this.delimiterRow = buildToggleableInfoRow('Delimiter', this.delimiterInput, isEditable);
    this.hasHeaderRow = buildToggleableInfoRow('Header Row', this.hasHeaderInput, isEditable);
    this.eolRow = buildToggleableInfoRow('Line Ending (EOL)', this.eolInput, isEditable);
    this.bomRow = buildToggleableInfoRow('Byte Order Mark (BOM)', this.bomInput, isEditable);
    this.fixedWidthRow = buildToggleableInfoRow('Min Column Size', this.fixedWidthInput, isEditable);
    this.strictRow = buildToggleableInfoRow('Save-Strict', this.strictInput, isEditable);

    this._settingRows = [
      this.encodingRow,
      this.delimiterRow,
      this.hasHeaderRow,
      this.eolRow,
      this.bomRow,
      this.fixedWidthRow,
      this.strictRow,
    ];

    this.controlsCard.append(...this._settingRows.map(r => r.row));

    this.editBtn.onToggle = (active) => {
      this._editingSettings = Boolean(active);
      this._syncEditMode();
    };

    this.encodingInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ encoding: this.encodingInput.value });
    });
    this.delimiterInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ delimiter: this.delimiterInput.value });
    });
    this.hasHeaderInput.addEventListener('change', () => {
      const next = Boolean(this.hasHeaderInput.value);
      const sheet = getSheet();
      if (sheet) sheet.setHasHeader(next);
      else getCsvHandle()?.setHasHeader?.(next);
    });
    this.eolInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ lineTerminator: this.eolInput.value });
    });
    this.bomInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ hasBom: this.bomInput.value });
    });
    this.fixedWidthInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ fixedWidth: this.fixedWidthInput.value });
    });
    this.strictInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ isStrict: this.strictInput.value });
    });

    this.nameRow.addEventListener('click', () => {
      if (window.getSelection?.()?.toString()) return;
      this._copyFileName();
    });
    this.nameRow.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this._copyFileName();
      }
    });

    this.reparseBtn.addEventListener('click', () => {
      getCsvHandle()?.reparse();
    });
    this.copyLinkBtn.addEventListener('click', () => {
      getCsvHandle()?.copyShareLink();
    });
    this.shareBtn.addEventListener('click', () => {
      getCsvHandle()?.shareFile('csv');
    });
    this.setDefaultsBtn.addEventListener('click', () => {
      getCsvHandle()?.resetDialectToDefaults();
    });
    this.saveBtn.addEventListener('click', () => {
      getCsvHandle()?.save({ ignoreForceDefault: true });
    });

    this._syncEditMode();
  }

  async _copyFileName() {
    const name = this._copyableFileName;
    if (!name) return;
    if (await copyToClipboard(name)) {
      Notification.quick(`Copied: ${name}`);
    } else {
      Notification.quick('Clipboard copy was blocked by the browser.');
    }
  }

  _syncEditMode() {
    const editing = Boolean(this._editingSettings);
    if (this.editBtn && this.editBtn.active !== editing) {
      this.editBtn.active = editing;
    }
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const focusWasInControl = !editing && active && this._settingRows.some(
      r => r.controlEl === active || r.controlEl.contains(active)
    );
    this.controlsCard?.toggleAttribute('data-editing', editing);
    for (const entry of this._settingRows) {
      entry.valueEl.hidden = editing;
      entry.controlEl.hidden = !editing;
    }
    if (focusWasInControl) this.editBtn?.focus();
  }

  close() {
    super.close();
    if (this._initialized && this._editingSettings) {
      this._editingSettings = false;
      this._syncEditMode();
    }
  }

  toggle() {
    if (this.isOpen) {
      this.close();
    } else {
      document.activeElement?.blur?.();
      this.show();
      this.renderInfo();
      setTimeout(() => {
        if (this.saveBtn && !this.saveBtn.disabled && !this.actionsEl.hidden) {
          this.saveBtn.focus({ preventScroll: true });
        }
      }, 0);
    }
  }

  reset() { this.refresh(); }
  syncWithSheet() { this.refresh(); }

  refresh() {
    if (this._initialized && this.isOpen) {
      this.renderInfo();
    }
  }

  renderInfo() {
    this.init();
    this.updateHeader({ title: 'File Info', showBack: false, showBadge: false });
    const csvHandle = getCsvHandle();
    const sheet = getSheet();
    const file = csvHandle?.file || null;
    const handle = csvHandle?.handle || null;
    const remoteUrl = csvHandle?.remoteUrl || null;
    const remoteMeta = csvHandle?.remoteMeta || null;
    const hasFile = Boolean(file || handle || remoteUrl);
    const viewOnly = Boolean(csvHandle?.viewOnly);
    const isIndexedMode = Boolean(csvHandle?.isIndexedMode);
    const isSaving = Boolean(csvHandle?.isSaving);

    const rawFileName = file?.name || handle?.name || remoteMeta?.name || '';
    const fileName = rawFileName || 'Untitled (unsaved)';
    this._copyableFileName = rawFileName;
    const rawSize = (file && typeof file.size === 'number')
      ? file.size
      : (remoteMeta && typeof remoteMeta.size === 'number' ? remoteMeta.size : null);
    const fileSize = rawSize !== null
      ? formatBytes(rawSize)
      : (remoteMeta?.truncated ? `>${Number(settings.editMaxFileSize) || 10} MB` : '—');
    const dims = sheet?.df ? `${sheet.df.width} × ${sheet.df.height}` : '—';
    const lastModified = formatTimestamp(file?.lastModified ?? remoteMeta?.lastModified);

    const setField = (el, val) => {
      const str = String(val);
      if (el.textContent !== str) {
        el.textContent = str;
        el.title = str;
      }
    };
    if (this.nameEl.textContent !== fileName) {
      this.nameEl.textContent = fileName;
    }
    this.nameEl.removeAttribute('title');
    if (this.nameRow) {
      const canCopy = Boolean(rawFileName);
      this.nameRow.classList.toggle('is-copyable', canCopy);
      if (canCopy) {
        this.nameRow.setAttribute('role', 'button');
        this.nameRow.tabIndex = 0;
        this.nameRow.title = `${rawFileName} — Click to copy`;
      } else {
        this.nameRow.removeAttribute('role');
        this.nameRow.removeAttribute('tabindex');
        this.nameRow.title = fileName;
      }
    }
    setField(this.sizeEl, fileSize);
    setField(this.dimsEl, dims);
    setField(this.modifiedEl, lastModified);

    if (this.sourceRow && this.sourceEl) {
      this.sourceRow.hidden = !remoteUrl;
      if (remoteUrl) {
        let shortLabel = remoteUrl;
        try {
          const u = new URL(remoteUrl);
          shortLabel = `${u.hostname}${u.pathname}`;
        } catch {}
        this.sourceEl.href = remoteUrl;
        this.sourceEl.textContent = shortLabel;
        this.sourceEl.title = remoteUrl;
      }
    }

    if (this.modeRow && this.modeEl) {
      this.modeRow.hidden = !remoteUrl && !isIndexedMode;
      if (remoteUrl) {
        let modeText = 'Remote URL';
        if (remoteMeta?.mode === 'range') {
          const xfer = remoteMeta.bytesTransferred ? ` (${formatCompactBytes(remoteMeta.bytesTransferred)})` : '';
          modeText = `O(1) Range Preview${xfer}`;
        } else if (remoteMeta?.mode === 'stream-truncated') {
          modeText = 'Stream Preview (Truncated)';
        } else if (remoteMeta?.mode === 'stream') {
          modeText = 'Remote (Editable)';
        }
        setField(this.modeEl, modeText);
      } else if (isIndexedMode) {
        setField(this.modeEl, 'Large File Read-Only (Row-Indexed)');
      }
    }

    const dialect = csvHandle?.getEditableDialect?.() || {
      encoding: 'utf-8',
      delimiter: ',',
      lineTerminator: '\r\n',
      hasBom: false,
      fixedWidth: 0,
      isStrict: false,
    };

    const eolOpt = formatLineTerminatorOption(dialect.lineTerminator);
    const desiredEolList = eolOpt === 'CR' ? [...EOL_OPTIONS, 'CR'] : [...EOL_OPTIONS];
    if (this.eolInput.options.length !== desiredEolList.length) {
      this.eolInput.setOptions(desiredEolList);
    }

    const bomSupported = supportsBom(dialect.encoding);
    const bomValue = bomSupported && Boolean(dialect.hasBom);
    const hasHeaderVal = Boolean(sheet ? sheet.hasHeader : dialect.hasHeader);
    const fixedWidthVal = Number(dialect.fixedWidth) || 0;
    const strictVal = Boolean(dialect.isStrict);

    // Update static read-only spans
    setField(this.encodingRow.valueEl, formatEncodingLabel(dialect.encoding));
    setField(this.delimiterRow.valueEl, formatDelimiterDisplay(dialect.delimiter));
    setField(this.hasHeaderRow.valueEl, hasHeaderVal ? 'On' : 'Off');
    setField(this.eolRow.valueEl, eolOpt);
    setField(this.bomRow.valueEl, bomSupported ? (bomValue ? 'On' : 'Off') : '—');
    setField(this.fixedWidthRow.valueEl, String(fixedWidthVal));
    setField(this.strictRow.valueEl, strictVal ? 'On' : 'Off');

    // Update interactive controls
    this.encodingInput.value = dialect.encoding;
    this.delimiterInput.value = formatDelimiterOption(dialect.delimiter);
    this.hasHeaderInput.value = hasHeaderVal;
    this.eolInput.value = eolOpt;
    this.bomInput.disabled = !bomSupported;
    this.bomInput.value = bomValue;
    this.bomRow.row.title = bomSupported ? '' : 'BOM is only supported for UTF-8 and UTF-16 encodings';
    this.fixedWidthInput.value = fixedWidthVal;
    this.strictInput.value = strictVal;

    const forceDefault = Boolean(settings.forceDefaultSave);
    const notes = [];
    if (remoteUrl && viewOnly) {
      const safeHref = /^https?:\/\//i.test(remoteUrl) ? escapeHtml(remoteUrl) : '';
      const modeDesc = remoteMeta?.mode === 'range'
        ? 'Previewing remote dataset via O(1) HTTP byte-range sampling.'
        : 'Remote download stopped early at the editable file size limit.';
      notes.push(
        safeHref
          ? `${modeDesc} <a href="${safeHref}" target="_blank" rel="noopener noreferrer">Download full file &#8599;</a>`
          : modeDesc
      );
    }
    if (forceDefault) {
      notes.push(escapeHtml(`"Always force save with defaults" is enabled in Settings (applies to ${formatShortcut({ key: 'S', ctrl: true })}).`));
    }
    this.noteEl.innerHTML = notes.join('<br>');
    this.noteEl.hidden = notes.length === 0;

    this.actionsEl.hidden = !hasFile;
    if (hasFile) {
      if (this.copyLinkBtn) this.copyLinkBtn.hidden = !remoteUrl;
      if (this.shareBtn) this.shareBtn.hidden = !env.supportsWebShare || Boolean(remoteUrl && viewOnly) || isIndexedMode;
      if (this.reparseBtn) this.reparseBtn.disabled = isSaving;
      this.saveBtn.disabled = viewOnly || isIndexedMode || isSaving;
      this.saveBtn.title = isSaving
        ? 'Saving in progress...'
        : (isIndexedMode
          ? 'Read-Only streaming mode — click the lock icon in the footer to load in Edit mode'
          : (viewOnly
            ? 'Saving is disabled in View-Only mode'
            : (remoteUrl ? 'Save local copy using current Read & Write Settings' : 'Save file using current Read & Write Settings')));
    }
  }
}

defineEl('ui-file-info-pane', FileInfoPane);
