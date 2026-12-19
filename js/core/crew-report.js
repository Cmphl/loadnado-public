// core/crew-report.js — the rendering-agnostic MODEL for the crew-facing load plan. PURE: joins
// the manifest with the sequence engine into a structure the crew report (cards + poster) renders,
// and which concept 3 (wall elevations) will reuse untouched. It answers "what do I grab next and
// where does it go?" — the complement to the auditor's report ("is this plan right?").
//
// Language-independence lives in the RENDERER; the model only carries the data it needs: sequence
// numbers, the shared swatch (hue+hatch, from the same group the canvas uses), the house ref (the
// string physically on the carton), dims/weight/flags, target slots, and per-column stack layers.

import { state, manifestForTruck, resolvedLoadOrder } from './state.js';
import { footprint } from './geometry.js';
import { collapseSteps, houseRefOf } from './sequence.js';
import { displayIdentity } from './pallet-identity.js';
import { segmentWalls } from './walls.js';
import { assignLetters, subIsInformative } from './letters.js';
import { fieldValue } from './labels.js';

// A placement is a unit MEMBER (not the unit's own base) when its unitId names another piece —
// state.bindUnit self-binds the base, so `unitId === item.id` IS the pallet, not a carton on it.
const isUnitMember = (r) => !!r.placement.unitId && r.placement.unitId !== r.item.id;
const boxOf = (row) => { const f = footprint(row.item, row.placement.rot); return { x: row.placement.x, y: row.placement.y, w: f.w, d: f.d }; };
const areaOf = (b) => b.w * b.d;
/** Overlapping AREA of two footprints, in square canonical units. */
function overlapArea(a, b) {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.d, b.y + b.d) - Math.max(a.y, b.y));
  return ox * oy;
}
function overlapFrac(a, b) {
  return overlapArea(a, b) / Math.max(1, Math.min(areaOf(a), areaOf(b)));
}

/**
 * Partition rows into vertical columns (a floor piece + whatever stacks above it), each piece tagged
 * with its 1-based layer bottom→top. Drives the card stack-elevation, the poster's footprints and its
 * leader-line stack callouts.
 *
 * TWO RULES, both learned from a real plan that broke the old one-line version
 * (`cols.find((c) => overlapFrac(c.foot, b) > 0.5)`):
 *
 *  1. BEST overlap, not the first over a threshold. A piece that BRIDGES two bases — an 80" pipe
 *     laid across a row of 48×40 pallets — can overlap several of them at 30-40% each and clear the
 *     0.5 bar on none. `find` then returned nothing.
 *  2. A piece that is NOT on the floor can never start its own column. That was the visible damage:
 *     when rule 1 found no home, the piece became a brand-new column, and the poster draws a column
 *     by its FIRST piece — so a pipe sitting at z=50 on top of two pallets was drawn as a floor
 *     footprint, in a stack of one, while the pallets under it lost a chip. Reported as "there should
 *     be 2 pieces on top of that box but it only shows 1"; both halves of that are this bug.
 *
 * A bridging piece still lands in exactly ONE column — the base it rests on most. A column is a
 * single-parent model and cannot say "this pipe is on all four of those pallets"; what it can do is
 * never lie about the piece being on the floor.
 *
 * EXPORTED because core/report.js's top-down stack callouts need the same partition. It had its own
 * copy, with the same defect, found only because both were wrong in the same way on the same plan —
 * which is the argument for there being one.
 */
export function buildColumns(rows) {
  const cols = [];
  const FLOOR = 0.5; // in — anything lower than this is standing on the deck, not on cargo
  for (const r of rows.slice().sort((a, b) => a.placement.z - b.placement.z)) {
    const b = boxOf(r);
    const onFloor = r.placement.z <= FLOOR;
    let col = null, best = 0;
    for (const c of cols) {
      // A floor piece only joins a column it genuinely sits within (the old threshold); an elevated
      // piece takes the best overlap it can find, because it is resting on SOMETHING and the poster
      // must not place it on the deck.
      const area = overlapArea(c.foot, b);
      if (area <= 0) continue;
      if (onFloor && overlapFrac(c.foot, b) <= 0.5) continue;
      if (area > best) { best = area; col = c; }
    }
    if (!col) { col = { foot: { ...b }, pieces: [] }; cols.push(col); }
    col.pieces.push(r);
  }
  for (const c of cols) c.pieces.forEach((r, i) => { c.layerOf = c.layerOf || new Map(); c.layerOf.set(r.item.id, i + 1); });
  return cols;
}

