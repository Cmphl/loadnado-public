// core/snap.js — floor-level snapping helpers for the 2D editor. Pure logic (no DOM).
//
// Two DIFFERENT concepts live here, kept deliberately separate:
//   - ABUTMENT (make contact): pull a face flush against a surface. wallSnap() sits a piece
//     flush to a trailer interior wall. Family also includes snap-to-stack (in canvas2d).
//   - ALIGNMENT (share a coordinate): line a piece up with a candidate line that is PROJECTED
//     across the whole trailer — two pieces can align even when far apart. Not proximity to a
//     box; proximity to a LINE. generateGuideLines() produces the candidate set (pure);
//     alignToGuides() pulls the dragged piece to the nearest in-range line.
//
// Line families (perpendicular — a feature only ever snaps to lines of its OWN family):
//   - cross-lines: constant x, projected across the trailer WIDTH. From each box's nose edge,
//     tail edge and LENGTHWISE centre, plus the nose/tail walls. A dragged box's nose/tail edges and
//     its own lengthwise centre snap here (aligns depth — manual flush-wall building; centre to
//     centre along the trailer).
//   - long-lines:  constant y, projected nose→tail. From each box's near edge, far edge and
//     lateral centre, plus the two side walls AND the trailer centerline (y = W/2). A dragged
//     box's side edges / lateral centre snap here. The centerline is just one more candidate
//     in this set — not special machinery.
//
// WHAT A MOVER IS. Every snap here takes the thing being dragged as a LIST OF RECTANGLES in deck
// coordinates, never as an item + rotation. A single piece is the one-rectangle case of a group, so
// there is no separate group path to drift out of step with the single-piece one — and the group
// case is the reason the list matters: a box-selection is not required to be rectangular. Marquee
// an L or a T out of a wall of freight and its bounding box has corners with no cargo in them, so
// aligning by that box lines the load up against empty space.
//
// The two families split on this. ABUTMENT is about extent — nothing may poke through a wall — so
// wallSnap uses the BOUNDING BOX. ALIGNMENT is about edges that exist, so alignToGuides uses every
// member's own edges. The one exception is the CENTRE — on both axes — which is the bounding box's
// and not one per member: centring is a statement about the whole thing being carried, and a centre
// per member would emit a dozen near-identical candidates and make the centreline snap unpredictable.
//
// Canvas convention: nose left, tail right (x = length), near/far sides (y = width).

import { footprint } from './geometry.js';

// Snap precedence — most specific / fewest-target snaps outrank the more numerous ones, so a
// drag with several snaps in range resolves predictably (noisier sets lose ties). Composed
// EXPLICITLY in canvas2d against this constant, never emergent from if-ordering.
//   1 stack     — few targets, strong intent (resolved before floor snapping in canvas2d)
//   2 wall      — 4 interior walls (abutment)
//   3 cargo     — abutment/contact to another piece  [RESERVED — no such snap exists today;
//                 slot kept so a future contact-snap lands in the right rank]
//   4 alignment — collinear guides incl. centerline (many candidates → weakest, loses ties)
//   5 grid      — fallback
export const SNAP_PRECEDENCE = ['stack', 'wall', 'cargo', 'alignment', 'grid'];

/** Usable interior rectangle (canonical units) after keep-out margins. */
export function interiorBounds(truck) {
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  return { xMin: m.nose, xMax: truck.l - m.tail, yMin: m.side, yMax: truck.w - m.side };
}

/** The smallest rectangle containing every rectangle of the mover. */
export function moverBounds(rects) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects || []) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.d);
  }
  return { x: x0, y: y0, w: x1 - x0, d: y1 - y0 };
}

/**
 * The mover reduced to what a snap actually needs: its edge COORDINATES, one list per line family,
 * plus its bounding box. Deduped, because a selection of identical boxes in a row shares most of
 * its edges and the duplicates only cost comparisons.
 *
 * For a single rectangle: nose, tail and lengthwise centre on the cross family; near, far and lateral
 * centre on the long family. (The lengthwise centre arrived in 0.7.883 — centre-to-centre alignment
 * along the trailer had no candidate at all before; the lateral one always did.)
 */
export function moverEdges(rects) {
  const bbox = moverBounds(rects);
  const uniq = (xs) => [...new Set(xs.map((n) => Math.round(n * 1e4) / 1e4))];
  return {
    cross: uniq([...(rects || []).flatMap((r) => [r.x, r.x + r.w]), bbox.x + bbox.w / 2]),
    long: uniq([...(rects || []).flatMap((r) => [r.y, r.y + r.d]), bbox.y + bbox.d / 2]),
    bbox,
  };
}

/**
 * ABUTMENT — sit the mover flush against a nearby interior wall. Each axis snaps to its own nearest
 * wall within `sensitivity`; axes resolve independently. Measured on the BOUNDING BOX: flush means
 * nothing of the load pokes through, which is a statement about its outermost extent.
 * @param {Array<{x,y,w,d}>} rects   the mover, in deck coordinates
 * @returns {{dx:number, dy:number, hitX:'nose'|'tail'|null, hitY:'near'|'far'|null}}
 *   a RIGID offset to apply to the whole mover, so a group moves as one piece does.
 */
