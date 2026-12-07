/**
 * @file app/js/RecentFilesPane.js
 * Recent Files side drawer (<ui-recent-files-pane>) built on SideDrawerPane.
 * Splits history into Local (FileSystemFileHandle) and Online (remote URL) views,
 * with pinning, sorting (date/name/size/domain), fuzzy search, single removal,
 * and pinned-safe view-level Clear All.
 */

import { getCsvHandle, env, formatShortcut } from './state.js';
import {
  defineEl,
  escapeHtml,
  formatCompactBytes,
  formatThousands,
  fuzzyScore,
  copyToClipboard,
  buildNanoCellLink,
  isImeComposing,
} from './utils.js';
import './Glyph.js';
import { ListInput } from './Control.js';
import { Notification } from './Notification.js';
import { OpenUrlDialog } from './Dialogs.js';
import { SideDrawerPane } from './SideDrawer.js';
import {
  recentFilesStore,
  RECENT_SORT_OPTIONS_LOCAL,
  RECENT_SORT_OPTIONS_ONLINE,
  formatExactTimestamp,
  formatRelativeTime,
} from './RecentFilesStore.js';

const SORT_STORAGE_KEY = 'nanocell_recent_sort';
const SEARCH_THRESHOLD = 5;
const isCtrlH = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toUpperCase() === 'H';

function loadSavedSortPrefs() {
  try {
    const raw = globalThis.localStorage?.getItem(SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        local: ['recent', 'name', 'size'].includes(parsed?.local) ? parsed.local : 'recent',
        online: ['recent', 'domain', 'name', 'size'].includes(parsed?.online) ? parsed.online : 'recent',
      };
    }
  } catch {}
  return { local: 'recent', online: 'recent' };
}

function saveSortPrefs(prefs) {
  try {
    globalThis.localStorage?.setItem(SORT_STORAGE_KEY, JSON.stringify(prefs));
  } catch {}
}

export class RecentFilesPane extends SideDrawerPane {
  constructor() {
    super();
    this.activeView = 'local';
    this._userSelectedView = false;
    this._sortBy = loadSavedSortPrefs();
    this._searchQuery = '';
    this._entries = { local: [], online: [] };
    this._missingIds = new Set();
    this._unsubscribe = null;
    this._renderSeq = 0;
  }

