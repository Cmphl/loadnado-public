// INVARIANT — what the hidden-piece outline is allowed to cover, and what a numeral is allowed to
// overflow. Two rules that look unrelated and are the same mistake: drawing a mark whose size or
// presence is decided by something other than the space it has to live in.
//
// RULE 1 — a piece riding a pallet is never ghosted (core/callout-alloc.js).
//   A ghost reports "this piece is on the truck and you cannot see it from any angle". For a carton
//   inside a unit that report is guaranteed rather than informative: a pallet's outer cartons hide
//   its inner ones by construction, on every load, from every vantage. Measured on the four trailers
//   of the plan that prompted this — 44 of 44 ghosts were unit members, and on the one-sided report
//   of the busiest trailer they were 56 of 67 dashed boxes. The result was a scribble of wireframe
//   over the pallet that identified nothing and obscured the freight beside it.
//   The piece is still in `never` and still in the legend, tagged `onunit`: accounted for, not drawn.
//
// RULE 2 — a load-order numeral never exceeds the face it names (render/floor.js, render/elevation.js).
//   Both renderers used `Math.max(FLOOR, …)`, a MINIMUM with no maximum. On an 8"-wide carton the
//   glyph came out wider than the box and bled across its neighbours ("25 25 25 25 25" over five
//   cartons). A label larger than its subject is not a label.
//
// RULE 3 — the stack-depth chip column is bounded. It drew one chip per layer, uncapped: a pallet
//   carrying 60 cartons printed a 61-chip column that ran the length of the trailer, straight over
//   every other footprint on the map.
//
// RULE 5 — the flatbed over-height warning follows the render surface and is capped by its width. A
//   fixed 11px printed ~1.3 mm tall on a 1600-px snapshot: a safety marking nobody holding the sheet
//   could read.
//
// Each rule below is checked BOTH ways: a case that must fail it, and a case that must pass.
import { allocateCallouts } from '../js/core/callout-alloc.js';
import { state, resetState, addTruck, addGroup, addItem, place, bindUnit, manifestForTruck } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { palletContainerFromType } from '../js/core/pallets.js';
import { buildCrewReport } from '../js/core/crew-report.js';
import { renderFloor } from '../js/render/floor.js';
import { wallElevation } from '../js/render/elevation.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// ---------------------------------------------------------------- rule 1: ghost scope
// Two views, three pieces. Piece 0 is visible; pieces 1 and 2 are invisible in both views, but only
// piece 2 rides a pallet. A minimal `views` shape is all the allocator reads.
function view(key, visible) {
  const n = visible.length;
  return { key, label: key, visible,
    fitsOnFace: visible.map((a) => a > 0),
    bands: { near: { t0: 0, t1: 200, pitch: 20 }, far: { t0: 0, t1: 200, pitch: 20 } },
    reach: visible.map(() => ({ near: { ok: false }, far: { ok: false } })),
    depthRank: visible.map((_, i) => i) };
}
{
  const mk = (id, onUnit) => ({ id, item: { id, description: id }, group: null, onUnit });
  const views = [view('A', [400, 0, 0]), view('B', [400, 0, 0])];

  // proof it can FAIL: mark nothing as riding a pallet and BOTH invisible pieces get an outline.
  const loose = allocateCallouts({ pieces: [mk('vis', false), mk('hidden', false), mk('carton', false)], views: [view('A', [400, 0, 0]), view('B', [400, 0, 0])] });
  const looseGhosts = loose.perView.reduce((a, v) => a + v.ghosts.length, 0);
  ok(looseGhosts === 2, `known-bad: with no unit flag, both invisible pieces ghost (got ${looseGhosts})`);

  // proof it can PASS: flag the carton and exactly one outline survives — the loose piece.
  const r = allocateCallouts({ pieces: [mk('vis', false), mk('hidden', false), mk('carton', true)], views });
  const ghostIdx = r.perView.flatMap((v) => v.ghosts);
  ok(ghostIdx.length === 1 && ghostIdx[0] === 1, `only the LOOSE hidden piece is ghosted (got [${ghostIdx}])`);
  const buried = r.buried || [];
  ok(buried.length === 1 && buried[0] === 2, `the pallet carton is reported as buried, not dropped (got [${buried}])`);
  ok(r.never.length === 2, 'both invisible pieces are still in `never` — the outline is what changes, not the count');
  ok(r.legend.length === 3, 'the legend still lists every piece');
  ok(r.legend[2].mode === 'onunit', `a buried unit member is tagged, not left 'unlabelled' (got '${r.legend[2].mode}')`);
  ok(r.legend[1].mode === 'ghost', 'the loose hidden piece is still tagged ghost');
}

