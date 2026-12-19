// ui/place-mode.js — RAPID PLACEMENT MODE. The RTS/factory-builder idiom (ghost placement): once
// you've aimed the first piece, placing the next five identical ones costs almost nothing. This is
// pure interaction/orchestration — every spatial rule (fit / support / roof / column-Z) lives in
// canvas2d + the core predicates it already uses; this file never re-derives geometry.
//
// It's a MODE (state machine), not loose hotkeys:
//   Select  → click a staging group = the source (queue of one); Ctrl+click / marquee build a queue.
//   Placing → E loads a piece onto the cursor; the canvas under the pointer shows a green/red ghost;
//             left-click places (only if green); E (auto-replace on) keeps reloading until the
//             group is exhausted, then advances to the next queued group; Esc exits clean.
// W/S step the piece up/down the REAL faces in the support column under the cursor (canvas owns that).

import { state, subscribe as subscribeState, stagingItems, loadedPallets, manifestForTruck, containerEnvelope } from '../core/state.js';
import * as hk from './hotkeys.js';
import { showHold, hideHold } from './hold-hud.js';
import { session } from './session.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { paintSwatch, shortOf } from './hatch.js';
import { primaryLabel } from '../core/labels.js';

// --- the mode's state (mirrors session.js: one small mutable object + subscribe/emit) ---
const pm = {
  mode: 'select',    // 'select' | 'placing'
  loaded: false,     // placing sub-state: is a ghost currently on the cursor? (E reloads when false)
  queue: [],         // ordered list of staging BUCKET keys waiting to be placed (group 1 = queue[0])
  autoReplace: true, // after a place, load the next identical piece automatically (E·click·click·…)
  rot: 0,            // ghost yaw (R toggles 0/90)
  tipped: false,     // ghost tip (T, cartons only)
};

let getCanvases = () => [];   // provider set by trailer-views — returns the live canvas drivers
let hovered = null;           // the canvas driver the ghost is currently over (W/S route here)
let lastX = 0, lastY = 0;     // last pointer position (so E aims at where the cursor already is)
let panel = null, nextBox = null, queueEl = null, statusEl = null, autoChk = null;

const subs = new Set();
export function onPlaceMode(fn) { subs.add(fn); return () => subs.delete(fn); }
const emit = () => { for (const f of subs) f(); };

export const isPlacing = () => pm.mode === 'placing';
export const isAutoReplace = () => pm.autoReplace;

/** trailer-views registers its live canvas list here (a function so it always sees current cards). */
export function setCanvasProvider(fn) { getCanvases = fn || (() => []); }

// --- bucket helpers: a "group" in the queue is a staging bucket of identical pieces (same signature
// as the staging tiles), resolved LIVE from staging so counts tick down as pieces go on the truck. ---
const bucketKey = (it) => [it.description, it.l, it.w, it.h, it.weight, it.groupId].join('|');

// A LOADED PALLET (a built pallet + its cartons) is a distinct, single, non-identical unit — never a
// bucket of interchangeable pieces — so it gets its own key namespace. "Members" is [pallet-truck] while
// it's still built-but-unloaded, [] once loaded (loadPalletIntoTrailer removes it from state.trucks) or
// deleted — so pruneEmpty() drops it from the queue exactly like an exhausted item bucket.
const PALLET_KEY_PREFIX = '__pallet__:';
export const isPalletKey = (key) => typeof key === 'string' && key.startsWith(PALLET_KEY_PREFIX);
export const palletKeyOf = (id) => PALLET_KEY_PREFIX + id;
const palletIdOfKey = (key) => key.slice(PALLET_KEY_PREFIX.length);

function membersOf(key) {
  if (isPalletKey(key)) {
    const t = state.trucks.get(palletIdOfKey(key));
    return (t && t.kind === 'pallet') ? [t] : [];
  }
  return stagingItems().filter((it) => bucketKey(it) === key);
}
const activeKey = () => pm.queue[0] || null;
const currentItem = () => { const k = activeKey(); return k ? (membersOf(k)[0] || null) : null; };
function pruneEmpty() { pm.queue = pm.queue.filter((k) => membersOf(k).length > 0); }

