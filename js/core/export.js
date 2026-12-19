// core/export.js — turn the live plan into STYLED workbook sheets (pure data; no DOM). Mirrors the
// on-screen / printed reports so the workbook can never disagree: it reuses the SAME core builders
// (report.buildMasterManifest → per-trailer buildReport with consolidated rows). Every sheet gets a
// title, a filled header row, thin borders, group-colour identity cells, sized columns and fit-to-one-
// page print. Sheets:
//   Summary            — one row per trailer: gross + per-axle loads + floor/cube utilization.
//   Master manifest    — §1 cross-trailer roll-up (per-trailer counts, split ×N, of-N-booked).
//   <trailer>          — that trailer's CONSOLIDATED manifest (one row per shipment line).
//   Staging (unplaced) — cargo not on any trailer.

import { state, stagingItems, containersForWorkspace } from './state.js';
import { tipLabel } from './geometry.js';
import { buildMasterManifest } from './report.js';
import { fromCanonLength, fromCanonWeight, fromCanonVolume, volumeLabel } from './units.js';

const r1 = (n) => Math.round(n * 10) / 10;
const r0 = (n) => Math.round(n);
const pct = (n) => (Number.isFinite(n) ? Math.round(n * 1000) / 10 : 0); // ratio -> % with 1 dp
const tier1Of = (it, g) => it?.provenance?.consolidationRef || g?.consolidationRef || '';
const tier2Of = (it, g) => it?.provenance?.consignmentRef || g?.label || '';

