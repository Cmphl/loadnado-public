// core/persist.js — turn the live state into a plain JSON-safe plan and back.
// Pure logic (no DOM, no localStorage): the browser layer (ui/plan-io.js) handles
// where bytes go. Everything stored is already canonical (inch/lb), so a plan is
// portable across machines and unit toggles.

// v1 → v2: air-specific provenance (masterRef/houseRef, group.master) became the
// mode-neutral two-tier schema (consolidationRef/consignmentRef, group.consolidationRef)
// and plans now carry a groupingProfile. Bump requires the migrate() shim below.
// v3 → v4: the pallet-unit identity model — see migratePlan. A DETECT-ONLY bump (no transform).
export const PLAN_VERSION = 4;

const DEFAULT_PROFILE = { tier1Label: 'Group', tier2Label: 'Sub-group', tier1Enabled: true };

/**
 * @param {import('./state.js').state} state
 * @param {{lengthUnit,weightUnit,gridStep}|null} prefs  display prefs to carry along
 */
export function serializePlan(state, prefs = null) {
  return {
    app: 'loadnado',
    version: PLAN_VERSION,
    items: [...state.items.values()],
    groups: [...state.groups.values()],
    trucks: [...state.trucks.values()],
    placements: [...state.placements.values()],
    activeTruckId: state.activeTruckId,
    groupingProfile: state.groupingProfile || { ...DEFAULT_PROFILE },
    looseLoadPolicy: state.looseLoadPolicy || 'warn',
    stacking: state.stacking || { minSupport: 0.9, tipG: 0.5 },
    // Load order is additive/optional — only emit when the user actually edited it (keeps plain
    // plans byte-identical and needs no plan-version bump; absent on load = fully derived).
    ...(state.loadOrder && state.loadOrder.overrides && state.loadOrder.overrides.length
      ? { loadOrder: state.loadOrder } : {}),
    prefs,
  };
}

/**
 * Build the small self-describing summary written FIRST in a save file (see file-control brief §5).
 * Additive: validatePlan() ignores unknown keys, so no PLAN_VERSION bump is needed and older builds
 * still load files that carry it. Kept OUT of serializePlan on purpose — history/diagnostics call
 * serializePlan and must not pay for (or vary by) this. The chooser reads these counts instead of
 * re-deriving them by walking the arrays.
 * @param {import('./state.js').state} state
 * @param {{name?:string, cubePct?:number|null, lastEdited?:string, appVersion?:string}} meta
 */
export function buildHeader(state, meta = {}) {
  return {
    name: meta.name || 'Untitled',
    lastEdited: meta.lastEdited || new Date().toISOString(),
    groups: state.groups?.size ?? 0,
    pieces: state.items?.size ?? 0,
    trailers: state.trucks?.size ?? 0,
    ...(meta.cubePct != null ? { cubePct: meta.cubePct } : {}),
    appVersion: meta.appVersion || '',
  };
}

/** Pull the summary header out of a parsed/partial plan object, tolerating its absence (older
 *  files predate the header — the caller falls back to counting arrays or shows "—"). */
export function readHeader(obj) {
  return obj && typeof obj === 'object' && obj.header && typeof obj.header === 'object' ? obj.header : null;
}

/** Upgrade an older plan in place to the current schema. Unstamped plans predate versioning
 *  and are treated as v1 (legacy air data). Idempotent for already-current plans. */
