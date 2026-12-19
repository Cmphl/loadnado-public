// ui/document.js — the ACTIVE DOCUMENT controller. Single source of truth for "what am I in, and is
// it saved". Exactly one active document at all times: NAMED (linked to a file, auto-syncing) or
// UNTITLED (nothing on disk). New / Open / Save-As are guarded TRANSITIONS between documents — there
// is no "no document" state. This module owns persistence (localStorage crash-safety + write-through
// to the linked file + the recents cache) and renders the title-area identity (name + status chip +
// doc menu). See the file-control brief.
//
// THE SYNC-HOLE (brief §1, the data-loss fix): in the browser after a reload the app remembers the
// file's NAME but not write PERMISSION — sync is dead until re-granted, so a "named" load can be
// dirty in localStorage while the file on disk is stale. We (a) attempt a silent reconnect, (b) if it
// fails, raise a persistent "not written" flag AND treat the doc as dirty, and (c) guard on
// exit/switch so a dirty-not-written doc can never be lost by switching away.

import { state, subscribe, resetState } from '../core/state.js';
import { serializePlan, validatePlan, buildHeader, planVersionOf, isOlderPlan, detectPalletCorruption, PLAN_VERSION } from '../core/persist.js';
import { exportHistory, restoreHistory } from '../core/history.js';
import { manifestForTruck } from '../core/state.js';
import { utilization } from '../core/weights.js';
import { session, onSession } from './session.js';
import * as fileSync from './file-sync.js';
import * as recents from './recents.js';
import { APP_VERSION } from '../version.js';

const KEY = 'loadnado:plan:v1';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const prefs = () => ({ lengthUnit: session.lengthUnit, weightUnit: session.weightUnit, volumeUnit: session.volumeUnit, gridStep: session.gridStep });
const applyPrefs = (p) => { if (!p) return; if (p.lengthUnit) session.lengthUnit = p.lengthUnit; if (p.weightUnit) session.weightUnit = p.weightUnit; if (p.volumeUnit) session.volumeUnit = p.volumeUnit; if (p.gridStep) session.gridStep = p.gridStep; };

// --- active document state ---
const doc = {
  id: null,          // recents id (null until first save/open)
  name: 'Untitled',  // display name — defaults from filename, user-renamable (display only)
  fileName: null,    // filename on disk (null when Untitled)
  handle: null,      // FileSystemFileHandle | null
  syncLive: false,   // write permission granted + writes are landing
  notWritten: false, // a write was attempted/needed but permission is lapsed → reconnect
  dirty: false,      // changed since the last successful write to the file
  savedAt: null,     // ISO of the last successful FILE write
  syncing: false,    // a write is in flight (transient, for the chip)
  locked: false,     // this file is already open in ANOTHER window/tab → read-only here (Web Locks)
};

// Autosync (write-through to the linked file on every change) is ON by default. Off = localStorage
// crash-safety only; the file is written only when the user explicitly Saves. App-wide preference.
const AUTOSYNC_KEY = 'loadnado:autosync';
let autosync = true;
try { autosync = localStorage.getItem(AUTOSYNC_KEY) !== '0'; } catch { /* default on */ }
export function isAutosync() { return autosync; }

