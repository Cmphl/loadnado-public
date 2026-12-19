// Acceptance — isoSpan() is the SAME projected-extent formula the live isometric pane fits to.
//
// It exists so the printable 3D snapshot can size its canvas to the picture instead of guessing an
// aspect and letterboxing away page area. That only holds while the two agree: if the live pane's
// fit and the snapshot's canvas drift apart, the printed 3D view silently stops matching what the
// operator saw — the same class of divergence the floor poster and the vantage views share a
// rotation helper to avoid. render/iso.js now has exactly one copy (isoSpan/vHeightOf), and
// layout() calls it; this pins the properties that copy has to keep.
import { isoSpan } from '../js/render/iso.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const near = (a, b, tol = 1e-6) => Math.abs(a - b) < tol;

const COS = Math.cos(Math.PI / 6), SIN = Math.sin(Math.PI / 6);
const VAN = { id: 'v', kind: 'container', l: 473, w: 92, h: 106 };

// Hand-derived from the 2:1 isometric projection geometry.toIso uses, not by calling the function
// under test: the floor diagonal spans (l+w)·cos30 across and (l+w)·sin30 down, and the height adds
// straight to the vertical.
{
  const s = isoSpan(VAN, 0);
  ok(near(s.x, (473 + 92) * COS), `x span = (l+w)·cos30 (got ${s.x.toFixed(2)})`);
  ok(near(s.y, 106 + (473 + 92) * SIN), `y span = h + (l+w)·sin30 (got ${s.y.toFixed(2)})`);
}

// A quarter-turn swaps l and w. For the SPAN specifically that changes nothing — (l+w) is
// symmetric — and that is the point: the picture is the same size from any corner, so a report
// showing two vantages side by side gets two images of identical proportions rather than one
// mysteriously larger than the other.
{
  const a = isoSpan(VAN, 0), b = isoSpan(VAN, 1), c = isoSpan(VAN, 2), d = isoSpan(VAN, 3);
  for (const [k, v] of [[1, b], [2, c], [3, d]]) {
    ok(near(v.x, a.x) && near(v.y, a.y), `vantage ${k} projects to the same extent as vantage 0`);
  }
}
// Out-of-range and negative vantages normalise rather than producing NaN.
for (const k of [4, 7, -1, -5]) {
  const s = isoSpan(VAN, k);
  ok(Number.isFinite(s.x) && Number.isFinite(s.y) && s.x > 0 && s.y > 0, `vantage ${k} normalises to a real extent`);
}

// A pallet's deck hangs BELOW the floor, so its vertical extent includes the deck — otherwise a
// snapshot canvas would crop the slab off the bottom of the picture.
{
  const pal = { id: 'p', kind: 'pallet', l: 48, w: 40, h: 60, deck: 5.5 };
  const s = isoSpan(pal, 0);
  ok(near(s.y, 60 + 5.5 + (48 + 40) * SIN), `a pallet's span includes its deck (got ${s.y.toFixed(2)})`);
  const noDeck = isoSpan({ ...pal, deck: 0 }, 0);
  ok(s.y > noDeck.y, 'and a pallet with a deck really is taller than one without');
}

// A missing truck must not throw — the report renders whatever is there and skips what isn't.
{
  const s = isoSpan(null, 0);
  ok(s && s.x > 0 && s.y > 0, 'a null truck returns a usable placeholder rather than throwing');
}

// The derived aspect is what a caller actually uses to size a canvas, so check it directly.
{
  const s = isoSpan(VAN, 0);
  const h = Math.round(1600 * s.y / s.x);
  ok(h > 0 && h < 1600, `a 1600px-wide canvas gets a sane height for a long trailer (got ${h})`);
}

console.log(`\naccept-iso-span: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
