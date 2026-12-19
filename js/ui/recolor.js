// ui/recolor.js — Surface 4: the recolor editor (a popover, opened by "Recolor…" in the group menu).
// COSMETIC ONLY: recoloring a SUBSET writes a shared subsetId + colour override onto the selected
// pieces (they stay full members of the parent group; the collapsed row still shows ONE group swatch —
// the subset shows only on expand). subsetId is a visual address, never a grouping tier or a handling
// attribute (docs/BACKLOG.md). Nothing is written until "Apply and close"; "Discard changes and close"
// reverts by writing nothing. Runs inside the reusable focus-mode shell (target auto-expands, other
// groups dim + go non-interactive, exit is explicit only).
//
// Multi-select is press-and-DRAG the left button across the piece ROWS in the editor's list (a marquee
// over rows — never the canvas): mousedown a row and drag over rows to select that contiguous range;
// Ctrl/Cmd-click toggles a single row (non-contiguous). HATCH is intentionally NOT editable for now
// (kept low-priority in docs/BACKLOG.md) — a subset takes the group's hatch and only its hue changes.

import { state, setGroupColor, updateItem, resolveCargoState } from '../core/state.js';
import { paintSwatch } from './hatch.js';
import { primaryLabel } from '../core/labels.js';
import { openFocusEditor } from './focus-mode.js';
import { setListFocus, isOnPallet } from './manifest-table.js';

