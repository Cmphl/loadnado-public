// core/pack/validate-pack.js — is a proposed pack one a person could have built by hand? PURE.
//
// Auto-pack's own feasible() decides where a piece may go while packing. This module judges the
// FINISHED result independently, with the rules hand placement uses (core/placement-check.js
// checkPiece) — so the two can be compared, and a pack that breaks a rule the plan enforces is caught
// rather than applied. It is the validity GATE in packBestOf: an invalid candidate is discarded, never
// ranked. And it is how test/inv-autopack-valid.mjs fuzzes the packer.
//
// It was needed: feasible() checked support, bearsLoad, layers, crush and weight but not the plan's
// Height-aware tip rule, so auto-pack stacked tall narrow pieces that a hand drop refused and that the
// plan's own exception scan then flagged SUP — in 500 of 16,200 fuzzed packs before the fix.
//
// Only the NEW placements are judged (against everything on the deck): cargo already there is the
// operator's, and its state is not the packer's to answer for. A capped base counts all the weight in
// the column above it, as feasible() does — stricter than a hand drop's direct-base check.

import { checkPiece } from '../placement-check.js';
import { footprint, footprintsOverlap } from '../geometry.js';
import { DEFAULT_MIN_SUPPORT, DEFAULT_TIP_G } from '../stacking.js';

/**
 * Every rule a proposed pack breaks — [] when it is valid.
 * @param {object} truck
 * @param {Array<{item, placement}>} rows      the whole deck after the pack: existing + new
 * @param {Set<string>} fresh                  ids of the NEW placements (the ones being judged)
 * @param {{preventCrush?:boolean, stacking?:object, ignoreWeightCap?:boolean}} [opts]  as passed to the packer
 * @returns {Array<{code:string, itemId:string}>}
 */
export function packViolations(truck, rows, fresh, opts = {}) {
  const box = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };
  const above = (b, except) => { // weight in the column above base b, optionally leaving one piece out
    const top = b.placement.z + b.item.h, bb = box(b); let w = 0;
    for (const o of rows) if (o !== b && o !== except && o.placement.z >= top - 1e-6 && footprintsOverlap(bb, box(o))) w += o.item.weight;
    return w;
  };
  // Auto-pack always honours stack limits; support and tip come from the plan (as the packer reads them).
  const stacking = {
    minSupport: opts.stacking?.minSupport ?? DEFAULT_MIN_SUPPORT, tipG: opts.stacking?.tipG ?? DEFAULT_TIP_G,
    noCrush: !!opts.preventCrush, stackLimits: true,
  };
  const out = [];
  for (const r of rows) {
    if (!fresh.has(r.item.id)) continue;
    const others = rows.filter((o) => o !== r);
    const c = checkPiece({ truck, item: r.item, rot: r.placement.rot, x: r.placement.x, y: r.placement.y, z: r.placement.z,
      rows: others, stacking, loadOn: (b) => above(b, r) });
    for (const f of c.refusals) out.push({ code: f.code, itemId: r.item.id });
  }
  // A capped base anywhere under new freight: the whole column above it counts.
  for (const b of rows) {
    if (b.item.maxWeightOnTop == null) continue;
    const top = b.placement.z + b.item.h, bb = box(b);
    const newAbove = rows.some((o) => fresh.has(o.item.id) && o.placement.z >= top - 1e-6 && footprintsOverlap(bb, box(o)));
    if (newAbove && above(b) > b.item.maxWeightOnTop + 1e-6) out.push({ code: 'columnCap', itemId: b.item.id });
  }
  if (!opts.ignoreWeightCap && truck.limits?.gross != null && [...fresh].length) {
    const gross = rows.reduce((s, r) => s + r.item.weight, 0);
    if (gross > truck.limits.gross + 1e-6) out.push({ code: 'gross', itemId: '' });
  }
  return out;
}
