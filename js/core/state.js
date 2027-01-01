// state.js — single mutable state object + change notification.
// Mirrors the Sumari 2.0 pattern: one mutable state, callback bundles at the seams.

import { footprint, footprintsOverlap, orient, rotateRectCW, whyOverRoof } from './geometry.js';
import { pieceRect, pieceZSpan, unionRect, rectsOf, envelopeOf, rectsOverlap, rowsInZBand, rotateRowsCW } from './envelope.js';
import { restingZ } from './stacking.js';
import { createItem, createPlacement, createGroup } from './model.js';
import { palletContainerFromType } from './pallets.js';
import { emptyLoadOrder, reconcileLoadOrder, reorderLoadOrder, resetLoadOrder, resolveLoadOrder } from './load-order.js';


/** @typedef {import('./model.js').CargoItem} CargoItem */
/** @typedef {import('./model.js').Placement} Placement */

/** Plan-level grouping vocabulary. Mode-neutral: the two provenance tiers are shown with
 *  these labels everywhere (never "MAWB/HAWB"). One profile per plan; persisted + relabelable.
 *  tier1 = consolidation (hue), tier2 = consignment (hatch). Disable tier1 for pure single-tier. */
export const DEFAULT_PROFILE = Object.freeze({ tier1Label: 'Group', tier2Label: 'Sub-group', tier1Enabled: true });

/** Loose-load policy: what happens when a bare (no-unitId) carton is dropped straight onto a
 *  trailer. 'warn' (default) soft-confirms, 'allow-silent' just flags, 'block' refuses. Per-plan. */
export const LOOSE_POLICIES = ['warn', 'allow-silent', 'block'];

/** Stacking stability policy (per-plan): min carried fraction of a base, the tip-over design g
 *  (0 disables the height-aware tip check — see core/stacking.passesStability), and how far a carton
 *  may hang past its PALLET's deck edge when auto-stacking, as a per-edge % of the carton's own size
 *  (0 = must sit fully on the deck, 50 = centreline on the edge; see core/pack/pallet-stack.js).
 *  And two placement rules (the trailer pane's Placement rules), ON by default: `noCrush` — never a
 *  heavier piece on a lighter one — and `stackLimits` — refuse a stack taller than a piece's rated
 *  layers. Both are per-plan, like their neighbours, so a plan's rules travel with its file; No crush
 *  used to be a browser-session flag that reset every launch and governed nothing. */
export const DEFAULT_STACKING = Object.freeze({ minSupport: 0.9, tipG: 0.5, overhangPct: 0, noCrush: true, stackLimits: true });

/** A pallet SLAB is the internal deck artifact materialised by loadPalletIntoTrailer (it carries
 *  palletType + deck). Those are transient — consumed when they leave a trailer, pruned if stranded.
 *  Real pallet CARGO the user entered (kind:'pallet', NO palletType) is ordinary cargo: it lives in
 *  staging and must survive load / drag-out. Discriminating on palletType is what stops a plan full
 *  of pallet cargo from vanishing on reload (only the slab was ever meant to be auto-deleted). */
export const isPalletSlab = (it) => !!it && it.kind === 'pallet' && it.palletType != null;

export const state = {
  items:      new Map(),   // id -> CargoItem
  groups:     new Map(),   // id -> Group
  trucks:     new Map(),   // id -> Truck
  placements: new Map(),   // itemId -> Placement   (item is placed in exactly one truck)
  activeTruckId: null,
  groupingProfile: { ...DEFAULT_PROFILE },
  looseLoadPolicy: 'warn',
  stacking: { ...DEFAULT_STACKING },
  loadOrder: emptyLoadOrder(), // stored, editable load-order layer (sparse overrides on the derived order)
};

const _subs = new Set();
export function subscribe(fn) { _subs.add(fn); return () => _subs.delete(fn); }

// Action hint: composites (ship, autopack, import, delete…) run their mutation burst inside
// withAction() so every event they emit carries a single {label, category} — the history layer reads
// evt.action to record ONE well-labelled, correctly-categorized entry instead of a pile of primitives.
// Purely additive: nothing here changes state; a subscriber that ignores evt.action is unaffected.
let _action = null;
export function withAction(hint, fn) {
  const prev = _action; _action = hint || null;
  try { return fn(); } finally { _action = prev; }
}
export function emit(evt) {
  if (_action && evt && evt.action === undefined) evt.action = _action;
  for (const fn of _subs) fn(evt);
}

// --- mutations (the only functions allowed to write state) ---

export function addItem(item)   { state.items.set(item.id, item); emit({ type: 'item:add', item }); }

/** Publish a validated intake as a single mutation so repaint, autosave, and history run once. */
export function addCargoBatch(items, groups, { standby = false } = {}) {
  if (!items.length) return;
  for (const group of groups) state.groups.set(group.id, group);
  for (const item of items) {
    if (standby) item.standby = true;
    state.items.set(item.id, item);
  }
  emit({ type: 'item:add', item: items[0], count: items.length });
}
export function addGroup(group) { state.groups.set(group.id, group); emit({ type: 'group:add', group }); }
export function addTruck(truck) { state.trucks.set(truck.id, truck); emit({ type: 'truck:add', truck }); }

/** Next auto-numbered label for a freshly created container: "<base> N", where N is one past
 *  the highest existing "<base>" / "<base> K" among current trucks. So the first 53' dry van is
 *  "53' dry van 1", the next "53' dry van 2", and likewise per pallet type. Bare (unnumbered)
 *  legacy labels count as 1 so a new one lands at 2.
 *
 *  A pallet ALREADY loaded onto a trailer is removed from state.trucks (loadPalletIntoTrailer) —
 *  its number survives only as the on-trailer slab's unitLabel. Scanning trucks alone therefore
 *  "forgets" every number as soon as its pallet is loaded, and the next pallet built reissues it
 *  (two pallets both "Wood 48×40 (GMA) 1"). Scan loaded slabs too so numbering stays sequential
 *  across the whole shipment, not just what's currently sitting in staging. */
