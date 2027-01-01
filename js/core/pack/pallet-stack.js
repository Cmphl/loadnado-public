// core/pack/pallet-stack.js — flat-top layered stacking of cartons onto a pallet deck. PURE.
// Unlike the extreme-point packer (which corner-fills and can leave an uneven top), this tiles
// the deck into an even grid and fills complete layers, so a pallet comes out with as flat a
// top as possible. It's the right tool for "auto-stack a group of like cartons onto pallets".

import { footprint } from '../geometry.js';
import { checkPiece, deckSupportFrac, PALLET_DECK_MIN } from '../placement-check.js';

/**
 * Normalize the overhang setting to a PER-EDGE fraction of a carton's own size.
 *   0    → every carton must sit fully on the deck
 *   0.25 → a carton may hang a quarter of itself past each edge
 *   0.5  → its centreline sits exactly on the deck edge (the physical limit — past that the
 *          carton's centre of mass is off the deck entirely, so it's clamped here)
 * LEGACY: `true` is the old boolean "Allow overhang" and maps to 0.25, which reproduces the old
 * Math.round() tiling exactly (see tileCount) — saved behaviour is unchanged by the upgrade.
 */
function overhangFraction(overhang) {
  if (overhang === true) return 0.25;
  const n = Number(overhang);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(0.5, n / 100);
}

/** How many of an l×w footprint tile across a span, given a per-edge overhang allowance.
 *  The deck is treated as widened by the allowance at BOTH edges (the block is centred, so any
 *  residual overhang is symmetric), then filled with whole cartons.
 *  At f=0.25 this is exactly Math.round(span/size) — floor(span/size + 0.5) — which is what the
 *  old boolean did, so "Allow overhang" checked with the default 25% behaves as it always has. */
function tileCount(span, size, overhang, pad) {
  if (size <= 0) return 0;
  const f = overhangFraction(overhang);
  return Math.max(0, Math.floor((span + pad + 2 * f * size) / (size + pad)));
}

/**
 * Plan an even, flat-topped tiling of one carton size onto a pallet deck.
 * @param {number|boolean} allowOverhang  per-edge overhang allowance as a PERCENT of the carton's
 *   own size (0-50); `true` means the legacy 25%. See overhangFraction.
 * @returns {{cols,rows,perLayer,layers,rot,cartonH}} the best orientation's grid, or perLayer 0.
 */
export function planLayer(carton, deckL, deckW, maxCargoH, allowOverhang, pad = 0) {
  const opts = [];
  for (const rot of [0, 90]) {
    const f = footprint(carton, rot);
    // Between-carton margin (item 1): n cartons need n·size + (n−1)·pad, i.e. tile pitch = size+pad
    // with one pad credited back (no trailing gap). Cartons stay flush to the block edges.
    const nx = tileCount(deckL, f.w, allowOverhang, pad);
    const ny = tileCount(deckW, f.d, allowOverhang, pad);
    // The outer corner has the least deck contact. Removing one pitch
    // eliminates all overhang on that axis even at the maximum allowance.
    for (const cols of [nx, nx - 1]) for (const rows of [ny, ny - 1]) {
      if (cols < 1 || rows < 1) continue;
      const x = (deckL - cols * f.w - (cols - 1) * pad) / 2;
      const y = (deckW - rows * f.d - (rows - 1) * pad) / 2;
      if (deckSupportFrac(x, y, f, deckL, deckW) < PALLET_DECK_MIN) continue;
      opts.push({ cols, rows, perLayer: cols * rows, rot, cartonH: carton.h });
    }
  }
  opts.push({ cols: 0, rows: 0, perLayer: 0, rot: 0, cartonH: carton.h });
  const best = opts.reduce((a, b) => (b.perLayer > a.perLayer ? b : a));
  best.layers = Math.max(0, Math.floor((maxCargoH + 1e-6) / carton.h));
  best.perLayer = best.cols * best.rows;
  best.pad = pad;
  return best;
}

/**
 * Stack `cartons` (assumed one size — the caller groups by footprint) onto ONE pallet in even
 * layers, centred on the deck. Returns deck-LOCAL placements (x,y from the deck corner, z from
 * the deck top) plus leftover ids that didn't fit under the height cap.
 * @param {object} pallet  container with l,w,deck
 * @param {number} maxTotalH  max pallet height (deck + cargo); cargo gets maxTotalH - deck
 */
