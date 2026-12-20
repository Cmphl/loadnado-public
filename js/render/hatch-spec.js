// render/hatch-spec.js — the CANONICAL hatch table. One geometric definition per pattern name,
// realised three ways: CSS backgrounds (pills, manifest rows, the report), canvas strokes (the 2D
// plan and its elevations), and SVG <pattern> tiles (the floor poster, the wall elevations).
//
// Why this module exists: those three realisations used to be written out by hand, independently,
// and they DRIFTED. Measured before consolidation:
//   - `diag` and `diagback` were MIRRORED in the SVG tiles against both other renderers. A group's
//     diagonal leaned one way on the printed floor poster and the other way on the swatch next to it
//     in the manifest — and `diag` is HATCHES[0], the pattern the first group in every plan gets.
//   - `wide`, `grid` and `fine` had three different relative periods, so "wide" was not reliably
//     coarser than "diag" from one surface to the next.
// Neither is the kind of bug a unit test catches; both are the kind a shared table prevents.
// test/inv-hatch-agreement.mjs holds the line.
//
// WHAT THIS TABLE OWNS: geometry — the line family, the angles, the relative period, the stroke
// weight, the dot radius. Those must agree across surfaces or the pattern is not the same pattern.
//
// WHAT IT DELIBERATELY DOESN'T OWN: ink. Each surface picks its own, and they legitimately differ.
// The canvas hatch is tinted with the GROUP'S HUE at low alpha because it sits over a hue-tinted
// fill on a screen where colour is available and cheap; the two paper surfaces use a neutral slate
// because they have to survive being printed in black and white. Unifying ink would be a visual
// design change, not a consolidation, so each adapter states its own and says why.
//
// ANGLES are degrees measured CLOCKWISE FROM +X IN SCREEN SPACE (y grows downward):
//     0 = horizontal   90 = vertical   45 = "\"   -45 = "/"
// Pick a convention once and write it down, because "45 degrees" means two opposite things
// depending on whether y points up, and that ambiguity is exactly what produced the mirror.

/** @typedef {{family:'lines'|'dots', angles?:number[], period:number, weight?:number, dot?:number, svgOnly?:boolean}} HatchSpec */

/** @type {Record<string, HatchSpec>} */
export const HATCH_SPEC = {
  diag:      { family: 'lines', angles: [45],      period: 7,  weight: 1 },
  cross:     { family: 'lines', angles: [45, -45], period: 7,  weight: 0.85 },
  vert:      { family: 'lines', angles: [90],      period: 7,  weight: 1 },
  dots:      { family: 'dots',                     period: 8,  dot: 1.1 },
  horiz:     { family: 'lines', angles: [0],       period: 7,  weight: 1 },
  diagback:  { family: 'lines', angles: [-45],     period: 7,  weight: 1 },
  grid:      { family: 'lines', angles: [0, 90],   period: 6,  weight: 0.8 },
  densedots: { family: 'dots',                     period: 5,  dot: 1.0 },
  wide:      { family: 'lines', angles: [45],      period: 11, weight: 1.5 },
  fine:      { family: 'lines', angles: [45],      period: 4,  weight: 0.75 },
  // "available floor" stipple. Poster-only — it marks EMPTY deck, so it is not a group identity and
  // never appears in a swatch, a pill or the 2D plan.
  free:      { family: 'dots',                     period: 14, dot: 0.6, svgOnly: true },
};

/**
 * The UNIT SPACE each realisation draws `period` in. Declared, not implied: two adapters can read the
 * same period off this table and render different densities if one takes it as pixels and the other
 * as cargo inches — agreement on the value is not agreement on the drawing (CLAUDE.md, the spatial
 * units principle). test/inv-hatch-agreement.mjs recovers each space from the adapter's OUTPUT.
 *   css    'screen' — a swatch shows no cargo, so pixels are the only space it has.
 *   svg    'cargo'  — the poster's user space is the trailer in inches: `diag` is 9″ of deck at any
 *                     print size.
 *   canvas 'screen' — the 2D plan draws `period` in pixels at every zoom, so the same group's stripes
 *                     are ~3.8″ of cargo on a 53′ plan at fit, ~0.3″ in a pallet pane, and 9″ on the
 *                     poster. INHERITED, NOT DECIDED: the consolidation (4d7216a) kept each surface's
 *                     old absolute size and only unified the geometry. Whether the plan should draw
 *                     in cargo inches is open — docs/BACKLOG.md.
 */
