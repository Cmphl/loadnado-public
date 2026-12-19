// ui/hold-hud.js — the "you are holding a piece" heads-up box (top-right).
//
// One floating box, shown whenever a piece is on the cursor and hidden the instant it isn't. Two
// different ways to be holding something feed the same box, so the readout is in the same place and
// the same shape either way:
//   • Rapid place (E-mode) — a queued piece riding the cursor as a ghost;
//   • an ordinary canvas DRAG — a piece picked up from staging or off the deck.
// The drag case previously had no hotkey affordance at all: R/T/Y all worked mid-drag but nothing
// said so, so they were effectively undiscoverable unless you already knew.
//
// It shows the live HEIGHT as well as the keys, because height is the one piece of placement state
// with no on-canvas representation — the ghost looks identical at z=0 and z=49, and W/S stepping was
// previously silent. Two numbers, labelled so neither can be mistaken for the other:
//   STACK   — `top`, the height the stack reaches with this piece on it, and the room left under the
//             roof (`roof`). This is the headline: it is what decides whether a stack fits.
//   SITS AT — `z`, the piece's underside; 0 reads "floor".
// It used to show only `z`, labelled "Height": an 18" carton on a 45" pallet read "45 in" while the
// stack stood 63 in tall — the one number an operator would check against the roof, and it was the
// wrong one.
//
// Deliberately dumb: it renders whatever model it's handed and knows nothing about cargo, placement
// rules or the registry. Callers (canvas2d for both drag and ghost, place-mode for enter/exit) own
// when it appears and what's in it.

import { spellLength } from '../core/units.js';
import { describeStackHeight } from '../core/placement-check.js';
import { session } from './session.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let el = null;      // the box, created lazily on first show
let model = null;   // { title, keys: [[key, what]], z, top, roof, roofWord, restingOn, valid, unstable, reasons }

function ensure() {
  if (el) return el;
  el = document.createElement('div');
  el.className = 'hh-box';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  document.body.appendChild(el);
  return el;
}

function render() {
  if (!model) { if (el) el.hidden = true; return; }
  const box = ensure();
  box.hidden = false;
  const lu = session.lengthUnit;
  const parts = [];
  parts.push(`<div class="hh-title">${esc(model.title || 'Placing')}</div>`);

  // Height. Shown for every hold, not just after a W/S press, so the number is already on screen
  // when you go looking for it rather than appearing only once you've changed something.
  // Spelled out, like the Stack row above it and the cursor tooltip (core/units.js spellLength).
  const len = (n) => esc(spellLength(n, lu));
  if (typeof model.top === 'number') {
    // The same words the cursor tooltip uses (core/placement-check.describeStackHeight).
    const h = describeStackHeight(model, { lengthUnit: lu });
    parts.push(`<div class="hh-h">
        <span class="hh-h-lbl">Stack</span>
        <span class="hh-h-val">${esc(h.stack)}</span>
        ${h.room ? `<span class="hh-h-room${h.over ? ' hh-h-over' : ''}">${esc(h.room)}</span>` : ''}
      </div>`);
  }
  if (typeof model.z === 'number') {
    const atFloor = model.z <= 1e-6;
    parts.push(`<div class="hh-h hh-h-sub">
        <span class="hh-h-lbl">Sits at</span>
        <span class="hh-h-val${atFloor ? ' hh-h-floor' : ''}">${atFloor ? 'floor' : len(model.z)}</span>
        ${model.restingOn ? `<span class="hh-h-on">on ${esc(model.restingOn)}</span>` : ''}
      </div>`);
  }

  // WHY a drop is refused — every reason, the one no nudging fixes first (core/placement-check.js).
  // The cursor tooltip carries the first; this box carries them all. Separate from `note`, which
  // E-mode uses for a standing fact about the piece ("right side up").
  if (model.valid === false && model.reasons?.length) {
    parts.push(`<ul class="hh-why${model.unstable ? ' hh-why-warn' : ''}">${model.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);
  }
  if (model.note) parts.push(`<div class="hh-note">${esc(model.note)}</div>`);

  if (model.keys?.length) {
    parts.push(`<div class="hh-keys">${model.keys
      .map(([k, what]) => `<span class="hh-k"><b>${esc(k)}</b> ${esc(what)}</span>`).join('')}</div>`);
  }
  box.innerHTML = parts.join('');
  box.classList.toggle('hh-invalid', model.valid === false && !model.unstable);
  box.classList.toggle('hh-unstable', !!model.unstable);
}

/** Show (or replace) the box. Pass the whole model — this is a full replace, not a merge. */
export function showHold(next) { model = next || null; render(); }

/** Patch only the live placement bits, leaving title/keys alone. No-op when nothing is held, so a
 *  late height update from a canvas the cursor already left can't resurrect a dismissed box. */
export function updateHold(patch) {
  if (!model) return;
  model = { ...model, ...patch };
  render();
}

export function hideHold() { model = null; render(); }

/** Is the box currently showing? Lets a caller avoid clobbering another holder's readout. */
export const isHolding = () => !!model;
