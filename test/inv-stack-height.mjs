// inv-stack-height.mjs — the stack height shown while aiming is the height the stack REACHES.
//
// The hotkey box and the cursor tooltip both say "Stack 63 inches · 47 inches to the roof" while a piece is
// carried. That is the one number an operator checks against the roof before letting go, and it
// has been wrong once already: the box showed the piece's UNDERSIDE (an 18" carton on a 45" crate
// read 45 in while the stack stood 63). So this file does not check the readout against a formula.
// It checks it against the PLAN: aim, read what would be shown, then commit through the real state
// path (place() / placeMany() / loadPalletIntoTrailer(), all of which re-settle the truck) and read
// back where the pieces actually are. Shown must equal reached.
//
// THE CASES are the ones where "top = z + h" quietly stops being true:
//   (1) a single piece on a column — the base case, and the old underside bug as its proof-of-fail
//   (2) a TIPPED piece — it stands on its turned height; the raw item's h is the wrong number
//   (3) cm-sourced dimensions — every height converts, so 45 + 18 is 62.99999…; it must READ 63
//   (4) a GROUP carried as a multi-level column — the top is its tallest member, wherever that
//       member sits in the array, not the base's and not the last one's
//   (5) a LOADED PALLET — the E-mode ghost's height is the built envelope (deck + cartons, tipped
//       cartons included), and it must equal the top the unit reaches on the trailer
//   (6) the words — room under the roof rounds DOWN, an overrun rounds UP and agrees with the roof
//       refusal, a pallet's height says "above deck", a flatbed has no roof line
//   (7) structure — the box and the tooltip read ONE readout and ONE formatter

import { readFileSync } from 'node:fs';
import { state, resetState, addTruck, addItem, place, placeMany, manifestForTruck, containerEnvelope, loadPalletIntoTrailer } from '../js/core/state.js';
import { createItem, createTruck, createPlacement } from '../js/core/model.js';
import { restingZ } from '../js/core/stacking.js';
import { orient } from '../js/core/geometry.js';
import { checkPiece, stackSpan, describeStackHeight, describeRefusal } from '../js/core/placement-check.js';
import { whyOverRoof } from '../js/core/geometry.js';
import { resolveGroup } from '../js/core/group-place.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { toCanonLength } from '../js/core/units.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const near = (a, b) => Math.abs(a - b) < 1e-6;

function fresh() {
  resetState({ items: [], groups: [], trucks: [], placements: [], activeTruckId: null });
  const t = createTruck({ label: "53' dry van", l: 636, w: 100, h: 110 });
  addTruck(t);
  return t;
}
const carton = (description, l, w, h, extra = {}) => {
  const it = createItem({ description, l, w, h, weight: 50, kind: 'carton', ...extra });
  addItem(it); return it;
};
/** What the readout would show for one piece aimed at (x,y): the same calls computeDrop makes. */
function aim(t, raw, { x, y, rot = 0, tipped = false }) {
  const item = orient(raw, tipped);
  const rows = manifestForTruck(t.id).filter((r) => r.item.id !== raw.id);
  const z = restingZ(item, rot, x, y, rows);
  const c = checkPiece({ truck: t, item, rot, x, y, z, rows, stacking: state.stacking });
  return { z, top: c.top, valid: c.valid, item };
}
/** Where the piece actually ends up once committed — read back from the plan, oriented. */
const reached = (t, id) => {
  const r = manifestForTruck(t.id).find((q) => q.item.id === id);
  return r.placement.z + r.item.h;
};

console.log('stack height');

// (1) A single piece on a column: 18" carton on a 45" crate is a 63" stack.
{
  const t = fresh();
  const crate = carton('Crate', 48, 40, 45), top = carton('Brillan', 40, 30, 18);
  place(createPlacement({ itemId: crate.id, truckId: t.id, x: 0, y: 0 }));
  const a = aim(t, top, { x: 2, y: 2 });
  ok(a.valid, 'the carton may sit on the crate');
  place(createPlacement({ itemId: top.id, truckId: t.id, x: 2, y: 2, z: a.z }));
  ok(near(a.top, 63), `shown 63 in for 45 + 18, got ${a.top}`);
  ok(near(a.top, reached(t, top.id)), `shown ${a.top} = reached ${reached(t, top.id)}`);
  // PROOF IT CAN FAIL: the old readout — the underside — disagrees with the plan.
  ok(!near(a.z, reached(t, top.id)), 'known-bad (underside shown as the height) was NOT caught — this case cannot fail');
}

