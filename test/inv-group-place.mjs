// inv-group-place.mjs — a moved GROUP is held to the same standard as a moved PIECE.
//
// WHAT WAS WRONG. A box-selection moves rigidly: every member keeps its offset from the base, ddz
// included. The validity check it shipped with (`stackFits` in canvas2d) tested bounds and collision
// per member and stopped there. It never called supportAt, canStack or passesStability — all of
// which `computeDrop` has always called for a single piece above the floor.
//
// The obvious guess about the consequence is wrong, and the wrong version was written here first.
// Pieces did not end up committed in mid-air: `state.place()` runs `settleInPlace()` on every write,
// which re-seats every piece on the truck bottom-up. A member dropped at a height nothing reaches
// silently FELL. What was actually broken was (a) the ghost drew the carried height and the commit
// wrote something else, so the preview lied, and (b) settleInPlace corrects z and checks nothing
// else, so the rules that are not about height — bearsLoad, maxWeightOnTop, stability — were never
// asked for a group at all.
//
// This file tests the RESOLVER, which is the thing that now answers those questions before the drop
// is accepted. Its job is to refuse a landing a single piece would be refused, whatever the commit
// path would go on to do about it.
//
// FIVE PROPERTIES, each with a known-bad input that IS shown to fail:
//
//   (1) SUPPORT IS CHECKED. A member above the floor whose support did not come along is refused
//       rather than accepted and quietly re-seated by the commit path; bounds-and-collision alone
//       accepts it, which is what the ghost was drawing.
//   (2) INTERNAL SUPPORT COUNTS. A member resting on ANOTHER MEMBER is supported at the
//       destination, because the group moves as one. Validating each piece against only the pieces
//       that stayed behind would refuse every multi-layer selection ever moved.
//   (3) RESEAT IS A NO-OP ON A SELF-SUPPORTED STACK. A column that carries its own supports lands
//       at the same heights either way. This is what makes reseat safe to default ON: it changes
//       nothing in the ordinary case and only bites where rigid would have floated a piece.
//   (4) THE GHOST IS THE COMMIT. `rows` comes back even when the landing is illegal, and it is the
//       same array either way — one resolution feeds the drawn ghost and the placement, so what an
//       operator sees land is what lands.
//   (5) A MEMBER CARRIED ON A MEMBER STAYS ABOVE IT — reseat never tucks a rider under its base.

import { resolveGroup } from '../js/core/group-place.js';
import { restingZ } from '../js/core/stacking.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

const TRUCK = { id: 't', kind: 'trailer', l: 600, w: 100, h: 110, margins: { nose: 0, tail: 0, side: 0 } };
const item = (id, l, w, h, extra = {}) => ({
  id, description: id, l, w, h, weight: 50, kind: 'carton',
  bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, keepUpright: false, ...extra,
});
const row = (it, x, y, z) => ({ item: it, placement: { itemId: it.id, x, y, z, rot: 0 } });
const mem = (it, ddx, ddy, ddz) => ({ itemId: it.id, item: it, rot: 0, tipped: false, ddx, ddy, ddz });

console.log('group placement');

