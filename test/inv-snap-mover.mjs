// test/inv-snap-mover.mjs — THE MOVER IS A SET OF RECTANGLES, and the two snap families read it
// differently on purpose. Guards js/core/snap.js.
//
// ── WHAT WENT WRONG ──────────────────────────────────────────────────────────────────────────
// Every snap took the dragged thing as an item + rotation, which can only describe ONE rectangle.
// A box-selection was therefore snapped, guided and wall-clamped by its BASE piece alone: the rest
// of the selection was invisible to all of it. Three consequences, all reported as separate bugs:
//   - the base sat flush to a wall while the other members hung straight through it;
//   - guide lines were generated with only the base excluded, so the selection emitted lines off
//     its OWN moving members — lines that travel with the drag, never resolve, and bury the ones
//     that came from freight actually standing still;
//   - alignment used the base's edges, so a selection lined up by a piece that might be nowhere
//     near the edge the operator was aiming with.
//
// ── THE RULE ─────────────────────────────────────────────────────────────────────────────────
// A mover is a LIST of rectangles; one piece is the one-rectangle case, so there is no separate
// group path to drift. The two families then split, and the split is the substance:
//   - ABUTMENT (wallSnap) is about EXTENT — nothing may poke through a wall — so it reads the
//     BOUNDING BOX.
//   - ALIGNMENT (alignToGuides) is about edges that EXIST, so it reads every member's own edges.
// That difference is why a box-selection does not have to be rectangular. Marquee an L or a T out
// of a wall of freight and the bounding box has corners with no cargo in them; aligning by it lines
// the load up against empty deck. The lateral CENTRE is the one deliberate exception — the bounding
// box's, not one per member, because centring is a claim about the whole thing being carried.
//
// Each property below ships a known-bad input as well as a known-good one.

import { moverEdges, moverBounds, wallSnap, alignToGuides, generateGuideLines, effectivePull, snapMover, snapReach, WALL_MIN_PX, ALIGN_MIN_PX } from '../js/core/snap.js';

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.log('  FAIL: ' + msg); fails++; } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const has = (xs, v) => xs.some((x) => near(x, v));

console.log('snap mover');

// An L: a 40x20 arm along the nose and a 20x60 arm dropping away from its tail end. The step at
// x = 50 / y = 25 is an INTERIOR edge — real cargo has a face there, and the bounding box does not.
const L_SHAPE = [
  { x: 10, y: 5, w: 40, d: 20 },
  { x: 50, y: 5, w: 20, d: 60 },
];
const BOUNDS = { xMin: 0, xMax: 200, yMin: 0, yMax: 100 };

// ---------------------------------------------------------------------------------------------
// (1) A SINGLE PIECE: both edges and the centre, on both families. The lengthwise centre is new in
// 0.7.883 — before it, centre-to-centre alignment along the trailer had no candidate at all, while the
// lateral one always did. Both families are now symmetric: two edges and one centre each.
// ---------------------------------------------------------------------------------------------
{
  const e = moverEdges([{ x: 10, y: 5, w: 40, d: 20 }]);
  ok(e.cross.length === 3 && has(e.cross, 10) && has(e.cross, 50) && has(e.cross, 30),
    `one piece: cross is nose+tail+lengthwise centre, got ${JSON.stringify(e.cross)}`);
  ok(e.long.length === 3 && has(e.long, 5) && has(e.long, 25) && has(e.long, 15),
    `one piece: long is near+far+centre only, got ${JSON.stringify(e.long)}`);
}

// ---------------------------------------------------------------------------------------------
// (2) AN L ALIGNS ON A MEMBER EDGE THAT THE BOUNDING BOX DOES NOT HAVE. This is the whole reason
// alignment reads members rather than extent.
// ---------------------------------------------------------------------------------------------
{
  const e = moverEdges(L_SHAPE);
  const bb = moverBounds(L_SHAPE);
  ok(near(bb.x, 10) && near(bb.w, 60) && near(bb.y, 5) && near(bb.d, 60),
    `bounding box of the L, got ${JSON.stringify(bb)}`);
  // x = 50 is the step: interior to the bounding box (10..70), and a real face on both members.
  ok(has(e.cross, 50), `the interior step edge x=50 must be a candidate, got ${JSON.stringify(e.cross)}`);
  ok(has(e.long, 25), `the interior step edge y=25 must be a candidate, got ${JSON.stringify(e.long)}`);

  // ...and it must actually PULL. A guide line sitting on the step draws the selection onto it.
  const lines = { cross: [{ coord: 47, kind: 'nose', srcId: 'z1' }], long: [] };
  const a = alignToGuides(L_SHAPE, lines, 4);
  ok(near(a.dx, -3), `the step edge pulls the whole L by -3, got ${a.dx}`);
  ok(a.hitX === lines.cross[0], 'and reports the line it snapped to');

  // PROOF IT CAN FAIL: replace moverEdges' member scan with the bounding box (cross = [bbox.x,
  // bbox.x + bbox.w]) and x=50 is gone — dx comes back 0 and the L cannot be aligned by its step.
  const bboxOnly = alignToGuides([{ x: bb.x, y: bb.y, w: bb.w, d: bb.d }], lines, 4);
  ok(near(bboxOnly.dx, 0), 'the known-bad input — a bounding box has no step edge — must NOT snap');
}

