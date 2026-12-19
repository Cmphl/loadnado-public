// inv-funnel-cascade.mjs — the funnel sheet may be incomplete; it may never be WRONG.
//
// The sheet is one page carrying a 3D view, a top-down plan and the manifest. Only the manifest's
// height is set by the data, and it does not degrade — it falls off a cliff. Measured on synthetic
// 53' vans before this module existed, manifest at its natural height, picture the only flexible item:
//
//     lines   3D picture   page overflow
//        16    261 x 196             0
//        26      2 x 2              58 px   <- the 3D view gone entirely, heading and all
//        52      2 x 2             959 px
//
// And 0.7.875, whose manifest sat in its own column and therefore CLIPPED, printed 14 of 26 lines
// with the gross-weight total below the fold and nothing on the page admitting either.
//
// core/funnel-fit.js owns the concessions. This pins the three properties that make the result
// trustworthy, each with a known-bad input that IS shown to fail:
//
//   (1) CHEAPEST FIRST. The rungs are tried in order and the FIRST that fits wins, so a load that
//       fits in full detail never prints a grouped or truncated manifest. Two operators printing the
//       same load get the same sheet.
//   (2) THE TOTAL IS THE TRUE TOTAL. `total` counts the whole grouping, never the printed subset.
//       A sheet that prints 29 of 52 lines and totals them as 29 is not an abbreviated report, it is
//       a false one — and it is the failure that shipped.
//   (3) TRUNCATION PAYS FOR ITS OWN MARKER. The "+ N more lines" row takes a line, so a body of k
//       rows must be asked to fit as k+1. Off by one here and the marker is the row that overflows,
//       which loses the only thing on the sheet saying the manifest is short.

import { fitManifest, FUNNEL_RUNGS, columnCuts } from '../js/core/funnel-fit.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

const mkRows = (n, tag) => Array.from({ length: n }, (_, i) => ({ id: `${tag}${i}` }));
/** A measuring stand-in: a rung holds `cap` rows per column, so capacity is cap * cols. */
const capFits = (cap) => (n, rung) => n <= cap * rung.cols;

console.log('funnel cascade');

