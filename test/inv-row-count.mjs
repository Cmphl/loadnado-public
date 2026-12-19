// Invariant — core/report.js never drops or double-counts a piece while consolidating. There are now
// THREE consolidators and all three are covered here:
//
//   consolidatedRows()  collapses a trailer's per-piece manifest into shipment-line buckets. Every
//                       row from manifestForTruck(truckId) must land in EXACTLY one bucket, so
//                       sum(bucket.nHere) === rows.length and sum(bucket.weight) === grossWeight.
//
//   consolidatedRows({byBase:true})
//                       the SAME pieces, split further by what each is resting on — the grouping
//                       that lets a report say a pallet has sixty cartons on it rather than printing
//                       the pallet's own name and nothing else. It is a FINER partition of the same
//                       set, so it must sum to the same pieces and the same gross, and never to
//                       fewer rows than the coarse one. A finer split is exactly where a piece goes
//                       missing: a base resolved differently on two passes puts one carton in a
//                       bucket of its own and, if the key and the count ever disagree, in neither.
//
//   mapCallouts()       collapses a stack's layers into CONTIGUOUS RUNS, so a 23-high column of one
//                       description prints "23x Drexo" instead of 23 rows.
//
// THE COUNTING RULE IS THE SAME AND IT IS THE POINT OF THIS FILE: compare SUMMED QUANTITIES against
// the piece count, never row counts. Once rows carry an n, `rows.length === pieces` is false by
// design, and an assertion written that way either breaks immediately or — worse — gets quietly
// relaxed to keep the suite green, at which point nothing is checking that pieces aren't lost.
//
// Run-length consolidation carries a second hazard the bucket kind doesn't: a stack card is a
// top-to-floor SEQUENCE, so merging non-adjacent runs of the same description would destroy the
// loading order it exists to convey. Brillan / 20x Drexo / Brillan must stay three rows.
import { state, addTruck, addGroup, addItem, place, placeMany, loadPalletIntoTrailer, manifestForTruck } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { consolidatedRows, buildReport } from '../js/core/report.js';
import { grossWeight } from '../js/core/weights.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const trailer = createTruck({ label: 'Trailer 1', l: 636, w: 102, h: 110 }); addTruck(trailer);
const g = createGroup({ label: 'Torrick', color: '#c0392b' }); addGroup(g);

// Three "A" cartons (same desc+dims+group → ONE consolidated bucket), two "B" cartons of a DIFFERENT
// size (a distinct bucket, proving dims — not just desc — split lines), plus a pallet unit (its slab
// is its own bucket; its 2 cartons share a third). Mixed bucket sizes so a naive "buckets.length ===
// rows.length" check (no real consolidation) would NOT accidentally pass this test.
// The THIRD of the three is stacked on the first rather than set beside it. Same shipment line,
// different base — which is precisely the split the detailed grouping exists to make, and without it
// the finer partition is indistinguishable from the coarse one and proves nothing.
const widgetIds = [];
for (let i = 0; i < 3; i++) {
  const it = createItem({ description: 'Widget', l: 20, w: 16, h: 14, weight: 25, kind: 'carton', groupId: g.id });
  addItem(it); widgetIds.push(it.id);
  place(createPlacement({ itemId: it.id, truckId: trailer.id,
    x: i < 2 ? i * 22 : 0, y: 0, z: i < 2 ? 0 : 14, rot: 0 }));
}
for (let i = 0; i < 2; i++) {
  const it = createItem({ description: 'Widget', l: 30, w: 24, h: 18, weight: 40, kind: 'carton', groupId: g.id });
  addItem(it);
  place(createPlacement({ itemId: it.id, truckId: trailer.id, x: 200 + i * 32, y: 0, z: 0, rot: 0 }));
}
const cont = palletContainerFromType('wood4840', 'Wood 48x40 (GMA) 1'); addTruck(cont);
const palletCartons = [
  createItem({ description: 'Parts', l: 12, w: 10, h: 8, weight: 5, kind: 'carton', groupId: g.id }),
  createItem({ description: 'Parts', l: 12, w: 10, h: 8, weight: 5, kind: 'carton', groupId: g.id }),
];
palletCartons.forEach((it, i) => { addItem(it); place(createPlacement({ itemId: it.id, truckId: cont.id, x: (i % 2) * 12, y: 0, z: 0, rot: 0 })); });
const loaded = loadPalletIntoTrailer(cont.id, trailer.id);
ok(loaded.ok, 'pallet loads');

