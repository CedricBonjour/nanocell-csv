/**
 * @file app/js/state.js
 * Unified application runtime context, persistent settings store (Setting / settings),
 * declarative environment detection, and PWA install state manager.
 */

import {
  THEMES,
  ENCODING_OPTIONS,
  DELIMITER_OPTIONS,
  EOL_OPTIONS,
  COMMA_REPLACEMENTS,
  BOOLEAN_FORMATS,
  DEFAULT_MACROS,
  VALIDATION_RULE_DEFS,
  formatRuleLabel,
} from '../core/catalog.js';

let activeSheet = null;
let activeCsvHandle = null;

export function getSheet() { return activeSheet; }
export function setSheet(sheet) { activeSheet = sheet; }
export function getCsvHandle() { return activeCsvHandle; }
export function setCsvHandle(handle) { activeCsvHandle = handle; }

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
 * @property {string} lineTerminator
 * @property {boolean} hasBom
 * @property {number} fixedWidthSize
 * @property {boolean} strictSave
 * @property {boolean} forceDefaultSave
 * @property {boolean} readOnlyOnOpen
 * @property {boolean} trim
 * @property {boolean} trimUnquoted
 * @property {boolean} preserveQuotedEmpty
 * @property {number} editMaxFileSize
 * @property {number} previewChunks
 * @property {number} previewRows
 * @property {boolean} sortNumbersFirst
 * @property {boolean} copyPasteHtml
 * @property {boolean} copyIncludeHeaders
 * @property {string} commaReplacement
 * @property {string} booleanFormat
 * @property {string[]} pinnedValidations
 * @property {Array<{ id: string, title: string, description: string, steps: string[] }>} macros
 * @property {boolean} hideCompatNotice
 */

/** @type {AppSettings} */
const settings = {};
globalThis.settings = settings;

function cloneArrayValue(arr) {
  return arr.map(item =>
    item && typeof item === 'object'
      ? { ...item, ...(Array.isArray(item.steps) ? { steps: [...item.steps] } : {}) }
      : item
  );
}

function coerceSettingValue(val, defaultVal) {
  if (Array.isArray(defaultVal)) {
    const isObjectArray = defaultVal.length > 0 && typeof defaultVal[0] === 'object' && defaultVal[0] !== null;
    if (Array.isArray(val)) {
      return isObjectArray ? cloneArrayValue(val) : val.map(String);
    }
    if (typeof val === 'string' && val.trim()) {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) {
          return isObjectArray ? cloneArrayValue(parsed) : parsed.map(String);
        }
      } catch {}
      if (!isObjectArray) return val.split(',').map(s => s.trim()).filter(Boolean);
    }
    return cloneArrayValue(defaultVal);
  }
  if (val === null || val === undefined || val === '') return defaultVal;
  if (typeof defaultVal === 'number') return !isNaN(val) ? Number(val) : defaultVal;
  if (typeof defaultVal === 'boolean') return val === true || val === 'true';
  return val;
}

const THEME_BG1_FALLBACKS = {
  nord: '#242933',
  light: '#e7e7e7',
  slate: '#f1f5f9',
  dark: '#111111',
  solarized: '#eee8d5',
  night: '#0d0d0d',
  dracula: '#21222c',
};

export class Setting {
  constructor(def) {
    let stored = null;
    try { stored = globalThis.localStorage?.getItem(def.key) ?? null; } catch {}

    this.key = def.key;
    this.onChange = def.onChange;
    this.value = stored !== null ? coerceSettingValue(stored, def.defaultValue) : (Array.isArray(def.defaultValue) ? cloneArrayValue(def.defaultValue) : def.defaultValue);

    Object.defineProperty(settings, this.key, {
      get: () => this.value,
      set: (value) => {
        this.value = coerceSettingValue(value, def.defaultValue);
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
      if (!def.title) new Setting(def);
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
      const themeColor = computedBg || THEME_BG1_FALLBACKS[activeTheme] || THEME_BG1_FALLBACKS.nord;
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
      if (def.key) {
        settings[def.key] = Array.isArray(def.defaultValue) ? cloneArrayValue(def.defaultValue) : def.defaultValue;
      }
    }
  }
}

Setting.list = [
  { title: 'Appearance' },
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
    dom.header?.classList.toggle('hidden', !isVisible);
  } },
  { key: 'shortcutHints', defaultValue: true, name: 'Keyboard Shortcut Hints', onChange: (isVisible) => {
    globalThis.document?.body?.classList?.toggle('hide-shortcut-hints', !isVisible);
  } },
  { key: 'highlightNonCompliant', defaultValue: true, name: 'Warning color on line return, delimiter and double quote values', onChange: () => getSheet()?.reload?.() },

