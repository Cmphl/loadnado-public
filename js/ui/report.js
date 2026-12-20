// ui/report.js — printable LOADING REPORTS. Two dialogs off ONE renderer:
//   openReport(truckId)  — a single trailer: stat band + CONSOLIDATED (grouped) manifest + sub-group
//                          sidebar + axle panel + a true-scale top-down OVERVIEW + wall elevations.
//   openMaster(truckIds) — the master manifest: §1 cross-trailer roll-up + §2 the SAME single-trailer
//                          sheet per selected trailer (so standalone and master can't diverge).
// Read-only: renders core/report models, never mutates. Profile labels + B&W baseline throughout —
// identity is hatch + printed ref (survives grayscale); split status is carried by the numerals.

import { state, containersForWorkspace } from '../core/state.js';
import { tipLabel } from '../core/geometry.js';
import { buildReport, buildMasterManifest } from '../core/report.js';
import { buildCrewReport } from '../core/crew-report.js';
import { renderFloor } from '../render/floor.js';
import { wallElevation } from '../render/elevation.js';
import { isoSnapshot, isoSpan } from '../render/iso.js';
import { presentation, setPresentation, onPresentation, labelsOn, textureOn, inkClass, coloursOnly, MARGIN_MM, MARGIN_MODES, FUNNEL_PLAN_MODES } from './presentation.js';
import { presentationControls, wirePresentationControls } from './presentation-bar.js';
import { planCallouts, BAND_ROOM } from '../render/iso-callouts.js';
import { fitManifest, columnCuts } from '../core/funnel-fit.js';
import { isPallet } from '../core/pallets.js';
import { HATCH, tint } from './hatch.js';
import { icoStackOK, icoNoStack, icoThisWayUp, icoTipped } from './pictograms.js';
import { session } from './session.js';
import { getLabelOrder, primaryLabel } from '../core/labels.js';
import { fromCanonLength, fromCanonWeight, fromCanonVolume, formatVolume, volumeLabel } from '../core/units.js';
import { APP_VERSION } from '../version.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pdfSlug = (s) => String(s ?? 'report').toLowerCase().replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || 'report';
const round = (n) => Math.round(n * 10) / 10;
const nf = (n, dp = 0) => Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });

let host = null; // the dialog root (singleton)

/** Colour+hatch swatch — the B&W-safe identity mark (the hatch survives grayscale, hue enhances). */
function swatchHtml(color, hatch) {
  const h = HATCH[hatch] || HATCH.diag;
  return `<span class="rep-sw" style="background-color:${tint(color)};background-image:${h.img};background-size:${h.size};border-color:${esc(color)}"></span>`;
}

/** Stack-rule pictograms for a consolidated row (language-independent, print-safe). */
function stackRule(m) {
  const ic = [m.bears ? icoStackOK() : icoNoStack()];
  if (m.keepUpright) ic.push(icoThisWayUp());
  if (m.tipped) ic.push(icoTipped());
  const title = [m.bears ? 'bears load' : 'nothing on top', m.stackable ? 'stackable' : 'do not stack',
    m.keepUpright ? 'this way up' : '', tipLabel(m.tipped)].filter(Boolean).join(' · ');
  return `<span class="rep-rs" title="${esc(title)}">${ic.join('')}</span>`;
}

/**
 * The CONSOLIDATED manifest table — the single shared body for the standalone report, master §2 and
 * the funnel sheet.
 *
 * ON TOP OF. The report's manifest used to group by shipment line only, so a loaded pallet reported
 * as one line reading "Wood Pallet 2" and its sixty cartons appeared somewhere else in the table
 * with nothing joining them — the sheet literally could not say what was on the pallet, while the
 * workspace manifest beside it could. The column is fed by `rep.manifestDetailed`, which splits each
 * line by what its pieces rest on; `rep.manifest` is the same pieces grouped the old way and is what
 * the funnel sheet falls back to when the detail will not fit. Both carry the same piece counts and
 * the same gross, which is what `inv-weight-consistency` and `inv-row-count` check.
 *
 * SPLIT ACROSS TRAILERS is a property of the shipment LINE, not of which pallet a carton sits on, so
 * the "/ total" marker reads the coarse count even on a base-split row: a row of 20 whose line has 60
 * of 90 here prints `20` and `60/90`, never `20/90`, which would read as 70 pieces gone missing.
 *
 * `compact` drops the Stack column and narrows the numerics, for a table in a column rather than
 * across the page. `cols` splits the body into that many side-by-side tables — see funnelManifest();
 * `numeric` false drops Wt ea / Line wt / L×W×H, which is what pays for the second column.
 */
function consolidatedTable(rep, { compact = false, rows = null, detailed = false, numeric = true,
                                  cols = 1, cut = 0, total = null } = {}) {
  const lu = session.lengthUnit, wu = session.weightUnit;
  const dim = (c) => nf(round(fromCanonLength(c, lu)));
  const wt = (c) => nf(round(fromCanonWeight(c, wu)));
  const body = rows || rep.manifest;
  const lines = total == null ? body.length : total;
  const t1on = rep.tier1Enabled;
  // On this trailer / in the plan. Keyed to the SHIPMENT LINE (`groupHere`), never to the split row.
  /**
   * The QTY cell: this row's count, and — when the plan holds more of this shipment line than this
   * trailer does — how much of the line is here.
   *
   * The two collapse when this row IS the whole line on this trailer, which is the common case: a
   * line of 60 with 90 in the plan printed "60 60/90", the same number twice. The second pair only
   * earns its place when the line is SPLIT across base rows and this row is one of them, where
   * "17  35/51" says something the 17 does not.
   */
  const count = (m) => {
    const here = m.groupHere == null ? m.nHere : m.groupHere;
    const split = m.total != null && m.total > here;
    if (!split) return `${m.nHere}`;
    const title = `${here} of ${m.total} in the plan are on this trailer`;
    const pair = `<span class="rep-split" title="${title}">${here}/${m.total}</span>`;
    return here === m.nHere ? pair : `${m.nHere} ${pair}`;
  };
  // Identity columns (Group / Sub-group / Description) render in the plan's saved left-to-right order.
  const idSpec = {
    // A PALLET belongs to no group and no sub-group. It used to print a colour swatch and two em
    // dashes, which invited the reader to go looking for a consignment that does not exist; the set
    // bracket names the pallet instead.
    group: { th: esc(rep.tierLabels.t1), col: '<col class="rep-w-t1">', cell: (m) => `<td class="rep-mono">${m.isPallet ? '' : esc(m.tier1) || '—'}</td>` },
    subgroup: { th: esc(rep.tierLabels.t2), col: '<col class="rep-w-t2">', cell: (m) => `<td class="rep-t2">${m.isPallet ? '' : esc(m.tier2) || '—'}</td>` },
    // A pallet's row is ONE line: "Wood 48x40 (GMA) 1 — Pallet". The tag used to be a separate
    // chip, which wrapped the cell onto two lines in a narrow column and made the container row the
    // tallest thing in a table of cargo.
    desc: { th: 'Description', col: '<col>', cell: (m) => m.isPallet
      ? `<td class="rep-ds rep-dspal">${esc(m.desc) || '—'} — Pallet</td>`
      : `<td class="rep-ds">${esc(m.desc) || '—'}</td>` },
  };
  let order = getLabelOrder('report').filter((k) => t1on || k !== 'group');
  // In a narrow column a Sub-group column that repeats the Group on EVERY row is pure width — it
  // carries no information and it is what pushes Qty, Wt and L×W×H off the sheet. Dropped only when
  // it is genuinely redundant, so a load where the two differ keeps both.
  if (compact && order.includes('group') && order.includes('subgroup')
      && body.length && body.every((m) => m.tier1 === m.tier2)) {
    order = order.filter((k) => k !== 'subgroup');
  }
  const stackCol = !compact;
  // Headers abbreviate in the multi-column layout: at half a column "Sub-group" and "Description"
  // overrun their own cells and collide with the neighbour's.
  const tight = cols > 1;
  const th = (long, short) => esc(tight ? short : long);
  // Pallet sets are drawn from the setPos core already assigned, so no renderer re-derives where a
  // set starts and ends and none of them can disagree about it.
  const rowHtml = (m) =>
    `<tr class="${[m.setPos ? 'rep-set' : '', m.setPos ? 'rep-set-' + m.setPos : '', m.isPallet ? 'rep-prow' : ''].filter(Boolean).join(' ')}">`
    + `<td class="rep-swc">${m.isPallet ? '' : swatchHtml(m.color, m.hatch)}</td>${order.map((k) => idSpec[k].cell(m)).join('')}`
    // Inside a set the bracket already says what rides what, so this column stays quiet and speaks
    // only for freight whose support is not otherwise obvious.
    + (detailed ? `<td class="rep-on">${m.setPos && !m.isPallet ? '' : m.base ? '▲ ' + esc(m.base) : '<span class="rep-deck">floor</span>'}</td>` : '')
    + `<td class="rep-n rep-ct">${count(m)}</td>`
    + (numeric ? `<td class="rep-n">${wt(m.weight)}</td><td class="rep-n rep-dims">${dim(m.l)}×${dim(m.w)}×${dim(m.h)}</td>` : '')
    + (stackCol ? `<td class="rep-rsc">${stackRule(m)}</td>` : '') + `</tr>`;
  const nCells = 1 + order.length + (detailed ? 1 : 0) + 1 + (numeric ? 2 : 0) + (stackCol ? 1 : 0);
  const cutRow = cut > 0
    ? `<tr class="rep-cut"><td></td><td colspan="${nCells - 1}">+ ${cut} more line${cut === 1 ? '' : 's'} — full manifest in the standard report</td></tr>`
    : '';
  const colgroup = `<colgroup><col class="rep-w-sw">${order.map((k) => idSpec[k].col).join('')}`
    + (detailed ? '<col class="rep-w-on">' : '')
    + `<col class="rep-w-ct">` + (numeric ? '<col class="rep-w-wt"><col class="rep-w-dm">' : '')
    + (stackCol ? '<col class="rep-w-rs">' : '') + '</colgroup>';
  const head = `<thead><tr><th></th>${order.map((k) => `<th>${k === 'subgroup' ? th(idSpec[k].th, 'Sub') : k === 'desc' ? th('Description', 'Desc') : idSpec[k].th}</th>`).join('')}`
    + (detailed ? `<th>${th('On top of', 'On')}</th>` : '')
    + `<th class="rep-n">Qty</th>` + (numeric ? `<th class="rep-n">Wt</th><th class="rep-n">L×W×H</th>` : '')
    + (stackCol ? '<th>Stack</th>' : '') + `</tr></thead>`;

  // One table per column, rows DEALT in reading order — top of column 1 to its foot, then column 2.
  // A CSS multi-column container cannot fragment a table, and two auto-layout tables in a grid
  // resolve to their own min-content and overlap, so the split is done here and the tables are
  // `table-layout: fixed` (see .rep-tbl-multi in styles.css).
  const all = [...body.map(rowHtml), ...(cutRow ? [cutRow] : [])];
  const per = Math.ceil(all.length / cols) || 1;
  // DEAL AT SET BOUNDARIES. A pallet set is a bracketed block — cargo lines then the pallet that
  // carries them — and a column break through the middle of one severs the bracket, leaving a
  // pallet at the head of the next column with nothing visibly attached to it. Measured on a 53'
  // sheet at the two-column rung: set 3's cargo ended column one and its pallet opened column two.
  // The break is nudged to the nearest boundary instead, which costs at most a row of balance.
  // The break points come from core/funnel-fit.js so the two rules they balance — every column gets
  // rows, and a pallet set is never split across the break — are testable without a browser. Both
  // have been got wrong here once each.
  const cuts = columnCuts(body.map((m) => m.setId || ''), all.length, cols);
  const tables = Array.from({ length: cols }, (_, i) => all.slice(cuts[i], cuts[i + 1]))
    .filter((chunk, i) => i === 0 || chunk.length)
    .map((chunk) => `<table class="rep-tbl${compact ? ' rep-tbl-1p' : ''}${cols > 1 ? ' rep-tbl-multi' : ''}">`
      + colgroup + head + `<tbody>${chunk.join('')}</tbody></table>`).join('');
  // The totals row is its own table so it spans every column and cannot be dealt into one of them.
  // It reports the TRUE line and piece counts even when the body above it is short — a sheet may be
  // incomplete, never wrong.
  const foot = `<table class="rep-tbl rep-tbl-tot"><tfoot><tr>`
    + `<td>${lines} line${lines === 1 ? '' : 's'} · ${rep.pieces} pieces</td>`
    + `<td class="rep-n">${wt(rep.gross)} ${esc(wu)} gross</td></tr></tfoot></table>`;
  return cols > 1 || cut > 0 || rows
    ? `<div class="rep-manb" style="--mancols:${cols}">${tables}${foot}</div>`
    : `<div class="rep-manb" style="--mancols:1">${tables}${foot}</div>`;
}

