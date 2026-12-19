// units.js — canonical unit + conversion. STORE canonical, DISPLAY either.
// Never store the display unit; that path leads to "is this row metric?" corruption.
//
// Three INDEPENDENT display-unit axes — a user can be on cm dims + lb weight + CBM volume,
// or any other combination. Each axis converts canonical -> display separately:
//   length (dims/margins/snap/etc): canonical inch  -> in|cm|mm|m|ft|yd
//   weight:                          canonical lb    -> lb|kg
//   volume (cube):                   canonical in³   -> cuft|cbm
// Floor/deck AREA is not an independent preference — it's the length unit squared (formatArea).

// DECISION D1: canonical = inch + lb (DOT + US pallet native).
export const CANON = { length: 'in', weight: 'lb' };

export const LENGTH_UNITS = ['in', 'cm', 'mm', 'm', 'ft', 'yd'];
export const WEIGHT_UNITS = ['lb', 'kg'];
export const VOLUME_UNITS = ['cuft', 'cbm'];

const LB_PER_KG = 2.2046226218;
// Inches per unit of length. Canonical is inch; anything not listed passes through as inches.
const IN_PER = { in: 1, cm: 1 / 2.54, mm: 1 / 25.4, m: 1000 / 25.4, ft: 12, yd: 36 };
const LB_PER = { lb: 1, kg: LB_PER_KG };
// Cubic inches per unit of volume. Canonical is in³ (never stored — always derived from l*w*h).
const IN3_PER = { cuin: 1, cuft: 1728, cbm: 61023.7441 };

// -> canonical (inch / lb / in³).  length: 'in'|'cm'|'mm'|'m'|'ft'|'yd'   weight: 'lb'|'kg'   volume: 'cuft'|'cbm'
export const toCanonLength = (v, unit) => v * (IN_PER[unit] ?? 1);
export const toCanonWeight = (v, unit) => v * (LB_PER[unit] ?? 1);
export const toCanonVolume = (v, unit) => v * (IN3_PER[unit] ?? 1);

// canonical -> display
export const fromCanonLength = (v, unit) => v / (IN_PER[unit] ?? 1);
export const fromCanonWeight = (v, unit) => v / (LB_PER[unit] ?? 1);
export const fromCanonVolume = (v, unit) => v / (IN3_PER[unit] ?? 1);

// --- shared display formatting, so every call site rounds/labels the same way instead of
// re-inventing its own rule (that inconsistency — ft³ here, m³ there, raw in³ somewhere else —
// is exactly what made volume unreadable before this existed). ---
const LEN_DP = { in: 0, cm: 0, mm: 0, m: 2, ft: 1, yd: 2 };      // decimal places per length unit
const VOL_LABEL = { cuft: 'ft³', cbm: 'm³' };                     // display symbol (the select still says cuft/cbm)
const AREA_LABEL = { in: 'in²', cm: 'cm²', mm: 'mm²', m: 'm²', ft: 'ft²', yd: 'yd²' };
const numFmt = (v, dp) => (dp > 0 ? v.toFixed(dp) : Math.round(v).toLocaleString('en-US'));

/** Canonical inches -> the rounded display NUMBER only (no unit suffix) — for compact strings
 *  like "L × W × H unit" that show the unit once instead of after every number. */
