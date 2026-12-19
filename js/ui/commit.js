// ui/commit.js — shared "commit cargo into state" helpers used by the manual entry
// form AND the parser review panel. Keeps group-resolution and N-piece expansion in
// one place so both intake paths behave identically (same tested spine).

import { createItem, createGroup, HATCHES, deriveShort } from '../core/model.js';
import { addItem, addGroup, state } from '../core/state.js';

// Categorical group palette. 24 well-separated hues via the golden angle (137.5°) at a
// constant saturation/lightness, so the whole set reads as one harmonious system while
// staying distinct even at ~20 groups on screen. COLOUR (hue) is keyed to tier 1
// (consolidation); TEXTURE (hatch) to tier 2 (consignment) within it — see resolveGroup.
function hslToHex(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, '0'); };
  return `#${f(0)}${f(8)}${f(4)}`;
}
export const GROUP_COLORS = Array.from({ length: 24 }, (_, i) => hslToHex((i * 137.508) % 360, 0.6, 0.45));

// Colour is shared by every tier-2 group under the same tier-1 ref; a new tier-1 takes the next hue.
function colorForTier1(tier1) {
  for (const g of state.groups.values()) if (g.consolidationRef && g.consolidationRef === tier1) return g.color;
  const distinct = new Set([...state.groups.values()].map((g) => g.consolidationRef).filter(Boolean));
  return GROUP_COLORS[distinct.size % GROUP_COLORS.length];
}
// Texture distinguishes tier-2 groups WITHIN a tier-1 bundle: the Nth one gets the Nth hatch.
function hatchForTier2(tier1) {
  const under = [...state.groups.values()].filter((g) => g.consolidationRef === tier1).length;
  return HATCHES[under % HATCHES.length];
}

/**
 * Find a group by its tier-2 (consignment) label, or create one. Colour is assigned by the
 * tier-1 (consolidation) ref so a whole bundle shares one hue, and hatch by tier 2 so groups
 * under it differ by texture. With no tier-1 ref, both fall back to cycling by group index.
 */
export function resolveGroup(label, tier1 = '') {
  if (!label) return null;
  for (const g of state.groups.values()) if (g.label === label) return g;
  const idx = state.groups.size;
  const g = createGroup({
    label,
    consolidationRef: tier1,
    color: tier1 ? colorForTier1(tier1) : GROUP_COLORS[idx % GROUP_COLORS.length],
    hatch: tier1 ? hatchForTier2(tier1) : HATCHES[idx % HATCHES.length],
    short: deriveShort(label),
  });
  addGroup(g);
  return g;
}

/** Create `qty` identical CargoItems from a canonical base spec (shared groupId/provenance). */
export function commitPieces(qty, base) {
  for (let i = 0; i < Math.max(1, qty); i++) addItem(createItem(base));
}