export const HATCH_SPACE = { css: 'screen', canvas: 'screen', svg: 'cargo' };

/** The identity patterns, in assignment order (core/model.js HATCHES must stay in step). */
export const HATCH_NAMES = Object.keys(HATCH_SPEC).filter((k) => !HATCH_SPEC[k].svgOnly);

/** Look up a spec, falling back to `diag` the way every call site already does. */
export const specOf = (name) => Object.hasOwn(HATCH_SPEC, name) ? HATCH_SPEC[name] : HATCH_SPEC.diag;

// ---------------------------------------------------------------------------------------------
// ISO realisation — which patterns the 3D view may paint on a cargo FACE, and how a load's groups
// are keyed onto them.
//
// The 3D view can carry FOUR, not ten. Two separate limits, both measured on the real 36-piece
// container:
//
//   CAPACITY. A face in the live pane is as small as 20 screen px. At that size only two or three of
//   the ten are still distinguishable from each other (about six at print scale). `wide` and `fine`
//   are period variants of `diag` and collapse into it; `densedots` collapses into `dots`.
//
//   BOUNDARY CAMOUFLAGE, which is the limit that actually chooses the set. A box face is a
//   parallelogram whose edges ARE its boundary against the piece beside it, carried by a 1.1px
//   stroke. A hatch running PARALLEL to those edges, at a similar weight, hides them: six stacked
//   solar panels under `vert` read as one striped wall, and the nine-pipe block under `horiz` loses
//   its layer seams entirely. That is worse than no texture — it destroys information the flat
//   render already had. Diagonals tile just as continuously across adjacent pieces but sit at 45
//   degrees to every edge, so the edges survive.
//
// So the set is the diagonal families plus a dot field.
export const ISO_TEXTURES = ['diag', 'diagback', 'cross', 'dots'];

/**
 * Key a load's groups onto the four, BY ORDER OF APPEARANCE ON THIS TRUCK — not by the group's
 * `hatch` name.
 *
 * Mapping the ten names down to four looks like the obvious approach and is wrong in practice. The
 * names a plan actually holds are spread arbitrarily through HATCHES (they depend on how many
 * consignments shared a tier-1 ref at intake), so any fixed 10→4 table collides on real data: on the
 * measured fixture it put Vexley Chemical (`diag`) and Quandrel Petroleum (`horiz`) on the same texture, and
 * those two blocks are adjacent — reintroducing the exact boundary problem the set exists to avoid.
 *
 * Keying by position on the truck instead guarantees four distinct textures for any load with four
 * or fewer groups, which is nearly all of them, and puts collisions only where they are unavoidable.
 *
 * The trade: the 3D texture is a PER-VIEW grouping cue ("these pieces belong together"), not the
 * group's global identity. It does not match the group's swatch in the manifest, and it must not be
 * read as if it did — identity in this view is the badge number and the legend beside it.
 *
 * @param {string[]} groupIds group ids in a stable order (manifest order)
 * @returns {Map<string,string>} groupId -> texture name
 */
export function isoTextureMap(groupIds) {
  const m = new Map();
  for (const id of groupIds) if (id != null && !m.has(id)) m.set(id, ISO_TEXTURES[m.size % ISO_TEXTURES.length]);
  return m;
}

// ---------------------------------------------------------------------------------------------
// CSS realisation — background-image layers. Ink: neutral slate; two-angle patterns go lighter so
// the crossings don't read as a solid tone.
const CSS_INK = (spec) => (spec.family === 'dots' ? 'rgba(15,23,42,.25)'
  : spec.angles.length === 2 ? 'rgba(15,23,42,.13)' : 'rgba(15,23,42,.17)');

/**
 * A CSS background for one pattern.
 * CSS gradient degrees happen to coincide with this module's screen-angle convention (a
 * `repeating-linear-gradient` at Ndeg lays its BANDS at N degrees clockwise from +x), so no
 * conversion — but don't "simplify" that into an implicit assumption; it is a coincidence worth
 * naming, not a shared definition.
 * @returns {{img:string, size:string}}
 */
export function cssHatch(name) {
  const s = specOf(name), ink = CSS_INK(s);
  if (s.family === 'dots') {
    return { img: `radial-gradient(${ink} ${s.dot}px, transparent ${(s.dot + 0.1).toFixed(2)}px)`,
             size: `${s.period}px ${s.period}px` };
  }
  const band = +(s.weight * 2).toFixed(2);
  return {
    img: s.angles.map((a) => `repeating-linear-gradient(${a}deg, ${ink} 0 ${band}px, transparent ${band}px ${s.period}px)`).join(', '),
    size: 'auto',
  };
}