export function migratePlan(obj) {
  const v = obj.version ?? 1; // no stamp → oldest schema
  if (v < 2) {
    for (const it of obj.items || []) {
      const p = it.provenance;
      if (p && typeof p === 'object') {
        if (p.masterRef != null && p.consolidationRef == null) p.consolidationRef = p.masterRef;
        if (p.houseRef != null && p.consignmentRef == null) p.consignmentRef = p.houseRef;
        delete p.masterRef; delete p.houseRef;
      }
    }
    for (const g of obj.groups || []) {
      if (g.master != null && g.consolidationRef == null) g.consolidationRef = g.master;
      delete g.master;
    }
    if (!obj.groupingProfile) obj.groupingProfile = { ...DEFAULT_PROFILE };
    obj.version = 2;
  }
  if (v < 3) {
    // Repair the old manual-entry mapping: the entry form used to store the Group name in
    // consignmentRef (tier 2) and the Sub-group in consigneeRef (a field nothing displays), so
    // entered sub-groups vanished and tier 1 was empty. Shift them into the correct tiers.
    // Precise + safe: only manual items with the buggy signature (consigneeRef present, no
    // consolidationRef) — edit-dialog / AI / importer items always set consolidationRef, so they
    // never match and are left untouched.
    for (const it of obj.items || []) {
      const p = it.provenance;
      if (p && typeof p === 'object' && p.source === 'manual' && p.consolidationRef == null && p.consigneeRef != null) {
        p.consolidationRef = p.consignmentRef; // Group (tier 1)
        p.consignmentRef = p.consigneeRef;     // Sub-group (tier 2)
        delete p.consigneeRef;
      }
    }
    obj.version = 3;
  }
  if (v < 4) {
    // v3 → v4: the pallet-unit identity model. Loading a pallet into a trailer no longer mints a
    // "Wood Pallet N" group or overwrites a carton's groupId — a loaded pallet's DISPLAY identity is
    // now DERIVED from its unit binding (placement.unitId → slab), while each carton keeps its own
    // intrinsic shipment group. This is a DETECT-ONLY bump: we deliberately do NOT transform old
    // data (see detectPalletCorruption). A human re-files any stale minted-group references by hand;
    // the stamp exists so the app can recognise a pre-v4 file, back it up, and gate the one-way
    // upgrade (a v4 file won't reopen in a v3 build — hence the backup + explicit consent).
    obj.version = 4;
  }
  return obj;
}

/** The plan's on-file schema version. Unstamped (pre-versioning) plans are the oldest schema (v1). */
export const planVersionOf = (obj) => (obj && typeof obj.version === 'number' ? obj.version : 1);

/** True if this plan predates the current schema — opening it is a one-way upgrade (back it up +
 *  get consent before the first new-format write). Reads the RAW object, so call BEFORE migratePlan
 *  (which stamps obj.version up to current in place). */
export const isOlderPlan = (obj) => planVersionOf(obj) < PLAN_VERSION;

/**
 * DETECT-ONLY (v4): find items whose groupId still points at an old minted pallet group (pallet:true).
 * Those are the pre-v4 "Wood Pallet N" identities that geometry used to stamp onto cartons at load —
 * an identity this build no longer creates. We REPORT them so a human can re-file them by hand; we
 * NEVER transform them (that repair is out of scope by decision — see migratePlan v3→v4). Pure; reads
 * a parsed plan object (migrated or not — migration doesn't touch these fields).
 * @returns {{corrupted:{id,description,kind,groupLabel}[], palletGroups:{id,label}[]}}
 */
export function detectPalletCorruption(obj) {
  const groups = new Map((obj?.groups || []).map((g) => [g.id, g]));
  const palletGroupIds = new Set([...groups.values()].filter((g) => g && g.pallet).map((g) => g.id));
  if (!palletGroupIds.size) return { corrupted: [], palletGroups: [] };
  const corrupted = [];
  for (const it of obj.items || []) {
    if (!it || !palletGroupIds.has(it.groupId)) continue;
    // Skip TRANSIENT pallet slabs (kind:'pallet' WITH a palletType): those are deck artifacts whose
    // identity is derived and which get consumed on unload — not freight a human needs to re-file.
    if (it.kind === 'pallet' && it.palletType != null) continue;
    corrupted.push({ id: it.id, description: it.description || '(no description)', kind: it.kind, groupLabel: groups.get(it.groupId)?.label || '' });
  }
  return { corrupted, palletGroups: [...palletGroupIds].map((id) => ({ id, label: groups.get(id)?.label || '' })) };
}

