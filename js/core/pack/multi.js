// core/pack/multi.js — PURE multi-container orchestrator (feature A). Threads a pool of items across
// several containers by a fixed, unit-testable resolution order, calling the multi-start per-container
// packer (best-of.packBestOf, which itself runs extreme-points.proposePacking across a config list) for
// each — layering is proposeMultiPacking → packBestOf → proposePacking. Knows nothing about DOM/state and
// MUTATES NOTHING: it returns { placements, leftovers, stats } as plain data. The dialog applies the
// placements via place() (one undo entry) and addTruck()s any auto-added containers listed in stats.
//
// Resolution order (A.6) — stated here so the branches can't fight:
//   1. cohesion toggle  — may a group split across containers at all? (keep-whole vs split-to-fill)
//   2. per-container cube cap — a hard ceiling per container (weight cap binds unless explicitly overridden)
//   3. fill strategy    — how the pool flows within those ceilings (load-first vs distribute)
//   4. auto-add         — only when leftovers remain after every container has been tried
//   5. nose-first       — inherited from the packer's nose→tail EP default (free space pools at the tail)

import { packBestOf } from './best-of.js';
import { utilization, centerOfGravity, lengthProfile } from '../weights.js';
import { footprint } from '../geometry.js';

const EPSV = 1e-6;
const cubeOf = (it) => it.l * it.w * it.h;

