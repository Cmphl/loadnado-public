// core/pack/best-of.js — PURE multi-start wrapper around proposePacking (the "C-EPBFD" idea from
// CIRRELT-2007-41: the paper's headline result is not one run but a COMPOSITE — several sorting rules,
// keep the best), extended with GRASP-style randomised restarts. Sits between the multi-container
// orchestrator and the per-container packer:
//
//     proposeMultiPacking  →  packBestOf  →  proposePacking
//
// GUARDRAILS (why this can never break a policy):
//   • It ONLY varies the FEED ORDER and the orientation bias. It NEVER touches a policy flag
//     (clusterByGroup / cohesion / caps / weight cap / CoG leeway / strategy / sizeBias / stacking), so
//     no candidate can win by breaking one. With clusterByGroup every order keeps groups contiguous.
//   • VALIDITY IS A GATE, NOT A SCORE TERM. A candidate is judged by the hand-placement rules
//     (core/pack/validate-pack.js) before it may become the best; an invalid one is discarded, never
//     ranked. feasible() should make that impossible — the gate is what proves it on every run.
//
// THE OBJECTIVE — lexicographic, in this order (scorePack):
//   1. everything placed, or not     — any pack placing every piece beats any pack that leaves one.
//   2. leftover VOLUME               — among packs that leave something behind. Not leftover COUNT:
//      count prefers placing three small cartons over one big crate, and then the crate is what is
//      left — the piece that needs a trailer of its own. Measured, it mattered: on 81 of 200 heavy
//      fuzzed loads the old "most pieces" rule chose a pack that left MORE volume behind.
//      (Taken literally, "fewest unplaced" then "least volume" is the old rule renamed — counts tie
//      first and the volume never gets a say. The first level is binary for exactly that reason.)
//   3. the TIE-BREAK — the plan a crew can load and a planner can adjust. It follows the placement
//      goal the operator chose: Compact and Concentrate-to-nose take the SHORTEST, most solid block
//      (deck length used, then the gaps inside it), which leaves one clean run of open tail; Balance
//      CoG takes the centre of gravity nearest the mid-support point. A CG tie-break under
//      Concentrate-to-nose would undo the very goal the operator picked, so there is no single
//      answer. Fewer floor columns was measured too and did almost nothing (−0.6 columns on average).
//   4. earliest candidate            — determinism.
//
// GRASP RESTARTS (L5). After the named configs, `restarts` randomised orders (cardinality-based
// restricted candidate list over a randomly chosen sort rule, list size re-drawn each restart — a
// fixed small list rounds to one with three groups and never varies the group order, which on the
// test load was the whole problem). The RNG is SEEDED, so a run is reproducible: the same plan packs
// the same way on every machine. Measured curve (docs/SCOPING.md): on loads that fit, and on the
// placement gains are in by 50 restarts; on overfull loads leftover keeps creeping (−6% at 50, −9% at
// 200, −11% at 1000). The count is sized to the load (restartsFor) because the dialog re-packs live as
// options change and a restart costs ~n²: a flat 200 cost 0.4–3 s per change on 25–40-piece loads.
//
// SECTIONING IS ORDERING, NEVER A PARTITION: a "section" config does NOT cut the container. It only
// re-buckets the FEED ORDER (same-cross-width pieces fed together, widest band first) so rows form.

import { proposePacking } from './extreme-points.js';
import { packViolations } from './validate-pack.js';
import { footprint } from '../geometry.js';
import { centerOfGravity, lengthProfile } from '../weights.js';

const idcmp = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const area = (i) => i.l * i.w;
const crossWidth = (i) => Math.min(i.l, i.w); // dimension most likely to run across the container width

// --- sort primitives (comparators, lower-first) — the two complementary rules the paper pairs ---
const AREA_H = (a, b) => (area(b) - area(a)) || (b.h - a.h) || idcmp(a, b);   // big footprint first, then tall
const HEIGHT_A = (a, b) => (b.h - a.h) || (area(b) - area(a)) || idcmp(a, b); // tall first, then big footprint
const PRIMITIVES = { 'area-height': AREA_H, 'height-area': HEIGHT_A };

// The configuration list — a NAMED, ORDERED constant. Adding a strategy = append one row.
// section = band count (null | 2 | 3 | 4) for sectioning-as-ordering; orient = orientation bias.
export const PACK_CONFIGS = [
  { id: 'incumbent',            sort: 'area-height',  section: null, orient: 'none' },      // 0 — base opts verbatim (see below)
  { id: 'area-h-crosswise',     sort: 'area-height',  section: null, orient: 'crosswise' }, // 1
  { id: 'height-a',             sort: 'height-area',  section: null, orient: 'none' },       // 2 — complementary sort
  { id: 'height-a-crosswise',   sort: 'height-area',  section: null, orient: 'crosswise' },  // 3
  { id: 'area-h-halves',        sort: 'area-height',  section: 2,    orient: 'none' },        // 4 — sectioning = ordering only
  { id: 'area-h-thirds',        sort: 'area-height',  section: 3,    orient: 'none' },        // 5
  { id: 'area-h-thirds-cross',  sort: 'area-height',  section: 3,    orient: 'crosswise' },   // 6 — cross-wise-biased thirds
  { id: 'height-a-halves',      sort: 'height-area',  section: 2,    orient: 'none' },        // 7
  { id: 'area-h-quarters',      sort: 'area-height',  section: 4,    orient: 'none' },        // 8
];

