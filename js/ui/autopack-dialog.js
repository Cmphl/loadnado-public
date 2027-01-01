// ui/autopack-dialog.js — the Auto-pack dialogue. Instead of packing instantly, Auto-pack now
// opens this: choose which groups pack where, with mode-specific toggles.
//   Palletize: stack selected carton groups onto pallets (flat-top layers), optionally auto-
//     adding more pallets of the active type; a live height chart previews the stack.
//   Trailer:   pack selected groups into a chosen trailer; loose cartons are opt-in.
// Read/writes through the sanctioned state mutators only.

import { state, stagingItems, addTruck, placeMany, place, setActiveTruck, manifestForTruck, containersForWorkspace, nextNumberedLabel, loadPalletIntoTrailer, containerEnvelope, withAction } from '../core/state.js';
import { createPlacement } from '../core/model.js';
import { palletContainerFromType, PALLET_TYPES } from '../core/pallets.js';
import { proposeMultiPacking, splitWouldPlace, describeSplitGain } from '../core/pack/multi.js';
import { stackCartonsFlat, groupBySize, heightChart } from '../core/pack/pallet-stack.js';
import { equipmentList, truckFromEquipment } from '../core/equipment.js';
import { session } from './session.js';
import { fromCanonLength, toCanonLength, formatVolume, volumeLabel } from '../core/units.js';
import { progress, tick } from './progress.js';
import { guard } from './crash.js';

const cbm = (canonIn3) => formatVolume(canonIn3, session.volumeUnit);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let host = null;

/** Carton groups present in staging, with counts. */
function cartonGroupsInStaging() {
  const byGroup = new Map();
  for (const it of stagingItems()) {
    if (it.kind !== 'carton') continue;
    const key = it.groupId || '__ungrouped__';
    if (!byGroup.has(key)) byGroup.set(key, { id: it.groupId || null, label: it.groupId ? (state.groups.get(it.groupId)?.label || 'Group') : 'Ungrouped', color: state.groups.get(it.groupId)?.color || '#8896a6', n: 0 });
    byGroup.get(key).n++;
  }
  return [...byGroup.values()];
}
// Built (un-loaded) pallets as packable UNITS: one synthetic floor item per pallet — the whole block
// (deck + tallest stack), with the total weight, tagged kind 'pallet' + __pallet so autopack lays it
// on the deck and, on APPLY, we load the real pallet (loadPalletIntoTrailer) at that spot rather than
// place()-ing a phantom item. Its id IS the pallet container's id (a truck id), so apply can tell them
// apart from loose cargo (state.trucks.has(id)).
export function builtPalletBlocks() {
  const out = [];
  for (const pal of containersForWorkspace('palletize')) {
    const rows = manifestForTruck(pal.id);
    if (!rows.length) continue; // an empty pallet has nothing to load
    // TRUE extent, not the catalog deck: cartons routinely overhang, and the packer has to reserve
    // the space the unit really occupies or it will lay the next pallet through this one's freight
    // (core/envelope.js). env.w/env.d are the x/y extents → the block's l/w.
    const { env, height } = containerEnvelope(pal.id);
    out.push({
      id: pal.id, description: pal.label, l: env.w, w: env.d, h: height,
      weight: (pal.palletWeight || 0) + rows.reduce((s, r) => s + r.item.weight, 0),
      // An envelope reserves space. An uneven carton top is not a solid shelf.
      memberGroups: [...new Set(rows.map(r => r.item.groupId || null))],
      groupId: rows[0]?.item.groupId || null, kind: 'pallet', bearsLoad: false, canBeStacked: false, __pallet: true,
    });
  }
  return out;
}
function anyGroupsInStaging() {
  const byGroup = new Map();
  const bump = (it, isPallet) => {
    const key = it.groupId || '__ungrouped__';
    if (!byGroup.has(key)) byGroup.set(key, { id: it.groupId || null, label: it.groupId ? (state.groups.get(it.groupId)?.label || 'Group') : 'Ungrouped', color: state.groups.get(it.groupId)?.color || '#8896a6', n: 0, cartons: 0, pallets: 0 });
    const g = byGroup.get(key); g.n++; if (it.kind === 'carton') g.cartons++; if (isPallet) g.pallets++;
  };
  for (const it of stagingItems()) bump(it, false);
  for (const b of builtPalletBlocks()) {
    for (const groupId of b.memberGroups) bump({ ...b, groupId }, true);
  }
  return [...byGroup.values()];
}

