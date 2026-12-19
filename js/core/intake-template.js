// core/intake-template.js — the packing-list template, and the prompt that teaches any AI chatbot to
// fill it in. Pure data + string builders (no DOM): the import panel downloads / copies what this
// returns, and test/accept-intake-template.mjs proves the format the prompt ASKS for is the format the
// importer READS.
//
// WHY A PROMPT AND NOT AN EXAMPLE ROW. The template used to ship two example rows under a button that
// said "Download a blank CSV". People filled it in around them and imported two phantom lines — five
// pieces of cargo that did not exist. But an example is exactly what a chatbot needs to produce the
// format reliably. So the two audiences are split: the data sheet a person fills in is truly blank,
// and the example lives in the copied prompt and on the template's separate "How to use" sheet. The
// importer reads only a workbook's FIRST sheet (core/xlsx-read.js), so the instructions physically
// cannot be imported as cargo.
//
// EVERY value here ships in the app and gets pasted into third-party chatbots, so it is drawn only
// from the synthetic set in CLAUDE.md — never a real consignee, waybill or house reference.

/** The header row. Each name is one the column mapper (core/import-table.js detectMapping) claims for
 *  the intended field — "Weight per piece" by substring, which keeps the most common packing-list
 *  ambiguity (one piece, or the whole line?) answered in the header itself. */
export const TEMPLATE_HEADERS = Object.freeze(
  ['Qty', 'Description', 'L', 'W', 'H', 'Weight per piece', 'Dim unit', 'Weight unit', 'Group', 'Sub-group']);

/** The one worked example — in the prompt and on the How-to sheet, never on the data sheet. */
export const TEMPLATE_EXAMPLE = Object.freeze(
  [2, 'Machine parts', 48, 40, 45, 320, 'in', 'lb', 'Quandrel Petroleum', 'XMPL1000001']);

/** The example rows the template shipped before this change. Copies people saved still carry them,
 *  so the importer recognises them (see isLegacyExampleRow) instead of loading them as cargo. These
 *  are the exact strings that were shipped — kept verbatim for matching, not used as example data. */
const LEGACY_EXAMPLES = Object.freeze([
  { qty: 2, description: 'widgets', l: 48, w: 40, h: 45, weight: 320, tier1: 'acme', tier2: 'store-12' },
  { qty: 3, description: 'machine parts', l: 53, w: 49, h: 49, weight: 410, tier1: '000-55667788', tier2: 'xmpl1000003' },
]);

const csvCell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csvLine = (cells) => cells.map(csvCell).join(',');

/** The CSV template: the header row and nothing else. */
export function templateCsv() { return csvLine(TEMPLATE_HEADERS) + '\r\n'; }

/** What each column means — shared by the How-to sheet and the prompt so the two cannot drift. */
const COLUMN_HELP = Object.freeze([
  ['Qty', 'How many identical pieces are on this line.', 'Yes — 1 if blank'],
  ['Description', 'What the cargo is.', 'Recommended'],
  ['L, W, H', 'Length, width and height of ONE piece.', 'Yes'],
  ['Weight per piece', 'The weight of ONE piece — not the total for the line.', 'Yes'],
  ['Dim unit', 'in, cm, mm or m. If blank, Loadnado uses the unit chosen on its import panel.', 'Recommended'],
  ['Weight unit', 'lb or kg. If blank, Loadnado uses the unit chosen on its import panel.', 'Recommended'],
  ['Group', 'The shipment this line belongs to — a customer, master waybill or container.', 'Optional'],
  ['Sub-group', 'A finer split inside the group — a house waybill, order or PO.', 'Optional'],
]);

/** Sheets for core/xlsx.js buildXlsx: the blank "Cargo" sheet FIRST (the only one the importer
 *  reads), then "How to use". */