// THE ONE-WAY UPGRADE (item 5): opening a plan made in an OLDER schema (version < PLAN_VERSION) is a
// one-way conversion — a v4 file can't be reopened in a v3 build. So before the first new-format write
// we (a) FREEZE every write (file AND localStorage — the original bytes stay untouched), (b) DOWNLOAD a
// backup copy of the original bytes, and (c) require explicit consent. Only on consent do we clear the
// freeze and write the upgraded plan. Decline leaves the plan viewable and the original untouched.
// `upgrade` holds the pending conversion; while it is set, saveNow() is a no-op.
let upgrade = null;             // { originalText, fromVersion, corruption, adopt?:fn } | null
let upgradeArmed = false;       // boot path: consent runs on the first user gesture (downloads need one)
let pendingHistory = null;      // timeline lifted from localStorage on boot, handed to initHistory
let barEl = null;               // title-area host
let saveTimer = null;
let autoReconnectArmed = false; // one-shot: reconnect on the user's first interaction (no manual click)
let openChooserFn = null;       // injected by boot to avoid an import cycle with chooser.js
const listeners = new Set();
export function onDoc(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const notify = () => { render(); listeners.forEach((f) => { try { f(view()); } catch { /* ignore */ } }); };

export function getDoc() { return view(); }
function view() { return { ...doc, status: status(), hasContent: hasContent() }; }

// --- helpers ---
const hasContent = () => state.items.size > 0 || state.groups.size > 0;

// --- single-writer latch (Web Locks) ---------------------------------------------------------
// The same file open in two tabs/windows would be two writers on one file — silent last-write-wins.
// We take an EXCLUSIVE lock (keyed on the filename) for as long as this tab owns the file; a second
// tab that can't get the lock goes READ-ONLY (doc.locked) and never writes, so the owner stays the
// single writer. Auto-released when the tab closes or switches files. (Same-origin only — a synced
// folder shared across MACHINES is a separate case, tracked in BACKLOG.) Degrades to no-op where the
// Web Locks API is absent — but that only co-occurs with FSA, which is Chromium-only, so in practice
// the lock is always available on the sync path.
let _releaseLock = null;
const fileLockKey = (handle) => 'loadnado:file:' + (handle?.name || '');
async function acquireFileLock(handle) {
  releaseFileLock();
  if (typeof navigator === 'undefined' || !navigator.locks || !handle) return true; // no API → don't block
  const key = fileLockKey(handle);
  return new Promise((resolve) => {
    let decided = false;
    navigator.locks.request(key, { mode: 'exclusive', ifAvailable: true }, (lock) => {
      if (!lock) { decided = true; resolve(false); return; }          // held by another window → read-only here
      decided = true; resolve(true);
      return new Promise((rel) => { _releaseLock = rel; });           // hold the lock until we release it
    }).catch(() => { if (!decided) resolve(true); });
  });
}
function releaseFileLock() { if (_releaseLock) { try { _releaseLock(); } catch { /* ignore */ } _releaseLock = null; } }

function planCubePct() {
  let used = 0, total = 0;
  try {
    for (const t of state.trucks.values()) {
      const u = utilization(t, manifestForTruck(t.id, { includeShipped: false }));
      used += u.cubeUsed; total += u.cube;
    }
  } catch { return null; }
  return total ? +(used / total).toFixed(3) : null;
}

/** The one status the title chip renders. Four brief states (synced/syncing/unsaved/not-written)
 *  plus two benign variants (reconnect = named-but-not-live-and-clean; empty = fresh Untitled). */
function status() {
  if (doc.locked) return 'locked'; // read-only: another window owns this file
  if (upgrade) return 'upgrade';   // older-format plan awaiting backup + consent (writes frozen)
  if (!doc.handle) return hasContent() ? 'unsaved' : 'empty';
  if (!autosync) return 'off';     // autosync disabled — file written only on explicit Save
  if (doc.syncing) return 'syncing';
  if (doc.notWritten) return 'not-written';
  if (!doc.syncLive) return doc.dirty ? 'not-written' : 'reconnect';
  return doc.dirty ? 'syncing' : 'synced';
}

/** Guard is required when leaving would lose work: Untitled with content, or a named doc whose
 *  changes are not on disk (dirty + not syncing live). NOT for named+syncing or Untitled+empty. */
function needsGuard() {
  if (!doc.handle) return hasContent();          // Untitled + content
  return doc.dirty && (!doc.syncLive || !autosync); // not-live-and-dirty (sync hole), or autosync-off with unsaved file changes
}

// --- serialization ---
function snapshot() {
  const body = serializePlan(state, prefs());
  body.savedAt = new Date().toISOString();
  body.history = exportHistory(); // undo/redo travels with the file (capped, alongside — never nested)
  // Header FIRST in the file (chooser reads it; additive — old builds ignore it, old files still load).
  return { header: buildHeader(state, { name: doc.name, cubePct: planCubePct(), lastEdited: body.savedAt, appVersion: APP_VERSION }), ...body };
}

/** Restore the localStorage crash-safety copy on boot. Returns true if a plan was loaded. */
export function restoreLocal() {
  let raw;
  try { raw = localStorage.getItem(KEY); } catch { return false; }
  if (!raw) return false;
  try {
    const obj = JSON.parse(raw);
    // Capture the on-disk schema version + any stale pallet identities BEFORE migratePlan stamps it up.
    // localStorage written by an OLDER build is the app-upgrade vector: restoring it and flushing to the
    // linked file would silently convert v3→v4 with no backup/consent. Flag it so resolveLaunch freezes.
    const older = isOlderPlan(obj);
    const fromVersion = planVersionOf(obj);
    const corruption = older ? detectPalletCorruption(obj) : null;
    const plan = validatePlan(obj);
    applyPrefs(plan.prefs);
    resetState(plan, { settle: true });   // a stored plan can carry a placement physics disagrees with
    pendingHistory = plan.history || null;
    if (older) pendingBootUpgrade = { originalText: raw, fromVersion, corruption };
    return true;
  } catch (e) { console.warn('Loadnado: ignoring saved plan —', e.message); return false; }
}
export function consumePendingHistory() { const h = pendingHistory; pendingHistory = null; return h; }

/** Load a plan object into state (validates; resets timeline then restores the file's own). */
function loadPlanObject(obj) {
  const plan = validatePlan(obj);
  applyPrefs(plan.prefs);
  resetState(plan, { settle: true });     // see restoreLocal — same reason, same one-off gravity pass
  restoreHistory(plan.history || null);
}

// --- the write pipeline (localStorage always; file when a live handle exists AND autosync is on) ---
// `force` writes to the file regardless of the autosync toggle — used by the explicit Save command.
export async function saveNow({ force = false } = {}) {
  if (doc.locked) return; // read-only tab: never write (file OR localStorage) — the owner window is the sole writer
  if (upgrade) { notify(); return; } // one-way upgrade pending: freeze EVERY write until the user consents (original bytes untouched)
  const snap = snapshot();
  const json = JSON.stringify(snap);
  try { localStorage.setItem(KEY, json); } catch (e) { console.warn('Loadnado: autosave failed —', e.message); }

  if (doc.handle && (autosync || force)) {
    // Named-but-not-live → try a SILENT reconnect (query only; no prompt) before writing.
    if (!doc.syncLive) {
      const p = await fileSync.permission(doc.handle, { request: false });
      if (p === 'granted') { doc.syncLive = true; doc.notWritten = false; }
    }
    if (doc.syncLive) {
      // Only surface "Syncing…" if the write is actually slow (>250ms). Fast writes skip it, so the
      // chip no longer flashes "Saving" for a single frame; a "Saved ✓" toast confirms instead.
      doc.syncing = true;
      const flashTimer = setTimeout(() => { if (doc.syncing) notify(); }, 250);
      const ok = await fileSync.writeText(doc.handle, json);
      clearTimeout(flashTimer); doc.syncing = false;
      if (ok) {
        doc.savedAt = snap.header.lastEdited; doc.dirty = false; doc.notWritten = false;
        if (doc.id) recents.touchRecent(doc.id, snap.header, doc.savedAt);
        flashSaved();
      } else { doc.syncLive = false; doc.notWritten = true; } // permission lapsed mid-session
    } else {
      // Reconnect needs a user gesture; flag only alarming when there are unsaved changes.
      doc.notWritten = doc.dirty;
    }
  }
  notify();
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 400); }

