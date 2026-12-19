// Check both the distributed app and Git-tracked text for real-looking shipment IDs and database hosts.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const iso6346 = (s) => {
  const v = (c) => { if (/\d/.test(c)) return +c; const n = c.charCodeAt(0) - 55; return n + Math.floor((n - 1) / 10); };
  let sum = 0; for (let i = 0; i < 10; i++) sum += v(s[i]) * 2 ** i;
  return (sum % 11) % 10 === +s[10];
};
/** Every real-looking identifier in `txt`. */
export function realLooking(txt) {
  const out = [];
  for (const m of txt.matchAll(/\b(\d{3})[- ]?(\d{7})(\d)\b/g)) if (+m[2] % 7 === +m[3]) out.push(`waybill ${m[0]}`);
  for (const m of txt.matchAll(/\b[A-Z]{3}[UJZ]\d{7}\b/g)) if (iso6346(m[0])) out.push(`container ${m[0]}`);
  for (const m of txt.matchAll(/\b[A-Z]{4}\d{7}\b/g)) if (!m[0].startsWith('XMPL')) out.push(`house reference ${m[0]}`);
  // Catch live database hosts, not the documented placeholder format.
  for (const m of txt.matchAll(/\b[a-z0-9-]+\.[a-z0-9-]+\.turso\.io\b/gi)) out.push(`live database host ${m[0]}`);
  return out;
}

// What ships: read the copy list from desktop/prepare.js itself, so the two cannot drift.
const prep = readFileSync(join(ROOT, 'desktop/prepare.js'), 'utf8');
const single = [...(prep.match(/for \(const f of \[([^\]]*)\]\)/)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
const dirs = [...prep.matchAll(/cpSync\(path\.join\(src, '([^']+)'\)/g)].map((m) => m[1]);
const walk = (d) => readdirSync(join(ROOT, d)).flatMap((f) => { const p = join(d, f); return statSync(join(ROOT, p)).isDirectory() ? walk(p) : [p]; });
const BINARY = /\.(woff2?|ttf|otf|png|ico|jpe?g|bmp|gif|pdf|zip|xlsx)$/i;
const shipped = [...single, ...dirs.flatMap(walk)].filter((f) => !BINARY.test(f));
const git = (cmd) => execSync(`git ${cmd}`, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }).toString();

console.log('no real identifiers');
ok(single.includes('index.html') && dirs.includes('js'), `read the ship list from desktop/prepare.js (${single.join(', ')} + ${dirs.join(', ')}/)`);
const hits = shipped.flatMap((f) => realLooking(readFileSync(join(ROOT, f), 'utf8')).map((h) => `${f}: ${h}`));
ok(!hits.length, `${shipped.length} shipped files carry nothing real-looking:\n    ${hits.slice(0, 10).join('\n    ')}`);

// The whole tracked tree — docs, tests, fixtures, workflows, everything that is published with the repo.
let tracked = null;
try { tracked = git('ls-files').trim().split('\n').length; } catch { console.log('  (git not available — skipped the whole-tree scan)'); }
if (tracked) {
  const all = git('ls-files').trim().split('\n').filter((file) => !BINARY.test(file))
    .flatMap((file) => realLooking(readFileSync(join(ROOT, file), 'utf8')).map((hit) => `${file}: ${hit}`));
  ok(!all.length, `all ${tracked} tracked files carry nothing real-looking:\n    ${all.slice(0, 10).join('\n    ')}`);
}

// The synthetic set itself must stay invalid, or it stops proving anything.
for (const s of ['000-11223347', '000-55667788', '000-99001129', 'XMPL1000001']) ok(!realLooking(s).length, `the synthetic ${s} is not flagged`);

// PROOF IT CAN FAIL — 1: examples built to validate are flagged (computed, so no real number is written here).
{
  const serial = 1234567, wb = `000-${serial}${serial % 7}`;
  let ct = null; for (let d = 0; d <= 9 && !ct; d++) if (iso6346(`ABCU123456${d}`)) ct = `ABCU123456${d}`;
  ok(realLooking(wb).length === 1, `known-bad (a check-valid waybill, ${wb}) was NOT flagged`);
  ok(ct && realLooking(ct).some((h) => h.startsWith('container')), `known-bad (an ISO 6346-valid container, ${ct}) was NOT flagged`);
  const house = ['A', 'B', 'C', 'D'].join('') + String(1234567);   // assembled, so the tree scan never finds it in this file
  ok(realLooking(house).length === 1, `known-bad (a house-reference shape outside XMPL, ${house}) was NOT flagged`);
  const host = ['libsql://acme-db', 'aws-eu-west-1', 'turso', 'io'].join('.');   // assembled, like `house`
  ok(realLooking(host).some((h) => h.startsWith('live database host')), `known-bad (a live database host, ${host}) was NOT flagged`);
  ok(!realLooking('libsql://<your-database>.<region>.turso.io').length, 'the documented placeholder is not flagged');
}
console.log(fails ? `\n${fails} FAILURE(S)` : `\nOK — ${shipped.length} shipped files and ${tracked ?? '(no git)'} tracked files, nothing that validates as a real waybill, container or house reference, and no live database host`);
process.exit(fails ? 1 : 0);