// ---------------------------------------------------------------------------------------------
// (1) SUPPORT IS CHECKED — the reported defect, in miniature.
// A crate at the nose carries a carton. The selection is the CARTON plus a deck piece; the crate
// stays behind. Dragged to bare deck, the carton would ride at z = 19 with nothing under it.
// ---------------------------------------------------------------------------------------------
{
  const crate = item('crate', 40, 40, 19);
  const carton = item('carton', 20, 20, 12);
  const deckPiece = item('deck', 30, 30, 10);
  const others = [row(crate, 0, 0, 0)];                       // the crate stays where it is
  const members = [mem(deckPiece, 0, 0, 0), mem(carton, 5, 5, 19)];

  const r = resolveGroup({ members, truck: TRUCK, others, at: { x: 300, y: 20 }, reseat: false });
  ok(!r.ok, `a member left without its support must be refused, got ok=${r.ok}`);
  // `why` is a refusal CODE now (core/placement-check.js), shared with the single-piece drop; it was
  // free text ('nothing underneath') that nothing in the app read.
  ok(r.why === 'floating', `and must say why, got '${r.why}'`);
  ok(r.failed === 'carton', `naming the piece that failed, got '${r.failed}'`);

  // PROOF IT CAN FAIL: bounds + collision alone — the old rule — accepts this landing, which is
  // what let the ghost promise a height the commit path then silently changed.
  const cartonRow = r.rows.find((q) => q.itemId === 'carton');
  ok(cartonRow.z === 19, `the rigid landing really is at height (z=${cartonRow.z}), not already on the deck`);
  const clearOfEverything = ![...others].some((o) =>
    Math.abs(o.placement.z + o.item.h - cartonRow.z) < 0.5
    && o.placement.x < cartonRow.x + 20 && o.placement.x + 40 > cartonRow.x);
  ok(clearOfEverything,
    'known-bad input (bounds+collision only) was NOT shown to accept a floating piece — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// (2) INTERNAL SUPPORT COUNTS — the group moves as one, so a member may rest on a member.
// ---------------------------------------------------------------------------------------------
{
  const base = item('base', 40, 40, 20);
  const top = item('top', 40, 40, 12);
  const members = [mem(base, 0, 0, 0), mem(top, 0, 0, 20)];
  const r = resolveGroup({ members, truck: TRUCK, others: [], at: { x: 100, y: 20 }, reseat: false });
  ok(r.ok, `a member resting on another member must be supported at the destination — got '${r.why}'`);
  ok(r.rows.find((q) => q.itemId === 'top').z === 20, 'and keeps its height');

  // PROOF IT CAN FAIL: validate `top` against only the pieces that stayed behind (none) and it has
  // nothing under it — which would refuse every multi-layer selection ever moved.
  const withoutSiblings = resolveGroup({ members: [mem(top, 0, 0, 20)], truck: TRUCK, others: [],
    at: { x: 100, y: 20 }, reseat: false });
  ok(!withoutSiblings.ok,
    'known-bad input (siblings excluded from the world) was NOT shown to refuse — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// (3) RESEAT IS A NO-OP ON A SELF-SUPPORTED STACK, and rescues the case rigid cannot place.
// ---------------------------------------------------------------------------------------------
{
  const a = item('a', 40, 40, 20), b = item('b', 40, 40, 15), c = item('c', 40, 40, 10);
  const members = [mem(a, 0, 0, 0), mem(b, 0, 0, 20), mem(c, 0, 0, 35)];
  const rigid = resolveGroup({ members, truck: TRUCK, others: [], at: { x: 200, y: 30 }, reseat: false });
  const seat = resolveGroup({ members, truck: TRUCK, others: [], at: { x: 200, y: 30 }, reseat: true });
  ok(rigid.ok && seat.ok, 'a self-supported column is legal either way');
  const zs = (r) => r.rows.slice().sort((p, q) => p.itemId < q.itemId ? -1 : 1).map((q) => q.z);
  ok(JSON.stringify(zs(rigid)) === JSON.stringify(zs(seat)),
    `reseat must not move a self-supported column: rigid ${JSON.stringify(zs(rigid))} vs reseat ${JSON.stringify(zs(seat))}`);

  // ...and the case from (1) becomes placeable, at a height that is actually held up.
  const crate = item('crate', 40, 40, 19), carton = item('carton', 20, 20, 12), deck = item('deck', 30, 30, 10);
  const mem2 = [mem(deck, 0, 0, 0), mem(carton, 5, 5, 19)];
  const others = [row(crate, 0, 0, 0)];
  const rescued = resolveGroup({ members: mem2, truck: TRUCK, others, at: { x: 300, y: 20 }, reseat: true });
  ok(rescued.ok, `reseat must find a legal landing where rigid could not — got '${rescued.why}'`);
  const cz = rescued.rows.find((q) => q.itemId === 'carton').z;
  ok(cz === 0 || cz === 10, `the carton settles onto the deck or onto its travelling companion, got z=${cz}`);
  ok(cz !== 19, 'and specifically NOT at the height it was carried at');
}

// ---------------------------------------------------------------------------------------------
// (4) THE GHOST IS THE COMMIT — rows come back on a refusal too, and are the same resolution.
// ---------------------------------------------------------------------------------------------
{
  const big = item('big', 80, 80, 20);
  const r = resolveGroup({ members: [mem(big, 0, 0, 0)], truck: TRUCK, others: [],
    at: { x: 590, y: 20 }, reseat: false });          // hangs off the tail
  ok(!r.ok, 'a piece past the tail wall is refused');
  ok(Array.isArray(r.rows) && r.rows.length === 1,
    'an illegal landing still returns rows — the ghost has to be drawn somewhere');
  ok(r.rows[0].x === 590, 'and at the position the operator is actually aiming at');

  // A no-op input must not throw or invent rows.
  const empty = resolveGroup({ members: [], truck: TRUCK, others: [], at: { x: 0, y: 0 } });
  ok(empty.ok && empty.rows.length === 0, 'an empty selection resolves to nothing, legally');
}

// ---------------------------------------------------------------------------------------------
// (5) A MEMBER CARRIED ON A MEMBER STAYS ABOVE IT. restingZ tucks a piece under an overhang, which
// is right for one piece and wrong for a group: a crate+carton column dropped so the crate perches
// half on a neighbour re-seated the carton UNDER its own crate, onto the floor. The drop was refused
// either way — but the ghost drew the carton beneath the crate and the reason read "spans a 45 in
// top and an 18 in top", the 18 being the carton that rode on top. Found driving the real UI.
// ---------------------------------------------------------------------------------------------
{
  const crate = item('crate', 48, 40, 45), box = item('box', 24, 20, 18), nbr = item('nbr', 48, 40, 45);
  const members = [mem(crate, 0, 0, 0), mem(box, 2, 2, 45)];
  const others = [row(nbr, 300, 0, 0)];
  const r = resolveGroup({ members, truck: TRUCK, others, at: { x: 274, y: 0 }, reseat: true });
  const zOf = (id) => r.rows.find((q) => q.itemId === id).z;
  ok(zOf('crate') === 45 && zOf('box') === 90, `the box stays on its crate: crate@${zOf('crate')} box@${zOf('box')}`);
  ok(!r.ok && r.why === 'overhang', `and the refusal is the crate's overhang, not uneven tops — got '${r.why}'`);
  // PROOF IT CAN FAIL: restingZ alone, against the resolved crate, tucks the box under it.
  const world = [...others, row(crate, 274, 0, 45)];
  ok(restingZ(box, 0, 276, 2, world) === 0, 'known-bad (plain restingZ) was NOT shown to tuck the box under its crate');
  // ...and a landing where the box really belongs on something lower is unchanged: (3) above.
}

// ---------------------------------------------------------------------------------------------
// Stacking permissions travel too: a no-stack lid cannot carry a member, wherever the group lands.
// ---------------------------------------------------------------------------------------------
{
  const lid = item('lid', 40, 40, 20, { bearsLoad: false });
  const onTop = item('onTop', 40, 40, 10);
  const r = resolveGroup({ members: [mem(lid, 0, 0, 0), mem(onTop, 0, 0, 20)], truck: TRUCK,
    others: [], at: { x: 100, y: 20 }, reseat: false });
  // More specific than the old 'cannot stack there': it names WHICH load-bearing rule refused.
  ok(!r.ok && r.why === 'baseNoLoad', `a non-load-bearing member must refuse its rider, got '${r.why}'`);
  ok(r.failed === 'onTop', `naming the rider, got '${r.failed}'`);
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — groups are held to the piece standard, internal support counts, reseat is a no-op when it should be');
process.exit(fails ? 1 : 0);
