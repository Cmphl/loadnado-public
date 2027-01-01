// core/pack/extreme-points.js — single-truck auto-packer using the Extreme-Point (EP)
// placement rule. PURE: reads nothing global, writes nothing, returns a proposal the UI
// applies through the normal place() path. It SEEDS the manual editor; it never replaces it.
//
// Algorithm origin: Crainic, Perboli, Tadei, "Extreme Point-Based Heuristics for
// Three-Dimensional Bin Packing," INFORMS Journal on Computing 20(3), 2008; preprint
// CIRRELT-2007-41, https://www.cirrelt.ca/documentstravail/cirrelt-2007-41.pdf
// (linked, not redistributed — free to read is not a licence to republish). The EP update
// rule below implements that paper's Appendix I, Algorithm 1 (Update_3DEPL) from its
// pseudo-code — not a copy of any third-party implementation.
//
// Loadnado adaptations (NOT in the paper — see the code brief):
//   1. Single truck, not min-bins. Items that don't fit are returned as leftovers.
//   2. EPs are only candidates; a placement must pass overlap + envelope + SUPPORT
//      (full, load-bearing, weight-capped) + gross-cap filters before it is accepted.
//   3. Rotation is 0/90 about the vertical only (footprint swap) — freight is never tipped.
//   4. Selection = EP-FFD, lowest (z, y, x); items pre-sorted area-height descending.
// v2 (deferred, not built): EP-BFD + Residual Space (Alg 2), partial support, multi-truck,
// axle-aware placement. The selection step is isolated so BFD is a localized swap.

import { footprint, footprintsOverlap, zRangesOverlap, whyCantStack, whyOverLayers } from '../geometry.js';
import { supportAt, whyUnstableAll, DEFAULT_TIP_G } from '../stacking.js';
import { createPlacement } from '../model.js';
import { utilization, grossWeight, IN3_TO_M3 } from '../weights.js';

const EPS = 1e-6;
const near = (a, b) => Math.abs(a - b) < EPS;

// Axis-aligned box helpers. Boxes carry {x,y,z,w,d,h} in the truck-LOCAL frame (origin at
// the usable corner after keep-out margins). w=x-extent, d=y-extent, h=z-extent.
const box2d = (b) => ({ x: b.x, y: b.y, w: b.w, d: b.d });
const overlap3D = (a, b) => footprintsOverlap(box2d(a), box2d(b)) && zRangesOverlap(a.z, a.h, b.z, b.h);
const overlapArea = (a, b) => {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
};

// Shared touching-face area between two axis-aligned local boxes (0 unless they're flush on an
// axis and overlap on the other two). Summed over all six faces so a box wedged into a corner of
// same-group cargo scores high — this is what makes clusters pack as compact bricks, not L-shapes.
function contactArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y));
  const oz = Math.max(0, Math.min(a.z + a.h, b.z + b.h) - Math.max(a.z, b.z));
  let area = 0;
  if ((near(a.x + a.w, b.x) || near(b.x + b.w, a.x)) && oy > 0 && oz > 0) area += oy * oz; // ±x faces
  if ((near(a.y + a.d, b.y) || near(b.y + b.d, a.y)) && ox > 0 && oz > 0) area += ox * oz; // ±y faces
  if ((near(a.z + a.h, b.z) || near(b.z + b.h, a.z)) && ox > 0 && oy > 0) area += ox * oy; // ±z faces
  return area;
}
// Lexicographic "is A a better (smaller) key than B?" over equal-length numeric tuples.
function lexLess(A, B) {
  for (let i = 0; i < A.length; i++) { if (A[i] < B[i] - EPS) return true; if (A[i] > B[i] + EPS) return false; }
  return false;
}

