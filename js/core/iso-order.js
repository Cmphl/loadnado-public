// core/iso-order.js — painter's ordering for axis-aligned boxes in the iso projection.
// Pure logic (no DOM) so it can be unit-tested. The read-only iso view (render/iso.js)
// uses it to decide draw order; nothing here knows about canvas.

import { footprint } from './geometry.js';

/**
 * Order placements back-to-front for painting. The viewer sits toward +x (tail), +y
 * (near side) and +z (up), so box B is NEARER than A — and must be drawn LATER — when B
 * is separated toward +x, +y, or +z from A. We build that "in front of" relation and
 * topologically sort it, using the origin-corner depth (x+y+z) only to break ties among
 * boxes with no ordering constraint. Replaces a naive x+y+z sort that mis-ordered boxes
 * of unequal size (a long piece could paint over a shorter one sitting in front of it).
 * @param {Array<{item, placement}>} rows
 * @returns {Array<{item, placement}>} same rows, back-to-front
 */
export function painterOrder(rows) {
  const b = rows.map((r) => {
    const f = footprint(r.item, r.placement.rot);
    return { r, x: r.placement.x, y: r.placement.y, z: r.placement.z,
      dx: f.w, dy: f.d, dz: r.item.h, key: r.placement.x + r.placement.y + r.placement.z };
  });
  const n = b.length;
  const inFrontOf = (a, c) => c.x >= a.x + a.dx || c.y >= a.y + a.dy || c.z >= a.z + a.dz;
  const adj = Array.from({ length: n }, () => []); // i -> [j]: i drawn before j
  const indeg = new Array(n).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i === j) continue;
    if (inFrontOf(b[i], b[j]) && !inFrontOf(b[j], b[i])) { adj[i].push(j); indeg[j]++; }
  }
  const out = [], taken = new Array(n).fill(false);
  const avail = [];
  for (let i = 0; i < n; i++) if (indeg[i] === 0) avail.push(i);
  while (out.length < n) {
    if (!avail.length) for (let i = 0; i < n; i++) if (!taken[i]) avail.push(i); // cycle guard
    let pick = 0; // among available, draw the farthest (smallest origin depth) first
    for (let k = 1; k < avail.length; k++) if (b[avail[k]].key < b[avail[pick]].key) pick = k;
    const i = avail.splice(pick, 1)[0];
    if (taken[i]) continue;
    taken[i] = true; out.push(b[i].r);
    for (const j of adj[i]) if (--indeg[j] === 0 && !taken[j]) avail.push(j);
  }
  return out;
}