export function templateWorkbook() {
  const head = (v) => ({ v, bold: true, fill: 'E8EEF5', border: true });
  const cargo = {
    name: 'Cargo',
    rows: [TEMPLATE_HEADERS.map(head)],
    cols: [8, 28, 8, 8, 8, 16, 10, 12, 24, 18].map((width) => ({ width })),
    freeze: 1,
  };
  const t = (v, extra = {}) => ({ v, wrap: true, ...extra });
  // Prose rows run across all three columns; a 22-wide column A would wrap them into a narrow tower.
  const rows = [], merges = [];
  const prose = (cell) => { rows.push([cell]); merges.push(`A${rows.length}:C${rows.length}`); };
  const row = (cells) => rows.push(cells);
  prose(t('How to fill in the Loadnado cargo template', { bold: true }));
  row([]);
  prose(t('Fill in the "Cargo" sheet — it is the only sheet Loadnado reads. One row per line on your packing list. This sheet is never imported.'));
  prose(t('Do not add total, subtotal or summary rows. Leave a cell empty rather than guessing.'));
  row([]);
  row([t('Column', { bold: true }), t('What to put in it', { bold: true }), t('Needed?', { bold: true })]);
  for (const [c, what, need] of COLUMN_HELP) row([t(c), t(what), t(need)]);
  row([]);
  prose(t('EXAMPLE — the format only. Do not copy this row into the Cargo sheet.', { bold: true, color: '9A5A00' }));
  row(TEMPLATE_HEADERS.map((h) => t(h, { bold: true })));
  row(TEMPLATE_EXAMPLE.map((v) => t(v)));
  row([]);
  prose(t('Using an AI chatbot instead', { bold: true }));
  prose(t('In Loadnado, click "Copy AI prompt". Paste it into any AI chatbot together with your packing list. '
    + 'Copy the chatbot\'s reply, paste it into Loadnado\'s paste box and click "Parse paste". '
    + 'Check the rows in the review before you commit them.'));
  const how = { name: 'How to use', cols: [{ width: 22 }, { width: 70 }, { width: 18 }], rows, merges };
  return [cargo, how];
}

/** The prompt a person pastes into ANY chatbot, followed by their packing list. */
export function aiPrompt() {
  return [
    'Convert the packing list I paste below into CSV for a load-planning app.',
    '',
    'Reply with ONLY the CSV, inside one code block, using exactly this header row:',
    csvLine(TEMPLATE_HEADERS),
    '',
    'Rules:',
    '- One row per line item on the packing list. Qty is the number of identical pieces on that line.',
    '- L, W and H are the dimensions of ONE piece. Copy the numbers as written. Do not convert units.',
    '- Dim unit is in, cm, mm or m — whatever the packing list uses.',
    '- Weight per piece is the weight of ONE piece. If the list only gives a total for the line, divide it by Qty.',
    '- Weight unit is lb or kg.',
    '- Group is the shipment the line belongs to (a customer, master waybill or container). Sub-group is a finer split inside it (a house waybill, order or PO). Leave both empty if the list does not say.',
    '- Do NOT include total, subtotal or summary rows, repeated header rows, notes or signatures — only cargo lines.',
    '- Copy reference numbers exactly as written.',
    '- If a value is missing, leave the cell empty. Do not guess.',
    '',
    'Example of the output format:',
    '```csv',
    csvLine(TEMPLATE_HEADERS),
    csvLine(TEMPLATE_EXAMPLE),
    '```',
    '',
    'Packing list:',
    '',
  ].join('\n');
}

/** A chatbot reply usually wraps the CSV in a ``` fence, often with a sentence above it. If there is a
 *  fenced block, return only its contents — otherwise the text unchanged. parseDelimited sniffs the
 *  delimiter from the FIRST line, so a leading "Here is your CSV:" would otherwise decide it. */
export function extractFencedBlock(text) {
  const m = String(text ?? '').match(/```[^\n]*\n([\s\S]*?)```/);
  return m ? m[1] : String(text ?? '');
}

/** Is this review row one of the template's old example rows, left in a saved copy? Matched on every
 *  field the old template filled, so a real shipment that merely shares a description is not caught. */
export function isLegacyExampleRow(r) {
  if (!r) return false;
  const low = (s) => String(s ?? '').trim().toLowerCase();
  const same = (a, b) => Number.isFinite(+a) && Math.abs(+a - b) < 1e-9;
  return LEGACY_EXAMPLES.some((ex) => same(r.qty, ex.qty) && low(r.description) === ex.description
    && same(r.l, ex.l) && same(r.w, ex.w) && same(r.h, ex.h) && same(r.weight, ex.weight)
    && low(r.provenance?.consolidationRef) === ex.tier1 && low(r.provenance?.consignmentRef) === ex.tier2);
}
