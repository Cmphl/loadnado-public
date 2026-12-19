// core/pack/multi.js — PURE multi-container orchestrator (feature A). Threads a pool of items across
// several containers by a fixed, unit-testable resolution order, calling the multi-start per-container
// packer (best-of.packBestOf, which itself runs extreme-points.proposePacking across a config list) for
// each — layering is proposeMultiPacking → packBestOf → proposePacking. Knows nothing about DOM/state and
// MUTATES NOTHING: it returns { placements, leftovers, stats } as plain data. The dialog applies the
// placements via place() (one undo entry) and addTruck()s any auto-added containers listed in stats.
//
// Resolution order (A.6) — stated here so the branches can't fight:
//   1. cohesion toggle  — may a group split across containers at all? (keep-whole vs split-to-fill)
//   2. per-container cube cap — a hard ceiling per container (weight cap ALSO always binds, in the packer)
//   3. fill strategy    — how the pool flows within those ceilings (load-first vs distribute)
//   4. auto-add         — only when leftovers remain after every container hit its cap
//   5. nose-first       — inherited from the packer's nose→tail EP default (free space pools at the tail)

import { packBestOf } from './best-of.js';
import { utilization } from '../weights.js';

const EPSV = 1e-6;
const cubeOf = (it) => it.l * it.w * it.h;

/**
 * @param {import('../model.js').CargoItem[]} items  the pool to place
 * @param {Array<{truck, existing?:Array<{item,placement}>, capFrac?:number, created?:boolean}>} containers
 *        real truck specs (+ their current manifest rows) and an optional per-container cube cap (0..1).
 * @param {{fillStrategy?:'loadfirst'|'distribute', cohesion?:'whole'|'split',
 *          pack?:object, autoAdd?:{make:()=>object, max?:number}|null}} [opts]
 *        pack = options forwarded to proposePacking (preventCrush, strategy, ignoreWeightCap, sizeBias,
 *        paddingIn, cogLeewayIn, clusterByGroup — defaults clusterByGroup:true). autoAdd.make() is a PURE factory
 *        returning a fresh truck spec (no state mutation); such containers come back in stats.newContainers.
 * @returns {{placements:Array, leftovers:string[], stats:object}}
 */
