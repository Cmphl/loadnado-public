// ui/file-sync.js — the low-level File System Access (FSA) layer: stateless helpers that operate on
// a handle you pass in. All document/session state (which file is active, whether sync is live) now
// lives in ui/document.js; this file only knows how to pick, permission-check, read, and write a
// handle. Opening and saving detect the two browser pickers independently and fall
// back to a file input or download when the corresponding picker is unavailable. Put the .json in a synced folder (Drive/Dropbox/
// OneDrive) for cross-device sync with no backend. Handles are structured-cloneable and cached in
// IndexedDB by ui/recents.js so they reconnect next session (with a one-gesture permission grant).

export const canOpenLinkedFile = () =>
  typeof window !== 'undefined' && typeof window.showOpenFilePicker === 'function';

export const canSaveLinkedFile = () =>
  typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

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

/** Pick a read-only local copy when this browser cannot link a writable file. */
export function pickPlanCopy() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.hidden = true;
    const finish = () => {
      const file = input.files[0] || null;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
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

/** A stable, origin-local revision marker for comparison across browser sessions. */
export async function fileRevision(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Replace a linked file only if it still matches the version we opened or last saved. */
export async function writeText(handle, text, expectedRevision) {
  let writable;
  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) !== 'granted') return { status: 'unavailable' };
    if (!expectedRevision || await fileRevision(await readText(handle)) !== expectedRevision) return { status: 'conflict' };
    const revision = await fileRevision(text);
    writable = await handle.createWritable();
    await writable.write(text);
    // The browser stages this write until close(). Check again before replacing the file.
    if (await fileRevision(await readText(handle)) !== expectedRevision) {
      await writable.abort();
      return { status: 'conflict' };
    }
    await writable.close();
    return { status: 'saved', revision };
  } catch (e) {
    if (writable) await writable.abort().catch(() => {});
    console.warn('Loadnado: file write failed —', e.message);
    return { status: 'unavailable' };
  }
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
