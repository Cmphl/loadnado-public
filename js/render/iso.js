// render/iso.js — isometric READ-ONLY view, live-linked to the same placements.
// No editing here (iso hit-testing is ambiguous by construction — deferred to v2).
// Redraws on every state emit so it can never disagree with the 2D pane. Reads the
// SAME placements/geometry as canvas2d; it just projects them. No domain logic.

import { toIso, footprint, rotateRectCW, rotatePointCW, vantageTruck } from '../core/geometry.js';
import { isoTextureMap } from './hatch-spec.js';
import { assignLetters, subIsInformative } from '../core/letters.js';
import { painterOrder } from '../core/iso-order.js';
import { state, subscribe, manifestForTruck } from '../core/state.js';
import { isPallet, palletLook } from '../core/pallets.js';
import { fieldValue } from '../core/labels.js';

const PAD = 16;
// Texture tile period, in inches of CARGO — anchored to the freight, not to the render (see
// faceTexture). Scaled to the equipment rather than fixed, because "9 inches" is right for a 92"
// trailer and far too coarse for a 48" pallet: a 16" carton then shows one stripe per face and the
// texture stops carrying anything. Derived from the deck width so it is constant across a whole
// load — which is what keeps two pieces of one group tiling identically — and still independent of
// canvas size, zoom and vantage.
// On-face code size tiers, in CSS px before uiScale. Below MIN_CODE_PX a capital is no longer
// legible after greyscale and compression, so the piece goes to a callout card instead; below
// MIN_PAIR_PX the superscript stops being a distinct glyph and only the capital is drawn.
// Both measured against the real 36-piece container, at pane and at print scale.
const DECK_H = 50;          // in — deck height above the ground (53' van); sets how far the
                            // running gear hangs below z=0, and therefore the vertical reserve.
const MIN_CODE_PX = 9;
const MIN_PAIR_PX = 15;
const texturePeriod = (truck) => Math.max(3, Math.min(12, (truck?.w || 92) / 10));
const NEUTRAL = '#8896a6';
const WALL = '59,110,165'; // trailer envelope tint (rgb)

// The truck rotated for a vantage: at odd quarter-turns the box's l/w swap, so the whole envelope
// (walls, floor, grid) turns with the pieces.
// vantageTruck now lives in core/geometry.js — the band axis and the footprint helpers need it too.
// Flatbed is open-top: no roof, so scale to the ACTUAL load height (tall freight isn't clipped),
// with a small floor so an empty deck still reads. Everything else uses its interior height.
/**
 * What runs under this piece of equipment, in world inches — READ OFF THE EQUIPMENT, not assumed.
 *
 * The first version hardcoded a 53' van: a tandem bogie 46"/98" from the tail and a pair of landing
 * gear legs. A 26' box truck has neither. It is a rigid truck — ONE drive axle at the back and a CAB
 * holding the front up — and core/equipment.js has always said so: `axles` carries each group's x,
 * span and count, `supports` puts the steer axle at a NEGATIVE x (ahead of the box), and `kingpin` is
 * null exactly when there is no fifth wheel for a tractor to sit under.
 *
 * So the drawing asks those fields instead of inferring from the length. A trailer keeps its tandem
 * and its legs; a rigid truck gets a single axle and a cab; equipment with no axle data at all falls
 * back to a tandem near the tail, which is the shape most of the catalogue has.
 */
function runningGear(tr) {
  const Ln = tr.l;
  const isRigid = tr.kingpin == null;                       // no fifth wheel -> it drives itself
  const deck = isRigid ? 48 : 50;                           // a rigid truck's deck sits a little lower
  const groups = (tr.axles && tr.axles.length ? tr.axles : [{ x: Ln - 72, span: 49, count: 2 }])
    .filter((a) => Number.isFinite(a.x))
    .map((a) => {
      const n = Math.max(1, a.count || 1), span = a.span || 0;
      // A pair straddles the group's x by its span; a single axle sits on it.
      const at = Array.from({ length: n }, (_, i) => a.x + (i - (n - 1) / 2) * span);
      return { at, dual: true };                            // every load axle here runs duals
    });
  const steer = (tr.supports || []).find((sp) => sp.x < 0);
  // The cab spans from a little ahead of the steer axle to just short of the box front.
  // Understated on purpose: this is an orientation cue drawn in the same hairline as the axles, so a
  // full-height cab would read as a second crate parked at the nose. Low, short, and clearly chassis.
  const cab = isRigid && steer ? { x0: steer.x - 22, x1: -4, top: 30, steer: steer.x } : null;
  const gear = isRigid ? null : Math.min(Ln * 0.22, 130);
  const ends = [...groups.flatMap((g) => g.at), ...(cab ? [cab.x0] : []), ...(gear != null ? [gear] : [])];
  return { deck, tireR: isRigid ? 19.5 : 20.75, track: isRigid ? 30 : 33, axles: groups, gear, cab,
           groundFrom: Math.min(...ends) - 24, groundTo: Math.max(...ends) + 26 };
}

const vHeightOf = (tr) => (tr.kind === 'flatbed'
  ? Math.max(36, manifestForTruck(tr.id).reduce((mx, r) => Math.max(mx, r.placement.z + r.item.h), 0))
  : tr.h + (isPallet(tr) ? (tr.deck || 0) : 0));

/** How wide vs tall this truck PROJECTS at a given vantage, in canonical units. A caller sizing a
 *  render surface (the printable snapshot below) uses this to match the content's shape instead of
 *  guessing an aspect and letterboxing away half the page. Same formula the live layout uses. */
export function isoSpan(truck, vantage = 0) {
  if (!truck) return { x: 1, y: 1 };
  const t = vantageTruck(truck, ((vantage % 4) + 4) % 4);
  const cos = Math.cos(Math.PI / 6), sin = Math.sin(Math.PI / 6);
  return { x: (t.l + t.w) * cos, y: vHeightOf(t) + (t.l + t.w) * sin };
}

/**
 * A ONE-SHOT, print-resolution PNG of a truck's iso view — the same picture the live pane draws,
 * rendered off-screen and handed back as a data URL for a report page.
 *
 * Why a raster and not an SVG like the floor poster: the iso view is a canvas painter (gradients,
 * per-face shading, painter-ordered overdraw). Reimplementing it as SVG would be a second renderer
 * to keep in step with this one, and the two WOULD drift — which is exactly the failure the floor
 * poster and the vantage views already share a rotation helper to avoid. Snapshotting the real
 * renderer means the printed 3D view cannot disagree with what the operator saw on screen.
 *
 * Rendered large (default ~1600px wide) so it stays crisp when the printer scales it down; the
 * canvas is sized to the projected content (isoSpan) so the page isn't paying for empty margins.
 *
 * NOT trimmed to its ink. It looks like it should be — an isometric trailer is a diagonal band and
 * more than half the canvas is transparent — but the transparency is the INTERIOR of the trailer
 * envelope, whose wireframe reaches every edge of the projected box. Measured: alpha-bbox 1198x951
 * of a 1200x953 canvas. A trim pass would scan every pixel on every report render and give back
 * two pixels.
 *
 * @param {string} truckId
 * @param {{vantage?:number, width?:number, height?:number, under?:boolean, texture?:boolean}} [opts]
 * @returns {string} a data: URL, or '' if the truck is gone
 */
export function isoSnapshot(truckId, { vantage = 0, width = 1600, height = null, under = false, endLabelPx = 15, texture = false, labels = true, tier = 2, callouts = null, bandRoom = 0, ghosts = true } = {}) {
  let url = '';
  offscreenIso(truckId, { vantage, width, height, under, endLabelPx, texture, labels, tier, callouts, bandRoom, ghosts }, ({ cv }) => { url = cv.toDataURL('image/png'); });
  return url;
}

/**
 * Size a canvas to a truck's projected span, mount the REAL renderer on it off-screen, hand the
 * caller the drawn canvas, and clean up. Shared by the printable snapshot and by the identity pass,
 * so the two are guaranteed to be the same picture at the same size — which is the whole basis for
 * scanning one to place labels on the other.
 */
