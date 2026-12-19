// core/equipment.js — catalog of loadable equipment (pure data + factory).
// Interior dimensions in canonical inches (approximate industry standards; edit per
// your fleet). Axle x-positions are measured from the NOSE (x=0). `limits.gross` is a
// realistic CARGO PAYLOAD capacity (not tractor+trailer GCWR) — the number a planner
// watches; per-axle caps come from DOT_BASELINE unless overridden. All values are
// indicative/editable, not survey- or regulation-exact.

import { createTruck } from './model.js';

// supports[]: the two load-bearing points for the 2-group axle approximation.
// Trailers/containers ride on the kingpin (fifth wheel — no trailer axle cap) + the rear
// tandem (capped at axleTandem). A box truck rides on its steer axle (ahead of the box,
// x<0) + rear drive axle.
const trailerSupports = (kingpin, tandemX) => [
  { x: kingpin, label: 'Kingpin (5th wheel)', cap: null },
  { x: tandemX, label: 'Trailer tandem', cap: 'axleTandem' },
];
const boxSupports = (steerX, driveX) => [
  { x: steerX, label: 'Steer', cap: 'axleSingle' },
  { x: driveX, label: 'Drive', cap: 'axleSingle' },
];

export const EQUIPMENT = Object.freeze([
  { id: 'dv53', label: "53' dry van", l: 636, w: 100, h: 110, kind: 'trailer', gross: 45000,
    kingpin: 36, axles: [{ x: 540, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 540) },
  { id: 'dv48', label: "48' dry van", l: 578, w: 98, h: 108, kind: 'trailer', gross: 45000,
    kingpin: 36, axles: [{ x: 492, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 492) },
  { id: 'dv40', label: "40' dry van", l: 474, w: 98, h: 108, kind: 'trailer', gross: 44000,
    kingpin: 36, axles: [{ x: 402, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 402) },
  { id: 'rf53', label: "53' reefer", l: 628, w: 98, h: 102, kind: 'trailer', gross: 44000,
    kingpin: 36, axles: [{ x: 534, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 534) },
  { id: 'fb48', label: "48' flatbed", l: 576, w: 102, h: 108, kind: 'flatbed', gross: 48000,
    kingpin: 36, axles: [{ x: 492, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 492) },
  { id: 'hq40', label: '40HQ container', l: 473, w: 92, h: 106, kind: 'container', gross: 44500,
    kingpin: 36, axles: [{ x: 430, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 430) },
  { id: 'ct40', label: "40' container", l: 474, w: 92, h: 94, kind: 'container', gross: 44500,
    kingpin: 36, axles: [{ x: 430, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 430) },
  { id: 'ct20', label: "20' container", l: 232, w: 92, h: 94, kind: 'container', gross: 47900,
    kingpin: 36, axles: [{ x: 196, span: 49, count: 2, label: 'tandem' }], supports: trailerSupports(36, 196) },
  { id: 'box26', label: "26' box truck", l: 312, w: 100, h: 102, kind: 'box', gross: 10000,
    kingpin: null, axles: [{ x: 276, span: 0, count: 1, label: 'drive' }], supports: boxSupports(-40, 276) },
  { id: 'box16', label: "16' box truck", l: 192, w: 92, h: 90, kind: 'box', gross: 5000,
    kingpin: null, axles: [{ x: 168, span: 0, count: 1, label: 'drive' }], supports: boxSupports(-30, 168) },
  // CARGO VANS. Two deliberate calls here, because a van is not a small box truck:
  //
  // WIDTH is the between-the-arches figure (~53"), NOT the 70.4" maximum interior width a
  // manufacturer quotes. This app models one plain rectangle, and a van's wheel housings eat the
  // corners at floor level — planning to 70" draws freight in space the arches occupy, which is
  // the one error a load plan must not make. 53" is never wrong; it only understates a van
  // carrying small freight stacked ABOVE arch height. A 48x40 pallet still fits either way round.
  //
  // Both entries are HIGH ROOF (79" standing height). The standard-roof Sprinter is ~68" and is
  // rare in cargo work; add it as a third entry rather than splitting the difference on these.
  //
  // The cab sits ~60" ahead of the cargo floor, so the steer axle is at -60 on both (same cab) and
  // the drive axle is wheelbase - 60. That leaves 49" of cargo behind the axle on the 144 and 64"
  // on the 170, which is the long rear overhang a Sprinter actually has. Indicative, like every
  // other row here — the gross is the number that binds, since a van's payload is far under the
  // 20,000 lb DOT single-axle baseline the caps inherit.
  { id: 'spr144', label: 'Sprinter 144" high roof', l: 133, w: 53, h: 79, kind: 'box', gross: 3500,
    kingpin: null, axles: [{ x: 84, span: 0, count: 1, label: 'drive' }], supports: boxSupports(-60, 84) },
  { id: 'spr170', label: 'Sprinter 170" high roof', l: 174, w: 53, h: 79, kind: 'box', gross: 3200,
    kingpin: null, axles: [{ x: 110, span: 0, count: 1, label: 'drive' }], supports: boxSupports(-60, 110) },
]);

/** Lightweight list for pickers: [{id,label}]. */
export const equipmentList = () => EQUIPMENT.map(({ id, label }) => ({ id, label }));

// --- user-customizable gross weight limit overrides, persisted in this browser (Settings ⚙ →
// "Equipment weight limits"). The catalog above stays the shipped defaults; an override only takes
// effect for trucks built AFTER it's set — it does not retroactively change trucks already on the
// plan (each truck's own limits.gross is copied at creation, not a live reference to the catalog). ---
const OVERRIDE_KEY = 'loadnado.equipment.grossOverrides';
function loadOverrides() {
  try { return JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}'); } catch { return {}; }
}
function saveOverrides(o) { try { localStorage.setItem(OVERRIDE_KEY, JSON.stringify(o)); } catch {} }

/** The gross weight limit (canonical lb) a NEW truck of this equipment id will get — the user's
 *  override if one is set, else the catalog default. */
export function effectiveGross(id) {
  const e = EQUIPMENT.find(x => x.id === id);
  const o = loadOverrides();
  return Number.isFinite(o[id]) ? o[id] : (e ? e.gross : 0);
}
/** Set (lb > 0) or clear (null/0/invalid) a user override for one equipment type's gross limit. */
export function setGrossOverride(id, lb) {
  const o = loadOverrides();
  if (Number.isFinite(lb) && lb > 0) o[id] = lb; else delete o[id];
  saveOverrides(o);
}
export const hasGrossOverride = (id) => Number.isFinite(loadOverrides()[id]);

/** Build a fresh Truck from a catalog entry (deep-copies axle geometry + limits). */
export function truckFromEquipment(id, label) {
  const e = EQUIPMENT.find(x => x.id === id);
  if (!e) throw new Error(`unknown equipment: ${id}`);
  return createTruck({
    label: label || e.label,
    l: e.l, w: e.w, h: e.h, kind: e.kind, kingpin: e.kingpin,
    axles: e.axles.map(a => ({ ...a })),
    supports: e.supports.map(s => ({ ...s })),
    limits: { gross: effectiveGross(id) }, // cargo payload cap (user override if set); axle caps default from DOT_BASELINE
  });
}
