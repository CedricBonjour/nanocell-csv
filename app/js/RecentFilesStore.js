/**
 * @file app/js/RecentFilesStore.js
 * Persistent Recent Files store backed by IndexedDB (with graceful in-memory
 * fallback when IndexedDB is unavailable) and BroadcastChannel multi-tab sync.
 *
 * - Local entries persist Chromium FileSystemFileHandle references directly
 *   (handle-only: zero file-byte duplication, works for multi-GB files).
 * - Online entries persist normalized remote CSV URLs and metadata.
 */

import { extractHost } from './utils.js';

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

  async function withStore(mode, idbOp, memOp, fallback) {
    const db = await openDb();
    if (!db) return memOp(memoryFallback);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(RECENT_STORE_NAME, mode);
        const store = tx.objectStore(RECENT_STORE_NAME);
        if (mode === 'readonly') {
          const req = idbOp(store);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(fallback);
        } else {
          idbOp(store);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        }
      } catch {
        resolve(fallback);
      }
    });
  }

  const idbGetAll = () => withStore(
    'readonly',
    (store) => store.getAll(),
    (mem) => Array.from(mem.values()).map((e) => ({ ...e })),
    []
  ).then((res) => (Array.isArray(res) ? res : []));

  const idbGet = (id) => withStore(
    'readonly',
    (store) => store.get(id),
    (mem) => {
      const hit = mem.get(id);
      return hit ? { ...hit } : null;
    },
    null
  ).then((res) => res ?? null);

  const idbPut = (entry) => withStore(
    'readwrite',
    (store) => store.put(entry),
    (mem) => {
      mem.set(entry.id, { ...entry });
      return true;
    },
    false
  );

  const idbDeleteMany = (ids) => (!ids.length ? Promise.resolve(true) : withStore(
    'readwrite',
    (store) => { for (const id of ids) store.delete(id); },
    (mem) => {
      for (const id of ids) mem.delete(id);
      return true;
    },
    false
  ));

  async function pruneView(kind) {
    const all = await idbGetAll();
    const unpinned = all
      .filter((e) => e.kind === kind && !e.pinned)
      .sort((a, b) => (Number(b.lastOpenedAt) || 0) - (Number(a.lastOpenedAt) || 0));
    if (unpinned.length <= maxUnpinned) return;
    await idbDeleteMany(unpinned.slice(maxUnpinned).map((e) => e.id));
  }

  async function findLocalEntryByHandle(handle) {
    if (!handle) return null;
    const all = await idbGetAll();
    for (const entry of all) {
      if (entry.kind !== 'local' || !entry.handle) continue;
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
    return sortRecentEntries(kind ? all.filter((e) => e.kind === kind) : all, sortBy);
  }

  async function saveEntry(kind, existing, fields, now) {
    const isPartial = Boolean(fields.isPartial);
    const entry = {
      id: fields.id,
      kind,
      name: String(fields.name).trim(),
      size: normalizeNullableInt(fields.size ?? existing?.size ?? null),
      cols: normalizeNullableInt(fields.cols ?? existing?.cols ?? null),
      rows: isPartial ? null : normalizeNullableInt(fields.rows ?? existing?.rows ?? null),
      isPartial,
      lastOpenedAt: now,
      pinned: Boolean(existing?.pinned),
      pinnedAt: existing?.pinned ? (existing.pinnedAt ?? now) : null,
      handle: fields.handle ?? null,
      url: fields.url ?? null,
      originalUrl: fields.originalUrl ?? null,
      host: fields.host ?? null,
    };
    if (!(await idbPut(entry))) return null;
    await pruneView(kind);
    notifyAll();
    return entry;
  }

  async function recordLocal({ handle = null, file = null, name = '', size = null, cols = null, rows = null, isPartial = false, now = Date.now() } = {}) {
    // Handle-only policy (Option B): only persist local files backed by a FileSystemFileHandle
    if (!handle || typeof handle.getFile !== 'function') return null;
    const existing = await findLocalEntryByHandle(handle);
    return saveEntry('local', existing, {
      id: existing ? existing.id : generateId('local'),
      name: name || file?.name || handle.name || existing?.name || 'untitled.csv',
      size: size ?? file?.size ?? null,
      cols,
      rows,
      isPartial,
      handle,
    }, now);
  }

  async function recordOnline({ url, originalUrl = null, name = '', size = null, cols = null, rows = null, isPartial = false, now = Date.now() } = {}) {
    if (!url || !/^https?:\/\//i.test(String(url))) return null;
    const id = `online:${url}`;
    const existing = await idbGet(id);
    return saveEntry('online', existing, {
      id,
      name: name || existing?.name || 'remote.csv',
      size,
      cols,
      rows,
      isPartial,
      url,
      originalUrl: originalUrl || existing?.originalUrl || url,
      host: extractHost(url),
    }, now);
  }

  async function togglePin(id) {
    if (!id) return null;
    const existing = await idbGet(id);
    if (!existing) return null;
    const pinned = !existing.pinned;
    const updated = { ...existing, pinned, pinnedAt: pinned ? Date.now() : null };
    if (!(await idbPut(updated))) return null;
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

  async function clearAll({ includePinned = true } = {}) {
    const existing = await idbGetAll();
    if (!includePinned) {
      const toRemove = existing.filter((e) => !e.pinned);
      const keptPinnedCount = existing.length - toRemove.length;
      if (toRemove.length > 0) {
        await idbDeleteMany(toRemove.map((e) => e.id));
        notifyAll();
      }
      return { removedCount: toRemove.length, keptPinnedCount };
    }
    if (existing.length === 0) return { removedCount: 0, keptPinnedCount: 0 };
    const ok = await withStore(
      'readwrite',
      (store) => store.clear(),
      (mem) => {
        mem.clear();
        return true;
      },
      false
    );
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

  return {
    list,
    recordLocal,
    recordOnline,
    togglePin,
    remove,
    clearAll,
    closeConnection,
    findLocalEntryByHandle,
    subscribe,
  };
}

export const recentFilesStore = createRecentFilesStore();
