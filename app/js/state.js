/**
 * @file app/js/state.js
 * Unified application runtime context, persistent settings store (Setting / settings),
 * declarative environment detection, and PWA install state manager.
 */

import {
  THEMES,
  THEME_BG1,
  ENCODING_OPTIONS,
  DELIMITER_OPTIONS,
  QUOTE_CHAR_OPTIONS,
  ESCAPE_MODE_OPTIONS,
  NULL_TOKEN_OPTIONS,
  COMMENT_CHAR_OPTIONS,
  PRESERVE_QUOTED_EMPTY_OPTIONS,
  NUMBER_SORT_OPTIONS,
  EOL_OPTIONS,
  COMMA_REPLACEMENTS,
  BOOLEAN_FORMATS,
  DEFAULT_MACROS,
} from '../core/catalog.ts';
import {
  normalizeDelimiter,
  normalizeQuoteChar,
  normalizePreserveQuotedEmptyMode,
  parseCustomDelimiter,
} from '../core/Csv.ts';

let activeSheet = null;
let activeCsvHandle = null;

export function getSheet() { return activeSheet; }
export function setSheet(sheet) { activeSheet = sheet; }
export function getCsvHandle() { return activeCsvHandle; }
export function setCsvHandle(handle) { activeCsvHandle = handle; }
export function isPreserveQuotedEmpty() {
  const fileVal = activeCsvHandle?.getEditableDialect?.()?.preserveQuotedEmpty;
  if (fileVal !== undefined) return Boolean(fileVal);
  return normalizePreserveQuotedEmptyMode(settings.preserveQuotedEmpty) === 'on';
}
export function getSourceDelimiter() {
  const raw = activeCsvHandle?.sourceDelimiter
    ?? (settings.delimiter === 'CUSTOM' ? parseCustomDelimiter(settings.customDelimiter) : settings.delimiter)
    ?? ',';
  return normalizeDelimiter(raw);
}

/**
 * Registry of boot-time DOM singletons (panes, palette, footer, scrollers...).
 * Filled once by AppLayout.init(); empty in headless (Node) contexts.
 */
export const dom = {};

// --- Persistent Settings Store ---

/**
 * @typedef {Object} AppSettings
 * @property {string} theme
 * @property {number} font
 * @property {string} gridMode
 * @property {number} rows
 * @property {number} cols
 * @property {string} colSizing
 * @property {boolean} actionBar
 * @property {boolean} shortcutHints
 * @property {boolean} highlightNonCompliant
 * @property {string} encoding
 * @property {string} delimiter
 * @property {string} customDelimiter
 * @property {string} quoteChar
 * @property {string} escapeMode
 * @property {string} nullToken
 * @property {string} preserveQuotedEmpty
 * @property {string} commentChar
 * @property {string} lineTerminator
 * @property {boolean} trailingNewline
 * @property {boolean} hasBom
 * @property {boolean} allowNewlinesOnSave
 * @property {number} fixedWidthSize
 * @property {boolean} forceDefaultSave
 * @property {boolean} readOnlyOnOpen
 * @property {boolean} trim
 * @property {boolean} trimUnquoted
 * @property {boolean} parseSepDirective
 * @property {boolean} skipMetadataHeaders
 * @property {number} editMaxFileSize
 * @property {number} previewChunks
 * @property {number} previewRows
 * @property {string} sortNumbers
 * @property {boolean} copyPasteHtml
 * @property {boolean} copyIncludeHeaders
 * @property {string} commaReplacement
 * @property {string} booleanFormat
 * @property {Array<{ id: string, title: string, description: string, steps: string[] }>} macros
 * @property {boolean} hideCompatNotice
 */

/** @type {AppSettings} */
const settings = {};

function cloneArrayValue(arr) {
  return arr.map(item =>
    item && typeof item === 'object'
      ? { ...item, ...(Array.isArray(item.steps) ? { steps: [...item.steps] } : {}) }
      : item
  );
}

function coerceSettingValue(val, def) {
  if (typeof def.coerce === 'function') return def.coerce(val);
  const defaultVal = def.defaultValue;
  if (Array.isArray(defaultVal)) {
    if (Array.isArray(val)) return cloneArrayValue(val);
    if (typeof val === 'string' && val.trim()) {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) return cloneArrayValue(parsed);
      } catch {}
    }
    return cloneArrayValue(defaultVal);
  }
  if (val === null || val === undefined || (val === '' && !def.allowEmpty)) return defaultVal;
  if (typeof defaultVal === 'number') return !isNaN(val) ? Number(val) : defaultVal;
  if (typeof defaultVal === 'boolean') return val === true || val === 'true';
  return val;
}