const rows = manifestForTruck(trailer.id);
const buckets = consolidatedRows(trailer.id);

ok(rows.length === 8, `manifest has all 8 pieces (3 + 2 + slab + 2 pallet cartons) — got ${rows.length}`);
ok(buckets.length > 1 && buckets.length < rows.length, `real consolidation happened — several rows collapsed into fewer buckets (got ${buckets.length} buckets for ${rows.length} rows)`);

const sumNHere = (bs) => bs.reduce((s, b) => s + b.nHere, 0);
ok(sumNHere(buckets) === rows.length, `every piece accounted for exactly once (bucket nHere sums to ${sumNHere(buckets)}, rows=${rows.length})`);

const sumWeight = (bs) => bs.reduce((s, b) => s + b.weight, 0);
ok(Math.abs(sumWeight(buckets) - grossWeight(rows)) < 1e-9, `bucket weight sums to the same gross weight (buckets=${sumWeight(buckets)}, grossWeight=${grossWeight(rows)})`);

// The "Widget" 20x16x14 bucket must show nHere=3, the 30x24x18 bucket nHere=2 — dims genuinely split
// same-description lines rather than merging them.
const widgetBuckets = buckets.filter((b) => b.desc === 'Widget');
ok(widgetBuckets.length === 2, `same-description, different-dims pieces land in separate buckets (got ${widgetBuckets.length})`);
ok(widgetBuckets.some((b) => b.nHere === 3) && widgetBuckets.some((b) => b.nHere === 2), 'each Widget bucket has the right count');

// THE DETAILED GROUPING — a finer partition of the identical set of pieces.
const detailed = consolidatedRows(trailer.id, undefined, undefined, { byBase: true });
ok(sumNHere(detailed) === rows.length,
  `the base-split rows account for every piece exactly once (sums to ${sumNHere(detailed)}, rows=${rows.length})`);
ok(Math.abs(sumWeight(detailed) - grossWeight(rows)) < 1e-9,
  `the base-split rows sum to the same gross (detailed=${sumWeight(detailed)}, grossWeight=${grossWeight(rows)})`);
ok(detailed.length >= buckets.length,
  `a finer partition can never have FEWER rows than the coarse one (detailed=${detailed.length}, coarse=${buckets.length})`);
// The split is real on this fixture: the pallet's cartons rest on the slab, the loose pieces on the
// deck, so at least one shipment line has to break in two.
ok(detailed.length > buckets.length,
  `the fixture must actually exercise the split, or this proves nothing (detailed=${detailed.length}, coarse=${buckets.length})`);
ok(detailed.every((b) => typeof b.base === 'string'),
  'every detailed row carries what it rests on, even when that is the deck');
// The "/ total" marker compares the SHIPMENT LINE against the plan, not the split row against it —
// a row of 2 whose line has 5 here must report 5, or the sheet reads as three pieces gone missing.
{
  const byLine = new Map();
  for (const b of detailed) byLine.set(b.countKey, (byLine.get(b.countKey) || 0) + b.nHere);
  ok(detailed.every((b) => b.groupHere === byLine.get(b.countKey)),
    'each detailed row reports its whole shipment line on this trailer, not just its own slice');
  const coarseByKey = new Map(buckets.map((b) => [b.countKey, b.nHere]));
  ok(detailed.every((b) => b.groupHere === coarseByKey.get(b.countKey)),
    'and that figure agrees with the coarse grouping of the same pieces');
}