/** Sub-group sidebar legend (consignments grouped under consolidation), from the consolidated rows. */
function sidebarLegend(rep) {
  const t1on = rep.tier1Enabled;
  const tree = new Map();
  for (const m of rep.manifest) {
    const k = t1on ? (m.tier1 || '—') : '';
    if (!tree.has(k)) tree.set(k, new Map());
    const inner = tree.get(k);
    const g = inner.get(m.tier2) || { color: m.color, hatch: m.hatch, n: 0 };
    g.n += m.nHere; inner.set(m.tier2, g);
  }
  return [...tree.entries()].map(([cons, cs]) => {
    const items = [...cs.entries()].map(([name, g]) => `<div class="rep-lgi">${swatchHtml(g.color, g.hatch)}${esc(name) || '—'}<b>×${g.n}</b></div>`).join('');
    return (t1on && cons ? `<div class="rep-lgc"><div class="rep-lgh">${esc(cons)}</div>${items}</div>` : `<div class="rep-lgc">${items}</div>`);
  }).join('');
}

/** One wall-elevation panel: header (Wall N of M + depth from nose) · the SVG face + locator strip ·
 *  a side list (swatch · ref · ×count · layer · dims) for the pieces in THAT wall. */
function elevPanel(wall, truck, lu, labelMode = 'order') {
  const dim = (c) => nf(round(fromCanonLength(c, lu)));
  const list = wall.list.map((li) =>
    `<div class="rep-elvi">${swatchHtml(li.swatch.color, li.swatch.hatch)}<b class="rep-elvref">${esc(li.houseRef) || '—'}</b>`
    + `<span class="rep-elvx">×${li.count}</span><span class="rep-elvly">L${li.layer}</span>`
    + `<span class="rep-elvdm">${dim(li.dims.l)}×${dim(li.dims.w)}×${dim(li.dims.h)}</span></div>`).join('');
  return `<div class="rep-elvpanel">
    <div class="rep-elvh"><b>Wall ${wall.n} of ${wall.total}</b><span class="rep-elvdepth">${dim(wall.xMin)}–${dim(wall.xMax)} ${lu} from nose</span></div>
    ${wallElevation(wall, truck, { labelMode })}
    <div class="rep-elvlist">${list}</div>
  </div>`;
}

/** View options for the 3D page. Live in this browser (an operator preference about how they like
 *  their paperwork, not part of a shipment), so they survive between reports and never travel in a
 *  saved plan. */
// Report COMPOSITION options — which pages the sheet contains. Distinct from PRESENTATION (colour,
// textures, labels, tier), which lives in ui/presentation.js because the on-screen views read it too:
// one setting, one appearance, no second path. Both share a storage key; only this module writes the
// composition half.
//
// `walls` is the nose→tail wall elevations section — ON by default, because that's what the report
// has always printed. It's a toggle now because the 3D page may well replace it for most readers:
// the elevations answer "what is stacked at this depth" one slice at a time, and a 3D view answers
// it in one picture. Keeping both, and letting the operator drop the one they don't read, beats
// guessing which is right for everyone.
export function isoOpts() { return presentation(); }
let onResize = null;
let unsubPresentation = null;
const setIsoOpts = (patch) => setPresentation(patch);

// Driver side and curb side — the two LONG sides, from opposite corners. Opposite matters: anything
// a piece hides in one view is in plain sight in the other, so the pair together has no blind spot.
// (Adjacent corners would share most of what they can see and hide the same things twice.)
const ISO_SIDES = [
  { vantage: 0, label: 'Driver side' },
  { vantage: 2, label: 'Curb side' },
];

/** The EXCEPTIONS strip that sits between the 3D page's heading and its picture.
 *
 *  Tight on purpose: one line per finding, no table, no piece-by-piece breakdown. Page 1 already
 *  carries the full manifest — repeating it here is what this replaced. The job of this strip is to
 *  answer the questions the picture provokes ("is that box really hanging off the pallet?") in the
 *  fewest words that let a checker go and look. A clean load says so out loud rather than showing a
 *  blank space, because "no exceptions" and "this feature didn't run" must not look the same.
 *
 *  Findings come from core/report.loadExceptions — observations, not errors. Hard limits (gross,
 *  axle) are deliberately absent: they're on page 1 with their own meters. */
function exceptionStrip(rep) {
  const lu = session.lengthUnit;
  const list = rep.exceptions || [];
  // "Nothing flagged" is a POSITIVE ASSERTION and must only ever be true. It is reachable in exactly
  // one way — the section is on and the load has no exceptions — because the caller renders this
  // whole strip only when `exc` is set. A page that asserted a clean load while omitting the section
  // would be the failure the (now removed) print warning was guarding against.
  if (!list.length) {
    return '<div class="rep-exc rep-exc-clean"><b>Nothing flagged</b> — no overhang, loose cartons, '
      + 'under-supported stacks, tipped pieces or over-height freight on this load.</div>';
  }
  const rowsHtml = list.map((e) =>
    `<li class="rep-exc-i" data-kind="${esc(e.kind)}">${esc(e.text)}${e.unit === 'len' ? ` ${esc(lu)}` : ''}</li>`).join('');
  return `<div class="rep-exc"><b class="rep-exc-h">Check ${list.length === 1 ? 'this' : 'these'}</b>
    <ul class="rep-exc-l">${rowsHtml}</ul></div>`;
}

/** The 3D page: the isometric view(s) of the load, filling a sheet.
 *
 *  It carried a copy of the consolidated manifest above the picture, which read as a duplicate of
 *  page 1 rather than as context — the same table twice in one report, with nothing said differently.
 *  Removed; the picture now gets the whole sheet. What (if anything) belongs above it instead is an
 *  open question — see docs/CHANGELOG.md.
 *
 *  Sized by the projected span (render/iso.isoSpan) rather than a guessed aspect, so a long trailer
 *  doesn't print with half the page empty. The page carries .rep-fit like every other page block,
 *  so the shared fit-to-page pass shrinks it if a long manifest would otherwise push it onto a second
 *  sheet. That is a real trade-off on a big load: a 40-row manifest leaves the 3D view small. The
 *  single-view option exists for exactly that case. */
/**
 * The printed width of one 3D view, in millimetres, and the render width that fills it.
 *
 * The render used to be hardcoded (1400 px for two views, 1800 for one), which meant the tier
 * decision — capital, capital+superscript, or a callout card — was made BEFORE the page shape was
 * known. Turning the page then changed how large the letters printed but not how many the renderer
 * chose to draw, so half the point of the control never arrived. The box now drives the render.
 *
 * Letter with 10 mm margins: 195.9 x 259.4 mm portrait, 259.4 x 195.9 landscape. PAD is the
 * .rep-iso horizontal padding; GAP the flex gap between two side-by-side figures; the height caps
 * are the same ones the print stylesheet applies to .rep-isoimg. Density is the reference render,
 * 1400 px across a 185.3 mm box — the scale every face-size threshold was measured at.
 */
const SHEET = { portrait: { w: 195.9, h: 259.4 }, landscape: { w: 259.4, h: 195.9 } };
const PAD_MM = 40 / 96 * 25.4, GAP_MM = 10 / 96 * 25.4;
const PX_PER_MM = 1400 / (SHEET.portrait.w - PAD_MM);
const H_CAP_MM = { // [page][arrangement] -> the height one picture may use
  portrait:  { stacked: 106, side: 200, single: 215 },
  landscape: { stacked: 82, side: 155, single: 155 },
};
// (superseded by the FUNNEL budget below; kept for the sheet-geometry note it carries.)
// A portrait Letter content box is
// 195.9 x 259.4mm; masthead, totals, the top-down ribbon and the footer take roughly 100mm of the
// height between them, and the picture takes the left 58% of the width beside the manifest.
// 104mm lands within a hair of H_CAP_MM.portrait.stacked (106), which is the size the two-view page
// already prints at and the one measured to clear the capital threshold for every piece on the 40HQ.
// The funnel sheet's own picture budget. `picW` is the share of the content width the 3D column
// takes, and it depends on how the top-down plan is drawn beside it: the plain plan needs only a
// thin ribbon of the page, while the leader-label plan needs room for a callout band down each
// margin. Measured on the 53' van at 7mm margins — 0.76 gives the picture 568px, 0.57 gives it 426px,
// which is the 44% of picture area the leader labels cost. `picH` is the height cap; the sheet's
// header was cut from three bands to one, which is where the extra came from.
const FUNNEL = { picW: { plain: 0.76, leaders: 0.57 }, picH: 116 };
export function isoRenderWidth(truck, vantage, { page = 'portrait', iso3d = 'stacked', both = false,
                                                 funnel = false, funnelPlan = 'plain', margin = 'narrow' } = {}) {
  const m = MARGIN_MM[margin] ?? MARGIN_MM.narrow;
  // The paper is fixed; the margin is not. SHEET's stored widths are the 10mm content box, so the
  // difference is added back rather than the table being duplicated per margin.
  const base = funnel ? SHEET.portrait : (SHEET[page] || SHEET.portrait);
  const sheet = { w: base.w + 2 * (10 - m), h: base.h + 2 * (10 - m) };
  const avail = sheet.w - PAD_MM;
  // The funnel sheet is portrait by construction and gives the picture a column, not the width.
  const wBox = funnel ? (avail - GAP_MM) * (FUNNEL.picW[funnelPlan] ?? FUNNEL.picW.plain)
    : (both && iso3d === 'side' ? (avail - GAP_MM) / 2 : avail);
  const hCap = funnel ? FUNNEL.picH
    : H_CAP_MM[page === 'landscape' ? 'landscape' : 'portrait'][both ? (iso3d === 'side' ? 'side' : 'stacked') : 'single'];
  const span = isoSpan(truck, vantage);
  const mm = Math.min(wBox, hCap / (span.y / span.x));   // fit-contain: width, or what the height allows
  // Floor keeps a tiny pane legible; ceiling keeps the data URL sane on a big sheet.
  return Math.max(700, Math.min(2200, Math.round(mm * PX_PER_MM)));
}

