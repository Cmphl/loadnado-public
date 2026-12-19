// core/walls.js — segment a trailer load into WALLS. Pure logic (no DOM), read-only over placements.
//
// A wall = the set of pieces whose NOSE faces sit at approximately the same depth. This is what a
// loader physically does: set a row of faces flush, build it up, step back, start the next row. It's
// also what makes an elevation honest — everything in a wall is at the same depth, so drawing it
// face-on hides nothing behind anything (a top-down map cannot express the height dimension).
//
// Clustered by nose-edge x with a tolerance (not fixed slices, which guillotine pieces; not guillotine
// seams, which collapse an interlocked load into one occluded panel). A stacked piece belongs to the
// wall of its OWN nose-edge cluster.

import { footprint } from './geometry.js';

// Nose-edge clustering tolerance (canonical inches). Pieces set flush by hand are NOT at identical x
// — the snap grid is 1", and a dragged row has faces at e.g. 214, 214, 215. Too tight → nine walls
// that should be three; too loose → separate rows merge into one occluded panel. ~2–3" holds a
// hand-built row together without swallowing the next row (rows are a piece-depth apart). Same
// posture as WSAME_LAT: a named constant, tuned against real loads.
export const WALL_TOL_IN = 3;

const noseX = (row) => row.placement.x;                                   // nose-facing edge (x=0 side)
const tailX = (row) => row.placement.x + footprint(row.item, row.placement.rot).w; // tail-facing edge

/**
 * Cluster placements into walls by nose-edge x, nose→tail. Pure.
 * @param {Array<{item:object, placement:{x:number,y:number,z:number,rot:number,itemId:string}}>} placements
 *        the trailer's manifest rows (a placement joined to its item — footprint needs the dims).
 * @param {object} [truck]  reserved for future per-truck tolerance; unused today.
 * @param {{tol?:number}} [opts]  tol overrides WALL_TOL_IN (inches).
 * @returns {Array<{id:number, xMin:number, xMax:number, placementIds:string[]}>}  one per wall, nose→tail.
 */
export function segmentWalls(placements, truck, opts = {}) {
  const tol = opts.tol != null ? opts.tol : WALL_TOL_IN;
  const rows = (placements || []).slice().sort((a, b) => noseX(a) - noseX(b));
  const walls = [];
  let cur = null, prevNose = null;
  for (const r of rows) {
    const nx = noseX(r), tx = tailX(r);
    if (!cur || nx - prevNose > tol) {                 // gap beyond tolerance → a new wall begins
      cur = { id: walls.length + 1, xMin: nx, xMax: tx, placementIds: [] };
      walls.push(cur);
    }
    cur.xMin = Math.min(cur.xMin, nx);
    cur.xMax = Math.max(cur.xMax, tx);
    cur.placementIds.push(r.placement.itemId ?? r.item.id);
    prevNose = nx;                                       // single-link on nose-edge (rows are far apart)
  }
  return walls;
}
