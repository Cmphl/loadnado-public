import assert from 'node:assert/strict';
import { blankProfile, readDefinition, validateProfile, writeDefinition } from '../js/core/intake-format.js';
import { perPieceWeight, previewIntake } from '../js/core/intake-profiles.js';
import { buildXlsx } from '../js/core/xlsx.js';
import { readXlsx } from '../js/core/xlsx-read.js';

const table = {
  ...blankProfile(), name: 'Example packing list', weightBasis: 'total', row: 2,
  format: '"Units" = {qty}\n"Size" = {dims}\n"Line kg" = {weight}\n"Batch" = {group}\n"Item" = {description}',
};
const packed = previewIntake(table, { text: 'Packing list\r\nSIZE;Batch;Line kg;Item;units\r\n100x80x90;A;200;Display cases;4\r\n' });
assert.equal(packed.pieces, 4);
assert.equal(packed.rows[0].sourceLoc, 'Row 3');
assert.equal(packed.rows[0].provenance.consolidationRef, 'A');
assert.equal(perPieceWeight(packed.rows[0].weight, packed.rows[0].qty, table.weightBasis), 50);
assert.equal(writeDefinition('table', 'header', readDefinition('table', 'header', table.format)), table.format);
const workbook = buildXlsx([{ name: 'Cargo', rows: [['Title'], ['Size','Batch','Line kg','Item','Units'], [], ['100x80x90','A',200,'Display cases',4]] }]);
const sheet = await readXlsx(workbook.buffer, { physicalRows: true, maxRows: 3000, maxColumns: 200 });
const fromExcel = previewIntake(table, { rows: sheet });
assert.equal(fromExcel.pieces, 4);
assert.equal(fromExcel.rows[0].sourceLoc, 'Row 4');
assert.throws(() => previewIntake(table, { text: 'Packing list\nSize;Size;Batch;Line kg;Item;units\n' }), /Duplicate heading/);
assert.throws(() => previewIntake(table, { text: 'Packing list\nSize;Batch;Line kg;Item\n' }), /Missing heading/);
const malformed = previewIntake(table, { text: 'Packing list\nSize;Batch;Line kg;Item;units\n2x3x4 cubits;A;10;Boxes;1.5' });
assert.equal(malformed.rows[0].qty, '');
assert.ok(malformed.rows[0].warnings.includes('Unknown dimension unit'));
const positional = { ...blankProfile(), name: 'Positions', by: 'position', width: 3, format: 'A = {qty}\nB = {dims}\nC = {weight}' };
assert.throws(() => previewIntake(positional, { text: '2,30x30x40,15,new' }), /expected 3/);
assert.equal(previewIntake(positional, { text: '2,30x30x40,15' }).pieces, 2);
assert.throws(() => previewIntake(positional, { text: '8000,30x30x40,15' }), /5[0,]?000/);

const manifest = {
  ...blankProfile('manifest'), name: 'Manifest example', weightBasis: 'total',
  format: 'record "Shipment: {group}"\nfield "Consignment: {subgroup}"\nfield "Pieces: {count}"\nitem "Cargo: {qty} x {dims} | {weight} | {description}"\nignore "Note:"',
};
const sample = { text: 'Shipment: North Pier\nConsignment: NP-042\nPieces: 7\nCargo: 4 x 100x80x90 | 200 | Display cases\n' +
  'Cargo: 2 x 120x100x110 | 150 | Racks\nNote: test\nShipment: South Pier\nCargo: 1 x 20x25x30 | 24 | Lamps\nunknown' };
const dryRun = previewIntake(manifest, sample);
assert.equal(dryRun.pieces, 7);
assert.equal(dryRun.rows[0].provenance.consignmentRef, 'NP-042');
assert.equal(dryRun.rows[2].provenance.consignmentRef, '');
assert.equal(dryRun.rows[2].provenance.consolidationRef, 'South Pier');
assert.equal(dryRun.rows[2].sourceLoc, 'Line 8');
assert.ok(dryRun.issues.some((issue) => /differs from 6/.test(issue.message)));
assert.ok(dryRun.issues.some((issue) => issue.severity === 'skipped'));
assert.ok(dryRun.issues.some((issue) => issue.loc === 'Line 9'));
const broken = previewIntake(manifest, { text: 'Shipment: Safe group\nCargo: 1 x 10x10x10 | 10 | Box\nShipment: \nCargo: 1 x 10x10x10 | 10 | Not in the prior group' });
assert.equal(broken.rows.length, 1);
assert.ok(broken.issues.some((issue) => /Malformed record start/.test(issue.message)));
assert.equal(writeDefinition('manifest', 'header', readDefinition('manifest', 'header', manifest.format)), manifest.format);

const inline = {
  ...blankProfile('manifest'), name: 'Inline references', dimUnit: 'in', weightUnit: 'lb',
  format: 'anchor "REF-{group:9999}"\ninline "REF-{group:9999} ({subgroup}) : {items}"\nsplit ";"\nitem "{qty} for {dims}"',
};
const inlineSample = { text: 'REF-0021 (Outlet) : 2 for 20x30x40; 1 for 30×35×40\nREF-0022 (Outlet) :\n3 for 20X30X40' };
const run = previewIntake(inline, inlineSample);
assert.equal(run.issues.length, 0);
assert.equal(run.rows.length, 3);
assert.equal(run.pieces, 6);
assert.deepEqual(run.rows.map((row) => row.provenance.consolidationRef), ['0021', '0021', '0022']);
assert.ok(run.rows.every((row) => row.weight === '' && row.dimUnit === 'in'));
assert.ok(!JSON.stringify(validateProfile(inline).profile).includes('Outlet'));
assert.throws(() => validateProfile({ ...table, version: 2 }), /version/);
assert.throws(() => validateProfile({ ...table, shipment: 'not part of the schema' }), /does not contain/);
assert.throws(() => validateProfile({ ...table, format: '"Bad" = {invalid}' }), /supported field/);
console.log('Intake profiles: table, headers, weights, multi-line manifests, anchored inline records, and portable schema passed.');
