// inv-pack-score.mjs — what packBestOf optimises for, in the order it optimises it.
//
// core/pack/best-of.js scorePack ranks candidate packs lexicographically:
//   1. everything placed, or not   — binary. "Fewest unplaced" read literally is the old "most
//      placed" rule renamed: counts would tie-break first and volume would never get a say.
//   2. leftover VOLUME             — not count. Count prefers three small cartons over one big crate,
//      and then the crate is what's left, the piece that needs a trailer of its own. On 81 of 200
//      heavy fuzzed loads the old rule chose a pack that left more volume behind.
//   3. a tie-break that FOLLOWS THE PLACEMENT GOAL — shortest, most solid block for Compact and
//      Concentrate-to-nose; the CG nearest mid-support for Balance CoG. A CG tie-break under
//      Concentrate-to-nose would undo the goal the operator chose.
// And around the ranking: VALIDITY IS A GATE (an invalid candidate is discarded, never ranked), the
// GRASP restarts are SEEDED (the same plan packs the same way on every machine), and they EARN their
// cost — on the representative mixed 40HQ load the nine named orderings all strand three pallets.
//
// Each property ships a known-bad input that is shown to fail.

import { packBestOf, scorePack, packEachConfig, restartsFor } from '../js/core/pack/best-of.js';
import { packViolations } from '../js/core/pack/validate-pack.js';
import { truckFromEquipment } from '../js/core/equipment.js';
import { createItem } from '../js/core/model.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
let nid = 0;
const piece = (desc, l, w, h, weight, groupId, extra = {}) => { const it = createItem({ description: desc, l, w, h, weight, groupId, kind: extra.kind || 'other', ...extra }); it.id = 'p' + String(++nid).padStart(3, '0'); return it; };
const lexLess = (A, B) => { for (let i = 0; i < A.length; i++) { if (A[i] < B[i] - 1e-9) return true; if (A[i] > B[i] + 1e-9) return false; } return false; };
const T = truckFromEquipment('hq40');
const P = (it, x, y = 0, z = 0) => ({ itemId: it.id, truckId: T.id, x, y, z, rot: 0, unitId: null, tipped: false });
const res = (placements, leftovers) => ({ placements, leftovers: leftovers.map((i) => i.id), stats: {} });

console.log('pack score');

// 1. Everything placed beats anything that isn't — however small what's left.
{
  const big = piece('Crate', 100, 90, 100, 900, 'g'), tiny = piece('Carton', 10, 10, 10, 5, 'g');
  const all = scorePack([big, tiny], T, [], res([P(big, 0), P(tiny, 120)], []));
  const most = scorePack([big, tiny], T, [], res([P(big, 0)], [tiny]));
  ok(lexLess(all.key, most.key), 'a pack placing every piece beats one leaving a single carton behind');
}

// 2. Volume, not count: leaving three small cartons beats leaving one big crate.
{
  const crate = piece('Crate', 96, 80, 90, 900, 'g'), c1 = piece('Carton', 20, 20, 20, 20, 'g'), c2 = piece('Carton', 20, 20, 20, 20, 'g'), c3 = piece('Carton', 20, 20, 20, 20, 'g');
  const items = [crate, c1, c2, c3];
  const leavesCrate = scorePack(items, T, [], res([P(c1, 0), P(c2, 20), P(c3, 40)], [crate]));   // 3 placed, crate left
  const leavesCartons = scorePack(items, T, [], res([P(crate, 0)], [c1, c2, c3]));              // 1 placed, 3 cartons left
  ok(lexLess(leavesCartons.key, leavesCrate.key), `leaving 3 cartons (${Math.round(leavesCartons.leftoverIn3)} in³) beats leaving the crate (${Math.round(leavesCrate.leftoverIn3)} in³)`);
  // PROOF IT CAN FAIL: the old rule — most pieces placed — picks the pack that strands the crate.
  ok(leavesCrate.placed > leavesCartons.placed, 'known-bad (most-pieces-placed) was NOT shown to prefer stranding the crate');
}

