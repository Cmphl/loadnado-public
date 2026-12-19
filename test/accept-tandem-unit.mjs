// Acceptance — a load spanning TWO pallet decks binds both decks into one unit ("tandem pallets").
//
// Freight laid across two pallets physically cannot be moved one pallet at a time, so the two decks
// plus the spanning piece are one unit. The previous membership rule couldn't express that: it bound
// "anything at or above the BASE's top face whose footprint overlaps the BASE's footprint", which
// captured the spanning crate but never the second deck (the deck is beside the base, not above it),
// leaving the second pallet loose — free to be dragged out from under shared freight.
//
// Membership is now the transitive closure of vertical contact in both directions (rests-on AND
// is-rested-on-by), so binding either deck reaches the crate and, through it, the other deck.
import { state, addTruck, addItem, placeMany, bindUnit, unitEnvelope } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const DECK_H = 5.5;

const mk = (desc, l, w, h, kind = 'pallet') => { const it = createItem({ description: desc, l, w, h, weight: 100, kind, bearsLoad: true }); addItem(it); return it; };

// Two decks side by side, and one long crate laid across BOTH of them.
const deckA = mk('Deck A', 48, 40, DECK_H);
const deckB = mk('Deck B', 48, 40, DECK_H);
const crate = mk('Spanning crate', 96, 40, 20, 'other');
// A third, unrelated deck far down the trailer — the negative control.
const deckFar = mk('Deck far', 48, 40, DECK_H);

placeMany([
  createPlacement({ itemId: deckA.id, truckId: trailer.id, x: 0, y: 0, z: 0, rot: 0 }),
  createPlacement({ itemId: deckB.id, truckId: trailer.id, x: 48, y: 0, z: 0, rot: 0 }),
  createPlacement({ itemId: crate.id, truckId: trailer.id, x: 0, y: 0, z: DECK_H, rot: 0 }),
  createPlacement({ itemId: deckFar.id, truckId: trailer.id, x: 300, y: 0, z: 0, rot: 0 }),
]);

// Sanity: the crate really is resting across both decks before we bind anything.
ok(state.placements.get(crate.id).z === DECK_H, `crate rests on the decks (z=${state.placements.get(crate.id).z})`);

bindUnit(deckA.id);

const unitOf = (id) => state.placements.get(id).unitId;
ok(unitOf(deckA.id) === deckA.id, 'deck A is self-bound as the unit base');
ok(unitOf(crate.id) === deckA.id, 'the spanning crate joined the unit (rests on deck A)');
ok(unitOf(deckB.id) === deckA.id, 'deck B joined the unit THROUGH the crate — this is the tandem case');
ok(unitOf(deckFar.id) === null, 'an unrelated deck elsewhere on the trailer was NOT swept in');

// The unit's envelope must span both decks — 96" of trailer length, not one deck's 48".
{
  const env = unitEnvelope(deckA.id);
  ok(!!env && Math.abs(env.w - 96) < 1e-6, `tandem unit envelope spans BOTH decks (got ${env && env.w}", expected 96")`);
  ok(Math.abs(env.d - 40) < 1e-6, `tandem unit envelope keeps the single-deck width (got ${env && env.d}")`);
}

// --- the other rule change: a second-layer piece offset clear of the base's outline still binds ---
// carton1 sits on deckFar and overhangs it; carton2 rests on carton1 in a position that does NOT
// overlap deckFar at all. Under the old "must overlap the BASE footprint" rule carton2 was missed,
// even though it is squarely carried by the unit's own freight.
{
  const carton1 = mk('Layer 1', 48, 40, 20, 'carton');
  const carton2 = mk('Layer 2', 40, 40, 20, 'carton');
  placeMany([
    createPlacement({ itemId: carton1.id, truckId: trailer.id, x: 330, y: 0, z: DECK_H, rot: 0 }),   // 330..378, deckFar is 300..348
    createPlacement({ itemId: carton2.id, truckId: trailer.id, x: 350, y: 0, z: DECK_H + 20, rot: 0 }), // 350..390 — clear of deckFar
  ]);
  bindUnit(deckFar.id);
  ok(unitOf(carton1.id) === deckFar.id, 'first layer binds to its deck');
  ok(unitOf(carton2.id) === deckFar.id, 'second layer binds through the first, despite clearing the deck outline');
  const c2 = state.placements.get(carton2.id);
  ok(c2.x >= 348, `the second-layer fixture really does clear the deck outline (x=${c2.x} vs deck end 348)`);
}

console.log(`\naccept-tandem-unit: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