// ---------------------------------------------------------------------------------------------
// (3) THE LATERAL CENTRE IS THE BOUNDING BOX'S, AND THERE IS EXACTLY ONE. Centring is a claim about
// the whole load. One centre per member would emit a crowd of near-identical candidates and make
// which one wins depend on the selection's internal composition.
// ---------------------------------------------------------------------------------------------
{
  const e = moverEdges(L_SHAPE);
  const bb = moverBounds(L_SHAPE);
  ok(has(e.long, bb.y + bb.d / 2), `the bbox centre (${bb.y + bb.d / 2}) is a candidate`);
  // The members' own centres are 15 and 35. 35 IS the bbox centre here by coincidence of the
  // fixture, so the separator is 15: it must be absent unless it is also a real edge (it is not).
  ok(!has(e.long, 15), `a per-member centre (15) must NOT be a candidate, got ${JSON.stringify(e.long)}`);
  ok(e.long.length === 4, `near/far of each member plus one centre = 4, got ${JSON.stringify(e.long)}`);
  // PROOF IT CAN FAIL: add `r.y + r.d / 2` per member and 15 appears, tripping both assertions.
}

// ---------------------------------------------------------------------------------------------
// (4) ABUTMENT USES EXTENT. Flush to a wall means NOTHING pokes through — so the bounding box goes
// to the wall, and a member edge must never be the thing that lands on it.
// ---------------------------------------------------------------------------------------------
{
  const w = wallSnap(L_SHAPE, BOUNDS, 12);
  const moved = L_SHAPE.map((r) => ({ ...r, x: r.x + w.dx, y: r.y + w.dy }));
  const bb = moverBounds(moved);
  ok(w.hitY === 'near' && near(bb.y, BOUNDS.yMin), `the near wall is 5in away and grabs, got ${JSON.stringify(w)}`);
  for (const r of moved) {
    ok(r.x >= BOUNDS.xMin - 1e-9 && r.x + r.w <= BOUNDS.xMax + 1e-9, `member stays inside nose/tail: ${JSON.stringify(r)}`);
    ok(r.y >= BOUNDS.yMin - 1e-9 && r.y + r.d <= BOUNDS.yMax + 1e-9, `member stays inside the sides: ${JSON.stringify(r)}`);
  }

  // THE KNOWN-BAD INPUT. Snapping the BASE alone is what the code used to do. Here the base is a
  // short arm whose far edge is 10in off the tail-side wall, while another member reaches 5in
  // further out than the base does. Both answers say "far" — the defect is not which wall, it is
  // HOW FAR: the base wants to travel 10in, the true extent only 5. Move the group by the base's
  // answer and the member that sticks out further goes straight through the wall, which is the bug
  // exactly as it was reported.
  const OVERHANG = [
    { x: 10, y: 70, w: 40, d: 20 },   // the base
    { x: 50, y: 30, w: 20, d: 65 },   // reaches 5in further toward the far wall than the base
  ];
  const baseOnly = wallSnap([OVERHANG[0]], BOUNDS, 40);
  const whole = wallSnap(OVERHANG, BOUNDS, 40);
  ok(baseOnly.hitY === 'far' && whole.hitY === 'far', `both grab the far wall, got ${baseOnly.hitY} / ${whole.hitY}`);
  ok(near(baseOnly.dy, 10) && near(whole.dy, 5),
    `base-only travels 10, true extent travels 5 — got ${baseOnly.dy} / ${whole.dy}`);

  const byBase = OVERHANG.map((r) => ({ ...r, y: r.y + baseOnly.dy }));
  ok(byBase.some((r) => r.y + r.d > BOUNDS.yMax + 1e-9),
    'the base-only answer pushes a member through the wall, which is the defect');
  const byWhole = OVERHANG.map((r) => ({ ...r, y: r.y + whole.dy }));
  ok(byWhole.every((r) => r.y + r.d <= BOUNDS.yMax + 1e-9), 'and reading the extent keeps every member inside');
  ok(byWhole.some((r) => near(r.y + r.d, BOUNDS.yMax)), 'with the outermost member actually flush to it');
}