export function nextNumberedLabel(base) {
  const b = String(base).trim();
  const esc = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc}(?:\\s+(\\d+))?$`);
  let maxN = 0;
  for (const t of state.trucks.values()) {
    const m = re.exec((t.label || '').trim());
    if (m) maxN = Math.max(maxN, m[1] ? parseInt(m[1], 10) : 1);
  }
  for (const it of state.items.values()) {
    if (!isPalletSlab(it)) continue;
    const m = re.exec((it.unitLabel || '').trim());
    if (m) maxN = Math.max(maxN, m[1] ? parseInt(m[1], 10) : 1);
  }
  return `${b} ${maxN + 1}`;
}

/** Change which truck the canvas/manifest are looking at. */
export function setActiveTruck(truckId) { state.activeTruckId = truckId; emit({ type: 'truck:active', truckId }); }

/** Remove a truck; its placed items return to staging (placements dropped). */
export function removeTruck(truckId) {
  const label = state.trucks.get(truckId)?.label; // capture before delete so history can name it
  for (const [itemId, p] of state.placements) if (p.truckId === truckId) state.placements.delete(itemId);
  state.trucks.delete(truckId);
  if (state.activeTruckId === truckId) state.activeTruckId = state.trucks.keys().next().value ?? null;
  reconcileOrderState(); // its pieces left the deck → drop any pins for them
  emit({ type: 'truck:remove', truckId, label });
}

/** Set a truck's keep-out margins (canonical units). Repaints panes + revalidates. */
export function setTruckMargins(truckId, margins) {
  const t = state.trucks.get(truckId);
  if (t) { t.margins = margins; emit({ type: 'truck:margins', truckId, margins }); }
}

/** Rename a truck. Every pane that shows the label (tabs, plan header, manifest,
 *  iso caption, Excel export) picks it up on this event. */
export function renameTruck(truckId, label) {
  const t = state.trucks.get(truckId);
  if (t) { t.label = label; emit({ type: 'truck:rename', truckId, label }); }
}

/** Recolor a group (tag). All panes reading the color repaint on this event. */
export function setGroupColor(groupId, color) {
  const g = state.groups.get(groupId);
  if (g) { g.color = color; emit({ type: 'group:color', groupId, color }); }
}
/** Rename a group (tag). */
export function renameGroup(groupId, label) {
  const g = state.groups.get(groupId);
  if (g) { g.label = label; emit({ type: 'group:rename', groupId, label }); }
}

/** Relabel / toggle the plan's grouping tiers. Every label-bearing pane re-renders on
 *  'profile:change'. Patch is partial: {tier1Label?, tier2Label?, tier1Enabled?}. */
export function setGroupingProfile(patch) {
  Object.assign(state.groupingProfile, patch);
  emit({ type: 'profile:change', profile: state.groupingProfile });
}

/** Set the label-field order for one display section (2D / 3D / report / groups). Lives inside
 *  groupingProfile so it persists with the plan; emitting a state event re-renders every view and
 *  triggers autosave. `order` is an array of field keys ('group'|'subgroup'|'desc'). */
export function setLabelOrder(section, order) {
  const gp = state.groupingProfile || (state.groupingProfile = {});
  gp.labelOrder = { ...(gp.labelOrder || {}), [section]: [...order] };
  emit({ type: 'labels:change', section });
}

/** Set the plan's loose-load policy ('warn' | 'allow-silent' | 'block'). */
export function setLooseLoadPolicy(policy) {
  if (!LOOSE_POLICIES.includes(policy)) return;
  state.looseLoadPolicy = policy;
  emit({ type: 'loosepolicy:change', policy });
}

/** Set the stacking stability policy (partial: {minSupport?, tipG?}). */
export function setStacking(patch) {
  Object.assign(state.stacking, patch);
  emit({ type: 'stacking:change', stacking: state.stacking });
}

// --- load order: a stored, editable layer resolved on top of the derived sequence. -----------
// Reconcile prunes overrides whose piece is no longer placed anywhere; runs on the removal seams
// so a pin drops cleanly when its piece leaves the deck. New/moved pieces re-derive automatically.
function reconcileOrderState() {
  const rows = [...state.placements.keys()].map((id) => ({ item: { id } }));
  const next = reconcileLoadOrder(rows, state.loadOrder);
  if (next !== state.loadOrder) { state.loadOrder = next; emit({ type: 'loadorder:change', loadOrder: state.loadOrder }); }
}
/** The resolved order for one truck: {order:placementIds[], conflicts[]}. The single read API —
 *  cards, poster, and the editor all call this; nothing reads a stored integer directly. */
export function resolvedLoadOrder(truckId) {
  return resolveLoadOrder(manifestForTruck(truckId), state.trucks.get(truckId), state.loadOrder);
}
/** Editing verb: pin `placementId` (itemId) to `targetIndex` in the truck's resolved order. */
export function reorderLoad(truckId, placementId, targetIndex) {
  state.loadOrder = reorderLoadOrder(manifestForTruck(truckId), state.trucks.get(truckId), state.loadOrder, placementId, targetIndex);
  emit({ type: 'loadorder:change', loadOrder: state.loadOrder });
}
/** Reset the whole load order back to fully-derived (forget every override). */
export function resetLoad() {
  state.loadOrder = resetLoadOrder(state.loadOrder);
  emit({ type: 'loadorder:change', loadOrder: state.loadOrder });
}

/** Duplicate one piece: a fresh STAGING copy (unplaced) of its full spec — dims, weight, group,
 *  stacking flags, provenance. The copy never inherits a placement / standby / shipped state. */
export function duplicateItem(itemId) {
  const it = state.items.get(itemId);
  if (!it) return null;
  const clone = createItem({
    description: it.description, l: it.l, w: it.w, h: it.h, weight: it.weight, groupId: it.groupId,
    bearsLoad: it.bearsLoad, canBeStacked: it.canBeStacked, maxWeightOnTop: it.maxWeightOnTop,
    maxStackLayers: it.maxStackLayers, kind: it.kind, keepUpright: it.keepUpright, provenance: { ...it.provenance },
  });
  addItem(clone); // emits item:add
  return clone.id;
}

/** Delete one piece entirely (drops its placement first if it's on a truck, settling the rest). */
export function removeItem(itemId) {
  if (!state.items.has(itemId)) return;
  const description = state.items.get(itemId)?.description || ''; // capture before delete for the history label
  return withAction({ label: 'Delete cargo', category: 'cargo' }, () => {
    if (state.placements.has(itemId)) unplace(itemId); // settles pieces above + reconciles order + emits
    state.items.delete(itemId);
    emit({ type: 'item:remove', itemId, description });
  });
}

/** Delete a whole group: the group tag AND every piece in it (placed pieces leave their trucks). */
export function removeGroup(groupId) {
  if (!state.groups.has(groupId)) return;
  const label = state.groups.get(groupId)?.label || ''; // capture before delete for the history label
  return withAction({ label: 'Delete group', category: 'groups' }, () => {
    const ids = [...state.items.values()].filter((i) => i.groupId === groupId).map((i) => i.id);
    const affected = new Set(ids.map(id => state.placements.get(id)?.truckId));
    for (const id of ids) { state.placements.delete(id); state.items.delete(id); }
    for (const tid of affected) if (tid != null) settleInPlace(tid);
    state.groups.delete(groupId);
    reconcileOrderState();
    emit({ type: 'group:remove', groupId, label });
  });
}

/** Edit an existing CargoItem in place (dims/weight/flags/desc/group). CargoItem is
 *  otherwise immutable identity; this is the one sanctioned edit path. Callers pass a
 *  CANONICAL patch and are responsible for re-validating any placement afterward. */
export function updateItem(itemId, patch) {
  const it = state.items.get(itemId);
  if (!it) return;
  const p = state.placements.get(itemId);
  const resized = p && ['l', 'w', 'h'].some(k => k in patch && patch[k] !== it[k]);
  Object.assign(it, patch);
  if (resized) settleInPlace(p.truckId);
  emit({ type: 'item:update', item: it });
}

// --- cargo lifecycle mutations (the only writers of the standby / shipped flags) -------------
// All emit a single 'item:update' after mutating the batch, so every pane (groups, staging, canvas,
// manifest, lifecycle panel) repaints once from the settled state. Absent flags stay absent.

/** Move pieces to standby: set standby=true on the given ids that are currently in STAGING only
 *  (no placement, not shipped). Placed cargo is never pulled off a trailer by this. */
export function moveToStandby(itemIds) {
  return withAction({ label: 'Move to standby', category: 'lifecycle' }, () => {
    let last = null;
    for (const id of itemIds) {
      const it = state.items.get(id);
      if (!it || it.shipped || state.placements.has(id)) continue; // staging pieces only
      if (!it.standby) { it.standby = true; last = it; }
    }
    if (last) emit({ type: 'item:update', item: last });
  });
}

/** Pull pieces back from standby to staging: clear the standby flag. */
export function moveToStaging(itemIds) {
  return withAction({ label: 'Return to staging', category: 'lifecycle' }, () => {
    let last = null;
    for (const id of itemIds) {
      const it = state.items.get(id);
      if (it && it.standby) { delete it.standby; last = it; }
    }
    if (last) emit({ type: 'item:update', item: last });
  });
}

/** Ship / unship pieces (per-piece, so partial ship works). Shipping freezes them and drops them
 *  from every live calc (manifestForTruck excludes shipped); unshipping restores their prior state
 *  (on-trailer if the placement remains, else staging). Fully reversible record-keeping. */
export function setShipped(itemIds, shipped) {
  return withAction({ label: shipped ? 'Ship' : 'Unship', category: 'lifecycle' }, () => {
    const affected = new Set();
    let last = null;
    for (const id of itemIds) {
      const it = state.items.get(id);
      if (!it) continue;
      const p = state.placements.get(id);
      if (p && !!it.shipped !== !!shipped) affected.add(p.truckId);
      if (shipped && !it.shipped) { it.shipped = true; last = it; }
      else if (!shipped && it.shipped) { delete it.shipped; last = it; }
    }
    for (const tid of affected) settleInPlace(tid);
    // The resolved load order derives fresh from manifestForTruck (which now excludes shipped), so
    // shipped pieces drop out of the sequence automatically — no override reconciliation needed here.
    if (last) emit({ type: 'item:update', item: last });
  });
}

/** Bulk-replace all state from a serialized plan (see core/persist.js). One
 *  'state:load' event tells every pane to repaint from scratch. */
/**
 * Replace the whole plan.
 *
 * `settle` re-applies gravity to every truck before the load event. OFF by default and deliberately
 * so: undo/redo restores through here too, and a checkpoint has to come back byte-identical or the
 * timeline lies. The two PLAN-LOAD paths in the ui layer opt in, because a stored plan can carry a
 * placement that physics no longer agrees with — a plan in the wild had a carton settled 19.7 inches
 * above the pallet on a support it only touched at the edge (see accept-flush-neighbour). Gravity is
 * an invariant the editor enforces on every drop, not a preference, so a piece that violates it is
 * corrupt data in the same way a stranded pallet slab is, and gets the same treatment on load.
 *
 * It moves nothing that is already resting: restingZ returns a correctly-placed piece's own z.
 */
export function resetState(snapshot = {}, { settle = false, tabSwitch = false, tabEdit = false, tabbed = false } = {}) {
  state.items.clear(); state.groups.clear(); state.trucks.clear(); state.placements.clear();
  for (const it of snapshot.items || []) state.items.set(it.id, it);
  for (const g of snapshot.groups || []) state.groups.set(g.id, g);
  for (const t of snapshot.trucks || []) state.trucks.set(t.id, t);
  for (const p of snapshot.placements || []) state.placements.set(p.itemId, p);
  // Drop any stranded pallet SLAB artifacts (the internal deck, palletType-tagged) with no placement.
  // Those must never exist unplaced. CRUCIAL: only slabs — real pallet CARGO the user entered
  // (kind:'pallet', no palletType) is ordinary staging cargo and must NOT be pruned, or a plan full
  // of unplaced pallets would vanish on reload.
  for (const [id, it] of [...state.items]) if (isPalletSlab(it) && !state.placements.has(id)) state.items.delete(id);
  state.activeTruckId = snapshot.activeTruckId ?? state.trucks.keys().next().value ?? null;
  state.groupingProfile = { ...DEFAULT_PROFILE, ...(snapshot.groupingProfile || {}) };
  state.looseLoadPolicy = LOOSE_POLICIES.includes(snapshot.looseLoadPolicy) ? snapshot.looseLoadPolicy : 'warn';
  state.stacking = { ...DEFAULT_STACKING, ...(snapshot.stacking || {}) };
  // Load order is additive/optional: absent = fully derived. Reconcile against the restored
  // placements so any stale pins (pieces since removed) drop on load.
  state.loadOrder = reconcileLoadOrder([...state.placements.keys()].map((id) => ({ item: { id } })),
    snapshot.loadOrder && Array.isArray(snapshot.loadOrder.overrides) ? snapshot.loadOrder : emptyLoadOrder());
  // Before the single load event, so it costs no extra redraw and records no history entry.
  if (settle) for (const id of state.trucks.keys()) settleInPlace(id);
  emit({ type: 'state:load', tabSwitch, tabEdit, tabbed });
}

/** Gravity: re-drop every piece on a truck onto its real support so nothing floats.
 *  Processes bottom-up; each piece falls to the LOWEST height it rests at over the
 *  already-settled pieces (core/stacking.restingZ) — so it tucks under an overhang or
 *  into a gap, not onto the tallest thing. Mutates placement.z in place (no per-piece
 *  event — the caller emits one). Fixes "remove the middle of a 3-high stack and the
 *  top floats". */
function settleInPlace(truckId) {
  // Present every piece with its TIPPED orientation applied (W↔H) so the resting-height math
  // sees the real footprint + height it occupies — otherwise a carton laid on its side reports
  // its upright height and everything resting on it floats (or intersects). Mirrors manifestForTruck.
  const orientOf = (p) => { const it = state.items.get(p.itemId); return it ? orient(it, p.tipped) : it; };
  const rows = [];
  // Shipped cargo has physically left — it must not act as gravity support for live pieces.
  for (const p of state.placements.values()) if (p.truckId === truckId && !state.items.get(p.itemId)?.shipped) rows.push(p);
  rows.sort((a, b) => a.z - b.z);
  const settled = [];
  for (const p of rows) {
    const it = orientOf(p); if (!it) continue;
    p.z = restingZ(it, p.rot, p.x, p.y, settled.map((s) => ({ item: orientOf(s), placement: s })));
    settled.push(p);
  }
}

/** Placing / moving an item = writing one placement. Drag/drop calls only this. */
export function place(placement) {
  const prev = state.placements.get(placement.itemId);
  state.placements.set(placement.itemId, placement);
  settleInPlace(placement.truckId); // re-settle so moving a support doesn't leave floaters
  // A cross-truck move re-settles the SOURCE too: pieces that rested on the departed one fall.
  if (prev && prev.truckId !== placement.truckId) settleInPlace(prev.truckId);
  emit({ type: 'placement:set', placement });
}
export function unplace(itemId) {
  const p = state.placements.get(itemId);
  const item = state.items.get(itemId);
  // A unit base leaves the trailer with its bound members (they can't stay floating). Membership
  // lives on the placement, so removing the placements is all it takes.
  const members = (p && p.unitId === itemId)
    ? [...state.placements.entries()].filter(([id, pp]) => id !== itemId && pp.unitId === itemId).map(([id]) => id)
    : [];
  state.placements.delete(itemId);
  for (const id of members) state.placements.delete(id);
  // A pallet SLAB is an internal artifact that only exists while loaded on a trailer (see
  // loadPalletIntoTrailer). It must never linger as a bare, un-draggable staging item, so removing
  // it from the deck by ANY path consumes the slab item too. (unloadPalletFromTrailer rebuilds the
  // pallet container first, so the cartons survive; a plain remove just drops the empty deck.)
  // Only SLABS — real pallet cargo returns to staging like anything else (never deleted).
  if (isPalletSlab(item)) state.items.delete(itemId);
  if (p) settleInPlace(p.truckId); // pieces above the removed one fall onto the next support
  reconcileOrderState(); // the unplaced piece(s) left the deck → drop any pins for them
  emit({ type: 'placement:clear', itemId });
  for (const id of members) emit({ type: 'placement:clear', itemId: id });
}

/** Batched placement: write MANY placements, settle each affected truck ONCE, and emit a SINGLE
 *  event — instead of one settle + one full re-render per piece. A 72-carton pallet duplicate /
 *  drop went O(n²) settle × n renders; this makes it one settle pass + one repaint. Used by the
 *  bulk pallet operations (duplicatePallet, loadPalletIntoTrailer). */
export function placeMany(placements) {
  if (!placements?.length) return;
  const trucks = new Set(placements.map((p) => p.truckId));
  for (const pl of placements) {
    const prev = state.placements.get(pl.itemId);
    if (prev) trucks.add(prev.truckId);
    state.placements.set(pl.itemId, pl);
  }
  for (const tid of trucks) settleInPlace(tid);
  reconcileOrderState();
  emit({ type: 'placement:set', batch: true }); // one coalesced repaint (panes react to placement:set)
}

// --- pallet units: an explicit link (on the placement) for "these travel together". Three
// deliberate verbs — bind / split / dissolve — so geometry (where) and membership (what travels)
// never silently override each other. A plain manual drop never auto-links.

/**
 * Bind a base and everything that travels with it into one unit (unitId = base id).
 *
 * The membership rule is the TRANSITIVE CLOSURE of "is in direct contact with, vertically" starting
 * from the base — a flood fill over resting relationships, in BOTH directions:
 *   • upward   — anything resting on a member joins (a carton on the deck, a carton on that carton);
 *   • downward — anything a member RESTS ON joins. This is the tandem case: a crate laid across TWO
 *     pallet decks rests on both, so binding either deck pulls in the crate AND the second deck.
 *     They physically cannot be moved independently, so they must be one unit.
 *
 * This replaces the older rule ("anything at or above the base's top face whose footprint overlaps
 * the BASE's footprint"), which was both too narrow and too loose: it missed a second-layer carton
 * offset far enough to clear the deck outline while still resting squarely on the layer below it, and
 * it would sweep in a piece merely floating somewhere above the base without touching it at all.
 */
export function bindUnit(baseId) {
  const bp = state.placements.get(baseId); const base = state.items.get(baseId);
  if (!bp || !base) return;
  const rows = rawRowsOnTruck(bp.truckId).map((r) => ({
    id: r.item.id, rect: pieceRect(r.item, r.placement), span: pieceZSpan(r.item, r.placement),
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (!byId.has(baseId)) return;
  // Flush vertical contact (0.5" tolerance, matching stackingSupports' "top face flush under us")
  // AND footprint overlap = "these two touch and one carries the other".
  const touches = (a, b) =>
    (Math.abs(a.span.z0 - b.span.z1) < 0.5 || Math.abs(b.span.z0 - a.span.z1) < 0.5)
    && footprintsOverlap(a.rect, b.rect);

  const inUnit = new Set([baseId]);
  const queue = [byId.get(baseId)];
  while (queue.length) {                       // BFS — each row is enqueued at most once
    const cur = queue.shift();
    for (const r of rows) {
      if (inUnit.has(r.id) || !touches(cur, r)) continue;
      inUnit.add(r.id); queue.push(r);
    }
  }
  for (const id of inUnit) { const pp = state.placements.get(id); if (pp) pp.unitId = baseId; }
  emit({ type: 'unit:change', baseId });
}

/** Split one member out of its unit (it stays put, now independent). No-op on a base. */
export function splitFromUnit(itemId) {
  const p = state.placements.get(itemId);
  if (!p || !p.unitId || p.unitId === itemId) return; // only non-base members split out
  p.unitId = null;
  emit({ type: 'unit:change', baseId: null, itemId });
}

/** Dissolve a whole unit: clear the link on the base and every member (nothing moves). */
export function dissolveUnit(baseId) {
  let touched = false;
  for (const pp of state.placements.values()) if (pp.unitId === baseId) { pp.unitId = null; touched = true; }
  if (touched) emit({ type: 'unit:change', baseId: null });
}

/** Non-shipped {item, placement} rows on a truck. Local mini-join so the envelope helpers below
 *  don't depend on manifestForTruck (defined further down and tip-orients its items already). */
function rawRowsOnTruck(truckId) {
  const out = [];
  for (const p of state.placements.values()) {
    if (p.truckId !== truckId) continue;
    const item = state.items.get(p.itemId);
    if (!item || item.shipped) continue;
    out.push({ item, placement: p });
  }
  return out;
}

/** TRUE envelope of a bound unit — its base PLUS every member riding on it, overhang included.
 *  This is the number that used to be the slab's nominal catalog deck size. null if not a unit. */
export function unitEnvelope(baseId) {
  const bp = state.placements.get(baseId);
  if (!bp) return null;
  return envelopeOf(rawRowsOnTruck(bp.truckId).filter((r) => r.placement.unitId === baseId || r.item.id === baseId));
}

/** Rows belonging to one bound unit: the base plus everything whose placement points at it. */
function unitRows(baseId) {
  const bp = state.placements.get(baseId);
  if (!bp) return [];
  return rawRowsOnTruck(bp.truckId).filter((r) => r.placement.unitId === baseId || r.item.id === baseId);
}

/**
 * Turn a whole bound unit (a loaded pallet and every carton riding on it) 90° CW where it stands.
 *
 * This is what "rotate" has to mean for a unit. Rotating only the piece the user happened to click —
 * which is what the plain per-piece rotate did, since clicking a loaded pallet selects the TOPMOST
 * carton under the cursor — either does nothing visible (a cube carton) or spins one box on a deck
 * that stayed put. Neither is the ask: the deck has to come round with its freight.
 *
 * Rigid, and a TRUE quarter-turn (core/envelope.rotateRowsCW → geometry.rotateRectCW), so the
 * arrangement is never mirrored: a carton overhanging the driver side comes back overhanging the
 * tail, not the curb side. Refuses (returns ok:false) rather than half-applying if the turned unit
 * would leave the trailer or run into something — the whole point is that the unit stays intact.
 *
 * Validated at TRUE extent in BOTH directions, same as a drop: the turned unit is tested by the
 * rects it really occupies, and the obstacles are every non-member row whose vertical span overlaps
 * the unit's height band (a neighbouring pallet's overhanging cartons ride at deck height and are a
 * real obstacle — a z≈0-only check can't see them).
 *
 * @returns {{ok:boolean, reason?:string}}
 */
export function rotateUnit(baseId, k = 1) {
  const bp = state.placements.get(baseId);
  if (!bp) return { ok: false, reason: 'not placed' };
  const truck = state.trucks.get(bp.truckId);
  if (!truck) return { ok: false, reason: 'no truck' };
  const rows = unitRows(baseId);
  if (!rows.length) return { ok: false, reason: 'not a unit' };
  if (((k % 4) + 4) % 4 === 0) return { ok: true };

  const turned = rotateRowsCW(rows, k);
  const byId = new Map(rows.map((r) => [r.item.id, r]));
  const memberIds = new Set(byId.keys());

  // Bounds: the turned envelope must sit inside the usable floor (margins included).
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  const turnedRects = turned.map((t) => {
    const r = byId.get(t.itemId);
    return pieceRect(r.item, { ...r.placement, x: t.x, y: t.y, rot: t.rot });
  });
  const env = unionRect(turnedRects);
  if (env.x < m.nose - 1e-6 || env.y < m.side - 1e-6) return { ok: false, reason: 'off the deck' };
  if (env.x + env.w > truck.l - m.tail + 1e-6 || env.y + env.d > truck.w - m.side + 1e-6) return { ok: false, reason: 'off the deck' };

  // Collision: every non-member row sharing the unit's height band.
  let z0 = Infinity, z1 = -Infinity;
  for (const r of rows) { const s = pieceZSpan(r.item, r.placement); z0 = Math.min(z0, s.z0); z1 = Math.max(z1, s.z1); }
  const others = rawRowsOnTruck(truck.id).filter((r) => !memberIds.has(r.item.id));
  const blockers = rectsOf(rowsInZBand(others, z0, z1));
  for (const box of turnedRects) if (rectsOverlap(blockers, box)) return { ok: false, reason: 'blocked' };

  const batch = turned.map((t) => {
    const r = byId.get(t.itemId);
    return createPlacement({ itemId: t.itemId, truckId: truck.id, x: t.x, y: t.y, z: r.placement.z,
      rot: t.rot, unitId: r.placement.unitId ?? null, tipped: r.placement.tipped ?? false });
  });
  placeMany(batch);
  return { ok: true };
}

/** TRUE size of a BUILT pallet still in the Palletize workspace, in container-LOCAL coordinates:
 *  the deck rect (0,0,l,w) unioned with every carton on it, plus the unit's total height.
 *  `env.x`/`env.y` can be NEGATIVE when a carton overhangs toward the deck's origin corner, so a
 *  caller placing the deck at (x,y) occupies (x+env.x, y+env.y) — never assume the envelope starts
 *  at the deck corner. Returns null if the pallet doesn't exist. */
export function containerEnvelope(truckId) {
  const pallet = state.trucks.get(truckId);
  if (!pallet) return null;
  const rows = rawRowsOnTruck(truckId);
  const deckRect = { x: 0, y: 0, w: pallet.l, d: pallet.w };
  const deck = pallet.deck || 0;
  let top = 0;
  for (const r of rows) top = Math.max(top, pieceZSpan(r.item, r.placement).z1);
  return { env: unionRect([deckRect, ...rectsOf(rows)]), height: deck + top, deck };
}

/** Is a unit whose container-local envelope is `env` and whose total height is `height` clear to
 *  drop with its DECK ORIGIN at (x,y)?  Envelope-aware in both directions: the incoming unit is
 *  tested at its TRUE extent (overhang included), and the obstacles are every piece whose vertical
 *  span overlaps the incoming unit's height band — not just floor-level (z≈0) cargo. That z-band
 *  widening is the actual fix: an already-loaded pallet's overhanging cartons ride at deck height,
 *  so a z≈0-only obstacle set could never see them and would happily pack a second pallet into the
 *  airspace they occupy. */
function spotClear(truck, env, height, x, y) {
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  const box = { x: x + env.x, y: y + env.y, w: env.w, d: env.d };
  if (box.x < m.nose - 1e-6 || box.y < m.side - 1e-6) return false;
  if (box.x + box.w > truck.l - m.tail + 1e-6 || box.y + box.d > truck.w - m.side + 1e-6) return false;
  const blockers = rectsOf(rowsInZBand(rawRowsOnTruck(truck.id), 0, height));
  return !rectsOverlap(blockers, box);
}
/** First free floor spot (rot 0) for a unit of envelope `env` / height `height`, scanning nose→tail,
 *  side→side on a coarse grid. Returns the DECK ORIGIN {x,y} (not the envelope corner) or null. */
function firstFreeSpot(truck, env, height, step = 6) {
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  // Scan over deck-origin positions such that the ENVELOPE stays inside the usable floor.
  for (let y = m.side - env.y; y + env.y + env.d <= truck.w - m.side + 1e-6; y += step) {
    for (let x = m.nose - env.x; x + env.x + env.w <= truck.l - m.tail + 1e-6; x += step) {
      if (spotClear(truck, env, height, x, y)) return { x, y };
    }
  }
  return null;
}

// (retired) makePalletGroup / palletMaterialGroup colours — a loaded pallet no longer mints a group.
// Its display identity is derived from the slab's itemId (core/pallet-identity.js); cartons keep
// their own provenance group. unitId is the sole unit binding (L1).

/**
 * Load a built pallet (a pallet mini-container + its cartons) into a real trailer as one bound
 * unit: materialise a pallet-slab cargo item on the trailer floor, move the cartons onto it
 * (offset by the deck height), bind the whole thing (move-as-one), group them under an
 * auto-named "<Material> Pallet N" unit, and remove the now-empty pallet container. No
 * duplication — the cartons are moved, not copied.
 * `pos` is the TRUE ENVELOPE's min corner on the trailer — the rectangle the operator actually sees
 * while dragging (deck ∪ overhanging cartons), not the deck origin. Those differ whenever a carton
 * overhangs toward the deck's origin corner (env.x/env.y go negative), and treating one as the other
 * dropped the unit offset from its own ghost. The deck origin is derived from it here, in the one
 * place that knows the envelope.
 *
 * `rot` (0|90) turns the whole unit as it loads — deck AND cartons — through a true quarter-turn
 * (geometry.rotateRectCW), so the arrangement is rotated, never mirrored.
 *
 * @returns {{ok:boolean, reason?:string, slabId?:string}}
 */
export function loadPalletIntoTrailer(palletId, truckId, pos = null, rot = 0) {
  const pallet = state.trucks.get(palletId);
  const truck = state.trucks.get(truckId);
  if (!pallet || pallet.kind !== 'pallet') return { ok: false, reason: 'not a pallet' };
  if (!truck || truck.kind === 'pallet') return { ok: false, reason: 'no trailer' };
  const cartons = [...state.placements.values()].filter(p => p.truckId === palletId);
  if (!cartons.length) return { ok: false, reason: 'empty pallet' };
  const deck = pallet.deck || 0;
  // TRUE extent, not the catalog deck size: cartons routinely overhang, and the whole unit has to
  // clear its neighbours by what it ACTUALLY occupies (core/envelope.js).
  const ce = containerEnvelope(palletId);
  const height = ce.height;
  if (whyOverRoof(truck, 0, height)) return { ok: false, reason: 'pallet exceeds trailer height' };
  const k = rot === 90 ? 1 : 0;
  // Turn the pallet's own frame first, then work entirely in the TURNED frame: the deck rect
  // (0,0,l,w) maps to (0,0,w,l), so the deck origin stays the local origin and every carton's local
  // rect goes through the same rigid map.
  const env = k ? rotateRectCW(ce.env, k, pallet.l, pallet.w) : ce.env;
  const localOf = (cp) => {
    if (!k) return { x: cp.x, y: cp.y, rot: cp.rot || 0 };
    const it = state.items.get(cp.itemId);
    const f = footprint(orient(it, cp.tipped), cp.rot);
    const t = rotateRectCW({ x: cp.x, y: cp.y, w: f.w, d: f.d }, k, pallet.l, pallet.w);
    return { x: t.x, y: t.y, rot: cp.rot === 90 ? 0 : 90 };
  };
  // Use the requested drop spot when given (from a drag) and it's clear; otherwise auto-place.
  // pos is the envelope corner the user aimed at → deck origin is that minus the envelope offset.
  let spot = null;
  if (pos && Number.isFinite(pos.x)) {
    const x = Math.max(0, pos.x - env.x), y = Math.max(0, pos.y - env.y);
    if (spotClear(truck, env, height, x, y)) spot = { x, y };
  }
  if (!spot) spot = firstFreeSpot(truck, env, height);
  if (!spot) return { ok: false, reason: 'no room on trailer' };
  // Reuse the pallet's existing "<Material> Pallet N" group across load/unload round-trips.
  // The pallet unit's DISPLAY identity lives on the slab (unitLabel + a colour derived from
  // originId), NOT in a minted group. Cartons keep their own provenance group untouched —
  // identity is intrinsic to the piece and must not change because of which pallet it sits on (L1/L2).
  const slab = createItem({
    description: pallet.label || 'Pallet', l: pallet.l, w: pallet.w, h: deck || 1,
    weight: pallet.palletWeight || 0, kind: 'pallet', bearsLoad: true, canBeStacked: false,
    groupId: null,
  });
  slab.palletType = pallet.palletType; slab.deck = deck; // so the unit can be rebuilt on unload
  slab.unitLabel = pallet.label || 'Pallet';             // stable display label for the unit (carries a user rename)
  slab.originId = pallet.originId || pallet.id;          // persistent colour-hash key — survives unload/reload
  state.items.set(slab.id, slab); // silent add — placeMany fires the one repaint
  // Slab + every carton placed in ONE batch (one settle + one repaint) instead of per-carton.
  const batch = [createPlacement({ itemId: slab.id, truckId, x: spot.x, y: spot.y, z: 0, rot })];
  for (const cp of cartons) {
    // NB: carton groupId is deliberately NOT touched — that was the data-loss defect.
    const lc = localOf(cp);
    batch.push(createPlacement({ itemId: cp.itemId, truckId, x: spot.x + lc.x, y: spot.y + lc.y, z: deck + cp.z, rot: lc.rot, tipped: cp.tipped }));
  }
  placeMany(batch);
  bindUnit(slab.id);
  removeTruck(palletId);
  return { ok: true, slabId: slab.id };
}

/**
 * Reverse of loadPalletIntoTrailer: lift a placed pallet UNIT off a trailer back to a pallet
 * mini-container (so it returns to the Palletize / Loaded-pallets area as one piece). The slab
 * item is consumed; its cartons move onto the rebuilt container's deck at their local offsets.
 * @returns {{ok:boolean, containerId?:string}}
 */
export function unloadPalletFromTrailer(slabId) {
  const slab = state.items.get(slabId);
  const sp = state.placements.get(slabId);
  if (!slab || slab.kind !== 'pallet' || !sp || sp.unitId !== slabId) return { ok: false };
  const deck = slab.deck || 0;
  const members = [...state.placements.entries()].filter(([id, pp]) => id !== slabId && pp.unitId === slabId);
  const cont = palletContainerFromType(slab.palletType || 'wood4840', slab.unitLabel || undefined, slab.originId);
  addTruck(cont);
  // A unit loaded (or turned) at rot 90 has its cartons in the TURNED deck frame; the rebuilt
  // container is always catalog-oriented, so undo the quarter-turn on the way back. Three more CW
  // turns in the turned (w×l) frame is the exact inverse of the one that got it there — never a
  // transpose, which would hand the pallet back mirrored.
  const k = sp.rot === 90 ? 3 : 0;
  for (const [id, pp] of members) {
    const x0 = pp.x - sp.x, y0 = pp.y - sp.y;
    let lx = x0, ly = y0, lrot = pp.rot || 0;
    if (k) {
      const it = state.items.get(id);
      const f = footprint(orient(it, pp.tipped), pp.rot);
      const t = rotateRectCW({ x: x0, y: y0, w: f.w, d: f.d }, k, cont.w, cont.l);
      lx = t.x; ly = t.y; lrot = pp.rot === 90 ? 0 : 90;
    }
    place(createPlacement({ itemId: id, truckId: cont.id, x: lx, y: ly, z: Math.max(0, pp.z - deck), rot: lrot, tipped: pp.tipped }));
  }
  unplace(slabId);        // members already moved to the container, so this drops only the slab
  state.items.delete(slabId);
  return { ok: true, containerId: cont.id };
}

/** Duplicate a built pallet: a fresh pallet container of the same type with clones of every
 *  carton at the same spots (for a good build the user needs several times over). Returns the
 *  new container id, or null. */
export function duplicatePallet(palletId) {
  const src = state.trucks.get(palletId);
  if (!src || src.kind !== 'pallet') return null;
  const dup = palletContainerFromType(src.palletType, `${src.label} copy`);
  addTruck(dup);
  // Clone every carton and place them in ONE batch: adding items + placements silently, then a
  // single settle + repaint via placeMany. (Per-piece place() re-settled + re-rendered the whole
  // pallet for each carton — painfully slow on a full pallet.)
  const batch = [];
  for (const p of [...state.placements.values()]) {
    if (p.truckId !== palletId) continue;
    const it = state.items.get(p.itemId); if (!it) continue;
    const clone = createItem({
      description: it.description, l: it.l, w: it.w, h: it.h, weight: it.weight, groupId: it.groupId,
      bearsLoad: it.bearsLoad, canBeStacked: it.canBeStacked, maxWeightOnTop: it.maxWeightOnTop,
      kind: it.kind, keepUpright: it.keepUpright, provenance: { ...it.provenance },
    });
    state.items.set(clone.id, clone); // silent add — placeMany fires the one repaint
    batch.push(createPlacement({ itemId: clone.id, truckId: dup.id, x: p.x, y: p.y, z: p.z, rot: p.rot, tipped: p.tipped }));
  }
  placeMany(batch);
  setActiveTruck(dup.id);
  return dup.id;
}

/** Pallet mini-containers that hold at least one carton — the "loaded pallets" ready for a trailer. */
export function loadedPallets() {
  const counts = new Map(); // palletId -> carton count
  for (const p of state.placements.values()) {
    const c = state.trucks.get(p.truckId);
    if (c && c.kind === 'pallet') counts.set(p.truckId, (counts.get(p.truckId) || 0) + 1);
  }
  return [...counts.entries()].map(([id, n]) => ({ pallet: state.trucks.get(id), cartons: n }));
}

// --- cargo lifecycle: state per PIECE, orthogonal to placement -------------------------------
// A piece moves through standby → staging → on-trailer → shipped (reversible). Placement already
// encodes the spatial axis (has one = on-trailer); two small additive flags carry the rest:
//   item.standby — set aside; no placement; hidden from staging + autopack, still counts as booked.
//   item.shipped — frozen historical record; EXCLUDED from every live calc (see manifestForTruck /
//                  stagingItems), reversible via unship. Both absent by default (no schema bump).
// resolveCargoState is the ONE place that maps (flags, placement) → a state; nothing reads the raw
// flags to decide behaviour. Precedence: shipped > on-trailer > standby > staging.
export function resolveCargoState(item, placement) {
  if (item?.shipped) return 'shipped';
  if (placement) return 'on-trailer';
  if (item?.standby) return 'standby';
  return 'staging';
}

// --- selectors (read-only derived views; provenance payoff lives here) ---

/** Items with no placement = the staging area — excluding standby (intentionally set aside) and
 *  shipped (physically gone). Those never appear as loadable stock. */
export function stagingItems() {
  return [...state.items.values()].filter(i => !state.placements.has(i.id) && !i.standby && !i.shipped);
}

/** Items in standby (set aside, no placement, not shipped). */
export function standbyItems() {
  return [...state.items.values()].filter(i => i.standby && !i.shipped && !state.placements.has(i.id));
}

/**
 * Everything loaded on one truck, joined back to item + group. This IS the manifest — and the single
 * join every live calc (weights, axle/CoG, utilization, report, autopack, canvas) reads. SHIPPED
 * pieces are excluded by default so they drop out of all live calculation the instant they ship (they
 * have physically left); pass {includeShipped:true} for the shipped archive view only.
 */
export function manifestForTruck(truckId, { includeShipped = false } = {}) {
  const rows = [];
  for (const p of state.placements.values()) {
    if (p.truckId !== truckId) continue;
    const item0 = state.items.get(p.itemId);
    if (!includeShipped && item0?.shipped) continue; // shipped = frozen, out of every live calc
    // A tipped placement presents oriented dims (W↔H) to every geometry/render consumer,
    // while identity (id, weight, flags) is preserved. Upright pieces pass through untouched.
    const item = orient(item0, p.tipped);
    const group = item0.groupId ? state.groups.get(item0.groupId) : null;
    rows.push({ placement: p, item, group });
  }
  return rows;
}

/** Shipped (frozen) pieces on one truck, joined to item + group — the shipped-archive source. */
export function shippedRowsForTruck(truckId) {
  return manifestForTruck(truckId, { includeShipped: true }).filter(r => state.items.get(r.placement.itemId)?.shipped);
}

/** Any shipped piece anywhere in the plan? (drives whether the shipped archive is offered) */
export function hasShipped() {
  for (const it of state.items.values()) if (it.shipped) return true;
  return false;
}

/** A group's lifecycle split: how many of its pieces sit in each state right now. total = all
 *  pieces in the group regardless of state (the booked-denominator base is group.expected). */
export function groupStateSplit(groupId) {
  const s = { staging: 0, onTrailer: 0, standby: 0, shipped: 0, total: 0 };
  for (const it of state.items.values()) {
    if (it.groupId !== groupId) continue;
    s.total++;
    const st = resolveCargoState(it, state.placements.get(it.id));
    if (st === 'shipped') s.shipped++;
    else if (st === 'on-trailer') s.onTrailer++;
    else if (st === 'standby') s.standby++;
    else s.staging++;
  }
  return s;
}

/** Containers belonging to a workspace: 'palletize' → pallet mini-containers, 'trailer' → the
 *  real trailers/trucks/containers. Both live in state.trucks, distinguished by kind:'pallet'. */
export function containersForWorkspace(ws) {
  return [...state.trucks.values()].filter(c => ws === 'palletize' ? c.kind === 'pallet' : c.kind !== 'pallet');
}

/** A group's current physical split: how many pieces sit on each truck. */
export function groupSplit(groupId) {
  const byTruck = new Map(); // truckId -> count
  for (const p of state.placements.values()) {
    const item = state.items.get(p.itemId);
    if (item?.groupId !== groupId) continue;
    byTruck.set(p.truckId, (byTruck.get(p.truckId) ?? 0) + 1);
  }
  return byTruck;
}
