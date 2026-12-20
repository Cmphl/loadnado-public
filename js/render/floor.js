// render/floor.js — the ONE true-scale 2D floor renderer, shared by the crew poster, the card
// mini-maps and the loading report's top-down overview. Pure: takes a crew-report model + options,
// returns an SVG string. Two hard rules:
//
//  1. TRUE SCALE. Every footprint is drawn at its real x/y and real proportions — a 48×40 and a
//     48×48 are visibly different rectangles, and lateral neighbours (same depth band, different
//     side) sit side by side. Neither axis is ever collapsed or fattened; a 53' van is an honest
//     thin ribbon, scaled to fill the page's LONG dimension.
//  2. BLACK & WHITE FIRST. Colour is never the sole carrier of meaning. Identity = hatch PATTERN
//     (survives grayscale) + the printed house ref. Occupied = bordered + patterned footprint;
//     free = light dotted floor. Load order = black numerals; stack depth = black ①②③ chips.
//
// The top-down map answers WHERE. It cannot express 4-high stacking (a missing dimension), so it no
// longer carries stack callouts — the wall elevations (render/elevation.js) answer WHAT is stacked.
//
// `overlays` is an ordered list of additive draw passes over the same floor. The crew poster passes
// the 'order' overlay only; future passes (cog / weight / axle) are named but NOT built — each is
// meant to be one extra pass here, garnish that never carries info the base floor lacks.

import { tint } from '../ui/hatch.js';
import { hatchDef } from './hatch-svg.js';
import { rotateRectCW } from '../core/geometry.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Render the trailer floor to an SVG string.
 * @param {object} model  buildCrewReport() model (truck + poster.footprints, each: {id,x,y,w,d,
 *                        seqNum, stackHeight, hatch, houseRef, swatch:{color}}).
 * @param {{highlightIds?:Set<string>, overlays?:string[], orient?:'portrait'|'landscape',
 *          variant?:'poster'|'mini', fontScale?:number}} [opts]
 *   portrait = nose at top (poster, fills page height); landscape = nose at left (card mini-map).
 */
