/**
 * @file app/js/SideDrawer.js
 * Shared base class and live instance registry for right-hand side drawers
 * (<ui-macro-pane>, <ui-file-info-pane>, <ui-filter-pane>).
 */

import { bindOverlayKeys, getFocusableElements } from './utils.js';
import './Glyph.js';

export class SideDrawerPane extends HTMLElement {
  static instances = new Set();

  static get active() {
    for (const pane of SideDrawerPane.instances) {
      if (pane.isOpen) return pane;
    }
    return null;
  }

  static notify(hook, ...args) {
    for (const pane of SideDrawerPane.instances) {
      pane[hook]?.(...args);
    }
  }

  constructor() {
    super();
    this._initialized = false;
  }

  connectedCallback() {
    SideDrawerPane.instances.add(this);
    this.classList.add('side-drawer');
    this.init();
  }

  disconnectedCallback() {
    SideDrawerPane.instances.delete(this);
  }

  get isOpen() { return this.hasAttribute('open'); }

  renderShell(ariaLabel, actionsHtml, bodyHtml) {
    SideDrawerPane.instances.add(this);
    this.setAttribute('role', 'region');
    this.setAttribute('aria-label', ariaLabel);
    this.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-header-left">
          <ui-glyph icon="arrow_left" class="back-btn" title="Back" hidden></ui-glyph>
          <span class="drawer-title truncate"></span>
          <span class="ui-badge" hidden>0</span>
        </div>
        <div class="btn-group">
          ${actionsHtml}
          <ui-glyph icon="off" variant="reject" class="close-btn" title="Close"></ui-glyph>
        </div>
      </div>
      <div class="drawer-content scroll">${bodyHtml}</div>
    `;
    this.contentContainer = this.querySelector('.drawer-content');
    this.titleEl = this.querySelector('.drawer-title');
    this.countBadge = this.querySelector('.ui-badge');
    this.backBtn = this.querySelector('.back-btn');
    this.closeBtn = this.querySelector('.close-btn');
    this.backBtn.addEventListener('click', () => this.handleBack());
    this.closeBtn.addEventListener('click', () => this.close());
    // Drawers trap Escape (step back) and Tab (cycle visible controls) while focused, leaving global shortcuts intact.
    bindOverlayKeys(this, {
      onEscape: () => this.handleBack(),
      getFocusables: () => this.getFocusableElements(),
      resumeOnMouseDown: true,
      scrollContainer: () => this.contentContainer,
    });
  }

  getFocusableElements() {
    return getFocusableElements(this);
  }

  updateHeader({ title, showBack = false, badgeCount = null, showBadge = false }) {
    this.backBtn.hidden = !showBack;
    if (this.titleEl && title !== undefined) this.titleEl.textContent = title;
    this.updateBadge(badgeCount, showBadge);
  }

  updateBadge(count, visible) {
    if (visible && count !== null && count !== undefined) {
      this.countBadge.textContent = count;
    }
    this.countBadge.hidden = !visible;
  }

  show() {
    this.init();
    const current = SideDrawerPane.active;
    if (current && current !== this) current.close();
    this.toggleAttribute('open', true);
  }

  close() {
    this.init();
    this.toggleAttribute('open', false);
  }

  handleBack() {
    this.close();
  }
}
