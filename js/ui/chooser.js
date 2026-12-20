// ui/chooser.js — the launch / "Open a load" screen (file-control brief §2). Renders from the
// recents CACHE only — zero disk reads — so it's instant: each row's summary comes from the header
// stashed in IndexedDB by ui/recents.js on the last save. A row whose file permission has lapsed
// shows "Reconnect to read summary" instead of failing. Shared across runtimes (the Electron
// folder-scan is deferred). Keyboard: ↑/↓ move, Enter opens, Esc starts a new Untitled load.
//
// This surface is view + input only; every action calls back into ui/document.js, which owns the
// transitions and the guard.

import * as recents from './recents.js';
import * as fileSync from './file-sync.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function rel(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!t || t < 1e9) return '—'; // epoch-0 placeholder (migrated rows) → unknown
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString();
}

/**
 * @param {{onOpenRecent:(id)=>Promise<bool>, onNew:()=>Promise<any>, onOpenFile:()=>Promise<bool>, onOpenFolder?:()=>Promise<bool>, onChangelog:()=>Promise<void>}} handlers
 * @returns {{open:(recentFiles?:Array)=>Promise<void>, close:()=>void}}
 */
export function mountChooser(handlers) {
  let back = null, rows = [], sel = 0, resolveOpen = null;

  const close = () => {
    if (!back) return;
    window.removeEventListener('keydown', onKey, true);
    back.remove(); back = null;
    const r = resolveOpen; resolveOpen = null; if (r) r();
  };

  // Any handler that succeeds dismisses the chooser; a false/aborted result leaves it open.
  const run = async (fn) => {
    try { if (await fn() !== false) close(); }
    catch (err) {
      const feedback = back?.querySelector('.ch-error');
      if (feedback) feedback.textContent = err.message || 'Could not open the plan.';
    }
  };

  async function open(recentFiles) {
    if (back) return new Promise((res) => { resolveOpen = res; });
    const list = recentFiles ?? await recents.listRecents();
    // Query permission per row (cheap, no file read) to flag lapsed handles → "Reconnect".
    rows = await Promise.all(list.map(async (r) => ({
      ...r,
      lapsed: r.handle ? (await fileSync.permission(r.handle, { request: false })) !== 'granted' : true,
    })));
    sel = 0;

    back = document.createElement('div');
    back.className = 'chooser-back';
    back.innerHTML = shell(rows);
    document.body.appendChild(back);
    wire();
    window.addEventListener('keydown', onKey, true);
    return new Promise((res) => { resolveOpen = res; });
  }

  function shell(list) {
    const canFolder = fileSync.supportsDirectory() && handlers.onOpenFolder;
    const actions = `
      <div class="ch-actions">
        <button type="button" class="ch-btn" data-act="file">Open a file…</button>
        ${canFolder ? '<button type="button" class="ch-btn" data-act="folder">Open a folder…</button>' : ''}
        <button type="button" class="ch-btn primary" data-act="new">＋ New load</button>
      </div>`;
    const body = list.length ? `
      <p class="ch-reclbl">Recent loads</p>
      <div class="ch-files" role="listbox">${list.map((r, i) => rowHtml(r, i)).join('')}</div>
      <div class="ch-foot"><span class="kbd">↑</span><span class="kbd">↓</span> move · <span class="kbd">↵</span> open · <span class="kbd">Esc</span> new Untitled load</div>`
      : `
      <div class="ch-empty">
        <div class="ch-empty-ico">🗀</div>
        <h4>No saved loads found</h4>
        <p>Start a new load, or open one from anywhere on this device. Save a plan file to keep a portable copy. Browsers with file linking can write changes back to it.</p>
      </div>`;
    return `<div class="chooser-card" role="dialog" aria-label="Open a load">
      <div class="ch-top">
        <div class="ch-brand"><div class="ch-logo">L</div><div><h3>Open a load</h3><p>${list.length ? 'Pick up where you left off, or start fresh.' : 'Nothing here yet.'}</p></div></div>
        ${actions}
      </div>
      ${body}
      <p class="ch-error" role="status"></p>
      <button type="button" class="foot-terms ch-changelog">Changelog</button>
      <a class="foot-terms" data-feedback href="https://github.com/Cmphl/loadnado-public/issues" target="_blank" rel="noopener noreferrer">Feedback</a>
    </div>`;
  }

  function rowHtml(r, i) {
    const h = r.header || null;
    const sum = h
      ? `<span class="s"><b>${h.groups ?? 0}</b> groups</span><span class="bul">·</span><span class="s"><b>${h.pieces ?? 0}</b> pieces</span><span class="bul">·</span><span class="s"><b>${h.trailers ?? 0}</b> trailer${h.trailers === 1 ? '' : 's'}</span>${h.cubePct != null ? `<span class="bul">·</span><span class="s util"><span class="ubar"><i style="width:${Math.round(h.cubePct * 100)}%"></i></span><b>${Math.round(h.cubePct * 100)}%</b></span>` : ''}`
      : `<span class="s muted">${r.lapsed ? 'Reconnect to read summary' : 'No summary'}</span>`;
    return `<button type="button" class="ch-file${i === 0 ? ' sel' : ''}${r.lapsed ? ' lapsed' : ''}" data-id="${esc(r.id)}" role="option" aria-selected="${i === 0}">
      <span class="ch-thumb"></span>
      <span class="ch-main">
        <span class="ch-name">${esc(r.name || r.fileName)} <span class="ch-ext">${esc(r.fileName || '')}</span></span>
        <span class="ch-sum">${sum}</span>
      </span>
      <span class="ch-right">
        <span class="ch-when">${rel(h?.lastEdited || r.lastEdited)}</span>
        <span class="ch-open">${r.lapsed ? 'Reconnect' : 'Open'}</span>
      </span>
    </button>`;
  }

  function wire() {
    back.querySelector('.ch-changelog').addEventListener('click', handlers.onChangelog);
    back.querySelectorAll('.ch-btn').forEach((b) => b.addEventListener('click', () => {
      const act = b.dataset.act;
      if (act === 'new') run(handlers.onNew);
      else if (act === 'file') run(handlers.onOpenFile);
      else if (act === 'folder') run(handlers.onOpenFolder);
    }));
    back.querySelectorAll('.ch-file').forEach((f, i) => {
      f.addEventListener('click', () => run(() => handlers.onOpenRecent(f.dataset.id)));
      f.addEventListener('mouseenter', () => setSel(i));
    });
    back.addEventListener('mousedown', (e) => { if (e.target === back) run(handlers.onNew); }); // dismiss → Untitled
  }

  function setSel(i) {
    const files = back?.querySelectorAll('.ch-file'); if (!files || !files.length) return;
    sel = (i + files.length) % files.length;
    files.forEach((f, k) => { f.classList.toggle('sel', k === sel); f.setAttribute('aria-selected', k === sel); });
    files[sel].scrollIntoView({ block: 'nearest' });
  }

  function onKey(e) {
    if (!back || document.querySelector('dialog[open]')) return;
    const files = back.querySelectorAll('.ch-file');
    if (e.key === 'Escape') { e.preventDefault(); run(handlers.onNew); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); if (files.length) setSel(sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (files.length) setSel(sel - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (files.length) run(() => handlers.onOpenRecent(files[sel].dataset.id)); }
  }

  return { open, close };
}
