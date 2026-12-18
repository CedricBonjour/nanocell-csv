import { defineEl, bindOverlayKeys, copyToClipboard } from './utils.js';
import { Glyph, createCheckboxRow } from './Glyph.js';
import { dom, settings } from './state.js';
import { env, pwa, getManualInstallHint } from './platform.js';

export class Notification extends HTMLElement {
  constructor(message, options = {}) {
    super();
    this.message = message;
    this.options = options;
    this.hasButtons =
      options.mode === 'choice' ||
      (!options.duration && Boolean(options.onConfirm || options.onCancel));

    this._toastDuration = 0;
    this._remainingMs = 0;
    this._startedAt = 0;
    this._timerRunning = false;
    this._hovered = false;
    this._focused = false;
    this._toastHoverEnter = () => { this._hovered = true; this._syncToastTimer(); };
    this._toastHoverLeave = () => { this._hovered = false; this._syncToastTimer(); };
    this._toastFocusIn = () => { this._focused = true; this._syncToastTimer(); };
    this._toastFocusOut = (event) => {
      if (event.relatedTarget && this.contains(event.relatedTarget)) return;
      this._focused = false;
      this._syncToastTimer();
    };

    this.content = document.createElement('div');
    this.content.className = 'ui-msg-text';
    if (message instanceof HTMLElement) this.content.appendChild(message);
    else if (options.allowHtml && typeof message === 'string') this.content.innerHTML = message;
    else this.content.innerText = message ?? '';

    if (typeof options.onDontShowAgain === 'function') {
      const labelText = options.dontShowAgainLabel || 'Do not show again';
      const { row, glyph } = createCheckboxRow(labelText, {
        checked: Boolean(options.dontShowAgain),
        labelCls: 'ui-toast-check-label',
        stopPropagation: true,
        onToggle: (checked) => options.onDontShowAgain(checked),
      });
      this.dontShowRow = row;
      this.dontShowGlyph = glyph;
    }

    this.closeBtn = new Glyph('off', {
      variant: 'reject',
      title: this.hasButtons ? (options.cancelText || 'Cancel') : 'Dismiss notification',
      onClick: () => (this.hasButtons ? this.resolve(false) : this.dismiss()),
    });
    if (this.hasButtons) {
      this.okBtn = new Glyph('on', {
        title: options.okText || 'Confirm',
        onClick: () => this.resolve(true),
      });
    }
    bindOverlayKeys(this, {
      onEscape: () => this.close(),
      getFocusables: () => {
        const btns = this.hasButtons ? [this.closeBtn, this.okBtn] : [this.closeBtn];
        return this.dontShowGlyph ? [this.dontShowGlyph, ...btns] : btns;
      },
      ownsKeyboard: true,
    });
  }

  close() {
    return this.hasButtons ? this.resolve(false) : this.dismiss();
  }

  connectedCallback() {
    if (this._initialized) return;
    this._initialized = true;
    const isChoice = this.options.mode === 'choice';
    this.setAttribute('role', isChoice ? 'alertdialog' : 'status');
    this.setAttribute('aria-live', 'polite');

    const type = this.options.type || (isChoice ? 'warning' : 'info');
    this.className = `ui-toast-card floating-panel ui-toast-${type}`;

    const bodyDiv = document.createElement('div');
    bodyDiv.className = 'ui-toast-body';
    if (this.options.title) {
      const titleEl = document.createElement('div');
      titleEl.className = 'ui-toast-title';
      titleEl.innerText = this.options.title;
      bodyDiv.appendChild(titleEl);
    }
    bodyDiv.appendChild(this.content);
    if (this.dontShowRow) bodyDiv.appendChild(this.dontShowRow);
    this.appendChild(bodyDiv);

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'ui-toast-actions';
    actionsDiv.appendChild(this.closeBtn);
    if (this.hasButtons) {
      actionsDiv.appendChild(this.okBtn);
      setTimeout(() => (this.options.defaultFocus === 'cancel' ? this.closeBtn : this.okBtn).focus(), 10);
    }
    this.appendChild(actionsDiv);

    if (this.options.duration) {
      const duration = Number(this.options.duration) || 2000;
      this._toastDuration = duration;
      this._remainingMs = duration;
      const progress = document.createElement('div');
      progress.className = 'ui-toast-progress';
      progress.style.setProperty('--toast-duration', `${duration}ms`);
      this.appendChild(progress);
      this.addEventListener('mouseenter', this._toastHoverEnter);
      this.addEventListener('mouseleave', this._toastHoverLeave);
      this.addEventListener('focusin', this._toastFocusIn);
      this.addEventListener('focusout', this._toastFocusOut);
      this._startToastTimer();
    }
  }

  _startToastTimer() {
    this._startedAt = Date.now();
    this._timerRunning = true;
    this.timer = setTimeout(() => this.dismiss(), this._remainingMs);
  }