export function isoOffscreenSize(truck, vantage, width, height) {
  const span = isoSpan(truck, vantage);
  const w = Math.max(200, Math.round(width));
  return { w, h: Math.max(150, Math.round(height ?? (w * span.y) / span.x)) };
}

function offscreenIso(truckId, { vantage = 0, width = 1600, height = null, under = false, endLabelPx = 15, texture = false, labels = true, tier = 2, callouts = null, idFill = null, onSpot = null, bandRoom = 0, ghosts = true } = {}, use) {
  const truck = state.trucks.get(truckId);
  if (!truck) return null;
  const { w, h } = isoOffscreenSize(truck, vantage, width, height);
  // Off-screen but LAID OUT: mountIso reads clientWidth/clientHeight, which are 0 under
  // display:none. Parked far off-canvas instead, and removed before this function returns.
  const holder = document.createElement('div');
  holder.style.cssText = `position:absolute;left:-99999px;top:0;width:${w}px;height:${h}px;pointer-events:none`;
  const cv = document.createElement('canvas');
  cv.style.width = `${w}px`; cv.style.height = `${h}px`;
  holder.appendChild(cv);
  document.body.appendChild(holder);
  let iso = null, out = null;
  try {
    iso = mountIso(cv, {
      getTruckId: () => truckId, getVantage: () => vantage, getUnder: () => under,
      getEndLabelPx: () => endLabelPx, getTexture: () => texture, getLabels: () => labels, getTier: () => tier,
      getCallouts: () => callouts, getIdFill: () => idFill, getTooSmall: () => onSpot, getBandRoom: () => bandRoom, getGhosts: () => ghosts,
    });
    iso.redraw();
    out = use({ cv, iso, w, h });
  } catch (e) {
    console.error('iso offscreen render failed:', e);
  } finally {
    // destroy() in the FINALLY, not the try: mountIso subscribes to state, and a throw between
    // mounting and destroying would leave that subscription redrawing a canvas nobody can see, for
    // the rest of the session. A report renders several of these per trailer, so a leak compounds.
    try { iso?.destroy(); } catch {}
    holder.remove();
  }
  return out;
}

/**
 * IDENTITY PASS — render the same scene once more with every piece flat-filled in a unique colour,
 * then read the pixels back.
 *
 * This is the only way to answer "which pieces can actually be seen, and where". iso.js is a painter:
 * it emits three polygons per box in depth order and keeps no silhouette, hull or occlusion data, so
 * there is nothing to query. A second render costs one extra pass per view per report.
 *
 * Colours are matched EXACTLY, so antialiased edge pixels — which blend two ids into a third colour —
 * are discarded rather than misattributed. Losing a one-pixel rim costs nothing here; both outputs
 * are areas and extremes.
 *
 * @returns {{mask:Int16Array, mw:number, mh:number, scale:number, w:number, h:number,
 *            visible:number[], rows:Array, projector:Object}}
 */
export function isoIdentityPass(truckId, { vantage = 0, width = 1600, height = null, under = false, endLabelPx = 15, tier = 2, bandRoom = 0 } = {}) {
  const rows = manifestForTruck(truckId);
  const byKey = new Map(), byId = new Map(), css = [];
  rows.forEach((r, i) => {
    // Spread through the cube so a blend of two ids is very unlikely to land on a third.
    const c = [((i * 37) % 251) + 2, ((i * 89) % 251) + 2, ((i * 151) % 251) + 2];
    byKey.set((c[0] << 16) | (c[1] << 8) | c[2], i);
    byId.set(r.item.id, i);
    css.push(`rgb(${c[0]},${c[1]},${c[2]})`);
  });
  const idFill = (r) => (byId.has(r.item.id) ? css[byId.get(r.item.id)] : null);
  const spots = new Map();
  return offscreenIso(truckId, { vantage, width, height, under, endLabelPx, tier, idFill, bandRoom, onSpot: (sp) => spots.set(sp.id, sp) }, ({ cv, iso, w, h }) => {
    const px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const scale = cv.width / w;
    const mask = new Int16Array(cv.width * cv.height).fill(-1);
    const area = rows.map(() => 0);
    for (let p = 0, q = 0; p < px.length; p += 4, q++) {
      if (px[p + 3] < 250) continue;
      const i = byKey.get((px[p] << 16) | (px[p + 1] << 8) | px[p + 2]);
      if (i === undefined) continue;
      mask[q] = i; area[i]++;
    }
    return { mask, mw: cv.width, mh: cv.height, scale, w, h, rows,
      visible: area.map((a) => a / (scale * scale)), projector: iso.projector(),
      // Where each piece's on-face code WOULD go and how big — reported by the same pass, so the
      // planner compares code geometry against the very buffer that says what is visible.
      spots, codeKey: iso.codeKey() };
  });
}

/** @param {HTMLCanvasElement} canvas @param {{getTruckId:()=>string|null, getSpotGroup?:()=>string|null, getAbsScale?:()=>boolean, getVantage?:()=>number, getUnder?:()=>boolean}} opts
 *  getVantage: 0..3 quarter-turns CW — which corner the camera looks from (0 = default, nose upper-left).
 *  getUnder: draw the wireframe axle/wheel undercarriage (expanded view only; too fine for the tiny panes).
 *  getIdFill: (row) => css colour. IDENTITY-BUFFER mode — paint every piece as a flat unique colour
 *    and nothing else, so the caller can scan the pixels back and learn which pieces are actually
 *    visible and where. The iso view computes no silhouette or hull of its own (it is a painter, not
 *    a scene graph), so a second render is the only way to answer "can this piece be seen".
 *  getTooSmall: () => (itemId) => void. Called for every piece whose face cannot hold even a
 *    capital, so the caller can plan a callout card for exactly that set.
 *  getCallouts: () => a plan from render/iso-callouts.js — numbered badges, leader lines, and ghost
 *    outlines for pieces hidden from every angle. Positions are CSS px of THIS canvas, so a plan is
 *    only valid for the size it was computed at.
 *  getLabels: draw the identity code on each piece face at all. Off leaves the freight unlabelled —
 *    only reachable when colour or texture is still carrying identity (see ui/presentation.js).
 *  getTier: 1 = the group capital only, 2 = capital + sub-group letter. A CEILING, not a floor: the
 *    measured size thresholds still decide, so a face too small for the pair falls back to the
 *    capital and then to a callout card whatever this says.
 *  getTexture: paint the B&W cargo textures (render/hatch-spec.isoTextureFor). Off on screen,
 *    where hue already separates the groups and the pattern is just noise; on where colour is being
 *    spent down — the reduced-ink and black-and-white report modes.
 *  getEndLabelPx: base size of the NOSE/TAIL markers. 10 suits an on-screen pane; the printable
 *    snapshot asks for more, because on paper those two words are the first thing anyone reads off
 *    the picture and they compete with a full page of freight rather than a small tile. */
