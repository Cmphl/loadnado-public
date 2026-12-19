// inv-autopack-valid.mjs — auto-pack never proposes a stack a person couldn't build by hand.
//
// Validity is a GATE, not a score term: whatever packBestOf optimises, every candidate it considers
// must already satisfy every rule the plan enforces. This fuzzes seeded mixed-stackability loads — the
// kind real freight is: crates that bear no load, machines that can't be stacked, pallets rated two
// high, capped crates, tall narrow cartons — through every config packBestOf chooses among, and judges
// each finished pack with core/pack/validate-pack.js, which re-checks every new piece with the HAND
// rules (checkPiece) rather than the packer's own feasible().
//
// WHAT IT CAUGHT. feasible() checked support, bearsLoad, layers, crush and weight, but not the plan's
// Height-aware tip rule. Full support is not enough: a 25"-wide, 57"-tall crate sitting squarely on
// another is fully supported and still too tall for its footprint. Auto-pack built those stacks in
// 500 of 16,200 fuzzed packs; a hand drop refused them, and the plan's exception scan flagged them SUP
// the moment they were applied. feasible() now asks the same question (core/stacking.whyUnstableAll).
//
// PROOFS IT CAN FAIL: (1) hand-built invalid packs — a rider on a no-load base, a third layer on a
// two-high stack, an overhang, a capped column — are each named by the validator; (2) the packer run
// with the tip rule switched OFF produces packs the validator refuses, so this fuzz reaches the case.

import { packEachConfig, packBestOf } from '../js/core/pack/best-of.js';
import { packViolations } from '../js/core/pack/validate-pack.js';
import { truckFromEquipment } from '../js/core/equipment.js';
import { createItem } from '../js/core/model.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
let nid = 0;
const piece = (desc, l, w, h, weight, groupId, extra = {}) => { const it = createItem({ description: desc, l, w, h, weight, groupId, kind: extra.kind || 'other', ...extra }); it.id = 'p' + String(++nid).padStart(4, '0'); return it; };
// [desc, l, w, h, weight, stackability] — ranges are [lo, hi]
const TYPES = [
  ['Pallet', 48, 40, [40, 72], [400, 1800], { kind: 'pallet', maxStackLayers: 2 }],
  ['Pallet (no stack)', 48, 40, [40, 72], [400, 1800], { kind: 'pallet', bearsLoad: false }],
  ['Crate', [30, 96], [24, 60], [20, 70], [150, 2500], {}],
  ['Crate (cap)', [30, 80], [24, 60], [20, 60], [150, 1500], { maxWeightOnTop: 600 }],
  ['Machine', [60, 140], [40, 84], [50, 96], [1500, 6000], { bearsLoad: false, canBeStacked: false }],
  ['Carton', [12, 30], [10, 24], [8, 24], [10, 80], { kind: 'carton', maxStackLayers: 4 }],
  ['Drum', 24, 24, 36, [200, 600], { canBeStacked: false }],
  ['Long bundle', [120, 240], [18, 40], [12, 36], [300, 1500], {}],
  ['Tall crate', [24, 30], [20, 26], [48, 72], [100, 400], {}], // stackable, fully supportable, and tippy
];
const pick = (r, v) => (Array.isArray(v) ? Math.round(v[0] + r() * (v[1] - v[0])) : v);
function load(seed) {
  const r = rng(seed); nid = 0;
  const truck = truckFromEquipment(['hq40', 'dv53', 'box26'][Math.floor(r() * 3)]);
  const target = (0.4 + r() * 0.7) * truck.l * truck.w * truck.h, groups = ['Quandrel Petroleum', 'Zafrin Oil', 'Vexley Chemical', 'Ashfold'].slice(0, 1 + Math.floor(r() * 4));
  const items = []; let vol = 0;
  while (vol < target && items.length < 40) {
    const t = TYPES[Math.floor(r() * TYPES.length)], n = 1 + Math.floor(r() * 4);
    const l = pick(r, t[1]), w = pick(r, t[2]), h = pick(r, t[3]), wt = pick(r, t[4]), g = groups[Math.floor(r() * groups.length)];
    for (let k = 0; k < n; k++) { items.push(piece(t[0], Math.max(l, w), Math.min(l, w), h, wt, g, t[5])); vol += l * w * h; }
  }
  return { truck, items };
}
const deck = (items, placements) => { const byId = new Map(items.map((i) => [i.id, i])); return placements.map((p) => ({ item: byId.get(p.itemId), placement: p })); };
const judge = (truck, items, res, opts) => packViolations(truck, deck(items, res.placements), new Set(res.placements.map((p) => p.itemId)), opts);