  { title: 'Save (defaults)' },
  { key: 'encoding', defaultValue: 'utf-8', name: 'Encoding', list: [...ENCODING_OPTIONS], onChange: () => dom.fileInfoPane?.refresh?.() },
  { key: 'delimiter', defaultValue: ',', name: 'Delimiter', list: [...DELIMITER_OPTIONS], onChange: () => { getSheet()?.refresh(); dom.fileInfoPane?.refresh?.(); } },
  { key: 'lineTerminator', defaultValue: 'CRLF', name: 'Line ending (EOL)', list: [...EOL_OPTIONS], onChange: () => dom.fileInfoPane?.refresh?.() },
  { key: 'hasBom', defaultValue: false, name: 'Byte Order Mark (BOM)', onChange: () => dom.fileInfoPane?.refresh?.() },
  { key: 'fixedWidthSize', defaultValue: 0, name: 'Minimum column size', min: 0, max: 100, onChange: () => dom.fileInfoPane?.refresh?.() },
  { key: 'strictSave', defaultValue: false, name: 'Save-Strict (error on delimiter or double quotes)', onChange: () => dom.fileInfoPane?.refresh?.() },
  { key: 'forceDefaultSave', defaultValue: false, name: 'Always force save with defaults', onChange: () => { getSheet()?.refresh(); dom.fileInfoPane?.refresh?.(); } },

  { title: 'Csv Open' },
  { key: 'readOnlyOnOpen', defaultValue: false, name: 'Open in read-only mode' },
  { key: 'trim', defaultValue: false, name: 'Remove empty rows and columns' },
  { key: 'trimUnquoted', defaultValue: true, name: 'Trim unquoted whitespace' },
  { key: 'preserveQuotedEmpty', defaultValue: false, name: 'Preserve quoted empty strings ("")', onChange: () => {
    dom.validationPane?.syncWithSheet?.();
    getSheet()?.refresh();
  } },

  { title: 'Csv View Only' },
  { key: 'editMaxFileSize', defaultValue: 10, name: 'Max editable file size (Mo)', min: 1, max: Infinity, stepMode: 'pow2' },
  { key: 'previewChunks', defaultValue: 8, name: 'Number of chunks loaded', min: 8, stepMode: 'pow2' },
  { key: 'previewRows', defaultValue: 8, name: 'Number of rows per chunk loaded', min: 8, stepMode: 'pow2' },

  { title: 'Sort' },
  { key: 'sortNumbersFirst', defaultValue: false, name: 'Numbers are sorted before text' },

  { title: 'Copy / Paste' },
  { key: 'copyPasteHtml', defaultValue: false, name: 'Context-aware HTML copy & paste' },
  { key: 'copyIncludeHeaders', defaultValue: false, name: 'Always include header/title row of selected cells' },

  { title: 'Data Validation' },
  { key: 'booleanFormat', defaultValue: 'true/false', name: 'Boolean target format', list: [...BOOLEAN_FORMATS], onChange: () => {
    globalThis.document?.querySelectorAll('ui-tags').forEach(el => el.render());
    refreshValidationPanes();
  } },
  { key: 'commaReplacement', defaultValue: '-', name: 'Text comma replacement character', list: [...COMMA_REPLACEMENTS], onChange: () => {
    globalThis.document?.querySelectorAll('ui-tags').forEach(el => el.render());
    refreshValidationPanes();
  } },
  { key: 'pinnedValidations', defaultValue: [], name: 'Pinned validation rules', tags: VALIDATION_RULE_DEFS.map(r => ({ value: r.id, get label() { return formatRuleLabel(r, { booleanFormat: settings.booleanFormat, commaReplacement: settings.commaReplacement }); } })), onChange: () => refreshValidationPanes() },
  { key: 'macros', defaultValue: DEFAULT_MACROS, hidden: true, onChange: () => dom.macroPane?.refreshFromSettings() },
  { key: 'hideCompatNotice', defaultValue: false, hidden: true },
];

function refreshValidationPanes() {
  dom.validationPane?.refreshRules();
  dom.macroPane?.refreshFromSettings();
}

Setting.map = new Map(Setting.list.filter(def => def.key).map(def => [def.key, def]));
Setting.getDef = (key) => Setting.map.get(key);

export { settings };

export * from './platform.js';