export class Setting {
  constructor(def) {
    let stored = null;
    try { stored = globalThis.localStorage?.getItem(def.key) ?? null; } catch {}

    this.key = def.key;
    this.onChange = def.onChange;
    this.value = stored !== null ? coerceSettingValue(stored, def) : (Array.isArray(def.defaultValue) ? cloneArrayValue(def.defaultValue) : def.defaultValue);

    Object.defineProperty(settings, this.key, {
      get: () => this.value,
      set: (value) => {
        this.value = coerceSettingValue(value, def);
        try {
          const serialized = Array.isArray(this.value) ? JSON.stringify(this.value) : this.value;
          globalThis.localStorage?.setItem(def.key, serialized);
        } catch {}
        this.onChange?.(this.value);
      },
      configurable: true
    });
  }

  static toggleActionBar() { settings.actionBar = settings.actionBar === false; }

  static cycleTheme() {
    const current = settings.theme || THEMES[0];
    const idx = THEMES.indexOf(current);
    const next = THEMES[(idx + 1) % THEMES.length];
    settings.theme = next;
    return next;
  }

  static init() {
    for (const def of Setting.list) {
      if (def.key) new Setting(def);
    }
    Setting.setTheme();
  }

  static setTheme(themeName) {
    const activeTheme = themeName || settings.theme || 'nord';
    const doc = globalThis.document;
    if (doc) {
      doc.documentElement?.setAttribute('data-theme', activeTheme);
      doc.body?.setAttribute('data-theme', activeTheme);
      const computedBg = typeof globalThis.getComputedStyle === 'function' && doc.documentElement
        ? globalThis.getComputedStyle(doc.documentElement).getPropertyValue('--bg1').trim()
        : '';
      const themeColor = computedBg || THEME_BG1[activeTheme] || THEME_BG1.nord;
      let meta = doc.querySelector?.('meta[name="theme-color"]');
      if (!meta && doc.head && typeof doc.createElement === 'function') {
        meta = doc.createElement('meta');
        meta.setAttribute('name', 'theme-color');
        doc.head.appendChild(meta);
      }
      meta?.setAttribute('content', themeColor);
    }
  }

  static runAll() {
    for (const def of Setting.list) {
      if (def.key && typeof def.onChange === 'function') def.onChange(settings[def.key]);
    }
  }

  static resetDefault() {
    for (const def of Setting.list) {
      if (def.key && !def.preserveOnReset) {
        settings[def.key] = Array.isArray(def.defaultValue) ? cloneArrayValue(def.defaultValue) : def.defaultValue;
      }
    }
  }
}

const refreshFileInfo = () => dom.fileInfoPane?.refresh?.();
const refreshSheetAndFileInfo = () => { getSheet()?.refresh(); refreshFileInfo(); };
const refreshMacroPane = () => dom.macroPane?.refreshFromSettings();

