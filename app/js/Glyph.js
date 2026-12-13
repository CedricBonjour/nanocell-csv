/**
 * @file app/js/Glyph.js
 * Centralized, self-styled SVG mask icon & icon-button component (<ui-glyph> / Glyph).
 */

import { defineEl } from './utils.js';

let rawGlyphs = {};
try {
  rawGlyphs = import.meta.glob('../icons/*.svg', { eager: true, import: 'default' });
} catch {
  // Headless Node test environment without Vite glob transform
}

const glyphMap = new Map(
  Object.entries(rawGlyphs)
    .map(([path, url]) => [path.replace(/^\.\.\/icons\/|\.svg$/g, ''), url])
);

const getGlyphUrl = (name) => (name ? glyphMap.get(name.replace(/\.svg$/, '')) || name : '');

export class Glyph extends HTMLElement {
  static get observedAttributes() {
    return ['icon', 'variant', 'title', 'disabled', 'checked', 'active', 'toggle'];
  }

  constructor(iconName = '', options = {}) {
    super();
    this._flashTimer = null;

    if (options.id) this.id = options.id;
    if (options.cls) this.className = String(options.cls).trim();
    if (options.tabIndex != null) {
      this._explicitTabIndex = String(options.tabIndex);
      this.setAttribute('tabindex', this._explicitTabIndex);
    }
    if (iconName) this.icon = iconName;
    if (options.checked != null) this.checked = options.checked;
    if (options.variant) this.variant = options.variant;
    if (options.title) this.label = options.title;
    if (options.toggle) this.isToggle = true;
    if (options.active != null) this.active = options.active;
    if (typeof options.onClick === 'function') this.onClick = options.onClick;
    if (typeof options.onToggle === 'function') this.onToggle = options.onToggle;

    this.addEventListener('click', (e) => {
      if (this.disabled) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (this.variant === 'static') return;
      if (this.variant === 'checkbox') {
        this.checked = !this.checked;
        this.onToggle?.(this.checked, e);
      } else if (this.isToggle) {
        this.active = !this.active;
        this.onToggle?.(this.active, e);
      }
      this.onClick?.(e);
    });

    this.addEventListener('keydown', (e) => {
      if (this.disabled || this.variant === 'static') return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.click();
      }
    });
  }

  connectedCallback() {
    this._syncA11y();
  }

  disconnectedCallback() {
    if (this._flashTimer) {
      clearTimeout(this._flashTimer);
      this._flashTimer = null;
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (oldVal === newVal) return;
    if (name === 'icon') {
      const url = getGlyphUrl(newVal);
      if (url) this.style.setProperty('--glyph-url', `url("${url}")`);
    } else if (name === 'title') {
      if (newVal) this.setAttribute('aria-label', newVal);
      else this.removeAttribute('aria-label');
      if (this.variant === 'static') this._syncA11y();
    } else if (name === 'active' || name === 'toggle') {
      if (this.isToggle) this.setAttribute('aria-pressed', String(this.active));
      else this.removeAttribute('aria-pressed');
    } else {
      this._syncA11y();
    }
  }

  _syncA11y() {
    const v = this.variant;
    if (v === 'static') {
      this.removeAttribute('tabindex');
      if (this.hasAttribute('title') || this.hasAttribute('aria-label')) {
        this.removeAttribute('aria-hidden');
        this.setAttribute('role', 'img');
      } else {
        this.setAttribute('aria-hidden', 'true');
        this.removeAttribute('role');
      }
      return;
    }

    this.removeAttribute('aria-hidden');
    if (v === 'checkbox') {
      const isChecked = this.checked;
      this.setAttribute('role', 'checkbox');
      this.setAttribute('aria-checked', String(isChecked));
      const iconName = isChecked ? 'checkbox_on' : 'checkbox_off';
      if (this.icon !== iconName) this.icon = iconName;
    } else if (!this.hasAttribute('role') || this.getAttribute('role') === 'img') {
      this.setAttribute('role', 'button');
    }

    if (this.disabled) {
      this.setAttribute('aria-disabled', 'true');
      if (this.getAttribute('tabindex') === '0') this.removeAttribute('tabindex');
    } else {
      this.removeAttribute('aria-disabled');
      if (!this.hasAttribute('tabindex')) {
        this.setAttribute('tabindex', this._explicitTabIndex ?? '0');
      }
    }
  }

  get icon() { return this.getAttribute('icon') || ''; }
  set icon(name) { if (name) this.setAttribute('icon', name); }

  get variant() { return this.getAttribute('variant') || 'default'; }
  set variant(v) {
    if (!v || v === 'default') this.removeAttribute('variant');
    else this.setAttribute('variant', v);
  }

  get label() { return this.getAttribute('title') || this.getAttribute('aria-label') || ''; }
  set label(text) { this.setAttribute('title', String(text ?? '')); }

  get isToggle() { return this.hasAttribute('toggle'); }
  set isToggle(val) { this.toggleAttribute('toggle', Boolean(val)); }

  get active() { return this.hasAttribute('active'); }
  set active(val) { this.toggleAttribute('active', Boolean(val)); }

  get checked() { return this.hasAttribute('checked'); }
  set checked(val) { this.toggleAttribute('checked', Boolean(val)); }

  get expanded() { return this.hasAttribute('expanded'); }
  set expanded(val) { this.toggleAttribute('expanded', Boolean(val)); }

  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(val) { this.toggleAttribute('disabled', Boolean(val)); }

  flash(tempIcon, durationMs = 1500) {
    if (this._flashTimer) clearTimeout(this._flashTimer);
    this._restoreIcon ||= this.icon;
    this.icon = tempIcon;
    this._flashTimer = setTimeout(() => {
      this.icon = this._restoreIcon;
      this._restoreIcon = null;
      this._flashTimer = null;
    }, durationMs);
  }
}

defineEl('ui-glyph', Glyph);

export function createCheckboxRow(label, {
  checked = false,
  title = label,
  cls = 'ui-toast-check-row',
  glyphCls = 'ui-toast-check-glyph',
  labelCls = '',
  stopPropagation = false,
  onToggle = null,
} = {}) {
  const row = document.createElement('div');
  row.className = cls;
  const glyph = new Glyph('', { variant: 'checkbox', checked, cls: glyphCls, title, onToggle });
  const span = document.createElement('span');
  if (labelCls) span.className = labelCls;
  span.textContent = label;
  row.append(glyph, span);
  row.addEventListener('click', (e) => {
    if (stopPropagation) e.stopPropagation();
    if (e.target !== glyph) glyph.click();
  });
  return { row, glyph };
}
