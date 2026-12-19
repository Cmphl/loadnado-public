// core/pallet-identity.js — a loaded pallet's DISPLAY identity (label + colour), DERIVED from its
// unit binding (Placement.unitId → the slab itemId), NOT from a minted group. One derivation, two
// kinds of consumer (screen + reports), so they can never disagree.
//
// Why derived, not stored as a group:
//   • unitId already carries "these travel together" as placement state (the correct home).
//   • A carton keeps its own provenance group (intrinsic identity). The pallet identity is a SECOND
//     view over the same row — rows carry BOTH; each document buckets by whichever fits its job.
//   • Colour is a stable hash of the pallet's originId (L3), NOT the slab's itemId: the slab is
//     re-minted on every load-into-trailer, but originId is assigned once (when the pallet is first
//     built) and carried through every load/unload round-trip — so the SAME physical pallet keeps
//     the SAME colour even after being taken off and put back on. Deleting one pallet never
//     recolours the others, so a re-printed poster matches an older one for unchanged freight.
//
// B&W-safe (L5): callers must render the LABEL text (or a pattern), never rely on colour alone.

import { state } from './state.js';

// Muted, print-distinct unit palette (kept clear of the vivid shipment-group hues).
export const PALLET_UNIT_COLORS = Object.freeze([
  '#8a6d3b', '#40708a', '#6d4a7c', '#7c4a4a', '#3f7c5a', '#7c6a34', '#3b567c', '#7c5230',
]);

// FNV-1a over the itemId → a stable bucket index. Deterministic, order-independent.
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Stable colour for a pallet unit, keyed on its originId (NOT an ordinal, NOT the transient slab
 *  itemId — see L3). */
export function palletUnitColor(originId) {
  return PALLET_UNIT_COLORS[hashStr(String(originId)) % PALLET_UNIT_COLORS.length];
}

/** The slab item a placement belongs to as a pallet unit, or null. A slab's own placement has
 *  unitId === its itemId; a member carton's unitId points at the slab. Only slabs (kind:'pallet')
 *  count — a plain group-as-unit binding is not a pallet. */
export function palletSlabOf(placement) {
  const uid = placement?.unitId;
  if (!uid) return null;
  const slab = state.items.get(uid);
  return slab && slab.kind === 'pallet' ? slab : null;
}

/** Derived display identity for the pallet unit a placement belongs to, or null if it isn't on a
 *  pallet. { slabId, label, color }. Label is the slab's carried unitLabel (a stable "Pallet N" set
 *  at load, or a user-typed name preserved through migration); colour is the originId hash — a
 *  pre-fix (pre-0.7.75.1) slab has no originId, so it falls back to its own itemId. */
export function palletUnitDisplay(placement) {
  const slab = palletSlabOf(placement);
  if (!slab) return null;
  const originId = slab.originId || slab.id;
  return { slabId: slab.id, label: slab.unitLabel || slab.description || 'Pallet', color: palletUnitColor(originId) };
}

/** The EFFECTIVE display identity for one manifest row — the single derivation every surface shares
 *  (L4). A pallet-unit member (carton or slab) presents as its UNIT (derived label + hash colour),
 *  restoring exactly what the minted group used to show (L4b); everything else presents as its own
 *  shipment group. Rows still carry their intrinsic group underneath (L4a) — this only decides how a
 *  loading document paints/buckets them. Returns { key, label, color, hatch, isUnit }.
 *  `key` is the bucket key (slabId for a unit member, else the groupId). */
export function displayIdentity(item, placement, group) {
  const u = palletUnitDisplay(placement);
  if (u) return { key: 'unit:' + u.slabId, label: u.label, color: u.color, hatch: 'diag', isUnit: true };
  return { key: 'grp:' + (group?.id || '_'), label: group?.label || '', color: group?.color || '#8896a6', hatch: group?.hatch || 'diag', isUnit: false };
}

/** Next "Pallet N" ordinal for a fresh unit label — max existing +1 over current slabs. Label is
 *  for reading; it is NOT the colour key, so reusing/among gaps is harmless. */
export function nextPalletUnitLabel() {
  let maxN = 0;
  for (const it of state.items.values()) {
    if (it.kind !== 'pallet') continue;
    const m = /(\d+)\s*$/.exec(it.unitLabel || '');
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  }
  return `Pallet ${maxN + 1}`;
}
