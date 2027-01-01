// render/canvas2d.js — top-down EDITABLE view. The ONLY pane that mutates placements,
// and it does so exclusively through state.place / state.unplace. Every spatial rule
// (snap, footprint, bounds + collision) is delegated to core/geometry — this file just
// maps screen<->grid, draws (floor grid, nose/tail, axles, cargo), and routes events.
// No domain logic here. Renders whichever truck getTruckId() returns (multi-truck tabs).
//
// Floor placement is z=0 (stacking is step 7). Snap increment comes from getGridStep().

import { snap, footprint, fits, canStack, footprintsOverlap, zRangesOverlap, orient } from '../core/geometry.js';
import { interiorBounds, generateGuideLines, guideDistance, moverEdges, moverBounds, snapMover, effectivePull, snapReach } from '../core/snap.js';
import { nudge, stackAbove, fullStack } from '../core/nudge.js';
import { createPlacement, createItem } from '../core/model.js';
import { state, subscribe, place, unplace, manifestForTruck, addItem, bindUnit, splitFromUnit, dissolveUnit, stagingItems, setShipped, containerEnvelope, rotateUnit } from '../core/state.js';
import { centerOfGravity } from '../core/weights.js';
import { packOntoPallet } from '../core/pack/extreme-points.js';
import * as hk from '../ui/hotkeys.js';
import { showHold, updateHold, hideHold } from '../ui/hold-hud.js';
import { suggestSlots, slotAt } from '../core/suggest.js';
import { rotateRowsCW, rotateOffsetCW } from '../core/envelope.js';
import { resolveGroup } from '../core/group-place.js';
import { nearestFit } from '../core/settle.js';
import { restingZ } from '../core/stacking.js';
import { checkPiece, describeFailures, describeStackHeight, stackSpan, looseIsBlocked, deckSupportFrac } from '../core/placement-check.js';
import { showTip, hideTip } from '../ui/drop-tip.js';
import { exceptionFlags } from '../core/report.js';
import { isPallet, palletLook } from '../core/pallets.js';
import { shortOf, paintSwatch } from '../ui/hatch.js';
import { canvasHatch } from './hatch-spec.js';
import { labelParts } from '../core/labels.js';
import { openContextMenu, closeContextMenu } from '../ui/context-menu.js';
import { isPlacing } from '../ui/place-mode.js';
import { confirmDialog } from '../ui/confirm.js';
import { session } from '../ui/session.js';
import { lengthValue, fromCanonWeight } from '../core/units.js';

const PAD = 12;                 // px border around the floor
// How far a refused group drop may be nudged to find room, in canonical inches. Deliberately short:
// an uncapped search finds a gap at the far end of a 53-footer and puts the selection there, which is
// worse than a refusal because the operator has to notice it moved and then go looking for it.
const GROUP_SETTLE_IN = 12;
const FOOT_IN = 12;             // heavier reference line every 12 in (1 ft)
const NEUTRAL = '#8896a6';
const PALLET_TONE = '#c8a063'; // wood tone for a materialized pallet slab (no group colour)
const WALL_LEEWAY = 30;         // in: with snap-to-wall on, how far past a wall the cursor may
                                //     stray before the piece stops clamping inside and ejects
const FORKLIFT_CLEARANCE = 6;   // in: flag a load whose top is within this of the roof (a
                                //     forklift needs spare height above the cargo to load it)

/** @param {HTMLCanvasElement} canvas
 *  @param {{getTruckId:()=>string|null, getGridStep?:()=>number}} opts */
