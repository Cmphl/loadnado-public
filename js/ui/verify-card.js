// ui/verify-card.js — live group verification card (build step 3).
// Watches the active group; on every item:add (or unit/group switch) it re-runs
// verify.verifyGroup and repaints. Expected pieces/weight are entered here — the
// one number from the booking that does the verifying. Weight is entered in the
// display unit and stored canonical on the group.

import { state, subscribe } from '../core/state.js';
import { verifyGroup } from '../core/verify.js';
import { fromCanonWeight, toCanonWeight, formatVolume } from '../core/units.js';
import { session, onSession } from './session.js';

const TEMPLATE = `
  <div class="verify-card">
    <h3 class="vc-title">Group verification</h3>
    <div class="vc-expected">
      <label>Expected pieces<input class="vc-exp-pieces" type="number" min="0" step="1"></label>
      <label>Expected weight<input class="vc-exp-weight" type="number" min="0" step="any"><span class="u u-wt"></span></label>
    </div>
    <dl class="vc-readout">
      <div class="row" data-k="pieces"><dt>Pieces</dt><dd class="vc-pieces"></dd></div>
      <div class="row" data-k="weight"><dt>Weight</dt><dd class="vc-weight"></dd></div>
      <div class="row" data-k="volume"><dt>Volume</dt><dd class="vc-volume"></dd></div>
      <div class="row" data-k="density"><dt>Density</dt><dd class="vc-density"></dd></div>
    </dl>
    <p class="vc-flags" hidden></p>
  </div>`;

function activeGroup() {
  return session.activeGroupId ? state.groups.get(session.activeGroupId) : null;
}
function itemsInGroup(groupId) {
  return [...state.items.values()].filter(i => i.groupId === groupId);
}

export function mountVerifyCard(root) {
  root.innerHTML = TEMPLATE;
  const q = (sel) => root.querySelector(sel);
  const expPieces = q('.vc-exp-pieces');
  const expWeight = q('.vc-exp-weight');

  const writeExpected = () => {
    const group = activeGroup();
    if (!group) return;
    const pieces = expPieces.value === '' ? null : Math.max(0, parseInt(expPieces.value, 10));
    const wRaw = parseFloat(expWeight.value);
    const weight = Number.isFinite(wRaw) ? toCanonWeight(wRaw, session.weightUnit) : null;
    group.expected = (pieces == null && weight == null) ? null : { pieces, weight };
    render();
  };
  expPieces.addEventListener('input', writeExpected);
  expWeight.addEventListener('input', writeExpected);

  const syncExpectedInputs = () => {
    const group = activeGroup();
    const exp = group?.expected;
    expPieces.value = exp?.pieces ?? '';
    expWeight.value = exp?.weight != null ? round(fromCanonWeight(exp.weight, session.weightUnit)) : '';
    root.querySelectorAll('.u-wt').forEach(s => s.textContent = session.weightUnit);
  };

  function render() {
    const group = activeGroup();
    if (!group) {
      q('.vc-title').textContent = 'Group verification — no active group';
      for (const k of ['pieces', 'weight', 'volume', 'density']) setRow(root, k, '—', 'unset');
      q('.vc-flags').hidden = true;
      return;
    }
    q('.vc-title').textContent = `Group verification — ${group.label}`;
    const items = itemsInGroup(group.id);
    const v = verifyGroup(group, items);
    const exp = v.expected;

    const expPiecesTxt = exp?.pieces != null ? exp.pieces : '—';
    setRow(root, 'pieces', `${v.actual.pieces} / ${expPiecesTxt}`, v.pieceStatus);

    const wUnit = session.weightUnit;
    const actualW = round(fromCanonWeight(v.actual.weight, wUnit));
    const expW = exp?.weight != null ? round(fromCanonWeight(exp.weight, wUnit)) : '—';
    setRow(root, 'weight', `${actualW} / ${expW} ${wUnit}`, v.weightStatus);

    setRow(root, 'volume', formatVolume(v.actual.volumeIn3, session.volumeUnit), 'neutral');
    const volumeFt3 = v.actual.volumeIn3 / 1728; // pcf is a fixed imperial freight-class metric — not display-unit dependent
    const pcf = volumeFt3 > 0 ? v.actual.weight / volumeFt3 : 0;
    setRow(root, 'density', `${round(pcf)} pcf`, v.densityFlags.length ? 'over' : 'neutral');

    const flags = q('.vc-flags');
    if (v.densityFlags.length) {
      const names = v.densityFlags.map(f => {
        const it = state.items.get(f.id);
        return `${it?.description || f.id} (${round(f.pcf)} pcf)`;
      });
      flags.textContent = `⚠ Implausible density — check dimensions: ${names.join(', ')}`;
      flags.hidden = false;
    } else {
      flags.hidden = true;
    }
  }

  // Repaint on any relevant change.
  subscribe((evt) => {
    if (evt.type === 'state:load') syncExpectedInputs();
    if (['item:add', 'item:update', 'group:add', 'group:rename', 'group:color', 'state:load'].includes(evt.type)) render();
  });
  onSession((evt) => {
    if (evt.type === 'group:active') syncExpectedInputs();
    if (evt.type === 'units:change') syncExpectedInputs();
    render();
  });

  syncExpectedInputs();
  render();
}

function setRow(root, key, text, status) {
  const row = root.querySelector(`.row[data-k="${key}"]`);
  row.querySelector('dd').textContent = text;
  row.dataset.status = status;
}
function round(n) { return Math.round(n * 100) / 100; }
