// ui/hotkeys.js — the app's ONE hotkey registry, plus the panel that views and remaps it.
//
// Before this module every shortcut was a hardcoded `if (e.key === 'r')` scattered across
// place-mode.js, canvas2d.js and history.js, with conflicts resolved by convention (an isPlacing()
// gate) rather than by any shared table. Nothing listed them, so nothing could display them and
// nothing could change them. Handlers now ask `matches(id, event)` instead of comparing a literal,
// which is what makes both remapping and the on-canvas legend possible at all.
//
// SCOPE (deliberate): only the single-letter ACTION keys are remappable — the ones people actually
// want to move. Escape, Backspace/Delete, the arrow nudges and undo/redo are listed for reference but
// fixed: Escape in particular is every dialog's close key, and rebinding it app-wide would break
// surfaces that have nothing to do with cargo.
//
// Persistence follows session.js's units precedent: one small dedicated localStorage key, loaded once
// at module init, written on change. Browser-wide, NOT part of a saved plan — a keymap is a property
// of the person using the app, not of the freight.

import { DIAG_CONTENTS } from './diagnostics-text.js';

const STORE = 'loadnado.hotkeys';

/** Remappable action keys. `def` is the factory binding; a single lowercase character. */
export const ACTIONS = Object.freeze([
  { id: 'place.enter', def: 'e', group: 'Rapid place', label: 'Load next piece / enter Rapid place',
    note: 'Ctrl/⌘ + this key toggles auto-replace' },
  { id: 'place.up',    def: 'w', group: 'Rapid place', label: 'Raise placement height' },
  { id: 'place.down',  def: 's', group: 'Rapid place', label: 'Lower placement height' },
  { id: 'rotate',      def: 'r', group: 'Placing & selected cargo', label: 'Rotate 90°' },
  { id: 'tipSide',     def: 't', group: 'Placing & selected cargo', label: 'Tip onto its SIDE (width becomes height)',
    note: 'Cartons only — never a pallet/crate or a “right side up” piece' },
  { id: 'tipEnd',      def: 'y', group: 'Placing & selected cargo', label: 'Tip onto its END (length becomes height)',
    note: 'Cartons only — the third resting face, which Tip-side alone can’t reach' },
]);

/** Shown in the panel for reference; not remappable (see SCOPE above). */
export const FIXED = Object.freeze([
  { keys: 'Esc',                 group: 'Rapid place', label: 'Exit Rapid place' },
  { keys: '← → ↑ ↓',             group: 'Placing & selected cargo', label: 'Nudge one grid step' },
  { keys: 'Backspace / Delete',  group: 'Placing & selected cargo', label: 'Return selected cargo to staging' },
  { keys: 'Ctrl/⌘ + Z',          group: 'Plan', label: 'Undo' },
  { keys: 'Ctrl/⌘ + Shift + Z',  group: 'Plan', label: 'Redo' },
  { keys: 'Ctrl/⌘ + Shift + D',  group: 'Plan', label: `Export a diagnostics file. ${DIAG_CONTENTS}` },
]);

const DEFAULTS = Object.fromEntries(ACTIONS.map((a) => [a.id, a.def]));
let map = { ...DEFAULTS };
try {
  const raw = localStorage.getItem(STORE);
  if (raw) {
    const saved = JSON.parse(raw);
    // Only accept ids we still ship and single-character bindings — a stale or hand-edited entry
    // must never be able to shadow a key the app no longer knows how to handle.
    for (const a of ACTIONS) if (typeof saved[a.id] === 'string' && saved[a.id].length === 1) map[a.id] = saved[a.id].toLowerCase();
  }
} catch { /* private mode / blocked storage → factory bindings */ }

const persist = () => { try { localStorage.setItem(STORE, JSON.stringify(map)); } catch { /* ignore */ } };