const swatchOf = (group) => ({ color: group?.color || '#8896a6', hatch: group?.hatch || 'diag', label: group?.label || '' });
// Per-ROW swatch: a loaded-pallet piece paints as its UNIT (derived label + stable colour), which is
// what the retired minted group used to do (L4/L4b); everything else paints as its shipment group.
// One shared derivation (core/pallet-identity.displayIdentity) so screen + reports never disagree.
const rowSwatch = (r) => { const id = displayIdentity(r.item, r.placement, r.group); return { color: id.color, hatch: id.hatch, label: id.label }; };

/**
 * Build the wall-elevation models: cluster by nose-edge (core/walls.segmentWalls), then attach the
 * per-piece FACE data the elevation renderer needs (position across width = y, height up = z + item
 * height). Numerals come from the SAME `idToStep` the poster and cards use (one resolveLoadOrder);
 * swatches from the SAME group (never re-derived). Each placement lands in exactly one wall.
 */
function buildWalls(rows, idToStep, layerOf, labelOf = houseRefOf, codeFor = () => null) {
  const rowById = new Map(rows.map((r) => [r.item.id, r]));
  const segs = segmentWalls(rows);
  // Every piece's cross-section face + its length interval, for support-ghost lookups below.
  const TOL = 2; // in — contact tolerance for "sits directly on"
  const allFaces = rows.map((r) => { const f = footprint(r.item, r.placement.rot); return { id: r.item.id, x0: r.placement.x, x1: r.placement.x + f.w, y: r.placement.y, yw: f.d, z: r.placement.z, h: r.item.h }; });
  const yOv = (a, b) => Math.min(a.y + a.yw, b.y + b.yw) - Math.max(a.y, b.y);
  return segs.map((seg) => {
    const pieces = seg.placementIds.map((id) => {
      const r = rowById.get(id); const f = footprint(r.item, r.placement.rot);
      return {
        id, y: r.placement.y, yw: f.d, z: r.placement.z, h: r.item.h,
        swatch: rowSwatch(r), houseRef: labelOf(r),
        seqNum: idToStep.get(r.item.id), layer: layerOf(r.item.id),
        // A carton riding a pallet is not its own load step — it went on with the
        // pallet - so the elevation must not print a numeral on it.
        onUnit: isUnitMember(r),
        code: codeFor(r.item.id)?.g || '',
      };
    }).sort((a, b) => a.z - b.z || a.y - b.y); // floor first, then left→right (stable paint order)
    // Side list — bucket identical pieces (ref + dims + layer) so the panel lists what's in THIS wall.
    const listMap = new Map();
    for (const id of seg.placementIds) {
      const r = rowById.get(id), lyr = layerOf(r.item.id);
      const key = [labelOf(r), r.item.l, r.item.w, r.item.h, lyr].join('|');
      let li = listMap.get(key);
      if (!li) { li = { swatch: rowSwatch(r), houseRef: labelOf(r), layer: lyr, dims: { l: r.item.l, w: r.item.w, h: r.item.h }, count: 0 }; listMap.set(key, li); }
      li.count++;
    }
    const list = [...listMap.values()].sort((a, b) => a.layer - b.layer || a.houseRef.localeCompare(b.houseRef));

    // Support ghosts: cargo that a wall piece rests ON but which belongs to ANOTHER wall (its nose
    // edge fell in a different segment). Without it a stacked piece looks like it floats. Walk down
    // from each raised wall piece to its direct support(s), then ground those recursively — every
    // ghost drawn dashed so the crew reads "this goes on top of that (already placed)".
    const memberIds = new Set(seg.placementIds);
    const bandMin = seg.xMin, bandMax = seg.xMax;
    const inBand = (g) => g.x0 < bandMax - 0.01 && g.x1 > bandMin + 0.01;
    const ghostMap = new Map();
    const addSupportsFor = (P) => {
      if (P.z <= TOL) return; // sits on the floor → nothing below to show
      for (const g of allFaces) {
        if (memberIds.has(g.id) || ghostMap.has(g.id)) continue;
        if (!inBand(g)) continue;
        if (Math.abs((g.z + g.h) - P.z) > TOL) continue; // g's top must meet P's bottom
        if (yOv(P, g) <= 0.5) continue;                  // and overlap it across the width
        ghostMap.set(g.id, g);
        addSupportsFor(g); // ground the ghost itself so it doesn't float either
      }
    };
    for (const P of pieces) addSupportsFor(P);
    const ghosts = [...ghostMap.values()].map((g) => ({ y: g.y, yw: g.yw, z: g.z, h: g.h }));

    return { n: seg.id, total: segs.length, xMin: seg.xMin, xMax: seg.xMax, placementIds: seg.placementIds, pieces, ghosts, list };
  });
}

