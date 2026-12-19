// Acceptance — a piece resting on cargo is never reported as standing on the floor.
//
// Reported against a real plan: "there should be 2 Quandrel pieces on top of the Zafrin box but it only
// shows 1." Both halves of that are one defect in how the top-down map partitions pieces into
// vertical columns.
//
// The rule was `columns.find((c) => overlapFrac(c.foot, b) > 0.5)`, with the overlap normalised by
// the smaller footprint. An 80" pipe laid ACROSS a row of 48×40 pallets overlaps each of them by
// only 30-40%, so it cleared the bar on none of them and `find` returned nothing — at which point
// the code started a NEW column with that pipe as its base. The poster draws a column by its first
// piece, so a pipe sitting at z=50 was drawn as a floor footprint in a stack of one, while the
// pallet underneath it lost a layer from its callout.
//
// The same logic existed TWICE — core/crew-report.js (the poster) and core/report.js (the stack
// callouts) — with the same bug in both, which is why they agreed with each other and disagreed with
// the trailer. They now share one implementation; the last case here is what would catch a re-fork.
//
// 0.7.871 — WHAT THIS TEST ASSERTS CHANGED, AND WHY. The property is the same and is now stronger:
// an elevated piece must never be reported as standing on the floor. What changed is how the poster
// proves it. It used to emit ONE rect per column, at the floor piece's footprint, so the proof was
// "the pipe is drawn nowhere". Measured on four real trailers, that meant 86 of 168 pieces — 51% —
// were absent from a drawing whose entire job is to show what is on the deck. The poster now emits
// one rect per piece, sorted by z and painted floor-first, so the pipe IS drawn, at its own height,
// over the pallets it rests on. The assertions below therefore check placement rather than absence:
// every piece that should be drawn is drawn, at its own footprint, and its z is honest.
// Cartons riding a pallet stay out — they are inside the pallet's envelope, not on the deck.
import { state, resetState, addTruck, addItem, place, manifestForTruck } from '../js/core/state.js';
import { createTruck, createItem, createPlacement, createGroup } from '../js/core/model.js';
import { buildCrewReport, buildColumns } from '../js/core/crew-report.js';
import { buildReport } from '../js/core/report.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// The reported shape, reduced: a row of 48×40 pallets, and two long pipes laid ACROSS them so each
// pipe bridges more than one pallet and dominates none.
function buildBridgedLoad() {
  resetState({});
  const truck = createTruck({ label: 'Trailer', l: 636, w: 100, h: 110 }); addTruck(truck);
  const gPal = createGroup({ label: 'Pallets', color: '#b8a62e', hatch: 'dots' });
  const gPipe = createGroup({ label: 'Pipes', color: '#2ea1b8', hatch: 'horiz' });
  state.groups.set(gPal.id, gPal); state.groups.set(gPipe.id, gPipe);
  const pallets = [], pipes = [];
  for (let i = 0; i < 4; i++) {
    const it = createItem({ description: 'Machine Parts', l: 48, w: 40, h: 50, weight: 250, kind: 'pallet', groupId: gPal.id });
    addItem(it); place(createPlacement({ itemId: it.id, truckId: truck.id, x: i * 48, y: 0, z: 0, rot: 0 }));
    pallets.push(it);
  }
  // Two 80"-long pipes, turned across the pallets and offset so neither sits mostly on any one.
  for (let i = 0; i < 2; i++) {
    const it = createItem({ description: 'Pipes', l: 80, w: 25, h: 25, weight: 300, kind: 'pallet', groupId: gPipe.id });
    // Straddling a pallet SEAM is what makes this the reported case: 36..61 spans the 0..48 and
    // 48..96 pallets, 84..109 spans 48..96 and 96..144. Neither pipe is mostly on any one pallet.
    addItem(it); place(createPlacement({ itemId: it.id, truckId: truck.id, x: 36 + i * 48, y: 0, z: 50, rot: 90 }));
    pipes.push(it);
  }
  return { truck, pallets, pipes };
}

