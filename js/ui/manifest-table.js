// ui/manifest-table.js — the single Groups workspace (Surface 2/3/5 of the workspace redesign).
//
// ARCHITECTURE PRINCIPLE (governs this whole module): GROUPS ADDRESS, PIECES OWN THEIR ATTRIBUTES.
// A group is a stored TAG that addresses a set of pieces (label, colour, count) and TALLIES their
// states; it never stores a piece's intrinsic facts. A piece owns dims/weight/constraints/provenance/
// lifecycle. `subsetId` is a finer COSMETIC address over pieces within a group (recolor only — see
// hatch.pieceSwatch + docs/BACKLOG.md). Recolor is visual-only, never a handling constraint.
//
// Each group row is two lines that never mix:
//   • IDENTITY (stable): disclosure · swatch (hue+hatch) · rank-1 label · ref · piece count.
//   • STATUS (changes as you work; the WHOLE line is the expand target): a pattern-coded split bar +
//     text of where the pieces are, or a "✓ Loaded" done signal when fully placed.
// Expanded → one row per piece (PO#/state/exact location), because two pieces in one group can differ.
// Right-click a header → the clustered group menu (Surface 5); right-click a piece → the same menu
// component scoped to that one piece. All hover feedback is 0ms; only the expander arrow animates.

import { state, subscribe, renameGroup, setGroupingProfile, unplace, moveToStandby, moveToStaging, setShipped, resolveCargoState, duplicateItem, removeItem, removeGroup, groupStateSplit, groupSplit } from '../core/state.js';
import { session, onSession, setSpotGroup, setHighlight } from './session.js';
import { paintSwatch, pieceSwatch, tint } from './hatch.js';
import { labelParts, primaryLabel } from '../core/labels.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { openContextMenu } from './context-menu.js';
import { visiblePlanGroups } from '../core/plan-tabs.js';
import { onBeta, PLAN_TABS_BETA } from './beta.js';
import { confirmDialog } from './confirm.js';
import { openAutopack } from './autopack-dialog.js';
import { addManyToQueue } from './place-mode.js';

