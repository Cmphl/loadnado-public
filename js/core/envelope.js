// core/envelope.js — "what space does this piece ACTUALLY occupy?" Pure logic (no DOM, no state).
//
// THE SEAM. Before this module, a piece's occupied space was read off a FIELD (item.l / item.w, or
// for a loaded pallet, the deck dimensions copied from the catalog at load time). That's fine for a
// plain box, and wrong for anything whose real extent differs from its nominal one — most visibly a
// pallet whose cartons overhang the deck, which every collision/packing decision still saw as a clean
// 48×40 rectangle no matter how far the freight actually stuck out.
//
// Here it becomes a COMPUTED answer instead. Every consumer asks this module "what does this occupy",
// and the module derives it from the pieces that are really there. That indirection is the whole
// point: it is what makes the nominal-vs-true bug fixable in one place instead of at ~6 call sites,
// and it is the extension point for cargo whose occupied space isn't its bounding field either —
// tandem pallets (a unit spanning two decks), drums (a cylinder whose footprint is its diameter
// square), and, later, compound shapes that need MORE THAN ONE rect to describe.
//
// Tier-1 scope (today): every answer is exactly ONE axis-aligned rect. rectsOf() already returns a
// LIST so that a compound shape (an L, a T — see the "unusual cargo" scoping) becomes a change to
// what this module RETURNS, not a rewrite of everything that calls it. Callers that genuinely need
// one box call envelopeOf(); callers doing overlap tests should iterate rectsOf() so they keep
// working unchanged when a shape starts reporting several rects.
//
// DELIBERATELY STATE-FREE: state.js imports this (its placement checks need it), so importing state
// back would be a cycle. The state-reading wrappers (unitEnvelope / containerEnvelope) live in
// state.js, next to the placements map they read; everything here takes rows and returns geometry.
//
// Coordinates are always the piece's own truck frame (the same frame placements are stored in).

import { footprint, orient, footprintsOverlap, rotateRectCW, rotatePointCW } from './geometry.js';

/** True footprint rect of ONE placed piece, honouring both rotation and tip. The single place that
 *  composes orient()+footprint()+position — every other "where is this piece" answer routes here. */
export function pieceRect(item, placement) {
  const oriented = orient(item, placement.tipped);
  const f = footprint(oriented, placement.rot);
  return { x: placement.x, y: placement.y, w: f.w, d: f.d };
}

/** Vertical span [z, z+h) of a placed piece, tip-aware (a tipped piece is shorter). */
export function pieceZSpan(item, placement) {
  const oriented = orient(item, placement.tipped);
  return { z0: placement.z, z1: placement.z + oriented.h };
}

/** AABB union of rects. null when there's nothing to union — callers must handle "no extent". */
export function unionRect(rects) {
  if (!rects || !rects.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.d);
  }
  return { x: x0, y: y0, w: x1 - x0, d: y1 - y0 };
}

/** The rects a set of manifest rows occupies. ONE rect per row today (Tier 1); a compound shape
 *  would contribute several here without any caller changing. */
export function rectsOf(rows) {
  return rows.map((r) => pieceRect(r.item, r.placement));
}

/** Single bounding rect for a set of rows — the "true envelope". null when rows is empty. */
export function envelopeOf(rows) {
  return unionRect(rectsOf(rows));
}

/** Does `box` overlap any of `rects`? The overlap primitive every envelope-aware check shares, so a
 *  multi-rect shape is handled by iteration rather than by a second collision implementation. */
export function rectsOverlap(rects, box) {
  return rects.some((r) => footprintsOverlap(box, r));
}

/** Rows whose VERTICAL span overlaps [z0, z1) — everything a new piece occupying that height band
 *  would have to clear. Generalizes the old "floor cargo is z≈0 only" filter: an overhanging carton
 *  riding at deck height sits inside a floor-standing pallet's height band and so IS an obstacle to
 *  it — exactly what the nominal-footprint model missed. */
export function rowsInZBand(rows, z0, z1) {
  return rows.filter((r) => {
    const s = pieceZSpan(r.item, r.placement);
    return s.z0 < z1 - 1e-6 && s.z1 > z0 + 1e-6;
  });
}

/** Turn a set of placed rows through `k` quarter-turns CLOCKWISE as ONE RIGID BODY, about their own
 *  shared envelope. Returns [{itemId, x, y, rot}] — the new position + yaw of every row, in the same
 *  truck frame. The body's envelope min-corner is preserved, so the group turns where it stands
 *  (the same convention a single piece already uses: rotating keeps its x/y and swaps its extent).
 *
 *  TRUE ROTATION, NOT AN AXIS TRANSPOSE. Every member's rect goes through geometry's rotateRectCW,
 *  the same determinant-+1 helper the portrait poster and the iso vantages use. Transposing (x,y) →
 *  (y,x) would also "swap the extents" and looks right on a symmetric pallet — but it MIRRORS the
 *  arrangement, so a carton on the driver side comes back on the curb side. That is unacceptable for
 *  freight that has to face a given way, and it is the exact bug test/inv-portrait-rotation.mjs was
 *  written for after it shipped once already. See test/inv-unit-rotation.mjs.
 */
export function rotateRowsCW(rows, k = 1) {
  const env = envelopeOf(rows);
  if (!env) return [];
  const q = ((k % 4) + 4) % 4;
  const out = [];
  for (const r of rows) {
    const rect = pieceRect(r.item, r.placement);
    // Work in envelope-local coordinates so the turn is about the BODY, not the truck origin.
    const local = { x: rect.x - env.x, y: rect.y - env.y, w: rect.w, d: rect.d };
    const t = rotateRectCW(local, q, env.w, env.d);
    out.push({
      itemId: r.item.id,
      x: env.x + t.x,
      y: env.y + t.y,
      // rot only ever holds 0|90 (footprint() reads it as "swap l/w or not"), so an odd number of
      // quarter-turns flips it and an even number leaves it alone.
      rot: q % 2 ? (r.placement.rot === 90 ? 0 : 90) : (r.placement.rot || 0),
    });
  }
  return out;
}

/**
 * Rotate a POINT that lives in the same coordinate frame as `rows`, by the same k quarter-turns
 * `rotateRowsCW` would turn those rows — and it MUST agree with it, which is what the invariant
 * checks. The point is carried through the identical steps: into envelope-local coordinates, turned
 * inside the envelope's own L×W, then back out against the same origin.
 *
 * This exists for the drag anchor. When an operator takes hold of a multi-piece selection, the
 * offset from the base member to the point they grabbed is a spot on the LOAD, not a number: turn
 * the load and the grab has to travel with it, or the freight jumps out from under the cursor the
 * moment R is pressed. A point is the zero-size case of a rect (rotateRectCW's `W - (y + d)`
 * collapses to rotatePointCW's `W - y`), so the two transforms cannot drift as long as this routes
 * through rotatePointCW rather than open-coding the turn.
 */
export function rotateOffsetCW(rows, pt, k = 1) {
  const env = envelopeOf(rows);
  if (!env) return { x: pt.x, y: pt.y };
  const p = rotatePointCW(pt.x - env.x, pt.y - env.y, k, env.w, env.d);
  return { x: env.x + p.x, y: env.y + p.y };
}
