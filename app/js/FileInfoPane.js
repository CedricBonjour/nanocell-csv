/**
 * @file app/js/FileInfoPane.js
 * File metadata and live Read & Write CSV dialect editor drawer (<ui-file-info-pane>).
 */

import { getSheet, getCsvHandle, settings } from './state.js';
import { env, formatShortcut } from './platform.js';
import { defineEl, escapeHtml, formatCompactBytes, formatTimestamp } from './utils.js';
import { Glyph } from './Glyph.js';
import { ListInput, NumInput } from './Control.js';
import { copyWithFeedback } from './Notification.js';
import { SideDrawerPane } from './SideDrawer.js';
import {
  formatDelimiterOption,
  formatCustomDelimiterInput,
  parseCustomDelimiter,
  formatQuoteCharLabel,
  formatEscapeModeLabel,
  formatNullTokenLabel,
  formatCommentCharLabel,
  formatLineTerminatorOption,
  formatEncodingLabel,
  normalizeQuoteChar,
  normalizeEscapeMode,
  normalizeNullToken,
  normalizeCommentChar,
  supportsBom,
} from '../core/Csv.ts';
import {
  ENCODING_OPTIONS,
  DELIMITER_OPTIONS,
  QUOTE_CHAR_OPTIONS,
  ESCAPE_MODE_OPTIONS,
  NULL_TOKEN_OPTIONS,
  COMMENT_CHAR_OPTIONS,
  EOL_OPTIONS,
  formatDelimiterDisplay,
} from '../core/catalog.ts';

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
    if (isEditableFn() && !controlEl.disabled && !controlEl.contains(e.target)) {
      controlEl.focus?.();
      if (controlEl.variant === 'checkbox') controlEl.click();
    }
  });

  return { row, valueEl, controlEl };
}