export function wallSnap(rects, bounds, sensitivity) {
  let dx = 0, dy = 0, hitX = null, hitY = null;
  if (!(sensitivity > 0) || !rects || !rects.length) return { dx, dy, hitX, hitY };
  const b = moverBounds(rects);
  const dNose = Math.abs(b.x - bounds.xMin);
  const dTail = Math.abs(b.x + b.w - bounds.xMax);
  if (dNose <= sensitivity && dNose <= dTail) { dx = bounds.xMin - b.x; hitX = 'nose'; }
  else if (dTail <= sensitivity) { dx = (bounds.xMax - b.w) - b.x; hitX = 'tail'; }
  const dNear = Math.abs(b.y - bounds.yMin);
  const dFar = Math.abs(b.y + b.d - bounds.yMax);
  if (dNear <= sensitivity && dNear <= dFar) { dy = bounds.yMin - b.y; hitY = 'near'; }
  else if (dFar <= sensitivity) { dy = (bounds.yMax - b.d) - b.y; hitY = 'far'; }
  return { dx, dy, hitX, hitY };
}

/**
 * ALIGNMENT — generate the candidate line set (pure). Deduped by rounded coordinate so a wall
 * of identical boxes doesn't emit 30 copies of the same line (walls/centerline outrank a box
 * line at the same coordinate for labelling). Independent of any drag: generate once, use for
 * both display (render) and snapping (interaction).
 * @param {Array<{item, placement}>} rows  pieces on the truck
 * @param {{xMin,xMax,yMin,yMax}} bounds    interior after margins
 * @param {string|Set<string>|string[]} [except] the piece(s) being dragged, skipped as their own
 *        reference. A group MUST pass all of its members: a selection that emits guide lines off
 *        its own moving members is aligning to itself, so the lines travel with the drag and never
 *        resolve. Only the base was excluded before this took a set.
 * @returns {{cross:Array<{coord,kind,srcId}>, long:Array<{coord,kind,srcId}>}}
 */
export function generateGuideLines(rows, bounds, except) {
  const skip = except == null ? null
    : except instanceof Set ? except
    : new Set(Array.isArray(except) ? except : [except]);
  const cross = new Map(); // key: rounded x → line (constant-x, spans width)
  const long = new Map();  // key: rounded y → line (constant-y, spans length)
  const key = (n) => Math.round(n * 10) / 10;
  const RANK = { wall: 3, centerline: 2 }; // fixed lines win the label over box lines at same coord
  const add = (map, coord, kind, srcId) => {
    const k = key(coord);
    const prev = map.get(k);
    if (!prev || (RANK[kind] || 1) > (RANK[prev.kind] || 1)) map.set(k, { coord, kind, srcId });
  };
  // Trailer geometry — few, always present.
  add(cross, bounds.xMin, 'wall', null);                       // nose wall
  add(cross, bounds.xMax, 'wall', null);                       // tail wall
  add(long, bounds.yMin, 'wall', null);                        // near side wall
  add(long, bounds.yMax, 'wall', null);                        // far side wall
  add(long, (bounds.yMin + bounds.yMax) / 2, 'centerline', null); // trailer centerline (W/2)
  // Per-box edges + lateral centre.
  for (const r of rows || []) {
    if (skip && skip.has(r.item.id)) continue;
    const rf = footprint(r.item, r.placement.rot);
    add(cross, r.placement.x, 'nose', r.item.id);              // nose edge
    add(cross, r.placement.x + rf.w, 'tail', r.item.id);       // tail edge
    add(cross, r.placement.x + rf.w / 2, 'center', r.item.id); // lengthwise centre
    add(long, r.placement.y, 'side', r.item.id);               // near edge
    add(long, r.placement.y + rf.d, 'side', r.item.id);        // far edge
    add(long, r.placement.y + rf.d / 2, 'center', r.item.id);  // lateral centre
  }
  return { cross: [...cross.values()], long: [...long.values()] };
}

/**
 * ALIGNMENT — pull the mover onto the nearest candidate line within `pull`. Family-safe: nose/tail
 * edges only test cross-lines; side edges + lateral centre only test long-lines (the two families
 * are perpendicular). Distance is measured to the LINE, not to the box that made it.
 * `skipX`/`skipY` let a higher-precedence snap (wall) own an axis so alignment can't override.
 *
 * Every one of the mover's edges competes and the SINGLE best pull per axis wins, applied as one
 * rigid offset — so an L-shaped selection can align on the edge of any member, but the selection
 * still moves as one rigid thing and never deforms.
 * @param {Array<{x,y,w,d}>} rects  the mover, in deck coordinates
 * @returns {{dx, dy, hitX:line|null, hitY:line|null}}  hit lines drive the bright active guide
 */