// --- queue building (called from staging clicks / marquee) --------------------------------------
export function selectSource(key) { pm.queue = membersOf(key).length ? [key] : []; refresh(); }
export function addToQueue(key) { if (membersOf(key).length && !pm.queue.includes(key)) pm.queue.push(key); refresh(); }
export function addManyToQueue(keys) { for (const k of keys) if (membersOf(k).length && !pm.queue.includes(k)) pm.queue.push(k); refresh(); }
export function removeFromQueue(key) { pm.queue = pm.queue.filter((k) => k !== key); refresh(); }
export function reorderQueue(from, to) {
  if (from === to || from < 0 || from >= pm.queue.length) return;
  const [k] = pm.queue.splice(from, 1);
  pm.queue.splice(Math.max(0, Math.min(pm.queue.length, to)), 0, k);
  refresh();
}
/** Which keys are in the queue (for staging tile highlighting): the active one + the rest. */
export function queueState() { return { active: activeKey(), keys: [...pm.queue] }; }

// --- auto-replace (Ctrl+E ↔ header toggle: one source of truth) ---------------------------------
export function setAutoReplace(on) { pm.autoReplace = !!on; emit(); }
export function toggleAutoReplace() { pm.autoReplace = !pm.autoReplace; emit(); }

// --- placing lifecycle --------------------------------------------------------------------------
function enterPlacing() {
  pruneEmpty();
  if (!pm.queue.length) return;               // nothing selected → can't enter
  // Keep pm.rot / pm.tipped from the last session so a rotated run stays rotated (R still toggles).
  pm.mode = 'placing'; pm.loaded = true;
  refresh();
}
function reload() { // E with an empty cursor (auto-replace off) — load the next piece
  pruneEmpty();
  if (!pm.queue.length) { exitPlacing(); return; }
  pm.loaded = true; // inherit the current rotation for the next piece
  refresh();
}
export function exitPlacing() {
  pm.mode = 'select'; pm.loaded = false; hovered = null;
  for (const c of getCanvases()) c.placingClear?.();
  render(); emit();
}
/** A piece just landed (canvas → trailer-views → here). Advance the queue / reload the next. */
export function notifyPlaced() {
  pruneEmpty(); // drops the just-emptied bucket, so activeKey auto-advances to the next group
  if (!pm.queue.length) { exitPlacing(); return; } // whole queue cleared → back to Select
  if (pm.autoReplace) { pm.loaded = true; aimAll(); } // next identical piece keeps the current rotation
  else { pm.loaded = false; clearGhosts(); }       // manual: cursor empties, E reloads
  render(); emit();
}

// --- ghost aiming across every canvas (only the one under the cursor shows it) -------------------
/** Build the ghost spec for a LOADED PALLET source: a synthetic single-footprint "item" spanning the
 *  pallet's own l×w×deck — the exact same shape the drag-to-load path (canvas2d.startPalletDrag)
 *  already uses, so the ghost renders and behaves identically whether you drag it or E-mode it. */
function palletSpec(pallet) {
  // TRUE extent (deck union overhanging cartons), not the catalog deck size — the ghost has to show
  // the space the unit will really occupy, or E-mode aims you at a spot that won't actually fit.
  const ce = containerEnvelope(pallet.id);
  const previewItem = { id: PALLET_KEY_PREFIX + pallet.id, description: pallet.label,
    l: ce?.env.w ?? pallet.l, w: ce?.env.d ?? pallet.w,
    h: ce?.height ?? (pallet.deck || 1), weight: pallet.palletWeight || 0, kind: 'pallet', bearsLoad: true, canBeStacked: false };
  return { id: previewItem.id, item: previewItem, rot: pm.rot, tipped: false, isPallet: true, palletId: pallet.id };
}
/** The hold box is up exactly while a piece rides the cursor. Height/validity are filled in by
 *  canvas2d as the ghost aims (only it knows the resting z); this just owns appear/disappear and the
 *  piece's identity, so the box can never outlive the hold. */
function syncHoldBox() {
  if (pm.mode === 'placing' && pm.loaded) {
    const it = currentItem();
    const canTip = !!it && it.kind === 'carton' && !it.keepUpright;
    showHold({
      title: it ? (it.description || 'Placing') : 'Placing',
      note: it && it.kind === 'carton' && it.keepUpright ? 'Right side up — this piece can’t be tipped' : '',
      keys: [
        ['click', 'drop'],
        [`${hk.keyLabel('place.up')}/${hk.keyLabel('place.down')}`, 'height'],
        [hk.keyLabel('rotate'), 'rotate'],
        ...(canTip ? [[hk.keyLabel('tipSide'), 'tip side'], [hk.keyLabel('tipEnd'), 'tip end']] : []),
        ['Esc', 'exit'],
      ],
      z: 0,
    });
  } else hideHold();
}