  _pauseToastTimer() {
    if (!this._timerRunning) return;
    this._timerRunning = false;
    clearTimeout(this.timer);
    this.timer = null;
    const elapsed = Math.max(0, Date.now() - this._startedAt);
    this._remainingMs = Math.max(0, this._remainingMs - elapsed);
    this.classList.add('ui-toast-paused');
  }

  _syncToastTimer() {
    if (!this._toastDuration) return;
    if (this._hovered || this._focused) {
      this._pauseToastTimer();
    } else if (!this._timerRunning) {
      this.classList.remove('ui-toast-paused');
      this._startToastTimer();
    }
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    this.timer = null;
    this._timerRunning = false;
    this.removeEventListener('mouseenter', this._toastHoverEnter);
    this.removeEventListener('mouseleave', this._toastHoverLeave);
    this.removeEventListener('focusin', this._toastFocusIn);
    this.removeEventListener('focusout', this._toastFocusOut);
  }

  show() {
    if (this.parentNode !== dom.popupStack) dom.popupStack?.appendChild(this);
    if (!this._initialized) this.connectedCallback();
    return this;
  }

  dismiss() {
    if (this._closing) return;
    this._closing = true;
    this.remove();
  }

  resolve(confirmed) {
    if (this._resolved) return;
    this._resolved = true;
    if (confirmed) this.options.onConfirm?.();
    else this.options.onCancel?.();
    this.dismiss();
  }

  /** Escape pressed outside any overlay dismisses (or cancels) every visible notification. */
  static closeAll() {
    for (const notification of dom.popupStack.querySelectorAll('ui-msg')) notification.close();
  }

  static quick(message, duration = 2000, type = 'info', title = '') {
    return new Notification(message, { mode: 'toast', duration, type, title }).show();
  }
  static info(message, title = 'Info', duration = 2500) { return Notification.quick(message, duration, 'info', title); }
  static success(message, title = 'Success', duration = 2500) { return Notification.quick(message, duration, 'success', title); }
  static warning(message, title = 'Warning', duration = 3500) { return Notification.quick(message, duration, 'warning', title); }
  static error(message, title = 'Error', duration = 4500) { return Notification.quick(message, duration, 'error', title); }
  static choice(message, onConfirm, onCancel) {
    return new Notification(message, { mode: 'choice', onConfirm, onCancel, type: 'warning', title: 'Confirm Action' }).show();
  }
}

defineEl('ui-msg', Notification);

export async function copyWithFeedback(text, successMsg, { html = '', duration = 2000, type = 'info', warnOnFail = true, onSuccess = null } = {}) {
  if (await copyToClipboard(text, html)) {
    onSuccess?.();
    if (successMsg) Notification.quick(successMsg, duration, type);
    return true;
  }
  if (warnOnFail) Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
  return false;
}

export async function triggerAppInstall() {
  const state = pwa.getState();
  const appLabel = env.isMobile ? 'App' : 'Desktop App';
  const article = env.isMobile ? 'an' : 'a';
  if (state.isStandalone || state.isInstalled) {
    return Notification.info(`NanoCell is already installed as ${article} ${appLabel.toLowerCase()}.`, 'App Installed', 3500);
  }
  if (!state.canInstall) {
    return Notification.warning('App installation requires Chrome, Edge, Brave, Firefox 143+ (Windows), or Safari 17+ (macOS / iOS).', 'Not Supported on This Browser', 5000);
  }
  const outcome = await pwa.promptInstall();
  if (outcome === 'accepted') return Notification.success(`NanoCell ${appLabel} installed!`, 'App Installed', 3500);
  if (outcome === 'manual') {
    return Notification.info(getManualInstallHint(env), `Install ${appLabel}`, 6000);
  }
  return null;
}

let compatibilityNoticeShown = false;

export function showBrowserCompatibilityNotice() {
  if (compatibilityNoticeShown || env.isMobile || env.supportsFileSystemAccess || settings.hideCompatNotice) return;
  compatibilityNoticeShown = true;
  const text = (pwa.getState().isStandalone || env.supportsPwaInstall)
    ? `Your browser (${env.browserName}) does not support direct in-place file saving or OS file associations. Saves will download a copy, or use Chrome, Edge, or Brave for full file-system integration.`
    : `Your browser (${env.browserName}) does not support direct in-place file saving or desktop PWA installation. You can still open and download CSV files, or use Chrome, Edge, or Brave for full desktop integration.`;
  return new Notification(text, {
    mode: 'toast',
    duration: 0,
    type: 'info',
    title: 'Limited Browser Capabilities',
    dontShowAgain: Boolean(settings.hideCompatNotice),
    onDontShowAgain: (checked) => { settings.hideCompatNotice = checked; },
  }).show();
}
