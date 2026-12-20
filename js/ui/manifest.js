// ui/manifest.js — per-trailer manifest: exactly what is loaded on the ACTIVE truck.
// This is the provenance payoff (state.manifestForTruck) rendered as line items with a
// piece + gross-weight total. Read-only view; recomputes on placement/truck/unit changes.
// Also shows the step-9 weight panel: gross vs DOT gross limit, and the two-group
// per-axle approximation (core/weights.axleLoads) with over/near/ok status.

import { state, subscribe, manifestForTruck, isPalletSlab } from '../core/state.js';
import { tipLabel } from '../core/geometry.js';
import { isPallet } from '../core/pallets.js';
import { displayIdentity } from '../core/pallet-identity.js';
import { session, onSession } from './session.js';
import { fromCanonLength, fromCanonWeight } from '../core/units.js';
import { axleLoads, utilization, centerOfGravity, stackingSupports } from '../core/weights.js';
import { orderPalletSets } from '../core/report.js';
import { isPalletCargo } from '../core/pallets.js';

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const round = (n) => Math.round(n * 10) / 10;
const wt = (canon, unit) => `${round(fromCanonWeight(canon, unit))} ${unit}`;

export function mountManifest(root) {
  function render() {
    const id = state.activeTruckId;
    const truck = id ? state.trucks.get(id) : null;
    if (!truck) { root.innerHTML = '<h3 class="mf-title">Manifest</h3><p class="mf-empty">No active trailer.</p>'; return; }

    const rows = manifestForTruck(id);
    const lu = session.lengthUnit, wu = session.weightUnit;
    // Full container dimensions for the header. For a pallet, H is the BUILT height (deck + tallest
    // stack), not the max-stack ceiling, so the label reads the real footprint × current height.
    const builtH = isPallet(truck)
      ? (truck.deck || 0) + rows.reduce((m, r) => Math.max(m, r.placement.z + r.item.h), 0)
      : truck.h;
    const dimStr = `${round(fromCanonLength(truck.l, lu))} × ${round(fromCanonLength(truck.w, lu))} × ${round(fromCanonLength(builtH, lu))} ${lu}`;
    const supports = stackingSupports(rows); // itemId -> base item it rests on (null = floor)
    const looseCount = isPallet(truck) ? 0 : rows.filter(r => r.item.kind === 'carton' && !r.placement.unitId).length; // bare cartons aboard
    const looseBanner = looseCount
      ? `<div class="mf-loose-banner" title="Cartons riding the trailer without a pallet">⚠ ${looseCount} loose carton${looseCount === 1 ? '' : 's'} aboard</div>`
      : '';
    // Collapse identical pieces into one line with a qty. Pieces resting on different bases
    // land on separate lines so the "On top of" column stays unambiguous.
    const buckets = new Map();
    let totalWeight = 0;
    for (const r of rows) {
      totalWeight += r.item.weight;
      const it = r.item;
      // A piece riding a PALLET reports the pallet, whatever layer it is in — the same rule
      // core/report.js's baseOf applies, so the workspace and the printed manifest cannot disagree.
      // Reporting the carton physically underneath split 20 identical cartons on one pallet into
      // "4 on the pallet" + "16 on Product", which is the pallet's own build, not manifest news.
      const unitBase = r.placement.unitId && r.placement.unitId !== it.id
        ? state.items.get(r.placement.unitId) : null;
      const base = unitBase || supports.get(it.id);
      const baseLabel = base ? (base.description || '(no description)') : '';
      // THE KEY IS NOT THE ID. A pallet keys by its own item id, so two pallets that happen to share
      // a description stay two sets. Everything else keys by the base's DESCRIPTION, so sixteen
      // crates standing on sixteen other crates are ONE line reading "on Parts" — which is what the
      // column is for. Keying those by id gives a row per piece: it printed 17 on the floor and then
      // sixteen separate rows of 1. Same rule as core/report.js's baseOf, and the same trap.
      const baseKey = unitBase ? unitBase.id : baseLabel;
      const loose = it.kind === 'carton' && !r.placement.unitId; // bare carton riding the trailer
      const tipped = r.placement.tipped || false; // carton laid on a side/end (enum, not a boolean)
      const ident = displayIdentity(it, r.placement, r.group); // shared unit-vs-shipment identity (L4)
      const key = [it.description, it.l, it.w, it.h, it.weight, ident.key, baseKey, loose, tipped].join('|');
      if (!buckets.has(key)) buckets.set(key, { it, group: r.group, ident, n: 0, baseLabel,
        baseId: unitBase ? unitBase.id : '', loose, tipped,
        isPallet: isPalletSlab(it), itemIdSelf: isPalletSlab(it) ? it.id : '',
        isCrate: isPalletCargo(it),
        x: r.placement.x, y: r.placement.y,
        tier1: it.provenance?.consolidationRef || r.group?.consolidationRef || '',
        tier2: it.provenance?.consignmentRef || r.group?.label || '',
        desc: it.description || '', base: baseLabel });
      buckets.get(key).n++;
    }

    if (!rows.length) {
      root.innerHTML = `<h3 class="mf-title">Manifest — ${esc(truck.label)} <span class="mf-dims">· ${dimStr}</span></h3>`
        + '<p class="mf-empty">Empty — drag pieces from staging onto this trailer.</p>';
      return;
    }
    const prof = state.groupingProfile;
    const t1on = prof.tier1Enabled !== false;
    // Pallet sets: cargo lines then the pallet that carries them, bracketed as one block. The ORDER
    // and the set tagging come from core/report.js so the workspace and the printed report cannot
    // draw the sets differently.
    const body = orderPalletSets([...buckets.values()]).map(({ it, group, ident, n, baseLabel, loose, tipped, isPallet: isSlab, isCrate, setId, setPos }) => {
      const sw = `<span class="mf-swatch" style="background:${esc(ident.color)}"></span>`;
      const tier1 = esc(it.provenance?.consolidationRef || group?.consolidationRef || '');
      const tier2 = esc(it.provenance?.consignmentRef || group?.label || '');
      // A PALLET is not cargo: it belongs to no group and no sub-group, and the set bracket already
      // names it. Printing a swatch and two em dashes there invited the reader to look for a
      // consignment that does not exist.
      const tierCells = isSlab
        ? (t1on ? '<td class="mf-pcell"></td><td class="mf-pcell"></td>' : '<td class="mf-pcell"></td>')
        : t1on
          ? `<td>${sw}${tier1 || '—'}</td><td>${tier2 || '—'}</td>`
          : `<td>${sw}${tier2 || '—'}</td>`;
      // Three different things share this table and must not read as one: freight riding a PALLET
      // (bracketed, warm), palletized CARGO that ships as its own unit — a crate (cool, unbracketed,
      // because it is one piece and not a set), and loose freight (untinted).
      const cls = [ident.isUnit && !isSlab ? 'mf-linked' : '', setPos ? 'mf-set' : '',
                   setPos ? 'mf-set-' + setPos : '', isSlab ? 'mf-prow' : '',
                   isCrate && !setPos ? 'mf-crate' : ''].filter(Boolean).join(' ');
      const linked = cls ? ` class="${cls}" style="--link:${esc(ident.color)}"` : '';
      return `
      <tr${linked}>
        <td>${n}</td>
        <td>${esc(it.description || '(no description)')}${loose ? ' <span class="mf-loose" title="Loose carton — not palletized">⚠ loose</span>' : ''}${tipped ? ` <span class="mf-tipped" title="Tipped ${tipLabel(tipped)}">⤡ ${tipLabel(tipped) === 'on its end' ? 'on end' : 'tipped'}</span>` : ''}</td>
        <td>${round(fromCanonLength(it.l, lu))}×${round(fromCanonLength(it.w, lu))}×${round(fromCanonLength(it.h, lu))}</td>
        <td>${round(fromCanonWeight(it.weight, wu))}</td>
        ${tierCells}
        <td>${setPos && !isSlab ? '' : baseLabel ? '▲ ' + esc(baseLabel) : '<span class="mf-floor">floor</span>'}</td>
      </tr>`;
    }).join('');

    // gross vs payload limit + two-group per-axle approximation + fill + CoG
    const w = axleLoads(truck, rows);
    const u = utilization(truck, rows);
    const cg = centerOfGravity(truck, rows);
    const gVal = w.grossLimit != null ? `${wt(w.gross, wu)} / ${wt(w.grossLimit, wu)}` : wt(w.gross, wu);
    const axleRows = w.supports.map(s => `
      <div class="wt-row" data-status="${s.status}">
        <span>${esc(s.label)}</span>
        <span>${wt(s.load, wu)}${s.limit != null ? ` / ${wt(s.limit, wu)}` : ''}</span>
      </div>`).join('');
    const p1 = (n) => Math.round(n * 1000) / 10; // ratio -> % (1 dp)
    const lat = cg ? round(fromCanonLength(cg.lateral, lu)) : 0;
    const fillPanel = `
      <div class="wt-row wt-fill"><span>Floor used</span><span>${p1(u.floorPct)}%</span></div>
      <div class="wt-row wt-fill"><span>Cube used</span><span>${p1(u.cubePct)}%</span></div>
      ${cg ? `<div class="wt-row wt-fill"><span>Center of gravity</span><span>${round(fromCanonLength(cg.x, lu))} ${lu} from nose · ${lat >= 0 ? '+' : ''}${lat} ${lu} lateral</span></div>` : ''}`;

    root.innerHTML = `
      <h3 class="mf-title">Manifest — ${esc(truck.label)} <span class="mf-dims">· ${dimStr}</span></h3>
      ${looseBanner}
      <table class="mf-table">
        <thead><tr><th>Qty</th><th>Description</th><th>L×W×H ${lu}</th><th>Wt ea ${wu}</th>${t1on ? `<th>${esc(prof.tier1Label)}</th>` : ''}<th>${esc(prof.tier2Label)}</th><th>On top of</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><td>${rows.length}</td><td>pieces</td><td colspan="${t1on ? 5 : 4}">${wt(totalWeight, wu)} gross</td></tr></tfoot>
      </table>
      <div class="wt-panel">
        <div class="wt-row wt-gross" data-status="${w.grossStatus}"><span>Gross (payload)</span><span>${gVal}</span></div>
        ${axleRows}
        <div class="wt-div"></div>
        ${fillPanel}
        <p class="wt-note">Payload = cargo weight cap. Per-axle = two-group beam approximation (not the federal bridge formula).</p>
      </div>`;
  }

  subscribe((evt) => {
    if (['placement:set', 'placement:clear', 'truck:active', 'truck:remove', 'truck:rename', 'group:color', 'group:rename', 'group:add', 'group:remove', 'item:add', 'item:update', 'item:remove', 'profile:change', 'unit:change', 'state:load'].includes(evt.type)) render();
  });
  onSession((evt) => { if (evt.type === 'units:change') render(); });
  render();
}
