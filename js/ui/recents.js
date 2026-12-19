// ui/recents.js — the recents cache (file-control brief §5). An IndexedDB store of the files the
// user has opened/saved, each row holding the FileSystemFileHandle (structured-cloneable, so it
// survives sessions) PLUS the last-seen summary header. The launch chooser renders from this cache
// with ZERO disk reads — the header is what makes it instant, because plain JSON can't be partially
// parsed to reach the header. A fresh folder-scan (Electron, deferred) reads each header once and
// fills the cache; here every save refreshes the active file's row.
//
// A tiny "meta" store remembers the last-opened id so boot can reopen it (fallback chain step 1).
// Migrates the old single-handle store (file-sync's planHandle) into a recents row on first run.

const DB = 'loadnado';
const REC = 'recents';   // keyed by id → { id, name, fileName, handle, header, lastEdited, lastOpenedAt }
const META = 'meta';     // keyed by string → value (e.g. 'lastOpenedId')
const OLD_STORE = 'fs';  // legacy single-handle store (file-sync ≤0.77)
const OLD_KEY = 'planHandle';
const DB_VERSION = 2;    // v1 = {fs}; v2 adds {recents, meta}

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, DB_VERSION);
    r.onupgradeneeded = (e) => {
      const d = r.result;
      if (!d.objectStoreNames.contains(OLD_STORE)) d.createObjectStore(OLD_STORE); // keep legacy store intact for migration
      if (!d.objectStoreNames.contains(REC)) d.createObjectStore(REC, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(META)) d.createObjectStore(META);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function tx(store, mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; }).catch(rej);
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// A stable-ish id for a handle. We can't hash a handle synchronously, so ids are minted on first
// save/open and stored in the row; callers pass the id back for updates.
let _seq = 0;
export function newRecentId() { return `r${Date.now().toString(36)}-${(_seq++).toString(36)}`; }

/** All recents, newest edit first. Never throws — a broken DB yields an empty list. */
export async function listRecents() {
  try {
    const rows = await tx(REC, 'readonly', (s) => req(s.getAll()));
    return (rows || []).sort((a, b) => (b.lastEdited || '').localeCompare(a.lastEdited || ''));
  } catch { return []; }
}

export async function getRecent(id) {
  if (!id) return null;
  try { return await tx(REC, 'readonly', (s) => req(s.get(id))) || null; } catch { return null; }
}

/** Insert or replace a full row. */
export async function putRecent(entry) {
  try { await tx(REC, 'readwrite', (s) => { s.put(entry); }); return true; } catch { return false; }
}

/** Refresh the header + edit time on an existing row (called on every save). Cheap, no handle churn. */
export async function touchRecent(id, header, lastEdited) {
  if (!id) return;
  try {
    const row = await getRecent(id);
    if (!row) return;
    row.header = header || row.header;
    row.lastEdited = lastEdited || row.lastEdited;
    if (header?.name) row.name = header.name;
    await putRecent(row);
  } catch { /* ignore — cache is best-effort */ }
}

export async function removeRecent(id) {
  try { await tx(REC, 'readwrite', (s) => { s.delete(id); }); } catch { /* ignore */ }
}

export async function setLastOpened(id) {
  try { await tx(META, 'readwrite', (s) => { s.put(id, 'lastOpenedId'); }); } catch { /* ignore */ }
}
export async function getLastOpenedId() {
  try { return await tx(META, 'readonly', (s) => req(s.get('lastOpenedId'))) || null; } catch { return null; }
}

/** One-time migration: fold the legacy single planHandle into a recents row so a user who had a
 *  connected file before this build still sees it in the chooser. Idempotent (deletes the old key). */
export async function migrateLegacyHandle() {
  try {
    const old = await tx(OLD_STORE, 'readonly', (s) => req(s.get(OLD_KEY))).catch(() => null);
    if (!old || !old.name) return null;
    const id = newRecentId();
    const row = { id, name: old.name.replace(/\.json$/i, ''), fileName: old.name, handle: old, header: null, lastEdited: new Date(0).toISOString(), lastOpenedAt: null };
    await putRecent(row);
    await setLastOpened(id);
    await tx(OLD_STORE, 'readwrite', (s) => { s.delete(OLD_KEY); });
    return row;
  } catch { return null; }
}
