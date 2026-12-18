/**
 * @file app/js/utils.js
 * Centralized generic DOM, string, formatting, math, and browser I/O utility functions.
 * Pure leaf module with zero internal dependencies.
 */

import { escapeHtml } from '../core/catalog.ts';
export { escapeHtml };

// --- Custom Element & DOM Utilities ---

export function defineEl(tag, cls) {
  if (!customElements.get(tag)) customElements.define(tag, cls);
}

const _shadowSheetCache = new Map();
export function applyShadowStyles(shadowRoot, cssList) {
  if (typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype && 'adoptedStyleSheets' in shadowRoot) {
    shadowRoot.adoptedStyleSheets = cssList.map((css) => {
      let sheet = _shadowSheetCache.get(css);
      if (!sheet) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        _shadowSheetCache.set(css, sheet);
      }
      return sheet;
    });
    return true;
  }
  return false;
}

export function isInputElement(el) {
  return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
}

export function isImeComposing(event) {
  return Boolean(event.isComposing || event.keyCode === 229);
}

export function resolveAltKey(event) {
  const key = event.key.toUpperCase();
  if (event.key.length === 1 && !/^[A-Z0-9]$/.test(key)) {
    const codeMatch = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code || '');
    if (codeMatch) return codeMatch[1] || codeMatch[2];
  }
  return key;
}

export function insertAtCursor(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  el.setRangeText(text, start, end, 'end');
}

export function emitChange(el, isUserAction = true) {
  if (isUserAction) el.dispatchEvent(new Event('change', { bubbles: true }));
}

const FOCUSABLE_SELECTOR = 'ui-list, ui-num, ui-button:not([href]), a[href]:not([tabindex="-1"]), button:not([tabindex="-1"]), input:not([tabindex="-1"]), select:not([tabindex="-1"]), textarea:not([tabindex="-1"]), [tabindex="0"]';

export function getFocusableElements(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter(el => !el.disabled && !el.closest('[hidden]'))
    .filter((el, _, arr) => !arr.some(p => p !== el && p.contains(el)));
}

