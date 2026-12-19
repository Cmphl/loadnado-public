// Invariant — the identity TIER is honoured by every surface that draws a code, and a raised
// sub-group letter is only ever drawn beside the capital it qualifies.
//
// REPORTED: "in loading report options, 'Tier Group / group+subgroup' toggle makes absolutely no
// difference." It didn't, and the reason is worth stating precisely, because the control was not
// dead — it was wired to one surface out of two.
//
// `render/iso.js` has always gated the drawn superscript on the tier (`tier2 && c.showSup`), so the
// 3D picture obeyed the control. But the 3D page is OFF in a default profile, while the top-down
// map is ON — and `core/crew-report.js` computed `showSup` from `subIsInformative` ALONE and never
// looked at the tier. So the surface the operator was actually looking at ignored the setting, and
// on a 45-line van the map drew 90 raised letters at tier 2 and the same 90 at tier 1.
//
// The tier now folds into `showSup` at the point it is computed, because "this sub letter says
// nothing" and "the operator asked not to see sub letters" are the same answer to the same
// question, and a model that emits `sup` for a consumer to re-filter is how the two surfaces
// diverged in the first place. Default is tier 2, so a caller that passes no tier is unaffected.
//
// The SECOND half is `render/floor.js`. The sup was drawn whenever any glyph was drawn — including
// LOAD-ORDER mode, where the glyph is a sequence number. The footprints read "12a", "11b", "3a":
// a raised letter with no capital to qualify it, which parses as a sub-index of step 12 rather
// than as sub-group a. It is drawn in group mode only.
import { state, resetState, addTruck, addItem, place } from '../js/core/state.js';
import { createTruck, createItem, createPlacement, createGroup } from '../js/core/model.js';
import { buildCrewReport } from '../js/core/crew-report.js';
import { renderFloor } from '../js/render/floor.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// One tier-1 group carrying THREE sub-groups, so `subIsInformative` is true and there is a
// superscript to suppress. A group with one sub-group would make every assertion below vacuous.
function buildLoad() {
  resetState({});
  const truck = createTruck({ label: 'Trailer', l: 636, w: 100, h: 110 }); addTruck(truck);
  const g = createGroup({ label: 'Quandrel Petroleum', color: '#2ea1b8', hatch: 'dots' });
  g.consolidationRef = 'Quandrel Petroleum';
  state.groups.set(g.id, g);
  const subs = ['Brillan', 'Drexo', 'Fennet'];
  subs.forEach((sub, i) => {
    for (let k = 0; k < 2; k++) {
      const it = createItem({ description: `Product ${sub}`, l: 40, w: 40, h: 40, weight: 100, groupId: g.id });
      it.provenance = { consolidationRef: 'Quandrel Petroleum', consignmentRef: sub };
      addItem(it);
      place(createPlacement({ itemId: it.id, truckId: truck.id, x: (i * 2 + k) * 45, y: 0, z: 0 }));
    }
  });
  return truck;
}

const truck = buildLoad();
const supsOf = (model) => model.poster.footprints.filter((f) => f.sup).length;

// --- PROOF OF PASS: tier 2 is the tier that shows sub letters, and this fixture has some.
const t2 = buildCrewReport(truck.id, { tier: 2 });
ok(t2 && supsOf(t2) > 0, `tier 2 draws sub-group letters (got ${t2 ? supsOf(t2) : 'no model'})`);

// The default must not change for a caller that passes nothing — three UI call sites rely on it.
const dflt = buildCrewReport(truck.id);
ok(dflt && supsOf(dflt) === supsOf(t2), 'no tier passed == tier 2 (callers that never opted in are unchanged)');

// --- PROOF OF FAIL: tier 1 is the group capital ALONE. This is the assertion that was false.
const t1 = buildCrewReport(truck.id, { tier: 1 });
ok(t1 && supsOf(t1) === 0, `tier 1 draws no sub-group letter (got ${t1 ? supsOf(t1) : 'no model'})`);

// The capital itself is untouched — tier 1 removes the sub letter, it does not blank the identity.
ok(t1.poster.footprints.every((f, i) => f.code === t2.poster.footprints[i].code),
  'tier 1 keeps every group capital');
ok(t1.poster.footprints.some((f) => f.code), 'the capitals are actually present (fixture is not empty)');

// --- The renderer half: a raised letter only beside a capital.
// `cr-fnum` is the class for BOTH the main glyph and the superscript, so count the lone lowercase
// letters — a load-order glyph is a numeral and a group glyph is a capital.
const lowerGlyphs = (svg) => (svg.match(/>([a-z])<\/text>/g) || []).length;
const groupSvg = renderFloor(t2, { orient: 'portrait', variant: 'poster', overlays: ['order'], labelMode: 'group' });
const orderSvg = renderFloor(t2, { orient: 'portrait', variant: 'poster', overlays: ['order'], labelMode: 'order' });
ok(lowerGlyphs(groupSvg) > 0, `group mode draws the sub letters (got ${lowerGlyphs(groupSvg)})`);
ok(lowerGlyphs(orderSvg) === 0, `load-order mode draws none (got ${lowerGlyphs(orderSvg)})`);
// and the order mode still draws its numerals — the fix must not have emptied the map.
ok(/>\d+<\/text>/.test(orderSvg), 'load-order mode still draws its sequence numerals');

console.log(fail ? `inv-identity-tier: ${pass} passed, ${fail} FAILED` : `inv-identity-tier: ${pass} passed`);
process.exit(fail ? 1 : 0);
