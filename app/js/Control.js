/**
 * @file app/js/Control.js
 * Centralized interactive form controls:
 * - <ui-button> (UiButton):   Action button (optional icon, variants, sizes, submit/href)
 * - <ui-list>   (ListInput):  Option stepper with dropdown picker
 * - <ui-num>    (NumInput):   Numeric stepper (linear or pow2, supports size="sm")
 * - <ui-input>  (BadgeInput): Text input with optional inline right-aligned status/count badge
 * - <ui-tabs>   (TabInput):   Segmented tablist switcher
 */

import { defineEl, getNextPow2, getPrevPow2, formatThousands, emitChange, clamp } from './utils.js';
import { Glyph } from './Glyph.js';

let activeListDropdown = null;

function closeActiveListDropdown() {
  if (!activeListDropdown) return;
  const { owner, el, onOutsideDown, onKeyDown, onScroll, onResizeOrBlur } = activeListDropdown;
  activeListDropdown = null;
  window.removeEventListener('mousedown', onOutsideDown, true);
  window.removeEventListener('touchstart', onOutsideDown, true);
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onResizeOrBlur);
  window.removeEventListener('blur', onResizeOrBlur);
  el.remove();
  owner?.setAttribute('aria-expanded', 'false');
}

class FormControl extends HTMLElement {
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(val) {
    const isDisabled = Boolean(val);
    this.toggleAttribute('disabled', isDisabled);
    if (isDisabled) {
      this.setAttribute('aria-disabled', 'true');
      this.removeAttribute('tabindex');
    } else {
      this.removeAttribute('aria-disabled');
      this.setAttribute('tabindex', '0');
    }
  }
}

export class UiButton extends FormControl {
  static get observedAttributes() {
    return ['icon', 'disabled', 'href', 'target'];
  }

  constructor(label = '', options = {}) {
    super();
    this._iconEl = null;
    this._linkEl = null;

    this.addEventListener('click', (e) => {
      if (this.disabled) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (this.type === 'submit' && !this._linkEl) {
        const form = this.closest('form');
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      }
    });

    this.addEventListener('keydown', (e) => {
      if (this.disabled || this._linkEl) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.click();
      }
    });

    if (label) this.textContent = label;
    if (options.id) this.id = options.id;
    if (options.cls) this.className = String(options.cls).trim();
    if (options.icon) this.icon = options.icon;
    if (options.variant) this.variant = options.variant;
    if (options.size) this.size = options.size;
    if (options.type) this.type = options.type;
    if (options.href) this.href = options.href;
    if (options.target) this.target = options.target;
    if (options.title) this.title = options.title;
    if (options.disabled) this.disabled = true;
    if (typeof options.onClick === 'function') {
      this.addEventListener('click', options.onClick);
    }
  }

  connectedCallback() {
    this._syncState();
  }

  attributeChangedCallback(_name, oldVal, newVal) {
    if (oldVal !== newVal && this.isConnected) this._syncState();
  }

  _syncState() {
    const href = this.getAttribute('href');
    if (href) {
      if (!this._linkEl) {
        this._linkEl = document.createElement('a');
        this._linkEl.className = 'ui-btn-link';
        while (this.firstChild) this._linkEl.appendChild(this.firstChild);
        this.appendChild(this._linkEl);
      }
      this._linkEl.href = href;
      const target = this.getAttribute('target');
      if (target) {
        this._linkEl.target = target;
        if (target === '_blank') this._linkEl.rel = 'noopener noreferrer';
        else this._linkEl.removeAttribute('rel');
      } else {
        this._linkEl.removeAttribute('target');
        this._linkEl.removeAttribute('rel');
      }
    } else if (this._linkEl) {
      const link = this._linkEl;
      this._linkEl = null;
      while (link.firstChild) this.appendChild(link.firstChild);
      link.remove();
    }

    const container = this._linkEl || this;
    const iconName = this.getAttribute('icon');
    if (iconName) {
      if (!this._iconEl) {
        this._iconEl = new Glyph(iconName, { variant: 'static', cls: 'ui-btn-icon' });
      } else if (this._iconEl.icon !== iconName) {
        this._iconEl.icon = iconName;
      }
      if (this._iconEl.parentNode !== container || container.firstChild !== this._iconEl) {
        container.prepend(this._iconEl);
      }
    } else if (this._iconEl) {
      this._iconEl.remove();
      this._iconEl = null;
    }

    if (this._linkEl) {
      this.removeAttribute('role');
      this.removeAttribute('tabindex');
      if (this.disabled) {
        this.setAttribute('aria-disabled', 'true');
        this._linkEl.setAttribute('tabindex', '-1');
      } else {
        this.removeAttribute('aria-disabled');
        this._linkEl.removeAttribute('tabindex');
      }
    } else {
      this.setAttribute('role', 'button');
      if (this.disabled) {
        this.setAttribute('aria-disabled', 'true');
        this.removeAttribute('tabindex');
      } else {
        this.removeAttribute('aria-disabled');
        if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');
      }
    }
  }

  focus(options) {
    if (this._linkEl) this._linkEl.focus(options);
    else super.focus(options);
  }

  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(val) { this.toggleAttribute('disabled', Boolean(val)); }

  get icon() { return this.getAttribute('icon') || ''; }
  set icon(name) {
    if (name) this.setAttribute('icon', name);
    else this.removeAttribute('icon');
  }

  get variant() { return this.getAttribute('variant') || 'default'; }
  set variant(v) {
    if (!v || v === 'default') this.removeAttribute('variant');
    else this.setAttribute('variant', v);
  }

  get size() { return this.getAttribute('size') || ''; }
  set size(s) {
    if (s) this.setAttribute('size', s);
    else this.removeAttribute('size');
  }

  get type() { return this.getAttribute('type') || 'button'; }
  set type(t) {
    if (t) this.setAttribute('type', t);
    else this.removeAttribute('type');
  }

  get href() { return this.getAttribute('href') || ''; }
  set href(url) {
    if (url) this.setAttribute('href', url);
    else this.removeAttribute('href');
  }

  get target() { return this.getAttribute('target') || ''; }
  set target(t) {
    if (t) this.setAttribute('target', t);
    else this.removeAttribute('target');
  }
}