export function cycleFocus(event, focusableElements, fallbackElement = null) {
  if (!focusableElements.length) return;
  event.preventDefault();
  const active = document.activeElement;
  let index = focusableElements.findIndex(el => el === active || el.contains(active));
  if (index === -1 && fallbackElement) {
    index = focusableElements.findIndex(el => el === fallbackElement || el.contains(fallbackElement));
  }
  const nextIndex = event.shiftKey
    ? (index <= 0 ? focusableElements.length - 1 : index - 1)
    : (index === -1 || index >= focusableElements.length - 1 ? 0 : index + 1);
  const nextEl = focusableElements[nextIndex];
  nextEl.focus();
  (nextEl.closest('.setting-row, .file-info-row, .recent-file-item') || nextEl).scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/**
 * Keyboard model shared by every overlay (popups, drawers, palette, dialog):
 * the overlay owns Escape (-> onEscape) and, when getFocusables is given, traps Tab within it.
 * Both keys are consumed (stopPropagation) so the document-level router never sees them.
 * Tracks the last focused descendant in `el.lastFocused` (Tab resumes from it unless `resumeFocus`
 * is false) and returns the handler so the router can forward Escape/Tab to a modal overlay whose
 * focus has drifted outside it.
 */
export function bindOverlayKeys(
  el,
  { onEscape, getFocusables = null, resumeFocus = true, ownsKeyboard = false, resumeOnMouseDown = ownsKeyboard, scrollContainer = null }
) {
  el.lastFocused = null;
  let suppressFocusScroll = false;
  el.addEventListener('focusin', (event) => {
    el.lastFocused = event.target;
    if (scrollContainer && !suppressFocusScroll && getFocusables) {
      if (event.target === getFocusables()[0] && event.target.matches?.(':focus-visible')) {
        const sc = typeof scrollContainer === 'function' ? scrollContainer() : scrollContainer;
        if (sc) sc.scrollTop = 0;
      }
    }
  });
  if (ownsKeyboard) el.setAttribute('data-owns-keyboard', '');
  if (resumeOnMouseDown) {
    el.addEventListener('mousedown', (event) => {
      if (event.target.closest('[data-selectable]')) return;
      if (!event.target.closest('input, select, textarea, button, a, ui-glyph, ui-num, ui-list, ui-tabs, ui-button, [tabindex]')) {
        const resumeFocus = () => {
          if (el.contains(document.activeElement)) return;
          const last = el.lastFocused;
          const resume = last?.isConnected && !last.disabled && !last.closest('[hidden]')
            ? last
            : getFocusables?.()[0];
          if (resume) {
            suppressFocusScroll = true;
            try { resume.focus({ preventScroll: true }); } finally { suppressFocusScroll = false; }
          }
        };
        // A prevented mousedown never fires dragstart, so draggable elements keep the default
        // and focus is restored after the browser has moved it.
        if (event.target.closest('[draggable="true"]')) {
          setTimeout(resumeFocus);
        } else {
          event.preventDefault();
          resumeFocus();
        }
      }
    });
  }
  const handle = (event) => {
    if (isImeComposing(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    } else if (event.key === 'Tab' && getFocusables) {
      const focusables = getFocusables();
      if (focusables.length === 0) return;
      event.stopPropagation();
      cycleFocus(event, focusables, resumeFocus ? el.lastFocused : null);
    }
  };
  el.addEventListener('keydown', handle);
  return handle;
}

export const ModalCoordinator = {
  active: null,
  onOpen: null,
  onClose: null,
  activate(modal) {
    const prev = this.active;
    this.active = modal;
    if (prev && prev !== modal) prev.close();
    this.onOpen?.(modal);
  },
  deactivate(modal) {
    if (this.active !== modal) return;
    this.active = null;
    this.onClose?.(modal);
  },
};

// --- String, Formatting & Escaping Utilities ---

export function formatCellHtml(value, showSpaceDots = false) {
  let html = String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;');
  if (showSpaceDots) html = html.replaceAll(' ', '<span class="cell-space-dot">&bull;</span>');
  return html.replaceAll('\n', '<span class="footer-newline-mark">&crarr;</span>');
}

export function formatThousands(value) {
  if (value == null || value === '') return '';
  const str = typeof value === 'string' ? value.replace(/\s+/g, '') : String(value);
  if (!Number.isFinite(Number(str))) return String(value);
  const parts = str.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return parts.join('.');
}

export function getTodayIsoDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function formatTimestamp(ts, fallback = '') {
  if (!ts) return fallback;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return fallback;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function extractHost(rawUrl) {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function fuzzyScore(query, text) {
  if (!query) return 1;
  if (!text) return 0;
  const q = query.trim().toLowerCase(), t = text.toLowerCase();
  if (!q) return 1;
  if (t === q) return 1000;
  if (t.startsWith(q)) return 800 - (t.length - q.length);
  for (const word of t.split(/[\s_\-/]+/)) {
    if (word.startsWith(q)) return 600 - (t.length - q.length);
  }
  const subIdx = t.indexOf(q);
  if (subIdx !== -1) return 400 - subIdx;

  let qIdx = 0, score = 0, consecutive = 0, prevMatchIdx = -10;
  for (let i = 0; i < t.length && qIdx < q.length; i++) {
    if (t[i] === q[qIdx]) {
      score += 10 + ((i === prevMatchIdx + 1) ? (consecutive = consecutive + 1) * 5 : (consecutive = 0));
      prevMatchIdx = i;
      qIdx++;
    }
  }
  return qIdx === q.length ? score : 0;
}

export function getShortcutKey(key, ctrl, shift, alt) {
  return `${ctrl ? 1 : 0}:${shift ? 1 : 0}:${alt ? 1 : 0}:${String(key).toUpperCase()}`;
}

// --- Math & Numeric Utilities ---

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function getNextPow2(value) {
  if (value < 1) return 1;
  const candidate = 2 ** Math.floor(Math.log2(value));
  return candidate > value ? candidate : candidate * 2;
}

export function getPrevPow2(value) {
  if (value <= 1) return 1;
  const candidate = 2 ** Math.ceil(Math.log2(value));
  return candidate < value ? candidate : candidate / 2;
}

// --- Browser I/O & Async Utilities ---

export async function copyToClipboard(text, html = '') {
  if (html && globalThis.navigator?.clipboard?.write && typeof globalThis.ClipboardItem === 'function') {
    try {
      await globalThis.navigator.clipboard.write([
        new globalThis.ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        }),
      ]);
      return true;
    } catch {}
  }
  if (!globalThis.navigator?.clipboard?.writeText) return false;
  try {
    await globalThis.navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadBlob(blob, filename, doc = document) {
  if (!doc) return;
  const url = URL.createObjectURL(blob);
  const anchor = doc.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  doc.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    anchor.remove();
  }, 100);
}

// --- Remote CSV URL & HTTP Header Utilities ---

export function hasLinkParam(search = '') {
  return /[?&]link=/.test(String(search || ''));
}

export function extractLinkParam(search = '') {
  const match = /[?&]link=(.*)/.exec(String(search || ''));
  if (!match) return null;
  const raw = match[1];

  // 1. Percent-encoded (https%3A%2F%2F...): split before any sibling '&param=' and decode once
  if (/^https?%3A/i.test(raw)) {
    try {
      const decoded = decodeURIComponent(raw.split('&')[0]);
      const parsed = new URL(decoded);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : null;
    } catch {
      return null;
    }
  }

  // 2. Raw pasted URL (https://...): preserve the rest of the query string so target '&' params survive
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : null;
    } catch {
      return null;
    }
  }

  return null;
}

