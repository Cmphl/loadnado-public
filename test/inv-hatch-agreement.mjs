// inv-hatch-agreement.mjs — the three hatch RENDERERS must draw the same pattern for the same name.
//
// WHAT THIS GUARDS
// A group's identity is colour + hatch. The hatch is realised three separate ways — CSS gradients for
// the pills / manifest / report, canvas strokes for the 2D plan and its elevations, SVG <pattern>
// tiles for the floor poster — because those are three different drawing surfaces with nothing in
// common technically. What they must have in common is the PATTERN: if `diag` leans one way on the
// printed poster and the other way on the manifest swatch beside it, the reader has no way to know
// they are the same group, and the hatch has become misinformation rather than a second channel.
//
// WHY IT EXISTS
// They HAD drifted, and nobody noticed for as long as the three tables were maintained by hand:
//   - `diag` and `diagback` were mirrored in the SVG tiles against both other renderers. `diag` is
//     HATCHES[0] — the pattern the FIRST group in every plan gets — so the most common group in the
//     product was the one drawn wrong.
//   - `wide`, `grid` and `fine` had three different relative periods, so "wide is coarser than diag"
//     was true on two surfaces and false on the third.
// Neither shows up in a functional test. Both are prevented by generating all three from one table
// and asserting here that each renderer still reads it.
//
// HOW IT CHECKS
// Angles are recovered from the OUTPUT of each adapter, not from the table:
//   - CSS: the `Ndeg` in each repeating-linear-gradient layer.
//   - SVG: the direction of each <path> segment, converted to the screen-angle convention.
//   - canvas: canvasHatch is run against a recording stub that captures its rotate() calls.
// So an adapter that hardcodes its own geometry instead of reading the spec fails here, which is
// exactly the failure mode that produced the mirror.
//
// And the UNIT SPACE each adapter draws its period in (check 3b). Agreeing on the period VALUE is not
// agreeing on the drawing: the canvas plan reads `period` as pixels and the poster as cargo inches,
// so the same group's stripes are ~3.8" of deck on a 53' plan and 9" on the poster, and the ordering
// check alone stayed green through it. Each space is recovered from output and held to HATCH_SPACE.

import { HATCH_SPEC, HATCH_NAMES, HATCH_SPACE, cssHatch, svgHatchDef, canvasHatch } from '../js/render/hatch-spec.js';

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error('  FAIL:', msg); fails++; } };
const norm = (a) => { let d = ((a % 180) + 180) % 180; return d >= 179.5 ? 0 : Math.round(d * 10) / 10; };
const setOf = (arr) => [...new Set(arr.map(norm))].sort((x, y) => x - y).join(',');

// --- angle recovery, per renderer -------------------------------------------------------------
const cssAngles = (name) => [...cssHatch(name).img.matchAll(/repeating-linear-gradient\((-?[\d.]+)deg/g)].map((m) => +m[1]);

function svgAngles(name) {
  const def = svgHatchDef(name);
  const d = /<path d="([^"]+)"/.exec(def);
  if (!d) return [];
  // Each "M x,y L x,y" pair is one segment; a diagonal tile carries two extra corner segments in the
  // same direction, so deduping by angle is correct.
  return [...d[1].matchAll(/M(-?[\d.]+),(-?[\d.]+) L(-?[\d.]+),(-?[\d.]+)/g)]
    .map((m) => (Math.atan2(+m[4] - +m[2], +m[3] - +m[1]) * 180) / Math.PI);
}

/** A recording ctx: enough surface for canvasHatch, and it remembers the rotations it was asked for. */
function stubCtx() {
  const rot = [];
  const noop = () => {};
  return {
    rot,
    globalAlpha: 1, lineWidth: 1, strokeStyle: '', fillStyle: '',
    save: noop, restore: noop, beginPath: noop, rect: noop, clip: noop,
    moveTo: noop, lineTo: noop, stroke: noop, arc: noop, fill: noop, translate: noop,
    rotate: (r) => rot.push((r * 180) / Math.PI),
  };
}
function canvasAngles(name) {
  const ctx = stubCtx();
  canvasHatch(ctx, 0, 0, 200, 200, name, '#000');
  return ctx.rot;
}

