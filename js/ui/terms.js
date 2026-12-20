// ui/terms.js — footer notice + a modal that shows the licence. Loadnado is AGPL-3.0: the modal
// renders the short notice in TERMS.md and, on request, the full licence text in LICENSE — both ship
// alongside index.html, including inside the portable exe (desktop/prepare.js copies them). This is
// the interface's "Appropriate Legal Notices" (AGPL §0): a copyright notice, no warranty, and how to
// view the licence. Fully self-contained: mounts its own footer link and dialog, touches no other
// pane. If a file can't be loaded, the modal still states the licence and where its text lives.

const YEAR = 2026;
const OWNER = 'Victor Szeto';
const LICENCE = 'AGPL-3.0';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');

// Minimal markdown -> HTML: ATX headings, bold, inline code, blank-line paragraphs. Enough for TERMS.md.
function mdToHtml(md) {
  const lines = md.split('\n');
  let html = '';
  let para = [];
  const flush = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
  for (const raw of lines) {
    const t = raw.trim();
    if (/^#{1,6}\s/.test(t)) {
      flush();
      const lvl = Math.min(t.match(/^#+/)[0].length, 6);
      html += `<h${lvl}>${inline(t.replace(/^#+\s/, ''))}</h${lvl}>`;
    } else if (t === '') {
      flush();
    } else {
      para.push(t);
    }
  }
  flush();
  return html;
}

const FALLBACK = `<h1>Loadnado — licence notice</h1><p>Copyright © ${YEAR} ${OWNER}</p>`
  + `<p>Licensed under the GNU Affero General Public License v3.0, provided without warranty. The notice `
  + `ships as <strong>TERMS.md</strong> and the full licence text as <strong>LICENSE</strong> with this `
  + `software; they could not be loaded here.</p>`;

export function mountTerms(footRoot, dialogRoot) {
  footRoot.innerHTML = `
    <span class="foot-copy">© ${YEAR} ${OWNER} · Licensed under ${LICENCE}</span>
    <a class="foot-terms" href="https://www.linkedin.com/in/victor-szeto-162a89260/" target="_blank" rel="noopener noreferrer" aria-label="${OWNER} on LinkedIn">LinkedIn</a>
    <button type="button" id="terms-link" class="foot-terms">License</button>
    <a class="foot-terms" href="https://github.com/Cmphl/loadnado-public" target="_blank" rel="noopener noreferrer">Source code</a>
    <a class="foot-terms" data-feedback href="https://github.com/Cmphl/loadnado-public/issues" target="_blank" rel="noopener noreferrer">Feedback</a>`;

  dialogRoot.innerHTML = `
    <div class="tm-backdrop" hidden>
      <div class="tm-card" role="dialog" aria-modal="true" aria-label="License">
        <div class="tm-body"><p class="tm-loading">Loading…</p></div>
        <div class="tm-actions">
          <button type="button" class="tm-full">Show the full licence</button>
          <button type="button" class="tm-close">Close</button>
        </div>
      </div>
    </div>`;

  const back = dialogRoot.querySelector('.tm-backdrop');
  const body = dialogRoot.querySelector('.tm-body');
  const full = dialogRoot.querySelector('.tm-full');
  let loaded = false, fullShown = false;

  const openModal = () => { back.hidden = false; };
  const close = () => { back.hidden = true; };
  const text = async (url) => { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(String(r.status)); return r.text(); };

  async function load() {
    if (loaded) return;
    try { body.innerHTML = mdToHtml(await text('./TERMS.md')); loaded = true; }
    catch { body.innerHTML = FALLBACK; }
  }

  // The full licence, verbatim and preformatted: it is a plain-text document whose layout is its own.
  async function showFull() {
    if (fullShown) return;
    full.disabled = true;
    try {
      const pre = document.createElement('pre');
      pre.className = 'tm-license';
      pre.textContent = await text('./LICENSE');
      body.appendChild(pre);
      fullShown = true;
      full.hidden = true;
      pre.scrollIntoView({ block: 'start' });
    } catch {
      const p = document.createElement('p');
      p.className = 'tm-loading';
      p.innerHTML = 'The licence text could not be loaded here. It ships as <strong>LICENSE</strong> with this software, '
        + 'and is published at https://www.gnu.org/licenses/agpl-3.0.txt.';
      body.appendChild(p);
      full.disabled = false;
    }
  }

  footRoot.querySelector('#terms-link').addEventListener('click', async () => { openModal(); await load(); });
  full.addEventListener('click', showFull);
  dialogRoot.querySelector('.tm-close').addEventListener('click', close);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !back.hidden) close(); });
}