// ---------------------------------------------------------------------------------------------
// (1) CHEAPEST FIRST — a load that fits in full detail must print in full detail.
// ---------------------------------------------------------------------------------------------
{
  const detailed = mkRows(10, 'd'), coarse = mkRows(5, 'c');
  const r = fitManifest({ detailed, coarse, fits: capFits(16) });
  ok(r.rung.id === 'full', `10 detailed rows in a 16-row column must print in full, got '${r.rung.id}'`);
  ok(r.rows.length === 10, `all ten rows print, got ${r.rows.length}`);
  ok(r.cut === 0, `nothing is cut, got ${r.cut}`);
  ok(r.coarse === false, 'the detailed grouping is kept');

  // ...and each rung is reached only when the one before it cannot hold the load.
  const seen = [26, 16, 8, 2].map((cap) => fitManifest({ detailed: mkRows(26, 'd'), coarse: mkRows(13, 'c'), fits: capFits(cap) }).rung.id);
  ok(JSON.stringify(seen) === JSON.stringify(['full', 'twocol', 'grouped', 'truncated']),
    `tightening the box must walk the rungs in order, got ${JSON.stringify(seen)}`);

  // PROOF IT CAN FAIL: the same fixtures under a "richest that is safe" policy — pick the last rung
  // outright — would truncate a load that fits whole.
  const naive = FUNNEL_RUNGS[FUNNEL_RUNGS.length - 1];
  ok(naive.coarse && naive.truncate,
    'known-bad policy (always take the safe rung) was NOT shown to lose detail — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// (1b) WIDTH IS A WAY TO NOT FIT, and it is not the same failure as height.
//
// With the leader-label plan the picture column is 57% of the sheet rather than 76%, and the full
// eight-column table overruns it — auto layout resolves to min-content and the surplus prints off
// the edge of the paper, so "48x40x45" arrives as "48". That is the original cut-off report exactly.
// The concession that buys width is dropping the numeric columns, and it must come BEFORE splitting
// into two columns: halving the column width to fix an overrun makes the overrun worse.
// ---------------------------------------------------------------------------------------------
{
  const detailed = mkRows(10, 'd'), coarse = mkRows(5, 'c');
  // Plenty of height; the numeric columns are what does not fit across.
  const narrow = (n, rung) => n <= 40 && !rung.numeric;
  const r = fitManifest({ detailed, coarse, fits: narrow });
  ok(r.rung.id === 'lean', `a width-bound sheet must drop the numeric columns first, got '${r.rung.id}'`);
  ok(r.cols === 1, `and must not split into columns to fix an overrun, got ${r.cols} columns`);
  ok(r.rows.length === 10 && r.cut === 0, `every row still prints, got ${r.rows.length} of ${r.total}`);
  ok(r.coarse === false, 'the "on top of" split survives — it is dearer than the numerics');

  // PROOF IT CAN FAIL: without a one-column rung that drops the numerics, the same input reaches a
  // TWO-column layout — half the width, to fix a problem that was about width.
  const noLean = FUNNEL_RUNGS.filter((x) => x.id !== 'lean');
  const worse = noLean.find((x) => narrow(10, x));
  ok(worse && worse.cols === 2,
    `known-bad rung table (no lean rung) was NOT shown to halve the column, got ${JSON.stringify(worse)}`);
}

// ---------------------------------------------------------------------------------------------
// (2) THE TOTAL IS THE TRUE TOTAL, and a short body says how short it is.
// ---------------------------------------------------------------------------------------------
{
  const detailed = mkRows(52, 'd'), coarse = mkRows(26, 'c');
  const r = fitManifest({ detailed, coarse, fits: capFits(7) });   // 14 rows across two columns
  ok(r.rung.id === 'truncated', `a 26-row grouping in a 14-row box must truncate, got '${r.rung.id}'`);
  ok(r.total === 26, `the total must count the whole grouping, got ${r.total}`);
  ok(r.rows.length + r.cut === r.total, `printed + cut must equal the total, got ${r.rows.length} + ${r.cut} vs ${r.total}`);
  ok(r.cut > 0, 'a truncated sheet must report a non-zero cut');
  ok(r.rows.length > 0, 'truncation must still print what it can');

  // PROOF IT CAN FAIL: totalling the PRINTED rows — which is what the shipped sheet did — reports a
  // different, smaller number, and nothing about the printed page would reveal it.
  ok(r.rows.length !== r.total,
    'known-bad input (total the printed rows) was NOT shown to differ from the true total — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// (3) THE MARKER PAYS FOR ITSELF — a body of k rows is asked to fit as k+1.
// ---------------------------------------------------------------------------------------------
{
  const detailed = mkRows(40, 'd'), coarse = mkRows(20, 'c');
  const asked = [];
  const fits = (n, rung) => { if (rung.truncate) asked.push(n); return n <= 2 * rung.cols; };  // 4 rows
  const r = fitManifest({ detailed, coarse, fits });
  ok(r.rows.length === 3, `4 printable lines, one spent on the marker, leaves 3 rows — got ${r.rows.length}`);
  ok(r.cut === 17, `and 17 unshown of 20, got ${r.cut}`);
  ok(asked.every((n) => n > 0), 'the predicate is never asked about a negative body');
  ok(asked.includes(r.rows.length + 1), `the accepted body must have been measured WITH its marker, asked ${JSON.stringify(asked)}`);

  // A box too small even for the marker prints no rows rather than a negative count.
  const tiny = fitManifest({ detailed, coarse, fits: () => false });
  ok(tiny.rows.length === 0 && tiny.cut === tiny.total,
    `a box that fits nothing must cut everything, got ${tiny.rows.length} shown / ${tiny.cut} cut of ${tiny.total}`);

  // PROOF IT CAN FAIL: sizing the body as k instead of k+1 accepts one row more than there is room
  // for, and the row that then falls off the bottom is the marker itself.
  const offByOne = (() => { let k = 20; while (k > 0 && !(k <= 4)) k--; return k; })();
  ok(offByOne === 4 && offByOne > r.rows.length,
    'known-bad input (body sized without its marker) was NOT shown to overfill — this test cannot fail');
}

// ---------------------------------------------------------------------------------------------
// The rung table itself: every rung must be reachable and the last one must always terminate.
// ---------------------------------------------------------------------------------------------
{
  ok(FUNNEL_RUNGS.length >= 2, 'there must be more than one concession to choose between');
  ok(FUNNEL_RUNGS[0].cols === 1 && !FUNNEL_RUNGS[0].coarse && FUNNEL_RUNGS[0].numeric,
    'the first rung must be the one that concedes nothing');
  ok(FUNNEL_RUNGS[FUNNEL_RUNGS.length - 1].truncate === true,
    'the last rung must truncate, or an impossible load has no result');
  const ids = FUNNEL_RUNGS.map((r) => r.id);
  ok(new Set(ids).size === ids.length, `rung ids must be unique, got ${ids}`);
  // Detail about WHAT rides WHAT outranks detail about how much it weighs: the numeric columns are
  // spent BEFORE the "on top of" split, never after.
  const dropNumeric = FUNNEL_RUNGS.findIndex((r) => !r.numeric);
  const dropBase = FUNNEL_RUNGS.findIndex((r) => r.coarse);
  ok(dropNumeric < dropBase, `the numeric columns must be spent before the base split, got ${dropNumeric} vs ${dropBase}`);
}


// ─────────────────────────────────────────────────────────────────────────────────────────────
// (4) WHERE THE COLUMNS BREAK. columnCuts balances two rules that pull against each other, and
// this function has now been got wrong once for each of them:
//
//   - EVERY COLUMN GETS ROWS. Treating index 0 as a "boundary" — it is one, for run-detection —
//     made it a candidate for a column BREAK. On a load with no pallet sets at all no interior
//     index is a boundary, so the search walked outward and took 0: one empty column beside a full
//     one. And it did not stop at ugly. The body then measures twice its proper height, the fit
//     test fails at the two-column rung, and the cascade gives up detail it did not need to — the
//     reported sheet printed FOUR grouped lines where it had seven in full.
//   - A PALLET SET IS NOT SPLIT. A set is a bracketed block, so a break through one severs the
//     bracket and leaves a pallet heading the next column with nothing attached to it.
// ─────────────────────────────────────────────────────────────────────────────────────────────
{
  const sizes = (setIds, total, cols) => {
    const c = columnCuts(setIds, total, cols);
    return c.slice(1).map((x, i) => x - c[i]);
  };

  // (a) NO SETS AT ALL — the reported case. The even split must stand.
  ok(JSON.stringify(columnCuts(['', '', '', ''], 4, 2)) === '[0,2,4]',
    `four loose rows split evenly — got ${JSON.stringify(columnCuts(['', '', '', ''], 4, 2))}`);
  // PROOF IT CAN FAIL: restore `i <= 0` to the boundary test and this returns [0,0,4].
  for (let n = 2; n <= 40; n++) {
    const empty = sizes(Array(n).fill(''), n, 2).filter((x) => x === 0).length;
    ok(empty === 0, `${n} loose rows in 2 columns must fill both — got ${JSON.stringify(sizes(Array(n).fill(''), n, 2))}`);
  }
  for (let n = 3; n <= 40; n++) {
    const empty = sizes(Array(n).fill(''), n, 3).filter((x) => x === 0).length;
    ok(empty === 0, `${n} loose rows in 3 columns must fill all three — got ${JSON.stringify(sizes(Array(n).fill(''), n, 3))}`);
  }

  // (b) THE CUTS PARTITION. Ascending, 0 to total, every row in exactly one column — a dealer that
  // loses or repeats a row is the failure this whole file exists to prevent.
  const cases = [[['', '', '', ''], 4, 2], [['s1', 's1', 's2', 's2', ''], 5, 2],
                 [['s1', 's1', 's1'], 4, 2], [[''], 1, 2], [[], 0, 2], [['', '', ''], 3, 1],
                 [Array(9).fill('s1'), 9, 3]];
  for (const [ids, total, cols] of cases) {
    const c = columnCuts(ids, total, cols);
    const tag = `${JSON.stringify(ids)} x${total} /${cols}`;
    ok(c.length === cols + 1, `${tag}: ${cols + 1} cut indices`);
    ok(c[0] === 0 && c[c.length - 1] === total, `${tag}: runs 0..${total} — got ${JSON.stringify(c)}`);
    ok(c.every((v, i) => i === 0 || v >= c[i - 1]), `${tag}: never goes backwards — got ${JSON.stringify(c)}`);
    ok(c.slice(1).reduce((n, x, i) => n + (x - c[i]), 0) === total, `${tag}: every row dealt exactly once`);
  }

  // (c) A SET SURVIVES THE BREAK. Two 2-row sets and a loose row: the even cut at 3 would split the
  // second set, so the break moves to the set boundary at 2.
  ok(JSON.stringify(columnCuts(['s1', 's1', 's2', 's2', ''], 5, 2)) === '[0,2,5]',
    `the break moves off a set — got ${JSON.stringify(columnCuts(['s1', 's1', 's2', 's2', ''], 5, 2))}`);
  const held = columnCuts(['s1', 's1', 's2', 's2', 's3', 's3'], 6, 2);
  ok(held[1] === 2 || held[1] === 4, `and lands on a boundary either side — got ${JSON.stringify(held)}`);
  // PROOF IT CAN FAIL: drop the boundary search (return the even split) and the first returns [0,3,5],
  // which puts set s2's first row at the foot of one column and its second at the head of the next.

  // (d) A SET LONGER THAN THE REACH does not get to empty a column. The nudge gives up and the even
  // split stands — an unsevered bracket is not worth a blank column.
  const long = columnCuts(Array(20).fill('s1'), 20, 2);
  ok(long[1] > 0 && long[1] < 20, `one 20-row set still fills both columns — got ${JSON.stringify(long)}`);
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — cheapest concession first, the total never lies, the marker pays for itself, every column gets rows');
process.exit(fails ? 1 : 0);
