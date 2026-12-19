// ui/edit-dialog.js — edit an already-added CargoItem. Opens on a piece (from staging
// or the canvas), lets you change dims/weight/flags/description/group, and apply the
// change to just THAT piece or to ALL pieces in its group. After saving, any placed
// piece that no longer fits its slot (too big or now colliding) is auto-removed from
// the trailer back to staging. Values are shown/entered in the current display unit and
// stored canonical.

import { state, updateItem, unplace, manifestForTruck, isPalletSlab } from '../core/state.js';
import { footprint, fits, zRangesOverlap } from '../core/geometry.js';
import { toCanonLength, toCanonWeight, fromCanonLength, fromCanonWeight } from '../core/units.js';
import { session } from './session.js';
import { resolveGroup } from './commit.js';

const num = (v) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : null);
const round = (n) => Math.round(n * 100) / 100;

// After an edit, take pieces off the trailer that no longer belong:
//  (1) any piece whose footprint/height now EXCEEDS the trailer (independent per piece,
//      so an oversized piece never drags its neighbours out), and
//  (2) an EDITED piece that now collides with a neighbour (the grower is removed, not
//      the innocent neighbour). Returns how many were removed. Shared with bulk-edit.js —
//      any multi-piece editor needs the same post-edit safety sweep as the single-piece one.
export function revalidatePlacements(editedIds) {
  let removed = 0;
  for (const truck of state.trucks.values()) {
    const m = truck.margins || { nose: 0, tail: 0, side: 0 };
    for (const { placement: p, item } of manifestForTruck(truck.id)) {
      const f = footprint(item, p.rot);
      const exceeds = p.x < m.nose || p.y < m.side || p.x + f.w > truck.l - m.tail || p.y + f.d > truck.w - m.side || p.z + item.h > truck.h;
      if (exceeds) { unplace(item.id); removed++; }
    }
    for (const { placement: p, item } of manifestForTruck(truck.id)) {
      if (!editedIds.has(item.id)) continue;
      const f = footprint(item, p.rot);
      const box = { x: p.x, y: p.y, z: p.z, w: f.w, d: f.d };
      const occ = manifestForTruck(truck.id)
        .filter(r => r.item.id !== item.id && zRangesOverlap(box.z, item.h, r.placement.z, r.item.h))
        .map(r => { const ff = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: ff.w, d: ff.d }; });
      if (!fits(truck, box, occ)) { unplace(item.id); removed++; }
    }
  }
  return removed;
}