// --- 1. every identity pattern agrees on its angles across all three renderers -----------------
console.log('hatch renderers agree on geometry');
for (const name of HATCH_NAMES) {
  const spec = HATCH_SPEC[name];
  if (spec.family === 'dots') {
    ok(!cssHatch(name).img.includes('linear-gradient'), `${name}: CSS should be a dot field, not lines`);
    ok(svgHatchDef(name).includes('<circle'), `${name}: SVG should be a dot field, not lines`);
    ok(canvasAngles(name).length === 0, `${name}: canvas should not rotate for a dot field`);
    continue;
  }
  const want = setOf(spec.angles);
  ok(setOf(cssAngles(name)) === want, `${name}: CSS angles ${setOf(cssAngles(name))} != spec ${want}`);
  ok(setOf(svgAngles(name)) === want, `${name}: SVG angles ${setOf(svgAngles(name))} != spec ${want}`);
  ok(setOf(canvasAngles(name)) === want, `${name}: canvas angles ${setOf(canvasAngles(name))} != spec ${want}`);
}

// --- 2. the two diagonals are OPPOSITE on every surface ----------------------------------------
// The specific defect this file was written for. Equality to the spec (above) would already catch it,
// but stating the relationship directly means the test still says what went wrong if the spec itself
// is ever edited to make them the same.
for (const [label, fn] of [['CSS', cssAngles], ['SVG', svgAngles], ['canvas', canvasAngles]]) {
  const a = setOf(fn('diag')), b = setOf(fn('diagback'));
  ok(a !== b, `${label}: diag and diagback must not be the same direction (both ${a})`);
}

// --- 3. relative periods agree: coarser is coarser everywhere -----------------------------------
// Absolute periods CAN'T match — canvas and CSS are in screen px, SVG tiles are in cargo inches — so
// the invariant is on the ORDERING, which is what "wide is coarser than diag" actually means.
const svgTile = (n) => +/width="([\d.]+)"/.exec(svgHatchDef(n))[1];
const order = (f) => HATCH_NAMES.slice().sort((a, b) => f(a) - f(b) || a.localeCompare(b)).join(' ');
ok(order((n) => HATCH_SPEC[n].period) === order(svgTile),
  `SVG tile order ${order(svgTile)} != spec period order ${order((n) => HATCH_SPEC[n].period)}`);

