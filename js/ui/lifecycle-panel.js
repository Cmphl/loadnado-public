// ui/lifecycle-panel.js — the Standby & shipped panel, directly under Groups. Cargo lifecycle is
// per PIECE, so a group's pieces distribute across states; this panel is the split-count view of the
// non-active states (standby + shipped), reusing the master-manifest "distribution, not one state"
// idea pointed at lifecycle instead of trailers. One row per group that has any standby or shipped
// pieces: the full split (staging · trailer · standby · shipped) plus, when the group was booked,
// the booked accounting (N shipped · M still to load of B booked). Pull standby back to staging, or
// unship (both reversible). A shipped archive modal shows the consolidated shipped manifest per
// trailer. View-only over selectors; writes only through the sanctioned lifecycle mutators.

import { state, subscribe, groupStateSplit, standbyItems, moveToStaging, setShipped,
  hasShipped, shippedRowsForTruck, containersForWorkspace } from '../core/state.js';
import { session, onSession } from './session.js';
import { paintSwatch } from './hatch.js';
import { primaryLabel } from '../core/labels.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { confirmDialog } from './confirm.js';

const round = (n) => Math.round(n * 10) / 10;
const fmtWt = (n) => Math.round(n).toLocaleString('en-US');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Group ids (plus a synthetic null for ungrouped) that have at least one standby or shipped piece. */
function groupsWithLifecycle() {
  const ids = new Set();
  for (const it of state.items.values()) {
    if (it.standby || it.shipped) ids.add(it.groupId && state.groups.has(it.groupId) ? it.groupId : null);
  }
  return [...ids];
}

/** All piece ids of a group (null = ungrouped) that are in a given lifecycle predicate. */
function idsInGroup(groupId, pred) {
  const out = [];
  for (const it of state.items.values()) {
    const gid = it.groupId && state.groups.has(it.groupId) ? it.groupId : null;
    if (gid === groupId && pred(it)) out.push(it.id);
  }
  return out;
}

export function mountLifecyclePanel(root) {
  function render() {
    const prof = state.groupingProfile;
    const gids = groupsWithLifecycle();
    root.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'lc-head';
    head.innerHTML = `<span class="lc-title">Standby &amp; shipped</span>`;
    // "Move all to staging" pulls every standby piece back at once (only shown while any are in standby).
    const standby = standbyItems();
    if (standby.length) {
      const all = document.createElement('button');
      all.type = 'button'; all.className = 'lc-allstage';
      all.textContent = `Move all to staging (${standby.length})`;
      all.title = 'Return every piece in standby to the staging area';
      all.addEventListener('click', () => moveToStaging(standby.map((i) => i.id)));
      head.appendChild(all);
    }
    root.appendChild(head);

    if (!gids.length) {
      const empty = document.createElement('p');
      empty.className = 'lc-empty';
      empty.textContent = 'Nothing set aside or shipped. Right-click a group to move staging pieces to standby.';
      root.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'lc-list';
    for (const gid of gids) {
      const g = gid ? state.groups.get(gid) : null;
      const split = groupStateSplit(gid);
      const booked = g?.expected?.pieces;

      const row = document.createElement('div');
      row.className = 'lc-row';
      if (g) row.style.setProperty('--lc-color', g.color);

      // header line: swatch + name
      const nameLine = document.createElement('div');
      nameLine.className = 'lc-name-line';
      const sw = document.createElement('span'); sw.className = 'lc-sw'; if (g) paintSwatch(sw, g, 12);
      const nm = document.createElement('span'); nm.className = 'lc-name';
      nm.textContent = g ? (primaryLabel('groups', null, g) || g.label) : 'Ungrouped';
      nameLine.append(sw, nm);
      row.append(nameLine);

      // split chips — one per non-zero state, "N/total label"
      const chips = document.createElement('div');
      chips.className = 'lc-chips';
      const chip = (n, label, cls) => {
        if (!n) return;
        const c = document.createElement('span'); c.className = `lc-chip ${cls}`;
        c.textContent = `${n}/${split.total} ${label}`; chips.appendChild(c);
      };
      chip(split.staging, 'staging', 'lc-staging');
      chip(split.onTrailer, 'trailer', 'lc-trailer');
      chip(split.standby, 'standby', 'lc-standby');
      chip(split.shipped, 'shipped', 'lc-shipped');
      row.append(chips);

      // booked accounting (only when the group declared an expected piece count)
      if (booked != null) {
        const acc = document.createElement('div'); acc.className = 'lc-booked';
        const stillToLoad = Math.max(0, booked - split.shipped);
        acc.textContent = `${split.shipped} shipped · ${stillToLoad} still to load of ${booked} booked`;
        row.append(acc);
      }

      // actions
      const actions = document.createElement('div');
      actions.className = 'lc-actions';
      if (split.standby > 0) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'lc-btn lc-restage';
        b.textContent = `Move ${split.standby} to staging`;
        b.addEventListener('click', () => moveToStaging(idsInGroup(gid, (it) => it.standby && !it.shipped)));
        actions.appendChild(b);
      }
      if (split.shipped > 0) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'lc-btn lc-unship';
        b.textContent = `Unship ${split.shipped}`;
        b.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Unship cargo',
            message: `Unship ${split.shipped} piece${split.shipped === 1 ? '' : 's'} from ${g ? (primaryLabel('groups', null, g) || g.label) : 'Ungrouped'}?`,
            note: 'Cargo returns to the active plan and re-enters load calculations. You can ship it again later.',
            confirmLabel: 'Unship',
          });
          if (ok) setShipped(idsInGroup(gid, (it) => it.shipped), false);
        });
        actions.appendChild(b);
      }
      row.append(actions);
      list.appendChild(row);
    }
    root.appendChild(list);

    if (hasShipped()) {
      const arch = document.createElement('button');
      arch.type = 'button'; arch.className = 'lc-archive-btn';
      arch.textContent = 'View shipped manifest…';
      arch.addEventListener('click', openShippedArchive);
      root.appendChild(arch);
    }
  }

  subscribe((evt) => {
    if (['item:add', 'item:update', 'item:remove', 'placement:set', 'placement:clear', 'group:add', 'group:rename',
      'group:color', 'group:remove', 'profile:change', 'truck:remove', 'state:load'].includes(evt.type)) render();
  });
  onSession((evt) => { if (evt.type === 'units:change') render(); });
  render();
}