export function mountEditDialog(root) {
  root.innerHTML = `
    <div class="ed-backdrop" hidden>
      <form class="ed-card">
        <h3 class="ed-title">Edit cargo</h3>
        <div class="ed-grid">
          <label class="ed-f ed-desc">Description<input name="description" type="text"></label>
          <label class="ed-f">L<input name="l" type="number" step="any"><span class="ed-u u-len"></span></label>
          <label class="ed-f">W<input name="w" type="number" step="any"><span class="ed-u u-len"></span></label>
          <label class="ed-f">H<input name="h" type="number" step="any"><span class="ed-u u-len"></span></label>
          <label class="ed-f">Wt ea<input name="weight" type="number" step="any"><span class="ed-u u-wt"></span></label>
          <label class="ed-f ed-t1"><span class="ed-t1-lab">Group</span><input name="tier1" type="text"></label>
          <label class="ed-f"><span class="ed-t2-lab">Sub-group</span><input name="tier2" type="text"></label>
          <label class="ed-f ed-kind" title="Crate/pallet-ready = rigid, never tips, may load direct. Carton = must be palletized, may be tipped."><span>Cargo type</span>
            <select name="kind"><option value="other">Crate / pallet-ready</option><option value="carton">Carton</option></select></label>
          <label class="ed-f ed-toggle" title="Can other cargo (incl. a pallet) be stacked ON this?"><input name="bearsLoad" type="checkbox"> Bears load</label>
          <label class="ed-f">Max wt on top<input name="maxWeightOnTop" type="number" step="any"><span class="ed-u u-wt"></span></label>
          <label class="ed-f ed-toggle"><input name="canBeStacked" type="checkbox"> Can be stacked</label>
          <label class="ed-f ed-toggle ed-keepup" title="This-way-up — it can never be tipped onto its side. Always on for pallets/crates."><input name="keepUpright" type="checkbox"> Right side up (no tip)</label>
        </div>
        <div class="ed-scope">
          <label class="ed-scope-mode">Apply to <input name="count" type="number" min="1" value="1" class="ed-count"> of <span class="ed-count-max">1</span> same-size piece(s) in this group</label>
        </div>
        <div class="ed-actions">
          <button type="submit" class="ed-save">Save</button>
          <button type="button" class="ed-cancel">Cancel</button>
          <span class="ed-note"></span>
        </div>
      </form>
    </div>`;

  const back = root.querySelector('.ed-backdrop');
  const form = root.querySelector('.ed-card');
  const el = (n) => form.elements[n];
  let editingId = null;

  const close = () => { back.hidden = true; editingId = null; };
  root.querySelector('.ed-cancel').addEventListener('click', close);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });

  el('bearsLoad').addEventListener('change', (e) => { el('maxWeightOnTop').disabled = !e.target.checked; });
  // Cargo-type toggle: a crate never tips (keepUpright locked ON); a carton may be tipped.
  //
  // CONVERTING a crate/pallet INTO a carton also RELEASES "right side up". On a crate that flag is
  // forced true by the kind — it was never the user's choice — and leaving it set produced a carton
  // that silently refused to tip (T and Y are both gated on keepUpright), with no visible reason why.
  // Cleared here rather than at save so the change is VISIBLE in the dialog and can be re-ticked.
  const syncKind = () => {
    const isCarton = el('kind').value === 'carton';
    const wasCarton = state.items.get(editingId)?.kind === 'carton';
    el('keepUpright').disabled = !isCarton;
    if (!isCarton) el('keepUpright').checked = true;          // crate/pallet: always upright
    else if (!wasCarton) el('keepUpright').checked = false;   // freshly converted: release the forced flag
  };
  el('kind').addEventListener('change', syncKind);

  const dimKey = (i) => `${i.l}x${i.w}x${i.h}`;
  // Pieces in the same group with the same dimensions AND cargo kind as `it` (the pool the count
  // applies to). Kind must match: the save below computes ONE kindNew from `it` and stamps it onto
  // every target ("pallets keep their kind" only guards the piece you opened, not other-kind peers
  // swept in by size alone) — without this, editing a carton and applying it to "N same-size pieces"
  // could silently reclassify same-dimension crates as cartons too.
  const sameSizePeers = (it) => it.groupId
    ? [...state.items.values()].filter(i => i.groupId === it.groupId && i.kind === it.kind && dimKey(i) === dimKey(it))
    : [it];

  function open(itemId) {
    const it = state.items.get(itemId);
    if (!it) return;
    editingId = itemId;
    const lu = session.lengthUnit, wu = session.weightUnit;
    const prof = state.groupingProfile || {};
    root.querySelectorAll('.u-len').forEach(s => s.textContent = lu);
    root.querySelectorAll('.u-wt').forEach(s => s.textContent = wu);
    el('description').value = it.description || '';
    el('l').value = round(fromCanonLength(it.l, lu));
    el('w').value = round(fromCanonLength(it.w, lu));
    el('h').value = round(fromCanonLength(it.h, lu));
    el('weight').value = round(fromCanonWeight(it.weight, wu));
    // two-tier grouping — labels come from the plan's profile
    const g = it.groupId ? state.groups.get(it.groupId) : null;
    root.querySelector('.ed-t1-lab').textContent = prof.tier1Label || 'Group';
    root.querySelector('.ed-t2-lab').textContent = prof.tier2Label || 'Sub-group';
    root.querySelector('.ed-t1').hidden = prof.tier1Enabled === false;
    el('tier1').value = it.provenance?.consolidationRef || g?.consolidationRef || '';
    el('tier2').value = it.provenance?.consignmentRef || g?.label || '';
    el('bearsLoad').checked = !!it.bearsLoad;
    el('canBeStacked').checked = !!it.canBeStacked;
    // Cargo type: crate ('other'/'pallet') <-> carton. Only a TRANSIENT PALLET SLAB (the on-trailer
    // deck artifact, kind:'pallet' WITH a palletType — see isPalletSlab) can't be re-typed; it isn't
    // freight a user edits. Ordinary "Pallet/crate" cargo (kind:'pallet', no palletType — the entry
    // form's default type) is real freight and DOES need to convert to Carton, same as legacy 'other'
    // crates already could — this row used to hide for EVERY kind:'pallet' item, blocking that.
    const kindRow = root.querySelector('.ed-kind');
    kindRow.hidden = isPalletSlab(it);
    el('kind').value = it.kind === 'carton' ? 'carton' : 'other';
    // Right side up: editable for cartons; locked ON for pallets/crates (they never tip).
    const isCarton = it.kind === 'carton';
    el('keepUpright').checked = isCarton ? !!it.keepUpright : true;
    el('keepUpright').disabled = !isCarton;
    el('maxWeightOnTop').disabled = !it.bearsLoad;
    el('maxWeightOnTop').value = it.maxWeightOnTop != null ? round(fromCanonWeight(it.maxWeightOnTop, wu)) : '';
    // count: how many same-size pieces in the group this edit applies to (default 1)
    const peers = sameSizePeers(it);
    root.querySelector('.ed-count-max').textContent = peers.length;
    el('count').max = peers.length;
    el('count').value = 1;
    el('count').disabled = peers.length <= 1;
    root.querySelector('.ed-scope').hidden = peers.length <= 1;
    root.querySelector('.ed-note').textContent = '';
    back.hidden = false;
    el('description').focus();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const it = state.items.get(editingId);
    if (!it) return close();
    const lu = session.lengthUnit, wu = session.weightUnit;
    const l = num(el('l').value), w = num(el('w').value), h = num(el('h').value), wt = num(el('weight').value);
    if (![l, w, h, wt].every(v => v != null && v > 0)) { root.querySelector('.ed-note').textContent = 'Enter positive L, W, H and Wt ea'; return; }

    const tier2 = el('tier2').value.trim();   // consignment = the group label
    const tier1 = el('tier1').value.trim();   // consolidation
    // resolveGroup is keyed by tier2 alone — filling in ONLY tier1 (Group, the field shown first
    // and enabled by default) and leaving Sub-group blank would otherwise silently do nothing
    // (label='' -> null -> groupId stays unset, no error). Fall back to tier1 as the label, same
    // as import-panel.js's commitReview already does.
    const group = resolveGroup(tier2 || tier1, tier1);
    if (group && tier1) group.consolidationRef = tier1; // keep the group's tier-1 in sync
    const bears = el('bearsLoad').checked;
    const maxRaw = num(el('maxWeightOnTop').value);
    const provenance = { ...(it.provenance || {}) };
    if (tier1) provenance.consolidationRef = tier1; else delete provenance.consolidationRef;
    if (tier2) provenance.consignmentRef = tier2; else delete provenance.consignmentRef;
    // Only a transient pallet SLAB keeps its kind (it's a deck artifact, not freight to re-type).
    // Ordinary "Pallet/crate" cargo converts like a legacy 'other' crate: pick Carton to convert it,
    // or keep "Crate / pallet-ready" (preserving 'pallet' rather than downgrading it to 'other', so
    // e.g. undoing a Carton pick lands back where it started, not on an unrelated internal value).
    const kindNew = isPalletSlab(it) ? 'pallet' : el('kind').value === 'carton' ? 'carton' : (it.kind === 'pallet' ? 'pallet' : 'other');
    // Re-canonicalize a field ONLY if its displayed number actually changed from what `it` shows —
    // otherwise keep the item's exact stored value. The field was populated as round(fromCanon(it.x)),
    // so an untouched field reads back identical to that. Round-tripping an UNCHANGED field through
    // toCanon(round(fromCanon(x))) silently loses precision (2 display decimals vs. the stored value),
    // and applying that rounded figure to every same-size peer (which share the exact same raw dims)
    // can turn a hairline-flush edge into a hairline overlap — corrupting the gravity settle for a
    // bearsLoad-only or other non-dimensional edit that never meant to touch dimensions at all.
    const keep = (shown, orig, toDisplay, toCanon, unit) => shown === round(toDisplay(orig, unit)) ? orig : toCanon(shown, unit);
    const patch = {
      description: el('description').value.trim() || 'General cargo',
      l: keep(l, it.l, fromCanonLength, toCanonLength, lu),
      w: keep(w, it.w, fromCanonLength, toCanonLength, lu),
      h: keep(h, it.h, fromCanonLength, toCanonLength, lu),
      weight: keep(wt, it.weight, fromCanonWeight, toCanonWeight, wu),
      groupId: group ? group.id : null,
      kind: kindNew,
      bearsLoad: bears,
      canBeStacked: el('canBeStacked').checked,
      keepUpright: kindNew === 'carton' ? el('keepUpright').checked : true,
      maxWeightOnTop: bears && maxRaw != null ? toCanonWeight(maxRaw, wu) : null,
      provenance,
    };

    // apply to the first N same-size pieces in the group (always including the edited one)
    const peers = sameSizePeers(it);
    const n = Math.max(1, Math.min(peers.length, parseInt(el('count').value, 10) || 1));
    const ordered = [it, ...peers.filter(pp => pp.id !== it.id)];
    const targets = ordered.slice(0, n).map(pp => pp.id);
    for (const id of targets) updateItem(id, patch);

    const removed = revalidatePlacements(new Set(targets));
    close();
    if (removed) alertUnplaced(removed);
  });

  function alertUnplaced(n) {
    // brief, non-blocking toast under the header
    const t = document.createElement('div');
    t.className = 'ed-toast';
    t.textContent = `${n} piece${n > 1 ? 's' : ''} no longer fit — returned to staging.`;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  return { open };
}