// --- shared styling palette -------------------------------------------------
const ACCENT = '1F4E79';   // header fill (dark blue) + title text
const TOTAL_BG = 'E8EEF5'; // totals band (light blue-grey)
const colName = (n) => { let s = ''; n++; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
/** Blend a group hex toward white so a filled identity cell stays readable behind black text. */
function tint(hex, amt = 0.8) {
  const h = String(hex || '8896a6').replace('#', '').padStart(6, '0').slice(-6);
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return c.map((v) => Math.round(v + (255 - v) * amt).toString(16).padStart(2, '0')).join('');
}
const title = (v) => ({ v, bold: true, color: ACCENT });
const H = (v, align = 'center') => ({ v, bold: true, fill: ACCENT, color: 'FFFFFF', align, border: true, wrap: true });
const D = (v, extra) => ({ v, border: true, ...(extra || {}) });          // bordered data cell
const N = (v, fmt) => ({ v, border: true, align: 'right', ...(fmt ? { fmt } : {}) }); // bordered number
const T = (v, extra) => ({ v, bold: true, fill: TOTAL_BG, border: true, ...(extra || {}) }); // totals cell

/** Plain-text stack rule for a consolidated row (the pictogram column, spelled out for a sheet). */
function stackRuleText(m) {
  const parts = [m.bears ? 'bears load' : 'nothing on top'];
  if (!m.stackable) parts.push('do not stack');
  if (m.keepUpright) parts.push('keep upright');
  if (m.tipped) parts.push(tipLabel(m.tipped));
  return parts.join('; ');
}

/** One trailer's CONSOLIDATED manifest — same rows/columns the report body shows. The identity cell
 *  (sub-group) is tinted with the group colour so the sheet reads like the on-screen plan. Prints on
 *  one page (fit-to-width & -height), header row frozen. */
function trailerSheet(rep, lu, wu) {
  const t1on = rep.tier1Enabled, { t1, t2 } = rep.tierLabels;
  const cols = [...(t1on ? [t1] : []), t2, 'Description', 'Qty', 'Total', `Weight (${wu})`, `L (${lu})`, `W (${lu})`, `H (${lu})`, 'Stack rule'];
  const ncol = cols.length;
  const titleRow = [title(`${rep.truck.label} — consolidated manifest`)];
  const header = cols.map((c) => H(c));
  const body = rep.manifest.map((m) => [
    ...(t1on ? [D(m.tier1 || '')] : []),
    { v: m.tier2 || '', border: true, bold: true, fill: tint(m.color) },
    D(m.desc || ''),
    N(m.nHere), N(m.total != null ? m.total : ''),
    N(r0(fromCanonWeight(m.weight, wu)), '#,##0'),
    N(r1(fromCanonLength(m.l, lu))), N(r1(fromCanonLength(m.w, lu))), N(r1(fromCanonLength(m.h, lu))),
    D(stackRuleText(m)),
  ]);
  const nl = rep.manifest.length, np = rep.pieces;
  const total = [];
  if (t1on) total.push(T(''));
  total.push(T(''), T(`${nl} line${nl === 1 ? '' : 's'} · ${np} piece${np === 1 ? '' : 's'}`), T(''), T(''),
    T(r0(fromCanonWeight(rep.gross, wu)), { align: 'right', fmt: '#,##0' }), T(''), T(''), T(''), T(''));
  const widths = [...(t1on ? [16] : []), 20, 32, 7, 7, 13, 8, 8, 8, 24].map((w) => ({ width: w }));
  return { name: rep.truck.label, rows: [titleRow, header, ...body, total], cols: widths, merges: [`A1:${colName(ncol - 1)}1`], fit: true, landscape: true, freeze: 2 };
}

/** §1 master roll-up: one row per consolidation across the selected trailers, with a piece-count
 *  column per trailer, split/whole status, and (when booked totals exist) booked + unaccounted. */
function masterSheet(master, lu, wu) {
  const consHdr = master.tier1Enabled ? master.tierLabels.t1 : master.tierLabels.t2;
  const trLabels = master.trucks.map((t) => t.label);
  const cols = [consHdr, 'Pieces', ...trLabels, 'Status', ...(master.anyBooked ? ['Booked', 'Unaccounted'] : [])];
  const header = cols.map((c) => H(c));
  const body = master.section1.map((g) => [
    { v: g.ref, border: true, bold: true, fill: tint(g.color) },
    N(g.pieces), ...g.counts.map((c) => N(c || '')),
    D(g.split ? `split ×${g.spread}` : 'whole', g.split ? { color: 'B5341F' } : {}),
    ...(master.anyBooked ? [N(g.booked != null ? g.booked : ''), N(g.unaccounted != null ? g.unaccounted : '')] : []),
  ]);
  const colTotals = master.trucks.map((_, i) => master.section1.reduce((s, g) => s + (g.counts[i] || 0), 0));
  const totalPieces = master.section1.reduce((s, g) => s + g.pieces, 0);
  const totalRow = [T('TOTAL'), T(totalPieces, { align: 'right' }), ...colTotals.map((c) => T(c, { align: 'right' })), T(''), ...(master.anyBooked ? [T(''), T('')] : [])];
  const ncol = cols.length;
  const widths = [22, 8, ...trLabels.map(() => ({ width: 12 })).map((x) => x.width || 12), 12, ...(master.anyBooked ? [10, 12] : [])].map((w) => ({ width: typeof w === 'number' ? w : 12 }));
  return {
    name: 'Master manifest',
    rows: [[title(`Master manifest — cross-trailer roll-up by ${consHdr}`)], [], header, ...body, totalRow],
    cols: widths, merges: [`A1:${colName(ncol - 1)}1`], fit: true, landscape: true, freeze: 3,
  };
}

/** Plan summary — one row per trailer, built from the same report models (single source). */
function summarySheet(reps, lu, wu, vu) {
  const vLabel = volumeLabel(vu);
  const cols = ['Trailer', `Interior L×W×H (${lu})`, 'Pieces', `Gross payload (${wu})`, `Payload cap (${wu})`, 'Payload %',
    'Floor used %', 'Cube used %', `Cube used (${vLabel})`, `Cube capacity (${vLabel})`, `CoG from nose (${lu})`, `CoG lateral (${lu})`,
    'Support A', `A load (${wu})`, `A limit (${wu})`, 'A status', 'Support B', `B load (${wu})`, `B limit (${wu})`, 'B status'];
  const header = cols.map((c) => H(c));
  const rows = [[title('Loadnado — plan summary')], [], header];
  const wcv = (v) => (v == null ? '' : r0(fromCanonWeight(v, wu)));
  const vcv = (v) => r1(fromCanonVolume(v, vu));
  for (const rep of reps) {
    const t = rep.truck, A = rep.axle[0], B = rep.axle[1];
    rows.push([
      D(t.label, { bold: true }), D(`${r0(fromCanonLength(t.l, lu))}×${r0(fromCanonLength(t.w, lu))}×${r0(fromCanonLength(t.h, lu))}`),
      N(rep.pieces), N(r0(fromCanonWeight(rep.gross, wu)), '#,##0'), N(wcv(t.grossLimit), '#,##0'),
      N(t.grossLimit ? pct(rep.gross / t.grossLimit) : ''), N(pct(rep.floorPct)), N(pct(rep.cubePct)),
      N(vcv(rep.cubeUsedIn3)), N(vcv(rep.cubeUsedIn3 + rep.freeCubeIn3)),
      N(r1(fromCanonLength(t.l / 2 + rep.shiftLenIn, lu))), N(r1(fromCanonLength(rep.shiftLatIn, lu))),
      D(A?.label || ''), N(A ? wcv(A.load) : '', '#,##0'), N(A ? wcv(A.limit) : '', '#,##0'), D(A?.status || ''),
      D(B?.label || ''), N(B ? wcv(B.load) : '', '#,##0'), N(B ? wcv(B.limit) : '', '#,##0'), D(B?.status || ''),
    ]);
  }
  rows.push([]);
  rows.push([{ v: `Unplaced pieces: ${stagingItems().length}`, bold: true }]);
  const widths = [18, 18, 7, 15, 15, 9, 10, 10, 13, 15, 15, 14, 12, 12, 12, 9, 12, 12, 12, 9].map((w) => ({ width: w }));
  return { name: 'Summary', rows, cols: widths, merges: [`A1:${colName(cols.length - 1)}1`], fit: true, landscape: true, freeze: 3 };
}

function stagingSheet(lu, wu) {
  const items = stagingItems();
  if (!items.length) return null;
  const p = state.groupingProfile || {};
  const t1 = p.tier1Label || 'Group', t2 = p.tier2Label || 'Sub-group';
  const cols = ['#', 'Description', t1, t2, 'Ref', `L (${lu})`, `W (${lu})`, `H (${lu})`, `Weight (${wu})`];
  const header = cols.map((c) => H(c));
  const body = items.map((it, i) => {
    const g = it.groupId ? state.groups.get(it.groupId) : null;
    return [N(i + 1), D(it.description), D(tier1Of(it, g)), { v: tier2Of(it, g), border: true, bold: true, fill: tint(g?.color) }, D(g?.ref || ''),
      N(r1(fromCanonLength(it.l, lu))), N(r1(fromCanonLength(it.w, lu))), N(r1(fromCanonLength(it.h, lu))),
      N(r0(fromCanonWeight(it.weight, wu)), '#,##0')];
  });
  const widths = [5, 30, 16, 20, 12, 8, 8, 8, 13].map((w) => ({ width: w }));
  return { name: 'Staging (unplaced)', rows: [[title('Staging — unplaced cargo')], header, ...body], cols: widths, merges: [`A1:${colName(cols.length - 1)}1`], fit: true, landscape: true, freeze: 2 };
}

/** Build the full workbook sheet set for the current plan (trailers only; pallets excluded, as the
 *  manifests are trailer-scoped). Reuses report.buildMasterManifest so the workbook mirrors the app. */
export function buildPlanSheets(prefs = {}) {
  const lu = prefs.lengthUnit || 'in', wu = prefs.weightUnit || 'lb', vu = prefs.volumeUnit || 'cuft';
  const trailers = containersForWorkspace('trailer');
  const master = trailers.length ? buildMasterManifest(trailers.map((t) => t.id)) : null;
  const reps = master ? master.section2 : [];
  const sheets = [summarySheet(reps, lu, wu, vu)];
  if (master && trailers.length > 1) sheets.push(masterSheet(master, lu, wu));
  for (const rep of reps) sheets.push(trailerSheet(rep, lu, wu));
  const stg = stagingSheet(lu, wu);
  if (stg) sheets.push(stg);
  return sheets;
}