// (2) A tipped piece stands on its turned height. 30×20×10 laid on its side stands 20 tall.
{
  const t = fresh();
  const crate = carton('Crate', 48, 40, 45), flat = carton('Drexo', 30, 20, 10);
  place(createPlacement({ itemId: crate.id, truckId: t.id, x: 0, y: 0 }));
  const a = aim(t, flat, { x: 2, y: 2, tipped: 'side' });
  place(createPlacement({ itemId: flat.id, truckId: t.id, x: 2, y: 2, z: a.z, tipped: 'side' }));
  ok(near(a.top, 65), `a tipped 10" carton on a 45" crate shows 65, got ${a.top}`);
  const flatReached = reached(t, flat.id);
  ok(near(a.top, flatReached), `shown ${a.top} = reached ${flatReached}`);
  // PROOF IT CAN FAIL: the raw item's h (10) is not what it stands.
  ok(!near(a.z + flat.h, flatReached), 'known-bad (un-oriented height) was NOT caught');
  // ...on its end it stands 30.
  const t2 = fresh();
  const c2 = carton('Crate', 48, 40, 45), e = carton('Drexo', 30, 20, 10);
  place(createPlacement({ itemId: c2.id, truckId: t2.id, x: 0, y: 0 }));
  const b = aim(t2, e, { x: 2, y: 2, tipped: 'end' });
  place(createPlacement({ itemId: e.id, truckId: t2.id, x: 2, y: 2, z: b.z, tipped: 'end' }));
  ok(near(b.top, 75) && near(b.top, reached(t2, e.id)), `on its end: shown ${b.top}, reached ${reached(t2, e.id)}, expected 75`);
}

// (3) Dimensions entered in cm convert to inches, and the sum of converted heights is not exact.
{
  const t = fresh();
  const crate = carton('Crate', toCanonLength(120, 'cm'), toCanonLength(100, 'cm'), toCanonLength(114.3, 'cm'));
  const top = carton('Fennet', toCanonLength(60, 'cm'), toCanonLength(40, 'cm'), toCanonLength(45.72, 'cm'));
  place(createPlacement({ itemId: crate.id, truckId: t.id, x: 0, y: 0 }));
  const a = aim(t, top, { x: 1, y: 1 });
  place(createPlacement({ itemId: top.id, truckId: t.id, x: 1, y: 1, z: a.z }));
  ok(near(a.top, reached(t, top.id)), `cm-sourced: shown ${a.top} = reached ${reached(t, top.id)}`);
  const inIn = describeStackHeight({ top: a.top, roof: t.h }, { lengthUnit: 'in' });
  const inCm = describeStackHeight({ top: a.top, roof: t.h }, { lengthUnit: 'cm' });
  ok(inIn.stack === '63 inches', `114.3 cm + 45.72 cm reads "63 inches", got "${inIn.stack}"`);
  ok(inCm.stack === '160 centimeters', `and "160 centimeters" in cm (160.02), got "${inCm.stack}"`);
  ok(inIn.room === '47 inches to the roof', `room "47 inches to the roof", got "${inIn.room}"`);
}

// (4) A group carried as a column lands on a crate; its top is its tallest member.
{
  const t = fresh();
  const crate = carton('Crate', 80, 40, 30);
  place(createPlacement({ itemId: crate.id, truckId: t.id, x: 0, y: 0 }));
  const a = carton('Base', 40, 40, 20), b = carton('Middle', 40, 40, 15), c = carton('Short', 20, 20, 5);
  // Array order deliberately not height order: the LAST member (Short, on the base) is not the top.
  const mem = (it, ddx, ddy, ddz) => ({ itemId: it.id, item: it, rot: 0, tipped: false, ddx, ddy, ddz });
  const members = [mem(a, 0, 0, 0), mem(b, 0, 0, 20), mem(c, 0, 0, 35)].reverse();
  // A TALL piece beside the column, on the crate: it starts LOWEST and still reaches HIGHEST, so
  // neither the first row nor the last (rows come back bottom-up) is the top of the stack.
  members.push(mem(carton('Tall', 30, 40, 42), 44, 0, 0));
  const others = manifestForTruck(t.id);
  const res = resolveGroup({ members, truck: t, others, at: { x: 4, y: 0 }, reseat: true, stacking: state.stacking });
  ok(res.ok, `the column may land on the crate, got '${res.why}'`);
  const span = stackSpan(res.rows);
  placeMany(res.rows.map((r) => createPlacement({ itemId: r.itemId, truckId: t.id, x: r.x, y: r.y, z: r.z, rot: r.rot, tipped: r.tipped })));
  const truth = Math.max(...res.rows.map((r) => reached(t, r.itemId)));
  ok(near(span.top, 72), `30 crate + the 42" piece beside the column = 72 (the column reaches 70), shown ${span.top}`);
  ok(near(span.top, truth), `group: shown ${span.top} = reached ${truth}`);
  ok(near(span.z, 30), `and it sits at the crate's top, shown ${span.z}`);
  // PROOF IT CAN FAIL: the base's top, or the last member's, is not the stack's.
  const base = res.rows.find((r) => r.itemId === a.id), last = res.rows[res.rows.length - 1];
  ok(last.itemId === c.id, `fixture: the last row is the column's top piece, got ${last.item.description}`);
  ok(!near(base.z + base.item.h, truth), 'known-bad (base member\'s top) was NOT caught');
  ok(!near(last.z + last.item.h, truth), 'known-bad (last member\'s top) was NOT caught — reorder the fixture');
}

