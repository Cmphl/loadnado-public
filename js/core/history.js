// core/history.js — snapshot undo/redo for the plan. Listens to state mutations and
// keeps a stack of DEEP-COPIED plan snapshots; undo/redo just resetState() to one.
// Deep copies (JSON round-trip on the already-canonical, JSON-safe plan) are essential:
// items are edited in place via Object.assign, so a shared reference would corrupt the
// history. Pure-ish: no DOM; uses Date.now for ordering (browser module, not a workflow).

import { state, subscribe } from './state.js';
import { activePlanTab, captureDocumentPlan, loadDocumentPlan, validateDocumentPlan } from './plan-tabs.js';

// Primitive event → default label. Composite ACTIONS (ship, autopack, import, delete…) override this
// via evt.action ({label,category}) stamped by state.withAction — see recording below.
const LABELS = {
  'item:add': 'Add cargo', 'item:update': 'Edit cargo', 'item:remove': 'Delete cargo',
  'placement:set': 'Move / place piece', 'placement:clear': 'Remove from truck',
  'group:add': 'Add group', 'group:color': 'Recolor group', 'group:rename': 'Rename group', 'group:remove': 'Delete group',
  'truck:add': 'Add trailer', 'truck:remove': 'Remove trailer', 'truck:margins': 'Change margins', 'truck:rename': 'Rename trailer',
};
// Every recorded entry belongs to exactly one category so the history view can filter by it. Composite
// actions carry their own category on evt.action; primitives fall back to this map.
export const HISTORY_CATEGORIES = ['cargo', 'placement', 'groups', 'lifecycle', 'equipment'];
const CATEGORY = {
  'item:add': 'cargo', 'item:update': 'cargo', 'item:remove': 'cargo',
  'placement:set': 'placement', 'placement:clear': 'placement',
  'group:add': 'groups', 'group:color': 'groups', 'group:rename': 'groups', 'group:remove': 'groups',
  'truck:add': 'equipment', 'truck:remove': 'equipment', 'truck:margins': 'equipment', 'truck:rename': 'equipment',
};
const COALESCE_MS = 600; // fold a burst of same-type edits (e.g. dragging a colour picker) into one entry
const MAX = 100;
const SAVE_CAP = 20; // how many trailing changes travel inside the saved plan JSON (keeps files small)

/** Short name of the piece / group / trailer an event acted on, for the history row.
 *  Looked up live at event time (the subject still exists then); truck:remove carries its
 *  own label since the trailer is already deleted by the time we see the event. */
function describe(evt) {
  try {
    switch (evt.type) {
      case 'item:add':      return evt.count > 1 ? evt.count + ' pieces' : evt.item?.description || 'General cargo';
      case 'item:update':   return evt.item?.description || 'General cargo';
      case 'placement:set': return state.items.get(evt.placement?.itemId)?.description || 'General cargo';
      case 'placement:clear': return state.items.get(evt.itemId)?.description || 'General cargo';
      case 'item:remove':   return evt.description || '';
      case 'group:add':     return evt.group?.label || '';
      case 'group:remove':  return evt.label || '';
      case 'group:color':
      case 'group:rename':  return state.groups.get(evt.groupId)?.label || '';
      case 'truck:add':     return evt.truck?.label || '';
      case 'truck:remove':  return evt.label || '';
      case 'truck:margins':
      case 'truck:rename':  return state.trucks.get(evt.truckId)?.label || '';
    }
  } catch { /* never let logging break a mutation */ }
  return '';
}

// Timeline model: a list of checkpoints (deep-copied plan snapshots) with a cursor. Undo/
// redo/jump just move the cursor and resetState() to that checkpoint — the entries ABOVE
// the cursor are kept (redoable, shown dimmed) so selecting an earlier row never discards
// the newer ones. Only a fresh EDIT made from an earlier point truncates the redo tail.
let changes = [];      // [{ label, detail, at }] — change i produced checkpoints[i+1]
let checkpoints = [];  // [snap0, snap1, …, snapN] — snapN = state after change N; snap0 = initial
let cur = 0;           // current checkpoint index, 0..changes.length
let applying = false;  // guard so our own resetState() isn't recorded as a new change
let installed = false; // the state subscription is installed exactly once (initHistory may re-run)
const subs = new Set();

const fire = () => { for (const f of subs) f(); };
export function subscribeHistory(fn) { subs.add(fn); return () => subs.delete(fn); }

// Snapshots are history-FREE plans (serializePlan never carries history) — that keeps the
// checkpoints from nesting a timeline inside every timeline entry. History rides ALONGSIDE the
// plan in the saved file (see exportHistory / ui/plan-io), never inside a checkpoint.
const snap = () => structuredClone(captureDocumentPlan());

/** Adopt a saved timeline if it is well-formed, else start fresh from the current state.
 *  Checkpoints are deep-cloned so later edits can't mutate the object we were handed. The
 *  invariant checkpoints.length === changes.length + 1 is enforced; anything off → fresh. */