class StepperInput extends FormControl {
  initStepper(leftIcon, leftLabel, rightIcon, rightLabel, size, onPrev, onNext) {
    if (size) this.setAttribute('size', size);
    this.setAttribute('tabindex', '0');
    this.leftBtn = new Glyph(leftIcon, { title: leftLabel, tabIndex: -1 });
    this.centerEl = document.createElement('span');
    this.centerEl.className = 'truncate';
    this.rightBtn = new Glyph(rightIcon, { title: rightLabel, tabIndex: -1 });
    this.append(this.leftBtn, this.centerEl, this.rightBtn);
    this.leftBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.disabled) return;
      this.focus();
      onPrev();
    });
    this.rightBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.disabled) return;
      this.focus();
      onNext();
    });
    this.addEventListener('keydown', (e) => {
      if (this.disabled || e.defaultPrevented) return;
      const k = e.key.toUpperCase();
      if (k === 'ARROWLEFT' || k === 'ARROWDOWN') { e.preventDefault(); onPrev(); }
      else if (k === 'ARROWRIGHT' || k === 'ARROWUP') { e.preventDefault(); onNext(); }
    });
  }

  get disabled() { return super.disabled; }
  set disabled(val) {
    super.disabled = val;
    const isDisabled = this.disabled;
    if (this.leftBtn) this.leftBtn.disabled = isDisabled;
    if (this.rightBtn) this.rightBtn.disabled = isDisabled;
  }
}

export class ListInput extends StepperInput {
  constructor(optionsList = [], size) {
    super();
    this.selectedIndex = 0;
    this.setAttribute('role', 'combobox');
    this.setAttribute('aria-haspopup', 'listbox');
    this.setAttribute('aria-expanded', 'false');
    this.setOptions(optionsList);

    // Handle dropdown keyboard navigation before StepperInput's keydown listener runs.
    this.addEventListener('keydown', (e) => {
      if (this.disabled) return;
      const k = e.key.toUpperCase();
      if (this.isDropdownOpen) {
        const len = this.options.length;
        if (k === 'ESCAPE') {
          e.preventDefault();
          e.stopPropagation();
          this.closeDropdown();
        } else if (k === 'TAB') {
          this.closeDropdown();
        } else if ((k === 'ARROWDOWN' || k === 'ARROWUP') && len > 0) {
          e.preventDefault();
          e.stopPropagation();
          const delta = k === 'ARROWDOWN' ? 1 : -1;
          this._setDropdownHighlight(((activeListDropdown.highlightedIndex + delta) % len + len) % len, true);
        } else if (k === 'HOME' && len > 0) {
          e.preventDefault();
          e.stopPropagation();
          this._setDropdownHighlight(0, true);
        } else if (k === 'END' && len > 0) {
          e.preventDefault();
          e.stopPropagation();
          this._setDropdownHighlight(len - 1, true);
        } else if (k === 'ENTER' || k === ' ') {
          e.preventDefault();
          e.stopPropagation();
          const idx = activeListDropdown.highlightedIndex;
          this.closeDropdown();
          this.setSelectedIndex(idx, true);
        }
      } else if (k === 'ENTER' || k === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.openDropdown();
      }
    });

    this.initStepper(
      'arrow_left', 'Previous option', 'arrow_right', 'Next option', size,
      () => this.setSelectedIndex(this.selectedIndex - 1, true),
      () => this.setSelectedIndex(this.selectedIndex + 1, true)
    );
    this.centerEl.title = 'Click to choose from list';
    this.addEventListener('click', (e) => {
      if (this.disabled || this.options.length === 0) return;
      if (e.target.closest('ui-glyph')) return;
      e.stopPropagation();
      this.focus();
      this.toggleDropdown();
    });
    this.setSelectedIndex(this.selectedIndex, false);
  }

