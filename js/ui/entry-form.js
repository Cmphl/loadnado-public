// ui/entry-form.js — keyboard-first manual cargo entry (build step 2).
// Emits N CargoItems per row (Qty=N), converting entry values to CANONICAL
// (units.js) before createItem. Group is resolved/created by label. This module
// only writes state via the sanctioned mutators in state.js.

import { toCanonLength, toCanonWeight } from '../core/units.js';
import { session, setUnits, setActiveGroup } from './session.js';
import { resolveGroup, commitPieces } from './commit.js';
import { isBetaOn, onBeta } from './beta.js';

// Fields in the EXACT contract tab order. Unit toggles are placed last in the
// DOM (CSS lifts them visually) so Tab flows Qty -> ... -> Add untouched.
const TEMPLATE = `
  <form id="entry-form" autocomplete="off">
    <div class="field qty"><label>Qty<input name="qty" type="number" min="1" step="1" value="1"></label></div>
    <div class="field desc"><label>Description<input name="description" type="text"></label></div>
    <div class="field"><label>L<input name="l" type="number" min="0" step="any"><span class="u u-len"></span></label></div>
    <div class="field"><label>W<input name="w" type="number" min="0" step="any"><span class="u u-len"></span></label></div>
    <div class="field"><label>H<input name="h" type="number" min="0" step="any"><span class="u u-len"></span></label></div>
    <div class="field"><label>Wt ea<input name="weight" type="number" min="0" step="any"><span class="u u-wt"></span></label></div>
    <div class="field"><label>Group<input name="group" type="text"></label></div>
    <div class="field"><label>Sub-group<input name="consignee" type="text"></label></div>
    <div class="field type"><span class="type-lbl">Type</span>
      <div class="pill-toggle" role="radiogroup" aria-label="Cargo type">
        <button type="button" class="pill active" data-kind="pallet" role="radio" aria-checked="true">Pallet/crate</button>
        <button type="button" class="pill" data-kind="carton" role="radio" aria-checked="false">Carton</button>
      </div>
    </div>
    <div class="field type shape-field" hidden><span class="type-lbl">Shape</span>
      <div class="pill-toggle shape-toggle" role="radiogroup" aria-label="Cargo shape">
        <button type="button" class="pill active" data-shape="box" role="radio" aria-checked="true">Box</button>
        <button type="button" class="pill" data-shape="cylinder" role="radio" aria-checked="false" title="Drum / barrel / canister \u2014 L and W are the diameter, and stay linked">Drum</button>
      </div>
    </div>
    <div class="field toggle"><label><input name="bearsLoad" type="checkbox" checked> Bears load</label></div>
    <div class="field"><label>Max wt on top<input name="maxWeightOnTop" type="number" min="0" step="any"><span class="u u-wt"></span></label></div>
    <div class="field toggle"><label><input name="canBeStacked" type="checkbox" checked> Can be stacked</label></div>
    <div class="field toggle keepup"><label title="This-way-up — it can never be tipped onto its side (the T hotkey is disabled). Always on for pallets/crates."><input name="keepUpright" type="checkbox"> Right side up (no tip)</label></div>
    <div class="actions">
      <button type="submit" name="addRow">Add row</button>
      <button type="button" name="addRepeat">Add and repeat</button>
    </div>
    <div class="units">
      <fieldset><legend>Length</legend>
        <label><input type="radio" name="lengthUnit" value="in" checked> in</label>
        <label><input type="radio" name="lengthUnit" value="cm"> cm</label>
      </fieldset>
      <fieldset><legend>Weight</legend>
        <label><input type="radio" name="weightUnit" value="lb" checked> lb</label>
        <label><input type="radio" name="weightUnit" value="kg"> kg</label>
      </fieldset>
    </div>
  </form>`;

