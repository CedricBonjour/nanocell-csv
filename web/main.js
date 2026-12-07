/**
 * @file web/main.js
 * Landing page runtime entrypoint: PWA install controls, deferred hero preview
 * hydration, lazy interactive widgets, FAQ accordion, clipboard actions, and
 * GitHub star count.
 */

import {
  env,
  pwa,
  getNewIssueUrl,
  getManualInstallHint,
  cleanupLegacyServiceWorkers,
} from '../app/js/platform.js';
import { registerSW } from 'virtual:pwa-register';

const SAMPLE_APP_URL = '/app/?sample=base-sample.csv';

// --- Deferred Hero Preview Hydration ---
const heroHost = document.getElementById('hero-app-preview');
const heroFrame = document.getElementById('hero-window-frame');
if (heroHost) {
  let heroRequested = false;
  const hydrateHero = () => {
    if (heroRequested) return;
    heroRequested = true;
    import('./hero-preview.js').then(({ mountHeroPreview }) => {
      mountHeroPreview(heroHost, heroFrame);
    });
  };
  if (heroFrame) {
    heroFrame.addEventListener('pointerenter', hydrateHero, { once: true });
    heroFrame.addEventListener('focusin', hydrateHero, { once: true });
    heroFrame.addEventListener('click', () => {
      if (heroHost.shadowRoot) return;
      window.open(SAMPLE_APP_URL, '_blank', 'noopener');
    });
  }
  if ('requestIdleCallback' in window) {
    requestIdleCallback(hydrateHero, { timeout: 600 });
  } else {
    setTimeout(hydrateHero, 120);
  }
}

// --- Lazy Interactive Widgets ---
const liveSection = document.getElementById('interactive-components');
if (liveSection) {
  let livePromise = null;
  const loadLiveWidgets = () => (livePromise ||= import('./live-widgets.js'));
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        io.disconnect();
        loadLiveWidgets();
      }
    }, { rootMargin: '300px 0px' });
    io.observe(liveSection);
  } else {
    loadLiveWidgets();
  }

  liveSection.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-palette-query]');
    if (!btn) return;
    await loadLiveWidgets();
    const widget = liveSection.querySelector('nc-live-command-palette');
    widget?.setQuery?.(btn.getAttribute('data-palette-query') || '');
  });
}

// --- Service Worker & PWA Install Controls ---
cleanupLegacyServiceWorkers();
registerSW({ immediate: true });

const installContainer = document.getElementById('install');
const installButton = document.getElementById('install-btn');
const testBrowserNav = document.getElementById('test-browser-nav');

let hintTimer = null;
function showWebInstallHint() {
  if (!installContainer) return;
  let hint = document.getElementById('web-install-hint');
  if (!hint) {
    hint = document.createElement('div');
    hint.id = 'web-install-hint';
    hint.className = 'web-install-hint';
    hint.setAttribute('role', 'status');
    installContainer.appendChild(hint);
  }
  hint.textContent = getManualInstallHint(env);
  hint.classList.add('visible');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.remove('visible'), 5000);
}

pwa.subscribe((state) => {
  if (state.isStandalone) {
    window.location.replace('/app/');
    return;
  }
  if (!installButton) return;

  if (state.status === 'installed') {
    if (testBrowserNav) testBrowserNav.style.display = '';
    installButton.removeAttribute('aria-disabled');
    installButton.setAttribute('href', '/app/');
    installButton.setAttribute('target', '_blank');
    installButton.setAttribute('rel', 'noopener');
    installButton.classList.remove('isMobileDnld');
    installButton.textContent = 'Open';
    document.getElementById('web-install-hint')?.classList.remove('visible');
    return;
  }

  if (state.status === 'unsupported-mobile') {
    if (testBrowserNav) testBrowserNav.style.display = '';
    installButton.setAttribute('aria-disabled', 'true');
    installButton.removeAttribute('href');
    installButton.classList.add('isMobileDnld');
    installButton.textContent = env.os === 'ios'
      ? 'Install via Safari, Chrome, Edge or Firefox'
      : 'Install via Chrome, Edge, Brave or Firefox';
    return;
  }

  if (state.status === 'unsupported-browser') {
    if (testBrowserNav) testBrowserNav.style.display = '';
    installButton.setAttribute('aria-disabled', 'true');
    installButton.removeAttribute('href');
    installButton.classList.remove('isMobileDnld');
    installButton.textContent = env.os === 'macos'
      ? 'Install on Chrome, Edge, Brave or Safari'
      : env.os === 'windows'
        ? 'Install on Chrome, Edge, Brave or Firefox'
        : 'Install on Chrome, Edge or Brave';
    return;
  }

  if (testBrowserNav) testBrowserNav.style.display = '';
  installButton.removeAttribute('aria-disabled');
  installButton.removeAttribute('href');
  installButton.classList.remove('isMobileDnld');
  installButton.textContent = 'Install';
});

