// render/trailer-views.js — multi-trailer workspace. 2D plans stack top-to-bottom in a
// column; the iso previews sit in a row to the right (each after the first overlaps a
// little into -x so the diagonal boxes line up). Each 2D plan is independently editable.
// A piece dragged from staging lands on WHICHEVER 2D plan is under the pointer (the drag
// is offered to every plan; only the one under the cursor shows a ghost and commits) —
// so a second trailer can always receive cargo. View-only: composes canvas2d/iso.

import { state, subscribe, setActiveTruck, manifestForTruck, renameTruck, unplace, containersForWorkspace, unloadPalletFromTrailer, loadPalletIntoTrailer } from '../core/state.js';
import { mountCanvas2D } from './canvas2d.js';
import { mountIso } from './iso.js';
import { mountBalanceBar } from './balance-bar.js';
import { session, onSession } from '../ui/session.js';
import { isPallet } from '../core/pallets.js';
import { setCanvasProvider, notifyPlaced } from '../ui/place-mode.js';
import { utilization } from '../core/weights.js';
import { openExpandView } from '../ui/expand-view.js';
import { lengthValue, formatWeight, formatVolume, formatArea } from '../core/units.js';
import { presentation, onPresentation, textureOn, labelsOn, inkClass } from '../ui/presentation.js';