/**
 * @param {import('../model.js').CargoItem[]} items  the pool to place
 * @param {Array<{truck, existing?:Array<{item,placement}>, capFrac?:number, created?:boolean}>} containers
 *        real truck specs (+ their current manifest rows) and an optional per-container cube cap (0..1).
 * @param {{fillStrategy?:'loadfirst'|'distribute', cohesion?:'whole'|'split',
 *          pack?:object, autoAdd?:{make:()=>object, max?:number, cycle?:number}|null}} [opts]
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

  // Never commit part of a whole shipment. Reject the entire trial so no other
  // cargo can accidentally depend on a base removed by the cohesion check.
  const packUnitInto = (c, unit) => {
    const room = c.capCube - c.placedCube;
    if (!unit.length || unit.reduce((v, it) => v + cubeOf(it), 0) > room + EPSV) return 0;
    const res = packBestOf(unit, c.truck, { ...pack, existing: c.existing });
    c.tried += res.tried || 0;
    if (cohesion === 'whole' && res.placements.length !== unit.length) return 0;
    const placedIds = new Set();
    for (const p of res.placements) {
      const item = byId.get(p.itemId);
      c.placements.push(p);
      c.existing.push({ placement: p, item });
      c.placedCube += cubeOf(item);
      placedIds.add(item.id);
    }
    pool = pool.filter(it => !placedIds.has(it.id));
    return placedIds.size;
  };

  // A built pallet may link multiple shipment groups. With strict cohesion
  // the connected groups travel together, including any loose members.
  const links = new Map();
  const root = id => {
    let key = id;
    while (links.has(key)) key = links.get(key);
    return key;
  };
  const groupsOf = it => (it.memberGroups || [it.groupId]).filter(id => id != null);
  if (cohesion === 'whole') for (const it of items) {
    const ids = groupsOf(it);
    for (const id of ids.slice(1)) {
      const a = root(ids[0]), b = root(id);
      if (a !== b) links.set(b, a);
    }
  }

  // Partition the CURRENT pool into cohesive units, largest-cube first. whole=true keeps a group as one
  // unit; whole=false makes every piece its own unit (used when a group must split to fit).
  const poolUnits = (whole) => {
    const m = new Map();
    for (const it of pool) {
      const key = whole ? (root(groupsOf(it)[0]) ?? it) : it;
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(it);
    }
    return [...m.values()].sort((a, b) => b.reduce((s, i) => s + cubeOf(i), 0) - a.reduce((s, i) => s + cubeOf(i), 0));
  };

  // Keep the multi-start search over the whole eligible batch when possible.
  // If a dimension or weight constraint strands a group, retry independent units.
  const packInto = c => {
    const units = poolUnits(cohesion === 'whole');
    let room = c.capCube - c.placedCube;
    const subset = [];
    for (const unit of units) {
      const volume = unit.reduce((v, it) => v + cubeOf(it), 0);
      if (volume > room + EPSV) continue;
      subset.push(...unit);
      room -= volume;
    }
    if (!subset.length) return;
    packUnitInto(c, subset);
    if (units.length > 1 && pool.length) {
      for (const unit of poolUnits(cohesion === 'whole')) packUnitInto(c, unit);
    }
  };

  // Even-fill distributor (A.1 'distribute'): hand each unit to whichever container would sit at the
  // LOWEST fill fraction after taking it (largest-first multiway balancing / LPT rule). whole=true only
  // offers a unit to a container that can hold it entirely, so keep-whole is respected.
  const distributeUnits = (whole) => {
    for (const unit of poolUnits(whole)) {
      const uCube = unit.reduce((s, it) => s + cubeOf(it), 0);
      const cand = cs.filter((c) => c.capCube - c.placedCube > EPSV)
        .sort((a, b) => (a.placedCube + uCube) / Math.max(a.cube, EPSV) - (b.placedCube + uCube) / Math.max(b.cube, EPSV));
      for (const c of cand) {
        if (c.placedCube + uCube > c.capCube + EPSV) continue; // won't fit whole here → try next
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
    cs.forEach((c, i) => { onStep(`Packing ${c.truck.label}…`, (i + 1) / (cs.length + 1)); packInto(c); });
  }

  // Strict cohesion leaves an unplaceable group staged. The dialog offers a
  // separate split trial. Count preallocated and residual bins against ONE limit.
  if (opts.autoAdd && pool.length) {
    const max = opts.autoAdd.max ?? 20;
    const cycle = Math.max(1, opts.autoAdd.cycle || 1);
    let created = 0, stalled = 0;
    const add = () => {
      if (created >= max) return null;
      const spec = opts.autoAdd.make();
      if (!spec) return null;
      const c = makeRecord(spec, { created: true });
      cs.push(c);
      created++;
      onStep('Adding trailer ' + created + '…', 0.8);
      return c;
    };
    if (fillStrategy === 'distribute' && max > 0) {
      // Use the first selected type as a real bin, never consume it as a sample.
      let needed = pool.reduce((v, it) => v + cubeOf(it), 0);
      do {
        const c = add();
        if (!c || c.cube <= EPSV) break;
        needed -= c.cube;
      } while (needed > EPSV);
      distributeUnits(cohesion === 'whole');
      for (const c of cs.filter(c => c.created)) stalled = c.placements.length ? 0 : stalled + 1;
    }
    while (pool.length && stalled < cycle) {
      const c = add();
      if (!c) break;
      const before = pool.length;
      if (fillStrategy === 'distribute') distributeUnits(cohesion === 'whole');
      else packInto(c);
      stalled = pool.length === before ? stalled + 1 : 0;
    }
    // Prune any pre-added trailers that ended up empty (fleet over-estimate).
    for (let i = cs.length - 1; i >= 0; i--) if (cs[i].created && cs[i].placements.length === 0) cs.splice(i, 1);
  }

  // An empty deck has only a nose extreme point. Translate the completed
  // arrangement as a rigid body toward the support midpoint, never shifting
  // the operator's freight or sacrificing a space needed by the next unit.
  if (pack.strategy === 'distribute') for (const c of cs) {
    if (!c.placements.length || c.existing.length !== c.placements.length) continue;
    const cg = centerOfGravity(c.truck, c.existing);
    if (!cg) continue;
    const target = lengthProfile(c.truck, c.existing).ideal;
    const end = c.truck.l - (c.truck.margins?.tail ?? 0);
    const room = c.existing.reduce((v, r) => Math.min(v, end - r.placement.x - footprint(r.item, r.placement.rot).w), Infinity);
    const dx = Math.max(0, Math.min(target - cg.x, room - EPSV));
    if (dx > EPSV) for (const p of c.placements) p.x += dx;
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