function markDirty() { doc.dirty = true; scheduleSave(); notify(); } // reflect "Unsaved" in the chip at once

// --- reconnect (user gesture: clicking the chip or the guard's implicit save) ---
export async function attemptReconnect({ silent = false } = {}) {
  if (!doc.handle) return false;
  if (upgrade) return false; // an upgrade is pending: the consent gate owns the write, not sync-reconnect
  const p = await fileSync.permission(doc.handle, { request: !silent });
  if (p === 'granted') { doc.syncLive = true; doc.notWritten = false; await saveNow(); notify(); return true; }
  doc.notWritten = doc.dirty; notify(); return false;
}

// The browser will only (re)grant write permission from a USER GESTURE — a script can't do it on a
// timer or at boot. So instead of forcing the user to hunt for the chip, we arm the FIRST interaction
// anywhere in the app to reconnect: their next click/keypress silently re-grants (or shows the
// browser's own one-time prompt). Fires once; the chip stays as a manual fallback if it's declined.
function armAutoReconnect() {
  if (autoReconnectArmed || !autosync || !doc.handle) return;
  autoReconnectArmed = true;
  const onGesture = async () => {
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    autoReconnectArmed = false;
    if (upgrade) return; // upgrade consent takes precedence over sync-reconnect
    if (doc.handle && !doc.syncLive && autosync && !doc.locked) await attemptReconnect({ silent: false });
  };
  document.addEventListener('pointerdown', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
}

/** Toggle autosync (write-through to the file on every change). Turning it back ON flushes now. */
export function setAutosync(on) {
  autosync = !!on;
  try { localStorage.setItem(AUTOSYNC_KEY, autosync ? '1' : '0'); } catch { /* ignore */ }
  if (autosync && doc.handle) { doc.dirty = true; saveNow(); armAutoReconnect(); }
  notify();
}

// --- becoming a named doc: register/refresh the recents row + adopt identity ---
// Attach a file's identity to the active doc (handle + name + single-writer lock) WITHOUT persisting.
// Returns the lock result (false → another window owns the file, so this tab is read-only). The two
// callers diverge only in what happens AFTER: a normal open persists at once; a one-way upgrade defers
// the recents-row + first write behind the consent gate, so the original bytes stay untouched.
async function attachIdentity(handle, { id = null, name = null } = {}) {
  const gotLock = await acquireFileLock(handle); // single-writer latch
  doc.handle = handle;
  doc.fileName = handle.name;
  doc.name = name || handle.name.replace(/\.json$/i, '');
  doc.id = id || recents.newRecentId();
  doc.locked = !gotLock;
  doc.syncLive = gotLock; doc.notWritten = false;
  return gotLock;
}

// Register/refresh the recents row for the now-adopted file and flush the first write. Also serves as
// the consent-gate's "adopt" step, so a completed adoption always lifts any pending upgrade freeze.
async function persistAdoption() {
  clearUpgrade();
  doc.dirty = true; // dirty so saveNow flushes immediately
  const snap = snapshot();
  await recents.putRecent({ id: doc.id, name: doc.name, fileName: doc.fileName, handle: doc.handle, header: snap.header, lastEdited: snap.header.lastEdited, lastOpenedAt: new Date().toISOString() });
  await recents.setLastOpened(doc.id);
  await saveNow();
}

async function adoptFile(handle, opts = {}) {
  const gotLock = await attachIdentity(handle, opts);
  if (!gotLock) { doc.dirty = false; notify(); return; } // read-only: don't write or clobber the owner's recents row
  await persistAdoption();
}

// ============ THE ONE-WAY UPGRADE (backup download + consent gate + detection notice) ============

let pendingBootUpgrade = null; // captured in restoreLocal when localStorage predates the schema

function clearUpgrade() { upgrade = null; upgradeArmed = false; }

const todayStamp = () => { try { return new Date().toISOString().slice(0, 10); } catch { return 'backup'; } };
function backupName(base, fromVersion) {
  const clean = String(base || 'loadnado-plan').replace(/\.json$/i, '').replace(/[^\w.\-]+/g, '-');
  return `${clean}-v${fromVersion}-backup-${todayStamp()}.json`;
}
// Download the ORIGINAL bytes as a file (works in the browser AND Electron — a Blob URL + anchor click
// goes through Chromium's download path in both). This is the "backup" — neither runtime can write a
// true sibling file next to the opened one (handle-only opens; no fs in the preload), so we hand the
// user a copy they can keep for a manual repair.
function downloadBytes(text, filename) {
  try {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch (e) { console.warn('Loadnado: backup download failed —', e.message); return false; }
}

/** Enter the frozen "upgrade pending" state. While `upgrade` is set, saveNow() writes NOTHING (file or
 *  localStorage) — the original stays byte-for-byte untouched. `gesture` true → run the consent flow now
 *  (a download needs a user gesture; explicit opens ARE one); false → arm it on the first interaction. */
function beginUpgrade(info, { gesture }) {
  upgrade = info;
  doc.notWritten = true; doc.syncLive = false;
  notify();
  if (gesture) return runUpgradeConsent();
  armUpgradeConsent();
}

function armUpgradeConsent() {
  if (upgradeArmed || !upgrade) return;
  upgradeArmed = true;
  const onGesture = async () => {
    document.removeEventListener('pointerdown', onGesture, true);
    document.removeEventListener('keydown', onGesture, true);
    upgradeArmed = false;
    if (upgrade) await runUpgradeConsent();
  };
  document.addEventListener('pointerdown', onGesture, true);
  document.addEventListener('keydown', onGesture, true);
}

/** Download the backup, then ask for consent. On "Upgrade" the freeze lifts and the plan is written in
 *  the new format (adopting the file if the open deferred it). On "Not now" the plan stays viewable and
 *  the original is never written. Idempotent-safe: re-runnable from the status chip. */
async function runUpgradeConsent() {
  if (!upgrade) return;
  const info = upgrade;
  const name = backupName(doc.name || doc.fileName, info.fromVersion);
  const downloaded = downloadBytes(info.originalText, name);
  const choice = await upgradeDialog({ fromVersion: info.fromVersion, corruption: info.corruption, backupName: name, downloaded });
  if (!upgrade) return;                         // a transition cleared it while the dialog was open
  if (choice !== 'upgrade') { doc.notWritten = true; notify(); return; } // decline: viewable, original untouched
  clearUpgrade(); doc.notWritten = false;
  if (info.adopt) await info.adopt();           // explicit-open path: finish adopting (recents + first write)
  else { doc.dirty = true; await saveNow({ force: true }); } // boot path: identity already attached
  notify();
}

/** Shared older-plan-aware loader for the explicit open paths. Detects the on-file version + any stale
 *  pallet identities BEFORE migrating, loads the plan (viewable), attaches the file identity, then
 *  either persists immediately (current-version file) or enters the consent gate (older file). */
async function openParsed(obj, text, handle, { id = null, name = null } = {}) {
  const older = isOlderPlan(obj);
  const fromVersion = planVersionOf(obj);
  const corruption = older ? detectPalletCorruption(obj) : null; // computed on the raw obj (pre-migration)
  try { loadPlanObject(obj); }                  // view it (validates + migrates in memory)
  catch (e) { console.warn('Open failed —', e.message); return false; }
  const gotLock = await attachIdentity(handle, { id, name });
  if (!gotLock) { doc.dirty = false; notify(); return true; } // read-only tab: never write
  if (older) await beginUpgrade({ originalText: text, fromVersion, corruption, adopt: persistAdoption }, { gesture: true });
  else await persistAdoption();
  return true;
}

// ============ TRANSITIONS (each guards the doc being left) ============

export async function newDocument() {
  if (!(await guardBeforeLeave())) return false;
  resetState({ items: [], groups: [], trucks: [], placements: [], activeTruckId: null });
  restoreHistory(null);
  setUntitled();
  await saveNow();
  return true;
}

function setUntitled() {
  releaseFileLock();
  clearUpgrade();
  doc.id = null; doc.name = 'Untitled'; doc.fileName = null; doc.handle = null;
  doc.syncLive = false; doc.notWritten = false; doc.dirty = false; doc.savedAt = null; doc.syncing = false; doc.locked = false;
  recents.setLastOpened(null);
  notify();
}

/** Save (named) writes to the file NOW — regardless of the autosync toggle (explicit action). */
export async function saveOrSaveAs() {
  if (doc.handle) {
    if (!doc.syncLive) await attemptReconnect({ silent: false });
    if (doc.syncLive) { doc.dirty = true; await saveNow({ force: true }); return true; }
  }
  return saveAs();
}

/** Save-As: pick a location; auto-sync begins from that moment. Forks to a new file when the doc was
 *  already named. Falls back to a download on engines without FSA (no sync there — honest). */
export async function saveAs() {
  if (!fileSync.fileSyncSupported()) {
    const snap = snapshot();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `${(doc.name || 'loadnado-plan').replace(/[^\w.\-]+/g, '-')}.json`; a.click(); URL.revokeObjectURL(a.href);
    return true;
  }
  let handle;
  try { handle = await fileSync.pickSaveHandle(`${(doc.name && doc.name !== 'Untitled' ? doc.name : 'loadnado-plan').replace(/[^\w.\-]+/g, '-')}.json`); }
  catch (e) { if (e.name !== 'AbortError') console.warn('Save As failed —', e.message); return false; }
  await adoptFile(handle);
  return true;
}

/** Open via the file picker (a user gesture). Guards the current doc first. */
export async function openViaPicker() {
  if (!fileSync.fileSyncSupported()) return false; // caller uses the file-input fallback
  if (!(await guardBeforeLeave())) return false;
  let handle;
  try { handle = await fileSync.pickOpenHandle(); }
  catch (e) { if (e.name !== 'AbortError') console.warn('Open failed —', e.message); return false; }
  let text, obj;
  try { text = await fileSync.readText(handle); obj = JSON.parse(text); }
  catch (e) { console.warn('Open failed —', e.message); return false; }
  return await openParsed(obj, text, handle);
}

/** Open a recents row (from the chooser or the menu). Requests permission on click (a gesture). */
export async function openRecent(id) {
  const rec = await recents.getRecent(id);
  if (!rec || !rec.handle) return false;
  if (!(await guardBeforeLeave())) return false;
  const p = await fileSync.permission(rec.handle, { request: true });
  if (p !== 'granted') return false; // lapsed — chooser shows "Reconnect"
  let text, obj;
  try { text = await fileSync.readText(rec.handle); obj = JSON.parse(text); }
  catch (e) { console.warn('Open recent failed —', e.message); return false; }
  return await openParsed(obj, text, rec.handle, { id: rec.id, name: rec.name });
}

/** Load plain text (Firefox/Safari file-input fallback — no handle, no sync). */
export function loadFromText(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { console.warn('Open failed —', e.message); return; }
  const older = isOlderPlan(obj);
  const fromVersion = planVersionOf(obj);
  const corruption = older ? detectPalletCorruption(obj) : null; // computed on the raw obj (pre-migration)
  loadPlanObject(obj);
  setUntitled(); // opened without a live handle → treat as an Untitled working copy (also clears upgrade)
  if (older) {
    // No file to overwrite, but the one-way upgrade still deserves a backup + consent so the user keeps
    // the original bytes and knows a save writes the new format. Consent's "adopt" just flushes locally.
    doc.dirty = false;
    beginUpgrade({ originalText: text, fromVersion, corruption, adopt: async () => { doc.dirty = hasContent(); await saveNow(); } }, { gesture: true });
  } else {
    doc.dirty = hasContent();
    saveNow();
  }
}

/** Rename the DISPLAY name only. Does NOT rename the file on disk (only Save-As writes a new file);
 *  the new name is carried in the file header + recents cache on the next write. */
export async function rename(name) {
  const n = (name || '').trim(); if (!n) return;
  doc.name = n;
  if (doc.id) recents.touchRecent(doc.id, { ...(await currentHeader()), name: n }, doc.savedAt || new Date().toISOString());
  doc.dirty = true; await saveNow();
}
async function currentHeader() { return snapshot().header; }

// ============ THE GUARD ============

/** Returns true to proceed with the transition, false to cancel it. Fires the 3-way dialog only
 *  when leaving would lose work. A named+live doc with pending edits is flushed synchronously first. */
export async function guardBeforeLeave() {
  if (doc.handle && doc.syncLive && doc.dirty) { await saveNow(); } // flush; not a loss case
  if (!needsGuard()) return true;
  const choice = await guardDialog();
  if (choice === 'cancel') return false;
  if (choice === 'discard') return true;
  if (choice === 'save') { return await saveAs(); } // "Save elsewhere" → pick a location; cancel picker = stay
  return false;
}

function guardDialog() {
  const untitled = !doc.handle;
  const title = untitled ? 'Save this load first?' : 'Changes aren’t written to the file';
  const msg = untitled
    ? `This Untitled load has unsaved cargo (${state.items.size} piece${state.items.size === 1 ? '' : 's'}, ${state.groups.size} group${state.groups.size === 1 ? '' : 's'}). Continuing will discard it.`
    : `“${doc.name}” has changes that couldn’t be written to its file — sync isn’t connected. Continuing will discard those changes.`;
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'guard-back';
    back.innerHTML = `<div class="guard-card" role="alertdialog" aria-modal="true">
      <h3 class="guard-title">${esc(title)}</h3>
      <p class="guard-msg">${esc(msg)}</p>
      <div class="guard-actions">
        <button type="button" class="guard-btn guard-cancel">Cancel</button>
        <button type="button" class="guard-btn guard-discard">Discard</button>
        <button type="button" class="guard-btn guard-save">Save elsewhere…</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    const done = (v) => { window.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done('cancel'); } };
    back.querySelector('.guard-cancel').addEventListener('click', () => done('cancel'));
    back.querySelector('.guard-discard').addEventListener('click', () => done('discard'));
    back.querySelector('.guard-save').addEventListener('click', () => done('save'));
    back.addEventListener('mousedown', (e) => { if (e.target === back) done('cancel'); });
    window.addEventListener('keydown', onKey, true);
    back.querySelector('.guard-save').focus();
  });
}

/** The one-way-upgrade consent dialog. States plainly that this is a one-way conversion, points at the
 *  backup that was just downloaded, and — if any cartons carry a stale pallet-group identity this build
 *  can't repair — shows a READ-ONLY notice listing them (transform nothing; a human re-files by hand).
 *  Resolves 'upgrade' or 'later'. Reuses the guard-* styling. */
function upgradeDialog({ fromVersion, corruption, backupName, downloaded }) {
  const bad = corruption?.corrupted || [];
  const shown = bad.slice(0, 8);
  const more = bad.length - shown.length;
  const noticeHtml = bad.length ? `
      <div class="guard-notice" role="note">
        <strong>⚠ ${bad.length} carton${bad.length === 1 ? '' : 's'}</strong> carry a pallet-group identity from an older build that this
        version can’t repair automatically. They stay viewable — re-file their group by hand if needed:
        <ul class="guard-notice-list">
          ${shown.map((c) => `<li>${esc(c.description)} <span class="guard-notice-dim">→ ${esc(c.groupLabel || '(pallet group)')}</span></li>`).join('')}
          ${more > 0 ? `<li class="guard-notice-dim">…and ${more} more</li>` : ''}
        </ul>
      </div>` : '';
  const backupLine = downloaded
    ? `A backup of the original was downloaded as <code>${esc(backupName)}</code> — keep it if you might need to open this load in an older version.`
    : `A backup could NOT be downloaded automatically. Save a copy of the original elsewhere first if you need it, then upgrade.`;
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'guard-back';
    back.innerHTML = `<div class="guard-card guard-upgrade" role="alertdialog" aria-modal="true">
      <h3 class="guard-title">Upgrade this load to the new format?</h3>
      <p class="guard-msg">“${esc(doc.name)}” was made in an older version (v${esc(fromVersion)}). Opening it here upgrades it to the
        current format — a <strong>one-way</strong> change; older versions won’t reopen it. ${backupLine}</p>
      ${noticeHtml}
      <div class="guard-actions">
        <button type="button" class="guard-btn guard-cancel">Not now</button>
        <button type="button" class="guard-btn guard-save">Upgrade &amp; save</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    const done = (v) => { window.removeEventListener('keydown', onKey, true); back.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done('later'); } };
    back.querySelector('.guard-cancel').addEventListener('click', () => done('later'));
    back.querySelector('.guard-save').addEventListener('click', () => done('upgrade'));
    back.addEventListener('mousedown', (e) => { if (e.target === back) done('later'); });
    window.addEventListener('keydown', onKey, true);
    back.querySelector('.guard-save').focus();
  });
}

