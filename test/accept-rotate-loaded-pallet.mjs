// Acceptance — a loaded pallet on a trailer can be TURNED, and it turns as one rigid body.
//
// Three defects this pins, all reported together as "the pallets with cartons on the trailer don't
// seem to rotate":
//
//  1. There was no unit rotation at all. The canvas hotkey rotated exactly the one piece the hit test
//     returned — which, for a loaded pallet, is the TOPMOST CARTON, not the deck. On a cube carton a
//     quarter-turn changes nothing, so R read as dead; on a non-cube one, a single box spun on a deck
//     that stayed put. rotateUnit() is the operation that was missing.
//  2. A pallet dropped onto a trailer discarded the rotation entirely — the drag ghost turned under
//     R, then the unit landed back at catalog orientation. loadPalletIntoTrailer had no rot at all.
//  3. `pos` was read as the DECK ORIGIN while the ghost was drawn at the pallet's TRUE ENVELOPE, so
//     any pallet whose freight overhung toward the origin corner landed offset from its own ghost by
//     exactly that overhang.
//
// And the property under all three: the turn must be a TRUE 90°, never a transpose. A transpose
// swaps the extents (so it "looks rotated") while mirroring the arrangement — freight that has to
// face a given way is then loaded backwards. inv-unit-rotation.mjs guards the geometry; this file
// checks the real state mutators actually route through it.
import { state, addTruck, addItem, place, loadPalletIntoTrailer, unloadPalletFromTrailer, rotateUnit, unitEnvelope, manifestForTruck, containerEnvelope } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { pieceRect } from '../js/core/envelope.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) < tol;

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);

/** A 48×40 pallet with an ASYMMETRIC load: one carton square on the deck near the origin corner, one
 *  hung off the far corner in both axes. Asymmetric on purpose — a symmetric pallet cannot tell a
 *  rotation from a mirror. */
