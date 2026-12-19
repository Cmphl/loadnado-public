// render/hatch-svg.js — SVG-native hatch tiles, shared by the top-down floor plan and the wall
// elevations. Thin adapter over render/hatch-spec.js: the geometry (family, angles, relative period,
// weight) is the SAME table the canvas plan and the CSS swatches read, so a group's pattern has the
// same family and angles on paper and on screen. Not the same DENSITY: these tiles are in cargo
// inches and the canvas plan's are in pixels (hatch-spec.js HATCH_SPACE says which, and why).
//
// It used to be a hand-written second copy, and it had drifted: `diag` and `diagback` were MIRRORED
// against the other two renderers, which put the printed floor poster's diagonals at odds with the
// swatch beside them in the manifest for the first group in every plan. Fixed by generation.

import { HATCH_SPEC, svgHatchDef } from './hatch-spec.js';

/** Every pattern name this renderer can emit, including the poster-only `free` stipple. */
export const HATCH_SVG = HATCH_SPEC;

/** One <pattern> def for a hatch name (falls back to diag). id is `fh-<name>` — stable across renderers. */
export const hatchDef = svgHatchDef;

/** A <defs> block for a set of hatch names (deduped). */
export const hatchDefs = (names) => `<defs>${[...new Set(names)].map(hatchDef).join('')}</defs>`;
