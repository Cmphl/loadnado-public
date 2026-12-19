// ui/session.js — UI-only session state shared by the entry form and verify card.
// Mirrors state.js: one small mutable object + subscribe/emit. This is DISPLAY
// state (which unit to show, which group the card is watching) — NOT domain data.
// Canonical cargo data lives in state.js and is never touched here.

// Global unit defaults persist across launches/new documents in this browser, separate from a
// saved plan's own prefs (which still win once that plan is opened — see document.js applyPrefs).
const UNITS_STORE = 'loadnado.units.default';
function loadDefaultUnits() {
  try {
    const raw = JSON.parse(localStorage.getItem(UNITS_STORE) || 'null');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function saveDefaultUnits(u) {
  try { localStorage.setItem(UNITS_STORE, JSON.stringify(u)); } catch {}
}
const defaultUnits = loadDefaultUnits();

export const session = {
  lengthUnit: defaultUnits.lengthUnit || 'in', // 'in'|'cm'|'mm'|'m'|'ft'|'yd' — governs entry-field interpretation + readouts
  weightUnit: defaultUnits.weightUnit || 'lb', // 'lb' | 'kg'
  volumeUnit: defaultUnits.volumeUnit || 'cuft', // 'cuft' | 'cbm' — cube/volume readouts; independent of lengthUnit
  activeGroupId: null, // group the verify card is currently watching
  gridStep: 1,      // snap-to-grid increment in canonical inches (see geometry.snap)
  snapStack: true,  // when dropping over a piece, snap onto it (centered) instead of the floor
  snapSensitivity: 3, // pull distance (canonical inches) for wall/stack abutment while dragging
  snapEdge: false,  // snap a dragged piece flush to the trailer's interior walls (nose/tail/side)
  // Alignment guides (collinearity) — separate machinery from abutment above. Display and snap
  // are independently toggleable; their pull is defaulted LOWER than snapSensitivity because the
  // candidate set (edges/centres/centerline/walls) is far denser than the handful of walls.
  alignShow: false,  // draw projected guide lines while dragging (see alignment without magnetism)
  alignSnap: true,   // pull a dragged piece onto a guide line — ON by default so a box lines up flush
                     // with its neighbours (cartons rarely sit on whole-inch grid positions, so plain
                     // grid snap alone can't match an auto-packed column). Toggle off in the toolbar.
  alignReveal: 8,    // inches: perpendicular line-distance at which a guide fades in
  alignPull: 1.5,    // inches: perpendicular line-distance at which a guide actually snaps
  // A box-selection moves rigidly — every piece keeps its offset from the base, height included.
  // That is right when the arrangement is what matters, and wrong the moment a piece's support was
  // NOT part of the selection: it lands at the height it was carried at, over nothing.
  //   ON (the default): each piece re-seats on whatever is actually beneath it at the destination,
  //   resolved bottom-up so a piece still lands on its own travelling companions. A stack that
  //   carries its own supports is unaffected — it resolves to the identical heights — so this
  //   changes nothing in the ordinary case and only bites where the alternative was a floating
  //   piece or a refusal.
  //   OFF: strictly rigid. Every height is preserved, and a move that would strand a piece in the
  //   air is refused rather than re-seated.
  groupRestack: true,
  // A refused group drop looks for the nearest spot the whole selection DOES fit, within a short
  // nudge, instead of being all-or-nothing. Runs on drop only and never per frame: measured on a
  // 109-piece van, a 20-piece selection searching a 1in grid over 24in costs 350ms, and a frame is
  // 16. Off = the drop is exact-or-refused; the selection still stays on the deck either way.
  groupSettle: true,
  edgeSlide: true,  // keep a piece inside the trailer (flush to the wall) when the cursor drifts past it
  absScale: false,  // scale every trailer by the LARGEST truck so sizes are comparable across trucks
  spotGroup: null,  // 1C spotlight: group id to highlight everywhere (dims the rest); null = all
  highlightIds: null, // transient Set<itemId> highlighted from the groups list on hover, or null
  // Trailer view: when true (the default), a loaded pallet + its cargo always leaves the deck as
  // ONE unit — Backspace/Delete on a selection touching any part of it (the slab, one carton, or
  // several) ejects the whole pallet back to staging with its cargo intact. When false (legacy),
  // a box-select/click-select can pick off an individual carton and delete it separately from its
  // pallet, right there in Trailer view. Detaching/rebuilding a pallet's own contents is still
  // always possible in the Palletize workspace regardless of this setting.
  lockUnitCargo: true,
  workspace: 'trailer', // 'trailer' | 'palletize' — which top-level workspace is showing
  hiddenTrucks: new Set(), // truck/pallet ids whose 2D+3D views are collapsed out of the workspace
  cursorMode: 'select', // 'select' (one at a time) | 'box' (drag a marquee to select many)
};

const _subs = new Set();
export function onSession(fn) { _subs.add(fn); return () => _subs.delete(fn); }
function emit(evt) { for (const fn of _subs) fn(evt); }

export function setUnits({ lengthUnit, weightUnit, volumeUnit }) {
  if (lengthUnit) session.lengthUnit = lengthUnit;
  if (weightUnit) session.weightUnit = weightUnit;
  if (volumeUnit) session.volumeUnit = volumeUnit;
  saveDefaultUnits({ lengthUnit: session.lengthUnit, weightUnit: session.weightUnit, volumeUnit: session.volumeUnit });
  emit({ type: 'units:change', session });
}

export function setActiveGroup(groupId) {
  session.activeGroupId = groupId;
  emit({ type: 'group:active', groupId });
}

export function setGridStep(step) {
  session.gridStep = step > 0 ? step : 1;
  emit({ type: 'grid:change', session });
}

export function setSnapStack(on) {
  session.snapStack = !!on;
  emit({ type: 'grid:change', session });
}

/** Pull distance (canonical inches) for wall/stack abutment. 0 disables the pull. */
export function setSnapSensitivity(inches) {
  const n = Number(inches);
  session.snapSensitivity = Number.isFinite(n) && n >= 0 ? n : 0;
  emit({ type: 'grid:change', session });
}

/** Alignment guides — draw projected guide lines while dragging (independent of snapping). */
export function setAlignShow(on) {
  session.alignShow = !!on;
  emit({ type: 'grid:change', session });
}

/** Alignment guides — pull the dragged piece onto a guide line. */
export function setAlignSnap(on) {
  session.alignSnap = !!on;
  emit({ type: 'grid:change', session });
}

/** Reveal radius (inches): perpendicular line-distance at which a guide fades in. */
export function setAlignReveal(inches) {
  const n = Number(inches);
  session.alignReveal = Number.isFinite(n) && n >= 0 ? n : 0;
  emit({ type: 'grid:change', session });
}

/** Pull radius (inches): perpendicular line-distance at which a guide snaps. Keep < reveal. */
export function setAlignPull(inches) {
  const n = Number(inches);
  session.alignPull = Number.isFinite(n) && n >= 0 ? n : 0;
  emit({ type: 'grid:change', session });
}

export function setSnapEdge(on) {
  session.snapEdge = !!on;
  emit({ type: 'grid:change', session });
}

export function setGroupRestack(on) {
  session.groupRestack = !!on;
  emit({ type: 'grid:change', session });
}

export function setGroupSettle(on) {
  session.groupSettle = !!on;
  emit({ type: 'grid:change', session });
}

export function setEdgeSlide(on) {
  session.edgeSlide = !!on;
  emit({ type: 'grid:change', session });
}

/** Toggle absolute (largest-truck) scaling for the 2D + iso panes. */
export function setAbsScale(on) {
  session.absScale = !!on;
  emit({ type: 'scale:change', session });
}

/** Transient highlight from the groups list on hover: a Set of itemIds to pop in the 2D + iso
 *  panes (or null to clear). Distinct from the click-to-spotlight above — this is hover-only. */
export function setHighlight(ids) {
  session.highlightIds = ids && ids.size ? ids : null;
  emit({ type: 'highlight:change', session });
}

/** 1C spotlight: pass a groupId to highlight it (dims all others), or the same id / null
 *  to clear. Drives dimming across the table, legend, and both canvas panes. */
export function setSpotGroup(groupId) {
  session.spotGroup = session.spotGroup === groupId ? null : groupId;
  emit({ type: 'spotlight:change', session });
}

/** Hide/show a single trailer or pallet's 2D+3D views (declutters when many are open). The tab
 *  stays so it can be un-hidden. Panes read session.hiddenTrucks and rebuild on 'hidden:change'. */
export function toggleTruckHidden(id) {
  if (session.hiddenTrucks.has(id)) session.hiddenTrucks.delete(id); else session.hiddenTrucks.add(id);
  emit({ type: 'hidden:change', session });
}
/** Reveal every hidden trailer/pallet at once. */
export function showAllTrucks() {
  if (!session.hiddenTrucks.size) return;
  session.hiddenTrucks.clear();
  emit({ type: 'hidden:change', session });
}
/** Hide every trailer/pallet in `allIds` except `keepId` — declutter to just the one you're loading. */
export function hideOthers(keepId, allIds) {
  session.hiddenTrucks = new Set(allIds.filter((id) => id !== keepId));
  emit({ type: 'hidden:change', session });
}
export function isTruckHidden(id) { return session.hiddenTrucks.has(id); }

/** Switch the 2D/pallet cursor mode: 'select' (pick one piece at a time — the default) or 'box'
 *  (drag a marquee over empty deck to select every piece it touches, then move them together). */
export function setCursorMode(mode) {
  const next = mode === 'box' ? 'box' : 'select';
  if (session.cursorMode === next) return;
  session.cursorMode = next;
  emit({ type: 'cursor:change', session });
}

/** Toggle whether a loaded pallet's cargo is locked to it in Trailer view (see session.lockUnitCargo). */
export function setLockUnitCargo(on) {
  session.lockUnitCargo = !!on;
  emit({ type: 'grid:change', session });
}

/** Switch the top-level workspace: 'trailer' (trucks + loose cartons) or 'palletize' (build
 *  pallets from cartons). Surfaces filter their containers by this mode. */
export function setWorkspace(ws) {
  const next = ws === 'palletize' ? 'palletize' : 'trailer';
  if (session.workspace === next) return;
  session.workspace = next;
  emit({ type: 'workspace:change', session });
}