export function normalizeRemoteCsvUrl(rawUrl = '', { allowImplicitScheme = false } = {}) {
  let candidate = String(rawUrl || '').trim();
  if (!candidate) return null;

  if (
    allowImplicitScheme &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) &&
    /^[^\s/]+\.[^\s/]+/.test(candidate)
  ) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;

  const originalUrl = parsed.href;
  let normalizedUrl = originalUrl;
  const host = parsed.hostname.toLowerCase();

  // GitHub viewer (/blob/) -> raw.githubusercontent.com
  if (host === 'github.com' || host === 'www.github.com') {
    const ghMatch = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(parsed.pathname);
    if (ghMatch) {
      normalizedUrl = `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}${parsed.search}`;
    }
  }

  // Hugging Face dataset / space viewer (/blob/) -> direct raw (/resolve/)
  if (host === 'huggingface.co' || host === 'www.huggingface.co') {
    const hfMatch = /^(\/(?:datasets|spaces)\/[^/]+(?:\/[^/]+)?)\/blob\/(.+)$/.exec(parsed.pathname);
    if (hfMatch) {
      normalizedUrl = `https://huggingface.co${hfMatch[1]}/resolve/${hfMatch[2]}${parsed.search}`;
    }
  }

  // Kaggle dataset page (/datasets/owner/slug) -> direct CORS-enabled download API
  if (host === 'kaggle.com' || host === 'www.kaggle.com') {
    const kgMatch = /^\/datasets\/([^/]+)\/([^/]+)(?:\/data)?\/?$/.exec(parsed.pathname);
    if (kgMatch) {
      const selected = parsed.searchParams.get('select');
      const fileQuery = selected ? `?fileName=${encodeURIComponent(selected)}` : '';
      normalizedUrl = `https://www.kaggle.com/api/v1/datasets/download/${kgMatch[1]}/${kgMatch[2]}${fileQuery}`;
    }
  }

  // World Bank Open Data indicator page (/indicator/<ID>) -> CORS-enabled Data360 WDI CSV
  if (host === 'data.worldbank.org') {
    const wbMatch = /^\/indicator\/([A-Za-z0-9._-]+)\/?$/.exec(parsed.pathname);
    if (wbMatch) {
      const indicatorKey = wbMatch[1].replace(/\./g, '_').toUpperCase();
      normalizedUrl = `https://data360files.worldbank.org/data360-data/data/WB_WDI/WB_WDI_${indicatorKey}.csv`;
    }
  }

  return {
    url: normalizedUrl,
    originalUrl,
    rewritten: normalizedUrl !== originalUrl,
  };
}

function sanitizeFileName(name = '') {
  const leaf = String(name || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .split(/[\\/]/)
    .pop()
    ?.trim();
  return leaf || null;
}

export function parseContentDispositionFilename(header = '') {
  if (!header || typeof header !== 'string') return null;

  const extMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)?'[^']*'([^;]+)/i.exec(header);
  if (extMatch) {
    const raw = extMatch[1].trim().replace(/^["']|["']$/g, '');
    try {
      const cleaned = sanitizeFileName(decodeURIComponent(raw));
      if (cleaned) return cleaned;
    } catch {
      const cleaned = sanitizeFileName(raw);
      if (cleaned) return cleaned;
    }
  }

  const basicMatch = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/i.exec(header);
  if (basicMatch) {
    const raw = (basicMatch[1] ?? basicMatch[2] ?? '').replace(/\\(.)/g, '$1');
    const cleaned = sanitizeFileName(raw);
    if (cleaned) return cleaned;
  }

  return null;
}

export function deriveRemoteFileName(url = '', contentDisposition = '') {
  const fromHeader = parseContentDispositionFilename(contentDisposition);
  if (fromHeader) return fromHeader;

  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments.length > 0 ? segments[segments.length - 1] : '';
    let decoded = last;
    try { decoded = decodeURIComponent(last); } catch {}
    const cleaned = sanitizeFileName(decoded);
    if (cleaned) {
      if (!cleaned.includes('.') && /^(export|download|raw|csv|data)$/i.test(cleaned)) {
        return `${cleaned}.csv`;
      }
      return cleaned;
    }
  } catch {}

  return 'remote.csv';
}

export function parseContentRange(header = '') {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(header || '').trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  if (total !== null && (!Number.isFinite(total) || total <= 0)) return null;
  return { start, end, total };
}

export function buildNanoCellLink(remoteUrl, origin = 'https://www.nanocell-csv.com') {
  const baseOrigin = (origin && origin !== 'null') ? origin.replace(/\/+$/, '') : 'https://www.nanocell-csv.com';
  return `${baseOrigin}/app/?link=${encodeURIComponent(remoteUrl)}`;
}

export function formatCompactBytes(bytes, { exact = false } = {}) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return exact ? '—' : '';
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  if (exact) return `${val.toFixed(2)} ${units[idx]} (${n.toLocaleString('en-US')} B)`;
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}