function setTimeline(saved) {
  const cps = saved?.checkpoints, chs = saved?.changes;
  if (Array.isArray(cps) && Array.isArray(chs) && chs.length <= MAX && cps.length === chs.length + 1) {
    try {
      checkpoints = cps.map((c) => validateDocumentPlan(structuredClone(c)));
      changes = chs.map((c) => ({ label: String(c?.label || ''), category: String(c?.category || ''), detail: String(c?.detail || ''), at: Number(c?.at) || 0 }));
      cur = Number.isInteger(saved.cur) ? Math.max(0, Math.min(changes.length, saved.cur)) : changes.length;
      return;
    } catch { /* invalid history must not prevent the current plan opening */ }
  }
  checkpoints = [snap()]; changes = []; cur = 0;
}

/** Begin recording. Call AFTER the initial plan is restored/seeded so the seed isn't logged as a
 *  user change. Pass the timeline lifted from the saved plan (exportHistory shape) to resume it. */
export function initHistory(saved) {
  setTimeline(saved);
  if (installed) return; // idempotent: only the first call wires the state listener
  installed = true;
  subscribe((evt) => {
    if (applying || evt.tabSwitch) return;
    if (evt.type === 'state:load' && !evt.tabEdit) { checkpoints = [snap()]; changes = []; cur = 0; fire(); return; }
    // A composite action (evt.action) supplies its own label+category; otherwise fall back to the
    // primitive maps. No label AND no action ⇒ a non-user event (truck:active, unit:change…) → ignore.
    const label = evt.action?.label || LABELS[evt.type];
    if (!label) return;
    const category = evt.action?.category || CATEGORY[evt.type] || 'cargo';
    const detail = describe(evt);
    const now = Date.now();
    const atTip = cur === changes.length;
    const top = atTip ? changes[changes.length - 1] : null;
    if (evt.action?.coalesce !== false && top && top.label === label && now - top.at < COALESCE_MS) {
      top.at = now;                               // fold a burst into the tip change…
      if (detail && detail !== top.detail) top.detail = ''; // …dropping the name if it spanned subjects
      checkpoints[cur] = snap();                  // refresh the tip checkpoint
    } else {
      if (cur < changes.length) {                 // editing from an earlier point drops the redo tail
        changes.length = cur; checkpoints.length = cur + 1;
      }
      changes.push({ label, category, detail, at: now });
      checkpoints.push(snap());
      cur = changes.length;
      if (changes.length > MAX) { changes.shift(); checkpoints.shift(); cur--; }
    }
    fire();
  });
}

function goTo(target) {
  const t = Math.max(0, Math.min(changes.length, target));
  if (t === cur) return null;
  const moved = t > cur ? changes[t - 1] : changes[cur - 1]; // label of the change crossed
  applying = true;
  try {
    const plan = checkpoints[t];
    const id = activePlanTab();
    loadDocumentPlan(plan.tabs?.some((tab) => tab.id === id) ? { ...plan, activeTabId: id } : plan);
  } finally { applying = false; }
  cur = t; fire();
  return moved ? moved.label : null;
}

/** Undo the most recent applied change. */
export function undo() { return cur > 0 ? goTo(cur - 1) : null; }
/** Redo the next change ahead of the cursor. */
export function redo() { return cur < changes.length ? goTo(cur + 1) : null; }
/** Jump straight to a checkpoint (0 = initial, k = state after change k). Used by row clicks. */
export function jumpTo(checkpointIndex) { return goTo(checkpointIndex); }

export const canUndo = () => cur > 0;
export const canRedo = () => cur < changes.length;

/** Newest-first list of all changes for the history table. `target` is the checkpoint a
 *  click should jump to; `current` marks the applied tip; `ahead` marks redoable entries. */
export function historyList() {
  const out = [];
  for (let k = changes.length - 1; k >= 0; k--) {
    const e = changes[k];
    out.push({ target: k + 1, label: e.label, category: e.category || '', detail: e.detail || '', at: e.at, current: cur === k + 1, ahead: k + 1 > cur });
  }
  return out;
}

/** Adopt a saved timeline WITHOUT re-installing the listener — for the load paths (Open…, in-app
 *  import) that swap the whole plan. Call AFTER resetState(plan), since its state:load event resets
 *  the timeline to fresh; this restores the saved one on top. */
export function restoreHistory(saved) { setTimeline(saved); fire(); }

/** The trailing slice of the timeline to embed in a saved plan file, so undo/redo travels WITH the
 *  file. Capped to the last `cap` changes to keep files light; the window always includes the current
 *  cursor so a reload lands on the exact same state. Shape mirrors {changes, checkpoints, cur}. */
export function exportHistory(cap = SAVE_CAP) {
  const n = changes.length;
  const start = Math.min(Math.max(0, n - cap), cur); // never drop the checkpoint the plan was saved at
  return {
    changes: changes.slice(start),
    checkpoints: checkpoints.slice(start), // length stays (changes+1): invariant preserved
    cur: cur - start,
  };
}
