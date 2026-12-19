// inv-callout-alloc.mjs — the report's badge allocation rules.
//
// WHAT THIS GUARDS
// The load report draws the same trailer from two opposite corners. Those pictures are ONE document,
// so a piece must be badged exactly once across the pair, and the legend must account for every
// piece whether or not it got a badge. Four properties, each of which fails silently and looks fine
// on a screenshot:
//
//   ONE BADGE PER PIECE. Allocate per view instead of per report and a piece visible from both
//   corners gets two different numbers, or the same number twice, and the legend can't say where to
//   look. It also doubles the leaders per view, which is what pushed the first design past its band
//   capacity.
//
//   EVERY PIECE IS ACCOUNTED FOR. The allocator's per-piece output must cover the input exactly once
//   — a piece is on a face, on a card, ghosted, or explicitly unplaceable, and never two of those and
//   never none. The report no longer prints this as a 36-row index (a letter on the face replaced the
//   badge number, so there is nothing to decode), but the allocator still has to be able to say where
//   every piece went, and a silent omission here is a piece that vanishes from the drawing.
//
//   NO OVERFLOW WHEN IT FITS. A badge pushed off the canvas edge is a silently missing label. The
//   packer's first version only marched forward and reported overflow with two thirds of its slots
//   still free; the backward repair pass is what makes "fits" mean fits.
//
//   NO REORDERING WITHIN A BAND. Leaders can only avoid crossing each other if the labels stay in
//   the same order as their anchors. Sort once, allocate monotonically, never swap.

import { allocateCallouts, packSlots, bandCapacity, MIN_VISIBLE_PX } from '../js/core/callout-alloc.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

const BAND = { t0: 0, t1: 100, pitch: 10 };
const band = (o = {}) => ({ ...BAND, ...o });

console.log('callout allocation');

// ---------------------------------------------------------------- packSlots
{
  ok(packSlots(band(), []).length === 0, 'empty input should give empty output');

  // fits: order preserved, min gap kept, inside the band
  const t = packSlots(band(), [5, 6, 7, 8]);
  ok(t.join() === '5,15,25,35', `crowded run should spread to the pitch, got ${t}`);

  // exactly at capacity: capacity says 11 for [0,100] pitch 10
  ok(bandCapacity(band()) === 11, `capacity should be 11, got ${bandCapacity(band())}`);
  const full = packSlots(band(), Array.from({ length: 11 }, () => 100));   // all want the far end
  ok(full.every((v) => v >= -1e-9 && v <= 100 + 1e-9), `a full band must stay inside it, got ${full}`);
  for (let i = 1; i < full.length; i++) ok(full[i] - full[i - 1] >= 10 - 1e-9, 'labels must keep the pitch');

  // the exact failure the forward-only packer had: a run bunched at the far end
  const bunched = packSlots(band({ t0: 0, t1: 30 }), [25, 26, 27, 28]);
  ok(bunched.every((v) => v <= 30 + 1e-9), `bunched run must be pulled back inside, got ${bunched}`);
  ok(bunched.join() === '0,10,20,30', `expected an exact pack, got ${bunched}`);

  // monotonicity: output order always matches input order
  const mono = packSlots(band(), [1, 2, 3, 60, 61, 95]);
  for (let i = 1; i < mono.length; i++) ok(mono[i] > mono[i - 1], `packing must never reorder, got ${mono}`);

  // proof it can FAIL: a forward-only pack of the same bunched run runs off the end
  const forwardOnly = (b, d) => d.reduce((acc, x, i) => (acc.push(i ? Math.max(acc[i - 1] + b.pitch, x) : x), acc), []);
  ok(Math.max(...forwardOnly(band({ t0: 0, t1: 30 }), [25, 26, 27, 28])) > 30,
    'known-bad input (forward-only packing) was NOT shown to overflow — this test cannot fail');
}

// ---------------------------------------------------------------- allocateCallouts
/** A view where every piece is reachable at both bands, and nothing fits on its own face. */
const mkView = (key, visible, over = {}) => ({
  key, label: key,
  visible,
  fitsOnFace: visible.map(() => false),
  bands: { near: band(), far: band() },
  reach: visible.map((v, i) => ({
    near: { ok: v >= MIN_VISIBLE_PX, q: i * 3, exit: 10 },
    far: { ok: v >= MIN_VISIBLE_PX, q: i * 3, exit: 10 },
  })),
  depthRank: visible.map((_, i) => i),
  ...over,
});
const pieces = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i }));