export function proposeMultiPacking(items, containers, opts = {}) {
  const fillStrategy = opts.fillStrategy === 'distribute' ? 'distribute' : 'loadfirst';
  const cohesion = opts.cohesion === 'split' ? 'split' : 'whole';
  const pack = { clusterByGroup: true, ...(opts.pack || {}) };
  const onStep = typeof opts.onStep === 'function' ? opts.onStep : () => {}; // progress breadcrumbs (optional)
  const byId = new Map(items.map((i) => [i.id, i]));
  let pool = items.slice();

  // Build a mutable per-container record. Reused for the caller's containers AND any auto-added ones.
  const makeRecord = (t, { existing = [], created = false, capFrac = 1 } = {}) => {
    const cube = t.l * t.w * t.h;
    const cf = capFrac == null ? 1 : Math.max(0, Math.min(1, capFrac));
    const ex = existing.slice();
    const exCube = ex.reduce((s, r) => s + cubeOf(r.item), 0);
    return { truck: t, existing: ex, created, cube, capFrac: cf, capCube: cf * cube, placedCube: exCube, placements: [], tried: 0 };
  };
  const cs = (containers || []).map((c) => makeRecord(c.truck, { existing: c.existing || [], created: !!c.created, capFrac: c.capFrac }));

  // Select the items to OFFER a container within a cube budget, by mode:
  //   whole → only add a group if it fits ENTIRELY in the budget (else it waits for the next container);
  //   split → add pieces greedily in pool order (groups still stay contiguous, split only at the edge).
  const selectSubset = (budget, mode) => {
    const subset = []; let cum = 0;
    if (mode === 'whole') {
      const groups = new Map();
      for (const it of pool) { const k = it.groupId || ('__' + it.id); (groups.get(k) || groups.set(k, []).get(k)).push(it); }
      for (const list of groups.values()) {
        const gc = list.reduce((s, i) => s + cubeOf(i), 0);
        if (cum + gc <= budget + EPSV) { subset.push(...list); cum += gc; }
      }
    } else {
      for (const it of pool) { const c = cubeOf(it); if (cum + c <= budget + EPSV) { subset.push(it); cum += c; } }
    }
    return subset;
  };

  // Pack a container up to `budget` cube (also bounded by its own cap). Returns the count placed.
  const packInto = (c, budget, mode = cohesion) => {
    const room = Math.min(budget, c.capCube - c.placedCube);
    if (room <= EPSV || !pool.length) return 0;
    const subset = selectSubset(room, mode);
    if (!subset.length) return 0;
    const res = packBestOf(subset, c.truck, { existing: c.existing, ...pack });
    c.tried += res.tried || 0;
    const placedIds = new Set(res.placements.map((p) => p.itemId));
    for (const p of res.placements) { const it = byId.get(p.itemId); c.placements.push(p); c.existing.push({ placement: p, item: it }); c.placedCube += cubeOf(it); }
    pool = pool.filter((it) => !placedIds.has(it.id));
    return res.placements.length;
  };

  // Pack a SPECIFIC set of items (a whole group, or a single piece) into container c, appending to its
  // existing manifest. Unlike packInto, it targets exactly these items rather than selecting by budget —
  // this is what lets the even-fill distributor hand a chosen unit to a chosen (emptiest) trailer.
  const packUnitInto = (c, unit) => {
    if (!unit.length || c.capCube - c.placedCube <= EPSV) return 0;
    const res = packBestOf(unit, c.truck, { existing: c.existing, ...pack });
    c.tried += res.tried || 0;
    const placedIds = new Set(res.placements.map((p) => p.itemId));
    for (const p of res.placements) { const it = byId.get(p.itemId); c.placements.push(p); c.existing.push({ placement: p, item: it }); c.placedCube += cubeOf(it); }
    pool = pool.filter((it) => !placedIds.has(it.id));
    return res.placements.length;
  };

  // Partition the CURRENT pool into cohesive units, largest-cube first. whole=true keeps a group as one
  // unit; whole=false makes every piece its own unit (used when a group must split to fit).
  const poolUnits = (whole) => {
    const m = new Map();
    for (const it of pool) { const k = whole ? (it.groupId || ('__' + it.id)) : ('__' + it.id); (m.get(k) || m.set(k, []).get(k)).push(it); }
    return [...m.values()].sort((a, b) => b.reduce((s, i) => s + cubeOf(i), 0) - a.reduce((s, i) => s + cubeOf(i), 0));
  };

  // Even-fill distributor (A.1 'distribute'): hand each unit to whichever container would sit at the
  // LOWEST fill fraction after taking it (largest-first multiway balancing / LPT rule). whole=true only
  // offers a unit to a container that can hold it entirely, so keep-whole is respected.
  const distributeUnits = (whole) => {
    for (const unit of poolUnits(whole)) {
      const uCube = unit.reduce((s, it) => s + cubeOf(it), 0);
      const cand = cs.filter((c) => c.capCube - c.placedCube > EPSV)
        .sort((a, b) => (a.placedCube + uCube) / Math.max(a.capCube, EPSV) - (b.placedCube + uCube) / Math.max(b.capCube, EPSV));
      for (const c of cand) {
        if (whole && c.placedCube + uCube > c.capCube + EPSV) continue; // won't fit whole here → try next
        if (packUnitInto(c, unit)) break;
      }
    }
  };

  // Fill strategy (A.1) within the caps:
  if (fillStrategy === 'distribute') {
    // Even-fill: balance the cube-fill % across the chosen containers (NOT fill-one-then-the-next).
    onStep('Distributing evenly across trailers…', 0.4);
    distributeUnits(cohesion === 'whole');
  } else {
    // Load-first (sequential): fill each container to its cap in list order, spill forward.
    cs.forEach((c, i) => { onStep(`Packing ${c.truck.label}…`, (i + 1) / (cs.length + 1)); packInto(c, Infinity); });
  }

  // Keep-whole is a PREFERENCE, not a hard drop. A group larger than EVERY container's remaining cube
  // never gets offered whole, so it would otherwise strand entirely (0 placed) even when the containers
  // have ample room across them. Fall back to a split fill for whatever the whole passes left behind —
  // groups that DID fit whole already went whole; only the un-loadable remainder now splits.
  if (cohesion === 'whole' && pool.length) {
    if (fillStrategy === 'distribute') distributeUnits(false); // keep balancing while splitting the remainder
    else for (const c of cs) packInto(c, Infinity, 'split');
  }

  // Auto-add (A.4/A.5): only once every listed container has hit its cap and leftovers remain. Works even
  // with ZERO starting containers — "All + auto-add" builds the whole fleet from nothing.
  if (opts.autoAdd && pool.length) {
    const max = opts.autoAdd.max ?? 20;
    const reflow = () => { if (fillStrategy === 'distribute') { distributeUnits(cohesion === 'whole'); if (cohesion === 'whole' && pool.length) distributeUnits(false); } };
    // Distribute needs several empty bins at once to balance across, so estimate the fleet size and add
    // them up front (over-estimated empties get pruned below). Load-first just spills one bin at a time.
    if (fillStrategy === 'distribute') {
      const sample = opts.autoAdd.make();
      const scube = sample ? sample.l * sample.w * sample.h : 0;
      const poolCube = pool.reduce((s, it) => s + cubeOf(it), 0);
      const head = cs.reduce((s, c) => s + Math.max(0, c.capCube - c.placedCube), 0);
      let n = scube > EPSV ? Math.ceil((poolCube - head) / (scube * 0.9)) : 0; // assume ~90% usable cube
      n = Math.max(0, Math.min(n, max));
      for (let k = 0; k < n; k++) { const spec = opts.autoAdd.make(); if (!spec) break; onStep(`Adding trailer ${k + 1}…`, 0.6); cs.push(makeRecord(spec, { created: true })); }
      reflow();
    }
    // Residual (or the whole load, for load-first): keep adding one trailer at a time until placed/stuck.
    let guard = 0;
    while (pool.length && guard++ < max) {
      const spec = opts.autoAdd.make(); if (!spec) break;
      onStep(`Auto-adding ${spec.label || 'a container'}…`, 0.95);
      const nc = makeRecord(spec, { created: true });
      cs.push(nc);
      const before = pool.length;
      if (fillStrategy === 'distribute') reflow(); else packInto(nc, Infinity);
      if (pool.length === before) { if (!nc.placements.length) cs.pop(); break; } // no progress → drop the dead bin
    }
    // Prune any pre-added trailers that ended up empty (fleet over-estimate).
    for (let i = cs.length - 1; i >= 0; i--) if (cs[i].created && cs[i].placements.length === 0) cs.splice(i, 1);
  }

  const placements = cs.flatMap((c) => c.placements);
  return { placements, leftovers: pool.map((i) => i.id), stats: buildStats(cs, items, byId) };
}