// --- B: bracing / flat-top scoring (clusterByGroup + distribute-cohesion) ---
// LATERAL contact only — the ±x/±y side faces, EXCLUDING the ±z (support) face. A lone tower rests
// FULLY on its base (big ±z contact) yet touches nothing on its sides; measuring only lateral
// contact is exactly what separates "braced against a neighbour" from "isolated spike".
function lateralContact(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y));
  const oz = Math.max(0, Math.min(a.z + a.h, b.z + b.h) - Math.max(a.z, b.z));
  let area = 0;
  if ((near(a.x + a.w, b.x) || near(b.x + b.w, a.x)) && oy > 0 && oz > 0) area += oy * oz; // ±x faces
  if ((near(a.y + a.d, b.y) || near(b.y + b.d, a.y)) && ox > 0 && oz > 0) area += ox * oz; // ±y faces
  return area;
}
// Flush contact with the interior walls (cargo stays flush to walls — locked). Rewarding it makes
// filler hug the sides/corners instead of floating mid-deck. Each wall counted separately.
function wallContact(b, container) {
  let area = 0;
  if (near(b.x, 0)) area += b.d * b.h;
  if (near(b.x + b.w, container.l)) area += b.d * b.h;
  if (near(b.y, 0)) area += b.w * b.h;
  if (near(b.y + b.d, container.w)) area += b.w * b.h;
  return area;
}
// Tunable weight: how much extra a SAME-group neighbour's lateral contact counts toward the brace
// score (keeps a group clustering into a brick while every piece still braces). B is experimental —
// this is the main knob if the compact-brick behaviour needs re-tuning.
const WSAME_LAT = 1.5;

/**
 * B scoring key for a candidate box (lower = better; lexicographic, all minimised):
 *   1. −braceScore  : maximise bracing = wall + ANY-neighbour lateral contact, same-group weighted.
 *   2.  topZ        : flat-top — prefer the lower resulting top face (kills isolated spikes).
 *   3. −sameFull    : cohesion — hug own group (full contact incl. support face) when brace/top tie.
 *   4.  centroidDist: grow a compact 3D blob, not a single-file line.
 *   5. −b.x         : low-priority tail bias (filler drifts toward the tail; nose→tail floor default).
 *   6.  b.y, b.z    : deterministic.
 * Anti-isolation falls out for free: a z>0 piece with no lateral neighbour scores braceScore≈0.
 */
function braceKey(b, item, placed, container, centroid) {
  let brace = wallContact(b, container), sameLat = 0, sameFull = 0;
  for (const p of placed) {
    const lat = lateralContact(b, p);
    brace += lat;
    if (p.item.groupId === item.groupId) { sameLat += lat; sameFull += contactArea(b, p); }
  }
  const braceScore = brace + WSAME_LAT * sameLat;
  const cen = centroid ? Math.hypot(b.x + b.w / 2 - centroid.x, b.y + b.d / 2 - centroid.y, b.z + b.h / 2 - centroid.z) : 0;
  return [-braceScore, b.z + b.h, -sameFull, cen, -b.x, b.y, b.z];
}

/** Total weight already resting on `base` (anything above its top face that overlaps it). */
function loadOn(base, placed) {
  const bTop = base.z + base.h;
  let w = 0;
  for (const p of placed) {
    if (p === base) continue;
    if (p.z >= bTop - EPS && footprintsOverlap(box2d(base), box2d(p))) w += p.item.weight;
  }
  return w;
}

/**
 * Can `box` (a tentative placement of `item`) be accepted here? Reuses the shared geometry
 * predicates (footprintsOverlap / zRangesOverlap / canStack) rather than forking them.
 */
