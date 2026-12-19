// ui/history.js — change-timeline table with undo/redo, category filters + search, and an expand-to-
// window control. View-only: it reads the timeline from core/history.js and calls its undo/redo/jumpTo.
// Newest change on top. Clicking a row jumps the plan to that change's state WITHOUT discarding the
// newer rows — they stay listed (dimmed, "ahead") and stay redoable. The current position is highlighted.
//
// The SHELL (head, filter pills, search) is built once; only the list body re-renders on updates, so
// typing in the search box survives a state change. Filtering is view-only (never mutates the timeline).

import { subscribeHistory, historyList, undo, redo, jumpTo, canUndo, canRedo, HISTORY_CATEGORIES } from '../core/history.js';

const fmtTime = (ms) => { const d = new Date(ms); return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CAT_LABEL = { cargo: 'Cargo', placement: 'Placement', groups: 'Groups', lifecycle: 'Lifecycle', equipment: 'Equipment' };
// Fallback: entries recorded before categories existed (or restored from an older saved plan) carry no
// category — derive it from the label so the filter pills still work on legacy/restored history.
const LABEL_CAT = {
  'Add cargo': 'cargo', 'Edit cargo': 'cargo', 'Delete cargo': 'cargo', 'Import cargo': 'cargo',
  'Move / place piece': 'placement', 'Remove from truck': 'placement', 'Auto-pack': 'placement',
  'Add group': 'groups', 'Recolor group': 'groups', 'Rename group': 'groups', 'Delete group': 'groups', 'Palletize': 'groups',
  'Ship': 'lifecycle', 'Unship': 'lifecycle', 'Move to standby': 'lifecycle', 'Return to staging': 'lifecycle',
  'Add trailer': 'equipment', 'Remove trailer': 'equipment', 'Change margins': 'equipment', 'Rename trailer': 'equipment',
};
const catOf = (r) => r.category || LABEL_CAT[r.label] || 'cargo';

export function mountHistory(root) {
  let activeCat = 'all';   // 'all' | one of HISTORY_CATEGORIES
  let query = '';          // search text (matches label + detail)
  let modal = null, placeholder = null;

  // --- static shell (built once) ---
  const pills = ['all', ...HISTORY_CATEGORIES]
    .map((c) => `<button type="button" class="hist-pill${c === 'all' ? ' active' : ''}" data-cat="${c}">${c === 'all' ? 'All' : CAT_LABEL[c]}</button>`)
    .join('');
  root.innerHTML = `
    <div class="hist-head">
      <h3 class="hist-title">History</h3>
      <span class="hist-btns">
        <button type="button" class="hist-undo" title="Undo (Ctrl+Z)">↶ Undo</button>
        <button type="button" class="hist-redo" title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
        <button type="button" class="hist-expand" title="Open history in a large window">⤢ Expand</button>
      </span>
    </div>
    <div class="hist-filters">${pills}</div>
    <input type="search" class="hist-search" placeholder="Search groups, trailers, cargo…" autocomplete="off" spellcheck="false">
    <div class="hist-scroll"></div>`;

  const scroll = root.querySelector('.hist-scroll');
  const undoBtn = root.querySelector('.hist-undo');
  const redoBtn = root.querySelector('.hist-redo');
  const searchEl = root.querySelector('.hist-search');
  const expandBtn = root.querySelector('.hist-expand');

  // --- list body (re-rendered on every timeline change or filter change) ---
  function renderList() {
    undoBtn.disabled = !canUndo();
    redoBtn.disabled = !canRedo();
    const q = query.trim().toLowerCase();
    const all = historyList();
    const rows = all.filter((r) =>
      (activeCat === 'all' || catOf(r) === activeCat) &&
      (!q || r.label.toLowerCase().includes(q) || (r.detail || '').toLowerCase().includes(q)));

    if (!all.length) { scroll.innerHTML = '<p class="hist-empty">No changes yet.</p>'; return; }
    if (!rows.length) { scroll.innerHTML = '<p class="hist-empty">No matches for this filter/search.</p>'; return; }

    const table = document.createElement('table');
    table.className = 'hist-table';
    table.innerHTML = '<tbody></tbody>';
    const body = table.querySelector('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      tr.className = 'hist-row' + (r.current ? ' hist-current' : '') + (r.ahead ? ' hist-ahead' : '');
      tr.title = r.ahead ? 'Redo up to this change' : 'Jump the plan to this change';
      const rc = catOf(r); const cat = `<span class="hist-cat hist-cat-${rc}">${CAT_LABEL[rc] || rc}</span>`;
      const detail = r.detail ? ` <span class="hist-detail">— ${esc(r.detail)}</span>` : '';
      tr.innerHTML = `<td class="hist-when">${fmtTime(r.at)}</td>`
        + `<td class="hist-what">${cat}<span class="hist-label">${esc(r.label)}</span>${detail}</td>`;
      tr.addEventListener('click', () => jumpTo(r.target)); // navigate to this change's state; keep the rest
      body.appendChild(tr);
    }
    scroll.innerHTML = '';
    scroll.appendChild(table);
  }

  // --- wiring ---
  undoBtn.addEventListener('click', () => undo());
  redoBtn.addEventListener('click', () => redo());
  root.querySelector('.hist-filters').addEventListener('click', (e) => {
    const b = e.target.closest('.hist-pill'); if (!b) return;
    activeCat = b.dataset.cat;
    root.querySelectorAll('.hist-pill').forEach((p) => p.classList.toggle('active', p === b));
    renderList();
  });
  searchEl.addEventListener('input', () => { query = searchEl.value; renderList(); });

  // Expand → portal #history into a near-fullscreen modal (same pattern as the importer). Esc / backdrop
  // click returns it to the sidebar. Reuses the importer's modal shell classes for a consistent look.
  const onModalKey = (e) => { if (e.key === 'Escape' && modal) collapse(); };
  function expand() {
    if (modal) return;
    placeholder = document.createComment('history-slot');
    root.parentNode.insertBefore(placeholder, root);
    modal = document.createElement('div'); modal.className = 'imp-modal-back';
    const card = document.createElement('div'); card.className = 'imp-modal-card';
    modal.appendChild(card); card.appendChild(root);
    document.body.appendChild(modal);
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) collapse(); });
    window.addEventListener('keydown', onModalKey);
    expandBtn.textContent = '⤡ Close window'; expandBtn.title = 'Return history to the sidebar (Esc)';
    root.classList.add('hist-expanded');
  }
  function collapse() {
    if (!modal) return;
    placeholder.parentNode.insertBefore(root, placeholder); placeholder.remove(); placeholder = null;
    modal.remove(); modal = null;
    window.removeEventListener('keydown', onModalKey);
    expandBtn.textContent = '⤢ Expand'; expandBtn.title = 'Open history in a large window';
    root.classList.remove('hist-expanded');
  }
  expandBtn.addEventListener('click', () => (modal ? collapse() : expand()));

  subscribeHistory(renderList);
  renderList();

  // Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) — skip while typing in a field.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
  });
}
