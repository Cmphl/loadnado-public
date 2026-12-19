// ui/bulk-edit.js — edit MANY CargoItems at once. Opened from the Groups dock: a real group's
// "Edit N pieces…" menu item, or the Ungrouped bucket's own header menu (which has no group object to
// hang Rename/Recolor/Export off, so this is the one action it gets). Generalizes recolor.js's
// marquee/ctrl-click multi-select shell (Apply to: All / Selected) from "just a colour" to an arbitrary
// field patch — same UI mechanics, different payload.
//
// EXPLICIT PER-FIELD APPLY, not a blind whole-form patch: unlike the single-piece edit dialog (which
// diffs one item's before/after), a bulk edit has N pieces with potentially N different starting
// values — there's no single "did this change" comparison to lean on. Each field carries its own
// "Apply this field" checkbox; only checked fields are written, so leaving a field untouched can never
// silently stamp some N-piece-editor default over pieces that didn't need it.
//
// Deliberately excludes dims/weight/description: those are per-piece measured facts, not something
// you'd usually want to blanket-overwrite across a selection of possibly-different pieces. The single
// edit dialog stays the place for those. Group assignment is included specifically because it's the
// escape hatch out of "ungrouped" — and once a piece has a real group, its own Recolor… becomes
// reachable, so this doesn't need its own colour field.

import { state, updateItem, resolveCargoState } from '../core/state.js';
import { resolveGroup } from './commit.js';
import { revalidatePlacements } from './edit-dialog.js';
import { primaryLabel } from '../core/labels.js';
import { openFocusEditor } from './focus-mode.js';
import { setListFocus, isOnPallet } from './manifest-table.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pieceRef = (it) => it.provenance?.consignmentRef || it.provenance?.consolidationRef || primaryLabel('groups', it, it.groupId ? state.groups.get(it.groupId) : null) || it.description || '—';
const stLabel = (it) => {
  const lc = resolveCargoState(it, state.placements.get(it.id));
  return lc === 'on-trailer' ? (isOnPallet(it) ? 'pallet' : 'trailer') : lc;
};

/**
 * @param {import('../core/model.js').CargoItem[]} items  the addressable pool (a group's pieces, or
 *   the Ungrouped set) — "All"/"Selected" scope is chosen inside the editor, same as recolor.js.
 * @param {{title?:string, subtitle?:string, groupId?:string|null, onEnter?:()=>void, onExit?:()=>void}} [opts]
 */
