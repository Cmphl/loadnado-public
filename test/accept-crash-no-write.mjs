// accept-crash-no-write.mjs — an uncaught error writes NOTHING to disk until the user asks.
//
// Until the review package, js/ui/crash.js saved a diagnostics file the moment anything threw: a
// browser download needs no gesture, so every crash put the FULL PLAN — customer and shipment details
// included — in the user's Downloads folder unasked, and stashed a copy in localStorage too. Now the
// handler shows a non-blocking notice with an Export button, assembles the bundle in memory, and
// writes only on that click. The notice says plainly what the file holds, and names the support
// contact as TBD — never a personal address.
//
// HOW. The handler is loaded with stand-ins for the browser (window, document, storage, IndexedDB,
// blob URLs) and for its two imports (diagnostics, progress), so every route to a file is counted: a
// download, an anchor click with `download`, a blob URL, localStorage / sessionStorage, IndexedDB.
// It is then driven the way a crash drives it — an uncaught error, an unhandled rejection, a guarded
// task that throws — and must have written nothing.
//
// PROOF IT CAN FAIL: the same harness, run against the previous handler, frozen verbatim at
// test/fixtures/crash-handler-pre-review.js (so the proof works without git history), must see writes.

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const here = (p) => new URL(p, import.meta.url);
const TEXT = await import(here('../js/ui/diagnostics-text.js'));