export function mountTrailerViews(root, { onEdit }) {
  root.innerHTML = `<div class="tv-2col"></div><div class="tv-isorow"></div>`;
  // WYSIWYG: the SAME ink class the report shell wears, on the workspace. One CSS implementation
  // (the INK MODES block in styles.css), two mount points — never a second black-and-white path.
  const paintInk = () => { root.className = root.className.replace(/\brep-ink-\w+\b/g, '').trim();
    const c = inkClass(); if (c) root.classList.add(c); };
  paintInk();
  const twoCol = root.querySelector('.tv-2col');
  const isoRow = root.querySelector('.tv-isorow');
  const views = new Map(); // truckId -> { planEl, isoEl, c2d, isoView, nameEl, dimsEl, statEl }
  // Rapid-placement mode aims its ghost at whichever visible canvas is under the cursor: hand it a
  // LIVE view of the current 2D canvases (rebuild swaps them in/out as trailers are added/hidden).
  setCanvasProvider(() => [...views.values()].map((v) => v.c2d));
  onPresentation(() => { paintInk(); for (const v of views.values()) { v.c2d.redraw?.(); v.isoView.redraw?.(); } });

  function makeCard(truck) {
    const planEl = document.createElement('div');
    planEl.className = 'tv-card tv-plan' + (isPallet(truck) ? ' tv-pallet' : '');
    planEl.dataset.truck = truck.id;
    planEl.innerHTML = `
      <div class="tv-head">
        <div class="tv-id"><input class="tv-name" title="Rename trailer" spellcheck="false"><span class="tv-dims"></span></div>
        <span class="tv-active">active · drop target</span>
        <span class="tv-stat"></span>
      </div>
      <div class="tv-2d"><canvas class="tv-c2d"></canvas></div>
      <div class="tv-balance" title="Load balance along the trailer: green = even, red = a spot is too heavy. Tick = actual centre of gravity vs the ideal."><canvas class="tv-cbal"></canvas></div>`;
    const nameEl = planEl.querySelector('.tv-name');
    nameEl.addEventListener('click', (e) => e.stopPropagation()); // click to edit, don't just re-activate
    nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nameEl.blur(); } });
    nameEl.addEventListener('change', () => { const v = nameEl.value.trim(); if (v && v !== truck.label) renameTruck(truck.id, v); else nameEl.value = truck.label; });
    const c2d = mountCanvas2D(planEl.querySelector('.tv-c2d'), {
      getTruckId: () => truck.id,
      getGridStep: () => session.gridStep,
      getSnapStack: () => session.snapStack,
      getSnapSensitivity: () => session.snapSensitivity,
      getSnapEdge: () => session.snapEdge,
      getAlignShow: () => session.alignShow,
      getAlignSnap: () => session.alignSnap,
      getAlignReveal: () => session.alignReveal,
      getAlignPull: () => session.alignPull,
      getEdgeSlide: () => session.edgeSlide,
      getGroupRestack: () => session.groupRestack,
      getGroupSettle: () => session.groupSettle,
      getAbsScale: () => session.absScale,
      getSpotGroup: () => session.spotGroup,
      getHighlight: () => session.highlightIds,
      getCursorMode: () => session.cursorMode,
      getLockUnitCargo: () => session.lockUnitCargo,
      getLabels: () => labelsOn(),   // the Presentation bar governs every surface, not just the 3D view
      onEdit,
      onActivate: (id) => setActiveTruck(id), // interacting with a trailer makes it active
      onMovePickup: (itemId, ev) => startMove(itemId, ev), // lift a placed piece → offer to all trailers
      onGroupMove: (members, ev, grab) => startGroupMove(members, ev, grab), // box selection → offer the group to all trailers
      onUnitEject: (baseId) => { // dragged a bound pallet unit off the deck
        const base = state.items.get(baseId);
        if (base?.kind === 'pallet') unloadPalletFromTrailer(baseId); // → back to a pallet in staging
        else unplace(baseId); // generic unit → whole unit returns to staging
      },
      onPlace: (itemId, truckId) => notifyPlaced(itemId, truckId), // rapid-placement: advance the queue
      // Rapid-placement click-commit for a LOADED PALLET (E-mode): same mutation the drag path's
      // onDrop already makes, just triggered by a click instead of a pointer release. Returns ok so
      // the ghost can reject-nudge on a genuine failure (e.g. trailer has no room left).
      onPalletPlace: (palletId, truckId, pos, rot) => loadPalletIntoTrailer(palletId, truckId, pos, rot).ok,
    });
    // Balance/axle bar is trailer-only; a pallet has no axles, so drop it from pallet cards.
    let bal = null;
    if (isPallet(truck)) planEl.querySelector('.tv-balance').remove();
    else bal = mountBalanceBar(planEl.querySelector('.tv-cbal'), { getTruckId: () => truck.id });
    planEl.querySelector('.tv-head').addEventListener('click', () => setActiveTruck(truck.id));

    const isoEl = document.createElement('div');
    isoEl.className = 'tv-iso-card';
    isoEl.dataset.truck = truck.id;
    isoEl.innerHTML = `<div class="tv-iso"><canvas class="tv-ciso"></canvas>`
      + `<button type="button" class="tv-iso-expand" title="Expand the 3D view (rotate around it)">⤢ Expand</button>`
      + `</div><div class="tv-iso-cap"></div>`;
    const isoView = mountIso(isoEl.querySelector('.tv-ciso'), { getTruckId: () => truck.id, getSpotGroup: () => session.spotGroup, getAbsScale: () => session.absScale, getHighlight: () => session.highlightIds,
      // The presentation store, read live — same values the printed sheet will use.
      getTexture: () => textureOn(), getLabels: () => labelsOn(), getTier: () => presentation().tier,
      getGhosts: () => presentation().ghosts !== false });
    isoEl.querySelector('.tv-iso-expand').addEventListener('click', (e) => { e.stopPropagation(); setActiveTruck(truck.id); openExpandView(truck.id); });
    isoEl.addEventListener('click', () => setActiveTruck(truck.id));

    return {
      planEl, isoEl, c2d, isoView, bal,
      nameEl: planEl.querySelector('.tv-name'),
      dimsEl: planEl.querySelector('.tv-dims'),
      statEl: planEl.querySelector('.tv-stat'),
      capEl: isoEl.querySelector('.tv-iso-cap'),
    };
  }

  const pct = (f) => `${Math.round(f * 100)}%`;

  // Assessment header (import-manager audience): pcs · CUBE% (raw) · FLOOR% (raw) · WEIGHT% (raw).
  // Cube/floor answer "am I out of BOX vs out of DECK"; weight answers "am I out of PAYLOAD" — they
  // routinely disagree, so all three are shown, each with its raw current/total alongside the %.
  // The HIGHEST is the BINDING constraint (what's actually limiting this load) and is marked
  // B&W-safe (bold + underline + a ‹ glyph, never colour alone). All values are formatted from
  // utilization() stats — no cube/floor/weight math here. Ties (≤1 pt) mark both.
  function statHtml(rows, truck) {
    const u = utilization(truck, rows); // reads shipped-excluded rows (manifestForTruck default)
    const vu = session.volumeUnit, lu = session.lengthUnit, wu = session.weightUnit;
    const metrics = [
      { label: 'CUBE', v: u.cubePct, raw: `${formatVolume(u.cubeUsed, vu)} / ${formatVolume(u.cube, vu)}` },
      { label: 'FLOOR', v: u.floorPct, raw: `${formatArea(u.floorUsed, lu)} / ${formatArea(u.floorArea, lu)}` },
      { label: 'WEIGHT', v: u.weightPct, raw: u.grossLimit ? `${formatWeight(u.gross, wu)} / ${formatWeight(u.grossLimit, wu)}` : formatWeight(u.gross, wu) }, // % null when the truck has no gross cap
    ];
    const eligible = metrics.filter((m) => m.v != null);
    const max = eligible.length ? Math.max(...eligible.map((m) => m.v)) : 0;
    const spans = metrics.map((m) => {
      if (m.v == null) return `<span class="tv-util tv-util-na">${m.label} — <span class="tv-stat-raw">(${m.raw})</span></span>`;
      const binding = max > 0 && m.v >= max - 0.01; // within ~1 point of the top → mark (covers ties)
      return `<span class="tv-util${binding ? ' binding' : ''}">${binding ? '<span class="tv-bind-mk" aria-hidden="true">‹</span>' : ''}${m.label} ${pct(m.v)} <span class="tv-stat-raw">(${m.raw})</span></span>`;
    }).join(' · ');
    return `${rows.length} pcs · ${spans}`;
  }

  function syncCard(truck, v) {
    const rows = manifestForTruck(truck.id);
    const active = truck.id === state.activeTruckId;
    if (document.activeElement !== v.nameEl) v.nameEl.value = truck.label; // don't clobber mid-edit
    // Full container dimensions. For a pallet, H = BUILT height (deck + tallest stack), so 2D + 3D
    // read the real footprint × current height rather than the max-stack ceiling.
    const builtH = isPallet(truck)
      ? (truck.deck || 0) + rows.reduce((mx, r) => Math.max(mx, r.placement.z + r.item.h), 0)
      : truck.h;
    const lu = session.lengthUnit;
    const dims = `${lengthValue(truck.l, lu)} × ${lengthValue(truck.w, lu)} × ${lengthValue(builtH, lu)} ${lu}`;
    v.dimsEl.textContent = dims;
    v.statEl.innerHTML = statHtml(rows, truck);
    v.capEl.textContent = `${truck.label} — iso · ${dims}`;
    v.planEl.classList.toggle('active', active);
    v.isoEl.classList.toggle('active', active);
  }

  function rebuild() {
    // Hidden trailers/pallets are dropped from the view column (their tab + cargo stay).
    const trucks = containersForWorkspace(session.workspace).filter(t => !session.hiddenTrucks.has(t.id));
    const wanted = new Set(trucks.map(t => t.id));
    // Tear down cards for containers not in THIS workspace (or removed entirely).
    for (const [id, v] of views) {
      if (!wanted.has(id)) { v.c2d.destroy(); v.isoView.destroy(); v.bal?.destroy(); v.planEl.remove(); v.isoEl.remove(); views.delete(id); }
    }
    twoCol.querySelector('.tv-empty')?.remove();
    if (!trucks.length) {
      const msg = session.workspace === 'palletize' ? 'No pallets — add one from the tabs above.' : 'No trailers — add one from the tabs above.';
      twoCol.innerHTML = `<p class="tv-empty">${msg}</p>`; isoRow.innerHTML = ''; return;
    }
    for (const t of trucks) {                      // append in truck order (keeps ordering stable)
      let v = views.get(t.id);
      if (!v) { v = makeCard(t); views.set(t.id, v); }
      twoCol.appendChild(v.planEl);
      isoRow.appendChild(v.isoEl);
      syncCard(t, v);
    }
  }

  subscribe((evt) => {
    if (['truck:add', 'truck:remove', 'state:load'].includes(evt.type)) rebuild();
    else if (evt.type === 'truck:active') for (const [id, v] of views) { const on = id === state.activeTruckId; v.planEl.classList.toggle('active', on); v.isoEl.classList.toggle('active', on); }
    else if (['placement:set', 'placement:clear', 'truck:margins', 'truck:rename', 'group:rename', 'group:color', 'item:update'].includes(evt.type))
      for (const [id, v] of views) { const t = state.trucks.get(id); if (t) syncCard(t, v); }
  });
  onSession((evt) => {
    if (evt.type === 'grid:change' || evt.type === 'cursor:change') for (const v of views.values()) v.c2d.redraw();
    else if (evt.type === 'scale:change' || evt.type === 'spotlight:change' || evt.type === 'highlight:change') for (const v of views.values()) { v.c2d.redraw(); v.isoView.redraw(); }
    else if (evt.type === 'workspace:change' || evt.type === 'hidden:change') rebuild();
    else if (evt.type === 'units:change') for (const [id, v] of views) { const t = state.trucks.get(id); if (t) syncCard(t, v); v.c2d.redraw(); }
  });

  // Move a PLACED piece: offer the drag to every 2D plan, so it can be dropped onto any
  // trailer (truck→truck). place() is keyed by itemId, so landing on a new trailer moves it
  // there automatically. If it lands on none, we return it to staging exactly once.
  function startMove(itemId, ev) {
    let committed = false;
    const onCommit = () => { committed = true; };
    for (const v of views.values()) v.c2d.beginMove(itemId, ev, onCommit);
    const onUp = () => {
      window.removeEventListener('pointerup', onUp); // runs after every canvas's own drop handler
      if (!committed) unplace(itemId);
    };
    window.addEventListener('pointerup', onUp);
  }

  // Move a box-SELECTION (many pieces) across trailers: offer the group ghost to every 2D plan; the
  // one under the cursor commits (places them all).
  //
  // A REFUSAL IS NOT AN EJECTION. This used to unplace every member whenever no plan committed,
  // which meant a selection that was legally on a deck a second ago left it entirely because the
  // operator nudged it two inches into a neighbour. On a packed trailer that is most drops, and it
  // reads as the tool throwing the work away rather than as "not there".
  //
  // The two cases have to be told apart, and only the canvas can tell them apart:
  //   - dropped over a deck, still no room even after the nearest-fit search -> onReject. Leave the
  //     pieces alone. They were never unplaced during the drag, so doing nothing IS restoring them
  //     to the arrangement they had, which we know was legal because they were sitting in it.
  //   - dropped over no deck at all -> nothing fires. That is the deliberate unload gesture, and it
  //     still sends the selection to staging.
  function startGroupMove(members, ev, grab = null) {
    let committed = false, refused = false;
    const onCommit = () => { committed = true; };
    const onReject = () => { refused = true; };
    // `grab` was measured by the plan the pointer is over and is passed to all of them: it is a
    // spot on the load, identical in every plan, and each trailer has its own scale unless absolute
    // scaling is on — so a per-canvas measurement would give each a different answer.
    for (const v of views.values()) v.c2d.beginGroupMove(members, ev, onCommit, onReject, grab);
    const onUp = () => {
      window.removeEventListener('pointerup', onUp);
      if (committed || refused) return;
      // OFF EVERY DECK — the deliberate unload. A bound unit must leave through onUnitEject
      // (unloadPalletFromTrailer), which rebuilds the pallet container so the build survives.
      // Calling unplace() on a slab instead drops every member placement AND consumes the slab
      // item, so the pallet is destroyed and its cartons land loose in staging — which is exactly
      // what marqueeing a pallet and dragging it off used to do. Members are never unplaced
      // individually: ejecting the unit has already moved them onto the rebuilt pallet, and a
      // second unplace would strip them straight back off it.
      const units = new Set(), loose = [];
      for (const m of members) {
        const pl = state.placements.get(m.itemId);
        if (pl?.unitId) units.add(pl.unitId); else loose.push(m.itemId);
      }
      for (const baseId of units) {
        const base = state.items.get(baseId);
        if (base?.kind === 'pallet') unloadPalletFromTrailer(baseId); else unplace(baseId);
      }
      for (const id of loose) unplace(id);
    };
    window.addEventListener('pointerup', onUp);
  }

  rebuild();

  // Staging drag: offer it to EVERY 2D plan. Each maps the pointer to its own canvas;
  // only the plan under the cursor shows a ghost and commits the drop. This lets any
  // trailer (not just the "active" one) receive cargo.
  return {
    startDragFromStaging: (itemId, ev) => {
      for (const v of views.values()) v.c2d.startDragFromStaging(itemId, ev);
    },
    // Drag a LOADED PALLET from the staging box onto a trailer: offer the footprint ghost + slot
    // suggestions to every plan (like a staging drag); the plan under the cursor commits the load
    // exactly once (loadPalletIntoTrailer materialises the slab + moves the cartons as a unit).
    startPalletDrag: (palletId, ev) => {
      const pal = state.trucks.get(palletId); if (!pal) return;
      let committed = false;
      const onDrop = (truckId, pos, rot) => { if (committed) return; committed = true; loadPalletIntoTrailer(palletId, truckId, pos, rot); };
      for (const v of views.values()) v.c2d.startPalletDrag(pal, ev, onDrop);
    },
  };
}
