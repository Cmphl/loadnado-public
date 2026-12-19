// Acceptance #3/#4/#5 — DATA-based, no browser. Exercises the retired-minted-group path:
//   #3 unit binding intact through load / unload / carton remove
//   #4 pallet-unit colour stable when ANOTHER pallet is deleted (hash of slab id, not ordinal)
//   #5 bucketing PARTITION unchanged vs 0.7.74 — a loaded pallet's cartons still share ONE bucket,
//      distinct from other pallets and from loose/shipment cartons (the label/colour source moved
//      from a minted group to the derived unit, but which-cartons-together must not change).
import { state, addTruck, addGroup, addItem, place, loadPalletIntoTrailer,
         unloadPalletFromTrailer, removeItem, manifestForTruck } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { displayIdentity, palletUnitDisplay } from '../js/core/pallet-identity.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  ✗ ' + m); } };

// ---- scenario ----------------------------------------------------------------
const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const gA = createGroup({ label: 'Torrick', color: '#c0392b' }); addGroup(gA);
const gB = createGroup({ label: 'Bravo', color: '#2980b9' }); addGroup(gB);

// Two pallet containers, each holding 3 Torrick cartons.
function buildPallet(label, groupId, n) {
  const cont = palletContainerFromType('wood4840', label); addTruck(cont);
  const ids = [];
  for (let i = 0; i < n; i++) {
    const it = createItem({ description: 'Carton', l: 14, w: 12, h: 10, weight: 20, kind: 'carton', groupId });
    addItem(it);
    place(createPlacement({ itemId: it.id, truckId: cont.id, x: (i % 2) * 14, y: 0, z: 0, rot: 0 }));
    ids.push(it.id);
  }
  return { cont, ids };
}
const P1 = buildPallet('Pallet 1', gA.id, 3);
const P2 = buildPallet('Pallet 2', gA.id, 3);

// Two loose Bravo cartons dropped straight onto the trailer (shipment-only bucket).
const looseIds = [];
for (let i = 0; i < 2; i++) {
  const it = createItem({ description: 'Loose', l: 20, w: 16, h: 14, weight: 30, kind: 'carton', groupId: gB.id });
  addItem(it);
  place(createPlacement({ itemId: it.id, truckId: trailer.id, x: 300 + i * 24, y: 0, z: 0, rot: 0 }));
  looseIds.push(it.id);
}

// Load both pallets onto the trailer.
const r1 = loadPalletIntoTrailer(P1.cont.id, trailer.id);
const r2 = loadPalletIntoTrailer(P2.cont.id, trailer.id);
ok(r1.ok && r2.ok, 'both pallets loaded');
const slab1 = r1.slabId, slab2 = r2.slabId;

// ---- #3 unit binding intact ---------------------------------------------------
{
  const bound1 = P1.ids.every((id) => state.placements.get(id)?.unitId === slab1);
  const bound2 = P2.ids.every((id) => state.placements.get(id)?.unitId === slab2);
  ok(bound1 && bound2, '#3 every carton bound to its slab unit after load');
  ok(state.placements.get(slab1)?.unitId === slab1, '#3 slab1 self-bound');
  // groupId never overwritten (L2) — cartons keep Torrick.
  ok(P1.ids.every((id) => state.items.get(id).groupId === gA.id), '#3 carton groupId preserved (not minted)');
  // no minted "Wood Pallet N" group
  ok(![...state.groups.values()].some((g) => /pallet/i.test(g.label)), '#3 no minted pallet group');
}

// ---- #5 bucketing PARTITION (per document, via the shared derivation) ----------
// Every loading-document surface buckets by displayIdentity(...).key. Compute the partition and
// assert it matches the 0.7.74 partition: {P1 cartons+slab}, {P2 cartons+slab}, {looseA}, {looseB}.
function partition(truckId) {
  const rows = manifestForTruck(truckId);
  const m = new Map();
  for (const r of rows) {
    const k = displayIdentity(r.item, r.placement, r.group).key;
    (m.get(k) || m.set(k, new Set()).get(k)).add(r.item.id);
  }
  return m;
}
{
  const part = partition(trailer.id);
  const keyOf = (id) => [...part.entries()].find(([, s]) => s.has(id))?.[0];
  const kP1 = keyOf(P1.ids[0]), kP2 = keyOf(P2.ids[0]);
  ok(P1.ids.every((id) => keyOf(id) === kP1), '#5 all P1 cartons share ONE bucket');
  ok(P2.ids.every((id) => keyOf(id) === kP2), '#5 all P2 cartons share ONE bucket');
  ok(kP1 !== kP2, '#5 the two pallets are distinct buckets');
  ok(keyOf(slab1) === kP1 && keyOf(slab2) === kP2, '#5 each slab buckets WITH its cartons');
  ok(kP1.startsWith('unit:') && kP2.startsWith('unit:'), '#5 pallet buckets keyed by unit');
  const kL0 = keyOf(looseIds[0]), kL1 = keyOf(looseIds[1]);
  ok(kL0 === kL1 && kL0 === 'grp:' + gB.id, '#5 loose Bravo cartons bucket by shipment group, together');
  ok(kL0 !== kP1 && kL0 !== kP2, '#5 loose cartons distinct from pallet units');
}

// ---- #4 colour stability across pallet deletion -------------------------------
{
  const c1before = palletUnitDisplay(state.placements.get(slab1)).color;
  const c2before = palletUnitDisplay(state.placements.get(slab2)).color;
  ok(displayIdentity(state.items.get(P1.ids[0]), state.placements.get(P1.ids[0]), gA).color === c1before,
     '#4 carton paints as its unit colour');
  // Delete pallet 2 entirely (slab + its cartons). Pallet 1's colour must not shift.
  removeItem(slab2); // removing a slab cascades its unit members
  const c1after = palletUnitDisplay(state.placements.get(slab1)).color;
  ok(c1before === c1after, '#4 P1 colour unchanged after P2 deleted (hash of id, not ordinal)');
  const stillThere = P1.ids.every((id) => state.items.has(id));
  ok(stillThere, '#4 P1 cartons untouched by P2 deletion');
}

// ---- #3b round-trip: unload restores container, cartons keep group + rebind ----
{
  const before = P1.ids.map((id) => state.items.get(id).groupId);
  const ur = unloadPalletFromTrailer(slab1);
  ok(ur.ok, '#3b unload ok');
  const after = P1.ids.map((id) => state.items.get(id).groupId);
  ok(JSON.stringify(before) === JSON.stringify(after), '#3b carton groupId byte-identical after unload');
  const rebound = P1.ids.every((id) => state.placements.get(id)?.truckId === ur.containerId);
  ok(rebound, '#3b cartons back on rebuilt container');
}

console.log(`\naccept-item4: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