const { truck, pallets, pipes } = buildBridgedLoad();
const rows = manifestForTruck(truck.id);
ok(rows.length === 6, `fixture places 4 pallets + 2 pipes (got ${rows.length})`);

// --- the fixture must actually reproduce the trap, or the test proves nothing ---
{
  const area = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y));
  const pipeBox = { x: 36, y: 0, w: 25, d: 80 };
  const fracs = pallets.map((p, i) => {
    const pal = { x: i * 48, y: 0, w: 48, d: 40 };
    return area(pal, pipeBox) / Math.max(1, Math.min(48 * 40, 25 * 80));
  }).filter((f) => f > 0);
  ok(fracs.length >= 2, `the first pipe really does bridge more than one pallet (touches ${fracs.length})`);
  ok(fracs.every((f) => f <= 0.5),
    `and clears the old 0.5 bar on NONE of them (${fracs.map((f) => f.toFixed(2)).join(', ')}) — the exact trap`);
}

// --- THE POINT: nothing above the floor may be the base of a column ---
{
  const cols = buildColumns(rows);
  const zOf = new Map(rows.map((r) => [r.item.id, r.placement.z]));
  const elevatedBases = cols.filter((c) => zOf.get(c.pieces[0].item.id) > 0.5);
  ok(elevatedBases.length === 0,
    `no column is based on an elevated piece (got ${elevatedBases.length}: ${elevatedBases.map((c) => c.pieces[0].item.description).join(', ')})`);
  ok(cols.length === 4, `four floor pallets → four columns, pipes folded into them (got ${cols.length})`);
  ok(cols.reduce((n, c) => n + c.pieces.length, 0) === rows.length, 'every piece is in exactly one column');
  ok(cols.some((c) => c.pieces.length > 1), 'at least one column really is a stack');
}

// --- the POSTER agrees: every piece drawn, each at its own height ---
{
  const model = buildCrewReport(truck.id);
  const zOf = new Map(rows.map((r) => [r.item.id, r.placement.z]));
  const fps = model.poster.footprints;

  // 1. Nothing missing. This is the half the old shape could not express.
  const drawn = new Set(fps.map((f) => f.id));
  const absent = rows.filter((r) => !drawn.has(r.item.id));
  ok(absent.length === 0,
    `every piece has a rect on the top-down map (missing ${absent.length}: ${absent.map((r) => r.item.description).join(', ')})`);
  ok(fps.length === rows.length, `6 pieces → 6 rects (got ${fps.length})`);

  // 2. Nothing lying about its height. A pipe at z=50 must carry z=50, not be flattened onto the
  //    deck — that flattening is the original defect, and it is what this file exists to catch.
  const wrongZ = fps.filter((f) => Math.abs(f.z - (zOf.get(f.id) ?? 0)) > 0.01);
  ok(wrongZ.length === 0, `no rect reports a height its piece does not have (got ${wrongZ.length})`);
  const pipeFps = fps.filter((f) => pipes.some((p) => p.id === f.id));
  ok(pipeFps.length === 2 && pipeFps.every((f) => f.z > 0.5),
    `both pipes are drawn ABOVE the deck (got ${pipeFps.length} at z ${pipeFps.map((f) => f.z).join(', ')})`);

  // 3. Painter order: a piece resting on another must come AFTER it, or from above it would be
  //    hidden by the thing it sits on. The whole point of "show the top layer first".
  const zs = fps.map((f) => f.z);
  ok(zs.every((z, i) => i === 0 || z >= zs[i - 1] - 0.01), `rects are ordered floor-first (${zs.join(', ')})`);

  // 4. A rect is drawn at its OWN footprint, not its column base's — an 80×25 pipe laid across
  //    48×40 pallets must not be redrawn as a 48×40.
  const pipeR = pipeFps[0];
  ok(pipeR && Math.abs(pipeR.w - 25) < 0.01 && Math.abs(pipeR.d - 80) < 0.01,
    `a bridging pipe keeps its own 25×80 footprint (got ${pipeR?.w}×${pipeR?.d})`);

  // 5. Exactly one rect per column carries the label, and it is the TOP one. Labelling a covered
  //    base prints a numeral through solid freight.
  const byCol = new Map();
  for (const f of fps) byCol.set(f.colId, (byCol.get(f.colId) || 0) + (f.top ? 1 : 0));
  ok([...byCol.values()].every((n) => n === 1), 'each column labels exactly one piece');
  const tops = fps.filter((f) => f.top);
  ok(tops.every((f) => fps.filter((g) => g.colId === f.colId).every((g) => g.z <= f.z + 0.01)),
    'the labelled piece is the highest in its column');
}

