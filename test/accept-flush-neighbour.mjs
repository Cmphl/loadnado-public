// accept-flush-neighbour.mjs — a piece standing BESIDE another must not be treated as standing ON it.
//
// THE BUG THIS REPRODUCES
// From a real saved plan: a pallet of 40cm cartons, with one carton settled 19.7 inches above the
// deck, resting on nothing. In the 3D view it is a box hanging in mid-air.
//
// Cargo dimensions are routinely entered in centimetres, so a box edge is a value like 40/2.54 =
// 15.74803149606299 and a row of them is a sum of those. Two pieces placed flush therefore share an
// edge whose two computed values differ in the last bit — measured here, 32.251968503937021 against
// 32.251968503937007, an overlap of 1.4e-14 inches. footprintsOverlap used a strict `<`, so that
// sliver read as a genuine intersection, and core/stacking.restingZ — which asks "what is underneath
// me" through exactly that predicate — took the neighbour's top face as a supporting surface.
//
// The same sliver ran the other way through geometry.fits, which had its own inline copy of the
// test: a flush neighbour counted as a collision and a legal drop was refused.
//
// Both are now governed by OVERLAP_EPS. This test pins the real numbers, not rounded stand-ins —
// with rounded coordinates the bug does not reproduce at all, which is why it survived so long.

import { footprintsOverlap, footprint, orient, fits, OVERLAP_EPS } from '../js/core/geometry.js';
import { restingZ, supportAt } from '../js/core/stacking.js';
import { passesStability } from '../js/core/stacking.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  FAIL:', m); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

// --- the real geometry, straight off the plan ---------------------------------------------------
const CUBE = 15.74803149606299;           // 40cm
const item = (l, w, h, id) => ({ id, l, w, h, weight: 10, bearsLoad: true, canBeStacked: true, kind: 'carton' });
const row = (it, x, y, z, rot = 0, tipped = false) => ({ item: orient(it, tipped), placement: { itemId: it.id, x, y, z, rot, tipped } });

const cubeA = item(CUBE, CUBE, CUBE, 'a');            // floor cube at x=32.25
const tipper = item(19.685039370078737, 14.566929133858267, 11.811023622047243, 't');
const rider = item(CUBE, 13.779527559055117, 13.779527559055117, 'r');

// The tipped piece: 'end' stands it on its end (l<->h), rot 90 turns its footprint.
const tipped = orient(tipper, 'end');
const tipX = 17.685039370078755, tipY = 11.456692913385837, tipZ = CUBE;
const tf = footprint(tipped, 90);
const tipRight = tipX + tf.w;

console.log('flush neighbour is not a support');

// 1. the arithmetic that starts it — pinned, so a future refactor can't quietly round it away
ok(tipRight > 32.25196850393701, 'the fixture must actually exhibit the float artifact');
ok(tipRight - 32.25196850393701 < 1e-12, `the artifact should be ~1e-14, got ${tipRight - 32.25196850393701}`);

// 2. the predicate: touching is not overlapping
const beside = { x: 32.25196850393701, y: 10.472440944881889, w: CUBE, d: 13.779527559055117 };
const tipBox = { x: tipX, y: tipY, w: tf.w, d: tf.d };
ok(!footprintsOverlap(tipBox, beside), 'a 1.4e-14 inch sliver must not count as an overlap');
ok(!footprintsOverlap(beside, tipBox), 'and it must not count either way round');

// 3. a REAL overlap still registers, so the tolerance hasn't blinded the test
ok(footprintsOverlap(tipBox, { ...beside, x: beside.x - 0.01 }), 'a 0.01 inch overlap must still register');
ok(footprintsOverlap(tipBox, { ...beside, x: beside.x - 2 * OVERLAP_EPS }), 'an overlap just past the tolerance must register');

// 4. gravity: the rider lands on the floor cube's top face, not on the neighbour it merely touches
const rows = [
  row(cubeA, 32.25196850393701, 8.503937007874015, 0),
  row(cubeA, 16.503937007874015, 8.503937007874015, 0),
  { item: tipped, placement: { itemId: 't', x: tipX, y: tipY, z: tipZ, rot: 90, tipped: 'end' } },
];
const z = restingZ(rider, 0, 32.25196850393701, 10.472440944881889, rows);
ok(near(z, CUBE), `the rider must settle on the cube below it (${CUBE.toFixed(3)}), got ${z.toFixed(3)}`);
ok(z < tipZ + tipped.h - 1, `it must NOT perch on the neighbour's top (${(tipZ + tipped.h).toFixed(3)})`);

// 5. and once it's there, it really is supported
const s = supportAt(rider, 0, 32.25196850393701, 10.472440944881889, z, rows);
ok(s.fraction > 0.9, `settled piece should be carried, got ${(s.fraction * 100).toFixed(1)}%`);
ok(passesStability(s, rider.h, { minSupport: 0.9, tipG: 0.5 }), 'and should pass the stability rule');

// 6. at the WRONG height it is carried by nothing — the state the saved plan is in
const bad = supportAt(rider, 0, 32.25196850393701, 10.472440944881889, tipZ + tipped.h, rows);
ok(bad.fraction < 0.01, `the floating position must report ~no support, got ${(bad.fraction * 100).toFixed(1)}%`);
ok(!bad.centroidOK, 'and must not claim its centroid is over a base');
ok(!passesStability(bad, rider.h, { minSupport: 0.9, tipG: 0.5 }), 'so the load report flags it');

// 7. the other direction: a flush neighbour must not block a legal drop
{
  const truck = { l: 48, w: 40, h: 60, margins: { nose: 0, tail: 0, side: 0 } };
  const occupied = [{ x: tipX, y: 0, w: tf.w, d: 40 }];
  ok(fits(truck, { x: tipRight, y: 0, w: 48 - tipRight, d: 40, z: 0 }, occupied),
    'a piece placed flush against its neighbour must fit');
  ok(!fits(truck, { x: tipRight - 0.5, y: 0, w: 10, d: 40, z: 0 }, occupied),
    'but a real 0.5 inch intrusion must still be refused');
}

// 8. proof it can FAIL — the strict predicate, replayed
{
  const strict = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.d && a.y + a.d > b.y;
  ok(strict(tipBox, beside), 'known-bad input (strict comparison) was NOT shown to misfire — this test cannot fail');
}

console.log(`\naccept-flush-neighbour: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
