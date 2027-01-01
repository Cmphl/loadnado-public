// ui/trucks.js — multi-truck tab bar + workspace toolbar (build step 5).
// Tabs switch the active truck (the canvas + manifest follow it); "+ trailer" builds
// one from the equipment catalog; × removes a trailer (its items return to staging).
// Also hosts the snap-grid selector. View-only: it calls core mutators, holds no data.

import { state, subscribe, addTruck, setActiveTruck, removeTruck, manifestForTruck, setTruckMargins, unplace, place, stagingItems, setLooseLoadPolicy, setStacking, containersForWorkspace, duplicatePallet, nextNumberedLabel, setShipped, shippedRowsForTruck } from '../core/state.js';
import { openContextMenu } from './context-menu.js';
import { confirmDialog } from './confirm.js';
import { openAutopack } from './autopack-dialog.js';
import { equipmentList, truckFromEquipment } from '../core/equipment.js';
import { palletTypeList, palletContainerFromType } from '../core/pallets.js';
import { normMargins } from '../core/model.js';
import { footprint } from '../core/geometry.js';
import { proposePacking } from '../core/pack/extreme-points.js';
import { session, onSession, setGridStep, setSnapStack, setSnapSensitivity, setSnapEdge, setEdgeSlide, setGroupRestack, setGroupSettle, setAlignShow, setAlignSnap, setAlignReveal, setAlignPull, setAbsScale, setWorkspace, toggleTruckHidden, showAllTrucks, hideOthers, setCursorMode, setLockUnitCargo, setUnits } from './session.js';
import { LENGTH_UNITS, WEIGHT_UNITS, VOLUME_UNITS, volumeLabel, lengthValue, toCanonLength } from '../core/units.js';
import { isAutoReplace, setAutoReplace, onPlaceMode, resetPanelPos } from './place-mode.js';
import { onPresentation } from './presentation.js';
import { presentationControls, wirePresentationControls } from './presentation-bar.js';

const GRID_PRESETS = [1, 2, 6, 12]; // inches

/** Attribute-safe text. The L1 tooltips are sentences, so they carry quotes and apostrophes. */
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Autosort cartons onto a pallet deck: as little overhang as possible, uniform fit.
 * Packs into the deck expanded by a small symmetric tolerance (so a slightly-oversize carton
 * still lands rather than being rejected), then — when the pallet started empty — centres the
 * whole carton block on the deck so any residual overhang is even on all sides.
 */
function autosortOntoPallet(pallet, cartons, preventCrush) {
  const TOL = 3; // inches of symmetric overhang tolerance
  const existing = manifestForTruck(pallet.id);
  const synth = { ...pallet, l: pallet.l + 2 * TOL, w: pallet.w + 2 * TOL };
  const existingShift = existing.map(({ item, placement }) => ({ item, placement: { ...placement, x: placement.x + TOL, y: placement.y + TOL } }));
  const res = proposePacking(cartons, synth, { existing: existingShift, preventCrush, stacking: state.stacking });
  // Undo the tolerance origin shift → real deck frame (x may be slightly negative = overhang).
  const placements = res.placements.map(p => createPlacementLike(p, -TOL));
  if (!existing.length && placements.length) {
    const byId = new Map(cartons.map(i => [i.id, i]));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of placements) {
      const f = footprint(byId.get(p.itemId), p.rot);
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + f.w); maxY = Math.max(maxY, p.y + f.d);
    }
    const dx = (pallet.l - (maxX - minX)) / 2 - minX, dy = (pallet.w - (maxY - minY)) / 2 - minY;
    for (const p of placements) { p.x += dx; p.y += dy; }
  }
  return { placements, leftovers: res.leftovers, stats: res.stats };
}
/** Shallow-copy a proposed placement, shifting x/y by `d` (keeps truckId/z/rot/etc). */
function createPlacementLike(p, d) { return { ...p, x: p.x + d, y: p.y + d }; }

/** After margins tighten, drop any piece now inside a keep-out (back to staging). */
function revalidateMargins(truck) {
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  for (const { placement: p, item } of manifestForTruck(truck.id)) {
    const f = footprint(item, p.rot);
    if (p.x < m.nose || p.y < m.side || p.x + f.w > truck.l - m.tail || p.y + f.d > truck.w - m.side) unplace(item.id);
  }
}

