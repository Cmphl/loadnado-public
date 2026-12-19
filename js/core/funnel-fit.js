// core/funnel-fit.js — WHAT THE FUNNEL SHEET GIVES UP, AND IN WHAT ORDER, when the manifest is
// longer than the sheet can hold. Pure: no DOM, no measuring. The caller supplies a `fits` predicate
// that knows the actual box; this module owns the ORDER of concessions and the promise underneath
// them.
//
// WHY THIS EXISTS. The funnel sheet is one page holding a 3D view, a top-down plan and the manifest.
// The manifest is the only part whose height is set by the data, and it does not degrade gracefully
// — it falls off a cliff. Measured on synthetic 53' vans (8/13/18/26 consignments), with the manifest
// at its natural height and the picture the only thing able to shrink:
//
//     lines   3D picture   page overflow
//        10    568 x 427             0     <- the load this was designed against
//        16    261 x 196             0
//        26      2 x 2              58 px  <- the 3D view is GONE, heading and all
//        36      2 x 2             395 px
//        52      2 x 2             959 px
//
// The picture collapses rather than the manifest because the manifest sits at its natural height and
// the picture is the only flexible item — the same flex-column trap that flattened the totals band
// and broke the report scroller. Third time. And the top-down plan survives at full size throughout,
// because it is in the OTHER grid column, so the sheet still looks like a sheet: it simply has no 3D
// on it and runs off the bottom of the paper.
//
// The version shipping before this (0.7.875) failed differently and worse: its manifest was in its
// own column, so it CLIPPED — 14 of 26 lines printed, the gross-weight total was below the fold, and
// nothing on the page said either had happened.
//
// THE PROMISE. A funnel sheet may be less detailed than the full report. It may be incomplete. It
// may never be WRONG:
//   - the totals line always reports the true line and piece counts, never the printed subset;
//   - a truncated body always carries a printed row saying how many lines are not shown;
//   - the concessions run in a fixed order, cheapest first, so two operators printing the same load
//     get the same sheet.
//
// THE ORDER, cheapest first. Each rung buys roughly twice the previous one and costs something the
// reader can name:
//   0  full detail, one column                    — costs nothing
//   1  drop the numeric columns                   — costs Wt / L x W x H
//   2  two columns                                — costs vertical room, buys twice the rows
//   3  fall back to the shipment-line grouping    — costs the "on top of" split
//   4  truncate, and print the count not shown    — costs the tail of the manifest
//
// Rung 1 exists because the sheet can run out of WIDTH as well as height, and the two failures look
// nothing alike. With the leader-label plan the picture column is 57% of the sheet rather than 76%,
// and the full eight-column table overflows it — printing "48" where "48x40x45" belongs and losing
// the rest off the edge of the paper. That is the same defect as the original cut-off report, so the
// caller's `fits` predicate must answer for both dimensions, and there must be a rung that buys
// width without also halving the rows.
//
// Rung 2 is deliberately below rung 1: losing "Wt ea / Line wt / L x W x H" costs a reader numbers
// they can get from the full report, while losing the "on top of" split costs them the one thing
// this sheet was changed to say. Detail about WHAT rides WHAT outranks detail about how much it
// weighs, on a sheet whose job is to be carried to the trailer.

/** The rungs, in the order they are tried. Exported so the view and the tests share one list. */
export const FUNNEL_RUNGS = Object.freeze([
  Object.freeze({ id: 'full',      cols: 1, coarse: false, numeric: true,  note: '' }),
  Object.freeze({ id: 'lean',      cols: 1, coarse: false, numeric: false, note: '' }),
  Object.freeze({ id: 'twocol',    cols: 2, coarse: false, numeric: false, note: '' }),
  Object.freeze({ id: 'grouped',   cols: 2, coarse: true,  numeric: false, note: 'grouped' }),
  Object.freeze({ id: 'truncated', cols: 2, coarse: true,  numeric: false, note: 'grouped', truncate: true }),
]);

/**
 * Choose the richest manifest presentation that fits.
 *
 * @param {object}   a
 * @param {Array}    a.detailed  rows split by what each piece rests on (rep.manifestDetailed)
 * @param {Array}    a.coarse    rows grouped by shipment line (rep.manifest)
 * @param {(n:number, rung:object)=>boolean} a.fits
 *        Does a body of `n` rows fit, rendered under `rung`? Called with the rung being tried.
 *        The caller measures; this module never does. It must answer for WIDTH as well as height —
 *        a table that overruns its column prints off the edge of the paper, and a height-only
 *        predicate reports that as a fit.
 * @returns {{rows:Array, rung:object, cut:number, total:number, coarse:boolean, cols:number,
 *            numeric:boolean, note:string}}
 *   `rows` is what to print, `total` is the true line count of the grouping that produced it, and
 *   `cut` is how many of them are not printed (0 unless the last rung was reached).
 */
