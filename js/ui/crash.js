// ui/crash.js — a last-resort safety net. Catches uncaught errors and unhandled promise rejections and
// shows a NON-BLOCKING notice that something went wrong, with a button to export a diagnostics file
// (the full plan + environment + the crash + the last steps the progress log recorded). It never
// rethrows and never depends on the app still being healthy — the whole point is to work AFTER
// something else broke.
//
// IT WRITES NOTHING WITHOUT THE USER. Until the review package it saved the file automatically (a
// browser download needs no gesture) and stashed a copy in localStorage — so every crash put the
// full plan, customer and shipment details included, in the Downloads folder unasked. Now the bundle
// is assembled in MEMORY at crash time (it captures the state as it was) and leaves the machine's
// memory only when the user clicks Export. test/accept-crash-no-write.mjs holds this.

import { buildDiagnostics, downloadJson } from './diagnostics.js';
import { DIAG_CONTENTS, SUPPORT_CONTACT } from './diagnostics-text.js';
import { progress } from './progress.js';

let installed = false;
let lastNoticeAt = 0; // debounce: one cascading failure shouldn't stack a dozen notices

// Browser noise that is NOT a real crash — never alarm the user for these. The ResizeObserver
// "loop" warning in particular is emitted routinely by the canvas/iso resize observers and is benign.
const BENIGN = /ResizeObserver loop|^Script error\.?$|Non-Error promise rejection captured/i;

function esc(s) { return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

/** Capture the crash in memory and surface the notice. Writes nothing. Returns true when noted. */
function noteCrash(kind, err) {
  const msg = String(err && err.message ? err.message : err);
  if (BENIGN.test(msg)) return false; // ignore browser noise
  const now = Date.now();
  if (now - lastNoticeAt < 1500) return false; // a burst is one crash
  lastNoticeAt = now;
  const crash = {
    kind,
    message: msg,
    stack: (err && err.stack) ? String(err.stack) : null,
    at: new Date().toISOString(),
  };
  let diag = null;
  try { diag = buildDiagnostics({ crash, progress: progress.snapshot(), recentSteps: progress.recent() }); }
  catch (e2) { console.error('Loadnado: could not assemble diagnostics —', e2); }
  window.__loadnadoLastCrash = diag; // in memory only: the Export button and the console read it
  // Log the failure (the diagnostics' recent steps keep it), then CLOSE the progress overlay. Its
  // fail() un-hides the card even with no task running, so a crash after start-up re-showed the stale
  // "Starting Loadnado" overlay over the whole app — and a task that died mid-run would hold its
  // overlay up for good. The corner notice is the crash surface; nothing else may block the app.
  try { progress.step('✖ ' + crash.message); progress.end(); } catch { /* ignore */ }
  showNotice(crash);
  console.error('Loadnado crash captured:', crash);
  return true;
}

function showNotice(crash) {
  let b = document.getElementById('lp-crash');
  if (!b) { b = document.createElement('div'); b.id = 'lp-crash'; b.className = 'lp-crash'; b.setAttribute('role', 'alert'); document.body.appendChild(b); }
  b.innerHTML = `<div class="lp-crash-card">
      <div class="lp-crash-h">⚠ Something went wrong</div>
      <div class="lp-crash-msg">${esc(crash.message)}</div>
      <div class="lp-crash-note">Nothing has been saved or sent. You can export a diagnostics file to help
        find the problem. ${esc(DIAG_CONTENTS)}</div>
      <div class="lp-crash-note lp-crash-contact">${esc(SUPPORT_CONTACT)}</div>
      <div class="lp-crash-btns">
        <button type="button" class="lp-crash-dl">Export diagnostics…</button>
        <button type="button" class="lp-crash-reload">Reload</button>
        <button type="button" class="lp-crash-x">Dismiss</button>
      </div></div>`;
  b.querySelector('.lp-crash-dl').addEventListener('click', () => { try { downloadJson('loadnado-crash', window.__loadnadoLastCrash || buildDiagnostics({ crash })); } catch (e) { console.error(e); } });
  b.querySelector('.lp-crash-reload').addEventListener('click', () => location.reload());
  b.querySelector('.lp-crash-x').addEventListener('click', () => b.remove());
}

/** Install the global error + rejection handlers. Idempotent. Call ONCE, before boot. */
export function installCrashHandler() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => { noteCrash('error', e.error || e.message || e); });
  window.addEventListener('unhandledrejection', (e) => { noteCrash('unhandledrejection', e.reason); });
}

/** Wrap a risky async task so any throw is captured as a crash (used around auto-pack). */
export async function guard(label, fn) {
  try { return await fn(); }
  catch (err) { noteCrash('task:' + label, err); throw err; }
}