  get isDropdownOpen() {
    return activeListDropdown?.owner === this;
  }

  get disabled() { return super.disabled; }
  set disabled(val) {
    super.disabled = val;
    if (this.disabled && this.isDropdownOpen) this.closeDropdown();
  }

  disconnectedCallback() {
    if (this.isDropdownOpen) this.closeDropdown();
  }

  toggleDropdown() {
    if (this.isDropdownOpen) this.closeDropdown();
    else this.openDropdown();
  }

  closeDropdown() {
    if (this.isDropdownOpen) closeActiveListDropdown();
  }

  openDropdown() {
    if (this.disabled || this.options.length === 0) return;
    closeActiveListDropdown();

    const dropdown = document.createElement('div');
    dropdown.className = 'ui-list-dropdown floating-panel';

    const listEl = document.createElement('div');
    listEl.className = 'ui-list-dropdown-list scroll';
    listEl.setAttribute('role', 'listbox');
    dropdown.appendChild(listEl);

    const optionEls = this.options.map((opt, idx) => {
      const item = document.createElement('div');
      item.className = 'ui-list-option';
      item.setAttribute('role', 'option');
      item.dataset.idx = String(idx);
      const isSelected = idx === this.selectedIndex;
      item.classList.toggle('highlighted', isSelected);
      item.setAttribute('aria-selected', String(isSelected));

      const labelSpan = document.createElement('span');
      labelSpan.className = 'ui-list-option-label truncate';
      labelSpan.textContent = opt.label;
      item.appendChild(labelSpan);

      item.addEventListener('mouseenter', () => {
        if (this.isDropdownOpen) this._setDropdownHighlight(idx, false);
      });
      item.addEventListener('mousedown', (e) => {
        // Keep focus on <ui-list> so parent rows don't lose active state.
        e.preventDefault();
        e.stopPropagation();
      });
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeDropdown();
        this.setSelectedIndex(idx, true);
      });
      listEl.appendChild(item);
      return item;
    });

    document.body.appendChild(dropdown);

    const rect = this.getBoundingClientRect();
    const minW = Math.max(Math.round(rect.width), 140);
    dropdown.style.minWidth = `${minW}px`;

    const pad = 8;
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const spaceBelow = Math.max(0, vh - rect.bottom - pad);
    const spaceAbove = Math.max(0, rect.top - pad);
    const naturalH = listEl.scrollHeight + 2;
    const openAbove = naturalH > spaceBelow && spaceAbove > spaceBelow;
    const maxH = Math.min(260, Math.max(openAbove ? spaceAbove : spaceBelow, 100));
    listEl.style.maxHeight = `${Math.floor(maxH - 2)}px`;

    const renderedW = dropdown.offsetWidth || minW;
    const renderedH = Math.min(naturalH, maxH);
    const left = clamp(rect.left, pad, Math.max(pad, vw - renderedW - pad));
    const top = openAbove
      ? Math.max(pad, rect.top - renderedH - 4)
      : Math.min(rect.bottom + 4, Math.max(pad, vh - renderedH - pad));
    dropdown.style.left = `${Math.round(left)}px`;
    dropdown.style.top = `${Math.round(top)}px`;

    const onOutsideDown = (e) => {
      if (!dropdown.contains(e.target) && !this.contains(e.target)) {
        closeActiveListDropdown();
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeActiveListDropdown();
      }
    };
    const onScroll = (e) => {
      if (e.target !== dropdown && !dropdown.contains(e.target)) {
        closeActiveListDropdown();
      }
    };
    const onResizeOrBlur = () => closeActiveListDropdown();

    activeListDropdown = {
      owner: this,
      el: dropdown,
      optionEls,
      highlightedIndex: this.selectedIndex,
      onOutsideDown,
      onKeyDown,
      onScroll,
      onResizeOrBlur,
    };

    window.addEventListener('mousedown', onOutsideDown, true);
    window.addEventListener('touchstart', onOutsideDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResizeOrBlur);
    window.addEventListener('blur', onResizeOrBlur);

    this.setAttribute('aria-expanded', 'true');
    optionEls[this.selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }

  _setDropdownHighlight(index, scrollIntoView = true) {
    if (!this.isDropdownOpen) return;
    const { optionEls } = activeListDropdown;
    if (index < 0 || index >= optionEls.length) return;
    optionEls[activeListDropdown.highlightedIndex]?.classList.remove('highlighted');
    activeListDropdown.highlightedIndex = index;
    const next = optionEls[index];
    if (next) {
      next.classList.add('highlighted');
      if (scrollIntoView) next.scrollIntoView({ block: 'nearest' });
    }
  }

  setOptions(optionsList = []) {
    if (this.isDropdownOpen) this.closeDropdown();
    const prevVal = this.options?.[this.selectedIndex]?.value;
    this.options = optionsList.map(opt =>
      typeof opt === 'object' && opt !== null
        ? { value: String(opt.value), label: String(opt.label ?? opt.value) }
        : { value: String(opt), label: String(opt) }
    );
    const nextIdx = prevVal !== undefined ? this.options.findIndex(o => o.value === prevVal) : 0;
    this.setSelectedIndex(nextIdx !== -1 ? nextIdx : 0, false);
  }

  get value() { return this.options[this.selectedIndex]?.value; }
  set value(val) {
    const strVal = String(val);
    const idx = this.options.findIndex(o => o.value === strVal || o.value.toLowerCase() === strVal.toLowerCase());
    if (idx !== -1) this.setSelectedIndex(idx, false);
  }

  setSelectedIndex(index, isUserAction = false) {
    const length = this.options.length;
    if (length === 0) return;
    this.selectedIndex = ((index % length) + length) % length;
    if (this.centerEl) this.centerEl.textContent = this.options[this.selectedIndex]?.label ?? '';
    if (this.isDropdownOpen) {
      const { optionEls } = activeListDropdown;
      optionEls.forEach((el, idx) => {
        el.setAttribute('aria-selected', String(idx === this.selectedIndex));
      });
      this._setDropdownHighlight(this.selectedIndex, true);
    }
    emitChange(this, isUserAction);
  }
}

