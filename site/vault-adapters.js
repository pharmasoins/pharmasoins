// Storage and sync adapters for the zero-install Pharmacy Vault.
// All adapters share one contract so the vault engine runs identically over:
//   1. SharedDirectoryAdapter (Chrome/Edge File System Access API on a LAN share or synced folder)
//   2. LanVaultAdapter (optional zero-workstation-install local LAN server + SSE push)
//   3. BrowserOnlyAdapter (IndexedDB fallback)
//   4. MemoryVaultAdapter (deterministic multi-workstation tests)

const MONTH_DIR_RE = /^\d{4}-\d{2}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:enc|json)$/;
const BACKUP_FILE_RE = /^[A-Za-z0-9._-]+\.(?:psbackup\.enc|json)$/;
const HANDLE_DB = 'pharmasoins_vault_handles_v1';
const CACHE_DB = 'pharmasoins_vault_cache_v1';
const BROWSER_DB = 'pharmasoins_vault_browser_v1';
const CHECKPOINT_DB = 'pharmasoins_vault_checkpoints_v1';
const BACKUP_PREFS_PREFIX = 'ps_vault_backup_prefs_v1:';
const BACKUP_SCHEDULES = new Set(['off', 'on-change', 'hourly', 'daily', 'on-lock']);

function assertRelEventPath(relPath) {
  const parts = String(relPath ?? '').split('/');
  if (parts.length !== 2 || !MONTH_DIR_RE.test(parts[0]) || !SAFE_FILE_RE.test(parts[1])) {
    throw new Error('vault-path-invalid');
  }
  return parts;
}

function assertFileName(name) {
  const clean = String(name ?? '');
  if (!SAFE_FILE_RE.test(clean) || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
    throw new Error('vault-path-invalid');
  }
  return clean;
}

