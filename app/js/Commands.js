/**
 * @file app/js/Commands.js
 * Command registry (labels, shortcuts, actions) plus document-level keyboard and clipboard routing.
 * whileEditing commands keep working while the cell editor has focus.
 */

import { getSheet, getCsvHandle, Setting, dom, env } from './state.js';
import { AboutDialog, SettingDialog, DialogManager } from './Dialogs.js';
import { Notification, triggerAppInstall } from './Notification.js';
import { startCoordEdit } from './AppLayout.js';
import { VALIDATION_RULES } from '../core/DataValidator.js';
import { ENCODING_OPTIONS, supportsBom } from '../core/Csv.js';
import { getShortcutKey, isInputElement } from './utils.js';

const commands = {
  about: { label: 'About', key: 'H', ctrl: true, run: () => AboutDialog.show(), description: 'About' },
  installApp: { get label() { return env.isMobile ? 'Install App' : 'Install Desktop App'; }, run: () => triggerAppInstall(), get description() { return env.isMobile ? 'Install NanoCell as standalone mobile app' : 'Install NanoCell as standalone desktop app'; } },
  new: { label: 'New Sheet', key: 'N', ctrl: true, run: () => getCsvHandle().new(), description: 'New sheet' },
  deleteRow: { label: 'Delete Row', key: 'BACKSPACE', ctrl: true, run: () => getSheet().deleteRows(), description: 'Delete Row' },
  deleteCol: { label: 'Delete Col', key: 'BACKSPACE', ctrl: true, shift: true, run: () => getSheet().deleteCols(), description: 'Delete Col' },
  duplicateRow: { label: 'Duplicate Row', run: () => getSheet().duplicateRows(), description: 'Duplicate Row' },
  duplicateCol: { label: 'Duplicate Col', run: () => getSheet().duplicateCols(), description: 'Duplicate Col' },
  delete: { label: 'Delete Selection', key: 'BACKSPACE', run: () => getSheet().deleteSelection(), description: 'Delete Selection' },
  settings: { label: 'Settings', key: ',', ctrl: true, run: () => SettingDialog.show(), description: 'Display Settings' },
  shortcuts: { label: 'Command Palette', key: 'P', ctrl: true, run: () => dom.palette.toggle(), description: 'Command Palette' },
  selectAll: { label: 'Select All', key: 'A', ctrl: true, run: () => getSheet().selectAll(), description: 'Select All' },
  transpose: { label: 'Transpose', key: 'T', ctrl: true, shift: true, run: () => getSheet().transposeSelection(), description: 'Transpose rows and columns (selection or whole sheet)' },
  integer: { label: 'Round to Integer', run: () => getSheet().round(true), description: 'Round selection to integer' },
  decimal: { label: 'Round to Decimal', key: '$', ctrl: true, run: () => getSheet().round(false), description: 'Round selection to decimal' },
  emptyString: { label: 'Empty String', run: () => getSheet().setEmptyString(), description: 'Set selection to empty string ("")' },
  fixTop: { label: 'Toggle Header Row', icon: 'fix_top', key: 'B', ctrl: true, run: () => getSheet().toggleHasHeader(), description: 'Toggle Header Row' },
  displayAllCols: { label: 'Display All Columns', icon: 'fit_width', key: 'F', ctrl: true, alt: true, run: () => getSheet().displayAllCols(), description: 'Display all table columns (toggle back to Auto on repeat)' },
  undo: { label: 'Undo', key: 'Z', ctrl: true, run: () => getSheet().undo(), description: 'Undo' },
  redo: { label: 'Redo', key: 'Z', ctrl: true, shift: true, run: () => getSheet().redo(), description: 'Redo' },
  date: { label: "Insert Today's Date", key: ';', ctrl: true, run: () => getSheet().insertDate(), description: "Insert today's date" },
  filter: { label: 'Filter Column', key: 'Q', ctrl: true, whileEditing: true, run: (col) => getSheet().openFilter(col), description: 'Filter sheet rows by column value' },
  find: { label: 'Find & Match', key: 'F', ctrl: true, run: () => getSheet().find(false), description: 'Quick find / match' },
  findAdvanced: { label: 'Advanced Find / Replace', key: 'F', ctrl: true, shift: true, run: () => getSheet().find(true), description: 'Advanced find / replace' },
  toggleActionBar: { label: 'Toggle Menu Bar', key: 'M', ctrl: true, run: () => Setting.toggleActionBar(), description: 'Toggle action bar display' },
  open: { label: 'Open File', key: 'O', ctrl: true, whileEditing: true, run: () => getCsvHandle().open(), description: 'Open a CSV file from the file finder' },
  save: { label: 'Save', key: 'S', ctrl: true, whileEditing: true, run: () => getCsvHandle().save(), description: 'Save' },
  saveWithDefaults: { label: 'Save with Defaults', whileEditing: true, run: () => getCsvHandle().saveWithDefaults(), description: 'Save file using global Save (defaults) settings' },
  setDialectDefaults: { label: 'Set File Settings to Defaults', run: () => { getCsvHandle().resetDialectToDefaults(); Notification.quick('Read & Write Settings reset to defaults'); }, description: 'Reset file Read & Write Settings to global defaults without saving' },
  saveAs: { label: 'Save As', key: 'S', ctrl: true, shift: true, whileEditing: true, run: () => getCsvHandle().saveAs(), description: 'Save As' },
  reloadFile: { label: 'Reload File', icon: 'reload_file', key: 'R', ctrl: true, whileEditing: true, run: () => getCsvHandle().reloadFile(), description: 'Reload file from last save' },
  reparseFile: { label: 'Re-parse File', icon: 'reload_file', run: () => getCsvHandle().reparse(), description: 'Re-parse open file using File Info encoding and delimiter' },
  reparseAuto: { label: 'Auto-Detect Dialect (Re-parse)', run: () => getCsvHandle().reparse({ autoDetect: true }), description: 'Re-parse open file with automatic encoding and delimiter detection' },
  fileInfo: { label: 'File Info', icon: 'info', key: 'I', ctrl: true, whileEditing: true, run: () => dom.fileInfoPane.toggle(), description: 'Show and edit file dialect, encoding, delimiter, EOL, BOM, and dimensions' },
  expand: { label: 'Expand Row', key: 'E', ctrl: true, run: () => getSheet().expand(), description: 'Expand first row to selection' },
  validateData: { label: 'Validate Data: Open Pane', icon: 'task', key: 'P', ctrl: true, shift: true, run: () => dom.validationPane.toggle(), description: 'Open data validation pane with all validation rules' },
  macros: { label: 'Macros: Open Pane', icon: 'macro', key: 'M', ctrl: true, shift: true, run: () => dom.macroPane.toggle(), description: 'Open macros pane to run or edit validation macros' },
  nextOccurrence: { label: 'Next Occurrence', key: 'D', ctrl: true, run: () => getSheet().goToOccurrence(true), description: 'Go to next occurrence of cell value' },
  prevOccurrence: { label: 'Previous Occurrence', key: 'D', ctrl: true, shift: true, run: () => getSheet().goToOccurrence(false), description: 'Go to previous occurrence of cell value' },
  goToCoordinate: { label: 'Go to Coordinate', key: 'G', ctrl: true, run: () => startCoordEdit(), description: 'Go to coordinate' },
  cellDialog: { label: 'Inspect / Edit Cell', icon: 'edit_square', key: 'ENTER', alt: true, run: () => dom.cellDialog?.open(), description: 'Inspect full cell value or edit multi-line cell in dialog' },
  sortAscending: { label: 'Sort Ascending', icon: 'sort', key: 'L', ctrl: true, run: (col) => { const s = getSheet(); s.sort(col ?? s.x, true); }, description: 'Sort rows based on active column (ascending order)' },
  sortDescending: { label: 'Sort Descending', icon: 'sort_reverse', key: 'L', ctrl: true, shift: true, run: (col) => { const s = getSheet(); s.sort(col ?? s.x, false); }, description: 'Sort rows based on active column (descending order)' },
  shiftUp: { label: 'Shift Row Up', key: 'ARROWUP', alt: true, run: () => getSheet().shift(0), description: 'Shift row up' },
  shiftDown: { label: 'Shift Row Down', key: 'ARROWDOWN', alt: true, run: () => getSheet().shift(2), description: 'Shift row down' },
  shiftRight: { label: 'Shift Col Right', key: 'ARROWRIGHT', alt: true, run: () => getSheet().shift(1), description: 'Shift col right' },
  shiftLeft: { label: 'Shift Col Left', key: 'ARROWLEFT', alt: true, run: () => getSheet().shift(3), description: 'Shift col left' },
  insertUp: { label: 'Insert Row Above', key: 'ARROWUP', shift: true, alt: true, run: () => getSheet().insert(0), description: 'Insert row above' },
  insertDown: { label: 'Insert Row Below', key: 'ARROWDOWN', shift: true, alt: true, run: () => getSheet().insert(2), description: 'Insert row below' },
  insertRight: { label: 'Insert Col Right', key: 'ARROWRIGHT', shift: true, alt: true, run: () => getSheet().insert(1), description: 'Insert col right' },
  insertLeft: { label: 'Insert Col Left', key: 'ARROWLEFT', shift: true, alt: true, run: () => getSheet().insert(3), description: 'Insert col left' },
  exportJson: { label: 'Export as JSON', run: () => getCsvHandle().exportJson(), description: 'Export current sheet as JSON file' },
  exportTsv: { label: 'Export as TSV', run: () => getCsvHandle().exportTsv(), description: 'Export current sheet as Tab-Separated Values (TSV) file' },
  exportMarkdown: { label: 'Export as Markdown', run: () => getCsvHandle().exportMarkdown(), description: 'Export current sheet as GitHub Flavored Markdown table' },
  shareFile: { label: 'Share File', run: () => getCsvHandle().shareFile('csv'), description: 'Share current CSV file via native OS share sheet' },
  copyTsv: { label: 'Copy as TSV', run: () => getCsvHandle().copyTsv(), description: 'Copy active selection as TSV to clipboard' },
  copyCsv: { label: 'Copy as CSV', run: () => getCsvHandle().copyCsv(), description: 'Copy active selection as CSV to clipboard' },
  copyHtml: { label: 'Copy as HTML', run: () => getCsvHandle().copyHtml(), description: 'Copy active selection as HTML table to clipboard' },
  copyMarkdown: { label: 'Copy as Markdown', run: () => getCsvHandle().copyMarkdown(), description: 'Copy active selection as Markdown table to clipboard' },
  copyJson: { label: 'Copy as JSON', run: () => getCsvHandle().copyJson(), description: 'Copy active selection as JSON to clipboard' },
  copyDistinct: { label: 'Copy Distinct Values', run: () => getCsvHandle().copyDistinct(), description: 'Copy distinct values from selection to clipboard (one per line)' },
};

