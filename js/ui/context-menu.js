// ui/context-menu.js — one reusable right-click menu for the whole app. It is DUMB: the
// caller passes items and their action callbacks; the menu knows nothing about cargo. Each
// surface (canvas, staging, manifest…) builds its own item list from what was clicked and
// wires the actions to existing state mutators, so the menu can never reach an illegal state.
//
// Behaviour: absolutely-positioned list that flips near the viewport edges so it never clips,
// and closes on outside-click / Esc / scroll / window blur / another open. Only one menu is
// ever open at a time. Pure DOM — no deps, no timers beyond a deferred outside-click bind.

let open = null; // the currently-open menu element, or null

/** @typedef {{label?:string, action?:Function, disabled?:boolean, danger?:boolean, sep?:boolean, header?:string}} CtxItem */

export function closeContextMenu() {
  if (!open) return;
  open.remove();
  open = null;
  window.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', closeContextMenu);
  document.removeEventListener('scroll', closeContextMenu, true);
}

function onOutside(e) { if (open && !open.contains(e.target)) closeContextMenu(); }
function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); closeContextMenu(); } }

/**
 * Open a context menu at viewport coordinates (x, y).
 * @param {number} x @param {number} y
 * @param {CtxItem[]} items  separators are `{sep:true}`; the rest need {label, action}
 * @returns {HTMLElement} the menu element
 */
export function openContextMenu(x, y, items) {
  closeContextMenu();
  const el = document.createElement('div');
  el.className = 'ctx-menu';
  el.setAttribute('role', 'menu');
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'ctx-sep'; el.appendChild(s); continue; }
    if (it.header) { const h = document.createElement('div'); h.className = 'ctx-header'; h.textContent = it.header; el.appendChild(h); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctx-item' + (it.danger ? ' ctx-danger' : '');
    b.textContent = it.label;
    b.setAttribute('role', 'menuitem');
    if (it.disabled) b.disabled = true;
    else b.addEventListener('click', () => { closeContextMenu(); it.action?.(); });
    el.appendChild(b);
  }
  // Measure hidden, then place — flipping in from any edge we'd overflow.
  el.style.position = 'fixed'; el.style.left = '0'; el.style.top = '0'; el.style.visibility = 'hidden';
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  const px = x + r.width > vw - 4 ? Math.max(4, vw - r.width - 4) : x;
  const py = y + r.height > vh - 4 ? Math.max(4, vh - r.height - 4) : y;
  el.style.left = px + 'px'; el.style.top = py + 'px'; el.style.visibility = 'visible';
  open = el;
  // Defer the outside-click bind so the same gesture that opened the menu doesn't close it.
  setTimeout(() => {
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', closeContextMenu);
    document.addEventListener('scroll', closeContextMenu, true);
  }, 0);
  return el;
}