installButton?.addEventListener('click', async (e) => {
  const state = pwa.getState();
  if (state.isInstalled) return;
  e.preventDefault();
  if (!state.canInstall) return;

  const outcome = await pwa.promptInstall();
  if (outcome === 'accepted') {
    window.location.replace('/app/');
  } else if (outcome === 'manual') {
    showWebInstallHint();
  }
});

document.getElementById('footer-install-pwa')?.addEventListener('click', async (e) => {
  const state = pwa.getState();
  if (!state.hasPrompt) return;
  e.preventDefault();
  const outcome = await pwa.promptInstall();
  if (outcome === 'accepted') window.location.replace('/app/');
});

// --- Page Interactions ---
if (env.isMac) {
  document.querySelectorAll('kbd.key').forEach((k) => {
    if (k.textContent.trim() === 'Ctrl') k.textContent = '⌘';
  });
}

document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
  anchor.addEventListener('click', (e) => {
    const href = anchor.getAttribute('href');
    if (!href || href.length < 2) return;
    const targetElement = document.getElementById(href.slice(1));
    if (targetElement) {
      e.preventDefault();
      targetElement.scrollIntoView({ behavior: 'smooth' });
    }
  });
});

document.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const cmd = btn.getAttribute('data-copy-cmd');
    const codeEl = btn.querySelector('code');
    if (!cmd || !codeEl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmd);
        const orig = codeEl.dataset.origText || codeEl.textContent;
        codeEl.dataset.origText = orig;
        codeEl.style.minWidth = `${codeEl.offsetWidth}px`;
        codeEl.textContent = 'Copied!';
        btn.classList.add('is-copied');
        clearTimeout(btn._copyTimer);
        btn._copyTimer = setTimeout(() => {
          codeEl.textContent = orig;
          codeEl.style.minWidth = '';
          btn.classList.remove('is-copied');
        }, 1400);
      }
    } catch (err) {
      console.warn('Clipboard copy failed:', err);
    }
  });
});

const emailEl = document.getElementById('email');
emailEl?.addEventListener('click', async () => {
  const toast = document.getElementById('copy_toast');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(emailEl.innerText.trim());
      toast.style.transition = 'none';
      toast.style.opacity = '1';
      void toast.offsetWidth;
      setTimeout(() => {
        toast.style.transition = 'opacity 0.5s ease';
        toast.style.opacity = '0';
      }, 1400);
    }
  } catch (err) {
    console.warn('Clipboard copy failed:', err);
  }
});

const faqItems = Array.from(document.querySelectorAll('#faq .faq-item'));
faqItems.forEach((item) => {
  item.addEventListener('click', (e) => {
    if (e.target.closest('a')) return;
    const willOpen = !item.classList.contains('open');
    faqItems.forEach((other) => {
      if (other !== item) other.classList.remove('open');
    });
    item.classList.toggle('open', willOpen);
  });
});

const versionEl = document.getElementById('footer-version');
const version = (versionEl && versionEl.textContent.trim())
  || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '');
const issueUrl = getNewIssueUrl(version, env);
document.querySelectorAll('a[href*="github.com/CedricBonjour/nanocell-csv/issues/new"]').forEach((a) => {
  a.href = issueUrl;
});

(async function initGitHubStars() {
  const countEls = document.querySelectorAll('.gh-star-count');
  if (!countEls.length) return;
  const applyCount = (n) => {
    if (!Number.isFinite(n) || n < 0) return;
    const formatted = n.toLocaleString('en-US');
    countEls.forEach((el) => {
      el.textContent = formatted;
      el.hidden = false;
    });
  };
  const CACHE_KEY = 'nanocell_gh_stars';
  try {
    const cached = sessionStorage.getItem(CACHE_KEY);
    if (cached !== null) {
      applyCount(Number(cached));
      return;
    }
  } catch {}
  try {
    const res = await fetch('https://api.github.com/repos/CedricBonjour/nanocell-csv', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return;
    const data = await res.json();
    if (typeof data?.stargazers_count === 'number') {
      applyCount(data.stargazers_count);
      try { sessionStorage.setItem(CACHE_KEY, String(data.stargazers_count)); } catch {}
    }
  } catch {}
})();