/** Plain-data stats for the CBM panel: per-container open/used cube, per-group volume + split flag.
 *  All volumes stay CANONICAL in³ (this is the calc layer) — the dialog converts to the display unit. */
function buildStats(cs, items, byId) {
  const perContainer = cs.map((c) => ({
    id: c.truck.id, label: c.truck.label, created: c.created, capFrac: c.capFrac, tried: c.tried,
    // What the trailer reads like after the pack — the same utilisation the manifest header shows.
    ...(({ cubePct, floorPct }) => ({ cubePct, floorPct }))(utilization(c.truck, c.existing)),
    usedIn3: c.placedCube, capIn3: c.capCube, interiorIn3: c.cube,
    openIn3: Math.max(0, c.cube - c.placedCube),
    fillPct: c.cube ? c.placedCube / c.cube : 0, pieces: c.placements.length,
  }));
  const placedIn = new Map(); // itemId -> containerId
  for (const c of cs) for (const p of c.placements) placedIn.set(p.itemId, c.truck.id);
  const gmap = new Map();
  for (const it of items) {
    const k = it.groupId || '__none__';
    const e = gmap.get(k) || gmap.set(k, { groupId: it.groupId || null, volumeIn3: 0, pieces: 0, placed: 0, containers: new Set() }).get(k);
    e.volumeIn3 += cubeOf(it); e.pieces++;
    const cid = placedIn.get(it.id); if (cid) { e.placed++; e.containers.add(cid); }
  }
  const perGroup = [...gmap.values()].map((e) => ({ groupId: e.groupId, volumeIn3: e.volumeIn3, pieces: e.pieces, placed: e.placed, containers: e.containers.size, split: e.containers.size > 1 }));
  const newContainers = cs.filter((c) => c.created).map((c) => c.truck);
  const newVolumeIn3 = cs.reduce((s, c) => s + c.placements.reduce((a, p) => a + cubeOf(byId.get(p.itemId)), 0), 0);
  const placedAll = new Set(cs.flatMap((c) => c.placements.map((p) => p.itemId)));
  const leftoverIn3 = items.reduce((s, it) => s + (placedAll.has(it.id) ? 0 : cubeOf(it)), 0);
  return { volumeIn3: newVolumeIn3, perContainer, perGroup, newContainers, leftoverIn3 };
}

