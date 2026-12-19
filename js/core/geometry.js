// geometry.js — everything spatial. Integer grid math; no floats in placement space.

export const CELL = 1; // default canonical units per grid cell (D: 1in fine, 2in coarser)
// step is the adjustable snap increment (see ui/session.gridStep); falls back to CELL.
export const snap = (v, step = CELL) => { const s = step > 0 ? step : CELL; return Math.round(v / s) * s; };

/** Footprint of an item at a rotation. rot 90 swaps L/W. Returns {w,d,h} in grid units. */
export function footprint(item, rot = 0) {
  const [w, d] = rot === 90 ? [item.w, item.l] : [item.l, item.w];
  return { w, d, h: item.h };
}

/**
 * Effective dimensions of a TIPPED piece — which of its three faces it is resting on.
 * A shallow clone; id/weight/flags are preserved, so it's safe anywhere the real item is read
 * (never mutated). Returns the item unchanged when upright.
 *
 * A box has three distinct resting faces, and `tipped` selects between them:
 *   falsy    upright        — footprint L×W, standing H tall   (rests on its L×W face)
 *   'side'   laid on a side — footprint L×H, standing W tall   (rests on its L×H face)
 *   'end'    stood on an end— footprint H×W, standing L tall   (rests on its W×H face)
 * (rot then swaps the two footprint axes, so all six orientations of a box are reachable.)
 *
 * LEGACY: `tipped === true` predates the third face and means 'side'. Saved plans store the raw
 * boolean, so it stays valid forever — never migrate it, just keep honouring it here.
 */
export function orient(item, tipped) {
  if (!tipped) return item;
  if (tipped === 'end') return { ...item, l: item.h, h: item.l };
  return { ...item, w: item.h, h: item.w }; // 'side' | true (legacy)
}

/** Human wording for a tip state — the ONE place that turns the enum into words, so the manifest,
 *  the load report, the crew cards and the Excel export can never describe it differently. Empty
 *  string when upright. ('side' | true → on its side; 'end' → on its end.) */
export const tipLabel = (tipped) => (!tipped ? '' : tipped === 'end' ? 'on its end' : 'on its side');

/**
 * How much two footprints must share before they count as OVERLAPPING rather than merely touching.
 *
 * Not cosmetic. Cargo dimensions are routinely converted from centimetres, so a box edge is a value
 * like 40/2.54 = 15.74803149606299 and a row of them is a sum of those. Two pieces placed flush then
 * share an edge whose two computed values differ in the last bit: measured on a real plan, a piece's
 * right edge came out 32.251968503937021 against its neighbour's left edge of 32.251968503937007 —
 * an "overlap" of 1.4e-14 inches, which a strict `<` reads as a genuine intersection.
 *
 * That is enough to break physics. core/stacking.restingZ asks "what is underneath me" through this
 * predicate, so the sliver made a piece STANDING BESIDE another count as standing ON it, and gravity
 * settled a carton 19 inches in the air on a support it does not touch. One plan in the wild had
 * exactly that, and it renders as a box floating over the pallet.
 *
 * A thousandth of an inch is 25 microns — far below any freight tolerance and eight orders of
 * magnitude above the float noise, so this cannot mask a real overlap.
 */
export const OVERLAP_EPS = 1e-6;

/** Axis-aligned overlap test in the x/y (floor) plane. Both args {x,y,w,d}.
 *  Touching edge-to-edge is NOT an overlap — see OVERLAP_EPS. */
export function footprintsOverlap(a, b) {
  return a.x < b.x + b.w - OVERLAP_EPS && a.x + a.w > b.x + OVERLAP_EPS &&
         a.y < b.y + b.d - OVERLAP_EPS && a.y + a.d > b.y + OVERLAP_EPS;
}

/** Do two vertical spans [z, z+h) overlap? Touching at a face (a.z+a.h === b.z)
 *  is NOT an overlap — that's exactly a piece resting on another. Same edge tolerance as the
 *  footprint test, and for the same reason: a stack height is a sum of converted dimensions. */