// 3. The tie-break follows the placement goal.
{
  const a = piece('A', 48, 40, 40, 1000, 'g'), b = piece('B', 48, 40, 40, 1000, 'g');
  const block = res([P(a, 0), P(b, 0, 40)], []);          // side by side at the nose — short, solid
  const spread = res([P(a, 150), P(b, 250)], []);         // apart, nearer mid-support — balanced
  const compact = (r) => scorePack([a, b], T, [], r, { strategy: 'default' }), balance = (r) => scorePack([a, b], T, [], r, { strategy: 'distribute' });
  ok(lexLess(compact(block).key, compact(spread).key), 'Compact prefers the shorter, solid block');
  ok(lexLess(scorePack([a, b], T, [], block, { strategy: 'nose' }).key, scorePack([a, b], T, [], spread, { strategy: 'nose' }).key), 'Concentrate-to-nose prefers it too');
  ok(lexLess(balance(spread).key, balance(block).key), 'Balance CoG prefers the pack nearer mid-support');
  ok(compact(block).tieBreak === 'compact' && balance(block).tieBreak === 'balance', 'and reports which tie-break it used');
  // PROOF IT CAN FAIL: one tie-break for every goal gets one of them backwards.
  ok(lexLess(compact(block).key, compact(spread).key) !== lexLess(balance(block).key, balance(spread).key), 'known-bad (a single tie-break) was NOT shown to disagree with one goal');
}

// The representative mixed 40HQ load (synthetic; same shape as the real 12-piece manifest).
const G = { Q: 'Quandrel Petroleum', Z: 'Zafrin Oil', V: 'Vexley Chemical' };
const load = () => { nid = 0; return [
  piece('Compressor skid', 110, 60, 80, 3200, G.Q, { bearsLoad: false, canBeStacked: false }), piece('Compressor skid', 110, 60, 80, 3200, G.Q, { bearsLoad: false, canBeStacked: false }),
  piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }), piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }), piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }),
  piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }), piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }), piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }),
  piece('Pipe bundle', 140, 36, 30, 500, G.Q), piece('Pipe bundle', 140, 36, 30, 500, G.Q),
  piece('Drum', 24, 24, 36, 450, G.V, { canBeStacked: false }), piece('Drum', 24, 24, 36, 450, G.V, { canBeStacked: false }),
]; };
const OPTS = { clusterByGroup: true, preventCrush: true, strategy: 'default', stacking: { tipG: 0.5, minSupport: 0.9 } };

// 4. Restarts earn their cost, and are reproducible.
{
  const items = load();
  const named = packBestOf(items, T, { ...OPTS, restarts: 0 }), grasp = packBestOf(items, T, { ...OPTS, restarts: 200 });
  const configs = packEachConfig(items, T, OPTS).map((c) => c.result.leftovers.length);
  ok(configs.every((n) => n === configs[0]) && named.leftovers.length === 3, `all nine named orderings strand the same three pieces (${JSON.stringify(configs)})`);
  ok(grasp.score.leftoverIn3 < named.score.leftoverIn3, `200 restarts leave less behind than the named orderings (${Math.round(grasp.score.leftoverIn3 / 1728)} vs ${Math.round(named.score.leftoverIn3 / 1728)} ft³)`);
  ok(grasp.tried === 9 + 200 && grasp.winningConfig.id.startsWith('random-'), `it reports what it tried and which won (${grasp.tried}, ${grasp.winningConfig.id})`);
  // The DEFAULT search is sized to the load (a restart costs ~n²): this 12-piece load gets the full 200,
  // so what the dialog does by default is what was just measured.
  ok(restartsFor(12) === 200 && restartsFor(25) === 50 && restartsFor(60) === 50, `restarts sized to the load (12→${restartsFor(12)}, 25→${restartsFor(25)}, 60→${restartsFor(60)})`);
  const byDefault = packBestOf(load(), T, OPTS);
  ok(byDefault.leftovers.length < named.leftovers.length && byDefault.tried === 9 + restartsFor(12), `by default it places more than the named orderings (${12 - byDefault.leftovers.length} vs ${12 - named.leftovers.length} of 12)`);
  const again = packBestOf(load(), T, { ...OPTS, restarts: 200 });
  ok(JSON.stringify(again.placements) === JSON.stringify(grasp.placements), 'the same load packs identically twice — the restarts are seeded');
}

// 5. Validity is a gate. Let the packer accept half-supported pieces (supportRatio 0.5): it now builds
//    overhangs the hand rules refuse. Those candidates must be DISCARDED, and what comes back is valid.
{
  const items = load(); const opts = { ...OPTS, restarts: 40, supportRatio: 0.5 };
  const r = packBestOf(items, T, opts);
  const deck = r.placements.map((p) => ({ item: items.find((i) => i.id === p.itemId), placement: p }));
  ok(!packViolations(T, deck, new Set(r.placements.map((p) => p.itemId)), opts).length, 'what packBestOf returns is valid');
  // PROOF IT CAN FAIL: the gate really had something to refuse.
  ok(r.discarded > 0, `known-bad (half-supported candidates) was NOT shown to be discarded (${r.discarded})`);
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — all placed first, then least volume left, then the goal\'s own tie-break; invalid packs discarded; restarts seeded and worth it');
process.exit(fails ? 1 : 0);