export function stackCartonsFlat(cartons, pallet, { maxTotalH = 72, allowOverhang = false, paddingIn = 0, stacking = {} } = {}) {
  if (!cartons?.length) return { placements: [], leftovers: [] };
  const deck = pallet.deck || 0;
  const maxCargoH = Math.max(0, Math.min(pallet.h ?? Infinity, maxTotalH - deck));
  const carton = cartons[0]; // representative size
  const pad = Math.max(0, paddingIn);
  const plan = planLayer(carton, pallet.l, pallet.w, maxCargoH, allowOverhang, pad);
  if (!plan.perLayer || !plan.layers) return { placements: [], leftovers: cartons.map(c => c.id) };

  const f = footprint(carton, plan.rot);
  const stepW = f.w + pad, stepD = f.d + pad;              // tile pitch includes the between-carton gap
  const blockW = plan.cols * f.w + (plan.cols - 1) * pad;  // block extent (no trailing gap)
  const blockD = plan.rows * f.d + (plan.rows - 1) * pad;
  const ox = (pallet.l - blockW) / 2, oy = (pallet.w - blockD) / 2; // centre the block → even overhang
  // Each grid cell is an independent vertical column. Validate actual cartons
  // (equal dimensions need not mean equal ratings) before adding the next level.
  const placements = [], columns = new Map();
  const pending = cartons.slice().sort((a,b) => b.weight - a.weight);
  const leftovers = [];
  let gross = 0;
  const rules = { noCrush: true, ...stacking, stackLimits: true };
  for (const item of pending) {
    if (gross + item.weight > (pallet.limits?.gross ?? Infinity)) { leftovers.push(item.id); continue; }
    let placed = false;
    for (let j = 0; j < Math.min(columns.size + 1, plan.perLayer); j++) {
      // Round-robin gives a flat layer before any higher stack.
      const cell = (placements.length + j) % plan.perLayer;
      const rows = columns.get(cell) || [];
      if (rows.length >= plan.layers) continue;
      const x = ox + (cell % plan.cols) * stepW, y = oy + Math.floor(cell / plan.cols) * stepD;
      const z = rows.length * carton.h;
      if (!checkPiece({ truck: pallet, item, x, y, z, rot: plan.rot, rows, stacking: rules, palletRules: true }).valid) continue;
      if (rows.some(r => r.item.maxWeightOnTop != null && r.above + item.weight > r.item.maxWeightOnTop)) continue;
      const placement = { id: item.id, x, y, z, rot: plan.rot };
      for (const row of rows) row.above += item.weight;
      rows.push({ item, placement, above: 0 });
      columns.set(cell, rows);
      placements.push(placement);
      gross += item.weight;
      placed = true;
      break;
    }
    if (!placed) leftovers.push(item.id);
  }
  return { placements, leftovers, plan };
}

/** Group cartons by footprint signature so each group tiles evenly on its own. */
export function groupBySize(cartons) {
  const m = new Map();
  for (const c of cartons) {
    const k = `${c.l}x${c.w}x${c.h}`;
    (m.get(k) ?? m.set(k, []).get(k)).push(c);
  }
  return [...m.values()];
}

/**
 * Height preview for a group of like cartons on a given pallet type: if the whole group is spread
 * evenly across 1..N side-by-side pallets, how tall does each pallet come out, and does it clear a
 * trailer roof? Splitting across more pallets shortens each one — the opposite of stacking pallets
 * vertically. Height per pallet is quantised to whole layers: deck + ceil(perPallet/perLayer)·cartonH.
 * @returns {{perLayer, cartonH, deck, totalCartons, rows: Array<{n, perPallet, layers, height, fits}>}}
 */
export function heightChart(carton, pallet, { maxTotalH = 72, allowOverhang = false, roofH = 110, upTo = 6, totalCartons = 0, paddingIn = 0 } = {}) {
  const deck = pallet.deck || 0;
  // perLayer is a pure footprint fit; the height cap only bounds layers, which we recompute per split.
  const plan = planLayer(carton, pallet.l, pallet.w, Math.max(0, Math.min(pallet.h ?? Infinity, maxTotalH - deck)), allowOverhang, paddingIn);
  const perLayer = plan.perLayer || 0;
  const rows = [];
  for (let n = 1; n <= upTo; n++) {
    const perPallet = Math.ceil(totalCartons / n);         // tallest pallet carries the ceil share
    const layers = perLayer ? Math.ceil(perPallet / perLayer) : 0;
    const height = deck + layers * carton.h;
    rows.push({ n, perPallet, layers, height, fits: perLayer > 0 && layers <= plan.layers && height <= roofH + 1e-6 });
  }
  return { perLayer, cartonH: carton.h, deck, totalCartons, rows };
}