{
  // one badge per piece, across the pair
  const A = mkView('A', [100, 50, 0, 80]);
  const B = mkView('B', [20, 90, 0, 10]);
  const r = allocateCallouts({ pieces: pieces(4), views: [A, B] });
  const count = new Array(4).fill(0);
  r.perView.forEach((v) => { v.onFace.forEach((i) => count[i]++); v.leaders.forEach((L) => { if (!L.key) count[L.i]++; }); });
  ok(count[0] === 1 && count[1] === 1 && count[3] === 1, `visible pieces must be badged exactly once, got ${count}`);
  ok(count[2] === 0, 'a piece invisible in both views must not be badged');

  // ownership goes to the larger visible area
  const inA = new Set([...r.perView[0].onFace, ...r.perView[0].leaders.map((L) => L.i)]);
  const inB = new Set([...r.perView[1].onFace, ...r.perView[1].leaders.map((L) => L.i)]);
  ok(inA.has(0), 'piece 0 (100 vs 20) should be owned by A');
  ok(inB.has(1), 'piece 1 (50 vs 90) should be owned by B');
  ok(inA.has(3), 'piece 3 (80 vs 10) should be owned by A');

  // never-visible -> ghost, in exactly one view, and never badged
  ok(r.never.join() === '2', `never-visible should be [2], got ${r.never}`);
  const ghosts = r.perView.flatMap((v) => v.ghosts);
  ok(ghosts.join() === '2' , `piece 2 should be ghosted exactly once, got ${ghosts}`);

  // accounting: one entry per piece, in order, each saying what happened to it
  ok(r.legend.length === 4, `the allocator must account for every piece, got ${r.legend.length} of 4`);
  ok(r.legend.every((row, i) => row.i === i && row.n === i + 1), 'entries must be piece-ordered and 1-based');
  ok(r.legend[2].mode === 'ghost', `the never-visible piece should read as a ghost, got "${r.legend[2].mode}"`);
  ok(r.legend.filter((x) => x.view).length === 4, 'every entry should name the view it landed in (ghosts included)');
}

{
  // ties go to view order
  const r = allocateCallouts({ pieces: pieces(1), views: [mkView('A', [50]), mkView('B', [50])] });
  ok(r.perView[0].leaders.length === 1 && r.perView[1].leaders.length === 0, 'a tie should go to the first view');
}

{
  // TRANSFER: the owner can't place it, the other view can. Still exactly one badge.
  const A = mkView('A', [100, 100]);
  A.reach = A.reach.map(() => ({ near: { ok: false }, far: { ok: false } }));   // A can reach nothing
  const B = mkView('B', [50, 90]);
  const r = allocateCallouts({ pieces: pieces(2), views: [A, B] });
  ok(r.unplaceable.length === 0, `both pieces should transfer to B, got unplaceable ${r.unplaceable}`);
  ok(r.perView[1].leaders.length === 2, `B should carry both leaders, got ${r.perView[1].leaders.length}`);
  ok(r.legend.every((x) => x.view === 'B'), 'the legend must point at the view that actually shows the badge');

  // a piece the other view cannot even SEE has nowhere to transfer to
  const Bblind = mkView('B', [5, 90]);
  const r3 = allocateCallouts({ pieces: pieces(2), views: [A, Bblind] });
  ok(r3.unplaceable.join() === '0', `a piece invisible in the fallback view must be unplaceable, got ${r3.unplaceable}`);
  ok(r3.legend[0].mode === 'unlabelled' && r3.legend[0].view === null, 'and must still have a legend row');

  // and with nowhere to go at all, the piece is unplaceable — NOT silently dropped from the legend
  const B2 = mkView('B', [50, 90]);
  B2.reach = B2.reach.map(() => ({ near: { ok: false }, far: { ok: false } }));
  const r2 = allocateCallouts({ pieces: pieces(2), views: [A, B2] });
  ok(r2.unplaceable.length === 2, `both should be unplaceable, got ${r2.unplaceable}`);
  ok(r2.legend.length === 2 && r2.legend.every((x) => x.mode === 'unlabelled' && x.view === null),
    'an unplaceable piece still needs a legend row saying it has no label');
}