export class NumInput extends StepperInput {
  constructor(initialValue = 0, min = 0, max = 999, stepMode = 'linear', size) {
    super();
    this._value = Number(initialValue);
    this._min = Number(min);
    this._max = Number(max);
    this.stepMode = stepMode;
    this.initStepper('remove', 'Decrease', 'add', 'Increase', size, () => this.step(-1), () => this.step(1));
    if (this.centerEl) this.centerEl.textContent = formatThousands(this._value);
    this.updateButtonStates();
  }

  updateButtonStates() {
    if (this.leftBtn) this.leftBtn.disabled = this._value <= this.min;
    if (this.rightBtn) this.rightBtn.disabled = this._value >= this.max;
  }

  step(dir = 1) {
    const next = this.stepMode === 'pow2'
      ? (dir > 0 ? getNextPow2(this._value) : getPrevPow2(this._value))
      : this._value + dir;
    this.setValueInternal(next, true);
  }

  get min() { return this._min ?? 0; }
  set min(val) { this._min = Number(val); this.updateButtonStates(); }
  get max() { return this._max ?? 999; }
  set max(val) { this._max = Number(val); this.updateButtonStates(); }
  get value() { return this._value; }
  set value(val) { this.setValueInternal(val, false); }

  setValueInternal(val, isUserAction = false) {
    if (typeof val === 'string') val = val.replace(/\s+/g, '');
    this._value = clamp(Number(val), this.min, this.max);
    if (this.centerEl) this.centerEl.textContent = formatThousands(this._value);
    this.updateButtonStates();
    emitChange(this, isUserAction);
  }
}