export function mountIso(canvas, { getTruckId, getSpotGroup = () => null, getAbsScale = () => false, getHighlight = () => null, getVantage = () => 0, getUnder = () => false, getEndLabelPx = () => 10, getTexture = () => false, getLabels = () => true, getTier = () => 2, getIdFill = () => null, getCallouts = () => null, getTooSmall = () => null, getBandRoom = () => 0, getGhosts = () => true }) {
  const ctx = canvas.getContext('2d');
  const truck = () => { const id = getTruckId(); return id ? state.trucks.get(id) : null; };
  const EMPTY_TEX = new Map();
  // Codes are rebuilt each draw from the manifest, so adding, moving or removing a piece re-letters
  // the load in one pass. Cheap: one sort of the rows.
  let codeKey = [];
  function codesFor(rows) {
    const prof = state.groupingProfile || {};
    const { codeOf, key } = assignLetters(rows, {
      // Same accessors core/labels.js uses, so a code and a printed label can never key off
      // different fields. The RAW item carries the provenance refs; the manifest row's item may be an
      // oriented clone.
      tier1Of: (r) => fieldValue('group', state.items.get(r.placement.itemId) || r.item, r.group),
      tier2Of: (r) => fieldValue('subgroup', state.items.get(r.placement.itemId) || r.item, r.group),
      tier1Enabled: prof.tier1Enabled !== false,
    });
    codeKey = key;
    // A sub-group letter that is the same on every piece of its group says nothing; drop it rather
    // than spend a glyph and a size tier on it.
    for (const [, c] of codeOf) c.showSup = !!c.s && subIsInformative(key, c.g);
    return codeOf;
  }
  let texMap = EMPTY_TEX;   // groupId -> texture, rebuilt each draw from manifest order

  // --- zoom + pan (read-only). OFF by default: the view is a clean fit (no accidental
  // scroll-zoom). A toggle turns on wheel-zoom + hand-drag pan and reveals ＋/－/reset. ---
  let zoom = 1, panX = 0, panY = 0, zoomOn = false;
  const clampZoom = (z) => Math.max(1, Math.min(5, z));
  function setZoom(z, fx, fy) { // zoom about a focal screen point (fx,fy), default centre
    if (!zoomOn) return;
    const nz = clampZoom(z); if (nz === zoom) return;
    const cw = canvas.clientWidth || 1, ch = canvas.clientHeight || 1;
    fx = fx ?? cw / 2; fy = fy ?? ch / 2;
    panX = fx - (fx - panX) * (nz / zoom);
    panY = fy - (fy - panY) * (nz / zoom);
    zoom = nz;
    if (zoom === 1) { panX = 0; panY = 0; }
    draw();
  }
  const ctrls = document.createElement('div');
  ctrls.className = 'iso-zoom';
  ctrls.innerHTML = '<button type="button" data-z="toggle" title="Toggle zoom / pan">🔍</button>'
    + '<button type="button" data-z="in" title="Zoom in" hidden>＋</button>'
    + '<button type="button" data-z="out" title="Zoom out" hidden>－</button>'
    + '<button type="button" data-z="reset" title="Reset view" hidden>⤢</button>';
  const zBtns = () => ctrls.querySelectorAll('[data-z="in"],[data-z="out"],[data-z="reset"]');
  const onCtrl = (e) => {
    const z = e.target?.dataset?.z; if (!z) return;
    e.stopPropagation(); e.preventDefault();
    if (z === 'toggle') {
      zoomOn = !zoomOn;
      ctrls.querySelector('[data-z="toggle"]').classList.toggle('on', zoomOn);
      zBtns().forEach((btn) => { btn.hidden = !zoomOn; });
      if (!zoomOn) { zoom = 1; panX = 0; panY = 0; } // reset to the clean fit view
      draw();
    } else if (z === 'in') setZoom(zoom * 1.35);
    else if (z === 'out') setZoom(zoom / 1.35);
    else { zoom = 1; panX = 0; panY = 0; draw(); }
  };
  ctrls.addEventListener('click', onCtrl);
  if (canvas.parentElement) canvas.parentElement.appendChild(ctrls);

  // hand-drag to pan; wheel to zoom toward the cursor — only while zoom is toggled on.
  let panning = null;
  const onDown = (e) => { if (!zoomOn) return; panning = { x: e.clientX, y: e.clientY, moved: false }; canvas.style.cursor = 'grabbing'; };
  const onPanMove = (e) => {
    if (!panning) return;
    panX += e.clientX - panning.x; panY += e.clientY - panning.y;
    panning.x = e.clientX; panning.y = e.clientY; panning.moved = true;
    draw();
  };
  const onUp = (e) => { if (panning?.moved) { e.stopPropagation(); } panning = null; canvas.style.cursor = ''; };
  const onWheel = (e) => { if (!zoomOn) return; e.preventDefault(); const r = canvas.getBoundingClientRect();
    setZoom(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12), e.clientX - r.left, e.clientY - r.top); };
  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onPanMove);
  window.addEventListener('pointerup', onUp, true);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  /** How much to scale things drawn in FIXED pixel sizes — labels, hairlines, arrowheads.
   *
   *  Everything derived from the truck's geometry scales with the canvas automatically; text and
   *  stroke widths do not, because they're specified in CSS px. That's invisible while the only
   *  surface is the on-screen pane, and glaring the moment the same view is rendered three times
   *  larger for print: the trailer fills the sheet and its labels stay 10px, which on paper is
   *  about a millimetre tall. Tie them to the render surface instead, with 620px (a typical pane)
   *  as 1×, so a label that reads on screen also reads on paper.
   *  Capped so a very wide canvas doesn't end up with labels bigger than the freight. */
  const uiScale = () => {
    const cw = canvas.clientWidth || canvas.width || 620;
    return Math.max(1, Math.min(3.5, cw / 620));
  };

  // DPR-aware fit: bitmap = CSS box × dpr, draw in CSS px. (Read-only pane, so no
  // pointer mapping to preserve — this is purely for responsiveness + crispness.)
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
    const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cw, ch };
  }

  // Fit the whole crate volume (l×w×h) into the canvas (CSS px). In absolute mode the scale
  // is set by the LARGEST trailer's projected span, so smaller trailers render smaller and
  // identical cargo is the same size across trucks.
  function layout() {
    const t0 = truck(); if (!t0) return null;
    const k = ((getVantage() % 4) + 4) % 4;
    const t = vantageTruck(t0, k);
    const cos = Math.cos(Math.PI / 6), sin = Math.sin(Math.PI / 6);
    // Pallet decks extend below the floor (z<0), so their vertical span includes the deck — see
    // vHeightOf. isoSpan() shares this exact formula so a snapshot canvas matches the live fit.
    const vHeight = vHeightOf;
    const span = (tr) => ({ x: (tr.l + tr.w) * cos, y: vHeight(tr) + (tr.l + tr.w) * sin });
    const s = span(t);
    const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
    let refX = s.x, refY = s.y;
    if (getAbsScale()) { for (const tr of state.trucks.values()) { const sp = span(tr); refX = Math.max(refX, sp.x); refY = Math.max(refY, sp.y); } }
    if (getUnder()) {
      refY += DECK_H + 4;                       // room below the deck for the running gear (z<0)
      // A rigid truck's cab reaches ahead of the nose. Which screen edge that lands on depends on the
      // vantage, so reserve on BOTH axes instead of working out which — that reasoning is exactly what
      // vantageTruck's l/w swap has broken three times before.
      const nose = t0.kingpin == null ? 70 : 0;
      if (nose) { refX += 2 * nose * cos; refY += 2 * nose * sin; }
    }
    // Room for the NOSE / TAIL markers, which sit OUTSIDE the floor edge. PAD was tuned for a 10px
    // label, so ask for extra only to the extent the label EXCEEDS that — which makes this exactly
    // PAD again on the panes (their marker is still 10px) and widens it only where the report asks
    // for a big one. Without it the big words ran off both ends.
    const pad = PAD + Math.max(0, getEndLabelPx() * uiScale() - 10) + getBandRoom() * uiScale();
    const scale = Math.min((cw - 2 * pad) / refX, (ch - 2 * pad) / refY);
    const noseRoom = (getUnder() && t0.kingpin == null) ? 70 : 0;
    const ox = pad + (t.w + noseRoom) * cos * scale;
    const oy = pad + (t.kind === 'flatbed' ? vHeight(t) : t.h) * scale + noseRoom * sin * scale;
    return { t, t0, k, scale, ox, oy };
  }
  const P = (L, x, y, z) => { const p = toIso(x, y, z, L.scale); return { x: L.ox + p.sx, y: L.oy + p.sy }; };

  function path(pts, close) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    if (close) ctx.closePath();
  }
  function poly(pts, fill, stroke, lw = 1) {
    path(pts, true);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
  }

  // Gradient outline of the trailer walls on the nose (x=0) and far side (y=0),
  // drawn behind the cargo — the "envelope" look.
  function drawWalls(L) {
    const { t } = L;
    const topY = P(L, 0, 0, t.h).y, botY = P(L, t.l, t.w, 0).y;
    const fill = ctx.createLinearGradient(0, topY, 0, botY);
    fill.addColorStop(0, `rgba(${WALL},0.12)`); fill.addColorStop(1, `rgba(${WALL},0)`);
    const line = ctx.createLinearGradient(0, topY, 0, botY);
    line.addColorStop(0, `rgba(${WALL},0.6)`); line.addColorStop(1, `rgba(${WALL},0.08)`);

    const nose = [P(L, 0, 0, 0), P(L, 0, t.w, 0), P(L, 0, t.w, t.h), P(L, 0, 0, t.h)];
    const side = [P(L, 0, 0, 0), P(L, t.l, 0, 0), P(L, t.l, 0, t.h), P(L, 0, 0, t.h)];
    poly(nose, fill, null); poly(side, fill, null);
    poly(nose, null, line, 1.5); poly(side, null, line, 1.5);
    // roof-line hints along the two top back edges
    ctx.strokeStyle = line; ctx.lineWidth = 1.5;
    path([P(L, 0, 0, t.h), P(L, t.l, 0, t.h)]); ctx.stroke();
    path([P(L, 0, 0, t.h), P(L, 0, t.w, t.h)]); ctx.stroke();
    // foot tick marks up the back corner post (every 12in of the real interior height)
    ctx.strokeStyle = `rgba(${WALL},0.4)`; ctx.lineWidth = 1;
    for (let z = 12; z < t.h - 0.1; z += 12) {
      const a = P(L, 0, 0, z);
      path([a, P(L, 8, 0, z)]); ctx.stroke(); // tick along the side wall
      path([a, P(L, 0, 8, z)]); ctx.stroke(); // tick along the nose wall
    }
  }

  // Cargo texture, painted in the FACE'S OWN PLANE.
  //
  // The tile period is in CARGO INCHES, not screen pixels. That is what makes the texture a property
  // of the freight rather than of the render: it scales with canvas size, print resolution and zoom
  // for free, and two pieces of the same group tile identically wherever they sit. The cost is that a
  // face narrower than about two periods shows one stripe or none — a 25" pipe end is nearly flat —
  // which is another reason the set is four bold patterns and not ten subtle ones.
  //
  // The geometry is built in the face's OWN RECTANGLE, in inches, and only then mapped to the
  // projected parallelogram. That distinction is the whole correctness of this function. A box face
  // is a rectangle in the world; the iso view shears it. Laying the pattern out on the sheared unit
  // square instead makes the angle depend on the face's aspect ratio, so on a wide, short face — a
  // 94x49 solar panel, say — a "45 degree" line comes out about 26 degrees off the long edge and the
  // texture goes back to camouflaging the very boundary it is supposed to leave alone. Built in
  // inches, a diagonal is 45 degrees to both edges on every face, whatever its shape.
  //
  // Strokes are issued in SCREEN space with the endpoints mapped by hand, rather than under
  // ctx.transform, because the face transform is both sheared and anisotropic: a stroked line under
  // it comes out elliptical, varying in weight with direction.
  function faceTexture(pts, kind, faceHex, inPerPx, u, periodIn) {
    if (!kind) return;
    const p0 = pts[0], p1 = pts[1], p3 = pts[3];
    const ux = p1.x - p0.x, uy = p1.y - p0.y, vx = p3.x - p0.x, vy = p3.y - p0.y;
    const uLen = Math.hypot(ux, uy), vLen = Math.hypot(vx, vy);
    if (uLen < 6 || vLen < 6) return;                    // too small on screen to carry anything
    const uIn = uLen * inPerPx, vIn = vLen * inPerPx;    // the face's true size, in inches
    const S = (X, Y) => { const a = X / uIn, b = Y / vIn; return { x: p0.x + a * ux + b * vx, y: p0.y + a * uy + b * vy }; };
    ctx.save();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath(); ctx.clip();
    const ink = hatchInk(faceHex);
    ctx.strokeStyle = ink; ctx.fillStyle = ink;

    if (kind === 'dots') {
      const r = 1.9 * u;
      for (let X = periodIn / 2; X < uIn; X += periodIn) {
        for (let Y = periodIn / 2; Y < vIn; Y += periodIn) {
          const q = S(X, Y); ctx.beginPath(); ctx.arc(q.x, q.y, r, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.restore(); return;
    }

    ctx.lineWidth = 1.15 * u; ctx.lineCap = 'butt';
    const STEP = periodIn * Math.SQRT2;                  // perpendicular spacing -> intercept spacing
    ctx.beginPath();
    // "\" family: X - Y = c, clipped to the face rectangle.
    if (kind !== 'diagback') {
      for (let c = -vIn + STEP; c < uIn; c += STEP) {
        const x0 = Math.max(0, c), x1 = Math.min(uIn, c + vIn);
        if (x1 - x0 < 0.01) continue;
        const A = S(x0, x0 - c), B = S(x1, x1 - c);
        ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y);
      }
    }
    // "/" family: X + Y = c.
    if (kind === 'diagback' || kind === 'cross') {
      for (let c = STEP; c < uIn + vIn; c += STEP) {
        const x0 = Math.max(0, c - vIn), x1 = Math.min(uIn, c);
        if (x1 - x0 < 0.01) continue;
        const A = S(x0, c - x0), B = S(x1, c - x1);
        ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y);
      }
    }
    ctx.stroke(); ctx.restore();
  }

  // pz = the box's floor height (z of its underside). Stacked pieces have pz>0 and MUST
  // be drawn at their elevated z, not on the trailer floor.
  // `groupId` keys the cargo texture (see hatch-spec.isoTextureMap — keyed per truck, not per hatch name).
  function drawBox(L, px, py, fw, fd, fh, color, label, dim = false, pz = 0, covered = false, highlight = false, groupId = null, idFill = null, onTooSmall = null, suppress = null) {
    ctx.save();
    if (dim && !highlight) ctx.globalAlpha = 0.18; // 1C spotlight fade (never fade a highlighted piece)
    const z0 = pz, z1 = pz + fh;
    const top = shade(color, 0.14), right = shade(color, -0.06), front = shade(color, -0.22);
    const edge = highlight ? '#1f6feb' : (dim ? '#9aa5b3' : '#22303f');
    const ew = highlight ? 2.4 : 1.1;
    const rp = [P(L, px + fw, py, z0), P(L, px + fw, py + fd, z0), P(L, px + fw, py + fd, z1), P(L, px + fw, py, z1)];
    const fp = [P(L, px, py + fd, z0), P(L, px + fw, py + fd, z0), P(L, px + fw, py + fd, z1), P(L, px, py + fd, z1)];
    const tp = [P(L, px, py, z1), P(L, px + fw, py, z1), P(L, px + fw, py + fd, z1), P(L, px, py + fd, z1)];
    if (idFill) {
      // Identity buffer: flat fill plus a SAME-COLOUR stroke, so the antialiased seam between two
      // faces of one piece doesn't decode as a third piece when the buffer is scanned.
      for (const f of [rp, fp, tp]) poly(f, idFill, idFill, 1.2);
      // Report WHERE the on-face code would land and how big it would be, without drawing it. The
      // planner needs both — a face can be big enough for a code and still be occluded, and only the
      // buffer this pass is building can tell it apart from one that is simply too small.
      if (onTooSmall && label) onTooSmall(codeSpot(label, tp, fp, covered));
      ctx.restore(); return;
    }
    const tex = !dim && getTexture() ? (texMap.get(groupId) || null) : null;
    const inPerPx = 1 / L.scale, us = uiScale(), per = texturePeriod(L.t);
    poly(rp, right, edge, ew); faceTexture(rp, tex, right, inPerPx, us, per);
    poly(fp, front, edge, ew); faceTexture(fp, tex, front, inPerPx, us, per);
    poly(tp, top, edge, ew);   faceTexture(tp, tex, top, inPerPx, us, per);
    if (label && !dim && !(suppress && suppress.has(label.id))) {
      const spot = codeSpot(label, tp, fp, covered);
      if (spot.fs > 0) drawCode(spot);
    }
    ctx.restore();
  }

  // Plank seams on the pallet deck's top face (z=topZ): lines across the width at intervals
  // along the length, so the deck reads as individual boards rather than a solid slab.
  function drawDeckBoards(L, t, look, topZ) {
    const n = Math.max(3, look.boards);
    const gap = t.l / n;
    ctx.save(); ctx.strokeStyle = look.edge; ctx.lineWidth = 1.4;
    for (let i = 1; i < n; i++) { const x = i * gap; path([P(L, x, 0, topZ), P(L, x, t.w, topZ)]); ctx.stroke(); }
    ctx.restore();
  }

  // "This way up" arrow on a carton's front face: UPRIGHT → a green arrow pointing to the sky;
  // TIPPED → an amber arrow lying sideways (the carton's intended top now faces out). Drawn with
  // a white halo so it reads over any box colour. Skipped on spotlight-dimmed pieces.
  function drawUpArrow(L, px, py, fw, fd, fh, pz, tipped, dim) {
    const fy = py + fd; // front face plane (nearest the viewer)
    let a, b;
    if (!tipped) { // vertical up arrow, centred on the face
      const cx = px + fw / 2;
      a = P(L, cx, fy, pz + fh * 0.22); b = P(L, cx, fy, pz + fh * 0.8);
    } else {        // horizontal arrow (laid on its side)
      const cz = pz + fh / 2;
      a = P(L, px + fw * 0.22, fy, cz); b = P(L, px + fw * 0.8, fy, cz);
    }
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;               // arrow direction
    const ua = uiScale();
    const hx = len < 14 * ua ? len * 0.4 : 7 * ua;    // arrowhead size (scaled with the render surface)
    // two barbs, rotated ±32° back from the tip
    const rot = (vx, vy, ang) => { const c = Math.cos(ang), s = Math.sin(ang); return { x: vx * c - vy * s, y: vx * s + vy * c }; };
    const b1 = rot(-ux, -uy, 0.56), b2 = rot(-ux, -uy, -0.56);
    ctx.save();
    if (dim) ctx.globalAlpha = 0.25;
    for (const [col, w] of [['rgba(255,255,255,0.9)', 4.5 * ua], [tipped ? '#c9821a' : '#1f8a4c', 2 * ua]]) {
      ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.moveTo(b.x, b.y); ctx.lineTo(b.x + b1.x * hx, b.y + b1.y * hx);
      ctx.moveTo(b.x, b.y); ctx.lineTo(b.x + b2.x * hx, b.y + b2.y * hx);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Draw `label` as a sticker on a face: (a,b,c,d) is the 2×2 basis mapping text space onto
  // the face plane; (cx,cy) the face centre; availPx the usable length along the text run.
  // Shrinks the font (to a floor) to show more characters before truncating.
  // WHERE a piece's identity code goes and how big it can be — computed, never drawn.
  //
  // Split out from the drawing so the identity-buffer pass can report exactly the same geometry
  // without painting it. The callout planner needs that: a face can be plenty big for a code and
  // still be completely hidden behind the piece in front, and only the buffer can tell those apart
  // from a face that is simply too small.
  //
  // THREE SIZE TIERS, chosen by what the face can actually hold:
  //   large   capital + raised sub-group letter
  //   medium  capital alone
  //   small   nothing — the piece gets a callout card instead (render/iso-callouts.js)
  // The two thresholds are separate measurements, not one scaled: the pair needs materially more
  // WIDTH than the capital alone at the same height, and the band where a capital still reads but
  // the pair does not is real and common on a loaded trailer.
  //
  // Both face extents matter. The old group-name sticker measured width only, which let a long,
  // shallow face take a label that then overflowed its height.
  function codeSpot(label, tp, fp, covered) {
    const cos = Math.cos(Math.PI / 6), sin = Math.sin(Math.PI / 6), u = uiScale();
    const xLenPx = Math.hypot(tp[1].x - tp[0].x, tp[1].y - tp[0].y); // face extent along +x
    const yLenPx = Math.hypot(tp[2].x - tp[1].x, tp[2].y - tp[1].y); // top-face extent along +y
    const frontH = Math.hypot(fp[3].x - fp[0].x, fp[3].y - fp[0].y); // front-face height (z)
    const onFront = covered && frontH > 10;
    const availW = xLenPx, availH = onFront ? frontH : yLenPx;
    const m = onFront
      ? { cx: (fp[0].x + fp[2].x) / 2, cy: (fp[0].y + fp[2].y) / 2, a: cos, b: sin, c: 0, d: 1 }
      : { cx: (tp[0].x + tp[2].x) / 2, cy: (tp[0].y + tp[2].y) / 2, a: cos, b: sin, c: -cos, d: sin };
    const pad = 3 * u;
    // "As large as the face allows" — the size is driven by the face, not by a fixed base. Capped so
    // a full-length pallet slab doesn't get an absurd letter.
    let fs = Math.min((availW - 2 * pad) * 0.72, (availH - 2 * pad) * 0.86, 84 * u);
    if (!(fs >= MIN_CODE_PX * u)) fs = 0;                       // small tier
    let sup = '';
    if (fs && label.sup) {
      ctx.save();
      ctx.font = `700 ${fs.toFixed(1)}px system-ui`;
      const capW = ctx.measureText(label.code).width;
      ctx.font = `700 ${(fs * 0.52).toFixed(1)}px system-ui`;
      const supW = ctx.measureText(label.sup).width;
      ctx.restore();
      if (capW + supW * 1.1 <= availW - 2 * pad && fs >= MIN_PAIR_PX * u) sup = label.sup;
    }
    // `sup` is what will actually be DRAWN here; `subCode` is the letter the piece was assigned.
    // They differ on a face too small for the pair — and a callout card for that piece still wants
    // the assigned letter, because the card has room the face didn't.
    return { id: label.id, code: label.code, sup, subCode: label.sup, fs, availW, availH, ...m,
             tier: !fs ? 'small' : sup ? 'large' : 'medium' };
  }

  // Paint a computed code onto its face: sheared exactly as the group-name sticker was — same
  // transform, same white halo — but two glyphs instead of a word, so it can be drawn several times
  // larger and read without a lookup.
  function drawCode(sp) {
    const u = uiScale();
    ctx.save();
    ctx.transform(sp.a, sp.b, sp.c, sp.d, sp.cx, sp.cy);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const paint = (t, x, y, size) => {
      ctx.font = `700 ${size.toFixed(1)}px system-ui`;
      ctx.lineWidth = Math.max(2 * u, size * 0.22);
      ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.strokeText(t, x, y);
      ctx.fillStyle = '#14202c'; ctx.fillText(t, x, y);
    };
    if (sp.sup) {
      ctx.font = `700 ${sp.fs.toFixed(1)}px system-ui`;
      const capW = ctx.measureText(sp.code).width;
      const supFs = sp.fs * 0.52;
      ctx.font = `700 ${supFs.toFixed(1)}px system-ui`;
      const supW = ctx.measureText(sp.sup).width;
      paint(sp.code, -supW * 0.55, 0, sp.fs);
      paint(sp.sup, capW / 2 - supW * 0.05, -sp.fs * 0.30, supFs);
    } else {
      paint(sp.code, 0, 0, sp.fs);
    }
    ctx.restore();
  }

  // NOSE / TAIL marker at the physical end face, following the vantage. Placed just outside the
  // end-face floor edge and angled PARALLEL to that edge (not across it), so it reads like a label
  // on the trailer's end rather than an arrow shooting away from it.
  function endMarker(L, text, atNose) {
    const { t0, k } = L;
    const lx = atNose ? 0 : t0.l;
    const a0 = rotatePointCW(lx, 0, k, t0.l, t0.w), b0 = rotatePointCW(lx, t0.w, k, t0.l, t0.w);
    const A = P(L, a0.x, a0.y, 0), B = P(L, b0.x, b0.y, 0);       // the end-face floor edge, on screen
    const c0 = rotatePointCW(t0.l / 2, t0.w / 2, k, t0.l, t0.w);
    const C = P(L, c0.x, c0.y, 0);                                 // deck centre, to push the label outward
    const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
    let ox = mx - C.x, oy = my - C.y; const on = Math.hypot(ox, oy) || 1; ox /= on; oy /= on;
    let ang = Math.atan2(B.y - A.y, B.x - A.x);
    if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI;   // never upside-down
    // Size comes from the caller (getEndLabelPx): the report asks for a large marker because on a
    // printed sheet "which end is which" is the first thing anyone reads and it competes with a
    // full page of freight; the on-screen panes keep the small one, which is right for a tile.
    // Either way it's multiplied by the surface scale, so it grows with the render size.
    const u = uiScale(), base = getEndLabelPx();
    ctx.save();
    ctx.translate(mx + ox * (base + 7) * u * 0.7, my + oy * (base + 7) * u * 0.7); ctx.rotate(ang);
    ctx.font = `bold ${Math.round(base * u)}px system-ui`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${(base * 0.08 * u).toFixed(1)}px`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = base * 0.27 * u; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.strokeText(text, 0, 0);
    ctx.fillStyle = '#5a6675'; ctx.fillText(text, 0, 0);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.restore();
  }

  // Wireframe axles + wheels + landing gear beneath the deck (z<0) — an orientation cue that rotates
  // with the vantage. World coords → rotatePointCW → project, so the bogie stays at the physical tail
  // and the landing gear at the physical nose from every corner. Expanded view only (getUnder()).
  function drawUnder(L) {
    const { t0, k } = L, Ln = t0.l, W = t0.w;
    const wp = (x, y) => { const r = rotatePointCW(x, y, k, Ln, W); return { x: r.x, y: r.y }; };
    const seg = (x1, y1, z1, x2, y2, z2) => { const a = wp(x1, y1), b = wp(x2, y2); path([P(L, a.x, a.y, z1), P(L, b.x, b.y, z2)]); ctx.stroke(); };
    const u = uiScale(), s = L.scale;
    const g = runningGear(t0);
    const TIRE_R = g.tireR, DECK = g.deck, AXLE_Z = -(DECK - TIRE_R), DUAL = 13, TRACK = g.track;
    ctx.save(); ctx.strokeStyle = 'rgba(46,63,88,1)'; ctx.lineWidth = 1.9 * u; ctx.lineCap = 'round';
    // A wheel is a true disc in the x-z plane; under this projection that is an affine image of a
    // circle, so set the transform from the two basis vectors and draw an honest arc.
    const COS30 = Math.cos(Math.PI / 6), SIN30 = Math.sin(Math.PI / 6);
    const disc = (cx, cy, cz, r, fill) => {
      const c = wp(cx, cy), o = P(L, c.x, c.y, cz);
      // +x in world -> screen (cos30, sin30)*s ; +z -> (0,-1)*s. At odd quarter turns the wheel's
      // roll axis turns with the truck, so use the ROTATED x direction.
      const ex = (k % 2 === 0) ? { x: COS30 * s, y: SIN30 * s } : { x: -COS30 * s, y: SIN30 * s };
      ctx.save();
      ctx.transform(ex.x, ex.y, 0, -s, o.x, o.y);
      ctx.beginPath(); ctx.arc(0, 0, r, 0, 7);
      ctx.restore();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.stroke();
    };
    const axleAt = (ax, dual) => {
      const half = TRACK + (dual ? DUAL : 0);
      seg(ax, W / 2 - half, AXLE_Z, ax, W / 2 + half, AXLE_Z);                   // axle beam
      for (const side of [-1, 1]) {
        const hub = W / 2 + side * TRACK;
        seg(ax, hub, 0, ax, hub, AXLE_Z);                                        // spring hanger
        for (const d of dual ? [-DUAL / 2, DUAL / 2] : [0]) {
          disc(ax, hub + d, AXLE_Z, TIRE_R, 'rgba(86,105,134,0.34)');            // tyre
          disc(ax, hub + d, AXLE_Z, TIRE_R * 0.46, null);                        // rim
        }
      }
    };
    for (const grp of g.axles) {
      for (const ax of grp.at) axleAt(ax, grp.dual);
      // Slider subframe rails joining a pair, so a bogie reads as one assembly rather than two axles.
      if (grp.at.length > 1) for (const side of [-1, 1]) {
        seg(grp.at[0], W / 2 + side * TRACK, AXLE_Z + 9, grp.at[grp.at.length - 1], W / 2 + side * TRACK, AXLE_Z + 9);
      }
    }
    if (g.gear != null) {
      // Landing gear: two square legs on 12x10 sand shoes. Only where there IS one — a rigid truck
      // has a cab holding its nose up, not a pair of legs.
      const lg = g.gear, LEGW = 5, PAD_W = 12, PAD_D = 10, FOOT = -DECK;
      for (const side of [-1, 1]) {
        const yy = W / 2 + side * 30;
        for (const dx of [-LEGW / 2, LEGW / 2]) for (const dy of [-LEGW / 2, LEGW / 2]) seg(lg + dx, yy + dy, 0, lg + dx, yy + dy, FOOT + 2);
        const shoe = [[-PAD_W / 2, -PAD_D / 2], [PAD_W / 2, -PAD_D / 2], [PAD_W / 2, PAD_D / 2], [-PAD_W / 2, PAD_D / 2]];
        const pts = shoe.map(([dx, dy]) => { const c = wp(lg + dx, yy + dy); return P(L, c.x, c.y, FOOT); });
        path(pts, true); ctx.fillStyle = 'rgba(120,138,164,0.16)'; ctx.fill(); ctx.stroke();
        seg(lg, yy, FOOT + 2, lg, yy, FOOT);
      }
      seg(lg, W / 2 - 30, -18, lg, W / 2 + 30, -18);                             // cross-brace
    }
    if (g.cab) {
      // The cab of a rigid truck, ahead of the box, with its steer axle under it. Same hairline as the
      // axles: an orientation cue, not part of the load.
      const { x0, x1, top } = g.cab, inset = 11, y0 = inset, y1 = W - inset, zb = 0;
      const nose = x0 + (x1 - x0) * 0.30;      // where the sloped front meets the roof
      for (const y of [y0, y1]) {              // each side, as a profile: sloped front, flat roof
        seg(x0, y, zb, x0, y, top - 9);
        seg(x0, y, top - 9, nose, y, top);
        seg(nose, y, top, x1, y, top);
        seg(x1, y, zb, x1, y, top);
        seg(x0, y, zb, x1, y, zb);
      }
      for (const [zz, xx] of [[top, nose], [top, x1], [zb, x0], [zb, x1]]) seg(xx, y0, zz, xx, y1, zz);
      // Chassis rails from the cab back to the drive axle, so the cab is attached to something.
      const rear = Math.max(...g.axles.flatMap((a) => a.at));
      for (const side of [-1, 1]) seg(x1, W / 2 + side * TRACK * 0.62, -6, rear, W / 2 + side * TRACK * 0.62, -6);
      axleAt(g.cab.steer, false);
    }
    // The ground the gear stands on, so the wheels and shoes read as touching something.
    ctx.setLineDash([7 * u, 5 * u]); ctx.lineWidth = 1 * u; ctx.strokeStyle = 'rgba(46,63,88,0.42)';
    seg(g.groundFrom, W / 2, -DECK, g.groundTo, W / 2, -DECK);
    ctx.restore();
  }

  // A piece hidden from BOTH of the report's corners, drawn as a dashed hidden-line box.
  //
  // Only that set. A piece hidden here but badged in the other view is already findable — the legend
  // row says which view to look in — and ghosting it would add dashed geometry over the load for
  // nothing. Hidden in both views is the case where no picture identifies the piece at all, and on a
  // full container that is about two pieces, so the drawing stays readable.
  //
  // Drawn last and over whatever hides it, which is what a hidden-line cue has to do to exist. No
  // badge, no leader, no label: the outline is the whole cue.
  function drawGhost(L, px, py, fw, fd, fh, pz) {
    const z0 = pz, z1 = pz + fh, u = uiScale();
    ctx.save();
    const faces = [
      [P(L, px + fw, py, z0), P(L, px + fw, py + fd, z0), P(L, px + fw, py + fd, z1), P(L, px + fw, py, z1)],
      [P(L, px, py + fd, z0), P(L, px + fw, py + fd, z0), P(L, px + fw, py + fd, z1), P(L, px, py + fd, z1)],
      [P(L, px, py, z1), P(L, px + fw, py, z1), P(L, px + fw, py + fd, z1), P(L, px, py + fd, z1)],
    ];
    // Halo pass first, so the dash reads over a dark face as well as a pale one.
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2.8 * u; ctx.setLineDash([]);
    for (const f of faces) { path(f, true); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(16,26,38,0.9)';
    ctx.lineWidth = 1.35 * u;
    ctx.setLineDash([5 * u, 3.5 * u]);
    for (const f of faces) { path(f, true); ctx.stroke(); }
    ctx.restore();
  }

  // Callout CARDS and their leaders, for the pieces whose own face is too small to carry a code or
  // whose code is hidden behind the piece in front.
  //
  // The card carries the LABEL, not a bare number: the same letter + sub-group + name a reader sees
  // on every other face, so it needs no lookup either. That is the whole point of the change — a
  // numbered badge only works with an index, and an index is a second step no load planner takes.
  //
  // B&W-safe by construction: dark text in a white box, solid leaders, no colour carrying meaning.
  // Drawn OUTSIDE the zoom/pan transform, in canvas CSS pixels, because the plan was computed for
  // this canvas at this size — see render/iso-callouts.js.
  // The four cargo textures, drawn into a small square for the card's swatch. Same names, same
  // directions as faceTexture, so the chip and the box it points at read as one thing.
  function swatchTexture(x0, y0, sz, kind) {
    const step = sz / 3.2;
    ctx.beginPath();
    if (kind === 'dots') {
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      for (let a = step / 2; a < sz; a += step) for (let b = step / 2; b < sz; b += step) {
        ctx.moveTo(x0 + a + sz * 0.07, y0 + b); ctx.arc(x0 + a, y0 + b, sz * 0.07, 0, 7);
      }
      ctx.fill(); return;
    }
    const dirs = kind === 'cross' ? [1, -1] : kind === 'diagback' ? [-1] : [1];
    for (const d of dirs) for (let a = -sz; a < sz * 2; a += step) {
      ctx.moveTo(x0 + a, y0 + (d > 0 ? 0 : sz)); ctx.lineTo(x0 + a + sz, y0 + (d > 0 ? sz : 0));
    }
    ctx.stroke();
  }

  function drawCalloutPlan(plan) {
    const u = uiScale(), { cw: W, ch: H } = plan.card;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = '#16232f';
    for (const L of plan.leaders) {
      // Elbow: straight out of the mass perpendicular to the band, then along the band to the slot.
      ctx.lineWidth = 1 * u;
      ctx.beginPath(); ctx.moveTo(L.ax, L.ay); ctx.lineTo(L.fx, L.fy); ctx.lineTo(L.sx, L.sy); ctx.stroke();
      ctx.beginPath(); ctx.arc(L.ax, L.ay, 1.9 * u, 0, Math.PI * 2); ctx.fillStyle = '#16232f'; ctx.fill();
    }
    // Cards last, opaque, so each one covers the tail of its own leader — no intersection maths, and
    // the line never shows through the label.
    for (const L of plan.leaders) {
      const x = L.sx - W / 2, y = L.sy - H / 2;
      const r = 3 * u;
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.arcTo(x + W, y, x + W, y + H, r); ctx.arcTo(x + W, y + H, x, y + H, r);
      ctx.arcTo(x, y + H, x, y, r); ctx.arcTo(x, y, x + W, y, r); ctx.closePath();
      ctx.fillStyle = '#fff'; ctx.fill();
      ctx.lineWidth = 1.2 * u; ctx.strokeStyle = '#16232f'; ctx.stroke();
      const codeFs = H * 0.58, nameFs = H * 0.40;
      // The card carries the piece's IDENTITY SWATCH — the same hue and the same
      // B&W texture the 3D faces are painted with, so the card IS the legend entry for that group.
      const sw = Math.round(H * 0.62), sx0 = x + 4 * u, sy0 = y + (H - sw) / 2;
      if (L.color) {
        ctx.save();
        ctx.beginPath(); ctx.rect(sx0, sy0, sw, sw); ctx.clip();
        ctx.fillStyle = L.color; ctx.fillRect(sx0, sy0, sw, sw);
        if (L.tex) { ctx.strokeStyle = 'rgba(255,255,255,0.92)'; ctx.lineWidth = Math.max(0.8, 0.9 * u); swatchTexture(sx0, sy0, sw, L.tex); }
        ctx.restore();
        ctx.strokeStyle = '#16232f'; ctx.lineWidth = 0.9 * u; ctx.strokeRect(sx0 + 0.5, sy0 + 0.5, sw - 1, sw - 1);
      }
      const cx0 = (L.color ? sx0 + sw + 4 * u : x + 5 * u);
      ctx.textAlign = 'left'; ctx.fillStyle = '#16232f';
      ctx.font = `700 ${codeFs.toFixed(1)}px system-ui`;
      const cw = ctx.measureText(L.code).width;
      ctx.fillText(L.code, cx0, y + H / 2);
      if (L.sup) {
        ctx.font = `700 ${(codeFs * 0.56).toFixed(1)}px system-ui`;
        ctx.fillText(L.sup, cx0 + cw + 0.5 * u, y + H / 2 - codeFs * 0.28);
      }
      const nx = cx0 + cw + (L.sup ? 6 * u : 4 * u);
      const room = x + W - 5 * u - nx;
      // The card writes GROUP then SUB-GROUP, because the letter pair on the face
      // is group+sub - a card that prints only the sub-group names something the code does not.
      ctx.font = `500 ${nameFs.toFixed(1)}px system-ui`;
      const wOf = (t) => ctx.measureText(t).width;
      let head = L.head || L.name || '', sub = L.sub || '';
      const sep = sub ? ' \u203a ' : '';
      while ((head.length > 1 || sub.length > 1) && wOf(head + sep + sub) > room) {
        if (sub.length > head.length && sub.length > 1) sub = sub.slice(0, -1);
        else if (head.length > 1) head = head.slice(0, -1);
        else break;
      }
      ctx.fillStyle = '#16232f'; ctx.fillText(head, nx, y + H / 2 + nameFs * 0.06);
      if (sub) {
        ctx.fillStyle = '#8695a8'; ctx.fillText(sep, nx + wOf(head), y + H / 2 + nameFs * 0.06);
        ctx.fillStyle = '#31404f'; ctx.fillText(sub, nx + wOf(head + sep), y + H / 2 + nameFs * 0.06);
      }
    }
    ctx.restore();
  }

  function draw() {
    const { cw, ch } = fit();
    const L = layout();
    ctx.clearRect(0, 0, cw, ch);
    if (!L) { ctx.fillStyle = '#6b7683'; ctx.font = '13px system-ui'; ctx.fillText('No truck to preview.', PAD, 28); return; }
    const { t } = L;
    ctx.save();
    ctx.translate(panX, panY); ctx.scale(zoom, zoom); // zoom + pan for navigation
    if (isPallet(t)) {
      // Pallet: draw the deck as a planked slab (z:-deck..0); cartons sit on its top (z=0).
      const deck = t.deck || 0;
      const look = palletLook(t);
      drawBox(L, 0, 0, t.l, t.w, deck, look.deck, null, false, -deck);
      drawDeckBoards(L, t, look, 0); // seams on the top face
    } else {
      poly([P(L, 0, 0, 0), P(L, t.l, 0, 0), P(L, t.l, t.w, 0), P(L, 0, t.w, 0)], '#f1f4f7', '#c2cad4');
      drawFloorGrid(L);
      if (t.kind !== 'flatbed') drawWalls(L); // flatbed = open deck, no walls to draw
      if (getUnder()) drawUnder(L);           // wireframe axles/wheels/landing-gear (expanded view)
      endMarker(L, 'NOSE', true);             // physical nose/tail — follow the vantage, angled along the end edge
      endMarker(L, 'TAIL', false);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    }

    const { t0, k } = L;
    const spot = getSpotGroup();
    const hl = getHighlight();
    const all = manifestForTruck(t0.id);
    const covered = coveredSet(all); // pieces with cargo on top → label goes on the side (rotation-invariant)
    texMap = getTexture() ? isoTextureMap(all.map((r) => r.group?.id)) : EMPTY_TEX;
    // Pre-rotate the WHOLE view model — pieces AND box turn together (O5). Build synthetic rows whose
    // footprint already reflects the vantage (via the shared rotateRectCW), then reuse painterOrder +
    // drawBox + drawUpArrow completely unchanged. At k=0 this is the identity, so the small panes render
    // exactly as before.
    const synth = all.map((r) => {
      const f = footprint(r.item, r.placement.rot);
      const rr = rotateRectCW({ x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }, k, t0.l, t0.w);
      return { __r: r, item: { ...r.item, l: rr.w, w: rr.d }, placement: { ...r.placement, x: rr.x, y: rr.y, rot: 0 } };
    });
    const idOf = getIdFill();
    const plan = idOf ? null : getCallouts();
    // Identity codes: a capital per group, a raised sub-group letter within it, assigned by position
    // along the trailer (core/letters.js). Drawn on the face itself, which is what removes the
    // per-piece lookup the badge-number index used to require.
    const codes = codesFor(all);   // needed in the identity pass too — it reports code geometry
    const showLabels = getLabels(), tier2 = getTier() !== 1;
    // With the outline switched off a hidden piece simply paints normally and is
    // occluded, which is exactly the picture without the feature - not a piece silently deleted.
    const ghosts = plan && plan.ghostIds && getGhosts() ? plan.ghostIds : null;
    // A face too small even for a capital reports itself here; the callout planner asks for that set
    // so it can give exactly those pieces a card instead of leaving them anonymous.
    const sink = getTooSmall();
    // A piece that got a callout card must NOT also carry an on-face code: the card names it, and
    // drawing both puts the same identity twice on a picture that is short of room.
    const carded = plan && plan.cardedIds ? plan.cardedIds : null;
    const ghostBoxes = [];
    for (const s of painterOrder(synth)) {
      const r = s.__r, p = s.placement, group = r.group, fw = s.item.l, fd = s.item.w;
      if (ghosts && ghosts.has(r.item.id)) { ghostBoxes.push([p.x, p.y, fw, fd, r.item.h, p.z]); continue; }
      const dim = spot && group?.id !== spot;
      const color = group?.color ?? (r.item.kind === 'pallet' ? '#c8a063' : NEUTRAL);
      const c = codes ? codes.get(r.item.id) : null;
      const label = c && showLabels ? { code: c.g, sup: tier2 && c.showSup ? c.s : '', id: r.item.id } : null;
      drawBox(L, p.x, p.y, fw, fd, r.item.h, color, label, dim, p.z, covered.has(r.item.id), hl && hl.has(r.item.id), group?.id, idOf ? idOf(r) : null, sink, carded);
      // every carton carries a this-way-up arrow (upright vs tipped)
      if (r.item.kind === 'carton' && !idOf && !plan) drawUpArrow(L, p.x, p.y, fw, fd, r.item.h, p.z, !!p.tipped, dim);
    }
    for (const g of ghostBoxes) drawGhost(L, ...g);
    ctx.restore();
    if (plan) drawCalloutPlan(plan);
    // subtle boundary of the view (fixed to the canvas, outside the zoom transform)
    ctx.strokeStyle = 'rgba(90,110,140,0.20)'; ctx.lineWidth = 1;
    ctx.strokeRect(1.5, 1.5, cw - 3, ch - 3);
    // The in-canvas caption was removed — it duplicated the label under the pane and sat under the
    // Expand button. The label + pallet built-height now live in the .tv-iso-cap line (trailer-views).
    ctx.fillStyle = '#98a2b0'; ctx.font = '11px system-ui'; ctx.textAlign = 'left';
    // Flatbed: no roof limit, but flag freight taller than the DOT legal height (13'6″ total, less a
    // standard ~54″ deck ⇒ ~108″ of freight). A warning, never a hard block.
    if (t.kind === 'flatbed') {
      const top = all.reduce((mx, r) => Math.max(mx, r.placement.z + r.item.h), 0);
      const maxFreight = 162 - 54;
      if (top > maxFreight) {
        // A safety marking, so it follows the render surface like every other label here (uiScale):
        // a fixed 11px was ~1.3 mm tall on the printed sheet — present in the data, drawn on the
        // page, unreadable to the person holding it. Capped by the width it has, never by a guess.
        const msg = `⚠ freight ${Math.round(top)}″ — over ~${maxFreight}″ DOT max (13'6″ incl. deck)`, u = uiScale();
        ctx.font = `bold ${11 * u}px system-ui`;
        const room = (canvas.clientWidth || canvas.width) - 2 * PAD, wide = ctx.measureText(msg).width;
        const px = wide > room ? (11 * u * room) / wide : 11 * u;
        ctx.fillStyle = '#c0392b'; ctx.font = `bold ${px}px system-ui`; ctx.textAlign = 'left';
        ctx.fillText(msg, PAD, 4 * u + px);   // 15 at 1×, as before
      }
    }
  }

  // Subtle floor grid (1-ft-ish lines) so the deck reads as a gridded surface.
  function drawFloorGrid(L) {
    const { t } = L;
    ctx.strokeStyle = 'rgba(70,95,130,0.10)'; ctx.lineWidth = 1;
    const stepX = t.l > 300 ? 48 : 24, stepY = 24;
    for (let x = stepX; x < t.l - 0.1; x += stepX) { path([P(L, x, 0, 0), P(L, x, t.w, 0)]); ctx.stroke(); }
    for (let y = stepY; y < t.w - 0.1; y += stepY) { path([P(L, 0, y, 0), P(L, t.l, y, 0)]); ctx.stroke(); }
  }

  // itemIds that have another piece resting directly on their top face (so their top label
  // would be hidden) — drawn on a side face instead.
  function coveredSet(rows) {
    const out = new Set();
    for (const { placement: p, item } of rows) {
      const f = footprint(item, p.rot), top = p.z + item.h;
      for (const { placement: q, item: it2 } of rows) {
        if (it2.id === item.id || Math.abs(q.z - top) > 0.5) continue;
        const f2 = footprint(it2, q.rot);
        if (p.x < q.x + f2.w && p.x + f.w > q.x && p.y < q.y + f2.d && p.y + f.d > q.y) { out.add(item.id); break; }
      }
    }
    return out;
  }

  const unsub = subscribe(() => draw());
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  if (ro) ro.observe(canvas);
  draw();
  return {
    /** The live layout + projector, so callout geometry is built from the same numbers the
     *  picture is drawn with rather than a second copy of the fit math. */
    /** The identity key actually drawn in the last render: [{letter, name, subs:[{letter,name}]}].
     *  The report prints this as its legend, so the key can never disagree with the faces. */
    codeKey: () => codeKey.map((g) => ({ letter: g.letter, name: g.name, only: g.only, flat: g.flat, subs: g.subs.slice() })),
    projector: () => { const L = layout(); return L ? { L, P: (x, y, z) => P(L, x, y, z), cw: canvas.clientWidth || canvas.width, ch: canvas.clientHeight || canvas.height } : null; },
    redraw: draw,
    destroy: () => {
      unsub(); if (ro) ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onPanMove);
      window.removeEventListener('pointerup', onUp, true);
      canvas.removeEventListener('wheel', onWheel);
      ctrls.remove();
    },
  };
}

