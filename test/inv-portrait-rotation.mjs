// Invariant — render/floor.js's portrait orientation is a TRUE 90° rotation of a footprint, never an
// axis transpose (x↔y swap). A transpose has determinant −1 (a reflection): it silently mirrors
// driver-side ↔ curb-side, so the printed poster would disagree with the edit view about which wall a
// piece sits against. This is the exact historical bug floor.js's own header comment (lines 49-52)
// warns against; this file turns that comment into something that fires if it ever regresses.
//
// Why the fixture MUST be width-asymmetric (not just non-square): a piece centered on the width axis
// (y + d/2 === truck.w/2) produces the SAME x under a true rotation and under a naive transpose — the
// two formulas only disagree off-center. Proven below: with y=5,d=8 in a 96"-wide truck, true rotation
// puts the piece at x=83 (hard against the far wall); a transpose would leave it at x=5 (against the
// near wall). A centered fixture (e.g. y=44,d=8) would make this invariant vacuous — it would pass on
// EITHER implementation. Never use a centered fixture here.
import { renderFloor } from '../js/render/floor.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// A minimal, hand-built crew-report model — bypasses buildCrewReport()'s full plan/state machinery,
// which renderFloor doesn't need (it only reads model.truck and model.poster.footprints).
const L = 200, W = 96; // truck length × width — deliberately unequal so port/landscape can't be confused
const FP = { id: 'A', x: 10, y: 5, w: 20, d: 8, seqNum: 1, stackHeight: 1, hatch: 'diag', houseRef: 'A1', swatch: { color: '#8896a6' } };
const model = { truck: { l: L, w: W }, poster: { footprints: [FP] } };

// The opaque white base rect (`fill="#fff"`) is drawn first per footprint, before the color tint/hatch/
// border layers, and its x/y/width/height are the same b.x/b.y/b.w/b.h every other layer uses — the
// simplest unambiguous anchor to pull out of the SVG without depending on hatch/tint internals.
const RECT_RE = /<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)" fill="#fff"\/>/;
function extractRect(svg) {
  const m = RECT_RE.exec(svg);
  return m ? { x: +m[1], y: +m[2], w: +m[3], h: +m[4] } : null;
}

// True 90° CW rotation, hand-derived from geometry.js's own documented formula (its header comment,
// not its code, so this isn't just re-running the function under test against itself):
// "(x,y) → (W-(y+d), x)" and w/d swap. L/W here are the truck's length/width, matching rotateRectCW's
// (r, k, L, W) contract.
const trueRotate = (f, l, w) => ({ x: w - (f.y + f.d), y: f.x, w: f.d, h: f.w });
// The historical bug: a bare axis transpose, no reflection term.
const naiveTranspose = (f) => ({ x: f.y, y: f.x, w: f.d, h: f.w });

const expected = trueRotate(FP, L, W);
const bad = naiveTranspose(FP);

// Sanity: for this fixture the two formulas must actually disagree (else the fixture is accidentally
// centered and the whole invariant would be vacuous — see header comment).
ok(expected.x !== bad.x, `fixture is width-asymmetric enough to distinguish rotation from transpose (true x=${expected.x}, transpose x=${bad.x})`);

const matches = (r, exp) => !!r && r.x === exp.x && r.y === exp.y && r.w === exp.w && r.h === exp.h;

// --- proof it can FAIL: the historical mirror bug would NOT satisfy this check ---
ok(!matches(bad, expected), `a naive transpose is correctly rejected as NOT a true rotation (got x=${bad.x}, expected x=${expected.x})`);

// --- proof it can PASS: the real renderFloor(), portrait orientation, matches the true rotation ---
{
  const svg = renderFloor(model, { orient: 'portrait' });
  const rect = extractRect(svg);
  ok(!!rect, 'portrait SVG contains the expected footprint rect');
  ok(matches(rect, expected), `portrait footprint is a true rotation, not a mirror (got ${JSON.stringify(rect)}, expected ${JSON.stringify(expected)})`);
}

// --- landscape is the reference frame (k=0): footprint drawn at its raw x/y/w/d, unrotated ---
{
  const svg = renderFloor(model, { orient: 'landscape' });
  const rect = extractRect(svg);
  ok(matches(rect, { x: FP.x, y: FP.y, w: FP.w, h: FP.d }), `landscape footprint is unrotated (got ${JSON.stringify(rect)})`);
}

console.log(`\ninv-portrait-rotation: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
