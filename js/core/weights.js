// core/weights.js — gross + per-axle load for one truck. Pure logic (no DOM).
//
// Gross is exact (sum of piece weights). Per-axle is the two-group approximation the
// README calls for: model the deck as a simple beam on its two support points and split
// each piece's weight between them by lever arm. This is NOT the federal bridge formula
// (out of scope) — it's a directional check that surfaces a badly fore/aft-biased load.

import { footprint, footprintsOverlap, OVERLAP_EPS } from './geometry.js';

/** Longitudinal centre (from nose) of a placed piece. */
function pieceCentreX(row) {
  const f = footprint(row.item, row.placement.rot);
  return row.placement.x + f.w / 2;
}

export function grossWeight(rows) {
  return rows.reduce((s, r) => s + r.item.weight, 0);
}

/** Canonical in³ → m³ (CBM). Store/compute in inches; convert only at display. */
export const IN3_TO_M3 = 1 / 61023.744;
/** Total loaded volume in m³ (CBM) for a set of manifest rows — the calc-layer source for the
 *  CBM readouts. Volume is orientation-invariant, so raw item dims are used. */
export function cubeUsedM3(rows) {
  let in3 = 0;
  for (const r of rows) in3 += r.item.l * r.item.w * r.item.h;
  return in3 * IN3_TO_M3;
}
/** A container's interior volume in m³ (CBM). */
export const containerCbm = (truck) => truck.l * truck.w * truck.h * IN3_TO_M3;

/**
 * Deck (floor), volume (cube) and payload (weight) utilization for one truck — the three
 * "how full is it" ratios that routinely DISAGREE (non-stackable freight cubes low but floors
 * out; dense freight weighs out but cubes low). Presentation layers render these; they must not
 * recompute cube/floor/weight inline.
 *  - floorPct: fraction of the interior floor covered by FLOOR-level pieces (stacked
 *    pieces don't cover new deck, so only z===0 footprints count).
 *  - cubePct: total piece volume / interior volume.
 *  - weightPct: gross / payload cap (null when the truck has no gross limit).
 * @returns {{floorPct, cubePct, weightPct, floorUsed, floorArea, cubeUsed, cube, gross, grossLimit}}
 */
export function utilization(truck, rows) {
  const floorArea = truck.l * truck.w;
  const cube = truck.l * truck.w * truck.h;
  let floorUsed = 0, cubeUsed = 0, gross = 0;
  for (const r of rows) {
    if (r.placement.z === 0) { const f = footprint(r.item, r.placement.rot); floorUsed += f.w * f.d; }
    cubeUsed += r.item.l * r.item.w * r.item.h;
    gross += r.item.weight;
  }
  const grossLimit = truck.limits?.gross ?? null;
  return {
    floorPct: floorArea ? floorUsed / floorArea : 0,
    cubePct: cube ? cubeUsed / cube : 0,
    weightPct: grossLimit ? gross / grossLimit : null,
    floorUsed, floorArea, cubeUsed, cube, gross, grossLimit,
  };
}

/**
 * Weight-weighted center of gravity of the load (canonical units).
 *  x = from the nose, y = from the near side; lateral = offset from the centreline
 *  (+ = toward the far side). null when nothing is loaded.
 * @returns {{x, y, z, lateral, weight}|null}
 */
export function centerOfGravity(truck, rows) {
  let W = 0, sx = 0, sy = 0, sz = 0;
  for (const r of rows) {
    const f = footprint(r.item, r.placement.rot), w = r.item.weight;
    W += w;
    sx += w * (r.placement.x + f.w / 2);
    sy += w * (r.placement.y + f.d / 2);
    sz += w * (r.placement.z + r.item.h / 2);
  }
  if (W === 0) return null;
  const y = sy / W;
  return { x: sx / W, y, z: sz / W, lateral: y - truck.w / 2, weight: W };
}

/**
 * For each placed piece, the piece it rests directly ON — the highest one whose top face
 * is flush under this piece and whose footprint overlaps it. null = sits on the floor.
 * Used by the manifest / export to spell out stacking ("X on top of Y").
 * @param {Array<{item, placement}>} rows  manifestForTruck(truckId)
 * @returns {Map<string, import('./model.js').CargoItem|null>}  itemId -> base item (or null)
 */
