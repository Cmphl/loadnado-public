// inv-group-key-cards.mjs — every group on the truck is NAMED ON THE PICTURE, not only in the key
// printed underneath it.
//
// A callout card began life as a fallback: the piece's face is too small to carry its letter, so the
// letter goes on a card beside the trailer instead. That rule alone decides nothing about groups —
// it is a property of individual faces — and on a real load it produced this:
//
//   53' dry van, 23 pieces, three groups (A Quandrel Petroleum, B Zafrin Oil, C Ashfold Vexley Chemical).
//   Every face big enough for a letter EXCEPT one half-hidden Zafrin Oil piece. Result: exactly ONE
//   card on the whole picture, reading "B Zafrin Oil", with A and C unnamed anywhere on the drawing.
//
// The printed key under the views was complete and correct, which is what made it read as a bug
// rather than as an absence: the picture had a key, the key had one entry, and nothing said why the
// other two groups were missing from it.
//
// THE RULE NOW, and the two halves that have to hold together:
//
//   (1) COVERAGE. Every group with at least one placeable, visible piece gets exactly one card
//       across the pair of views — never zero, never two. A group whose only card would be a
//       fallback already has it; the rest get a KEY card anchored to their most-visible piece.
//
//   (2) A KEY CARD IS ADDITIVE. It expands a letter that is already on the face, so it must not
//       suppress that letter — unlike a fallback card, which REPLACES it. The one-identity-per-piece
//       rule therefore counts on-face badges plus FALLBACK cards only. Get this wrong in either
//       direction and the fix eats the thing it was added to caption: suppress the face code and the
//       group is anonymous again, count the key card as a badge and the piece is labelled twice.
//
// Both halves are exercised below, each with a known-bad input that IS shown to fail.

import { allocateCallouts, MIN_VISIBLE_PX } from '../js/core/callout-alloc.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

const BAND = { t0: 0, t1: 200, pitch: 10 };
const mkView = (key, visible, fits) => ({
  key, label: key,
  visible,
  fitsOnFace: fits,
  bands: { near: { ...BAND }, far: { ...BAND } },
  reach: visible.map((v, i) => ({
    near: { ok: v >= MIN_VISIBLE_PX, q: i * 4, exit: 10 },
    far: { ok: v >= MIN_VISIBLE_PX, q: i * 4, exit: 12 },
  })),
  depthRank: visible.map((_, i) => i),
});