// ============ BOOT: the launch fallback chain ============

/**
 * Resolve what to show on startup:
 *   1. valid last recent  → adopt it (localStorage holds the latest state) + silent reconnect → work
 *   2. else local content → resume it as an in-progress Untitled (never lose unsaved work) → work
 *   3. else               → chooser (populated from recents, or empty) ; Esc → Untitled
 * @param {{hadLocal:boolean}} opts
 */
export async function resolveLaunch({ hadLocal }) {
  await recents.migrateLegacyHandle();
  const lastId = await recents.getLastOpenedId();
  const rec = lastId ? await recents.getRecent(lastId) : null;

  if (rec && rec.handle) {
    // Adopt the last file's identity. localStorage (already restored into state) is the latest copy.
    doc.id = rec.id; doc.handle = rec.handle; doc.fileName = rec.fileName;
    doc.name = rec.name || rec.fileName.replace(/\.json$/i, '');
    const granted = (await fileSync.permission(rec.handle, { request: false })) === 'granted';
    if (granted) {
      if (!(await acquireFileLock(rec.handle))) { // another window already owns this file → read-only here
        doc.locked = true; doc.syncLive = false; notify(); return 'work';
      }
      doc.syncLive = true;
      if (pendingBootUpgrade) {
        // localStorage (now in state) predates the schema — a one-way upgrade. DON'T flush it to the
        // file; freeze + arm consent on the first gesture (a backup download needs a user gesture).
        beginUpgrade({ ...pendingBootUpgrade }, { gesture: false }); pendingBootUpgrade = null;
      } else if (hadLocal) { doc.dirty = true; await saveNow(); } // flush any newer localStorage state to the file
      else {
        // Read the file fresh — it too may predate the schema (then freeze + arm consent, no flush).
        try {
          const t = await fileSync.readText(rec.handle); const o = JSON.parse(t);
          const older = isOlderPlan(o), fromVersion = planVersionOf(o), corruption = older ? detectPalletCorruption(o) : null;
          loadPlanObject(o); doc.dirty = false;
          if (older) beginUpgrade({ originalText: t, fromVersion, corruption }, { gesture: false });
        } catch { /* keep seed */ }
      }
    } else {
      // THE SYNC HOLE: file present, permission lapsed. Flag + treat as dirty so the guard protects it,
      // and arm a reconnect on the user's first interaction so they needn't click the chip themselves.
      doc.syncLive = false; doc.notWritten = !!hadLocal; doc.dirty = !!hadLocal;
      if (pendingBootUpgrade) { beginUpgrade({ ...pendingBootUpgrade }, { gesture: false }); pendingBootUpgrade = null; }
      else armAutoReconnect();
    }
    notify();
    return 'work';
  }

  if (hadLocal && hasContent()) { // resume in-progress Untitled
    if (pendingBootUpgrade) { beginUpgrade({ ...pendingBootUpgrade }, { gesture: false }); pendingBootUpgrade = null; }
    else doc.dirty = true;
    notify(); return 'work';
  }

  // Nothing to reopen → the chooser (populated or empty).
  notify();
  if (openChooserFn) await openChooserFn();
  return 'chooser';
}

