// Acceptance — the 3D page's EXCEPTIONS strip: the short list of things worth a second look.
//
// It replaced a copy of the consolidated manifest, which read as a duplicate of page 1 rather than
// as context. So the contract that matters is as much about what it does NOT say as what it does:
// one line per finding, counts not piece lists, and nothing that already has a meter on page 1.
// A number that appears twice in one report is a number that can disagree with itself.
import { state, resetState, addTruck, addItem, place, setStacking, manifestForTruck } from '../js/core/state.js';
import { createTruck, createItem, createPlacement } from '../js/core/model.js';
import { loadExceptions, buildReport } from '../js/core/report.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { loadPalletIntoTrailer } from '../js/core/state.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const kinds = (list) => list.map((e) => e.kind).sort();
const of = (list, k) => list.find((e) => e.kind === k);

// --- a clean load reports NOTHING, and that is a real answer, not an empty one ---
{
  resetState({});
  const t = createTruck({ label: 'T', l: 636, w: 100, h: 110 }); addTruck(t);
  for (let i = 0; i < 3; i++) {
    const it = createItem({ description: 'Crate', l: 40, w: 40, h: 40, weight: 500, kind: 'pallet' });
    addItem(it); place(createPlacement({ itemId: it.id, truckId: t.id, x: i * 45, y: 0, z: 0, rot: 0 }));
  }
  ok(loadExceptions(t.id).length === 0, `a plain floor load flags nothing (got ${JSON.stringify(kinds(loadExceptions(t.id)))})`);
  ok(Array.isArray(buildReport(t.id).exceptions), 'the report always carries an exceptions array, even when empty');
}

// --- an unknown truck, and an empty one, must not throw: a report renders whatever is there ---
{
  ok(loadExceptions('nope').length === 0, 'an unknown truck id returns no exceptions rather than throwing');
  resetState({});
  const t = createTruck({ label: 'Empty', l: 400, w: 100, h: 110 }); addTruck(t);
  ok(loadExceptions(t.id).length === 0, 'an empty trailer flags nothing');
}

// --- a loose carton: allowed, but the thing a loader most wants flagged ---
{
  resetState({});
  const t = createTruck({ label: 'T', l: 400, w: 100, h: 110 }); addTruck(t);
  const c = createItem({ description: 'Box', l: 20, w: 20, h: 20, weight: 50, kind: 'carton' });
  addItem(c); place(createPlacement({ itemId: c.id, truckId: t.id, x: 0, y: 0, z: 0, rot: 0 }));
  const ex = loadExceptions(t.id);
  ok(kinds(ex).includes('loose'), `a bare carton on a trailer is flagged loose (got ${JSON.stringify(kinds(ex))})`);
  ok(of(ex, 'loose').n === 1 && /1 carton/.test(of(ex, 'loose').text), `and counted, singular (got "${of(ex, 'loose').text}")`);
}

// --- overhang is measured against the pallet's DECK, not its envelope ---
// (The envelope already contains the overhang, so comparing to it would always report zero — the
// nominal-vs-true distinction core/envelope.js exists for, in the direction that bites here.)
{
  resetState({});
  const t = createTruck({ label: 'T', l: 636, w: 100, h: 110 }); addTruck(t);
  const cont = palletContainerFromType('wood4840', 'Pallet 1'); addTruck(cont);
  const a = createItem({ description: 'Snug carton', l: 20, w: 16, h: 20, weight: 100, kind: 'carton' });
  const b = createItem({ description: 'Hanging carton', l: 20, w: 16, h: 20, weight: 100, kind: 'carton' });
  addItem(a); addItem(b);
  place(createPlacement({ itemId: a.id, truckId: cont.id, x: 0, y: 0, z: 0, rot: 0 }));
  place(createPlacement({ itemId: b.id, truckId: cont.id, x: 34, y: 0, z: 0, rot: 0 })); // 6" past the 48" edge
  const r = loadPalletIntoTrailer(cont.id, t.id, { x: 0, y: 0 });
  ok(r.ok, `the overhanging pallet loads (${r.reason || 'ok'})`);
  const ex = loadExceptions(t.id);
  const oh = of(ex, 'overhang');
  ok(!!oh, `overhang is flagged (got ${JSON.stringify(kinds(ex))})`);
  ok(oh.n === 1, `exactly the ONE hanging carton, not the snug one too (got ${oh.n})`);
  ok(/up to 6\b/.test(oh.text), `and the worst case is quoted (got "${oh.text}")`);
  ok(oh.unit === 'len', 'the measurement is marked as a length so the renderer can unit it');
}

