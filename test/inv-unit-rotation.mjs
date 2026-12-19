// Invariant — rotating a UNIT (a loaded pallet and the freight riding on it) is a TRUE 90° rotation
// of the whole rigid body, never an axis transpose. core/envelope.js's rotateRowsCW is the one place
// that answers "where does every member end up when this pallet turns", and it is what both the
// canvas hotkey (rotateUnit) and the carried-stack ghost (rotateStackRel) route through.
//
// Why this matters more here than for a lone box: a single rectangle looks IDENTICAL after a true
// rotation and after a transpose — both give you a w↔d swap at the same corner, so the bug is
// invisible on one piece. It only shows up once there is an ARRANGEMENT: a transpose has determinant
// −1, so it mirrors the pallet. A carton overhanging the driver side comes back overhanging the curb
// side, at the same time as the extents swap "correctly". Freight that has to face a given way (the
// forklift pockets, a labelled face, a door that must end up at the tail) is then loaded backwards
// while the plan looks right. This is the same class of defect inv-portrait-rotation.mjs guards on
// the printed poster, which regressed once already.
//
// The fixture MUST be asymmetric about BOTH diagonals, or the invariant is vacuous — see the
// self-check below, which fails the file if rotation and transpose ever agree on it.
import { rotateRowsCW, rotateOffsetCW, pieceRect, envelopeOf } from '../js/core/envelope.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// A pallet unit: a 48×40 deck, plus two cartons — one square-on the deck, one deliberately hung off
// the deck's far corner in BOTH axes. That second carton is what makes the fixture asymmetric about
// each diagonal, and it is also what stops the DECK from being flush against the envelope on every
// side (a member flush at both extremes lands in the same place under rotation and under transpose,
// which would make its half of the check vacuous).
const rows = [
  { item: { id: 'deck', l: 48, w: 40, h: 5.5 }, placement: { x: 100, y: 10, z: 0, rot: 0, tipped: false } },
  { item: { id: 'c1', l: 20, w: 16, h: 12 }, placement: { x: 102, y: 12, z: 5.5, rot: 0, tipped: false } },
  { item: { id: 'c2', l: 20, w: 16, h: 12 }, placement: { x: 132, y: 44, z: 5.5, rot: 0, tipped: false } },
];
const byId = (list, id) => list.find((r) => r.itemId === id);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const env = envelopeOf(rows);

// Hand-derived from geometry.js's DOCUMENTED formula, in envelope-local coordinates — deliberately
// not by calling rotateRectCW, so this isn't the function under test grading its own homework.
// A single CW quarter-turn inside a container L×W maps (x,y) → (W−(y+d), x) and swaps w↔d.
const trueRotate = (r) => {
  const lx = r.x - env.x, ly = r.y - env.y;
  return { x: env.x + (env.d - (ly + r.d)), y: env.y + lx, w: r.d, d: r.w };
};
// The historical bug shape: swap the axes and stop there. No reflection term.
const naiveTranspose = (r) => {
  const lx = r.x - env.x, ly = r.y - env.y;
  return { x: env.x + ly, y: env.y + lx, w: r.d, d: r.w };
};

const rectOf = (r) => pieceRect(r.item, r.placement);
const same = (a, b) => a && b && Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9
  && Math.abs(a.w - b.w) < 1e-9 && Math.abs(a.d - b.d) < 1e-9;

// --- fixture self-check: the two formulas must actually DISAGREE here, or nothing below proves
// anything. (A body symmetric about the main diagonal makes rotation and transpose identical.) ---
{
  const disagreements = rows.filter((r) => !same(trueRotate(rectOf(r)), naiveTranspose(rectOf(r))));
  ok(disagreements.length === rows.length,
    `fixture distinguishes rotation from transpose for every member (${disagreements.length}/${rows.length} disagree)`);
}

const turned = rotateRowsCW(rows, 1);
// Re-derive each turned member's rect the way every consumer will: through pieceRect on the NEW
// placement, so a wrong `rot` is caught as well as a wrong x/y.
const turnedRects = turned.map((t) => {
  const src = rows.find((r) => r.item.id === t.itemId);
  return { itemId: t.itemId, rect: pieceRect(src.item, { ...src.placement, x: t.x, y: t.y, rot: t.rot }) };
});

// --- proof it can FAIL: a transposed result is correctly NOT what we accept ---
for (const r of rows) {
  const bad = naiveTranspose(rectOf(r));
  const got = byId(turnedRects, r.item.id).rect;
  ok(!same(got, bad), `${r.item.id}: result is NOT the mirrored (transposed) position — transpose x=${bad.x}, got x=${got.x}`);
}

// --- proof it can PASS: every member lands exactly on the true-rotation position ---
for (const r of rows) {
  const want = trueRotate(rectOf(r));
  const got = byId(turnedRects, r.item.id).rect;
  ok(same(got, want), `${r.item.id}: true 90° CW position ${JSON.stringify(want)} (got ${JSON.stringify(got)})`);
}

// The body turns WHERE IT STANDS: the envelope keeps its min corner and swaps its extents.
{
  const env2 = envelopeOf(turned.map((t) => {
    const src = rows.find((r) => r.item.id === t.itemId);
    return { item: src.item, placement: { ...src.placement, x: t.x, y: t.y, rot: t.rot } };
  }));
  ok(Math.abs(env2.x - env.x) < 1e-9 && Math.abs(env2.y - env.y) < 1e-9, 'envelope min corner is preserved');
  ok(Math.abs(env2.w - env.d) < 1e-9 && Math.abs(env2.d - env.w) < 1e-9, 'envelope extents swap (w↔d)');
}