console.log('autopack validity');

// (1) the validator names each hand-built invalid pack
{
  const t = truckFromEquipment('hq40');
  const P = (it, x, y, z) => ({ itemId: it.id, truckId: t.id, x, y, z, rot: 0, unitId: null, tipped: false });
  const codes = (items, pl) => packViolations(t, deck(items, pl), new Set(pl.map((p) => p.itemId)), { preventCrush: true }).map((v) => v.code);
  const lid = piece('Lid', 48, 40, 30, 100, 'g', { bearsLoad: false }), rider = piece('Rider', 48, 40, 30, 100, 'g');
  ok(codes([lid, rider], [P(lid, 0, 0, 0), P(rider, 0, 0, 30)]).includes('baseNoLoad'), 'a rider on a no-load base is refused');
  const b1 = piece('B1', 48, 40, 20, 50, 'g', { maxStackLayers: 2 }), b2 = piece('B2', 48, 40, 20, 50, 'g', { maxStackLayers: 2 }), b3 = piece('B3', 48, 40, 20, 50, 'g', { maxStackLayers: 2 });
  ok(codes([b1, b2, b3], [P(b1, 100, 0, 0), P(b2, 100, 0, 20), P(b3, 100, 0, 40)]).includes('layers'), 'a third layer on a two-high stack is refused');
  const narrow = piece('Narrow', 20, 40, 20, 50, 'g'), over = piece('Over', 48, 40, 20, 50, 'g');
  ok(codes([narrow, over], [P(narrow, 200, 0, 0), P(over, 200, 0, 20)]).includes('overhang'), 'an overhang is refused');
  const cap = piece('Cap', 48, 40, 20, 50, 'g', { maxWeightOnTop: 100 }), mid = piece('Mid', 48, 40, 20, 80, 'g'), top = piece('Top', 48, 40, 20, 80, 'g');
  ok(codes([cap, mid, top], [P(cap, 300, 0, 0), P(mid, 300, 0, 20), P(top, 300, 0, 40)]).includes('columnCap'), 'a capped column carrying too much is refused, through a middle piece');
  const tall = piece('Tall', 24, 24, 60, 50, 'g'), base = piece('Base', 48, 40, 20, 300, 'g');
  ok(codes([base, tall], [P(base, 400, 0, 0), P(tall, 410, 8, 20)]).includes('tip'), 'a fully supported piece too tall for its footprint is refused');
}

// (2) the fuzz: every config packBestOf considers, and its winner, is valid
// restarts kept small: the configs and the gate are what this exercises; each restart is one more candidate of the same kind.
const OPTS = { clusterByGroup: true, preventCrush: true, strategy: 'default', stacking: { tipG: 0.5, minSupport: 0.9 }, restarts: 8 };
const SEEDS = 12;
let packs = 0, bad = [], reachedTip = 0;
for (let s = 1; s <= SEEDS; s++) {
  const { truck, items } = load(s);
  const opts = [OPTS, { ...OPTS, preventCrush: false, strategy: 'nose' }, { ...OPTS, clusterByGroup: false }][s % 3];
  for (const c of packEachConfig(items, truck, opts)) {
    packs++;
    const v = judge(truck, items, c.result, opts);
    if (v.length && bad.length < 3) bad.push({ seed: s, config: c.id, v: v.slice(0, 3) });
  }
  const best = packBestOf(items, truck, opts);
  const vb = judge(truck, items, best, opts);
  if (vb.length) bad.push({ seed: s, config: 'winner', v: vb.slice(0, 3) });
  // Proof the fuzz reaches the tip case: with the packer's tip rule OFF, the validator (tip ON) objects.
  if (packEachConfig(items, truck, { ...opts, stacking: { tipG: 0 } }).some((c) => judge(truck, items, c.result, opts).some((x) => x.code === 'tip'))) reachedTip++;
}
ok(!bad.length, `every pack is valid (${packs} config runs over ${SEEDS} loads): ${JSON.stringify(bad)}`);
ok(reachedTip > 0, `known-bad (packer with its tip rule off) was NOT caught on any load — this fuzz cannot fail (${reachedTip})`);

console.log(fails ? `\n${fails} FAILURE(S)` : `\nOK — ${packs} packs over ${SEEDS} mixed loads, all buildable by hand; the tip-off packer was caught on ${reachedTip}`);
process.exit(fails ? 1 : 0);
