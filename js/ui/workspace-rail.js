// ui/workspace-rail.js — panel switching (Surface 1, revised). Two entry points drive ONE toggle state:
//   • a slim left-edge RAIL that stays out of the way (just a grip) and reveals its 3 icons on hover;
//   • a HAMBURGER (☰) in the top header — the always-there backup — whose dropdown lists Groups /
//     Intake / History as checkable toggles, plus "Settings…" (a standalone app-wide settings popup,
//     the future home for Loadnado-wide options; currently the OpenAI key + model).
// Panels: GROUPS = docked (shrinks canvas), INTAKE/HISTORY = overlays (float, no reflow). Default:
// Groups on. All off → canvas full-bleed.

const LABELS = { groups: 'Groups', intake: 'Intake', history: 'History' };
const ICONS = {
  groups: '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10 2.5 17.5 6 10 9.5 2.5 6 10 2.5Z"/><path d="M3 10l7 3.3L17 10"/><path d="M3 14l7 3.3L17 14"/></svg>',
  intake: '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12v3.5A1.5 1.5 0 0 0 4.5 17h11a1.5 1.5 0 0 0 1.5-1.5V12"/><path d="M6.5 8.5 10 12l3.5-3.5"/><path d="M10 12V3"/></svg>',
  history: '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6"/><path d="M4 3v3h3"/><path d="M10 6.5V10l2.5 1.6"/></svg>',
};

