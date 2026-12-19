// model.js — entity identity. No positioning logic lives here.
//
// All linear dims are stored in the CANONICAL unit (see units.js, DECISION D1).
// Parsers and the manual form convert to canonical BEFORE calling these factories.

let _seq = 0;
export function newId(prefix) {
  _seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${_seq}`;
}

/**
 * @typedef {Object} Provenance
 * Mode-neutral two-tier grouping. Tier 1 is the optional top-level bundle (drives HUE);
 * tier 2 is the primary consignment key (drives HATCH, or hue when tier 1 is absent).
 * Air intake detects MAWB→tier1 / HAWB→tier2 silently — the UI never says "MAWB/HAWB".
 * @property {string} [consolidationRef]  tier 1: top-level bundle (was masterRef / MAWB / MBL)
 * @property {string} [consignmentRef]    tier 2: primary group key (was houseRef / HAWB / HBL)
 * @property {string} [consigneeRef]      e.g. PO number / final consignee
 * @property {string} [source]            how it entered: 'manual' | 'pattern' | 'ai'
 */

/**
 * @typedef {Object} CargoItem
 * Immutable identity. Never holds x/y/z — that's Placement.
 * @property {string} id
 * @property {string} description
 * @property {number} l  canonical length
 * @property {number} w  canonical width
 * @property {number} h  canonical height
 * @property {number} weight  canonical weight (this single piece)
 * @property {string|null} groupId
 * @property {boolean} bearsLoad     can anything sit ON this? (D4 default false)
 * @property {boolean} canBeStacked  may this sit ON another? (D4 default true)
 * @property {number|null} maxWeightOnTop  optional cap; only tightens bearsLoad===true
 * @property {'carton'|'pallet'|'other'} kind  intake class; drives the loose-load guardrail
 *   (a bare carton dropped straight on the deck is flagged/guarded). Absent = 'other'.
 * @property {Provenance} provenance
 */

/**
 * One physical piece. `qty` from intake is expanded into `qty` CargoItems
 * (or kept as one row until placement — see DECISION D5). Each item is ONE piece.
 * @returns {CargoItem}
 */
export function createItem({
  description = '',
  l, w, h, weight,
  groupId = null,
  bearsLoad = true,         // DECISION D4 (default true: normal pallets/crates bear load; uncheck for fragile)
  canBeStacked = true,      // DECISION D4
  maxWeightOnTop = null,
  // Max layers in a self-stack of THIS piece, counted as TOTAL layers INCLUDING the base
  // (so maxStackLayers=2 = base + one on top = 2 high; 1 = nothing on top; null = no layer limit).
  // A distinct constraint from maxWeightOnTop (a weight cap from ANYTHING) and bearsLoad (can
  // anything sit on it at all) — the packer enforces all three independently. Additive/optional.
  maxStackLayers = null,
  kind = 'other',           // 'carton' | 'pallet' | 'other' — drives the loose-load guardrail
  // Physical SHAPE, independent of `kind` (which is a handling class). 'box' (default) or
  // 'cylinder' for drums / barrels / canisters. Collision and packing are unaffected by design: a
  // cylinder's axis-aligned footprint IS its bounding rectangle (diameter × diameter for a drum), so
  // every geometry consumer keeps working untouched — see core/envelope.js's header. This field only
  // changes how the piece is DRAWN, and marks it for future cylinder-aware handling rules (a drum on
  // its side rolls; drums nest in patterns rectangles can't express). Omitted when 'box'.
  shape = 'box',
  keepUpright = false,      // "right side up": a this-way-up carton that must never be tipped (T disabled)
  provenance = {},
  // COSMETIC subset handle (recolor only). subsetId is a finer visual ADDRESS over pieces inside a
  // group: pieces sharing it render clustered/distinct on expand and can be re-selected as a set.
  // subsetColor/subsetHatch are an optional visual override. This is NOT a grouping tier and NOT a
  // handling attribute (DG/liquids/lashing are a separate future system — see docs/BACKLOG.md).
  subsetId = null,
  subsetColor = null,
  subsetHatch = null,
}) {
  return {
    id: newId('item'),
    description: (description || '').trim() || 'General cargo', // default when none given
    l, w, h, weight,
    groupId, bearsLoad, canBeStacked, maxWeightOnTop, maxStackLayers, kind, keepUpright,
    provenance,
    ...(shape && shape !== 'box' ? { shape } : {}),   // additive: absent means 'box'
    ...(subsetId ? { subsetId } : {}),          // cosmetic recolor address (omitted when absent)
    ...(subsetColor ? { subsetColor } : {}),
    ...(subsetHatch ? { subsetHatch } : {}),
  };
}

/**
 * @typedef {Object} Group
 * A tag, NOT a container. Splitting across trucks never touches this object.
 * @property {string} id
 * @property {string} label            the tier-2 (consignment) identity this tag represents
 * @property {string} color            hue, keyed to consolidationRef (tier 1) when present
 * @property {string} [consolidationRef]  tier-1 bundle this group belongs to (was `master`)
 * @property {Object|null} expected   verification target, see verify.js
 * @property {number} [expected.pieces]
 * @property {number} [expected.weight]  canonical
 */
/** Colorblind-safe hatch keys (paired with color, cycled by index — see ui/commit.js).
 *  The actual patterns are CSS (styles.css .hx-*) and a canvas approximation (render). */
export const HATCHES = ['diag', 'cross', 'vert', 'dots', 'horiz', 'diagback', 'grid', 'densedots', 'wide', 'fine'];

/** A short badge code from a label, e.g. "Orion Freight" -> "ORI". */
export function deriveShort(label) {
  return (label || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'GRP';
}

export function createGroup({ label, color, short, ref = '', hatch = 'diag', expected = null, consolidationRef = '', pallet = false }) {
  return { id: newId('grp'), label, color, short: short || deriveShort(label), ref, hatch, expected, consolidationRef, pallet };
}

/**
 * @typedef {Object} AxleGroup  a drawn/loaded axle position along the length.
 * @property {number} x       center distance from the NOSE (x=0), canonical units
 * @property {number} span    spread between paired axles (0 for a single axle)
 * @property {number} count   1 = single, 2 = tandem
 * @property {string} label   'tandem' | 'drive' | 'steer' ...
 */

/**
 * @typedef {Object} Truck
 * Interior envelope in canonical units. Nose = x:0 (front/cab side), tail = x:l
 * (rear/doors). Axle geometry is stored so the iso/2D panes can draw it and the
 * future per-axle weight calc (README NOTE) has real lever arms.
 * @property {string} id
 * @property {string} label
 * @property {number} l @property {number} w @property {number} h
 * @property {string|null} kind        'trailer' | 'container' | 'box'
 * @property {number|null} kingpin     x of kingpin/pivot from nose (trailers), else null
 * @property {AxleGroup[]} axles       axle groups that fall along the floor length
 * @property {Support[]} supports      the two load-bearing points for the axle calc
 * @property {Object} limits  weight limits, editable; seeded from DOT baseline
 * @property {number} limits.gross
 * @property {number} limits.axleSingle
 * @property {number} limits.axleTandem
 */

/**
 * @typedef {Object} Support  a point that carries cargo load (for the 2-group axle calc).
 * @property {number} x       distance from nose (may be negative, e.g. a box-truck steer
 *                            axle ahead of the cargo box)
 * @property {string} label   'Kingpin (5th wheel)' | 'Trailer tandem' | 'Steer' | 'Drive'
 * @property {string|null} cap  key into limits ('axleSingle'|'axleTandem') or null (no DOT cap)
 */
export function createTruck({ label, l, w, h, limits, kind = null, kingpin = null, axles = [], supports = [], margins = null }) {
  return { id: newId('trk'), label, l, w, h, kind, kingpin, axles, supports, margins: normMargins(margins), limits: { ...DOT_BASELINE, ...limits } };
}

/** Keep-out margins (canonical units) where cargo may not go: at the nose, tail,
 *  and both sides. Missing/partial input is filled with 0 (a plan saved before
 *  margins existed loads with no keep-out). */
export function normMargins(m) {
  return { nose: +(m?.nose) || 0, tail: +(m?.tail) || 0, side: +(m?.side) || 0 };
}

// US federal maximums (23 U.S.C. 127). Editable per truck; states vary.
export const DOT_BASELINE = Object.freeze({
  gross: 80000,       // lb
  axleSingle: 20000,  // lb
  axleTandem: 34000,  // lb
});

/**
 * @typedef {Object} Placement
 * The ONLY mutable spatial record. Absence of a placement = item is in staging.
 * @property {string} itemId
 * @property {string} truckId
 * @property {number} x @property {number} y @property {number} z  grid units, floor origin
 * @property {0|90} rot  footprint rotation about vertical axis (D5-adjacent)
 * @property {string|null} unitId  pallet-unit membership = the base pallet's itemId (the base's
 *   own placement carries unitId === its itemId). null = independent piece. Membership is
 *   placement state (like x/y/z), NOT item identity: a carton can be palletized, split out,
 *   and re-palletized. Set only by the deliberate verbs (palletize / group-as-unit); a plain
 *   manual drop never auto-links.
 */
export function createPlacement({ itemId, truckId, x, y, z = 0, rot = 0, unitId = null, tipped = false }) {
  return { itemId, truckId, x, y, z, rot, unitId, tipped };
}