// (5) A loaded pallet: the ghost's height is the built envelope, and it is what the unit reaches.
{
  const t = fresh();
  const pal = palletContainerFromType('wood4840', 'Pallet 1'); addTruck(pal);
  const p1 = carton('Zafrin Oil', 24, 20, 18), p2 = carton('Zafrin Oil', 24, 20, 18), p3 = carton('Zafrin Oil', 30, 20, 10);
  place(createPlacement({ itemId: p1.id, truckId: pal.id, x: 0, y: 0 }));
  place(createPlacement({ itemId: p2.id, truckId: pal.id, x: 0, y: 0, z: 18 }));
  place(createPlacement({ itemId: p3.id, truckId: pal.id, x: 24, y: 0, tipped: 'end' })); // stands 30
  const shown = containerEnvelope(pal.id).height;      // what ui/place-mode.js palletSpec hands the ghost
  const r = loadPalletIntoTrailer(pal.id, t.id, { x: 100, y: 0 });
  ok(r.ok, `the pallet loads, got ${r.reason}`);
  const truth = Math.max(...manifestForTruck(t.id).map((q) => q.placement.z + q.item.h));
  ok(near(shown, 5.5 + 36), `deck 5.5 + two 18" layers = 41.5 (the tipped 30" carton is lower), shown ${shown}`);
  ok(near(shown, truth), `pallet: shown ${shown} = reached ${truth}`);
  // PROOF IT CAN FAIL: the cartons alone (no deck) and the catalog max are both wrong.
  ok(!near(shown - 5.5, truth), 'known-bad (deck left out) was NOT caught');
}

// (6) The words.
{
  // Room rounds DOWN: 0.06" of room is not "0.1 in".
  ok(describeStackHeight({ top: 109.94, roof: 110 }).room === '0 inches to the roof', `0.06 in of room reads "0 inches to the roof", got "${describeStackHeight({ top: 109.94, roof: 110 }).room}"`);
  // An overrun rounds UP and matches the roof refusal's own figure.
  const truck = { kind: 'trailer', h: 110 };
  const over = describeStackHeight({ top: 110.03, roof: 110 });
  const refusal = describeRefusal(whyOverRoof(truck, 100, 10.03));
  ok(over.over && over.room === '0.1 inches over the roof', `0.03 in over reads "0.1 inches over the roof", got "${over.room}"`);
  ok(refusal.includes('110.1 inches, but the roof is 110 inches — 0.1 inches too high'), `and the refusal says the same, got "${refusal}"`);
  // PROOF IT CAN FAIL: nearest rounding — the old box — says "0 in over" beside a refusal.
  ok(`${Math.round(0.03 * 10) / 10} inches over the roof` !== over.room, 'known-bad (nearest rounding) was NOT caught');
  // Exactly at the roof is allowed and reads no room, not "over".
  const flush = describeStackHeight({ top: 110, roof: 110 });
  ok(!flush.over && flush.room === '0 inches to the roof', `flush to the roof: "${flush.room}"`);
  // A pallet's numbers are above its deck; a flatbed has no roof line.
  ok(describeStackHeight({ top: 40, roof: 60, roofWord: 'max height', aboveDeck: true }).text === 'Stack 40 inches above deck · 20 inches to the max height',
    `pallet wording: "${describeStackHeight({ top: 40, roof: 60, roofWord: 'max height', aboveDeck: true }).text}"`);
  ok(describeStackHeight({ top: 40, roof: null }).text === 'Stack 40 inches', 'a flatbed shows the stack and no roof line');
  // Empty / degenerate input.
  ok(stackSpan([]) === null && stackSpan(null) === null, 'no members, no span');
}

// (7) Structure: the box and the tooltip read ONE readout and ONE formatter.
{
  const canvas = readFileSync(new URL('../js/render/canvas2d.js', import.meta.url), 'utf8');
  const hud = readFileSync(new URL('../js/ui/hold-hud.js', import.meta.url), 'utf8');
  ok(/describeStackHeight\(/.test(hud) && !/to \$\{word\}|over the \$\{word\}/.test(hud),
    'hold-hud.js words the height through describeStackHeight, with no private copy');
  ok(/describeStackHeight\(hr/.test(canvas), 'the tooltip words the height through describeStackHeight, from the readout');
  // Every updateHold that carries a height feeds the SAME object to syncTip.
  const holds = canvas.match(/updateHold\(\{ \.\.\.(\w+|heightReadout\()/g) || [];
  ok(holds.length >= 5 && holds.every((h) => h.endsWith('hr')), `every height readout is a shared \`hr\`, got ${JSON.stringify(holds)}`);
  ok(!/drop\.z \+ (item|placing\.item)\.h/.test(canvas), 'the single-piece readout uses checkPiece\'s top, not a recomputed z + h');
  ok(/stackSpan\(members\)/.test(canvas), 'the group readout uses stackSpan');
  // No hard-coded inch mark on a height: the ghost's "stack @ 100\"" chip and the stack popup's
  // "▲45\"" both printed inches on a centimetre plan. Every length follows session.lengthUnit.
  ok(!/\$\{[^}]*\}"`/.test(canvas), 'canvas2d prints no length with a hard-coded inch mark');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — the height shown is the height reached: tipped, cm-sourced, grouped and palletized');
process.exit(fails ? 1 : 0);