export function mountWorkspaceRail(rail, { doc } = {}) {
  const main = document.getElementById('app-main');
  const header = document.querySelector('header');
  const dock = document.getElementById('dock-groups');
  const ov = { intake: document.getElementById('ov-intake'), history: document.getElementById('ov-history') };
  const hamburger = document.getElementById('wk-hamburger');
  const settings = document.getElementById('settings-modal');
  const st = { groups: true, intake: false, history: false };
  const btns = {};

  // --- rail: 3 always-visible icon buttons (clarity — no hover-to-reveal) ---
  rail.innerHTML = '';
  for (const k of ['groups', 'intake', 'history']) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'wk-btn'; b.title = `${LABELS[k]} panel`; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="wk-ico">${ICONS[k]}</span><span class="wk-lbl">${LABELS[k]}</span>`;
    b.addEventListener('click', () => { st[k] = !st[k]; apply(); });
    rail.appendChild(b); btns[k] = b;
  }

  // --- overlays: fixed, floating over the canvas; DRAGGABLE by their title bar (like the E-mode
  // panel). Per-panel width. Anchored to the header HEIGHT (not its live bottom), so scrolling never
  // pushes them off-screen. Once a user drags one, we keep that position (moved[k]) and only clamp. ---
  const OVW = { intake: 470, history: 420 }, GAP = 12, LEFT = 62;
  const moved = { intake: false, history: false };
  const overlayTop = () => (header?.getBoundingClientRect().height || 52) + 12; // scroll-independent
  function clampInto(el) {
    const r = el.getBoundingClientRect();
    const maxX = Math.max(6, window.innerWidth - r.width - 6);
    const maxY = Math.max(6, window.innerHeight - Math.min(r.height, window.innerHeight - 24) - 6);
    el.style.left = Math.min(Math.max(6, parseFloat(el.style.left) || 0), maxX) + 'px';
    el.style.top = Math.min(Math.max(6, parseFloat(el.style.top) || 0), maxY) + 'px';
  }
  function place() {
    const top = overlayTop();
    const maxH = window.innerHeight - top - 14;
    let x = LEFT;
    for (const k of ['intake', 'history']) {
      const el = ov[k]; if (!el || el.hidden) continue;
      el.style.width = OVW[k] + 'px';
      el.style.maxHeight = maxH + 'px';
      if (moved[k]) clampInto(el);
      else { el.style.right = 'auto'; el.style.top = top + 'px'; el.style.left = x + 'px'; }
      x += OVW[k] + GAP;
    }
  }

  // --- overlay chrome: a draggable title bar with tools (Expand for intake, Close) at the top-right ---
  function makeDraggable(el, handle, k) {
    handle.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('button')) return; // let the tool buttons work
      ev.preventDefault();
      const r = el.getBoundingClientRect();
      const offX = ev.clientX - r.left, offY = ev.clientY - r.top;
      el.classList.add('wk-ov-dragging');
      const onMove = (e) => {
        moved[k] = true; el.style.right = 'auto';
        el.style.left = Math.max(6, e.clientX - offX) + 'px';
        el.style.top = Math.max(6, e.clientY - offY) + 'px';
        clampInto(el);
      };
      const onUp = () => { el.classList.remove('wk-ov-dragging'); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
      window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
    });
  }
  for (const k of ['intake', 'history']) {
    const el = ov[k]; if (!el || el.querySelector('.wk-ov-head')) continue;
    const head = document.createElement('div'); head.className = 'wk-ov-head';
    head.innerHTML = `<span class="wk-ov-title">${LABELS[k]}</span><span class="wk-ov-tools"></span>`;
    const tools = head.querySelector('.wk-ov-tools');
    if (k === 'intake') { // Expand lives at the overlay's top-right; it drives the importer's own expand
      const ex = document.createElement('button'); ex.type = 'button'; ex.className = 'wk-ov-tool wk-ov-expand';
      ex.title = 'Open intake in a large window'; ex.textContent = '⤢';
      ex.addEventListener('click', () => document.querySelector('#import .imp-expand')?.click());
      tools.appendChild(ex);
    }
    const cl = document.createElement('button'); cl.type = 'button'; cl.className = 'wk-ov-tool wk-ov-close';
    cl.title = `Hide ${LABELS[k]}`; cl.textContent = '✕';
    cl.addEventListener('click', () => { st[k] = false; apply(); });
    tools.appendChild(cl);
    el.insertBefore(head, el.firstChild);
    makeDraggable(el, head, k);
  }

  function apply() {
    for (const k of ['groups', 'intake', 'history']) { btns[k].classList.toggle('on', st[k]); btns[k].setAttribute('aria-pressed', String(st[k])); }
    dock.hidden = !st.groups;
    main.classList.toggle('wk-no-dock', !st.groups);
    ov.intake.hidden = !st.intake;
    ov.history.hidden = !st.history;
    place();
    if (menu) renderMenuChecks();
  }
  window.addEventListener('resize', place); // overlays are position:fixed → no scroll listener needed

  // --- header hamburger dropdown (the reliable backup) ---
  let menu = null;
  const closeMenu = () => { if (!menu) return; menu.remove(); menu = null; hamburger.setAttribute('aria-expanded', 'false'); document.removeEventListener('pointerdown', onDocDown, true); document.removeEventListener('keydown', onEsc, true); };
  const onDocDown = (e) => { if (menu && !menu.contains(e.target) && e.target !== hamburger) closeMenu(); };
  const onEsc = (e) => { if (e.key === 'Escape') closeMenu(); };
  function renderMenuChecks() {
    if (!menu) return;
    for (const k of ['groups', 'intake', 'history']) menu.querySelector(`[data-k="${k}"] .wk-mi-ck`).textContent = st[k] ? '✓' : '';
    const syncCk = menu.querySelector('[data-act="autosync"] .wk-mi-ck');
    if (syncCk) syncCk.textContent = doc?.isAutosync() ? '✓' : '';
  }
  // File actions (New/Open/Save/Save As/Rename/Autosync) — formerly a separate dropdown under the
  // document name; the name is now just a label, so this ☰ menu is the one place for them.
  const FILE_ITEMS = [
    { act: 'new', label: 'New load' },
    { act: 'open', label: 'Open load…' },
    { sep: true },
    { act: 'save', label: 'Save' },
    { act: 'saveas', label: 'Save As…' },
    { act: 'rename', label: 'Rename load…' },
    { sep: true },
    { act: 'autosync', label: `<span class="wk-mi-ck"></span>Autosync to file` },
  ];
  function openMenu() {
    if (menu) { closeMenu(); return; }
    menu = document.createElement('div'); menu.className = 'wk-menu'; menu.setAttribute('role', 'menu');
    menu.innerHTML =
      (doc ? '<div class="wk-mi-h">File</div>'
        + FILE_ITEMS.map((it) => it.sep ? '<div class="wk-mi-sep"></div>' : `<button type="button" class="wk-mi" data-act="${it.act}">${it.label}</button>`).join('')
        + '<div class="wk-mi-sep"></div>' : '')
      + '<div class="wk-mi-h">Panels</div>'
      + ['groups', 'intake', 'history'].map((k) => `<button type="button" class="wk-mi" data-k="${k}"><span class="wk-mi-ck"></span>${LABELS[k]}</button>`).join('')
      + '<div class="wk-mi-sep"></div>'
      + '<button type="button" class="wk-mi" data-act="settings">⚙ Settings…</button>';
    document.body.appendChild(menu);
    const r = hamburger.getBoundingClientRect();
    menu.style.left = r.left + 'px'; menu.style.top = (r.bottom + 6) + 'px';
    renderMenuChecks();
    menu.querySelectorAll('.wk-mi[data-k]').forEach((mi) => mi.addEventListener('click', () => { const k = mi.dataset.k; st[k] = !st[k]; apply(); }));
    menu.querySelector('[data-act="settings"]').addEventListener('click', () => { closeMenu(); openSettings(); });
    if (doc) {
      menu.querySelectorAll('.wk-mi[data-act]:not([data-act="settings"])').forEach((b) => b.addEventListener('click', async () => {
        const act = b.dataset.act; closeMenu();
        if (act === 'new') await doc.newDocument();
        else if (act === 'open') await doc.openChooser();
        else if (act === 'save') await doc.saveOrSaveAs();
        else if (act === 'saveas') await doc.saveAs();
        else if (act === 'rename') doc.startDocRename(); // inline edit — NOT window.prompt() (Electron throws on it)
        else if (act === 'autosync') doc.setAutosync(!doc.isAutosync());
      }));
    }
    hamburger.setAttribute('aria-expanded', 'true');
    setTimeout(() => { document.addEventListener('pointerdown', onDocDown, true); document.addEventListener('keydown', onEsc, true); }, 0);
  }
  hamburger?.addEventListener('click', openMenu);
  doc?.onDoc(() => { if (menu) renderMenuChecks(); }); // keep the Autosync check in sync if it flips elsewhere

  // --- app-wide settings popup ---
  function openSettings() {
    if (!settings) return;
    settings.hidden = false;
    document.addEventListener('keydown', onSetEsc, true);
  }
  function closeSettings() { if (settings) settings.hidden = true; document.removeEventListener('keydown', onSetEsc, true); }
  const onSetEsc = (e) => { if (e.key === 'Escape') closeSettings(); };
  settings?.querySelector('.set-close')?.addEventListener('click', closeSettings);
  settings?.addEventListener('mousedown', (e) => { if (e.target === settings) closeSettings(); });

  apply();
  return { apply, openSettings, isOpen: (k) => !!st[k] };
}