export function mountCanvas2D(canvas, { getTruckId, getGridStep = () => 1, getSnapStack = () => false, getSnapSensitivity = () => 0, getSnapEdge = () => false, getEdgeSlide = () => true, getGroupRestack = () => true, getGroupSettle = () => true, getAlignShow = () => false, getAlignSnap = () => false, getAlignReveal = () => 8, getAlignPull = () => 1.5, getAbsScale = () => false, getSpotGroup = () => null, getHighlight = () => null, getCursorMode = () => 'select', getLockUnitCargo = () => true, getLabels = () => true, onEdit, onActivate, onMovePickup, onUnitEject, onGroupMove, onPlace, onPalletPlace }) {
  const ctx = canvas.getContext('2d');
  canvas.tabIndex = -1; // programmatically focusable so the R hotkey isn't stolen by a stale input focus
  canvas.style.outline = 'none';
  /** active drag, or null. grid coords are in canonical units. */
  let drag = null; // { itemId, rot, gx, gy, valid, overFloor, fromPlacement }
  // Rapid-placement ghost (point-click mode), or null. Set by place-mode via placingAim(); the
  // cursor "carries" a piece (hover ghost, no button held) and left-click commits. `over` = the
  // cursor is inside THIS canvas; `zAdjusted` = W/S are driving height (draws the red floor tint).
  // Which placed pieces are flagged, and why — recomputed once per draw from core/report's
  // shared scan, never per piece. Null while a truck has no cargo.
  let excFlags = null;
  let placing = null; // { forItemId, itemId, item, rot, tipped, gx, gy, z, mode, valid, levels, zAdjusted, over, reject }
  let suggestions = null;  // candidate landing slots for the active single-piece drag (core/suggest)
  let selected = null;    // itemId of a clicked placed piece (for hotkey rotate)
  let notFit = null, notFitT = null; // itemId flagged "won't fit rotated" + its clear timer
  let hoverHi = null;     // itemId highlighted from hovering a stack-popup row
  let stackHi = null;     // Set of itemIds highlighted (whole stack, when Shift held in the popup)
  let popup = null;       // the stack-inspector popup DOM element, or null
  let boxSel = null;      // box-select mode: Set<itemId> of the committed multi-selection on THIS truck
  let marquee = null;     // box-select mode: in-progress rubber-band { x0,y0,x1,y1 } (grid) + preview Set
  const anims = new Map(); // itemId -> { t0, dur } "landed in truck" pulse
  let rafId = 0;
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : 0);
  function pulse(itemId) { anims.set(itemId, { t0: nowMs(), dur: 300 }); startAnim(); }
  function startAnim() {
    if (rafId || typeof requestAnimationFrame === 'undefined') return;
    const tick = () => {
      const now = nowMs();
      for (const [id, a] of anims) if (now - a.t0 >= a.dur) anims.delete(id);
      draw();
      rafId = anims.size ? requestAnimationFrame(tick) : 0;
    };
    rafId = requestAnimationFrame(tick);
  }

  const truck = () => { const id = getTruckId(); return id ? state.trucks.get(id) : null; };

  // Size the bitmap to the element's CSS box × devicePixelRatio, then draw in CSS px
  // (setTransform). Keeps bitmap==CSS size so screen<->grid stays 1:1 while being crisp
  // on hi-DPI/4K. Returns the CSS width/height used for layout.
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
    const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cw, ch };
  }

  // --- screen <-> grid mapping (x = truck length, y = truck width). CSS px. ---
  // Longest trailer in the plan — the reference for absolute scaling.
  const maxTruckLen = () => Math.max(...[...state.trucks.values()].map((x) => x.l), 1);
  function layout() {
    const t = truck();
    if (!t) return null;
    const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
    // Absolute: every trailer uses the same px/inch (set by the longest truck), so a shorter
    // trailer visibly fills less canvas and identical cargo is the same size across trucks.
    const scale = getAbsScale()
      ? (cw - 2 * PAD) / maxTruckLen()
      : Math.min((cw - 2 * PAD) / t.l, (ch - 2 * PAD) / t.w);
    return { t, scale, ox: PAD, oy: PAD };
  }
  const toScreen = (L, gx, gy) => ({ x: L.ox + gx * L.scale, y: L.oy + gy * L.scale });
  function toGrid(L, clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    return { gx: (clientX - r.left - L.ox) / L.scale, gy: (clientY - r.top - L.oy) / L.scale };
  }

  // --- geometry helpers (the spatial RULES live in core/geometry; this just feeds them) ---
  const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };
  // The item currently being dragged, presented with its tip orientation applied (W↔H when
  // drag.tipped) so every dims-consuming path — footprint, drop, suggestions, ghost — agrees.
  const dragItem = () => { if (drag?.previewItem) return drag.previewItem; const it = state.items.get(drag.itemId); return orient(it, drag?.tipped); };

  /** Snap-to-stack, SUGGESTION-based: of the candidate slots (core/suggest — floor spots +
   *  a bearing piece's tiled top face), pick the one whose rectangle the cursor sits inside,
   *  preferring the highest (an on-top tile over the floor slot beneath it). This lands a
   *  small piece FLUSH into the tiled section it's hovering — not centred on the base. Returns
   *  the slot, or null when the cursor is over no candidate. `rawgx/rawgy` are the un-anchored
   *  cursor grid coords; slot rects use the dragged footprint (all slots share `rot`). */
  function slotUnderCursor(item, rot, rawgx, rawgy, slots) {
    const f = footprint(item, rot);
    return slotAt(slots, f.w, f.d, rawgx, rawgy); // highest, then nearest the cursor (core/suggest.js)
  }

  /**
   * Floor-level snapping (applied when NOT stacking). Composes the snaps in stated precedence
   * (see SNAP_PRECEDENCE): wall abutment outranks alignment guides, which outrank the grid, so a
   * drag with several snaps in range resolves predictably. Alignment guide lines are generated
   * once by the caller and used for BOTH snapping and display — display is drawn even when snap is off.
   *
   * Takes the mover as RECTANGLES and returns a RIGID offset, which is what lets one box-selection
   * and one piece go through the same code: the group is just a longer list. Wall abutment is
   * resolved first and its result is folded in before alignment runs, so alignment measures the
   * mover where the wall put it rather than where the cursor did.
   * @returns {{dx, dy, alignHit:{x,y}}}
   */
  function floorSnaps(L, rects, lines, origin) {
    // The whole precedence lives in core/snap.js snapMover: wall, then alignment, then the grid, per
    // axis, measured from the RAW cursor position (`rects` and `origin` are unrounded). The pull has a
    // floor in screen pixels — 1.5" was 2.4 px on a 48' flatbed and could not be hit — and both
    // reaches come from snapReach together, so the wall's never falls below the guide's.
    const reach = snapReach({ wallIn: getSnapEdge() ? getSnapSensitivity() : 0, alignIn: getAlignSnap() ? getAlignPull() : 0, pxPerIn: L.scale });
    return snapMover(rects, origin, {
      bounds: interiorBounds(L.t), lines: getAlignSnap() ? lines : null,
      wallSens: reach.wall, pull: reach.pull, grid: getGridStep(),
    });
  }

  /**
   * The rectangles the drag is carrying, in deck coordinates, with its base origin at (gx,gy). One
   * for a single piece; one PER MEMBER for a box-selection — which is what lets an L- or T-shaped
   * selection snap and show guides on the edges it actually has, instead of on a bounding box drawn
   * partly through empty deck. Members keep their own rotation and tip, so a mixed selection is
   * measured correctly rather than by the base's footprint repeated.
   */
  function moverRects(item, rot, gx, gy, stack) {
    if (!stack) { const f = footprint(item, rot); return [{ x: gx, y: gy, w: f.w, d: f.d }]; }
    const out = [];
    for (const m of stack.rel) {
      const it = state.items.get(m.itemId); if (!it) continue;
      const f = footprint(orient(it, m.tipped), m.rot);
      out.push({ x: gx + m.ddx, y: gy + m.ddy, w: f.w, d: f.d });
    }
    if (out.length) return out;
    const f = footprint(item, rot); return [{ x: gx, y: gy, w: f.w, d: f.d }];
  }

  /** Topmost placed piece whose footprint overlaps a mover footprint at (gx,gy). */
  function supportUnder(truckId, mf, gx, gy, exceptId) {
    const box = { x: gx, y: gy, w: mf.w, d: mf.d };
    const hits = manifestForTruck(truckId).filter(r => r.item.id !== exceptId && footprintsOverlap(box, boxOf(r)));
    if (!hits.length) return null;
    return hits.reduce((best, r) => (r.placement.z + r.item.h > best.placement.z + best.item.h ? r : best));
  }
  /** Total weight already resting on `base` (anything above its top face, overlapping it). */
  function loadRestingOn(truckId, base, exceptId) {
    const bTop = base.placement.z + base.item.h, bBox = boxOf(base);
    let w = 0;
    for (const r of manifestForTruck(truckId)) {
      if (r.item.id === base.item.id || r.item.id === exceptId) continue;
      if (r.placement.z >= bTop && footprintsOverlap(bBox, boxOf(r))) w += r.item.weight;
    }
    return w;
  }
  /**
   * Resolve where a dragged mover would land at (gx,gy). The HEIGHT is decided here — the physical
   * resting model (core/stacking restingZ): the LOWEST height it actually rests at, so it tucks under
   * an overhang instead of perching on the tallest thing. `zOverride` (rapid-placement column-Z):
   * judge THIS exact height instead, so W/S can park a piece on a chosen legal face. Whether it may go
   * there — and WHY not — is core/placement-check.js checkPiece, the same check every member of a
   * group move gets. `fromStaging`: a piece coming off staging rather than being moved on a truck,
   * which is what the loose-carton policy keys on.
   */
  function computeDrop(L, item, rot, gx, gy, exceptId, zOverride, { fromStaging = false } = {}) {
    const rows = manifestForTruck(L.t.id).filter(r => r.item.id !== exceptId);
    const z = zOverride != null ? zOverride : restingZ(item, rot, gx, gy, rows);
    const c = checkPiece({ truck: L.t, item, rot, x: gx, y: gy, z, rows, stacking: state.stacking,
      loadOn: (b) => loadRestingOn(L.t.id, b, exceptId), palletRules: isPallet(L.t),
      looseBlocked: looseIsBlocked({ policy: state.looseLoadPolicy || 'warn', item, fromStaging, truck: L.t }) });
    // `unstable`: everything else checks out and ONLY stability failed — lets the E-mode ghost tell
    // "a real level that's just not stable enough" (amber) from "nothing here" (red).
    return { z, box: c.box, valid: c.valid, unstable: c.unstable, refusals: c.refusals, top: c.top, mode: z > 1e-6 ? 'stack' : 'floor' };
  }
  /** Refusals as sentences in the operator's units. `subject` names the member of a group that failed. */
  /** Every refusal as a sentence (core/placement-check.describeFailures). `failures` = [{ itemId,
   *  refusals }]; `nameOf` names the members of a multi-piece move. */
  const reasonsOf = (failures, nameOf) => describeFailures(failures, { nameOf, lengthUnit: session.lengthUnit, weightUnit: session.weightUnit });
  const one = (refusals) => [{ itemId: null, refusals: refusals || [] }];
  /** The cursor tooltip, owned by THIS plan: the first reason when refused; when allowed, how tall the
   *  stack will stand — in the hotkey box's own words (describeStackHeight), from the same readout
   *  object (`hr`, heightReadout). Only for a STACK (`hr.stacked`): a single piece set on the floor
   *  reaches its own height, and a tip riding every ordinary drag would say nothing. */
  function syncTip(reasons, valid, unstable, x, y, hr) {
    if (valid) {
      if (hr?.stacked && typeof hr.top === 'number') showTip(canvas, describeStackHeight(hr, { lengthUnit: session.lengthUnit }).text, { tone: 'ok', x, y });
      else hideTip(canvas);
      return;
    }
    // Every reason, one bubble each — not the first and a count of the rest.
    showTip(canvas, reasons, { tone: unstable ? 'warn' : 'bad', x, y });
  }

  // Match the canvas box height to the trailer's aspect ratio (plus padding) so a long,
  // thin trailer doesn't leave a tall empty strip of dead canvas under it. Width is
  // driven by the column; we only set height. Idempotent (guards on change).
  function sizeToTruck() {
    const t = truck(); const cw = canvas.clientWidth;
    if (!t || !cw) return;
    // Height follows the floor depth at the pane's scale. In absolute mode that scale is
    // set by the longest truck, so a shorter/narrower trailer gets a shorter canvas.
    const floorH = getAbsScale() ? t.w * (cw - 2 * PAD) / maxTruckLen() : cw * (t.w / t.l);
    // PAD above the floor + the caption line's own clearance below it — the caption baseline sits
    // at floorH + 14 (see draw()); 2*PAD alone left only ~2px under it, clipping descenders/overhang
    // text on short or absolute-scaled trailers. This budget matches that draw position with margin.
    const h = Math.max(120, Math.round(floorH) + PAD + 20);
    if (canvas.style.height !== h + 'px') canvas.style.height = h + 'px';
  }

  // --- drawing ---
  // Shared by the drag ghost AND the rapid-placement ghost so both snap/align identically. Each guide
  // line fades in as the ghost's nearest edge approaches it; the line actually being snapped is solid.
  function drawAlignGuides(L, edges, guideLines, alignHit) {
    if (!getAlignShow() || !guideLines) return;
    // Fade-in distance with a screen-pixel floor, like the pull: 8" is 13 px on a 48' flatbed.
    const reveal = effectivePull(getAlignReveal(), L.scale, 24), b0 = interiorBounds(L.t);
    const hitX = alignHit?.x, hitY = alignHit?.y;
    ctx.save();
    const drawLine = (ln, axis, active) => {
      const dist = guideDistance(axis, ln.coord, edges);
      if (!active && !(dist <= reveal)) return; // outside reveal → hidden (unless it's the snap)
      const alpha = active ? 1 : Math.max(0.12, Math.min(0.85, (reveal - dist) / reveal));
      const a = axis === 'cross' ? toScreen(L, ln.coord, b0.yMin) : toScreen(L, b0.xMin, ln.coord);
      const c = axis === 'cross' ? toScreen(L, ln.coord, b0.yMax) : toScreen(L, b0.xMax, ln.coord);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = ln.kind === 'centerline' ? '#7b5cff' : '#e0459b';
      ctx.lineWidth = active ? 2 : 1.1;
      // Centres (a box's own, and the trailer centreline) dot; edges dash — so centre-to-centre reads as such.
      ctx.setLineDash(active ? [] : (ln.kind === 'centerline' || ln.kind === 'center') ? [2, 5] : [5, 4]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
    };
    for (const ln of guideLines.cross) drawLine(ln, 'cross', ln === hitX);
    for (const ln of guideLines.long) drawLine(ln, 'long', ln === hitY);
    ctx.restore();
  }
  // The snap-to-stack slot the piece will lock into, drawn bright + solid: on-top tile = green, floor = blue.
  function drawSnapSlotPreview(L, item, rot, snapSlot) {
    if (!snapSlot) return;
    const f = footprint(item, rot); const s = toScreen(L, snapSlot.x, snapSlot.y);
    const w = f.w * L.scale, h = f.d * L.scale;
    ctx.save(); ctx.setLineDash([]); ctx.lineWidth = 2.5;
    const onTop = snapSlot.kind === 'onTop';
    ctx.strokeStyle = onTop ? '#1f8a4c' : '#2a6fb0';
    ctx.fillStyle = onTop ? 'rgba(31,138,76,0.16)' : 'rgba(42,111,176,0.13)';
    ctx.fillRect(s.x, s.y, w, h);
    ctx.strokeRect(s.x + 1, s.y + 1, w - 2, h - 2);
    ctx.restore();
  }
  function draw() {
    sizeToTruck();
    const { cw, ch } = fit();
    const L = layout();
    ctx.clearRect(0, 0, cw, ch);
    if (!L) {
      ctx.fillStyle = '#6b7683'; ctx.font = '13px system-ui';
      ctx.fillText('No truck — add one from the tabs above.', PAD, 28);
      return;
    }
    const { t, scale } = L;
    // Box-select mode: crosshair cursor + drop any stale selection when the mode is off.
    const boxMode = getCursorMode() === 'box';
    canvas.style.cursor = boxMode ? 'crosshair' : '';
    if (!boxMode && (boxSel || marquee)) { boxSel = null; marquee = null; }
    const floorW = t.l * scale, floorH = t.w * scale;
    if (isPallet(t)) {
      drawPalletDeck(L, floorW, floorH); // top-down deck: red slab with slat lines
    } else {
      ctx.fillStyle = '#fbfcfd'; ctx.fillRect(L.ox, L.oy, floorW, floorH);
      drawGrid(L, floorW, floorH);
      drawChassis(L, floorW, floorH);       // nose/tail bands + axles + kingpin (subtle, under cargo)
      drawMargins(L, floorW, floorH);       // keep-out zones (nose/tail/side), if any
      ctx.strokeStyle = '#b7c0cc'; ctx.lineWidth = 1.5; ctx.strokeRect(L.ox, L.oy, floorW, floorH);
    }
    // placements: floor level first, then higher z, so stacked pieces paint on top
    const spot = getSpotGroup();
    const rows = manifestForTruck(t.id).slice().sort((a, b) => a.placement.z - b.placement.z);
    // Pallet overhang: how far cargo extends past the deck edge + how much weight hangs over.
    let overhangNote = '';
    if (isPallet(t)) {
      let maxOver = 0, overW = 0;
      for (const { placement: p, item } of rows) {
        const f = footprint(item, p.rot);
        maxOver = Math.max(maxOver, -p.x, p.x + f.w - t.l, -p.y, p.y + f.d - t.w);
        const frac = 1 - deckSupportFrac(p.x, p.y, f, t.l, t.w);
        if (frac > 0.001) overW += frac * item.weight;
      }
      const lu = session.lengthUnit;
      if (maxOver > 0.5) overhangNote = `  ·  ⚠ overhang up to ${lengthValue(maxOver, lu)} ${lu} (~${Math.round(fromCanonWeight(overW, session.weightUnit)).toLocaleString('en-US')} ${session.weightUnit} over edge)`;
    }
    ctx.font = '11px system-ui'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#98a2b0';
    // Raster canvas text has no CSS overflow/ellipsis of its own — draw past the edge and it's just
    // gone. A narrow card (short trailer, or absolute-scale mode) can't always fit label + dims +
    // snap, so clip it to what actually fits, same truncate-with-ellipsis pattern as drawFootprint.
    const capMaxW = Math.max(20, cw - L.ox - 8);
    const truncateCap = (str, maxW) => {
      if (ctx.measureText(str).width <= maxW) return str;
      let s = str; while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      return s + '…';
    };
    const { lengthUnit: capLu } = session;
    const capDims = `${lengthValue(t.l, capLu)}×${lengthValue(t.w, capLu)}×${lengthValue(t.h, capLu)} ${capLu}`;
    const cap = truncateCap(`${t.label} — ${capDims} · snap ${lengthValue(getGridStep(), capLu)} ${capLu}`, capMaxW);
    ctx.fillText(cap, L.ox, L.oy + floorH + 14);
    if (overhangNote) {
      const baseW = ctx.measureText(cap).width;
      const noteMaxW = capMaxW - baseW;
      if (noteMaxW > 20) {
        ctx.fillStyle = '#b26b00';
        ctx.fillText(truncateCap(overhangNote, noteMaxW), L.ox + baseW, L.oy + floorH + 14);
      }
    }
    excFlags = rows.length ? exceptionFlags(t.id) : null;
    for (const { placement: p, item, group } of rows) {
      if (drag && (drag.fromPlacement || drag.isMove) && drag.itemId === item.id) continue; // lifted piece hidden
      if (drag && drag.stack && drag.stack.rel.some((m) => m.itemId === item.id)) continue; // lifted stack hidden
      const dim = spot && group?.id !== spot; // 1C spotlight: fade pieces not in the spotlighted group
      // "loose" (amber) only makes sense on a trailer — a carton on a pallet deck is palletized.
      const loose = item.kind === 'carton' && !p.unitId && !isPallet(t);
      const color = group?.color ?? (item.kind === 'pallet' ? PALLET_TONE : NEUTRAL);
      drawFootprint(L, item, p.rot, p.x, p.y, color, 1, false, p.z, undefined, group, dim, loose);
    }
    // selection highlight + outline + "won't fit rotated" flag + stack-popup hover/stack highlight
    const hl = getHighlight();
    const inBox = (id) => (boxSel && boxSel.has(id)) || (marquee && marquee.preview && marquee.preview.has(id));
    for (const { placement: p, item } of rows) {
      const hov = item.id === hoverHi || (stackHi && stackHi.has(item.id)) || (hl && hl.has(item.id)) || inBox(item.id);
      if (item.id !== selected && item.id !== notFit && !hov) continue;
      const f = footprint(item, p.rot), s = toScreen(L, p.x, p.y);
      const flag = item.id === notFit;
      if (!flag) { // translucent highlight wash so the selected piece pops
        ctx.globalAlpha = 0.22; ctx.fillStyle = '#1f6fb2';
        ctx.fillRect(s.x, s.y, f.w * L.scale, f.d * L.scale); ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = flag ? '#c0392b' : '#1f6fb2'; ctx.lineWidth = 2.5;
      ctx.strokeRect(s.x, s.y, f.w * L.scale, f.d * L.scale);
      if (flag) {
        ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        const tw = ctx.measureText("⚠ won't fit here rotated").width + 10;
        const cx = s.x + f.w * L.scale / 2, ty = Math.max(s.y - 3, 12);
        ctx.fillStyle = '#c0392b'; ctx.fillRect(cx - tw / 2, ty - 13, tw, 14);
        ctx.fillStyle = '#fff'; ctx.fillText("⚠ won't fit here rotated", cx, ty - 1);
        ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      }
    }
    // "landed in truck" pulse: an expanding, fading ring around a just-placed piece
    if (anims.size) {
      const now = nowMs();
      for (const { placement: p, item } of rows) {
        const a = anims.get(item.id); if (!a) continue;
        const e = Math.min(1, (now - a.t0) / a.dur);
        const f = footprint(item, p.rot), s = toScreen(L, p.x, p.y);
        const grow = e * 12;
        ctx.save();
        ctx.globalAlpha = (1 - e) * 0.9;
        ctx.strokeStyle = '#1f8a4c'; ctx.lineWidth = 2.5;
        ctx.strokeRect(s.x - grow, s.y - grow, f.w * L.scale + 2 * grow, f.d * L.scale + 2 * grow);
        ctx.restore();
      }
    }
    // Alignment guides — the projected candidate lines (drag OR rapid-placement ghost), gated by the
    // DISPLAY toggle alone (independent of snap). Shared helper so both paths behave identically.
    // A group lights up the guide nearest ANY of its members, not the one nearest its base.
    if (drag && drag.overFloor) drawAlignGuides(L, moverEdges(moverRects(dragItem(), drag.rot, drag.gx, drag.gy, drag.stack)), drag.guideLines, drag.alignHit);
    // SLOT HINTS — exactly the spots this drag can snap to, and nothing else. They are drawn only when
    // Snap to stack is ON (with it off, nothing snaps to them, and hinting them promised a snap that
    // never came), and they are the NEAREST of the snap's own candidates — slotUnderCursor chooses from
    // this same `suggestions` list — so the cap can never hide the slot the piece is about to take.
    // On-top tiles and floor slots alike; floor slots only within reach of the carried piece.
    if (drag && drag.hover && !drag.stack && getSnapStack() && suggestions && suggestions.length) {
      const item = dragItem();
      const fc = footprint(item, drag.rot), cx = drag.gx + fc.w / 2, cy = drag.gy + fc.d / 2, reach = Math.max(fc.w, fc.d) * 1.5;
      const dist = (sl) => Math.hypot(sl.x + fc.w / 2 - cx, sl.y + fc.d / 2 - cy);
      const shown = suggestions.filter((sl) => sl.kind !== 'floor' || dist(sl) <= reach).sort((a, b) => dist(a) - dist(b));
      ctx.save(); ctx.setLineDash([3, 3]); ctx.lineWidth = 1.1;
      for (const sl of shown.slice(0, 48)) { // cap so a full deck isn't confetti — nearest first
        const f = footprint(item, sl.rot); const s = toScreen(L, sl.x, sl.y);
        const w = f.w * L.scale, h = f.d * L.scale;
        ctx.strokeStyle = sl.kind === 'onTop' ? 'rgba(31,138,76,0.6)' : 'rgba(31,138,76,0.4)';
        ctx.fillStyle = sl.kind === 'onTop' ? 'rgba(31,138,76,0.09)' : 'rgba(31,138,76,0.05)';
        ctx.fillRect(s.x, s.y, w, h);
        ctx.strokeRect(s.x + 0.5, s.y + 0.5, w - 1, h - 1);
      }
      ctx.restore();
    }
    // snap preview: the slot the piece will lock into (snap-to-stack) — drag OR rapid-placement.
    if (drag && drag.hover && !drag.stack) drawSnapSlotPreview(L, dragItem(), drag.rot, drag.snapSlot);
    // drag ghost
    if (drag && drag.overFloor) {
      const col = drag.valid ? '#1f8a4c' : '#c0392b', a = drag.valid ? 0.85 : 0.6;
      if (drag.stack) {
        // The RESOLVED rows when we have them: with re-seating on, a member's height is decided by
        // what it lands on, and a ghost drawn at the carried height would promise a placement that
        // is not the one about to happen. Falls back to the raw offsets before the first resolve.
        const ghost = drag.resolved
          || drag.stack.rel.map((m) => ({ itemId: m.itemId, rot: m.rot, tipped: m.tipped,
                                          x: drag.gx + m.ddx, y: drag.gy + m.ddy, z: m.ddz }));
        for (const g of [...ghost].sort((p, q) => p.z - q.z)) {
          const it0 = state.items.get(g.itemId); if (!it0) continue;
          drawFootprint(L, orient(it0, g.tipped), g.rot, g.x, g.y, col, a, true, g.z);
        }
      } else {
        const item = dragItem();
        drawFootprint(L, item, drag.rot, drag.gx, drag.gy, col, a, true, drag.z, drag.mode);
      }
    }
    // rapid-placement ghost (point-click mode). Same green/red fit-check as the drag ghost, but the
    // cursor carries it with no button held. A red floor tint appears while W/S drive height (Z-adjust)
    // so the operator reads which axis is live before committing.
    if (placing && placing.over) {
      if (placing.zAdjusted) {
        ctx.save(); ctx.fillStyle = 'rgba(192,57,43,0.09)'; ctx.fillRect(L.ox, L.oy, floorW, floorH); ctx.restore();
      }
      drawAlignGuides(L, moverEdges(moverRects(placing.item, placing.rot, placing.gx, placing.gy, null)), placing.guideLines, placing.alignHit);
      drawSnapSlotPreview(L, placing.item, placing.rot, placing.snapSlot);
      // Amber = a real face is there but it fails the support/tip-stability rule (not a hard "no" —
      // move a little for more overlap, or it's just too tall for this little support). Distinct from
      // red (out of bounds / colliding / not allowed to stack here at all), which reads as a hard wall.
      const col = placing.valid ? '#1f8a4c' : (placing.unstable ? '#c98a1f' : '#c0392b');
      const a = placing.valid ? 0.85 : (placing.unstable ? 0.7 : 0.6);
      drawFootprint(L, placing.item, placing.rot, placing.gx, placing.gy, col, a, true, placing.z, placing.mode);
      if (placing.reject && nowMs() - placing.reject < 260) { // a red click was rejected — a subtle nudge
        const f = footprint(placing.item, placing.rot), s = toScreen(L, placing.gx, placing.gy);
        ctx.save(); ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 3.5; ctx.setLineDash([4, 3]);
        ctx.strokeRect(s.x - 2, s.y - 2, f.w * L.scale + 4, f.d * L.scale + 4); ctx.restore();
      }
    }
    // box-select rubber-band: the rectangle being dragged over empty deck. Pieces it touches are
    // already washed blue (the highlight loop above reads marquee.preview), so this is 100% accurate.
    if (marquee) {
      const a = toScreen(L, Math.min(marquee.x0, marquee.x1), Math.min(marquee.y0, marquee.y1));
      const mw = Math.abs(marquee.x1 - marquee.x0) * L.scale, mh = Math.abs(marquee.y1 - marquee.y0) * L.scale;
      ctx.save();
      ctx.fillStyle = 'rgba(31,111,178,0.10)'; ctx.fillRect(a.x, a.y, mw, mh);
      ctx.strokeStyle = '#1f6fb2'; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
      ctx.strokeRect(a.x + 0.5, a.y + 0.5, mw, mh);
      ctx.restore();
    }
    // center-of-gravity marker (over the cargo)
    const cg = centerOfGravity(t, manifestForTruck(t.id));
    if (cg) drawCoG(L, cg);
  }

  // Crosshair-in-a-ring marker at the load's center of gravity, with a white halo so it
  // reads over cargo of any colour.
  function drawCoG(L, cg) {
    const s = toScreen(L, cg.x, cg.y);
    ctx.save();
    const marks = () => { ctx.beginPath(); ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
      ctx.moveTo(s.x - 11, s.y); ctx.lineTo(s.x + 11, s.y); ctx.moveTo(s.x, s.y - 11); ctx.lineTo(s.x, s.y + 11); };
    ctx.lineCap = 'round';
    marks(); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 4; ctx.stroke();
    marks(); ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(s.x, s.y, 2.1, 0, Math.PI * 2); ctx.fillStyle = '#0f172a'; ctx.fill();
    ctx.font = 'bold 9px "IBM Plex Mono", ui-monospace, monospace'; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
    ctx.lineJoin = 'round'; ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.strokeText('CG', s.x + 9, s.y - 6); ctx.fillStyle = '#0f172a'; ctx.fillText('CG', s.x + 9, s.y - 6);
    ctx.restore();
  }

  // Top-down pallet deck: planked so it reads as a physical pallet — wood = tan boards, plastic
  // = molded slate. Kept LIGHT (never solid red) so colored cartons stay readable on top. The
  // deck boards run across the width, spaced along the length, with darker gaps between them.
  function drawPalletDeck(L, floorW, floorH) {
    const { t, scale } = L;
    const look = palletLook(t);
    ctx.fillStyle = look.deck; ctx.fillRect(L.ox, L.oy, floorW, floorH);
    // board gaps: darker seams every ~length/boards, full width
    const n = Math.max(3, look.boards);
    const gap = t.l / n;
    ctx.strokeStyle = look.edge; ctx.lineWidth = Math.max(2, gap * scale * 0.14);
    ctx.beginPath();
    for (let i = 1; i < n; i++) { const x = L.ox + i * gap * scale; ctx.moveTo(x, L.oy); ctx.lineTo(x, L.oy + floorH); }
    ctx.stroke();
    // subtle wood grain within each board (fine lines along the board length)
    ctx.strokeStyle = look.grain; ctx.lineWidth = 1; ctx.beginPath();
    for (let gy = 6; gy < t.w - 0.1; gy += 8) { const y = L.oy + gy * scale; ctx.moveTo(L.ox, y); ctx.lineTo(L.ox + floorW, y); }
    ctx.stroke();
    ctx.strokeStyle = look.edge; ctx.lineWidth = 2; ctx.strokeRect(L.ox, L.oy, floorW, floorH);
  }

  function drawGrid(L, floorW, floorH) {
    const { t, scale } = L, step = getGridStep();
    // adjustable snap lines — only when they won't smear into a solid block
    if (step * scale >= 6) {
      ctx.strokeStyle = '#eef1f4'; ctx.lineWidth = 1; ctx.beginPath();
      for (let gx = step; gx < t.l; gx += step) { const x = L.ox + gx * scale; ctx.moveTo(x, L.oy); ctx.lineTo(x, L.oy + floorH); }
      for (let gy = step; gy < t.w; gy += step) { const y = L.oy + gy * scale; ctx.moveTo(L.ox, y); ctx.lineTo(L.ox + floorW, y); }
      ctx.stroke();
    }
    // 1-ft reference lines (always)
    ctx.strokeStyle = '#e0e5ea'; ctx.lineWidth = 1; ctx.beginPath();
    for (let gx = FOOT_IN; gx < t.l; gx += FOOT_IN) { const x = L.ox + gx * scale; ctx.moveTo(x, L.oy); ctx.lineTo(x, L.oy + floorH); }
    for (let gy = FOOT_IN; gy < t.w; gy += FOOT_IN) { const y = L.oy + gy * scale; ctx.moveTo(L.ox, y); ctx.lineTo(L.ox + floorW, y); }
    ctx.stroke();
  }

  // Keep-out margins: hatched red bands cargo can't enter, plus a dashed outline of
  // the usable floor. Missing margins => nothing drawn.
  function drawMargins(L, floorW, floorH) {
    const { t, scale } = L, m = t.margins || { nose: 0, tail: 0, side: 0 };
    if (!m.nose && !m.tail && !m.side) return;
    ctx.save();
    ctx.fillStyle = 'rgba(192,57,43,0.09)';
    const zones = [];
    if (m.nose) zones.push([L.ox, L.oy, m.nose * scale, floorH]);
    if (m.tail) zones.push([L.ox + floorW - m.tail * scale, L.oy, m.tail * scale, floorH]);
    if (m.side) { zones.push([L.ox, L.oy, floorW, m.side * scale]); zones.push([L.ox, L.oy + floorH - m.side * scale, floorW, m.side * scale]); }
    for (const [x, y, w, h] of zones) ctx.fillRect(x, y, w, h);
    // dashed outline of the usable interior
    ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(192,57,43,0.55)'; ctx.lineWidth = 1;
    ctx.strokeRect(L.ox + m.nose * scale, L.oy + m.side * scale,
      floorW - (m.nose + m.tail) * scale, floorH - 2 * m.side * scale);
    ctx.restore();
  }

  function drawChassis(L, floorW, floorH) {
    const { t, scale } = L, midY = L.oy + floorH / 2;
    // subtle axle groups: faint bars across the width at each axle x
    ctx.save();
    ctx.strokeStyle = 'rgba(40,52,68,0.22)';
    for (const a of (t.axles || [])) {
      const offs = a.count === 2 ? [-a.span / 2, a.span / 2] : [0];
      ctx.lineWidth = 3;
      for (const o of offs) {
        const x = L.ox + (a.x + o) * scale;
        ctx.beginPath(); ctx.moveTo(x, L.oy + floorH * 0.14); ctx.lineTo(x, L.oy + floorH * 0.86); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(40,52,68,0.5)'; ctx.font = '9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(a.label, L.ox + a.x * scale, L.oy + floorH - 2);
    }
    // kingpin / pivot marker
    if (t.kingpin != null) {
      const x = L.ox + t.kingpin * scale;
      ctx.fillStyle = 'rgba(40,52,68,0.45)';
      ctx.beginPath(); ctx.arc(x, midY, 4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(40,52,68,0.3)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(x, midY, 7, 0, Math.PI * 2); ctx.stroke();
    }
    // nose (front) + tail (rear/doors) orientation bands, clearly labelled
    const bandW = Math.min(22, floorW * 0.055);
    ctx.fillStyle = 'rgba(59,110,165,0.10)'; ctx.fillRect(L.ox, L.oy, bandW, floorH);
    ctx.fillStyle = 'rgba(192,57,43,0.10)'; ctx.fillRect(L.ox + floorW - bandW, L.oy, bandW, floorH);
    labelBand(L.ox + bandW / 2, midY, t.kind === 'box' ? 'NOSE·CAB' : 'NOSE', '#3b6ea5');
    labelBand(L.ox + floorW - bandW / 2, midY, 'TAIL·DOORS', '#c0392b');
    ctx.restore();
  }
  function labelBand(cx, cy, text, color) {
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = color; ctx.font = 'bold 10px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 0); ctx.restore();
  }

  // Colorblind-safe hatch over a piece's tinted fill (matches the 1C group hatches). Geometry comes
  // from the shared table in hatch-spec.js — the same one the CSS swatches and the SVG floor poster
  // read — so the pattern a group shows here is the pattern it shows everywhere else. The ink stays
  // the group's own colour: this surface is a screen sitting over a hue-tinted fill, unlike the two
  // paper surfaces, which use a neutral slate so they survive black-and-white printing.
  const drawHatch = (x, y, w, h, kind, color) => canvasHatch(ctx, x, y, w, h, kind, color);

  function drawFootprint(L, item, rot, gx, gy, color, alpha, ghost = false, z = 0, mode, group, dim = false, loose = false) {
    const f = footprint(item, rot);
    const s = toScreen(L, gx, gy);
    const w = f.w * L.scale, h = f.d * L.scale;
    // A cylinder (drum / barrel / canister) is drawn as the ellipse INSCRIBED in its footprint —
    // a circle when l === w, an oval otherwise. Its collision footprint is unchanged (the bounding
    // rect); only the outline differs, which is the whole point of shape being render-only.
    const round = item?.shape === 'cylinder';
    const outline = (x, y, bw2, bh2) => {
      ctx.beginPath();
      if (round) ctx.ellipse(x + bw2 / 2, y + bh2 / 2, Math.max(0, bw2 / 2), Math.max(0, bh2 / 2), 0, 0, Math.PI * 2);
      else ctx.rect(x, y, bw2, bh2);
    };
    if (dim) alpha *= 0.22; // spotlight fade for out-of-group pieces
    // elevation shadow hints that a piece sits above the floor
    if (z > 0) {
      const off = Math.min(9, 3 + z * 0.06);
      ctx.globalAlpha = ghost ? 0.12 : 0.22; ctx.fillStyle = '#26303c';
      outline(s.x + off, s.y + off, w, h); ctx.fill(); ctx.globalAlpha = 1;
    }
    // Draw at true footprint. A smaller stacked piece already reveals the base by being
    // centred + smaller; a same-size stack reads as elevated via the drop shadow above +
    // the "▲ z" badge — no inset (which would misrepresent a same-size piece as smaller).
    const bx = s.x, by = s.y, bw = w, bh = h;
    // 1C piece look: light tint fill + full-strength group-color border + colorblind
    // hatch. Ghost (drag) keeps its solid green/red validity fill.
    if (ghost) {
      ctx.globalAlpha = 0.35; ctx.fillStyle = color; outline(bx, by, bw, bh); ctx.fill();
    } else {
      ctx.globalAlpha = 0.9 * alpha; ctx.fillStyle = color + '2b'; outline(bx, by, bw, bh); ctx.fill();
      ctx.globalAlpha = alpha;
      if (round) { ctx.save(); outline(bx, by, bw, bh); ctx.clip(); drawHatch(bx, by, bw, bh, group?.hatch, color); ctx.restore(); }
      else drawHatch(bx, by, bw, bh, group?.hatch, color);
    }
    ctx.globalAlpha = dim ? 0.3 : 1;
    ctx.strokeStyle = ghost ? color : color; ctx.lineWidth = ghost ? 2 : 1.6;
    outline(bx, by, bw, bh); ctx.stroke();
    ctx.globalAlpha = 1;
    // loose-loaded carton flag: an amber dashed inset border so a bare (un-palletized) carton
    // riding the trailer is never invisible.
    if (!ghost && loose && bw > 10 && bh > 10) {
      ctx.save();
      ctx.strokeStyle = '#e08a00'; ctx.lineWidth = 1.4; ctx.setLineDash([4, 3]);
      ctx.strokeRect(bx + 2.5, by + 2.5, bw - 5, bh - 5);
      ctx.restore();
    }
    // Short group badge (1C look) + stacked info lines when there's room: group, then
    // consignee, then description — as many as fit. Hidden when dimmed.
    if (!ghost && !dim && bw > 22) {
      const badge = group ? shortOf(group) : '·';
      ctx.font = 'bold 9px "IBM Plex Mono", ui-monospace, monospace'; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
      const tw = ctx.measureText(badge).width + 8;
      ctx.fillStyle = color; ctx.fillRect(bx + 3, by + 3, tw, 13);
      ctx.fillStyle = '#fff'; ctx.fillText(badge, bx + 7, by + 5);
      if (bw > 46 && bh > 30) {
        ctx.font = '9px "IBM Plex Sans", system-ui'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.5;
        const fit = (str) => { // truncate a string to the box width with an ellipsis
          if (ctx.measureText(str).width <= bw - 8) return str;
          let t = str; while (t.length > 1 && ctx.measureText(t + '…').width > bw - 8) t = t.slice(0, -1);
          return t + '…';
        };
        // Labels off (the Presentation bar) silences the 2D plan's text too — WYSIWYG means the
        // toggle governs every surface, not just the 3D view it was written for. The piece's colour
        // and hatch still carry identity; the bar guarantees at least one of those survives.
        const lines = getLabels() ? labelParts('plan2d', item, group).map((p) => p.value) : []; // primary first; more lines show as they fit
        const maxLines = Math.min(lines.length, Math.floor((bh - 20) / 11));
        let yy = by + 27;
        for (let i = 0; i < maxLines; i++) {
          const s = fit(lines[i]);
          ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.strokeText(s, bx + 4, yy);
          ctx.fillStyle = i === 0 ? '#1f2d3d' : '#4a586b'; ctx.fillText(s, bx + 4, yy);
          yy += 11;
        }
      }
      ctx.textBaseline = 'alphabetic';
    }
    // forklift clearance flag: the load's top is within FORKLIFT_CLEARANCE of the roof. Note the
    // lower bound — a piece ABOVE the roof is not "low clearance", it is over-height, and gets the
    // 'roof' exception flag below instead.
    if (!ghost && !dim && bw > 30) {
      const clr = L.t.h - (z + item.h);
      if (clr >= -0.01 && clr < FORKLIFT_CLEARANCE) {
        ctx.font = 'bold 9px system-ui'; ctx.textBaseline = 'top';
        const txt = `⚠ ${Math.round(clr)}" clr`, tw = ctx.measureText(txt).width + 8;
        ctx.fillStyle = '#b26b00'; ctx.fillRect(bx + 3, by + bh - 15, Math.min(tw, bw - 6), 13);
        ctx.fillStyle = '#fff'; ctx.fillText(txt, bx + 7, by + bh - 13); ctx.textBaseline = 'alphabetic';
      }
    }
    // EXCEPTION FLAGS. The report's Exceptions section is optional and carries no lock and no print
    // warning, which is only defensible if the operator has already seen the flags here. Four of the
    // five used to have no mark on a trailer at all: overhang showed only inside Palletize, and
    // support, tipped and over-height showed nowhere — the over-height case doubly so, since the
    // clearance badge above stops exactly where the piece breaks through the roof.
    // Codes, not words: a 20" carton has no room for a sentence, and the legend is the report.
    if (!ghost && !dim && excFlags) {
      const ks = excFlags.get(item.id);
      if (ks && ks.size) {
        // Severity order, so the code that survives on a narrow face is the one worth keeping.
        const CODE = { roof: 'HGT', support: 'SUP', overhang: 'OH', tipped: 'TIP', loose: 'LSE' };
        const codes = Object.keys(CODE).filter((k) => ks.has(k)).map((k) => CODE[k]);
        ctx.font = 'bold 8.5px "IBM Plex Mono", ui-monospace, monospace';
        ctx.textBaseline = 'top';
        // Never clip: a half-drawn code reads as a different code. Drop to the worst one, then to a
        // bare '!', then to the outline alone — which is why the outline is drawn unconditionally.
        const room = Math.max(0, bw - 6);
        let txt = codes.join(' ');
        if (ctx.measureText(txt).width + 7 > room) txt = codes.length > 1 ? `${codes[0]}+` : codes[0];
        if (ctx.measureText(txt).width + 7 > room) txt = '!';
        const tw = ctx.measureText(txt).width + 7;
        if (tw <= room && bh > 16) {
          // Bottom-left, opposite the ▲z badge, so a stacked AND flagged piece shows both.
          ctx.fillStyle = ks.has('roof') ? '#b3261e' : '#b26b00';
          ctx.fillRect(bx + 3, by + bh - 14, tw, 12);
          ctx.fillStyle = '#fff'; ctx.fillText(txt, bx + 6.5, by + bh - 12.5);
        }
        // A hairline in the same colour, so the piece is findable even when the chip won't fit.
        ctx.strokeStyle = ks.has('roof') ? '#b3261e' : '#b26b00';
        ctx.lineWidth = 1.6; ctx.setLineDash([]);
        outline(bx + 0.8, by + 0.8, bw - 1.6, bh - 1.6); ctx.stroke();
        ctx.textBaseline = 'alphabetic';
      }
    }
    // z / stack badge
    // In the operator's length unit (it was a hard-coded inch mark on the raw value — "stack @ 100\""
    // on a centimetre plan, and 45.720000000000006" for a height entered in cm). A 9px chip, so the
    // unit stays abbreviated; the tooltip and hotkey box beside it spell it out.
    const zTxt = `${lengthValue(z, session.lengthUnit)} ${session.lengthUnit}`;
    const label = ghost ? (mode === 'stack' ? `stack @ ${zTxt}` : '') : (z > 0 ? `▲ ${zTxt}` : '');
    if (label && w > 46) {
      ctx.font = 'bold 9px system-ui';
      const tw = ctx.measureText(label).width + 8;
      ctx.globalAlpha = ghost ? 0.9 : 0.85; ctx.fillStyle = ghost ? color : '#26303c';
      ctx.fillRect(s.x + w - tw - 2, s.y + 2, tw, 13); ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'top';
      ctx.fillText(label, s.x + w - tw + 2, s.y + 4); ctx.textBaseline = 'alphabetic';
    }
  }

  // --- drag lifecycle ---
  function updateDrag(clientX, clientY) {
    const L = layout(); if (!L || !drag) return;
    const r = canvas.getBoundingClientRect();
    const inCanvas = clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
    // Multi-plan drags (truck→truck moves, staging drops) arm a pointermove handler on EVERY plan,
    // so without this guard all N canvases would fully re-render on every mouse move — the frame-rate
    // sink with several loaded trailers. Only the plan under the cursor animates; the others redraw
    // at most ONCE, to clear their ghost as the cursor leaves, then stay idle until it returns.
    if (!inCanvas) {
      if (drag.hover) { drag = { ...drag, hover: false, overFloor: false, valid: false, guideLines: null, alignHit: { x: null, y: null }, snapSlot: null }; hideTip(canvas); draw(); }
      return;
    }
    const raw = toGrid(L, clientX, clientY);
    const step = getGridStep();
    const item = dragItem();
    const f = footprint(item, drag.rot);
    // WHERE THE LOAD SITS RELATIVE TO THE CURSOR. Two rules, and the difference is not an
    // inconsistency:
    //   - ONE PIECE centres on the cursor. It is a single box with no internal arrangement to
    //     preserve, and recomputing from the current footprint each frame keeps it centred through
    //     a mid-drag rotation.
    //   - A GROUP holds the point it was GRABBED at. Centring a selection means centring its BASE,
    //     and the base is whichever member is lowest and most nose/near-ward. So the whole
    //     arrangement snapped sideways the instant you took hold of it, by however far the piece you
    //     grabbed sat from the base: measured on three 40in boxes in a row, grabbing the tail one
    //     and releasing without moving the cursor at all still shifted the load 75in. Grabbing the
    //     base itself was the one gesture that looked right, which is why it read as the selection
    //     centring on its leftmost piece. The offset is captured once at pointer-down and carried
    //     for the life of the drag.
    // rgx/rgy: where the cursor puts the mover, UNROUNDED. Snapping measures from here and the grid
    // is its fallback (core/snap.js snapMover); gx/gy start grid-rounded for the slot/edge paths.
    const rgx = drag.grab ? raw.gx - drag.grab.dx : raw.gx - f.w / 2;
    const rgy = drag.grab ? raw.gy - drag.grab.dy : raw.gy - f.d / 2;
    let gx = snap(rgx, step), gy = snap(rgy, step);
    // snap-to-stack: lock onto the candidate SLOT the cursor is hovering (a tiled on-top
    // section, or an open floor spot) so a small piece lands flush in that slot instead of
    // being centred. The slot is drawn as a bright preview so the user sees where it lands.
    // Snap-to-stack stays SINGLE-PIECE (`!drag.stack`), and not by omission. A slot is one clear
    // rectangle offered to one footprint; a selection has many footprints and no single face to
    // land on, so there is nothing for the cursor to be "inside". Wall and alignment snapping
    // generalise to a group because both are about coordinates, which a rect set has; this one is
    // about a target, which a rect set does not.
    let snappedSlot = null;
    if (getSnapStack() && !drag.stack) {
      const sl = slotUnderCursor(item, drag.rot, raw.gx, raw.gy, suggestions);
      if (sl) { gx = sl.x; gy = sl.y; snappedSlot = sl; }
    }
    // Alignment guide lines are generated for DISPLAY on any floor drag — even when a stack slot
    // owns the drop — so relationships stay visible (display is decoupled from snapping, §3). The
    // alignment SNAP itself only runs on the floor path below and loses precedence to stack/wall.
    let onFloor = inCanvas, guideLines = null, alignHit = { x: null, y: null };
    if (getAlignShow() || getAlignSnap()) {
      // EVERY member is excluded, not just the base. A selection that emits guide lines off its own
      // moving members is aligning to itself: the lines travel with the drag, so they never resolve
      // and they bury the lines that came from freight that is actually standing still.
      const except = drag.stack ? new Set(drag.stack.rel.map((m) => m.itemId)) : drag.itemId;
      guideLines = generateGuideLines(manifestForTruck(L.t.id), interiorBounds(L.t), except);
    }
    if (!snappedSlot) {
      const s = floorSnaps(L, moverRects(item, drag.rot, rgx, rgy, drag.stack), guideLines, { x: rgx, y: rgy });
      gx = rgx + s.dx; gy = rgy + s.dy; alignHit = s.alignHit;
      // Edge slide (independent of snap-to-wall): when the cursor pushes past a wall, keep the
      // piece inside the trailer flush to that wall — up to WALL_LEEWAY beyond it. Past the
      // leeway it ejects (falls back to staging on drop). Clamped on the mover's BOUNDING BOX, so
      // a group is held inside by whichever member reaches the wall first — clamping the base's
      // own footprint let every other member hang straight through it.
      if (getEdgeSlide() && !isPallet(L.t)) {
        const b = interiorBounds(L.t);
        const bb = moverBounds(moverRects(item, drag.rot, gx, gy, drag.stack));
        gx += Math.min(Math.max(bb.x, b.xMin), b.xMax - bb.w) - bb.x;
        gy += Math.min(Math.max(bb.y, b.yMin), b.yMax - bb.d) - bb.y;
        const outX = Math.max(b.xMin - raw.gx, raw.gx - b.xMax, 0);
        const outY = Math.max(b.yMin - raw.gy, raw.gy - b.yMax, 0);
        onFloor = inCanvas && outX <= WALL_LEEWAY && outY <= WALL_LEEWAY;
      }
    }
    // shift-drag a whole stack: base lands on the floor, followers keep their relative offsets.
    if (drag.stack) {
      const res = resolveStack(L, gx, gy, drag.stack, { collect: true }); // every failing member, for the tooltip
      drag = { ...drag, hover: true, gx, gy, z: 0, mode: 'floor', overFloor: onFloor,
               valid: res.ok, resolved: res.rows, why: res.why, refusals: res.refusals, guideLines, alignHit };
      // The RESOLVED members — the same rows the commit uses — so the box shows where the group really
      // lands: it sits at its lowest member's underside and reaches its tallest member's top. It was
      // fed a hard-coded z:0, and read "floor" whatever the group's real height.
      const members = (res.rows || []).filter((r) => r?.item && Number.isFinite(r.z));
      const span = stackSpan(members), zLow = span?.z ?? 0, zTop = span?.top ?? 0;
      const lowest = members.find((r) => r.z === zLow);
      const lowBox = lowest && (() => { const f = footprint(lowest.item, lowest.rot); return { x: lowest.x, y: lowest.y, w: f.w, d: f.d }; })();
      // Name the member that failed when there is more than one — "Hits the crate" is useless when
      // you cannot tell which of six pieces is the one hitting it.
      const nameOf = members.length > 1 ? (id) => state.items.get(id)?.description || 'One piece' : null;
      const reasons = reasonsOf(res.failures, nameOf);
      // A group is a stack when it lands on something or carries more than one level of its own.
      const hr = { ...heightReadout(L, zLow, zTop, lowBox, new Set(members.map((r) => r.itemId))),
        stacked: zLow > 1e-6 || members.some((r) => r.z > zLow + 0.5) };
      updateHold({ ...hr, valid: drag.valid, unstable: false, reasons });
      syncTip(reasons, drag.valid, false, clientX, clientY, hr);
      draw(); return;
    }
    const drop = computeDrop(L, item, drag.rot, gx, gy, drag.itemId, undefined, { fromStaging: !drag.fromPlacement });
    drag = { ...drag, hover: true, gx, gy, z: drop.z, mode: drop.mode, overFloor: onFloor, valid: drop.valid, guideLines, alignHit, snapSlot: snappedSlot };
    const reasons = reasonsOf(one(drop.refusals));
    const hr = heightReadout(L, drop.z, drop.top, drop.box, new Set([drag.itemId]));
    updateHold({ ...hr, valid: drop.valid, unstable: drop.unstable, reasons });
    syncTip(reasons, drop.valid, drop.unstable, clientX, clientY, hr);
    draw();
  }
  /** Turn a carried stack's relative layout 90° CW about its own envelope. Offsets are re-expressed
   *  against the TURNED envelope's min corner (the same corner they were measured from), so the ghost
   *  and the drop stay in step. True rotation via core/envelope.rotateRowsCW — a transpose would
   *  mirror the pallet's arrangement, which is exactly what freight that has to face a given way
   *  cannot survive. */
  function rotateStackRel(rel, k = 1) {
    const rows = rel.map((m) => ({ item: state.items.get(m.itemId), placement: { x: m.ddx, y: m.ddy, z: m.ddz, rot: m.rot, tipped: m.tipped } }))
      .filter((r) => r.item);
    if (!rows.length) return rel;
    const turned = new Map(rotateRowsCW(rows, k).map((t) => [t.itemId, t]));
    return rel.map((m) => { const t = turned.get(m.itemId); return t ? { ...m, ddx: t.x, ddy: t.y, rot: t.rot } : m; });
  }

  // Does the whole dragged stack fit at base origin (gx,gy)? Checks bounds + collision with
  // NON-member pieces for every member (each at its stacked z).
  /**
   * Resolve a group move at (gx,gy) — where every member lands and whether that landing is legal.
   *
   * ONE resolution, used three times: the drag's `valid` flag, the ghost that gets drawn, and the
   * placements committed on drop. They used to be separate: `stackFits` answered the flag, the ghost
   * drew at `ddz`, and the commit wrote `ddz`. That agreed only because nothing was allowed to move
   * a piece's height — which is exactly what re-seating does.
   *
   * The old check tested bounds and collision per member and stopped there. It never asked what was
   * underneath, which `computeDrop` has always asked for a single piece above the floor. So a
   * selection whose support was left behind landed in mid-air, and drew, weighed and printed as
   * ordinary freight. core/group-place.js holds the rule now, and an invariant holds the rule.
   */
  function resolveStack(L, gx, gy, stack, { collect = false } = {}) {
    const memberIds = new Set(stack.rel.map((m) => m.itemId));
    const others = manifestForTruck(L.t.id).filter((r) => !memberIds.has(r.item.id));
    const members = [];
    for (const m of stack.rel) {
      const it0 = state.items.get(m.itemId); if (!it0) continue;
      members.push({ itemId: m.itemId, item: orient(it0, m.tipped), rot: m.rot, tipped: (m.tipped || false),
        unitId: m.unitId ?? null, ddx: m.ddx, ddy: m.ddy, ddz: m.ddz });
    }
    return resolveGroup({ members, truck: L.t, others, at: { x: gx, y: gy },
      reseat: getGroupRestack(), stacking: state.stacking, collect });
  }

  function endDrag(clientX, clientY) {
    const L = layout();
    if (drag && L && drag.palletDrop) { // a loaded-pallet drag (synthetic footprint ghost + suggestions)
      // gx/gy is the ENVELOPE corner (the ghost is drawn at the pallet's true extent), which is what
      // loadPalletIntoTrailer's `pos` means — it derives the deck origin itself. drag.rot carries the
      // R key through, so a pallet turned mid-drag lands turned instead of snapping back to catalog.
      if (drag.overFloor) { drag.palletDrop(L.t.id, { x: drag.gx, y: drag.gy }, drag.rot); drag.onCommit?.(L.t.id); }
      // dropped off any deck → the pallet stays in the loaded-pallets box (no-op)
    } else if (drag && L && drag.stack) { // whole-stack / unit / box-selection move
      // NEAREST FIT. An exact-or-nothing drop is most drops on a packed trailer, and the old
      // consequence was the whole selection leaving the deck. If the aimed-at spot is refused, look
      // for the closest one that is not, within a short nudge — 12in on a 636in trailer reads as
      // snapping into the gap, not as a teleport, which is why the cap is small rather than generous.
      //
      // ON DROP, NEVER PER FRAME, and the numbers are not close. Measured on the reported 109-piece
      // van: a 20-piece selection at a 1in step over 24in costs 350ms for one search. A frame is 16.
      // The step therefore widens with the selection so the work stays near constant — about a
      // thousand member-tests whatever is being carried — instead of growing with it.
      if (drag.overFloor && !drag.valid && getGroupSettle()) {
        const n = drag.stack.rel.length;
        const step = Math.max(getGridStep(), n > 12 ? 3 : n > 6 ? 2 : 1);
        const spot = nearestFit({
          fits: (x, y) => resolveStack(L, x, y, drag.stack).ok,
          from: { x: drag.gx, y: drag.gy }, step, maxOffset: GROUP_SETTLE_IN,
        });
        if (spot) {
          const res = resolveStack(L, spot.x, spot.y, drag.stack);
          drag = { ...drag, gx: spot.x, gy: spot.y, valid: res.ok, resolved: res.rows };
        }
      }
      if (drag.overFloor && drag.valid) {
        // The RESOLVED rows, not the raw offsets — with re-seating on, a member's height is decided
        // by what it landed on, and the ghost has already been drawn at that height.
        const unitOf = new Map(drag.stack.rel.map((m) => [m.itemId, m.unitId ?? null]));
        const rows = drag.resolved || resolveStack(L, drag.gx, drag.gy, drag.stack).rows;
        for (const r of [...rows].sort((a, b) => a.z - b.z)) // bottom-up so supports land first
          place(createPlacement({ itemId: r.itemId, truckId: L.t.id, x: r.x, y: r.y, z: r.z,
            rot: r.rot, unitId: unitOf.get(r.itemId) ?? null, tipped: (r.tipped || false) }));
        if (onActivate) onActivate(L.t.id);
        drag.onCommit?.(L.t.id); // tell a cross-truck group/stack move it landed here (won't return to staging)
      } else if (drag.overFloor) {
        // Over this deck and still no room, even after the search. Say so: the difference between
        // this and a drop off every deck is the difference between "leave them where they were" and
        // "the operator meant to unload them", and the coordinator cannot tell them apart otherwise.
        drag.onReject?.(L.t.id);
      } else if (!drag.overFloor && drag.unitBase && onUnitEject) {
        onUnitEject(drag.unitBase); // dragged a bound pallet unit off the deck → back to staging
      }
      // invalid on-floor stack drop → leave everything where it was
    } else if (drag && L) {
      const item = dragItem();
      const drop = computeDrop(L, item, drag.rot, drag.gx, drag.gy, drag.itemId, undefined, { fromStaging: !drag.fromPlacement });
      // Loose-load guardrail: a bare (no-unit) carton loaded straight onto the trailer is allowed
      // silently — flagged loose per-piece and at the trailer level. Only the 'block' policy refuses,
      // and that is now part of the check itself (core/placement-check.js looseIsBlocked), so the
      // ghost shows it red WHILE aiming. It used to be a second copy, tested only here on release —
      // green ghost, then refused — and that copy lacked the pallet exemption, so palletizing a
      // carton by drag was refused under the very policy that asks for it.
      const canPlace = drag.overFloor && drop.valid;
      if (canPlace) {
        place(createPlacement({ itemId: drag.itemId, truckId: L.t.id, x: drag.gx, y: drag.gy, z: drop.z, rot: drag.rot, unitId: state.placements.get(drag.itemId)?.unitId ?? null, tipped: (drag.tipped || false) }));
        if (onActivate) onActivate(L.t.id); // a piece landed here -> make this trailer active
        drag.onCommit?.(L.t.id); // tell a cross-truck move it landed here (so it won't return to staging)
      } else if (drag.fromPlacement) unplace(drag.itemId); // dropped off-floor / invalid -> back to staging
      // (refused from staging → it simply stays in staging)
    }
    drag = null;
    suggestions = null;
    hideHold();
    hideTip();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    draw();
  }
  const onMove = (e) => updateDrag(e.clientX, e.clientY);
  const onUp = (e) => endDrag(e.clientX, e.clientY);
  /** Hotkeys that actually apply to the piece currently on the cursor. Tip keys are listed only when
   *  this piece can really tip, so the box never advertises a key that will silently do nothing —
   *  which is exactly how the keepUpright trap stayed invisible. Read live from the registry so a
   *  remapped key is never shown stale. */
  function holdKeys(rawItem, { placing: isGhost } = {}) {
    const canTip = !!rawItem && rawItem.kind === 'carton' && !rawItem.keepUpright;
    return [
      ...(isGhost ? [['click', 'drop']] : [['release', 'drop']]),
      ...(isGhost ? [[`${hk.keyLabel('place.up')}/${hk.keyLabel('place.down')}`, 'height']] : []),
      [hk.keyLabel('rotate'), 'rotate'],
      ...(canTip ? [[hk.keyLabel('tipSide'), 'tip side'], [hk.keyLabel('tipEnd'), 'tip end']] : []),
      ...(isGhost ? [['Esc', 'exit']] : []),
    ];
  }
  /** What the held piece is currently resting on, for the height line ("on Crate A"). null on the floor. */
  /** What the piece rests ON: a piece whose top is at `z` and that is actually UNDER `box` — never one
   *  that merely shares the height elsewhere on the deck, and never a piece being moved (`exclude`).
   *  It used to match on height alone, so a moved group read "on <its own base>". */
  function restingLabel(L, z, box, exclude) {
    if (!L || z <= 1e-6) return null;
    const under = manifestForTruck(L.t.id).find((r) => !exclude?.has(r.item.id)
      && Math.abs(r.placement.z + r.item.h - z) < 0.5 && (!box || footprintsOverlap(box, boxOf(r))));
    return under ? (under.item.description || 'the piece below') : null;
  }
  /** The hotkey box's height readout: where the stack sits (`z`, its underside), the TOP it reaches,
   *  and the ceiling it is under. Every caller passes the ORIENTED height, so a tipped piece reads its
   *  turned height. A pallet's ceiling is its maximum build height, not a roof; a flatbed has none. */
  function heightReadout(L, z, top, box, exclude) {
    return { z, top, stacked: z > 1e-6, roof: L.t.kind === 'flatbed' ? null : L.t.h, roofWord: isPallet(L.t) ? 'max height' : 'roof', aboveDeck: isPallet(L.t),
      restingOn: restingLabel(L, z, box, exclude) };
  }

  /** Where inside a multi-piece selection the operator actually took hold of it: deck inches from
   *  the BASE member's origin to the cursor, at pointer-down. Held for the drag so the load travels
   *  with the cursor instead of jumping so its base sits under it. */
  function grabOffset(L, ev, baseX, baseY) {
    if (!L) return null;
    const g = toGrid(L, ev.clientX, ev.clientY);
    return { dx: g.gx - baseX, dy: g.gy - baseY };
  }

  function beginDrag(itemId, rot, fromPlacement, ev, extra = {}) {
    canvas.focus({ preventScroll: true }); // take focus off any input so R works — but never scroll the page to this canvas
    drag = { itemId, rot, gx: 0, gy: 0, valid: false, overFloor: false, fromPlacement, ...extra };
    // A dragged piece is "held" exactly as much as an E-mode ghost is — same box, same place.
    const rawDragged = state.items.get(itemId);
    showHold({ title: rawDragged?.description || 'Moving piece', keys: holdKeys(rawDragged, { placing: false }), z: 0 });
    // Precompute placement suggestions for a single-piece drag (not for whole-stack/unit moves).
    const Ls = layout();
    suggestions = (!extra.stack && Ls) ? suggestSlots(dragItem(), rot, Ls.t, manifestForTruck(Ls.t.id).filter((r) => r.item.id !== itemId)) : null;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    updateDrag(ev.clientX, ev.clientY);
  }

  // --- rapid placement (point-click) — a hover ghost the cursor carries; left-click commits. All
  // spatial rules are the SAME predicates the drag path uses (computeDrop / restingZ / support). ---

  /** The legal resting heights in the support column under a footprint at (gx,gy): the floor plus
   *  the top face of every LOAD-BEARING piece it overlaps. W/S walk these real faces (see the brief:
   *  "up a layer" has no fixed inch value — it's whatever face is actually there). */
  function columnLevels(L, item, rot, gx, gy) {
    const f = footprint(item, rot);
    const box = { x: gx, y: gy, w: f.w, d: f.d };
    const set = new Set([0]); // the floor (or, on a pallet, the deck) is always a legal level
    for (const r of manifestForTruck(L.t.id)) {
      if (!r.item.bearsLoad) continue;                    // only a load-bearing top is a place to land
      if (!footprintsOverlap(box, boxOf(r))) continue;
      set.add(Math.round((r.placement.z + r.item.h) * 100) / 100);
    }
    return [...set].sort((a, b) => a - b);
  }
  const nearestLevel = (levels, v) => levels.reduce((best, lv) => (Math.abs(lv - v) < Math.abs(best - v) ? lv : best), levels[0]);

  /** Update the carried ghost from a pointer position. `spec` = { id, item, rot, tipped }. Height is
   *  the natural resting one for a freshly-loaded piece (new id), but PRESERVED across re-aims of the
   *  same piece (rotate / mouse-move) once W/S have chosen a level. Clears the ghost off-canvas. */
  function placingAim(spec, clientX, clientY) {
    const L = layout();
    if (!L) { if (placing) { placing = null; draw(); } return false; }
    const r = canvas.getBoundingClientRect();
    const inCanvas = clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
    if (!inCanvas) { if (placing && placing.over) { placing = { ...placing, over: false }; hideTip(canvas); draw(); } return false; }
    const item = orient(spec.item, spec.tipped);
    if (spec.isPallet) {
      // A whole LOADED PALLET, aimed like the drag path (V3/Bug4): floor-only, no support-column /
      // W/S stacking — loadPalletIntoTrailer resolves the exact clear spot itself on commit (falling
      // back to firstFreeSpot when the requested one isn't clear), so the ghost only needs to stay
      // in-bounds. Never valid over another pallet mini-container (can't load a pallet onto a pallet).
      const raw = toGrid(L, clientX, clientY);
      const step = getGridStep();
      const f = footprint(item, spec.rot);
      const b = interiorBounds(L.t);
      const gx = Math.min(Math.max(snap(raw.gx - f.w / 2, step), b.xMin), b.xMax - f.w);
      const gy = Math.min(Math.max(snap(raw.gy - f.d / 2, step), b.yMin), b.yMax - f.d);
      placing = { forItemId: spec.id, itemId: spec.id, item, rot: spec.rot, tipped: false, gx, gy, z: 0,
        mode: 'floor', valid: !isPallet(L.t), levels: [0], zAdjusted: false, over: true, reject: placing?.reject,
        guideLines: null, alignHit: { x: null, y: null }, snapSlot: null, isPallet: true, palletId: spec.palletId };
      // A whole loaded pallet sits on the floor; its height is the built envelope (deck + cartons —
      // ui/place-mode.js palletSpec), not the bare deck. This branch never updated the box before.
      const reasons = placing.valid ? [] : reasonsOf(one([{ code: 'palletOnPallet' }]));
      const hr = { ...heightReadout(L, 0, item.h), stacked: true }; // a loaded pallet is a stack of its own
      updateHold({ ...hr, valid: placing.valid, unstable: false, reasons });
      syncTip(reasons, placing.valid, false, clientX, clientY, hr);
      draw();
      return true;
    }
    const fresh = !placing || placing.forItemId !== spec.id; // a new piece resets the chosen height
    const rows = manifestForTruck(L.t.id);
    const raw = toGrid(L, clientX, clientY);
    const step = getGridStep();
    const f = footprint(item, spec.rot);
    const rgx = raw.gx - f.w / 2, rgy = raw.gy - f.d / 2; // unrounded — snapping measures from here
    let gx = snap(rgx, step), gy = snap(rgy, step);
    // Apply the SAME snapping the drag path uses (this was missing in E-mode): snap-to-stack onto a
    // hovered slot, else wall abutment + alignment guides, then clamp inside the trailer walls.
    let snappedSlot = null;
    const suggestions = getSnapStack() ? suggestSlots(item, spec.rot, L.t, rows) : null;
    if (suggestions) { const sl = slotUnderCursor(item, spec.rot, raw.gx, raw.gy, suggestions); if (sl) { gx = sl.x; gy = sl.y; snappedSlot = sl; } }
    let guideLines = null, alignHit = { x: null, y: null };
    if (getAlignShow() || getAlignSnap()) guideLines = generateGuideLines(rows, interiorBounds(L.t), null);
    if (!snappedSlot) {
      const s = floorSnaps(L, moverRects(item, spec.rot, rgx, rgy, null), guideLines, { x: rgx, y: rgy });
      gx = rgx + s.dx; gy = rgy + s.dy; alignHit = s.alignHit;
      if (getEdgeSlide() && !isPallet(L.t)) { // trailers clamp inside the walls (pallets allow overhang, judged by computeDrop)
        const b = interiorBounds(L.t);
        gx = Math.min(Math.max(gx, b.xMin), b.xMax - f.w);
        gy = Math.min(Math.max(gy, b.yMin), b.yMax - f.d);
      }
    }
    const levels = columnLevels(L, item, spec.rot, gx, gy);
    // W/S height stays chosen while the cursor holds the SAME cell, OR — so a hand tremor doesn't
    // silently bounce the ghost back to the floor mid-stack — while the chosen height is still a
    // real face at the (slightly moved) new position. Only a move onto a spot with no such face at
    // all reverts to the natural/snapped height, so a stale choice can't linger over a genuinely
    // different, incompatible spot and read as "can't place here" when you actually can.
    const sameCell = !!placing && !fresh && placing.over && placing.gx === gx && placing.gy === gy;
    const stillOnChosenLevel = !!placing && !fresh && placing.over && placing.zAdjusted
      && levels.some((lv) => Math.abs(lv - placing.z) < 1e-6);
    const zAdjusted = (sameCell || stillOnChosenLevel) ? placing.zAdjusted : false;
    const z = zAdjusted ? nearestLevel(levels, placing.z)
      : (snappedSlot ? snappedSlot.z : restingZ(item, spec.rot, gx, gy, rows)); // land on the hovered slot's face
    const drop = computeDrop(L, item, spec.rot, gx, gy, null, z, { fromStaging: true });
    placing = { forItemId: spec.id, itemId: spec.id, item, rot: spec.rot, tipped: (spec.tipped || false), gx, gy, z: drop.z, mode: drop.mode, valid: drop.valid, unstable: drop.unstable, levels, zAdjusted, over: true, reject: placing?.reject, guideLines, alignHit, snapSlot: snappedSlot };
    const reasons = reasonsOf(one(drop.refusals));
    const hr = heightReadout(L, drop.z, drop.top, drop.box);
    updateHold({ ...hr, valid: drop.valid, unstable: drop.unstable, reasons,
                 keys: holdKeys(state.items.get(spec.id) || spec.item, { placing: true }) });
    syncTip(reasons, drop.valid, drop.unstable, clientX, clientY, hr);
    draw();
    return true;
  }
  /** Step the carried piece UP (+1) or DOWN (-1) the real faces in its support column. Returns the
   *  new height, or null when there's no face that way. Sets Z-adjust (the red-floor sub-mode cue). */
  function placingStep(dir) {
    const L = layout();
    if (!placing || !placing.over || !L || placing.isPallet) return null; // a loaded pallet sits on the floor only
    const levels = placing.levels || [0];
    let target = null;
    if (dir > 0) { for (const lv of levels) if (lv > placing.z + 1e-6) { target = lv; break; } }
    else { for (let i = levels.length - 1; i >= 0; i--) if (levels[i] < placing.z - 1e-6) { target = levels[i]; break; } }
    if (target == null) return null;
    const drop = computeDrop(L, placing.item, placing.rot, placing.gx, placing.gy, null, target, { fromStaging: true });
    placing = { ...placing, z: drop.z, mode: drop.mode, valid: drop.valid, unstable: drop.unstable, zAdjusted: true };
    const reasons = reasonsOf(one(drop.refusals));
    const hr = heightReadout(L, drop.z, drop.top, drop.box);
    updateHold({ ...hr, valid: drop.valid, unstable: drop.unstable, reasons });
    syncTip(reasons, drop.valid, drop.unstable, undefined, undefined, hr);
    draw();
    return target;
  }
  /** Commit the carried piece at the ghost's spot IF it's green. A red click is rejected with a
   *  brief nudge and never places an illegal piece. Returns true on a successful place. */
  function placingCommit() {
    const L = layout();
    if (!placing || !placing.over || !L) return false;
    if (placing.isPallet) {
      if (!placing.valid) {
        placing = { ...placing, reject: nowMs() }; draw();
        setTimeout(() => { if (placing) draw(); }, 280);
        return false;
      }
      // Snapshot BEFORE onPalletPlace(): loadPalletIntoTrailer removes the pallet from state.trucks,
      // whose emit() re-enters place-mode's subscriber SYNCHRONOUSLY — on the last piece that prunes
      // the queue empty and calls exitPlacing(), which nulls `placing` via placingClear() from INSIDE
      // this same call stack. Reading placing.* after the call (as onPlace?.(placing.palletId, ...)
      // did) would throw on that null — same hazard the single-item path already snapshots below.
      const { palletId, gx, gy, rot: palletRot } = placing;
      if (!onPalletPlace?.(palletId, L.t.id, { x: gx, y: gy }, palletRot)) {
        if (placing) { placing = { ...placing, reject: nowMs() }; draw(); setTimeout(() => { if (placing) draw(); }, 280); }
        return false;
      }
      if (onActivate) onActivate(L.t.id);
      onPlace?.(palletId, L.t.id); // tell place-mode to advance the queue
      return true;
    }
    // The loose-carton policy is part of `placing.valid` now (core/placement-check.js looseIsBlocked),
    // so the ghost was already red and the tooltip already said why before this click.
    if (!placing.valid) { // reject: subtle nudge, no placement
      placing = { ...placing, reject: nowMs() }; draw();
      setTimeout(() => { if (placing) draw(); }, 280);
      return false;
    }
    // Snapshot BEFORE place(): place() emits state, which drives place-mode; on the last piece that
    // exits placement and nulls `placing`, so reading it after the mutation would throw.
    const { itemId, gx, gy, z, rot, tipped } = placing;
    place(createPlacement({ itemId, truckId: L.t.id, x: gx, y: gy, z, rot, tipped }));
    if (onActivate) onActivate(L.t.id);
    onPlace?.(itemId, L.t.id); // tell place-mode to advance the queue / reload the next piece
    return true;
  }
  function placingClear() { if (placing) { placing = null; hideHold(); hideTip(); draw(); } }

  /** Remove the current selection (single click-select, or the whole box-selection) from the trailer
   *  back to staging. The synchronous burst folds into ONE undo entry (history coalesces the run of
   *  placement:clear events). A bound unit base ejects as a unit; everything else just unplaces.
   *
   *  Locked mode (getLockUnitCargo, the default): a loaded pallet's cargo can't be split off from
   *  Trailer view — touching ANY part of a unit (the slab, one carton, or several) ejects the WHOLE
   *  unit intact. Without this, selecting the slab + its cartons together would eject the unit via
   *  onUnitEject AND THEN unplace() each carton a second time (they'd just moved onto the rebuilt
   *  pallet container), stripping them back off and leaving an empty pallet on the trailer — the
   *  member cartons must never be unplace()'d independently once their unit is in the selection.
   *  Legacy mode: exactly the old per-id behaviour (a member id unplaces just that one piece). */
  function removeSelectedToStaging() {
    const ids = boxSel ? [...boxSel] : (selected ? [selected] : []);
    if (!ids.length) return false;
    if (getLockUnitCargo()) {
      const bases = new Set(), loose = [];
      for (const id of ids) { const pl = state.placements.get(id); if (pl?.unitId) bases.add(pl.unitId); else loose.push(id); }
      for (const baseId of bases) { if (onUnitEject) onUnitEject(baseId); else unplace(baseId); }
      for (const id of loose) unplace(id);
    } else {
      for (const id of ids) {
        const pl = state.placements.get(id);
        if (pl?.unitId === id && onUnitEject) onUnitEject(id); else unplace(id);
      }
    }
    selected = null; boxSel = null; draw();
    return true;
  }

  // Shift-drag: grab a piece and move its ENTIRE vertical column (core/nudge.fullStack) as
  // a rigid group. The lowest piece is the base (drives the cursor-centre + floor landing);
  // followers keep their relative offsets. Local to this trailer.
  function beginStackDrag(itemId, ev) {
    const L = layout(); if (!L) return;
    const rows = manifestForTruck(L.t.id);
    const ids = fullStack(rows, itemId);
    const members = rows.filter((r) => ids.has(r.item.id));
    const base = members.reduce((a, b) => (b.placement.z < a.placement.z ? b : a));
    const rel = members.map((m) => ({
      itemId: m.item.id, rot: m.placement.rot, unitId: m.placement.unitId ?? null, tipped: (m.placement.tipped || false),
      ddx: m.placement.x - base.placement.x, ddy: m.placement.y - base.placement.y, ddz: m.placement.z - base.placement.z,
    }));
    beginDrag(base.item.id, base.placement.rot, false, ev, { stack: { rel }, tipped: (base.placement.tipped || false),
      grab: grabOffset(L, ev, base.placement.x, base.placement.y) });
  }

  // Move a pallet UNIT as one rigid object (default when you grab any bound member). Reuses the
  // stack-drag machinery but selects members by their explicit unitId link, not by geometry.
  function beginUnitDrag(baseId, ev) {
    const L = layout(); if (!L) return;
    const members = manifestForTruck(L.t.id).filter((r) => r.placement.unitId === baseId);
    if (!members.length) return beginDrag(baseId, state.placements.get(baseId)?.rot ?? 0, true, ev);
    const base = members.reduce((a, b) => (b.placement.z < a.placement.z ? b : a));
    const rel = members.map((m) => ({
      itemId: m.item.id, rot: m.placement.rot, unitId: m.placement.unitId ?? null, tipped: (m.placement.tipped || false),
      ddx: m.placement.x - base.placement.x, ddy: m.placement.y - base.placement.y, ddz: m.placement.z - base.placement.z,
    }));
    beginDrag(base.item.id, base.placement.rot, false, ev, { stack: { rel }, unitBase: baseId, tipped: (base.placement.tipped || false),
      grab: grabOffset(L, ev, base.placement.x, base.placement.y) });
  }

  // --- box-select mode: marquee a region, then move every piece it touches as one group ---

  /** Every placed piece whose footprint touches the marquee rectangle. This ONE test drives both
   *  the live preview and the final commit, so the highlight is exactly what gets selected. */
  function piecesInBox(L, m) {
    const bx = { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1), w: Math.abs(m.x1 - m.x0), d: Math.abs(m.y1 - m.y0) };
    const sel = new Set();
    for (const r of manifestForTruck(L.t.id)) if (footprintsOverlap(bx, boxOf(r))) sel.add(r.item.id);
    return sel;
  }
  /** Drag a rubber-band over empty deck; on release, everything it touched becomes the selection. */
  function beginMarquee(ev) {
    const L = layout(); if (!L) return;
    const g0 = toGrid(L, ev.clientX, ev.clientY);
    marquee = { x0: g0.gx, y0: g0.gy, x1: g0.gx, y1: g0.gy, preview: new Set() };
    const onMove = (e) => { const g = toGrid(L, e.clientX, e.clientY); marquee.x1 = g.gx; marquee.y1 = g.gy; marquee.preview = piecesInBox(L, marquee); draw(); };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
      const sel = piecesInBox(L, marquee); boxSel = sel.size ? sel : null; marquee = null; draw();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    draw();
  }
  /** Pick up the whole box-selection and move it (to any trailer, or off-deck to staging). Shift
   *  extends the grab to each selected piece's full vertical column (drag the stacks, not just the
   *  clicked layer). Routes through onGroupMove so the drag is offered to every trailer. */
  function beginBoxDrag(ev, shift) {
    const L = layout(); if (!L || !boxSel) return;
    const rows = manifestForTruck(L.t.id);
    const ids = new Set(boxSel);
    if (shift) for (const id of [...boxSel]) for (const sid of fullStack(rows, id)) ids.add(sid);
    // UNITS TRAVEL WHOLE. removeSelectedToStaging has always done this and the drag path never did,
    // which is how marqueeing a pallet destroyed its build: the selection carried the slab alone,
    // and dropping it off-deck ran unplace(slab) — which drops the placements of all 20 cartons AND
    // consumes the slab item, with no pallet container rebuilt. Reproduced at the state layer: 21
    // placements to 0, the pallet gone, the cartons loose in staging. Touch any part of a unit and
    // the whole unit comes with it, so the drag can never split a pallet from its freight.
    if (getLockUnitCargo()) {
      const units = new Set();
      for (const id of ids) { const pl = state.placements.get(id); if (pl?.unitId) units.add(pl.unitId); }
      if (units.size) for (const r of rows) if (r.placement.unitId && units.has(r.placement.unitId)) ids.add(r.item.id);
    }
    const members = rows.filter((r) => ids.has(r.item.id)).map((r) => ({
      itemId: r.item.id, rot: r.placement.rot, unitId: r.placement.unitId ?? null, tipped: (r.placement.tipped || false),
      x: r.placement.x, y: r.placement.y, z: r.placement.z,
    }));
    if (!members.length) return;
    boxSel = null; // the pieces are now in-flight — the drag ghost shows them
    // The grab offset is measured HERE and passed on, never recomputed per canvas: it is a spot on
    // the load, the same in every plan, but only the canvas the pointer is actually over can map
    // this pointer-down to deck inches. Each trailer has its own scale unless absolute scaling is
    // on, so letting the other plans measure it themselves would give each a different answer.
    const gBase = members.reduce((a, b) => (b.z < a.z || (b.z === a.z && (b.x + b.y) < (a.x + a.y)) ? b : a));
    const grab = grabOffset(L, ev, gBase.x, gBase.y);
    if (onGroupMove) onGroupMove(members, ev, grab);
    else beginGroupMove(members, ev, null, null, grab);
  }
  /** Start a group drag from a set of absolute-positioned members (box selection). Anchors on the
   *  lowest/frontmost member as the base; the rest keep their relative offsets. isMove ⇒ this canvas
   *  never returns pieces to staging itself (the coordinator does, once, if they land nowhere). */
  function beginGroupMove(members, ev, onCommit, onReject, grab = null) {
    if (!members || !members.length) return;
    const base = members.reduce((a, b) => (b.z < a.z || (b.z === a.z && (b.x + b.y) < (a.x + a.y)) ? b : a));
    const rel = members.map((m) => ({
      itemId: m.itemId, rot: m.rot, unitId: m.unitId ?? null, tipped: (m.tipped || false),
      ddx: m.x - base.x, ddy: m.y - base.y, ddz: m.z - base.z,
    }));
    beginDrag(base.itemId, base.rot, false, ev, { stack: { rel }, isMove: true, onCommit, onReject,
      tipped: (base.tipped || false), grab });
  }

  // --- stack inspector popup (click a 3+ high column) ---
  const popupIds = () => (popup ? [...popup.querySelectorAll('.stk-row')].map((r) => r.dataset.id) : []);
  function onPopupKey(e) {
    if (e.key !== 'Shift' || !popup) return;
    if (e.type === 'keydown') { stackHi = new Set(popupIds()); popup.classList.add('stk-all'); }
    else { stackHi = null; popup.classList.remove('stk-all'); }
    draw();
  }
  function onOutside(e) { if (popup && !popup.contains(e.target)) closeStackPopup(); }
  function closeStackPopup() {
    if (!popup) return;
    popup.remove(); popup = null; hoverHi = null; stackHi = null;
    window.removeEventListener('keydown', onPopupKey, true);
    window.removeEventListener('keyup', onPopupKey, true);
    window.removeEventListener('pointerdown', onOutside, true);
    draw();
  }
  function startDragFor(itemId, ev, shift) {
    if (shift) beginStackDrag(itemId, ev);
    else if (onMovePickup) onMovePickup(itemId, ev);
    else beginDrag(itemId, state.placements.get(itemId)?.rot ?? 0, true, ev);
  }
  // A press on a placed piece is ambiguous: a plain CLICK just selects it (and, on a 3+ column, opens
  // the stack inspector), while a press that DRAGS lifts it to move it. Arm both and let the gesture
  // decide — only once the pointer crosses the threshold do we start the move. This is what stops a mere
  // click from ejecting a piece: a move re-centres the piece on the cursor, and dropping that shifted
  // ghost on a tight pack was landing as an invalid drop → back to staging (and the reflow scrolled).
  function armPickup(under, hit, ev0) {
    const DRAG_PX = 4;
    const startMoveGesture = (e) => {
      if (ev0.shiftKey) beginStackDrag(hit.item.id, e);                     // shift = whole geometric stack (local)
      else if (hit.placement.unitId) beginUnitDrag(hit.placement.unitId, e); // a bound unit moves as one
      else if (onMovePickup) onMovePickup(hit.item.id, e);                  // offer the move to every trailer
      else beginDrag(hit.item.id, hit.placement.rot, true, e);             // standalone fallback
    };
    const onMove = (e) => {
      if (Math.abs(e.clientX - ev0.clientX) < DRAG_PX && Math.abs(e.clientY - ev0.clientY) < DRAG_PX) return;
      disarm(); startMoveGesture(e);
    };
    const onUp = (e) => {
      disarm();
      if (under.length >= 3 && !ev0.shiftKey && !hit.placement.unitId) openStackPopup(under, e); // click a deep column → inspect
      // otherwise a plain click just leaves the piece selected (already set) — nothing moves
    };
    function disarm() { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
  // Show the whole column top→bottom; hover a row to highlight it on the plan; click+drag a
  // row to drag that piece; hold Shift to highlight (and drag) the whole stack.
  function openStackPopup(items, ev) {
    closeStackPopup();
    const list = items.slice().sort((a, b) => b.placement.z - a.placement.z);
    selected = list[0]?.item.id ?? null;
    const el = document.createElement('div');
    el.className = 'stk-popup';
    el.style.left = ev.clientX + 'px'; el.style.top = ev.clientY + 'px';
    const head = document.createElement('div'); head.className = 'stk-head';
    head.innerHTML = `Stack — ${list.length} pieces <span class="stk-hint">shift = whole stack</span>`;
    el.appendChild(head);
    for (const { placement: p, item, group } of list) {
      const r = document.createElement('div'); r.className = 'stk-row'; r.dataset.id = item.id;
      const sw = document.createElement('span'); sw.className = 'stk-sw'; if (group) paintSwatch(sw, group, 12); else sw.style.background = NEUTRAL;
      const desc = document.createElement('span'); desc.className = 'stk-desc'; desc.textContent = item.description || '(cargo)';
      const zt = document.createElement('span'); zt.className = 'stk-z'; zt.textContent = p.z > 0 ? `▲${lengthValue(p.z, session.lengthUnit)} ${session.lengthUnit}` : 'floor';
      r.append(sw, desc, zt);
      r.addEventListener('pointerenter', () => { if (!stackHi) { hoverHi = item.id; draw(); } });
      r.addEventListener('pointerleave', () => { if (hoverHi === item.id) { hoverHi = null; draw(); } });
      r.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); const shift = e.shiftKey; closeStackPopup(); startDragFor(item.id, e, shift); });
      el.appendChild(r);
    }
    document.body.appendChild(el);
    popup = el;
    window.addEventListener('keydown', onPopupKey, true);
    window.addEventListener('keyup', onPopupKey, true);
    setTimeout(() => window.addEventListener('pointerdown', onOutside, true), 0);
    draw();
  }

  // Pick up an already-placed footprint to move it.
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return; // left-button only; right-click is handled by the context menu
    // Rapid-placement mode: a left-click PLACES the carried piece (if green) instead of picking one
    // up. All other press-gestures (pickup, marquee) are suspended while placing.
    if (isPlacing()) { if (placing && placing.over) { ev.preventDefault(); placingCommit(); } return; }
    if (onActivate) onActivate(getTruckId()); // clicking a trailer makes it the active/drop target
    const L = layout(); if (!L) return;
    const g = toGrid(L, ev.clientX, ev.clientY);
    // pick the TOPMOST piece under the cursor (so you can lift a stacked one off)
    const under = manifestForTruck(L.t.id).filter(({ placement: p, item }) => {
      const f = footprint(item, p.rot);
      return g.gx >= p.x && g.gx <= p.x + f.w && g.gy >= p.y && g.gy <= p.y + f.d;
    });
    const hit = under.length ? under.reduce((a, b) => (b.placement.z + b.item.h >= a.placement.z + a.item.h ? b : a)) : null;
    // Box-select mode: empty deck → marquee; press a selected piece → move the whole selection
    // (Shift = its full stacks); press an unselected piece → drop the selection, act normally.
    if (getCursorMode() === 'box') {
      canvas.focus({ preventScroll: true }); // so Backspace works right after a marquee select (no need to click a piece first)
      if (hit && boxSel && boxSel.has(hit.item.id)) { ev.preventDefault(); selected = hit.item.id; beginBoxDrag(ev, ev.shiftKey); return; }
      if (!hit) { ev.preventDefault(); boxSel = null; beginMarquee(ev); return; }
      boxSel = null; // pressed a piece outside the selection → clear it and fall through to a normal pickup
    }
    selected = hit ? hit.item.id : null; // click a piece to select it (for the R hotkey)
    if (hit) {
      ev.preventDefault();
      canvas.focus({ preventScroll: true }); // R hotkey works after a click-select, without scrolling the page
      armPickup(under, hit, ev); // a plain CLICK selects/inspects; only a real DRAG (past threshold) lifts it
    }
    draw();
  });

  // Right-click a placed piece → Loadnado-specific menu (not the browser's). Actions route
  // through the same mutators the rest of the UI uses. On empty deck we suppress the native
  // menu but show nothing (v1); staging/manifest menus come later.
  function duplicateToStaging(item) {
    addItem(createItem({
      description: item.description, l: item.l, w: item.w, h: item.h, weight: item.weight,
      groupId: item.groupId, bearsLoad: item.bearsLoad, canBeStacked: item.canBeStacked,
      maxWeightOnTop: item.maxWeightOnTop, provenance: { ...item.provenance },
    }));
  }
  canvas.addEventListener('contextmenu', (ev) => {
    ev.preventDefault(); // Loadnado owns right-click on the deck
    if (isPlacing()) { closeContextMenu(); return; } // no piece menu while carrying a placement ghost
    const L = layout(); if (!L) { closeContextMenu(); return; }
    const g = toGrid(L, ev.clientX, ev.clientY);
    const under = manifestForTruck(L.t.id).filter(({ placement: p, item }) => {
      const f = footprint(item, p.rot);
      return g.gx >= p.x && g.gx <= p.x + f.w && g.gy >= p.y && g.gy <= p.y + f.d;
    });
    if (!under.length) { closeContextMenu(); return; } // empty deck: nothing to act on
    const hit = under.reduce((a, b) => (b.placement.z + b.item.h >= a.placement.z + a.item.h ? b : a));
    const it = hit.item;
    selected = it.id; draw();
    // Pallet-unit state drives which verbs show. Three deliberate verbs, no geometry-guessing:
    // group-as-unit (bind everything resting on this base), split-out (one member), dissolve (all).
    const unitId = hit.placement.unitId || null;
    const isBase = unitId === it.id;
    const bTop = hit.placement.z + it.h, bf = footprint(it, hit.placement.rot);
    const bBox = { x: hit.placement.x, y: hit.placement.y, w: bf.w, d: bf.d };
    const hasStackAbove = manifestForTruck(L.t.id).some((r) => r.item.id !== it.id
      && r.placement.z >= bTop - 1e-6 && footprintsOverlap(bBox, boxOf(r)));
    const items = [
      { label: 'Rotate 90°', action: () => { selected = it.id; rotateSelected(); } },
      { label: 'Duplicate to staging', action: () => duplicateToStaging(it) },
      ...(onEdit ? [{ label: 'Edit cargo…', action: () => onEdit(it.id) }] : []),
    ];
    // Palletize: pack loose staging cartons that fit this base's footprint onto it, then bind
    // the unit (pack + bindUnit). Only offered on a load-bearing base with fitting cartons waiting.
    if (it.bearsLoad) {
      const pf = footprint(it, hit.placement.rot);
      const cartons = stagingItems().filter((c) => {
        const a = footprint(c, 0), b = footprint(c, 90);
        return (a.w <= pf.w + 1e-6 && a.d <= pf.d + 1e-6) || (b.w <= pf.w + 1e-6 && b.d <= pf.d + 1e-6);
      });
      if (cartons.length) items.push({ sep: true }, {
        label: `Palletize ${cartons.length} carton${cartons.length > 1 ? 's' : ''} onto this`,
        action: () => {
          const { placements } = packOntoPallet(it, hit.placement, cartons, L.t, { stacking: state.stacking });
          for (const pl of placements) place(pl); // synchronous burst → one undo entry
          if (placements.length) bindUnit(it.id);
        },
      });
    }
    if (!unitId && hasStackAbove) items.push({ sep: true }, { label: 'Group stack as unit', action: () => bindUnit(it.id) });
    if (unitId && !isBase) items.push({ sep: true }, { label: 'Split out of unit', action: () => splitFromUnit(it.id) });
    if (isBase) items.push({ sep: true }, { label: 'Dissolve unit', action: () => dissolveUnit(it.id) });
    // Partial ship (cargo lifecycle): mark this piece — or the whole box-selection — shipped without
    // shipping the entire trailer. Ship freezes + removes from all live calc; reversible via unship.
    const shipIds = (boxSel && boxSel.has(it.id)) ? [...boxSel] : [it.id];
    items.push({ sep: true }, { label: shipIds.length > 1 ? `Ship selected (${shipIds.length})` : 'Ship this piece', action: async () => {
      const ok = await confirmDialog({
        title: 'Ship cargo',
        message: `Mark ${shipIds.length} piece${shipIds.length === 1 ? '' : 's'} shipped?`,
        note: 'This freezes the cargo and removes it from load calculations. You can unship later.',
        confirmLabel: 'Ship',
      });
      if (ok) { setShipped(shipIds, true); boxSel = null; }
    } });
    items.push({ sep: true }, { label: 'Remove from trailer', danger: true, action: () => {
      const pl = state.placements.get(it.id);
      if (pl?.unitId === it.id && onUnitEject) onUnitEject(it.id); // bound unit base → proper eject (a pallet unloads back to a container, not a bare slab)
      else unplace(it.id);
    } });
    openContextMenu(ev.clientX, ev.clientY, items);
  });

  /** Rotate the selected placed piece 0/90 in place. Keeps it put if it wouldn't fit
   *  there rotated — and flags that briefly. */
  function rotateSelected() {
    const L = layout(); if (!L || !selected) return;
    const row = manifestForTruck(L.t.id).find(r => r.item.id === selected);
    if (!row) { selected = null; return; }
    // A piece belonging to a bound pallet unit turns THE WHOLE UNIT, deck and freight together —
    // the same "touch any part, act on the unit" contract that pickup (beginUnitDrag) and eject
    // (removeSelectedToStaging) already follow. Without this, clicking a loaded pallet selects the
    // topmost carton under the cursor (that's what the hit test returns) and R spun that one box —
    // and on a cube carton, whose footprint is unchanged by a quarter-turn, it looked like R was
    // simply dead. Legacy mode (Lock pallet cargo off) keeps the per-piece behaviour.
    const unitId = row.placement.unitId || null;
    if (unitId && getLockUnitCargo()) {
      if (!rotateUnit(unitId).ok) flashNotFitLong(unitId); // flag the DECK — the whole unit is what refused
      return;
    }
    const newRot = row.placement.rot === 0 ? 90 : 0; // yaw is allowed even while tipped
    const f = footprint(row.item, newRot);
    const box = { x: row.placement.x, y: row.placement.y, z: row.placement.z, w: f.w, d: f.d };
    const occupied = manifestForTruck(L.t.id)
      .filter(r => r.item.id !== selected && zRangesOverlap(box.z, row.item.h, r.placement.z, r.item.h))
      .map(boxOf);
    if (fits(L.t, box, occupied)) {
      // `tipped` must ride along: dropping it silently stood a tipped carton back up, which changed
      // its footprint out from under the fit check that had just approved the rotated one.
      place(createPlacement({ itemId: selected, truckId: L.t.id, x: box.x, y: box.y, z: box.z, rot: newRot, unitId: row.placement.unitId ?? null, tipped: row.placement.tipped ?? false }));
    } else {
      flashNotFitLong(selected);
    }
  }
  function flashNotFitLong(id) { notFit = id; draw(); clearTimeout(notFitT); notFitT = setTimeout(() => { notFit = null; draw(); }, 1600); }
  /** Tip a placed carton in place onto the requested face ('side' = W↔H, 'end' = L↔H). Pressing the
   *  same axis again stands it back upright, so each key is its own toggle. Only cartons that aren't
   *  flagged keep-upright can tip. Validates the new footprint/height fits (bounds + collision +
   *  roof) at the same spot; flashes if it can't. */
  function tipSelected(axis = 'side') {
    const L = layout(); if (!L || !selected) return;
    const row = manifestForTruck(L.t.id).find(r => r.item.id === selected);
    if (!row) { selected = null; return; }
    const base = state.items.get(selected);
    if (base.kind !== 'carton') return; // only cartons tip
    const cur = row.placement.tipped === true ? 'side' : (row.placement.tipped || null); // legacy true = side
    const nextTipped = cur === axis ? false : axis;   // same axis again → back upright
    if (nextTipped && base.keepUpright) return; // keep-upright: can't tip (but untip is always allowed)
    const oit = orient(base, nextTipped);
    const f = footprint(oit, row.placement.rot);
    const box = { x: row.placement.x, y: row.placement.y, z: row.placement.z, w: f.w, d: f.d };
    const occupied = manifestForTruck(L.t.id)
      .filter(r => r.item.id !== selected && zRangesOverlap(box.z, oit.h, r.placement.z, r.item.h))
      .map(boxOf);
    if (fits(L.t, box, occupied) && box.z + oit.h <= L.t.h + 1e-6) {
      place(createPlacement({ itemId: selected, truckId: L.t.id, x: box.x, y: box.y, z: box.z, rot: row.placement.rot, unitId: row.placement.unitId ?? null, tipped: nextTipped }));
    } else {
      notFit = selected; draw();
      clearTimeout(notFitT); notFitT = setTimeout(() => { notFit = null; draw(); }, 1600);
    }
  }
  // Double-click a placed piece to edit it.
  canvas.addEventListener('dblclick', (ev) => {
    if (isPlacing()) return; // E-mode owns clicks on the canvas; a real dblclick from two rapid
    // placement clicks must not fall through to the piece editor underneath.
    const L = layout(); if (!L || !onEdit) return;
    const g = toGrid(L, ev.clientX, ev.clientY);
    const under = manifestForTruck(L.t.id).filter(({ placement: p, item }) => {
      const f = footprint(item, p.rot);
      return g.gx >= p.x && g.gx <= p.x + f.w && g.gy >= p.y && g.gy <= p.y + f.d;
    });
    const hit = under.length ? under.reduce((a, b) => (b.placement.z + b.item.h >= a.placement.z + a.item.h ? b : a)) : null;
    if (hit) onEdit(hit.item.id);
  });
  function flashNotFit(id) { notFit = id; draw(); clearTimeout(notFitT); notFitT = setTimeout(() => { notFit = null; draw(); }, 900); }

  /** Arrow-key nudge: shift the selected piece one grid step, pushing same-level neighbours
   *  along (core/nudge) and carrying anything stacked on it. Blocked if there's no room. */
  function nudgeSelected(dx, dy) {
    const L = layout(); if (!L || !selected) return;
    const rows = manifestForTruck(L.t.id);
    const sel = rows.find((r) => r.item.id === selected); if (!sel) return;
    const moves = nudge(rows, selected, dx, dy, interiorBounds(L.t));
    if (!moves) { flashNotFit(selected); return; }
    const carried = stackAbove(rows, selected); // move the tower resting on the selected piece too
    // Carry unitId + tipped through. createPlacement DEFAULTS them (null / false), so rebuilding a
    // placement without them quietly unbound the piece from its pallet and stood a tipped carton up:
    // nudge one carton on a loaded pallet and it stopped being a unit member, so the next time the
    // pallet was dragged it moved without that carton — which is how a box ends up stranded on the
    // deck yards away from the pallet it belongs to.
    const keep = (r) => ({ unitId: r.placement.unitId ?? null, tipped: r.placement.tipped ?? false });
    for (const r of rows) {
      const m = moves.get(r.item.id);
      if (m) place(createPlacement({ itemId: r.item.id, truckId: L.t.id, x: m.x, y: m.y, z: r.placement.z, rot: r.placement.rot, ...keep(r) }));
      else if (carried.has(r.item.id) && r.item.id !== selected)
        place(createPlacement({ itemId: r.item.id, truckId: L.t.id, x: r.placement.x + dx, y: r.placement.y + dy, z: r.placement.z, rot: r.placement.rot, ...keep(r) }));
    }
  }

  // Keyboard: r rotates the in-flight/selected piece; arrows nudge the selected piece. Only
  // the focused canvas responds, so multiple trailer views never fight over a hotkey.
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const onKey = (e) => {
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return; // don't hijack typing
    // Backspace / Delete: return the selected placed cargo (or the whole box-selection) to staging.
    // Works in either cursor mode; independent of rapid-placement (place-mode owns the other keys).
    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (document.activeElement === canvas && (selected || boxSel)) { e.preventDefault(); removeSelectedToStaging(); }
      return;
    }
    if (isPlacing()) return; // while carrying a ghost, place-mode owns rotate / tip / arrows
    if (hk.matches('rotate', e) && !e.ctrlKey && !e.metaKey) {
      if (!drag && document.activeElement !== canvas) return;
      if (drag) {
        drag.rot = drag.rot === 0 ? 90 : 0; // yaw is allowed even while tipped
        // A carried STACK (a pallet unit, a shift-dragged column, a box selection) turns as one rigid
        // body: every member's offset AND its own yaw go through the same true quarter-turn. The ghost
        // and the commit both read stack.rel, so what you see turning is exactly what lands.
        if (drag.stack) {
          // The grab is a spot on the LOAD, so it turns with it — otherwise the freight jumps out
          // from under the cursor the moment R is pressed. rotateOffsetCW is the point form of the
          // same transform rotateStackRel applies to the members.
          if (drag.grab) {
            const rows0 = drag.stack.rel.map((m) => ({ item: state.items.get(m.itemId), placement: { x: m.ddx, y: m.ddy, rot: m.rot, tipped: m.tipped } })).filter((r) => r.item);
            const p = rotateOffsetCW(rows0, { x: drag.grab.dx, y: drag.grab.dy }, 1);
            drag.grab = { dx: p.x, dy: p.y };
          }
          drag.stack = { ...drag.stack, rel: rotateStackRel(drag.stack.rel) };
        }
        // recompute suggestions for the NEW rotation (the slot tiling depends on footprint)
        const Lr = layout();
        if (!drag.stack && Lr) suggestions = suggestSlots(dragItem(), drag.rot, Lr.t, manifestForTruck(Lr.t.id).filter((r) => r.item.id !== drag.itemId));
        updateDrag(lastX, lastY);
      }
      else if (selected) rotateSelected();
      return;
    }
    // Tip a carton onto a chosen face — 'side' (W↔H) or 'end' (L↔H). Two independent axes, because
    // one of them alone can only ever reach two of a box's three distinct resting faces. During a
    // drag it re-orients the ghost; on a selected placed carton it tips it in place. Pressing the
    // same axis again stands the piece back upright. Keep-upright cartons never tip.
    const tipAxis = hk.matches('tipSide', e) ? 'side' : hk.matches('tipEnd', e) ? 'end' : null;
    if (tipAxis && !e.ctrlKey && !e.metaKey) {   // Ctrl/⌘ variants belong to undo/redo, not to tipping
      if (!drag && document.activeElement !== canvas) return;
      if (drag) {
        const raw = state.items.get(drag.itemId);
        if (raw.kind !== 'carton') return;
        const cur = drag.tipped === true ? 'side' : (drag.tipped || null);
        const next = cur === tipAxis ? false : tipAxis;
        if (next && raw.keepUpright) return; // keep-upright: can't tip; untip always allowed
        drag.tipped = next;
        const Lt = layout();
        if (!drag.stack && Lt) suggestions = suggestSlots(dragItem(), drag.rot, Lt.t, manifestForTruck(Lt.t.id).filter((r) => r.item.id !== drag.itemId));
        updateDrag(lastX, lastY);
      } else if (selected) tipSelected(tipAxis);
      return;
    }
    if (ARROWS[e.key] && !drag && selected && document.activeElement === canvas) {
      e.preventDefault();
      const step = getGridStep();
      const [ux, uy] = ARROWS[e.key];
      nudgeSelected(ux * step, uy * step);
    }
  };
  window.addEventListener('keydown', onKey);
  let lastX = 0, lastY = 0;
  const onWinMove = (e) => { lastX = e.clientX; lastY = e.clientY; };
  window.addEventListener('pointermove', onWinMove);

  const unsub = subscribe((evt) => {
    // pulse a piece that just landed on THIS trailer (the "into the truck" animation)
    if (evt && evt.type === 'placement:set' && evt.placement && evt.placement.truckId === getTruckId()) {
      pulse(evt.placement.itemId);
    }
    if (popup && evt && /^(placement:|item:|truck:|state:)/.test(evt.type)) closeStackPopup(); // stale
    draw();
  });
  // Repaint when the pane is resized (window / layout changes) — bitmap re-fits.
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  if (ro) ro.observe(canvas);
  draw();

  // startDragFromStaging: staging tiles call this on pointerdown to place a piece.
  // redraw: app calls this when a view-only setting changes (e.g. grid step).
  // destroy: unwire everything (used when a trailer view is removed).
  function destroy() {
    unsub(); if (ro) ro.disconnect();
    if (rafId && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
    closeStackPopup();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('pointermove', onWinMove);
  }
  return {
    startDragFromStaging: (itemId, ev) => beginDrag(itemId, 0, false, ev),
    // Begin a ghost for a piece being moved (possibly from another trailer). fromPlacement is
    // false so THIS canvas never returns it to staging — the coordinator does that once if the
    // piece lands on no trailer. onCommit fires if it lands here.
    beginMove: (itemId, ev, onCommit) => beginDrag(itemId, state.placements.get(itemId)?.rot ?? 0, false, ev, { isMove: true, onCommit, tipped: state.placements.get(itemId)?.tipped || false }),
    // Begin a group ghost for a box-selection being moved (possibly onto another trailer). Same
    // isMove contract as beginMove: this canvas never returns pieces to staging itself.
    beginGroupMove: (members, ev, onCommit, onReject, grab) => beginGroupMove(members, ev, onCommit, onReject, grab),
    // Begin a ghost for a LOADED PALLET being dragged from the staging box. A synthetic footprint
    // item drives the same footprint ghost + slot suggestions as any piece; on drop over a deck,
    // onDrop(truckId, {x,y}) loads it there (the caller materialises the real slab). isMove ⇒ this
    // canvas never returns anything to staging (nothing was placed).
    startPalletDrag: (pallet, ev, onDrop, onCommit) => {
      // Ghost the pallet's TRUE extent (deck ∪ overhanging cartons), not the catalog deck size, so
      // what you see while dragging is the space the unit will really take (core/envelope.js).
      const ce = containerEnvelope(pallet.id);
      const previewItem = { id: '__pallet_preview__', description: pallet.label, l: ce?.env.w ?? pallet.l, w: ce?.env.d ?? pallet.w, h: ce?.height ?? (pallet.deck || 1), weight: pallet.palletWeight || 0, kind: 'pallet', bearsLoad: true, canBeStacked: false };
      beginDrag('__pallet_preview__', 0, false, ev, { previewItem, palletDrop: onDrop, isMove: true, onCommit });
    },
    // --- rapid placement: place-mode drives these. placingAim returns whether the ghost is over
    // THIS canvas (place-mode routes W/S to the hovered one). placingStep = W/S; placingClear wipes.
    placingAim: (spec, clientX, clientY) => placingAim(spec, clientX, clientY),
    placingStep: (dir) => placingStep(dir),
    placingClear: () => placingClear(),
    redraw: draw, destroy,
  };
}
