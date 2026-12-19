// core/load-order.js — the STORED, EDITABLE load-order layer. buildSequence (core/sequence.js)
// derives a fresh order from geometry every time; this adds memory: a sparse set of user overrides
// that survive plan edits by RECONCILING instead of going stale. Same identity-vs-geometry split as
// groups (tag), unit-loads (link), placements (space). Pure — reads rows, never moves a piece.
//
// Key = itemId. In Loadnado a placement is uniquely its item's spatial state (one placement per
// item, keyed by itemId in state.placements), so itemId IS the placementId the brief refers to:
// unplacing removes it (override drops); a canvas drag keeps the same id (override holds).

import { buildSequence, topoLoadOrder, supportersOf } from './sequence.js';

/** A fresh, fully-derived layer (the default when a plan carries none). */
export function emptyLoadOrder() { return { mode: 'derived', overrides: [], version: 0 }; }

/** Map of id -> effective sort key: a pinned piece uses its override rank, everyone else their
 *  derived index. Plus the derived-index map for deterministic tiebreaks. */
function effectiveKeys(rows, loadOrder) {
  const derived = buildSequence(rows);
  const di = new Map(derived.map((id, i) => [id, i]));
  const ov = new Map((loadOrder?.overrides || []).map((o) => [o.placementId, o.rank]));
  const key = (id) => (ov.has(id) ? ov.get(id) : di.get(id));
  return { key, di, ov };
}

/**
 * The single source of truth for "the order". Derived order + sparse overrides, with the
 * base-before-stack constraint ALWAYS enforced (topo). An override that would put a stacked piece
 * before its base (or a base after its stack) is physically impossible: topo clamps it to the
 * nearest legal slot and it's reported in `conflicts[]` — physics is never violated.
 * @returns {{order:string[], conflicts:Array<{placementId:string, reason:string}>}}
 */
export function resolveLoadOrder(rows, _truck, loadOrder = emptyLoadOrder()) {
  if (!rows.length) return { order: [], conflicts: [] };
  const { key, di } = effectiveKeys(rows, loadOrder);
  // ready-comparator = desired key, then derived index, then id (fully deterministic).
  const cmp = (a, b) => (key(a) - key(b)) || (di.get(a) - di.get(b)) || (a < b ? -1 : a > b ? 1 : 0);
  const order = topoLoadOrder(rows, cmp);

  // Conflicts: any support edge S→D whose desired keys disagree with physics (want D before S).
  // Flag the PINNED endpoint(s) — that's the override that couldn't be honored.
  const pinned = new Set((loadOrder?.overrides || []).map((o) => o.placementId));
  const conflicts = [];
  const seen = new Set();
  for (const r of rows) {
    for (const s of supportersOf(r, rows)) {
      if (key(s.item.id) > key(r.item.id)) { // want supported(r) before supporter(s): impossible
        for (const id of [r.item.id, s.item.id]) {
          if (pinned.has(id) && !seen.has(id)) { seen.add(id); conflicts.push({ placementId: id, reason: 'clamped to load after the piece it rests on / that rests on it' }); }
        }
      }
    }
  }
  return { order, conflicts };
}

/**
 * Keep the layer honest across plan edits. Drop overrides whose piece is gone (unplaced/removed);
 * new pieces are never pinned (they re-derive automatically). Bumps version only when something
 * actually changed, and collapses an emptied layer back to 'derived'. Never resets surviving intent.
 */
export function reconcileLoadOrder(rows, loadOrder = emptyLoadOrder()) {
  const live = new Set(rows.map((r) => r.item.id));
  const kept = (loadOrder.overrides || []).filter((o) => live.has(o.placementId));
  const changed = kept.length !== (loadOrder.overrides || []).length;
  if (!changed) return loadOrder;
  return {
    mode: kept.length ? loadOrder.mode : 'derived',
    overrides: kept,
    version: (loadOrder.version || 0) + 1,
  };
}

/**
 * Editing verb: move `placementId` to `targetIndex` in the resolved order by pinning it with a
 * fractional rank between its new neighbours. Sets mode='edited', bumps version. Returns a NEW
 * layer (caller commits it). Only reordering writes overrides — canvas drags never call this.
 */
export function reorderLoadOrder(rows, truck, loadOrder, placementId, targetIndex) {
  const { key } = effectiveKeys(rows, loadOrder);
  const { order } = resolveLoadOrder(rows, truck, loadOrder);
  const without = order.filter((id) => id !== placementId);
  const clamped = Math.max(0, Math.min(targetIndex, without.length));
  const before = without[clamped - 1], after = without[clamped];
  let rank;
  if (before == null && after == null) rank = 0;
  else if (before == null) rank = key(after) - 1;
  else if (after == null) rank = key(before) + 1;
  else rank = (key(before) + key(after)) / 2;

  const overrides = (loadOrder.overrides || []).filter((o) => o.placementId !== placementId);
  overrides.push({ placementId, rank });
  return { mode: 'edited', overrides, version: (loadOrder.version || 0) + 1 };
}

/** Reset to fully-derived: forget every override. */
export function resetLoadOrder(loadOrder = emptyLoadOrder()) {
  return { mode: 'derived', overrides: [], version: (loadOrder.version || 0) + 1 };
}