function feasible(box, item, placed, container, supportRatio, preventCrush, tipG = DEFAULT_TIP_G) {
  // envelope (local frame: 0..container on each axis; the z-check IS roof compliance)
  if (box.x < -EPS || box.y < -EPS || box.z < -EPS) return false;
  if (box.x + box.w > container.l + EPS) return false;
  if (box.y + box.d > container.w + EPS) return false;
  if (box.z + box.h > container.h + EPS) return false;
  // no overlap with anything already placed
  for (const p of placed) if (overlap3D(box, p)) return false;
  // Padding reserves horizontal clearance only. It carries no weight and
  // cannot bridge a gap, increase the tipping lever, or count as a layer.
  if (box.z <= EPS) return true;
  if (container.pad) {
    const actual = b => ({ ...b, w: b.w - container.pad, d: b.d - container.pad });
    box = actual(box);
    placed = placed.map(actual);
  }
  // weight cap for the WHOLE supporting column, not just the direct base: any placed piece
  // below-and-overlapping this footprint carries the new weight (matches the manual editor's
  // conservative loadRestingOn). Ensures a maxWeightOnTop is never exceeded through a middle piece.
  for (const p of placed) {
    if (p.item.maxWeightOnTop == null) continue;
    if (p.z + p.h <= box.z + EPS && footprintsOverlap(box2d(box), box2d(p))) {
      if (loadOn(p, placed) + item.weight > p.item.maxWeightOnTop + EPS) return false;
    }
  }
  // maxStackLayers: an INDEPENDENT layer cap (not the weight cap, not the roof), from the column — the
  // pieces strictly below whose footprint overlaps. The SAME rule hand placement uses when Respect
  // stack limits is on (core/geometry.js whyOverLayers), which counts LEVELS: this used to count
  // pieces, so a box bridging two side-by-side bases read as layer 3 and a "2 high" box was refused.
  const columnBelow = placed.filter((p) => footprintsOverlap(box2d(box), box2d(p)) && p.z + p.h <= box.z + EPS);
  if (whyOverLayers(item, columnBelow)) return false;

  const bases = placed.filter((p) => near(p.z + p.h, box.z) && footprintsOverlap(box2d(box), box2d(p)));
  if (!bases.length) return false; // freight cannot float against a side
  let carried = 0;
  for (const base of bases) {
    // bearsLoad, canBeStacked, maxWeightOnTop — and no heavy-on-light when preventCrush is on: the same
    // rule as hand placement's No crush, rather than a private copy of it.
    if (whyCantStack(base.item, item, loadOn(base, placed), { noCrush: preventCrush })) return false;
    carried += overlapArea(box, base);
  }
  if (carried + EPS < box.w * box.d * supportRatio) return false;
  // HEIGHT-AWARE TIP — the plan's Height-aware rule (stacking.tipG), the same test hand placement and
  // the plan's exception scan use (core/stacking.js whyUnstableAll). Full support was never enough on
  // its own: a 25"-wide, 57"-tall crate resting squarely on another is fully supported and still too
  // tall for its footprint, so auto-pack built stacks a hand drop refused and the plan then flagged
  // SUP the moment they were applied. The support region is the bases' tops under this box.
  if (tipG > 0 || supportRatio < 1) {
    const asRow = (b) => ({ item: { l: b.w, w: b.d, h: b.h }, placement: { x: b.x, y: b.y, z: b.z, rot: 0 } });
    const s = supportAt({ l: box.w, w: box.d, h: box.h }, 0, box.x, box.y, box.z, bases.map(asRow));
    if (whyUnstableAll(s, box.h, { minSupport: supportRatio, tipG }).length) return false;
  }
  return true;
}

/**
 * Update the Extreme-Point list after placing box `k`. Implements Appendix I, Algorithm 1:
 * project k's three far corners onto the nearest item face (or the container wall = 0 in the
 * local frame) along the two orthogonal axes, yielding up to six new EPs. `others` = items
 * already in the bin (excluding k). Caller merges, de-dupes, and re-orders by (z,y,x).
 */