export function mountAutopackDialog(root) {
  host = root;
  root.innerHTML = '';

  function close() { root.innerHTML = ''; window.removeEventListener('keydown', onKey); }
  const onKey = (e) => { if (e.key === 'Escape') close(); };

  /** The carton-overhang allowance in force, from the plan's Settings bar (one home for it, so a
   *  second control here couldn't drift out of step with what Settings says). Clamped to the
   *  physically meaningful 0-50 range — see core/pack/pallet-stack.js. */
  function overhangSetting() {
    const v = Number(state.stacking?.overhangPct);
    return Number.isFinite(v) ? Math.max(0, Math.min(50, v)) : 0;
  }

  function openPalletize() {
    const groups = cartonGroupsInStaging();
    const palId = state.trucks.get(state.activeTruckId)?.palletType ?? PALLET_TYPES[0].id;
    const palletOpts = PALLET_TYPES.map(t => `<option value="${esc(t.id)}"${t.id === palId ? ' selected' : ''}>${esc(t.label)}</option>`).join('');
    root.innerHTML = `<div class="ap-back"><form class="ap-card">
      <h3 class="ap-title">Auto-pack cartons onto pallets</h3>
      ${groups.length ? '' : '<p class="ap-empty">No cartons in staging to pack.</p>'}
      <div class="ap-sec">
        <div class="ap-lbl">Pallet type</div>
        <select class="ap-pallet">${palletOpts}</select>
      </div>
      <div class="ap-sec"><div class="ap-lbl">Groups to pack</div>
        <div class="ap-groups">${groups.map(g => `<label class="ap-gi"><input type="checkbox" class="ap-gchk" data-id="${esc(g.id ?? '')}" checked><i style="background:${esc(g.color)}"></i>${esc(g.label)}<b>${g.n}</b></label>`).join('')}</div>
      </div>
      <div class="ap-sec ap-opts">
        <label class="ap-opt">Max pallet height <input type="number" class="ap-maxh" value="${Number(fromCanonLength(72, session.lengthUnit).toFixed(8))}" min="0" step="any" required> ${session.lengthUnit} <span class="ap-hint ap-maxh-alt"></span></label>
        <label class="ap-opt">Carton margin <input type="number" class="ap-pad" value="0" min="0" step="1"> in <span class="ap-hint">(gap between cartons)</span></label>
        <label class="ap-opt"><input type="checkbox" class="ap-autoadd" checked> Auto-add pallets of the same type</label>
        <div class="ap-opt ap-oh-note"></div>
      </div>
      <div class="ap-sec"><div class="ap-lbl">Height estimate · most common size only, before weight and stacking checks</div><div class="ap-chart"></div></div>
      <div class="ap-actions">
        <button type="button" class="ap-run" ${groups.length ? '' : 'disabled'}>Pack</button>
        <button type="button" class="ap-cancel">Cancel</button>
        <span class="ap-note"></span>
      </div>
    </form></div>`;
    const q = (s) => root.querySelector(s);
    const maxTotalCanon = () => Math.max(0, toCanon(Number(q('.ap-maxh').value)));
    // Live "= N other-unit" readout beside the max-height field, so the cap reads in both cm and inches.
    const refreshMaxAlt = () => {
      const alt = q('.ap-maxh-alt'); if (!alt) return;
      const canon = maxTotalCanon(); // inches
      alt.textContent = session.lengthUnit === 'in' ? '' : `(= ${Math.round(canon)} in)`;
    };
    const refreshChart = () => {
      refreshMaxAlt();
      const chart = q('.ap-chart');
      const type = q('.ap-pallet').value;
      const pal = emptyActivePallet(type) || palletContainerFromType(type);
      const overhang = overhangSetting();
      const maxTotalH = maxTotalCanon();
      // representative carton = the first selected group's most common size
      const selected = new Set([...root.querySelectorAll('.ap-gchk:checked')].map(c => c.dataset.id || null));
      const cartons = stagingItems().filter(i => i.kind === 'carton' && selected.has(i.groupId || null));
      if (!cartons.length) { chart.innerHTML = '<span class="ap-hint">Select a group to preview.</span>'; return; }
      // Preview the most-populous carton size; distribute that many cartons across 1..N pallets.
      const repGroup = groupBySize(cartons).sort((a, b) => b.length - a.length)[0];
      const rep = repGroup[0], total = repGroup.length;
      const ch = heightChart(rep, pal, { maxTotalH, allowOverhang: overhang, roofH: tallestRoof(), totalCartons: total, paddingIn: Math.max(0, Number(q('.ap-pad').value) || 0) });
      if (!ch.perLayer) { chart.textContent = 'This carton size cannot fit the selected deck.'; return; }
      const du = (c) => Number(fromCanonLength(c, session.lengthUnit).toFixed(4));
      chart.innerHTML = `<div class="ap-chart-head">${ch.perLayer}/layer · <b>${total}</b> carton${total === 1 ? '' : 's'} to spread</div>`
        + '<table class="ap-chart-t"><tr><th>Pallets used</th><th>Height each</th><th>Within height limits</th></tr>'
        + ch.rows.map(r => `<tr><td>${r.n}</td><td>${du(r.height)} ${session.lengthUnit}</td><td class="${r.fits ? 'ap-ok' : 'ap-no'}">${r.fits ? '✓' : '✗ too tall'}</td></tr>`).join('')
        + '</table>';
    };
    // The % field is only meaningful while overhang is enabled; keep it disabled otherwise so the
    // control can't imply a tolerance that isn't being applied.
    const ohNote = q('.ap-oh-note');
    if (ohNote) {
      const oh = overhangSetting();
      ohNote.innerHTML = oh > 0
        ? `Carton overhang: <b>${oh}%</b> per edge <span class="ap-hint">— change it in the Settings bar</span>`
        : `Carton overhang: <b>off</b> <span class="ap-hint">— cartons must sit fully on the deck. Enable it in the Settings bar.</span>`;
    }
    root.querySelectorAll('.ap-gchk, .ap-pallet').forEach(el => el.addEventListener('change', refreshChart));
    q('.ap-maxh').addEventListener('input', refreshChart);
    q('.ap-pad').addEventListener('input', refreshChart);
    q('.ap-cancel').addEventListener('click', close);
    q('.ap-back').addEventListener('mousedown', (e) => { if (e.target.classList.contains('ap-back')) close(); });
    q('.ap-run')?.addEventListener('click', () => {
      const selected = new Set([...root.querySelectorAll('.ap-gchk:checked')].map(c => c.dataset.id || null));
      if (!q('.ap-card').reportValidity() || maxTotalCanon() <= 0) return;
      withAction({ label: 'Auto-pack pallets', category: 'placement' }, () => packPalletize({
        selected, palletType: q('.ap-pallet').value, maxTotalH: maxTotalCanon(),
        allowOverhang: overhangSetting(), autoAdd: q('.ap-autoadd').checked,
        paddingIn: Math.max(0, Number(q('.ap-pad').value) || 0),
      }));
      close();
    });
    refreshChart();
    window.addEventListener('keydown', onKey);
  }

  function openTrailer(opts = {}) {
    const groups = anyGroupsInStaging();
    const trailers = containersForWorkspace('trailer');
    const mixed = builtPalletBlocks().some(b => b.memberGroups.length > 1);
    root.innerHTML = `<div class="ap-back"><form class="ap-card ap-card-wide">
      <h3 class="ap-title">Auto-pack into trailers</h3>
      ${mixed ? '<p>Mixed pallets count under each shipment. Select all their groups to load them together.</p>' : ''}
      ${trailers.length ? '' : '<p class="ap-empty">No trailers yet — pick <b>All + auto-add</b> below to build the fleet automatically.</p>'}
      <div class="ap-cols"><div class="ap-main">
        <div class="ap-sec"><div class="ap-lbl">Target</div>
          <div class="ap-strat">
            <label class="ap-radio"><input type="radio" name="ap-target" value="active" checked> Active trailer only</label>
            <label class="ap-radio"><input type="radio" name="ap-target" value="all"> All trailers</label>
            <label class="ap-radio"><input type="radio" name="ap-target" value="add"> All + auto-add</label>
            <div class="ap-addtypes" title="Tick the equipment types auto-add may create — it cycles through the ticked types as it adds units">${equipmentList().map((e, i) => `<label class="ap-addtype-i"><input type="checkbox" class="ap-addtype-chk" value="${e.id}"${i === 0 ? ' checked' : ''}>${esc(e.label)}</label>`).join('')}</div>
          </div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Trailers &amp; fill caps <span class="ap-hint">(cube ceiling; weight cap always binds)</span></div>
          <div class="ap-trailers"></div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Groups to pack</div>
          <div class="ap-groups">${groups.map(g => `<label class="ap-gi"><input type="checkbox" class="ap-gchk" data-id="${esc(g.id ?? '')}" checked><i style="background:${esc(g.color)}"></i>${esc(g.label)}<b>${g.n}</b>${g.pallets ? `<span class="ap-loosen">${g.pallets} pallet${g.pallets === 1 ? '' : 's'}</span>` : ''}${g.cartons ? `<span class="ap-loosen">${g.cartons} loose</span>` : ''}</label>`).join('')}</div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Fill across trailers</div>
          <div class="ap-strat">
            <label class="ap-radio"><input type="radio" name="ap-fill" value="loadfirst" checked> <b>Load first</b> — fill each to its cap in order, spill forward (100% + 80%)</label>
            <label class="ap-radio"><input type="radio" name="ap-fill" value="distribute"> <b>Distribute evenly</b> — aim for equal cube-fill % across trailers (90% + 90%)</label>
          </div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Keep shipments together</div>
          <div class="ap-strat">
            <label class="ap-radio"><input type="radio" name="ap-cohesion" value="whole" checked> <b>Keep groups whole</b> — each group loads together; one that won't fit moves entirely to the next trailer</label>
            <label class="ap-radio"><input type="radio" name="ap-cohesion" value="split"> <b>Split to fill</b> — a group may split across trailers, and mix with other freight inside one, for max fill</label>
          </div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Placement goal <span class="ap-hint">(how cargo arranges inside a trailer)</span></div>
          <div class="ap-strat">
            <label class="ap-radio"><input type="radio" name="ap-strategy" value="default" checked> <b>Compact</b> — largest first, floor then stack, nose→tail</label>
            <label class="ap-radio"><input type="radio" name="ap-strategy" value="nose"> <b>Concentrate to nose</b> — weight forward, tail clear</label>
            <label class="ap-radio"><input type="radio" name="ap-strategy" value="distribute"> <b>Balance CoG</b> — even axle loads
              <span class="ap-inline">· CoG leeway <input type="number" class="ap-cog" value="0" min="0" step="1" style="width:52px"> in <span class="ap-hint">(keep a group together until CoG drifts this far)</span></span></label>
          </div>
        </div>
        <div class="ap-sec"><div class="ap-lbl">Size arrangement <span class="ap-hint">(optional)</span></div>
          <div class="ap-strat">
            <label class="ap-radio"><input type="radio" name="ap-size" value="none" checked> None</label>
            <label class="ap-radio"><input type="radio" name="ap-size" value="bignose"> Big on nose</label>
            <label class="ap-radio"><input type="radio" name="ap-size" value="bigtail"> Big on tail</label>
          </div>
        </div>
        <div class="ap-sec ap-opts"><div class="ap-lbl">Constraints</div>
          <label class="ap-opt" title="Starts from the plan's No crush rule (Placement rules); change it here for this run only."><input type="checkbox" class="ap-nocrush"${state.stacking?.noCrush !== false ? ' checked' : ''}> No crush (never stack heavier on lighter)</label>
          <label class="ap-opt"><input type="checkbox" class="ap-loose"${state.looseLoadPolicy === 'block' ? ' disabled' : ''}> Pack loose cartons ${state.looseLoadPolicy === 'block' ? '(blocked by placement rules)' : '(un-palletized)'}</label>
          <label class="ap-opt ap-warn"><input type="checkbox" class="ap-override"> Override weight cap — pack past the limit</label>
          <label class="ap-opt">Pallet margin <input type="number" class="ap-pad" value="0" min="0" step="1" style="width:52px"> in <span class="ap-hint">(gap between pieces; stays flush to walls)</span></label>
        </div>
      </div>
      <div class="ap-side-cbm"><div class="ap-lbl">Cube (${volumeLabel(session.volumeUnit)}) preview</div><div class="ap-cbm"></div></div>
      </div>
      <div class="ap-actions">
        <button type="button" class="ap-run" ${trailers.length ? '' : 'disabled'}>Pack</button>
        <button type="button" class="ap-cancel">Cancel</button>
        <span class="ap-note" aria-live="polite"></span>
      </div>
    </form></div>`;
    const q = (s) => root.querySelector(s);

    // Enable Pack when there's a trailer in scope OR auto-add is on (which can build the fleet from zero).
    const updateRun = () => {
      const mode = root.querySelector('input[name="ap-target"]:checked')?.value || 'active';
      const scope = mode === 'active' ? trailers.filter(t => t.id === state.activeTruckId) : trailers;
      const btn = q('.ap-run'); if (btn) btn.disabled = !(scope.length > 0 || mode === 'add');
    };

    // Render the caps list for the trailers currently in scope (target mode decides which).
    const caps = new Map();
    const renderTrailers = () => {
      const mode = root.querySelector('input[name="ap-target"]:checked')?.value || 'active';
      const inScope = mode === 'active'
        ? trailers.filter(t => t.id === state.activeTruckId)
        : trailers;
      q('.ap-trailers').innerHTML = inScope.map(t => `<div class="ap-tr" data-id="${esc(t.id)}">
        <span class="ap-tr-name">${esc(t.label)}</span>
        <input type="range" class="ap-cap" data-id="${esc(t.id)}" min="10" max="100" step="5" value="${caps.get(t.id) ?? 100}">
        <span class="ap-cap-v" data-id="${esc(t.id)}">${caps.get(t.id) < 100 ? caps.get(t.id) + '%' : 'Auto'}</span></div>`).join('') || '<span class="ap-hint">No trailer in scope — auto-add will build them.</span>';
      bindPreview();
      updateRun();
    };

    // Collect the current dialog inputs into pure calc inputs (items + containers + opts).
    const gather = (make) => {
      const selected = new Set([...root.querySelectorAll('.ap-gchk:checked')].map(c => c.dataset.id || null));
      const includeLoose = state.looseLoadPolicy !== 'block' && q('.ap-loose').checked;
      const loose = stagingItems().filter(i => selected.has(i.groupId || null) && (includeLoose || i.kind !== 'carton'));
      // Built pallets pack as whole units alongside the loose cargo.
      const palletItems = builtPalletBlocks().filter(b => b.memberGroups.every(id => selected.has(id)));
      const items = [...loose, ...palletItems];
      const mode = root.querySelector('input[name="ap-target"]:checked')?.value || 'active';
      const scope = mode === 'active' ? trailers.filter(t => t.id === state.activeTruckId) : trailers;
      const capOf = (id) => { const el = root.querySelector(`.ap-cap[data-id="${id}"]`); const v = el ? Number(el.value) : 100; return v >= 100 ? 1 : v / 100; };
      const containers = scope.map(t => ({ truck: t, existing: manifestForTruck(t.id), capFrac: capOf(t.id) }));
      const strategy = root.querySelector('input[name="ap-strategy"]:checked')?.value || 'default';
      const opts = {
        fillStrategy: root.querySelector('input[name="ap-fill"]:checked')?.value || 'loadfirst',
        cohesion: root.querySelector('input[name="ap-cohesion"]:checked')?.value || 'whole',
        pack: {
          // Keep groups whole also keeps each group TOGETHER inside a trailer; Split to fill frees both.
          clusterByGroup: (root.querySelector('input[name="ap-cohesion"]:checked')?.value || 'whole') !== 'split',
          preventCrush: q('.ap-nocrush').checked, strategy,
          stacking: state.stacking, // the plan's Height-aware rule binds auto-pack as it binds a hand drop
          ignoreWeightCap: q('.ap-override').checked, // independent of placement goal (decoupled from 'pack all')
          sizeBias: root.querySelector('input[name="ap-size"]:checked')?.value || 'none',
          paddingIn: Math.max(0, Number(q('.ap-pad').value) || 0),
          cogLeewayIn: Math.max(0, Number(q('.ap-cog').value) || 0),
        },
        autoAdd: (mode === 'add' && make) ? { make, max: 20, cycle: make.cycle } : null,
      };
      return { items, containers, opts };
    };

    // Auto-add factory: a PURE truck-spec producer (no state mutation). Labels are finalised on apply.
    // Auto-add factory: cycle through the TICKED equipment types (fall back to the first if none ticked).
    const makeFactory = () => {
      let types = [...root.querySelectorAll('.ap-addtype-chk:checked')].map((c) => c.value);
      if (!types.length) { const first = root.querySelector('.ap-addtype-chk'); types = first ? [first.value] : []; }
      let i = 0;
      return Object.assign(() => truckFromEquipment(types[i++ % types.length]), { cycle: types.length });
    };

    // The preview IS the result: Run applies the pack the preview computed for these exact inputs, rather
    // than searching again — so what the operator read is what lands, and the search is paid for once.
    let lastRun = null; // { key, res }
    let lastSplit = null; // { key, gain } — what splitting groups would add, for the same inputs
    const runKey = (items, containers, opts) => JSON.stringify({ i: items, c: containers,
      o: { ...opts, autoAdd: !!opts.autoAdd, onStep: undefined }, a: [...root.querySelectorAll('.ap-addtype-chk:checked')].map((c) => c.value) });
    const packFor = (items, containers, opts) => {
      const key = runKey(items, containers, opts);
      if (lastRun?.key !== key) lastRun = { key, res: proposeMultiPacking(items, containers, opts) };
      return lastRun.res;
    };

    // Live CBM preview — runs the PURE orchestrator (no apply) and renders the returned stats only.
    const renderCbm = () => {
      const { items, containers, opts } = gather(makeFactory());
      if (!items.length || (!containers.length && !opts.autoAdd)) { q('.ap-cbm').innerHTML = '<span class="ap-hint">Select groups + a target.</span>'; return; }
      const res = packFor(items, containers, opts);
      const s = res.stats;
      // When KEEPING GROUPS TOGETHER is what strands freight, say so and offer the switch — never flip it.
      // Splitting a consignment can matter for customs, appointments and delivery paperwork; only the
      // operator knows whether it does (core/pack/multi.js splitWouldPlace).
      const splitKey = lastRun.key + '|split';
      if (lastSplit?.key !== splitKey) lastSplit = { key: splitKey, gain: res.leftovers.length ? splitWouldPlace(items, containers, gather(makeFactory()).opts, res) : null };
      const gain = lastSplit.gain;
      const splitHtml = gain ? `<div class="ap-split" role="status"><div class="ap-split-msg">${esc(describeSplitGain(res.placements.length, gain))}</div>`
        + `<div class="ap-split-sub">Keep groups whole is what's leaving it behind. Splitting can matter for customs, appointments or delivery paperwork — your call.</div>`
        + `<button type="button" class="ap-split-btn">Let groups split</button></div>` : '';
      // WHAT IT OPTIMISED FOR, AND WHAT IT GOT (0.7.881's rule: say what you're getting). The order is
      // core/pack/best-of.js scorePack's; the tie-break follows the placement goal chosen above.
      const balance = opts.pack.strategy === 'distribute';
      const tried = Math.max(0, ...s.perContainer.map((c) => c.tried || 0));
      const placed = items.length - res.leftovers.length;
      const summary = `<div class="ap-why"><div class="ap-cbm-h">What auto-pack aims for</div>`
        + `<ol class="ap-why-list"><li>Place every piece</li><li>Otherwise, leave the least volume behind</li>`
        + (balance ? '<li title="Your placement goal is Balance CoG, so ties go to the centre of gravity nearest the axles\' midpoint.">Then, the most even axle balance</li>'
          : '<li title="Freight in one solid block from the nose, so the open deck stays in one piece at the tail — easiest to load and to adjust by hand.">Then, the shortest, most solid block</li>') + '</ol>'
        + `<div class="ap-why-sub">Every arrangement follows your stacking rules.${tried ? ` Tried ${tried}, kept the best.` : ''}</div>`
        + `<div class="ap-cbm-h">What you get</div>`
        + `<div class="ap-why-got"><b>${placed} of ${items.length}</b> pieces placed${res.leftovers.length ? ` · <span class="ap-why-left">${res.leftovers.length} left over (${cbm(s.leftoverIn3)})</span>` : ''}</div>`
        + splitHtml
        + s.perContainer.filter((c) => c.pieces).map((c) => `<div class="ap-cbm-row"><span>${esc(c.label)}${c.created ? ' (new)' : ''}</span><b>cube ${Math.round(c.cubePct * 100)}% · floor ${Math.round(c.floorPct * 100)}%</b></div>`).join('')
        + `</div>`;
      const groupsHtml = s.perGroup.map(g => {
        const gn = g.groupId ? (state.groups.get(g.groupId)?.label || 'Group') : 'Ungrouped';
        return `<div class="ap-cbm-row"><span>${esc(gn)}</span><b>${cbm(g.volumeIn3)}</b><span class="ap-cbm-sub">${g.placed}/${g.pieces}${g.split ? ' · split' : ''}</span></div>`;
      }).join('');
      const contHtml = s.perContainer.map(c => `<div class="ap-cbm-row"><span>${esc(c.label)}${c.created ? ' (new)' : ''}</span><b>${Math.round(c.fillPct * 100)}%</b><span class="ap-cbm-sub">${cbm(c.openIn3)} open</span></div>`).join('');
      q('.ap-cbm').innerHTML = summary + `<div class="ap-cbm-h">Per group</div>${groupsHtml}<div class="ap-cbm-h">Per trailer (${cbm(s.volumeIn3)} to load)</div>${contHtml}`
        + (res.leftovers.length ? `<div class="ap-cbm-left">⚠ ${res.leftovers.length} piece${res.leftovers.length === 1 ? '' : 's'} won't fit</div>` : '');
      q('.ap-split-btn')?.addEventListener('click', () => {
        const r = root.querySelector('input[name="ap-cohesion"][value="split"]'); r.checked = true; renderCbm();
      });
    };

    let bound = false;
    function bindPreview() {
      // caps live-update their label + the CBM preview
      for (const r of root.querySelectorAll('.ap-cap')) r.addEventListener('input', () => {
        const v = Number(r.value); caps.set(r.dataset.id, v); root.querySelector(`.ap-cap-v[data-id="${r.dataset.id}"]`).textContent = v >= 100 ? 'Auto' : v + '%'; renderCbm();
      });
      if (bound) { renderCbm(); return; }
      bound = true;
      root.querySelectorAll('input[name="ap-fill"], input[name="ap-cohesion"], input[name="ap-strategy"], input[name="ap-size"], .ap-gchk, .ap-loose, .ap-nocrush, .ap-override, .ap-pad, .ap-cog, .ap-addtype-chk')
        .forEach(el => el.addEventListener('change', renderCbm));
      // Typed numbers re-pack once typing pauses, not on every keystroke — each re-pack is a real search.
      const preview = q('.ap-cbm');
      let typing = null; const soon = () => { clearTimeout(typing); typing = setTimeout(() => { if (q('.ap-cbm') && q('.ap-cbm') === preview) renderCbm(); }, 250); };
      q('.ap-pad').addEventListener('input', soon); q('.ap-cog').addEventListener('input', soon);
      renderCbm(); // first paint
    }
    for (const r of root.querySelectorAll('input[name="ap-target"]')) r.addEventListener('change', renderTrailers);

    q('.ap-cancel').addEventListener('click', close);
    q('.ap-back').addEventListener('mousedown', (e) => { if (e.target.classList.contains('ap-back')) close(); });
    q('.ap-run')?.addEventListener('click', async () => {
      const { items, containers, opts } = gather(makeFactory());
      if (!items.length || (!containers.length && !opts.autoAdd)) { close(); return; }
      const previewed = lastRun?.key === runKey(items, containers, opts) ? lastRun.res : null;
      close(); // drop the dialog first so the busy overlay reads clean
      // Heavy task: show the progress overlay (the step log is the crash breadcrumb) and guard it so
      // any failure writes a diagnostic dump instead of a blank screen.
      await guard('autopack', async () => {
        progress.begin('Auto-packing');
        progress.step(`Packing ${items.length} piece${items.length === 1 ? '' : 's'} across ${containers.length} trailer${containers.length === 1 ? '' : 's'}…`, 0.05);
        await tick(); // let the overlay paint before the heavy synchronous packing runs
        opts.onStep = (msg, frac) => progress.step(msg, 0.05 + (frac || 0) * 0.85); // per-container breadcrumbs
        const res = previewed || proposeMultiPacking(items, containers, opts);
        progress.step(`Placing ${res.placements.length} piece${res.placements.length === 1 ? '' : 's'}…`, 0.92);
        await tick();
        // Apply as ONE undo entry AND one history entry (stamped 'Auto-pack'): add any auto-created
        // trailers (relabel them), then place everything. The whole burst is a contiguous sync block.
        let failed = 0;
        withAction({ label: 'Auto-pack', category: 'placement' }, () => {
          for (const spec of res.stats.newContainers) { spec.label = nextNumberedLabel(spec.label.replace(/\s+\d+$/, '')); addTruck(spec); }
          // A placement whose itemId is a pallet CONTAINER (a truck id) is a built pallet → load the real
          // pallet at that spot (materialises the slab + moves its cartons); everything else is a plain place().
          for (const p of res.placements) {
            // A pallet block was packed at its TRUE envelope (builtPalletBlocks), so p.x/p.y is the
            // envelope corner and p.rot the yaw the packer chose — both are exactly what
            // loadPalletIntoTrailer takes, so the loaded unit lands on the packed spot rather than
            // offset by the overhang and forced back to catalog orientation.
            if (state.trucks.has(p.itemId)) {
              if (!loadPalletIntoTrailer(p.itemId, p.truckId, { x: p.x, y: p.y }, p.rot).ok) failed++;
            }
            else place(p);
          }
          const first = res.stats.perContainer.find(c => c.pieces > 0);
          if (first) setActiveTruck(first.id);
        });
        const leftover = res.leftovers.length + failed;
        progress.step(`Done — ${res.placements.length - failed} placed${leftover ? `, ${leftover} won't fit` : ''}`, 1);
        await tick();
        progress.end();
      });
    });
    renderTrailers();
    // "Autopack this group" from the group menu preselects exactly that group (reuses THIS one dialog —
    // no second dialog). All other group checkboxes are unticked so the run targets the chosen group.
    if (opts.targetGroupId != null) {
      root.querySelectorAll('.ap-gchk').forEach((c) => { c.checked = (c.dataset.id || null) === opts.targetGroupId; });
      root.querySelector('.ap-gchk:checked')?.dispatchEvent(new Event('change', { bubbles: true }));
    }
    window.addEventListener('keydown', onKey);
  }

  root.__openPalletize = openPalletize;
  root.__openTrailer = openTrailer;
  return { openPalletize, openTrailer };
}

const toCanon = (v) => toCanonLength(v, session.lengthUnit);
const tallestRoof = () => {
  const roofs = containersForWorkspace('trailer').map(t => t.kind === 'flatbed' ? Infinity : t.h);
  return roofs.length ? Math.max(...roofs) : Infinity;
};
function emptyActivePallet(type) {
  const t = state.trucks.get(state.activeTruckId);
  return t?.kind === 'pallet' && t.palletType === type && !manifestForTruck(t.id).length ? t : null;
}

/** Stack selected carton groups onto pallets (flat-top), auto-adding pallets when asked. */
export function packPalletize({ selected, palletType, maxTotalH, allowOverhang, autoAdd, paddingIn = 0 }) {
  const cartons = stagingItems().filter(i => i.kind === 'carton' && selected.has(i.groupId || null));
  if (!cartons.length) return { palletsMade: 0 };
  // reuse the active pallet as the first target if it's an empty pallet of the right type
  let firstTarget = emptyActivePallet(palletType);
  let made = 0;
  for (const sizeGroup of groupBySize(cartons)) {
    let remaining = [...sizeGroup];
    while (remaining.length) {
      const pal = firstTarget || palletContainerFromType(palletType);
      const { placements, leftovers } = stackCartonsFlat(remaining, pal, { maxTotalH, allowOverhang, paddingIn, stacking: state.stacking });
      if (!placements.length) break;
      if (!firstTarget) { pal.label = nextNumberedLabel(pal.label); addTruck(pal); }
      firstTarget = null;
      placeMany(placements.map(p => createPlacement({ itemId: p.id, truckId: pal.id, x: p.x, y: p.y, z: p.z, rot: p.rot })));
      setActiveTruck(pal.id); made++;
      const left = new Set(leftovers);
      remaining = remaining.filter(c => left.has(c.id));
      if (!autoAdd) return { palletsMade: made };
    }
  }
  return { palletsMade: made };
}

export function openAutopack(mode, opts = {}) {
  if (!host) return false;
  if (mode === 'palletize') host.__openPalletize?.(opts); else host.__openTrailer?.(opts);
  return true;
}