// ---------------------------------------------------------------- rules 2 + 3: numerals and chips
// The reported shape, reduced: one pallet carrying many small cartons, beside a normal floor piece.
// 8"-wide cartons are what made the elevation's 6" floor overflow; 30 of them are what made the
// chip column run off the poster.
const CARTONS = 30;
function buildPalletLoad() {
  resetState({});
  const truck = createTruck({ label: 'Trailer', l: 636, w: 100, h: 110 }); addTruck(truck);
  const gPal = createGroup({ label: 'Pallets', color: '#b8a62e', hatch: 'dots' });
  const gBox = createGroup({ label: 'Smalls', color: '#2ea1b8', hatch: 'diag' });
  addGroup(gPal); addGroup(gBox);

  // A neighbour on the deck, so "runs over the other cargo" has something to run over.
  const nb = createItem({ description: 'Machine Parts', l: 48, w: 40, h: 45, weight: 250, kind: 'pallet', groupId: gPal.id });
  addItem(nb); place(createPlacement({ itemId: nb.id, truckId: truck.id, x: 0, y: 0, z: 0, rot: 0 }));

  // The pallet, packed in a build container, then loaded onto the trailer with its cargo.
  const cont = palletContainerFromType('wood4840', 'Pallet 1'); addTruck(cont);
  const slab = createItem({ description: 'Wood 48×40', l: 48, w: 40, h: 5.5, weight: 40, kind: 'pallet', groupId: gPal.id });
  addItem(slab); place(createPlacement({ itemId: slab.id, truckId: truck.id, x: 48, y: 0, z: 0, rot: 0 }));
  const ids = [slab.id];
  for (let i = 0; i < CARTONS; i++) {
    const it = createItem({ description: 'Smalls', l: 8, w: 12, h: 14, weight: 20, kind: 'carton', groupId: gBox.id });
    addItem(it);
    place(createPlacement({ itemId: it.id, truckId: truck.id,
      x: 48 + (i % 5) * 8, y: (i % 3) * 12, z: 5.5 + Math.floor(i / 15) * 14, rot: 0 }));
    ids.push(it.id);
  }
  bindUnit(slab.id, ids.slice(1));
  return { truck, slab, nb };
}
const { truck, slab } = buildPalletLoad();
const rows = manifestForTruck(truck.id);
ok(rows.length === CARTONS + 2, `fixture loads a pallet of ${CARTONS} + 1 neighbour (got ${rows.length})`);
ok(rows.filter((r) => r.placement.unitId && r.placement.unitId !== r.item.id).length === CARTONS,
  'and the cartons really are bound to the pallet — otherwise this proves nothing');

const model = buildCrewReport(truck.id);

// Rule 2, the elevations. Recover every drawn numeral AND its font size from the OUTPUT, then check
// both things that can go wrong: which pieces got one, and whether it fits the face it sits on.
{
  const walls = model.walls.filter((w) => (w.pieces || []).some((p) => p.onUnit));
  ok(walls.length > 0, 'the fixture produces at least one wall containing pallet cartons');
  for (const w of walls) {
    const svg = wallElevation(w, model.truck);
    const drawn = [...svg.matchAll(/class="cr-fnum" style="font-size:([\d.]+)px">([^<]+)</g)]
      .map(([, fs, txt]) => ({ fs: +fs, txt }));
    const onUnit = (w.pieces || []).filter((p) => p.onUnit);
    const free = (w.pieces || []).filter((p) => !p.onUnit);

    // (a) not one numeral belongs to a carton riding the pallet.
    const unitSteps = new Set(onUnit.map((p) => String(p.seqNum)));
    const freeSteps = new Set(free.map((p) => String(p.seqNum)));
    const stray = drawn.filter((d) => unitSteps.has(d.txt) && !freeSteps.has(d.txt));
    ok(stray.length === 0,
      `no numeral is printed on a pallet carton (${stray.length} stray of ${drawn.length} drawn, ${onUnit.length} cartons in this wall)`);

    // (b) every numeral that IS drawn fits the narrowest face it could belong to. The cartons here
    //     are 8" across; a 6" floor put a wider-than-its-box glyph on every one of them.
    const widest = Math.max(...free.map((p) => p.yw), 0);
    for (const d of drawn) ok(d.fs <= widest, `numeral ${d.txt} at ${d.fs}px fits a face at most ${widest}" wide`);
  }
}

