// Acceptance — a CSV/Excel header that names its units is believed.
//
// Reported from a real import: a sheet headed "Weight (kg) | MAWB | HAWB | PLT | col 5 | LWH - inches"
// came in with the dimensions marked cm. Two separate defects, both silent:
//
//  1. "LWH - inches" matched no dimension keyword at all — the header cleans to "lwhinches", and the
//     keyword list had 'dims'/'dimensions'/'lxwxh'/'size' but not 'lwh'. So the column wasn't mapped,
//     the operator pointed it at L×W×H by hand, and…
//  2. …the hand-remap rebuilt the mapping from the dropdowns alone, dropping the unit the header had
//     named. The rows fell back to the panel's default. A 49-inch pallet became a 49 cm one with the
//     correct number, 49, on screen the entire time — the worst shape a units bug can take.
//
// The same blind spot covered separate "L (in) | W (in) | H (in)" columns, which didn't map either:
// "L (in)" cleans to "lin", and the single-letter key 'l' is too short for the substring pass.
import { detectMapping, unitsFromHeader, toReviewRows } from '../js/core/import-table.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// --- the header from the report ---
const REPORTED = ['Weight (kg)', 'MAWB', 'HAWB', 'PLT', 'col 5', 'LWH - inches'];
{
  const m = detectMapping(REPORTED);
  ok(m.dims === 5, `"LWH - inches" is recognised as the dimensions column (got ${m.dims})`);
  ok(m.__dimUnit === 'in', `…and its unit is read as inches, not left to the default (got ${m.__dimUnit})`);
  ok(m.weight === 0 && m.__weightUnit === 'kg', `"Weight (kg)" maps to weight in kg (got ${m.weight} / ${m.__weightUnit})`);
  ok(m.group === 1 && m.subgroup === 2, `MAWB → group, HAWB → sub-group (got ${m.group} / ${m.subgroup})`);
}

// The unit has to survive onto the actual rows — that's what the review table and the commit read.
{
  const m = detectMapping(REPORTED);
  const rows = toReviewRows([['819', '000-99001129', 'XMPL1000002', '6', '', '49 x 39 x 56']], m);
  ok(rows.length === 1, `one data row in, one review row out (got ${rows.length})`);
  ok(rows[0].dimUnit === 'in', `the review row is in inches (got ${rows[0].dimUnit})`);
  ok(rows[0].weightUnit === 'kg', `and its weight in kg (got ${rows[0].weightUnit})`);
  ok(rows[0].l === 49 && rows[0].w === 39 && rows[0].h === 56, `dims split correctly (got ${rows[0].l}/${rows[0].w}/${rows[0].h})`);
}

// --- the hand-remap path: units must be re-read, not dropped ---
{
  // What the importer rebuilds from the dropdowns when the operator re-points a column: fields only.
  const handMapped = { weight: 0, group: 1, subgroup: 2, dims: 5 };
  ok(handMapped.__dimUnit === undefined, 'a dropdown-rebuilt map genuinely carries no unit (the bug)');
  const units = unitsFromHeader(REPORTED, handMapped);
  ok(units.__dimUnit === 'in', `unitsFromHeader recovers "in" from the header (got ${units.__dimUnit})`);
  ok(units.__weightUnit === 'kg', `…and "kg" (got ${units.__weightUnit})`);
  const rows = toReviewRows([['819', '000-99001129', 'XMPL1000002', '6', '', '49 x 39 x 56']], { ...handMapped, ...units });
  ok(rows[0].dimUnit === 'in', 'a re-mapped column produces rows in the header’s unit');
}

// --- shapes that were also missed, and shapes that must NOT be misread ---
const CASES = [
  [['Qty', 'L (in)', 'W (in)', 'H (in)', 'Weight (lbs)'], { l: 1, w: 2, h: 3, __dimUnit: 'in', __weightUnit: 'lb' }, 'separate L/W/H with a parenthesised unit'],
  [['Qty', 'Dimensions mm', '', '', 'Weight kg'], { l: 1, __dimUnit: 'mm', __weightUnit: 'kg' }, 'merged dimensions header spanning three columns'],
  [['Commodity', 'L x W x H (CM)', 'G.W.(KG)'], { dims: 1, __dimUnit: 'cm', __weightUnit: 'kg' }, 'uppercase units and a G.W. weight header'],
  [['Qty', 'L"', 'W"', 'H"', 'Weight'], { l: 1, __dimUnit: 'in' }, 'inch marks instead of a word'],
  [['Qty', 'Dims (m)', 'Weight (kgs)'], { dims: 1, __dimUnit: 'm', __weightUnit: 'kg' }, 'metres'],
  [['Qty', 'Description', 'L', 'W', 'H', 'Weight'], { l: 2, __dimUnit: undefined, __weightUnit: undefined }, 'no unit named → nothing invented'],
];
for (const [header, want, why] of CASES) {
  const m = detectMapping(header);
  for (const [k, v] of Object.entries(want)) {
    ok(m[k] === v, `${why}: ${k} = ${JSON.stringify(v)} (got ${JSON.stringify(m[k])})`);
  }
}

// --- proof the unit-suffix strip can't eat ordinary headers ---
// It only fires after a real separator, because a bare suffix match would truncate normal words:
// "Item" ends in "m", "Total" in "l". Both of these mapped correctly before and must still.
{
  const m = detectMapping(['Item', 'Total', 'Package type', 'Order, PO', 'Container No']);
  ok(m.description === 0, `"Item" still maps to description, not eaten by the "m" suffix (got ${m.description})`);
  ok(m.kind === 2, `"Package type" still maps to the type column (got ${m.kind})`);
  ok(m.group === 4, `"Container No" still maps to group (got ${m.group})`);
  ok(m.subgroup === 3, `"Order, PO" still maps to sub-group — "PO" is not a unit (got ${m.subgroup})`);
  ok(m.__dimUnit === undefined && m.__weightUnit === undefined, 'and no units are invented from any of them');
}

console.log(`\naccept-csv-header-units: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