/**
 * Is KEEPING GROUPS TOGETHER what strands freight? Packs the same pool again with groups free to split
 * — across trailers (cohesion 'split') and inside one (clusterByGroup off, so a group's pieces may mix
 * with other freight) — and reports what that would place that the operator's own settings don't.
 *
 * It decides nothing. Splitting a consignment is free to the packer and not to the operator: customs
 * clearance, delivery appointments and paperwork can all want a shipment intact, and only the operator
 * knows which. So the dialog SAYS what keep-together costs and offers the switch; it never flips it.
 *
 * null when groups may already split, when nothing is left over, or when splitting would not do better
 * by the packer's own order (everything placed, then less volume left behind).
 * @returns {null|{gained:string[], placedAlt:number, total:number, allPlaced:boolean, leftoverIn3:number, leftoverAltIn3:number}}
 */
export function splitWouldPlace(items, containers, opts = {}, current = null) {
  const pack = { clusterByGroup: true, ...(opts.pack || {}) };
  if (opts.cohesion === 'split' && pack.clusterByGroup === false) return null;
  const cur = current || proposeMultiPacking(items, containers, opts);
  if (!cur.leftovers.length) return null;
  const alt = proposeMultiPacking(items, containers, { ...opts, cohesion: 'split', pack: { ...pack, clusterByGroup: false } });
  const better = (!alt.leftovers.length) || alt.stats.leftoverIn3 < cur.stats.leftoverIn3 - EPSV;
  if (!better) return null;
  const placedNow = new Set(cur.placements.map((p) => p.itemId));
  return {
    gained: alt.placements.map((p) => p.itemId).filter((id) => !placedNow.has(id)),
    placedAlt: alt.placements.length, total: items.length, allPlaced: !alt.leftovers.length,
    leftoverIn3: cur.stats.leftoverIn3, leftoverAltIn3: alt.stats.leftoverIn3,
  };
}

const ORDINAL = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
const ordinal = (n) => ORDINAL[n] || `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;

/** The dialog's sentence for a splitWouldPlace result: "11 of 12 placed. The twelfth fits if groups may be split." */
export function describeSplitGain(placedNow, gain) {
  const head = `${placedNow} of ${gain.total} placed.`;
  if (gain.allPlaced && gain.total - placedNow === 1) return `${head} The ${ordinal(gain.total)} fits if groups may be split.`;
  if (gain.allPlaced) return `${head} All ${gain.total} fit if groups may be split.`;
  const k = gain.placedAlt - placedNow;
  return k > 0 ? `${head} ${k} more fit if groups may be split.` : `${head} Less is left over if groups may be split.`;
}