const listeners = new Set();
/** Subscribe to remaps — the E-mode legend re-renders from this so it can never show a stale key. */
export function onHotkeys(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = () => { for (const fn of listeners) { try { fn(); } catch { /* a bad listener can't break a remap */ } } };

/** Current binding for an action id (lowercase single char). */
export const keyOf = (id) => map[id] || DEFAULTS[id];
/** Display form — uppercase, for legends and the panel. */
export const keyLabel = (id) => keyOf(id).toUpperCase();

/** Does this KeyboardEvent fire `id`? Ignores Ctrl/⌘ variants: callers that want the modifier
 *  version (auto-replace on Ctrl+E) test e.ctrlKey/e.metaKey themselves. */
export function matches(id, e) {
  return typeof e?.key === 'string' && e.key.toLowerCase() === keyOf(id);
}

/** The action currently bound to `char`, excluding `exceptId`. Used to surface conflicts. */
export function conflictOf(char, exceptId) {
  const c = String(char || '').toLowerCase();
  return ACTIONS.find((a) => a.id !== exceptId && keyOf(a.id) === c) || null;
}

/** Rebind. Rejects anything that isn't a single letter/digit. A key already in use is SWAPPED with
 *  its current owner rather than silently duplicated — two actions on one key would make whichever
 *  handler ran first win, which is exactly the invisible-conflict class this registry exists to end. */
export function setKey(id, char) {
  const c = String(char || '').toLowerCase();
  if (!/^[a-z0-9]$/.test(c)) return { ok: false, reason: 'Pick a single letter or number.' };
  const clash = conflictOf(c, id);
  const prev = keyOf(id);
  map[id] = c;
  if (clash) map[clash.id] = prev;          // swap, never duplicate
  persist(); emit();
  return { ok: true, swappedWith: clash || null };
}

export function resetAll() { map = { ...DEFAULTS }; persist(); emit(); }
export const isDefault = (id) => keyOf(id) === DEFAULTS[id];

// --- the panel ------------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let openEl = null;

export function closeHotkeyPanel() {
  if (!openEl) return;
  openEl.remove(); openEl = null;
  capturing = null;
  document.removeEventListener('keydown', onEsc, true);
  if (onCapture) { document.removeEventListener('keydown', onCapture, true); onCapture = null; }
}
let capturing = null;   // action id currently listening for its new key
let onCapture = null;   // set by openHotkeyPanel so closeHotkeyPanel can unbind it
const onEsc = (e) => { if (e.key === 'Escape' && !capturing) { e.preventDefault(); closeHotkeyPanel(); } };

export function openHotkeyPanel() {
  if (openEl) { closeHotkeyPanel(); return; }
  const back = document.createElement('div');
  back.className = 'hk-back';
  back.innerHTML = `<div class="hk-card" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <div class="hk-head"><h3 class="hk-title">Keyboard shortcuts</h3>
        <div class="hk-head-tools"><button type="button" class="hk-reset">Reset to defaults</button>
        <button type="button" class="hk-x" title="Close">✕</button></div></div>
      <div class="hk-body"></div>
      <p class="hk-foot">Click a key to change it. Shortcuts only fire when the canvas has focus — typing in a form field never triggers them.</p>
    </div>`;
  document.body.appendChild(back);
  openEl = back;
  back.addEventListener('mousedown', (e) => { if (e.target === back) closeHotkeyPanel(); });
  back.querySelector('.hk-x').addEventListener('click', closeHotkeyPanel);
  back.querySelector('.hk-reset').addEventListener('click', () => { resetAll(); render(); });
  document.addEventListener('keydown', onEsc, true);

  const body = back.querySelector('.hk-body');
  function render() {
    body.innerHTML = '';
    const groups = [...new Set([...ACTIONS.map((a) => a.group), ...FIXED.map((f) => f.group)])];
    for (const g of groups) {
      const sec = document.createElement('div'); sec.className = 'hk-grp';
      sec.innerHTML = `<div class="hk-grp-h">${esc(g)}</div>`;
      for (const a of ACTIONS.filter((x) => x.group === g)) {
        const row = document.createElement('div'); row.className = 'hk-row';
        row.innerHTML = `<div class="hk-lbl">${esc(a.label)}${a.note ? `<span class="hk-note">${esc(a.note)}</span>` : ''}</div>`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hk-key' + (isDefault(a.id) ? '' : ' hk-custom') + (capturing === a.id ? ' hk-capturing' : '');
        btn.textContent = capturing === a.id ? 'press a key…' : keyLabel(a.id);
        btn.title = isDefault(a.id) ? 'Click to change' : `Changed from ${a.def.toUpperCase()} — click to change`;
        btn.addEventListener('click', () => { capturing = capturing === a.id ? null : a.id; render(); });
        row.appendChild(btn);
        sec.appendChild(row);
      }
      for (const f of FIXED.filter((x) => x.group === g)) {
        const row = document.createElement('div'); row.className = 'hk-row hk-row-fixed';
        row.innerHTML = `<div class="hk-lbl">${esc(f.label)}</div><span class="hk-key hk-key-fixed" title="Not remappable">${esc(f.keys)}</span>`;
        sec.appendChild(row);
      }
      body.appendChild(sec);
    }
    const msg = document.createElement('div'); msg.className = 'hk-msg'; msg.dataset.slot = '1';
    body.appendChild(msg);
  }

  // Capture the next keypress as the new binding for whichever row is armed. Document-level and in
  // the capture phase so it wins over every app hotkey — otherwise pressing E to REBIND E would also
  // fire E's own handler underneath and load a piece into the cursor.
  onCapture = (e) => {
    if (!capturing) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { capturing = null; render(); return; }
    const r = setKey(capturing, e.key);
    const armed = capturing;
    capturing = null;
    render();
    const slot = body.querySelector('.hk-msg');
    if (!slot) return;
    if (!r.ok) slot.textContent = r.reason;
    else if (r.swappedWith) slot.textContent = `Swapped — “${r.swappedWith.label}” took the key ${armed ? '' : ''}${keyLabel(r.swappedWith.id)} that this action used to have.`;
    else slot.textContent = '';
  };
  document.addEventListener('keydown', onCapture, true);

  render();
}

/** Mount the header button. Idempotent. */
export function mountHotkeyButton(btn) {
  if (!btn || btn.dataset.hkWired) return;
  btn.dataset.hkWired = '1';
  btn.addEventListener('click', openHotkeyPanel);
}
