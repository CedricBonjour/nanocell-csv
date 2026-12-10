/**
 * @file app/js/RecentFilesStore.js
 * Persistent Recent Files store backed by IndexedDB (with graceful in-memory
 * fallback when IndexedDB is unavailable) and BroadcastChannel multi-tab sync.
 *
 * - Local entries persist Chromium FileSystemFileHandle references directly
 *   (handle-only: zero file-byte duplication, works for multi-GB files).
 * - Online entries persist normalized remote CSV URLs and metadata.
 */

export const RECENT_DB_NAME = 'nanocell-recent-files';
export const RECENT_STORE_NAME = 'entries';
export const RECENT_CHANNEL_NAME = 'nanocell-recent-files';
export const MAX_UNPINNED_PER_VIEW = 30;

export const RECENT_SORT_OPTIONS_LOCAL = [
  { value: 'recent', label: 'Last opened' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'size', label: 'Size' },
];

export const RECENT_SORT_OPTIONS_ONLINE = [
  { value: 'recent', label: 'Last opened' },
  { value: 'domain', label: 'Domain (A–Z)' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'size', label: 'Size' },
];

function generateId(prefix) {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return `${prefix}:${globalThis.crypto.randomUUID()}`;
    }
  } catch {}
  return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function extractHost(rawUrl) {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function formatExactTimestamp(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatRelativeTime(ts, now = Date.now()) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  return `${Math.floor(diffMonths / 12)}y ago`;
}

export function sortRecentEntries(entries, sortBy = 'recent') {
  const list = Array.isArray(entries) ? [...entries] : [];
  list.sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;

    const aTime = Number(a.lastOpenedAt) || 0;
    const bTime = Number(b.lastOpenedAt) || 0;
    const aName = String(a.name || '');
    const bName = String(b.name || '');

    if (sortBy === 'name') {
      const cmp = aName.localeCompare(bName, undefined, { sensitivity: 'base', numeric: true });
      return cmp !== 0 ? cmp : (bTime - aTime);
    }
    if (sortBy === 'size') {
      const aSize = typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : -1;
      const bSize = typeof b.size === 'number' && Number.isFinite(b.size) ? b.size : -1;
      if (bSize !== aSize) return bSize - aSize;
      return bTime - aTime;
    }
    if (sortBy === 'domain') {
      const aHost = String(a.host || '');
      const bHost = String(b.host || '');
      if (!aHost && bHost) return 1;
      if (aHost && !bHost) return -1;
      const hostCmp = aHost.localeCompare(bHost, undefined, { sensitivity: 'base' });
      if (hostCmp !== 0) return hostCmp;
      const nameCmp = aName.localeCompare(bName, undefined, { sensitivity: 'base', numeric: true });
      return nameCmp !== 0 ? nameCmp : (bTime - aTime);
    }
    return bTime - aTime;
  });
  return list;
}

function normalizeNullableInt(val) {
  return (typeof val === 'number' && Number.isFinite(val) && val >= 0) ? Math.floor(val) : null;
}

