/**
 * @file app/js/Commands.js
 * Runtime command handlers wired onto catalog metadata, plus document-level
 * keyboard and clipboard routing. whileEditing commands keep working while the cell editor has focus.
 */

import { getSheet, getCsvHandle, Setting, settings, dom } from './state.js';
import { env } from './platform.js';
import { AboutDialog, SettingDialog, DialogManager, OpenUrlDialog } from './Dialogs.js';
import { Notification, triggerAppInstall } from './Notification.js';
import { startCoordEdit } from './AppLayout.js';
import { SideDrawerPane } from './SideDrawer.js';
import { supportsBom } from '../core/Csv.ts';
import {
  THEMES,
  buildCommandCatalog,
  VALIDATION_RULE_DEFS,
  ENCODING_OPTIONS,
  DELIMITER_META,
  QUOTE_CHAR_OPTIONS,
  ESCAPE_MODE_OPTIONS,
  NULL_TOKEN_OPTIONS,
  COMMENT_CHAR_OPTIONS,
} from '../core/catalog.ts';
import { ModalCoordinator, getShortcutKey, isInputElement, isImeComposing, resolveAltKey } from './utils.js';

const commands = buildCommandCatalog({
  isMobile: env.isMobile,
  getRuleOptions: () => ({
    booleanFormat: settings.booleanFormat,
    commaReplacement: settings.commaReplacement,
  }),
});

let themeToast = null;

const ACTION_HANDLERS = {
  about: () => AboutDialog.show(),
  installApp: () => triggerAppInstall(),
  new: () => getCsvHandle().new(),
  deleteRow: () => getSheet().deleteRows(),
  deleteCol: () => getSheet().deleteCols(),
  duplicateRow: () => getSheet().duplicateRows(),
  duplicateCol: () => getSheet().duplicateCols(),
  mergeCols: () => getSheet().mergeCols(),
  delete: () => getSheet().deleteSelection(),
  settings: () => SettingDialog.show(),
  cycleTheme: () => {
    const next = Setting.cycleTheme();
    const idx = THEMES.indexOf(next) + 1;
    const label = next.charAt(0).toUpperCase() + next.slice(1);
    themeToast?.dismiss();
    themeToast = Notification.quick(`Theme: ${label} (${idx}/${THEMES.length})`, 1600);
  },
  shortcuts: () => dom.palette.toggle(),
  selectAll: () => getSheet().selectAll(),
  transpose: () => getSheet().transposeSelection(),
  integer: () => getSheet().round(true),
  decimal: () => getSheet().round(false),
  emptyString: () => getSheet().setEmptyString(),
  fixTop: () => getSheet().toggleHasHeader(),
  displayAllCols: () => getSheet().displayAllCols(),
  undo: () => getSheet().undo(),
  redo: () => getSheet().redo(),
  date: () => getSheet().insertDate(),
  filter: (col) => (col != null ? dom.filterPane.open(col) : dom.filterPane.toggle()),
  clearFilters: () => dom.filterPane.clearAll(),
  toggleFilterPause: () => dom.filterPane.togglePause(),
  extractFiltered: () => dom.filterPane.extractToNewSheet(),
  find: () => getSheet().find(false),
  findAdvanced: () => getSheet().find(true),
  toggleActionBar: () => Setting.toggleActionBar(),
  open: () => getCsvHandle().open(),
  recentFiles: () => dom.recentFilesPane.toggle(),
  openUrl: () => OpenUrlDialog.show(),
  copyShareLink: () => getCsvHandle().copyShareLink(),
  save: () => getCsvHandle().save(),
  saveWithDefaults: () => getCsvHandle().saveWithDefaults(),
  setDialectDefaults: () => {
    getCsvHandle().resetDialectToDefaults();
    Notification.quick('File dialect reset to CSV File Defaults');
  },
  saveAs: () => getCsvHandle().saveAs(),
  reloadFile: () => getCsvHandle().reloadFile(),
  reparseFile: () => getCsvHandle().reparse(),
  reparseAuto: () => getCsvHandle().reparse({ autoDetect: true }),
  fileInfo: () => dom.fileInfoPane.toggle(),
  expand: () => getSheet().expand(),
  macros: (section) => dom.macroPane.toggle(section),
  nextOccurrence: () => getSheet().goToOccurrence(true),
  prevOccurrence: () => getSheet().goToOccurrence(false),
  goToCoordinate: () => startCoordEdit(),
  cellDialog: () => dom.cellDialog?.open(),
  sortAscending: (col) => { const s = getSheet(); s.sort(col ?? s.x, true); },
  sortDescending: (col) => { const s = getSheet(); s.sort(col ?? s.x, false); },
  shareFile: () => getCsvHandle().shareFile('csv'),
  setEolCrlf: () => {
    getCsvHandle().updateDialect({ lineTerminator: 'CRLF' });
    Notification.quick('Line endings set to CRLF');
  },
  setEolLf: () => {
    getCsvHandle().updateDialect({ lineTerminator: 'LF' });
    Notification.quick('Line endings set to LF');
  },
  toggleBom: () => {
    const h = getCsvHandle();
    const cur = h.getEditableDialect();
    if (!supportsBom(cur.encoding)) {
      return Notification.warning(`BOM is only supported for UTF-8 and UTF-16 (current: ${cur.encoding.toUpperCase()}).`, 'BOM Not Supported');
    }
    const next = !cur.hasBom;
    h.updateDialect({ hasBom: next });
    Notification.quick(`Byte Order Mark (BOM): ${next ? 'On' : 'Off'}`);
  },
  togglePreserveQuotedEmpty: () => {
    const h = getCsvHandle();
    const next = !h.getEditableDialect().preserveQuotedEmpty;
    h.updateDialect({ preserveQuotedEmpty: next });
    Notification.quick(`Quoted Empty Strings (""): ${next ? 'On' : 'Off'}`);
  },
  toggleParseSepDirective: () => {
    const h = getCsvHandle();
    const next = !h.getEditableDialect().parseSepDirective;
    h.updateDialect({ parseSepDirective: next });
    Notification.quick(`Excel sep= Directive: ${next ? 'On' : 'Off'}`);
  },
  toggleSkipMetadataHeaders: () => {
    const h = getCsvHandle();
    const next = !h.getEditableDialect().skipMetadataHeaders;
    h.updateDialect({ skipMetadataHeaders: next });
    Notification.quick(`Remove Metadata Header Rows: ${next ? 'On' : 'Off'}`);
  },
  toggleTrailingNewline: () => {
    const h = getCsvHandle();
    const next = !h.getEditableDialect().trailingNewline;
    h.updateDialect({ trailingNewline: next });
    Notification.quick(`Final Newline (EOF): ${next ? 'On' : 'Off'}`);
  },
  toggleAllowNewlinesOnSave: () => {
    const h = getCsvHandle();
    const next = h.getEditableDialect().allowNewlinesOnSave === false;
    h.updateDialect({ allowNewlinesOnSave: next });
    Notification.quick(`Line Returns on Save: ${next ? 'On' : 'Off'}`);
  },
};