/**
 * Build the feed comparator for a config over THIS item set (bands need the value range baked in).
 * Cohesion-aware: when the caller packs with clusterByGroup (keep a group loading together), every
 * comparator keeps groups CONTIGUOUS (group rank first) so the feed order never splits a group — the
 * sectioning bands then apply WITHIN each group. When not clustering, the whole list bands together.
 * @returns {(a,b)=>number}
 */
function buildOrderFn(items, cfg, clustered) {
  const base = PRIMITIVES[cfg.sort] || AREA_H;

  // Sectioning band index (0 = widest band, fed first). Range baked from this item set; ORDERING ONLY.
  let bandOf = null;
  if (cfg.section) {
    const ws = items.map(crossWidth);
    const lo = Math.min(...ws), hi = Math.max(...ws);
    const span = hi - lo;
    const k = cfg.section;
    // widest → band 0, narrowest → band k-1 (so wider pieces feed first and set the rows)
    bandOf = (i) => span <= 1e-9 ? 0 : Math.min(k - 1, Math.floor(((hi - crossWidth(i)) / span) * k));
  }

  // Group rank for cohesion (contiguous groups): rank by total footprint area desc, min id tiebreak.
  let rankOf = null;
  if (clustered) {
    const g = new Map();
    for (const it of items) {
      const key = it.groupId || ('__' + it.id);
      const e = g.get(key) || g.set(key, { area: 0, minId: it.id }).get(key);
      e.area += area(it);
      if (it.id < e.minId) e.minId = it.id;
    }
    const order = [...g.entries()].sort((A, B) => (B[1].area - A[1].area) || (A[1].minId < B[1].minId ? -1 : 1));
    const rank = new Map(order.map(([k], i) => [k, i]));
    rankOf = (i) => rank.get(i.groupId || ('__' + i.id));
  }

  return (a, b) => {
    if (rankOf) { const d = rankOf(a) - rankOf(b); if (d) return d; }   // groups stay whole & contiguous
    if (bandOf) { const d = bandOf(a) - bandOf(b); if (d) return d; }   // cross-width band (ordering only)
    return base(a, b);                                                  // then the sort rule
  };
}

/**
 * Every config's own result, in PACK_CONFIGS order. Exposed so the configs can be measured one by one
 * (which wins, and by how much), and fuzzed for validity, rather than only their winner seen.
 * @returns {Array<{index:number, id:string, result:object}>}
 */
export function packEachConfig(items, container, opts = {}) {
  const { orderFn: _of, orientationBias: _ob, restarts: _r, seed: _s, ...base } = opts;
  const clustered = !!base.clusterByGroup;
  return PACK_CONFIGS.map((cfg, index) => ({
    index, id: cfg.id,
    // Config 0 is the incumbent: base opts verbatim (proposePacking's own default/cluster ordering).
    result: proposePacking(items, container, index === 0 ? base : { ...base, orderFn: buildOrderFn(items, cfg, clustered), orientationBias: cfg.orient }),
  }));
}

/**
 * How many GRASP restarts a load of `n` pieces gets. One restart costs roughly n² (every piece tests
 * every open point against everything placed), so a fixed count is either wasted on a big load or
 * too few on a small one: 200 restarts is ~70 ms for 12 pieces and ~3 s for 40, and the dialog re-packs
 * live on every option change. So the count shrinks with n² between a floor of 50 and a ceiling of 200
 * — 12 pieces get 200, 25 or more get 50. It depends on n alone, so a plan still packs the same way
 * every time. Measured: on the representative 12-piece load 50 restarts placed one of three stranded
 * pieces and 200 placed two.
 */
export const restartsFor = (n) => Math.max(50, Math.min(200, Math.round(30000 / Math.max(1, n * n))));

const vol = (i) => i.l * i.w * i.h;
const SORTS = [AREA_H, HEIGHT_A, (a, b) => (vol(b) - vol(a)) || idcmp(a, b)];
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A GRASP feed order: a restricted candidate list over a sort rule; groups stay contiguous when clustered. */
function graspOrder(items, r, clustered) {
  const sort = SORTS[Math.floor(r() * SORTS.length)], alpha = r();
  const rcl = (list) => { const L = list.slice(), out = []; while (L.length) { const k = 1 + Math.floor(alpha * (L.length - 1)); out.push(L.splice(Math.floor(r() * k), 1)[0]); } return out; };
  if (!clustered) return rcl(items.slice().sort(sort));
  const g = new Map();
  for (const it of items) { const k = it.groupId || ('__' + it.id); (g.get(k) || g.set(k, []).get(k)).push(it); }
  const groups = [...g.values()].sort((A, B) => B.reduce((s, i) => s + area(i), 0) - A.reduce((s, i) => s + area(i), 0) || idcmp(A[0], B[0]));
  return rcl(groups).flatMap((G) => rcl(G.slice().sort(sort)));
}