export function zRangesOverlap(za, ha, zb, hb) {
  return za < zb + hb - OVERLAP_EPS && za + ha > zb + OVERLAP_EPS;
}

/**
 * WHY `mover` (a CargoItem) can't rest ON `base` (a CargoItem) — or null when it can.  DECISION D4.
 * Rule: base.bearsLoad AND mover.canBeStacked, and (if set) weight cap respected.
 * `loadAlreadyOnBase` = total canonical weight currently stacked on base.
 *
 * THE EXPLANATION LAYER STARTS HERE. A rule that answers only yes/no loses WHICH condition fired at
 * the `return false`, so nothing downstream could say why a stack was refused. Each rule now returns
 * its own refusal — a code plus the numbers that explain it — and its old yes/no form is a one-line
 * wrapper over it, so the two cannot disagree and no caller changes. The mover is checked before the
 * base because "this piece can't go on anything" is the reason no other base would fix.
 */
export function whyCantStackAll(base, mover, loadAlreadyOnBase = 0, { noCrush = false } = {}) {
  // EVERY reason, not the first: the drop tooltip shows them all, so an operator who fixes one is not
  // then surprised by the next. whyCantStack (the first) and canStack (yes/no) are defined from this.
  const out = [];
  if (!mover.canBeStacked) out.push({ code: 'moverNoStack' });
  if (!base.bearsLoad) out.push({ code: 'baseNoLoad', base: base.description || '' });
  if (base.maxWeightOnTop != null && loadAlreadyOnBase + mover.weight > base.maxWeightOnTop) {
    out.push({ code: 'weightCap', base: base.description || '', cap: base.maxWeightOnTop, would: loadAlreadyOnBase + mover.weight });
  }
  // NO CRUSH (an option — the plan's stacking.noCrush): never a heavier piece on a lighter one. This
  // was a line inside auto-pack alone, and the trailer pane's "No crush" box was wired to nothing, so
  // a person could build exactly the stack auto-pack refused. One rule, both callers.
  if (noCrush && base.weight < mover.weight - 1e-6) {
    out.push({ code: 'crush', base: base.description || '', mover: mover.weight, under: base.weight });
  }
  return out;
}
export function whyCantStack(base, mover, loadAlreadyOnBase = 0, rules) { return whyCantStackAll(base, mover, loadAlreadyOnBase, rules)[0] || null; }
export function canStack(base, mover, loadAlreadyOnBase = 0, rules) { return !whyCantStack(base, mover, loadAlreadyOnBase, rules); }

/**
 * WHY `mover` would stand too high in its column — or null. `maxStackLayers` is a piece's rated
 * height in LAYERS, counted TOTAL including the base (2 = "stack 2 high"); the strictest rating in the
 * column applies. `columnBelow` = the pieces under the mover's footprint, each { item, z, unitId? }.
 *
 * A LAYER IS A LEVEL, NOT A PIECE. Auto-pack, where this lived alone, counted the pieces below — so a
 * carton bridging two crates set side by side, which is on layer 2, counted as layer 3 and a "2 high"
 * carton was refused there. Pieces whose undersides sit at the same height are one layer.
 *
 * A LOADED PALLET IS ONE LAYER. Its cartons are each their own row, and counting them would put a
 * carton set on a five-high pallet "at layer 7"; a pallet's interior build is the pallet's own
 * business — the principle core/report.js already applies to the manifest. The pallet keeps the
 * strictest rating of anything on it.
 */