export function alignToGuides(rects, lines, pull, { skipX = false, skipY = false } = {}) {
  let dx = 0, dy = 0, hitX = null, hitY = null;
  if (!(pull > 0) || !lines || !rects || !rects.length) return { dx, dy, hitX, hitY };
  const e = moverEdges(rects);
  const pick = (cands, edges) => {
    let best = null;
    for (const ln of cands || []) for (const c of edges) {
      const d = Math.abs(ln.coord - c);
      if (d <= pull && (!best || d < best.d)) best = { d, delta: ln.coord - c, ln };
    }
    return best;
  };
  if (!skipX) { const b = pick(lines.cross, e.cross); if (b) { dx = b.delta; hitX = b.ln; } }
  if (!skipY) { const b = pick(lines.long, e.long); if (b) { dy = b.delta; hitY = b.ln; } }
  return { dx, dy, hitX, hitY };
}

/**
 * Perpendicular distance from the mover to a candidate line — used by the view to ramp guide
 * opacity on approach (reveal). Measures to the LINE via the mover's relevant edges, NOT to the
 * originating box: a cross-line from a nose-left box still reads as near when the piece is dragged
 * at the nose-right but sitting on that line. Takes the edge set from moverEdges, so the guide a
 * group lights up is the one nearest ANY of its members rather than the one nearest its base.
 * @param {'cross'|'long'} axis
 * @param {{cross:number[], long:number[]}} edges
 */
export function guideDistance(axis, coord, edges) {
  const es = (axis === 'cross' ? edges?.cross : edges?.long) || [];
  let m = Infinity;
  for (const e of es) m = Math.min(m, Math.abs(coord - e));
  return m;
}

/**
 * How close an edge must come to a guide before it snaps, in INCHES — never less than `minPx` on
 * screen. The setting is in inches, and 1.5" on a 48' flatbed drawn 960 px wide is 2.4 px: the snap
 * worked and could not be hit, so it read as not working at all. A floor in screen pixels keeps it
 * catchable at any zoom; a larger setting still wins.
 */
export function effectivePull(pullIn, pxPerIn, minPx = 8) {
  return Math.max(pullIn || 0, pxPerIn > 0 ? minPx / pxPerIn : 0);
}

/** Screen floors for the two floor snaps. A wall is one surface and a guide is one of many, so the
 *  wall's catch is the wider of the two — the order the settings' tooltips promise. */
export const ALIGN_MIN_PX = 8, WALL_MIN_PX = 12;

/**
 * Both floor-snap reaches, in INCHES, resolved TOGETHER so their order cannot invert: the wall reach
 * is never less than the alignment pull, at any trailer length, zoom or setting. 0.7.883 floored the
 * alignment pull and left the wall raw — 3" is 5.5 px on a 53' trailer while the align floor reached
 * 4.3", so the specific snap lost to the dense one on exactly the equipment where it matters. A floor
 * on each is not enough: tune either number later and they re-invert. 0 (or off) disables a snap;
 * a floor never turns one on.
 */
export function snapReach({ wallIn = 0, alignIn = 0, pxPerIn = 0 } = {}) {
  const pull = alignIn > 0 ? effectivePull(alignIn, pxPerIn, ALIGN_MIN_PX) : 0;
  const wall = wallIn > 0 ? Math.max(effectivePull(wallIn, pxPerIn, WALL_MIN_PX), pull) : 0;
  return { wall, pull };
}

/**
 * Floor snapping, composed in SNAP_PRECEDENCE order, measured from the RAW (cursor) position:
 * wall abutment, then alignment, then the grid — per axis, so a wall can own x while a guide owns y.
 * The grid is the FALLBACK, not a first pass: rounding to it first moved the mover up to half a step
 * before alignment measured anything, which pushed edges out of a small pull and made the snap miss.
 * @param {Array<{x,y,w,d}>} rects  the mover at the raw cursor position, deck coordinates
 * @param {{x:number,y:number}} origin  the point the grid rounds (the mover's base origin), raw
 * @param {{bounds, lines?, wallSens?:number, pull?:number, grid?:number}} o  wallSens/pull 0 = off
 * @returns {{dx, dy, by:{x:'wall'|'align'|'grid', y:'wall'|'align'|'grid'}, alignHit:{x,y}}}
 *   one RIGID offset for the whole mover, and which snap owns each axis
 */
export function snapMover(rects, origin, { bounds, lines = null, wallSens = 0, pull = 0, grid = 1 } = {}) {
  const w = wallSnap(rects, bounds, wallSens);
  const moved = (w.dx || w.dy) ? rects.map((r) => ({ ...r, x: r.x + w.dx, y: r.y + w.dy })) : rects;
  const a = lines && pull > 0 ? alignToGuides(moved, lines, pull, { skipX: !!w.hitX, skipY: !!w.hitY }) : { dx: 0, dy: 0, hitX: null, hitY: null };
  const g = (v) => (grid > 0 ? Math.round(v / grid) * grid - v : 0);
  const axis = (wallHit, wallD, alignHit, alignD, o) => (wallHit ? ['wall', wallD + alignD] : alignHit ? ['align', alignD] : ['grid', g(o)]);
  const [bx, dx] = axis(w.hitX, w.dx, a.hitX, a.dx, origin.x);
  const [by, dy] = axis(w.hitY, w.dy, a.hitY, a.dy, origin.y);
  return { dx, dy, by: { x: bx, y: by }, alignHit: { x: a.hitX, y: a.hitY } };
}
