// core/report.js — assemble printable LOADING REPORTS. Pure logic (no DOM). Two builders that
// share ONE collapse routine so the standalone single-trailer report and the master's per-trailer
// sections can never disagree:
//   buildReport(truckId)          → one trailer: totals + a CONSOLIDATED (grouped) manifest + axle.
//   buildMasterManifest(truckIds) → many trailers: a cross-trailer roll-up (§1) + per-trailer
//                                    reports (§2) from ONE pivot over the selected placements.
// Read-only over plan state — it joins the same selectors the on-screen manifest uses, so paper
// can never disagree with the app. No packing / geometry / axle-calc / schema changes.

import { state, manifestForTruck, resolvedLoadOrder, isPalletSlab } from './state.js';
import { grossWeight, utilization, centerOfGravity, axleLoads, stackingSupports } from './weights.js';
import { footprint, whyOverRoof } from './geometry.js';
import { primaryLabel } from './labels.js';
import { buildColumns } from './crew-report.js';
import { collapseSteps } from './sequence.js';
import { pieceRect } from './envelope.js';
import { supportAt, passesStability } from './stacking.js';

// Stored fields stay role-neutral; DISPLAYED labels come from the active profile (never hardcode).
const tier1Of = (it, g) => it?.provenance?.consolidationRef || g?.consolidationRef || '';
const tier2Of = (it, g) => it?.provenance?.consignmentRef || g?.label || '';

/** The manifest-line identity: a shipment line = same consolidation + consignment + SKU (desc+dims).
 *  Placement details (rotation, tipped) never split a line — a tipped box is the same SKU. Uses the
 *  RAW item dims (not the tip-oriented ones) so upright and tipped pieces of one SKU collapse together. */
const bucketKey = (t1, t2, raw, base = '') => [t1, t2, raw.description, raw.l, raw.w, raw.h, base].join('|');

/**
 * What a piece is RESTING ON, as the manifest says it. Returns three things: `id` (the pallet a set
 * is assembled around, '' when the base is not a pallet), `key` (what the bucket is keyed on) and
 * `label` (what prints). '' means the deck.
 *
 * THE KEY IS NOT THE ID, and the difference is load-bearing. A pallet keys by its own item id, so
 * two pallets that happen to share a description stay two sets. Everything else keys by the base's
 * DESCRIPTION, so eight cartons standing on eight different cartons are one line reading "on Crate"
 * — which is what the column is for. Keying those by id instead gives a row per piece: measured on
 * a 16-carton two-layer stack, 2 rows became 9. That was introduced while adding pallet sets and
 * caught by the loose-stacking property below, which is why it is pinned.
 *
 * A PIECE RIDING A PALLET REPORTS THE PALLET, whatever layer it is in. It used to report whatever
 * was physically underneath it, which on a real build is another carton for every layer above the
 * first — so 20 identical cartons on one pallet printed as "4 on Wood 48×40 (GMA) 1" plus "16 on
 * Product", and the reader had to know the pallet was 4 wide to see that those are one thing. The
 * interior stacking of a pallet is the pallet's own build, not trailer-manifest information; what
 * the manifest is being asked is which pallet the freight leaves on.
 *
 * Freight standing loose on the deck still reports its true support, so a carton stacked on another
 * carton on the floor reads exactly as before. `stackingSupports` is the SAME resolver the workspace
 * manifest uses, so the two surfaces cannot disagree about what is on top of what.
 */
function baseOf(supports, r) {
  const pl = r.placement;
  if (pl && pl.unitId && pl.unitId !== pl.itemId) {
    const b = state.items.get(pl.unitId);
    if (b) return { id: pl.unitId, key: pl.unitId, label: b.description || '' };
  }
  const sup = supports.get(r.item.id);
  return sup ? { id: '', key: sup.description || '', label: sup.description || '' }
             : { id: '', key: '', label: '' };
}

/** Real (non-pallet) trailers in the plan. */
const planTrailers = () => [...state.trucks.values()].filter((t) => t.kind !== 'pallet');