for (const dir of ['Up', 'Right', 'Down', 'Left']) {
  const lower = dir.toLowerCase();
  ACTION_HANDLERS[`shift${dir}`] = () => getSheet().shift(lower);
  ACTION_HANDLERS[`insert${dir}`] = () => getSheet().insert(lower);
}
for (const method of ['exportJson', 'exportTsv', 'exportMarkdown']) {
  ACTION_HANDLERS[method] = () => getCsvHandle()[method]();
}
for (const [id, format, msg] of [
  ['copyTsv', 'tsv', 'Copied selection as TSV'],
  ['copyCsv', 'csv', 'Copied selection as CSV'],
  ['copyHtml', 'html', 'Copied selection as HTML table'],
  ['copyMarkdown', 'md', 'Copied selection as Markdown table'],
  ['copyJson', 'json', 'Copied selection as JSON to clipboard'],
]) {
  ACTION_HANDLERS[id] = () => getSheet().copyFormatted(format, msg);
}
ACTION_HANDLERS.copyDistinct = () => getSheet().copyDistinct();

for (const [id, run] of Object.entries(ACTION_HANDLERS)) {
  if (commands[id]) commands[id].run = run;
}

for (const r of VALIDATION_RULE_DEFS) {
  commands[r.cmdId].run = (target) => {
    if (Array.isArray(target) && target.length > 0) {
      return dom.macroPane.applyRuleToColumns(r.id, target);
    }
    if (target && typeof target === 'object' && (Array.isArray(target.cols) || target.range)) {
      return dom.macroPane.applyRuleToScope(r.id, target);
    }
    dom.macroPane.show();
    dom.macroPane.runRule(r.id);
  };
}

for (const { value, label } of ENCODING_OPTIONS) {
  const safeId = value.replace(/[^a-z0-9]/gi, '_');
  commands[`reopenEncoding_${safeId}`].run = () => {
    const h = getCsvHandle();
    if (h.hasFile) {
      h.reparse({ encoding: value, delimiter: null });
    } else {
      h.updateDialect({ encoding: value });
      Notification.quick(`Save encoding set to ${label}`);
    }
  };
}

