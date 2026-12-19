// Acceptance — pallet numbering stays sequential across the whole shipment, even once earlier
// pallets are loaded onto a trailer (and so drop out of state.trucks). Regression reported via a
// 0.7.75-test build: build pallet 1, load it, build another pallet — it was ALSO numbered 1,
// because nextNumberedLabel only scanned currently-live trucks, and loadPalletIntoTrailer removes
// the pallet from state.trucks the moment it's loaded. Fixed by also scanning loaded pallet slabs
// (their number survives as slab.unitLabel) when computing the next number.
import { state, addTruck, addGroup, addItem, place, loadPalletIntoTrailer, nextNumberedLabel } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const g = createGroup({ label: 'Klampo', color: '#b82e2e' }); addGroup(g);

function buildAndAddPallet() {
  const cont = palletContainerFromType('wood4840');
  cont.label = nextNumberedLabel(cont.label);
  addTruck(cont);
  const carton = createItem({ description: 'General cargo', l: 35, w: 35, h: 35, weight: 250, kind: 'carton', groupId: g.id });
  addItem(carton);
  place(createPlacement({ itemId: carton.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));
  return cont;
}

// Pallet 1: build, then load onto the trailer (removes it from state.trucks).
const p1 = buildAndAddPallet();
ok(p1.label === 'Wood 48×40 (GMA) 1', `pallet 1 numbered correctly (got "${p1.label}")`);
const r1 = loadPalletIntoTrailer(p1.id, trailer.id);
ok(r1.ok, 'pallet 1 loads onto the trailer');

// Pallet 2: built AFTER pallet 1 was loaded (so pallet 1 no longer exists in state.trucks).
const p2 = buildAndAddPallet();
ok(p2.label === 'Wood 48×40 (GMA) 2', `pallet 2 numbered sequentially, not reissued "1" (got "${p2.label}")`);
const r2 = loadPalletIntoTrailer(p2.id, trailer.id);
ok(r2.ok, 'pallet 2 loads onto the trailer');

// Pallet 3: same again — must keep climbing, not reset.
const p3 = buildAndAddPallet();
ok(p3.label === 'Wood 48×40 (GMA) 3', `pallet 3 numbered sequentially (got "${p3.label}")`);

// A DIFFERENT base (a trailer) numbers independently of the pallet sequence — the pallet count
// climbing to 3 must not bleed into an unrelated base's numbering.
const t2 = createTruck({ label: '53\' dry van', l: 636, w: 102, h: 110 });
t2.label = nextNumberedLabel(t2.label);
ok(t2.label === "53' dry van 1", `trailer numbering independent of pallet base (got "${t2.label}")`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