export const lengthValue = (canonIn, unit) => numFmt(fromCanonLength(canonIn, unit), LEN_DP[unit] ?? 0);
/** Canonical inches -> a rounded, labeled display string in `unit` (e.g. "312 in", "9.14 m"). */
export function formatLength(canonIn, unit) {
  return `${lengthValue(canonIn, unit)} ${unit}`;
}
/** Canonical lb -> a rounded, labeled display string in `unit` (e.g. "10,000 lb", "4,536 kg"). */
export function formatWeight(canonLb, unit) {
  return `${numFmt(fromCanonWeight(canonLb, unit), 0)} ${unit}`;
}
/** Canonical in³ -> a rounded, labeled display string in `unit` (e.g. "3,000 ft³", "84.95 m³"). */
export function formatVolume(canonIn3, unit) {
  return `${numFmt(fromCanonVolume(canonIn3, unit), unit === 'cbm' ? 2 : 0)} ${volumeLabel(unit)}`;
}
/** Canonical in² (an l*w product — floor/deck coverage) -> display in `lengthUnit`², e.g. "ft²". */
export function formatArea(canonIn2, lengthUnit) {
  const per = IN_PER[lengthUnit] ?? 1;
  const dp = LEN_DP[lengthUnit] > 0 ? 1 : 0;
  return `${numFmt(canonIn2 / (per * per), dp)} ${AREA_LABEL[lengthUnit] ?? lengthUnit + '²'}`;
}
// --- measures SPELLED OUT, for sentences: "8 inches", "1 foot", "2.5 kilograms". The placement
// tooltips and the hotkey box read as prose, and "8 in over the 110 in roof" made the operator decode
// it. Abbreviations stay everywhere else (dimension columns, the manifest, labels) where they are
// compact on purpose. Precision is PER UNIT and finer than LEN_DP's, because these numbers are
// clearances: one decimal of a metre is ten centimetres, which is not a rounding — it is a different
// answer. Each unit gets roughly a millimetre-to-a-third-of-an-inch step.
const UNIT_WORDS = {
  in: ['inch', 'inches'], cm: ['centimeter', 'centimeters'], mm: ['millimeter', 'millimeters'],
  m: ['meter', 'meters'], ft: ['foot', 'feet'], yd: ['yard', 'yards'],
  lb: ['pound', 'pounds'], kg: ['kilogram', 'kilograms'],
};
export const SPELL_DP = { in: 1, cm: 1, mm: 0, m: 3, ft: 2, yd: 2, lb: 1, kg: 1 };

/**
 * A display-unit value as words. `round`: 'nearest' (default), 'down' (room left — never promise
 * space that isn't there) or 'up' (an overrun — never "0 inches over"). Singular only at exactly 1.
 */
export function spellMeasure(value, unit, round = 'nearest') {
  const dp = SPELL_DP[unit] ?? 1, k = 10 ** dp;
  const f = round === 'down' ? Math.floor : round === 'up' ? Math.ceil : Math.round;
  const v = f(value * k + (round === 'down' ? 1e-9 : round === 'up' ? -1e-9 : 0)) / k + 0; // + 0: no "-0"
  const w = UNIT_WORDS[unit];
  return `${v.toLocaleString('en-US', { maximumFractionDigits: dp })} ${w ? w[v === 1 ? 0 : 1] : unit}`;
}
/** Canonical inches -> spelled out in `unit` ("63 inches", "1.6 meters"). */
export const spellLength = (canonIn, unit, round) => spellMeasure(fromCanonLength(canonIn, unit), unit, round);
/** Canonical lb -> spelled out in `unit` ("120 pounds", "54.4 kilograms"). */
export const spellWeight = (canonLb, unit, round) => spellMeasure(fromCanonWeight(canonLb, unit), unit, round);

/** The symbol shown next to a volume number (ft³/m³) — the select itself still reads cuft/cbm. */
export const volumeLabel = (unit) => VOL_LABEL[unit] ?? unit;

/**
 * Density in lb/ft^3 (pcf) from canonical inch dims + lb weight.
 * Drives NMFC freight class and doubles as a data-entry sanity check.
 */
export function densityPcf({ l, w, h, weight }) {
  const ft3 = (l * w * h) / 1728; // 12^3 in^3 per ft^3
  return ft3 > 0 ? weight / ft3 : 0;
}

// Plausibility band for freight; outside this, flag the row (likely a typo / wrong unit).
export const DENSITY_SANE = { min: 1, max: 60 }; // pcf
export const densityLooksWrong = (pcf) => pcf < DENSITY_SANE.min || pcf > DENSITY_SANE.max;