for (const { suffix, option: sep, label: sepLabel } of DELIMITER_META) {
  commands[`reopenDelimiter${suffix}`].run = () => getCsvHandle().reparse({ delimiter: sep });
  commands[`setDelimiter${suffix}`].run = () => {
    getCsvHandle().updateDialect({ delimiter: sep });
    Notification.quick(`Save delimiter set to ${sepLabel}`);
  };
}

for (const { value, label } of ESCAPE_MODE_OPTIONS) {
  commands[`setEscape_${value}`].run = () => {
    getCsvHandle().updateDialect({ escapeMode: value });
    Notification.quick(`Escape standard set to ${label}`);
  };
}

for (const { value, label } of QUOTE_CHAR_OPTIONS) {
  const idKey = value === '"' ? 'double' : value === "'" ? 'single' : 'none';
  commands[`setQuote_${idKey}`].run = () => {
    getCsvHandle().updateDialect({ quoteChar: value });
    Notification.quick(`Quote character set to ${label}`);
  };
}

for (const { value, label } of NULL_TOKEN_OPTIONS) {
  const idKey = value === '\\N' ? 'backslash_n' : 'empty';
  commands[`setNullToken_${idKey}`].run = () => {
    getCsvHandle().updateDialect({ nullToken: value });
    Notification.quick(`Null value token set to ${label}`);
  };
}

for (const { value, label } of COMMENT_CHAR_OPTIONS) {
  const idKey = value === '#' ? 'hash' : value === '//' ? 'slash' : value === '--' ? 'sql' : 'none';
  commands[`setCommentChar_${idKey}`].run = () => {
    getCsvHandle().updateDialect({ commentChar: value });
    Notification.quick(`Comment prefix set to ${label}`);
  };
}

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
shortcutMap.set(getShortcutKey('P', true, true, false), { run: () => dom.macroPane.toggle('single') });

// Ctrl+<key> combos the browser would otherwise hijack (print, save, find...).
const PREVENT_DEFAULT_KEYS = new Set([
  'Y', 'K', ...Object.values(commands).filter(c => c.ctrl && c.key).map(c => String(c.key).toUpperCase())
]);
// ...except native text editing while typing in an input.
const NATIVE_EDIT_KEYS = new Set(['C', 'V', 'X', 'A', 'Z', 'BACKSPACE']);

function onKeyDown(event) {
  if (isImeComposing(event)) return;
  const ctrlDown = event.metaKey || event.ctrlKey;
  const { altKey: alt, shiftKey: shift } = event;
  const isAltGraph = Boolean(event.getModifierState?.('AltGraph'));
  let key = (alt && !isAltGraph) ? resolveAltKey(event) : event.key.toUpperCase();
  const sheet = getSheet();
  const activeEl = document.activeElement;
  const isDormantSheetEditor = Boolean(sheet && !sheet.isEditing && activeEl === sheet.inputField);
  const inInput = isInputElement(activeEl) && !isDormantSheetEditor;

  if (!isAltGraph && ctrlDown && PREVENT_DEFAULT_KEYS.has(key) && !(inInput && NATIVE_EDIT_KEYS.has(key))) event.preventDefault();

  // Modal overlays own the keyboard; forward Escape/Tab to them when focus drifted outside.
  if (!isAltGraph && ctrlDown && (key === 'P' || key === 'K') && !shift && !alt) {
    event.preventDefault();
    return commands.shortcuts.run();
  }
  if (ModalCoordinator.active) return ModalCoordinator.active.handleOverlayKey(event);

  // A focused popup (finder, filter, notification) handles its own keys.
  if (activeEl?.closest('[data-owns-keyboard]')) return;

  // Unclaimed Escape steps back in the open drawer, otherwise dismisses notifications.
  if (key === 'ESCAPE') {
    if (dom.contextMenu?.isOpen) {
      event.preventDefault();
      dom.contextMenu.hide();
      return;
    }
    const drawer = SideDrawerPane.active;
    if (drawer) {
      event.preventDefault();
      drawer.handleBack();
    } else {
      Notification.closeAll();
    }
    return;
  }

  if (inInput) {
    if (!(ctrlDown && !shift && !alt && NATIVE_EDIT_KEYS.has(key))) {
      const command = isAltGraph ? null : shortcutMap.get(getShortcutKey(key, ctrlDown, shift, alt));
      if (command?.whileEditing) {
        event.preventDefault();
        command.run();
      }
    }
    return;
  }
  if (!ctrlDown && !alt && activeEl?.closest('ui-list, ui-num, ui-tabs, ui-button, ui-glyph, button, select, a[href]')) {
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