const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const entityId = (value) => typeof value === 'string' && /^[a-z0-9_][a-z0-9_.:-]{0,127}$/i.test(value);
const length = (value) => Number.isFinite(value) && value > 0 && value <= 10_000;
const position = (value) => Number.isFinite(value) && Math.abs(value) <= 10_000;
const optionalLabel = (value) => value == null || typeof value === 'string';
const color = (value) => typeof value === 'string' && /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(value);
const hatch = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/i.test(value);

function validateEntities(rows, max, shape) {
  if (!Array.isArray(rows) || rows.length > max) return false;
  const seen = new Set();
  for (const row of rows) {
    if (!record(row) || !entityId(row.id) || seen.has(row.id) || !shape(row)) return false;
    seen.add(row.id);
  }
  return true;
}

/** Validate imported data before any view, placement loop, or history checkpoint uses it. */
export function validatePlan(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('not a Loadnado plan');
  if (obj.app && obj.app !== 'loadnado') throw new Error('not a Loadnado plan');
  if (obj.version != null && (!Number.isInteger(obj.version) || obj.version < 1)) throw new Error('Invalid plan version.');
  if (obj.version > PLAN_VERSION) {
    throw new Error(`unsupported plan version: ${obj.version}`);
  }
  const itemsOk = validateEntities(obj.items, 20_000, (it) => (
    [it.l, it.w, it.h].every(length) && Number.isFinite(it.weight) && it.weight >= 0 &&
    optionalLabel(it.description) && (it.groupId == null || entityId(it.groupId)) &&
    (it.provenance == null || (record(it.provenance) &&
      ['consolidationRef', 'consignmentRef', 'masterRef', 'houseRef', 'consigneeRef'].every((key) => optionalLabel(it.provenance[key]))))
  ));
  const trucksOk = validateEntities(obj.trucks, 512, (t) => (
    [t.l, t.w, t.h].every(length) && optionalLabel(t.label) &&
    (t.kingpin == null || position(t.kingpin)) &&
    (t.margins == null || (record(t.margins) && Object.values(t.margins).every(position))) &&
    (t.limits == null || (record(t.limits) && Object.values(t.limits).every((limit) => limit == null || Number.isFinite(limit)))) &&
    [t.axles, t.supports].every((rows) => rows == null || (Array.isArray(rows) && rows.length <= 16 &&
      rows.every((a) => record(a) && position(a.x) && optionalLabel(a.label) && (a.span == null || position(a.span)))))
  ));
  const groupsOk = validateEntities(obj.groups ?? [], 20_000, (g) => (
    [g.label, g.short, g.ref, g.consolidationRef, g.master].every(optionalLabel)
  ));
  const placementsOk = Array.isArray(obj.placements) && obj.placements.length <= 20_000 &&
    obj.placements.every((p) => record(p) && entityId(p.itemId) && entityId(p.truckId) &&
      [p.x, p.y, p.z ?? 0].every(position) && (p.unitId == null || entityId(p.unitId)) &&
      (p.rot == null || p.rot === 0 || p.rot === 90) &&
      (p.tipped == null || [true, false, 'side', 'end'].includes(p.tipped)));
  if (!itemsOk || !trucksOk || !groupsOk || !placementsOk) throw new Error('Malformed or oversized Loadnado plan.');

  for (const group of obj.groups ?? []) {
    if (!color(group.color)) group.color = '#8896a6';
    if (!hatch(group.hatch)) group.hatch = 'diag';
  }
  for (const item of obj.items) {
    if (!color(item.subsetColor)) delete item.subsetColor;
    if (!hatch(item.subsetHatch)) delete item.subsetHatch;
  }
  return migratePlan(obj);
}
