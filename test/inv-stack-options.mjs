// Invariant — the two placement options, Respect stack limits and No crush, are ONE rule each, shared
// by hand placement and auto-pack, and they say why when they refuse.
//
// Before: a packing list's "stack 2 high" (`maxStackLayers`) was enforced by auto-pack alone, and the
// "No crush" box on the trailer pane wrote a session flag nothing read — auto-pack used its own box.
// So a person could build, by hand, exactly the stack auto-pack refused. Both rules lived as private
// lines inside auto-pack's feasibility check. They are now core/geometry.js whyOverLayers and the
// `noCrush` branch of whyCantStack; auto-pack calls them, and so does core/placement-check.js
// checkPiece when the plan's stacking.stackLimits / stacking.noCrush are on (both ON by default).
//
// Two corrections came with lifting the layer rule, and are pinned here:
//   - A LAYER IS A LEVEL, NOT A PIECE. Auto-pack counted the pieces below, so a box bridging two bases
//     set side by side (layer 2) counted as layer 3, and a "2 high" box was refused there. Copied into
//     hand placement verbatim, that would have put a wrong reason on screen.
//   - A LOADED PALLET IS ONE LAYER: its cartons are each a row, and counting them puts a carton on a
//     five-high pallet "at layer 7".
import { readFileSync } from 'node:fs';
import { whyOverLayers, whyCantStack, canStack, footprintsOverlap } from '../js/core/geometry.js';
import { checkPiece, describeRefusal } from '../js/core/placement-check.js';
import { proposePacking } from '../js/core/pack/extreme-points.js';
import { DEFAULT_STACKING } from '../js/core/state.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const piece = (h, limit, extra = {}) => ({ item: { maxStackLayers: limit, h, ...extra }, z: extra.z ?? 0, unitId: extra.unitId ?? null });

// ─── the layer rule ─────────────────────────────────────────────────────────────────────────────
const two = { maxStackLayers: 2 };
ok(whyOverLayers(two, [piece(20, 2)]) === null, 'a "2 high" box on one base is layer 2 — allowed');
const l3 = whyOverLayers(two, [piece(20, 2, { z: 0 }), piece(20, 2, { z: 20 })]);
ok(l3?.code === 'layers' && l3.limit === 2 && l3.layer === 3, `the third layer of "2 high" is refused, with its numbers (${JSON.stringify(l3)})`);
ok(whyOverLayers({ maxStackLayers: null }, [piece(20, 3, { z: 0 }), piece(20, 2, { z: 20 })])?.limit === 2,
  'the STRICTEST rating in the column applies, not just the mover’s');
ok(whyOverLayers({ maxStackLayers: null }, [piece(20, null), piece(20, null, { z: 20 }), piece(20, null, { z: 40 })]) === null,
  'no rating anywhere — no limit');

// A layer is a level: two bases side by side under one top are ONE layer.
const sideBySide = [piece(20, 2, { z: 0 }), piece(20, 2, { z: 0 })];
ok(whyOverLayers(two, sideBySide) === null, 'a box bridging two side-by-side bases is on layer 2, not 3');
const OLD_pieceCount = (m, col) => col.length + 1 > Math.min(m.maxStackLayers ?? Infinity, ...col.map((p) => p.item.maxStackLayers ?? Infinity));
ok(OLD_pieceCount(two, sideBySide) === true, 'known-bad: the old piece count refused that same box (else this proves nothing)');

// A loaded pallet is one layer, with the strictest rating of anything on it.
const pallet = [piece(5, null, { unitId: 'U' }), ...[0, 1, 2, 3].map((k) => piece(12, 3, { z: 5 + 12 * k, unitId: 'U' }))];
ok(whyOverLayers(two, pallet) === null, 'a carton on a five-row loaded pallet is layer 2');
ok(whyOverLayers(two, [...pallet, piece(12, null, { z: 53 })])?.layer === 3, 'and a carton on a carton on that pallet is layer 3');
ok(whyOverLayers({ maxStackLayers: null }, [...pallet, piece(12, null, { z: 53 }), piece(12, null, { z: 65 })])?.limit === 3,
  'a pallet keeps the strictest rating of its cartons');

// ─── the crush rule ─────────────────────────────────────────────────────────────────────────────
const light = { description: 'Light carton', bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, weight: 80 };
const heavy = { ...light, description: 'Heavy carton', weight: 120 };
const cr = whyCantStack(light, heavy, 0, { noCrush: true });
ok(cr?.code === 'crush' && cr.mover === 120 && cr.under === 80, `No crush on: heavier on lighter is refused, with both weights (${JSON.stringify(cr)})`);
ok(whyCantStack(light, heavy, 0, { noCrush: false }) === null, 'No crush off: allowed');
ok(whyCantStack(light, { ...light }, 0, { noCrush: true }) === null, 'equal weights are not a crush');
ok(canStack(light, heavy) === true, 'a caller that passes no rules is unchanged — the option is opt-in at the rule');