// --- the CALLOUTS agree with the poster, because they share the partition ---
{
  const rep = buildReport(truck.id);
  const stacked = rep.mapCallouts;
  ok(stacked.length > 0, `the stacked pallets get callouts (got ${stacked.length})`);
  const pipeMentions = stacked.reduce((n, c) => n + c.layers.filter((l) => l.ref === 'Pipes').length, 0);
  ok(pipeMentions === pipes.length,
    `both pipes appear in a stack callout, once each (got ${pipeMentions} of ${pipes.length})`);
  ok(stacked.every((c) => c.layers[0].ref === 'Pallets'),
    'every callout reads bottom→top from the pallet that is actually on the deck');
}

// --- poster and callouts must be the SAME partition. They were separate copies of the same code,
// both wrong the same way, which is exactly why the disagreement with reality went unnoticed.
// Counted over COLUMNS, not rects: the poster now emits one rect per piece, so rects and callouts
// were never going to be 1:1 again — what must still match is which columns are stacks and how deep. ---
{
  const model = buildCrewReport(truck.id);
  const rep = buildReport(truck.id);
  const cols = new Map();
  for (const f of model.poster.footprints) cols.set(f.colId, f.stackHeight);
  const posterStacks = [...cols.values()].filter((h) => h > 1);
  ok(posterStacks.length === rep.mapCallouts.length,
    `the poster's multi-piece columns and the callouts are the same set (${posterStacks.length} vs ${rep.mapCallouts.length})`);
  const posterHeights = posterStacks.slice().sort();
  // Callout layers are contiguous RUNS carrying `n`, so sum n — rows.length is not the piece count.
  const calloutHeights = rep.mapCallouts.map((c) => c.layers.reduce((n, l) => n + l.n, 0)).sort();
  ok(JSON.stringify(posterHeights) === JSON.stringify(calloutHeights),
    `and agree on every stack's height (${JSON.stringify(posterHeights)} vs ${JSON.stringify(calloutHeights)})`);
}

// --- the callout carries the LOAD-ORDER STEP of every layer. Where a stack is the same size all the
// way up, the top rect covers its base, so this row is the only place "which step starts here" is
// written. A row that is a run of several pieces spans a range. ---
{
  const rep = buildReport(truck.id);
  const stacked = rep.mapCallouts;
  ok(stacked.length > 0 && stacked.every((c) => c.layers.every((l) => Number.isFinite(l.step))),
    'every callout layer carries a load-order step');
  ok(stacked.every((c) => c.layers.every((l) => l.n === 1 || Number.isFinite(l.stepTo))),
    'a multi-piece run also carries the step it runs TO');
  ok(stacked.every((c) => c.layers[0].step <= c.layers[c.layers.length - 1].step),
    'steps read bottom→top in the same direction the layers do');
}

// A plain unstacked load is unaffected — one column per piece, no callouts.
{
  resetState({});
  const t = createTruck({ label: 'T', l: 400, w: 100, h: 110 }); addTruck(t);
  for (let i = 0; i < 3; i++) {
    const it = createItem({ description: 'Crate', l: 40, w: 40, h: 40, weight: 100, kind: 'pallet' });
    addItem(it); place(createPlacement({ itemId: it.id, truckId: t.id, x: i * 45, y: 0, z: 0, rot: 0 }));
  }
  const cols = buildColumns(manifestForTruck(t.id));
  ok(cols.length === 3 && cols.every((c) => c.pieces.length === 1), 'three separate floor pieces stay three separate columns');
  ok(buildReport(t.id).mapCallouts.length === 0, 'and produce no stack callouts');
}

console.log(`\naccept-stack-columns: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