// Lighten (f>0) / darken (f<0) a #rrggbb toward white/black.
//
// Returns HEX, not `rgb(...)`, so it round-trips: the face texture derives its ink from the
// already-shaded face colour, i.e. shade(shade(c, a), b). While this returned `rgb(...)` the second
// call fell through to the NEUTRAL fallback and every group's texture came out the same constant
// grey — which looks plausible on screen and is exactly the fixed-overlay behaviour the texture is
// supposed to avoid.
function shade(hex, f) {
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/i.exec(hex);
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0x8896a6;
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (rgb) { r = +rgb[1]; g = +rgb[2]; b = +rgb[3]; }
  const c = (v) => Math.max(0, Math.min(255, Math.round(v + 255 * f)));
  const hx = (v) => c(v).toString(16).padStart(2, '0');
  return `#${hx(r)}${hx(g)}${hx(b)}`;
}

/** Relative luminance of a #rrggbb, 0..255. */
function lumaOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}

// Texture ink for a face, derived from THAT FACE'S shaded colour rather than laid over it at a fixed
// alpha — so shading and texture move together and a dark group can't lose its texture into its own
// shadow. The shift is SIGNED: a face already near black has no headroom below it, so the tiles
// LIGHTEN there instead. Measured on the palette's first colour (#b82e2e): its front face sits at
// luminance 27, where a flat -30% gives the tile a luminance gap of 16 and it disappears; signing
// the shift gives 66.
const hatchInk = (faceHex) => shade(faceHex, lumaOf(faceHex) < 110 ? 0.26 : -0.26);
