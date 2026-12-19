// Invariant — a TOTAL / SUBTOTAL row is never imported as cargo, never excluded on a hunch, and never
// dropped unseen.
//
// Reported: "make sure it doesn't add in total rows. If it suspects a total row, have it check context
// and numerical totals." Two causes, both closed:
//   - the table path dropped a row only when it had no description AND no dimensions, so a row whose
//     description reads "TOTAL" came through as cargo; and
//   - the AI prompt's ROW FIDELITY rule told the model to keep every data row — totals included.
//
// The rule, in core/import-table.js flagExclusions: SUSPECT (labelled a total in any cell, or no
// description and no dimensions but a number) AND CHECK (its qty or weight equals the sum of the cargo
// rows above, done in code) → excluded, with the evidence. Suspect alone → KEPT, with a visible
// warning — a total that disagrees with its rows is the best sign a line is missing. A sum alone,
// unlabelled with real dimensions, is never touched.
//
// And the twin failure: a footer with no description and no dimensions used to be DROPPED unseen by
// toReviewRows. It is now kept and shown excluded, because "12 pcs match the sum of the 11 rows above"
// is the one confirmation an operator gets that the import is complete.
import { parseDelimited, detectMapping, toReviewRows, flagExclusions, isTotalLabel } from '../js/core/import-table.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const read = (lines) => {
  const rows = parseDelimited(lines.join('\n'));
  return flagExclusions(toReviewRows(rows.slice(1), detectMapping(rows[0])));
};
const H = 'Qty,Description,L,W,H,Weight,Dim unit,Weight unit,Group';
const A = '2,Machine parts,48,40,45,300,in,lb,Quandrel Petroleum';   // 2 × 300
const B = '3,Drums,24,24,36,150,in,lb,Quandrel Petroleum';           // 3 × 150 → 5 pcs, 1,050 per-piece total
const code = (r) => r?.excluded?.code;

// --- the label matcher: narrow on purpose
for (const s of ['TOTAL', 'Total:', 'Totals', 'Sub-total', 'Subtotal', 'Grand Total', 'Total 12 pkgs', 'SUM', '合计', '小计', '总计']) {
  ok(isTotalLabel(s), `"${s}" is a total label`);
}
for (const s of ['Total Station', 'Totally fragile', 'Summary', 'Total weight', 'Machine parts', '']) {
  ok(!isTotalLabel(s), `"${s}" is not a total label`);
}

// --- suspected AND it adds up → excluded, with the evidence
{
  const r = read([H, A, B, 'TOTAL,,,,,1050,,lb,']);           // label in the QTY column; per-piece weight sum
  ok(code(r[2]) === 'total', 'a TOTAL row matching Σ qty × weight is excluded');
  ok(/1,050/.test(r[2]?.excluded?.reason || ''), `the reason quotes the evidence (${r[2]?.excluded?.reason})`);
  ok(!r[0].excluded && !r[1].excluded, 'the cargo rows above are untouched');
}
{
  const r = read([H, A, B, '5,TOTAL,,,,,,,']);
  ok(code(r[2]) === 'total', 'a TOTAL row matching Σ qty is excluded');
}
{
  const r = read([H, '2,Machine parts,48,40,45,600,in,lb,', '3,Drums,24,24,36,450,in,lb,', 'Total:,,,,,1050,,,']);
  ok(code(r[2]) === 'total', 'a total matching Σ weight as LINE totals is excluded');
}
{
  const r = read([H, A, B, '合计,,,,,1050,,,']);
  ok(code(r[2]) === 'total', 'a Chinese 合计 row is caught the same way');
}

// --- the bare footer: no label, no description, no dimensions — used to vanish unseen
{
  const r = read([H, A, B, '5,,,,,1050,,,']);
  ok(r.length === 3, `the footer is KEPT in the review, not dropped (${r.length} rows)`);
  ok(code(r[2]) === 'total', 'and shown excluded as a total');
}