const cardsOf = (r) => r.perView.flatMap((v) => v.leaders);
const groupsCarded = (r, pieces) => {
  const m = new Map();
  for (const L of cardsOf(r)) {
    const g = pieces[L.i].code;
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
};

console.log('group key cards');

// ---------------------------------------------------------------------------------------------
// THE REPORTED LOAD, in miniature. Three groups; every face reads on itself except one piece of B.
// Under the fallback-only rule that is one card for three groups.
// ---------------------------------------------------------------------------------------------
{
  //            0    1    2    3    4    5
  const code = ['A', 'A', 'B', 'B', 'C', 'C'];
  const pieces = code.map((c, i) => ({ id: 'p' + i, code: c, group: { id: 'g' + c } }));
  const fitsA = [true, true, false, true, true, true];   // piece 2 (a B) is the only anonymous face
  const A = mkView('A', [400, 380, 30, 360, 340, 320], fitsA);
  const B = mkView('B', [40, 45, 25, 50, 42, 38], fitsA.map(() => false));

  const r = allocateCallouts({ pieces, views: [A, B] });
  const per = groupsCarded(r, pieces);

  ok([...per.values()].every((c) => c === 1), `each group must carry exactly one card, got ${JSON.stringify([...per])}`);
  ok(per.size === 3, `all three groups must be on the picture, got ${per.size}`);
  ok(cardsOf(r).length === 3, `three groups, three cards, got ${cardsOf(r).length}`);

  // the fallback card is still the one for piece 2, and it is NOT a key card
  const fallback = cardsOf(r).filter((L) => !L.key);
  ok(fallback.length === 1 && fallback[0].i === 2,
    `the only fallback card must be the face that cannot name itself, got ${JSON.stringify(fallback.map((L) => L.i))}`);

  // a key card is anchored to a piece that DOES read on its face — never to some piece's only label
  for (const L of cardsOf(r).filter((L) => L.key)) {
    const view = r.perView.findIndex((v) => v.leaders.includes(L));
    ok([A, B][view].fitsOnFace[L.i], `key card on piece ${L.i} must sit on a face that carries its own letter`);
  }

  // PROOF IT CAN FAIL: the fallback rule on its own — a card only where the face cannot hold a
  // letter — covers exactly one of the three groups on this very input.
  const fallbackOnly = new Set(fitsA.map((f, i) => (f ? null : code[i])).filter(Boolean));
  ok(fallbackOnly.size === 1,
    `known-bad input (fallback cards only) was NOT shown to leave groups unnamed — this test cannot fail`);
}

// ---------------------------------------------------------------------------------------------
// ADDITIVE, NOT SUBSTITUTIVE. A key card must leave its piece's on-face badge alone.
// ---------------------------------------------------------------------------------------------
{
  const code = ['A', 'A', 'B'];
  const pieces = code.map((c, i) => ({ id: 'p' + i, code: c, group: { id: 'g' + c } }));
  const fits = [true, true, true];
  const A = mkView('A', [300, 250, 200], fits);
  const B = mkView('B', [20, 18, 22], [false, false, false]);
  const r = allocateCallouts({ pieces, views: [A, B] });

  // every piece keeps exactly one IDENTITY — its face badge — and no piece is badged twice
  const identity = new Array(3).fill(0);
  r.perView.forEach((v) => {
    v.onFace.forEach((i) => identity[i]++);
    v.leaders.forEach((L) => { if (!L.key) identity[L.i]++; });
  });
  ok(identity.every((c) => c === 1), `each visible piece keeps exactly one identity, got ${identity}`);
  ok(r.badged === 3, `badged must count identities, not key cards, got ${r.badged}`);
  ok(r.keyCards === 2, `two groups with no fallback card means two key cards, got ${r.keyCards}`);

  // the legend still points at the FACE, not at where the group's key card landed
  for (const row of r.legend) ok(row.mode === 'badge', `legend mode for a face-labelled piece must stay 'badge', got '${row.mode}'`);

  // PROOF IT CAN FAIL: counting key cards as identities double-labels every group representative.
  const naive = new Array(3).fill(0);
  r.perView.forEach((v) => { v.onFace.forEach((i) => naive[i]++); v.leaders.forEach((L) => naive[L.i]++); });
  ok(naive.some((c) => c > 1),
    'known-bad input (key cards counted as badges) was NOT shown to double-count — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// A key card is a nicety; a fallback card is a piece's only name. Under band pressure the fallbacks
// must win, and a group that cannot be given a slot must not steal one.
// ---------------------------------------------------------------------------------------------
{
  const n = 8;
  const code = ['A', 'A', 'A', 'A', 'B', 'C', 'D', 'E'];
  const pieces = code.map((c, i) => ({ id: 'p' + i, code: c, group: { id: 'g' + c } }));
  // pieces 0-3 cannot name themselves; 4-7 can
  const fits = [false, false, false, false, true, true, true, true];
  const tiny = { t0: 0, t1: 10, pitch: 10 };            // capacity 2 per band, 4 per view
  const A = mkView('A', [200, 200, 200, 200, 180, 170, 160, 150], fits);
  A.bands = { near: { ...tiny }, far: { ...tiny } };
  const B = mkView('B', new Array(n).fill(0), new Array(n).fill(false));
  const r = allocateCallouts({ pieces, views: [A, B] });

  const fb = cardsOf(r).filter((L) => !L.key);
  ok(fb.length === 4, `all four anonymous faces must get their fallback card first, got ${fb.length}`);
  ok(cardsOf(r).length === 4, `a full band must not overflow for key cards, got ${cardsOf(r).length}`);
  ok(r.keyCards === 0, `no slots left, so no key cards, got ${r.keyCards}`);

  // PROOF IT CAN FAIL: the fixture must genuinely have more groups wanting cards than slots.
  ok(new Set(code).size > 4, 'the fixture must genuinely exceed the band capacity, or this proves nothing');
}

// ---------------------------------------------------------------------------------------------
// A group with nothing visible has nothing to point at, and must not invent a card.
// ---------------------------------------------------------------------------------------------
{
  const code = ['A', 'B'];
  const pieces = code.map((c, i) => ({ id: 'p' + i, code: c, group: { id: 'g' + c } }));
  const A = mkView('A', [300, 0], [true, false]);
  const B = mkView('B', [0, 0], [false, false]);
  const r = allocateCallouts({ pieces, views: [A, B] });
  const per = groupsCarded(r, pieces);
  ok(!per.has('B'), 'a group invisible in both views must not get a card');
  ok(per.get('A') === 1, `the visible group still gets its one card, got ${per.get('A')}`);
  ok(r.never.includes(1), 'the invisible piece must still be accounted for as never-visible');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — one card per group, additive to the face badge, fallbacks first under pressure');
process.exit(fails ? 1 : 0);