// --- 3b. each renderer draws its period in the space it DECLARES ---------------------------------
// Check 3 compares ORDER, which is blind to units: two adapters can read the same period off the table
// and render different densities if one takes it as pixels and the other as inches — same group, two
// surfaces, different stripe spacing, everything above green. So recover each adapter's space from its
// OUTPUT and hold it to HATCH_SPACE; flipping a renderer's units then fails here until the declaration
// (and the reason beside it) is changed on purpose.
//   canvas: draw the SAME 48″ of cargo at 2 and at 4 px/in and measure the stripe spacing in pixels.
//           Equal spacing is screen space; spacing that doubles with the zoom is cargo space.
//   svg:    the tile is in user units (userSpaceOnUse) and the poster's user space is the trailer in
//           inches (its viewBox spans the deck), so the tile width IS the period in cargo inches.
{
  const spacing = (draw, px) => {
    const ts = [], ctx = { ...stubCtx(), moveTo: (_x, t) => ts.push(t) };
    draw(ctx, px);
    const d = ts.slice(1).map((t, i) => t - ts[i]);
    return d.length ? d.reduce((a, b) => a + b, 0) / d.length : NaN;
  };
  const spaceOf = (draw) => { const a = spacing(draw, 2), b = spacing(draw, 4); return Math.abs(b / a - 1) < 0.01 ? 'screen' : Math.abs(b / a - 2) < 0.01 ? 'cargo' : '?'; };
  const realCanvas = (ctx, ppi) => canvasHatch(ctx, 0, 0, 48 * ppi, 48 * ppi, 'diag', '#000');
  ok(spaceOf(realCanvas) === HATCH_SPACE.canvas, `canvas draws its period in ${spaceOf(realCanvas)} space; HATCH_SPACE declares ${HATCH_SPACE.canvas}`);
  ok(Math.abs(spacing(realCanvas, 2) - HATCH_SPEC.diag.period) < 1e-9, `and its period is the spec's, unscaled (${spacing(realCanvas, 2)} px)`);

  const def = svgHatchDef('diag');
  const floorSrc = (await import('node:fs')).readFileSync(new URL('../js/render/floor.js', import.meta.url), 'utf8');
  const svgSpace = /patternUnits="userSpaceOnUse"/.test(def) && /const vbW = port \? w : l, vbH = port \? l : w;/.test(floorSrc) ? 'cargo' : '?';
  ok(svgSpace === HATCH_SPACE.svg, `the poster draws its tiles in ${svgSpace} space; HATCH_SPACE declares ${HATCH_SPACE.svg}`);

  // What the declarations mean, measured: the same group on the two surfaces, in inches of cargo.
  const plan53 = HATCH_SPEC.diag.period / ((1200 - 24) / 636), poster = svgTile('diag');
  ok(plan53 < poster, `stated, not hidden: on a 53′ plan at fit diag repeats every ${plan53.toFixed(1)}″ of cargo, on the poster every ${poster}″`);

  // PROOF IT CAN FAIL: a canvas adapter that silently moved to cargo inches is caught against the
  // declaration, as is an SVG tile that stopped being in the poster's user space.
  const inchCanvas = (ctx, ppi) => { ctx.translate(0, 0); ctx.rotate(Math.PI / 4); for (let t = -200 * ppi; t <= 200 * ppi; t += HATCH_SPEC.diag.period * ppi) ctx.moveTo(0, t); };
  ok(spaceOf(inchCanvas) !== HATCH_SPACE.canvas, `known-bad (canvas in cargo inches) was NOT caught (read as ${spaceOf(inchCanvas)})`);
  ok(!/patternUnits="userSpaceOnUse"/.test(def.replace('userSpaceOnUse', 'objectBoundingBox')), 'known-bad (SVG tile out of user space) was NOT caught');
}

// --- 4. proof it can FAIL ------------------------------------------------------------------------
// An invariant that has never been shown to fail is not evidence of anything. Mirror one adapter the
// way the real bug did and confirm the checks above reject it.
// Only meaningful while the real adapters are healthy: if check 1 already failed, the swap below
// would hand back the CORRECT answer and this would report the opposite of what is wrong.
if (!fails) {
  const pretendSvg = (name) => (name === 'diag' ? svgAngles('diagback') : name === 'diagback' ? svgAngles('diag') : svgAngles(name));
  ok(setOf(pretendSvg('diag')) !== setOf(HATCH_SPEC.diag.angles),
    'known-bad input (SVG diag/diagback swapped) was NOT rejected — this test cannot fail');
  ok(setOf(pretendSvg('diagback')) !== setOf(HATCH_SPEC.diagback.angles),
    'known-bad input (SVG diag/diagback swapped) was NOT rejected — this test cannot fail');
}

// --- 5. proof it can PASS on a known-good hand-written realisation --------------------------------
// Independently written SVG bodies for the two diagonals, matching the convention by hand. If the
// checks above only ever pass because everything is generated from one table, this catches it.
{
  const hand = { diag: 'M0,0 L9,9', diagback: 'M0,9 L9,0' };
  const ang = (d) => { const m = /M(-?[\d.]+),(-?[\d.]+) L(-?[\d.]+),(-?[\d.]+)/.exec(d);
    return setOf([(Math.atan2(+m[4] - +m[2], +m[3] - +m[1]) * 180) / Math.PI]); };
  ok(ang(hand.diag) === setOf(HATCH_SPEC.diag.angles), 'hand-written "\\" should read as diag');
  ok(ang(hand.diagback) === setOf(HATCH_SPEC.diagback.angles), 'hand-written "/" should read as diagback');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — all three renderers agree');
process.exit(fails ? 1 : 0);
