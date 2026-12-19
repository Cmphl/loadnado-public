// ui/crash.js — a last-resort safety net. Catches uncaught errors and unhandled promise rejections,
// writes a self-contained diagnostic file (the full plan + environment + the crash + the last steps
// the progress log recorded), and shows a plain banner so the user knows what happened and can send
// the file to support. It never rethrows and never depends on the app still being healthy — the whole
// point is to work AFTER something else broke.

import { buildDiagnostics, downloadJson } from './diagnostics.js';
import { progress } from './progress.js';

let installed = false;
let lastDumpAt = 0; // debounce: one cascading failure shouldn't spew a dozen files

// Browser noise that is NOT a real crash — never dump or alarm the user for these. The ResizeObserver
// "loop" warning in particular is emitted routinely by the canvas/iso resize observers and is benign.
const BENIGN = /ResizeObserver loop|^Script error\.?$|Non-Error promise rejection captured/i;

function esc(s) { return String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

/** Assemble + save the crash dump, then surface a banner. Returns the filename (or null on total failure). */
function dumpCrash(kind, err) {
  const msg = String(err && err.message ? err.message : err);
  if (BENIGN.test(msg)) return null; // ignore browser noise
  const now = Date.now();
  if (now - lastDumpAt < 1500) return null; // avoid duplicate dumps from a burst
  lastDumpAt = now;
  const crash = {
    kind,
    message: String(err && err.message ? err.message : err),
    stack: (err && err.stack) ? String(err.stack) : null,
    at: new Date().toISOString(),
  };
  let filename = null;
  try {
    const diag = buildDiagnostics({ crash, progress: progress.snapshot(), recentSteps: progress.recent() });
    try { filename = downloadJson('loadnado-crash', diag); } catch { /* download may be blocked without a gesture */ }
    // Stash a compact copy so a manual "download again" works from the banner even if the first auto-save was blocked.
    try { localStorage.setItem('loadnado:lastCrash', JSON.stringify({ at: crash.at, message: crash.message })); } catch { /* ignore */ }
    window.__loadnadoLastCrash = diag; // retrievable from the console / banner button
  } catch (e2) { console.error('Loadnado: crash dump failed —', e2); }
  try { progress.fail(crash.message); } catch { /* ignore */ }
  showBanner(crash, filename);
  console.error('Loadnado crash captured:', crash);
  return filename;
}

function showBanner(crash, filename) {
  let b = document.getElementById('lp-crash');
  if (!b) { b = document.createElement('div'); b.id = 'lp-crash'; b.className = 'lp-crash'; document.body.appendChild(b); }
  b.innerHTML = `<div class="lp-crash-card">
      <div class="lp-crash-h">⚠ Something went wrong</div>
      <div class="lp-crash-msg">${esc(crash.message)}</div>
      <div class="lp-crash-note">${filename ? `A diagnostic file was saved (<b>${esc(filename)}</b>). Please send it to support.` : 'Click “Save diagnostic” and send the file to support.'}</div>
      <div class="lp-crash-btns">
        <button type="button" class="lp-crash-dl">Save diagnostic</button>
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
  window.addEventListener('error', (e) => { dumpCrash('error', e.error || e.message || e); });
  window.addEventListener('unhandledrejection', (e) => { dumpCrash('unhandledrejection', e.reason); });
}

/** Wrap a risky async task so any throw is captured as a crash dump (used around auto-pack). */
export async function guard(label, fn) {
  try { return await fn(); }
  catch (err) { dumpCrash('task:' + label, err); throw err; }
}