function isoSection(rep, opts) {
  const truck = state.trucks.get(rep.truckId);
  if (!truck) return '';
  const sides = opts.both ? ISO_SIDES : [ISO_SIDES[0]];
  // Sized from the box this picture will actually print into, so the page shape and the arrangement
  // reach the renderer rather than only the paper. Both vantages share one width — the callout
  // allocator works across the set, and two views rendered at different scales would give the same
  // piece a different tier in each.
  const px = Math.min(...sides.map((v) => isoRenderWidth(truck, v.vantage,
    { page: opts.page, iso3d: opts.iso3d, both: opts.both })));
  const under = !isPallet(truck);
  // Numbering and legend are allocated ONCE across the whole set of views, not per picture: the
  // sheet is one document, so a piece gets one number, in whichever view shows it best, and the
  // other view draws it plain. That roughly halves the leaders per view, which is what keeps the
  // label bands clear of the freight.
  const labels = labelsOn(opts), tex = textureOn(opts);
  const co = labels
    ? planCallouts(rep.truckId, sides.map((v, i) => ({ ...v, key: String.fromCharCode(65 + i) })), { width: px, under, tier: opts.tier })
    : null;
  const shots = sides.map((v, i) => {
    const span = isoSpan(truck, v.vantage);
    // Wheels/axles on, matching the expanded view's rule: a trailer's running gear is an orientation
    // cue (it sits at the physical tail from every vantage) and tells a reader which end the doors
    // are; a pallet has none to draw.
    return { ...v, key: String.fromCharCode(65 + i),
      src: isoSnapshot(rep.truckId, { vantage: v.vantage, width: px, under, texture: tex, labels, tier: opts.tier, callouts: co?.views[i]?.plan || null,
        // The picture must reserve the SAME outside margin the planner measured in,
        // or the cards land somewhere the freight has since grown into.
        bandRoom: labels ? BAND_ROOM : 0, ghosts: opts.ghosts !== false }),
      ratio: span.y / span.x };
  }).filter((v) => v.src);
  if (!shots.length) return '';
  const cap = (v) => (opts.both ? `${v.key} — ${v.label}` : v.label);
  const figs = shots.map((v) => `<figure class="rep-isofig">
      <img class="rep-isoimg" src="${v.src}" alt="${esc(truck.label)} — ${esc(v.label)} 3D view">
      ${opts.both || co ? `<figcaption class="rep-isocap">${esc(cap(v))}</figcaption>` : ''}
    </figure>`).join('');
  return `<div class="rep-iso rep-fit${opts.page === 'landscape' ? ' rep-iso-land' : ''}${opts.iso3d === 'side' ? ' rep-iso-side' : ''}${opts.both ? ' rep-iso-both' : ''}">
      <div class="rep-planh"><div class="rep-h2" style="margin:0">Loading plan — 3D${opts.both ? ' (both sides)' : ''}</div>
        <div class="rep-note">${opts.both
          ? 'Driver side and curb side, from opposite corners — anything hidden in one view is visible in the other.'
          : 'Viewed from the driver-side nose corner.'} Same load as the manifest on page 1.</div></div>
      <div class="rep-isoviews">${figs}</div>
      ${co ? calloutKey(co) : ''}
    </div>`;
}

/** The KEY under the 3D views: one line, letter to name.
 *
 *  This replaces a 36-row index that existed only to decode badge numbers. A number on a box means
 *  nothing without that index, so every piece cost the reader a lookup; a letter drawn on the face
 *  costs them one lookup for the whole load, learned once. Per-piece detail has not gone anywhere —
 *  the manifest on page 1 is the complete record and always was. What went is the decoder ring.
 *
 *  Sub-group letters are listed only where a group has more than one, matching the faces: a
 *  superscript that is the same on every piece of its group is not drawn, so it must not be keyed. */
function calloutKey(co) {
  if (!co?.key?.length) return '';
  const parts = co.key.map((g) => {
    // A single-sub group draws no superscript, so its capital stands for both tiers — name both.
    const head = `<b>${esc(g.letter)}</b> ${esc(g.name)}${g.only ? ` <em>${esc(g.only)}</em>` : ''}`;
    if (g.flat || g.subs.length < 2) return `<span class="rep-key-g">${head}</span>`;
    const subs = g.subs.map((sub) => `<span class="rep-key-s"><i>${esc(g.letter)}</i><sup>${esc(sub.letter)}</sup> ${esc(sub.name)}</span>`).join('');
    return `<span class="rep-key-g">${head}</span>${subs}`;
  }).join('');
  const hidden = co.stats.neverVisible
    ? `<span class="rep-key-note">${co.stats.neverVisible} piece${co.stats.neverVisible === 1 ? '' : 's'} hidden in every view — dashed outline</span>` : '';
  return `<div class="rep-key">${parts}${hidden}</div>`;
}

/** The plan block: a true-scale top-down OVERVIEW (footprints + load-order numerals + layer chips —
 *  it answers WHERE), then wall-by-wall ELEVATIONS nose→tail (they answer WHAT is stacked there).
 *  One buildCrewReport model feeds both, so numerals match the poster and cards. */
function planSection(rep) {
  // Label the elevations + top-down with the LOAD REPORT's own label order (not the crew "house ref").
  const model = buildCrewReport(rep.truckId, { labelFn: (r) => primaryLabel('report', r.item, r.group), tier: isoOpts().tier });
  if (!model) return '';
  // Portrait: the trailer stands vertically so its long axis fills the page height. 'order' overlay
  // draws the load-order numerals + ①②③ stack-layer chips (the same numbers as poster/cards).
  const map = renderFloor(model, { orient: 'portrait', variant: 'poster', overlays: ['order'], fontScale: 1.6, callouts: rep.mapCallouts, labelMode: isoOpts().mapMode || 'order' });
  const lu = session.lengthUnit;
  const t2 = esc(rep.tierLabels.t2.toLowerCase());
  const panels = model.walls.map((wall) => elevPanel(wall, model.truck, lu, isoOpts().mapMode || 'order')).join('');
  return `<div class="rep-plan rep-fit">
      <div class="rep-planh"><div class="rep-h2" style="margin:0">Loading plan — top-down</div>
        <div class="rep-note">Footprints show ${t2} + hatch · load order in black · ①②③ = stack layers · leader lines label each stack (walls below show what's stacked)</div></div>
      ${map}
    </div>
    ${!isoOpts().walls ? '' : `<div class="rep-elevs">
      <div class="rep-planh"><div class="rep-h2" style="margin:0">Wall elevations — nose → tail</div>
        <div class="rep-note">Each wall = the faces at one depth, viewed from the doors (width across, height up). Numerals match the crew plan.</div></div>
      <div class="rep-elvgrid">${panels}</div>
    </div>`}`;
}

/**
 * Build the funnel sheet's manifest at a given rung. Kept as a closure per sheet so the fit pass can
 * re-render just the manifest without rebuilding the picture — the 3D is a data URL costing tens of
 * milliseconds to make, and the fit pass renders the manifest up to four times.
 */
function funnelManifestBuilder(rep) {
  return (choice) => consolidatedTable(rep, {
    compact: true, rows: choice.rows, detailed: !choice.coarse, numeric: choice.numeric,
    cols: choice.cols, cut: choice.cut, total: choice.total,
  });
}

/** Every funnel sheet on screen, by id, so fitFunnel() can find its data again. */
const funnelSheets = new Map();
let funnelSeq = 0;

/**
 * THE FUNNEL SHEET — the whole load narrowed to one page: totals, the 3D view, the manifest and the
 * top-down plan.
 *
 * It was called "One page" and the name was a promise it cannot keep; see presentation.js. What it
 * guarantees instead is that it never lies — core/funnel-fit.js spends detail in a fixed order when
 * the manifest is too long, and the totals line always reports the true counts.
 *
 * THE LAYOUT. Two columns: the 3D view over the manifest on the left, the top-down plan running the
 * full height on the right. Turning the plan vertical was not only a space decision — the portrait
 * plan is the only orientation render/floor.js draws NOSE and TAIL labels on (the landscape branch
 * draws the nose label at x=-4 in a viewBox starting at -5, and no tail label at all), and it is the
 * only one that can carry leader callouts, which `port &&` gates. Both came free with the turn.
 *
 * WHY THE FURNITURE IS flex-shrink:0 (see styles.css). The sheet is a flex column, and a flex column
 * does not overflow when its content is too tall — it compresses whatever can shrink. The
 * picture-first arrangement did not push the manifest onto a second page; it silently flattened the
 * totals band to nothing and dropped the footer, and the page still looked like a page. The same
 * trap ate the 3D view whole once the manifest grew, which is what the fit pass now prevents: the
 * picture carries a min-height so it cannot be crushed to nothing, and the manifest is capped.
 */
function funnelHtml(rep, lead = '') {
  const truck = state.trucks.get(rep.truckId);
  if (!truck) return '';
  const o = isoOpts();
  const lu = session.lengthUnit, wu = session.weightUnit;
  const dim = (c) => nf(round(fromCanonLength(c, lu)));
  const gross = fromCanonWeight(rep.gross, wu), cap = rep.truck.grossLimit ? fromCanonWeight(rep.truck.grossLimit, wu) : null;
  const grossPct = cap ? Math.round(100 * gross / cap) : 0;
  const sl = rep.shiftLenIn, slat = rep.shiftLatIn;
  const shift = (v, pos, neg) => Math.abs(v) >= 0.5
    ? `${nf(round(fromCanonLength(Math.abs(v), lu)))} ${lu} ${v > 0 ? pos : neg}` : 'centred';
  const lenTxt = shift(sl, 'aft', 'fwd'), latTxt = shift(slat, 'R', 'L');

  // ONE vantage. The sheet is a summary; a reader who needs no blind spot wants the full report, and
  // a second view would halve the width of the column that has least of it to give.
  const side = ISO_SIDES[0];
  const plan = o.funnelPlan === 'leaders' ? 'leaders' : 'plain';
  const px = isoRenderWidth(truck, side.vantage, { funnel: true, funnelPlan: plan, margin: o.margin });
  const labels = labelsOn(o), tex = textureOn(o);
  const under = !isPallet(truck);
  const co = labels ? planCallouts(rep.truckId, [{ ...side, key: 'A' }], { width: px, under, tier: o.tier }) : null;
  const src = isoSnapshot(rep.truckId, { vantage: side.vantage, width: px, under, texture: tex,
    labels, tier: o.tier, callouts: co?.views[0]?.plan || null, bandRoom: labels ? BAND_ROOM : 0, ghosts: o.ghosts !== false });

  const model = buildCrewReport(rep.truckId, { labelFn: (r) => primaryLabel('report', r.item, r.group), tier: o.tier });
  // PORTRAIT, always — see the layout note above. The leader boxes are passed only in that mode;
  // they read at print size but the callout bands are what makes the picture column wide, so the
  // plain plan is the default and the labelled one is an option.
  const floor = model ? renderFloor(model, { orient: 'portrait', variant: 'poster', overlays: ['order'],
    fontScale: plan === 'leaders' ? 2 : 1.15, callouts: plan === 'leaders' ? rep.mapCallouts : null,
    labelMode: o.mapMode || 'order' }) : '';

  // The manifest starts at the richest rung and is re-fitted once the sheet has laid out. Rendering
  // the full detail first means a sheet that is printed before the fit pass runs is over-detailed
  // rather than under — it may spill, but it cannot silently under-report.
  const id = `fn${++funnelSeq}`;
  const build = funnelManifestBuilder(rep);
  funnelSheets.set(id, { rep, build });
  const first = build({ rows: rep.manifestDetailed, coarse: false, numeric: true, cols: 1, cut: 0,
                        total: rep.manifestDetailed.length });

  const stat = (k, v, u) => `<span><i>${esc(k)}</i> <b>${v}</b>${u ? ` <em>${esc(u)}</em>` : ''}</span>`;
  const ink = o.ink;
  return `<div class="rep-sheet${inkClass({ ink }) ? ' ' + inkClass({ ink }) : ''}">
    <div class="rep-page1 rep-fn rep-fn-${plan}">
      ${lead}
      <div class="rep-fnmh">
        <div><h1 class="rep-h1">${esc(rep.truck.label)} — loading report</h1>
          <div class="rep-s">interior ${dim(rep.truck.l)} × ${dim(rep.truck.w)} × ${dim(rep.truck.h)} ${lu} · ${rep.pieces} pieces · ${rep.stacked} stacked</div></div>
        <div class="rep-r"><div class="rep-eb">Funnel summary</div><div class="rep-no">${new Date().toISOString().slice(0, 10)}</div></div>
      </div>
      <div class="rep-fnstat">
        ${stat('Weight used', `${nf(round(gross))} ${esc(wu)}`, cap ? `${grossPct}% of ${nf(round(cap))}` : '')}
        ${stat('Volume used', `${Math.round(rep.cubePct * 100)}% cube`, `${Math.round(rep.floorPct * 100)}% floor`)}
        ${stat('Free length', `${nf(round(fromCanonLength(rep.freeLenIn, lu)))} ${esc(lu)}`, 'at the tail')}
        ${stat('CoG', `${lenTxt} · ${latTxt}`, '')}
      </div>
      ${o.exc ? exceptionStrip(rep) : ''}
      <div class="rep-fnmain">
        <div class="rep-fnleft">
          <div class="rep-fnpic">
            <div class="rep-h2">Loading plan — 3D</div>
            <figure class="rep-isofig"><img class="rep-isoimg" src="${src}" alt="${esc(truck.label)} — ${esc(side.label)} 3D view"></figure>
          </div>
        </div>
        <div class="rep-fnright">
          <div class="rep-h2">Top-down — nose → tail</div>
          ${floor}
        </div>
      </div>
      <div class="rep-fnman" data-fn="${id}">
        <div class="rep-h2">Consolidated manifest<span class="rep-fnnote"></span></div>
        <div class="rep-fnslot">${first}</div>
      </div>
      ${co ? calloutKey(co) : ''}
    </div>
  </div>`;
}