// ---------------------------------------------------------------------------------------------
// (5) A GROUP NEVER DEFORMS. Both families return ONE rigid offset, so relative geometry survives
// every snap. A per-member snap would look right on a rectangle and shear an L.
// ---------------------------------------------------------------------------------------------
{
  const lines = { cross: [{ coord: 47, kind: 'nose' }], long: [{ coord: 3, kind: 'side' }] };
  const a = alignToGuides(L_SHAPE, lines, 6);
  const moved = L_SHAPE.map((r) => ({ ...r, x: r.x + a.dx, y: r.y + a.dy }));
  const rel = (rs) => rs.map((r) => `${r.x - rs[0].x},${r.y - rs[0].y},${r.w},${r.d}`).join('|');
  ok(rel(moved) === rel(L_SHAPE), `relative layout must survive the snap: ${rel(moved)} vs ${rel(L_SHAPE)}`);
  ok(a.dx !== 0 || a.dy !== 0, 'and the snap must actually have moved it, or this proves nothing');
}

// ---------------------------------------------------------------------------------------------
// (6) A SELECTION IS NOT ITS OWN REFERENCE. generateGuideLines must skip EVERY member. Excluding
// only the base leaves the drag aligning to lines that move with it.
// ---------------------------------------------------------------------------------------------
{
  const rows = [
    { item: { id: 'a1' }, placement: { x: 10, y: 5, rot: 0 } },
    { item: { id: 'a2' }, placement: { x: 50, y: 5, rot: 0 } },
    { item: { id: 'ob' }, placement: { x: 160, y: 0, rot: 0 } },
  ].map((r) => ({ ...r, item: { ...r.item, l: 40, w: 20, h: 10 } }));
  const members = new Set(['a1', 'a2']);

  const good = generateGuideLines(rows, BOUNDS, members);
  ok(!good.cross.some((ln) => members.has(ln.srcId)), 'no cross line may come from a member');
  ok(!good.long.some((ln) => members.has(ln.srcId)), 'no long line may come from a member');
  ok(good.cross.some((ln) => ln.srcId === 'ob'), 'a line from the piece standing still must survive');

  // PROOF IT CAN FAIL: the old call passed the base id alone.
  const bad = generateGuideLines(rows, BOUNDS, 'a1');
  ok(bad.cross.some((ln) => ln.srcId === 'a2'),
    'the known-bad input — excluding only the base — must leave a member emitting its own line');

  // A string, an array and a Set all mean the same thing; the caller has all three shapes to hand.
  const asArray = generateGuideLines(rows, BOUNDS, ['a1', 'a2']);
  ok(JSON.stringify(asArray) === JSON.stringify(good), 'an array and a Set must agree');
  ok(generateGuideLines(rows, BOUNDS, null).cross.some((ln) => ln.srcId === 'a1'),
    'and null excludes nothing');
}

// ---------------------------------------------------------------------------------------------
// (6) CENTRE TO CENTRE, ON BOTH AXES — and one centre per MOVER, not per member.
// ---------------------------------------------------------------------------------------------
{
  const rows = [{ item: { id: 'ob', l: 60, w: 40, h: 30 }, placement: { x: 100, y: 20, z: 0, rot: 0 } }]; // off the trailer centreline, which would outrank its centre
  const lines = generateGuideLines(rows, BOUNDS, null);
  ok(lines.cross.some((ln) => ln.kind === 'center' && near(ln.coord, 130)), 'a box emits its lengthwise centre (x = 130) as a cross-line');
  ok(lines.long.some((ln) => ln.kind === 'center' && near(ln.coord, 40)), 'and its lateral centre (y = 40) as a long-line');
  // A 20x10 piece whose centre is 1" off the box's centre on each axis — and no edge near any line.
  const a = alignToGuides([{ x: 121, y: 36, w: 20, d: 10 }], lines, 1.5);
  ok(near(a.dx, -1) && a.hitX?.kind === 'center', `centre to centre along the trailer (dx ${a.dx}, ${a.hitX?.kind})`);
  ok(near(a.dy, -1) && a.hitY?.kind === 'center', `centre to centre across it (dy ${a.dy}, ${a.hitY?.kind})`);
  // PROOF IT CAN FAIL: without the lengthwise centre (the pre-0.7.883 sets) the x axis finds nothing.
  const old = alignToGuides([{ x: 121, y: 36, w: 20, d: 10 }], { cross: lines.cross.filter((ln) => ln.kind !== 'center'), long: lines.long }, 1.5);
  ok(old.hitX === null, 'known-bad (no lengthwise centre) was NOT shown to miss');
  // An L carries ONE lengthwise centre — its bounding box's — not one per member.
  const e = moverEdges(L_SHAPE);
  ok(has(e.cross, 40) && !has(e.cross, 30) && !has(e.cross, 60), `the L's cross centre is the bbox's (40), not its members' (30, 60): ${JSON.stringify(e.cross)}`);
}

