// ui/presentation-bar.js — the CONTROLS for ui/presentation.js, rendered identically wherever they
// appear: the load plan view's toolbar and the load report's own toolbar.
//
// WHY ONE MODULE AND NOT TWO COPIES
// Both surfaces write the same store, so they cannot disagree about the SETTING. What they could
// easily disagree about is the CONTROL — which options exist, which one is disabled, what the
// tooltip says, whether Reduced is offered. That is the drift this file prevents: one markup
// generator, one wiring function, two mount points.
//
// The report is the place an operator finds out their sheet is unreadable, so it is the place they
// should be able to fix it — closing the report, changing a toggle in the view behind it and
// re-opening is three steps to undo a mistake they can see in front of them. The load plan view
// keeps the same controls because that is where the setting is normally made, before printing.
//
// L1 lives in ui/presentation.blockedReason: the control that would remove the last identity
// channel renders DISABLED with the reason as its tooltip. Both mount points get that for free.

import { presentation, setPresentation, blockedReason, INK_MODES, TEX_MODES, TIER_MODES } from './presentation.js';
import { session, setUnits } from './session.js';
import { LENGTH_UNITS, WEIGHT_UNITS, VOLUME_UNITS } from '../core/units.js';

/** Attribute-safe text. The L1 tooltips are sentences, so they carry quotes and apostrophes. */
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TIP = {
  ink: 'How much colour to spend. This drives the screen AND the load report — one setting, one appearance.',
  tex: 'Diagonal cargo textures. Auto puts them on wherever colour has been spent down and off in full '
     + 'colour — at pane size in colour they are noise, because hue already separates the groups.',
  labels: 'The identity letter drawn on each piece face — the only channel that stays legible through '
        + 'greyscale and image compression.',
  tier: 'How much of the identity to show. A CEILING, not a floor: a face too small for the pair still '
      + 'falls back to the capital, then to a callout card.',
  ghosts: 'Outline, in a dashed wireframe, any piece hidden from every angle in the picture - so a '
        + 'buried piece is still accounted for. Cartons riding a pallet are never outlined: a pallet '
        + 'hides its own inner cartons by construction, so the outline is guaranteed and says nothing.',
  units: 'How measurements are displayed everywhere in the app (dims, margins, manifest, reports, '
       + 'utilization). Stored data is unchanged — only the display converts.',
};

const LOCK_SVG = '<svg class="pb-lk" viewBox="0 0 12 12" aria-hidden="true"><path d="M3.4 5.2V3.9a2.6 2.6 0 015.2 0v1.3" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.3" y="5.2" width="7.4" height="5.4" rx="1.1" fill="currentColor"/></svg>';

const seg = (cls, modes, current, blocked, shorten = (l) => l) => `<span class="pb-seg ${cls}">`
  + modes.map(([v, l]) => {
    const why = blocked(v);
    return `<button type="button" data-v="${v}" aria-pressed="${current === v}"`
      + `${why ? ` disabled title="${esc(why)}"` : ''}>${esc(shorten(l))}</button>`;
  }).join('') + '</span>';

/**
 * The bar's markup. `units` is optional: the load plan view shows it (it is the one home for
 * "how it reads"), the report does not — a unit change there would re-render the whole sheet for a
 * setting that belongs to the workspace behind it.
 * @param {{units?:boolean}} [opts]
 */
export function presentationControls({ units = true, tierReason = '' } = {}) {
  const p = presentation();
  const labBlocked = blockedReason({ labels: false });
  // Tier needs Labels AND a surface that actually draws a code. Labels-off is the same for
  // every mount; `tierReason` is what the REPORT knows and the workspace does not — with the 3D
  // page off and Map labels on Load order, no sheet in the document carries a group letter, so
  // the control is live and inert at the same time. That is what "makes absolutely no
  // difference" felt like, and saying so is cheaper than making the operator hunt for it.
  const tierBlocked = p.labels ? tierReason : 'Turn on Labels to use this.';
  return `
    <span class="pb-ctl pb-col" title="${esc(TIP.ink)}">Colour
      ${seg('pb-inkseg', INK_MODES, p.ink, (v) => blockedReason({ ink: v }),
        (l) => l.replace(' colour', '').replace('Black & white', 'B&W'))}</span>
    <span class="pb-ctl pb-tex" title="${esc(TIP.tex)}">Textures
      ${seg('pb-texseg', TEX_MODES, p.tex, (v) => blockedReason({ tex: v }))}</span>
    <button type="button" class="pb-tg pb-labchk${labBlocked ? ' pb-locked' : ''}" aria-pressed="${p.labels}"
      ${labBlocked ? 'aria-disabled="true" ' : ''}title="${esc(labBlocked || TIP.labels)}">${labBlocked ? LOCK_SVG : '<span class="pb-dot"></span>'}Labels</button>
    <span class="pb-nest${tierBlocked ? ' pb-inert' : ''}">
      <span class="pb-ctl pb-tier" title="${esc(tierBlocked || TIP.tier)}">Tier
        ${seg('pb-tierseg', TIER_MODES, p.tier, () => tierBlocked)}</span>
    </span>
    <button type="button" class="pb-tg pb-ghostchk" aria-pressed="${p.ghosts}"
      title="${esc(TIP.ghosts)}"><span class="pb-dot"></span>Hidden pieces</button>
    ${units ? `<span class="pb-ctl pb-units" title="${esc(TIP.units)}">Units
      <select class="pb-unit-len">${LENGTH_UNITS.map((u) => `<option value="${u}"${u === session.lengthUnit ? ' selected' : ''}>${u}</option>`).join('')}</select>
      <select class="pb-unit-wt">${WEIGHT_UNITS.map((u) => `<option value="${u}"${u === session.weightUnit ? ' selected' : ''}>${u}</option>`).join('')}</select>
      <select class="pb-unit-vol">${VOLUME_UNITS.map((u) => `<option value="${u}"${u === session.volumeUnit ? ' selected' : ''}>${u}</option>`).join('')}</select>
    </span>` : ''}`;
}

/**
 * Wire whatever `presentationControls` rendered inside `root`. Safe to call on a subtree that has
 * none of them. Every control writes the shared store; nothing here holds state of its own, so the
 * two mount points stay in step without talking to each other.
 */
export function wirePresentationControls(root) {
  for (const btn of root.querySelectorAll('.pb-inkseg button')) {
    btn.addEventListener('click', () => setPresentation({ ink: btn.dataset.v }));
  }
  for (const btn of root.querySelectorAll('.pb-texseg button')) {
    btn.addEventListener('click', () => setPresentation({ tex: btn.dataset.v }));
  }
  root.querySelector('.pb-labchk')?.addEventListener('click', (e) => {
    if (e.currentTarget.getAttribute('aria-disabled') === 'true') return;
    setPresentation({ labels: e.currentTarget.getAttribute('aria-pressed') !== 'true' });
  });
  root.querySelector('.pb-ghostchk')?.addEventListener('click', (e) => {
    setPresentation({ ghosts: e.currentTarget.getAttribute('aria-pressed') !== 'true' });
  });
  for (const btn of root.querySelectorAll('.pb-tierseg button')) {
    btn.addEventListener('click', () => setPresentation({ tier: Number(btn.dataset.v) }));
  }
  root.querySelector('.pb-unit-len')?.addEventListener('change', (e) => setUnits({ lengthUnit: e.target.value }));
  root.querySelector('.pb-unit-wt')?.addEventListener('change', (e) => setUnits({ weightUnit: e.target.value }));
  root.querySelector('.pb-unit-vol')?.addEventListener('change', (e) => setUnits({ volumeUnit: e.target.value }));
}
