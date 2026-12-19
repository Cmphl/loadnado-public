// ui/label-order.js — the "Label order" dialog. Drag to reorder which identity field (Group /
// Sub-group / Description) is the PRIMARY label, independently per surface (2D view, 3D view, load
// report, groupings). Writes through setLabelOrder, which stores the order in the plan (per save file)
// and emits a state event so every view re-renders live.

import { LABEL_FIELDS, LABEL_SECTIONS, getLabelOrder } from '../core/labels.js';
import { setLabelOrder } from '../core/state.js';

const FIELD_LABEL = Object.fromEntries(LABEL_FIELDS.map((f) => [f.key, f.label]));
const rankName = (i) => (i === 0 ? 'primary' : i === 1 ? 'secondary' : 'tertiary');
let host = null;

export function mountLabelDialog(root) {
  host = root;
  root.innerHTML = '';

  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() { root.innerHTML = ''; window.removeEventListener('keydown', onKey); }

  function chip(k, i) {
    return `<li class="lo-chip" draggable="true" data-k="${k}"><span class="lo-grip">⋮⋮</span><span class="lo-name">${FIELD_LABEL[k]}</span><span class="lo-rank">${rankName(i)}</span></li>`;
  }
  function sectionHtml(s) {
    const order = getLabelOrder(s.key);
    return `<div class="lo-sec"><div class="lo-sec-h">${s.label}<span class="lo-sec-hint">${s.hint}</span></div>`
      + `<ul class="lo-list" data-sec="${s.key}">${order.map((k, i) => chip(k, i)).join('')}</ul></div>`;
  }

  function open() {
    root.innerHTML = `<div class="lo-back"><div class="lo-card">
      <h3 class="lo-title">Label order</h3>
      <p class="lo-sub">Drag to set which identity field shows first in each view. Views show the primary label (and the next one where there's room). Saved with this plan.</p>
      <div class="lo-secs">${LABEL_SECTIONS.map(sectionHtml).join('')}</div>
      <div class="lo-actions"><button type="button" class="lo-close">Done</button></div>
    </div></div>`;
    for (const s of LABEL_SECTIONS) wire(root.querySelector(`.lo-list[data-sec="${s.key}"]`), s.key);
    root.querySelector('.lo-close').addEventListener('click', close);
    root.querySelector('.lo-back').addEventListener('mousedown', (e) => { if (e.target.classList.contains('lo-back')) close(); });
    window.addEventListener('keydown', onKey);
  }

  // Native drag-reorder within one section's list; commit the new order on every drop.
  function wire(ul, sec) {
    if (!ul) return;
    let dragEl = null;
    const afterEl = (y) => [...ul.querySelectorAll('.lo-chip:not(.lo-dragging)')].reduce((closest, child) => {
      const box = child.getBoundingClientRect(); const off = y - box.top - box.height / 2;
      return (off < 0 && off > closest.offset) ? { offset: off, element: child } : closest;
    }, { offset: -Infinity, element: null }).element;
    ul.addEventListener('dragstart', (e) => { const li = e.target.closest('.lo-chip'); if (!li) return; dragEl = li; li.classList.add('lo-dragging'); e.dataTransfer.effectAllowed = 'move'; });
    ul.addEventListener('dragend', () => { if (dragEl) dragEl.classList.remove('lo-dragging'); dragEl = null; });
    ul.addEventListener('dragover', (e) => { e.preventDefault(); if (!dragEl) return; const a = afterEl(e.clientY); if (a == null) ul.appendChild(dragEl); else ul.insertBefore(dragEl, a); });
    ul.addEventListener('drop', (e) => {
      e.preventDefault();
      const order = [...ul.querySelectorAll('.lo-chip')].map((li) => li.dataset.k);
      setLabelOrder(sec, order); // persists + live-updates every view
      [...ul.querySelectorAll('.lo-chip .lo-rank')].forEach((r, i) => { r.textContent = rankName(i); });
    });
  }

  root.__open = open;
  return { open };
}

/** Open the label-order dialog (from the header). */
export function openLabelDialog() { return host && host.__open ? (host.__open(), true) : false; }