{
  // BAND CAPACITY: more pieces than slots must spill to the other band, then become unplaceable —
  // never overflow. A label off the canvas edge is a silently missing label.
  const tiny = { t0: 0, t1: 20, pitch: 10 };            // capacity 3
  const A = mkView('A', Array(10).fill(50));
  A.bands = { near: tiny, far: tiny };
  A.reach = Array.from({ length: 10 }, (_, i) => ({ near: { ok: true, q: i * 3, exit: 5 }, far: { ok: true, q: i * 3, exit: 5 } }));
  const B = mkView('B', Array(10).fill(0));
  const r = allocateCallouts({ pieces: pieces(10), views: [A, B] });
  const placed = r.perView[0].leaders;
  ok(placed.length === 6, `two bands of 3 hold 6, got ${placed.length}`);
  ok(r.unplaceable.length === 4, `the other 4 must be unplaceable, not overflowed (got ${r.unplaceable.length})`);
  for (const bn of ['near', 'far']) {
    const ts = placed.filter((L) => L.band === bn).map((L) => L.t);
    ok(ts.every((t) => t >= tiny.t0 - 1e-9 && t <= tiny.t1 + 1e-9), `${bn}: every slot inside the band, got ${ts}`);
  }
  // proof it can FAIL: without a capacity check all ten would be handed to the packer
  ok(10 > bandCapacity(tiny) * 2, 'the fixture must genuinely exceed both bands, or this proves nothing');
}

{
  // within a band, slot order follows anchor order — the crossing-free guarantee
  const A = mkView('A', [10, 10, 10, 10, 10]);
  A.reach = [4, 0, 3, 1, 2].map((q) => ({ near: { ok: true, q: q * 20, exit: 1 }, far: { ok: false } }));
  const r = allocateCallouts({ pieces: pieces(5), views: [A, mkView('B', [0, 0, 0, 0, 0])] });
  const near = r.perView[0].leaders.filter((L) => L.band === 'near');
  const byQ = near.slice().sort((a, b) => A.reach[a.i].near.q - A.reach[b.i].near.q);
  const byT = near.slice().sort((a, b) => a.t - b.t);
  ok(byQ.map((L) => L.i).join() === byT.map((L) => L.i).join(),
    'slot order must match anchor order along the band, or leaders cross');
}

{
  // legend completeness under load: 36 pieces, mixed visibility, must still be 36 rows exactly once
  const n = 36;
  const va = Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 0 : 40 + i));
  const vb = Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 0 : 30 + i));
  const r = allocateCallouts({ pieces: pieces(n), views: [mkView('A', va), mkView('B', vb)] });
  ok(r.legend.length === n, `legend row count must equal piece count (${n}), got ${r.legend.length}`);
  const ids = new Set(r.legend.map((x) => x.i));
  ok(ids.size === n, 'every piece must appear exactly once in the legend');
  const seen = new Array(n).fill(0);
  // Key cards are excluded: they annotate a face that is already badged, so they are not a second
  // identity. See inv-group-key-cards.mjs, which owns that rule.
  r.perView.forEach((v) => { v.onFace.forEach((i) => seen[i]++); v.leaders.forEach((L) => { if (!L.key) seen[L.i]++; }); v.ghosts.forEach((i) => seen[i]++); });
  ok(seen.every((c) => c <= 1), `no piece may be marked in two views, got ${seen.filter((c) => c > 1).length} duplicates`);
  const neverBoth = va.map((a, i) => a < MIN_VISIBLE_PX && vb[i] < MIN_VISIBLE_PX);
  ok(r.never.length === neverBoth.filter(Boolean).length, 'the ghost set must be exactly the hidden-in-both set');

  // proof it can FAIL: allocating per view independently double-counts
  const perViewIndependent = seen.map((_, i) => (va[i] >= MIN_VISIBLE_PX ? 1 : 0) + (vb[i] >= MIN_VISIBLE_PX ? 1 : 0));
  ok(perViewIndependent.some((c) => c > 1),
    'known-bad input (independent per-view allocation) was NOT shown to double-badge — this test cannot fail');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — one badge per piece, complete legend, no overflow, no reordering');
process.exit(fails ? 1 : 0);
