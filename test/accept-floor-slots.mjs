// accept-floor-slots.mjs — snap-to-stack on the FLOOR snaps flush to every side of a piece.
//
// Reported (0.7.881, diagnostics on a 48' flatbed): "snap to stack without stacking seems to snap only
// the top left of the currently held piece." It did. core/suggest.js floorSlots anchored the held
// piece's TOP-LEFT corner at three kinds of point only — the deck's nose/near corner, to the right of
// a piece with top edges level, and in front of it with left edges level. A piece could not snap flush
// to a neighbour's nose side or near side, nor line up on its far edge, and the cursor had to be
// down-and-right of that corner for the slot to catch.
//
// Now: every side of every piece, lined up with either end of that side, plus all four deck corners;
// and the slot the cursor is in is the one NEAREST it (slotAt), since flush slots on every side overlap.

import { suggestSlots, slotAt } from '../js/core/suggest.js';
import { footprintsOverlap } from '../js/core/geometry.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const near = (a, b) => Math.abs(a - b) < 1e-6;
const T = { id: 't', kind: 'flatbed', l: 576, w: 102, h: 108, margins: { nose: 0, tail: 0, side: 0 } };
const item = (id, l, w, h = 40) => ({ id, description: id, l, w, h, weight: 100, bearsLoad: false, canBeStacked: true });
const row = (it, x, y) => ({ item: it, placement: { itemId: it.id, x, y, z: 0, rot: 0 } });

console.log('floor slots');

// A 60x40 piece in the middle of the deck; the held piece is 50x30.
const P = row(item('P', 60, 40), 200, 30), held = item('H', 50, 30);
const slots = suggestSlots(held, 0, T, [P]).filter((s) => s.kind === 'floor');
const at = (x, y) => slots.some((s) => near(s.x, x) && near(s.y, y));

// 1. Every side, both alignments.
const want = {
  'tail side, near edges level': [260, 30], 'tail side, far edges level': [260, 40],
  'nose side, near edges level': [150, 30], 'nose side, far edges level': [150, 40],
  'far side, nose edges level': [200, 70], 'far side, tail edges level': [210, 70],
  'near side, nose edges level': [200, 0], 'near side, tail edges level': [210, 0],
};
for (const [name, [x, y]] of Object.entries(want)) ok(at(x, y), `a slot flush on the ${name} (${x}, ${y})`);
// …and all four deck corners.
for (const [x, y] of [[0, 0], [526, 0], [0, 72], [526, 72]]) ok(at(x, y), `a slot in the deck corner (${x}, ${y})`);
// PROOF IT CAN FAIL: the old anchors — deck nose/near corner, right-of with tops level, in-front-of
// with lefts level — had none of the nose-side or near-side slots.
{
  const old = [[0, 0], [260, 30], [200, 70]];
  const missing = Object.values(want).filter(([x, y]) => !old.some(([a, b]) => a === x && b === y));
  ok(missing.length === 6, `known-bad (top-left anchors) was NOT shown to miss six of the eight (${missing.length})`);
}

// 2. Nothing lands on cargo or past a wall.
ok(slots.every((s) => !footprintsOverlap({ x: s.x, y: s.y, w: 50, d: 30 }, { x: 200, y: 30, w: 60, d: 40 })), 'no slot overlaps the piece it is flush to');
ok(slots.every((s) => s.x >= -1e-9 && s.y >= -1e-9 && s.x + 50 <= 576 + 1e-9 && s.y + 30 <= 102 + 1e-9), 'no slot crosses a wall');

// 3. The slot taken is the one NEAREST the cursor, not the first in the list.
{
  // Cursor beside P's nose side at y = 58: inside BOTH nose-side slots (y 30..60 and y 40..70), and
  // nearer the far-aligned one's centre (55) than the near-aligned one's (45).
  const s = slotAt(slots, 50, 30, 175, 58);
  ok(s && near(s.x, 150) && near(s.y, 40), `the nearer slot wins (got ${s && [s.x, s.y]})`);
  const s2 = slotAt(slots, 50, 30, 175, 42);
  ok(s2 && near(s2.x, 150) && near(s2.y, 30), `and at y = 42 the other one does (got ${s2 && [s2.x, s2.y]})`);
  // PROOF IT CAN FAIL: "the first slot containing the cursor" — the old rule, over a list sorted by
  // (z, y, x) — takes the near-aligned slot at y = 58 too.
  const first = slots.find((sl) => 175 >= sl.x && 175 <= sl.x + 50 && 58 >= sl.y && 58 <= sl.y + 30);
  ok(first && near(first.y, 30), `known-bad (first in list) was NOT shown to pick differently (${first && [first.x, first.y]})`);
}

// 4. A stack still outranks the floor beneath it.
{
  const base = { ...item('B', 60, 40), bearsLoad: true };
  const all = suggestSlots(held, 0, T, [row(base, 200, 30)]);
  const s = slotAt(all, 50, 30, 220, 45); // over the base's top face
  ok(s && s.kind === 'onTop', `over a load-bearing piece, its top wins over any floor slot (${s?.kind})`);
}

// 5. THE HINTS ARE THE SNAP. The canvas draws slot hints only when Snap to stack is on — with it off
//    nothing snaps to them, and drawing them promised a snap that never came — and draws them from the
//    same list the snap chooses from, nearest first, so a capped list cannot hide the slot about to be
//    taken. Structural, because the drawing is DOM code.
{
  const { readFileSync } = await import('node:fs');
  const c = readFileSync(new URL('../js/render/canvas2d.js', import.meta.url), 'utf8');
  const block = c.slice(c.indexOf('// SLOT HINTS'), c.indexOf('// snap preview: the slot the piece will lock into'));
  ok(/getSnapStack\(\)/.test(block.split('\n').find((l) => /if \(drag && drag\.hover/.test(l)) || ''), 'slot hints are drawn only while Snap to stack is on');
  ok(/\.sort\(\(a, b\) => dist\(a\) - dist\(b\)\)/.test(block) && /shown\.slice\(0, 48\)/.test(block), 'nearest first, then capped — the cap never hides the slot about to be taken');
  ok(/slotUnderCursor\(item, drag\.rot, raw\.gx, raw\.gy, suggestions\)/.test(c), 'and the snap chooses from that same list');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — flush on every side, both alignments, deck corners; nearest slot wins; stacks outrank the floor');
process.exit(fails ? 1 : 0);