const HUES = ['#2f6fb0', '#1f8f8f', '#3f8f52', '#e07b39', '#c9506a', '#8a4fb0', '#b0742f', '#55606e'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pieceRef = (it, g) => it.provenance?.consignmentRef || it.provenance?.consolidationRef || primaryLabel('groups', it, g) || it.description || '—';

export function openRecolor(groupId) {
  const g = state.groups.get(groupId);
  if (!g) return;
  const items = [...state.items.values()].filter((i) => i.groupId === groupId);
  const defColor = g.color, groupHatch = g.hatch || 'diag';
  const w = { color: defColor, scope: 'all', selection: new Set(), reset: false }; // nothing writes until Apply
  let dragging = false, dragAnchor = -1, tblEl = null, render = null;
  const onUp = () => { if (!dragging) return; dragging = false; refreshScope(); };
  document.addEventListener('mouseup', onUp);

  function apply() {
    if (w.reset) {
      for (const it of items) if (it.subsetId) updateItem(it.id, { subsetId: null, subsetColor: null, subsetHatch: null });
      setGroupColor(groupId, w.color); // hue back to the systematic group colour
      return;
    }
    if (w.scope === 'all') { setGroupColor(groupId, w.color); return; }
    const ids = [...w.selection];
    if (!ids.length) return;
    const sid = 'sub_' + groupId + '_' + ids.length + '_' + Math.random().toString(36).slice(2, 7);
    for (const id of ids) updateItem(id, { subsetId: sid, subsetColor: w.color }); // colour only; hatch stays the group's
  }

  const isCustom = () => w.reset ? false : (w.scope === 'selected' ? w.selection.size > 0 : w.color !== defColor);

  // Paint selection state directly during a drag (no full re-render, so dragging stays smooth).
  function paintSelection() {
    if (!tblEl) return;
    for (const r of tblEl.querySelectorAll('.rc-pr')) {
      const on = w.selection.has(r.dataset.id);
      r.classList.toggle('sel', on);
      r.querySelector('.rc-cb').textContent = on ? '✓' : '';
    }
  }
  function refreshScope() { render(); } // sync scope toggle + counts + custom flag after a drag/click

  function build(body) {
    body.classList.add('rc-body');
    render = () => {
      body.innerHTML = '';

      // hue
      const hueRow = section('Hue', 'tier-1 identity');
      const hues = document.createElement('div'); hues.className = 'rc-hues';
      for (const c of HUES) {
        const s = document.createElement('button'); s.type = 'button'; s.className = 'rc-hue' + (c === w.color ? ' pick' : '');
        s.style.background = c; s.title = c;
        s.addEventListener('click', () => { w.color = c; w.reset = false; render(); });
        hues.appendChild(s);
      }
      const custom = document.createElement('input'); custom.type = 'color'; custom.className = 'rc-hue rc-hue-custom';
      custom.value = /^#[0-9a-f]{6}$/i.test(w.color) ? w.color : '#2f6fb0'; custom.title = 'Custom hue';
      custom.addEventListener('input', () => { w.color = custom.value; w.reset = false; render(); });
      hues.appendChild(custom);
      hueRow.appendChild(hues); body.appendChild(hueRow);

      // preview + custom flag + reset (hatch is fixed to the group's — not editable, see BACKLOG)
      const prev = document.createElement('div'); prev.className = 'rc-preview';
      const pv = document.createElement('span'); paintSwatch(pv, { color: w.color, hatch: groupHatch }, 40); pv.classList.add('rc-pv');
      const ptxt = document.createElement('div'); ptxt.className = 'rc-pv-txt';
      ptxt.innerHTML = `<b>Live preview</b>${isCustom() ? '<span class="rc-custom" title="Diverged from the systematic group hue">custom</span>' : '<span class="rc-auto">systematic</span>'}`;
      const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'rc-reset'; reset.textContent = 'Reset to default';
      reset.addEventListener('click', () => { w.color = defColor; w.scope = 'all'; w.selection.clear(); w.reset = true; render(); });
      prev.append(pv, ptxt, reset); body.appendChild(prev);

      // scope
      const scopeRow = section('Apply to', '');
      const seg = document.createElement('div'); seg.className = 'rc-scope';
      const bAll = document.createElement('button'); bAll.type = 'button'; bAll.className = 'rc-seg' + (w.scope === 'all' ? ' on' : ''); bAll.textContent = `All pieces (${items.length})`;
      const bSel = document.createElement('button'); bSel.type = 'button'; bSel.className = 'rc-seg' + (w.scope === 'selected' ? ' on' : ''); bSel.textContent = `Selected (${w.selection.size})`;
      bAll.addEventListener('click', () => { w.scope = 'all'; w.reset = false; render(); });
      bSel.addEventListener('click', () => { w.scope = 'selected'; w.reset = false; render(); });
      seg.append(bAll, bSel); scopeRow.appendChild(seg); body.appendChild(scopeRow);

      const hint = document.createElement('div'); hint.className = 'rc-drag-hint'; hint.textContent = 'Press and drag over the rows to select · Ctrl-click toggles one';
      body.appendChild(hint);

      // piece table — press-and-drag over ROWS to marquee-select (never the canvas)
      const tbl = document.createElement('div'); tbl.className = 'rc-tbl'; tblEl = tbl;
      items.forEach((it, i) => {
        const lc = resolveCargoState(it, state.placements.get(it.id));
        const r = document.createElement('div'); r.className = 'rc-pr' + (w.selection.has(it.id) ? ' sel' : ''); r.dataset.id = it.id; r.dataset.index = i;
        r.innerHTML = `<span class="rc-cb">${w.selection.has(it.id) ? '✓' : ''}</span>`
          + `<span class="rc-po">${esc(pieceRef(it, g))}</span><span class="rc-st">${esc(lc === 'on-trailer' ? (isOnPallet(it) ? 'pallet' : 'trailer') : lc)}</span>`;
        r.addEventListener('mousedown', (e) => {
          e.preventDefault(); w.scope = 'selected'; w.reset = false;
          if (e.ctrlKey || e.metaKey) { // toggle one (non-contiguous)
            w.selection.has(it.id) ? w.selection.delete(it.id) : w.selection.add(it.id);
            dragging = false; paintSelection();
          } else { // start a drag-range anchored here
            dragging = true; dragAnchor = i; w.selection = new Set([it.id]); paintSelection();
          }
        });
        r.addEventListener('mouseenter', () => {
          if (!dragging) return;
          const [a, b] = [dragAnchor, i].sort((x, y) => x - y);
          w.selection = new Set(items.slice(a, b + 1).map((x) => x.id)); // contiguous range under the drag
          paintSelection();
        });
        tbl.appendChild(r);
      });
      body.appendChild(tbl);
    };
    render();

    function section(label, hintTxt) {
      const d = document.createElement('div'); d.className = 'rc-row';
      d.innerHTML = `<div class="rc-lbl">${esc(label)}${hintTxt ? ` <span class="rc-hint">${esc(hintTxt)}</span>` : ''}</div>`;
      return d;
    }
  }

  // Open last — after every helper (apply/isCustom/paintSelection/build) is initialized, since the
  // focus shell synchronously runs build()→render() during this call.
  openFocusEditor({
    title: 'Recolor',
    subtitle: `${g.label} · ${items.length} pc`,
    onEnter: () => setListFocus(groupId),
    onExit: () => { setListFocus(null); document.removeEventListener('mouseup', onUp); },
    onApply: apply,
    build,
  });
}
