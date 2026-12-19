// ui/file-sync.js — the low-level File System Access (FSA) layer: stateless helpers that operate on
// a handle you pass in. All document/session state (which file is active, whether sync is live) now
// lives in ui/document.js; this file only knows how to pick, permission-check, read, and write a
// handle. Where the API is absent (Firefox/Safari) fileSyncSupported() is false and the app falls
// back to download/file-input (ui/plan-io.js). Put the .json in a synced folder (Drive/Dropbox/
// OneDrive) for cross-device sync with no backend. Handles are structured-cloneable and cached in
// IndexedDB by ui/recents.js so they reconnect next session (with a one-gesture permission grant).

export const fileSyncSupported = () =>
  typeof window !== 'undefined' && 'showSaveFilePicker' in window && 'showOpenFilePicker' in window;

// Directory enumeration ("Open a folder" grant in the browser; the deferred Electron scan is a
// separate native path). Feature-detected separately — some engines have file pickers but not this.
export const supportsDirectory = () =>
  typeof window !== 'undefined' && 'showDirectoryPicker' in window;

const PLAN_TYPES = [{ description: 'Loadnado plan', accept: { 'application/json': ['.json'] } }];

/** Prompt for a NEW file to save into. Returns the handle (caller writes + registers in recents). */
export async function pickSaveHandle(suggestedName = 'loadnado-plan.json') {
  return window.showSaveFilePicker({ suggestedName, types: PLAN_TYPES });
}

/** Prompt to open an EXISTING plan file. Returns the handle. */
export async function pickOpenHandle() {
  const [h] = await window.showOpenFilePicker({ types: PLAN_TYPES });
  return h;
}

/** Prompt for a directory (browser "Open a folder" grant). Returns the directory handle. */
export async function pickDirectory() {
  return window.showDirectoryPicker();
}

/**
 * Query (or, with request:true, prompt for) permission on a handle.
 * @returns {'granted'|'denied'|'prompt'} — 'prompt' means a user gesture is still needed.
 */
export async function permission(handle, { request = false, mode = 'readwrite' } = {}) {
  if (!handle) return 'denied';
  const opt = { mode };
  try {
    const q = await handle.queryPermission(opt);
    if (q === 'granted' || !request) return q;
    return await handle.requestPermission(opt); // needs a user gesture; 'granted' | 'denied'
  } catch { return 'denied'; }
}

/** Read a handle's current text. Assumes permission is already granted (or read-only is allowed). */
export async function readText(handle) {
  const file = await handle.getFile();
  return file.text();
}

/** Write text through to a handle. Returns false (never throws) if permission lapsed or the write
 *  failed — the caller (document.js) turns that into the "not written / reconnect" state. */
export async function writeText(handle, text) {
  if (!handle) return false;
  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') return false;
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    return true;
  } catch (e) { console.warn('Loadnado: file write failed —', e.message); return false; }
}

/** List validated .json plan handles in a directory (browser folder grant / future scan). Best-effort. */
export async function listPlanHandles(dirHandle) {
  const out = [];
  try {
    for await (const [name, h] of dirHandle.entries()) {
      if (h.kind === 'file' && /\.json$/i.test(name)) out.push(h);
    }
  } catch { /* ignore */ }
  return out;
}