export function mountTrucks(root) {
  let autoStat = ''; // result of the last auto-pack; survives the re-renders each place() triggers
  const lastEq = { trailer: null, palletize: null }; // remember the last add-selection per workspace
  function render() {
    const settingsOpen = root.querySelector('.trk-settings')?.open; // preserve across the rebuild below —
    // otherwise changing a unit from inside the Settings panel (units:change re-renders this whole
    // toolbar) collapses the very panel the user is sitting in.
    const ws = session.workspace;
    const palletize = ws === 'palletize';
    const trucks = containersForWorkspace(ws);
    const active = state.activeTruckId && trucks.some(c => c.id === state.activeTruckId) ? state.trucks.get(state.activeTruckId) : null;
    const mg = active ? (active.margins || { nose: 0, tail: 0, side: 0 }) : { nose: 0, tail: 0, side: 0 };
    const catalog = palletize ? palletTypeList() : equipmentList();
    // Remember the last-picked equipment so a user adding several of the same doesn't re-scan the list.
    const selEqId = (lastEq[ws] && catalog.some(e => e.id === lastEq[ws])) ? lastEq[ws] : catalog[0]?.id;
    const selEqLabel = catalog.find(e => e.id === selEqId)?.label || (palletize ? 'pallet' : 'container');
    const eqOpts = catalog.map(e => `<option value="${e.id}"${e.id === selEqId ? ' selected' : ''}>${e.label}</option>`).join('');
    const gridOpts = GRID_PRESETS.map(n => `<option value="${n}"${session.gridStep === n ? ' selected' : ''}>${n}"</option>`).join('');
    root.innerHTML = `
      <div class="ws-tabs" role="tablist">
        <button class="ws-tab${palletize ? '' : ' active'}" data-ws="trailer" role="tab">Trailer</button>
        <button class="ws-tab${palletize ? ' active' : ''}" data-ws="palletize" role="tab">Palletize</button>
      </div>
      <div class="trk-tabs"></div>
      <div class="trk-tools">
        <div class="trk-actions">
          <span class="trk-add"><select class="trk-eq">${eqOpts}</select><button class="trk-addbtn" type="button">+ ${selEqLabel}</button></span>
          <span class="trk-autopack-wrap" title="Auto-pack unplaced cargo into the active trailer (Extreme-Point heuristic). Proposes a layout you can then drag to refine; one undo reverts it.">
            <button class="trk-autopack" type="button">Auto-pack…</button>
            <span class="trk-autostat" aria-live="polite">${autoStat}</span></span>
          <span class="trk-cursor" title="Select mode picks one piece at a time. Box-select lets you drag a rectangle over empty deck to grab every piece it touches, then move them together (Shift while dragging carries whole stacks).">Cursor
            <button type="button" class="trk-curbtn${session.cursorMode !== 'box' ? ' active' : ''}" data-mode="select">Select</button><button type="button" class="trk-curbtn${session.cursorMode === 'box' ? ' active' : ''}" data-mode="box">Box select</button></span>
          <span class="trk-rapid" title="Rapid placement: click a staging group to select it, press E to carry a ghost onto the cursor, left-click to drop it (only where it fits). W/S step up/down the real stack faces under the cursor; Esc exits. Auto-replace loads the next identical piece automatically (Ctrl+E).">Rapid place
            <label class="trk-autorep"><input type="checkbox" class="trk-autorepchk"${isAutoReplace() ? ' checked' : ''}> Auto-replace</label>
            <button type="button" class="trk-panelreset" title="Return the rapid-place box to its default position">Reset box ⤢</button></span>
          <span class="trk-grid">Snap grid <select class="trk-gridsel">${gridOpts}</select></span>
        </div>
        <div class="trk-grp"><span class="trk-grp-l">Placement rules</span>
          <label class="trk-nocrush" title="Never stack a heavier piece on a lighter one — by hand, and as auto-pack's default (safer, but may fit fewer pieces). Weight-cap limits always apply."><input type="checkbox" class="trk-nocrushchk"${state.stacking?.noCrush !== false ? ' checked' : ''}> No crush</label>
          <label class="trk-stacklim" title="Refuse a stack taller than a piece's rated layers — “stack 2 high” on the packing list, or the Stack column in the import review. A loaded pallet counts as one layer. Auto-pack always respects these limits."><input type="checkbox" class="trk-stacklimchk"${state.stacking?.stackLimits !== false ? ' checked' : ''}> Respect stack limits</label>
          <label class="trk-tip" title="Account for tip-over height: taller pieces must sit further from the support edge (resist braking/cornering). Off = flat 2D check only."><input type="checkbox" class="trk-tipchk"${(state.stacking?.tipG ?? 0.5) > 0 ? ' checked' : ''}> Height-aware</label>
          <label class="trk-loose" title="Whether a bare (un-palletized) carton may be loaded straight onto a trailer. Loose cartons are flagged, not blocked, unless set to block.">Loose cartons
            <select class="trk-loosesel">
              <option value="allow-silent"${state.looseLoadPolicy !== 'block' ? ' selected' : ''}>allow</option>
              <option value="block"${state.looseLoadPolicy === 'block' ? ' selected' : ''}>block</option>
            </select></label>
          <label class="trk-support" title="Minimum % of a piece's base that must rest on support to stack it (higher = less overhang allowed)">Min support <input type="number" class="trk-supsel" min="0" max="100" step="5" value="${Math.round((state.stacking?.minSupport ?? 0.9) * 100)}">%</label>
        </div>
        <div class="trk-grp"><span class="trk-grp-l">Snapping</span>
          <label class="trk-snapstack" title="Drop a piece over another to stack it (smaller pieces centre automatically)"><input type="checkbox" class="trk-snapchk"${session.snapStack ? ' checked' : ''}> To stack</label>
          <label class="trk-snapedge" title="While dragging, snap a piece flush against the trailer's interior walls"><input type="checkbox" class="trk-edgechk"${session.snapEdge ? ' checked' : ''}> To wall</label>
          <label class="trk-edgeslide" title="Keep a piece inside the trailer (flush to the wall) when the cursor drifts a little past it, instead of ejecting to staging"><input type="checkbox" class="trk-slidechk"${session.edgeSlide ? ' checked' : ''}> Edge slide</label>
          <label class="trk-restack" title="Moving several pieces at once: let each one settle onto whatever is actually beneath it where it lands, instead of keeping the height it was carried at. A stack that brings its own supports is unaffected. Off = keep every height exactly, and refuse a move that would leave a piece in the air"><input type="checkbox" class="trk-restackchk"${session.groupRestack ? ' checked' : ''}> Re-stack groups</label>
          <label class="trk-gsettle" title="Moving several pieces at once: if they don't fit exactly where you let go, drop them in the nearest spot the whole selection does fit (up to 12in away). Either way the selection stays on the trailer — a refused drop leaves it where it was, it never goes back to staging"><input type="checkbox" class="trk-gsettlechk"${session.groupSettle ? ' checked' : ''}> Nearest fit</label>
          <label class="trk-snapsens" title="Wall snap reach in inches, with a minimum on-screen target. Stack slots use cursor position.">Snap pull <input type="range" class="trk-senssel" min="0" max="12" step="1" value="${session.snapSensitivity}"><span class="trk-sensval">${session.snapSensitivity}"</span></label>
        </div>
        <div class="trk-grp"><span class="trk-grp-l">Alignment guides</span>
          <label class="trk-algshow" title="While dragging, project guide lines across the trailer from every box edge/centre, the side walls and the centerline — so you can line pieces up by eye (even when far apart)"><input type="checkbox" class="trk-algshowchk"${session.alignShow ? ' checked' : ''}> Show</label>
          <label class="trk-algsnap" title="Pull the dragged piece onto a guide line. Loses to stack / wall snaps (those are more specific)"><input type="checkbox" class="trk-algsnapchk"${session.alignSnap ? ' checked' : ''}> Snap</label>
          <label class="trk-algrev" title="How close (inches) a piece's edge must be to a guide LINE before it fades in">Reveal <input type="range" class="trk-algrevsel" min="1" max="24" step="1" value="${session.alignReveal}"><span class="trk-algrevval">${session.alignReveal}"</span></label>
          <label class="trk-algpull" title="How close (inches) a piece's edge must be to a guide LINE before it snaps. Kept below the reveal radius (you see the line before it grabs) and below the abutment snap-pull (guide lines are far denser)">Align pull <input type="range" class="trk-algpullsel" min="0" max="8" step="0.5" value="${session.alignPull}"><span class="trk-algpullval">${session.alignPull}"</span></label>
        </div>
        <details class="trk-settings"${settingsOpen ? ' open' : ''}>
          <summary title="Set-once configuration">Settings</summary>
          <div class="trk-settings-body">
            <!-- Presentation lives inside Settings. It is a set-and-forget choice about
                 how the plan READS, not a per-placement control, so it does not earn a permanent row
                 in the toolbar next to the snapping and alignment controls used on every drag. -->
            <div class="trk-presrow pb-bar"><span class="trk-grp-l">Presentation</span>${presentationControls()}</div>
            <span class="trk-margins" title="Keep-out margins for the active trailer (${session.lengthUnit}). Cargo can't be placed here.">Margins&nbsp;${session.lengthUnit}
              N<input type="number" min="0" step="any" class="mg" data-k="nose" value="${lengthValue(mg.nose, session.lengthUnit)}"${active ? '' : ' disabled'}>
              T<input type="number" min="0" step="any" class="mg" data-k="tail" value="${lengthValue(mg.tail, session.lengthUnit)}"${active ? '' : ' disabled'}>
              S<input type="number" min="0" step="any" class="mg" data-k="side" value="${lengthValue(mg.side, session.lengthUnit)}"${active ? '' : ' disabled'}></span>
            <label class="trk-absscale" title="Scale every trailer by the largest truck, so a 26′ box looks smaller than a 53′ and identical cargo is the same size in both"><input type="checkbox" class="trk-abschk"${session.absScale ? ' checked' : ''}> Absolute scale</label>
            <label class="trk-overhang" title="Cartons routinely hang a little past a pallet's deck edge — normal freight behaviour, not an error. This is how far auto-stacking may let them, per edge, as a share of the carton's own size. 50% puts a carton's centreline exactly on the deck edge (the physical limit). Placement already reserves the pallet's TRUE extent, so an overhanging pallet can't be packed into by its neighbour."><input type="checkbox" class="trk-ohchk"${(state.stacking?.overhangPct ?? 0) > 0 ? ' checked' : ''}> Allow carton overhang
              <input type="number" class="trk-ohpct" min="0" max="50" step="5" value="${Math.round(state.stacking?.overhangPct ?? 0) || 25}"${(state.stacking?.overhangPct ?? 0) > 0 ? '' : ' disabled'}>%</label>
            <label class="trk-lockunit" title="When on (default), a loaded pallet's cartons can't be split off it from Trailer view — selecting any part of it and pressing Backspace/Delete ejects the whole pallet, cargo intact. Turn off to individually select and delete a single carton off a pallet right here (the old behaviour); detaching cargo is always possible in the Palletize workspace either way."><input type="checkbox" class="trk-lockunitchk"${session.lockUnitCargo ? ' checked' : ''}> Lock pallet cargo</label>
          </div>
        </details>
      </div>`;

    const tabs = root.querySelector('.trk-tabs');
    for (const t of trucks) {
      const n = manifestForTruck(t.id).length;
      const hidden = session.hiddenTrucks.has(t.id);
      const tab = document.createElement('div');
      tab.className = 'trk-tab' + (t.id === state.activeTruckId ? ' active' : '') + (hidden ? ' hidden' : '');
      tab.innerHTML = `<span class="trk-name">${esc(t.label)}</span><span class="trk-count">${n}</span>`;
      tab.addEventListener('click', () => setActiveTruck(t.id));
      if (palletize) { // right-click a pallet tab → duplicate the whole built pallet
        tab.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          openContextMenu(e.clientX, e.clientY, [{ label: 'Duplicate pallet', action: () => duplicatePallet(t.id) }]);
        });
      } else { // right-click a trailer tab → ship / unship its cargo (cargo lifecycle)
        tab.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const active = manifestForTruck(t.id); // unshipped pieces currently on the deck
          const shippedN = shippedRowsForTruck(t.id).length;
          openContextMenu(e.clientX, e.clientY, [
            { label: active.length ? `Ship trailer (${active.length})` : 'Ship trailer', disabled: !active.length, danger: true, action: async () => {
              const ids = active.map((r) => r.placement.itemId);
              const ok = await confirmDialog({
                title: 'Ship trailer',
                message: `Mark all ${ids.length} piece${ids.length === 1 ? '' : 's'} on ${t.label} shipped?`,
                note: 'This freezes the cargo and removes it from load calculations. You can unship later.',
                confirmLabel: 'Ship',
              });
              if (ok) setShipped(ids, true);
            } },
            { label: shippedN ? `Unship trailer (${shippedN})` : 'Unship trailer', disabled: !shippedN, action: async () => {
              const ids = shippedRowsForTruck(t.id).map((r) => r.placement.itemId);
              const ok = await confirmDialog({
                title: 'Unship trailer',
                message: `Unship ${ids.length} piece${ids.length === 1 ? '' : 's'} on ${t.label}?`,
                note: 'Cargo returns to the active plan and re-enters load calculations. You can ship it again later.',
                confirmLabel: 'Unship',
              });
              if (ok) setShipped(ids, false);
            } },
          ]);
        });
      }
      // eye toggle: hide/show this one's 2D+3D views without removing its cargo
      const eye = document.createElement('button');
      eye.type = 'button'; eye.className = 'trk-eye'; eye.textContent = hidden ? '🙈' : '👁';
      eye.title = hidden ? 'Show this view' : 'Hide this view (declutter)';
      eye.addEventListener('click', (e) => { e.stopPropagation(); toggleTruckHidden(t.id); });
      tab.appendChild(eye);
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'trk-x'; x.textContent = '×';
      x.title = `Remove ${palletize ? 'pallet' : 'trailer'} — its pieces return to staging`;
      x.addEventListener('click', (e) => { e.stopPropagation(); removeTruck(t.id); });
      tab.appendChild(x);
      tabs.appendChild(tab);
    }
    // "Hide others" — collapse every view except the active one (declutter to what you're loading).
    if (trucks.length > 1 && active) {
      const hideOthersBtn = document.createElement('button');
      hideOthersBtn.type = 'button'; hideOthersBtn.className = 'trk-hideothers';
      hideOthersBtn.textContent = 'Hide others';
      hideOthersBtn.title = 'Hide every view except the active one';
      hideOthersBtn.addEventListener('click', () => hideOthers(state.activeTruckId, trucks.map((t) => t.id)));
      tabs.appendChild(hideOthersBtn);
    }
    // "Show all" appears only while something in this workspace is hidden.
    if (trucks.some((t) => session.hiddenTrucks.has(t.id))) {
      const showAll = document.createElement('button');
      showAll.type = 'button'; showAll.className = 'trk-showall';
      showAll.textContent = 'Show all views';
      showAll.addEventListener('click', () => showAllTrucks());
      tabs.appendChild(showAll);
    }

    for (const b of root.querySelectorAll('.ws-tab')) {
      b.addEventListener('click', () => switchWorkspace(b.dataset.ws));
    }

    root.querySelector('.trk-eq').addEventListener('change', (e) => {
      lastEq[ws] = e.target.value; // remember for next time + reflect it in the button label
      const lbl = catalog.find(c => c.id === e.target.value)?.label || '';
      const b = root.querySelector('.trk-addbtn'); if (b) b.textContent = `+ ${lbl}`;
    });
    root.querySelector('.trk-addbtn').addEventListener('click', () => {
      const id = root.querySelector('.trk-eq').value;
      lastEq[ws] = id; // keep the selection so you can add several of the same in a row
      const t = palletize ? palletContainerFromType(id) : truckFromEquipment(id);
      t.label = nextNumberedLabel(t.label); // "26' Box Truck 1", "26' Box Truck 2", …
      addTruck(t); setActiveTruck(t.id);
    });
    root.querySelector('.trk-autopack')?.addEventListener('click', () => {
      // Open the options dialogue (choose groups → target, with mode-specific toggles).
      openAutopack(palletize ? 'palletize' : 'trailer');
    });
    // Both are the PLAN's stacking rules (state.stacking), like Min support and Height-aware beside them.
    root.querySelector('.trk-nocrushchk')?.addEventListener('change', (e) => setStacking({ noCrush: e.target.checked }));
    root.querySelector('.trk-stacklimchk')?.addEventListener('change', (e) => setStacking({ stackLimits: e.target.checked }));
    for (const b of root.querySelectorAll('.trk-curbtn')) b.addEventListener('click', () => setCursorMode(b.dataset.mode));
    root.querySelector('.trk-autorepchk')?.addEventListener('change', (e) => setAutoReplace(e.target.checked));
    root.querySelector('.trk-panelreset')?.addEventListener('click', () => resetPanelPos());
    root.querySelector('.trk-gridsel').addEventListener('change', (e) => setGridStep(Number(e.target.value)));
    root.querySelector('.trk-loosesel')?.addEventListener('change', (e) => setLooseLoadPolicy(e.target.value));
    root.querySelector('.trk-supsel')?.addEventListener('change', (e) => { const v = Math.min(100, Math.max(0, Number(e.target.value) || 0)); e.target.value = v; setStacking({ minSupport: v / 100 }); });
    // Carton overhang on a pallet deck. The checkbox is the on/off and the % field the amount; 0 in
    // state means "off", so unticking stores 0 rather than a remembered number that isn't in effect.
    const ohChk = root.querySelector('.trk-ohchk'), ohPct = root.querySelector('.trk-ohpct');
    const pushOverhang = () => {
      const on = !!ohChk?.checked;
      if (ohPct) ohPct.disabled = !on;
      const v = Math.min(50, Math.max(0, Number(ohPct?.value) || 0));
      if (ohPct) ohPct.value = v;
      setStacking({ overhangPct: on ? v : 0 });
    };
    ohChk?.addEventListener('change', pushOverhang);
    ohPct?.addEventListener('change', pushOverhang);
    root.querySelector('.trk-tipchk')?.addEventListener('change', (e) => setStacking({ tipG: e.target.checked ? 0.5 : 0 }));
    root.querySelector('.trk-lockunitchk')?.addEventListener('change', (e) => setLockUnitCargo(e.target.checked));
    // The Presentation bar — same controls the load report shows, from one shared renderer.
    wirePresentationControls(root);
    root.querySelector('.trk-snapchk').addEventListener('change', (e) => setSnapStack(e.target.checked));
    root.querySelector('.trk-edgechk').addEventListener('change', (e) => setSnapEdge(e.target.checked));
    root.querySelector('.trk-slidechk').addEventListener('change', (e) => setEdgeSlide(e.target.checked));
    root.querySelector('.trk-restackchk').addEventListener('change', (e) => setGroupRestack(e.target.checked));
    root.querySelector('.trk-gsettlechk').addEventListener('change', (e) => setGroupSettle(e.target.checked));
    root.querySelector('.trk-abschk').addEventListener('change', (e) => setAbsScale(e.target.checked));
    root.querySelector('.trk-senssel').addEventListener('input', (e) => {
      setSnapSensitivity(Number(e.target.value));
      root.querySelector('.trk-sensval').textContent = `${e.target.value}"`;
    });
    root.querySelector('.trk-algshowchk').addEventListener('change', (e) => setAlignShow(e.target.checked));
    root.querySelector('.trk-algsnapchk').addEventListener('change', (e) => setAlignSnap(e.target.checked));
    root.querySelector('.trk-algrevsel').addEventListener('input', (e) => {
      setAlignReveal(Number(e.target.value));
      root.querySelector('.trk-algrevval').textContent = `${e.target.value}"`;
    });
    root.querySelector('.trk-algpullsel').addEventListener('input', (e) => {
      setAlignPull(Number(e.target.value));
      root.querySelector('.trk-algpullval').textContent = `${e.target.value}"`;
    });
    for (const inp of root.querySelectorAll('.mg')) {
      inp.addEventListener('change', () => {
        const t = state.activeTruckId ? state.trucks.get(state.activeTruckId) : null;
        if (!t) return;
        const next = normMargins({ ...(t.margins || {}), [inp.dataset.k]: toCanonLength(Number(inp.value) || 0, session.lengthUnit) });
        setTruckMargins(t.id, next);
        revalidateMargins(t);
      });
    }
  }

  // Switch top-level workspace, keeping the active container inside the new workspace.
  function switchWorkspace(ws) {
    const cs = containersForWorkspace(ws);
    if (!cs.some(c => c.id === state.activeTruckId)) setActiveTruck(cs[0]?.id ?? null);
    setWorkspace(ws);
  }

  subscribe((evt) => {
    if (['truck:add', 'truck:remove', 'truck:active', 'truck:margins', 'truck:rename', 'placement:set', 'placement:clear', 'state:load'].includes(evt.type)) render();
  });
  onSession((evt) => { if (evt.type === 'workspace:change' || evt.type === 'hidden:change' || evt.type === 'cursor:change' || evt.type === 'units:change') render(); });
  // Re-render the bar on any presentation change: the L1 locks are derived state, so switching one
  // control can enable or disable another.
  onPresentation(() => render());
  // Keep the Auto-replace checkbox in sync when Ctrl+E flips it (one source of truth, both ways).
  onPlaceMode(() => { const chk = root.querySelector('.trk-autorepchk'); if (chk) chk.checked = isAutoReplace(); });
  render();
}