/** Consolidated shipped-manifest modal: per trailer, shipped pieces bucketed by SKU (desc + dims),
 *  in muted "archived" styling. Each trailer offers a one-click "Unship all" (reversible). */
function openShippedArchive() {
  const lu = session.lengthUnit, wu = session.weightUnit;
  const back = document.createElement('div');
  back.className = 'lc-arch-back';

  function bucketRows(rows) {
    const m = new Map();
    for (const r of rows) {
      const raw = state.items.get(r.placement.itemId) || r.item;
      const k = [raw.description, raw.l, raw.w, raw.h].join('|');
      if (!m.has(k)) m.set(k, { it: raw, n: 0, wt: 0 });
      const b = m.get(k); b.n++; b.wt += raw.weight;
    }
    return [...m.values()];
  }

  function render() {
    const trailers = containersForWorkspace('trailer').filter((t) => shippedRowsForTruck(t.id).length);
    const dims = (it) => `${round(fromCanonLength(it.l, lu))}×${round(fromCanonLength(it.w, lu))}×${round(fromCanonLength(it.h, lu))} ${lu}`;
    const body = trailers.map((t) => {
      const rows = shippedRowsForTruck(t.id);
      const buckets = bucketRows(rows);
      const pieces = rows.length;
      const wt = rows.reduce((s, r) => s + (state.items.get(r.placement.itemId)?.weight || 0), 0);
      return `<div class="lc-arch-tr">
        <div class="lc-arch-trhead"><span>${esc(t.label)}</span>
          <span class="lc-arch-sum">${pieces} pc · ${fmtWt(fromCanonWeight(wt, wu))} ${wu}</span>
          <button type="button" class="lc-arch-unship" data-truck="${esc(t.id)}">Unship all</button></div>
        <table class="lc-arch-t"><thead><tr><th>Qty</th><th>Description</th><th>L×W×H</th><th class="r">Wt ea</th></tr></thead>
          <tbody>${buckets.map((b) => `<tr><td>${b.n}</td><td>${esc(b.it.description || '(no description)')}</td><td>${dims(b.it)}</td><td class="r">${fmtWt(fromCanonWeight(b.it.weight, wu))}</td></tr>`).join('')}</tbody>
        </table></div>`;
    }).join('');
    back.innerHTML = `<div class="lc-arch-card">
      <div class="lc-arch-h"><h3>Shipped manifest</h3><button type="button" class="lc-arch-close">×</button></div>
      <p class="lc-arch-note">Frozen historical record — excluded from all load calculations. Unship to return cargo to the active plan.</p>
      ${body || '<p class="lc-empty">No shipped cargo.</p>'}
    </div>`;
    back.querySelector('.lc-arch-close').addEventListener('click', close);
    for (const b of back.querySelectorAll('.lc-arch-unship')) {
      b.addEventListener('click', async () => {
        const tid = b.dataset.truck;
        const ids = shippedRowsForTruck(tid).map((r) => r.placement.itemId);
        const t = state.trucks.get(tid);
        const ok = await confirmDialog({
          title: 'Unship trailer',
          message: `Unship all ${ids.length} piece${ids.length === 1 ? '' : 's'} on ${t?.label || 'this trailer'}?`,
          note: 'Cargo returns to the active plan and re-enters load calculations. You can ship it again later.',
          confirmLabel: 'Unship all',
        });
        if (!ok) return;
        setShipped(ids, false);
        if (!hasShipped()) close(); else render();
      });
    }
  }

  function close() { window.removeEventListener('keydown', onKey, true); back.remove(); }
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.appendChild(back);
  window.addEventListener('keydown', onKey, true);
  render();
}