// --- suspected but it does NOT add up → kept, with a visible warning
{
  const r = read([H, A, B, '6,TOTAL,,,,,,,']);
  ok(!r[2].excluded, 'a TOTAL that disagrees with its rows is NOT excluded on its label alone');
  ok(r[2].flag?.code === 'totalMismatch', 'it carries a mismatch flag');
  ok(/5 pcs/.test(r[2].flag?.reason || '') && /6 pcs/.test(r[2].flag?.reason || ''),
    `the flag says what the rows come to and what the total says (${r[2].flag?.reason})`);
}

// --- a wrong total after a subtotal names BOTH sums, so a wrong subtotal and a wrong grand total
//     can be told apart (an early draft quoted only the block, which read as "5" for a total meant as 10)
{
  const r = read([H, A, B, 'Subtotal,,,,,1050,,lb,', '1,Pallet jack,60,27,48,200,in,lb,', '4,Cartons,20,20,20,50,in,lb,', '6,TOTAL,,,,,,,']);
  const f = r[5]?.flag?.reason || '';
  ok(/since the previous total come to 5 pcs/.test(f), `it gives the block's sum (${f})`);
  ok(/all 4 rows above come to 10 pcs/.test(f), 'and the grand sum');
}

// --- a sum alone never excludes: a real line can equal the rows above
{
  const r = read([H, A, B, '5,Pallet jack,60,27,48,200,in,lb,Zafrin Oil']);
  ok(!r[2].excluded && !r[2].flag, 'an unlabelled row with real dimensions is untouched even when its qty equals the sum');
}
{
  const r = read([H, A, '1,Total Station,30,20,15,40,in,lb,Zafrin Oil']);
  ok(!r[1].excluded && !r[1].flag, 'a product called "Total Station" is cargo');
}
{
  const r = read([H, A, '4,Spare parts,,,,80,,lb,']);
  ok(!r[1].excluded && !r[1].flag, 'a real line missing its dimensions is not mistaken for a total');
  ok((r[1].warnings || []).includes('missing L/W/H'), 'it keeps its ordinary missing-dims warning');
}

// --- subtotals and a grand total
{
  const r = read([H,
    '2,Crates,40,40,40,100,in,lb,', '3,Crates,40,40,40,100,in,lb,', 'Subtotal,,,,,500,,,',
    '1,Drums,24,24,36,200,in,lb,', '4,Cartons,20,20,20,50,in,lb,', 'Subtotal,,,,,400,,,',
    'Grand total,,,,,900,,,']);
  ok(code(r[2]) === 'total' && code(r[5]) === 'total', 'each subtotal is excluded against its own block');
  ok(code(r[6]) === 'total', 'the grand total is excluded against all the cargo above');
  ok([0, 1, 3, 4].every((i) => !r[i].excluded), 'every cargo row survives');
}

// --- noise is still dropped: no description, no dimensions, no number, no label
{
  const rows = parseDelimited([H + ',Remarks', A + ',', ',,,,,,,,,Prepared by QA'].join('\n'));
  const r = toReviewRows(rows.slice(1), detectMapping(rows[0]));
  ok(r.length === 1, `a stray note in an unmapped column is not turned into a row (${r.length})`);
}

// --- AI-shaped rows (no qtyGiven field) go through the same check
{
  const ai = [
    { qty: 2, description: 'Machine parts', l: 48, w: 40, h: 45, weight: 300, provenance: {} },
    { qty: 3, description: 'Drums', l: 24, w: 24, h: 36, weight: 150, provenance: {} },
    { qty: 5, description: 'TOTAL', l: '', w: '', h: '', weight: 1050, provenance: {} },
  ];
  const before = JSON.stringify(ai);
  const r = flagExclusions(ai);
  ok(code(r[2]) === 'total', 'a total the model emitted anyway is caught in code');
  ok(JSON.stringify(ai) === before, 'the input rows are not mutated');
}

console.log(fail ? `inv-total-rows: ${pass} passed, ${fail} FAILED` : `inv-total-rows: ${pass} passed`);
process.exit(fail ? 1 : 0);