// Handedness check, independent of any formula: a true rotation preserves the SIGN of the cross
// product between two member offsets; a reflection flips it. This is the determinant test in the
// concrete — it would catch a mirror even if both formulas above were wrong in the same way.
{
  const c = (id) => { const t = byId(turnedRects, id).rect; return { x: t.x + t.w / 2, y: t.y + t.d / 2 }; };
  const c0 = (id) => { const r = rectOf(rows.find((q) => q.item.id === id)); return { x: r.x + r.w / 2, y: r.y + r.d / 2 }; };
  const cross = (a, b, o) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const before = cross(c0('c1'), c0('c2'), c0('deck'));
  const after = cross(c('c1'), c('c2'), c('deck'));
  ok(Math.abs(before) > 1e-9, 'fixture members are not collinear (handedness is measurable)');
  ok(Math.sign(before) === Math.sign(after), `handedness preserved — determinant +1, not a mirror (before ${before.toFixed(2)}, after ${after.toFixed(2)})`);
}

// Four quarter-turns is the identity — a rotation that isn't exactly 90° would drift here.
{
  let cur = rows;
  for (let i = 0; i < 4; i++) {
    const t = rotateRowsCW(cur, 1);
    cur = t.map((n) => {
      const src = cur.find((r) => r.item.id === n.itemId);
      return { item: src.item, placement: { ...src.placement, x: n.x, y: n.y, rot: n.rot } };
    });
  }
  const drift = rows.every((r) => same(rectOf(r), rectOf(cur.find((q) => q.item.id === r.item.id))));
  ok(drift, 'four quarter-turns return every member to its exact starting rect');
}

// k=0 is a no-op (callers pass it when a "rotation" resolves to none).
{
  const none = rotateRowsCW(rows, 0);
  ok(rows.every((r) => {
    const t = byId(none, r.item.id);
    return t.x === r.placement.x && t.y === r.placement.y && t.rot === r.placement.rot;
  }), 'k=0 leaves every member untouched');
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// THE POINT FORM MUST AGREE WITH THE ROW FORM. rotateOffsetCW turns a single coordinate through
// the same transform, and exists for the drag anchor: the offset from a selection's base member to
// the spot the operator grabbed is a POSITION ON THE LOAD, so it has to travel with the load or the
// freight jumps out from under the cursor the moment R is pressed mid-drag.
//
// It is guarded here rather than on its own because "agrees with rotateRowsCW" IS the requirement —
// there is nothing else for it to be right about. A point is the zero-size case of a rect
// (rotateRectCW's `W - (y + d)` collapses to `W - y`), so the check is that a member's own corner,
// carried through the point transform, lands on that member's corner after the row transform.
// ─────────────────────────────────────────────────────────────────────────────────────────────
{
  const turned = rotateRowsCW(rows, 1);
  let agreed = 0;
  for (const r of rows) {
    const before = rectOf(r);
    const after = byId(turned, r.item.id);
    const af = pieceRect(r.item, { x: after.x, y: after.y, rot: after.rot });
    // Under one CW quarter-turn the rect's TOP-LEFT corner becomes its TOP-RIGHT corner, so that is
    // where the point transform must put it. Getting this backwards is the transpose bug in point form.
    const p = rotateOffsetCW(rows, { x: before.x, y: before.y }, 1);
    ok(near(p.x, af.x + af.w) && near(p.y, af.y),
      `${r.item.id}: its corner must land on the rotated rect's corner — point ${p.x},${p.y} vs rect ${af.x + af.w},${af.y}`);
    agreed++;
  }
  ok(agreed === rows.length, 'every member checked');

  // PROOF IT CAN FAIL: drop the envelope re-origin (return rotatePointCW(pt.x, pt.y, ...) directly)
  // and the point turns about the truck origin instead of the body, so it leaves the load entirely.

  // Four quarter-turns is the identity for a point too — a near-90 turn drifts here.
  let q = { x: 17, y: 6 };
  let cur = rows;
  for (let i = 0; i < 4; i++) {
    q = rotateOffsetCW(cur, q, 1);
    const t = rotateRowsCW(cur, 1);
    cur = t.map((n) => {
      const src = cur.find((r) => r.item.id === n.itemId);
      return { item: src.item, placement: { ...src.placement, x: n.x, y: n.y, rot: n.rot } };
    });
  }
  ok(near(q.x, 17) && near(q.y, 6), `four quarter-turns return the grab point to itself, got ${q.x},${q.y}`);

  // A grab point INSIDE the envelope stays inside it. If it did not, the cursor would be holding
  // empty deck after a turn.
  const env = envelopeOf(rows);
  const inside = rotateOffsetCW(rows, { x: env.x + env.w * 0.25, y: env.y + env.d * 0.75 }, 1);
  const env2 = envelopeOf(rotateRowsCW(rows, 1).map((n) => {
    const src = rows.find((r) => r.item.id === n.itemId);
    return { item: src.item, placement: { ...src.placement, x: n.x, y: n.y, rot: n.rot } };
  }));
  ok(inside.x >= env2.x - 1e-9 && inside.x <= env2.x + env2.w + 1e-9
    && inside.y >= env2.y - 1e-9 && inside.y <= env2.y + env2.d + 1e-9,
    `a grab inside the load stays inside it: ${JSON.stringify(inside)} in ${JSON.stringify(env2)}`);

  // k=0 leaves it alone, matching the row form.
  const none = rotateOffsetCW(rows, { x: 17, y: 6 }, 0);
  ok(near(none.x, 17) && near(none.y, 6), 'k=0 leaves the grab point untouched');
}

console.log(`\ninv-unit-rotation: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
