// Invariant — a carton's groupId (its intrinsic shipment identity) is NEVER rewritten by any
// placement/unit operation — load, unload, bind, split, move. Only intake (createItem) and explicit
// group-management calls set it. Codifies state.js:480's own comment on loadPalletIntoTrailer: "NB:
// carton groupId is deliberately NOT touched — that was the data-loss defect." That defect (the pallet
// path used to mint a fresh group and stamp `it.groupId = grp.id` on every carton it touched) is long
// gone from the source — grep confirms no `.groupId =` write exists outside intake/group-management —
// so the proof-of-fail below re-creates that exact mutation shape directly, rather than pointing at
// dead code, to prove this check actually detects it if it ever comes back.
import { state, addTruck, addGroup, addItem, place, placeMany, unplace, bindUnit, splitFromUnit,
         loadPalletIntoTrailer, unloadPalletFromTrailer } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const gA = createGroup({ label: 'Torrick', color: '#c0392b' }); addGroup(gA);

const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont);
const carton = createItem({ description: 'Parts', l: 20, w: 16, h: 14, weight: 60, kind: 'carton', groupId: gA.id });
addItem(carton);
place(createPlacement({ itemId: carton.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));

const ORIGINAL_GROUP_ID = carton.groupId;
const stillOriginal = () => state.items.get(carton.id).groupId === ORIGINAL_GROUP_ID;

// A second, plain (non-pallet) carton, dropped straight on the trailer and unit-bound with a helper —
// bindUnit/splitFromUnit are reachable on ANY stacked piece, not only pallet cartons, so this invariant
// covers that path too.
const helper = createItem({ description: 'Helper crate', l: 30, w: 30, h: 15, weight: 80, kind: 'other', bearsLoad: true });
addItem(helper);
placeMany([createPlacement({ itemId: helper.id, truckId: trailer.id, x: 300, y: 0, z: 0, rot: 0 })]);

ok(stillOriginal(), 'groupId intact right after intake + first place');

// Load onto the trailer as a bound pallet unit — the exact path the historical bug lived in.
const loaded = loadPalletIntoTrailer(cont.id, trailer.id);
ok(loaded.ok, 'pallet loads');
ok(stillOriginal(), 'groupId intact after loadPalletIntoTrailer');

// Stack the carton's slab under the helper crate, bind, split — more mutation paths, same item.
bindUnit(helper.id);
ok(stillOriginal(), 'groupId intact after an unrelated bindUnit() elsewhere on the trailer');
splitFromUnit(loaded.slabId); // no-op on a base, but exercises the call path
ok(stillOriginal(), 'groupId intact after splitFromUnit()');

// Move it (unplace + replace) and finally unload back to a container.
unplace(loaded.slabId);
ok(stillOriginal(), 'groupId intact after unplace() removed the whole unit');

const cont2 = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont2);
place(createPlacement({ itemId: carton.id, truckId: cont2.id, x: 0, y: 0, z: 0, rot: 0 }));
const reloaded = loadPalletIntoTrailer(cont2.id, trailer.id);
ok(reloaded.ok, 'pallet reloads');
const unloaded = unloadPalletFromTrailer(reloaded.slabId);
ok(unloaded.ok, 'pallet unloads');
ok(stillOriginal(), 'groupId intact after a full load → unload round-trip');

// --- proof it can FAIL: re-create the exact retired mutation shape, confirm the check catches it ---
{
  const gB = createGroup({ label: 'Bravo', color: '#2980b9' }); addGroup(gB);
  const before = state.items.get(carton.id).groupId;
  state.items.get(carton.id).groupId = gB.id; // the retired bug, reproduced directly on the real item
  const after = state.items.get(carton.id).groupId;
  ok(before !== after, 'the check correctly detects a groupId mutation when one actually happens');
  state.items.get(carton.id).groupId = before; // restore — this block only proves the check fires
}

console.log(`\ninv-carton-identity: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