/**
 * One full single-trailer sheet — the SHARED renderer used standalone AND as each master §2 section.
 *
 * `lead` is an optional block that rides INSIDE page 1 (master uses it for the §2 trailer heading).
 * It must go inside a page block rather than beside one: an element outside every `.rep-pg` is not
 * on any sheet, which is exactly how the document footer used to win itself an extra page.
 */
function sheetHtml(rep, lead = '') {
  // The funnel sheet is a PRESET that replaces the document, so it branches here rather than at
  // each call site — that way the master manifest's §2 sections get it too, one sheet per trailer.
  if (isoOpts().funnel) return funnelHtml(rep, lead);
  const lu = session.lengthUnit, wu = session.weightUnit, vu = session.volumeUnit;
  const dim = (c) => nf(round(fromCanonLength(c, lu)));
  const wt = (c) => nf(round(fromCanonWeight(c, wu)));
  const freeVol = (c) => nf(fromCanonVolume(c, vu), vu === 'cbm' ? 2 : 1);
  const gross = fromCanonWeight(rep.gross, wu), cap = rep.truck.grossLimit ? fromCanonWeight(rep.truck.grossLimit, wu) : null;
  const grossPct = cap ? Math.round(100 * gross / cap) : 0;
  const sl = rep.shiftLenIn, slat = rep.shiftLatIn;
  const lenTxt = Math.abs(sl) >= 0.5 ? `${nf(round(fromCanonLength(Math.abs(sl), lu)))} ${lu} ${sl > 0 ? 'aft' : 'fwd'}` : 'centred';
  const latTxt = Math.abs(slat) >= 0.5 ? `${nf(round(fromCanonLength(Math.abs(slat), lu)))} ${lu} ${slat > 0 ? 'R' : 'L'}` : 'centred';
  const axle = rep.axle.map((a) => {
    const lim = a.limit ? `${wt(a.load)} / ${wt(a.limit)}` : `${wt(a.load)}`;
    const st = a.status && a.status !== 'none' ? a.status : '—';
    return `<div class="rep-ax"><span>${esc(a.label)}</span><span class="rep-n">${lim} ${wu}</span><span class="rep-bg ${a.status || 'none'}">${st}</span></div>`;
  }).join('');

  const ink = isoOpts().ink;
  return `<div class="rep-sheet${inkClass({ ink }) ? ' ' + inkClass({ ink }) : ''}">
    <div class="rep-page1 rep-fit">
    ${lead}
    <div class="rep-mh">
      <div><div class="rep-bd"><i></i> LOADNADO</div><h1 class="rep-h1">${esc(rep.truck.label)} — loading report</h1>
        <div class="rep-s"><b>${esc(rep.truck.label)}</b> · interior ${dim(rep.truck.l)} × ${dim(rep.truck.w)} × ${dim(rep.truck.h)} ${lu} · ${rep.pieces} pieces · ${rep.stacked} stacked</div></div>
      <div class="rep-r"><div class="rep-eb">Loading report</div><div class="rep-no">${new Date().toISOString().slice(0, 10)}</div></div>
    </div>
    <div class="rep-tot">
      <div class="rep-tt"><div class="rep-k">Gross weight</div><div class="rep-v">${wt(rep.gross)} <s>${wu}</s></div>${cap ? `<div class="rep-mtr"><i style="width:${grossPct}%"></i></div><div class="rep-u">${grossPct}% of ${nf(round(cap))}</div>` : ''}</div>
      <div class="rep-tt"><div class="rep-k">Volume used</div><div class="rep-v">${Math.round(rep.cubePct * 100)}<s>% cube</s></div><div class="rep-mtr"><i style="width:${Math.round(rep.cubePct * 100)}%"></i></div><div class="rep-u">${Math.round(rep.floorPct * 100)}% floor · ${formatVolume(rep.cubeUsedIn3, vu)}</div></div>
      <div class="rep-tt"><div class="rep-k">Free space</div><div class="rep-v">${freeVol(rep.freeCubeIn3)} <s>${volumeLabel(vu)}</s></div><div class="rep-u">free length ${nf(round(fromCanonLength(rep.freeLenIn, lu)))} ${lu}</div></div>
      <div class="rep-tt"><div class="rep-k">CoG — lateral</div><div class="rep-v">${latTxt}</div><div class="rep-u">off centreline</div></div>
      <div class="rep-tt"><div class="rep-k">CoG — length</div><div class="rep-v">${lenTxt}</div><div class="rep-u">off mid-deck</div></div>
    </div>
    ${isoOpts().exc ? exceptionStrip(rep) : ''}
    <div class="rep-grid">
      <div class="rep-mancol"><div class="rep-h2">Consolidated manifest</div>${consolidatedTable(rep, { compact: true, rows: rep.manifestDetailed, detailed: true })}</div>
      <div class="rep-side"><div class="rep-h2">${rep.tier1Enabled ? esc(rep.tierLabels.t2) + 's' : 'Groups'}</div>${sidebarLegend(rep)}
        <div class="rep-h2" style="margin-top:12px">Axle distribution</div>${axle}
        <div class="rep-u" style="font-size:9px;margin-top:5px">Two-group beam approximation — not the federal bridge formula.</div></div>
    </div>
    </div>
    ${isoOpts().on ? isoSection(rep, isoOpts()) : ''}
    ${planSection(rep)}
  </div>`;
}

/** Master §1 — cross-trailer roll-up. Grid of per-trailer columns for a small selection; a compact
 *  distribution list-cell once the selection is wide (never a wall of unreadable columns). */
function masterRollup(master) {
  const wide = master.trucks.length > 8;
  const consHdr = master.tier1Enabled ? master.tierLabels.t1 : master.tierLabels.t2;
  const bookedCol = master.anyBooked;
  const trHdrs = wide ? `<th>Distribution</th>` : master.trucks.map((t) => `<th class="rep-n rep-trh">${esc(t.label)}</th>`).join('');
  const head = `<tr><th></th><th>${esc(consHdr)}</th><th class="rep-n">Pieces</th>${trHdrs}<th>Status</th>${bookedCol ? '<th class="rep-n">Booked</th>' : ''}</tr>`;
  const body = master.section1.map((g) => {
    let distrib;
    if (wide) {
      const parts = master.trucks.map((t, i) => g.counts[i] ? `${esc(t.label)}: ${g.counts[i]}` : null).filter(Boolean);
      distrib = `<td class="rep-distrib">${parts.join(' · ') || '—'}</td>`;
    } else {
      distrib = g.counts.map((n) => `<td class="rep-n">${n || '<span class="rep-dash">—</span>'}</td>`).join('');
    }
    const status = g.split ? `<span class="rep-split">split ×${g.spread}</span>` : `<span class="rep-whole">whole</span>`;
    let booked = '';
    if (bookedCol) {
      booked = g.booked == null ? '<td class="rep-n rep-dash">—</td>'
        : `<td class="rep-n">of ${g.booked}${g.unaccounted > 0 ? ` <span class="rep-split" title="pieces booked but on no selected trailer">${g.unaccounted} unaccounted</span>` : ''}</td>`;
    }
    return `<tr><td class="rep-swc">${swatchHtml(g.color, g.hatch)}</td><td class="rep-mono">${esc(g.ref)}</td>`
      + `<td class="rep-n"><b>${g.pieces}</b></td>${distrib}<td>${status}</td>${booked}</tr>`;
  }).join('');
  const totalPieces = master.section1.reduce((s, g) => s + g.pieces, 0);
  return `<div class="rep-sheet rep-master-s1">
    <div class="rep-mh"><div><div class="rep-bd"><i></i> LOADNADO</div><h1 class="rep-h1">Master manifest — ${master.trucks.length} trailer${master.trucks.length > 1 ? 's' : ''}</h1>
      <div class="rep-s">Cross-trailer roll-up by ${esc(consHdr.toLowerCase())} · ${master.section1.length} groups · ${totalPieces} pieces</div></div>
      <div class="rep-r"><div class="rep-eb">Master manifest</div><div class="rep-no">${new Date().toISOString().slice(0, 10)}</div></div></div>
    <div class="rep-h2">§1 · Where every shipment went</div>
    <table class="rep-tbl rep-tbl-master"><thead>${head}</thead><tbody>${body}</tbody></table>
    <div class="rep-u" style="margin-top:6px">Split shown by the per-trailer numerals; the ${bookedCol ? '“of N booked” column surfaces pieces on no selected trailer.' : 'flag is reinforcement, not the message.'}</div>
  </div>`;
}

/**
 * The master document: §1 roll-up, then each selected trailer's own sheet.
 *
 * Each trailer's sheet is emitted UNWRAPPED. It used to sit inside a `.rep-master-tr` div that was
 * itself listed as a page block, so the pager wrapped the whole trailer — page 1, the 3D page and
 * the top-down plan together — in one sheet card, then found it three times too tall and zoomed it
 * to fit. Three pages printed shrunk onto one. The trailer is not a page; its blocks are.
 */
function masterHtml(master) {
  const s2 = master.section2.map((rep) =>
    sheetHtml(rep, `<div class="rep-h2 rep-master-h">§2 · ${esc(rep.truck.label)}</div>`)).join('');
  return masterRollup(master) + s2;
}