// ---------------------------------------------------------------------------------------------
// SVG realisation — one <pattern> per name. Ink: a mid slate, lighter than the box borders, so the
// texture reads on paper without competing with the outline.
//
// SVG tiles are sized in USER UNITS (cargo inches on the poster), not screen pixels, so the spec's
// period is scaled rather than used raw. SVG_UNIT is set so the default `diag` tile stays exactly
// the 9″ it has always been — the periods of the OTHER patterns change, which is the point: they
// were wrong relative to `diag`.
const SVG_INK = '#5a6576';
const SVG_UNIT = 9 / 7;
const svgTile = (s) => +(s.period * SVG_UNIT).toFixed(2);

/** The `<path>`/`<circle>` body for one pattern, tiled seamlessly over a t×t cell. */
function svgBody(s, t) {
  if (s.family === 'dots') {
    const ink = s === HATCH_SPEC.free ? '#c9cfd8' : SVG_INK;
    return `<circle cx="${(t / 2).toFixed(2)}" cy="${(t / 2).toFixed(2)}" r="${(s.dot * 0.9).toFixed(2)}" fill="${ink}"/>`;
  }
  // For a diagonal, one line through the tile leaves the two opposite corners bare; the extra pair
  // of short segments is what makes the tiling continuous across cell boundaries.
  const seg = (a) => {
    if (a === 0) return `M0,${(t / 2).toFixed(2)} L${t},${(t / 2).toFixed(2)}`;
    if (a === 90) return `M${(t / 2).toFixed(2)},0 L${(t / 2).toFixed(2)},${t}`;
    const e = (t - 1).toFixed(2);
    return a === 45                                        // "\" — top-left to bottom-right
      ? `M-1,-1 L${t + 1},${t + 1} M-1,${e} L1,${t + 1} M${e},-1 L${t + 1},1`
      : `M-1,${t + 1} L${t + 1},-1 M-1,1 L1,-1 M${e},${t + 1} L${t + 1},${e}`; // "/"
  };
  return `<path d="${s.angles.map(seg).join(' ')}" stroke="${SVG_INK}" stroke-width="${(s.weight * 0.5).toFixed(2)}" fill="none"/>`;
}

/** One <pattern> def for a hatch name. id is `fh-<name>` — stable across renderers. */
export function svgHatchDef(name) {
  const safeName = Object.hasOwn(HATCH_SPEC, name) ? name : 'diag';
  const s = specOf(safeName), t = svgTile(s);
  return `<pattern id="fh-${safeName}" patternUnits="userSpaceOnUse" width="${t}" height="${t}">${svgBody(s, t)}</pattern>`;
}

// ---------------------------------------------------------------------------------------------
// Canvas realisation — strokes clipped to a rect. Ink: the GROUP'S OWN COLOUR at low alpha (see the
// header note), passed in by the caller.
//
// The phase is anchored to each rect rather than to a global origin, deliberately. Two adjacent
// pieces of the same group then restart their pattern at the shared edge instead of tiling straight
// across it, which is what keeps the boundary between them readable — the failure the iso texture
// prototype measured when the phase WAS continuous.
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x @param {number} y @param {number} w @param {number} h
 * @param {string} name  hatch key
 * @param {string} color ink (the group colour; alpha is applied here)
 */
export function canvasHatch(ctx, x, y, w, h, name, color) {
  if (!name || w < 8 || h < 8) return;
  const s = specOf(name);
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.globalAlpha *= 0.32; ctx.strokeStyle = color; ctx.fillStyle = color;
  if (s.family === 'dots') {
    const off = s.period / 2;
    for (let gx = x + off; gx < x + w; gx += s.period) {
      for (let gy = y + off; gy < y + h; gy += s.period) { ctx.beginPath(); ctx.arc(gx, gy, s.dot, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.restore(); return;
  }
  ctx.lineWidth = s.weight;
  const R = Math.hypot(w, h);                 // covers the rect from any rotation
  for (const a of s.angles) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate((a * Math.PI) / 180);
    ctx.beginPath();
    for (let t = -R; t <= R; t += s.period) { ctx.moveTo(-R, t); ctx.lineTo(R, t); }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}