function newExtremePoints(k, others) {
  // Each entry: generator corner + projection axis + the two "within" axes + item far-face.
  // maxBound starts at the wall (0) and is raised toward the corner by the nearest item.
  const eps = [];
  // helper: project along one axis, defaulting to wall 0, raised by qualifying items
  const project = (within, faceOf, make) => {
    let bound = 0;
    for (const i of others) if (within(i)) bound = Math.max(bound, faceOf(i));
    return make(bound);
  };
  const { x, y, z, w, d, h } = k;
  // XY: corner (x+w, y, z) projected in Y onto item front face (yi+di)
  eps.push(project(
    (i) => i.x <= x + w + EPS && x + w <= i.x + i.w + EPS && i.z <= z + EPS && z <= i.z + i.h + EPS && i.y + i.d <= y + EPS,
    (i) => i.y + i.d, (b) => ({ x: x + w, y: b, z })));
  // XZ: corner (x+w, y, z) projected in Z onto item top face (zi+hi)
  eps.push(project(
    (i) => i.x <= x + w + EPS && x + w <= i.x + i.w + EPS && i.y <= y + EPS && y <= i.y + i.d + EPS && i.z + i.h <= z + EPS,
    (i) => i.z + i.h, (b) => ({ x: x + w, y, z: b })));
  // YX: corner (x, y+d, z) projected in X onto item right face (xi+wi)
  eps.push(project(
    (i) => i.y <= y + d + EPS && y + d <= i.y + i.d + EPS && i.z <= z + EPS && z <= i.z + i.h + EPS && i.x + i.w <= x + EPS,
    (i) => i.x + i.w, (b) => ({ x: b, y: y + d, z })));
  // YZ: corner (x, y+d, z) projected in Z onto item top face (zi+hi)
  eps.push(project(
    (i) => i.x <= x + EPS && x <= i.x + i.w + EPS && i.y <= y + d + EPS && y + d <= i.y + i.d + EPS && i.z + i.h <= z + EPS,
    (i) => i.z + i.h, (b) => ({ x, y: y + d, z: b })));
  // ZX: corner (x, y, z+h) projected in X onto item right face (xi+wi)
  eps.push(project(
    (i) => i.y <= y + EPS && y <= i.y + i.d + EPS && i.z <= z + h + EPS && z + h <= i.z + i.h + EPS && i.x + i.w <= x + EPS,
    (i) => i.x + i.w, (b) => ({ x: b, y, z: z + h })));
  // ZY: corner (x, y, z+h) projected in Y onto item front face (yi+di)
  eps.push(project(
    (i) => i.x <= x + EPS && x <= i.x + i.w + EPS && i.z <= z + h + EPS && z + h <= i.z + i.h + EPS && i.y + i.d <= y + EPS,
    (i) => i.y + i.d, (b) => ({ x, y: b, z: z + h })));
  return eps;
}

const epKey = (e) => `${e.x.toFixed(4)}|${e.y.toFixed(4)}|${e.z.toFixed(4)}`;
// Extreme-Point orderings — which open point the first-fit rule reaches first:
//   floor : (z,y,x) — lay a full floor layer nose→tail, THEN stack. The paper's 3DEPL order.
//   nose  : (x,z,y) — fill/stack the nose column-by-column first, leaving the tail clear for
//           partial loads (a forward weight bias). Both are used by the strategy options.
const EP_ORDER = {
  floor: (a, b) => a.z - b.z || a.y - b.y || a.x - b.x,
  nose: (a, b) => a.x - b.x || a.z - b.z || a.y - b.y,
};
/** Merge, de-dupe, and order EPs by the chosen comparator (defaults to the paper's floor order). */
function mergeEPs(list, extra, cmp = EP_ORDER.floor) {
  const seen = new Set(list.map(epKey));
  for (const e of extra) { const k = epKey(e); if (!seen.has(k)) { seen.add(k); list.push(e); } }
  list.sort(cmp);
  return list;
}

