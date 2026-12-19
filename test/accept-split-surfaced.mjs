// accept-split-surfaced.mjs — when keeping groups together is what strands freight, the operator is TOLD.
//
// The decision (Misty Fog, 0.7.882): keep-groups-together is surfaced, never relaxed silently. Splitting
// a consignment costs the packer nothing and the operator possibly a lot — customs clearance,
// delivery appointments, paperwork can all want a shipment intact, and only the operator knows which.
// So core/pack/multi.js splitWouldPlace re-packs with groups free to split (across trailers AND mixed
// inside one), and the dialog states the difference — "11 of 12 placed. The twelfth fits if groups
// may be split." — with a button. It never flips the setting itself.
//
// The case that prompted it is the representative mixed 40HQ load (inv-pack-score.mjs): after the
// GRASP restarts, 11 of 12 placed, and the twelfth was left by the keep-together placement rule, not
// by the search.

import { proposeMultiPacking, splitWouldPlace, describeSplitGain } from '../js/core/pack/multi.js';
import { truckFromEquipment } from '../js/core/equipment.js';
import { createItem } from '../js/core/model.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
let nid = 0;
const piece = (desc, l, w, h, weight, groupId, extra = {}) => { const it = createItem({ description: desc, l, w, h, weight, groupId, kind: extra.kind || 'other', ...extra }); it.id = 'p' + String(++nid).padStart(3, '0'); return it; };
const G = { Q: 'Quandrel Petroleum', Z: 'Zafrin Oil', V: 'Vexley Chemical' };
const load = () => { nid = 0; return [
  piece('Compressor skid', 110, 60, 80, 3200, G.Q, { bearsLoad: false, canBeStacked: false }), piece('Compressor skid', 110, 60, 80, 3200, G.Q, { bearsLoad: false, canBeStacked: false }),
  piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }), piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }), piece('Valve pallet', 48, 40, 58, 1100, G.Z, { maxStackLayers: 2, kind: 'pallet' }),
  piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }), piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }), piece('Pump crate', 72, 44, 40, 650, G.V, { maxWeightOnTop: 800 }),
  piece('Pipe bundle', 140, 36, 30, 500, G.Q), piece('Pipe bundle', 140, 36, 30, 500, G.Q),
  piece('Drum', 24, 24, 36, 450, G.V, { canBeStacked: false }), piece('Drum', 24, 24, 36, 450, G.V, { canBeStacked: false }),
]; };
const T = truckFromEquipment('hq40');
const PACK = { preventCrush: true, strategy: 'default', stacking: { tipG: 0.5, minSupport: 0.9 } };
const whole = { fillStrategy: 'loadfirst', cohesion: 'whole', pack: { ...PACK, clusterByGroup: true } };

console.log('split surfaced');

// 1. The reported case: keep-together strands the twelfth, and the dialog's sentence says exactly that.
{
  const items = load(), cs = [{ truck: T, existing: [] }];
  const cur = proposeMultiPacking(items, cs, whole);
  const gain = splitWouldPlace(items, cs, whole, cur);
  ok(cur.placements.length === 11, `with groups kept together, 11 of 12 placed (got ${cur.placements.length})`);
  ok(gain && gain.allPlaced && gain.gained.length === 1, `with groups free to split, all 12 (gained ${gain?.gained.length})`);
  const msg = gain && describeSplitGain(cur.placements.length, gain);
  ok(msg === '11 of 12 placed. The twelfth fits if groups may be split.', `the sentence: "${msg}"`);
  // PROOF NOTHING IS OVERRIDDEN SILENTLY: asking the question does not change the operator's pack.
  const again = proposeMultiPacking(items, cs, whole);
  ok(again.placements.length === 11 && JSON.stringify(again.placements) === JSON.stringify(cur.placements), 'the operator\'s own pack is unchanged — the alternative is reported, not applied');
}

// 2. No offer when there is nothing to offer.
{
  const cs = [{ truck: T, existing: [] }];
  const split = { ...whole, cohesion: 'split', pack: { ...whole.pack, clusterByGroup: false } };
  ok(splitWouldPlace(load(), cs, split) === null, 'groups already free to split → no offer');
  nid = 0; const light = [piece('Crate', 48, 40, 40, 300, G.Q), piece('Crate', 48, 40, 40, 300, G.Z)];
  ok(splitWouldPlace(light, cs, whole) === null, 'everything placed → no offer');
  // A load nothing can rescue: one machine too long for the container, in its own group.
  nid = 0; const hopeless = [piece('Boiler', 500, 90, 100, 9000, G.Q), piece('Crate', 48, 40, 40, 300, G.Z)];
  ok(splitWouldPlace(hopeless, cs, whole) === null, 'splitting would not help → no offer (the packer\'s own order decides "help")');
}

// 3. The other wordings.
ok(describeSplitGain(9, { total: 12, allPlaced: true, placedAlt: 12 }) === '9 of 12 placed. All 12 fit if groups may be split.', 'several left → "All 12 fit"');
ok(describeSplitGain(9, { total: 14, allPlaced: false, placedAlt: 11 }) === '9 of 14 placed. 2 more fit if groups may be split.', 'partial gain → "2 more fit"');
ok(describeSplitGain(20, { total: 21, allPlaced: true, placedAlt: 21 }) === '20 of 21 placed. The 21st fits if groups may be split.', 'past twenty, numeric ordinals');

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — keep-together\'s cost is stated, and the switch is the operator\'s');
process.exit(fails ? 1 : 0);