// ─── through checkPiece, with the plan's options ────────────────────────────────────────────────
const TR = { kind: 'trailer', l: 200, w: 100, h: 110 };
const row = (id, item, x, y, z, unitId = null) => ({ item: { id, description: id, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, ...item },
  placement: { itemId: id, x, y, z, rot: 0, unitId } });
{ // heavy carton dropped on a light one
  const rows = [row('Light carton', { l: 40, w: 40, h: 20, weight: 80 }, 0, 0, 0)];
  const mover = { id: 'M', description: 'Heavy carton', l: 40, w: 40, h: 20, weight: 120, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null };
  const on = checkPiece({ truck: TR, item: mover, x: 0, y: 0, z: 20, rows, stacking: { noCrush: true } });
  const off = checkPiece({ truck: TR, item: mover, x: 0, y: 0, z: 20, rows, stacking: { noCrush: false } });
  ok(!on.valid && on.refusals[0].code === 'crush', 'by hand, No crush on refuses heavier-on-lighter');
  ok(off.valid, 'by hand, No crush off allows it');
  ok(/No crush is on/.test(describeRefusal(on.refusals[0])), 'the reason names the option, so the operator knows what to switch');
}
{ // a "2 high" carton dropped as the third layer
  const c = { l: 40, w: 40, h: 20, weight: 20, maxStackLayers: 2 };
  const rows = [row('Bottom', c, 0, 0, 0), row('Middle', c, 0, 0, 20)];
  const mover = { id: 'M', description: 'Top', ...c, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null };
  const on = checkPiece({ truck: TR, item: mover, x: 0, y: 0, z: 40, rows, stacking: { stackLimits: true } });
  const off = checkPiece({ truck: TR, item: mover, x: 0, y: 0, z: 40, rows, stacking: { stackLimits: false } });
  ok(!on.valid && on.refusals[0].code === 'layers', 'by hand, Respect stack limits refuses the third layer of "2 high"');
  ok(off.valid, 'and with the option off, it is allowed');
  ok(/would be layer 3 of a stack rated 2 high \(Respect stack limits is on\)/.test(describeRefusal(on.refusals[0])),
    `the reason says the rating and the layer (${describeRefusal(on.refusals[0])})`);
}
{ // the same carton bridging two side-by-side bases is fine
  const base = { l: 20, w: 40, h: 20, weight: 50, maxStackLayers: 2 };
  const rows = [row('Left', base, 0, 0, 0), row('Right', base, 20, 0, 0)];
  const mover = { id: 'M', description: 'Bridge', l: 40, w: 40, h: 10, weight: 20, maxStackLayers: 2, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null };
  ok(checkPiece({ truck: TR, item: mover, x: 0, y: 0, z: 20, rows, stacking: { stackLimits: true } }).valid,
    'by hand, a "2 high" box bridging two bases is allowed (it is on layer 2)');
}
ok(DEFAULT_STACKING.noCrush === true && DEFAULT_STACKING.stackLimits === true, 'both options are ON by default, as agreed');

// ─── auto-pack: the same rules, not its own ─────────────────────────────────────────────────────
// Three "2 high" cartons into a container with room for exactly ONE column: auto-pack must stop at 2,
// the same answer hand placement gives above.
{
  const cartons = [1, 2, 3].map((k) => ({ id: 'c' + k, description: 'Carton', l: 40, w: 40, h: 20, weight: 20, kind: 'carton',
    bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, maxStackLayers: 2 }));
  const res = proposePacking(cartons, { id: 'T', kind: 'trailer', l: 40, w: 40, h: 100, margins: { nose: 0, tail: 0, side: 0 } }, { rotate: false });
  ok(res.placements.length === 2 && res.leftovers.length === 1, `auto-pack stacks "2 high" cartons 2 high (${res.placements.length} placed)`);
}
{ // and No crush: heavy cannot go on light in a one-column container
  const mk = (id, weight) => ({ id, description: id, l: 40, w: 40, h: 20, weight, kind: 'carton', bearsLoad: true, canBeStacked: true, maxWeightOnTop: null });
  const T1 = { id: 'T', kind: 'trailer', l: 40, w: 40, h: 100, margins: { nose: 0, tail: 0, side: 0 } };
  const res = proposePacking([mk('light', 20), mk('heavy', 200)], T1, { rotate: false, preventCrush: true });
  const z = Object.fromEntries(res.placements.map((p) => [p.itemId, p.z]));
  ok(res.placements.length === 2 && z.heavy === 0 && z.light > 0, `with No crush, auto-pack puts the heavy one underneath (${JSON.stringify(z)})`);
}
// Structural: auto-pack must not grow a private copy back. Its feasibility check calls the shared rules.
{
  const src = readFileSync(new URL('../js/core/pack/extreme-points.js', import.meta.url), 'utf8');
  ok(/whyOverLayers\(/.test(src) && /whyCantStack\(.*noCrush/.test(src), 'auto-pack calls the shared layer and crush rules');
  ok(!/columnBelow\.length\s*\+\s*1/.test(src) && !/base\.item\.weight\s*<\s*item\.weight/.test(src), 'and no private copy of either remains');
}

console.log(fail ? `inv-stack-options: ${pass} passed, ${fail} FAILED` : `inv-stack-options: ${pass} passed`);
process.exit(fail ? 1 : 0);