class BadgeInput extends HTMLElement {
  constructor() {
    super();

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.className = 'ctrl-input';

    this.badgeEl = document.createElement('span');
    this.badgeEl.className = 'ctrl-badge';

    this.append(this.inputEl, this.badgeEl);
  }

  connectedCallback() {
    const placeholder = this.getAttribute('placeholder') ?? '';
    const label = this.getAttribute('label') ?? placeholder;
    const badgeAttr = this.getAttribute('badge');
    if (placeholder) this.inputEl.placeholder = placeholder;
    if (label) this.inputEl.setAttribute('aria-label', label);
    if (badgeAttr != null) this.badge = badgeAttr;
  }

  get value() { return this.inputEl.value; }
  set value(val) { this.inputEl.value = val ?? ''; }

  get badge() { return this.badgeEl.textContent; }
  set badge(text) {
    this.badgeEl.textContent = String(text ?? '');
  }

  focus() { this.inputEl.focus(); }
  select() { this.inputEl.select(); }
}

export class TabInput extends FormControl {
  constructor(optionsList = [], initialValue = null) {
    super();
    this.setAttribute('role', 'tablist');
    this.options = [];
    this.tabEls = [];
    this._value = '';
    this.setOptions(optionsList, initialValue);

    this.addEventListener('click', (e) => {
      if (this.disabled) return;
      const btn = e.target.closest('.ui-tab');
      if (!btn || !this.contains(btn)) return;
      e.stopPropagation();
      this.setValueInternal(btn.dataset.value, true);
    });

    this.addEventListener('keydown', (e) => {
      if (this.disabled || this.options.length === 0) return;
      const k = e.key.toUpperCase();
      if (k !== 'ARROWLEFT' && k !== 'ARROWRIGHT' && k !== 'HOME' && k !== 'END') return;
      e.preventDefault();
      e.stopPropagation();
      const len = this.options.length;
      const curIdx = Math.max(0, this.options.findIndex((o) => o.value === this._value));
      let nextIdx = curIdx;
      if (k === 'ARROWRIGHT') nextIdx = (curIdx + 1) % len;
      else if (k === 'ARROWLEFT') nextIdx = (curIdx - 1 + len) % len;
      else if (k === 'HOME') nextIdx = 0;
      else if (k === 'END') nextIdx = len - 1;
      this.setValueInternal(this.options[nextIdx].value, true);
      this.tabEls[nextIdx]?.focus();
    });
  }

  get disabled() { return super.disabled; }
  set disabled(val) {
    const isDisabled = Boolean(val);
    this.toggleAttribute('disabled', isDisabled);
    if (isDisabled) this.setAttribute('aria-disabled', 'true');
    else this.removeAttribute('aria-disabled');
    this.tabEls.forEach((btn) => { btn.disabled = isDisabled; });
  }

  setOptions(optionsList = [], initialValue = undefined) {
    this.options = optionsList.map((opt) =>
      typeof opt === 'object' && opt !== null
        ? { value: String(opt.value ?? opt.id ?? ''), label: String(opt.label ?? opt.value ?? '') }
        : { value: String(opt), label: String(opt) }
    );
    this.innerHTML = '';
    const isDisabled = this.disabled;
    this.tabEls = this.options.map((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-tab';
      btn.setAttribute('role', 'tab');
      btn.dataset.value = opt.value;
      btn.textContent = opt.label;
      btn.disabled = isDisabled;
      this.appendChild(btn);
      return btn;
    });
    const target = initialValue !== undefined ? initialValue : this._value;
    const match = this.options.find((o) => o.value === String(target));
    this._value = match ? match.value : (this.options[0]?.value ?? '');
    this.render();
  }

  render() {
    this.tabEls.forEach((btn, idx) => {
      const opt = this.options[idx];
      const isSelected = Boolean(opt && opt.value === this._value);
      btn.setAttribute('aria-selected', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      btn.classList.toggle('is-active', isSelected);
    });
  }

  get value() { return this._value; }
  set value(val) { this.setValueInternal(val, false); }

  setValueInternal(val, isUserAction = false) {
    const strVal = String(val);
    if (!this.options.some((o) => o.value === strVal)) return;
    const changed = this._value !== strVal;
    this._value = strVal;
    this.render();
    if (changed) emitChange(this, isUserAction);
  }
}

defineEl('ui-button', UiButton);
defineEl('ui-list', ListInput);
defineEl('ui-num', NumInput);
defineEl('ui-input', BadgeInput);
defineEl('ui-tabs', TabInput);