Setting.list = [
  { title: 'Appearance & Workspace' },
  { key: 'theme', defaultValue: 'nord', name: 'Theme', list: [...THEMES], onChange: Setting.setTheme },
  { key: 'font', defaultValue: 13, name: 'Font Size', min: 7, max: 24, onChange: (fontSize) => {
    globalThis.document?.body?.style?.setProperty('--app-font-size', `${fontSize}px`);
    getSheet()?.updateViewportLayout?.(true);
  } },
  { key: 'gridMode', defaultValue: 'auto', name: 'Grid Sizing', list: ['auto', 'manual'], onChange: () => {
    getSheet()?.updateViewportLayout?.(true);
  } },
  { key: 'rows', defaultValue: 25, name: 'Rows', min: 6, max: 80, visibleWhen: () => settings.gridMode === 'manual', onChange: () => {
    getSheet()?.updateViewportLayout?.(true);
  } },
  { key: 'cols', defaultValue: 7, name: 'Cols', min: 3, max: 30, visibleWhen: () => settings.gridMode === 'manual', onChange: () => {
    getSheet()?.updateViewportLayout?.(true);
  } },
  { key: 'colSizing', defaultValue: 'equal', name: 'Column Widths', list: ['equal', 'smart'], onChange: () => {
    const s = getSheet();
    if (s) {
      s.expandedCol = null;
      s.updateViewportLayout?.(true);
    }
  } },
  { key: 'actionBar', defaultValue: true, name: 'Action Bar', onChange: (isVisible) => {
    if (dom.header) dom.header.hidden = !isVisible;
  } },
  { key: 'shortcutHints', defaultValue: true, name: 'Keyboard Shortcut Hints', onChange: (isVisible) => {
    globalThis.document?.body?.classList?.toggle('hide-shortcut-hints', !isVisible);
  } },
  { key: 'highlightNonCompliant', defaultValue: true, name: 'Warning color on delimiter, quote, escape, and line return values', onChange: () => getSheet()?.reload?.() },

  { title: 'CSV File Defaults' },
  { subhead: 'Read & Write' },
  { key: 'encoding', defaultValue: 'utf-8', name: 'Default encoding', list: [...ENCODING_OPTIONS], onChange: refreshFileInfo },
  { key: 'delimiter', defaultValue: ',', name: 'Default delimiter', list: [...DELIMITER_OPTIONS], onChange: () => {
    if (!activeCsvHandle?._parsedDelimiter) dom.macroPane?.syncWithSheet?.();
    refreshSheetAndFileInfo();
  } },
  { key: 'customDelimiter', defaultValue: ',', name: 'Custom delimiter (char or \\xHH)', type: 'text', maxLength: 4, placeholder: 'e.g. ; or \\x1F', visibleWhen: () => settings.delimiter === 'CUSTOM', onChange: () => {
    if (!activeCsvHandle?._parsedDelimiter) dom.macroPane?.syncWithSheet?.();
    refreshSheetAndFileInfo();
  } },
  { key: 'quoteChar', defaultValue: '"', name: 'Default quote character', list: [...QUOTE_CHAR_OPTIONS], coerce: (val) => (val === null || val === undefined ? '"' : normalizeQuoteChar(val)), onChange: refreshSheetAndFileInfo },
  { key: 'escapeMode', defaultValue: 'rfc', name: 'Escape character standard', list: [...ESCAPE_MODE_OPTIONS], onChange: refreshSheetAndFileInfo },
  { key: 'nullToken', defaultValue: '', name: 'Null value token', list: [...NULL_TOKEN_OPTIONS], allowEmpty: true, onChange: refreshFileInfo },
  { key: 'preserveQuotedEmpty', defaultValue: 'off', name: 'Preserve quoted empty strings ("")', list: [...PRESERVE_QUOTED_EMPTY_OPTIONS], coerce: (val) => normalizePreserveQuotedEmptyMode(val), onChange: () => {
    dom.macroPane?.syncWithSheet?.();
    refreshSheetAndFileInfo();
  } },
  { key: 'commentChar', defaultValue: '', name: 'Comment line prefix', list: [...COMMENT_CHAR_OPTIONS], allowEmpty: true, onChange: refreshFileInfo },
  { subhead: 'Save Only' },
  { key: 'lineTerminator', defaultValue: 'CRLF', name: 'Default line ending (EOL)', list: [...EOL_OPTIONS], onChange: refreshFileInfo },
  { key: 'trailingNewline', defaultValue: false, name: 'Write final newline at end of file (EOF)', onChange: refreshFileInfo },
  { key: 'hasBom', defaultValue: false, name: 'Default Byte Order Mark (BOM)', onChange: refreshFileInfo },
  { key: 'allowNewlinesOnSave', defaultValue: true, name: 'Authorize line returns in values on save', onChange: refreshFileInfo },
  { key: 'fixedWidthSize', defaultValue: 0, name: 'Default minimum column size', min: 0, max: 100, onChange: refreshFileInfo },
  { key: 'forceDefaultSave', defaultValue: false, name: 'Always force CSV File Defaults on Save (Ctrl+S)', onChange: refreshSheetAndFileInfo },

  { title: 'File Open' },
  { key: 'readOnlyOnOpen', defaultValue: false, name: 'Open files in read-only mode' },
  { key: 'trim', defaultValue: false, name: 'Remove empty rows and columns on open' },
  { key: 'trimUnquoted', defaultValue: false, name: 'Trim unquoted whitespace on parse' },
  { key: 'parseSepDirective', defaultValue: false, name: 'Parse Excel sep= delimiter directive (line 1)', onChange: refreshFileInfo },
  { key: 'skipMetadataHeaders', defaultValue: false, name: 'Remove metadata header rows on open', onChange: refreshFileInfo },

  { title: 'Large Files' },
  { key: 'editMaxFileSize', defaultValue: 10, name: 'Max editable file size (MB)', min: 1, max: Infinity, stepMode: 'pow2' },
  { key: 'previewChunks', defaultValue: 8, name: 'Number of preview chunks', min: 8, stepMode: 'pow2' },
  { key: 'previewRows', defaultValue: 8, name: 'Rows per preview chunk', min: 8, stepMode: 'pow2' },

  { title: 'Sort' },
  { key: 'sortNumbers', defaultValue: 'after', name: 'Numbers sorted', list: [...NUMBER_SORT_OPTIONS] },

  { title: 'Clipboard' },
  { key: 'copyPasteHtml', defaultValue: false, name: 'Context-aware HTML copy & paste' },
  { key: 'copyIncludeHeaders', defaultValue: false, name: 'Always include header row of selected cells' },

  { title: 'Macros & Validation' },
  { key: 'booleanFormat', defaultValue: 'true/false', name: 'Boolean target format', list: [...BOOLEAN_FORMATS], onChange: refreshMacroPane },
  { key: 'commaReplacement', defaultValue: '-', name: 'Text comma replacement character', list: [...COMMA_REPLACEMENTS], onChange: refreshMacroPane },
  { key: 'macros', defaultValue: DEFAULT_MACROS, hidden: true, preserveOnReset: true, onChange: refreshMacroPane },
  { key: 'hideCompatNotice', defaultValue: false, hidden: true },
  { key: 'skipLargeEditPrompt', defaultValue: false, hidden: true },
];

Setting.map = new Map(Setting.list.filter(def => def.key).map(def => [def.key, def]));
Setting.getDef = (key) => Setting.map.get(key);

export { settings };