export function createRecentFilesStore(options = {}) {
  const idbFactory = options.indexedDB !== undefined ? options.indexedDB : (globalThis.indexedDB ?? null);
  const BC = options.BroadcastChannel !== undefined ? options.BroadcastChannel : (globalThis.BroadcastChannel ?? null);
  const maxUnpinned = Math.max(1, Number(options.maxUnpinned) || MAX_UNPINNED_PER_VIEW);

  let dbPromise = null;
  let memoryFallback = !idbFactory ? new Map() : null;
  const listeners = new Set();
  let channel = null;

  function ensureChannel() {
    if (channel || typeof BC !== 'function') return channel;
    try {
      channel = new BC(RECENT_CHANNEL_NAME);
      channel.unref?.();
      channel.onmessage = (event) => {
        if (event?.data?.type === 'changed') notifyLocal();
      };
    } catch {
      channel = null;
    }
    return channel;
  }

  function closeChannelIfUnused() {
    if (listeners.size === 0 && channel) {
      try { channel.close?.(); } catch {}
      channel = null;
    }
  }

  function notifyLocal() {
    for (const fn of listeners) {
      try { fn(); } catch (err) { console.error('RecentFilesStore listener error:', err); }
    }
  }

  function notifyAll() {
    notifyLocal();
    if (channel) {
      try { channel.postMessage({ type: 'changed' }); } catch {}
    } else if (typeof BC === 'function') {
      try {
        const temp = new BC(RECENT_CHANNEL_NAME);
        temp.postMessage({ type: 'changed' });
        temp.close?.();
      } catch {}
    }
  }

  function openDb() {
    if (memoryFallback) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      try {
        const req = idbFactory.open(RECENT_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(RECENT_STORE_NAME)) {
            const store = db.createObjectStore(RECENT_STORE_NAME, { keyPath: 'id' });
            store.createIndex('kind', 'kind', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            try { db.close(); } catch {}
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          memoryFallback = new Map();
          resolve(null);
        };
        req.onblocked = () => {
          memoryFallback = new Map();
          resolve(null);
        };
      } catch {
        memoryFallback = new Map();
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function idbGetAll() {
    const db = await openDb();
    if (!db) return Array.from(memoryFallback.values()).map((e) => ({ ...e }));
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, 'readonly');
        const req = tx.objectStore(RECENT_STORE_NAME).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function idbGet(id) {
    const db = await openDb();
    if (!db) {
      const hit = memoryFallback.get(id);
      return hit ? { ...hit } : null;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, 'readonly');
        const req = tx.objectStore(RECENT_STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbPut(entry) {
    const db = await openDb();
    if (!db) {
      memoryFallback.set(entry.id, { ...entry });
      return true;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, 'readwrite');
        tx.objectStore(RECENT_STORE_NAME).put(entry);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function idbDeleteMany(ids) {
    if (!ids.length) return true;
    const db = await openDb();
    if (!db) {
      for (const id of ids) memoryFallback.delete(id);
      return true;
    }
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(RECENT_STORE_NAME);
        for (const id of ids) store.delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function pruneView(kind) {
    const all = await idbGetAll();
    const unpinned = all
      .filter((e) => e.kind === kind && !e.pinned)
      .sort((a, b) => (Number(b.lastOpenedAt) || 0) - (Number(a.lastOpenedAt) || 0));
    if (unpinned.length <= maxUnpinned) return;
    const toDelete = unpinned.slice(maxUnpinned).map((e) => e.id);
    await idbDeleteMany(toDelete);
  }

  async function findLocalEntryByHandle(handle) {
    if (!handle) return null;
    const all = await idbGetAll();
    const localEntries = all.filter((e) => e.kind === 'local' && e.handle);
    for (const entry of localEntries) {
      if (entry.handle === handle) return entry;
      if (typeof entry.handle?.isSameEntry === 'function') {
        try {
          if (await entry.handle.isSameEntry(handle)) return entry;
        } catch {}
      }
    }
    return null;
  }

  async function list(kind = null, sortBy = 'recent') {
    const all = await idbGetAll();
    const filtered = kind ? all.filter((e) => e.kind === kind) : all;
    return sortRecentEntries(filtered, sortBy);
  }

  async function recordLocal({ handle = null, file = null, name = '', size = null, cols = null, rows = null, isPartial = false, now = Date.now() } = {}) {
    // Handle-only policy (Option B): only persist local files backed by a FileSystemFileHandle
    if (!handle || typeof handle.getFile !== 'function') return null;

    const existing = await findLocalEntryByHandle(handle);
    const resolvedName = String(name || file?.name || handle.name || existing?.name || 'untitled.csv').trim();
    const resolvedSize = normalizeNullableInt(size ?? file?.size ?? existing?.size ?? null);
    const resolvedCols = normalizeNullableInt(cols ?? existing?.cols ?? null);
    const resolvedRows = isPartial ? null : normalizeNullableInt(rows ?? existing?.rows ?? null);

    const entry = {
      id: existing ? existing.id : generateId('local'),
      kind: 'local',
      name: resolvedName,
      size: resolvedSize,
      cols: resolvedCols,
      rows: resolvedRows,
      isPartial: Boolean(isPartial),
      lastOpenedAt: now,
      pinned: Boolean(existing?.pinned),
      pinnedAt: existing?.pinned ? (existing.pinnedAt ?? now) : null,
      handle,
      url: null,
      originalUrl: null,
      host: null,
    };

    const ok = await idbPut(entry);
    if (!ok) return null;
    await pruneView('local');
    notifyAll();
    return entry;
  }

  async function recordOnline({ url, originalUrl = null, name = '', size = null, cols = null, rows = null, isPartial = false, now = Date.now() } = {}) {
    if (!url || !/^https?:\/\//i.test(String(url))) return null;
    const id = `online:${url}`;
    const existing = await idbGet(id);
    const host = extractHost(url);
    const resolvedName = String(name || existing?.name || 'remote.csv').trim();
    const resolvedSize = normalizeNullableInt(size ?? existing?.size ?? null);
    const resolvedCols = normalizeNullableInt(cols ?? existing?.cols ?? null);
    const resolvedRows = isPartial ? null : normalizeNullableInt(rows ?? existing?.rows ?? null);

    const entry = {
      id,
      kind: 'online',
      name: resolvedName,
      size: resolvedSize,
      cols: resolvedCols,
      rows: resolvedRows,
      isPartial: Boolean(isPartial),
      lastOpenedAt: now,
      pinned: Boolean(existing?.pinned),
      pinnedAt: existing?.pinned ? (existing.pinnedAt ?? now) : null,
      handle: null,
      url,
      originalUrl: originalUrl || existing?.originalUrl || url,
      host,
    };

    const ok = await idbPut(entry);
    if (!ok) return null;
    await pruneView('online');
    notifyAll();
    return entry;
  }

  async function patchMetadata(id, patch = {}) {
    if (!id) return null;
    const existing = await idbGet(id);
    if (!existing) return null;

    const nextPartial = patch.isPartial !== undefined ? Boolean(patch.isPartial) : Boolean(existing.isPartial);
    const updated = {
      ...existing,
      ...(patch.name ? { name: String(patch.name).trim() } : {}),
      ...(patch.size !== undefined ? { size: normalizeNullableInt(patch.size) } : {}),
      ...(patch.cols !== undefined ? { cols: normalizeNullableInt(patch.cols) } : {}),
      ...(patch.rows !== undefined ? { rows: nextPartial ? null : normalizeNullableInt(patch.rows) } : (nextPartial ? { rows: null } : {})),
      isPartial: nextPartial,
      ...(patch.touchLastOpened ? { lastOpenedAt: patch.now ?? Date.now() } : {}),
    };

    const ok = await idbPut(updated);
    if (!ok) return null;
    notifyAll();
    return updated;
  }

  async function togglePin(id) {
    if (!id) return null;
    const existing = await idbGet(id);
    if (!existing) return null;
    const pinned = !existing.pinned;
    const updated = {
      ...existing,
      pinned,
      pinnedAt: pinned ? Date.now() : null,
    };
    const ok = await idbPut(updated);
    if (!ok) return null;
    if (!pinned) await pruneView(existing.kind);
    notifyAll();
    return updated;
  }

  async function remove(id) {
    if (!id) return false;
    const ok = await idbDeleteMany([id]);
    if (ok) notifyAll();
    return ok;
  }

  async function clearView(kind, { includePinned = false } = {}) {
    if (kind !== 'local' && kind !== 'online') return { removedCount: 0, keptPinnedCount: 0 };
    const all = await idbGetAll();
    const inView = all.filter((e) => e.kind === kind);
    const toRemove = inView.filter((e) => includePinned || !e.pinned);
    const keptPinnedCount = inView.length - toRemove.length;
    if (toRemove.length > 0) {
      await idbDeleteMany(toRemove.map((e) => e.id));
      notifyAll();
    }
    return { removedCount: toRemove.length, keptPinnedCount };
  }

  async function clearAll({ includePinned = true } = {}) {
    if (!includePinned) {
      const existing = await idbGetAll();
      const toRemove = existing.filter((e) => !e.pinned);
      const keptPinnedCount = existing.length - toRemove.length;
      if (toRemove.length > 0) {
        await idbDeleteMany(toRemove.map((e) => e.id));
        notifyAll();
      }
      return { removedCount: toRemove.length, keptPinnedCount };
    }

    const db = await openDb();
    if (!db) {
      const removedCount = memoryFallback.size;
      if (removedCount > 0) {
        memoryFallback.clear();
        notifyAll();
      }
      return { removedCount, keptPinnedCount: 0 };
    }
    const existing = await idbGetAll();
    if (existing.length === 0) return { removedCount: 0, keptPinnedCount: 0 };
    const ok = await new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, 'readwrite');
        tx.objectStore(RECENT_STORE_NAME).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (ok) notifyAll();
    return { removedCount: ok ? existing.length : 0, keptPinnedCount: 0 };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    ensureChannel();
    return () => {
      listeners.delete(listener);
      closeChannelIfUnused();
    };
  }

  async function closeConnection() {
    if (memoryFallback) memoryFallback.clear();
    const pending = dbPromise;
    dbPromise = null;
    if (pending) {
      try {
        const db = await pending;
        db?.close?.();
      } catch {}
    }
    try { channel?.close?.(); } catch {}
    channel = null;
  }

  function destroy() {
    listeners.clear();
    closeConnection();
  }

  return {
    list,
    recordLocal,
    recordOnline,
    patchMetadata,
    togglePin,
    remove,
    clearView,
    clearAll,
    closeConnection,
    findLocalEntryByHandle,
    subscribe,
    destroy,
  };
}

export const recentFilesStore = createRecentFilesStore();
