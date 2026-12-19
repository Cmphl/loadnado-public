// accept-licence.mjs — Loadnado is AGPL-3.0, and everything that states the licence says so.
//
// Until the review package, Loadnado shipped under proprietary terms (TERMS.md) while its docs and
// build workflow described AGPL obligations, with no AGPL text in the tree and no licence metadata in
// the exe. It was relicensed under AGPL-3.0, replacing the old terms entirely. This holds the result:
//   • LICENSE is the AGPL-3.0 text, byte for byte. It was checked word for word against independently
//     published copies of the FSF text and is pinned here by checksum — a licence with a paraphrased
//     clause is worse than none, so ANY edit to it fails this test.
//   • desktop/package.json declares AGPL-3.0-only, an author and a repository; LICENSE and NOTICE are
//     on the exe's copy list (AGPL §4: a copy of the licence travels with every copy conveyed).
//   • the footer states the licence, and the License dialog can show the full text.
//   • TERMS.md is the short notice — copyright, licence, no warranty, trademark — and nothing from the
//     old terms survives anywhere: no tracked file outside LICENSE says "proprietary", "all rights
//     reserved" or "Terms of Service".
//
// PROOF IT CAN FAIL: the phrase scan is run over the old terms (frozen below as their opening lines,
// so this works without git history) and must catch all three phrases; a one-character change to the
// licence text must break the checksum.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const here = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(here(p), 'utf8');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const AGPL_SHA256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0';
const FORBIDDEN = [/proprietary/i, /all rights reserved/i, /terms of service/i];
const phrases = (txt) => FORBIDDEN.filter((re) => re.test(txt)).map(String);

console.log('licence');

// 1. The licence text.
const licence = read('../LICENSE');
ok(sha(licence) === AGPL_SHA256, `LICENSE is the verified AGPL-3.0 text (sha256 ${sha(licence).slice(0, 16)}…)`);
ok(/^\s+GNU AFFERO GENERAL PUBLIC LICENSE\n\s+Version 3, 19 November 2007\n/.test(licence), 'and opens as the AGPL v3 does');

// 2. Metadata and what ships.
const pkg = JSON.parse(read('../desktop/package.json'));
ok(pkg.license === 'AGPL-3.0-only', `desktop/package.json license is AGPL-3.0-only (${pkg.license})`);
ok(!!pkg.author && !!(pkg.repository?.url || pkg.repository), 'and names an author and a repository');
const ship = (read('../desktop/prepare.js').match(/for \(const f of \[([^\]]*)\]\)/)?.[1] || '');
ok(['LICENSE', 'NOTICE', 'TERMS.md'].every((f) => ship.includes(`'${f}'`)), `LICENSE, NOTICE and TERMS.md are copied into the exe (${ship})`);

// 3. What the app says.
const terms = read('../js/ui/terms.js');
ok(/Licensed under \$\{LICENCE\}/.test(terms) && /const LICENCE = 'AGPL-3.0';/.test(terms), 'the footer states the licence');
ok(/fetch\(url/.test(terms) && /'\.\/LICENSE'/.test(terms) && /'\.\/TERMS\.md'/.test(terms), 'the License dialog loads the notice and the full licence');
const notice = read('../TERMS.md');
ok(/Copyright © 2026 Victor Szeto/.test(notice) && /GNU Affero General Public License v3\.0/.test(notice), 'TERMS.md states the copyright and the licence');
ok(/without warranty/i.test(notice) && /Sections 15 .*16/s.test(notice), 'and that there is no warranty, under the AGPL\'s sections 15 and 16');
ok(/not licensed/i.test(notice) && /Loadnado/.test(notice), 'and reserves the name');
ok(/Trademark/.test(read('../NOTICE')), 'NOTICE carries the trademark reservation');

// 4. Nothing of the old terms survives anywhere.
let tracked = [];
try { tracked = execSync('git ls-files', { cwd: here('..'), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n'); }
catch { console.log('  (git not available — scanning the shipped files only)'); tracked = ['TERMS.md', 'NOTICE', 'README.md', 'index.html', 'js/ui/terms.js']; }
const SELF = 'test/accept-licence.mjs';   // this file names the phrases in order to find them
const hits = tracked.filter((f) => f !== 'LICENSE' && f !== SELF && !/\.(woff2?|png|ico|bmp|jpe?g|zip)$/i.test(f))
  .flatMap((f) => { let t; try { t = readFileSync(here('../' + f), 'utf8'); } catch { return []; } return phrases(t).map((p) => `${f}: ${p}`); });
ok(!hits.length, `no tracked file says "proprietary", "all rights reserved" or "Terms of Service" (${hits.slice(0, 6).join('; ')})`);

// PROOF IT CAN FAIL — the old terms' own opening lines, frozen: the scan must catch every phrase.
{
  const OLD = '# Loadnado — Terms of Service & License\n\n**Copyright © 2026 Victor Szeto. All rights reserved.**\n\n'
    + 'Loadnado (the "Software") is proprietary software authored and owned by **Victor\nSzeto** ("the Owner").';
  ok(phrases(OLD).length === 3, `known-bad (the previous terms) was NOT caught by the phrase scan (${phrases(OLD)})`);
  ok(sha(licence.replace('Version 3, 19 November 2007', 'Version 3, 19 November 2O07')) !== AGPL_SHA256, 'known-bad (one character changed) was NOT caught by the checksum');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — AGPL-3.0 text verbatim, metadata and ship list in place, and nothing of the old terms anywhere');
process.exit(fails ? 1 : 0);