function buildPallet(label) {
  const cont = palletContainerFromType('wood4840', label); addTruck(cont);
  const a = createItem({ description: 'Corner carton', l: 20, w: 16, h: 20, weight: 100, kind: 'carton' });
  const b = createItem({ description: 'Overhanging carton', l: 20, w: 16, h: 20, weight: 100, kind: 'carton' });
  addItem(a); addItem(b);
  place(createPlacement({ itemId: a.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));
  place(createPlacement({ itemId: b.id, truckId: cont.id, x: 32, y: 30, z: 0, rot: 0 })); // 4" past the far y edge
  return { cont, a, b };
}

const rowOf = (id) => manifestForTruck(trailer.id).find((r) => r.item.id === id);
const rectOf = (id) => { const r = rowOf(id); return r ? pieceRect(r.item, r.placement) : null; };
// Signed area of the triangle (deck-centre, cartonA-centre, cartonB-centre). A true rotation keeps
// its sign; a mirror flips it. This is the determinant test stated in the concrete, and it is the
// single assertion that a transpose cannot sneak past.
function handedness(slabId, aId, bId) {
  const c = (id) => { const r = rectOf(id); return { x: r.x + r.w / 2, y: r.y + r.d / 2 }; };
  const o = c(slabId), p = c(aId), q = c(bId);
  return (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
}

// ---------------------------------------------------------------------------
// 1. Load unrotated, then turn the whole unit in place.
// ---------------------------------------------------------------------------
const P1 = buildPallet('Wood 48x40 (GMA) 1');
const env1 = containerEnvelope(P1.cont.id).env;
const load1 = loadPalletIntoTrailer(P1.cont.id, trailer.id, { x: 12, y: 6 });
ok(load1.ok, `pallet loads (${load1.reason || 'ok'})`);

// `pos` is the ENVELOPE corner: the unit's true extent must start exactly where we aimed, whatever
// the deck origin worked out to be.
{
  const e = unitEnvelope(load1.slabId);
  ok(near(e.x, 12) && near(e.y, 6), `unit lands with its TRUE envelope at the aimed corner (got ${e.x},${e.y})`);
}

const before = {
  env: unitEnvelope(load1.slabId),
  hand: handedness(load1.slabId, P1.a.id, P1.b.id),
  members: manifestForTruck(trailer.id).filter((r) => r.placement.unitId === load1.slabId).length,
};
ok(before.members === 3, `unit has all 3 members bound before the turn (got ${before.members})`);

const turn1 = rotateUnit(load1.slabId);
ok(turn1.ok, `rotateUnit succeeds on a loaded pallet (${turn1.reason || 'ok'})`);

{
  const after = unitEnvelope(load1.slabId);
  // Turned where it stands: min corner held, extents swapped.
  ok(near(after.x, before.env.x) && near(after.y, before.env.y),
    `the unit turns in place — envelope corner unchanged (${before.env.x},${before.env.y} → ${after.x},${after.y})`);
  ok(near(after.w, before.env.d) && near(after.d, before.env.w),
    `the unit's extents swap (${before.env.w}×${before.env.d} → ${after.w}×${after.d})`);
  // The deck itself really turned — not just the cartons shuffled around it.
  const slab = rectOf(load1.slabId);
  ok(near(slab.w, 40) && near(slab.d, 48), `the DECK turned too (48×40 → ${slab.w}×${slab.d})`);
}

// THE ONE THAT CATCHES A MIRROR.
ok(Math.abs(before.hand) > 1e-6, 'fixture load is asymmetric enough to measure handedness');
ok(Math.sign(handedness(load1.slabId, P1.a.id, P1.b.id)) === Math.sign(before.hand),
  'the arrangement is ROTATED, not mirrored — driver-side freight stays driver-side relative to the deck');

// Membership and tips survive the turn: the unit must not come apart, which is the whole point of
// turning it as a unit rather than a piece at a time.
{
  const members = manifestForTruck(trailer.id).filter((r) => r.placement.unitId === load1.slabId);
  ok(members.length === 3, `all 3 members still bound after the turn (got ${members.length})`);
  ok(members.every((r) => r.placement.truckId === trailer.id), 'every member is still on the same trailer');
}

// Four turns is the identity — anything that isn't exactly 90° drifts.
{
  const start = unitEnvelope(load1.slabId);
  for (let i = 0; i < 4; i++) rotateUnit(load1.slabId);
  const end = unitEnvelope(load1.slabId);
  ok(near(start.x, end.x) && near(start.y, end.y) && near(start.w, end.w) && near(start.d, end.d),
    `four quarter-turns return the unit exactly to where it started (${JSON.stringify(start)} vs ${JSON.stringify(end)})`);
}

// ---------------------------------------------------------------------------
// 2. Load a pallet ALREADY turned (the R-during-drag path) — same geometry, applied at load time.
// ---------------------------------------------------------------------------
const P2 = buildPallet('Wood 48x40 (GMA) 2');
const env2 = containerEnvelope(P2.cont.id).env;
const load2 = loadPalletIntoTrailer(P2.cont.id, trailer.id, { x: 200, y: 6 }, 90);
ok(load2.ok, `a pallet loads at rot 90 (${load2.reason || 'ok'})`);
{
  const e = unitEnvelope(load2.slabId);
  ok(near(e.x, 200) && near(e.y, 6), `a turned unit also lands at the aimed envelope corner (got ${e.x},${e.y})`);
  // Loading at 90 must produce the SAME extents as loading at 0 and then turning.
  ok(near(e.w, env2.d) && near(e.d, env2.w),
    `loading at 90 swaps the extents (${env2.w}×${env2.d} → ${e.w}×${e.d})`);
  const slab = rectOf(load2.slabId);
  ok(near(slab.w, 40) && near(slab.d, 48), `the deck loads turned (got ${slab.w}×${slab.d})`);
}
// Same handedness as the un-turned pallet: rotating at load time is a rotation, not a mirror either.
{
  const h1 = handedness(load1.slabId, P1.a.id, P1.b.id);
  const h2 = handedness(load2.slabId, P2.a.id, P2.b.id);
  ok(Math.sign(h1) === Math.sign(h2), 'load-time rotation preserves handedness (same sign as the in-place turn)');
}

// ---------------------------------------------------------------------------
// 3. Round-trip: unloading a TURNED unit hands back a catalog-oriented pallet, unmangled.
// ---------------------------------------------------------------------------
{
  const localBefore = [P2.a.id, P2.b.id].map((id) => {
    const p = state.placements.get(id), sp = state.placements.get(load2.slabId);
    return { id, dx: p.x - sp.x, dy: p.y - sp.y };
  });
  const back = unloadPalletFromTrailer(load2.slabId);
  ok(back.ok, 'a turned unit unloads back to a pallet container');
  const cont = state.trucks.get(back.containerId);
  ok(!!cont && near(cont.l, 48) && near(cont.w, 40), 'the rebuilt container is catalog-oriented (48×40)');
  // The cartons must be back at the local offsets they were BUILT at, not the turned ones.
  const pa = state.placements.get(P2.a.id), pb = state.placements.get(P2.b.id);
  ok(near(pa.x, 0) && near(pa.y, 0) && pa.rot === 0, `corner carton is back at its build offset (got ${pa.x},${pa.y} rot ${pa.rot})`);
  ok(near(pb.x, 32) && near(pb.y, 30) && pb.rot === 0, `overhanging carton is back at its build offset (got ${pb.x},${pb.y} rot ${pb.rot})`);
  ok(localBefore.every((l) => !near(l.dx, state.placements.get(l.id).x) || !near(l.dy, state.placements.get(l.id).y)),
    'the turned-frame offsets really were different, so the un-turn was doing work');
}

// ---------------------------------------------------------------------------
// 4. A turn that would not fit is REFUSED outright, never half-applied.
// ---------------------------------------------------------------------------
{
  const narrow = createTruck({ label: 'Narrow', l: 200, w: 50, h: 110 }); addTruck(narrow);
  const P3 = buildPallet('Wood 48x40 (GMA) 3');
  const load3 = loadPalletIntoTrailer(P3.cont.id, narrow.id, { x: 0, y: 0 });
  ok(load3.ok, `pallet loads on the narrow trailer (${load3.reason || 'ok'})`);
  const snapshot = manifestForTruck(narrow.id).map((r) => ({ id: r.item.id, x: r.placement.x, y: r.placement.y, rot: r.placement.rot }));
  // Turned, the unit is ~52 long across a 50" wide deck — it cannot fit.
  const bad = rotateUnit(load3.slabId);
  ok(!bad.ok, `a turn that runs off the deck is refused (reason: ${bad.reason})`);
  const after = manifestForTruck(narrow.id).map((r) => ({ id: r.item.id, x: r.placement.x, y: r.placement.y, rot: r.placement.rot }));
  ok(JSON.stringify(snapshot) === JSON.stringify(after), 'a refused turn leaves every member exactly where it was');
}

// ---------------------------------------------------------------------------
// 5. `pos` is the ENVELOPE corner, not the deck origin — the case where they differ.
//    A carton hanging past the deck's ORIGIN corner drives env.x/env.y NEGATIVE, so the deck has to
//    land further along than the point the operator aimed at. Reading pos as the deck origin (what
//    the code did) dropped the unit short by exactly the overhang, which is what made freight look
//    like it was sitting off the pallet.
// ---------------------------------------------------------------------------
{
  const wide = createTruck({ label: 'Trailer 2', l: 400, w: 102, h: 110 }); addTruck(wide);
  const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 9'); addTruck(cont);
  const c = createItem({ description: 'Origin-overhang carton', l: 24, w: 20, h: 20, weight: 120, kind: 'carton' });
  addItem(c);
  place(createPlacement({ itemId: c.id, truckId: cont.id, x: -6, y: -4, z: 0, rot: 0 })); // hangs past 0,0
  const ce = containerEnvelope(cont.id);
  ok(near(ce.env.x, -6) && near(ce.env.y, -4), `fixture really has a negative-corner overhang (env ${ce.env.x},${ce.env.y})`);

  const r = loadPalletIntoTrailer(cont.id, wide.id, { x: 30, y: 10 });
  ok(r.ok, `origin-overhang pallet loads (${r.reason || 'ok'})`);
  const e = unitEnvelope(r.slabId);
  ok(near(e.x, 30) && near(e.y, 10), `TRUE extent starts at the aimed corner, not 6" short of it (got ${e.x},${e.y})`);
  const deck = state.placements.get(r.slabId);
  ok(near(deck.x, 36) && near(deck.y, 14), `the DECK sits inboard of the aimed corner by the overhang (got ${deck.x},${deck.y})`);
}

// ---------------------------------------------------------------------------
// 6. The hard composition: origin-overhang AND rot 90 together. This is the shape auto-pack now
//    produces (it packs pallet blocks at their true envelope and is free to rotate them), so the
//    envelope offset has to be computed in the TURNED frame, not the catalog one.
// ---------------------------------------------------------------------------
{
  const wide = createTruck({ label: 'Trailer 3', l: 400, w: 102, h: 110 }); addTruck(wide);
  const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 10'); addTruck(cont);
  const c = createItem({ description: 'Origin-overhang carton', l: 24, w: 20, h: 20, weight: 120, kind: 'carton' });
  addItem(c);
  place(createPlacement({ itemId: c.id, truckId: cont.id, x: -6, y: -4, z: 0, rot: 0 }));
  const ce = containerEnvelope(cont.id);

  const r = loadPalletIntoTrailer(cont.id, wide.id, { x: 30, y: 10 }, 90);
  ok(r.ok, `origin-overhang pallet loads turned (${r.reason || 'ok'})`);
  const e = unitEnvelope(r.slabId);
  ok(near(e.x, 30) && near(e.y, 10), `turned + overhanging unit still lands at the aimed corner (got ${e.x},${e.y})`);
  ok(near(e.w, ce.env.d) && near(e.d, ce.env.w),
    `its extents are the catalog envelope's, swapped (${ce.env.w}×${ce.env.d} → ${e.w}×${e.d})`);
  const deck = state.placements.get(r.slabId);
  ok(deck.rot === 90, `the deck is stored turned (rot ${deck.rot})`);
  // The carton must still be attached to the deck it overhangs, in the turned frame.
  const cp = state.placements.get(c.id);
  ok(cp.unitId === r.slabId, 'the overhanging carton is bound to the turned unit');
  const dRect = pieceRect(state.items.get(r.slabId), deck);
  const cRect = pieceRect(state.items.get(c.id), cp);
  ok(cRect.x < dRect.x + 1e-6 || cRect.y < dRect.y + 1e-6,
    `the carton still overhangs the deck corner after the turn (deck ${dRect.x},${dRect.y} carton ${cRect.x},${cRect.y})`);
}

console.log(`\naccept-rotate-loaded-pallet: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
