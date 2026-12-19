// Invariant — a unit's envelope EQUALS the union of its members' true extents. Exact equality, no
// tolerance, no rounding: overhang is normal and expected freight behaviour (confirmed with C), so
// there is no threshold to be lenient about — either the envelope is the union or it is wrong.
//
// This was deferred out of the phase-1 invariant set because "does the envelope CONTAIN the members"
// needed a product decision about how much overhang was acceptable. It doesn't: overhang isn't an
// error condition, so the relationship is equality, not containment, and the invariant is exact.
//
// What it guards: every collision/packing decision for a loaded pallet used to read the slab's
// NOMINAL catalog size (48×40 forever, however far the cartons actually stuck out). core/envelope.js
// made that a computed answer. The known-bad proof below is precisely the old behaviour — the nominal
// deck rect — confirmed to be a DIFFERENT rect from the true envelope whenever anything overhangs.
import { state, addTruck, addItem, place, loadPalletIntoTrailer, unitEnvelope, containerEnvelope } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { unionRect, pieceRect, envelopeOf } from '../js/core/envelope.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const near = (a, b) => Math.abs(a - b) < 1e-9;
const sameRect = (a, b) => !!a && !!b && near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.d, b.d);

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);

// A 48×40 GMA deck carrying a carton DELIBERATELY larger than it — 54×46, centred, so it overhangs
// by exactly 3" on every side. Asymmetric-in-both-axes would also work; symmetric just makes the
// expected numbers legible. A non-overhanging fixture would make this invariant vacuous (envelope
// would trivially equal the deck), so the overhang has to be real and non-zero.
const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont);
ok(cont.l === 48 && cont.w === 40, `pallet deck is the nominal 48×40 (got ${cont.l}×${cont.w})`);
const carton = createItem({ description: 'Wide carton', l: 54, w: 46, h: 20, weight: 300, kind: 'carton' });
addItem(carton);
place(createPlacement({ itemId: carton.id, truckId: cont.id, x: -3, y: -3, z: 0, rot: 0 }));

// --- container-local envelope: deck ∪ carton, overhang included ---
{
  const { env, height } = containerEnvelope(cont.id);
  ok(sameRect(env, { x: -3, y: -3, w: 54, d: 46 }), `built-pallet envelope is the true union (got ${JSON.stringify(env)})`);
  ok(near(height, (cont.deck || 0) + 20), `unit height is deck + tallest carton (got ${height})`);
  // --- proof it can FAIL: the NOMINAL deck rect (the old behaviour) is a different rect ---
  ok(!sameRect(env, { x: 0, y: 0, w: cont.l, d: cont.w }),
     'the nominal 48×40 deck rect is correctly rejected as NOT the true envelope');
  ok(env.w > cont.l && env.d > cont.w, `true envelope is genuinely larger than nominal (${env.w}×${env.d} vs ${cont.l}×${cont.w})`);
}

// --- load it, then the SAME equality must hold for the bound unit on the trailer ---
const loaded = loadPalletIntoTrailer(cont.id, trailer.id);
ok(loaded.ok, `pallet loads onto the trailer (${loaded.reason || 'ok'})`);
{
  const slabPP = state.placements.get(loaded.slabId);
  const members = [...state.placements.values()]
    .filter((pp) => pp.unitId === loaded.slabId)
    .map((pp) => ({ item: state.items.get(pp.itemId), placement: pp }));
  ok(members.length === 2, `unit has the slab + its carton (got ${members.length})`);

  // THE INVARIANT: envelope === union of member extents. Computed two independent ways — once by
  // unitEnvelope() (what production calls) and once by unioning each member's own pieceRect here.
  const viaApi = unitEnvelope(loaded.slabId);
  const viaMembers = unionRect(members.map((r) => pieceRect(r.item, r.placement)));
  ok(sameRect(viaApi, viaMembers), `unit envelope equals the union of its members (api=${JSON.stringify(viaApi)}, union=${JSON.stringify(viaMembers)})`);

  // ...and it must still be bigger than the slab alone (the slab keeps the nominal deck dims).
  const slabRect = pieceRect(state.items.get(loaded.slabId), slabPP);
  ok(!sameRect(viaApi, slabRect), 'unit envelope is NOT just the slab rect — the overhang is included');
  ok(near(viaApi.w, 54) && near(viaApi.d, 46), `unit envelope carries the true 54×46 extent (got ${viaApi.w}×${viaApi.d})`);

  // The unit must have been placed so its ENVELOPE clears the nose/side walls, not just its deck:
  // deck origin sits at x≥3 because the carton hangs 3" back past it.
  ok(viaApi.x >= -1e-6 && viaApi.y >= -1e-6, `envelope stays inside the trailer walls (x=${viaApi.x}, y=${viaApi.y})`);
}

// --- proof it can PASS on a clean case: no overhang → envelope IS exactly the deck ---
{
  const cont2 = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 2'); addTruck(cont2);
  const small = createItem({ description: 'Small carton', l: 20, w: 16, h: 14, weight: 50, kind: 'carton' });
  addItem(small);
  place(createPlacement({ itemId: small.id, truckId: cont2.id, x: 4, y: 4, z: 0, rot: 0 }));
  const { env } = containerEnvelope(cont2.id);
  ok(sameRect(env, { x: 0, y: 0, w: 48, d: 40 }), `a non-overhanging pallet's envelope IS the deck (got ${JSON.stringify(env)})`);
}

// --- empty inputs must not fabricate an extent ---
ok(unionRect([]) === null, 'unionRect([]) is null, not a zero-size rect at the origin');
ok(envelopeOf([]) === null, 'envelopeOf([]) is null for no rows');

console.log(`\ninv-unit-envelope: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