export function whyOverLayers(mover, columnBelow) {
  const units = new Map(), entries = [];
  for (const p of columnBelow || []) {
    const lim = p.item?.maxStackLayers ?? Infinity;
    if (p.unitId != null) {
      const u = units.get(p.unitId) || { z: Infinity, limit: Infinity };
      u.z = Math.min(u.z, p.z); u.limit = Math.min(u.limit, lim);
      units.set(p.unitId, u);
    } else entries.push({ z: p.z, limit: lim });
  }
  entries.push(...units.values());
  entries.sort((a, b) => a.z - b.z);
  let levels = 0, last = -Infinity;
  for (const e of entries) if (e.z > last + 0.5) { levels++; last = e.z; }
  const layer = levels + 1;
  const limit = Math.min(mover.maxStackLayers ?? Infinity, ...entries.map((e) => e.limit));
  return layer > limit ? { code: 'layers', limit, layer } : null;
}

/**
 * Does a footprint at (x,y) with size {w,d} fit the truck floor and clear all
 * occupied cells at that z-level? Returns true/false. (Skeleton: signature + intent.)
 * @param {Object} truck
 * @param {{x:number,y:number,w:number,d:number,z:number}} box
 * @param {Array} occupied  boxes already placed at overlapping z-range
 */
export function whyNotFitsAll(truck, box, occupied) {
  // keep-out margins (nose/tail/side). Absent margins => 0 (older plans).
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  const out = [];
  if (box.x < m.nose) out.push({ code: 'pastFloor', side: 'nose', margin: m.nose });
  if (box.y < m.side) out.push({ code: 'pastFloor', side: 'side', margin: m.side });
  if (box.x + box.w > truck.l - m.tail) out.push({ code: 'pastFloor', side: 'tail', margin: m.tail });
  if (box.y + box.d > truck.w - m.side && !(box.y < m.side)) out.push({ code: 'pastFloor', side: 'side', margin: m.side }); // usable floor; one "side" is enough
  // The shared predicate, not a second copy of it: this one had drifted to a strict comparison, so
  // the same last-bit edge artifact that broke gravity also made a flush neighbour read as a
  // collision and refused a legal drop. An occupied box may carry a `name` for the explanation.
  out.push(...whyHitsAll(box, occupied));
  return out;
}
/** Every piece `box` would hit, each named once — the collision half of whyNotFitsAll, and all of
 *  it on a pallet, which has no walls. */
export function whyHitsAll(box, occupied) {
  const out = [], seen = new Set();
  for (const o of occupied) if (footprintsOverlap(box, o) && !seen.has(o.name || '')) { seen.add(o.name || ''); out.push({ code: 'hits', name: o.name || '' }); }
  return out;
}
export function whyNotFits(truck, box, occupied) { return whyNotFitsAll(truck, box, occupied)[0] || null; }
export function fits(truck, box, occupied) { return !whyNotFits(truck, box, occupied); }

/** WHY a piece with underside `z` and height `h` doesn't fit under `truck`'s ceiling — or null. A
 *  flatbed has no ceiling; a pallet's is its maximum build height. This check was written inline
 *  three times (two drop branches and the group move); it is written once here. */
export function whyOverRoof(truck, z, h) {
  if (truck.kind === 'flatbed') return null;
  const top = z + h;
  return top <= truck.h + 1e-6 ? null : { code: 'roof', top, ceiling: truck.h, pallet: truck.kind === 'pallet' };
}

/**
 * Rotate an axis-aligned footprint {x,y,w,d} by k quarter-turns CLOCKWISE inside a container
 * of length L (x-axis) × width W (y-axis). Returns the rotated rect PLUS the rotated container
 * dims {L,W} (they swap at odd k). This is a true rotation (determinant +1) — handedness is
 * preserved, so a piece on one side never mirrors to the other. One shared helper feeds both the
 * portrait floor poster and the iso vantage view, so "the box rotates" and "the pieces rotate"
 * can never drift apart. A single CW quarter-turn maps (x,y) → (W-(y+d), x) and swaps w↔d.
 */
export function rotateRectCW(r, k, L, W) {
  let { x, y, w, d } = r, q = ((k % 4) + 4) % 4;
  for (let i = 0; i < q; i++) { const nx = W - (y + d), ny = x; x = nx; y = ny; const t = w; w = d; d = t; const tt = L; L = W; W = tt; }
  return { x, y, w, d, L, W };
}