/**
 * Build the crew-report model for one truck. All geometry stays CANONICAL inches; the renderer
 * converts to display units and never re-derives colors (it paints the same swatch as the canvas).
 * @returns {object|null} null if the truck doesn't exist or has no cargo.
 */
export function buildCrewReport(truckId, opts = {}) {
  const truck = truckId ? state.trucks.get(truckId) : null;
  if (!truck) return null;
  const rows = manifestForTruck(truckId);
  if (!rows.length) return null;
  // How each piece is LABELLED in this model. Default = the crew "house ref" (sub-group). The load
  // report passes its own labeller so the elevations/top-down honour the report's label order.
  const labelOf = opts.labelFn || houseRefOf;
  // The identity TIER, exactly as the Presentation bar means it: 1 = the group capital alone,
  // 2 = capital + sub-group letter. The 3D picture has always honoured this (render/iso.js gates
  // the drawn `sup` on it); the top-down map did not, so switching to "Group" changed nothing an
  // operator could see and the control read as dead. Default 2, so a caller that does not pass it
  // keeps the behaviour it had.
  const tier = opts.tier === 1 ? 1 : 2;

  // Consume the RESOLVED order (derived + any stored user overrides) — not buildSequence directly.
  const order = resolvedLoadOrder(truckId).order;
  const steps = collapseSteps(order, rows);
  const idToStep = new Map();               // itemId -> 1-based step number
  steps.forEach((s, i) => s.ids.forEach((id) => idToStep.set(id, i + 1)));

  // The SAME identity codes the 3D faces carry, so the 2D map's group mode and
  // the 3D picture name a piece with one letter, not two systems.
  const prof = state.groupingProfile || {};
  const { codeOf: letterOf, key: letterKey } = assignLetters(rows, {
    tier1Of: (r) => fieldValue('group', state.items.get(r.placement.itemId) || r.item, r.group),
    tier2Of: (r) => fieldValue('subgroup', state.items.get(r.placement.itemId) || r.item, r.group),
    tier1Enabled: prof.tier1Enabled !== false,
  });
  // `showSup` means "DRAW the sub-group letter", so the tier belongs in it: a sub letter that is
  // uninformative (one sub-group in the group) and one the operator has switched off are the same
  // answer to the same question, and folding them here keeps every consumer of the model honest.
  for (const [, c] of letterOf) c.showSup = tier === 2 && !!c.s && subIsInformative(letterKey, c.g);

  const columns = buildColumns(rows);
  const colOf = new Map();                  // itemId -> its column
  for (const c of columns) for (const r of c.pieces) colOf.set(r.item.id, c);
  const layerOf = (id) => colOf.get(id)?.layerOf.get(id) || 1;

  // One card model per step.
  const stepModels = steps.map((s, i) => {
    const first = s.rows[0], it = first.item;
    const targetSlots = s.rows.map((r) => { const b = boxOf(r); return { x: b.x, y: b.y, w: b.w, d: b.d, z: r.placement.z, layer: layerOf(r.item.id) }; });
    // Distinct columns this step touches → the crew sees the stack it's building into, drawn.
    const touched = [...new Set(s.rows.map((r) => colOf.get(r.item.id)))].filter(Boolean);
    const inStep = new Set(s.ids);
    const stacks = touched.map((c) => ({
      foot: c.foot,
      layers: c.pieces.map((r) => ({
        layer: c.layerOf.get(r.item.id), step: idToStep.get(r.item.id), inStep: inStep.has(r.item.id),
        swatch: rowSwatch(r), houseRef: labelOf(r),
      })),
    }));
    return {
      n: i + 1, total: steps.length,
      swatch: rowSwatch(first), houseRef: labelOf(first), count: s.count,
      dims: { l: it.l, w: it.w, h: it.h }, weightEach: it.weight, weightTotal: it.weight * s.count,
      stackAllowed: !!it.bearsLoad,          // may other cargo rest ON this? -> pictogram (real field)
      keepUpright: !!it.keepUpright,         // operator-entered "this way up" flag (real field, default off)
      canBeStacked: !!it.canBeStacked, tipped: (first.placement.tipped || false), kind: it.kind,
      targetSlots, stacks,
      highlightIds: touched.map((c) => c.pieces[0].item.id), // column base ids → mini-map highlight
    };
  });

  // Poster: a top-down map is a view from ABOVE, so it must draw every layer
  // of a column bottom-to-top and put the label on the piece a person would actually see: the TOP
  // one. The old model emitted one rect per column, at the FLOOR piece's footprint, and reported the
  // layers above only as a count of chips - so a piece sitting on two others (visible in the 3D view,
  // reported as "clearly there") had no rectangle anywhere on the 2D plan.
  //
  // Cartons riding a pallet are skipped: they are inside the pallet's envelope, so drawing them adds
  // 60 overlapping rects and 60 numerals over one 48x40 deck (item 8).
  const footprints = [];
  for (const c of columns) {
    const drawn = c.pieces.filter((r) => !isUnitMember(r));
    const n = drawn.length || 1;
    drawn.forEach((r, i) => {
      const b = boxOf(r);
      const sw = rowSwatch(r);
      footprints.push({
        id: r.item.id, x: b.x, y: b.y, w: b.w, d: b.d, z: r.placement.z,
        seqNum: idToStep.get(r.item.id), swatch: sw, hatch: sw.hatch, houseRef: labelOf(r),
        // The base of the column keeps the column's id for highlight lookups.
        colId: c.pieces[0].item.id,
        layer: i + 1, stackHeight: n, top: i === n - 1,
        code: letterOf.get(r.item.id)?.g || '', sup: letterOf.get(r.item.id)?.showSup ? letterOf.get(r.item.id).s : '',
        // Cartons hidden inside this piece (a loaded pallet), so the map can still say how many.
        inside: c.pieces.filter(isUnitMember).length,
        layerChips: c.pieces.slice(1).map((x) => idToStep.get(x.item.id)),
      });
    });
  }
  // Painter order for a view from above: lowest first, so a piece resting on another covers it.
  footprints.sort((a, b) => a.z - b.z);
  // Legend: one row per sub-group (house ref), with a representative swatch + count + dims.
  const legendMap = new Map();
  for (const r of rows) {
    const key = labelOf(r);
    if (!legendMap.has(key)) legendMap.set(key, { swatch: rowSwatch(r), houseRef: key, count: 0, dims: { l: r.item.l, w: r.item.w, h: r.item.h } });
    legendMap.get(key).count++;
  }

  return {
    truck: { label: truck.label, l: truck.l, w: truck.w, h: truck.h },
    steps: stepModels,
    poster: { footprints, legend: [...legendMap.values()], letterKey },
    walls: buildWalls(rows, idToStep, layerOf, labelOf, (id) => letterOf.get(id)),
  };
}