/** Plan-wide count per shipment-line bucket, summed across EVERY trailer — the honest denominator
 *  for "N / total". A line placed 9-here + 6-elsewhere reads 15; a wrong denominator is worse than
 *  none, so callers show the slash only when this exceeds the on-trailer count. */
function planBucketCounts() {
  const counts = new Map();
  for (const t of planTrailers()) {
    for (const r of manifestForTruck(t.id)) {
      const raw = state.items.get(r.placement.itemId) || r.item, g = r.group;
      const k = bucketKey(tier1Of(raw, g), tier2Of(raw, g), raw);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  return counts;
}

/** Booked (expected) pieces per shipment-line bucket, from intake verification (group.expected).
 *  Expected lives on the group; a bucket inherits its group's booked total. Absent → not in the map. */
function bookedBucketCounts() {
  const booked = new Map();
  for (const t of planTrailers()) {
    for (const r of manifestForTruck(t.id)) {
      const raw = state.items.get(r.placement.itemId) || r.item, g = r.group;
      const exp = g?.expected?.pieces;
      if (exp == null) continue;
      booked.set(bucketKey(tier1Of(raw, g), tier2Of(raw, g), raw), exp);
    }
  }
  return booked;
}

/** The row sort used for freight that is NOT part of a pallet set, and within a set. */
const byLine = (a, b) =>
  (a.tier1 || '').localeCompare(b.tier1 || '') ||
  (a.tier2 || '').localeCompare(b.tier2 || '') ||
  (a.desc || '').localeCompare(b.desc || '') ||
  (a.base || '').localeCompare(b.base || '');

/**
 * PALLET SETS. Reorder base-split rows so a pallet and the freight riding it read as one block:
 * the cargo lines first (one per shipment line — two groups on a pallet get two rows), then the
 * pallet's own row closing the set.
 *
 * Pure and separate from the bucketing so the ORDER can be tested without a DOM. Each row is tagged
 * with `setId` (which pallet it belongs to, '' for loose freight) and `setPos` ('top' | 'mid' |
 * 'bot'), which is all a renderer needs to draw the bracket — no renderer has to re-derive the
 * grouping and none of them can disagree about where a set starts and ends.
 *
 * Sets are ordered NOSE TO TAIL by the pallet's own position, which is the order an operator walks
 * the deck in. Sorting them by label instead puts "Wood 48x40 (GMA) 10" between 1 and 2, and says
 * nothing about the truck. Loose freight follows the sets, in the ordinary shipment-line order.
 *
 * A pallet with no cargo on it is still a set of one — it is a real piece on the deck and must not
 * silently drop out of the manifest.
 */
export function orderPalletSets(rows) {
  // A slab's OWN row has no baseId pointing at itself (it stands on the deck), so a set is keyed by
  // the slab's item id — which is exactly what its cargo rows carry as their baseId.
  const palletById = new Map();
  for (const r of rows) if (r.isPallet && r.itemIdSelf) palletById.set(r.itemIdSelf, r);
  const setOf = new Map();                 // setId -> { pallet, cargo[] }
  const loose = [];
  for (const r of rows) {
    if (r.isPallet) continue;
    const id = r.baseId && palletById.has(r.baseId) ? r.baseId : '';
    if (!id) { loose.push(r); continue; }
    if (!setOf.has(id)) setOf.set(id, { pallet: palletById.get(id), cargo: [] });
    setOf.get(id).cargo.push(r);
  }
  for (const [id, p] of palletById) if (!setOf.has(id)) setOf.set(id, { pallet: p, cargo: [] });

  const sets = [...setOf.values()].sort((a, b) =>
    (a.pallet.x - b.pallet.x) || (a.pallet.y - b.pallet.y) ||
    (a.pallet.desc || '').localeCompare(b.pallet.desc || ''));

  const out = [];
  for (const st of sets) {
    const block = [...st.cargo.sort(byLine), st.pallet];
    block.forEach((r, i) => {
      r.setId = st.pallet.itemIdSelf;
      r.setPos = block.length === 1 ? 'only' : i === 0 ? 'top' : i === block.length - 1 ? 'bot' : 'mid';
      out.push(r);
    });
  }
  for (const r of loose.sort(byLine)) { r.setId = ''; r.setPos = ''; out.push(r); }
  return out;
}

/**
 * Collapse one trailer's manifest into grouped shipment-line rows (the CONSOLIDATED manifest body).
 * 51 pieces → ~13 rows. No per-piece letters. Sorted by consolidation, then consignment, then desc.
 * @param {string} truckId
 * @param {Map} planCounts  plan-wide bucket totals (from planBucketCounts) — the "/ total" source
 * @param {Map} booked      booked bucket totals (from bookedBucketCounts) — fallback denominator
 */
export function consolidatedRows(truckId, planCounts = planBucketCounts(), booked = bookedBucketCounts(),
                                 { byBase = false } = {}) {
  const rows = manifestForTruck(truckId);
  // Resolved once for the whole trailer, and only when it is going to be asked for — the same
  // resolver the workspace manifest uses, so the two surfaces cannot disagree about what rides what.
  const supports = byBase ? stackingSupports(rows) : null;
  const buckets = new Map();
  // Pieces per COARSE bucket on this trailer. The "/ total" marker compares what is HERE against what
  // the plan holds, and that comparison is a property of the shipment line, not of which pallet a
  // carton happens to sit on — so it stays keyed to the coarse bucket even when the rows are split.
  const coarseHere = new Map();
  for (const r of rows) {
    const raw = state.items.get(r.placement.itemId) || r.item, g = r.group;
    const t1 = tier1Of(raw, g), t2 = tier2Of(raw, g);
    const countKey = bucketKey(t1, t2, raw);
    coarseHere.set(countKey, (coarseHere.get(countKey) || 0) + 1);
    const bs = byBase ? baseOf(supports, r) : { id: '', key: '', label: '' };
    const base = bs.label;
    const key = byBase ? bucketKey(t1, t2, raw, bs.key) : countKey;
    let b = buckets.get(key);
    if (!b) {
      b = {
        color: g?.color || '#8896a6', hatch: g?.hatch || 'diag',
        tier1: t1, tier2: t2, desc: raw.description || '',
        l: raw.l, w: raw.w, h: raw.h,
        bears: !!raw.bearsLoad, stackable: !!raw.canBeStacked, keepUpright: !!raw.keepUpright,
        nHere: 0, weight: 0, tipped: false, groupId: raw.groupId || '',
        // '' means the deck. Present on every row so a consumer never has to know which mode built it.
        base, baseId: bs.id, countKey,
        // A pallet SLAB row is not cargo: it carries no group, and the set bracket names it instead.
        // isPalletSlab, NOT `kind === 'pallet'` — palletized CARGO (a crate, a pallet entered as one
        // line) carries the same kind and only the slab carries a palletType. Reading the bare kind
        // called 165 crates of freight "pallets" on a reported load and blanked their identity.
        isPallet: isPalletSlab(raw),
        // The slab's own item id. A pallet's row has no baseId pointing at itself (it stands on the
        // deck), so this is what the cargo rows' baseId is matched against to assemble a set.
        itemIdSelf: isPalletSlab(raw) ? raw.id : '',
        // Where the piece sits on the trailer — pallet sets are ordered nose to tail, the order an
        // operator walks the deck in, not by whatever the label happens to sort as.
        x: r.placement.x, y: r.placement.y,
      };
      buckets.set(key, b);
      // Total, in order: plan-wide count across trailers, else booked/expected, else just N.
      const total = planCounts.get(countKey);
      b.total = total != null ? total : (booked.has(countKey) ? booked.get(countKey) : null);
    }
    b.nHere++; b.weight += raw.weight;
    if (r.placement.tipped) b.tipped = true;
  }
  const out = [...buckets.values()];
  // Every row learns how many of its own shipment line are on this trailer, so a split can be
  // reported honestly next to a per-base count that is smaller than it.
  for (const b of out) b.groupHere = coarseHere.get(b.countKey) || b.nHere;
  if (byBase) return orderPalletSets(out);
  return out.sort((a, b) =>
    (a.tier1 || '').localeCompare(b.tier1 || '') ||
    (a.tier2 || '').localeCompare(b.tier2 || '') ||
    (a.desc || '').localeCompare(b.desc || '') ||
    (a.base || '').localeCompare(b.base || ''));
}

/**
 * Build the report data model for one trailer. Linear/weight values stay CANONICAL (inch/lb); the
 * UI converts to display units. `manifest` is the CONSOLIDATED (grouped) body — no per-piece rows.
 * @returns {object|null} null if the truck doesn't exist.
 */
export function buildReport(truckId, planCounts = planBucketCounts(), booked = bookedBucketCounts()) {
  const truck = truckId ? state.trucks.get(truckId) : null;
  if (!truck) return null;
  const prof = state.groupingProfile || {};
  const rows = manifestForTruck(truckId);
  const gross = grossWeight(rows), u = utilization(truck, rows), cg = centerOfGravity(truck, rows), ax = axleLoads(truck, rows);
  let usedLen = 0;
  for (const r of rows) { const f = footprint(r.item, r.placement.rot); usedLen = Math.max(usedLen, r.placement.x + f.w); }
  // TWO groupings of the same pieces, built from one pass each and always agreeing on totals.
  // `manifest` is the shipment-line view (what was booked); `manifestDetailed` splits each line by
  // what the pieces are RESTING ON, which is the only way the sheet can say what is on a pallet.
  // Both are handed to the view: the funnel sheet spends the detail when it has the room and falls
  // back to the coarse rows when it does not, and the fallback must not need a second query.
  const manifest = consolidatedRows(truckId, planCounts, booked);
  const manifestDetailed = consolidatedRows(truckId, planCounts, booked, { byBase: true });

  return {
    truckId, truck: { label: truck.label, l: truck.l, w: truck.w, h: truck.h, grossLimit: ax.grossLimit },
    tierLabels: { t1: prof.tier1Label || 'Group', t2: prof.tier2Label || 'Sub-group' },
    tier1Enabled: prof.tier1Enabled !== false,
    pieces: rows.length, stacked: rows.filter((r) => r.placement.z > 0).length,
    gross,
    cubeUsedIn3: u.cubeUsed, cubePct: u.cubePct, floorPct: u.floorPct,
    freeCubeIn3: u.cube - u.cubeUsed, freeLenIn: truck.l - usedLen,
    shiftLenIn: cg ? cg.x - truck.l / 2 : 0, shiftLatIn: cg ? cg.lateral : 0,
    axle: ax.supports.map((s) => ({ label: s.label, load: s.load, limit: s.limit, status: s.status })),
    manifest, manifestDetailed, mapCallouts: mapCallouts(truckId), exceptions: loadExceptions(truckId),
  };
}

/**
 * EXCEPTIONS — the short list of things about this load that are worth a second look, for the 3D
 * page. Deliberately NOT a table: page 1 already carries the full manifest, and repeating it there
 * was the mistake this replaces. Each check answers something a picture invites you to ask ("is that
 * box really hanging off?") and each contributes AT MOST ONE LINE, with a count and the worst case.
 *
 * These are observations, not errors. Overhang, tipped freight and loose cartons are all normal and
 * often deliberate; the point is that they're the things a checker would otherwise have to hunt for
 * piece by piece. Hard limits (gross weight, axle loads) are NOT here — they're on page 1 with their
 * own meters, and a number that appears twice in one report is a number that can disagree with
 * itself.
 *
 * Returns [] for a clean load, which the renderer says out loud rather than leaving blank.
 * @returns {{kind:string, text:string, n:number}[]}
 */
/**
 * WHICH PIECES are flagged, and why — the same five tests loadExceptions() counts, reported per
 * piece instead of per category.
 *
 * The report's Exceptions section is optional, and after 0.7.872 it is optional with no lock and no
 * print warning: an operator omitting a summary they have already seen is making an informed choice.
 * That is only true if the flags are unmissable in the WORKSPACE, which is what this function makes
 * possible — render/canvas2d.js marks each flagged piece from it. Before this existed, four of the
 * five categories had no mark on a trailer at all (overhang showed only inside Palletize; support,
 * tipped and roof showed nowhere), so the premise the optional section rests on was false.
 *
 * DOM-free and derived from the same predicates as the summary, so the two surfaces cannot drift.
 * @returns {Map<string, Set<string>>} itemId -> kinds ('overhang'|'loose'|'support'|'tipped'|'roof')
 */
export function exceptionFlags(truckId) {
  const truck = state.trucks.get(truckId);
  const flags = new Map();
  if (!truck) return flags;
  const rows = manifestForTruck(truckId);
  if (!rows.length) return flags;
  const add = (id, kind) => { if (!flags.has(id)) flags.set(id, new Set()); flags.get(id).add(kind); };
  const rectOf = (r) => pieceRect(r.item, r.placement);

  for (const r of rows) {
    // overhang — measured against the SLAB's own rect, never the unit envelope (which already
    // includes the overhang and would always report zero).
    const baseId = r.placement.unitId;
    if (baseId && baseId !== r.item.id) {
      const slab = rows.find((q) => q.item.id === baseId);
      if (slab) {
        const d = rectOf(slab), b = rectOf(r);
        const over = Math.max(d.x - b.x, (b.x + b.w) - (d.x + d.w), d.y - b.y, (b.y + b.d) - (d.y + d.d));
        if (over > 0.5) add(r.item.id, 'overhang');
      }
    }
    if (truck.kind !== 'pallet' && r.item.kind === 'carton' && !r.placement.unitId) add(r.item.id, 'loose');
    if (r.placement.z > 0.5 && !passesStability(
        supportAt(r.item, r.placement.rot, r.placement.x, r.placement.y, r.placement.z, rows),
        r.item.h, state.stacking)) add(r.item.id, 'support');
    if (r.placement.tipped) add(r.item.id, 'tipped');
    if (whyOverRoof(truck, r.placement.z, r.item.h)) add(r.item.id, 'roof');
  }
  return flags;
}

export function loadExceptions(truckId) {
  const truck = state.trucks.get(truckId);
  if (!truck) return [];
  const rows = manifestForTruck(truckId);
  if (!rows.length) return [];
  const out = [];
  const flags = exceptionFlags(truckId);
  const idsOf = (kind) => [...flags].filter(([, ks]) => ks.has(kind)).map(([id]) => id);
  const rectOf = (r) => pieceRect(r.item, r.placement);

  // 1. Freight hanging past the deck of the pallet it's on. Measured against the SLAB's own rect,
  //    not the unit envelope — the envelope already includes the overhang, so comparing to it would
  //    always report zero. See core/envelope.js on nominal-vs-true extents.
  {
    let n = 0, worst = 0;
    for (const r of rows) {
      const baseId = r.placement.unitId;
      if (!baseId || baseId === r.item.id) continue;
      const slab = rows.find((q) => q.item.id === baseId); if (!slab) continue;
      const d = rectOf(slab), b = rectOf(r);
      const over = Math.max(d.x - b.x, (b.x + b.w) - (d.x + d.w), d.y - b.y, (b.y + b.d) - (d.y + d.d));
      if (over > 0.5) { worst = Math.max(worst, over); }
    }
    n = idsOf('overhang').length;
    if (n) out.push({ kind: 'overhang', n, text: `${n} piece${n === 1 ? '' : 's'} overhang the pallet deck — up to ${Math.ceil(worst * 10) / 10}`, unit: 'len' });
  }

  // 2. Cartons riding the trailer floor with no pallet under them. Allowed (the plan-level policy
  //    decides), but it's the thing a loader most wants flagged before the doors shut.
  if (truck.kind !== 'pallet') {
    const n = idsOf('loose').length;
    if (n) out.push({ kind: 'loose', n, text: `${n} carton${n === 1 ? '' : 's'} loaded loose, not on a pallet` });
  }

  // 3. Stacked pieces that don't meet the plan's own support/tip rule (state.stacking) — the same
  //    test the canvas uses to colour a drop amber, applied to what actually got placed.
  {
    const n = idsOf('support').length;
    if (n) out.push({ kind: 'support', n, text: `${n} stacked piece${n === 1 ? '' : 's'} below the ${Math.round((state.stacking?.minSupport ?? 0.9) * 100)}% support rule` });
  }

  // 4. Anything not sitting on the face it was entered on.
  {
    const n = idsOf('tipped').length;
    if (n) out.push({ kind: 'tipped', n, text: `${n} piece${n === 1 ? '' : 's'} loaded tipped, not upright` });
  }

  // 5. Freight taller than the box it's in. A hard geometric fact, unlike the rest of this list.
  {
    let n = 0, worst = 0;
    for (const r of rows) {
      const top = r.placement.z + r.item.h;
      if (whyOverRoof(truck, r.placement.z, r.item.h)) { worst = Math.max(worst, top - truck.h); }
    }
    n = idsOf('roof').length;
    if (n) out.push({ kind: 'roof', n, text: `${n} piece${n === 1 ? '' : 's'} stand above the interior height — by up to ${Math.ceil(worst * 10) / 10}`, unit: 'len' });
  }
  return out;
}

/** Sparse stack callouts for the top-down map: one per COLUMN with >1 piece (a top-down map alone
 *  can't express which piece sits on which). Each carries the stack's length/width centre for the
 *  leader anchor and the layers bottom→top (swatch + ref). A lone floor piece needs no callout — its
 *  own hatch + ref inside the footprint already says it all. */
/**
 * Collapse a stack into CONTIGUOUS RUNS: [Brillan, Drexo x20, Brillan] rather than 23 rows.
 *
 * CONTIGUOUS, and that is the whole rule. A stack card is a top-to-floor SEQUENCE — it is the
 * loading instruction — so merging every instance of a description would turn
 * Brillan / 20x Drexo / Brillan into "2x Brillan, 20x Drexo" and destroy the order it exists to convey. Two
 * runs of the same thing separated by something else stay two runs.
 *
 * The returned rows carry `n`; nothing sums them for you, so any consumer that reports a piece count
 * must sum `n` and not take `rows.length` (see test/inv-row-count.mjs).
 */
function runsOf(layers) {
  const out = [];
  for (const ly of layers) {
    const prev = out[out.length - 1];
    if (prev && prev.ref === ly.ref && prev.color === ly.color && prev.hatch === ly.hatch) {
      prev.n++;
      // A run spans the steps of everything merged into it, so the card can read "8-11" rather than
      // naming only the first piece's step. Merging is still keyed on IDENTITY alone — folding the
      // step into the key would split every run into single rows.
      if (ly.step != null) prev.stepTo = ly.step;
      continue;
    }
    out.push({ ...ly, n: 1, stepTo: ly.step });
  }
  return out;
}

function mapCallouts(truckId) {
  const rows = manifestForTruck(truckId);
  // ONE column partition, shared with the poster (core/crew-report.buildColumns). This function used
  // to carry its own copy of that logic — and the copy had the same defect, so a piece bridging two
  // pallets went missing from the callouts AND was drawn as a floor footprint. Two implementations of
  // "which pieces form a stack" is one too many; the callout and the picture must agree by
  // construction, not by both being maintained.
  const columns = buildColumns(rows);
  // Load-order STEPS for the rows, from the same resolveLoadOrder + collapseSteps the poster, the
  // crew cards and the elevations use — so a step named in a callout is the step drawn everywhere
  // else. The callout needs them because the top-down map now draws (and labels) the TOP of a
  // column: where a stack is the same size all the way up, the base's rectangle is covered, and
  // "which step starts this spot" would otherwise be unreadable. See render/floor.js.
  const idToStep = new Map();
  collapseSteps(resolvedLoadOrder(truckId).order, rows)
    .forEach((st, i) => st.ids.forEach((id) => idToStep.set(id, i + 1)));
  const out = [];
  for (const c of columns) {
    if (c.pieces.length < 2) continue; // only stacks are ambiguous on a top-down map
    out.push({
      cx: c.foot.x + c.foot.w / 2, cy: c.foot.y + c.foot.d / 2,
      count: c.pieces.length,
      layers: runsOf(c.pieces.map((r) => { // bottom→top
        const raw = state.items.get(r.placement.itemId) || r.item, g = r.group;
        return { ref: primaryLabel('report', raw, g) || '—', color: g?.color || '#8896a6', hatch: g?.hatch || 'diag',
                 step: idToStep.get(r.item.id) ?? null };
      })),
    });
  }
  return out;
}

/**
 * Build the MASTER manifest over a set of trailers. ONE pivot over the selected placements feeds
 * both sections, so §1 (roll-up) and §2 (per-trailer) can never disagree:
 *   section1 — one row per consolidation across the whole selection: per-trailer piece counts, the
 *              cross-trailer sum, split/whole status, and (when booked) the of-N-booked accounting.
 *   section2 — the SAME single-trailer report (buildReport) per selected trailer, in order.
 * @param {string[]} truckIds  selected trailer ids
 * @returns {object|null}
 */
export function buildMasterManifest(truckIds) {
  const prof = state.groupingProfile || {};
  const t1on = prof.tier1Enabled !== false;
  const trucks = (truckIds || []).map((id) => state.trucks.get(id)).filter((t) => t && t.kind !== 'pallet');
  if (!trucks.length) return null;

  // THE pivot — read each selected trailer's manifest exactly once; both sections derive from this.
  const perTruck = trucks.map((t) => ({ truck: t, rows: manifestForTruck(t.id) }));

  // §1 roll-up: bucket by consolidation (tier1), or by consignment (tier2) when tier1 is disabled.
  const groups = new Map(); // rollup key -> { ref, color, hatch, byTruck:Map, pieces, groupIds:Set }
  for (const { truck, rows } of perTruck) {
    for (const r of rows) {
      const raw = state.items.get(r.placement.itemId) || r.item, g = r.group;
      const t1 = tier1Of(raw, g), t2 = tier2Of(raw, g);
      const key = t1on ? (t1 || '—') : (t2 || '—');
      let e = groups.get(key);
      if (!e) { e = { ref: key, color: g?.color || '#8896a6', hatch: g?.hatch || 'diag', byTruck: new Map(), pieces: 0, groupIds: new Set() }; groups.set(key, e); }
      e.byTruck.set(truck.id, (e.byTruck.get(truck.id) || 0) + 1);
      e.pieces++;
      if (raw.groupId) e.groupIds.add(raw.groupId);
    }
  }
  // Booked per rollup = Σ expected.pieces over the distinct groups it contains that declare one.
  let anyBooked = false;
  const section1 = [...groups.values()].map((e) => {
    let booked = null;
    for (const gid of e.groupIds) { const exp = state.groups.get(gid)?.expected?.pieces; if (exp != null) booked = (booked || 0) + exp; }
    if (booked != null) anyBooked = true;
    const spread = trucks.filter((t) => e.byTruck.get(t.id)).length;
    return {
      ref: e.ref, color: e.color, hatch: e.hatch,
      counts: trucks.map((t) => e.byTruck.get(t.id) || 0), // aligned to `trucks` order
      pieces: e.pieces, spread, split: spread > 1,
      booked, unaccounted: booked != null ? Math.max(0, booked - e.pieces) : null,
    };
  }).sort((a, b) => a.ref.localeCompare(b.ref));

  // §2: the SAME single-trailer report per trailer (shared plan totals so "N / total" is consistent).
  const planCounts = planBucketCounts(), booked = bookedBucketCounts();
  const section2 = trucks.map((t) => buildReport(t.id, planCounts, booked));

  return {
    tierLabels: { t1: prof.tier1Label || 'Group', t2: prof.tier2Label || 'Sub-group' },
    tier1Enabled: t1on,
    trucks: trucks.map((t) => ({ id: t.id, label: t.label })),
    anyBooked,
    section1, section2,
  };
}