for (const r of VALIDATION_RULES) {
  commands[r.cmdId] = {
    get label() { return `Validate: ${r.label}`; },
    key: r.key,
    ctrl: r.ctrl,
    shift: r.shift,
    alt: r.alt,
    run: (cols) => {
      if (Array.isArray(cols) && cols.length > 0) {
        return dom.validationPane.applyRuleToColumns(r.id, cols);
      }
      dom.validationPane.show();
      dom.validationPane.runRule(r.id);
    },
    get description() { return r.description; }
  };
}

for (const { value, label } of ENCODING_OPTIONS) {
  const safeId = value.replace(/[^a-z0-9]/gi, '_');
  commands[`reopenEncoding_${safeId}`] = {
    label: `Encoding: ${label}`,
    description: `Reopen / Decode or Set Save Encoding: ${label}`,
    run: () => {
      const h = getCsvHandle();
      if (h.hasFile) {
        h.reparse({ encoding: value, delimiter: null });
      } else {
        h.updateDialect({ encoding: value });
        Notification.quick(`Save encoding set to ${label}`);
      }
    },
  };
}

const DELIMITER_CMD_DEFS = [
  ['Comma', ',', 'Comma (,)'],
  ['Semicolon', ';', 'Semicolon (;)'],
  ['Tab', 'TAB', 'Tab (\\t)'],
  ['Pipe', '|', 'Pipe (|)'],
];