/** Open the launch chooser on demand (menu "Open load…"); guards the current doc first. */
export async function openChooser() { if (openChooserFn) await openChooserFn(); }

// ============ TITLE AREA (identity + status chip + doc menu) ============

const CHIP = {
  synced:        { cls: 'synced',      dot: true, label: (d) => `Synced${d.savedAt ? ` · saved ${fmtTime(d.savedAt)}` : ''}` },
  syncing:       { cls: 'syncing',     dot: true, label: () => 'Syncing…' },
  unsaved:       { cls: 'unsaved',     dot: true, label: () => 'Unsaved — not on disk' },
  'not-written': { cls: 'not-written', dot: true, label: () => 'Not written — reconnect', click: true },
  upgrade:       { cls: 'not-written', dot: true, label: () => 'Older format — review upgrade', click: true },
  reconnect:     { cls: 'reconnect',   dot: true, label: () => 'Reconnect to sync', click: true },
  locked:        { cls: 'locked',      dot: true, label: () => 'Read-only — open in another window' },
  off:           { cls: 'off',         dot: true, label: (d) => d.dirty ? 'Autosync off — unsaved' : 'Autosync off' },
  empty:         { cls: 'empty',       dot: false, label: () => 'Unsaved' },
};
const fmtTime = (iso) => { try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

export function mountDocument(el, { openChooser: ocf } = {}) {
  barEl = el; openChooserFn = ocf || null;
  subscribe(markDirty);
  onSession(scheduleSave); // display prefs travel with the plan too
  render();
  return { getDoc, onDoc, newDocument, openViaPicker, openRecent, saveOrSaveAs, saveAs, rename, startDocRename, attemptReconnect, guardBeforeLeave, openChooser, loadFromText, resolveLaunch, setAutosync, isAutosync };
}

let lastKey = null;
function render(force = false) {
  if (!barEl) return;
  const st = status();
  // Skip the DOM rebuild when nothing visible changed — markDirty fires on every state event, so
  // this keeps drags / autopack from thrashing the title bar. `force` bypasses the skip when the DOM
  // itself must be rebuilt even though the doc state is identical — e.g. cancelling an inline rename,
  // where the name is unchanged but the open <input> has to be torn back down to the label.
  const key = `${st}|${doc.name}|${doc.fileName || ''}|${doc.savedAt || ''}|${hasContent()}|${doc.dirty}`;
  if (!force && key === lastKey) return;
  lastKey = key;
  const c = CHIP[st] || CHIP.empty;
  const untitled = !doc.handle;
  // The name is now purely an identity label — New/Open/Save/Rename/Autosync all live in the header
  // ☰ File menu (workspace-rail.js). No click handler, no caret: it reads as inert, not a hidden button.
  barEl.innerHTML = `
    <span class="doc-name${untitled ? ' untitled' : ''}" title="${esc(doc.name)}">
      <span class="doc-nm">${esc(doc.name)}</span>${doc.fileName ? `<span class="doc-ext">${esc(doc.fileName)}</span>` : ''}
    </span>
    <span class="doc-chip ${c.cls}${c.click ? ' clickable' : ''}"${c.click ? ' role="button" title="Reconnect this file to resume syncing"' : ''}>
      ${c.dot ? '<span class="doc-dt"></span>' : ''}${esc(c.label(doc))}
    </span>`;
  if (c.click) barEl.querySelector('.doc-chip').addEventListener('click', () => (st === 'upgrade' ? runUpgradeConsent() : attemptReconnect({ silent: false })));
}

/** Inline rename of the display name (Electron has no window.prompt — using it CRASHES the app).
 *  Explicit ✓/✕ controls plus Enter/Esc/blur, and — the bug that stranded the box open — finish()
 *  ALWAYS re-renders: rename() is async and never re-rendered on its own, so the old code left the
 *  input on screen whenever the name actually changed. */
function startDocRename() {
  if (!barEl) return;
  const nmEl = barEl.querySelector('.doc-nm'); if (!nmEl) return;
  const wrap = document.createElement('span'); wrap.className = 'doc-rename';
  const inp = document.createElement('input'); inp.className = 'doc-name-inp'; inp.value = doc.name;
  const ok = document.createElement('button'); ok.type = 'button'; ok.className = 'doc-rn-ok'; ok.title = 'Rename (Enter)'; ok.textContent = '✓';
  const no = document.createElement('button'); no.type = 'button'; no.className = 'doc-rn-no'; no.title = 'Cancel (Esc)'; no.textContent = '✕';
  wrap.append(inp, ok, no);
  nmEl.replaceWith(wrap); inp.focus(); inp.select();
  let done = false;
  const finish = (save) => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (save && v && v !== doc.name) rename(v); // async; render() below tears the box down regardless
    render(true); // force: on cancel the doc state is unchanged, so a skip-key render would leave the input open
  };
  wrap.addEventListener('click', (e) => e.stopPropagation()); // don't reopen the doc menu
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true)); // click-away commits
  // mousedown + preventDefault so the button acts BEFORE the input's blur-commit fires (else Cancel
  // would blur→commit before its own click could cancel).
  ok.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); finish(true); });
  no.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); finish(false); });
}

// A small "Saved ✓" toast that fades out near the status chip on each successful FILE write, instead
// of flashing "Saving…" for a single frame (which read as glitchy).
function flashSaved() {
  if (!barEl) return;
  const anchor = barEl.querySelector('.doc-chip') || barEl;
  const r = anchor.getBoundingClientRect();
  const t = document.createElement('div'); t.className = 'doc-saved-toast'; t.textContent = 'Saved ✓';
  document.body.appendChild(t);
  t.style.left = Math.round(r.left) + 'px'; t.style.top = Math.round(r.bottom + 6) + 'px';
  setTimeout(() => t.remove(), 1600); // matches the CSS fade duration
}