export function fitManifest({ detailed, coarse, fits }) {
  const src = (rung) => (rung.coarse ? coarse : detailed);
  for (const rung of FUNNEL_RUNGS) {
    const all = src(rung);
    if (!rung.truncate) {
      if (fits(all.length, rung)) return result(all, all, rung, 0);
      continue;
    }
    // LAST RUNG. Find the largest printable body, remembering that the "+ N more" row occupies one
    // line itself — so a body of k rows costs k+1. Linear from the top: the caller's predicate is a
    // measurement and monotonic in n, and the counts here are tens, not thousands.
    let k = all.length;
    while (k > 0 && !fits(k + 1, rung)) k--;
    return result(all.slice(0, k), all, rung, all.length - k);
  }
  // Unreachable while FUNNEL_RUNGS ends in a truncating rung, but a caller may pass a shorter list
  // in a test; degrade to the coarse rows whole rather than returning nothing.
  return result(coarse, coarse, FUNNEL_RUNGS[FUNNEL_RUNGS.length - 1], 0);
}

function result(rows, all, rung, cut) {
  return { rows, rung, cut, total: all.length, coarse: !!rung.coarse, cols: rung.cols,
           numeric: !!rung.numeric, note: rung.note };
}

/**
 * WHERE TO BREAK A MANIFEST INTO COLUMNS. Pure: indices in, indices out.
 *
 * Two rules, and they pull against each other:
 *   - EVERY COLUMN GETS ROWS. A cut at 0 or at the end is not a split, it is an empty column beside
 *     a full one — and it costs more than it looks: the body then measures twice its proper height,
 *     the caller's fit test fails at the two-column rung, and the cascade gives up detail it did not
 *     need to. That is what a reported sheet showed — one blank column, and a manifest dropped to
 *     the grouped rung with four lines where it had seven.
 *   - A PALLET SET IS NOT SPLIT. A set is a bracketed block (cargo lines, then the pallet carrying
 *     them), so a break through the middle of one severs the bracket and leaves a pallet at the head
 *     of the next column with nothing visibly attached to it.
 *
 * The even split wins by default and is nudged to the nearest set boundary within a short reach.
 * When no boundary is near — including the common case of a load with NO pallet sets at all, where
 * there are no boundaries anywhere — the even split stands.
 *
 * @param {string[]} setIds  one per BODY row: the pallet set it belongs to, '' for loose freight.
 * @param {number} total     rows to deal, which may exceed setIds.length by the "+ N more" row.
 * @param {number} cols
 * @param {number} reach     how far the break may be nudged to reach a boundary.
 * @returns {number[]} cols+1 cut indices, ascending, from 0 to total.
 */
export function columnCuts(setIds, total, cols, reach = 3) {
  const n = Math.max(1, Math.floor(cols) || 1);
  const t = Math.max(0, Math.floor(total) || 0);
  if (t <= 0) return Array(n + 1).fill(0);        // still cols+1 indices; the caller indexes by column
  if (n === 1) return [0, t];
  const body = setIds ? setIds.length : 0;
  // A boundary is a place a run of one set ENDS. 0 and `t` are run edges but they are not places to
  // break a column, which is the whole distinction this got wrong.
  const boundary = (i) => i > 0 && i < t && (i > body || setIds[i] !== setIds[i - 1]);
  // EVEN distribution: the first `t % n` columns take one extra row. Ceil-packing instead loads the
  // early columns and can leave a later one with nothing — four rows in three columns came out
  // 2 / 2 / 0, which is the same empty-column failure by a different route.
  const base = Math.floor(t / n), extra = t % n;
  const cuts = [0];
  let ideal = 0;
  for (let c = 1; c < n; c++) {
    ideal += base + (c - 1 < extra ? 1 : 0);       // the IDEAL position, so a nudge cannot compound
    let best = ideal;
    for (let d = 1; d <= reach; d++) {             // d = 0 is `ideal`, already the default
      if (boundary(ideal - d)) { best = ideal - d; break; }
      if (boundary(ideal + d)) { best = ideal + d; break; }
    }
    cuts.push(Math.min(Math.max(best, cuts[cuts.length - 1]), t));
  }
  cuts.push(t);
  return cuts;
}