for (const [suffix, sep, sepLabel] of DELIMITER_CMD_DEFS) {
  commands[`reopenDelimiter${suffix}`] = {
    label: `Re-parse with Delimiter: ${sepLabel}`,
    description: `Re-parse open file with delimiter ${sepLabel}`,
    run: () => getCsvHandle().reparse({ delimiter: sep }),
  };
  commands[`setDelimiter${suffix}`] = {
    label: `Set Save Delimiter: ${sepLabel}`,
    description: `Set file save delimiter to ${sepLabel}`,
    run: () => {
      getCsvHandle().updateDialect({ delimiter: sep });
      Notification.quick(`Save delimiter set to ${sepLabel}`);
    },
  };
}

commands.setEolCrlf = {
  label: 'Set Line Endings: CRLF',
  description: 'Set file save line endings to CRLF (Windows / RFC 4180)',
  run: () => {
    getCsvHandle().updateDialect({ lineTerminator: 'CRLF' });
    Notification.quick('Line endings set to CRLF');
  },
};

commands.setEolLf = {
  label: 'Set Line Endings: LF',
  description: 'Set file save line endings to LF (Unix)',
  run: () => {
    getCsvHandle().updateDialect({ lineTerminator: 'LF' });
    Notification.quick('Line endings set to LF');
  },
};

