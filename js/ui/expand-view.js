// ui/expand-view.js — the per-trailer "expand" modal: the 3D iso at full size with VANTAGE control
// (step through the four corners the camera can look from), plus a static labelled TOP-DOWN fallback.
//
// Why two views (decision D1): the iso is the "3D view" people ask to enlarge, but it can never label
// EVERY piece — something is always buried behind or under something else. The top-down is the only
// view with zero occlusion, so it's the complete-labels fallback. Rotation lives ONLY on the iso; the
// top-down is a fixed reference (landscape, nose-left) — and, since the portrait mirror fix, an honest
// rotation of the edit view, never a mirror.
//
// Read-only: it mounts the shared mountIso (getVantage + getUnder) and renders the shared renderFloor.
// Nothing here mutates the plan, so — unlike the focus-mode editor — click-away and Esc DO close it.

import { state, manifestForTruck } from '../core/state.js';
import { mountIso } from '../render/iso.js';
import { renderFloor } from '../render/floor.js';
import { buildCrewReport } from '../core/crew-report.js';
import { isPallet } from '../core/pallets.js';
import { primaryLabel } from '../core/labels.js';
import { session } from './session.js';
import { lengthValue } from '../core/units.js';

// Named by where the NOSE lands as the camera steps clockwise around the four corners.
const VANTAGE_NAMES = ['Nose · upper-left', 'Nose · upper-right', 'Nose · lower-right', 'Nose · lower-left'];

let openEl = null;