// ---------------------------------------------------------------------------------------------
// (7) THE PULL CAN BE HIT. The setting is in inches; 1.5" on a 48' flatbed drawn 960 px wide was 2.4 px
// — the snap worked and nobody could land on it. Never less than 8 px on screen; a bigger setting wins.
// ---------------------------------------------------------------------------------------------
{
  const pxPerIn = 1.63; // the reported plan: 576" deck in a 960-px canvas
  ok(effectivePull(1.5, pxPerIn) * pxPerIn >= 8 - 1e-9, `at the reported zoom the pull is at least 8 px (${(effectivePull(1.5, pxPerIn) * pxPerIn).toFixed(1)} px)`);
  ok(near(effectivePull(1.5, 20), 1.5), 'zoomed in, the inch setting is what applies');
  ok(near(effectivePull(12, pxPerIn), 12), 'a larger setting still wins');
  // PROOF IT CAN FAIL: the setting alone, at that zoom.
  ok(1.5 * pxPerIn < 8, 'known-bad (inches only) was NOT shown to be under 8 px');
}

// ---------------------------------------------------------------------------------------------
// (8) SNAP FROM THE RAW POSITION; THE GRID IS THE FALLBACK. Precedence is wall > alignment > grid, per
// axis. Rounding to the grid FIRST moved the mover up to half a step before alignment measured — the
// reported drag aimed an edge 1.4" off a guide, the 1" grid made it 1.8", and a 1.5" pull missed.
// ---------------------------------------------------------------------------------------------
{
  const lines = { cross: [], long: [{ coord: 26.197, kind: 'side', srcId: 'ob' }] };
  const raw = { x: 322.3, y: 26.197 + 1.4 };
  const r = snapMover([{ x: raw.x, y: raw.y, w: 53.5, d: 41.7 }], raw, { bounds: { xMin: 0, xMax: 576, yMin: 0, yMax: 102 }, lines, pull: 1.5, grid: 1 });
  ok(r.by.y === 'align' && near(raw.y + r.dy, 26.197, 1e-6), `y snaps to the guide from the raw position (landed ${(raw.y + r.dy).toFixed(3)})`);
  ok(r.by.x === 'grid' && near(raw.x + r.dx, 322), `x, with nothing to align to, falls back to the grid (${raw.x + r.dx})`);
  // PROOF IT CAN FAIL: grid first, then align — the old order — misses the same drag.
  const gy = Math.round(raw.y), first = alignToGuides([{ x: 322, y: gy, w: 53.5, d: 41.7 }], lines, 1.5);
  ok(first.hitY === null, `known-bad (grid first) was NOT shown to miss (grid put the edge ${(gy - 26.197).toFixed(2)}" away)`);
  // A wall owns its axis over a guide.
  const w = snapMover([{ x: 1, y: 40, w: 20, d: 10 }], { x: 1, y: 40 }, { bounds: { xMin: 0, xMax: 576, yMin: 0, yMax: 102 }, lines: { cross: [{ coord: 2.5, kind: 'nose' }], long: [] }, wallSens: 3, pull: 3, grid: 1 });
  ok(w.by.x === 'wall' && near(1 + w.dx, 0), `a wall outranks a guide on its axis (x landed ${1 + w.dx}, by ${w.by.x})`);
}