commands.toggleBom = {
  label: 'Toggle Byte Order Mark (BOM)',
  description: 'Toggle UTF-8 / UTF-16 Byte Order Mark (BOM) for file save',
  run: () => {
    const h = getCsvHandle();
    const cur = h.getEditableDialect();
    if (!supportsBom(cur.encoding)) {
      return Notification.warning(`BOM is only supported for UTF-8 and UTF-16 (current: ${cur.encoding.toUpperCase()}).`, 'BOM Not Supported');
    }
    const next = !cur.hasBom;
    h.updateDialect({ hasBom: next });
    Notification.quick(`Byte Order Mark (BOM): ${next ? 'On' : 'Off'}`);
  },
};

// --- Document-level keyboard & clipboard routing ---
//
// Keyboard model: the focused component handles its own keys first and stops propagation
// (cell editor: Enter/Tab/arrows/Escape; overlays via bindOverlayKeys: Escape/Tab; finder/filter:
// their Ctrl+F / Ctrl+Q). This router only sees what is left and applies app-wide policy.

const shortcutMap = new Map();
for (const cmd of Object.values(commands)) {
  if (cmd.key) shortcutMap.set(getShortcutKey(cmd.key, Boolean(cmd.ctrl), Boolean(cmd.shift), Boolean(cmd.alt)), cmd);
}
shortcutMap.set(getShortcutKey('DELETE', false, false, false), commands.delete);
shortcutMap.set(getShortcutKey('Y', true, false, false), commands.redo);
shortcutMap.set(getShortcutKey('K', true, false, false), commands.shortcuts);

// Ctrl+<key> combos the browser would otherwise hijack (print, save, find...).
const PREVENT_DEFAULT_KEYS = new Set([
  'Y', 'K', ...Object.values(commands).filter(c => c.ctrl && c.key).map(c => String(c.key).toUpperCase())
]);
// ...except native text editing while typing in an input.
const NATIVE_EDIT_KEYS = new Set(['C', 'V', 'X', 'A', 'Z', 'BACKSPACE']);

