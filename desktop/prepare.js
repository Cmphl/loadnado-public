// desktop/prepare.js — copy the frontend into desktop/www so electron-builder can
// bundle it. Run before `start`/`dist`. Keeps the desktop shell decoupled from the app.

const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..');
const dst = path.join(__dirname, 'www');

fs.rmSync(dst, { recursive: true, force: true });
fs.mkdirSync(dst, { recursive: true });
// LICENSE and NOTICE travel with the app: AGPL §4 requires a copy of the licence with every copy
// conveyed, and the in-app License dialog reads both TERMS.md and LICENSE.
for (const f of ['index.html', 'styles.css', 'TERMS.md', 'LICENSE', 'NOTICE', 'CHANGELOG.md']) fs.copyFileSync(path.join(src, f), path.join(dst, f));
fs.cpSync(path.join(src, 'js'), path.join(dst, 'js'), { recursive: true });
fs.cpSync(path.join(src, 'assets'), path.join(dst, 'assets'), { recursive: true }); // vendored fonts etc.

console.log('desktop: prepared www/ from frontend');
