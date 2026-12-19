// core/group-place.js — WHERE A MOVED GROUP'S PIECES LAND, and whether that landing is legal.
// Pure: no DOM, no live state reads. The caller supplies the world; this returns the resolved rows
// and a verdict, and the SAME result feeds the drag ghost and the commit — so what you see land is
// what lands. Before this existed those were two code paths that agreed by coincidence.
//
// ── WHAT WAS ACTUALLY WRONG ──────────────────────────────────────────────────────────────────
// A box-selection moves RIGIDLY: every member keeps its offset from the base, `ddz` included. The
// old validity check (`stackFits` in canvas2d) tested bounds and collision per member and stopped
// there — it never called supportAt, canStack or passesStability, all of which `computeDrop` has
// always called for a single piece above the floor.
//
// It is worth being exact about the consequence, because the obvious guess is wrong. Pieces did NOT
// end up committed in mid-air: `state.place()` runs `settleInPlace()` on every write, which re-seats
// every piece on the truck bottom-up. A member dropped at a height nothing reaches silently FELL to
// whatever was actually beneath it. Two real defects came out of that, and neither is "floating
// freight":
//
//   1. THE PREVIEW LIED. The ghost drew each member at its carried `ddz` and the drop was accepted,
//      then settleInPlace moved it somewhere else. What you lined up was not what you got, and
//      nothing said so.
//   2. THE RULES THAT ARE NOT ABOUT HEIGHT WERE NEVER ASKED. settleInPlace corrects z and checks
//      nothing else — not `canStack` (bearsLoad, canBeStacked, maxWeightOnTop) and not
//      `passesStability`. So a group drop could seat a piece on a base that must not be stacked on,
//      or in a position too unsupported to stand, and no code objected. Reachable by construction;
//      every gesture reached for while testing hit the collision check first, so this half is read
//      off the code rather than reproduced through the UI.
//
// ── THE TWO MODES ────────────────────────────────────────────────────────────────────────────
// RIGID keeps every ddz. It preserves the arrangement exactly, and is the honest answer when the
// arrangement is what matters — but it is only placeable where the same supports exist.
//
// RESEAT recomputes each member's height from what is actually beneath it AT THE DESTINATION,
// bottom-up, with already-resolved members counting as supports for the ones above. A stack that
// carries its own supports is unchanged by this — member 2 was on member 1 here and lands on member
// 1 there, at the same height — which is why it is safe as a default. It differs only where the
// support was left behind, and there it agrees in advance with what settleInPlace was going to do
// anyway. That is the point: the ghost now shows the height the piece will actually end at.
//
// Reseat is not "more forgiving" in the sense of skipping a check. Both modes are validated
// identically; reseat simply chooses a different, reachable height first, so a legal landing exists
// where rigid has to refuse. Rigid is now a real choice — keep the arrangement exactly, or do not
// move it — where before it was a promise the commit path quietly broke.

import { footprint, footprintsOverlap } from './geometry.js';
import { restingZ } from './stacking.js';
import { checkPiece } from './placement-check.js';

const EPS = 1e-6;
const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };

/** Weight already resting on `base` within a world — anything above its top face that overlaps it.
 *  Computed from the SUPPLIED world rather than from live state, because half of this world is a
 *  set of pieces that have not been committed yet. */
function loadOn(base, world) {
  const top = base.placement.z + base.item.h, bb = boxOf(base);
  let w = 0;
  for (const r of world) {
    if (r === base) continue;
    if (r.placement.z >= top - EPS && footprintsOverlap(bb, boxOf(r))) w += r.item.weight;
  }
  return w;
}

/**
 * Resolve a group move.
 *
 * @param {object} a
 * @param {Array}  a.members  [{ itemId, item, rot, tipped, ddx, ddy, ddz }] — `item` already
 *                            oriented for `tipped` by the caller (orient() lives in the view).
 * @param {object} a.truck
 * @param {Array}  a.others   manifest rows NOT in the selection — the world that stays put.
 * @param {{x:number,y:number}} a.at  where the base lands.
 * @param {boolean} [a.reseat]  recompute each member's height at the destination.
 * @param {object} [a.stacking] stability thresholds (state.stacking).
 * @returns {{rows:Array<{itemId,item,rot,tipped,x,y,z}>, ok:boolean, why:string|null, refusals:Array,
 *   failed:string|null}}  `rows` is always returned — an invalid landing still has to be DRAWN, in
 *   red. `why` is the first refusal's code and `refusals` all of them (core/placement-check.js), for
 *   the member named by `failed`.
 */
export function resolveGroup({ members, truck, others = [], at, reseat = false, stacking = {}, collect = false }) {
  // Bottom-up. A member can only be supported by one already resolved, and reseat depends on that
  // order: resolve the top of a column before its base and the base is not there to land on.
  const order = [...members].sort((p, q) => p.ddz - q.ddz);
  const rows = [];
  const world = [...others];
  const boxAt = (it, rot, x, y) => { const f = footprint(it, rot); return { x, y, w: f.w, d: f.d }; };
  for (const m of order) {
    const x = at.x + m.ddx, y = at.y + m.ddy;
    let z = reseat ? restingZ(m.item, m.rot, x, y, world) : m.ddz;
    if (reseat) {
      // A member carried ON another member stays above it. restingZ tucks a piece under an overhang
      // — right for one piece, wrong for a group: when the carried crate perched half on a neighbour,
      // its own carton tucked UNDER it, onto the floor, and the refusal then read "spans a 45 in top
      // and an 18 in top" — the 18 being the carton that rode on top of that crate.
      const box = boxAt(m.item, m.rot, x, y);
      for (const [i, q] of order.entries()) {
        const r = rows[i]; if (!r || q === m) continue;
        if (q.ddz + q.item.h <= m.ddz + 0.5 && footprintsOverlap(box, boxAt(q.item, q.rot, r.x, r.y))) z = Math.max(z, r.z + q.item.h);
      }
    }
    const row = { itemId: m.itemId, item: m.item, rot: m.rot, tipped: m.tipped, x, y, z };
    rows.push(row);
    world.push({ item: m.item, placement: { itemId: m.itemId, x, y, z, rot: m.rot } });
  }
  // Validate against the RESOLVED world, so a member resting on another member counts as supported.
  // Each member goes through the SAME per-piece check a single dropped piece does (checkPiece) — this
  // loop used to write that sequence out itself, and had drifted from the single-piece copy.
  // `palletRules` stays off: a group move has always held a pallet's walls, while a single piece may
  // overhang one. That divergence is real and is preserved here, not fixed in passing.
  // `collect`: keep going past the first failing member and report EVERY one (`failures`), so the
  // drag tooltip can say everything that is wrong with this landing at once. Off by default — the
  // nearest-fit search only asks "does it fit", many times per drop, and stops at the first no.
  // `why` / `refusals` / `failed` are the first failure either way.
  const failures = [];
  for (const r of rows) {
    const under = world.filter((o) => o.placement.itemId !== r.itemId);
    const c = checkPiece({ truck, item: r.item, rot: r.rot, x: r.x, y: r.y, z: r.z, rows: under, stacking,
      loadOn: (b) => loadOn(b, under) });
    if (!c.valid) {
      failures.push({ itemId: r.itemId, refusals: c.refusals });
      if (!collect) break;
    }
  }
  if (failures.length) { const f = failures[0]; return { rows, ok: false, why: f.refusals[0].code, refusals: f.refusals, failed: f.itemId, failures }; }
  return { rows, ok: true, why: null, refusals: [], failed: null, failures };
}
