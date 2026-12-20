// ui/staging.js — the staging area: every CargoItem with no placement.
// Items are collapsed by signature (e.g. "6 × Pallet") but each drag places ONE
// piece, so the count ticks down as pieces go onto a truck. View-only: it reads
// state selectors and starts a drag; it never writes placements itself.

import { state, subscribe, stagingItems, loadedPallets, loadPalletIntoTrailer, containersForWorkspace, manifestForTruck, moveToStandby, duplicateItem, removeItem } from '../core/state.js';
import { session, onSession } from './session.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { paintSwatch, shortOf } from './hatch.js';
import { palletUnitColor } from '../core/pallet-identity.js';
import { primaryLabel } from '../core/labels.js';
import { openContextMenu } from './context-menu.js';
import { selectSource, addToQueue, addManyToQueue, queueState, onPlaceMode, exitPlacing, palletKeyOf } from './place-mode.js';

const round = (n) => Math.round(n * 10) / 10;
const bucketKey = (it) => [it.description, it.l, it.w, it.h, it.weight, it.groupId].join('|');
const bucketize = (items) => {
  const buckets = new Map();
  for (const it of items) {
    const key = bucketKey(it);
    (buckets.get(key) ?? buckets.set(key, []).get(key)).push(it);
  }
  return buckets;
};

/** @param {HTMLElement} root
 *  @param {{onDragStart:(itemId:string,ev:PointerEvent)=>void, onPalletDragStart?:(palletId:string,ev:PointerEvent)=>void, onEdit?:(itemId:string)=>void}} opts */
