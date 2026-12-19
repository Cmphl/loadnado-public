// core/nudge.js — pure spatial helpers for pushing cargo around (no DOM):
//   nudge()      — move a piece by (dx,dy) and shove same-level pieces it runs into along
//                  the push direction, cascading, within the trailer bounds.
//   stackAbove() — the set of pieces resting (transitively) on a given piece, so a whole
//                  column can be dragged or carried together.
// Shared by the arrow-key nudge, shift-drag-stack, and (future) drop-time auto-nudge.

import { footprint, footprintsOverlap, zRangesOverlap } from './geometry.js';

const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, z: r.placement.z, h: r.item.h, w: f.w, d: f.d }; };

/**
 * Move piece `moverId` by (dx,dy) on the floor and push any same-level pieces it collides
 * with in the SAME direction (cascading). Purely axis-aligned: exactly one of dx/dy is set.
 * @param {Array<{item,placement}>} rows  pieces on the truck
 * @param {string} moverId
 * @param {number} dx  @param {number} dy   (one is 0)
 * @param {{xMin,xMax,yMin,yMax}} bounds     usable interior
 * @returns {Map<string,{x:number,y:number}>|null}  new positions for every moved piece, or
 *          null if the push has no room (something would cross a wall).
 */
export function nudge(rows, moverId, dx, dy, bounds) {
  if (!dx && !dy) return null;
  const boxes = new Map();
  for (const r of rows) boxes.set(r.item.id, boxOf(r));
  const mover = boxes.get(moverId);
  if (!mover) return null;
  mover.x += dx; mover.y += dy;

  const axis = dx !== 0 ? 'x' : 'y';
  const positive = (dx + dy) > 0;
  const zHit = (a, b) => zRangesOverlap(a.z, a.h, b.z, b.h);
  const xyHit = (a, b) => footprintsOverlap(a, b);

  const moved = new Set([moverId]);
  const queue = [moverId];
  let guard = 0;
  while (queue.length && guard++ < 5000) {
    const b = boxes.get(queue.shift());
    for (const [oid, o] of boxes) {
      if (moved.has(oid) || !zHit(b, o) || !xyHit(b, o)) continue;
      if (axis === 'x') o.x = positive ? b.x + b.w : b.x - o.w; // shove trailing/leading edge flush
      else o.y = positive ? b.y + b.d : b.y - o.d;
      moved.add(oid); queue.push(oid);
    }
  }

  const eps = 1e-6;
  for (const id of moved) {
    const b = boxes.get(id);
    if (b.x < bounds.xMin - eps || b.y < bounds.yMin - eps ||
        b.x + b.w > bounds.xMax + eps || b.y + b.d > bounds.yMax + eps) return null; // no room
  }
  const out = new Map();
  for (const id of moved) { const b = boxes.get(id); out.set(id, { x: b.x, y: b.y }); }
  return out;
}

/**
 * The WHOLE vertical column a piece belongs to: the connected set of pieces linked by
 * resting-on/supporting adjacency, walked in BOTH directions from `id`. Grabbing any piece
 * in a stack yields the entire stack. Includes `id`.
 * @returns {Set<string>}
 */
export function fullStack(rows, id) {
  const boxes = new Map(rows.map((r) => [r.item.id, boxOf(r)]));
  const set = new Set([id]);
  const touches = (a, b) => footprintsOverlap(a, b) &&
    (Math.abs(a.z - (b.z + b.h)) < 0.5 || Math.abs(b.z - (a.z + a.h)) < 0.5);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [aid, a] of boxes) {
      if (!set.has(aid)) continue;
      for (const [bid, b] of boxes) {
        if (set.has(bid) || !touches(a, b)) continue;
        set.add(bid); grew = true;
      }
    }
  }
  return set;
}

/**
 * Item ids of the pieces resting (directly or transitively) on `baseId`, INCLUDING baseId.
 * A piece rests on another when its underside is flush with the other's top and their
 * footprints overlap.
 * @returns {Set<string>}
 */
export function stackAbove(rows, baseId) {
  const set = new Set([baseId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (set.has(r.item.id)) continue;
      const rb = boxOf(r);
      for (const s of rows) {
        if (!set.has(s.item.id)) continue;
        const sb = boxOf(s);
        if (Math.abs(rb.z - (sb.z + sb.h)) < 0.5 && footprintsOverlap(rb, sb)) { set.add(r.item.id); grew = true; break; }
      }
    }
  }
  return set;
}
