// inv-settle-nearest.mjs — a refused group drop lands at the NEAREST place it fits, or nowhere.
//
// WHY THIS IS GUARDED. An exact-or-nothing drop is most drops on a packed trailer, and the old
// consequence was that the whole selection left the deck for staging. Searching for a nearby fit is
// what makes a nudge survivable — but a search that returns something OTHER than the nearest fit is
// worse than no search, because the operator has to notice the group moved and then find it.
//
// THREE PROPERTIES, each with a known-bad input that IS shown to fail:
//
//   (1) A LEGAL DROP IS NEVER MOVED. The zero offset is tried first, so a search can only ever act
//       where the drop was going to be refused. If this breaks, the feature starts nudging drops
//       that were already exactly where the operator put them.
//   (2) NEAREST IS EUCLIDEAN. Ring-by-ring on a square grid returns a diagonal at 1.41 before a
//       straight neighbour at 2 — the group jumps sideways when a shorter move existed, which reads
//       as arbitrary. Distance, not ring index, orders the search.
//   (3) THE CAP IS A REFUSAL, NOT A WIDER SEARCH. Past `maxOffset` the answer is null and the caller
//       leaves the selection alone. An uncapped search finds a gap at the far end of a 53-footer and
//       silently relocates the freight there.
//
// Ties matter as much as any of them. Four spots can be exactly equidistant, and the dx/dy tiebreak
// decides which — not to make repeated calls agree (they would anyway) but to make the answer
// independent of the order the candidate list was BUILT in. Pinned by value at the end of the file.

import { nearestFit, candidateCount } from '../js/core/settle.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const dist = (r, from) => Math.hypot(r.x - from.x, r.y - from.y);

console.log('nearest fit');

// ---------------------------------------------------------------------------------------------
// (1) A LEGAL DROP IS NEVER MOVED.
// ---------------------------------------------------------------------------------------------
{
  const from = { x: 100, y: 20 };
  let asked = 0;
  const r = nearestFit({ fits: () => { asked++; return true; }, from, step: 1, maxOffset: 12 });
  ok(r && r.x === 100 && r.y === 20, `an already-legal drop returns itself, got ${JSON.stringify(r)}`);
  ok(r && r.moved === false, 'and reports that it did not move');
  ok(asked === 1, `and stops after one test, not ${asked}`);

  // PROOF IT CAN FAIL: a search that did not put the zero offset first would return a neighbour
  // here — every candidate fits, so whichever it tries first is what it returns.
  const n = candidateCount(1, 12);
  ok(n > 1, `the candidate set must contain more than the origin (${n}), or this proves nothing`);
}

// ---------------------------------------------------------------------------------------------
// (2) NEAREST IS EUCLIDEAN — the shortest move wins, not the first ring.
//
// The rival ordering is ring-by-ring (Chebyshev), which is what a nested loop growing a square
// outward produces. Most fixtures do NOT separate the two, and picking one carelessly writes a test
// that passes under both orderings: (2,2) at 2.83 and (3,0) at 3.00 look like a separator, but ring
// order calls them ring 2 and ring 3 and so agrees with distance. The two orderings can only
// disagree once a ring's CORNER overtakes the next ring's EDGE — r*sqrt(2) > r+1, so from r = 3 out.
// The smallest genuine separator is therefore (3,3) at 4.24 against (0,4) at 4.00: ring order sees
// ring 3 against ring 4 and takes the diagonal, distance takes the straight one. That is the
// fixture below, and swapping the d2 sort for a ring sort DOES flip it.
// ---------------------------------------------------------------------------------------------
{
  const from = { x: 0, y: 0 };
  // THE SEPARATOR. Farther by ring index, closer by distance — only one ordering returns (0,4).
  const sep = nearestFit({ fits: (x, y) => (x === 3 && y === 3) || (x === 0 && y === 4), from, step: 1, maxOffset: 12 });
  ok(sep && sep.x === 0 && sep.y === 4, `4.00 must beat 4.24, got ${JSON.stringify(sep)}`);
  ok(sep && dist(sep, from) === 4, `at distance 4, got ${sep && dist(sep, from).toFixed(2)}`);

  // ...and the mirror of it, so the test is not simply preferring straight moves: where the
  // diagonal genuinely is the shorter one, it wins.
  const diag = nearestFit({ fits: (x, y) => (x === 2 && y === 2) || (x === 0 && y === 3), from, step: 1, maxOffset: 12 });
  ok(diag && diag.x === 2 && diag.y === 2, `the diagonal wins when it is closer, got ${JSON.stringify(diag)}`);
  ok(diag && Math.abs(dist(diag, from) - Math.SQRT2 * 2) < 1e-9, `at distance 2.83, got ${diag && dist(diag, from).toFixed(2)}`);
}

