/**
 * @file app/js/state.js
 * Unified application runtime context, persistent settings store (Setting / settings),
 * declarative environment detection, and PWA install state manager.
 */

import { VALIDATION_RULES, COMMA_REPLACEMENTS, BOOLEAN_FORMATS, DEFAULT_MACROS, setCommaReplacement, setBooleanFormat, setPreserveQuotedEmpty } from '../core/DataValidator.js';
import { ENCODING_OPTIONS, DELIMITER_OPTIONS, EOL_OPTIONS } from '../core/Csv.js';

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

  static init() {
    for (const def of Setting.list) {
      if (!def.title) new Setting(def);
    }
    setCommaReplacement(settings.commaReplacement);
    setBooleanFormat(settings.booleanFormat);
    setPreserveQuotedEmpty(settings.preserveQuotedEmpty);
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
  { key: 'theme', defaultValue: 'nord', name: 'Theme', list: ['nord', 'light', 'slate', 'dark', 'solarized', 'night', 'dracula'], onChange: Setting.setTheme },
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
  { key: 'preserveQuotedEmpty', defaultValue: false, name: 'Preserve quoted empty strings ("")', onChange: (val) => {
    setPreserveQuotedEmpty(val);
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
  { key: 'booleanFormat', defaultValue: 'true/false', name: 'Boolean target format', list: [...BOOLEAN_FORMATS], onChange: (val) => {
    setBooleanFormat(val);
    globalThis.document?.querySelectorAll('ui-tags').forEach(el => el.render());
    refreshValidationPanes();
  } },
  { key: 'commaReplacement', defaultValue: '-', name: 'Text comma replacement character', list: [...COMMA_REPLACEMENTS], onChange: (val) => {
    setCommaReplacement(val);
    globalThis.document?.querySelectorAll('ui-tags').forEach(el => el.render());
    refreshValidationPanes();
  } },
  { key: 'pinnedValidations', defaultValue: [], name: 'Pinned validation rules', tags: VALIDATION_RULES.map(r => ({ value: r.id, get label() { return r.label; } })), onChange: () => refreshValidationPanes() },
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

// --- Declarative Environment Detection & PWA State Manager ---

export const PWA_INSTALLED_KEY = 'nanocell_pwa_installed';

const OS_MATCHERS = [
  ['ios', () => 'iOS', (ua, p, tp) => /iPhone|iPad|iPod/i.test(ua) || /iPhone|iPad|iPod/i.test(p) || ((/Mac/i.test(p) || /Macintosh/i.test(ua)) && tp > 1)],
  ['android', () => 'Android', (ua, p) => /Android/i.test(ua) || /Android/i.test(p)],
  ['chromeos', () => 'ChromeOS', (ua, p) => /CrOS/i.test(ua) || /Chrome OS|CrOS/i.test(p)],
  ['windows', (ua) => /Windows NT 10\.0/i.test(ua) ? 'Windows 10/11' : 'Windows', (ua, p) => /Win/i.test(p) || /Windows/i.test(ua)],
  ['macos', () => 'macOS', (ua, p) => /Mac/i.test(p) || /Macintosh|Mac OS X/i.test(ua)],
  ['linux', () => 'Linux', (ua, p) => /Linux/i.test(p) || /Linux/i.test(ua)],
];

const BROWSER_MATCHERS = [
  [/(?:Firefox|FxiOS)\/([0-9.]+)/i, 'firefox', 'Firefox', () => false],
  [/Edg(?:e|A|iOS)?\/([0-9.]+)/i, 'edge', 'Microsoft Edge', (ua, os) => !/EdgiOS/i.test(ua) && os !== 'ios'],
  [/(?:OPR|Opera)\/([0-9.]+)/i, 'opera', 'Opera', (_ua, os) => os !== 'ios'],
  [/CriOS\/([0-9.]+)/i, 'chrome', 'Chrome', () => false],
];

const BRAND_MAP = [
  [/Edge/i, 'edge', 'Microsoft Edge'],
  [/Opera/i, 'opera', 'Opera'],
  [/Brave/i, 'chrome', 'Brave'],
  [/Vivaldi/i, 'chrome', 'Vivaldi'],
];

export function detectEnvironment(overrides = {}) {
  const win = overrides.window !== undefined ? overrides.window : (globalThis.window ?? null);
  const nav = overrides.navigator !== undefined ? overrides.navigator : (globalThis.navigator ?? null);
  const ua = typeof overrides.userAgent === 'string' ? overrides.userAgent : (nav?.userAgent || '');
  const uaData = overrides.userAgentData !== undefined ? overrides.userAgentData : nav?.userAgentData;
  const rawPlatform = typeof overrides.platform === 'string' ? overrides.platform : (uaData?.platform || nav?.platform || '');
  const touchPoints = typeof overrides.maxTouchPoints === 'number' ? overrides.maxTouchPoints : (nav?.maxTouchPoints || 0);

  const osEntry = OS_MATCHERS.find(([, , match]) => match(ua, rawPlatform, touchPoints));
  const os = osEntry ? osEntry[0] : 'unknown';
  const osLabel = osEntry ? osEntry[1](ua) : rawPlatform;

  const isMobile = os === 'ios' || os === 'android' || Boolean(uaData?.mobile) || /BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
  const isDesktop = !isMobile;
  const isMac = os === 'macos' || os === 'ios';

  let browser = 'unknown', browserName = 'Unknown Browser', browserVersion = '', isChromium = false;
  let hasSafariVersion = false;
  const chromeMatch = ua.match(/(?:Chrome|Chromium)\/([0-9.]+)/i);

  for (const [regex, id, name, chromiumFn] of BROWSER_MATCHERS) {
    const m = ua.match(regex);
    if (m) {
      browser = id; browserName = name; browserVersion = m[1]; isChromium = chromiumFn(ua, os);
      break;
    }
  }

  if (browser === 'unknown' && Array.isArray(uaData?.brands)) {
    const valid = uaData.brands.filter(b => b?.brand && !/Not.*Brand/i.test(b.brand));
    if (valid.length > 0) {
      const pref = valid.find(b => /Edge|Opera|Brave|Vivaldi|Chrome/i.test(b.brand)) || valid[0];
      const brandEntry = BRAND_MAP.find(([rx]) => rx.test(pref.brand));
      browser = brandEntry ? brandEntry[1] : 'chrome';
      browserName = brandEntry ? brandEntry[2] : (pref.brand === 'Google Chrome' ? 'Chrome' : pref.brand);
      browserVersion = pref.version || (chromeMatch ? chromeMatch[1] : '');
      isChromium = os !== 'ios';
    }
  }

  if (browser === 'unknown') {
    if (chromeMatch) {
      browser = 'chrome';
      browserName = /Chromium\//i.test(ua) && !/Chrome\//i.test(ua) ? 'Chromium' : 'Chrome';
      browserVersion = chromeMatch[1];
      isChromium = os !== 'ios';
    } else if (/Safari\/([0-9.]+)/i.test(ua) && !/Chrome|CriOS|FxiOS|Edg|OPR|Android/i.test(ua)) {
      const safariVerMatch = ua.match(/Version\/([0-9.]+)/i);
      const verMatch = safariVerMatch || ua.match(/Safari\/([0-9.]+)/i);
      hasSafariVersion = Boolean(safariVerMatch);
      browser = 'safari'; browserName = 'Safari'; browserVersion = verMatch ? verMatch[1] : '';
    }
  }

  const browserInfo = browser !== 'unknown'
    ? `${browserName}${browserVersion ? ` ${browserVersion}` : ''}${osLabel ? ` (${osLabel})` : ''}`.trim()
    : (ua || 'Unknown');

  const supportsFileSystemAccess = Boolean(win && typeof win.showOpenFilePicker === 'function' && typeof win.showSaveFilePicker === 'function');
  const supportsWebInstall = overrides.navigator !== undefined
    ? Boolean(nav && typeof nav.install === 'function')
    : (typeof navigator !== 'undefined' && typeof navigator.install === 'function');
  const supportsWebShare = Boolean(nav && typeof nav.share === 'function');
  const browserMajor = parseInt(browserVersion, 10) || 0;
  const isFirefoxWindowsPwa = Boolean(isDesktop && os === 'windows' && browser === 'firefox' && browserMajor >= 143);
  const isSafariMacPwa = Boolean(isDesktop && os === 'macos' && browser === 'safari' && hasSafariVersion && browserMajor >= 17);
  const isMobilePwa = Boolean(
    isMobile && (
      (os === 'android' && (isChromium || browser === 'firefox')) ||
      (os === 'ios' && (browser === 'safari' || browser === 'chrome' || browser === 'edge' || browser === 'firefox'))
    )
  );
  const supportsPwaInstall = Boolean(
    (isDesktop && (isChromium || isFirefoxWindowsPwa || isSafariMacPwa)) ||
    isMobilePwa ||
    supportsWebInstall
  );

  return {
    os, osLabel, browser, browserName, browserVersion, browserInfo,
    userAgent: ua, isMobile, isDesktop, isMac, isChromium,
    supportsFileSystemAccess, supportsWebInstall, supportsPwaInstall, supportsWebShare
  };
}

export const env = detectEnvironment();

export function getManualInstallHint(customEnv = env) {
  if (customEnv?.isMobile) {
    if (customEnv?.os === 'ios') {
      return 'To install NanoCell on iOS, tap the Share button in your browser and choose "Add to Home Screen".';
    }
    return 'To install NanoCell on Android, tap the browser menu (⋮) and choose "Add to Home screen" or "Install app".';
  }
  if (customEnv?.browser === 'firefox') {
    return 'To install NanoCell in Firefox, click the "Add tab to taskbar" icon in the address bar.';
  }
  if (customEnv?.browser === 'safari') {
    return 'To install NanoCell in Safari, choose File -> Add to Dock from the menu bar (or Share -> Add to Dock).';
  }
  return 'To install NanoCell, click the Install icon in your browser address bar (or Browser Menu -> Save and share -> Install page as app).';
}

const SHORTCUT_KEY_LABELS = {
  mac: {
    BACKSPACE: '⌫',
    DELETE: '⌦',
    ENTER: '↵',
    ARROWUP: '↑',
    ARROWDOWN: '↓',
    ARROWLEFT: '←',
    ARROWRIGHT: '→',
  },
  other: {
    BACKSPACE: 'Backspace',
    DELETE: 'Delete',
    ENTER: 'Enter',
    ARROWUP: 'Up',
    ARROWDOWN: 'Down',
    ARROWLEFT: 'Left',
    ARROWRIGHT: 'Right',
  },
};

export function formatShortcut(command, isMac = env.isMac) {
  if (!command?.key) return '';
  const rawKey = String(command.key).toUpperCase();
  const keyLabel = (isMac ? SHORTCUT_KEY_LABELS.mac : SHORTCUT_KEY_LABELS.other)[rawKey] ?? command.key;
  const [mod, shift, alt] = isMac ? ['⌘', '⇧', '⌥'] : ['Ctrl+', 'Shift+', 'Alt+'];
  return `${command.ctrl ? mod : ''}${command.alt ? alt : ''}${command.shift ? shift : ''}${keyLabel}`;
}

export function getNewIssueUrl(appVersion, customEnv = env) {
  const version = appVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'v1.0.1-dev');
  const body = `### Environment\n- **App Version:** \`${version}\`\n- **Browser / OS:** ${customEnv.browserInfo}\n- **User Agent:** \`${customEnv.userAgent}\`\n\n---\n\n### Description\n<!-- Please describe the issue or unexpected behavior below -->\n`;
  return `https://github.com/CedricBonjour/nanocell-csv/issues/new?body=${encodeURIComponent(body)}`;
}

export function createPwaManager(options = {}) {
  const win = options.window !== undefined ? options.window : (globalThis.window ?? null);
  const nav = options.navigator !== undefined ? options.navigator : (globalThis.navigator ?? null);
  let storage = options.storage;
  if (storage === undefined) {
    try { storage = win?.localStorage || null; } catch { storage = null; }
  }
  const currentEnv = options.env || detectEnvironment({ window: win, navigator: nav });

  const readInstalled = () => { try { return storage?.getItem(PWA_INSTALLED_KEY) === 'true'; } catch { return false; } };
  const writeInstalled = (val) => {
    try {
      if (storage) val ? storage.setItem(PWA_INSTALLED_KEY, 'true') : storage.removeItem(PWA_INSTALLED_KEY);
    } catch {}
  };
  const checkStandalone = () => {
    try { return Boolean(win?.matchMedia?.('(display-mode: standalone)').matches || nav?.standalone === true); }
    catch { return false; }
  };

  let isStandalone = checkStandalone();
  let storageInstalled = readInstalled();
  let deferredPrompt = null;
  let webInstallAvailable = options.navigator !== undefined
    ? Boolean(nav && typeof nav.install === 'function')
    : (typeof navigator !== 'undefined' && typeof navigator.install === 'function');
  let authoritativeState = isStandalone ? 'installed' : 'unknown';

  if (isStandalone && !storageInstalled) {
    storageInstalled = true;
    writeInstalled(true);
  }

  const subscribers = new Set();

  function getState() {
    const isInstalled = isStandalone || authoritativeState === 'installed' || (authoritativeState === 'unknown' && storageInstalled);
    const hasPromptOrWebInstall = deferredPrompt !== null || webInstallAvailable;
    const status = isStandalone ? 'standalone'
      : isInstalled ? 'installed'
      : (!currentEnv.supportsPwaInstall && !hasPromptOrWebInstall) ? (currentEnv.isMobile ? 'unsupported-mobile' : 'unsupported-browser')
      : hasPromptOrWebInstall ? 'installable-prompt' : 'installable-manual';
    const canInstall = status === 'installable-prompt' || status === 'installable-manual';
    return { status, isStandalone, isInstalled, canInstall, hasPrompt: status === 'installable-prompt', env: currentEnv };
  }

  let prev = getState();
  function notify() {
    const next = getState();
    if (next.status === prev.status && next.isStandalone === prev.isStandalone && next.isInstalled === prev.isInstalled && next.canInstall === prev.canInstall && next.hasPrompt === prev.hasPrompt) return;
    prev = next;
    for (const fn of subscribers) {
      try { fn(next); } catch (err) { console.error('PWA subscriber error:', err); }
    }
  }

  function setInstallState(installed, prompt = null) {
    deferredPrompt = prompt;
    authoritativeState = installed ? 'installed' : 'not-installed';
    storageInstalled = installed;
    writeInstalled(installed);
    notify();
  }

  const onBeforeInstallPrompt = (event) => {
    event?.preventDefault?.();
    setInstallState(false, event);
  };
  const onAppInstalled = () => setInstallState(true, null);
  const onStorage = (event) => {
    if (event?.key != null && event.key !== PWA_INSTALLED_KEY) return;
    const nextVal = event?.key === PWA_INSTALLED_KEY ? event.newValue === 'true' : readInstalled();
    storageInstalled = nextVal;
    if (nextVal) { authoritativeState = 'installed'; deferredPrompt = null; }
    else if (!isStandalone && deferredPrompt === null) authoritativeState = 'not-installed';
    notify();
  };
  const onDisplayModeChange = (event) => {
    isStandalone = Boolean(event?.matches || checkStandalone());
    if (isStandalone) setInstallState(true, deferredPrompt);
    else notify();
  };

  let mql = null;
  if (typeof win?.addEventListener === 'function') {
    win.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    win.addEventListener('appinstalled', onAppInstalled);
    win.addEventListener('storage', onStorage);
    try {
      mql = win.matchMedia?.('(display-mode: standalone)');
      mql?.addEventListener?.('change', onDisplayModeChange);
    } catch {}
  }

  async function checkRelatedApps() {
    if (isStandalone || typeof nav?.getInstalledRelatedApps !== 'function') return getState();
    try {
      const apps = await nav.getInstalledRelatedApps();
      if (Array.isArray(apps) && apps.length > 0 && authoritativeState !== 'not-installed') {
        setInstallState(true, deferredPrompt);
      }
    } catch {}
    return getState();
  }

  checkRelatedApps();

  function subscribe(listener, opts = { immediate: true }) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    if (opts?.immediate !== false) listener(getState());
    return () => subscribers.delete(listener);
  }

  async function promptInstall() {
    const current = getState();
    if (current.isStandalone || current.isInstalled) return 'already-installed';
    if (!current.canInstall) return 'unsupported';

    if (webInstallAvailable) {
      try {
        await (options.navigator !== undefined ? nav.install() : navigator.install());
        setInstallState(true, null);
        return 'accepted';
      } catch (err) {
        if (err?.name === 'AbortError') {
          notify();
          return 'dismissed';
        }
        webInstallAvailable = false;
        notify();
      }
    }

    if (!deferredPrompt) return 'manual';

    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    notify();

    try {
      const res = typeof promptEvent.prompt === 'function' ? await promptEvent.prompt() : null;
      const outcome = typeof res?.outcome === 'string' ? res.outcome : (await promptEvent.userChoice)?.outcome;
      if (outcome === 'accepted') {
        setInstallState(true, null);
        return 'accepted';
      }
    } catch {}

    notify();
    return 'dismissed';
  }

  function destroy() {
    subscribers.clear();
    if (typeof win?.removeEventListener === 'function') {
      win.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      win.removeEventListener('appinstalled', onAppInstalled);
      win.removeEventListener('storage', onStorage);
    }
    mql?.removeEventListener?.('change', onDisplayModeChange);
  }

  return { getState, subscribe, promptInstall, checkRelatedApps, destroy };
}

export const pwa = createPwaManager({ env });

export async function cleanupLegacyServiceWorkers(win = globalThis.window, nav = globalThis.navigator) {
  try {
    if (typeof nav?.serviceWorker?.getRegistrations === 'function') {
      const regs = await nav.serviceWorker.getRegistrations();
      for (const reg of regs) {
        const url = reg?.active?.scriptURL || reg?.waiting?.scriptURL || reg?.installing?.scriptURL || '';
        if (url.includes('sw_pwa_admin.js')) {
          await reg.unregister();
        }
      }
    }
  } catch {}
  try {
    const cacheStorage = win?.caches ?? globalThis.caches;
    if (typeof cacheStorage?.keys === 'function') {
      const keys = await cacheStorage.keys();
      await Promise.all(keys.filter(k => String(k).startsWith('Beta_')).map(k => cacheStorage.delete(k)));
    }
  } catch {}
}
