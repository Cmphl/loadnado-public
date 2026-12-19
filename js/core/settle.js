// core/settle.js — THE NEAREST PLACE A GROUP ACTUALLY FITS. Pure: no DOM, no measuring, no state.
// The caller supplies a `resolve(x, y)` that answers whether the group lands legally there; this
// owns only the ORDER in which candidate positions are tried, and the promise that the first answer
// is the nearest one.
//
// ── WHY A SEARCH AT ALL ──────────────────────────────────────────────────────────────────────
// Dropping a box-selection was all-or-nothing: land exactly where the cursor said, or the whole
// selection was unplaced and returned to staging. On a packed trailer that is most drops. Nudging
// eight pieces two inches and watching them fly off the deck is not a refusal an operator can read
// as "not there" — it reads as the tool throwing the work away.
//
// ── THE ORDER, AND WHY IT IS FIXED ───────────────────────────────────────────────────────────
// Candidates are every offset on the grid step within `maxOffset`, sorted by true Euclidean
// distance, then by dx, then by dy. Three consequences worth naming:
//
//   - (0,0) SORTS FIRST, so a drop that is already legal returns itself and the search is a no-op.
//     The feature can never move a group that did not need moving.
//   - NEAREST MEANS NEAREST. The obvious alternative — a nested loop growing a square outward —
//     orders by ring (Chebyshev), which diverges from distance once a ring's corner overtakes the
//     next ring's edge, from radius 3 out: it returns the diagonal (3,3) at 4.24 ahead of the
//     straight (0,4) at 4.00. The group jumps sideways when a shorter move existed, which reads as
//     arbitrary. Sorting on d² fixes the order for one sort of a few hundred entries.
//   - TIES RESOLVE BY RULE, NOT BY LUCK. Four candidates can be exactly equidistant. The dx/dy
//     tiebreak is not there to make repeated calls agree — they would anyway — but to make the
//     winner independent of the order this loop happens to build the list in, so that rewriting the
//     generation (rings, a mirrored quadrant, a reversed scan) cannot quietly move the freight to a
//     different one of the four.
//
// ── WHY IT IS CAPPED ─────────────────────────────────────────────────────────────────────────
// `maxOffset` is not a performance guard, though it helps. A search with no ceiling will happily
// find a gap at the far end of a 53-footer and put the selection there — which is a worse outcome
// than a refusal, because the operator has to notice it happened and then find the pieces. Past the
// cap the honest answer is "not here", and the caller can leave the group where it was.

/**
 * Find the nearest position at which the group fits.
 *
 * @param {object} a
 * @param {(x:number, y:number) => boolean} a.fits  does the group land legally with its base there?
 *        The caller resolves and validates; this module never does either.
 * @param {{x:number, y:number}} a.from   the position the operator actually aimed at.
 * @param {number} a.step                 grid increment to search on (canonical inches).
 * @param {number} a.maxOffset            furthest the group may be moved from `from`.
 * @returns {{x:number, y:number, dx:number, dy:number, moved:boolean} | null}
 *   null when nothing within the cap fits — the caller should leave the group alone, not eject it.
 */
export function nearestFit({ fits, from, step = 1, maxOffset = 24 }) {
  if (!(step > 0) || !(maxOffset >= 0)) return fits(from.x, from.y) ? { ...from, dx: 0, dy: 0, moved: false } : null;
  const n = Math.floor(maxOffset / step);
  const max2 = maxOffset * maxOffset;
  const cands = [];
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const dx = i * step, dy = j * step;
      const d2 = dx * dx + dy * dy;
      if (d2 > max2) continue;                       // a disc, not a square — "nearest" is radial
      cands.push({ dx, dy, d2 });
    }
  }
  cands.sort((p, q) => p.d2 - q.d2 || p.dx - q.dx || p.dy - q.dy);
  for (const c of cands) {
    const x = from.x + c.dx, y = from.y + c.dy;
    if (fits(x, y)) return { x, y, dx: c.dx, dy: c.dy, moved: c.d2 > 0 };
  }
  return null;
}

/** How many positions `nearestFit` will test for a given step and cap — the caller's cost budget.
 *  Exported so a caller can size its search against a frame rather than discovering it at runtime. */
export function candidateCount(step = 1, maxOffset = 24) {
  if (!(step > 0)) return 0;
  const n = Math.floor(maxOffset / step), max2 = maxOffset * maxOffset;
  let c = 0;
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    if ((i * step) ** 2 + (j * step) ** 2 <= max2) c++;
  }
  return c;
}
