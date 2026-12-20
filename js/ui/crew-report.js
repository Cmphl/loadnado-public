// ui/crew-report.js — the crew-facing load plan: concept 1 (sequence cards) + concept 2 (door
// poster), rendered from the pure core/crew-report model. Read-only. Language-independent: giant
// numerals, the shared colour+hatch swatch (identical to the canvas), the house ref in mono,
// pictograms for rules, and DRAWN stack elevations instead of any "on X" text.

import { state, containersForWorkspace, manifestForTruck, resolvedLoadOrder, reorderLoad, resetLoad } from '../core/state.js';
import { buildCrewReport } from '../core/crew-report.js';
import { houseRefOf } from '../core/sequence.js';
import { renderFloor } from '../render/floor.js';
import { HATCH, tint } from './hatch.js';
import { session } from './session.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { icoStackOK, icoNoStack, icoWeight, icoThisWayUp, icoTipped } from './pictograms.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;
const nf = (n) => Math.round(n).toLocaleString('en-US');

let host = null;

/** Colour+hatch swatch markup — same tint / HATCH image / border as ui/hatch.paintSwatch, so a
 *  crew swatch is pixel-identical to the canvas for the same group (single source of truth). */
function swatch(sw, px = 20) {
  const h = HATCH[sw.hatch] || HATCH.diag, c = sw.color || '#8896a6';
  return `<span class="cr-sw" style="width:${px}px;height:${px}px;background:${tint(c)};background-image:${h.img};background-size:${h.size};border:1.6px solid ${c}"></span>`;
}

/** Stack elevation: a vertical column of layer boxes (bottom→top), this step's layers highlighted.
 *  This is the DRAWN replacement for any "on X" cross-reference. */
function elevation(stack, color) {
  const bw = 46, bh = 20, gap = 3, n = stack.layers.length, H = n * (bh + gap);
  const boxes = stack.layers.map((ly) => {
    const y = H - ly.layer * (bh + gap);
    const fill = ly.inStep ? tint(ly.swatch.color) : '#eef1f4', st = ly.inStep ? color : '#c8ced6';
    return `<rect x="1" y="${y}" width="${bw}" height="${bh}" rx="2" fill="${fill}" stroke="${st}" stroke-width="${ly.inStep ? 1.8 : 0.8}"/>`
      + `<text x="${1 + bw / 2}" y="${y + bh / 2 + 4}" class="cr-ly">${ly.layer}</text>`;
  }).join('');
  return `<svg viewBox="0 0 ${bw + 2} ${H}" class="cr-elev" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${boxes}</svg>`;
}

function cardHtml(step, model) {
  const lu = session.lengthUnit, wu = session.weightUnit;
  const dim = (c) => nf(fromCanonLength(c, lu));
  const rule = step.stackAllowed ? icoStackOK() : icoNoStack();
  // "This way up" renders ONLY when the operator entered keepUpright (a real, default-off field);
  // a tipped placement shows the on-its-side glyph. Never inferred from other flags.
  const upright = step.tipped ? icoTipped() : (step.keepUpright ? icoThisWayUp() : '');
  const multi = step.stacks.some((s) => s.layers.length > 1);
  const elev = multi ? `<div class="cr-elevwrap">${step.stacks.map((s) => elevation(s, step.swatch.color)).join('')}</div>` : '';
  return `<section class="cr-card">
    <div class="cr-num"><b>${step.n}</b><s>/${step.total}</s></div>
    <div class="cr-main">
      <div class="cr-idrow">${swatch(step.swatch, 24)}<span class="cr-href">${esc(step.houseRef) || '—'}</span><span class="cr-count">×${step.count}</span></div>
      <div class="cr-facts">
        <span class="cr-dims">${dim(step.dims.l)}×${dim(step.dims.w)}×${dim(step.dims.h)} <s>${lu}</s></span>
        <span class="cr-wt">${icoWeight()}<b>${nf(fromCanonWeight(step.weightEach, wu))}</b> <s>${wu}</s></span>
        <span class="cr-rule" title="${step.stackAllowed ? 'Stacking OK / Apilable' : 'Do not stack / No apilar'}">${rule}</span>
        ${upright ? `<span class="cr-rule" title="${step.tipped ? (step.tipped === 'end' ? 'On its end / De punta' : 'On its side / De lado') : 'This way up / Este lado arriba'}">${upright}</span>` : ''}
      </div>
    </div>
    <div class="cr-where">
      ${renderFloor(model, { highlightIds: new Set(step.highlightIds), orient: 'landscape', variant: 'mini', fontScale: 1.15 })}
      ${elev}
    </div>
  </section>`;
}