export function openExpandView(truckId) {
  closeExpandView();
  const truck = state.trucks.get(truckId);
  if (!truck) return;

  let vantage = 0;         // 0..3 quarter-turns CW (iso only)
  let mode = 'iso';        // 'iso' | 'top'

  const back = document.createElement('div');
  back.className = 'xv-back';
  back.innerHTML = `
    <div class="xv-card" role="dialog" aria-label="Expanded trailer view">
      <div class="xv-head">
        <div class="xv-titles"><div class="xv-title"></div><div class="xv-sub"></div></div>
        <div class="xv-modes" role="tablist">
          <button type="button" class="xv-mode on" data-mode="iso">3D iso</button>
          <button type="button" class="xv-mode" data-mode="top">Top-down</button>
        </div>
        <button type="button" class="xv-close" title="Close (Esc)" aria-label="Close">✕</button>
      </div>
      <div class="xv-body">
        <div class="xv-stage">
          <div class="xv-iso-wrap"><canvas class="xv-canvas"></canvas></div>
          <div class="xv-top-wrap" hidden></div>
          <div class="xv-vantage">
            <button type="button" class="xv-vbtn" data-v="ccw" title="Rotate view left">⟲</button>
            <span class="xv-vname"></span>
            <button type="button" class="xv-vbtn" data-v="cw" title="Rotate view right">⟳</button>
          </div>
        </div>
        <aside class="xv-legend"></aside>
      </div>
    </div>`;
  document.body.appendChild(back);
  openEl = back;

  const card = back.querySelector('.xv-card');
  const titleEl = back.querySelector('.xv-title');
  const subEl = back.querySelector('.xv-sub');
  const canvas = back.querySelector('.xv-canvas');
  const isoWrap = back.querySelector('.xv-iso-wrap');
  const topWrap = back.querySelector('.xv-top-wrap');
  const vantageBar = back.querySelector('.xv-vantage');
  const vnameEl = back.querySelector('.xv-vname');
  const legendEl = back.querySelector('.xv-legend');

  titleEl.textContent = `${truck.label} — expanded`;
  const lu = session.lengthUnit;
  subEl.textContent = `${lengthValue(truck.l, lu)} × ${lengthValue(truck.w, lu)} × ${lengthValue(truck.h, lu)} ${lu}`;

  // Iso mount, live-linked to the plan. Vantage + undercarriage are driven from here.
  const isoView = mountIso(canvas, {
    getTruckId: () => truckId,
    getSpotGroup: () => null,
    getAbsScale: () => false,
    getHighlight: () => null,
    getVantage: () => vantage,
    getUnder: () => !isPallet(truck), // trailers get the wheels/axles cue; pallets have none
  });

  function syncVantage() { vnameEl.textContent = VANTAGE_NAMES[vantage]; }

  function renderTop() {
    const model = buildCrewReport(truckId);
    if (!model) { topWrap.innerHTML = `<p class="xv-empty">Nothing loaded yet — add cargo to see the top-down plan.</p>`; return; }
    // Landscape (nose-left) is the zero-occlusion reference; every piece carries its house ref.
    topWrap.innerHTML = renderFloor(model, { orient: 'landscape', variant: 'poster', overlays: ['order'], fontScale: 1.4 });
  }

  function renderLegend() {
    const rows = manifestForTruck(truckId);
    if (!rows.length) { legendEl.innerHTML = `<div class="xv-leg-empty">No cargo loaded.</div>`; return; }
    // Group by group id; every group is listed so a buried piece is never dropped from the tally.
    const groups = new Map();
    for (const r of rows) {
      const key = r.group?.id || '_';
      if (!groups.has(key)) groups.set(key, { group: r.group, count: 0, label: r.group ? primaryLabel('plan3d', r.item, r.group) : (r.item.kind === 'pallet' ? 'Pallet' : 'Ungrouped') });
      groups.get(key).count++;
    }
    const swatch = (g) => g?.color ? `<span class="xv-leg-sw" style="background:${escapeHtml(g.color)}"></span>` : `<span class="xv-leg-sw xv-leg-sw-n"></span>`;
    legendEl.innerHTML = `<div class="xv-leg-head">Manifest · ${rows.length} pcs</div>`
      + [...groups.values()].map((e) => `<div class="xv-leg-row">${swatch(e.group)}<span class="xv-leg-nm">${escapeHtml(e.label)}</span><span class="xv-leg-ct">${e.count}</span></div>`).join('')
      + `<div class="xv-leg-note">The 3D view always buries something — rotate to reveal a hidden piece, or switch to <b>Top-down</b> where every piece is labelled.</div>`;
  }

  function setMode(next) {
    mode = next;
    back.querySelectorAll('.xv-mode').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    const iso = mode === 'iso';
    isoWrap.hidden = !iso; vantageBar.style.visibility = iso ? '' : 'hidden';
    topWrap.hidden = iso;
    if (iso) isoView.redraw(); else renderTop();
  }

  // events
  card.addEventListener('click', (e) => {
    const mb = e.target.closest('.xv-mode'); if (mb) { setMode(mb.dataset.mode); return; }
    const vb = e.target.closest('.xv-vbtn');
    if (vb) { vantage = (vantage + (vb.dataset.v === 'cw' ? 1 : 3)) % 4; syncVantage(); isoView.redraw(); return; }
    if (e.target.closest('.xv-close')) { closeExpandView(); return; }
  });
  back.addEventListener('mousedown', (e) => { if (e.target === back) closeExpandView(); }); // click-away (read-only)
  const onKey = (e) => {
    if (e.key === 'Escape') { closeExpandView(); return; }
    if (mode !== 'iso') return;
    if (e.key === 'ArrowLeft') { vantage = (vantage + 3) % 4; syncVantage(); isoView.redraw(); }
    else if (e.key === 'ArrowRight') { vantage = (vantage + 1) % 4; syncVantage(); isoView.redraw(); }
  };
  window.addEventListener('keydown', onKey);

  back._cleanup = () => { window.removeEventListener('keydown', onKey); isoView.destroy(); };

  syncVantage();
  renderLegend();
  // give the canvas a frame to get its size, then draw
  requestAnimationFrame(() => isoView.redraw());
}

export function closeExpandView() {
  if (!openEl) return;
  openEl._cleanup?.();
  openEl.remove();
  openEl = null;
}

function escapeHtml(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