export class FileInfoPane extends SideDrawerPane {
  constructor() {
    super();
    this._editingSettings = false;
    this._customDelimiterOpen = false;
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
          <span class="drawer-label">File Dialect</span>
          <ui-glyph icon="edit_square" toggle class="file-info-edit-btn" title="Edit File Dialect"></ui-glyph>
        </div>
        <div class="file-info-card file-info-controls-card"></div>
        <div class="file-info-note" hidden></div>
      </div>
      <div class="drawer-actions">
        <div class="drawer-btn-row" data-row="file-actions">
          <ui-button icon="reload_file" data-action="reparse" title="Re-parse file from disk using current Read &amp; Write settings">Re-parse</ui-button>
          <ui-button icon="copy" hidden data-action="copy-link" title="Copy shareable NanoCell ?link= URL">Copy Link</ui-button>
          <ui-button icon="share" hidden data-action="share" title="Share file via native OS share sheet">Share</ui-button>
        </div>
        <div class="drawer-btn-row">
          <ui-button icon="reset_settings" data-action="set-defaults" title="Reset file dialect settings to global CSV File Defaults (does not save)">Set defaults</ui-button>
          <ui-button icon="save" data-action="save">Save</ui-button>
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
    this.fileActionsRow = this.infoView.querySelector('[data-row="file-actions"]');
    this.reparseBtn = this.infoView.querySelector('[data-action="reparse"]');
    this.copyLinkBtn = this.infoView.querySelector('[data-action="copy-link"]');
    this.shareBtn = this.infoView.querySelector('[data-action="share"]');
    this.setDefaultsBtn = this.infoView.querySelector('[data-action="set-defaults"]');
    this.saveBtn = this.infoView.querySelector('[data-action="save"]');

    this.controlsCard = this.infoView.querySelector('.file-info-controls-card');
    const isEditable = () => Boolean(this._editingSettings);
    const makeSubhead = (title) => {
      const el = document.createElement('div');
      el.className = 'file-info-subhead';
      el.textContent = title;
      return el;
    };

    this.encodingInput = new ListInput([...ENCODING_OPTIONS]);
    this.delimiterInput = new ListInput([...DELIMITER_OPTIONS]);
    this.customDelimiterInput = document.createElement('input');
    this.customDelimiterInput.type = 'text';
    this.customDelimiterInput.className = 'ctrl-input setting-text-input';
    this.customDelimiterInput.maxLength = 4;
    this.customDelimiterInput.placeholder = 'e.g. ; or \\x1F';
    this.customDelimiterInput.setAttribute('aria-label', 'Custom Delimiter');
    this.quoteCharInput = new ListInput([...QUOTE_CHAR_OPTIONS]);
    this.escapeModeInput = new ListInput([...ESCAPE_MODE_OPTIONS]);
    this.nullTokenInput = new ListInput([...NULL_TOKEN_OPTIONS]);
    this.preserveEmptyInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Empty String ("")',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ preserveQuotedEmpty: checked });
      },
    });
    this.commentCharInput = new ListInput([...COMMENT_CHAR_OPTIONS]);
    this.parseSepInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Excel sep= Line',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ parseSepDirective: checked });
      },
    });
    this.skipMetadataInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Skip Metadata Rows',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ skipMetadataHeaders: checked });
      },
    });
    this.hasHeaderInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Header Row',
      onToggle: (checked) => {
        const sheet = getSheet();
        if (sheet) sheet.setHasHeader(checked);
        else getCsvHandle()?.setHasHeader?.(checked);
      },
    });
    this.eolInput = new ListInput([...EOL_OPTIONS]);
    this.trailingNewlineInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Final Newline (EOF)',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ trailingNewline: checked });
      },
    });
    this.bomInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Byte Order Mark (BOM)',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ hasBom: checked });
      },
    });
    this.allowNewlinesInput = new Glyph('', {
      variant: 'checkbox',
      title: 'Line Returns on Save',
      onToggle: (checked) => {
        getCsvHandle()?.updateDialect({ allowNewlinesOnSave: checked });
      },
    });
    this.fixedWidthInput = new NumInput(0, 0, 100);

    this.encodingRow = buildToggleableInfoRow('Encoding', this.encodingInput, isEditable);
    this.delimiterRow = buildToggleableInfoRow('Delimiter', this.delimiterInput, isEditable);
    this.customDelimiterRow = buildToggleableInfoRow('Custom Delimiter', this.customDelimiterInput, isEditable);
    this.customDelimiterRow.row.hidden = true;
    this.quoteCharRow = buildToggleableInfoRow('Quote Character', this.quoteCharInput, isEditable);
    this.escapeModeRow = buildToggleableInfoRow('Escape Standard', this.escapeModeInput, isEditable);
    this.nullTokenRow = buildToggleableInfoRow('Null Token', this.nullTokenInput, isEditable);
    this.preserveEmptyRow = buildToggleableInfoRow('Empty String ("")', this.preserveEmptyInput, isEditable);
    this.commentCharRow = buildToggleableInfoRow('Comment Prefix', this.commentCharInput, isEditable);
    this.parseSepRow = buildToggleableInfoRow('Excel sep= Line', this.parseSepInput, isEditable);
    this.skipMetadataRow = buildToggleableInfoRow('Skip Metadata Rows', this.skipMetadataInput, isEditable);
    this.hasHeaderRow = buildToggleableInfoRow('Header Row', this.hasHeaderInput, isEditable);
    this.eolRow = buildToggleableInfoRow('Line Ending (EOL)', this.eolInput, isEditable);
    this.trailingNewlineRow = buildToggleableInfoRow('Final Newline (EOF)', this.trailingNewlineInput, isEditable);
    this.bomRow = buildToggleableInfoRow('Byte Order Mark (BOM)', this.bomInput, isEditable);
    this.allowNewlinesRow = buildToggleableInfoRow('Line Returns on Save', this.allowNewlinesInput, isEditable);
    this.fixedWidthRow = buildToggleableInfoRow('Min Column Size', this.fixedWidthInput, isEditable);

    this._settingRows = [
      this.encodingRow,
      this.delimiterRow,
      this.customDelimiterRow,
      this.quoteCharRow,
      this.escapeModeRow,
      this.nullTokenRow,
      this.preserveEmptyRow,
      this.commentCharRow,
      this.parseSepRow,
      this.skipMetadataRow,
      this.hasHeaderRow,
      this.eolRow,
      this.trailingNewlineRow,
      this.bomRow,
      this.allowNewlinesRow,
      this.fixedWidthRow,
    ];

    this.controlsCard.append(
      makeSubhead('Read & Write'),
      this.encodingRow.row,
      this.delimiterRow.row,
      this.customDelimiterRow.row,
      this.quoteCharRow.row,
      this.escapeModeRow.row,
      this.nullTokenRow.row,
      this.preserveEmptyRow.row,
      this.commentCharRow.row,
      this.parseSepRow.row,
      this.skipMetadataRow.row,
      this.hasHeaderRow.row,
      makeSubhead('Save Only'),
      this.eolRow.row,
      this.trailingNewlineRow.row,
      this.bomRow.row,
      this.allowNewlinesRow.row,
      this.fixedWidthRow.row,
    );

    this.editBtn.onToggle = (active) => {
      this._editingSettings = Boolean(active);
      if (!this._editingSettings) this._customDelimiterOpen = false;
      this._syncEditMode();
    };

    this.encodingInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ encoding: this.encodingInput.value });
    });
    this.delimiterInput.addEventListener('change', () => {
      if (this.delimiterInput.value === 'CUSTOM') {
        this._customDelimiterOpen = true;
        this._syncCustomDelimiterRow();
        this.customDelimiterInput.focus();
        this.customDelimiterInput.select();
      } else {
        this._customDelimiterOpen = false;
        this._syncCustomDelimiterRow();
        getCsvHandle()?.updateDialect({ delimiter: this.delimiterInput.value });
      }
    });
    this.customDelimiterInput.addEventListener('change', () => {
      const parsed = parseCustomDelimiter(this.customDelimiterInput.value);
      this._customDelimiterOpen = formatDelimiterOption(parsed) === 'CUSTOM';
      getCsvHandle()?.updateDialect({ delimiter: parsed });
    });
    this.quoteCharInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ quoteChar: this.quoteCharInput.value });
    });
    this.escapeModeInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ escapeMode: this.escapeModeInput.value });
    });
    this.nullTokenInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ nullToken: this.nullTokenInput.value });
    });
    this.commentCharInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ commentChar: this.commentCharInput.value });
    });
    this.eolInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ lineTerminator: this.eolInput.value });
    });
    this.fixedWidthInput.addEventListener('change', () => {
      getCsvHandle()?.updateDialect({ fixedWidth: this.fixedWidthInput.value });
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
    await copyWithFeedback(name, `Copied: ${name}`);
  }

  _syncCustomDelimiterRow() {
    if (!this.customDelimiterRow) return;
    const show = Boolean(this._editingSettings && (this._customDelimiterOpen || this.delimiterInput?.value === 'CUSTOM'));
    this.customDelimiterRow.row.hidden = !show;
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
    this._syncCustomDelimiterRow();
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
      ? formatCompactBytes(rawSize, { exact: true })
      : (remoteMeta?.truncated ? `>${Number(settings.editMaxFileSize) || 10} MB` : '—');
    const dims = sheet?.df ? `${sheet.df.width} × ${sheet.df.height}` : '—';
    const lastModified = formatTimestamp(file?.lastModified ?? remoteMeta?.lastModified, '—');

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
      quoteChar: '"',
      escapeMode: 'rfc',
      nullToken: '',
      commentChar: '',
      parseSepDirective: false,
      skipMetadataHeaders: false,
      preserveQuotedEmpty: false,
      hasHeader: false,
      lineTerminator: '\r\n',
      trailingNewline: false,
      hasBom: false,
      allowNewlinesOnSave: true,
      fixedWidth: 0,
    };

    const eolOpt = formatLineTerminatorOption(dialect.lineTerminator);
    const desiredEolList = eolOpt === 'CR' ? [...EOL_OPTIONS, 'CR'] : [...EOL_OPTIONS];
    if (this.eolInput.options.length !== desiredEolList.length) {
      this.eolInput.setOptions(desiredEolList);
    }

    const delimOpt = formatDelimiterOption(dialect.delimiter);
    const quoteCharVal = normalizeQuoteChar(dialect.quoteChar);
    const escapeModeVal = normalizeEscapeMode(dialect.escapeMode);
    const nullTokenVal = normalizeNullToken(dialect.nullToken);
    const commentCharVal = normalizeCommentChar(dialect.commentChar);
    const parseSepVal = Boolean(dialect.parseSepDirective);
    const skipMetadataVal = Boolean(dialect.skipMetadataHeaders);
    const preserveEmptyVal = Boolean(dialect.preserveQuotedEmpty);
    const trailingNewlineVal = Boolean(dialect.trailingNewline);
    const bomSupported = supportsBom(dialect.encoding);
    const bomValue = bomSupported && Boolean(dialect.hasBom);
    const hasHeaderVal = Boolean(sheet ? sheet.hasHeader : dialect.hasHeader);
    const allowNewlinesVal = dialect.allowNewlinesOnSave !== false;
    const fixedWidthVal = Number(dialect.fixedWidth) || 0;

    // Update static read-only spans
    setField(this.encodingRow.valueEl, formatEncodingLabel(dialect.encoding));
    setField(this.delimiterRow.valueEl, formatDelimiterDisplay(dialect.delimiter));
    setField(this.customDelimiterRow.valueEl, formatCustomDelimiterInput(dialect.delimiter));
    setField(this.quoteCharRow.valueEl, formatQuoteCharLabel(quoteCharVal));
    setField(this.escapeModeRow.valueEl, formatEscapeModeLabel(escapeModeVal));
    setField(this.nullTokenRow.valueEl, formatNullTokenLabel(nullTokenVal));
    setField(this.preserveEmptyRow.valueEl, preserveEmptyVal ? 'On' : 'Off');
    setField(this.commentCharRow.valueEl, formatCommentCharLabel(commentCharVal));
    setField(this.parseSepRow.valueEl, parseSepVal ? 'On' : 'Off');
    setField(this.skipMetadataRow.valueEl, skipMetadataVal ? 'On' : 'Off');
    setField(this.hasHeaderRow.valueEl, hasHeaderVal ? 'On' : 'Off');
    setField(this.eolRow.valueEl, eolOpt);
    setField(this.trailingNewlineRow.valueEl, trailingNewlineVal ? 'On' : 'Off');
    setField(this.bomRow.valueEl, bomSupported ? (bomValue ? 'On' : 'Off') : '—');
    setField(this.allowNewlinesRow.valueEl, allowNewlinesVal ? 'On' : 'Off');
    setField(this.fixedWidthRow.valueEl, String(fixedWidthVal));

    // Update interactive controls
    this.encodingInput.value = dialect.encoding;
    this.delimiterInput.value = (this._editingSettings && this._customDelimiterOpen) ? 'CUSTOM' : delimOpt;
    if (document.activeElement !== this.customDelimiterInput) {
      this.customDelimiterInput.value = formatCustomDelimiterInput(dialect.delimiter);
    }
    this._syncCustomDelimiterRow();
    this.quoteCharInput.value = quoteCharVal;
    this.escapeModeInput.value = escapeModeVal;
    this.nullTokenInput.value = nullTokenVal;
    this.preserveEmptyInput.checked = preserveEmptyVal;
    this.commentCharInput.value = commentCharVal;
    this.parseSepInput.checked = parseSepVal;
    this.skipMetadataInput.checked = skipMetadataVal;
    this.hasHeaderInput.checked = hasHeaderVal;
    this.eolInput.value = eolOpt;
    this.trailingNewlineInput.checked = trailingNewlineVal;
    this.bomInput.disabled = !bomSupported;
    this.bomInput.checked = bomValue;
    this.bomRow.row.title = bomSupported ? '' : 'BOM is only supported for UTF-8 and UTF-16 encodings';
    this.allowNewlinesInput.checked = allowNewlinesVal;
    this.fixedWidthInput.value = fixedWidthVal;

    const forceDefault = Boolean(settings.forceDefaultSave);
    const parseDirty = Boolean(hasFile && csvHandle?._parseDialectDirty);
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
    if (parseDirty) {
      notes.push('Click <strong>Re-parse</strong> to re-read the file from disk with updated Read &amp; Write settings, or <strong>Save</strong> to convert the current sheet.');
    }
    if (forceDefault) {
      notes.push(`Force CSV File Defaults is ON for <strong>${escapeHtml(formatShortcut({ key: 'S', ctrl: true }))}</strong>. Click <strong>Save</strong> below to save with this file&#39;s settings instead.`);
    }
    this.noteEl.innerHTML = notes.join('<br>');
    this.noteEl.hidden = notes.length === 0;

    this.actionsEl.hidden = false;
    if (this.reparseBtn) {
      this.reparseBtn.hidden = !hasFile;
      this.reparseBtn.disabled = isSaving;
    }
    if (this.copyLinkBtn) this.copyLinkBtn.hidden = !hasFile || !remoteUrl;
    if (this.shareBtn) this.shareBtn.hidden = !env.supportsWebShare || Boolean(remoteUrl && viewOnly) || isIndexedMode;
    if (this.fileActionsRow) {
      this.fileActionsRow.hidden = Boolean(
        (!this.reparseBtn || this.reparseBtn.hidden) &&
        (!this.copyLinkBtn || this.copyLinkBtn.hidden) &&
        (!this.shareBtn || this.shareBtn.hidden)
      );
    }
    this.saveBtn.disabled = viewOnly || isIndexedMode || isSaving;
    this.saveBtn.title = isSaving
      ? 'Saving in progress...'
      : (isIndexedMode
        ? 'Read-Only streaming mode — click the lock icon in the footer to load in Edit mode'
        : (viewOnly
          ? 'Saving is disabled in View-Only mode'
          : (remoteUrl ? 'Save local copy using this file\'s dialect settings' : 'Save file using this file\'s dialect settings')));
  }
}

defineEl('ui-file-info-pane', FileInfoPane);
