// core/suggest.js — placement SUGGESTIONS for the 2D editor. Pure logic (no DOM): given a
// piece being dragged and the current load, enumerate the candidate spots where it can legally
// land, so the view can highlight them. Two families:
//   - floor slots: open deck positions flush against a wall or an existing piece (the "near
//     other cargo" hints), filtered by geometry.fits.
//   - on-top slots: a bearing piece's top face tiled by the dragged footprint, minus what's
//     already up there — this is the "a carton 1/3 the pallet shows its 3 sections" behaviour.
// The renderer decides how many to draw; this just returns the full set (deterministic order).

import { footprint, footprintsOverlap, zRangesOverlap, fits, canStack } from './geometry.js';

const EPS = 1e-6;
const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };

/** Tile a bearing base's top face by the dragged footprint, dropping tiles already occupied. */
function onTopSlots(item, rot, base, bp, resting) {
  const bf = footprint(base, bp.rot);
  const f = footprint(item, rot);
  if (f.w > bf.w + EPS || f.d > bf.d + EPS) return []; // footprint doesn't fit the base at all
  if (!canStack(base, item, 0)) return [];             // base can't bear it / it can't stack
  const top = bp.z + base.h;
  const cols = Math.max(1, Math.floor((bf.w + EPS) / f.w));
  const rowsN = Math.max(1, Math.floor((bf.d + EPS) / f.d));
  const out = [];
  for (let r = 0; r < rowsN; r++) for (let c = 0; c < cols; c++) {
    const x = bp.x + c * f.w, y = bp.y + r * f.d;
    const slot = { x, y, w: f.w, d: f.d };
    const taken = resting.some((rr) => footprintsOverlap(slot, boxOf(rr)));
    if (!taken) out.push({ x, y, z: top, rot, kind: 'onTop', baseId: base.id });
  }
  return out;
}

/**
 * Open floor positions FLUSH against something: every side of every placed piece, lined up with
 * either end of that side, plus all four corners of the usable deck.
 *
 * It used to anchor only the held piece's TOP-LEFT corner — at the deck's nose/near corner, to the
 * right of a piece (top edges level) and in front of it (left edges level). So a piece could never
 * snap flush to a neighbour's left side or behind it, nor line up on its far edge, and the slot
 * only caught when the cursor was down-and-right of that corner. Reported as "snap to stack only
 * snaps the top left of the held piece".
 */
function floorSlots(item, rot, truck, rows) {
  const f = footprint(item, rot);
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  const x0 = m.nose, x1 = truck.l - m.tail, y0 = m.side, y1 = truck.w - m.side;
  const anchors = [{ x: x0, y: y0 }, { x: x1 - f.w, y: y0 }, { x: x0, y: y1 - f.d }, { x: x1 - f.w, y: y1 - f.d }];
  for (const r of rows) {
    const b = boxOf(r);
    const ys = [b.y, b.y + b.d - f.d], xs = [b.x, b.x + b.w - f.w];   // line up with either end of the side
    for (const y of ys) { anchors.push({ x: b.x + b.w, y }); anchors.push({ x: b.x - f.w, y }); } // tail side, nose side
    for (const x of xs) { anchors.push({ x, y: b.y + b.d }); anchors.push({ x, y: b.y - f.d }); } // far side, near side
  }
  // Only pieces sharing the floor z-band can collide with a z=0 drop.
  const occ = rows.filter((r) => zRangesOverlap(0, item.h, r.placement.z, r.item.h)).map(boxOf);
  const out = [], seen = new Set();
  for (const a of anchors) {
    const key = `${a.x.toFixed(2)}|${a.y.toFixed(2)}`;
    if (seen.has(key)) continue; seen.add(key);
    const box = { x: a.x, y: a.y, z: 0, w: f.w, d: f.d };
    if (fits(truck, box, occ)) out.push({ x: a.x, y: a.y, z: 0, rot, kind: 'floor', baseId: null });
  }
  return out;
}

/**
 * The slot the cursor at (cx, cy) is aiming at: of the slots whose footprint contains the cursor, the
 * HIGHEST (a stack outranks the floor beneath it), then the one whose centre is NEAREST the cursor —
 * with flush slots on every side of a piece, several overlap, and "the first in the list" would be the
 * nose/near one again. Pure; the canvas calls it.
 */
export function slotAt(slots, w, d, cx, cy) {
  let best = null, bestDist = Infinity;
  for (const sl of slots || []) {
    if (!(cx >= sl.x && cx <= sl.x + w && cy >= sl.y && cy <= sl.y + d)) continue;
    const dist = Math.hypot(sl.x + w / 2 - cx, sl.y + d / 2 - cy);
    if (!best || sl.z > best.z + EPS || (Math.abs(sl.z - best.z) <= EPS && dist < bestDist)) { best = sl; bestDist = dist; }
  }
  return best;
}

/**
 * All candidate landing spots for `item` at rotation `rot` on `truck`, given the current
 * `rows` (manifestForTruck output, with the dragged piece already excluded by the caller).
 * @returns {Array<{x,y,z,rot,kind:'floor'|'onTop',baseId:string|null}>} ordered by (z,y,x)
 */
export function suggestSlots(item, rot, truck, rows, opts = {}) {
  if (!item || !truck) return [];
  const out = floorSlots(item, rot, truck, rows);
  for (const base of rows) {
    if (!base.item.bearsLoad) continue;
    const bTop = base.placement.z + base.item.h;
    const resting = rows.filter((r) => r !== base && r.placement.z >= bTop - EPS && footprintsOverlap(boxOf(base), boxOf(r)));
    out.push(...onTopSlots(item, rot, base.item, base.placement, resting));
  }
  out.sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
  return out;
}