function legendStripHtml() {
  return `<div class="cr-pglegend">
    <span>${icoStackOK()} Stack OK / Apilable</span>
    <span>${icoNoStack()} Do not stack / No apilar</span>
    <span>${icoWeight()} Weight / Peso</span>
    <span>${icoThisWayUp()} This way up / Este lado arriba</span>
  </div>`;
}

function cardsHtml(model) {
  // Rendered into ONE page first; paginateCards() measures and splits into real page-sheets after mount.
  return `<div class="cr-cards"><div class="cr-page">
    <div class="cr-doch">
      <div class="cr-bd"><i></i> LOADNADO</div>
      <div class="cr-doct">Load sequence · ${esc(model.truck.label)}</div>
      ${legendStripHtml()}
    </div>
    ${model.steps.map((s) => cardHtml(s, model)).join('')}
  </div></div>`;
}

/** Split the sequence cards into real page-sheets by measuring rendered heights, so the on-screen
 *  preview groups cards exactly as they'll print (Letter portrait, 12mm sheet padding). */
function paginateCards(root) {
  const cardsEl = root.querySelector('.cr-cards');
  const firstPage = cardsEl?.querySelector('.cr-page');
  if (!firstPage) return;
  const header = firstPage.querySelector('.cr-doch');
  const cards = [...firstPage.querySelectorAll('.cr-card')];
  if (cards.length < 2) return; // nothing to split
  const mm = 96 / 25.4;                     // px per mm at 96dpi
  const contentH = (279 - 24) * mm;         // Letter height − 2×12mm sheet padding
  const cardH = cards.map((c) => c.offsetHeight + 18); // include the card's bottom margin
  const headH = header ? header.offsetHeight + 12 : 0;
  const pages = [[]]; let used = headH;
  for (let i = 0; i < cards.length; i++) {
    if (used + cardH[i] > contentH && pages[pages.length - 1].length) { pages.push([]); used = 0; }
    pages[pages.length - 1].push(cards[i]); used += cardH[i];
  }
  if (pages.length < 2) return; // it all fits on one page — leave the single sheet as is
  cardsEl.innerHTML = '';
  pages.forEach((grp, pi) => {
    const p = document.createElement('div'); p.className = 'cr-page';
    if (pi === 0 && header) p.appendChild(header);
    for (const c of grp) p.appendChild(c);
    cardsEl.appendChild(p);
  });
}

function posterHtml(model) {
  // The poster IS the shared renderFloor at full page (portrait, nose-top), with only the load-order
  // overlay. True-scale floor: lateral neighbours sit side by side, footprints at real proportions,
  // free deck visible — and fully legible in black & white (hatch + printed ref carry identity).
  const lu = session.lengthUnit;
  const legend = model.poster.legend.map((g) => `<div class="cr-lgi">${swatch(g.swatch, 16)}<b>${esc(g.houseRef) || '—'}</b><span>×${g.count}</span><s>${nf(fromCanonLength(g.dims.l, lu))}×${nf(fromCanonLength(g.dims.w, lu))}×${nf(fromCanonLength(g.dims.h, lu))} ${lu}</s></div>`).join('');
  return `<div class="cr-poster">
    <div class="cr-posterh"><div class="cr-doct">Load map · ${esc(model.truck.label)}</div><div class="cr-pnote">▲ NOSE (top) · numeral = load order · ①②③ = layers up · dotted = free floor</div></div>
    ${renderFloor(model, { overlays: ['order'], orient: 'portrait', variant: 'poster', fontScale: 1.2 })}
    <div class="cr-legend">${legend}</div>
  </div>`;
}

/** The editable load-order list: resolved order, drag/move to reorder (writes overrides), conflicts
 *  flagged inline, reset-to-auto. Reads the same resolveLoadOrder the cards/poster consume. */
