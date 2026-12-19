// ui/progress.js — a lightweight BUSY overlay for the app's heavy tasks (boot, auto-pack). Shows a
// title, a progress bar and a scrolling step log; visible only while a task runs. The step log is
// the point: if the app freezes or crashes mid-task, the last logged step tells the user (and the
// crash dump) exactly where it died. A module-level ring buffer keeps the most recent steps across
// ALL tasks so the crash handler can attach them even after the overlay is gone.

let el = null;          // overlay root (lazy)
let barEl, logEl, titleEl, subEl;
let active = null;      // { title, startedAt, steps: [{ t, msg, frac }], frac }
const recent = [];      // ring buffer of the last ~60 steps across tasks (for crash forensics)
const RING = 60;

function ensureDom() {
  if (el) return;
  el = document.createElement('div');
  el.className = 'lp-overlay'; el.hidden = true; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
  el.innerHTML = `<div class="lp-card">
      <div class="lp-title"></div>
      <div class="lp-bar"><i></i></div>
      <div class="lp-sub"></div>
      <pre class="lp-log" aria-hidden="true"></pre>
    </div>`;
  document.body.appendChild(el);
  titleEl = el.querySelector('.lp-title'); barEl = el.querySelector('.lp-bar i');
  subEl = el.querySelector('.lp-sub'); logEl = el.querySelector('.lp-log');
}

const hhmmss = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

export const progress = {
  /** Show the overlay for a new task. */
  begin(title = 'Working…') {
    ensureDom();
    active = { title, startedAt: Date.now(), steps: [], frac: 0 };
    el.classList.remove('lp-error');
    titleEl.textContent = title; subEl.textContent = ''; logEl.textContent = ''; barEl.style.width = '0%';
    el.hidden = false;
  },
  /** Append a step to the log + advance the bar (frac 0..1, optional). */
  step(msg, frac) {
    const line = { t: hhmmss(), msg: String(msg), frac };
    recent.push({ ...line, task: active?.title || null }); if (recent.length > RING) recent.shift();
    if (!active) return;
    active.steps.push(line);
    if (typeof frac === 'number') { active.frac = Math.max(0, Math.min(1, frac)); if (barEl) barEl.style.width = Math.round(active.frac * 100) + '%'; }
    if (subEl) subEl.textContent = msg;
    if (logEl) { logEl.textContent += `${line.t}  ${msg}\n`; logEl.scrollTop = logEl.scrollHeight; }
  },
  /** Hide the overlay (task finished). */
  end() { active = null; if (el) el.hidden = true; },
  /** Mark the current task failed (turns the card red + logs it); the crash handler keeps it up. */
  fail(msg) {
    if (el) el.classList.add('lp-error');
    this.step('✖ ' + (msg || 'failed'));
    if (el) el.hidden = false;
  },
  /** Is a task currently shown? */
  isActive() { return !!active; },
  /** Point-in-time snapshot of the current task (for the crash dump). null if idle. */
  snapshot() { return active ? { title: active.title, startedAt: new Date(active.startedAt).toISOString(), frac: active.frac, steps: active.steps.slice() } : null; },
  /** The last ~60 steps across all tasks (for the crash dump). */
  recent() { return recent.slice(); },
};

/** Yield to the browser so the overlay actually paints between heavy synchronous phases. */
export const tick = () => new Promise((r) => (typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)));