// --- under-supported stacking follows the PLAN's own rule, not a constant ---
{
  resetState({});
  const t = createTruck({ label: 'T', l: 400, w: 100, h: 110 }); addTruck(t);
  const base = createItem({ description: 'Base', l: 40, w: 40, h: 40, weight: 500, kind: 'pallet' });
  const top = createItem({ description: 'Perched', l: 40, w: 40, h: 40, weight: 100, kind: 'pallet' });
  addItem(base); addItem(top);
  place(createPlacement({ itemId: base.id, truckId: t.id, x: 0, y: 0, z: 0, rot: 0 }));
  // Half-on: 50% carried, well under the 90% rule.
  state.placements.set(top.id, createPlacement({ itemId: top.id, truckId: t.id, x: 20, y: 0, z: 40, rot: 0 }));
  setStacking({ minSupport: 0.9, tipG: 0 });
  const strict = loadExceptions(t.id);
  ok(kinds(strict).includes('support'), `a half-supported piece is flagged at 90% (got ${JSON.stringify(kinds(strict))})`);
  ok(/90% support/.test(of(strict, 'support').text), `the line names the plan's own threshold (got "${of(strict, 'support').text}")`);
  // Relax the plan's rule and the SAME geometry stops being an exception — it is the plan's call.
  setStacking({ minSupport: 0.4, tipG: 0 });
  ok(!kinds(loadExceptions(t.id)).includes('support'), 'relaxing the plan rule to 40% clears it — the rule is the plan\'s, not a constant');
  setStacking({ minSupport: 0.9, tipG: 0.5 });
}

// --- over-height freight ---
{
  resetState({});
  const t = createTruck({ label: 'Low', l: 400, w: 100, h: 50 }); addTruck(t);
  const it = createItem({ description: 'Tall crate', l: 40, w: 40, h: 62, weight: 500, kind: 'pallet' });
  addItem(it); place(createPlacement({ itemId: it.id, truckId: t.id, x: 0, y: 0, z: 0, rot: 0 }));
  const ex = loadExceptions(t.id);
  ok(kinds(ex).includes('roof'), `freight taller than the interior is flagged (got ${JSON.stringify(kinds(ex))})`);
  ok(/up to 12\b/.test(of(ex, 'roof').text), `by how much (got "${of(ex, 'roof').text}")`);
}

// --- THE SHAPE OF THE LIST is the contract: one line per KIND, never per piece ---
{
  resetState({});
  const t = createTruck({ label: 'T', l: 636, w: 100, h: 110 }); addTruck(t);
  for (let i = 0; i < 7; i++) {
    const c = createItem({ description: 'Box', l: 20, w: 20, h: 20, weight: 50, kind: 'carton' });
    addItem(c); place(createPlacement({ itemId: c.id, truckId: t.id, x: i * 25, y: 0, z: 0, rot: 0 }));
  }
  const ex = loadExceptions(t.id);
  ok(ex.length === 1, `seven loose cartons produce ONE line, not seven (got ${ex.length})`);
  ok(of(ex, 'loose').n === 7 && /7 cartons/.test(of(ex, 'loose').text), `carrying the count and pluralised (got "${of(ex, 'loose').text}")`);
  ok(ex.every((e) => e.text.length < 110), 'every line is short enough to sit on one printed row');
}

// --- what it must NOT say: gross weight and axle loads live on page 1, with meters ---
{
  resetState({});
  const t = createTruck({ label: 'T', l: 400, w: 100, h: 110, limits: { gross: 100, axleSingle: 100, axleTandem: 100 } });
  addTruck(t);
  const it = createItem({ description: 'Heavy', l: 40, w: 40, h: 40, weight: 90000, kind: 'pallet' });
  addItem(it); place(createPlacement({ itemId: it.id, truckId: t.id, x: 0, y: 0, z: 0, rot: 0 }));
  const ex = loadExceptions(t.id);
  ok(!ex.some((e) => /gross|axle|weight limit/i.test(e.text)),
    `a wildly overweight load adds no weight line here — page 1 owns that (got ${JSON.stringify(ex.map((e) => e.text))})`);
}

console.log(`\naccept-load-exceptions: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
