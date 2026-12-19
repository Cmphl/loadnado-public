// Invariant — core/geometry.js's rotateRectCW (the one shared rotation used by BOTH the portrait
// floor poster and the iso vantage view — render/iso.js:324 calls it with k=0..3 for the four iso
// vantages) is a RIGID rotation at every quarter-turn, not merely an area-preserving transform. A
// same-area reflection (the historical axis-transpose mirror bug) would pass any check that only
// compares w*d before/after — this file compares full rect POSITION against an independent
// reimplementation transcribed from the function's own documented contract (its header comment, not
// its code), and separately proves a same-area reflection is correctly rejected.
import { rotateRectCW } from '../js/core/geometry.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// Width- AND length-asymmetric fixture (off-center on both axes) — a centered rect can't distinguish
// a true rotation from a reflection at every step (same reasoning as inv-portrait-rotation.mjs).
const L0 = 200, W0 = 96;
const RECT = { x: 10, y: 5, w: 20, d: 8 };

// Independent reference: transcribed directly from geometry.js's header comment — "A single CW
// quarter-turn maps (x,y) → (W-(y+d), x) and swaps w↔d" — plus the container L/W swap it also
// documents, applied k times. Written from the PROSE, not copied from the function body, so a bug
// that made the code diverge from its own documented contract would be caught.
function refStep(r, L, W) {
  return { x: W - (r.y + r.d), y: r.x, w: r.d, d: r.w, L: W, W: L };
}
function refRotate(r, k, L, W) {
  let cur = { ...r }, curL = L, curW = W;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) {
    const n = refStep(cur, curL, curW);
    cur = { x: n.x, y: n.y, w: n.w, d: n.d }; curL = n.L; curW = n.W;
  }
  return { ...cur, L: curL, W: curW };
}

// --- proof it can PASS: real rotateRectCW matches the independent reimplementation at every vantage ---
for (let k = 0; k <= 3; k++) {
  const real = rotateRectCW(RECT, k, L0, W0);
  const ref = refRotate(RECT, k, L0, W0);
  ok(real.x === ref.x && real.y === ref.y && real.w === ref.w && real.d === ref.d && real.L === ref.L && real.W === ref.W,
     `k=${k}: rotateRectCW matches the independently-derived rotation (got ${JSON.stringify(real)}, expected ${JSON.stringify(ref)})`);
}

// --- rigidity beyond area: a full 4-turn loop returns exactly to the start (closure of the group) ---
{
  let cur = { ...RECT }, curL = L0, curW = W0;
  for (let i = 0; i < 4; i++) { const r = rotateRectCW(cur, 1, curL, curW); cur = { x: r.x, y: r.y, w: r.w, d: r.d }; curL = r.L; curW = r.W; }
  ok(cur.x === RECT.x && cur.y === RECT.y && cur.w === RECT.w && cur.d === RECT.d, 'four consecutive quarter-turns return exactly to the original rect');
  ok(curL === L0 && curW === W0, 'four consecutive quarter-turns return exactly to the original container dims');
}

// --- direction is real: 90° CW and 270° CW must differ for an asymmetric fixture (not just k=0 vs k=2) ---
{
  const k1 = rotateRectCW(RECT, 1, L0, W0), k3 = rotateRectCW(RECT, 3, L0, W0);
  ok(k1.x !== k3.x || k1.y !== k3.y, `k=1 and k=3 land differently for an asymmetric rect (k1=${JSON.stringify(k1)}, k3=${JSON.stringify(k3)})`);
}

// --- proof it can FAIL: a same-area reflection (the historical mirror bug) must NOT be mistaken for
// a rotation — this is the "not just equal area" guard. ---
{
  // Naive axis transpose: swaps x<->y and w<->d with no W-(y+d) reflection correction — SAME area
  // (w*d unchanged) as the real rotation, but the wrong shape entirely.
  const decoy = { x: RECT.y, y: RECT.x, w: RECT.d, d: RECT.w };
  const real1 = rotateRectCW(RECT, 1, L0, W0);
  ok(decoy.w * decoy.d === real1.w * real1.d, 'sanity: the decoy reflection preserves area, same as the real rotation (so an area-only check could not tell them apart)');
  ok(decoy.x !== real1.x || decoy.y !== real1.y, `the decoy reflection is correctly distinguishable from the real rotation by POSITION (decoy=${JSON.stringify(decoy)}, real=${JSON.stringify(real1)})`);
}

console.log(`\ninv-vantage-footprint: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