// ---------------------------------------------------------------------------------------------
// (3) THE CAP IS A REFUSAL — not a licence to look further.
// ---------------------------------------------------------------------------------------------
{
  const from = { x: 0, y: 0 };
  const farAway = (x) => x === 40;                    // only a spot 40in away fits
  const r = nearestFit({ fits: (x) => farAway(x), from, step: 1, maxOffset: 12 });
  ok(r === null, `nothing within the cap fits, so the answer is null — got ${JSON.stringify(r)}`);

  // PROOF IT CAN FAIL: with the cap widened past it, the same fixture DOES find that spot — so the
  // null above is the cap refusing, not the predicate being unsatisfiable.
  const wide = nearestFit({ fits: (x) => farAway(x), from, step: 1, maxOffset: 48 });
  ok(wide && wide.x === 40,
    `known-bad input (uncapped search) was NOT shown to relocate the group 40in away — this test cannot fail`);
  ok(wide && dist(wide, from) > 12, `and further out than the 12in cap it was refused under, got ${wide && dist(wide, from).toFixed(1)}`);
}

// ---------------------------------------------------------------------------------------------
// TIES RESOLVE BY THE SAME RULE FOREVER, and the search space is a disc.
//
// Four spots can be exactly equidistant, and something has to choose. Asserting only that two
// identical calls agree proves nothing — they agree under any implementation, tiebreak or not,
// because the candidate array is built the same way each time. What the dx/dy tiebreak really buys
// is independence from the GENERATION order: the winner is fixed by the sort, so a future refactor
// of the nested loop (rings instead of rows, one quadrant mirrored, a reversed scan) cannot quietly
// hand the group to a different one of the four. So the tied winner is pinned by value.
// ---------------------------------------------------------------------------------------------
{
  const from = { x: 5, y: 5 };
  // Four spots, all exactly 3in away: offsets (-3,0), (3,0), (0,-3), (0,3).
  const fits = (x, y) => (Math.abs(x - 5) === 3 && y === 5) || (x === 5 && Math.abs(y - 5) === 3);
  const r = nearestFit({ fits, from, step: 1, maxOffset: 12 });
  ok(r && dist(r, from) === 3, `a tie must still be resolved at the tied distance, got ${r && dist(r, from)}`);
  ok(r && r.x === 2 && r.y === 5,
    `the tiebreak picks the lowest dx, then the lowest dy — (2,5) — got ${JSON.stringify(r)}`);

  // PROOF IT CAN FAIL: with the dx/dy tiebreak removed, this answer is whichever of the four the
  // generation loop happened to push first, so reversing that loop changes it. Both edits are
  // outside this file; the assertion above is what notices.

  // The candidate set is a DISC, not a square: a corner at (12,12) is 17in away and must not be in
  // a 12in search, or the cap means something different along the diagonals than along the axes.
  const corner = nearestFit({ fits: (x, y) => x === 12 && y === 12, from: { x: 0, y: 0 }, step: 1, maxOffset: 12 });
  ok(corner === null, `a 17in corner is outside a 12in cap, got ${JSON.stringify(corner)}`);
  ok(candidateCount(1, 12) < 25 * 25, `the disc must be smaller than its bounding square (${candidateCount(1, 12)} vs 625)`);

  // A step wider than the cap still tests the origin rather than returning nothing at all.
  const coarse = nearestFit({ fits: (x, y) => x === 0 && y === 0, from: { x: 0, y: 0 }, step: 50, maxOffset: 12 });
  ok(coarse && !coarse.moved, `a step wider than the cap still tests the drop itself, got ${JSON.stringify(coarse)}`);
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — legal drops unmoved, nearest is euclidean, the cap refuses rather than widens');
process.exit(fails ? 1 : 0);