function editHtml(truckId) {
  const { order, conflicts } = resolvedLoadOrder(truckId);
  const byId = new Map(manifestForTruck(truckId).map((r) => [r.item.id, r]));
  const conf = new Set(conflicts.map((c) => c.placementId));
  const lu = session.lengthUnit;
  const truck = state.trucks.get(truckId);
  const edited = state.loadOrder?.mode === 'edited';
  const items = order.map((id, i) => {
    const r = byId.get(id); if (!r) return '';
    const sw = { color: r.group?.color, hatch: r.group?.hatch };
    const d = r.item;
    return `<li class="cr-oi${conf.has(id) ? ' conflict' : ''}" data-id="${esc(id)}" data-i="${i}">
      <span class="cr-oi-n">${i + 1}</span>${swatch(sw, 16)}
      <span class="cr-oi-ref">${esc(houseRefOf(r)) || '—'}</span>
      <span class="cr-oi-dim">${Math.round(fromCanonLength(d.l, lu))}×${Math.round(fromCanonLength(d.w, lu))}×${Math.round(fromCanonLength(d.h, lu))} ${lu}</span>
      ${conf.has(id) ? '<span class="cr-oi-warn" title="Clamped to stay legal — a piece must load after whatever it rests on">⚠ clamped</span>' : ''}
      <span class="cr-oi-btns"><button type="button" class="cr-mv" data-act="up" ${i === 0 ? 'disabled' : ''}>▲</button><button type="button" class="cr-mv" data-act="down" ${i === order.length - 1 ? 'disabled' : ''}>▼</button></span>
    </li>`;
  }).join('');
  return `<div class="cr-edit">
    <div class="cr-edith">
      <div class="cr-doct">Load order · ${esc(truck?.label || '')}</div>
      <span class="cr-modebadge ${edited ? 'on' : ''}">${edited ? 'Edited' : 'Auto (derived)'}</span>
      <button type="button" class="cr-reset"${edited ? '' : ' disabled'}>Reset to auto</button>
    </div>
    ${conflicts.length ? `<div class="cr-conflictbar">⚠ ${conflicts.length} pinned piece${conflicts.length > 1 ? 's' : ''} clamped so a box never loads before what it rests on.</div>` : ''}
    <ol class="cr-orderlist">${items}</ol>
    <p class="cr-editnote">Reordering pins a piece. Moving a piece on the canvas changes its position (and the auto order) but never pins it — “Reset to auto” always returns the derived order.</p>
  </div>`;
}

export function mountCrewReport(root) {
  host = root;
  root.innerHTML = '';
  let mode = 'cards';

  const open = (truckId) => {
    const activeId = truckId ?? state.activeTruckId;
    const model = buildCrewReport(activeId);
    if (!model) { root.innerHTML = ''; return false; }
    const trailers = containersForWorkspace('trailer');
    const trTabs = trailers.length > 1
      ? `<div class="cr-trtabs cr-noprint">${trailers.map((t) => `<button type="button" class="cr-trtab${t.id === activeId ? ' active' : ''}" data-id="${esc(t.id)}">${esc(t.label)}</button>`).join('')}</div>`
      : '';
    root.innerHTML = `<div class="cr-backdrop">
      <div class="cr-bar">
        <span class="cr-bar-t">Crew load plan — ${esc(model.truck.label)}</span>
        ${trTabs}
        <div class="cr-modes cr-noprint">
          <button type="button" class="cr-mode${mode === 'cards' ? ' active' : ''}" data-mode="cards">Sequence cards</button>
          <button type="button" class="cr-mode${mode === 'poster' ? ' active' : ''}" data-mode="poster">Door poster</button>
          <button type="button" class="cr-mode${mode === 'edit' ? ' active' : ''}" data-mode="edit">Edit order</button>
        </div>
        <span class="cr-bar-sp"></span>
        ${mode === 'edit' ? '' : '<button type="button" class="cr-print">Print / Save PDF</button>'}
        <button type="button" class="cr-close">Close</button>
      </div>
      <div class="cr-scroll cr-mode-${mode}">${mode === 'cards' ? cardsHtml(model) : mode === 'poster' ? posterHtml(model) : editHtml(activeId)}</div>
    </div>`;
    document.body.classList.add('crew-open');
    const close = () => { root.innerHTML = ''; document.body.classList.remove('crew-open'); window.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    root.querySelector('.cr-close').addEventListener('click', close);
    root.querySelector('.cr-backdrop').addEventListener('mousedown', (e) => { if (e.target.classList.contains('cr-backdrop')) close(); });
    root.querySelector('.cr-print')?.addEventListener('click', () => window.print());
    for (const b of root.querySelectorAll('.cr-mode')) b.addEventListener('click', () => { mode = b.dataset.mode; open(activeId); });
    for (const b of root.querySelectorAll('.cr-trtab')) b.addEventListener('click', () => open(b.dataset.id));
    // Edit-order actions: move up/down pins a piece; reset clears every pin.
    for (const b of root.querySelectorAll('.cr-mv')) b.addEventListener('click', () => {
      const li = b.closest('.cr-oi'); const id = li.dataset.id, i = Number(li.dataset.i);
      reorderLoad(activeId, id, b.dataset.act === 'up' ? i - 1 : i + 1);
      open(activeId);
    });
    root.querySelector('.cr-reset')?.addEventListener('click', () => { resetLoad(); open(activeId); });
    if (mode === 'cards') paginateCards(root); // group cards into accurate page-sheets after layout
    window.addEventListener('keydown', onKey);
    return true;
  };
  root.__open = open;
  return { open };
}

/** Open the crew report for a truck (defaults to the active one). */
export function openCrewReport(truckId) {
  return host && host.__open ? host.__open(truckId) : false;
}