export function stackingSupports(rows) {
  const out = new Map();
  for (const { item, placement: p } of rows) {
    if (p.z <= 0.001) { out.set(item.id, null); continue; } // on the deck
    const f = footprint(item, p.rot);
    const box = { x: p.x, y: p.y, w: f.w, d: f.d };
    let base = null, bestArea = 0;
    for (const r of rows) {
      if (r.item.id === item.id) continue;
      if (Math.abs((r.placement.z + r.item.h) - p.z) > OVERLAP_EPS) continue; // top face not flush under us
      const rf = footprint(r.item, r.placement.rot);
      const rbox = { x: r.placement.x, y: r.placement.y, w: rf.w, d: rf.d };
      if (!footprintsOverlap(box, rbox)) continue;
      const ox = Math.min(box.x + box.w, rbox.x + rbox.w) - Math.max(box.x, rbox.x);
      const oy = Math.min(box.y + box.d, rbox.y + rbox.d) - Math.max(box.y, rbox.y);
      const area = Math.max(0, ox) * Math.max(0, oy);
      if (area > bestArea) { bestArea = area; base = r.item; } // primary support = biggest contact
    }
    out.set(item.id, base);
  }
  return out;
}

/**
 * Weight distribution along the trailer length (nose→tail), in `bins` equal segments.
 * Each piece's weight is spread across the bins its footprint spans, proportional to overlap.
 * Used by the load-balance bar. `ideal` is the target balance point (mid-support, else centre).
 * @returns {{bins:number[], total:number, avg:number, max:number, binW:number, ideal:number}}
 */
export function lengthProfile(truck, rows, bins = 24) {
  const out = new Array(bins).fill(0);
  const binW = truck.l / bins;
  for (const r of rows) {
    const f = footprint(r.item, r.placement.rot);
    const x0 = r.placement.x, x1 = x0 + f.w, w = r.item.weight;
    const span = Math.max(1e-6, x1 - x0);
    for (let i = 0; i < bins; i++) {
      const b0 = i * binW, b1 = b0 + binW;
      const ov = Math.min(x1, b1) - Math.max(x0, b0);
      if (ov > 0) out[i] += w * (ov / span);
    }
  }
  const total = out.reduce((s, v) => s + v, 0);
  const sup = truck.supports || [];
  const ideal = sup.length === 2 ? (sup[0].x + sup[1].x) / 2 : truck.l / 2;
  return { bins: out, total, avg: total / bins, max: Math.max(0, ...out), binW, ideal };
}

function statusFor(load, limit) {
  if (limit == null) return 'none';
  if (load > limit) return 'over';
  if (load > limit * 0.9) return 'near';
  return 'ok';
}

/**
 * @param {import('./model.js').Truck} truck
 * @param {Array<{item, placement}>} rows  manifestForTruck(truckId)
 * @returns {{gross, grossLimit, grossStatus, supports: Array<{label,x,load,limit,status}>}}
 */
export function axleLoads(truck, rows) {
  const gross = grossWeight(rows);
  const grossLimit = truck.limits?.gross ?? null;
  const out = { gross, grossLimit, grossStatus: statusFor(gross, grossLimit), supports: [] };

  const sup = truck.supports || [];
  if (sup.length === 2) {
    const [A, B] = sup;
    const span = B.x - A.x;              // >0 by construction (front support has smaller x)
    let rA = 0, rB = 0;
    if (span !== 0) {
      for (const row of rows) {
        const x = pieceCentreX(row), w = row.item.weight;
        rB += w * (x - A.x) / span;       // more weight aft -> more on rear support
        rA += w * (B.x - x) / span;
      }
    }
    const cap = (k) => (k ? (truck.limits?.[k] ?? null) : null);
    out.supports = [
      { label: A.label, x: A.x, load: rA, limit: cap(A.cap), status: statusFor(rA, cap(A.cap)) },
      { label: B.label, x: B.x, load: rB, limit: cap(B.cap), status: statusFor(rB, cap(B.cap)) },
    ];
  }
  return out;
}