export function openBulkEdit(items, opts = {}) {
  if (!items?.length) return;
  const w = {
    scope: 'all', selection: new Set(),
    apply: { group: false, kind: false, bears: false, stack: false, upright: false },
    tier1: '', tier2: '', kind: 'other', bearsLoad: true, maxWeightOnTop: '', canBeStacked: true, keepUpright: true,
  };
  let dragging = false, dragAnchor = -1, tblEl = null, render = null;
  const onUp = () => { if (!dragging) return; dragging = false; render(); };
  document.addEventListener('mouseup', onUp);

  function targets() {
    return w.scope === 'all' ? items : items.filter((it) => w.selection.has(it.id));
  }

  function apply() {
    const ids = targets().map((it) => it.id);
    if (!ids.length) return;
    const patch = {};
    // resolveGroup is keyed by tier2 (Sub-group) alone — a user who fills in ONLY tier1 ("Group",
    // the field that reads as primary since it's first and enabled by default) and leaves Sub-group
    // blank would otherwise get a silent no-op: label='' -> resolveGroup returns null -> groupId
    // stays null, with no error and no visible change. Fall back to tier1 as the label, same as
    // import-panel.js's commitReview already does — either field alone is enough to create a group.
    if (w.apply.group) { const t1 = w.tier1.trim(), t2 = w.tier2.trim(); patch.groupId = resolveGroup(t2 || t1, t1)?.id ?? null; }
    if (w.apply.kind) patch.kind = w.kind;
    if (w.apply.bears) { patch.bearsLoad = w.bearsLoad; patch.maxWeightOnTop = w.bearsLoad && w.maxWeightOnTop !== '' ? Math.max(0, parseFloat(w.maxWeightOnTop) || 0) : null; }
    if (w.apply.stack) patch.canBeStacked = w.canBeStacked;
    if (w.apply.upright) patch.keepUpright = w.keepUpright;
    if (!Object.keys(patch).length) return;
    for (const id of ids) {
      const it = state.items.get(id);
      // Converting a crate/pallet INTO a carton releases "right side up". That flag is forced true by
      // the crate kind — never chosen — and leaving it set yields a carton that silently refuses to
      // tip (T/Y are gated on it). Skipped when the user set the upright field explicitly in this
      // same edit: an express choice always beats the automatic release.
      const releasesUpright = w.apply.kind && w.kind === 'carton' && !w.apply.upright && it && it.kind !== 'carton';
      updateItem(id, releasesUpright ? { ...patch, keepUpright: false } : patch);
    }
    revalidatePlacements(new Set(ids));
  }

  function paintSelection() {
    if (!tblEl) return;
    for (const r of tblEl.querySelectorAll('.rc-pr')) {
      const on = w.selection.has(r.dataset.id);
      r.classList.toggle('sel', on);
      r.querySelector('.rc-cb').textContent = on ? '✓' : '';
    }
  }

  function build(body) {
    body.classList.add('bx-body');
    render = () => {
      body.innerHTML = '';

      // scope
      const scopeRow = section('Apply to', '');
      const seg = document.createElement('div'); seg.className = 'rc-scope';
      const bAll = document.createElement('button'); bAll.type = 'button'; bAll.className = 'rc-seg' + (w.scope === 'all' ? ' on' : ''); bAll.textContent = `All pieces (${items.length})`;
      const bSel = document.createElement('button'); bSel.type = 'button'; bSel.className = 'rc-seg' + (w.scope === 'selected' ? ' on' : ''); bSel.textContent = `Selected (${w.selection.size})`;
      bAll.addEventListener('click', () => { w.scope = 'all'; render(); });
      bSel.addEventListener('click', () => { w.scope = 'selected'; render(); });
      seg.append(bAll, bSel); scopeRow.appendChild(seg); body.appendChild(scopeRow);

      const hint = document.createElement('div'); hint.className = 'rc-drag-hint'; hint.textContent = 'Press and drag over the rows to select · Ctrl-click toggles one';
      body.appendChild(hint);

      const tbl = document.createElement('div'); tbl.className = 'rc-tbl'; tblEl = tbl;
      items.forEach((it, i) => {
        const r = document.createElement('div'); r.className = 'rc-pr' + (w.selection.has(it.id) ? ' sel' : ''); r.dataset.id = it.id; r.dataset.index = i;
        r.innerHTML = `<span class="rc-cb">${w.selection.has(it.id) ? '✓' : ''}</span>`
          + `<span class="rc-po">${esc(pieceRef(it))}</span><span class="rc-st">${esc(stLabel(it))}</span>`;
        r.addEventListener('mousedown', (e) => {
          e.preventDefault(); w.scope = 'selected';
          if (e.ctrlKey || e.metaKey) {
            w.selection.has(it.id) ? w.selection.delete(it.id) : w.selection.add(it.id);
            dragging = false; paintSelection();
          } else {
            dragging = true; dragAnchor = i; w.selection = new Set([it.id]); paintSelection();
          }
        });
        r.addEventListener('mouseenter', () => {
          if (!dragging) return;
          const [a, b] = [dragAnchor, i].sort((x, y) => x - y);
          w.selection = new Set(items.slice(a, b + 1).map((x) => x.id));
          paintSelection();
        });
        tbl.appendChild(r);
      });
      body.appendChild(tbl);

      // --- fields: each gated by its own "apply this field" checkbox ---
      const prof = state.groupingProfile || {};
      const fieldsWrap = document.createElement('div'); fieldsWrap.className = 'bx-fields';

      fieldsWrap.appendChild(fieldRow('group', `Set ${prof.tier1Enabled !== false ? (prof.tier1Label || 'Group') + ' / ' : ''}${prof.tier2Label || 'Sub-group'}`, () => {
        const wrap = document.createElement('div'); wrap.className = 'bx-f-inputs';
        if (prof.tier1Enabled !== false) {
          const t1 = document.createElement('input'); t1.type = 'text'; t1.placeholder = prof.tier1Label || 'Group'; t1.value = w.tier1;
          t1.addEventListener('input', () => { w.tier1 = t1.value; w.apply.group = true; syncChecks(); });
          wrap.appendChild(t1);
        }
        const t2 = document.createElement('input'); t2.type = 'text'; t2.placeholder = prof.tier2Label || 'Sub-group'; t2.value = w.tier2;
        t2.addEventListener('input', () => { w.tier2 = t2.value; w.apply.group = true; syncChecks(); });
        wrap.appendChild(t2);
        return wrap;
      }));

      fieldsWrap.appendChild(fieldRow('kind', 'Set cargo type', () => {
        const wrap = document.createElement('div'); wrap.className = 'bx-pill-toggle';
        for (const [val, label] of [['other', 'Crate / pallet-ready'], ['carton', 'Carton']]) {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'bx-pill' + (w.kind === val ? ' active' : ''); b.textContent = label;
          b.addEventListener('click', () => { w.kind = val; w.apply.kind = true; render(); });
          wrap.appendChild(b);
        }
        return wrap;
      }));

      fieldsWrap.appendChild(fieldRow('bears', 'Set bears-load / max weight on top', () => {
        const wrap = document.createElement('div'); wrap.className = 'bx-f-inputs';
        const cb = document.createElement('label'); cb.className = 'bx-inline-cb';
        const bearsInput = document.createElement('input'); bearsInput.type = 'checkbox'; bearsInput.checked = w.bearsLoad;
        bearsInput.addEventListener('change', () => { w.bearsLoad = bearsInput.checked; w.apply.bears = true; render(); });
        cb.append(bearsInput, document.createTextNode(' Bears load'));
        const maxWt = document.createElement('input'); maxWt.type = 'number'; maxWt.step = 'any'; maxWt.placeholder = 'Max wt on top'; maxWt.value = w.maxWeightOnTop; maxWt.disabled = !w.bearsLoad;
        maxWt.addEventListener('input', () => { w.maxWeightOnTop = maxWt.value; w.apply.bears = true; syncChecks(); });
        wrap.append(cb, maxWt);
        return wrap;
      }));

      fieldsWrap.appendChild(fieldRow('stack', 'Set can-be-stacked', () => {
        const cb = document.createElement('label'); cb.className = 'bx-inline-cb';
        const inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = w.canBeStacked;
        inp.addEventListener('change', () => { w.canBeStacked = inp.checked; w.apply.stack = true; render(); });
        cb.append(inp, document.createTextNode(' Can be stacked'));
        return cb;
      }));

      fieldsWrap.appendChild(fieldRow('upright', 'Set right-side-up (no tip)', () => {
        const cb = document.createElement('label'); cb.className = 'bx-inline-cb';
        const inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = w.keepUpright;
        inp.addEventListener('change', () => { w.keepUpright = inp.checked; w.apply.upright = true; render(); });
        cb.append(inp, document.createTextNode(' Right side up (no tip)'));
        return cb;
      }));

      body.appendChild(fieldsWrap);

      // Text/number inputs mark their field "to apply" without a full re-render (typing would lose
      // focus/caret otherwise) — so this also has to flip the row's highlight class by hand, not just
      // the checkbox, or the row silently applies without ever visually confirming it.
      function syncChecks() {
        for (const k of Object.keys(w.apply)) {
          const ck = fieldsWrap.querySelector(`.bx-f-ck[data-k="${k}"]`); if (ck) ck.checked = w.apply[k];
          const row = ck?.closest('.bx-f-row'); if (row) row.classList.toggle('bx-f-on', w.apply[k]);
        }
      }

      function fieldRow(key, label, buildInput) {
        const row = document.createElement('div'); row.className = 'bx-f-row' + (w.apply[key] ? ' bx-f-on' : '');
        const head = document.createElement('label'); head.className = 'bx-f-head';
        const ck = document.createElement('input'); ck.type = 'checkbox'; ck.className = 'bx-f-ck'; ck.dataset.k = key; ck.checked = w.apply[key];
        ck.addEventListener('change', () => { w.apply[key] = ck.checked; render(); });
        head.append(ck, document.createTextNode(' ' + label));
        row.appendChild(head);
        row.appendChild(buildInput());
        return row;
      }
    };
    render();

    function section(label, hintTxt) {
      const d = document.createElement('div'); d.className = 'rc-row';
      d.innerHTML = `<div class="rc-lbl">${esc(label)}${hintTxt ? ` <span class="rc-hint">${esc(hintTxt)}</span>` : ''}</div>`;
      return d;
    }
  }

  openFocusEditor({
    title: opts.title || 'Edit cargo',
    subtitle: opts.subtitle || `${items.length} pc`,
    onEnter: () => { opts.onEnter?.(); if (opts.groupId) setListFocus(opts.groupId); },
    onExit: () => { setListFocus(null); document.removeEventListener('mouseup', onUp); opts.onExit?.(); },
    onApply: apply,
    build,
  });
}