export function renderFloor(model, opts = {}) {
  const { l, w } = model.truck;
  const fps = model.poster?.footprints || [];
  const highlightIds = opts.highlightIds || new Set();
  const overlays = opts.overlays || [];
  const orient = opts.orient || 'portrait';
  const variant = opts.variant || 'poster';
  const showOrder = overlays.includes('order');
  // What the big central glyph says. 'order' = the load-order numeral (what the
  // crew needs); 'group' = the identity code + name (what the planner and the consignee need). Both
  // read the SAME model - only the glyph changes - so the two modes can never disagree about layout.
  const labelMode = opts.labelMode || 'order';
  const pad = 5;
  // Text/symbol scale: the loading report passes a big value (labels legible on paper); crew cards/
  // poster a small bump. Applied to every drawn label so callers tune legibility without new markup.
  const fscale = opts.fontScale || 1;

  // Coordinate map: portrait runs the length DOWN the page (nose at top); landscape runs it across
  // (nose at left). Both preserve TRUE proportions — only which real axis points down the page changes.
  // Portrait is a TRUE 90° CW rotation of the landscape reference, NOT an axis transpose. A transpose
  // (x↔y) is a reflection (determinant −1): it silently mirrors driver↔curb, so the poster would print
  // handed-backwards vs. the edit view. rotateRectCW keeps handedness, so a driver-side piece stays
  // driver-side. (Landscape is the reference frame, k=0.)
  const port = orient === 'portrait';
  const vbW = port ? w : l, vbH = port ? l : w;
  const M = (f) => {
    if (!port) return { x: f.x, y: f.y, w: f.w, h: f.d };
    const r = rotateRectCW({ x: f.x, y: f.y, w: f.w, d: f.d }, 1, l, w);
    return { x: r.x, y: r.y, w: r.w, h: r.d };
  };

  // Optional leader-line stack callouts (report map only; crew poster/cards pass none → unchanged).
  // Portrait only: a column of labelled boxes down the RIGHT margin, ordered by length position so the
  // leaders stay near-horizontal and non-crossing. Each box names a stack (swatch + ref, bottom→top),
  // with a dashed leader to the stack's footprint centre — the "lines with labels" that identify what
  // sits where without cramming tiny text inside a thin footprint.
  const callouts = (port && Array.isArray(opts.callouts)) ? opts.callouts : [];
  const co = callouts.length ? layoutCallouts(callouts, l, w, fscale) : null;

  const used = new Set(fps.map((f) => f.hatch || 'diag')); used.add('free');
  for (const c of callouts) for (const ly of c.layers) used.add(ly.hatch || 'diag');
  const defs = `<defs>${[...used].map(hatchDef).join('')}</defs>`;

  // Length gridlines every 24" (across the width) for a sense of scale.
  const grid = [];
  for (let d = 24; d < l; d += 24) grid.push(port
    ? `<line x1="0" y1="${d}" x2="${w}" y2="${d}" stroke="#e9edf1" stroke-width="0.4"/>`
    : `<line x1="${d}" y1="0" x2="${d}" y2="${w}" stroke="#e9edf1" stroke-width="0.4"/>`);

  const cells = fps.map((f) => {
    const b = M(f);
    const color = f.swatch?.color || '#8896a6';
    const hl = highlightIds.has(f.id);
    const ref = f.houseRef || '';
    // Cap grows with fontScale so refs read bigger where the footprint has room, but the box-fit
    // term still keeps them inside a narrow footprint (bigger but still fits).
    const refFs = Math.min(5 * fscale, (b.w - 2) / Math.max(4, ref.length * 0.62));
    const parts = [];
    // opaque white base (covers the free-floor pattern) → screen hue tint → B&W hatch → border
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#fff"/>`);
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${tint(color)}"/>`);
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="url(#fh-${esc(f.hatch || 'diag')})"/>`);
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="1" fill="none" stroke="#1a2330" stroke-width="${hl ? 2.4 : 0.8}"/>`);
    // printed house ref — B&W identity, top of the footprint
    // Only the TOP piece of a column is labelled. Everything below it is under
    // this rectangle from above, so a numeral there would be printing through solid freight.
    const labelled = f.top !== false;
    if (ref && labelled) parts.push(`<text x="${b.x + b.w / 2}" y="${b.y + refFs + 0.5}" class="cr-fref" style="font-size:${refFs}px">${esc(ref)}</text>`);
    if (showOrder && labelled) {
      const glyph = labelMode === 'group' ? (f.code || '') : String(f.seqNum ?? '');
      const fs = Math.min(Math.max(9, Math.min(b.w, b.h) * 0.5) * fscale, (b.w - 3) / Math.max(1, glyph.length * 0.62), b.h - 3);
      if (glyph && fs > 3) {
        parts.push(`<text x="${b.x + b.w / 2}" y="${b.y + b.h / 2 + fs * 0.36}" class="cr-fnum" style="font-size:${fs.toFixed(2)}px">${esc(glyph)}</text>`);
        // The raised sub-group letter QUALIFIES A CAPITAL, so it only belongs in group mode. In
        // load-order mode the glyph is a sequence number and there is no capital to qualify: the
        // footprints read "12a", which parses as a sub-index of step 12 rather than as sub-group a.
        if (f.sup && labelMode === 'group') parts.push(`<text x="${b.x + b.w / 2 + glyph.length * fs * 0.34}" y="${b.y + b.h / 2 - fs * 0.12}" class="cr-fnum" style="font-size:${(fs * 0.5).toFixed(2)}px">${esc(f.sup)}</text>`);
      }
      // The stack-depth chips are CAPPED. A pallet carrying 60 cartons produced a
      // 61-chip column that ran the length of the trailer, straight over every other footprint.
      const depth = f.stackHeight || 1, inside = f.inside || 0;
      if (depth > 1 || inside) {
        const cfs = 5 * fscale, cgap = 6 * fscale, shown = Math.min(depth, 3);
        for (let k = 0; k < shown; k++) parts.push(`<text x="${b.x + b.w - 1.5}" y="${b.y + b.h - 1.5 - k * cgap}" class="cr-fchip" style="font-size:${cfs}px">${k + 1}</text>`);
        if (depth > shown) parts.push(`<text x="${b.x + b.w - 1.5}" y="${b.y + b.h - 1.5 - shown * cgap}" class="cr-fchip" style="font-size:${cfs}px">+${depth - shown}</text>`);
        if (inside) parts.push(`<text x="${b.x + 1.5}" y="${b.y + b.h - 1.5}" class="cr-fchip cr-fchip-l" style="font-size:${cfs}px">${inside}×</text>`);
      }
    }
    if (hl) parts.push(`<circle cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" r="${Math.min(b.w, b.h) * 0.15}" fill="#1a2330"/>`);
    return parts.join('');
  }).join('');

  // Nose marker (triangle pointing INTO the deck) + big NOSE / TAIL end labels in the margins so the
  // trailer's orientation is unmistakable on paper.
  // The end labels were the last piece of furniture sized WITHOUT reference to the space it has —
  // the same family of mistake inv-ghost-scope guards. `mEnd` below grows the top/bottom margin so
  // the label always fits VERTICALLY; nothing capped it horizontally, because every vehicle in the
  // catalog was at least 92" wide and "TAIL ▼ · doors" has always been narrower than that. A cargo
  // van is 53" — the first vehicle NARROWER THAN ITS OWN LABEL — and it printed as "AIL ▼ · door",
  // clipped at both ends. The label is centred on the deck and may use the pad on either side, so
  // the room it has is `w + 2 * pad`. EM_PER_CH is measured off the rendered label (77 units at
  // font-size 10.35 over 14 characters), not assumed.
  const END_LABEL = 'TAIL ▼ · doors';
  const EM_PER_CH = 0.54;
  const endFs = Math.min(9 * fscale, (w + 2 * pad - 1) / (END_LABEL.length * EM_PER_CH));
  const mEnd = 6 + endFs; // top/bottom margin (portrait) grows with the label so it always fits
  const endStyle = `font-size:${endFs}px`;
  const endLabels = port
    ? `<polygon points="${w / 2 - 6},2 ${w / 2 + 6},2 ${w / 2},11" fill="#1a2330"/>`
      + `<text x="${w / 2}" y="${(-endFs * 0.5).toFixed(1)}" class="cr-end" style="${endStyle}">NOSE ▲</text>`
      + `<text x="${w / 2}" y="${(l + endFs * 1.2).toFixed(1)}" class="cr-end" style="${endStyle}">${END_LABEL}</text>`
    : `<polygon points="2,${w / 2 - 6} 2,${w / 2 + 6} 11,${w / 2}" fill="#1a2330"/>`
      + `<text x="-4" y="${w / 2}" class="cr-end" style="${endStyle}" transform="rotate(-90 -4 ${w / 2})">NOSE ◂</text>`;

  const calloutSvg = co ? drawCallouts(co) : '';
  const mRight = co ? co.bandW : 0;   // right callout band (portrait)
  const mLeft = co ? co.bandW : 0;    // and the left one — see layoutCallouts
  const mTop = port ? mEnd : pad, mBot = port ? mEnd : pad;
  const extraH = co ? co.extraH : 0;  // overflow if more callout boxes than the deck height holds

  return `<svg viewBox="-${pad + mLeft} -${mTop} ${vbW + pad + mLeft + mRight + pad} ${mTop + vbH + mBot + extraH}" class="cr-floor cr-floor-${variant} cr-floor-${orient}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Trailer floor plan">`
    + defs
    + `<rect x="0" y="0" width="${vbW}" height="${vbH}" fill="url(#fh-free)" stroke="#1a2330" stroke-width="0.9"/>`
    + grid.join('') + cells + endLabels + calloutSvg
    + `</svg>`;
}

