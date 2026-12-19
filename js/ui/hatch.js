// ui/hatch.js — 1C group-identity visuals shared by the pills, manifest table, and
// staging/groups panels. Colorblind-safe: color is always paired with a hatch pattern
// (CSS background-image) + a short badge. Pure helpers; no state.
//
// The hatch GEOMETRY lives in render/hatch-spec.js, shared with the canvas and SVG renderers.

import { HATCH_NAMES, cssHatch } from '../render/hatch-spec.js';

// The CSS realisation of the shared table in render/hatch-spec.js. Kept as a name→{img,size} map
// because every caller (paintSwatch here, the report's swatch markup, the crew card's) reads it that
// way; what changed is that the gradients are now GENERATED from the same geometry the canvas and
// SVG renderers use, instead of being a fourth hand-written copy that could drift from them.
export const HATCH = Object.fromEntries(HATCH_NAMES.map((n) => [n, cssHatch(n)]));

/** ~17% alpha tint of a #rrggbb group colour (matches the prototype's `hex + '2b'`). */
export const tint = (hex) => (/^#[0-9a-f]{6}$/i.test(hex) ? hex + '2b' : 'rgba(136,150,166,.17)');

// The visual identity to paint for a PIECE: its cosmetic recolor-subset override when present, else
// its group's. This is the single resolver for piece → swatch, so a subset shows only where pieces are
// drawn individually (expanded list). subsetId is visual-only — never a grouping tier (see docs/BACKLOG.md).
export const pieceSwatch = (item, group) =>
  (item && item.subsetId && item.subsetColor)
    ? { color: item.subsetColor, hatch: item.subsetHatch || group?.hatch }
    : (group || {});

export const hatchOf = (group) => HATCH[group?.hatch] || HATCH.diag;
export const shortOf = (group) => group?.short || (group?.label || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'GRP';

/** Paint a small color+hatch swatch onto a DOM element. */
export function paintSwatch(el, group, px = 14) {
  const h = hatchOf(group), c = group?.color || '#8896a6';
  Object.assign(el.style, {
    width: px + 'px', height: px + 'px', borderRadius: '4px', flex: '0 0 auto',
    background: tint(c), backgroundImage: h.img, backgroundSize: h.size, border: '1.5px solid ' + c,
  });
}
