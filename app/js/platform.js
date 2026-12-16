/**
 * @file app/js/platform.js
 * Zero-dependency browser/OS environment detection, keyboard shortcut formatting,
 * issue-link generation, and PWA install state manager.
 */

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

export const GITHUB_REPO_URL = 'https://github.com/CedricBonjour/nanocell-csv';

export function getNewIssueUrl(appVersion, customEnv = env) {
  const version = appVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'v1.0.1-dev');
  const body = `### Environment\n- **App Version:** \`${version}\`\n- **Browser / OS:** ${customEnv.browserInfo}\n- **User Agent:** \`${customEnv.userAgent}\`\n\n---\n\n### Description\n<!-- Please describe the issue or unexpected behavior below -->\n`;
  return `${GITHUB_REPO_URL}/issues/new?body=${encodeURIComponent(body)}`;
}

export const APP_URL = 'https://www.nanocell-csv.com/';

export function getAppShare() {
  const data = {
    title: 'NanoCell CSV',
    text: 'Edit large CSV files offline with NanoCell.',
    url: APP_URL,
  };
  const url = encodeURIComponent(data.url);
  const text = encodeURIComponent(data.text);
  const message = `${text}%20${url}`;
  const targets = [
    { label: 'LinkedIn', icon: 'logo_linkedin', href: `https://www.linkedin.com/feed/?shareActive=true&text=${message}` },
    { label: 'X', icon: 'logo_x', href: `https://twitter.com/intent/tweet?text=${text}&url=${url}` },
    { label: 'Reddit', icon: 'logo_reddit', href: `https://www.reddit.com/submit?url=${url}&title=${text}` },
    { label: 'WhatsApp', icon: 'logo_whatsapp', href: `https://wa.me/?text=${message}` },
    { label: 'Mastodon', icon: 'logo_mastodon', href: `https://share.joinmastodon.org/#text=${message}` },
    { label: 'Bluesky', icon: 'logo_bluesky', href: `https://bsky.app/intent/compose?text=${message}` },
    { label: 'Facebook', icon: 'logo_facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${url}` },
    { label: 'Email', icon: 'email', href: `mailto:?subject=${encodeURIComponent(data.title)}&body=${message}` },
    { label: 'Instagram', icon: 'logo_instagram', href: 'https://www.instagram.com/direct/inbox/', copyFirst: true },
    { label: 'TikTok', icon: 'logo_tiktok', href: 'https://www.tiktok.com/messages', copyFirst: true },
  ];
  return { data, targets };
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