const round = (n) => Math.round(n * 10) / 10;
const fmtWt = (n) => Math.round(n).toLocaleString('en-US');
const truckTag = (truck) => (!truck ? 'STAGE' : truck.kind === 'box' ? 'BOX' : 'VAN');
const truckName = (truck) => (truck ? (truck.short || truck.label || 'trailer') : 'trailer');
const dimStr = (it, lu) => `${round(fromCanonLength(it.l, lu))}×${round(fromCanonLength(it.w, lu))}×${round(fromCanonLength(it.h, lu))}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const bucketKey = (it) => [it.description, it.l, it.w, it.h, it.weight, it.groupId].join('|'); // matches place-mode

/** Cluster a group's items for the collapsed summary row's count AND the expanded per-piece view's
 *  headers: prefer Sub-group (tier 2, `item.provenance.consignmentRef`) as the split when it actually
 *  varies within the group — mirrors report.js's tier1+tier2+dims precedent — else fall back to the
 *  dims+weight signature (today's only distinction, when every piece shares one sub-group). Returns
 *  `byTier2` so callers can label a cluster "Sub-group: X" vs "Dimensions: L×W×H" accordingly. */
function clusterGroup(items) {
  const tier2Of = (it) => it.provenance?.consignmentRef || null;
  const byTier2 = new Set(items.map(tier2Of)).size > 1;
  const m = new Map();
  for (const it of items) {
    const k = byTier2 ? (tier2Of(it) ?? '__none__') : [it.description, it.l, it.w, it.h, it.weight].join('|');
    if (!m.has(k)) m.set(k, { key: k, items: [] });
    m.get(k).items.push(it);
  }
  return { byTier2, clusters: [...m.values()] };
}

/** A placed-but-not-yet-loaded piece: still sitting in its own pallet mini-container (kind:'pallet'),
 *  not a real trailer. resolveCargoState calls this 'on-trailer' too (any placement = on-trailer), so
 *  callers that show that state as text need this to say "on pallet" instead — otherwise a piece
 *  staged on an unloaded pallet reads as if it's already on a trailer, and the location line prints
 *  the pallet's own label ("Wood 48×40 (GMA) 1") which looks like a trailer name but isn't one. */
export function isOnPallet(it) {
  const p = state.placements.get(it.id);
  return !!p && state.trucks.get(p.truckId)?.kind === 'pallet';
}

/** A placed piece's exact location: trailer name · zone (nose/mid/tail) · layer. Approximate but useful. */
function pieceLocation(it) {
  const p = state.placements.get(it.id);
  if (!p) return '—';
  const truck = state.trucks.get(p.truckId);
  const name = truckName(truck);
  let zone = 'mid';
  if (truck) { const f = (p.x + 0.5) / Math.max(1, truck.l); zone = f < 0.34 ? 'nose' : f > 0.66 ? 'tail' : 'mid'; }
  const layer = p.z > 0.5 && it.h ? Math.round(p.z / it.h) + 1 : 1;
  return `${name} · ${zone}, layer ${layer}`;
}

// Focus mode (Surface 4): a caller (recolor editor) can put the list into focus on one group — the
// target auto-expands + is outlined; every other group dims + goes non-interactive. Module-level so the
// reusable focus-mode shell can drive it without a handle to the mount closure.
let _render = null, _focusGid = null;
export function setListFocus(gid) { _focusGid = gid || null; if (_render) _render(); }

export function mountManifestTable(root, { onEdit, tabs }) {
  const collapsed = new Set(); // groupIds whose piece rows are hidden (persists across renders)
  let didInitCollapse = false;  // one-shot: groups start COLLAPSED when the program (or a plan) opens
  let listFilter = null;        // groupId to show alone ("Filter list to this group"); null = show all

  function render() {
    const spot = session.spotGroup;
    const prof = state.groupingProfile;
    const lu = session.lengthUnit, wu = session.weightUnit;
    const groups = visiblePlanGroups();
    // Exclude transient pallet slabs (kind:'pallet' WITH a palletType) — deck artifacts with a
    // DERIVED identity (core/pallet-identity.js), not shipment freight; they have no groupId by
    // design (state.js loadPalletIntoTrailer) and would otherwise pile into a bogus "Ungrouped"
    // bucket. Same predicate persist.js uses to recognize them (detectPalletCorruption).
    const items = [...state.items.values()].filter((i) => !(i.kind === 'pallet' && i.palletType != null));

    root.innerHTML = '';

    // --- tier-label config (the label-priority setting that drives the rank-1 label) ---
    const pf = document.createElement('div');
    pf.className = 'mt-profile';
    pf.innerHTML =
      `<label class="mt-pf-t1"${prof.tier1Enabled === false ? ' hidden' : ''}>Tier 1 <input class="mt-pf1" title="Top-level grouping label (colour)"></label>`
      + `<label>Tier 2 <input class="mt-pf2" title="Primary grouping label (texture)"></label>`
      + `<label class="mt-pf-on"><input type="checkbox" class="mt-pf-en"> use tier 1</label>`;
    const pf1 = pf.querySelector('.mt-pf1'), pf2 = pf.querySelector('.mt-pf2'), pfEn = pf.querySelector('.mt-pf-en');
    pf1.value = prof.tier1Label; pf2.value = prof.tier2Label; pfEn.checked = prof.tier1Enabled !== false;
    pf1.addEventListener('change', () => { const v = pf1.value.trim(); if (v && v !== prof.tier1Label) setGroupingProfile({ tier1Label: v }); else pf1.value = prof.tier1Label; });
    pf2.addEventListener('change', () => { const v = pf2.value.trim(); if (v && v !== prof.tier2Label) setGroupingProfile({ tier2Label: v }); else pf2.value = prof.tier2Label; });
    pf1.addEventListener('keydown', (e) => { if (e.key === 'Enter') pf1.blur(); });
    pf2.addEventListener('keydown', (e) => { if (e.key === 'Enter') pf2.blur(); });
    pfEn.addEventListener('change', () => setGroupingProfile({ tier1Enabled: pfEn.checked }));
    root.appendChild(pf);

    // list filter banner ("Filter list to this group" → show only that group)
    if (listFilter && state.groups.has(listFilter)) {
      const fb = document.createElement('div'); fb.className = 'mt-filterbar';
      fb.innerHTML = `<span>Showing only <b>${esc(state.groups.get(listFilter).label)}</b></span>`;
      const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'mt-filter-clear'; clr.textContent = 'Show all groups';
      clr.addEventListener('click', () => { listFilter = null; render(); });
      fb.appendChild(clr); root.appendChild(fb);
    }

    const table = document.createElement('div');
    table.className = 'mt-table';
    table.addEventListener('mouseleave', () => setHighlight(null)); // leaving the table clears the hover highlight

    // group order, then an "Ungrouped" bucket last
    let buckets = groups.map((g) => ({ g, items: items.filter((i) => i.groupId === g.id) }));
    const ungrouped = items.filter((i) => !i.groupId || !state.groups.has(i.groupId));
    if (ungrouped.length) buckets.push({ g: null, items: ungrouped });
    if (listFilter) buckets = buckets.filter((b) => b.g && b.g.id === listFilter);

    // Collapse-all / expand-all
    const collapsibleGids = buckets.filter((b) => b.items.length).map((b) => (b.g ? b.g.id : '__ungrouped__'));
    if (!didInitCollapse && collapsibleGids.length) { collapsibleGids.forEach((id) => collapsed.add(id)); didInitCollapse = true; }
    if (collapsibleGids.length) {
      const allCollapsed = collapsibleGids.every((id) => collapsed.has(id));
      const bar = document.createElement('div'); bar.className = 'mt-collapsebar';
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mt-collapse-all';
      btn.textContent = allCollapsed ? 'Expand all' : 'Collapse all';
      btn.addEventListener('click', () => {
        if (allCollapsed) collapsibleGids.forEach((id) => collapsed.delete(id));
        else collapsibleGids.forEach((id) => collapsed.add(id));
        render();
      });
      bar.appendChild(btn); root.appendChild(bar);
    }

    for (const { g, items: gi } of buckets) {
      if (!gi.length && g) continue;
      const active = !spot || (g && spot === g.id);
      const gid = g ? g.id : '__ungrouped__';
      const isFocusTarget = _focusGid && g && g.id === _focusGid;
      if (isFocusTarget) collapsed.delete(gid); // focus mode auto-expands the target
      const isCol = collapsed.has(gid);
      const allIds = new Set(gi.map((i) => i.id));

      // counts by state (for status line + done signal)
      const split = g ? groupStateSplit(g.id) : (() => { // ungrouped: derive inline
        const s = { staging: 0, onTrailer: 0, standby: 0, shipped: 0, total: gi.length };
        for (const it of gi) { const st = resolveCargoState(it, state.placements.get(it.id)); s[st === 'on-trailer' ? 'onTrailer' : st === 'shipped' ? 'shipped' : st === 'standby' ? 'standby' : 'staging']++; }
        return s;
      })();
      const done = split.total > 0 && split.staging === 0 && split.standby === 0;

      // ---- group card: exactly TWO lines ----
      //   TOP (identity + status, read-only — does NOT expand): hatch · name · ref · split bar ·
      //        status text (# in trailer) · total pieces. Carries the group HUE across the full width.
      //   BOTTOM (the expand target): the size breakdown ("N at L×W×H…") + the expand/collapse graphic.
      const grp = document.createElement('div');
      grp.className = 'mt-grp' + (g?.pallet ? ' mt-grp-linked' : '')
        + (_focusGid ? (isFocusTarget ? ' mt-focus-target' : ' mt-focus-dim') : '');
      grp.style.opacity = active ? '1' : '0.42';
      if (g) grp.dataset.gid = g.id;
      grp.addEventListener('mouseenter', () => setHighlight(allIds)); // 0ms: highlight cargo on canvas + staging tiles

      // TOP line
      const idLine = document.createElement('div'); idLine.className = 'mt-id' + (done ? ' mt-done' : '');
      if (g) { idLine.style.background = tint(g.color); idLine.style.boxShadow = `inset 3px 0 0 ${g.color}`; }
      const sw = document.createElement('span'); sw.className = 'mt-id-sw'; if (g) paintSwatch(sw, g, 15); else { sw.style.width = '15px'; sw.style.height = '15px'; }
      const parts = g ? labelParts('groups', null, g) : [];
      const nm = document.createElement('span'); nm.className = 'mt-grp-name'; nm.textContent = g ? (parts[0]?.value || g.label) : 'Ungrouped';
      idLine.append(sw, nm);
      if (g && parts[1]) { const rf = document.createElement('span'); rf.className = 'mt-grp-ref'; rf.textContent = parts[1].value; idLine.append(rf); }
      const bar = document.createElement('div'); bar.className = 'mt-splitbar';
      const segs = done
        ? [['placed', split.total]]
        : [['staging', split.staging], ['placed', split.onTrailer], ['standby', split.standby], ['shipped', split.shipped]];
      for (const [k, n] of segs) { if (!n) continue; const s = document.createElement('span'); s.className = `mt-seg mt-seg-${k}`; s.style.flexGrow = String(n); bar.appendChild(s); }
      const stat = document.createElement('span'); stat.className = 'mt-status-txt';
      stat.innerHTML = done
        ? `<span class="mt-done-badge">✓ Loaded</span> <span class="mt-status-loc">${esc(placedWhere(g, gi))}</span>`
        : statusText(g, gi, split);
      const cnt = document.createElement('span'); cnt.className = 'mt-grp-count'; cnt.textContent = `${gi.length} pc`;
      idLine.append(bar, stat, cnt);
      if (g) tabs?.addHandle(idLine, g, grp);
      grp.append(idLine);

      // BOTTOM line — size breakdown + expand control (the ONLY expand target)
      const { byTier2, clusters } = clusterGroup(gi);
      const wtAll = gi.reduce((a, i) => a + i.weight, 0);
      const sub = document.createElement('div'); sub.className = 'mt-sub';
      const dims = document.createElement('span'); dims.className = 'mt-sub-dims';
      dims.textContent = clusters.length === 1
        ? `${clusters[0].items.length} at ${dimStr(clusters[0].items[0], lu)} ${lu}, ${round(fromCanonWeight(clusters[0].items[0].weight, wu))} ${wu} each`
        : `${gi.length} pieces · ${round(fromCanonWeight(wtAll, wu))} ${wu} total · ${clusters.length} unique ${byTier2 ? 'sub-groups' : 'subgroups'}`;
      const arrow = document.createElement('span'); arrow.className = 'mt-expander'; arrow.textContent = isCol ? 'expand ▾' : 'collapse ▴';
      sub.append(dims, arrow);
      sub.title = isCol ? 'Click to expand pieces' : 'Click to collapse';
      sub.addEventListener('click', () => { isCol ? collapsed.delete(gid) : collapsed.add(gid); render(); });
      sub.addEventListener('mouseenter', () => setHighlight(allIds));
      grp.append(sub);

      // tooltip: full PER-DESTINATION breakdown (finer than the status line), 0ms
      grp.addEventListener('mouseenter', (e) => showTip(e, destinationBreakdown(g, gi, split)));
      grp.addEventListener('mousemove', moveTip);
      grp.addEventListener('mouseleave', hideTip);

      // right-click header → clustered group menu (Surface 5); the Ungrouped bucket (g===null) gets
      // a reduced version — no real group to rename/recolor/export, but bulk-editing its pieces (the
      // one thing it's missing) still applies.
      grp.addEventListener('contextmenu', (e) => { e.preventDefault(); openGroupMenu(e, g, gi, split); });

      table.appendChild(grp);
      if (isCol) continue;

      // expanded → one row per piece, clustered by whatever made them a distinct bucket up top
      // (Sub-group when it varies, else dims — see clusterGroup()) with a header + left bracket
      // per cluster; a single-cluster group (the common case) skips the header, same threshold
      // the collapsed line above already uses. Within a cluster, subset pieces stay adjacent
      // (sorted by subsetId), matching the prior flat-list order.
      const showClusterHeaders = clusters.length > 1;
      const clusterList = showClusterHeaders
        ? clusters.slice().sort((a, b) => String(a.key).localeCompare(String(b.key)))
        : [{ key: null, items: gi }];
      for (const cluster of clusterList) {
        if (showClusterHeaders) {
          const rep = cluster.items[0];
          const label = byTier2
            ? `Sub-group: ${cluster.key === '__none__' ? '—' : cluster.key}`
            : `Dimensions: ${dimStr(rep, lu)} ${lu}`;
          const chead = document.createElement('div'); chead.className = 'mt-clhead';
          chead.innerHTML = `<span class="mt-clhead-label">${esc(label)}</span><span class="mt-clhead-n">${cluster.items.length} pc</span>`;
          table.appendChild(chead);
        }
        const ordered = cluster.items.slice().sort((a, b) => String(a.subsetId || '').localeCompare(String(b.subsetId || '')));
        for (const it of ordered) {
          const lc = resolveCargoState(it, state.placements.get(it.id));
          const stateCls = lc === 'shipped' ? 'shipped' : lc === 'standby' ? 'standby' : lc === 'on-trailer' ? 'placed' : 'staging';
          const stateLabel = lc === 'shipped' ? 'shipped' : lc === 'standby' ? 'standby' : lc === 'on-trailer' ? (isOnPallet(it) ? 'on pallet' : 'on trailer') : 'staging';
          const po = it.provenance?.consignmentRef || it.provenance?.consolidationRef || primaryLabel('groups', it, g) || '—';
          const row = document.createElement('div');
          row.className = 'mt-pc' + (it.subsetId ? ' mt-pc-sub' : '') + (lc === 'shipped' ? ' mt-shipped' : '') + (showClusterHeaders ? ' mt-pc-clustered' : '');
          row.style.opacity = active ? '1' : '0.42';
          const psw = document.createElement('span'); paintSwatch(psw, pieceSwatch(it, g), 12); psw.classList.add('mt-pc-sw');
          row.append(psw);
          row.insertAdjacentHTML('beforeend',
            `<span class="mt-pc-po" title="${esc(it.description)}">${esc(po)}</span>`
            + `<span class="mt-pc-state mt-st-${stateCls}">${stateLabel}</span>`
            + `<span class="mt-pc-loc">${esc(lc === 'on-trailer' ? pieceLocation(it) : '—')}</span>`);
          row.addEventListener('click', () => onEdit && onEdit(it.id));
          row.addEventListener('mouseenter', () => setHighlight(new Set([it.id]))); // hover piece → highlight it in 2D + iso
          row.addEventListener('contextmenu', (e) => { e.preventDefault(); openPieceMenu(e, it); });
          table.appendChild(row);
        }
      }
    }

    root.appendChild(table);

    const tip = document.createElement('div'); tip.className = 'mt-tip';
    tip.textContent = 'Tip: click a status line to expand · hover to spotlight · right-click a group for actions.';
    root.appendChild(tip);
  }

  // ----- status-line + tooltip text -----
  function statusText(g, gi, split) {
    const bits = [];
    if (split.staging) bits.push(`<b>${split.staging}</b> staging`);
    if (split.onTrailer) {
      const bt = g ? groupSplit(g.id) : new Map();
      bits.push(bt.size === 1 ? `<b>${split.onTrailer}</b> ${esc(truckName(state.trucks.get([...bt.keys()][0])))}` : `<b>${split.onTrailer}</b> on ${bt.size || 1} trailers`);
    }
    if (split.standby) bits.push(`<b>${split.standby}</b> standby`);
    if (split.shipped) bits.push(`<b>${split.shipped}</b> shipped`);
    return bits.join(' · ') || '—';
  }
  function placedWhere(g, gi) {
    const bt = g ? groupSplit(g.id) : new Map();
    return [...bt.entries()].map(([tid, n]) => `${n} ${truckName(state.trucks.get(tid))}`).join(' · ') || 'all placed';
  }
  // FULL per-destination breakdown, one line each (staging · per-trailer · standby · shipped).
  function destinationBreakdown(g, gi, split) {
    const lines = [];
    if (split.staging) lines.push(`${split.staging} staging`);
    const bt = g ? groupSplit(g.id) : new Map();
    for (const [tid, n] of bt) lines.push(`${n} in ${truckName(state.trucks.get(tid))}`);
    if (split.standby) lines.push(`${split.standby} standby`);
    if (split.shipped) lines.push(`${split.shipped} shipped`);
    return lines.join('\n') || 'no pieces';
  }

  // ----- instant tooltip (0ms, no animation) -----
  let tipEl = null;
  function showTip(e, text) { hideTip(); tipEl = document.createElement('div'); tipEl.className = 'mt-tooltip'; tipEl.textContent = text; document.body.appendChild(tipEl); moveTip(e); }
  function moveTip(e) { if (!tipEl) return; tipEl.style.left = (e.clientX + 14) + 'px'; tipEl.style.top = (e.clientY + 14) + 'px'; }
  function hideTip() { if (tipEl) { tipEl.remove(); tipEl = null; } }

  // ----- Surface 5: clustered group context menu (disable-don't-hide, fixed order) -----
  // g===null → the Ungrouped bucket: a reduced menu (no real group to rename/recolor/autopack/
  // spotlight/export/delete-as-a-tag), but it still gets lifecycle actions (they only need `gi`) and
  // "Edit N pieces…" — the one thing Ungrouped was otherwise missing entirely.
  function openGroupMenu(e, g, gi, split) {
    const openBulkEditor = () => import('./bulk-edit.js').then((m) => m.openBulkEdit(gi, {
      title: 'Edit cargo', subtitle: `${g ? g.label : 'Ungrouped'} · ${gi.length} pc`, groupId: g ? g.id : null,
    })).catch(() => {});
    if (!g) {
      const placedIds = gi.filter((i) => state.placements.has(i.id)).map((i) => i.id);
      const stagingIds = gi.filter((i) => !state.placements.has(i.id) && !i.standby && !i.shipped).map((i) => i.id);
      const standbyIds = gi.filter((i) => i.standby && !i.shipped).map((i) => i.id);
      const shippedIds = gi.filter((i) => i.shipped).map((i) => i.id);
      const unshippedIds = gi.filter((i) => !i.shipped).map((i) => i.id);
      openContextMenu(e.clientX, e.clientY, [
        { header: `Ungrouped · ${gi.length} pc` },
        { label: `Edit ${gi.length} pieces…`, disabled: !gi.length, action: openBulkEditor },
        { sep: true },
        { label: `Pull all to staging`, disabled: !placedIds.length && !standbyIds.length,
          action: () => { for (const id of placedIds) unplace(id); if (standbyIds.length) moveToStaging(standbyIds); } },
        { label: `Move to standby${stagingIds.length ? ` (${stagingIds.length})` : ''}`, disabled: !stagingIds.length, action: () => moveToStandby(stagingIds) },
        { label: `Ship`, disabled: !unshippedIds.length, action: () => setShipped(unshippedIds, true) },
        { label: `Unship`, disabled: !shippedIds.length, action: () => setShipped(shippedIds, false) },
      ]);
      return;
    }
    const placedIds = gi.filter((i) => state.placements.has(i.id)).map((i) => i.id);
    const stagingIds = gi.filter((i) => !state.placements.has(i.id) && !i.standby && !i.shipped).map((i) => i.id);
    const standbyIds = gi.filter((i) => i.standby && !i.shipped).map((i) => i.id);
    const shippedIds = gi.filter((i) => i.shipped).map((i) => i.id);
    const unshippedIds = gi.filter((i) => !i.shipped).map((i) => i.id);
    const stagingKeys = [...new Set(gi.filter((i) => stagingIds.includes(i.id)).map(bucketKey))];
    openContextMenu(e.clientX, e.clientY, [
      { header: `${g.label} · ${gi.length} pc` },
      // Lifecycle
      { label: `Pull all to staging`, disabled: !placedIds.length && !standbyIds.length,
        action: () => { for (const id of placedIds) unplace(id); if (standbyIds.length) moveToStaging(standbyIds); } },
      { label: `Move to standby${stagingIds.length ? ` (${stagingIds.length})` : ''}`, disabled: !stagingIds.length, action: () => moveToStandby(stagingIds) },
      { label: `Ship`, disabled: !unshippedIds.length, action: () => setShipped(unshippedIds, true) },
      { label: `Unship`, disabled: !shippedIds.length, action: () => setShipped(shippedIds, false) },
      { sep: true },
      // Identity
      ...(tabs?.moveMenu(g) || []),
      { label: "Rename", action: () => startRename(g) },
      { label: `Recolor…`, action: () => import('./recolor.js').then((m) => m.openRecolor(g.id)).catch(() => {}) },
      { label: `Edit ${gi.length} pieces…`, disabled: !gi.length, action: openBulkEditor },
      { sep: true },
      // Placement
      { label: `Autopack this group`, disabled: !stagingIds.length, action: () => openAutopack('trailer', { targetGroupId: g.id }) },
      { label: `Add to placement queue`, disabled: !stagingKeys.length, action: () => addManyToQueue(stagingKeys) },
      { label: `Remove all from trailers`, disabled: !placedIds.length, action: () => { for (const id of placedIds) unplace(id); } },
      { sep: true },
      // Navigation
      { label: session.spotGroup === g.id ? `Spotlight ✓` : `Spotlight`, action: () => setSpotGroup(g.id) },
      { label: listFilter === g.id ? `Filter list to this group ✓` : `Filter list to this group`, action: () => { listFilter = listFilter === g.id ? null : g.id; render(); } },
      { sep: true },
      // Output
      { label: `Export this group's manifest`, disabled: !gi.length, action: () => exportGroupCsv(g, gi) },
      { sep: true },
      // Destructive, isolated
      { label: `Delete cargo…`, danger: true, action: async () => {
        const ok = await confirmDialog({ title: 'Delete cargo', message: `Delete “${g.label}” and its ${gi.length} piece${gi.length === 1 ? '' : 's'}?`, note: 'Removes the pieces themselves (placed pieces leave their trucks), not just the tag.', confirmLabel: 'Delete cargo', danger: true });
        if (ok) removeGroup(g.id);
      } },
    ]);
  }

  // piece-scoped menu (same component, narrower scope)
  function openPieceMenu(e, it) {
    const po = it.provenance?.consignmentRef || it.provenance?.consolidationRef || it.description;
    const placed = state.placements.has(it.id);
    openContextMenu(e.clientX, e.clientY, [
      { header: `Piece · ${po}` },
      { label: 'Spotlight this piece', action: () => setHighlight(new Set([it.id])) },
      { label: 'Move to standby', disabled: placed || it.standby || it.shipped, action: () => moveToStandby([it.id]) },
      { label: placed ? 'Remove from trailer' : 'Remove from trailer', disabled: !placed, action: () => unplace(it.id) },
      { label: 'Duplicate piece', action: () => duplicateItem(it.id) },
      { sep: true },
      { label: 'Delete piece…', danger: true, action: () => removeItem(it.id) },
    ]);
  }

  function startRename(g) {
    const nm = root.querySelector(`.mt-grp[data-gid="${g.id}"] .mt-grp-name`);
    if (!nm) return;
    const inp = document.createElement('input'); inp.className = 'mt-grp-name-inp'; inp.value = g.label;
    nm.replaceWith(inp); inp.focus(); inp.select();
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('change', () => { const v = inp.value.trim(); if (v && v !== g.label) renameGroup(g.id, v); else render(); });
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') inp.blur(); if (ev.key === 'Escape') render(); });
  }

  function exportGroupCsv(g, gi) {
    const lu = session.lengthUnit, wu = session.weightUnit;
    const rows = [['PO/Ref', 'Description', `L (${lu})`, `W (${lu})`, `H (${lu})`, `Weight (${wu})`, 'State', 'Location']];
    for (const it of gi) {
      const lc = resolveCargoState(it, state.placements.get(it.id));
      rows.push([
        it.provenance?.consignmentRef || it.provenance?.consolidationRef || '', it.description || '',
        round(fromCanonLength(it.l, lu)), round(fromCanonLength(it.w, lu)), round(fromCanonLength(it.h, lu)),
        round(fromCanonWeight(it.weight, wu)), lc, lc === 'on-trailer' ? pieceLocation(it) : '',
      ]);
    }
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `${(g.label || 'group').replace(/[^\w-]+/g, '_')}-manifest.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  _render = render; // expose to setListFocus (focus mode) so it can re-render on focus enter/exit

  subscribe((evt) => {
    if (evt.type === 'state:load') { didInitCollapse = false; hideTip(); }
    if (['item:add', 'item:update', 'item:remove', 'group:add', 'group:color', 'group:rename', 'group:remove', 'group:order', 'placement:set', 'placement:clear', 'profile:change', 'labels:change', 'truck:add', 'truck:remove', 'truck:rename', 'state:load'].includes(evt.type)) render();
  });
  onBeta(({ id }) => { if (id === PLAN_TABS_BETA) render(); });
  onSession((evt) => { if (evt.type === 'spotlight:change' || evt.type === 'units:change') render(); });
  render();
}
