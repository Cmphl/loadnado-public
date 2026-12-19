// Acceptance — pallet colour/identity survives a load → unload → reload round-trip.
// Regression found via a 0.7.75-test build: loadPalletIntoTrailer minted a fresh slab itemId on
// EVERY load, and palletUnitColor hashed that itemId — so the same physical pallet's colour drifted
// each time it was taken off a trailer and put back on, even though its cargo never left its group.
// Fixed by giving each pallet a persistent originId (assigned once, at first build) that both the
// load and unload paths carry forward; colour now hashes originId, not the transient slab id.
import { state, addTruck, addGroup, addItem, place, loadPalletIntoTrailer,
         unloadPalletFromTrailer } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { palletUnitDisplay } from '../js/core/pallet-identity.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const g = createGroup({ label: 'Argin', color: '#b82e2e' }); addGroup(g);

const cont = palletContainerFromType('wood4840', 'Wood 48×40 (GMA) 1'); addTruck(cont);
const carton = createItem({ description: 'Parts', l: 35, w: 35, h: 35, weight: 250, kind: 'carton', groupId: g.id });
addItem(carton);
place(createPlacement({ itemId: carton.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));

// Round 1: load onto the trailer, capture the derived colour + label.
let r = loadPalletIntoTrailer(cont.id, trailer.id);
ok(r.ok, 'round 1 load succeeds');
let d1 = palletUnitDisplay(state.placements.get(r.slabId));
ok(!!d1, 'round 1 has a display identity');

// Round 2: take it off, put it right back on. Same physical pallet — must read identically.
const u1 = unloadPalletFromTrailer(r.slabId);
ok(u1.ok, 'unload succeeds');
ok(carton.groupId === g.id, 'carton group untouched by unload');
r = loadPalletIntoTrailer(u1.containerId, trailer.id);
ok(r.ok, 'round 2 load succeeds');
let d2 = palletUnitDisplay(state.placements.get(r.slabId));
ok(d2.color === d1.color, `colour stable across round-trip (was ${d1.color}, now ${d2.color})`);
ok(d2.label === d1.label, `label stable across round-trip (was "${d1.label}", now "${d2.label}")`);

// Round 3: do it again — a third distinct slab id, same colour again.
const u2 = unloadPalletFromTrailer(r.slabId);
r = loadPalletIntoTrailer(u2.containerId, trailer.id);
let d3 = palletUnitDisplay(state.placements.get(r.slabId));
ok(d3.color === d1.color, `colour stable after a second round-trip (was ${d1.color}, now ${d3.color})`);
ok(carton.groupId === g.id, 'carton group still untouched after two round-trips');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