/** Load a handler source with stand-ins and drive one of each crash kind. Returns what it wrote. */
async function drive(handlerSrc) {
  const dir = mkdtempSync(join(tmpdir(), 'lnd-crash-'));
  const writes = [], handlers = {}, nodes = {};
  try {
    const mjs = (s) => s.replace(/from '\.\/([\w-]+)\.js'/g, "from './$1.mjs'");
    writeFileSync(join(dir, 'crash.mjs'), mjs(handlerSrc));
    writeFileSync(join(dir, 'diagnostics-text.mjs'), readFileSync(here('../js/ui/diagnostics-text.js'), 'utf8'));
    writeFileSync(join(dir, 'diagnostics.mjs'), `
      export function buildDiagnostics(extra = {}) { return { plan: 'THE FULL PLAN', ...extra }; }
      export function downloadJson(prefix) { globalThis.__crashWrites.push('download ' + prefix); return prefix + '.json'; }`);
    // A task is running when the crash lands (auto-pack, say) — the worst case for a blocking overlay.
    writeFileSync(join(dir, 'progress.mjs'), `export const progress = { snapshot: () => ({}), recent: () => [], isActive: () => true,
      step() {}, fail() { globalThis.__overlayUp = true; }, end() { globalThis.__overlayUp = false; } };`);

    const el = (tag) => {
      const e = { tag, id: '', className: '', attrs: {}, listeners: {}, _q: {}, _html: '',
        setAttribute(k, v) { this.attrs[k] = v; },
        addEventListener(t, f) { (this.listeners[t] ||= []).push(f); },
        click() { if (this.tag === 'a' && this.download) writes.push('anchor download ' + this.download); (this.listeners.click || []).forEach((f) => f()); },
        remove() { delete nodes[this.id]; },
        querySelector(sel) { return (this._q[sel] ||= el('button')); } };
      Object.defineProperty(e, 'innerHTML', { get() { return this._html; }, set(v) { this._html = v; this._q = {}; } });
      return e;
    };
    const store = (name) => ({ setItem(k) { writes.push(`${name} ${k}`); }, getItem: () => null, removeItem() {} });
    const saved = {}, put = { window: { addEventListener(t, f) { (handlers[t] ||= []).push(f); } },
      document: { body: { appendChild(n) { nodes[n.id] = n; } }, getElementById: (id) => nodes[id] || null, createElement: el },
      localStorage: store('localStorage'), sessionStorage: store('sessionStorage'),
      indexedDB: { open() { writes.push('indexedDB'); } }, location: { reload() {} }, __crashWrites: writes };
    for (const k of Object.keys(put)) { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: put[k], configurable: true, writable: true }); }
    const ou = URL.createObjectURL, oe = console.error, on = Date.now;
    URL.createObjectURL = () => { writes.push('blob URL'); return 'blob:x'; };
    console.error = () => {};
    let t = on(); Date.now = () => (t += 2000);           // each crash its own, outside the debounce
    try {
      const m = await import(pathToFileURL(join(dir, 'crash.mjs')).href);
      m.installCrashHandler();
      for (const f of handlers.error || []) f({ error: new Error('boom') });
      for (const f of handlers.unhandledrejection || []) f({ reason: new Error('rejected') });
      try { await m.guard('pack', () => { throw new Error('task failed'); }); } catch { /* rethrown by design */ }
      const notice = nodes['lp-crash'];
      const before = writes.length;
      const exportBtn = notice && notice._q['.lp-crash-dl'];
      for (const f of exportBtn?.listeners.click || []) f();
      const overlayUp = !!globalThis.__overlayUp;
      return { unasked: writes.slice(0, before), afterExport: writes.slice(before), notice, installed: Object.keys(handlers), overlayUp };
    } finally {
      URL.createObjectURL = ou; console.error = oe; Date.now = on; delete globalThis.__overlayUp;
      for (const k of Object.keys(put)) { if (saved[k]) Object.defineProperty(globalThis, k, saved[k]); else delete globalThis[k]; }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.log('crash: no write without the user');

// 1. The handler as shipped.
{
  const r = await drive(readFileSync(here('../js/ui/crash.js'), 'utf8'));
  ok(r.installed.includes('error') && r.installed.includes('unhandledrejection'), `handlers installed (${r.installed})`);
  ok(r.unasked.length === 0, `an uncaught error, a rejection and a failed task wrote NOTHING (${JSON.stringify(r.unasked)})`);
  ok(!!r.notice, 'and a notice is shown');
  ok(!r.overlayUp, 'and nothing else blocks the app — a task\'s progress overlay is closed, not left up');
  const html = r.notice?.innerHTML || '';
  ok(html.includes(TEXT.DIAG_CONTENTS), 'the notice says plainly what the file holds');
  ok(html.includes('Support contact: TBD') && TEXT.SUPPORT_CONTACT === 'Support contact: TBD', 'the support contact reads "Support contact: TBD"');
  ok(!/@[\w-]+\.\w/.test(html), 'and no e-mail address appears in it');
  ok(/Export diagnostics/.test(html), 'the export is a button the user presses');
  ok(r.afterExport.length === 1 && /^download loadnado-crash/.test(r.afterExport[0]), `pressing Export writes exactly one file (${JSON.stringify(r.afterExport)})`);
}

// 2. PROOF IT CAN FAIL: the previous handler, under the same harness, wrote unasked.
{
  const old = readFileSync(here('fixtures/crash-handler-pre-review.js'), 'utf8');
  const r = await drive(old);
  ok(r.unasked.some((w) => w.startsWith('download')), `known-bad (the pre-review handler) was NOT shown to save a file unasked (${JSON.stringify(r.unasked)})`);
  ok(r.unasked.some((w) => w.startsWith('localStorage')), 'and to write localStorage unasked');
  ok(r.overlayUp, 'and to leave the progress overlay up over the app');
}

// 3. The other surfaces: the manual export says what it wrote, the Shortcuts list says what the key
//    exports, both from the ONE sentence; the notice does not block the app; no address anywhere here.
{
  const src = (p) => readFileSync(here(p), 'utf8');
  ok(/status\(`Diagnostics file exported\. \$\{DIAG_CONTENTS\}`\)/.test(src('../js/ui/plan-io.js')), 'Ctrl/Cmd+Shift+D reports what the file holds');
  ok(/label: `Export a diagnostics file\. \$\{DIAG_CONTENTS\}`/.test(src('../js/ui/hotkeys.js')), 'the Shortcuts list says it too');
  const rule = (src('../styles.css').match(/^\.lp-crash \{[^}]*\}/m) || [''])[0];
  ok(rule && !/inset:\s*0/.test(rule) && !/background/.test(rule), `the notice is a corner card, not a full-screen overlay (${rule})`);
  for (const f of ['../js/ui/crash.js', '../js/ui/diagnostics.js', '../js/ui/diagnostics-text.js']) {
    ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(src(f)), `${f.slice(3)} carries no e-mail address`);
  }
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — a crash writes nothing until the user presses Export; the old handler is shown to have written unasked');
process.exit(fails ? 1 : 0);