function aimAll() {
  const key = activeKey();
  const m = key ? membersOf(key) : [];
  if (!m.length) { clearGhosts(); return; }
  // NB: pass the tip AXIS through, not a boolean — `pm.tipped && …` would collapse 'end' to true
  // and silently render an end-tipped ghost as a side-tipped one.
  const spec = isPalletKey(key) ? palletSpec(m[0]) : { id: m[0].id, item: m[0], rot: pm.rot, tipped: m[0].kind === 'carton' ? pm.tipped : false };
  hovered = null;
  for (const c of getCanvases()) { if (c.placingAim?.(spec, lastX, lastY)) hovered = c; }
}
function clearGhosts() { for (const c of getCanvases()) c.placingClear?.(); hovered = null; }
function stepZ(dir) { if (!hovered) aimAll(); hovered?.placingStep?.(dir); }

// --- keyboard + pointer (mounted once; the handlers check pm.mode themselves) --------------------
function onKey(e) {
  const t = e.target;
  if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;       // inert while typing (acceptance 10)
  if (t && t.isContentEditable) return;
  const k = e.key;
  // Every binding below comes from the ui/hotkeys.js registry rather than a literal, so remapping a
  // key in the shortcuts panel takes effect here with no further wiring.
  if (hk.matches('place.enter', e)) {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); toggleAutoReplace(); return; }
    if (!pm.queue.length && pm.mode !== 'placing') return;            // nothing to place → ignore
    e.preventDefault();
    if (pm.mode !== 'placing') enterPlacing();
    else if (!pm.loaded) reload();                                    // already loaded → E is a no-op
    return;
  }
  if (pm.mode !== 'placing') return;                                  // remaining keys are placing-only
  if (k === 'Escape') { e.preventDefault(); exitPlacing(); return; }
  if (!pm.loaded) return;
  if (e.ctrlKey || e.metaKey) return;   // Ctrl/⌘ combos belong to undo/redo etc., never to placement
  if (hk.matches('place.up', e))   { e.preventDefault(); stepZ(1); return; }
  if (hk.matches('place.down', e)) { e.preventDefault(); stepZ(-1); return; }
  if (hk.matches('rotate', e))     { e.preventDefault(); pm.rot = pm.rot === 0 ? 90 : 0; aimAll(); return; }
  const tipAxis = hk.matches('tipSide', e) ? 'side' : hk.matches('tipEnd', e) ? 'end' : null;
  if (tipAxis) {
    e.preventDefault();
    const it = currentItem();
    if (!it || it.kind !== 'carton') return;
    const cur = pm.tipped === true ? 'side' : (pm.tipped || null);   // legacy true = side
    const next = cur === tipAxis ? false : tipAxis;                  // same axis again → upright
    if (next && it.keepUpright) return;                              // keep-upright never tips
    pm.tipped = next; aimAll();
    return;
  }
}
function onPointerMove(e) { lastX = e.clientX; lastY = e.clientY; if (pm.mode === 'placing' && pm.loaded) aimAll(); }

// --- the always-on-top HUD panel (next piece + queue) -------------------------------------------
const round = (n) => Math.round(n * 10) / 10;
/** Normalize a queue key's current member into what the HUD needs to render — a bucket of identical
 *  CargoItems, or a single loaded-pallet truck (no dims, shown as "N cartons" like its staging tile). */
function pmDisplay(key) {
  const m = key ? membersOf(key) : [];
  if (!m.length) return null;
  if (isPalletKey(key)) {
    const pallet = m[0];
    const rows = manifestForTruck(pallet.id);
    const weight = (pallet.palletWeight || 0) + rows.reduce((s, r) => s + r.item.weight, 0);
    return { group: null, label: pallet.label, dimsText: `${rows.length} carton${rows.length === 1 ? '' : 's'}`, weight, count: 1 };
  }
  const it = m[0];
  const g = it.groupId ? state.groups.get(it.groupId) : null;
  const lu = session.lengthUnit;
  return {
    group: g, label: primaryLabel('staging', it, g) || it.description || '(cargo)',
    dimsText: `${round(fromCanonLength(it.l, lu))}×${round(fromCanonLength(it.w, lu))}×${round(fromCanonLength(it.h, lu))} ${lu}`,
    weight: it.weight, count: m.length,
  };
}
function refresh() {
  pruneEmpty();
  if (pm.mode === 'placing' && !pm.queue.length) { exitPlacing(); return; }
  render(); emit();
  if (pm.mode === 'placing' && pm.loaded) aimAll();
}

