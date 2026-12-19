// Invariant — a placement's unitId always resolves to a real, self-bound base on the SAME truck
// (exactly what state.js's bindUnit() guarantees when it writes unitId), and pallet-unit DISPLAY
// identity (core/pallet-identity.js's palletSlabOf) never misreads a plain non-pallet "group stack as
// unit" binding as a pallet.
//
// CORRECTION vs. the brief's literal wording: the brief describes checking "that item is kind:'pallet'"
// as part of unit resolution generally. That's true for palletSlabOf specifically — it deliberately
// narrows to kind:'pallet' by design (its own header comment: "a plain group-as-unit binding is not a
// pallet"). But it is NOT true of unitId resolution in general: grep shows bindUnit(baseId) — state.js:378
// — is reachable from canvas2d.js's "Group stack as unit" context-menu action (canvas2d.js:1225,1229) on
// ANY stacked piece, pallet or not. A kind:'pallet' check on every unitId would false-fail a legitimate
// non-pallet bound stack. So this file checks TWO separate things at their real scope: (1) generic unitId
// resolution (self-bound base, same truck — bindUnit's actual guarantee, kind-agnostic), proven against
// both a real pallet unit AND a real non-pallet bound stack; (2) palletSlabOf's kind:'pallet' narrowing,
// proven to return null for the non-pallet stack and non-null only for the real pallet.
import { state, addTruck, addItem, place, placeMany, bindUnit, loadPalletIntoTrailer } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { palletSlabOf } from '../js/core/pallet-identity.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);

// Generic resolution check — exactly what bindUnit() promises for every member it touches, base
// included (the base is self-bound: its own placement's unitId === its own itemId).
function resolvesToSelfBoundBase(pp) {
  if (!pp || !pp.unitId) return false;
  const base = state.placements.get(pp.unitId);
  return !!base && base.truckId === pp.truckId && base.unitId === pp.unitId;
}

// --- Case A: a REAL pallet unit (the loadPalletIntoTrailer path) — kind:'pallet' slab ---
const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont);
const carton = createItem({ description: 'Parts', l: 35, w: 35, h: 35, weight: 250, kind: 'carton' });
addItem(carton);
place(createPlacement({ itemId: carton.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));
const loaded = loadPalletIntoTrailer(cont.id, trailer.id);
ok(loaded.ok, 'pallet loads onto the trailer as a bound unit');
const slabPP = state.placements.get(loaded.slabId);
const memberPP = [...state.placements.values()].find((pp) => pp.itemId === carton.id);

ok(resolvesToSelfBoundBase(slabPP), 'pallet base placement resolves to itself (self-bound)');
ok(resolvesToSelfBoundBase(memberPP), 'pallet member placement resolves to its self-bound base');
ok(palletSlabOf(slabPP)?.kind === 'pallet', "palletSlabOf resolves the pallet base's own placement");
ok(palletSlabOf(memberPP)?.kind === 'pallet', "palletSlabOf resolves the pallet member's placement to the same slab kind");

// --- Case B: a plain NON-pallet stack, bound via bindUnit() the same way the canvas
// "Group stack as unit" action does (canvas2d.js:1229) — no pallet involved at all. ---
const baseCrate = createItem({ description: 'Base crate', l: 40, w: 40, h: 20, weight: 300, kind: 'other', bearsLoad: true });
const topCrate = createItem({ description: 'Top crate', l: 30, w: 30, h: 15, weight: 100, kind: 'other' });
addItem(baseCrate); addItem(topCrate);
placeMany([
  createPlacement({ itemId: baseCrate.id, truckId: trailer.id, x: 200, y: 0, z: 0, rot: 0 }),
  createPlacement({ itemId: topCrate.id, truckId: trailer.id, x: 200, y: 0, z: 20, rot: 0 }),
]);
bindUnit(baseCrate.id);
const basePP = state.placements.get(baseCrate.id);
const topPP = state.placements.get(topCrate.id);

ok(basePP.unitId === baseCrate.id, 'non-pallet bindUnit still self-binds the base (kind-agnostic)');
ok(resolvesToSelfBoundBase(basePP), 'non-pallet base placement resolves to itself');
ok(resolvesToSelfBoundBase(topPP), 'non-pallet member placement resolves to its self-bound base');
ok(palletSlabOf(basePP) === null, 'palletSlabOf correctly refuses to call a plain bound stack a pallet (base)');
ok(palletSlabOf(topPP) === null, 'palletSlabOf correctly refuses to call a plain bound stack a pallet (member)');

// --- proof it can FAIL: two ways a unitId can be broken, both must be caught ---
{
  const orphan = createPlacement({ itemId: 'ghost', truckId: trailer.id, x: 0, y: 0, z: 0, rot: 0, unitId: 'does_not_exist' });
  ok(!resolvesToSelfBoundBase(orphan), 'unitId pointing at a nonexistent placement is correctly rejected');

  // A base that never got itself bound (simulates a bindUnit that forgot the base — the exact bug
  // shape this invariant exists to catch) — points at a real placement whose unitId isn't itself.
  const notSelfBound = createPlacement({ itemId: 'ghost2', truckId: trailer.id, x: 0, y: 0, z: 0, rot: 0, unitId: topCrate.id });
  ok(!resolvesToSelfBoundBase(notSelfBound), 'unitId pointing at a non-self-bound base is correctly rejected');
}

console.log(`\ninv-unit-resolution: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
