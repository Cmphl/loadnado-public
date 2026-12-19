// Acceptance — an overhanging pallet's freight is not silently jigsawed over by the next pallet.
//
// The defect this pins: a loaded pallet's collision footprint was the NOMINAL catalog deck (48×40)
// regardless of how far its cartons actually stuck out, and the obstacle set for placing a pallet was
// floor-level (z≈0) cargo ONLY. Overhanging cartons ride at deck height (z≈5.5), so they were
// invisible twice over — a second pallet packed edge-to-edge against the first pallet's NOMINAL deck
// edge would be placed straight through the airspace the first pallet's freight occupies. On paper
// the plan said twelve pallets fit; on the dock eleven did.
//
// Overhang itself is normal and expected — the fix is not to forbid it, it's to MEASURE it
// (core/envelope.js) and have placement respect the true extent.
import { state, addTruck, addItem, place, loadPalletIntoTrailer, unitEnvelope } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { footprintsOverlap } from '../js/core/geometry.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);

/** A 48×40 pallet carrying one 54×46 carton centred on it — 3" of overhang on every side. */
function buildOverhangingPallet(label) {
  const cont = palletContainerFromType('wood4840', label); addTruck(cont);
  const carton = createItem({ description: 'Wide carton', l: 54, w: 46, h: 20, weight: 300, kind: 'carton' });
  addItem(carton);
  place(createPlacement({ itemId: carton.id, truckId: cont.id, x: -3, y: -3, z: 0, rot: 0 }));
  return cont;
}

const A = buildOverhangingPallet('Wood 48x40 (GMA) 1');
const rA = loadPalletIntoTrailer(A.id, trailer.id);
ok(rA.ok, `pallet A loads (${rA.reason || 'ok'})`);

const B = buildOverhangingPallet('Wood 48x40 (GMA) 2');
const rB = loadPalletIntoTrailer(B.id, trailer.id);
ok(rB.ok, `pallet B loads (${rB.reason || 'ok'})`);

const envA = unitEnvelope(rA.slabId), envB = unitEnvelope(rB.slabId);
ok(!!envA && !!envB, 'both units report a true envelope');

// THE POINT: the two units' REAL extents must not overlap. This is the assertion that fails under
// the old nominal-footprint model — the decks wouldn't overlap, but the freight would.
ok(!footprintsOverlap(envA, envB),
   `pallet A and B do not overlap at their TRUE extents (A=${JSON.stringify(envA)}, B=${JSON.stringify(envB)})`);

// And prove the deck-to-deck gap is genuinely wider than nominal — i.e. placement actually made room
// for the overhang rather than butting the catalog rectangles together.
const slabA = state.placements.get(rA.slabId), slabB = state.placements.get(rB.slabId);
const nominalGap = Math.abs(slabB.x - slabA.x) - 48; // 48 = the nominal deck length
ok(nominalGap > 1e-6,
   `deck spacing exceeds the nominal 48" deck, leaving room for the overhang (gap=${nominalGap.toFixed(1)}")`);

// The three symptoms the pre-fix code actually produced, verified by reverting state.js to the
// commit before the envelope work and re-running this exact scenario. All three are asserted
// separately because they fail independently and each is user-visible in a different way:
//
//   1. cartonA landed at (-3,-3) — NEGATIVE coordinates, i.e. freight hanging off the trailer's
//      nose and side wall, because only the nominal deck was bounds-checked.
//   2. cartonB settled to z=25.5 instead of its own deck top (5.5) — it collided with cartonA and
//      gravity pushed it ON TOP of the neighbouring pallet's freight, leaving pallet B's own deck
//      empty underneath and its cargo floating 20" up on someone else's load.
//   3. cartonA was re-bound into slabB's unit — pallet A's freight legally became part of pallet B,
//      so unloading B would have taken A's carton with it. That one is data corruption, not layout.
{
  const cartonOf = (baseId) => [...state.placements.values()].find((p) => p.unitId === baseId && p.itemId !== baseId);
  const ca = cartonOf(rA.slabId), cb = cartonOf(rB.slabId);
  ok(!!ca && !!cb, 'each unit still owns exactly its own carton');

  const rects = [ca, cb].map((pp) => { const it = state.items.get(pp.itemId); return { x: pp.x, y: pp.y, w: it.l, d: it.w }; });
  ok(!footprintsOverlap(rects[0], rects[1]),
     `(1) the overhanging cartons clear each other (${JSON.stringify(rects[0])} vs ${JSON.stringify(rects[1])})`);

  const deckTop = 5.5; // wood4840 deck thickness
  ok(Math.abs(ca.z - deckTop) < 1e-6 && Math.abs(cb.z - deckTop) < 1e-6,
     `(2) each carton rests on ITS OWN deck, not on the neighbour's freight (zA=${ca.z}, zB=${cb.z}, expected ${deckTop})`);

  ok(ca.unitId === rA.slabId && cb.unitId === rB.slabId,
     `(3) neither carton was re-bound into the wrong unit (cartonA→${ca.unitId === rA.slabId ? 'A' : 'B'}, cartonB→${cb.unitId === rB.slabId ? 'B' : 'A'})`);
}

// Every unit must also stay inside the trailer walls at its TRUE extent, not just its deck.
for (const [label, env] of [['A', envA], ['B', envB]]) {
  ok(env.x >= -1e-6 && env.y >= -1e-6 && env.x + env.w <= trailer.l + 1e-6 && env.y + env.d <= trailer.w + 1e-6,
     `unit ${label}'s true envelope stays inside the trailer (${JSON.stringify(env)})`);
}

console.log(`\naccept-pallet-overhang: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