function render() {
  if (!panel) return;
  const show = pm.queue.length > 0 || pm.mode === 'placing';
  panel.classList.toggle('pm-open', show);
  panel.setAttribute('aria-hidden', show ? 'false' : 'true');
  if (autoChk) autoChk.checked = pm.autoReplace;
  if (!show) { nextBox.innerHTML = ''; queueEl.innerHTML = ''; statusEl.textContent = ''; return; }

  // Next-on-cursor box: swatch · ref · piece + "N of M left" for the active group.
  const d = pmDisplay(activeKey());
  nextBox.innerHTML = '';
  if (d) {
    const sw = document.createElement('span'); sw.className = 'pm-sw'; if (d.group) paintSwatch(sw, d.group, 16); else sw.style.background = '#8896a6';
    const info = document.createElement('div'); info.className = 'pm-info';
    const wu = session.weightUnit;
    info.innerHTML = `<span class="pm-ref">${esc(d.label)}</span>`
      + `<span class="pm-dims">${d.dimsText} · ${round(fromCanonWeight(d.weight, wu))} ${wu}</span>`
      + `<span class="pm-count"><b>${d.count}</b> left</span>`;
    nextBox.append(sw, info);
  } else {
    nextBox.innerHTML = `<span class="pm-empty">Group placed — advancing…</span>`;
  }

  // The hotkey legend + live height live in the shared hold box (ui/hold-hud.js) rather than here,
  // so a dragged piece and an E-mode ghost read identically in the same corner. This panel keeps the
  // queue and a plain status line.
  statusEl.textContent = pm.mode === 'placing'
    ? (pm.loaded ? 'Placing — click to drop' : `Cursor empty — press ${hk.keyLabel('place.enter')} to load the next piece`)
    : `Press ${hk.keyLabel('place.enter')} to start placing`;
  syncHoldBox();

  // Queue list (below): the ordered groups waiting. Active = queue[0]. Drag to reorder, × to remove.
  queueEl.innerHTML = '';
  pm.queue.forEach((key, i) => {
    const d = pmDisplay(key); if (!d) return;
    const row = document.createElement('div');
    row.className = 'pm-qrow' + (i === 0 ? ' pm-active' : '');
    row.draggable = true; row.dataset.idx = String(i);
    const sw = document.createElement('span'); sw.className = 'pm-qsw'; if (d.group) paintSwatch(sw, d.group, 12); else sw.style.background = '#8896a6';
    const lab = document.createElement('span'); lab.className = 'pm-qlabel'; lab.textContent = d.label;
    const cnt = document.createElement('span'); cnt.className = 'pm-qcount'; cnt.textContent = `${d.count}`;
    const x = document.createElement('button'); x.type = 'button'; x.className = 'pm-qx'; x.textContent = '×'; x.title = 'Remove from queue';
    x.addEventListener('click', (e) => { e.stopPropagation(); removeFromQueue(key); });
    row.append(sw, lab, cnt, x);
    row.addEventListener('dragstart', (e) => { pmDragFrom = i; e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; row.classList.add('pm-dragging'); });
    row.addEventListener('dragend', () => { pmDragFrom = -1; row.classList.remove('pm-dragging'); clearDropLines(); });
    // Insertion line: show a bar above (dragging up) or below (dragging down) this row so the user
    // can see exactly where the dropped group will land.
    row.addEventListener('dragover', (e) => {
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      clearDropLines();
      row.classList.add(pmDragFrom >= 0 && i <= pmDragFrom ? 'pm-drop-before' : 'pm-drop-after');
    });
    row.addEventListener('dragleave', () => row.classList.remove('pm-drop-before', 'pm-drop-after'));
    row.addEventListener('drop', (e) => { e.preventDefault(); clearDropLines(); const from = pmDragFrom >= 0 ? pmDragFrom : Number(e.dataTransfer.getData('text/plain')); reorderQueue(from, i); });
    queueEl.appendChild(row);
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let pmDragFrom = -1; // index of the queue row currently being drag-reordered (-1 = none)
function clearDropLines() { if (queueEl) for (const r of queueEl.querySelectorAll('.pm-drop-before, .pm-drop-after')) r.classList.remove('pm-drop-before', 'pm-drop-after'); }

// --- panel positioning: draggable by its header, always clamped inside the window ------------------
const DEFAULT_POS = { top: 64, right: 16 }; // CSS default (top-right)
/** Keep the panel fully on-screen (called after a drag and on window resize). */
function clampPanel() {
  if (!panel || !panel.classList.contains('pm-open')) return;
  const r = panel.getBoundingClientRect();
  if (panel.style.left === '') return; // still in default (right-anchored) position — nothing to clamp
  const maxX = Math.max(0, window.innerWidth - r.width);
  const maxY = Math.max(0, window.innerHeight - r.height);
  panel.style.left = Math.min(Math.max(0, parseFloat(panel.style.left) || 0), maxX) + 'px';
  panel.style.top = Math.min(Math.max(0, parseFloat(panel.style.top) || 0), maxY) + 'px';
}
/** Return the HUD to its default top-right position. Exported so a STATIONARY control (the toolbar)
 *  can recall it even when the panel itself has been dragged somewhere hard to reach. */
export function resetPanelPos() {
  if (!panel) return;
  panel.style.left = ''; panel.style.right = DEFAULT_POS.right + 'px'; panel.style.top = DEFAULT_POS.top + 'px';
}
function wirePanelDrag(handle) {
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    if (ev.target.closest('button, input, label')) return; // controls in the header keep working
    ev.preventDefault();
    const r = panel.getBoundingClientRect();
    const offX = ev.clientX - r.left, offY = ev.clientY - r.top;
    panel.classList.add('pm-dragging');
    const onMove = (e) => {
      const maxX = Math.max(0, window.innerWidth - r.width), maxY = Math.max(0, window.innerHeight - r.height);
      panel.style.right = 'auto'; // switch from right-anchored to left/top so we can position freely
      panel.style.left = Math.min(Math.max(0, e.clientX - offX), maxX) + 'px';
      panel.style.top = Math.min(Math.max(0, e.clientY - offY), maxY) + 'px';
    };
    const onUp = () => { panel.classList.remove('pm-dragging'); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

/** Build the HUD panel + wire the global key/pointer listeners. Call once at boot. */
export function mountPlaceMode() {
  panel = document.createElement('div');
  panel.className = 'pm-panel';
  panel.setAttribute('aria-hidden', 'true');
  panel.innerHTML = `
    <div class="pm-head">
      <span class="pm-grip" title="Drag to move">⠿</span>
      <span class="pm-title">Rapid place</span>
      <label class="pm-auto" title="After placing a piece, load the next identical one automatically (Ctrl+E)"><input type="checkbox" class="pm-autochk"> Auto-replace</label>
      <button type="button" class="pm-reset" title="Return this box to its default position">⤢</button>
      <button type="button" class="pm-close" title="Exit placement (Esc)">×</button>
    </div>
    <div class="pm-next"></div>
    <div class="pm-status"></div>
    <div class="pm-queue-h">Queue</div>
    <div class="pm-queue"></div>`;
  document.body.appendChild(panel);
  nextBox = panel.querySelector('.pm-next');
  queueEl = panel.querySelector('.pm-queue');
  statusEl = panel.querySelector('.pm-status');
  autoChk = panel.querySelector('.pm-autochk');
  autoChk.addEventListener('change', () => setAutoReplace(autoChk.checked));
  panel.querySelector('.pm-close').addEventListener('click', () => { pm.queue = []; exitPlacing(); render(); });
  panel.querySelector('.pm-reset').addEventListener('click', resetPanelPos);
  wirePanelDrag(panel.querySelector('.pm-head'));

  window.addEventListener('keydown', onKey);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('resize', clampPanel); // a shrunk window can never strand the box off-screen

  // Keep the panel counts live as pieces are placed/removed elsewhere; reset on a fresh plan.
  subscribeState((evt) => {
    if (evt.type === 'state:load') { pm.queue = []; exitPlacing(); return; }
    pruneEmpty();
    if (pm.mode === 'placing' && !pm.queue.length) { exitPlacing(); return; }
    render();
    if (pm.mode === 'placing' && pm.loaded) aimAll();
  });

  // A remap must be reflected in the legend immediately, not on the next placement event.
  hk.onHotkeys(render);

  render();
  // Console hook for live acceptance checks.
  return {
    isPlacing, isAutoReplace, selectSource, addToQueue, addManyToQueue, removeFromQueue,
    reorderQueue, queueState, setAutoReplace, toggleAutoReplace, exitPlacing,
    enter: enterPlacing, state: pm,
  };
}