export function mountReport(root) {
  host = root;
  root.innerHTML = '';

  // ── THE OPTIONS BAR ────────────────────────────────────────────────────────────────────────
  // Groups, each labelled and divided, because different KINDS of thing were sharing one
  // undifferentiated strip: what document am I making, which pages does it have, how does it read,
  // and do it. Scope is not an option — it selects the subject — so it is styled as a subject picker
  // rather than as the leftmost row of switches.
  //
  // Composition is "which pages exist AND what shape they are": Page joined it when the landscape
  // boolean split, which widens the old definition by exactly that much and is stated here so the
  // boundary stays stated rather than assumed.
  //
  // TWO CONTROL TYPES, deliberately unalike. A toggle pill is independent on/off: fully rounded, with
  // a leading state dot. A segmented group is pick-one-of-N: rectangular, internal dividers, label
  // outside. Shape carries the difference, so it survives greyscale — a bar that mixes both types
  // while drawing them identically is worse than the checkboxes it replaced, because the reader can
  // no longer tell alternatives from toggles.
  //
  // Colour and Textures stay THREE-WAY. Reduced ink is a shipped printer mode, and Textures' default
  // is conditional (on where colour has been spent down, off in full colour) — a boolean cannot hold
  // a conditional, and the moment an operator touched it the measured rule would be gone for good.
  const LOCK_SVG = '<svg class="rep-lk" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.4 5.2V3.9a2.6 2.6 0 015.2 0v1.3" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.3" y="5.2" width="7.4" height="5.4" rx="1.1" fill="currentColor"/></svg>';

  /** Independent on/off. `why` disables it and says why; `kind` picks which disabled look. */
  const pill = (cls, key, label, tip, why = '', kind = '') =>
    `<button type="button" class="rep-tg ${cls}${kind === 'lock' ? ' rep-locked' : ''}" data-k="${key}"`
    + ` aria-pressed="${!!isoOpts()[key]}"${why ? ' aria-disabled="true"' : ''}`
    + ` title="${esc(why || tip)}" data-kind="${kind}">`
    + (kind === 'lock' ? LOCK_SVG : '<span class="rep-dot"></span>') + esc(label) + '</button>';

  /** Pick one of N. `lockOf(v)` returns a reason to refuse that value; `inert` disables all of them. */
  const seg = (cls, key, label, opts, tip, lockOf = () => '', inert = '') => {
    let anyLock = '';
    const cells = opts.map(([v, l]) => {
      const lock = lockOf(v), why = lock || inert;
      if (lock) anyLock = lock;
      return `<button type="button" data-k="${key}" data-v="${v}" aria-pressed="${String(isoOpts()[key]) === String(v)}"`
        + `${lock ? ' class="rep-locked"' : ''}${why ? ' aria-disabled="true"' : ''}`
        + ` title="${esc(why || tip)}" data-kind="${lock ? 'lock' : inert ? 'inert' : ''}">${esc(l)}</button>`;
    }).join('');
    // The padlock goes on the group's OUTSIDE label: it is the control that is constrained, and an
    // 11px cell has no room for a glyph that still has to read as a padlock.
    const head = anyLock
      ? `<span class="rep-seg-l rep-locked" title="${esc(anyLock)}">${LOCK_SVG}${esc(label)}</span>`
      : `<span class="rep-seg-l">${esc(label)}</span>`;
    return `<span class="rep-segwrap ${cls}">${head}<span class="rep-seg">${cells}</span></span>`;
  };

  /**
   * THE FIVE GROUPS, and what decides which one a control belongs to.
   *
   * Written here rather than in a brief because this is the THIRD pass over this bar, and each time
   * the boundary has lived only in the brief three controls have ended up in the wrong group — Page
   * sat in Composition because Paper did not exist yet, Plan labels arrived beside the section it
   * happens to govern, and Funnel arrived as a peer of the sections it overrides. A definition that
   * travels with the code gives the next addition somewhere to check.
   *
   *   Scope         — which document, and what kind
   *   Composition   — which sections exist
   *   Paper         — what the sheet is
   *   Presentation  — how it reads
   *   Actions       — do the thing
   *
   * The tests that catch a mis-filing are the definitions themselves. "Page" is not a section, so it
   * is not Composition; it is a property of the sheet, so it is Paper. "Plan labels" adds no page and
   * removes none, it changes how one drawing carries its names, so it is Presentation. "Funnel"
   * changes what the document IS and overrides five controls beside it, so it is Scope — and Scope's
   * definition says "and what kind" precisely so it has a home.
   */
  const optionsBar = () => {
    const o = isoOpts();
    // A child is INAPPLICABLE when its parent is off — it stays visible and goes dashed rather than
    // disappearing, so the bar keeps its shape and the reader learns the option exists. That is a
    // different state from LOCKED (the identity rule refusing) and must not look the same.
    const noIso = o.on ? '' : 'Turn on 3D page to use this.';
    const noLbl = o.labels ? '' : 'Turn on Labels to use this.';
    // THE FUNNEL settles FIVE of the controls beside it rather than combining with them, because the
    // sheet is a fixed composition: it always carries the 3D, always from one vantage, never the wall
    // elevations, and is portrait by construction (its two-column grid was measured against a
    // portrait content box). Those five — 3D page, Both sides, 3D layout, Wall elevations and Page —
    // go INAPPLICABLE: dashed, still visible, each naming what decided it, which is the state this
    // bar already uses for a child of a switched-off parent, and deliberately not the amber padlock,
    // which means a rule is REFUSING you. Nothing here is refusing; the choice has been made for you
    // by the document you picked.
    //
    // PAGE IS THE ONE THAT WAS LYING. effectivePage() has returned portrait unconditionally under the
    // funnel since the sheet shipped, so the control was showing a setting the document did not get:
    // pick Landscape with the funnel on and the @page rule still read `Letter portrait` and the card
    // still measured 816px. Marking it inert is the fix for a control that misreported, not merely
    // the disabling of one that was free.
    //
    // Margins is NOT in that list and must not join it — the funnel sheet honours all three presets,
    // in its content box and in the millimetre width its 3D renders at. Nor are Exceptions, Copyright
    // line or Map labels. Plan labels runs the other way: inapplicable UNTIL the funnel is on, since
    // it governs nothing else. It is the only control in this bar that another control switches ON,
    // which is the clearest evidence that Funnel is a mode rather than a section.
    const one = o.funnel ? 'The funnel sheet settles this.' : '';
    const noIso1 = one || noIso;
    const noFunnel = o.funnel ? '' : 'Turn on Funnel to use this.';

    // SCOPE — which document, and what kind. The trailer tabs and Master choose WHICH trailers; the
    // funnel chooses HOW MUCH of them. The two are orthogonal, not exclusive: master + funnel is a
    // real and useful document (the §1 roll-up followed by one funnel sheet per trailer, four pages
    // instead of twenty-four), so they stay two controls. Collapsing them into one Single/Master/
    // Funnel segment would delete that document.
    //
    // The funnel is set apart from the tabs — bracketed, at heavier weight — because it is a MODE.
    // As a plain pill among the section toggles it read as one more optional section, which is what
    // made that row scan as a flat list of unrelated switches.
    const scopeMode = `<span class="rep-mode">`
      + pill('rep-iso-1p', 'funnel', 'Funnel',
             'The whole load narrowed to one sheet: the totals, the 3D view, the manifest under it and the top-down plan beside them. A summary to hand over — the full report is still a click away. A long manifest is printed shorter rather than spilling, and the sheet says so when it does. Works on the master manifest too, one sheet per trailer.')
      + `</span>`;

    // COMPOSITION — which sections exist. Four top-level controls, every one of them answering "is
    // this section in the document". Page left for Paper and Plan labels for Presentation; neither
    // adds or removes a section, and both were crowding the group that does.
    const composition = `<span class="rep-g-l">Composition</span>`
      + pill('rep-iso-on', 'on', '3D page', 'A page with the 3D view of this load.', one, one && 'inert')
      + `<span class="rep-nest${o.on && !o.funnel ? '' : ' rep-inert'}">`
        + pill('rep-iso-both', 'both', 'Both sides',
               'Driver side and curb side, from opposite corners — nothing is hidden in both.', noIso1, noIso1 && 'inert')
        + seg('rep-iso3d', 'iso3d', '3D layout', [['stacked', 'Stacked'], ['side', 'Side by side']],
              'How the two views sit on the page. Stacked prints each one wider; side by side lets you compare the two corners without turning the sheet.',
              () => '', noIso1)
      + `</span>`
      // Exceptions summarises the LOAD, not the picture, so it is not a child of the 3D page — it
      // prints on page 1 under the totals and is reachable with the 3D page switched off.
      + pill('rep-iso-exc', 'exc', 'Exceptions',
             'A short list of things worth a second look — overhang, loose cartons, under-supported stacks, tipped or over-height pieces. Prints on page 1. The flags themselves are always on the plan; this only governs whether the report prints the summary.')
      + pill('rep-iso-walls', 'walls', 'Wall elevations',
             'The nose-to-tail wall elevations — one panel per depth, showing what is stacked there.', one, one && 'inert');

    // PAPER — what the sheet is. Shape, margin, and what is printed in the footer of every one.
    // Page moved here from Composition: it names no section, it turns the paper.
    const paper = `<span class="rep-g-l">Paper</span>`
      + seg('rep-page', 'page', 'Page', [['portrait', 'Portrait'], ['landscape', 'Landscape']],
            'The shape of the paper, for the whole report.', () => '', one)
      + seg('rep-margin', 'margin', 'Margins', MARGIN_MODES,
            'How close the content runs to the edge of the page, for the whole report. Normal is 10mm, Narrow 7mm, Minimum 5mm. Minimum is inside the unprintable border of many inkjet printers at the foot of the page, where the page number sits — safe for a PDF, worth a test print on paper.')
      + pill('rep-credit', 'credit', 'Copyright line',
             'Prints "© 2026 Victor Szeto · Loadnado" in the footer of every sheet, between the source note and the page number.');

    // PRESENTATION — how it reads. Identity (which group is this), Marks (what the drawings print on
    // each piece), and Plan labels, which moved here from Composition: it adds no page and removes
    // none, it decides whether the top-down plan names a piece inside its own footprint or on a
    // labelled card in the margin.
    const presentation = `<span class="rep-g-l">Presentation</span>`
      + `<span class="rep-sub"><span class="rep-sub-l">Identity</span>`
        // The funnel sheet always carries the 3D; otherwise a group letter reaches paper only via
        // the 3D page or the top-down map in Group mode. With neither, Tier has nothing to act on.
        + presentationControls({ units: false,
            tierReason: (o.funnel || o.on || o.mapMode === 'group') ? ''
              : 'Nothing on this report prints a group letter. Turn on 3D page, or set Map labels to Group.' })
      + `</span>`
      // Both of these answer "what do the drawings print on a piece", so Plan labels joins Marks
      // rather than forming a third sub-group — a lone unlabelled seam beside two named ones reads
      // as a control that got left out of the grouping.
      + `<span class="rep-sub"><span class="rep-sub-l">Marks</span>`
        + seg('rep-mapmode', 'mapMode', 'Map labels', [['order', 'Load order'], ['group', 'Group']],
              'What the 2D loading plan and the wall elevations print on each piece.')
        + `<span class="rep-nest${o.funnel ? '' : ' rep-inert'}">`
          + seg('rep-fnplan', 'funnelPlan', 'Plan labels', FUNNEL_PLAN_MODES,
                'How the top-down plan says what is where. In the footprints prints the group name and load order inside each piece. Leader labels adds a labelled box in the margin for every stack, joined by a line — readable, but it costs the 3D view about half its size and the manifest three columns.',
                () => '', noFunnel)
        + `</span>`
      + `</span>`;

    return { scopeMode, composition, paper, presentation };
  };

  /** Write the document's @page rule — shape AND margin. An @page rule is document-level, so no
   *  selector reaches it and the only way to change either is to write the rule. Removed again on
   *  close, so nothing lingers to affect a later print. */
  // The funnel sheet was measured for a portrait content box and its two-column grid assumes that
  // width. Turning the paper under it would not merely look different — it would invalidate the fit.
  const PAGE_STYLE_ID = 'rep-page-orientation';
  // The EFFECTIVE page shape. The funnel forces portrait — the sheet was measured for a portrait
  // content box and its grid assumes that width — and this is the single place that decides, so the
  // printed @page rule and the preview's card cannot disagree about it.
  const effectivePage = () => (isoOpts().funnel ? 'portrait' : isoOpts().page);
  const effectiveMargin = () => MARGIN_MM[isoOpts().margin] ?? MARGIN_MM.narrow;

  // The margin has to reach THREE places or they disagree: the printed @page box, the preview card's
  // padding, and isoRenderWidth — which sizes the 3D picture in millimetres off the printed box and
  // therefore decides how many pieces can carry a letter on the face rather than a callout card.
  // Miss the third and the picture keeps rendering for the old page.
  const pageStyle = (landscape, mm) => {
    document.getElementById(PAGE_STYLE_ID)?.remove();
    const el = document.createElement('style');
    el.id = PAGE_STYLE_ID;
    el.textContent = `@media print { @page { size: Letter ${landscape ? 'landscape' : 'portrait'}; margin: ${mm}mm; } }`;
    document.head.appendChild(el);
  };

  /**
   * THE BAR — three rows, and each row holds whole groups.
   *
   * Rows used not to map to groups at all, which is what made the labels feel arbitrary: Paper was
   * wedged into the Composition row and Actions was appended to Presentation, so the reader's eye
   * had no reason to trust any boundary it could see.
   *
   *   Row 1   Scope · [Funnel] ————————————————————————— Actions, right
   *   Row 2   Composition · Paper
   *   Row 3   Presentation
   *
   * WRAPPING BREAKS BETWEEN GROUPS, and a group that cannot fit wraps AT ITS OWN SUB-GROUP
   * BOUNDARIES with its rule and label spanning both lines — it is never split across two rows with
   * the label on one of them. That distinction is not academic: measured natural widths are Scope
   * 424px, Composition 763, Paper 583, Presentation 1609. Presentation does not fit ONE line at any
   * realistic window — it needs about 1690px and a 1600px window leaves 1536 — because Identity alone
   * is 865px and it now carries Marks and Plan labels as well. Composition and Paper share row 2 down
   * to ~1374px and take a line each below that. Actions never leaves row 1.
   *
   * COLOUR CARRIES GROUP, NEVER STATE. Each group gets a rule and a label in its own hue; no control
   * is ever tinted by the group it sits in, so blue remains the only thing in this bar that means
   * "on". The five hues measure 7.4:1 to 9.1:1 against the bar's #16222e (AAA), and blue and amber
   * are deliberately absent from the set — they already mean active and locked, and a group hue
   * borrowing either would put two meanings in one visual variable. Colour is never the ONLY cue:
   * the text labels stay, because desaturated the rules are identical greys and only the label still
   * says which group this is.
   */
  const shell = (title, tabs, body) => {
    const g = optionsBar();
    // `rep-paper` carries the PRINT GEOMETRY, not just the preview chrome (see styles.css). It is set
    // here rather than by fitToPages so a print that beats the first layout pass still gets it.
    const paper = `rep-paper${isoOpts().page === 'landscape' ? ' rep-paper-land' : ''}`;
    return `<div class="rep-backdrop ${paper}"><div class="rep-bar rep-noprint">
      <div class="rep-row">
        <div class="rep-g rep-g-scope"><span class="rep-g-l">${title}</span>${tabs}${g.scopeMode}</div>
        <div class="rep-rowsp"></div>
        <div class="rep-g rep-g-act">
          <button type="button" class="rep-savepdf">Save PDF</button>
          <button type="button" class="rep-print">Print</button>
          <button type="button" class="rep-close">Close</button>
        </div>
      </div>
      <div class="rep-row">
        <div class="rep-g rep-g-comp">${g.composition}</div>
        <div class="rep-g rep-g-paper">${g.paper}</div>
      </div>
      <div class="rep-row">
        <div class="rep-g rep-g-pres">${g.presentation}</div>
      </div>
    </div><div class="rep-scroll">${body}</div></div>`;
  };

  const wire = () => {
    document.body.classList.add('report-open');
    pageStyle(effectivePage() === 'landscape', effectiveMargin()); // Page + Margins govern the whole document
    const close = () => {
      root.innerHTML = ''; document.body.classList.remove('report-open');
      document.getElementById(PAGE_STYLE_ID)?.remove(); // never leave an @page behind for whatever prints next
      window.removeEventListener('keydown', onKey);
      if (onResize) { window.removeEventListener('resize', onResize); onResize = null; }
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    root.querySelector('.rep-close').addEventListener('click', close);
    root.querySelector('.rep-backdrop').addEventListener('mousedown', (e) => { if (e.target.classList.contains('rep-backdrop')) close(); });
    root.querySelector('.rep-print').addEventListener('click', () => { if (!inkGuard('print')) return; fitToPages(); window.print(); });
    root.querySelector('.rep-savepdf')?.addEventListener('click', () => { if (!inkGuard('save this PDF')) return; savePdf(); });
    // Changing a 3D option re-opens the same view, so the sheet always matches the switches. reopen()
    // is set by whichever opener built this shell (single trailer or master), so one wiring serves both.
    // One handler for both control types: a pill toggles its key, a segment cell sets it. Anything
    // carrying aria-disabled is refused here as well as visually, so a stray click cannot reach a
    // locked identity channel or an inapplicable child.
    root.querySelector('.rep-bar').addEventListener('click', (e) => {
      const b = e.target.closest('.rep-tg, .rep-seg button');
      if (!b || b.getAttribute('aria-disabled') === 'true') return;
      const k = b.dataset.k; if (!k) return;
      setIsoOpts({ [k]: b.dataset.v !== undefined ? b.dataset.v : !isoOpts()[k] });
      root.__reopen?.();
    });
    wirePresentationControls(root);
    // A presentation change — from this toolbar or from the load-plan bar behind it — re-renders the
    // sheet so it always matches the switches. Deferred by a microtask so the rebuild never runs
    // inside the notifier's own loop: this handler tears down and re-creates the very subscription
    // it is being called from.
    unsubPresentation?.();
    unsubPresentation = onPresentation(() => { queueMicrotask(() => root.__reopen?.()); });
    window.addEventListener('keydown', onKey);
    // Paginate the on-screen preview once layout has settled. Two frames: the first lets the sheet
    // lay out at paper width, the second measures it. The 3D page's images arrive later, so it is
    // re-run when they load — a picture that changes height changes every boundary after it.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      fitToPages();
      for (const img of root.querySelectorAll('.rep-isoimg')) {
        if (!img.complete) img.addEventListener('load', () => fitToPages(), { once: true });
      }
    }));
    // The preview scale is a function of the window, so it has to follow the window. Only the scale
    // is recomputed — re-running the whole page fit on every resize frame would re-render every
    // manifest — and it is coalesced onto a frame so a drag-resize does not queue a hundred passes.
    let rafId = 0;
    onResize = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const back = root.querySelector('.rep-backdrop');
        if (back) previewZoom(back);
      });
    };
    window.addEventListener('resize', onResize);
  };

  // Save PDF: on the desktop app, render straight to a file through Chromium's printToPDF (real
  // selectable text, never a rasterised system-printer image). In the browser there's no file API,
  // so fall back to window.print() — whose "Save as PDF" destination is likewise vector text.
  /**
   * L1a — COLOURS-ONLY, caught at the moment it is about to become a real piece of paper.
   *
   * The state is legal: an operator printing in colour for their own desk is entitled to it. It is
   * also the exact failure this whole line of work exists to fix — it looks correct on screen and
   * arrives unidentifiable after a mono print, a photocopy or a greyscale phone screenshot. Warning
   * in the options bar instead would put the notice at the moment it is least consequential, where
   * it gets dismissed once and never seen again.
   *
   * The wording names the CONSEQUENCE, not the setting, and the default action is the repair.
   */
  let inkGuardAck = false;
  const inkGuard = (verb) => {
    if (!coloursOnly() || inkGuardAck) return true;
    const ok = window.confirm(
      `This plan will ${verb} unreadable in black and white.\n\n`
      + 'Colour is the only thing telling these groups apart. A mono printer, a photocopy or a '
      + 'greyscale phone screenshot turns every piece the same shade, and the crew gets a picture '
      + 'that identifies nothing.\n\n'
      + 'OK — turn piece labels back on.\n'
      + `Cancel — ${verb} anyway.`);
    // setPresentation notifies; the subscription below re-opens the sheet. Calling __reopen here
    // too would render it twice, and a full 3D page is seconds of work.
    if (ok) { setPresentation({ labels: true }); return false; }
    inkGuardAck = true;   // they meant it; don't ask again for this sheet
    return true;
  };

  const savePdf = async () => {
    fitToPages();
    const name = root.dataset.pdfname || 'loadnado-report.pdf';
    if (window.loadnadoDesktop && window.loadnadoDesktop.savePdf) {
      const btn = root.querySelector('.rep-savepdf'), old = btn && btn.textContent;
      if (btn) { btn.textContent = 'Saving…'; btn.disabled = true; }
      try { const r = await window.loadnadoDesktop.savePdf({ name }); if (r && r.saved === false && r.error) console.error('Save PDF failed:', r.error); }
      catch (err) { console.error('Save PDF failed:', err); }
      finally { if (btn) { btn.textContent = old; btn.disabled = false; } }
    } else {
      window.print();
    }
  };

  // Every block that is a SHEET of its own. Nothing that CONTAINS such a block may be listed here:
  // wrapping a container makes a page card holding page cards, and the fit-zoom then crushes the lot
  // onto one sheet.
  const PAGE_BLOCKS = '.rep-page1, .rep-iso, .rep-plan, .rep-elevs, .rep-master-s1';

  /**
   * Lay the report out as PAPER — and make that layout the one the printer obeys, rather than a
   * prediction of it.
   *
   * The preview used to be a continuous ribbon measured against a hidden mirror. Nothing on screen
   * said where a sheet ended; the mirror reshaped a COPY and could disagree with the view; and page
   * shape moved every boundary at once with no way to see it without printing.
   *
   * The first attempt drew sheet-shaped cards and PREDICTED the breaks — walking the unbreakable rows
   * the way a fragmenter would. Portrait came out exact and landscape stayed two sheets short, and
   * chasing the difference is chasing Chromium's fragmenter, which is not a thing a DOM-side preview
   * can win. So the document now CARRIES its pagination: every sheet is one `.rep-pg`, each holding
   * content measured to fit, each with a hard `break-before: page`. The printer has no discretion
   * left, so the count on screen is the count in the PDF by construction, not by agreement.
   */
  const ensurePages = () => {
    for (const el of root.querySelectorAll(PAGE_BLOCKS)) {
      if (el.parentElement && el.parentElement.classList.contains('rep-pg')) continue;
      const w = document.createElement('div');
      w.className = 'rep-pg';
      el.parentElement.insertBefore(w, el);
      w.appendChild(el);
    }
  };

  /**
   * FILL THE WINDOW. The preview card is a fixed sheet of paper — 215.9 x 279.4 mm — so on any
   * window taller than a page it sat in the middle of the backdrop with the rest of the screen
   * unused. Measured at 1800x1440: a 982px sheet under a 1440px window, 458px of it idle, and every
   * drawing on the sheet correspondingly small to read.
   *
   * Scaled with `zoom` rather than a transform, because a transform leaves the layout box at its
   * original size and the scroller then has the wrong extent — and because `zoom` is already this
   * file's mechanism for exactly this (`--fit`, the per-block page fit), so there is one idea here
   * and not two. Nested zooms multiply, which is what makes the two compose correctly.
   *
   * SCREEN ONLY, and it must be provably so: `.rep-paper` stays on the backdrop while printing, so
   * the print rule pins `--pv` back to 1 rather than relying on this never running.
   *
   * It is applied AFTER every measuring pass and cleared before them, so no measurement is ever
   * taken through it. A zoomed measurement feeding the page-fit loop is how a preview scale turns
   * into a wrong page count.
   */
  const previewZoom = (back) => {
    const scroll = root.querySelector('.rep-scroll');
    const page = root.querySelector('.rep-pg');
    if (!scroll || !page) return;
    const cs = getComputedStyle(scroll);
    const availH = scroll.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    const availW = scroll.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const r = page.getBoundingClientRect();
    if (!(r.height > 0) || !(r.width > 0) || !(availH > 0)) return;
    // Fit by BOTH dimensions. Growing to the window's height on a narrow window would push the sheet
    // off the sides, which is the cut-off-when-saved failure this report has already had once.
    const z = Math.min(availH / r.height, availW / r.width);
    // A floor of 1 would force a scale-up on a short window and clip the sheet; a ceiling stops a
    // very tall window from rendering the page at a size no printer will ever produce.
    back.style.setProperty('--pv', Math.max(0.35, Math.min(2.5, z)).toFixed(3));
  };

  const fitToPages = () => {
    const back = root.querySelector('.rep-backdrop'); if (!back) return 0;
    back.style.setProperty('--pv', '1'); // never measure through the preview scale
    const land = effectivePage() === 'landscape';
    const mm = effectiveMargin();
    back.classList.add('rep-paper');
    back.classList.toggle('rep-paper-land', land);
    // ONE source for the margin on screen. `.rep-pg` reads it, and so does the print rule below, so
    // the preview card and the printed page box cannot drift apart.
    back.style.setProperty('--pg-pad', `${mm}mm`);
    ensurePages();
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;width:100mm;height:0;visibility:hidden;pointer-events:none';
    back.appendChild(probe);
    const pxPerMm = probe.getBoundingClientRect().width / 100 || 3.78;
    probe.remove();
    // Content height of one sheet, less a safety margin — a hair of drift must not cost a whole sheet.
    const pageH = ((land ? 215.9 : 279.4) - 2 * mm - 4) * pxPerMm;

    splitFlowing(pageH);
    fitFunnelColumns();
    fitFunnel();

    // Any card still over a sheet is zoomed down to one. After splitFlowing that is only the
    // avoid-break blocks, which is what the zoom has always been for.
    //
    // NO FLOOR ON THE ZOOM, deliberately. A printed sheet is clipped to its page box so the page
    // count cannot drift; that makes an unfitted card a silent truncation, which is far worse than an
    // ugly one. Every card is therefore always made to fit, and a card that needed an absurd
    // reduction says so in the console rather than quietly losing a row.
    for (const el of root.querySelectorAll('.rep-pg > *')) {
      if (el.classList.contains('rep-foot')) continue;
      // The funnel sheet fits itself, against the REAL content box rather than against pageH's 4mm
      // safety margin — so a sheet that legitimately fills its column reads as 13px too tall here and
      // earns a pointless 1% zoom on everything it holds. fitFunnel() has already guaranteed it.
      if (el.classList.contains('rep-fn')) { el.style.removeProperty('--fit'); el.classList.remove('rep-fitted'); continue; }
      el.style.removeProperty('--fit'); el.classList.remove('rep-fitted');
      const h = el.scrollHeight;
      if (h > pageH) {
        const f = pageH / h;
        el.style.setProperty('--fit', f.toFixed(3)); el.classList.add('rep-fitted');
        if (f < 0.5) console.warn(`report: a block needed ${Math.round(f * 100)}% zoom to hold one sheet`, el);
      }
    }
    const n = numberPages();
    previewZoom(back);
    return n;
  };

  /**
   * THE FUNNEL FIT PASS — the measuring half of core/funnel-fit.js.
   *
   * The pure module owns WHAT is given up and in what order; this owns the one question it cannot
   * answer without a browser: does a body of N rows fit in the box this sheet actually has? So it
   * renders a candidate, measures it, and hands the answer back.
   *
   * Measured against the LEFT COLUMN, not the page: the manifest shares that column with the 3D
   * view, and the picture carries a min-height in CSS so it can never be crushed to nothing. What is
   * left after that floor is the manifest's budget. Before this existed the manifest simply took its
   * natural height and the picture was the only flexible item, so at 26 manifest lines the 3D view
   * disappeared — heading and all — and the page still ran 58px past the bottom of the paper.
   *
   * Idempotent, and cheap enough to re-run: the 3D picture is untouched (it is a data URL costing
   * tens of milliseconds to build), only the manifest's own slot is re-rendered.
   */
  /**
   * SIZE THE PLAN COLUMN FROM THE PLAN'S OWN SHAPE.
   *
   * The two-column split was a constant — 57/43 with leader labels — tuned on a 53' trailer, whose
   * portrait plan is far taller than it is wide and therefore fills the column's height by itself.
   * A SHORT truck breaks that assumption. The leader-label plan puts a callout band down each
   * margin, so its width barely changes while its height falls with the trailer's length: on the
   * reported 26' box truck the plan is 422x360 units — almost square — and at a fixed 43% column it
   * rendered 321x274 inside a column 788 tall. 494px of the sheet, empty, under the drawing.
   *
   * The plan takes the column's WIDTH and whatever height its proportions ask for (see
   * .rep-fnright .cr-floor), so the only way to make it taller is to make the column wider. The
   * width that would exactly fill the height is therefore availH * aspect — clamped, because the
   * left column still has to hold the 3D picture and a legible manifest, and a plan that eats the
   * sheet to gain its last few percent is a worse sheet.
   *
   * Runs BEFORE fitFunnel, which measures the manifest against the column it ends up with.
   */
  const fitFunnelColumns = () => {
    for (const main of root.querySelectorAll('.rep-fnmain')) {
      const right = main.querySelector('.rep-fnright');
      const svg = right?.querySelector('svg');
      if (!right || !svg) continue;
      const vb = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
      if (vb.length !== 4 || !(vb[2] > 0) || !(vb[3] > 0)) continue;
      const aspect = vb[2] / vb[3];
      const gap = parseFloat(getComputedStyle(main).columnGap) || 0;
      const total = main.clientWidth - gap;
      const availH = main.clientHeight - (right.firstElementChild?.offsetHeight || 0);
      if (!(total > 0) || !(availH > 0)) continue;
      // Bounds, as a share of the band's width. The floor keeps a TALL plan (a 53' trailer's, which
      // is height-bound and letterboxes if given width it cannot use) from being squeezed to a
      // ribbon. The ceiling matters more than it looks: on a portrait sheet BOTH drawings are
      // width-bound, so the band's total picture area is very nearly constant however the split
      // falls — measured, 238k px2 at 57/43 against 239k at 50/50. Widening the plan therefore does
      // not create area, it moves it off the 3D. Half is where the two drawings come out the same
      // height, which is the honest place to stop.
      const MIN = 0.24, MAX = 0.50;
      const want = (availH * aspect) / total;
      const share = Math.max(MIN, Math.min(MAX, want));
      main.style.gridTemplateColumns = `${((1 - share) * 100).toFixed(2)}fr ${(share * 100).toFixed(2)}fr`;

      // THE BAND'S HEIGHT is what the two drawings actually need, so the manifest below can have the
      // rest. Left to `flex: 1 1 0` the band swallowed the column and the manifest kept only its own
      // content height, which is how the sheet ended up with a fifth of its area blank.
      const img = main.querySelector('.rep-isoimg');
      const isoAspect = img && img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : aspect;
      const headH = (el) => { const h = el?.querySelector('.rep-h2'); return h ? h.offsetHeight : 0; };
      const picNeed = ((1 - share) * total) / isoAspect + headH(main.querySelector('.rep-fnleft'));
      const planNeed = (share * total) / aspect + headH(right);
      // WHAT THE MANIFEST NEEDS, MEASURED — not a blind share of the sheet. A long trailer's plan is
      // tall enough to take the whole band on its own, so something has to cap it; capping at a
      // fixed fraction is what made a 53' sheet drop its manifest to the grouped rung while 140px of
      // the manifest's own band sat empty. The manifest is now rendered at full detail, measured at
      // the full width it will actually have, and that much is reserved for it before the pictures
      // are given the rest.
      const man = main.parentElement.querySelector('.rep-fnman[data-fn]');
      const slot = man?.querySelector('.rep-fnslot');
      const entry = man && funnelSheets.get(man.dataset.fn);
      let reserve = 0;
      if (man && slot && entry) {
        const keep = slot.innerHTML;
        slot.innerHTML = entry.build({ rows: entry.rep.manifestDetailed, coarse: false, numeric: true,
                                       cols: 1, cut: 0, total: entry.rep.manifestDetailed.length });
        const h2 = man.querySelector('.rep-h2');
        reserve = slot.scrollHeight + (h2 ? h2.offsetHeight : 0)
          + (parseFloat(getComputedStyle(man).marginTop) || 0);
        slot.innerHTML = keep;
      }
      // The space the picture band and the manifest actually SHARE — the sheet's content height less
      // the furniture that is not either of them. Using the sheet's full height instead over-counts
      // by the header, the stat strip, any exception line and the callout key: measured at 122px on
      // a narrow-margin sheet, which is exactly enough to make a reserve that looked sufficient come
      // up short and drop the manifest a rung anyway.
      // The sheet is a flex COLUMN with a gap, and the gaps are furniture too — as are the picture
      // band's and the manifest's own margins, which sit outside the boxes being sized. Counting
      // only the other children's heights over-states what there is to share by the whole gap stack
      // (five gaps at 3.4mm, plus the manifest's own margin-top), so the picture band was handed
      // more than existed and the manifest got what was left rather than what was reserved for it.
      // Measured on a 22-piece load: 221px reserved, 144px delivered, and a three-line manifest
      // dropped to the truncated rung printing nothing but "+ 3 additional lines".
      const fn = main.parentElement;
      const fnCs = getComputedStyle(fn);
      let furniture = (parseFloat(fnCs.rowGap) || 0) * Math.max(0, fn.children.length - 1);
      for (const ch of fn.children) {
        const cs2 = getComputedStyle(ch);
        furniture += (parseFloat(cs2.marginTop) || 0) + (parseFloat(cs2.marginBottom) || 0);
        if (ch === main || ch === man) continue;      // their margins count; their heights do not
        furniture += ch.offsetHeight;
      }
      const avail = Math.max(0, fn.clientHeight - furniture);
      // Bounds on the RESERVE, not on the band: a two-line manifest must not push the pictures into a
      // strip, and a forty-line one must not take the sheet. Between them the pictures get the rest.
      const reserved = Math.max(avail * 0.20, Math.min(avail * 0.52, reserve));
      const band = Math.min(avail - reserved, Math.max(picNeed, planNeed));
      main.style.flex = `0 0 ${Math.round(Math.max(band, avail * 0.30))}px`;
    }
  };

  const fitFunnel = () => {
    for (const man of root.querySelectorAll('.rep-fnman[data-fn]')) {
      const entry = funnelSheets.get(man.dataset.fn);
      const slot = man.querySelector('.rep-fnslot');
      if (!entry || !slot) continue;
      const { rep, build } = entry;
      // THE BUDGET. The manifest is now its own full-width band with `flex: 1 1 0`, so it has
      // already been handed everything the picture band did not take — its own clientHeight IS the
      // space available, and no floor has to be subtracted for a picture that is no longer its
      // flex sibling. (The old computation existed precisely because it was: measuring the
      // manifest's offsetTop then reported the space it HAD rather than the space it could take,
      // and a ten-line manifest that fits one column was told it did not.)
      const head = man.querySelector('.rep-h2');
      const hs = head ? getComputedStyle(head) : null;
      const budget = man.clientHeight
        - (head ? head.offsetHeight + (parseFloat(hs.marginBottom) || 0) : 0);
      if (!(budget > 0)) continue;
      // `fits` renders the candidate into the live slot and measures it. Rendering rather than
      // estimating is the point: a row's height depends on how its consignee name wraps, and the
      // load that prompted all of this has names long enough to wrap four ways.
      const fits = (n, rung) => {
        const src = rung.coarse ? rep.manifest : rep.manifestDetailed;
        const cut = Math.max(0, src.length - n);
        slot.innerHTML = build({ rows: src.slice(0, Math.min(n, src.length)), coarse: rung.coarse,
          numeric: rung.numeric, cols: rung.cols, cut, total: src.length });
        // BOTH dimensions. A table wider than its column does not wrap — with auto layout it
        // resolves to its min-content and overflows, which is how "48x40x45" printed as "48" with
        // the rest off the edge of the paper. Height-only, that reads as a fit.
        return slot.scrollHeight <= budget + 0.5 && slot.scrollWidth <= slot.clientWidth + 0.5;
      };
      const choice = fitManifest({ detailed: rep.manifestDetailed, coarse: rep.manifest, fits });
      slot.innerHTML = build(choice);
      // The heading says what was given up, so a reader comparing two sheets of the same load can see
      // why they differ instead of assuming one of them is wrong.
      const note = man.querySelector('.rep-fnnote');
      if (note) note.textContent = choice.coarse ? ' — grouped' : '';
      man.dataset.rung = choice.rung.id;
    }
  };

  /**
   * Split a section that FLOWS — the wall elevations — into one real block per sheet.
   *
   * Packed the way the printer would: a panel carries `break-inside: avoid`, so a grid row that will
   * not fit whole goes to the next sheet rather than being cut. Doing it here instead of leaving it
   * to the fragmenter is what makes the page count exact, and it costs nothing on paper — the same
   * rows land on the same sheets, they are just named in the document instead of inferred from it.
   */
  let flowTag = 0;
  const splitFlowing = (pageH) => {
    // ONLY the originals. A continuation carries `data-cont` and is re-absorbed by the section it
    // was split from, so visiting one is always wrong — and on the second run it CRASHED: the outer
    // loop walks a snapshot taken before any merging, the merge removes each continuation's `.rep-pg`
    // from the document, and the loop then reached a section whose parent card was detached, whose
    // own parentElement is null. Iterating a list while removing its members.
    for (const src of [...root.querySelectorAll('.rep-elevs:not([data-cont])')]) {
      const host = src.parentElement;                       // its .rep-pg
      if (!host || !host.parentElement) continue;           // detached by an earlier pass — nothing to do
      // Re-gather anything a previous pass split off, so this is idempotent across re-renders.
      // Searched from the ROOT, not from this card's parent: in the master document the cards nest
      // one `.rep-sheet` per trailer, and a sibling-scoped search only worked because every trailer
      // happened to live in its own subtree. The `of` tag is unique per section (see below), so a
      // document-wide search cannot pick up another trailer's continuations.
      const family = src.dataset.of ? [...root.querySelectorAll(`.rep-elevs[data-of="${src.dataset.of}"]`)] : [];
      for (const extra of family) if (extra !== src) {
        src.querySelector('.rep-elvgrid').append(...extra.querySelectorAll('.rep-elvpanel'));
        extra.parentElement?.remove();
      }
      const grid = src.querySelector('.rep-elvgrid'); if (!grid) continue;
      const panels = [...grid.querySelectorAll('.rep-elvpanel')];
      if (!panels.length) continue;
      // Rows, not panels: the grid is two-up, and a row breaks as a unit.
      const rows = [];
      for (const pnl of panels) {
        const top = Math.round(pnl.offsetTop);
        const last = rows[rows.length - 1];
        if (last && Math.abs(last.top - top) < 2) { last.items.push(pnl); last.h = Math.max(last.h, pnl.offsetHeight); continue; }
        rows.push({ top, h: pnl.offsetHeight, items: [pnl] });
      }
      const gap = 12;                                        // .rep-elvgrid gap
      const headH = (src.querySelector('.rep-planh')?.offsetHeight || 0) + 10;
      const chunks = [];
      let cur = [], used = headH;
      for (const r of rows) {
        const need = r.h + (cur.length ? gap : 0);
        if (cur.length && used + need > pageH) { chunks.push(cur); cur = []; used = 0; }
        cur.push(r); used += r.h + (cur.length > 1 ? gap : 0);
      }
      if (cur.length) chunks.push(cur);
      if (chunks.length < 2) continue;
      // A COUNTER, not a shape. The tag used to be derived from the row height and panel count, so
      // two trailers whose elevations happened to look alike shared one tag — harmless only while the
      // family search was scoped to a single trailer's subtree, which is the scoping that crashed.
      // Unique by construction, so it is safe to search the whole document for it.
      const tag = src.dataset.of || `e${++flowTag}`;
      src.dataset.of = tag;
      // Chunk 1 stays put; the rest move into fresh sheets after it, in order.
      let after = host;
      for (let i = 1; i < chunks.length; i++) {
        const w = document.createElement('div'); w.className = 'rep-pg';
        const sec = document.createElement('div');
        sec.className = src.className; sec.dataset.of = tag; sec.dataset.cont = '1';
        const g = document.createElement('div'); g.className = 'rep-elvgrid';
        for (const r of chunks[i]) g.append(...r.items);
        sec.appendChild(g); w.appendChild(sec);
        after.parentElement.insertBefore(w, after.nextSibling);
        after = w;
      }
    }
  };

  /**
   * Number the sheets, and give each one a real footer.
   *
   * One `.rep-pg` is one sheet, so this is a count, not an estimate. The footer used to be a single
   * element at the end of the document, OUTSIDE every card — 37px of it, which on a landscape sheet
   * was enough to spill onto a page of its own and put the PDF one ahead of the preview in every
   * short report. Per sheet it cannot do that, and the page number ends up where a printed report
   * wants it: on the paper, not just in the on-screen gutter.
   */
  const numberPages = () => {
    const cards = [...root.querySelectorAll('.rep-pg')];
    const lu = session.lengthUnit, wu = session.weightUnit, vu = session.volumeUnit;
    cards.forEach((w, i) => {
      // Marked, not inferred from `.rep-pg + .rep-pg`: in the master document the cards are nested
      // one `.rep-sheet` per trailer, so the first card of trailer 2 is nobody's sibling and the
      // adjacency rule silently drops the break between trailers.
      w.classList.toggle('rep-pg-first', i === 0);
      w.dataset.pg = `Page ${i + 1} of ${cards.length}`;
      w.querySelector(':scope > .rep-foot')?.remove();
      const f = document.createElement('div');
      f.className = 'rep-foot';
      // The source note prints in the body ink, not the pale grey it used to share with a disabled
      // control — it is the line that says where the numbers came from, so it reads like a statement
      // rather than a watermark. The copyright line is optional and off by default: whose name goes
      // on a document that leaves the building is not a default to pick for someone.
      f.innerHTML = `<span>Rendered from live Loadnado data · ${esc(lu)} · ${esc(wu)} · ${esc(vu)}</span>`
        + (isoOpts().credit ? `<span class="rep-cr">© ${new Date().getFullYear()} Victor Szeto · Loadnado ${esc(APP_VERSION.split(' ')[0])}</span>` : '')
        + `<span>Page ${i + 1} of ${cards.length}</span>`;
      w.appendChild(f);
    });
    return cards.length;
  };

  const open = (truckId) => {
    const activeId = truckId ?? state.activeTruckId;
    const rep = buildReport(activeId);
    if (!rep) { root.innerHTML = ''; return false; }
    const trailers = containersForWorkspace('trailer');
    const tabs = trailers.length > 1
      ? `<div class="rep-trtabs rep-noprint">${trailers.map((t) => `<button type="button" class="rep-trtab${t.id === activeId ? ' active' : ''}" data-id="${esc(t.id)}">${esc(t.label)}</button>`).join('')}`
        + `<button type="button" class="rep-trtab rep-master-btn" title="Master manifest across all trailers">Master ▸</button></div>`
      : '';
    // L5 — the title named the same trailer the pills beside it already showed. The pills win,
    // being interactive; the title names the document instead.
    root.innerHTML = shell('Loading report', tabs, sheetHtml(rep));
    root.dataset.pdfname = `loadnado-${pdfSlug(rep.truck.label)}-report.pdf`;
    root.__reopen = () => open(activeId);
    wire();
    for (const b of root.querySelectorAll('.rep-trtab[data-id]')) b.addEventListener('click', () => open(b.dataset.id));
    root.querySelector('.rep-master-btn')?.addEventListener('click', () => openMasterInternal());
    return true;
  };

  const openMasterInternal = (selectedIds) => {
    const trailers = containersForWorkspace('trailer');
    if (!trailers.length) { root.innerHTML = ''; return false; }
    const sel = selectedIds || trailers.map((t) => t.id);
    const master = buildMasterManifest(sel);
    if (!master) { root.innerHTML = ''; return false; }
    // Trailer picker (excluded from print): toggles which trailers the master spans.
    const picker = `<div class="rep-trtabs rep-noprint rep-picker">${trailers.map((t) =>
      `<label class="rep-pick"><input type="checkbox" data-id="${esc(t.id)}"${sel.includes(t.id) ? ' checked' : ''}>${esc(t.label)}</label>`).join('')
      }<button type="button" class="rep-trtab rep-single-btn" title="Back to single-trailer report">◂ Single</button></div>`;
    root.innerHTML = shell('Master manifest', picker, masterHtml(master));
    root.dataset.pdfname = `loadnado-master-manifest-${sel.length}-trailers.pdf`;
    root.__reopen = () => openMasterInternal(sel);
    wire();
    root.querySelector('.rep-single-btn')?.addEventListener('click', () => open());
    for (const cb of root.querySelectorAll('.rep-pick input')) cb.addEventListener('change', () => {
      const ids = [...root.querySelectorAll('.rep-pick input:checked')].map((x) => x.dataset.id);
      if (ids.length) openMasterInternal(ids);
    });
    return true;
  };

  root.__open = open;
  root.__openMaster = openMasterInternal;
  return { open, openMaster: openMasterInternal };
}

/** Open the single-trailer report for the active (or given) truck. */
export function openReport(truckId) { return host && host.__open ? host.__open(truckId) : false; }
/** Open the master manifest across all (or the given) trailers. */
export function openMaster(truckIds) { return host && host.__openMaster ? host.__openMaster(truckIds) : false; }