/**
 * Propose a packing of `items` into one `truck` using EP-FFD. Pure.
 * @param {import('../model.js').CargoItem[]} items  unplaced pieces to try
 * @param {import('../model.js').Truck} truck
 * @param {{rotate?:boolean, supportRatio?:number, preventCrush?:boolean, clusterByGroup?:boolean,
 *          strategy?:'default'|'nose'|'distribute', ignoreWeightCap?:boolean, sizeBias?:'none'|'bignose'|'bigtail',
 *          paddingIn?:number, cogLeewayIn?:number, existing?:Array<{item,placement}>}} [opts]
 *   existing = cargo ALREADY on this truck (manifestForTruck rows). The packer seeds around it
 *   so an auto-pack fills the gaps instead of overlapping a hand-built load.
 *   strategy / sizeBias set the overall behaviour + size arrangement (see the auto-pack dialog).
 *   paddingIn = between-piece margin (item 1); cogLeewayIn = group-cohesion leeway for 'distribute' (item 2).
 * @returns {{placements: Array, leftovers: string[], stats:{floorPct,cubePct,grossUsed,cbm}}}
 */
export function proposePacking(items, truck, opts = {}) {
  const rotate = opts.rotate !== false;
  const supportRatio = opts.supportRatio ?? opts.stacking?.minSupport ?? 1.0;
  const preventCrush = !!opts.preventCrush;
  // The plan's Height-aware rule (state.stacking.tipG; 0 = off). Callers pass `stacking`; one that
  // passes none gets the app's default, so no caller can produce a stack the plan would flag.
  const tipG = opts.stacking?.tipG ?? DEFAULT_TIP_G;
  const existing = opts.existing || [];
  if (!truck || !items?.length) return { placements: [], leftovers: (items || []).map((i) => i.id), stats: { floorPct: 0, cubePct: 0, grossUsed: 0, cbm: 0 } };

  // Pallet margin (item 1): a between-pieces gap for forklift separation. Implemented by packing
  // PADDED footprints (w+pad, d+pad) in a container GROWN by pad, then placing the TRUE
  // footprint at the same origin — edge pieces land flush to the real walls (locked: no wall
  // inflation) while neighbours end up pad apart. z/height/stacking are unaffected (x/y only).
  const pad = Math.max(0, opts.paddingIn || 0);
  const fp = (item, rot) => { const f = footprint(item, rot); return pad ? { w: f.w + pad, d: f.d + pad, h: f.h } : f; };

  // Usable envelope after keep-out margins (grown by pad for the padding trick); pack in a local
  // frame with origin at that corner, then translate placements back by the margin offset.
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  // Flatbed is open-top: no roof to pack under (height is unlimited; DOT height is a warning, not a
  // hard cap). Every other equipment packs under its interior height.
  const container = { pad, l: truck.l - m.nose - m.tail + pad, w: truck.w - m.side * 2 + pad, h: truck.kind === 'flatbed' ? 100000 : truck.h };
  const ox = m.nose, oy = m.side;

  // Placement goal (arrangement WITHIN the trailer — orthogonal to the weight-cap override below):
  //   'default'    — compact: floor-first, largest-first, nose→tail. (our default)
  //   'nose'       — concentrate/stack toward the nose, leaving the tail clear (forward bias).
  //   'distribute' — pick each spot to keep the running centre-of-gravity near mid-deck (even
  //                  axle load); heaviest pieces placed first so they set the balance.
  const strategy = opts.strategy || 'default';
  const sizeBias = opts.sizeBias || 'none'; // 'none' | 'bignose' | 'bigtail'
  // Orientation bias (harness-driven, opt-in — packBestOf). 'none' = today's behaviour exactly (rot 0
  // wins ties). 'crosswise' = prefer the orientation whose LONGER footprint side runs across the
  // container WIDTH (the y/d axis) — favours full-width rows. Selection only; feasible() is untouched.
  const orientBias = opts.orientationBias === 'crosswise' ? 'crosswise' : 'none';
  const epCmp = strategy === 'nose' ? EP_ORDER.nose : EP_ORDER.floor;
  // Weight-cap override is an INDEPENDENT constraint relaxation, not a placement goal: with it set
  // the gross cap is ignored (every other rule — support, crush, roof, size bias — still applies).
  // Legacy strategy==='all' still honoured as an alias so old callers don't silently overload.
  const ignoreWeightCap = !!opts.ignoreWeightCap || strategy === 'all';
  const grossCap = ignoreWeightCap ? Infinity : (truck.limits?.gross ?? Infinity);
  const centerX = (truck.supports?.length === 2
    ? (truck.supports[0].x + truck.supports[1].x) / 2 : truck.l / 2) - ox + pad / 2; // target longitudinal CoG for 'distribute'

  // Seed the packing with cargo already on the truck (converted to the local frame) so new
  // pieces pack AROUND it. Its EPs are reconstructed via the same Algorithm 1 update rule.
  const placed = [];      // {x,y,z,w,d,h,item,rot} in local frame
  let eps = [{ x: 0, y: 0, z: 0 }]; // empty container seeds one EP at the usable origin
  for (const { item, placement } of existing) {
    const f = fp(item, placement.rot);
    placed.push({ x: placement.x - ox, y: placement.y - oy, z: placement.z, w: f.w, d: f.d, h: item.h, item, unitId: placement.unitId, rot: placement.rot });
  }
  for (const box of placed) mergeEPs(eps, newExtremePoints(box, placed.filter((p) => p !== box)), epCmp);
  let running = placed.reduce((s, p) => s + p.item.weight, 0);
  // Running longitudinal CoG accumulators (weight × local-x-centre), seeded from existing cargo.
  let sumW = running, sumWX = placed.reduce((s, p) => s + p.item.weight * (p.x + p.w / 2), 0);

  // Placement order. Base: area-height descending (big footprints hit the floor first), id
  // tiebreak = deterministic. Overridden by the size sub-option or strategy:
  //   sizeBias 'bignose' → biggest first (lands at the nose);  'bigtail' → biggest last (tail).
  //   strategy 'distribute' → heaviest first (they set the balance).
  //   clusterByGroup → keep a group contiguous so it loads together (skipped when a size bias or
  //   distribute is chosen, since those intentionally reorder across groups).
  const areaH = (a, b) => (b.l * b.w - a.l * a.w) || (b.h - a.h) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const idcmp = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const vol = (i) => i.l * i.w * i.h;
  let order;
  if (sizeBias === 'bignose') order = items.slice().sort((a, b) => (vol(b) - vol(a)) || idcmp(a, b));
  else if (sizeBias === 'bigtail') order = items.slice().sort((a, b) => (vol(a) - vol(b)) || idcmp(a, b));
  else if (strategy === 'distribute') order = items.slice().sort((a, b) => (b.weight - a.weight) || idcmp(a, b));
  // Harness override (packBestOf): an explicit feed comparator REPLACES the default/cluster ordering.
  // Yields to the user's explicit sizeBias/distribute above (those are policy, not defaults). The
  // spot-finder below is unchanged, so clusterByGroup still gets brace placement — only the ORDER moves.
  else if (opts.orderFn) order = items.slice().sort(opts.orderFn);
  else if (opts.clusterByGroup) {
    const buckets = new Map();
    for (const it of items) { const k = it.groupId || '__none__'; if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(it); }
    const groups = [...buckets.values()].map((list) => list.slice().sort(areaH));
    groups.sort((A, B) => (B[0].l * B[0].w - A[0].l * A[0].w) || (A[0].id < B[0].id ? -1 : 1));
    order = groups.flat();
  } else {
    order = items.slice().sort(areaH);
  }

  const rots = rotate ? [0, 90] : [0];
  const cogLeeway = Math.max(0, opts.cogLeewayIn || 0); // item 2: CoG drift allowed to keep a group whole

  // Shared spot-finders (feasible() is untouched; only the SELECTION among feasible EPs varies):
  //   bestBraceSpot   — B: maximise wall/neighbour bracing, flat top, tail bias (clusterByGroup).
  //   bestBalanceSpot — pull the running CoG toward mid-deck (the 'distribute' fallback).
  //   bestFirstFit    — plain EP-FFD in the strategy's EP order.
  const bestBraceSpot = (item) => {
    let gx = 0, gy = 0, gz = 0, gn = 0;
    for (const p of placed) if (p.item.groupId === item.groupId) { gx += p.x + p.w / 2; gy += p.y + p.d / 2; gz += p.z + p.h / 2; gn++; }
    const cen = gn ? { x: gx / gn, y: gy / gn, z: gz / gn } : null;
    let hit = null, bestKey = null;
    for (const ep of eps) for (const rot of rots) {
      const f = fp(item, rot);
      const b = { x: ep.x, y: ep.y, z: ep.z, w: f.w, d: f.d, h: item.h };
      if (!feasible(b, item, placed, container, supportRatio, preventCrush, tipG)) continue;
      const bk = braceKey(b, item, placed, container, cen);
      // Crosswise bias is a strict PREFIX term (prefer larger cross-width d) so 'none' is byte-identical.
      const key = orientBias === 'crosswise' ? [-b.d, ...bk] : bk;
      if (!bestKey || lexLess(key, bestKey)) { bestKey = key; hit = { ep, rot, b }; }
    }
    return hit;
  };
  const bestBalanceSpot = (item) => {
    let hit = null, bestDev = Infinity;
    for (const ep of eps) for (const rot of rots) {
      const f = fp(item, rot);
      const b = { x: ep.x, y: ep.y, z: ep.z, w: f.w, d: f.d, h: item.h };
      if (!feasible(b, item, placed, container, supportRatio, preventCrush, tipG)) continue;
      const cx = b.x + b.w / 2;
      const dev = sumW + item.weight > 0 ? Math.abs((sumWX + item.weight * cx) / (sumW + item.weight) - centerX) : 0;
      if (dev < bestDev - EPS || (Math.abs(dev - bestDev) <= EPS && hit && (b.z < hit.b.z - EPS || (near(b.z, hit.b.z) && b.x < hit.b.x - EPS)))) {
        bestDev = dev; hit = { ep, rot, b };
      }
    }
    return hit;
  };
  // Orientation score for the default path (lower = better; deterministic). Prefer the SNUGGER
  // orientation (more wall + neighbour lateral contact), then the flatter top, then — under
  // 'crosswise' — the larger cross-width. rot 0 breaks exact ties (iteration order + strict lexLess),
  // so uniform-brick / symmetric cases stay byte-identical to the old first-fit-rot-0 behaviour.
  const orientKey = (b) => {
    let contact = wallContact(b, container);
    for (const p of placed) contact += lateralContact(b, p);
    const cross = orientBias === 'crosswise' ? -b.d : 0;
    return [-contact, cross, b.z + b.h];
  };
  // §1 (was first-fit): EP-FFD still picks the FIRST extreme point that admits any orientation
  // (unchanged spot choice — this is what the acceptance suite exercises), but among the orientations
  // feasible AT that point we now take the best-scoring one instead of blindly accepting rot 0.
  const bestFirstFit = (item) => {
    for (const ep of eps) {
      let hit = null, bestKey = null;
      for (const rot of rots) {
        const f = fp(item, rot);
        const b = { x: ep.x, y: ep.y, z: ep.z, w: f.w, d: f.d, h: item.h };
        if (!feasible(b, item, placed, container, supportRatio, preventCrush, tipG)) continue;
        const key = orientKey(b);
        if (!hit || lexLess(key, bestKey)) { hit = { ep, rot, b }; bestKey = key; }
      }
      if (hit) return hit; // first admitting EP → best orientation there
    }
    return null;
  };

  const placements = [], leftovers = [];
  for (const item of order) {
    if (running + item.weight > grossCap + EPS) { leftovers.push(item.id); continue; }
    let hit = null;
    if (strategy === 'distribute') {
      // Group-aware balance (item 2): take the COHESIVE (brace) spot while the running CoG stays
      // within cogLeeway of mid-deck; only fall back to the pure CoG-minimising spot when cohesion
      // would push balance past the leeway. leeway 0 == pure balance (today); large == never split.
      const cohesive = bestBraceSpot(item);
      if (cohesive) {
        const cx = cohesive.b.x + cohesive.b.w / 2;
        const dev = sumW + item.weight > 0 ? Math.abs((sumWX + item.weight * cx) / (sumW + item.weight) - centerX) : 0;
        if (dev <= cogLeeway + EPS) hit = cohesive;
      }
      if (!hit) hit = bestBalanceSpot(item);
    } else if (opts.clusterByGroup && strategy !== 'nose') {
      hit = bestBraceSpot(item); // B: brace / flat-top / tail scoring
    } else {
      hit = bestFirstFit(item); // EP-FFD in the strategy's EP order
    }
    if (!hit) { leftovers.push(item.id); continue; }
    const rec = { ...hit.b, item, rot: hit.rot };
    placed.push(rec);
    running += item.weight;
    sumW += item.weight; sumWX += item.weight * (rec.x + rec.w / 2);
    placements.push(createPlacement({ itemId: item.id, truckId: truck.id, x: rec.x + ox, y: rec.y + oy, z: rec.z, rot: hit.rot }));
    eps = eps.filter((e) => !(near(e.x, hit.ep.x) && near(e.y, hit.ep.y) && near(e.z, hit.ep.z))); // consume used EP
    mergeEPs(eps, newExtremePoints(rec, placed.filter((p) => p !== rec)), epCmp);
  }

  // Stats reuse the same utilization/gross helpers the manifest shows, over the WHOLE truck
  // (existing + newly proposed) so the floor/cube/gross read like the manifest will after apply.
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows = existing.slice().concat(placements.map((p) => ({ placement: p, item: byId.get(p.itemId) })));
  const u = utilization(truck, rows);
  return { placements, leftovers, stats: { floorPct: u.floorPct, cubePct: u.cubePct, grossUsed: grossWeight(rows), cbm: u.cubeUsed * IN3_TO_M3 } };
}