// ---------------------------------------------------------------------------------------------
// (9) THE WALL REACHES AT LEAST AS FAR AS ALIGNMENT — at every trailer length, zoom and setting.
// 0.7.883 floored the alignment pull (8 px) and left the wall raw: 3" is 5.5 px on a 53' trailer, the
// align floor reached 4.3", and the dense snap out-reached the specific one on long equipment. The
// ORDER is the property, not either floor — a floor right today re-inverts when someone tunes one of
// the two numbers — so both come from snapReach together and this sweeps the order itself.
// ---------------------------------------------------------------------------------------------
{
  let checked = 0, inverted = 0, oldInverted = 0, floors = true, offs = true;
  for (const len of [120, 312, 576, 636]) for (const px of [400, 960, 1400, 2400]) for (const zoom of [0.25, 0.5, 1, 2, 4, 8]) {
    const ppi = (px / len) * zoom;
    for (let wallIn = 0; wallIn <= 12; wallIn++) for (let alignIn = 0; alignIn <= 8; alignIn += 0.5) {
      const r = snapReach({ wallIn, alignIn, pxPerIn: ppi });
      checked++;
      if (wallIn > 0 && alignIn > 0 && r.wall < r.pull - 1e-9) inverted++;
      if (wallIn > 0 && (r.wall * ppi < WALL_MIN_PX - 1e-9 || r.wall < wallIn - 1e-9)) floors = false;
      if (alignIn > 0 && (r.pull * ppi < ALIGN_MIN_PX - 1e-9 || r.pull < alignIn - 1e-9)) floors = false;
      if ((wallIn === 0 && r.wall !== 0) || (alignIn === 0 && r.pull !== 0)) offs = false;
      // PROOF IT CAN FAIL: 0.7.883's composition — the wall raw, the pull floored.
      if (wallIn > 0 && alignIn > 0 && wallIn < effectivePull(alignIn, ppi) - 1e-9) oldInverted++;
    }
  }
  ok(!inverted, `the wall's reach is never shorter than alignment's (${inverted} inversions in ${checked} length/zoom/setting cases)`);
  ok(floors, `each reach is at least its setting and at least its screen floor (${WALL_MIN_PX} px wall, ${ALIGN_MIN_PX} px align)`);
  ok(offs, 'a setting of 0 turns a snap off — a floor never turns one on');
  ok(WALL_MIN_PX >= ALIGN_MIN_PX, 'and the floors themselves are in the same order');
  ok(oldInverted > 0, `known-bad (0.7.883: wall raw, pull floored) was NOT shown to invert (${oldInverted} cases)`);

  // The reported shape, end to end: a 53' trailer fit to 1200 px, default settings (wall 3", align
  // 1.5"). The piece sits 4" off the nose wall with a guide 3.5" further out. The wall must take it.
  const ppi = (1200 - 24) / 636, B = { xMin: 0, xMax: 636, yMin: 0, yMax: 98 };
  const lines = { cross: [{ coord: 7.5, kind: 'edge', srcId: 'nb' }], long: [] };
  const drag = (o) => snapMover([{ x: 4, y: 40, w: 48, d: 40 }], { x: 4, y: 40 }, { bounds: B, lines, grid: 1, ...o });
  const R = snapReach({ wallIn: 3, alignIn: 1.5, pxPerIn: ppi }), now = drag({ wallSens: R.wall, pull: R.pull });
  ok(now.by.x === 'wall' && near(4 + now.dx, 0), `on a 53' at fit, the piece 4" off the nose goes to the wall (landed ${4 + now.dx}, by ${now.by.x})`);
  const old = drag({ wallSens: 3, pull: effectivePull(1.5, ppi) });
  ok(old.by.x === 'align' && near(4 + old.dx, 7.5), `known-bad (0.7.883) was NOT shown to send it to the guide instead (landed ${4 + old.dx}, by ${old.by.x})`);

  // Structural: the canvas takes BOTH reaches from snapReach — no raw setting reaches snapMover.
  const { readFileSync } = await import('node:fs');
  const c = readFileSync(new URL('../js/render/canvas2d.js', import.meta.url), 'utf8');
  const call = c.slice(c.indexOf('function floorSnaps'), c.indexOf('function floorSnaps') + 900);
  ok(/snapReach\(/.test(call) && /wallSens: reach\.wall/.test(call) && /pull: reach\.pull/.test(call), 'the canvas passes snapReach\'s wall and pull, never a raw setting');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — one piece unchanged, L-shapes align on real edges, walls read extent, no deformation, no self-reference');
process.exit(fails ? 1 : 0);