/**
 * The score of one candidate pack — a key compared lexicographically, lower is better — plus the
 * figures the dialog reports. The deck includes cargo already on the truck.
 * @returns {{key:number[], placed:number, total:number, leftoverIn3:number, tieBreak:string, deckLengthIn:number, gapPct:number, cgOffIn:number|null}}
 */
export function scorePack(items, truck, existing, res, opts = {}) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const leftoverIn3 = res.leftovers.reduce((s, id) => s + vol(byId.get(id)), 0);
  const rows = existing.concat(res.placements.map((p) => ({ item: byId.get(p.itemId), placement: p })));
  let len = 0, top = 0, cargo = 0;
  for (const r of rows) { const f = footprint(r.item, r.placement.rot); len = Math.max(len, r.placement.x + f.w); top = Math.max(top, r.placement.z + r.item.h); cargo += f.w * f.d * r.item.h; }
  const gapPct = len && top ? 1 - cargo / (len * truck.w * top) : 0;
  const cg = rows.length ? centerOfGravity(truck, rows) : null;
  const cgOffIn = cg ? Math.abs(cg.x - lengthProfile(truck, rows).ideal) : null;
  const balance = opts.strategy === 'distribute';
  const tie = balance ? [cgOffIn ?? 0] : [Math.round(len * 10) / 10, gapPct];
  return { key: [res.leftovers.length ? 1 : 0, Math.round(leftoverIn3), ...tie], placed: res.placements.length, total: items.length,
    leftoverIn3, tieBreak: balance ? 'balance' : 'compact', deckLengthIn: len, gapPct, cgOffIn };
}
const lexLess = (A, B) => { for (let i = 0; i < A.length; i++) { if (A[i] < B[i] - 1e-9) return true; if (A[i] > B[i] + 1e-9) return false; } return false; };

/**
 * Run the named configs, then `restarts` seeded random orders, and return the best VALID pack by
 * scorePack — with which candidate won and what it scored.
 * @param {import('../model.js').CargoItem[]} items
 * @param {import('../model.js').Truck} container
 * @param {object} [opts]  proposePacking's opts (existing, clusterByGroup, preventCrush, stacking, strategy,
 *   ignoreWeightCap, sizeBias, paddingIn, cogLeewayIn, rotate…) plus `restarts` (default restartsFor(n))
 *   and `seed`. Incoming orderFn/orientationBias are stripped so config[0] is the true incumbent.
 * @returns {{placements, leftovers, stats, winningConfig:{index:number,id:string}, score:object, tried:number, discarded:number}}
 */
export function packBestOf(items, container, opts = {}) {
  const { orderFn: _of, orientationBias: _ob, restarts = restartsFor(items?.length || 0), seed = 1, ...base } = opts;
  const existing = base.existing || [];
  const byId = new Map((items || []).map((i) => [i.id, i]));
  const valid = (res) => !packViolations(container, existing.concat(res.placements.map((p) => ({ item: byId.get(p.itemId), placement: p }))),
    new Set(res.placements.map((p) => p.itemId)), base).length;

  // 0 or 1 item: every ordering is the same pack — skip the fan-out.
  if (!items || items.length <= 1) {
    const r = proposePacking(items, container, base);
    if (!valid(r)) {
      const empty = proposePacking([], container, base);
      empty.leftovers = items.map(i => i.id);
      return { ...empty, winningConfig: { index: -1, id: 'none' }, score: scorePack(items, container, existing, empty, base), tried: 1, discarded: 1 };
    }
    return { ...r, winningConfig: { index: 0, id: 'incumbent' }, score: scorePack(items || [], container, existing, r, base), tried: 1, discarded: 0 };
  }

  let best = null, tried = 0, discarded = 0;
  const consider = (res, index, id) => {
    tried++;
    const score = scorePack(items, container, existing, res, base);
    if (best && !lexLess(score.key, best.score.key)) return;
    if (!valid(res)) { discarded++; return; }      // the gate: an invalid pack is never ranked
    best = { res, score, index, id };
  };
  for (const c of packEachConfig(items, container, base)) consider(c.result, c.index, c.id);
  const r = rng(seed), clustered = !!base.clusterByGroup;
  for (let k = 0; k < restarts; k++) {
    const order = graspOrder(items, r, clustered), pos = new Map(order.map((it, j) => [it.id, j]));
    consider(proposePacking(items, container, { ...base, orderFn: (a, b) => pos.get(a.id) - pos.get(b.id), orientationBias: r() < 0.5 ? 'none' : 'crosswise' }),
      PACK_CONFIGS.length + k, `random-${k + 1}`);
  }
  if (!best) { // nothing valid at all — return an empty proposal rather than an invalid one
    const none = { placements: [], leftovers: items.map((i) => i.id), stats: { floorPct: 0, cubePct: 0, grossUsed: 0, cbm: 0 } };
    return { ...none, winningConfig: { index: -1, id: 'none' }, score: scorePack(items, container, existing, none, base), tried, discarded };
  }
  return { ...best.res, winningConfig: { index: best.index, id: best.id }, score: best.score, tried, discarded };
}
