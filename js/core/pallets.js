// core/pallets.js — catalog of pallet types (pure data + factory), mirroring core/equipment.
// A pallet is modelled as a MINI-CONTAINER (kind:'pallet'): its interior footprint is the deck
// and cartons stack on it, so it reuses the whole canvas2d / iso / manifest machinery. The
// Palletize tab lists these; a loaded pallet then surfaces in the Trailer tab.
//
// Dimensions are canonical inches. `deck` = the pallet's own slab thickness (drawn under the
// cargo, evoking the physical pallet). `maxStack` = how tall cartons may rise above the deck
// (an editable planning cap → the container's usable interior height). `weight` = the empty
// pallet's own tare weight, carried so a loaded pallet's gross is honest.

import { createTruck } from './model.js';

// Order matters: the first entry is the default in the catalog picker. 48×40 GMA (the most
// common US warehouse pallet) leads.
export const PALLET_TYPES = Object.freeze([
  { id: 'wood4840',    label: 'Wood 48×40 (GMA)', l: 48, w: 40,   deck: 5.5, weight: 37, maxStack: 60, material: 'wood', boards: 7 },
  { id: 'plastic4840', label: 'Plastic 48×40', l: 48,   w: 40,   deck: 5.5, weight: 45, maxStack: 60, material: 'plastic', boards: 7 },
  { id: 'wood4040',    label: 'Wood 40×40', l: 40,   w: 40,   deck: 5.5, weight: 33, maxStack: 60, material: 'wood', boards: 6 },
  { id: 'wood4848',    label: 'Wood 48×48', l: 48,   w: 48,   deck: 5.5, weight: 40, maxStack: 60, material: 'wood', boards: 7 },
  { id: 'euro',        label: 'Euro 47×31', l: 47.2, w: 31.5, deck: 5.7, weight: 55, maxStack: 60, material: 'wood', boards: 5 },
  { id: 'wood4236',    label: 'Wood 42×36', l: 42,   w: 36,   deck: 5.5, weight: 35, maxStack: 60, material: 'wood', boards: 6 },
]);

/** Palette + board count for a pallet container, keyed off its stored palletType. Wood reads as
 *  tan planks; plastic as a molded slate. Used by both the 2D and iso renderers. */
export function palletLook(container) {
  const t = PALLET_TYPES.find(x => x.id === container?.palletType);
  const material = t?.material || 'wood';
  const boards = t?.boards || 7;
  // Both decks stay LIGHT so colored cartons read on top; material is conveyed by hue + seams.
  return material === 'plastic'
    ? { material, boards, deck: '#aeb7c2', board: '#8b95a2', edge: '#727c8a', plank: '#bcc4ce', grain: 'rgba(255,255,255,0.10)' }
    : { material, boards, deck: '#cdaa72', board: '#a37c42', edge: '#8a6531', plank: '#d6b47e', grain: 'rgba(120,80,30,0.16)' };
}

/** Lightweight list for pickers: [{id,label}]. */
export const palletTypeList = () => PALLET_TYPES.map(({ id, label }) => ({ id, label }));

export const isPallet = (container) => container?.kind === 'pallet';

/**
 * Build a fresh pallet mini-container from a catalog entry. The floor (z=0) is the deck TOP,
 * so cartons dropped at z=0 sit on the deck; the deck slab (thickness `deck`) is drawn below.
 * `deck` / `palletType` / `palletWeight` ride along for rendering + weight.
 * `originId` carries a pallet's persistent identity (colour hash key) across a load-into-trailer →
 * unload round trip; omit for a genuinely new pallet (duplicate, fresh build), which gets its own.
 */
export function palletContainerFromType(id, label, originId = null) {
  const t = PALLET_TYPES.find(x => x.id === id);
  if (!t) throw new Error(`unknown pallet: ${id}`);
  const c = createTruck({
    label: label || t.label,
    l: t.l, w: t.w, h: t.maxStack,
    kind: 'pallet',
    limits: { gross: 2500 }, // typical pallet payload cap (editable)
  });
  c.deck = t.deck;
  c.palletType = t.id;
  c.palletWeight = t.weight;
  c.originId = originId || c.id;
  return c;
}

/**
 * PALLETIZED CARGO — a self-contained unit that ships as one piece: a crate, or a pallet the
 * operator entered as a single line. NOT a pallet SLAB, which is the deck this app puts under
 * cargo it palletizes itself.
 *
 * Both carry kind 'pallet' and only the slab carries a `palletType`, which is the entire
 * difference — and mistaking one for the other is not cosmetic. Reading `kind === 'pallet'` as
 * "this is a pallet" labelled 165 crates of real freight as pallets on a reported load, blanked
 * their group and sub-group (and with them their colour swatch, which lives in that cell) and
 * bracketed each one as a pallet set of one. state.js's isPalletSlab is the other half of this
 * pair; use one of the two, never the bare kind.
 */
export function isPalletCargo(item) {
  return !!item && item.kind === 'pallet' && item.palletType == null;
}

/** A pallet's TYPE name — "Wood 48×40 (GMA)" — shared by every pallet of that type, as opposed to
 *  its own numbered description ("Wood 48×40 (GMA) 3"). Used where a pallet needs an identity that
 *  GROUPS with its siblings rather than distinguishing it from them: five pallets of one type are
 *  one thing to name on a picture, not five. Returns '' for anything that is not a pallet. */
export function palletTypeLabel(item) {
  if (!item || item.kind !== 'pallet' || item.palletType == null) return '';
  const t = PALLET_TYPES.find((x) => x.id === item.palletType);
  return t ? t.label : (item.description || '');
}