/** Rotate a bare point (x,y) by k quarter-turns CW inside container L×W — consistent with
 *  rotateRectCW (a point is a zero-size rect). Used to follow the physical nose/tail through a
 *  vantage change. Returns {x,y,L,W}. */
export function rotatePointCW(x, y, k, L, W) {
  let q = ((k % 4) + 4) % 4;
  for (let i = 0; i < q; i++) { const nx = W - y, ny = x; x = nx; y = ny; const t = L; L = W; W = t; }
  return { x, y, L, W };
}

/**
 * Isometric projection (2:1). Read-only pane uses this; edits happen in top-down.
 * Painter order = sort placements ascending by (x + y + z) before drawing.
 */
const COS30 = Math.cos(Math.PI / 6), SIN30 = Math.sin(Math.PI / 6);
export function toIso(x, y, z, scale = 1) {
  return {
    sx: (x - y) * COS30 * scale,
    sy: ((x + y) * SIN30 - z) * scale,
  };
}
export const isoDepth = (p) => p.x + p.y + p.z;

/**
 * The truck as the camera sees it at a quarter-turn vantage: odd turns put the length across the
 * screen, so l and w swap. Lives here rather than in the renderer because more than one thing needs
 * it and because a quarter-turn silently swapping dimensions has now caused three separate bugs
 * (the footprint l/w swap, the portrait poster transpose, and the callout band axis).
 */
export const vantageTruck = (t, k) => ((((k % 4) + 4) % 4) % 2 ? { ...t, l: t.w, w: t.l } : t);

/**
 * Where the iso view's two CALLOUT BANDS go: the strips of empty canvas either side of the trailer.
 *
 * An iso trailer is drawn as a diagonal band, which leaves two large triangles of unused canvas. A
 * label strip laid along the trailer's projected long axis is much longer than the canvas is tall
 * (measured: 17 slots per band at pane size against 14 leaders needed, versus ~15 for a vertical
 * right-margin column that overflowed), and it costs no picture width, so the freight doesn't have
 * to shrink to pay for the labels.
 *
 * THE AXIS IS NOT ALWAYS +X. At odd vantages vantageTruck swaps l and w, so the long side — and with
 * it both dead triangles — moves. Hardcoding +x collapses the bands to three slots each at those
 * vantages, which is how this was first written. test/inv-iso-band-axis.mjs holds the line.
 *
 * Returns the two band edges as WORLD segments in the vantage-rotated frame (the caller projects
 * them), plus the projected axis direction and each band's outward normal, in screen space.
 *
 * @param {{l:number,w:number,h:number,kind?:string}} truck
 * @param {number} vantage quarter-turns
 * @param {number} [height] the envelope height to hang the far band from (defaults to truck.h, 0 for a flatbed)
 */
export function isoBandAxes(truck, vantage = 0, height = null) {
  const t = vantageTruck(truck, vantage);
  const H = height != null ? height : (t.kind === 'flatbed' ? 0 : t.h);
  const alongX = t.l >= t.w;
  // `near` hugs the floor edge closest to the viewer; `far` hugs the roof edge furthest from it.
  return alongX
    ? {
        axis: 'x',
        dir: { x: COS30, y: SIN30 },
        near: { a: { x: 0, y: t.w, z: 0 }, b: { x: t.l, y: t.w, z: 0 }, n: { x: -SIN30, y: COS30 } },
        far: { a: { x: 0, y: 0, z: H }, b: { x: t.l, y: 0, z: H }, n: { x: SIN30, y: -COS30 } },
      }
    : {
        axis: 'y',
        dir: { x: -COS30, y: SIN30 },
        near: { a: { x: t.l, y: 0, z: 0 }, b: { x: t.l, y: t.w, z: 0 }, n: { x: SIN30, y: COS30 } },
        far: { a: { x: 0, y: 0, z: H }, b: { x: 0, y: t.w, z: H }, n: { x: -SIN30, y: -COS30 } },
      };
}