  init() {
    if (this._initialized) return;
    this._initialized = true;

    this.renderShell(
      'Recent Files',
      `<ui-glyph icon="clear" variant="reject" class="recent-clear-btn" hidden title="Clear recent files"></ui-glyph>`,
      `<div class="recent-pane-body"></div>`
    );

    this.clearBtn = this.querySelector('.recent-clear-btn');
    this.bodyEl = this.querySelector('.recent-pane-body');

    // Sticky view switcher, sort toolbar, and search bar above scrollable drawer-content
    this.controlsEl = document.createElement('div');
    this.controlsEl.className = 'recent-controls';
    this.controlsEl.innerHTML = `
      <div class="recent-tabs" role="tablist" aria-label="Recent file sources">
        <button type="button" class="recent-tab" role="tab" data-view="local" aria-selected="true">Local</button>
        <button type="button" class="recent-tab" role="tab" data-view="online" aria-selected="false">Online</button>
      </div>
      <div class="recent-toolbar" hidden>
        <div class="recent-sort-host"></div>
      </div>
      <div class="recent-search-wrap" hidden>
        <input
          type="search"
          class="recent-search-input"
          placeholder="Filter recent files..."
          aria-label="Filter recent files"
          spellcheck="false"
          autocomplete="off"
        />
      </div>
    `;
    this.contentContainer.before(this.controlsEl);

    this.localTabBtn = this.controlsEl.querySelector('[data-view="local"]');
    this.onlineTabBtn = this.controlsEl.querySelector('[data-view="online"]');
    this.toolbarEl = this.controlsEl.querySelector('.recent-toolbar');
    this.sortHostEl = this.controlsEl.querySelector('.recent-sort-host');
    this.searchWrapEl = this.controlsEl.querySelector('.recent-search-wrap');
    this.searchInputEl = this.controlsEl.querySelector('.recent-search-input');

    this.sortInput = new ListInput(RECENT_SORT_OPTIONS_LOCAL, 'sm');
    this.sortInput.value = this._sortBy.local;
    this.sortInput.classList.add('recent-sort-select');
    this.sortInput.setAttribute('aria-label', 'Sort recent files');
    this.sortHostEl.appendChild(this.sortInput);

    this.localTabBtn.addEventListener('click', () => this.switchView('local', true));
    this.onlineTabBtn.addEventListener('click', () => this.switchView('online', true));

    this.sortInput.addEventListener('change', () => {
      const val = this.sortInput.value;
      if (val && this._sortBy[this.activeView] !== val) {
        this._sortBy[this.activeView] = val;
        saveSortPrefs(this._sortBy);
        this.refresh();
      }
    });

    this.searchInputEl.addEventListener('input', () => {
      this._searchQuery = this.searchInputEl.value;
      this._renderActiveList();
    });
    this.searchInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.searchInputEl.value) {
        e.preventDefault();
        e.stopPropagation();
        this._searchQuery = '';
        this.searchInputEl.value = '';
        this._renderActiveList();
      }
    });

    this.clearBtn.onClick = () => this._handleClearAll();

    this.bodyEl.addEventListener('click', (e) => this._handleBodyClick(e));
    this.bodyEl.addEventListener('auxclick', (e) => this._handleBodyAuxClick(e));
    this.bodyEl.addEventListener('keydown', (e) => this._handleBodyKeyDown(e));

    this.addEventListener('keydown', (e) => {
      if (isImeComposing(e)) return;
      if (isCtrlH(e)) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    this._unsubscribe = recentFilesStore.subscribe(() => {
      if (this.isOpen) this.refresh();
    });

    this.updateHeader({ title: 'Recent Files', showBack: false, showBadge: false });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubscribe?.();
    this._unsubscribe = null;
  }

  switchView(view, userInitiated = false) {
    if (view !== 'local' && view !== 'online') return;
    if (userInitiated) this._userSelectedView = true;
    const changed = this.activeView !== view;
    this.activeView = view;
    if (changed) {
      this._searchQuery = '';
      if (this.searchInputEl) this.searchInputEl.value = '';
    }
    this._syncControlsChrome();
    this.refresh();
  }

  open(view = null) {
    this.init();
    document.activeElement?.blur?.();
    if (view === 'local' || view === 'online') {
      this.activeView = view;
      this._userSelectedView = true;
    } else {
      const csvHandle = getCsvHandle();
      if (csvHandle?.remoteUrl) {
        this.activeView = 'online';
      } else if (!this._userSelectedView) {
        this.activeView = 'local';
      }
    }
    this.show();
    this._syncControlsChrome();
    this.refresh();
  }

  toggle(view = null) {
    if (this.isOpen && (!view || view === this.activeView)) {
      this.close();
    } else {
      this.open(view);
    }
  }

  close() {
    this.sortInput?.closeDropdown?.();
    super.close();
  }

  reset() {
    if (this.isOpen) this.refresh();
  }

  syncWithSheet() {
    if (this.isOpen) this.refresh();
  }

  async refresh() {
    if (!this._initialized) return;
    const seq = ++this._renderSeq;
    const [localList, onlineList] = await Promise.all([
      recentFilesStore.list('local', this._sortBy.local),
      recentFilesStore.list('online', this._sortBy.online),
    ]);
    if (seq !== this._renderSeq) return;
    this._entries.local = localList;
    this._entries.online = onlineList;
    this._syncControlsChrome();
    this._renderActiveList();
  }

  _syncControlsChrome() {
    if (!this._initialized) return;
    const isLocal = this.activeView === 'local';
    this.localTabBtn.setAttribute('aria-selected', String(isLocal));
    this.onlineTabBtn.setAttribute('aria-selected', String(!isLocal));
    this.localTabBtn.classList.toggle('is-active', isLocal);
    this.onlineTabBtn.classList.toggle('is-active', !isLocal);

    const totalCount = this._entries.local.length + this._entries.online.length;
    const activeList = this._entries[this.activeView];
    const activeCount = activeList.length;
    this.updateHeader({
      title: 'Recent Files',
      showBack: false,
      showBadge: false,
    });

    const desiredOpts = isLocal ? RECENT_SORT_OPTIONS_LOCAL : RECENT_SORT_OPTIONS_ONLINE;
    const currentKey = desiredOpts.map((o) => o.value).join(',');
    if (this._lastSortOptKey !== currentKey) {
      this._lastSortOptKey = currentKey;
      this.sortInput.setOptions(desiredOpts);
    }
    const desiredSort = this._sortBy[this.activeView] || 'recent';
    if (this.sortInput.value !== desiredSort) {
      this.sortInput.value = desiredSort;
    }

    this.toolbarEl.hidden = activeCount === 0;
    const showSearch = activeCount > SEARCH_THRESHOLD;
    this.searchWrapEl.hidden = !showSearch;
    if (!showSearch && this._searchQuery) {
      this._searchQuery = '';
      this.searchInputEl.value = '';
    }

    this.clearBtn.hidden = totalCount === 0;
    this.clearBtn.label = 'Clear all recent files';
  }

  _isEntryActive(entry) {
    const csvHandle = getCsvHandle();
    if (!csvHandle) return false;
    if (csvHandle._recentEntryId && csvHandle._recentEntryId === entry.id) return true;
    if (entry.kind === 'online' && csvHandle.remoteUrl && entry.url === csvHandle.remoteUrl) return true;
    return false;
  }

  _getFilteredActiveEntries() {
    const list = this._entries[this.activeView] || [];
    const query = this._searchQuery.trim();
    if (!query) return list;

    return list
      .map((entry) => {
        const nameScore = fuzzyScore(query, entry.name || '');
        const hostScore = entry.host ? fuzzyScore(query, entry.host) * 0.9 : 0;
        const urlScore = entry.url ? fuzzyScore(query, entry.url) * 0.75 : 0;
        return { entry, score: Math.max(nameScore, hostScore, urlScore) };
      })
      .filter((item) => item.score > 0)
      .map((item) => item.entry);
  }

  _buildCardHoverTitle(entry) {
    const lines = [entry.name];
    if (entry.kind === 'online' && entry.url) {
      lines.push(entry.url);
    }
    const exact = formatExactTimestamp(entry.lastOpenedAt);
    const rel = formatRelativeTime(entry.lastOpenedAt);
    if (exact) {
      lines.push(`Last opened: ${exact}${rel ? ` (${rel})` : ''}`);
    }
    if (this._missingIds.has(entry.id)) {
      lines.push('File was moved or deleted on disk.');
    }
    return lines.join('\n');
  }

  _formatMetaParts(entry) {
    const parts = [];
    if (typeof entry.size === 'number' && Number.isFinite(entry.size)) {
      parts.push(formatCompactBytes(entry.size));
    }
    if (typeof entry.cols === 'number' && entry.cols > 0) {
      if (typeof entry.rows === 'number' && entry.rows > 0) {
        parts.push(`${formatThousands(entry.cols)} × ${formatThousands(entry.rows)}`);
      } else if (entry.isPartial) {
        parts.push(`${formatThousands(entry.cols)} cols · preview`);
      } else {
        parts.push(`${formatThousands(entry.cols)} cols`);
      }
    }
    return parts;
  }

  _renderActiveList() {
    const allInView = this._entries[this.activeView] || [];
    const isLocal = this.activeView === 'local';

    if (allInView.length === 0) {
      if (isLocal) {
        const openKey = formatShortcut({ key: 'O', ctrl: true });
        const desc = env.supportsFileSystemAccess
          ? 'No recent local files yet. Files you open or save will appear here.'
          : 'Local file history requires File System Access (Chrome, Edge, or Brave). Use the Online tab for remote CSV URLs.';
        this.bodyEl.innerHTML = `
          <div class="recent-empty-state">
            <ui-glyph icon="history" variant="static" class="recent-empty-icon"></ui-glyph>
            <p class="recent-empty-text">${escapeHtml(desc)}</p>
            <button type="button" class="drawer-btn recent-empty-cta" data-action="open-local">
              <ui-glyph icon="open" variant="static" size="xs"></ui-glyph>
              <span>Open Local File${openKey ? ` (${escapeHtml(openKey)})` : ''}</span>
            </button>
          </div>
        `;
      } else {
        const urlKey = formatShortcut({ key: 'O', ctrl: true, shift: true });
        this.bodyEl.innerHTML = `
          <div class="recent-empty-state">
            <ui-glyph icon="history" variant="static" class="recent-empty-icon"></ui-glyph>
            <p class="recent-empty-text">No recent online CSVs yet. Open any public CSV URL to access it here.</p>
            <button type="button" class="drawer-btn recent-empty-cta" data-action="open-url">
              <ui-glyph icon="open" variant="static" size="xs"></ui-glyph>
              <span>Open from URL${urlKey ? ` (${escapeHtml(urlKey)})` : ''}</span>
            </button>
          </div>
        `;
      }
      return;
    }

    const filtered = this._getFilteredActiveEntries();
    if (filtered.length === 0) {
      this.bodyEl.innerHTML = `
        <div class="recent-empty-state">
          <p class="recent-empty-text">No recent files match "${escapeHtml(this._searchQuery.trim())}".</p>
          <button type="button" class="drawer-btn-sm recent-empty-cta" data-action="clear-search">Clear filter</button>
        </div>
      `;
      return;
    }

    const cardsHtml = filtered.map((entry) => {
      const isActive = this._isEntryActive(entry);
      const isMissing = this._missingIds.has(entry.id);
      const cls = [
        'recent-file-card',
        entry.pinned ? 'pinned' : '',
        isActive ? 'is-active' : '',
        isMissing ? 'is-missing' : '',
      ].filter(Boolean).join(' ');

      const metaParts = this._formatMetaParts(entry);
      const domain = entry.kind === 'online' ? entry.host : '';
      const hasBottom = metaParts.length > 0 || Boolean(domain);
      const hoverTitle = this._buildCardHoverTitle(entry);
      const pinTitle = entry.pinned ? 'Unpin' : 'Pin to top';

      return `
        <div class="${cls}" role="button" tabindex="0" data-entry-id="${escapeHtml(entry.id)}" title="${escapeHtml(hoverTitle)}">
          <div class="recent-card-top">
            <div class="recent-card-title-wrap">
              <span class="recent-card-name truncate">${escapeHtml(entry.name)}</span>
              ${isActive ? '<span class="recent-pill recent-pill-active">Active</span>' : ''}
              ${isMissing ? '<span class="recent-pill recent-pill-missing">Missing</span>' : ''}
            </div>
            <div class="recent-card-actions">
              <ui-glyph icon="pin" class="recent-pin-btn"${entry.pinned ? ' active' : ''} data-action="pin" title="${pinTitle}"></ui-glyph>
              <ui-glyph icon="off" variant="reject" class="recent-remove-btn" data-action="remove" title="Remove from history"></ui-glyph>
            </div>
          </div>
          ${hasBottom ? `
            <div class="recent-card-bottom">
              ${metaParts.length > 0 ? `<div class="recent-card-meta truncate">${metaParts.map((p) => `<span>${escapeHtml(p)}</span>`).join('<span class="recent-meta-sep">·</span>')}</div>` : ''}
              ${domain ? `<span class="recent-card-domain truncate" role="button" tabindex="0" data-action="copy-url" title="Click to copy URL&#10;${escapeHtml(entry.url || domain)}">${escapeHtml(domain)}</span>` : ''}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    this.bodyEl.innerHTML = `<div class="recent-file-list">${cardsHtml}</div>`;
  }

  _findEntry(id) {
    if (!id) return null;
    return this._entries.local.find((e) => e.id === id)
      || this._entries.online.find((e) => e.id === id)
      || null;
  }

  _handleBodyClick(event) {
    const cta = event.target.closest('[data-action]');
    if (cta) {
      const action = cta.dataset.action;
      if (action === 'open-local') {
        event.stopPropagation();
        getCsvHandle()?.open();
        return;
      }
      if (action === 'open-url') {
        event.stopPropagation();
        OpenUrlDialog.show();
        return;
      }
      if (action === 'clear-search') {
        event.stopPropagation();
        this._searchQuery = '';
        if (this.searchInputEl) this.searchInputEl.value = '';
        this._renderActiveList();
        return;
      }
      const card = cta.closest('.recent-file-card[data-entry-id]');
      const entry = this._findEntry(card?.dataset.entryId);
      if (!entry) return;
      event.stopPropagation();
      if (action === 'pin') {
        recentFilesStore.togglePin(entry.id);
      } else if (action === 'remove') {
        this._missingIds.delete(entry.id);
        recentFilesStore.remove(entry.id);
      } else if (action === 'copy-url' && entry.url) {
        this._copyEntryUrl(entry.url);
      }
      return;
    }

    const card = event.target.closest('.recent-file-card[data-entry-id]');
    if (!card) return;
    const entry = this._findEntry(card.dataset.entryId);
    if (!entry) return;

    if (entry.kind === 'online' && (event.ctrlKey || event.metaKey)) {
      this._openOnlineInNewTab(entry);
      return;
    }
    this._openEntry(entry);
  }

  _handleBodyAuxClick(event) {
    if (event.button !== 1) return;
    const card = event.target.closest('.recent-file-card[data-entry-id]');
    if (!card) return;
    const entry = this._findEntry(card.dataset.entryId);
    if (entry?.kind === 'online' && entry.url) {
      event.preventDefault();
      this._openOnlineInNewTab(entry);
    }
  }

  _handleBodyKeyDown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const copyDomain = event.target.closest('.recent-card-domain[data-action="copy-url"]');
    if (copyDomain) {
      const card = copyDomain.closest('.recent-file-card[data-entry-id]');
      const entry = this._findEntry(card?.dataset.entryId);
      if (!entry?.url) return;
      event.preventDefault();
      event.stopPropagation();
      this._copyEntryUrl(entry.url);
      return;
    }
    const card = event.target.closest('.recent-file-card[data-entry-id]');
    if (!card || event.target !== card) return;
    event.preventDefault();
    const entry = this._findEntry(card.dataset.entryId);
    if (!entry) return;
    if (entry.kind === 'online' && (event.ctrlKey || event.metaKey)) {
      this._openOnlineInNewTab(entry);
    } else {
      this._openEntry(entry);
    }
  }

  async _copyEntryUrl(url) {
    if (await copyToClipboard(url)) {
      Notification.quick('Copied URL to clipboard');
    } else {
      Notification.warning('Clipboard copy was blocked by the browser.', 'Clipboard');
    }
  }

  _openOnlineInNewTab(entry) {
    if (!entry?.url) return;
    const link = buildNanoCellLink(entry.url, globalThis.location?.origin);
    globalThis.open?.(link, '_blank', 'noopener');
  }

  async _openEntry(entry) {
    const csvHandle = getCsvHandle();
    if (!csvHandle || csvHandle._warnIfSaving?.()) return;

    if (entry.kind === 'online') {
      if (!entry.url) return;
      csvHandle.loadUrl(entry.url, false, { updateLocation: true });
      if (env.isMobile) this.close();
      return;
    }

    await this._openLocalEntry(entry, csvHandle);
  }

  async _ensureHandleReadPermission(handle) {
    if (typeof handle.queryPermission === 'function') {
      try {
        if (await handle.queryPermission({ mode: 'read' }) === 'granted') return true;
      } catch {}
    }
    if (typeof handle.requestPermission === 'function') {
      try {
        return await handle.requestPermission({ mode: 'read' }) === 'granted';
      } catch {
        return false;
      }
    }
    return true;
  }

  async _openLocalEntry(entry, csvHandle) {
    const handle = entry.handle;
    if (!handle || typeof handle.getFile !== 'function') {
      this._missingIds.add(entry.id);
      this._renderActiveList();
      Notification.warning(`"${entry.name}" cannot be reopened in this browser.`, 'Unavailable');
      return;
    }

    // Request read permission directly inside user gesture before any async confirm dialog
    const granted = await this._ensureHandleReadPermission(handle);
    if (!granted) {
      Notification.warning(`Permission is needed to reopen "${entry.name}".`, 'Permission Denied');
      return;
    }

    let file;
    try {
      file = await handle.getFile();
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        this._missingIds.add(entry.id);
        this._renderActiveList();
        Notification.warning(`"${entry.name}" was moved or deleted on disk.`, 'File Not Found');
        return;
      }
      if (err?.name === 'NotAllowedError') {
        Notification.warning(`Permission is needed to reopen "${entry.name}".`, 'Permission Denied');
        return;
      }
      console.error('Failed to reopen local file:', err);
      Notification.error(err?.message || `Could not reopen "${entry.name}".`);
      return;
    }

    this._missingIds.delete(entry.id);
    csvHandle.loadFile(file, handle, false);
    if (env.isMobile) this.close();
  }

  async _handleClearAll() {
    if (this._entries.local.length + this._entries.online.length === 0) return;
    this._missingIds.clear();
    await recentFilesStore.clearAll();
    Notification.quick('Cleared all recent files');
  }
}

defineEl('ui-recent-files-pane', RecentFilesPane);
