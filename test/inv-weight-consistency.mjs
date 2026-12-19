// Invariant — core/weights.js's grossWeight(rows) agrees with an INDEPENDENT traversal of the same
// truck's cargo (state.placements + state.items directly, not manifestForTruck's row construction).
// grossWeight trusts whatever row list it's handed; if manifestForTruck ever silently dropped a
// placement (a truckId filter bug, a tipped/orient mishap, a shipped-item leak) the number would still
// "add up" internally — it would just be wrong. This cross-checks the SUM against a second, unrelated
// path over the raw maps, so a row-construction bug shows up as a mismatch, not a clean-looking total.
// Several UI call sites (diagnostics.js, autopack-dialog.js, staging.js, place-mode.js) reimplement this
// same `rows.reduce((s,r)=>s+r.item.weight,0)` sum ad hoc instead of importing grossWeight — a real,
// pre-existing duplication (not fixed here; nothing in this brief fixes a defect) that this invariant
// does not reach, since it only checks the one canonical function against ground truth.
import { state, addTruck, addGroup, addItem, place, placeMany, loadPalletIntoTrailer, manifestForTruck } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { grossWeight } from '../js/core/weights.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const g = createGroup({ label: 'Torrick', color: '#c0392b' }); addGroup(g);

// A pallet unit (2 cartons, distinct weights) + two loose cartons — a mix of bound and unbound rows,
// same as any real trailer, so the independent traversal has to handle both.
const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont);
const palletCartons = [
  createItem({ description: 'A', l: 20, w: 16, h: 14, weight: 111.5, kind: 'carton', groupId: g.id }),
  createItem({ description: 'B', l: 20, w: 16, h: 14, weight: 87.25, kind: 'carton', groupId: g.id }),
];
palletCartons.forEach((it, i) => { addItem(it); place(createPlacement({ itemId: it.id, truckId: cont.id, x: (i % 2) * 20, y: 0, z: 0, rot: 0 })); });
const loaded = loadPalletIntoTrailer(cont.id, trailer.id);
ok(loaded.ok, 'pallet loads');

const looseA = createItem({ description: 'Loose A', l: 24, w: 20, h: 16, weight: 42, kind: 'carton', groupId: g.id });
const looseB = createItem({ description: 'Loose B', l: 24, w: 20, h: 16, weight: 13.75, kind: 'carton', groupId: g.id });
addItem(looseA); addItem(looseB);
placeMany([
  createPlacement({ itemId: looseA.id, truckId: trailer.id, x: 300, y: 0, z: 0, rot: 0 }),
  createPlacement({ itemId: looseB.id, truckId: trailer.id, x: 300, y: 40, z: 0, rot: 0 }),
]);

// Independent traversal: raw placements → raw items, no manifestForTruck involved at all.
function independentGross(truckId) {
  let total = 0;
  for (const p of state.placements.values()) {
    if (p.truckId !== truckId) continue;
    const item = state.items.get(p.itemId);
    if (item) total += item.weight;
  }
  return total;
}

const rows = manifestForTruck(trailer.id);
const core = grossWeight(rows);
const indep = independentGross(trailer.id);

ok(rows.length === 5, `manifest carries all 5 pieces (slab + 2 pallet cartons + 2 loose) — got ${rows.length}`);
ok(Math.abs(core - indep) < 1e-9, `grossWeight(rows) matches an independent traversal (core=${core}, independent=${indep})`);
ok(Math.abs(core - (111.5 + 87.25 + (loaded.ok ? state.items.get(loaded.slabId).weight : 0) + 42 + 13.75)) < 1e-9,
   'total matches hand-summed expected weight');

// --- proof it can FAIL: a manifest row set missing a piece must NOT still "add up" ---
{
  const dropped = rows.filter((r) => r.item.id !== looseB.id); // simulate a row-construction bug
  const coreDropped = grossWeight(dropped);
  ok(Math.abs(coreDropped - indep) > 1e-9, `a row dropped from the manifest is caught as a mismatch (got ${coreDropped}, expected ${indep})`);
}
// --- and a duplicated row must equally be caught ---
{
  const duped = [...rows, rows[0]];
  const coreDuped = grossWeight(duped);
  ok(Math.abs(coreDuped - indep) > 1e-9, `a duplicated manifest row is caught as a mismatch (got ${coreDuped}, expected ${indep})`);
}

console.log(`\ninv-weight-consistency: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