function openIdb(dbName, stores) {
  if (typeof globalThis.indexedDB?.open !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const store of stores) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(dbName, store, key) {
  const db = await openIdb(dbName, [store]);
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(dbName, store, key, value) {
  const db = await openIdb(dbName, [store]);
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(dbName, store, key) {
  const db = await openIdb(dbName, [store]);
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbEntries(dbName, store) {
  const db = await openIdb(dbName, [store]);
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(store, 'readonly');
      const objStore = tx.objectStore(store);
      const out = [];
      const req = objStore.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          out.push([cursor.key, cursor.value]);
          cursor.continue();
        } else {
          resolve(out);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function hasDirectoryPickerSupport() {
  return typeof globalThis.showDirectoryPicker === 'function';
}

/**
 * Report whether the File System Access API is available and whether the current browser is
 * Brave (which disables the directory picker behind a flag by default).
 */
export async function detectBrowserFileAccessInfo() {
  const supported = hasDirectoryPickerSupport();
  let isBrave = false;
  try {
    const brave = globalThis.navigator?.brave;
    isBrave = typeof brave?.isBrave === 'function' ? Boolean(await brave.isBrave()) : false;
  } catch {
    isBrave = false;
  }
  return { supported, isBrave };
}

export async function loadSavedDirectoryHandle(slot = 'vault') {
  return idbGet(HANDLE_DB, 'handles', slot);
}

export async function saveDirectoryHandle(handle, slot = 'vault') {
  return idbSet(HANDLE_DB, 'handles', slot, handle);
}

export async function clearSavedDirectoryHandle(slot = 'vault') {
  return idbDelete(HANDLE_DB, 'handles', slot);
}

export async function loadEncryptedCache(vaultId) {
  if (!vaultId) return null;
  return idbGet(CACHE_DB, 'caches', `vault:${vaultId}`);
}

export async function saveEncryptedCache(vaultId, sealed) {
  if (!vaultId || !sealed) return false;
  return idbSet(CACHE_DB, 'caches', `vault:${vaultId}`, sealed);
}

async function ensureDir(rootHandle, segments, create) {
  let current = rootHandle;
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create });
  }
  return current;
}

async function readJsonFromHandle(dirHandle, fileName) {
  try {
    const fileHandle = await dirHandle.getFileHandle(fileName, { create: false });
    const file = await fileHandle.getFile();
    return JSON.parse(await file.text());
  } catch (err) {
    if (err?.name === 'NotFoundError') return null;
    throw err;
  }
}

async function writeJsonToHandle(dirHandle, fileName, obj) {
  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(JSON.stringify(obj));
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Option 1 adapter: Chrome/Edge File System Access API pointed directly at a shared pharmacy folder.
 * UI reads/searches stay fast in memory / local encrypted IndexedDB while the folder receives only
 * immutable ~1 KB encrypted event files and periodic compacted snapshots.
 */
export class SharedDirectoryAdapter {
  constructor(handle) {
    if (!handle) throw new Error('directory-handle-required');
    this.kind = 'directory';
    this.handle = handle;
    this.label = `Dossier local partagé · ${handle.name || 'Pharmasoins'}`;
  }

  async reconnect() {
    if (typeof this.handle.queryPermission !== 'function') return true;
    const opts = { mode: 'readwrite' };
    if ((await this.handle.queryPermission(opts)) === 'granted') return true;
    if (typeof this.handle.requestPermission === 'function') {
      return (await this.handle.requestPermission(opts)) === 'granted';
    }
    return false;
  }

  async readMeta() {
    return readJsonFromHandle(this.handle, 'vault.meta.json');
  }

  async writeMeta(meta) {
    await ensureDir(this.handle, ['events'], true);
    await ensureDir(this.handle, ['snapshots'], true);
    await ensureDir(this.handle, ['inbox'], true);
    await writeJsonToHandle(this.handle, 'vault.meta.json', meta);
  }

  async listEventFiles(months = null) {
    let eventsDir;
    try {
      eventsDir = await this.handle.getDirectoryHandle('events', { create: false });
    } catch (err) {
      if (err?.name === 'NotFoundError') return [];
      throw err;
    }
    const targetMonths = [];
    if (Array.isArray(months)) {
      for (const m of months) if (MONTH_DIR_RE.test(String(m ?? ''))) targetMonths.push(String(m));
    } else {
      for await (const [name, entry] of eventsDir.entries()) {
        if (entry?.kind === 'directory' && MONTH_DIR_RE.test(name)) targetMonths.push(name);
      }
    }
    targetMonths.sort();
    const out = [];
    for (const month of targetMonths) {
      let monthDir;
      try {
        monthDir = await eventsDir.getDirectoryHandle(month, { create: false });
      } catch (err) {
        if (err?.name === 'NotFoundError') continue;
        throw err;
      }
      const names = [];
      for await (const [name, entry] of monthDir.entries()) {
        if (entry?.kind === 'file' && SAFE_FILE_RE.test(name)) names.push(`${month}/${name}`);
      }
      names.sort();
      out.push(...names);
    }
    return out;
  }

  async readEventFile(relPath) {
    const [month, file] = assertRelEventPath(relPath);
    let monthDir;
    try {
      monthDir = await ensureDir(this.handle, ['events', month], false);
    } catch (err) {
      if (err?.name === 'NotFoundError') return null;
      throw err;
    }
    return readJsonFromHandle(monthDir, file);
  }

  async writeEventFile(relPath, obj) {
    const [month, file] = assertRelEventPath(relPath);
    const monthDir = await ensureDir(this.handle, ['events', month], true);
    try {
      await monthDir.getFileHandle(file, { create: false });
      return; // Events are immutable; skip rewriting existing file.
    } catch (err) {
      if (err?.name !== 'NotFoundError') throw err;
    }
    await writeJsonToHandle(monthDir, file, obj);
  }

  async readLatestSnapshot() {
    let dir;
    try {
      dir = await this.handle.getDirectoryHandle('snapshots', { create: false });
    } catch (err) {
      if (err?.name === 'NotFoundError') return null;
      throw err;
    }
    return readJsonFromHandle(dir, 'latest.snapshot.enc');
  }

  async writeLatestSnapshot(obj) {
    const dir = await ensureDir(this.handle, ['snapshots'], true);
    await writeJsonToHandle(dir, 'latest.snapshot.enc', obj);
  }

  async listInboxFiles() {
    let dir;
    try {
      dir = await this.handle.getDirectoryHandle('inbox', { create: false });
    } catch (err) {
      if (err?.name === 'NotFoundError') return [];
      throw err;
    }
    const out = [];
    for await (const [name, entry] of dir.entries()) {
      if (entry?.kind === 'file' && SAFE_FILE_RE.test(name)) out.push(name);
    }
    out.sort();
    return out;
  }

  async readInboxFile(name) {
    const clean = assertFileName(name);
    let dir;
    try {
      dir = await this.handle.getDirectoryHandle('inbox', { create: false });
    } catch (err) {
      if (err?.name === 'NotFoundError') return null;
      throw err;
    }
    return readJsonFromHandle(dir, clean);
  }

  async writeInboxFile(name, obj) {
    const clean = assertFileName(name);
    const dir = await this.handle.getDirectoryHandle('inbox', { create: true });
    await writeJsonToHandle(dir, clean, obj);
  }

  async deleteInboxFile(name) {
    const clean = assertFileName(name);
    try {
      const dir = await this.handle.getDirectoryHandle('inbox', { create: false });
      await dir.removeEntry(clean);
    } catch (err) {
      if (err?.name !== 'NotFoundError') throw err;
    }
  }
}

/**
 * Write-only inbox adapter for Windows/Surface kiosk tablets using a shared folder.
 * Never reads or lists pharmacy events, snapshots, or metadata.
 */
export class SharedInboxAdapter {
  constructor(handle) {
    if (!handle) throw new Error('directory-handle-required');
    this.kind = 'folder-inbox';
    this.handle = handle;
  }

  async reconnect() {
    if (typeof this.handle.queryPermission !== 'function') return true;
    const opts = { mode: 'readwrite' };
    if ((await this.handle.queryPermission(opts)) === 'granted') return true;
    if (typeof this.handle.requestPermission === 'function') {
      return (await this.handle.requestPermission(opts)) === 'granted';
    }
    return false;
  }

  async writeInboxSubmission(fileName, envelope) {
    const clean = assertFileName(fileName);
    const targetDir = this.handle.name === 'inbox'
      ? this.handle
      : await this.handle.getDirectoryHandle('inbox', { create: true });
    await writeJsonToHandle(targetDir, clean, envelope);
  }
}

/**
 * Option 2 adapter: connects to a pharmacy's local LAN Vault server (`scripts/pharmacy-vault-server.mjs`)
 * over same-origin `/api/vault/*` endpoints + Server-Sent Events for sub-second sync across workstations and iPads.
 */
export class LanVaultAdapter {
  constructor({ baseUrl = '', label = 'Serveur local LAN', workstationToken = '' } = {}) {
    this.kind = 'lan';
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.label = label;
    this.workstationToken = typeof workstationToken === 'string' ? workstationToken.trim() : '';
  }

  static async detect(baseUrl = '') {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    if (!base) {
      const host = String(globalThis.location?.hostname ?? '').toLowerCase();
      if (host === 'pharmasoins.ca' || host.endsWith('.pharmasoins.ca') || host.endsWith('.pages.dev')) {
        return { available: false };
      }
    }
    try {
      const res = await fetch(`${base}/api/vault/health`, { cache: 'no-store' });
      if (!res.ok) return { available: false };
      const data = await res.json();
      if (!data?.ok) return { available: false };
      return { available: true, ...data };
    } catch {
      return { available: false };
    }
  }

  async reconnect() {
    const health = await LanVaultAdapter.detect(this.baseUrl);
    return health.available === true;
  }

  async requestJson(path, options = {}) {
    const res = await fetch(`${this.baseUrl}/api/vault${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(this.workstationToken ? { 'x-ps-vault-workstation': this.workstationToken } : {}),
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      let code = `http-${res.status}`;
      try {
        const body = await res.json();
        if (body?.code) code = body.code;
      } catch { /* ignore */ }
      throw new Error(code);
    }
    return res.json();
  }

  async readMeta() {
    const data = await this.requestJson('/meta');
    return data?.meta ?? null;
  }

  async writeMeta(meta) {
    await this.requestJson('/meta', { method: 'PUT', body: JSON.stringify(meta) });
  }

  async listEventFiles(months = null) {
    const query = Array.isArray(months) && months.length
      ? `?months=${encodeURIComponent(months.join(','))}`
      : '';
    const data = await this.requestJson(`/events${query}`);
    return Array.isArray(data?.files) ? data.files : [];
  }

  async readEventFile(relPath) {
    const [month, file] = assertRelEventPath(relPath);
    const data = await this.requestJson(`/events/${month}/${encodeURIComponent(file)}`);
    return data?.sealed ?? null;
  }

  async writeEventFile(relPath, obj) {
    const [month, file] = assertRelEventPath(relPath);
    await this.requestJson(`/events/${month}/${encodeURIComponent(file)}`, {
      method: 'PUT',
      body: JSON.stringify(obj),
    });
  }

  async readLatestSnapshot() {
    const data = await this.requestJson('/snapshot');
    return data?.snapshot ?? null;
  }

  async writeLatestSnapshot(obj) {
    await this.requestJson('/snapshot', { method: 'PUT', body: JSON.stringify(obj) });
  }

  async listInboxFiles() {
    const data = await this.requestJson('/inbox');
    return Array.isArray(data?.files) ? data.files : [];
  }

  async readInboxFile(name) {
    const clean = assertFileName(name);
    const data = await this.requestJson(`/inbox/${encodeURIComponent(clean)}`);
    return data?.envelope ?? null;
  }

  async writeInboxFile(name, obj) {
    const clean = assertFileName(name);
    await this.requestJson(`/inbox/${encodeURIComponent(clean)}`, {
      method: 'PUT',
      body: JSON.stringify(obj),
    });
  }

  async deleteInboxFile(name) {
    const clean = assertFileName(name);
    await fetch(`${this.baseUrl}/api/vault/inbox/${encodeURIComponent(clean)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
      ...(this.workstationToken ? { headers: { 'x-ps-vault-workstation': this.workstationToken } } : {}),
    });
  }

  subscribe(onChange) {
    if (typeof globalThis.EventSource !== 'function' || typeof onChange !== 'function') return () => {};
    let closed = false;
    let source = null;
    const connect = () => {
      if (closed) return;
      source = new globalThis.EventSource(`${this.baseUrl}/api/vault/stream`);
      const notify = () => { if (!closed) onChange(); };
      source.addEventListener('event', notify);
      source.addEventListener('snapshot', notify);
      source.addEventListener('inbox', notify);
      source.addEventListener('meta', notify);
      source.onerror = () => {
        if (closed) return;
        source?.close();
        setTimeout(() => { if (!closed) connect(); }, 3000);
      };
    };
    connect();
    return () => {
      closed = true;
      source?.close();
    };
  }
}

/**
 * Browser-local IndexedDB adapter for evaluation / single-PC setups (upgradeable at any time via export/restore).
 * Uses BroadcastChannel to keep multiple open tabs on the same browser synchronized in real time.
 */
export class BrowserOnlyAdapter {
  constructor(namespace = 'default') {
    this.kind = 'browser';
    this.namespace = String(namespace || 'default');
    this.label = 'Ce navigateur (IndexedDB local)';
    this.mem = new Map();
    this.channel = typeof globalThis.BroadcastChannel === 'function'
      ? new globalThis.BroadcastChannel(`pharmasoins-vault:${this.namespace}`)
      : null;
  }

  keyFor(kind, sub = '') {
    return `${this.namespace}:${kind}:${sub}`;
  }

  async putItem(key, value) {
    this.mem.set(key, structuredClone(value));
    await idbSet(BROWSER_DB, 'kv', key, value);
    this.channel?.postMessage({ type: 'changed', key });
  }

  async getItem(key) {
    const stored = await idbGet(BROWSER_DB, 'kv', key);
    if (stored !== null && stored !== undefined) return stored;
    return this.mem.has(key) ? structuredClone(this.mem.get(key)) : null;
  }

  async delItem(key) {
    this.mem.delete(key);
    await idbDelete(BROWSER_DB, 'kv', key);
    this.channel?.postMessage({ type: 'changed', key });
  }

  async listKeysWithPrefix(prefix) {
    const idbRows = await idbEntries(BROWSER_DB, 'kv');
    const keys = new Set();
    if (idbRows) {
      for (const [key] of idbRows) if (typeof key === 'string' && key.startsWith(prefix)) keys.add(key);
    }
    for (const key of this.mem.keys()) if (key.startsWith(prefix)) keys.add(key);
    return [...keys].sort();
  }

  async reconnect() { return true; }
  async readMeta() { return this.getItem(this.keyFor('meta')); }
  async writeMeta(meta) { return this.putItem(this.keyFor('meta'), meta); }

  async listEventFiles(months = null) {
    const prefix = this.keyFor('event', '');
    const keys = await this.listKeysWithPrefix(prefix);
    const filterSet = Array.isArray(months) ? new Set(months) : null;
    const files = [];
    for (const key of keys) {
      const rel = key.slice(prefix.length);
      const [month] = rel.split('/');
      if (!filterSet || filterSet.has(month)) files.push(rel);
    }
    return files.sort();
  }

  async readEventFile(relPath) {
    assertRelEventPath(relPath);
    return this.getItem(this.keyFor('event', relPath));
  }

  async writeEventFile(relPath, obj) {
    assertRelEventPath(relPath);
    const existing = await this.readEventFile(relPath);
    if (existing) return;
    await this.putItem(this.keyFor('event', relPath), obj);
  }

  async readLatestSnapshot() { return this.getItem(this.keyFor('snapshot')); }
  async writeLatestSnapshot(obj) { return this.putItem(this.keyFor('snapshot'), obj); }

  async listInboxFiles() {
    const prefix = this.keyFor('inbox', '');
    const keys = await this.listKeysWithPrefix(prefix);
    return keys.map((k) => k.slice(prefix.length)).sort();
  }

  async readInboxFile(name) {
    const clean = assertFileName(name);
    return this.getItem(this.keyFor('inbox', clean));
  }

  async writeInboxFile(name, obj) {
    const clean = assertFileName(name);
    await this.putItem(this.keyFor('inbox', clean), obj);
  }

  async deleteInboxFile(name) {
    const clean = assertFileName(name);
    await this.delItem(this.keyFor('inbox', clean));
  }

  subscribe(onChange) {
    if (!this.channel || typeof onChange !== 'function') return () => {};
    const handler = () => onChange();
    this.channel.addEventListener('message', handler);
    return () => this.channel.removeEventListener('message', handler);
  }
}

/**
 * In-memory shared store adapter for multi-workstation Node tests.
 */
export function createSharedMemoryStore() {
  return {
    meta: null,
    events: new Map(),
    snapshot: null,
    inbox: new Map(),
    listeners: new Set(),
    notify() {
      for (const fn of this.listeners) {
        try { fn(); } catch { /* ignore */ }
      }
    },
  };
}

export class MemoryVaultAdapter {
  constructor(store = createSharedMemoryStore(), label = 'Memory') {
    this.kind = 'memory';
    this.store = store;
    this.label = label;
  }

  async reconnect() { return true; }
  async readMeta() { return this.store.meta ? structuredClone(this.store.meta) : null; }
  async writeMeta(meta) {
    this.store.meta = structuredClone(meta);
    this.store.notify();
  }

  async listEventFiles(months = null) {
    const filterSet = Array.isArray(months) ? new Set(months) : null;
    const files = [];
    for (const rel of this.store.events.keys()) {
      const [month] = rel.split('/');
      if (!filterSet || filterSet.has(month)) files.push(rel);
    }
    return files.sort();
  }

  async readEventFile(relPath) {
    assertRelEventPath(relPath);
    const val = this.store.events.get(relPath);
    return val ? structuredClone(val) : null;
  }

  async writeEventFile(relPath, obj) {
    assertRelEventPath(relPath);
    if (!this.store.events.has(relPath)) {
      this.store.events.set(relPath, structuredClone(obj));
      this.store.notify();
    }
  }

  async readLatestSnapshot() {
    return this.store.snapshot ? structuredClone(this.store.snapshot) : null;
  }

  async writeLatestSnapshot(obj) {
    this.store.snapshot = structuredClone(obj);
    this.store.notify();
  }

  async listInboxFiles() {
    return [...this.store.inbox.keys()].sort();
  }

  async readInboxFile(name) {
    const clean = assertFileName(name);
    const val = this.store.inbox.get(clean);
    return val ? structuredClone(val) : null;
  }

  async writeInboxFile(name, obj) {
    const clean = assertFileName(name);
    this.store.inbox.set(clean, structuredClone(obj));
    this.store.notify();
  }

  async deleteInboxFile(name) {
    const clean = assertFileName(name);
    if (this.store.inbox.delete(clean)) this.store.notify();
  }

  subscribe(onChange) {
    if (typeof onChange !== 'function') return () => {};
    this.store.listeners.add(onChange);
    return () => this.store.listeners.delete(onChange);
  }
}

export const VAULT_HANDOFF_SESSION_KEY = 'ps_vault_handoff_v1';
export const VAULT_ACTIVE_SESSION_KEY = 'ps_vault_active_v1';
export const VAULT_ACTIVE_SESSION_TTL_MS = 0;
export const PENDING_CLAIM_SESSION_KEY = 'ps_pending_claim_ref';
export const IDLE_PREFS_PREFIX = 'ps_vault_idle_v1:';
export const IDLE_TIMEOUT_OPTIONS = [0, 15 * 60_000, 30 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000];

export function readIdlePrefs(vaultId) {
  if (!vaultId || typeof globalThis.localStorage?.getItem !== 'function') return { idleTimeoutMs: 0 };
  try {
    const raw = globalThis.localStorage.getItem(`${IDLE_PREFS_PREFIX}${vaultId}`);
    if (!raw) return { idleTimeoutMs: 0 };
    const parsed = JSON.parse(raw);
    const ms = Number(parsed?.idleTimeoutMs ?? 0);
    return { idleTimeoutMs: IDLE_TIMEOUT_OPTIONS.includes(ms) ? ms : 0 };
  } catch {
    return { idleTimeoutMs: 0 };
  }
}

export function writeIdlePrefs(vaultId, patch = {}) {
  const ms = Number(patch?.idleTimeoutMs ?? 0);
  const next = { idleTimeoutMs: IDLE_TIMEOUT_OPTIONS.includes(ms) ? ms : 0 };
  if (vaultId && typeof globalThis.localStorage?.setItem === 'function') {
    try { globalThis.localStorage.setItem(`${IDLE_PREFS_PREFIX}${vaultId}`, JSON.stringify(next)); } catch { /* ignore */ }
  }
  return next;
}

export async function saveDirectoryMeta(info = {}, slot = 'vault') {
  const clean = {
    folderName: String(info.folderName ?? '').slice(0, 160),
    pharmacyName: String(info.pharmacyName ?? '').slice(0, 160),
    accessMode: info.accessMode === 'passphrase' ? 'passphrase' : 'direct',
    remoteEnabled: Boolean(info.remoteEnabled),
    remoteEmail: String(info.remoteEmail ?? '').slice(0, 254),
    vaultId: String(info.vaultId ?? '').slice(0, 64),
    updatedAt: Date.now(),
  };
  return idbSet(HANDLE_DB, 'handles', `${slot}:meta`, clean);
}

export async function loadSavedDirectoryMeta(slot = 'vault') {
  return idbGet(HANDLE_DB, 'handles', `${slot}:meta`);
}

export async function clearSavedDirectoryMeta(slot = 'vault') {
  return idbDelete(HANDLE_DB, 'handles', `${slot}:meta`);
}

export function detectCloudSyncedFolderName(name) {
  return /onedrive|sharepoint|google\s*drive|dropbox|icloud/i.test(String(name ?? ''));
}

export function isRecoveryKeyLike(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return false;
  if (/^PS(?:-[A-Z2-7]{4}){4,8}$/i.test(raw)) return true;
  const normalized = raw.replace(/[\s-]+/g, '').toUpperCase();
  return /^PS[A-Z2-7]{16,32}$/.test(normalized);
}

export function setVaultHandoffSession({ mode, secret, pharmacyName = '', idleTimeoutMs = 0 }) {
  try {
    sessionStorage.setItem(VAULT_HANDOFF_SESSION_KEY, JSON.stringify({
      mode: mode || 'lan',
      secret: String(secret ?? ''),
      pharmacyName: String(pharmacyName ?? ''),
      idleTimeoutMs: Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? Math.round(idleTimeoutMs) : 0,
      createdAt: Date.now(),
    }));
  } catch { /* sessionStorage unavailable */ }
}

export function takeVaultHandoffSession() {
  try {
    const raw = sessionStorage.getItem(VAULT_HANDOFF_SESSION_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(VAULT_HANDOFF_SESSION_KEY);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.secret !== 'string' || !parsed.secret) return null;
    if (Date.now() - Number(parsed.createdAt ?? 0) > 10 * 60_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function setActiveVaultSession({ mode, secret = '', direct = false, pharmacyName = '', idleTimeoutMs = 0 }) {
  const isDirect = Boolean(direct);
  const cleanSecret = isDirect ? '' : String(secret ?? '');
  if (!isDirect && (!cleanSecret || isRecoveryKeyLike(cleanSecret))) return;
  const cleanIdle = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? Math.round(idleTimeoutMs) : 0;
  try {
    sessionStorage.setItem(VAULT_ACTIVE_SESSION_KEY, JSON.stringify({
      mode: mode || 'browser',
      secret: cleanSecret,
      direct: isDirect,
      pharmacyName: String(pharmacyName ?? ''),
      idleTimeoutMs: cleanIdle,
      updatedAt: Date.now(),
    }));
  } catch { /* sessionStorage unavailable */ }
}

export function peekActiveVaultSession() {
  try {
    const raw = sessionStorage.getItem(VAULT_ACTIVE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || (!parsed.direct && (typeof parsed.secret !== 'string' || !parsed.secret))) return null;
    const ttl = Number.isFinite(parsed.idleTimeoutMs) && parsed.idleTimeoutMs > 0 ? parsed.idleTimeoutMs : 0;
    const age = Date.now() - Number(parsed.updatedAt ?? 0);
    if (!Number.isFinite(age) || age < 0 || (ttl > 0 && age > ttl)) {
      sessionStorage.removeItem(VAULT_ACTIVE_SESSION_KEY);
      return null;
    }
    parsed.updatedAt = Date.now();
    try { sessionStorage.setItem(VAULT_ACTIVE_SESSION_KEY, JSON.stringify(parsed)); } catch { /* ignore */ }
    return parsed;
  } catch {
    return null;
  }
}

export function clearActiveVaultSession() {
  try { sessionStorage.removeItem(VAULT_ACTIVE_SESSION_KEY); } catch { /* ignore */ }
}

export function stashPendingClaimRef(value) {
  const clean = String(value ?? '').trim();
  if (!clean) return;
  try { sessionStorage.setItem(PENDING_CLAIM_SESSION_KEY, clean); } catch { /* ignore */ }
}

export function peekPendingClaimRef() {
  const fromHash = () => {
    try {
      const h = new URLSearchParams(String(location.hash ?? '').replace(/^#/, ''));
      const q = (h.get('q') ?? '').trim();
      if (q.startsWith('PSQ1:')) return q;
      const v = (h.get('v') ?? '').trim();
      if (v.startsWith('PSV1:')) return v;
      const r = (h.get('r') ?? '').trim();
      if (/^[a-f0-9]{64}$/.test(r)) return r;
    } catch { /* ignore */ }
    return '';
  };
  const hashed = fromHash();
  if (hashed) return hashed;
  try {
    return String(sessionStorage.getItem(PENDING_CLAIM_SESSION_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function takePendingClaimRef() {
  const found = peekPendingClaimRef();
  try { sessionStorage.removeItem(PENDING_CLAIM_SESSION_KEY); } catch { /* ignore */ }
  return found;
}

export function defaultBackupPrefs() {
  return {
    schedule: 'daily',
    maxFiles: 30,
    checkpointsMax: 15,
    remindAfterDays: 7,
    lastAutoBackupAt: null,
    lastManualExportAt: null,
    lastCheckpointAt: null,
    lastAutoError: null,
  };
}

export function readBackupPrefs(vaultId) {
  const base = defaultBackupPrefs();
  if (!vaultId || typeof globalThis.localStorage?.getItem !== 'function') return base;
  try {
    const raw = globalThis.localStorage.getItem(`${BACKUP_PREFS_PREFIX}${vaultId}`);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      schedule: BACKUP_SCHEDULES.has(parsed.schedule) ? parsed.schedule : base.schedule,
      maxFiles: Number.isInteger(parsed.maxFiles) && parsed.maxFiles >= 1 && parsed.maxFiles <= 365 ? parsed.maxFiles : base.maxFiles,
      checkpointsMax: Number.isInteger(parsed.checkpointsMax) && parsed.checkpointsMax >= 1 && parsed.checkpointsMax <= 50 ? parsed.checkpointsMax : base.checkpointsMax,
      remindAfterDays: Number.isInteger(parsed.remindAfterDays) && parsed.remindAfterDays >= 0 && parsed.remindAfterDays <= 90 ? parsed.remindAfterDays : base.remindAfterDays,
      lastAutoBackupAt: typeof parsed.lastAutoBackupAt === 'number' ? parsed.lastAutoBackupAt : null,
      lastManualExportAt: typeof parsed.lastManualExportAt === 'number' ? parsed.lastManualExportAt : null,
      lastCheckpointAt: typeof parsed.lastCheckpointAt === 'number' ? parsed.lastCheckpointAt : null,
      lastAutoError: typeof parsed.lastAutoError === 'string' ? parsed.lastAutoError : null,
    };
  } catch {
    return base;
  }
}

export function writeBackupPrefs(vaultId, patch) {
  if (!vaultId || typeof globalThis.localStorage?.setItem !== 'function') return defaultBackupPrefs();
  const next = { ...readBackupPrefs(vaultId), ...(patch && typeof patch === 'object' ? patch : {}) };
  if (!BACKUP_SCHEDULES.has(next.schedule)) next.schedule = 'daily';
  try {
    globalThis.localStorage.setItem(`${BACKUP_PREFS_PREFIX}${vaultId}`, JSON.stringify(next));
  } catch { /* quota or blocked storage */ }
  return next;
}

/**
 * Backup folder adapter over the browser File System Access API (`slot = 'backup'`).
 * Writes timestamped `.psbackup.enc` files into a chosen local/cloud-synced folder (OneDrive,
 * Google Drive, NAS, external drive) and automatically prunes older backups beyond retention.
 */
export class BackupDirectoryAdapter {
  constructor(handle) {
    if (!handle) throw new Error('backup-directory-handle-required');
    this.kind = 'backup-directory';
    this.handle = handle;
    this.label = handle.name || 'Dossier de sauvegarde';
  }

  async checkPermission({ prompt = false } = {}) {
    if (typeof this.handle.queryPermission !== 'function') return 'granted';
    const opts = { mode: 'readwrite' };
    const status = await this.handle.queryPermission(opts).catch(() => 'prompt');
    if (status === 'granted') return 'granted';
    if (prompt && typeof this.handle.requestPermission === 'function') {
      return await this.handle.requestPermission(opts).catch(() => 'denied');
    }
    return status;
  }

  async reconnect() {
    return (await this.checkPermission({ prompt: true })) === 'granted';
  }

  async writeBackupFile(fileName, obj) {
    const clean = String(fileName ?? '');
    if (!BACKUP_FILE_RE.test(clean) || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
      throw new Error('backup-path-invalid');
    }
    await writeJsonToHandle(this.handle, clean, obj);
  }

  async listBackupFiles() {
    const items = [];
    for await (const [name, entry] of this.handle.entries()) {
      if (entry?.kind !== 'file' || !BACKUP_FILE_RE.test(name)) continue;
      let size = null;
      let lastModified = null;
      try {
        const file = await entry.getFile();
        size = file.size;
        lastModified = file.lastModified;
      } catch { /* ignore file stat failure */ }
      items.push({ name, size, lastModified });
    }
    items.sort((a, b) => b.name.localeCompare(a.name));
    return items;
  }

  async readBackupFile(name) {
    const clean = String(name ?? '');
    if (!BACKUP_FILE_RE.test(clean) || clean.includes('..') || clean.includes('/') || clean.includes('\\')) {
      throw new Error('backup-path-invalid');
    }
    return readJsonFromHandle(this.handle, clean);
  }

  async pruneBackups(maxFiles = 30) {
    const limit = Math.max(1, Number(maxFiles) || 30);
    const items = await this.listBackupFiles();
    for (const stale of items.slice(limit)) {
      try { await this.handle.removeEntry(stale.name); } catch { /* ignore */ }
    }
  }
}

/**
 * Local IndexedDB encrypted checkpoint ring buffer so accidental edits, browser folder hiccups,
 * or restore operations always keep recent recoverable snapshots inside this browser.
 */
export class LocalCheckpointStore {
  constructor() {
    this.mem = new Map();
  }

  async saveCheckpoint(vaultId, backupObj, { reason = 'auto', maxCheckpoints = 15 } = {}) {
    if (!vaultId || !backupObj) return null;
    const ts = Date.now();
    const cleanReason = String(reason || 'auto').replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'auto';
    const id = `${vaultId}:${String(ts).padStart(15, '0')}_${cleanReason}`;
    const entry = {
      id,
      vaultId,
      ts,
      reason: cleanReason,
      exportedAt: backupObj.exportedAt ?? new Date(ts).toISOString(),
      revision: Number(backupObj.revision ?? 0),
      counts: backupObj.counts ?? { cases: 0, followUps: 0 },
      backup: backupObj,
    };
    this.mem.set(id, entry);
    await idbSet(CHECKPOINT_DB, 'checkpoints', id, entry);
    await this.pruneCheckpoints(vaultId, maxCheckpoints);
    return entry;
  }

  async listCheckpoints(vaultId = null) {
    const rows = await idbEntries(CHECKPOINT_DB, 'checkpoints');
    const combined = new Map();
    if (rows) {
      for (const [k, v] of rows) {
        if (typeof k === 'string' && v && typeof v === 'object') combined.set(k, v);
      }
    }
    for (const [k, v] of this.mem.entries()) combined.set(k, v);
    const prefix = vaultId ? `${vaultId}:` : '';
    const out = [];
    for (const [key, val] of combined.entries()) {
      if (prefix && !key.startsWith(prefix)) continue;
      out.push(val);
    }
    out.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
    return out;
  }

  async getCheckpoint(id) {
    if (!id) return null;
    const stored = await idbGet(CHECKPOINT_DB, 'checkpoints', id);
    if (stored) return stored;
    return this.mem.get(id) ?? null;
  }

  async deleteCheckpoint(id) {
    if (!id) return;
    this.mem.delete(id);
    await idbDelete(CHECKPOINT_DB, 'checkpoints', id);
  }

  async pruneCheckpoints(vaultId, maxCheckpoints = 15) {
    const limit = Math.max(1, Number(maxCheckpoints) || 15);
    const items = await this.listCheckpoints(vaultId);
    for (const stale of items.slice(limit)) {
      await this.deleteCheckpoint(stale.id);
    }
  }
}

/**
 * Option 3 adapter: zero-knowledge HTTPS cloud mirror (`/api/remote-vault/*`) enabled opt-in inside
 * Paramètres -> Stockage so pharmacists can unlock off-site with email + passphrase, or lab
 * workstations can mirror encrypted events/snapshots bidirectionally via HybridMirrorAdapter.
 */
export class RemoteCloudAdapter {
  constructor({ baseUrl = '', syncToken = '', label = 'Accès à distance chiffré', fetchImpl = globalThis.fetch } = {}) {
    this.kind = 'remote';
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.syncToken = typeof syncToken === 'string' ? syncToken.trim() : '';
    this.label = label;
    this.fetchImpl = fetchImpl;
  }

  static async status(baseUrl = '', fetchImpl = null) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    try {
      const res = fetchImpl
        ? await fetchImpl(`${base}/api/remote-vault/status`, { cache: 'no-store', credentials: 'same-origin' })
        : await globalThis.fetch(`${base}/api/remote-vault/status`, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) return { ok: false, configured: false, authenticated: false };
      const data = await res.json().catch(() => null);
      return data && typeof data === 'object' ? data : { ok: false, configured: false, authenticated: false };
    } catch {
      return { ok: false, configured: false, authenticated: false };
    }
  }

  static async signCompliance(payload, { baseUrl = '', fetchImpl = null } = {}) {
    const base = String(baseUrl || '').replace(/\/+$/, '');
    try {
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(payload ?? {}),
      };
      const res = fetchImpl
        ? await fetchImpl(`${base}/api/remote-vault/compliance/sign`, init)
        : await globalThis.fetch(`${base}/api/remote-vault/compliance/sign`, init);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data?.receipt) {
        return { ok: false, status: res.status, code: data?.code || 'compliance-sign-failed', data };
      }
      return { ok: true, status: res.status, receipt: data.receipt };
    } catch {
      return { ok: false, status: 0, code: 'network-error', data: null };
    }
  }

  async requestJson(subPath, options = {}) {
    const fetcher = this.fetchImpl || globalThis.fetch;
    const res = await fetcher(`${this.baseUrl}/api/remote-vault${subPath}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        ...(this.syncToken ? { 'x-ps-remote-sync': this.syncToken } : {}),
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
    });
    if (res.status === 404) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.code || `http-${res.status}`);
    }
    return data;
  }

  async reconnect() {
    if (this.syncToken) {
      const man = await this.readManifest().catch(() => null);
      return Boolean(man?.ok);
    }
    const st = await RemoteCloudAdapter.status(this.baseUrl, this.fetchImpl);
    return Boolean(st.configured && st.authenticated);
  }

  async readManifest() {
    return this.requestJson('/manifest');
  }

  async readMeta() {
    const data = await this.requestJson('/meta');
    return data?.meta ?? null;
  }

  async writeMeta(meta) {
    if (!meta || meta.accessMode !== 'passphrase' || 'directKey' in meta || meta.directWrap) {
      throw new Error('direct-mode-forbidden');
    }
    await this.requestJson('/meta', { method: 'PUT', body: JSON.stringify({ meta }) });
  }

  async listEventFiles(months = null) {
    const query = Array.isArray(months) && months.length
      ? `?months=${encodeURIComponent(months.join(','))}`
      : '';
    const data = await this.requestJson(`/events${query}`);
    return Array.isArray(data?.files) ? data.files : [];
  }

  async readEventFile(relPath) {
    const [month, file] = assertRelEventPath(relPath);
    const data = await this.requestJson(`/events/${month}/${encodeURIComponent(file)}`);
    return data?.sealed ?? null;
  }

  async writeEventFile(relPath, obj) {
    const [month, file] = assertRelEventPath(relPath);
    await this.requestJson(`/events/${month}/${encodeURIComponent(file)}`, {
      method: 'PUT',
      body: JSON.stringify(obj),
    });
  }

  async readLatestSnapshot() {
    const data = await this.requestJson('/snapshot');
    return data?.snapshot ?? null;
  }

  async writeLatestSnapshot(obj) {
    await this.requestJson('/snapshot', { method: 'PUT', body: JSON.stringify(obj) });
  }

  async listInboxFiles() {
    const data = await this.requestJson('/inbox');
    return Array.isArray(data?.files) ? data.files : [];
  }

  async readInboxFile(name) {
    const clean = assertFileName(name);
    const data = await this.requestJson(`/inbox/${encodeURIComponent(clean)}`);
    return data?.envelope ?? null;
  }

  async writeInboxFile(name, obj) {
    const clean = assertFileName(name);
    await this.requestJson(`/inbox/${encodeURIComponent(clean)}`, {
      method: 'PUT',
      body: JSON.stringify(obj),
    });
  }

  async deleteInboxFile(name) {
    const clean = assertFileName(name);
    const fetcher = this.fetchImpl || globalThis.fetch;
    await fetcher(`${this.baseUrl}/api/remote-vault/inbox/${encodeURIComponent(clean)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(this.syncToken ? { 'x-ps-remote-sync': this.syncToken } : {}),
      },
    });
  }
}

/**
 * Offline-first hybrid adapter: writes to the local pharmacy adapter immediately and mirrors
 * encrypted blobs to/from a RemoteCloudAdapter so off-site sessions stay synchronized.
 */
export class HybridMirrorAdapter {
  constructor({ localAdapter, remoteAdapter, onRemoteStatus = null } = {}) {
    if (!localAdapter || !remoteAdapter) throw new Error('hybrid-adapters-required');
    this.kind = 'hybrid';
    this.localAdapter = localAdapter;
    this.remoteAdapter = remoteAdapter;
    this.onRemoteStatus = onRemoteStatus;
    this.remoteState = 'synced';
    this.label = `${localAdapter.label || 'Dossier local'} + Accès à distance`;
    this._lastManifestSig = null;
    this._lastMirrorCheckAt = 0;
    this._hasPendingLocalPush = false;
  }

  get localReadAdapter() {
    return this.localAdapter;
  }

  setRemoteState(next) {
    this.remoteState = next;
    try { this.onRemoteStatus?.(next); } catch { /* ignore */ }
  }

  _classifyRemoteError(err) {
    const msg = String(err?.message ?? '');
    if (msg === 'unauthorized' || msg === 'http-401' || msg === 'http-403') {
      this.setRemoteState('unauthorized');
    } else {
      this.setRemoteState('offline');
    }
  }

  async reconnect() {
    return this.localAdapter.reconnect();
  }

  async readMeta() {
    const localMeta = await this.localAdapter.readMeta().catch(() => null);
    if (localMeta) return localMeta;
    try {
      const remoteMeta = await this.remoteAdapter.readMeta();
      if (remoteMeta) this.setRemoteState('synced');
      return remoteMeta;
    } catch (err) {
      this._classifyRemoteError(err);
      return null;
    }
  }

  async writeMeta(meta) {
    await this.localAdapter.writeMeta(meta);
    if (meta?.accessMode === 'passphrase' && !('directKey' in meta) && !meta?.directWrap) {
      try {
        await this.remoteAdapter.writeMeta(meta);
        this.setRemoteState('synced');
      } catch (err) {
        this._hasPendingLocalPush = true;
        this._classifyRemoteError(err);
      }
    }
  }

  async listEventFiles(months = null) {
    const localFiles = await this.localAdapter.listEventFiles(months);
    let remoteFiles = [];
    try {
      remoteFiles = await this.remoteAdapter.listEventFiles(months);
      this.setRemoteState('synced');
    } catch (err) {
      this._classifyRemoteError(err);
    }
    return [...new Set([...localFiles, ...remoteFiles])].sort();
  }

  async readEventFile(relPath) {
    const localEv = await this.localAdapter.readEventFile(relPath);
    if (localEv) return localEv;
    try {
      const remoteEv = await this.remoteAdapter.readEventFile(relPath);
      if (remoteEv) {
        await this.localAdapter.writeEventFile(relPath, remoteEv).catch(() => null);
      }
      this.setRemoteState('synced');
      return remoteEv;
    } catch (err) {
      this._classifyRemoteError(err);
      return null;
    }
  }

  async writeEventFile(relPath, obj) {
    await this.localAdapter.writeEventFile(relPath, obj);
    try {
      await this.remoteAdapter.writeEventFile(relPath, obj);
      this.setRemoteState('synced');
    } catch (err) {
      this._hasPendingLocalPush = true;
      this._classifyRemoteError(err);
    }
  }

  async readLatestSnapshot() {
    const localSnap = await this.localAdapter.readLatestSnapshot().catch(() => null);
    let remoteSnap = null;
    try {
      remoteSnap = await this.remoteAdapter.readLatestSnapshot();
      this.setRemoteState('synced');
    } catch (err) {
      this._classifyRemoteError(err);
    }
    if (remoteSnap && (!localSnap || Number(remoteSnap.revision ?? 0) > Number(localSnap.revision ?? 0))) {
      await this.localAdapter.writeLatestSnapshot(remoteSnap).catch(() => null);
      return remoteSnap;
    }
    return localSnap ?? remoteSnap ?? null;
  }

  async writeLatestSnapshot(obj) {
    await this.localAdapter.writeLatestSnapshot(obj);
    try {
      await this.remoteAdapter.writeLatestSnapshot(obj);
      this.setRemoteState('synced');
    } catch (err) {
      this._hasPendingLocalPush = true;
      this._classifyRemoteError(err);
    }
  }

  async listInboxFiles() {
    const localList = await this.localAdapter.listInboxFiles();
    let remoteList = [];
    try {
      remoteList = await this.remoteAdapter.listInboxFiles();
      this.setRemoteState('synced');
    } catch (err) {
      this._classifyRemoteError(err);
    }
    return [...new Set([...localList, ...remoteList])].sort();
  }

  async readInboxFile(name) {
    const localItem = await this.localAdapter.readInboxFile(name);
    if (localItem) return localItem;
    try {
      const remoteItem = await this.remoteAdapter.readInboxFile(name);
      this.setRemoteState('synced');
      return remoteItem;
    } catch (err) {
      this._classifyRemoteError(err);
      return null;
    }
  }

  async writeInboxFile(name, obj) {
    await this.localAdapter.writeInboxFile(name, obj);
  }

  async deleteInboxFile(name) {
    await this.localAdapter.deleteInboxFile(name);
    try {
      await this.remoteAdapter.deleteInboxFile(name);
      this.setRemoteState('synced');
    } catch (err) {
      this._hasPendingLocalPush = true;
      this._classifyRemoteError(err);
    }
  }

  subscribe(onChange) {
    return typeof this.localAdapter.subscribe === 'function' ? this.localAdapter.subscribe(onChange) : () => {};
  }

  /**
   * Synchronize missed events, snapshots, metadata, and remote inbox items bidirectionally
   * between localAdapter and remoteAdapter, using the remote manifest signature to skip
   * redundant pulls when nothing changed.
   */
  async syncMirror({ force = false, minIntervalMs = 0 } = {}) {
    let pushedEvents = 0;
    let pulledEvents = 0;
    if (!force && minIntervalMs > 0 && !this._hasPendingLocalPush && (Date.now() - this._lastMirrorCheckAt < minIntervalMs)) {
      return { ok: true, skipped: true, pushedEvents: 0, pulledEvents: 0 };
    }
    try {
      const manifest = typeof this.remoteAdapter.readManifest === 'function'
        ? await this.remoteAdapter.readManifest()
        : null;
      this._lastMirrorCheckAt = Date.now();
      const sig = manifest?.ok
        ? `${manifest.updatedAt}|${manifest.hasSnapshot}|${manifest.eventCount}|${manifest.inboxCount}`
        : null;
      if (!force && sig && !this._hasPendingLocalPush && this._lastManifestSig === sig) {
        this.setRemoteState('synced');
        return { ok: true, skipped: true, pushedEvents: 0, pulledEvents: 0 };
      }

      let pushedRemote = false;
      const [localFiles, remoteFiles] = await Promise.all([
        this.localAdapter.listEventFiles(),
        this.remoteAdapter.listEventFiles(),
      ]);
      const localSet = new Set(localFiles);
      const remoteSet = new Set(remoteFiles);
      for (const relPath of localFiles) {
        if (remoteSet.has(relPath)) continue;
        const sealed = await this.localAdapter.readEventFile(relPath);
        if (sealed) {
          await this.remoteAdapter.writeEventFile(relPath, sealed);
          pushedEvents += 1;
          pushedRemote = true;
        }
      }
      for (const relPath of remoteFiles) {
        if (localSet.has(relPath)) continue;
        const sealed = await this.remoteAdapter.readEventFile(relPath);
        if (sealed) {
          await this.localAdapter.writeEventFile(relPath, sealed);
          pulledEvents += 1;
        }
      }
      const [localSnap, remoteSnap] = await Promise.all([
        this.localAdapter.readLatestSnapshot().catch(() => null),
        this.remoteAdapter.readLatestSnapshot().catch(() => null),
      ]);
      if (localSnap && (!remoteSnap || Number(localSnap.revision ?? 0) > Number(remoteSnap.revision ?? 0))) {
        await this.remoteAdapter.writeLatestSnapshot(localSnap);
        pushedRemote = true;
      } else if (remoteSnap && (!localSnap || Number(remoteSnap.revision ?? 0) > Number(localSnap.revision ?? 0))) {
        // C-13: refuse to overwrite local snapshot with a structurally invalid or unverified remote blob.
        const looksValid = Boolean(
          remoteSnap
          && typeof remoteSnap === 'object'
          && typeof remoteSnap.iv === 'string'
          && typeof remoteSnap.ct === 'string'
          && remoteSnap.iv.length >= 12
          && remoteSnap.ct.length >= 24
          && (!localSnap?.vaultId || remoteSnap.vaultId === localSnap.vaultId),
        );
        const verified = looksValid && (typeof this.verifySnapshot !== 'function' || await this.verifySnapshot(remoteSnap).catch(() => false));
        if (verified) {
          await this.localAdapter.writeLatestSnapshot(remoteSnap);
        }
      }
      const [localMeta, remoteMeta] = await Promise.all([
        this.localAdapter.readMeta().catch(() => null),
        this.remoteAdapter.readMeta().catch(() => null),
      ]);
      if (localMeta && localMeta.accessMode === 'passphrase' && !remoteMeta) {
        await this.remoteAdapter.writeMeta(localMeta);
        pushedRemote = true;
      }
      if (Number(manifest?.inboxCount ?? 0) > 0) {
        const [localInbox, remoteInbox] = await Promise.all([
          this.localAdapter.listInboxFiles().catch(() => []),
          this.remoteAdapter.listInboxFiles(),
        ]);
        const localInboxSet = new Set(localInbox);
        for (const name of remoteInbox) {
          if (localInboxSet.has(name)) continue;
          const sealed = await this.remoteAdapter.readInboxFile(name);
          if (sealed) {
            await this.localAdapter.writeInboxFile(name, sealed);
          }
        }
      }
      this._hasPendingLocalPush = false;
      if (pushedRemote && typeof this.remoteAdapter.readManifest === 'function') {
        const refreshed = await this.remoteAdapter.readManifest().catch(() => null);
        this._lastManifestSig = refreshed?.ok
          ? `${refreshed.updatedAt}|${refreshed.hasSnapshot}|${refreshed.eventCount}|${refreshed.inboxCount}`
          : null;
      } else {
        this._lastManifestSig = sig;
      }
      this.setRemoteState('synced');
      return { ok: true, skipped: false, pushedEvents, pulledEvents };
    } catch (err) {
      this._classifyRemoteError(err);
      return { ok: false, pushedEvents, pulledEvents, error: err };
    }
  }
}

/**
 * Probe zero-install vault backends (LAN server, remembered shared folder) and return the active
 * adapter/handle state without offering browser-only IndexedDB vault creation.
 */
export async function detectVaultState({ includeMeta = true } = {}) {
  const [savedFolderHandle, savedFolderMeta] = await Promise.all([
    loadSavedDirectoryHandle('vault').catch(() => null),
    loadSavedDirectoryMeta('vault').catch(() => null),
  ]);
  let savedFolderPermission = null;
  if (savedFolderHandle && typeof savedFolderHandle.queryPermission === 'function') {
    savedFolderPermission = await savedFolderHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt');
  }
  const lan = await LanVaultAdapter.detect();
  if (lan.available) {
    const adapter = new LanVaultAdapter({ label: 'Serveur local LAN' });
    const meta = includeMeta && lan.hasMeta ? await adapter.readMeta().catch(() => null) : null;
    return {
      mode: 'lan',
      available: true,
      lan,
      adapter,
      meta,
      hasMeta: Boolean(meta || lan.hasMeta),
      savedFolderHandle,
      savedFolderPermission,
      savedFolderMeta,
      legacyBrowserMeta: null,
    };
  }
  if (savedFolderHandle) {
    if (savedFolderPermission === 'granted') {
      const adapter = new SharedDirectoryAdapter(savedFolderHandle);
      const meta = includeMeta ? await adapter.readMeta().catch(() => null) : null;
      if (meta || !includeMeta) {
        return {
          mode: 'folder',
          available: true,
          lan: { available: false },
          adapter,
          meta,
          hasMeta: Boolean(meta),
          savedFolderHandle,
          savedFolderPermission,
          savedFolderMeta,
          legacyBrowserMeta: null,
        };
      }
    }
    return {
      mode: 'folder',
      available: true,
      lan: { available: false },
      adapter: null,
      meta: null,
      hasMeta: false,
      savedFolderHandle,
      savedFolderPermission,
      savedFolderMeta,
      legacyBrowserMeta: null,
    };
  }
  const legacyBrowserMeta = includeMeta ? await new BrowserOnlyAdapter().readMeta().catch(() => null) : null;
  return {
    mode: 'none',
    available: true,
    lan: { available: false },
    adapter: null,
    meta: null,
    hasMeta: false,
    savedFolderHandle: null,
    savedFolderPermission: null,
    savedFolderMeta: savedFolderMeta ?? null,
    legacyBrowserMeta,
  };
}

/**
 * Zero-knowledge client for polling and acknowledging end-to-end encrypted waiting-room
 * submissions deposited under `/api/remote-vault/public-inbox/*` using ECDH proof-of-possession.
 */
export class PublicInboxClient {
  constructor({ baseUrl = '', fetchImpl = null } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.session = null;
    this.unavailableUntil = 0;
    this.socketEnabled = null;
    this.sovereignHost = false;
  }

  _fetch(path, init = {}) {
    const fetcher = this.fetchImpl || globalThis.fetch;
    if (typeof fetcher !== 'function') throw new Error('fetch-unavailable');
    return fetcher(`${this.baseUrl}/api/remote-vault${path}`, {
      cache: 'no-store',
      ...init,
    });
  }

  async ensureSession({
    vaultId,
    publicJwk,
    privateJwk,
    crypto,
    mode = 'live',
    complianceAttestation = null,
    onComplianceReceipt = null,
    force = false,
    bypassUnavailable = false,
  } = {}) {
    const now = Date.now();
    if (!force && !bypassUnavailable && this.unavailableUntil > now) return null;
    if (!vaultId || !publicJwk || !privateJwk
        || typeof crypto?.encodePublicKeyCompact !== 'function'
        || typeof crypto?.computePublicInboxProof !== 'function') {
      return null;
    }
    const compactPk = crypto.encodePublicKeyCompact(publicJwk);
    const mailboxKey = `${vaultId}:${compactPk}:${mode === 'demo' ? 'demo' : 'live'}`;
    if (!force && this.session && this.session.mailboxKey === mailboxKey
        && this.session.expiresAt > now + 5 * 60_000) {
      return this.session.token;
    }

    try {
      const chalRes = await this._fetch('/public-inbox/challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ vaultId, pk: compactPk }),
      });
      if (chalRes.status === 503 || chalRes.status === 404) {
        this.unavailableUntil = now + 5 * 60_000;
        this.session = null;
        return null;
      }
      if (!chalRes.ok) return null;
      const chal = await chalRes.json().catch(() => null);
      if (!chal?.ok || !chal.challengeId || !chal.serverEpk) return null;
      const proof = await crypto.computePublicInboxProof(
        privateJwk,
        vaultId,
        compactPk,
        chal.challengeId,
        chal.serverEpk,
      );
      const sessRes = await this._fetch('/public-inbox/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          vaultId,
          pk: compactPk,
          challengeId: chal.challengeId,
          proof,
          mode: mode === 'demo' ? 'demo' : 'live',
          ...(complianceAttestation ? { complianceAttestation } : {}),
        }),
      });
      if (sessRes.status === 503 || sessRes.status === 404) {
        this.unavailableUntil = now + 5 * 60_000;
        this.session = null;
        return null;
      }
      if (sessRes.status === 403) {
        this.session = null;
        return null;
      }
      if (!sessRes.ok) return null;
      const sess = await sessRes.json().catch(() => null);
      if (!sess?.ok || !sess.token) return null;
      this.unavailableUntil = 0;
      this.session = {
        token: sess.token,
        expiresAt: Number(sess.expiresAt ?? (now + 12 * 60 * 60_000)),
        mailboxKey,
      };
      if (sess.complianceReceipt && typeof onComplianceReceipt === 'function') {
        try { onComplianceReceipt(sess.complianceReceipt); } catch { /* ignore */ }
      }
      return this.session.token;
    } catch {
      return null;
    }
  }

  async _authedFetch(path, init, authOpts) {
    let token = await this.ensureSession(authOpts);
    if (!token) return null;
    let res = await this._fetch(path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        'x-ps-inbox-token': token,
      },
    });
    if (res.status === 401) {
      this.session = null;
      token = await this.ensureSession({ ...authOpts, force: true });
      if (!token) return null;
      res = await this._fetch(path, {
        ...init,
        headers: {
          ...(init?.headers ?? {}),
          'x-ps-inbox-token': token,
        },
      });
    }
    return res;
  }

  async listFiles(authOpts) {
    const res = await this._authedFetch('/public-inbox/messages', { method: 'GET' }, authOpts);
    if (!res || !res.ok) return [];
    const data = await res.json().catch(() => null);
    return Array.isArray(data?.files) ? data.files : [];
  }

  async listMessages(authOpts) {
    const res = await this._authedFetch('/public-inbox/messages?include=envelopes', { method: 'GET' }, authOpts);
    if (!res || !res.ok) return [];
    const data = await res.json().catch(() => null);
    if (Array.isArray(data?.messages)) return data.messages;
    if (Array.isArray(data?.files)) {
      const messages = [];
      for (const file of data.files) {
        const envelope = await this.readFile(file, authOpts);
        if (envelope) messages.push({ file, envelope });
      }
      return messages;
    }
    return [];
  }

  /** Publish the patient-safe status projection for one locally delivered submission. */
  async publishStatus(submissionId, envelope, authOpts) {
    if (typeof submissionId !== 'string' || !/^[a-f0-9]{16,64}$/.test(submissionId)) return false;
    const res = await this._authedFetch('/public-inbox/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ submissionId, envelope }),
    }, authOpts);
    return Boolean(res?.ok);
  }

  /**
   * Open the hibernating public-inbox hub when the deployment advertises it. Exchanges the active
   * session for a 60s signed ticket and passes it as a WebSocket subprotocol, never a URL secret.
   * Returns null when the hub is disabled so the vault keeps its polling loop.
   */
  async connect(authOpts, { onEvent, onPong, WebSocketImpl = null } = {}) {
    const SocketCtor = WebSocketImpl || globalThis.WebSocket;
    if (typeof SocketCtor !== 'function') return null;
    if (this.socketEnabled === null) {
      try {
        const res = await this._fetch('/status', { method: 'GET' });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          this.socketEnabled = Boolean(json?.socket);
          this.sovereignHost = Boolean(json?.sovereignHost);
        } else {
          return null;
        }
      } catch {
        return null;
      }
    }
    if (!this.socketEnabled) return null;
    const ticketRes = await this._authedFetch('/public-inbox/socket-ticket', { method: 'POST' }, authOpts);
    if (ticketRes?.status === 503) {
      this.socketEnabled = false;
      return null;
    }
    if (!ticketRes?.ok) return null;
    const ticketData = await ticketRes.json().catch(() => null);
    if (!ticketData?.ok || !ticketData.mailboxId || !ticketData.ticket) return null;
    const base = this.baseUrl || (typeof location !== 'undefined' ? location.origin : 'https://pharmasoins.ca');
    let url;
    try {
      url = new URL('/relay/v1/public-inbox/socket', base);
    } catch {
      return null;
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('mailboxId', ticketData.mailboxId);
    let socket;
    try {
      socket = new SocketCtor(url.toString(), ['ps-inbox', ticketData.ticket]);
    } catch {
      return null;
    }
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return;
      if (event.data === 'pong') {
        onPong?.();
        return;
      }
      let message = null;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message && typeof message.type === 'string') onEvent?.(message);
    });
    return socket;
  }

  async readFile(name, authOpts) {
    const clean = assertFileName(name);
    const res = await this._authedFetch(`/public-inbox/messages/${encodeURIComponent(clean)}`, { method: 'GET' }, authOpts);
    if (!res || !res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.envelope ?? null;
  }

  async deleteFile(name, authOpts) {
    const clean = assertFileName(name);
    const res = await this._authedFetch(`/public-inbox/messages/${encodeURIComponent(clean)}`, { method: 'DELETE' }, authOpts);
    return Boolean(res?.ok);
  }
}
