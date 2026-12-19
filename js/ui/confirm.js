// ui/confirm.js — one reusable acknowledgement modal. Promise-based: resolves true on confirm,
// false on cancel / Esc / backdrop click. Deliberately minimal — the caller passes the message and
// an optional reassurance subline (e.g. the reversibility note the cargo-lifecycle ship/unship flow
// requires) plus the confirm button label. Only one is ever open; opening a second closes the first.

let openEl = null;

/**
 * @param {{title?:string, message:string, note?:string, confirmLabel?:string, danger?:boolean}} opts
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title = '', message, note = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    if (openEl) { openEl.remove(); openEl = null; }
    const back = document.createElement('div');
    back.className = 'cfm-back';
    back.innerHTML = `<div class="cfm-card" role="alertdialog" aria-modal="true">
      ${title ? `<h3 class="cfm-title">${esc(title)}</h3>` : ''}
      <p class="cfm-msg">${esc(message)}</p>
      ${note ? `<p class="cfm-note">${esc(note)}</p>` : ''}
      <div class="cfm-actions">
        <button type="button" class="cfm-cancel">Cancel</button>
        <button type="button" class="cfm-ok${danger ? ' cfm-danger' : ''}">${esc(confirmLabel)}</button>
      </div>
    </div>`;
    document.body.appendChild(back);
    openEl = back;

    const done = (val) => {
      window.removeEventListener('keydown', onKey, true);
      back.remove(); if (openEl === back) openEl = null;
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
    };
    back.querySelector('.cfm-ok').addEventListener('click', () => done(true));
    back.querySelector('.cfm-cancel').addEventListener('click', () => done(false));
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(false); });
    window.addEventListener('keydown', onKey, true);
    back.querySelector('.cfm-ok').focus();
  });
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
