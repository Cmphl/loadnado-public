// core/sequence.js — the crew load-sequence engine. PURE (no DOM, no state): given the manifest
// rows for one truck it derives the ORDER a crew should load in, then collapses runs of identical
// consecutive pieces into steps. This is the shared foundation the crew report (cards + poster)
// and the future wall-elevations (concept 3) all render from — it never renders anything itself.
//
// Reuses the existing geometry predicates (footprint / footprintsOverlap) and the same "top face
// flush under us + footprint overlaps" support rule as weights.stackingSupports — so the sequence
// can never disagree with the packer/manifest about what rests on what.

import { footprint, footprintsOverlap } from './geometry.js';

const EPS = 0.5; // inches — flush-face tolerance, matches stackingSupports

/** Box (footprint) of a manifest row in the truck frame. */
function boxOf(row) {
  const f = footprint(row.item, row.placement.rot);
  return { x: row.placement.x, y: row.placement.y, w: f.w, d: f.d };
}

/**
 * Every row directly SUPPORTING `row` — a piece whose top face is flush under it and whose
 * footprint overlaps. Unlike weights.stackingSupports (which keeps only the single biggest-contact
 * base), this returns ALL supporters, because a piece bridging two boxes must be loaded after BOTH.
 */
export function supportersOf(row, rows) {
  const p = row.placement;
  if (p.z <= 0.001) return []; // on the deck — nothing supports it
  const box = boxOf(row);
  const out = [];
  for (const r of rows) {
    if (r.item.id === row.item.id) continue;
    if (Math.abs((r.placement.z + r.item.h) - p.z) > EPS) continue; // top face not flush under us
    if (footprintsOverlap(box, boxOf(r))) out.push(r);
  }
  return out;
}

/**
 * Kahn topological sort over support→supported edges (a supported piece never precedes a piece it
 * rests on). Among the pieces currently READY (all supporters already emitted), pick the one the
 * comparator ranks first. This is the single machine that enforces base-before-stack; callers vary
 * only the ready-comparator: buildSequence uses geometry, resolveLoadOrder uses the resolved key.
 * @param {Array<{item, placement, group}>} rows
 * @param {(aId:string, bId:string, byId:Map)=>number} cmp  negative if a should load before b
 * @returns {string[]} ordered item ids
 */
export function topoLoadOrder(rows, cmp) {
  const byId = new Map(rows.map((r) => [r.item.id, r]));
  const indeg = new Map(rows.map((r) => [r.item.id, 0]));       // # of not-yet-loaded supporters
  const dependents = new Map(rows.map((r) => [r.item.id, []])); // supporter id -> [supported ids]
  for (const r of rows) {
    for (const s of supportersOf(r, rows)) {
      indeg.set(r.item.id, indeg.get(r.item.id) + 1);
      dependents.get(s.item.id).push(r.item.id);
    }
  }
  const ready = rows.filter((r) => indeg.get(r.item.id) === 0).map((r) => r.item.id);
  const order = [];
  while (ready.length) {
    let bi = 0;
    for (let i = 1; i < ready.length; i++) if (cmp(ready[i], ready[bi], byId) < 0) bi = i;
    const id = ready.splice(bi, 1)[0];
    order.push(id);
    for (const dep of dependents.get(id)) {
      indeg.set(dep, indeg.get(dep) - 1);
      if (indeg.get(dep) === 0) ready.push(dep);
    }
  }
  // Cycle guard (shouldn't happen with valid physics): append anything left in a stable order.
  if (order.length < rows.length) {
    for (const r of rows) if (!order.includes(r.item.id)) order.push(r.item.id);
  }
  return order;
}

/** Geometric ready-comparator: nose→tail (x), then floor→up (z), then side→side (y). */
const geometricCmp = (aId, bId, byId) => {
  const a = byId.get(aId).placement, b = byId.get(bId).placement;
  return (a.x - b.x) || (a.z - b.z) || (a.y - b.y) || (aId < bId ? -1 : aId > bId ? 1 : 0);
};

/**
 * Derive the load order for one truck's rows: base-before-stack, nose→tail, floor→up. This is the
 * DEFAULT order (no memory); the editable/persisted layer (core/load-order.js) builds on top.
 * @returns {string[]} ordered item ids
 */
export function buildSequence(rows, _truck) {
  return topoLoadOrder(rows, geometricCmp);
}

/** The consignment ref (sub-group / house ref) printed on the carton label. */
export const houseRefOf = (row) => row.item?.provenance?.consignmentRef || row.group?.label || '';

// The identity that makes two consecutive pieces interchangeable in a step. Dims come from the
// (already tip-oriented) manifest item, so a tipped box only merges with same-orientation boxes.
function stepKey(row) {
  const it = row.item, p = row.placement;
  return [houseRefOf(row), it.l, it.w, it.h, p.rot, !!it.bearsLoad, !!it.canBeStacked, it.groupId || ''].join('|');
}

/**
 * Transitive "rests on" closure from the SAME support graph the backend uses (supportersOf): for
 * each id, the set of every id it (directly or transitively) sits on. Shared graph = the collapse
 * split and the backend's infeasibility clamp can never disagree about "does A support B".
 */
function restsOnClosure(rows) {
  const direct = new Map(rows.map((r) => [r.item.id, supportersOf(r, rows).map((s) => s.item.id)]));
  const memo = new Map();
  const closure = (id) => {
    if (memo.has(id)) return memo.get(id);
    const set = new Set(); memo.set(id, set); // set before recursing = cycle-safe
    for (const s of (direct.get(id) || [])) { set.add(s); for (const t of closure(s)) set.add(t); }
    return set;
  };
  const out = new Map();
  for (const r of rows) out.set(r.item.id, closure(r.item.id));
  return out;
}

/**
 * Collapse the ordered ids into steps: maximal runs of CONSECUTIVE pieces that are genuinely
 * interchangeable — same (house ref, dims, rot, load flags, group) AND mutually INDEPENDENT in the
 * support graph. A piece that (transitively) rests on, or is rested on by, a current run member
 * splits the step: two pieces in a base→stack relationship can never load in the same instant, so a
 * 3-high identical column is 3 steps (1→2→3), never one ×3 step. Operates on whatever order it's
 * given — pass the RESOLVED order so user reorders reshape the runs correctly.
 * @returns {Array<{ids:string[], rows:Array, count:number}>}
 */
export function collapseSteps(orderedIds, rows) {
  const byId = new Map(rows.map((r) => [r.item.id, r]));
  const closure = restsOnClosure(rows);
  const steps = [];
  let cur = null, curKey = null;
  for (const id of orderedIds) {
    const row = byId.get(id); if (!row) continue;
    const key = stepKey(row);
    let dep = false; // does id share a support edge (either direction) with any current member?
    if (cur) {
      const idBases = closure.get(id) || new Set();
      for (const m of cur.ids) {
        if (idBases.has(m)) { dep = true; break; }             // id rests on m
        if ((closure.get(m) || new Set()).has(id)) { dep = true; break; } // m rests on id
      }
    }
    if (cur && key === curKey && !dep) { cur.ids.push(id); cur.rows.push(row); cur.count++; }
    else { cur = { ids: [id], rows: [row], count: 1 }; curKey = key; steps.push(cur); }
  }
  return steps;
}