export function mountStaging(root, { onDragStart, onPalletDragStart, onEdit }) {
  let justReturned = null; // itemId that just came back from a truck — animate its tile in

  /** Distinguish a click (select/queue a group) from a drag (classic drag-to-place). Arms window
   *  listeners on pointerdown; a move past the threshold starts the real drag, a clean release is a
   *  click. Preserves drag-and-drop exactly while adding click-to-select for rapid placement. */
  function armTile(key, group, ev0) {
    const DRAG_PX = 4; let started = false;
    const onMove = (e) => {
      if (started) return;
      if (Math.abs(e.clientX - ev0.clientX) < DRAG_PX && Math.abs(e.clientY - ev0.clientY) < DRAG_PX) return;
      started = true; cleanup();
      exitPlacing();                                   // a manual drag supersedes any placing session
      onDragStart(group[group.length - 1].id, e);      // classic drag-to-place (unchanged)
    };
    const onUp = (e) => {
      cleanup();
      if (started) return;                             // it was a drag, already handled
      if (e.ctrlKey || e.metaKey) addToQueue(key);     // Ctrl+click → append to the queue
      else selectSource(key);                          // plain click → this group is the source
    };
    function cleanup() { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  /** Same click-vs-drag disambiguation as armTile, for a LOADED PALLET tile: a drag still offers the
   *  footprint ghost to every trailer (onPalletDragStart, unchanged); a plain click now selects it as
   *  an E-mode source too (Ctrl+click queues it) — previously a loaded pallet had no click path into
   *  rapid-place at all, only drag and the "Load →" button. */
  function armPalletTile(palletId, ev0) {
    const DRAG_PX = 4; let started = false;
    const key = palletKeyOf(palletId);
    const onMove = (e) => {
      if (started) return;
      if (Math.abs(e.clientX - ev0.clientX) < DRAG_PX && Math.abs(e.clientY - ev0.clientY) < DRAG_PX) return;
      started = true; cleanup();
      exitPlacing();
      if (onPalletDragStart) onPalletDragStart(palletId, e);
    };
    const onUp = (e) => {
      cleanup();
      if (started) return;
      if (e.ctrlKey || e.metaKey) addToQueue(key);
      else selectSource(key);
    };
    function cleanup() { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  // Marquee in staging: drag a rubber-band over EMPTY area → every group it covers joins the queue.
  function beginStagingMarquee(ev) {
    const box = document.createElement('div'); box.className = 'stg-marquee';
    document.body.appendChild(box);
    const x0 = ev.clientX, y0 = ev.clientY; let moved = false;
    const paint = (e) => {
      moved = true;
      const x = Math.min(x0, e.clientX), y = Math.min(y0, e.clientY);
      const w = Math.abs(e.clientX - x0), h = Math.abs(e.clientY - y0);
      box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.width = w + 'px'; box.style.height = h + 'px';
      const rect = { left: x, top: y, right: x + w, bottom: y + h };
      for (const t of root.querySelectorAll('.stg-tile')) {
        const r = t.getBoundingClientRect();
        t.classList.toggle('pm-marquee', r.left < rect.right && r.right > rect.left && r.top < rect.bottom && r.bottom > rect.top);
      }
    };
    const onUp = (e) => {
      window.removeEventListener('pointermove', paint); window.removeEventListener('pointerup', onUp);
      box.remove();
      if (moved) {
        const keys = [];
        for (const t of root.querySelectorAll('.stg-tile.pm-marquee')) { t.classList.remove('pm-marquee'); if (t.dataset.key) keys.push(t.dataset.key); }
        if (keys.length) addManyToQueue([...new Set(keys)]);
      }
    };
    window.addEventListener('pointermove', paint);
    window.addEventListener('pointerup', onUp);
  }
  // Empty-area press starts a marquee (a press ON a tile is handled by that tile's own arm).
  root.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    if (ev.target.closest('.stg-tile, button, input, select, .stg-load')) return;
    beginStagingMarquee(ev);
  });

  function tileFor(group) {
    const it = group[0];
    const g = it.groupId ? state.groups.get(it.groupId) : null;
    const lu = session.lengthUnit, wu = session.weightUnit;
    const key = bucketKey(it);
    const tile = document.createElement('div');
    tile.className = 'stg-tile';
    tile.dataset.key = key;
    tile.dataset.gid = it.groupId || ''; // for the 0ms group-hover soft-highlight from the Groups list
    // Rapid-placement selection state: the active source (queue head) vs the rest of the queue.
    const qs = queueState();
    if (qs.active === key) tile.classList.add('pm-active');
    else if (qs.keys.includes(key)) tile.classList.add('pm-queued');
    if (justReturned && group.some((i) => i.id === justReturned)) tile.classList.add('stg-return');
    tile.style.borderLeftColor = g?.color ?? '#8896a6';
    const sw = document.createElement('span'); sw.className = 'stg-sw'; if (g) paintSwatch(sw, g, 14);
    const body = document.createElement('div'); body.className = 'stg-body';
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const prof = state.groupingProfile;
    const tier1 = prof.tier1Enabled === false ? '' : (it.provenance?.consolidationRef || g?.consolidationRef || '');
    // Main tile label follows the "Staging & E mode" label-order setting (falls back to description).
    const mainLabel = primaryLabel('staging', it, g) || it.description || '(no description)';
    body.innerHTML =
      `<span class="stg-count">${group.length} ×</span>`
      + `<span class="stg-desc">${esc(mainLabel)}</span>`
      + `<span class="stg-dims">${round(fromCanonLength(it.l, lu))}×${round(fromCanonLength(it.w, lu))}×${round(fromCanonLength(it.h, lu))} ${lu}, ${round(fromCanonWeight(it.weight, wu))} ${wu}</span>`
      + (tier1 ? `<span class="stg-mawb">${esc(prof.tier1Label)} ${esc(tier1)}</span>` : '');
    tile.append(sw, body);
    if (g) { const badge = document.createElement('span'); badge.className = 'stg-badge'; badge.textContent = shortOf(g); badge.style.background = g.color; tile.append(badge); }
    // A press is ambiguous: a plain CLICK selects this group as the rapid-place source (Ctrl+click
    // adds it to the queue); a press that DRAGS past the threshold begins the classic drag-to-place.
    tile.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      armTile(key, group, ev);
    });
    // Right-click → move to standby. If this tile is part of the current highlighted selection (the
    // rapid-place queue), offer to send the whole highlighted set at once.
    tile.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      const qs = queueState();
      const hset = new Set([qs.active, ...qs.keys].filter(Boolean));
      const membersForKey = (k) => stagingItems().filter((i) => bucketKey(i) === k);
      const one = group[group.length - 1].id; // act on one piece of this bucket
      const menu = [
        { label: 'Duplicate one', action: () => duplicateItem(one) },
        { label: group.length > 1 ? `Delete one (of ${group.length})` : 'Delete piece', danger: true, action: () => removeItem(one) },
        { sep: true },
      ];
      if (hset.has(key)) {
        const ids = [...hset].flatMap((k) => membersForKey(k).map((i) => i.id));
        menu.push({ label: `Send ${hset.size} highlighted group${hset.size > 1 ? 's' : ''} to standby (${ids.length} pc)`, action: () => moveToStandby(ids) });
      }
      menu.push({ label: `Send this group to standby (${group.length})`, action: () => moveToStandby(group.map((i) => i.id)) });
      openContextMenu(ev.clientX, ev.clientY, menu);
    });
    if (onEdit) {
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'stg-edit'; edit.textContent = '✎'; edit.title = 'Edit cargo';
      edit.addEventListener('pointerdown', (e) => e.stopPropagation());
      edit.addEventListener('click', (e) => { e.stopPropagation(); onEdit(it.id); });
      tile.appendChild(edit);
    }
    return tile;
  }

  function listOf(buckets) {
    const list = document.createElement('div'); list.className = 'stg-list';
    for (const group of buckets.values()) list.appendChild(tileFor(group));
    return list;
  }

  // "Loaded pallets" box (trailer tab): each built pallet with cargo, ready to load onto the
  // active trailer as one bound unit. Click a tile → materialise it into that trailer.
  function loadedPalletsBox(loaded) {
    const wu = session.weightUnit;
    const box = document.createElement('div'); box.className = 'stg-loaded';
    box.innerHTML = `<h4 class="stg-subtitle">Loaded pallets — ${loaded.length}</h4>`;
    const target = () => {
      const a = state.activeTruckId ? state.trucks.get(state.activeTruckId) : null;
      if (a && a.kind !== 'pallet') return a;
      return containersForWorkspace('trailer')[0] || null;
    };
    for (const { pallet, cartons } of loaded) {
      const rows = manifestForTruck(pallet.id);
      const wt = rows.reduce((s, r) => s + r.item.weight, 0) + (pallet.palletWeight || 0);
      // Colour the tile by the pallet UNIT's stable identity (a hash of the container id, the same
      // family of muted hues a loaded slab paints with), NOT a shipment group — a built pallet
      // carries cartons from many groups, and the retired minted "<Material> Pallet N" group is gone.
      const unit = { color: palletUnitColor(pallet.originId || pallet.id), hatch: 'diag' };
      const tile = document.createElement('div'); tile.className = 'stg-tile stg-pallet';
      tile.title = 'Click to E-mode place, drag onto a trailer, or use the button';
      const qs = queueState(); const key = palletKeyOf(pallet.id);
      tile.dataset.key = key; // so a staging box-select (marquee) picks this tile up too, like a carton/crate tile
      if (qs.active === key) tile.classList.add('pm-active');
      else if (qs.keys.includes(key)) tile.classList.add('pm-queued');
      tile.style.borderLeftColor = unit.color;
      const sw = document.createElement('span'); sw.className = 'stg-sw'; paintSwatch(sw, unit, 14);
      tile.innerHTML = `<div class="stg-body"><span class="stg-desc"></span>`
        + `<span class="stg-dims">${cartons} carton${cartons === 1 ? '' : 's'} · ${round(fromCanonWeight(wt, wu))} ${wu} · click or drag to load</span></div>`;
      tile.querySelector('.stg-desc').textContent = pallet.label;
      tile.prepend(sw);
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'stg-load';
      const t = target();
      btn.textContent = t ? `Load → ${t.label}` : 'Add a trailer first';
      btn.disabled = !t;
      btn.title = t ? `Load this pallet and its cartons onto ${t.label} as one unit` : 'No trailer to load onto';
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', () => {
        const dest = target(); if (!dest) return;
        const res = loadPalletIntoTrailer(pallet.id, dest.id);
        if (!res.ok) { btn.textContent = res.reason === 'no room on trailer' ? 'No room on trailer' : 'Could not load'; }
      });
      // A press is ambiguous, same as a carton/crate tile: a plain CLICK selects this pallet as the
      // E-mode source (Ctrl+click queues it); a press that DRAGS past the threshold offers the real
      // footprint ghost + slot suggestions to every trailer (onPalletDragStart, unchanged).
      tile.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('.stg-load')) return; // let the button handle its own click
        ev.preventDefault();
        armPalletTile(pallet.id, ev);
      });
      tile.appendChild(btn);
      box.appendChild(tile);
    }
    return box;
  }

  function render() {
    const items = stagingItems();
    const cartons = items.filter((i) => i.kind === 'carton');
    const others = items.filter((i) => i.kind !== 'carton');

    if (session.workspace === 'palletize') {
      // Palletize tab: cartons are the build stock — that's all you drag onto pallets.
      root.innerHTML = `<h3 class="stg-title">Cartons — ${cartons.length} unplaced</h3>`
        + (cartons.length ? '' : '<p class="stg-empty">No cartons in staging. Add cartons, or all are on pallets.</p>');
      if (cartons.length) root.appendChild(listOf(bucketize(cartons)));
    } else {
      // Trailer tab: pallets/crates up top; loose cartons get their own box underneath so a
      // user can still drag an un-palletized carton straight onto a trailer.
      root.innerHTML = `<h3 class="stg-title">Staging — ${others.length} unplaced</h3>`
        + (others.length ? '' : '<p class="stg-empty">All pallets & crates placed.</p>');
      if (others.length) root.appendChild(listOf(bucketize(others)));
      // Loaded pallets built in the Palletize tab — surface them here so they can be loaded
      // onto a trailer (one click materialises the pallet + its cartons as a bound unit).
      const loaded = loadedPallets();
      if (loaded.length) root.appendChild(loadedPalletsBox(loaded));
      const box = document.createElement('div'); box.className = 'stg-cartons';
      box.innerHTML = `<h4 class="stg-subtitle">Loose cartons — ${cartons.length}</h4>`
        + (cartons.length ? '' : '<p class="stg-empty stg-empty-sm">No loose cartons. Build pallets in the Palletize tab.</p>');
      if (cartons.length) box.appendChild(listOf(bucketize(cartons)));
      root.appendChild(box);
    }
    justReturned = null; // one-shot: only the first render after a return animates
  }

  subscribe((evt) => {
    if (evt.type === 'placement:clear') justReturned = evt.itemId;
    if (['item:add', 'item:update', 'item:remove', 'placement:set', 'placement:clear', 'group:add', 'group:rename', 'group:color', 'group:remove', 'profile:change', 'unit:change', 'truck:add', 'truck:remove', 'truck:active', 'state:load'].includes(evt.type)) render();
  });
  onSession((evt) => {
    if (evt.type === 'workspace:change') return render();
    // 0ms group-hover soft-highlight: light up staging tiles whose group is currently highlighted from
    // the Groups list (no re-render — just toggle a class, so it's instant).
    if (evt.type === 'highlight:change') {
      const ids = session.highlightIds;
      const gids = new Set();
      if (ids) for (const id of ids) { const it = state.items.get(id); if (it?.groupId) gids.add(it.groupId); }
      for (const t of root.querySelectorAll('.stg-tile')) t.classList.toggle('stg-hl', !!t.dataset.gid && gids.has(t.dataset.gid));
    }
  });
  onPlaceMode(() => render()); // repaint tile selection/queue highlights when the source/queue changes
  render();
  return { render };
}