/** Lay out stack callouts down the RIGHT margin (portrait). Boxes are ordered by their stack's length
 *  position and packed top→bottom, each nudged toward its anchor's vertical position, so the leaders
 *  stay near-horizontal and non-crossing. Returns geometry (incl. right-band width) for drawCallouts. */
function layoutCallouts(callouts, l, w, fscale = 1) {
  const gap = 12;            // gap between the deck edge and a callout column
  const rowH = 5 * fscale, headH = 6 * fscale, vGap = 3;
  const boxW = 70 * fscale;   // +8 for the step column on the right
  // TWO bands, left and right of the deck — the same arrangement the 3D view uses, and for the same
  // reason: one column is bounded by the deck's LENGTH and overflowed past its foot on a busy load,
  // while two hold twice as much and keep every leader on the near side of its own stack.
  //
  // A stack is served by the band it is closest to. Portrait is a true CW rotation (see M), so a
  // width position cy maps to screen x = w − cy — NOT cy, which was the old mirror.
  const items = callouts.map((c) => ({ ...c, ax: w - c.cy, ay: c.cx }));
  const bands = { left: [], right: [] };
  for (const c of items) bands[c.ax < w / 2 ? 'left' : 'right'].push(c);
  let extraH = 0;
  for (const side of ['left', 'right']) {
    const list = bands[side];
    list.sort((a, b) => a.ay - b.ay);              // along the deck's length, so leaders can't cross
    let cursor = 0;
    for (const c of list) {
      c.side = side;
      c.boxH = headH + c.layers.length * rowH + 2; // layers are RUNS now, not one row per piece
      let y = Math.max(c.ay - c.boxH / 2, 0);      // prefer aligning to the stack's length position
      if (y < cursor) y = cursor;
      c.by = y; cursor = y + c.boxH + vGap;
    }
    extraH = Math.max(extraH, cursor - l);         // did this column run past the deck's foot?
  }
  return { items, boxW, rowH, headH, fscale,
    colX: { left: -(gap + boxW), right: w + gap },
    bandW: gap + boxW + 4, extraH: Math.max(0, extraH) };
}

