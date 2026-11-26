/**
 * @file app/js/Control.js
 * Centralized interactive form controls:
 * - <ui-bool> (BoolInput): Accessible switch toggle
 * - <ui-list> (ListInput): Option stepper with dropdown picker
 * - <ui-num>  (NumInput):  Numeric stepper (linear or pow2, supports size="sm")
 * - <ui-input> (BadgeInput): Text input with optional inline right-aligned status/count badge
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
  owner?.classList.remove('dropdown-open');
  owner?.setAttribute('aria-expanded', 'false');
}

export class BoolInput extends HTMLElement {
  constructor(initialValue = false) {
    super();
    this._value = Boolean(initialValue);
    this.setAttribute('tabindex', '0');
    this.setAttribute('role', 'switch');
    this.innerHTML = '<div class="toggle-track"><div class="toggle-thumb"></div></div>';
    this.render();

    this.addEventListener('click', (e) => {
      if (this.disabled) { e.preventDefault(); e.stopPropagation(); return; }
      this.focus();
      this.setValueInternal(!this._value, true);
    });
    this.addEventListener('keydown', (e) => {
      if (this.disabled) return;
      const k = e.key.toUpperCase();
      if (k === ' ' || k === 'ENTER' || k === 'ARROWLEFT' || k === 'ARROWRIGHT') {
        e.preventDefault();
        this.setValueInternal(!this._value, true);
      }
    });
  }

  render() {
    this.setAttribute('aria-checked', String(this._value));
    this.classList.toggle('checked', this._value);
  }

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

  get value() { return this._value; }
  set value(val) { this.setValueInternal(val, false); }

  setValueInternal(val, isUserAction = false) {
    this._value = Boolean(val);
    this.render();
    emitChange(this, isUserAction);
  }
}

class StepperInput extends HTMLElement {
  initStepper(leftIcon, leftLabel, rightIcon, rightLabel, size, onPrev, onNext) {
    if (size) this.setAttribute('size', size);
    this.setAttribute('tabindex', '0');
    this.leftBtn = new Glyph(leftIcon, { title: leftLabel, tabIndex: -1, size });
    this.centerEl = document.createElement('span');
    this.centerEl.className = 'truncate';
    this.rightBtn = new Glyph(rightIcon, { title: rightLabel, tabIndex: -1, size });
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

  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(val) {
    const isDisabled = Boolean(val);
    this.toggleAttribute('disabled', isDisabled);
    if (this.leftBtn) this.leftBtn.disabled = isDisabled;
    if (this.rightBtn) this.rightBtn.disabled = isDisabled;
    if (isDisabled) {
      this.setAttribute('aria-disabled', 'true');
      this.removeAttribute('tabindex');
    } else {
      this.removeAttribute('aria-disabled');
      this.setAttribute('tabindex', '0');
    }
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
      item.classList.toggle('selected', isSelected);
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

    this.classList.add('dropdown-open');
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
        const isSelected = idx === this.selectedIndex;
        el.classList.toggle('selected', isSelected);
        el.setAttribute('aria-selected', String(isSelected));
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
    this.classList.add('ctrl-box');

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
    const str = String(text ?? '');
    this.badgeEl.textContent = str;
    this.inputEl.classList.toggle('has-badge', str.length > 0);
  }

  focus() { this.inputEl.focus(); }
  select() { this.inputEl.select(); }
}

export class TagInput extends HTMLElement {
  constructor(optionsList = [], initialValue = []) {
    super();
    this.options = optionsList.map(opt =>
      typeof opt === 'object' && opt !== null
        ? { value: String(opt.value ?? opt.id ?? ''), get label() { return String(opt.label ?? opt.value ?? ''); } }
        : { value: String(opt), label: String(opt) }
    );
    this._selected = new Set(Array.isArray(initialValue) ? initialValue.map(String) : []);
    this.activeIndex = 0;

    this.setAttribute('tabindex', '0');
    this.setAttribute('role', 'listbox');
    this.setAttribute('aria-multiselectable', 'true');

    this.tagEls = this.options.map((opt, idx) => {
      const tag = document.createElement('span');
      tag.className = 'ui-tag';
      tag.setAttribute('role', 'option');
      tag.dataset.idx = String(idx);
      tag.textContent = opt.label;
      this.appendChild(tag);
      return tag;
    });
    this.render();

    this.addEventListener('click', (e) => {
      const tag = e.target.closest('.ui-tag');
      if (!tag) return;
      e.stopPropagation();
      this.activeIndex = parseInt(tag.dataset.idx, 10);
      this.focus();
      this.toggleTag(this.options[this.activeIndex].value, true);
    });

    this.addEventListener('keydown', (e) => {
      const len = this.options.length;
      if (len === 0) return;
      const k = e.key.toUpperCase();
      if (k === 'ARROWRIGHT' || k === 'ARROWDOWN' || k === 'ARROWLEFT' || k === 'ARROWUP') {
        e.preventDefault();
        e.stopPropagation();
        const delta = (k === 'ARROWRIGHT' || k === 'ARROWDOWN') ? 1 : -1;
        this.activeIndex = ((this.activeIndex + delta) % len + len) % len;
        this.render();
        this.tagEls[this.activeIndex].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } else if (k === 'ENTER' || k === ' ') {
        e.preventDefault();
        e.stopPropagation();
        const activeOpt = this.options[this.activeIndex];
        if (activeOpt) this.toggleTag(activeOpt.value, true);
      }
    });
  }

  toggleTag(val, isUserAction = false) {
    const key = String(val);
    if (this._selected.has(key)) this._selected.delete(key);
    else this._selected.add(key);
    this.render();
    emitChange(this, isUserAction);
  }

  render() {
    this.tagEls.forEach((tag, idx) => {
      const opt = this.options[idx];
      const isSelected = Boolean(opt && this._selected.has(opt.value));
      if (opt && tag.textContent !== opt.label) tag.textContent = opt.label;
      tag.classList.toggle('selected', isSelected);
      tag.classList.toggle('focused', idx === this.activeIndex);
      tag.setAttribute('aria-selected', String(isSelected));
    });
  }

  get value() {
    return this.options.filter(o => this._selected.has(o.value)).map(o => o.value);
  }

  set value(val) {
    this._selected = new Set(Array.isArray(val) ? val.map(String) : []);
    this.render();
  }
}

defineEl('ui-bool', BoolInput);
defineEl('ui-list', ListInput);
defineEl('ui-num', NumInput);
defineEl('ui-input', BadgeInput);
defineEl('ui-tags', TagInput);

