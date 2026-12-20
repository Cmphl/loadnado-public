// render/elevation.js — wall-by-wall ELEVATION panel. Pure: takes one wall model (from
// buildCrewReport().walls) + the truck, returns an SVG string. The elevation answers WHAT is stacked
// at a depth — the dimension a top-down map physically cannot show.
//
// View from the DOORS looking forward: width across the page (y), height up the page (z). Floor at
// the bottom, ceiling at the top. Pieces are drawn at true y/z with the SAME hatch+hue swatch the
// canvas/poster/manifest use (never re-derived), each carrying its load-order numeral from
// resolveLoadOrder (baked into the model — matches the poster and cards exactly). A locator strip
// under the face ties the panel back to its position along the trailer, so it never floats free.

import { tint } from '../ui/hatch.js';
import { hatchDefs } from './hatch-svg.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * @param {{n,total,xMin,xMax,pieces:Array<{y,yw,z,h,swatch:{color,hatch},houseRef,seqNum,layer}>}} wall
 * @param {{l:number,w:number,h:number}} truck
 * @returns {string} SVG
 */
export function wallElevation(wall, truck, opts = {}) {
  // Matches the top-down map's toggle — 'order' prints the load-order numeral,
  // 'group' prints the identity code the 3D faces carry.
  const labelMode = opts.labelMode || 'order';
  const w = truck.w, h = truck.h, pad = 5;
  const stripGap = 11, stripH = 9;                 // locator strip below the wall face
  const used = new Set((wall.pieces || []).map((p) => p.swatch?.hatch || 'diag'));
  const defs = hatchDefs([...used]);

  const parts = [];
  // Wall envelope: the trailer cross-section (width × interior height), floor at the bottom.
  parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="#fff" stroke="#1a2330" stroke-width="0.9"/>`);
  for (let z = 12; z < h - 0.1; z += 12) parts.push(`<line x1="0" y1="${(h - z).toFixed(1)}" x2="${w}" y2="${(h - z).toFixed(1)}" stroke="#eef1f4" stroke-width="0.4"/>`);

  // Support ghosts FIRST (behind the solid pieces): cargo already placed that a wall piece rests on
  // but that lives in another wall. Dashed, faint, no label — it reads "goes on top of this".
  for (const g of wall.ghosts || []) {
    const x = g.y, bw = g.yw, by = h - (g.z + g.h), bh = g.h;
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" fill="#f1f4f7"/>`);
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" rx="1" fill="none" stroke="#9aa6b2" stroke-width="0.6" stroke-dasharray="2.2 1.6"/>`);
  }

  for (const p of wall.pieces || []) {
    const color = p.swatch?.color || '#8896a6', hatch = p.swatch?.hatch || 'diag';
    const x = p.y, bw = p.yw, by = h - (p.z + p.h), bh = p.h;   // SVG y grows down → invert z
    const ref = p.houseRef || '';
    const refFs = Math.min(5, (bw - 2) / Math.max(4, ref.length * 0.62));
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" fill="#fff"/>`);
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" fill="${tint(color)}"/>`);
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" fill="url(#fh-${esc(hatch)})"/>`);
    parts.push(`<rect x="${x}" y="${by.toFixed(1)}" width="${bw}" height="${bh}" rx="1" fill="none" stroke="#1a2330" stroke-width="0.8"/>`);
    if (ref && bw > 10 && bh > 9) parts.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${(by + refFs + 0.6).toFixed(1)}" class="cr-fref" style="font-size:${refFs.toFixed(2)}px">${esc(ref)}</text>`);
    // A carton riding a pallet did NOT go on as its own load step, and its face
    // is far too small to hold a numeral - the glyph was floored at 6" on an 8"-wide carton, so every
    // number in the pallet ran over its neighbours. The pallet carries the one numeral that is true.
    if (p.onUnit) continue;
    const glyph = labelMode === 'group' ? String(p.code || '') : String(p.seqNum ?? '');
    // No floor: a numeral wider than the face it names is not a label, it is a smear over the
    // neighbouring cargo. Below ~4" of face there is no room, so nothing is printed.
    const numFs = Math.min(bw * 0.9 / Math.max(1, glyph.length * 0.62), bh * 0.6);
    if (glyph && numFs >= 4) parts.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${(by + bh / 2 + numFs * 0.36).toFixed(1)}" class="cr-fnum" style="font-size:${numFs.toFixed(2)}px">${esc(glyph)}</text>`);
  }

  // Locator strip: the whole trailer length as a bar, THIS wall's band highlighted, nose left/tail right.
  const stripY = h + stripGap, sc = w / (truck.l || 1);
  const bx = (wall.xMin * sc), bw2 = Math.max(1.5, (wall.xMax - wall.xMin) * sc);
  parts.push(`<rect x="0" y="${stripY}" width="${w}" height="${stripH}" rx="1" fill="#fff" stroke="#1a2330" stroke-width="0.6"/>`);
  parts.push(`<rect x="${bx.toFixed(1)}" y="${stripY}" width="${bw2.toFixed(1)}" height="${stripH}" rx="1" fill="#1a2330" fill-opacity="0.82"/>`);
  parts.push(`<text x="1.5" y="${(stripY - 2).toFixed(1)}" class="cr-elabel">NOSE ◂</text>`);
  parts.push(`<text x="${(w - 1.5).toFixed(1)}" y="${(stripY - 2).toFixed(1)}" class="cr-elabel cr-elabel-r">▸ TAIL</text>`);

  const vbH = stripY + stripH;
  return `<svg viewBox="-${pad} -${pad} ${w + 2 * pad} ${vbH + 2 * pad}" class="rep-elev" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Wall ${wall.n} elevation">`
    + defs + parts.join('') + `</svg>`;
}