/** Draw both callout columns + their leaders. B&W-safe: hatch swatch + printed ref carry identity,
 *  the leader says WHERE. Box lists the stack top→bottom, contiguous runs collapsed as "n× ref". */
function drawCallouts({ items, boxW, colX, rowH, headH, fscale }) {
  const sw = 3.4 * fscale, headFs = 3.2 * fscale, refFs = 3.6 * fscale;
  return items.map((c) => {
    const left = c.side === 'left';
    const bx = colX[c.side], by = c.by, midY = by + c.boxH / 2;
    const ax = c.ax, ay = c.ay; // portrait screen coords of the stack centre
    // The leader leaves the deck on the stack's own side and meets the box on the box's inner edge.
    const turn = left ? bx + boxW + 5 : bx - 5;
    const meet = left ? bx + boxW : bx;
    const parts = [];
    parts.push(`<path d="M${ax.toFixed(1)},${ay.toFixed(1)} L${turn.toFixed(1)},${ay.toFixed(1)} L${meet.toFixed(1)},${midY.toFixed(1)}" fill="none" stroke="#1a2330" stroke-width="0.5" stroke-dasharray="2 1.5"/>`);
    parts.push(`<circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="1.6" fill="#1a2330"/>`);
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${boxW.toFixed(1)}" height="${c.boxH.toFixed(1)}" rx="1.5" fill="#fff" stroke="#1a2330" stroke-width="0.6"/>`);
    // The header count is PIECES, not rows: the rows are contiguous runs, so a 23-high stack of one
    // description is a single row and must still announce itself as 23.
    parts.push(`<text x="${(bx + 3).toFixed(1)}" y="${(by + headH - 1.2).toFixed(1)}" class="cr-costk" style="font-size:${headFs.toFixed(2)}px">STACK · ${c.count ?? c.layers.length} (▲top→floor)</text>`);
    c.layers.slice().reverse().forEach((ly, i) => { // top of column first
      const ry = by + headH + i * rowH;
      parts.push(`<rect x="${(bx + 3).toFixed(1)}" y="${(ry + 0.8).toFixed(1)}" width="${sw.toFixed(1)}" height="${sw.toFixed(1)}" fill="${tint(ly.color)}" stroke="#1a2330" stroke-width="0.4"/>`);
      parts.push(`<rect x="${(bx + 3).toFixed(1)}" y="${(ry + 0.8).toFixed(1)}" width="${sw.toFixed(1)}" height="${sw.toFixed(1)}" fill="url(#fh-${esc(ly.hatch || 'diag')})"/>`);
      const txt = ly.n > 1 ? `${ly.n}× ${ly.ref}` : ly.ref;
      parts.push(`<text x="${(bx + 4 + sw).toFixed(1)}" y="${(ry + rowH * 0.72).toFixed(1)}" class="cr-coref" style="font-size:${refFs.toFixed(2)}px">${esc(txt)}</text>`);
      // The load-order step, right-aligned. The map draws and labels the TOP of a column, so where a
      // stack is the same size all the way up the base's rectangle is covered — this row is then the
      // only place the step that STARTS this spot is written. A run spans a range: "8–11".
      if (ly.step != null) {
        const step = ly.stepTo != null && ly.stepTo !== ly.step ? `${ly.step}–${ly.stepTo}` : `${ly.step}`;
        parts.push(`<text x="${(bx + boxW - 2.5).toFixed(1)}" y="${(ry + rowH * 0.72).toFixed(1)}" class="cr-costep" style="font-size:${refFs.toFixed(2)}px">${step}</text>`);
      }
    });
    return parts.join('');
  }).join('');
}
