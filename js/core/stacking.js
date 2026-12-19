// core/stacking.js — physical resting + stability for stacked cargo. Pure logic (no DOM).
// Two questions, answered the same way for the drag editor AND the gravity re-settle:
//   restingZ  — at (x,y), the LOWEST height where the piece actually rests (floor or a top face)
//               without intersecting anything. Lowest, not highest: a piece dropped in open floor
//               UNDER an overhang tucks under it instead of perching on top.
//   supportAt — at that height, how much of the footprint is carried and whether the piece's
//               centre of gravity sits over its supports — i.e. whether it would tip.
// Freight can't float and shouldn't teeter; these are the rules the editor enforces.

import { footprint, footprintsOverlap, zRangesOverlap, OVERLAP_EPS } from './geometry.js';

const EPS = 1e-6;
// Stability defaults (overridable per-plan via state.stacking). A stacked piece must have at
// least `minSupport` of its base carried with its centroid over the support, AND — accounting
// for tip-over height — its centre of gravity must sit far enough inside the support edge for
// how tall it is (a higher CoG tips more easily under braking/cornering).
export const DEFAULT_MIN_SUPPORT = 0.9; // ≥90% carried → ≤10% overhang
export const DEFAULT_TIP_G = 0.5;       // design lateral acceleration (g) the load must resist without tipping

const box2 = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };

/**
 * Lowest z at which `item` (footprint at `rot`, min-corner (x,y)) rests without intersecting any
 * of `rows` (manifest rows, self excluded by the caller): the floor, or the nearest top face it
 * can sit on. Tucks under overhangs and drops into gaps rather than perching on the tallest thing.
 * @returns {number}
 */
export function restingZ(item, rot, x, y, rows) {
  const f = footprint(item, rot);
  const mb = { x, y, w: f.w, d: f.d };
  const over = rows.filter((r) => footprintsOverlap(mb, box2(r)));
  if (!over.length) return 0;
  const planes = [0];
  for (const r of over) planes.push(r.placement.z + r.item.h);
  planes.sort((a, b) => a - b);
  for (const z of planes) {
    if (z < -EPS) continue;
    // does the piece's vertical span [z, z+h] intersect any overlapping piece?
    if (over.some((r) => zRangesOverlap(z, item.h, r.placement.z, r.item.h))) continue;
    if (z <= EPS) return 0;                                             // rests on the floor
    if (over.some((r) => Math.abs(r.placement.z + r.item.h - z) < EPS)) return z; // rests on a top face
  }
  // Fallback (shouldn't normally trigger): sit on the highest top under the footprint.
  return over.reduce((m, r) => Math.max(m, r.placement.z + r.item.h), 0);
}

/**
 * Support of `item` resting at height `z`: the carried fraction of its footprint, whether its
 * centroid is over the supporting region (won't tip), and the contributing base rows.
 * Floor (z≈0) is always fully supported.
 * @returns {{fraction:number, centroidOK:boolean, bases:Array}}
 */
export function supportAt(item, rot, x, y, z, rows) {
  const f = footprint(item, rot);
  const area = f.w * f.d;
  if (z <= EPS) return { fraction: 1, centroidOK: true, bases: [] };
  const cx = x + f.w / 2, cy = y + f.d / 2;
  let carried = 0; const bases = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rows) {
    if (Math.abs(r.placement.z + r.item.h - z) > 0.5) continue; // top face not at this plane
    const b = box2(r);
    const ox0 = Math.max(x, b.x), ox1 = Math.min(x + f.w, b.x + b.w);
    const oy0 = Math.max(y, b.y), oy1 = Math.min(y + f.d, b.y + b.d);
    // Same edge tolerance as footprintsOverlap: a sliver of contact from float round-off is not a
    // base. Without it a piece merely standing beside another gets counted as resting on it, with a
    // carried fraction of ~0 but a non-empty `bases` — which is enough to make centroidOK true.
    if (ox1 > ox0 + OVERLAP_EPS && oy1 > oy0 + OVERLAP_EPS) {
      carried += (ox1 - ox0) * (oy1 - oy0); bases.push(r);
      minX = Math.min(minX, ox0); maxX = Math.max(maxX, ox1);
      minY = Math.min(minY, oy0); maxY = Math.max(maxY, oy1);
    }
  }
  // `lever` = horizontal distance from the centroid to the nearest support edge (the tip-over
  // moment arm). Small lever + tall piece = tippy.
  const lever = bases.length ? Math.min(cx - minX, maxX - cx, cy - minY, maxY - cy) : 0;
  const centroidOK = bases.length > 0 && cx >= minX - EPS && cx <= maxX + EPS && cy >= minY - EPS && cy <= maxY + EPS;
  return { fraction: area ? carried / area : 0, centroidOK, bases, lever };
}

/**
 * WHY the support `s` (from supportAt) doesn't hold a piece of height `itemH` — or null when it does.
 *  - at least `minSupport` of the base carried, centroid over the support, AND
 *  - height-aware tip check: a box tips about a support edge when lateral accel a·(h/2) exceeds
 *    the lever, so to resist `tipG` of g we require lever ≥ tipG·(h/2). Taller → needs more support.
 * @param {{fraction,centroidOK,lever}} s @param {number} itemH
 * @param {{minSupport?:number, tipG?:number}} [opts]
 */
export function whyUnstableAll(s, itemH, { minSupport = DEFAULT_MIN_SUPPORT, tipG = DEFAULT_TIP_G } = {}) {
  const out = [];
  if (!(s.fraction >= minSupport - EPS && s.centroidOK)) out.push({ code: 'overhang', carried: s.fraction, need: minSupport });
  if (tipG > 0 && s.lever < tipG * (itemH / 2) - EPS) out.push({ code: 'tip', lever: s.lever, need: tipG * (itemH / 2) });
  return out;
}
/** The first reason (whyUnstableAll lists every one — the drop tooltip shows them all). */
export function whyUnstable(s, itemH, opts) { return whyUnstableAll(s, itemH, opts)[0] || null; }
/** The yes/no form, defined from whyUnstable so the two cannot disagree (see geometry.js whyCantStack). */
export function passesStability(s, itemH, opts) { return !whyUnstable(s, itemH, opts); }

/** Is a piece stably supported at `z` (won't tip)? Floor is always stable. */
export function isStable(item, rot, x, y, z, rows, opts) {
  if (z <= EPS) return true;
  return passesStability(supportAt(item, rot, x, y, z, rows), item.h, opts);
}
