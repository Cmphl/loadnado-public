// Acceptance — the packing-list template and the AI prompt round-trip through the importer.
//
// The template used to ship two example rows under a button that said "Download a blank CSV", and
// people imported them as five phantom pieces of cargo. It now ships BLANK, with the example moved to
// a separate "How to use" sheet and into the prompt that teaches any chatbot the format. That split
// only works if four things stay true, and each is pinned here against the REAL importer, not a copy:
//
//   1. Every template header is claimed by the column mapper for the field it names.
//   2. The data the importer reads from the template — CSV, and the workbook's first sheet — is the
//      header row and nothing else. The How-to sheet's example row is never read as cargo.
//   3. The example in the prompt, pasted back the way a chatbot returns it (a sentence, then a ```
//      fence), comes through the paste path as exactly the row it shows. If the prompt and the
//      reader ever disagree, the no-API-key route silently produces wrong cargo.
//   4. A saved copy of the OLD template is caught: its example rows are marked excluded, while a real
//      row that merely shares a description is not.
import { TEMPLATE_HEADERS, TEMPLATE_EXAMPLE, templateCsv, templateWorkbook, aiPrompt, extractFencedBlock }
  from '../js/core/intake-template.js';
import { parseDelimited, detectMapping, toReviewRows, looksLikeCargoTable, flagExclusions } from '../js/core/import-table.js';
import { buildXlsx } from '../js/core/xlsx.js';
import { readXlsx } from '../js/core/xlsx-read.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// The paste path, exactly as ui/import-panel.js runs it for a pasted table.
const readPasted = (text) => {
  const rows = parseDelimited(extractFencedBlock(text));
  const map = detectMapping(rows[0] || []);
  return { map, isTable: looksLikeCargoTable(map), rows: toReviewRows(rows.slice(1), map) };
};

// --- 1. Every header lands on its own field.
const want = { qty: 'Qty', description: 'Description', l: 'L', w: 'W', h: 'H', weight: 'Weight per piece',
  dimunit: 'Dim unit', wtunit: 'Weight unit', group: 'Group', subgroup: 'Sub-group' };
const map = detectMapping([...TEMPLATE_HEADERS]);
for (const [field, header] of Object.entries(want)) {
  ok(map[field] === TEMPLATE_HEADERS.indexOf(header), `"${header}" maps to ${field} (got column ${map[field]})`);
}
ok(TEMPLATE_HEADERS.every((_, i) => Object.values(map).includes(i)), 'no template column is left unmapped');

// --- 2. The template carries no data rows.
const csvRows = parseDelimited(templateCsv());
ok(csvRows.length === 1, `the CSV template is the header row only (${csvRows.length} rows)`);

const book = await readXlsx(buildXlsx(templateWorkbook()).buffer);
ok(book.length === 1, `the workbook's imported sheet is the header row only (${book.length} rows)`);
ok(JSON.stringify(book[0]) === JSON.stringify([...TEMPLATE_HEADERS]), 'the imported header row is exactly the template headers');
const howTo = templateWorkbook()[1];
ok(howTo.rows.some((r) => r.some((c) => (c?.v ?? c) === TEMPLATE_EXAMPLE[1])),
  'the example row DOES exist — on the How to use sheet (else check 2 proves nothing)');

// --- 3. The prompt's example, pasted back like a chatbot reply, is exactly the row it shows.
const reply = 'Sure — here is your packing list as CSV:\n\n' + aiPrompt().match(/```csv\n[\s\S]*?```/)[0] + '\n\nLet me know if you need changes.';
const back = readPasted(reply);
ok(back.isTable, 'a chatbot reply with prose around the fence is recognised as a cargo table');
ok(back.rows.length === 1, `it yields exactly one row (${back.rows.length})`);
const r = back.rows[0] || {};
const [qty, desc, l, w, h, wt, du, wu, grp, sub] = TEMPLATE_EXAMPLE;
ok(r.qty === qty && r.description === desc, `qty and description survive (${r.qty}, ${r.description})`);
ok(r.l === l && r.w === w && r.h === h, `dimensions survive (${r.l}×${r.w}×${r.h})`);
ok(r.weight === wt, `weight per piece survives (${r.weight})`);
ok(r.dimUnit === du && r.weightUnit === wu, `units survive (${r.dimUnit}, ${r.weightUnit})`);
ok(r.provenance?.consolidationRef === grp && r.provenance?.consignmentRef === sub, 'group and sub-group survive');
ok(!readPasted('Just some notes about the load.\nNothing tabular here.').isTable, 'prose is not mistaken for a cargo table');

// --- 4. A saved copy of the old template.
const oldTemplate = [
  'Qty,Description,L,W,H,Weight,Dim unit,Weight unit,Group,Sub-group',
  '2,Widgets,48,40,45,320,in,lb,ACME,Store-12',
  '3,Machine parts,53,49,49,410,cm,kg,000-55667788,XMPL1000003',
  // REAL: identical to example row 2 in every field but the shipment. Only the group check tells it
  // apart — a fixture differing in qty too would pass with that check deleted, and an earlier draft did.
  '3,Machine parts,53,49,49,410,cm,kg,Zafrin Oil,XMPL1000002',
].join('\n');
const flagged = flagExclusions(readPasted(oldTemplate).rows);
ok(flagged[0]?.excluded?.code === 'legacyExample', 'old example row 1 is excluded');
ok(flagged[1]?.excluded?.code === 'legacyExample', 'old example row 2 is excluded');
ok(!flagged[2]?.excluded, 'a real row matching an old example in everything but the shipment is NOT excluded');
ok(flagged.length === 3, 'excluded rows are kept in the review, not removed');

console.log(fail ? `accept-intake-template: ${pass} passed, ${fail} FAILED` : `accept-intake-template: ${pass} passed`);
process.exit(fail ? 1 : 0);