function onKeyDown(event) {
  if (event.isComposing || event.keyCode === 229) return;
  let key = event.key.toUpperCase();
  const ctrlDown = event.metaKey || event.ctrlKey;
  const { altKey: alt, shiftKey: shift } = event;
  const isAltGraph = Boolean(event.getModifierState?.('AltGraph'));
  if (alt && !isAltGraph && event.key.length === 1 && !/^[A-Z0-9]$/.test(key)) {
    const codeMatch = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code || '');
    if (codeMatch) key = codeMatch[1] || codeMatch[2];
  }
  const sheet = getSheet();
  const activeEl = document.activeElement;
  const isDormantSheetEditor = Boolean(sheet && !sheet.isEditing && activeEl === sheet.inputField);
  const inInput = isInputElement(activeEl) && !isDormantSheetEditor;
  const inCellEditor = Boolean(sheet?.isEditing && activeEl === sheet.inputField);

  if (!isAltGraph && ctrlDown && PREVENT_DEFAULT_KEYS.has(key) && !(inInput && NATIVE_EDIT_KEYS.has(key))) event.preventDefault();

  // Modal overlays own the keyboard; forward Escape/Tab to them when focus drifted outside.
  if (dom.palette.isOpen) return dom.palette.handleOverlayKey(event);
  if (!isAltGraph && ctrlDown && (key === 'P' || key === 'K') && !shift && !alt) {
    event.preventDefault();
    return commands.shortcuts.run();
  }
  if (dom.cellDialog?.isOpen) return dom.cellDialog.handleOverlayKey(event);
  if (DialogManager.isBusy) return DialogManager.handleOverlayKey(event);

  // A focused popup (finder, filter, notification) handles its own keys.
  if (activeEl?.closest('[data-owns-keyboard]')) return;

  // Unclaimed Escape steps back in the open drawer, otherwise dismisses notifications.
  if (key === 'ESCAPE') {
    if (dom.contextMenu?.isOpen) {
      event.preventDefault();
      dom.contextMenu.hide();
      return;
    }
    const drawer = [dom.validationPane, dom.macroPane, dom.fileInfoPane].find(pane => pane?.isOpen);
    if (drawer) {
      event.preventDefault();
      drawer.handleBack();
    } else {
      Notification.closeAll();
    }
    return;
  }

  if (inCellEditor) {
    const command = isAltGraph ? null : shortcutMap.get(getShortcutKey(key, ctrlDown, shift, alt));
    if (command?.whileEditing) {
      event.preventDefault();
      command.run();
    }
    return;
  }
  if (inInput) return;
  if (!ctrlDown && !alt && activeEl?.closest('ui-list, ui-num, ui-bool, ui-tags, ui-glyph, button, select, a[href]')) {
    return;
  }

  if (!isAltGraph && ((alt && key === 'TAB') || (ctrlDown && !shift && !alt && (key === 'C' || key === 'V' || key === 'X')))) return;
  if (key === 'TAB') event.preventDefault();
  if (event.code === 'Space') key = 'SPACE';

  const command = isAltGraph ? null : shortcutMap.get(getShortcutKey(key, ctrlDown, shift, alt));
  if (command) {
    event.preventDefault();
    command.run();
    return;
  }

  sheet.handleKeyDown(event, key, ctrlDown, shift, alt);
}

function getClipboardSheet(event, lockTitle) {
  const sheet = getSheet();
  const activeEl = document.activeElement;
  const isDormantSheetEditor = Boolean(sheet && !sheet.isEditing && activeEl === sheet.inputField);
  if ((isInputElement(activeEl) && !isDormantSheetEditor) || dom.cellDialog?.isOpen) return null;
  if (lockTitle && sheet.warnIfLocked(lockTitle)) {
    event.preventDefault();
    return null;
  }
  return sheet;
}

function writeClipboard(event, { text, html }) {
  event.preventDefault();
  event.clipboardData.setData('text/plain', text);
  if (html) event.clipboardData.setData('text/html', html);
}

export function buildKeys() {
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('copy', (event) => {
    const sheet = getClipboardSheet(event);
    if (sheet) writeClipboard(event, sheet.copySelectionData());
  });
  document.addEventListener('cut', (event) => {
    const sheet = getClipboardSheet(event, 'Cut');
    if (sheet) writeClipboard(event, sheet.cutSelectionData());
  });
  document.addEventListener('paste', (event) => {
    const sheet = getClipboardSheet(event, 'Paste');
    if (!sheet) return;
    event.preventDefault();
    const rawText = event.clipboardData.getData('text/plain') || event.clipboardData.getData('text');
    sheet.pasteClipboard(rawText, event.clipboardData.getData('text/html'));
  });
}

export { commands };