export function mountEntryForm(root) {
  root.innerHTML = TEMPLATE;
  const form = root.querySelector('#entry-form');
  const el = (name) => form.elements[name];

  const syncUnitLabels = () => {
    form.querySelectorAll('.u-len').forEach(s => s.textContent = session.lengthUnit);
    form.querySelectorAll('.u-wt').forEach(s => s.textContent = session.weightUnit);
  };
  syncUnitLabels();

  // Cargo-type pill toggle: one active pill at a time; its data-kind is read at commit.
  // "Right side up" is editable for cartons (they can be tipped); pallets/crates are always
  // upright, so it's locked ON.
  const keepupField = form.querySelector('.field.keepup');
  const syncKeepUp = () => {
    const isCarton = form.querySelector('.pill-toggle:not(.shape-toggle) .pill.active')?.dataset.kind === 'carton';
    const cb = el('keepUpright');
    if (isCarton) { cb.disabled = false; }
    else { cb.checked = true; cb.disabled = true; } // pallet/crate never tips
  };
  // A drum's footprint is its diameter in BOTH axes, so L and W stay linked while 'Drum' is
  // selected — typing either mirrors into the other, and switching to Drum squares up whatever
  // is already entered. (An oval canister still renders correctly if the two are later unlinked.)
  const isDrum = () => form.querySelector('.shape-toggle .pill.active')?.dataset.shape === 'cylinder';
  // Drums are a BETA feature (ui/beta.js): the Shape row only exists when the operator has switched
  // it on in Settings. Turning it back OFF forces the toggle to Box — otherwise a hidden-but-active
  // 'Drum' pill would keep stamping shape:'cylinder' onto every new row with nothing on screen to
  // explain it. Cargo already entered as a drum is untouched; the flag gates entry, not data.
  const syncShapeBeta = () => {
    const on = isBetaOn('drums');
    form.querySelector('.shape-field').hidden = !on;
    if (!on) {
      for (const q of form.querySelectorAll('.shape-toggle .pill')) {
        const box = q.dataset.shape === 'box';
        q.classList.toggle('active', box); q.setAttribute('aria-checked', box ? 'true' : 'false');
      }
    }
  };
  const linkDiameter = (src) => { if (isDrum() && src.value !== '') el(src === el('l') ? 'w' : 'l').value = src.value; };
  el('l').addEventListener('input', () => linkDiameter(el('l')));
  el('w').addEventListener('input', () => linkDiameter(el('w')));
  // Each pill-toggle is its OWN radio group — scope the active-swap to the clicked pill's row, or
  // picking a shape would clear the cargo-type selection (and vice versa).
  for (const p of form.querySelectorAll('.pill-toggle .pill')) {
    p.addEventListener('click', () => {
      for (const q of p.closest('.pill-toggle').querySelectorAll('.pill')) {
        const on = q === p; q.classList.toggle('active', on); q.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      syncKeepUp();
      if (isDrum() && el('l').value !== '') linkDiameter(el('l'));
    });
  }
  syncKeepUp();
  syncShapeBeta();
  onBeta((evt) => { if (evt.id === 'drums') syncShapeBeta(); });

  // maxWeightOnTop is only meaningful when the piece bears load (D4).
  el('bearsLoad').addEventListener('change', (e) => {
    el('maxWeightOnTop').disabled = !e.target.checked;
    if (!e.target.checked) el('maxWeightOnTop').value = '';
  });

  // Unit toggles flip DISPLAY state only; stored data stays canonical, so this
  // never corrupts a row. Entry fields are interpreted per current unit at commit.
  form.querySelectorAll('input[name="lengthUnit"]').forEach(r =>
    r.addEventListener('change', () => { setUnits({ lengthUnit: r.value }); syncUnitLabels(); }));
  form.querySelectorAll('input[name="weightUnit"]').forEach(r =>
    r.addEventListener('change', () => { setUnits({ weightUnit: r.value }); syncUnitLabels(); }));

  // Enter = Add row (clears dims); Shift+Enter = Add and repeat (keeps all).
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.type === 'button' || e.target.type === 'submit') return;
    e.preventDefault();
    commit(form, el, { keepAll: e.shiftKey });
  });
  form.addEventListener('submit', (e) => { e.preventDefault(); commit(form, el, { keepAll: false }); });
  el('addRepeat').addEventListener('click', () => commit(form, el, { keepAll: true }));
}

function commit(form, el, { keepAll }) {
  const qty = Math.max(1, parseInt(el('qty').value, 10) || 1);
  const l = parseFloat(el('l').value), w = parseFloat(el('w').value), h = parseFloat(el('h').value);
  const wtEa = parseFloat(el('weight').value);
  if (![l, w, h, wtEa].every(n => Number.isFinite(n) && n > 0)) {
    form.querySelector('.actions').dataset.error = 'Enter positive L, W, H and Wt ea';
    return;
  }
  delete form.querySelector('.actions').dataset.error;

  const groupLabel = el('group').value.trim();
  const consignee = el('consignee').value.trim();
  const group = resolveGroup(groupLabel);
  if (group) setActiveGroup(group.id);

  const bearsLoad = el('bearsLoad').checked;
  const maxRaw = parseFloat(el('maxWeightOnTop').value);
  // Group = tier 1 (consolidationRef), Sub-group = tier 2 (consignmentRef) — the SAME mapping the
  // edit dialog, AI, and importer use. (This form previously mis-stored Group in consignmentRef and
  // the sub-group in consigneeRef, which nothing displays — so entered sub-groups vanished.)
  const provenance = {
    ...(groupLabel && { consolidationRef: groupLabel }),
    ...(consignee && { consignmentRef: consignee }),
    source: 'manual',
  };
  const base = {
    description: el('description').value.trim(),
    l: toCanonLength(l, session.lengthUnit),
    w: toCanonLength(w, session.lengthUnit),
    h: toCanonLength(h, session.lengthUnit),
    weight: toCanonWeight(wtEa, session.weightUnit),
    groupId: group ? group.id : null,
    bearsLoad,
    canBeStacked: el('canBeStacked').checked,
    maxWeightOnTop: bearsLoad && Number.isFinite(maxRaw) ? toCanonWeight(maxRaw, session.weightUnit) : null,
    kind: form.querySelector('.pill-toggle:not(.shape-toggle) .pill.active')?.dataset.kind || 'pallet',
    shape: form.querySelector('.shape-toggle .pill.active')?.dataset.shape || 'box',
    keepUpright: el('keepUpright').checked,
    provenance,
  };
  // Qty=N -> N identical CargoItems sharing groupId + provenance (D5 resolution).
  commitPieces(qty, base);

  if (!keepAll) {
    for (const name of ['description', 'l', 'w', 'h', 'weight']) el(name).value = '';
    el('description').focus();
  }
}