/**
 * PALLETIZE — arrange loose `cartons` onto one placed pallet's top face, reusing the same EP
 * packer bounded by the pallet footprint (× roof headroom) instead of a trailer envelope. PURE:
 * returns carton placements in the TRAILER frame (already offset onto the pallet), plus leftovers.
 * The caller applies them and binds the unit (palletize = pack + bindUnit). unitId is NOT set
 * here — binding is the deliberate verb, kept out of the geometry step.
 * @param {import('../model.js').CargoItem} pallet  the base item
 * @param {import('../model.js').Placement} pp      the pallet's placement (position + rot)
 * @param {import('../model.js').CargoItem[]} cartons  loose cartons to try
 * @param {import('../model.js').Truck} truck        the real trailer (for roof headroom)
 * @param {{preventCrush?:boolean}} [opts]
 * @returns {{placements: Array, leftovers: string[]}}
 */
export function packOntoPallet(pallet, pp, cartons, truck, opts = {}) {
  if (!pallet || !pp || !cartons?.length) return { placements: [], leftovers: (cartons || []).map((c) => c.id) };
  const pf = footprint(pallet, pp.rot);        // pallet footprint in the trailer frame
  const top = pp.z + pallet.h;                 // top face = where cartons rest
  const headroom = Math.max(0, truck.h - top); // don't poke through the roof
  // Synthetic container = the pallet top. margins 0 → local frame origin is the pallet corner.
  // Gross cap = the pallet's own max load, so palletize can't overload the pallet.
  const container = {
    id: pp.truckId, l: pf.w, w: pf.d, h: headroom,
    margins: { nose: 0, tail: 0, side: 0 },
    limits: { gross: pallet.maxWeightOnTop ?? Infinity },
  };
  const res = proposePacking(cartons, container, { preventCrush: !!opts.preventCrush, stacking: opts.stacking });
  // Lift the local (pallet-frame) result onto the pallet's real position + top face.
  const placements = res.placements.map((p) => createPlacement({
    itemId: p.itemId, truckId: pp.truckId,
    x: p.x + pp.x, y: p.y + pp.y, z: p.z + top, rot: p.rot,
  }));
  return { placements, leftovers: res.leftovers };
}
