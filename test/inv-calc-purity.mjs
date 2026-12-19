// Invariant — the calc layer (js/core/**) never touches the DOM/browser globals.
// Ships with a proof it can FAIL (a planted DOM call) and a proof it can PASS (the real tree) — an
// invariant that has never fired is not evidence it works. Codifies a finding from the "diagnostics &
// invariants for agentic bug-fixing" scoping pass: the "core has no DOM" boundary was true only by
// convention (a repeated header comment across core/*.js), never actually checked.
//
// KNOWN EXCEPTION (found while wiring this up, not fixed here — see report):
//   js/core/equipment.js reads/writes localStorage directly (user-customizable per-equipment weight
//   overrides). That's a real, previously-unflagged crack in the "core has no DOM" promise stated in
//   README's Module map. Allowlisted by exact file so this invariant still passes on the tree as it
//   stands today, while remaining a real gate against every OTHER file in core/ gaining a browser
//   dependency, and against equipment.js growing any NEW one beyond localStorage.
import { readFileSync, readdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const CORE_DIR = fileURLToPath(new URL('../js/core/', import.meta.url));

// Word-boundary so `officedocument.spreadsheetml` (real text found in core/xlsx.js's OOXML content
// types) never matches `document.` — `\b` requires a non-word char immediately before, and the 'e'
// before 'document' in 'officedocument' is a word char, so there's no boundary there. Verified live
// against the real tree before relying on it.
const FORBIDDEN = /\b(document|window|localStorage|sessionStorage)\.\w+|\baddEventListener\s*\(|\bgetContext\s*\(/g;

// { file: path relative to js/core/, reason } — a violation only escapes failure if BOTH the file
// AND the exact matched token are listed here, so a NEW kind of browser dependency in an already-
// allowlisted file still fails loudly.
const ALLOWLIST = [
  { file: 'equipment.js', token: 'localStorage.getItem', reason: 'user weight-override persistence — pre-existing, not fixed by this invariant' },
  { file: 'equipment.js', token: 'localStorage.setItem', reason: 'same' },
];
const isAllowed = (relFile, token) => ALLOWLIST.some((a) => a.file === relFile && token.startsWith(a.token));

function listJsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...listJsFiles(p));
    else if (entry.endsWith('.js')) out.push(p);
  }
  return out;
}

/** Scan one file's text; returns [{line, token, text}] for every un-allowlisted forbidden reference.
 *  matchAll (not a shared exec loop) so a line with MORE THAN ONE violation doesn't lose any past
 *  the first — and so the global regex's lastIndex never leaks state across lines/files. */
function scan(absPath, text) {
  const relFile = relative(CORE_DIR, absPath).split('\\').join('/'); // windows-safe, matches ALLOWLIST's '/'-style keys
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(FORBIDDEN)) {
      if (!isAllowed(relFile, m[0])) hits.push({ file: relFile, line: i + 1, token: m[0], text: line.trim() });
    }
  });
  return hits;
}

function scanTree() {
  const violations = [];
  for (const f of listJsFiles(CORE_DIR)) violations.push(...scan(f, readFileSync(f, 'utf8')));
  return violations;
}

// --- proof it can FAIL: plant a real DOM call under js/core/, confirm the scan catches it ---
{
  const tmpPath = join(CORE_DIR, '__inv_calc_purity_tmp.js');
  writeFileSync(tmpPath, "export function badPure() { document.title = 'nope'; return window.innerWidth; }\n");
  let bad;
  try { bad = scan(tmpPath, readFileSync(tmpPath, 'utf8')); }
  finally { unlinkSync(tmpPath); } // always clean up, even if the assertion below throws
  ok(bad.length === 2, `planted DOM calls detected (got ${bad.length}, expected 2)`);
  ok(bad.some((v) => v.token.startsWith('document.')), 'planted document. call specifically flagged');
  ok(bad.some((v) => v.token.startsWith('window.')), 'planted window. call specifically flagged');
}

// --- proof it can PASS: the real tree, minus the one documented exception, is clean ---
{
  const real = scanTree();
  if (real.length) for (const v of real) console.log(`  ✗ unexpected core/ violation: ${v.file}:${v.line} — ${v.token}  (${v.text})`);
  ok(real.length === 0, `core/** is DOM-free apart from the documented allowlist (found ${real.length} unlisted violation(s))`);
}

// --- the allowlist itself must still name something real — an invariant with no invariant left ---
{
  const equipmentFile = join(CORE_DIR, 'equipment.js');
  // Re-scan WITHOUT the allowlist filter to confirm the exception is still live, not stale.
  const raw = [];
  readFileSync(equipmentFile, 'utf8').split('\n').forEach((line, i) => {
    for (const m of line.matchAll(FORBIDDEN)) raw.push({ line: i + 1, token: m[0] });
  });
  ok(raw.length === 2 && raw.every((r) => isAllowed('equipment.js', r.token)), 'allowlist entry is live (equipment.js still has exactly the 2 documented localStorage calls, not stale)');
}

console.log(`\ninv-calc-purity: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