// --- proof it can FAIL: a bucket list that silently lost or duplicated a piece must be caught ---
{
  const missing = buckets.map((b, i) => (i === 0 ? { ...b, nHere: b.nHere - 1 } : b)); // simulate a dropped piece
  ok(sumNHere(missing) !== rows.length, `a bucket under-counting one piece is caught (got ${sumNHere(missing)}, expected ${rows.length})`);

  const doubled = [...buckets, buckets[0]]; // simulate the same piece bucketed twice
  ok(sumNHere(doubled) !== rows.length, `a duplicated bucket is caught (got ${sumNHere(doubled)}, expected ${rows.length})`);
}

// ---------------------------------------------------------------------------------------------
// RUN-LENGTH consolidation — core/report.js's mapCallouts()
// ---------------------------------------------------------------------------------------------
{
  const stackTruck = createTruck({ label: 'Stack test', l: 400, w: 100, h: 120 }); addTruck(stackTruck);
  const gm = createGroup({ label: 'Brillan', color: '#2e86c1' }); addGroup(gm);
  const gc = createGroup({ label: 'Drexo', color: '#c0392b' }); addGroup(gc);
  // One column: Brillan on the floor, 20 Drexo above it, Brillan on top. The order IS the instruction.
  const seq = [gm, ...Array.from({ length: 20 }, () => gc), gm];
  seq.forEach((g, i) => {
    const it = createItem({ description: g.label, l: 40, w: 40, h: 5, weight: 10, kind: 'carton', groupId: g.id });
    addItem(it);
    place(createPlacement({ itemId: it.id, truckId: stackTruck.id, x: 0, y: 0, z: i * 5, rot: 0 }));
  });
  const rep = buildReport(stackTruck.id);
  const co = rep.mapCallouts.find((c) => c.count === seq.length);
  ok(!!co, `the 22-piece column produced a callout (got ${JSON.stringify(rep.mapCallouts.map((c) => c.count))})`);
  if (co) {
    // SUMMED QUANTITIES, not row count — the whole amendment.
    const sumN = co.layers.reduce((s, ly) => s + ly.n, 0);
    ok(sumN === seq.length, `run quantities sum to the piece count (got ${sumN}, expected ${seq.length})`);
    ok(co.count === seq.length, `the header count stays PIECES (got ${co.count})`);
    ok(co.layers.length === 3, `contiguous runs only — expected 3 rows (Brillan, 20x Drexo, Brillan), got ${co.layers.length}`);
    ok(co.layers.length < seq.length, 'real consolidation happened');
    // The two Brillan runs are NOT adjacent, so they must not merge.
    const margoRuns = co.layers.filter((ly) => ly.ref === 'Brillan');
    ok(margoRuns.length === 2, `the two separated Brillan runs stay separate (got ${margoRuns.length})`);
    ok(margoRuns.every((r) => r.n === 1), `each Brillan run is 1 piece (got ${margoRuns.map((r) => r.n)})`);
    ok(co.layers.some((ly) => ly.ref === 'Drexo' && ly.n === 20), 'the Drexo run collapses to a single 20-piece row');

    // --- proof it can FAIL ---
    // (a) counting rows instead of summing quantities no longer equals the piece count
    ok(co.layers.length !== seq.length, 'row count must NOT equal piece count once runs collapse — that is why the sum is what is asserted');
    // (b) a dropped piece is caught by the sum
    const dropped = co.layers.map((ly, i) => (i === 0 ? { ...ly, n: ly.n - 1 } : ly));
    ok(dropped.reduce((s, ly) => s + ly.n, 0) !== seq.length, 'a run under-counting one piece is caught by the sum');
    // (c) merging ALL instances of a description — the mistake this rule forbids — is detectable
    const byDesc = new Map();
    for (const ly of co.layers) byDesc.set(ly.ref, (byDesc.get(ly.ref) || 0) + ly.n);
    ok(byDesc.size < co.layers.length, 'the fixture genuinely has a repeated, non-adjacent description — so the contiguity assertion above has teeth');
  }
}

console.log(`\ninv-row-count: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