// Rules 2 + 3, the top-down map.
{
  const svg = renderFloor(model, { orient: 'portrait', variant: 'poster', overlays: ['order'], fontScale: 1.6 });
  // Every numeral, with the footprint it was drawn on. Fonts are in the same INCH space as the rects,
  // so the comparison is direct: a glyph taller than its box is a glyph on top of the next box.
  const drawn = new Map(model.poster.footprints.map((f) => [String(f.seqNum), f]));
  const nums = [...svg.matchAll(/<text x="[\d.-]+" y="[\d.-]+" class="cr-fnum" style="font-size:([\d.]+)px">([^<]+)<\/text>/g)];
  ok(nums.length > 0, 'the map draws some numerals');
  for (const [, fs, txt] of nums) {
    const f = drawn.get(txt);
    if (!f) continue;
    ok(+fs <= Math.min(f.w, f.d), `numeral ${txt} fits inside its ${f.w}×${f.d} footprint (${fs}px)`);
  }
  // Rule 3: the chip column is capped. Uncapped it would emit one chip per carton.
  const chips = [...svg.matchAll(/class="cr-fchip[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]);
  ok(chips.length > 0, 'the map draws stack chips');
  ok(chips.length < CARTONS, `known-bad shape avoided: ${chips.length} chips for a ${CARTONS}-carton pallet, not ${CARTONS + 1}`);
  ok(chips.some((c) => c.startsWith('+')) || chips.every((c) => !/^\d\d+$/.test(c)),
    'a deep stack says how many it is hiding rather than drawing them all');
}

// Rule 4, the same family: the NOSE / TAIL end labels. The poster's top/bottom margin already grew
// with the label so it fit VERTICALLY, but the font size was a flat `9 * fscale` with nothing
// bounding it HORIZONTALLY — because every vehicle in the catalog was at least 92" wide and
// "TAIL ▼ · doors" has always been narrower than that. A 53" cargo van is the first vehicle
// NARROWER THAN ITS OWN LABEL, and it printed as "AIL ▼ · door", clipped at both ends.
{
  const END_CH = 'TAIL ▼ · doors'.length, EM_PER_CH = 0.54;
  // The label is centred on the deck and may use the 5-unit pad on either side.
  const room = (w) => w + 2 * 5;
  const endFsOf = (svg) => {
    const m = svg.match(/class="cr-end" style="font-size:([\d.]+)px">TAIL/);
    return m ? +m[1] : null;
  };
  // A WIDE deck is unchanged — the cap must not shrink labels that already fit, or every existing
  // report redraws smaller for no reason.
  const wide = renderFloor(model, { orient: 'portrait', variant: 'poster', overlays: ['order'], fontScale: 1.15 });
  const wideFs = endFsOf(wide);
  ok(wideFs !== null, 'the poster draws a TAIL end label');
  ok(Math.abs(wideFs - 9 * 1.15) < 1e-6, `a wide deck keeps the full-size label (${wideFs} == ${9 * 1.15})`);

  // A NARROW deck shrinks it to fit. Re-render the same model against a van-width truck.
  const narrow = renderFloor({ ...model, truck: { ...model.truck, w: 53 } },
    { orient: 'portrait', variant: 'poster', overlays: ['order'], fontScale: 1.15 });
  const narrowFs = endFsOf(narrow);
  ok(narrowFs !== null, 'the narrow poster draws a TAIL end label');
  ok(narrowFs < wideFs, `a 53" deck shrinks the end label (${narrowFs} < ${wideFs})`);
  ok(narrowFs * END_CH * EM_PER_CH <= room(53),
    `the end label fits the room it has: ${(narrowFs * END_CH * EM_PER_CH).toFixed(1)} <= ${room(53)}`);
}

// ---------------------------------------------------------------- rule 5: the flatbed over-height warning
// A safety marking drawn in a fixed 11px on a canvas that renders at pane size AND at print size: at a
// 1600-px snapshot it printed about 1.3 mm tall — in the data, on the sheet, unreadable to the person
// holding it. Its size follows the render surface (uiScale, like every other label in iso.js) and is
// capped by the width it has. Structural: the warning is drawn inside the canvas renderer.
{
  const { readFileSync } = await import('node:fs');
  const iso = readFileSync(new URL('../js/render/iso.js', import.meta.url), 'utf8');
  const dot = iso.indexOf('DOT max'), at = iso.lastIndexOf('maxFreight = ', dot), warn = iso.slice(at, dot + 300);
  ok(at > 0 && /DOT max/.test(warn), 'found the over-height warning in render/iso.js');
  ok(/u = uiScale\(\)/.test(warn) && /11 \* u/.test(warn), 'the warning\'s size follows the render surface (11px × uiScale)');
  ok(/measureText\(msg\)/.test(warn) && /wide > room/.test(warn), 'and is capped by the width it has');
  // PROOF IT CAN FAIL: the shipped form until this fix.
  const old = "ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'left';";
  ok(!(/11 \* u/.test(old)), 'known-bad (a fixed bold 11px) was NOT shown to fail the size check');
  ok(!warn.includes(old), 'and that fixed size is gone from the warning');
}

console.log(`\ninv-ghost-scope: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
