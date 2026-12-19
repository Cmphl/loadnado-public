// render/iso-callouts.js — turns the identity buffer into a callout plan the iso renderer can draw.
//
// This is the pixel half of the feature. It renders each view's identity pass, works out where each
// piece can be labelled and how a leader would get there, and hands plain numbers to
// core/callout-alloc.js, which makes the actual decisions. The split is deliberate: the rules are
// where the bugs are, and keeping them DOM-free is what lets a headless test reach them.
//
// WHY BANDS AND NOT A MARGIN COLUMN
// An iso trailer is a diagonal band across the canvas, leaving two big triangles of dead space. A
// label strip laid along the trailer's projected long axis is far longer than the canvas is tall —
// measured 17 slots per band at pane size versus about 15 for a vertical right-margin column, which
// overflowed on the busiest real load — and it costs no picture width, so the freight never has to
// shrink to pay for its own labels.
//
// THE CONSTRAINT THAT ACTUALLY BINDS
// Not capacity. A leader must not pass over another piece's drawn area: a line across the freight
// obscures the thing it points at, which is worse than no label. Assigning bands by position along
// the trailer (the obvious rule) ignores this completely and produced 12 crossings out of 14 leaders,
// because a piece whose only visible surface is its top cannot reach a band beneath it no matter
// which half of the trailer it sits in. Two things fix it, both measured:
//   - assign to the nearest band the leader can actually REACH, not to the nearest band;
//   - anchor at the piece's visible pixel nearest that band, not at its visible centroid. Same
//     ID-buffer data, same guarantee of landing on visible geometry, much shorter exit path.
// Together: zero crossings, and labelled coverage on the test container went 16 -> 20 at pane size.

import { isoIdentityPass, isoOffscreenSize } from './iso.js';
import { state } from '../core/state.js';
import { isoBandAxes, isoDepth, footprint, rotateRectCW } from '../core/geometry.js';
import { allocateCallouts, bandCapacity, MIN_VISIBLE_PX } from '../core/callout-alloc.js';
import { isoTextureMap } from './hatch-spec.js';
import { displayIdentity } from '../core/pallet-identity.js';

/** Card geometry, all render-relative — a card sized in fixed screen px prints as a smudge. */
const uiScale = (w) => Math.max(1, Math.min(3.5, w / 620));
const CARD_H = 19;         // x uiScale — card height
const CARD_W = 118;        // x uiScale — card width; the name is ellipsised into what is left
const CLEAR = 10;          // x uiScale — gap between the cargo SILHOUETTE and the band
// px (x uiScale) of empty margin the render reserves OUTSIDE the trailer so a
// band has somewhere to sit that is not on top of the load. Threaded into the layout's pad.
export const BAND_ROOM = 30;
const INSET = 3;           // x uiScale — gap between a card's edge and the canvas edge
// Slots are spaced along the band, which runs at 30 degrees, so a step of `pitch` separates two
// cards VERTICALLY by only pitch/2. Two card-heights of pitch is what guarantees they cannot touch,
// whatever the band's direction — a pitch tuned to a circular badge would let cards overlap.
const PITCH_PER_H = 2.6;

/** Screen-space geometry of one view's two bands. */
/**
 * How far the PAINTED CARGO reaches past a band's origin, along that band's
 * outward normal, in CSS px. The old code offset the band from the DECK EDGE, but a stack's top face
 * projects up and outward from that edge, so the band (and every card on it) landed on the load.
 * The identity buffer already knows exactly which pixels are cargo; ask it.
 */
function silhouetteReach(id, origins, normals) {
  const out = normals.map(() => 0);
  const { mask, mw, mh, scale } = id;
  for (let q = 0, py = 0; py < mh; py++) for (let px = 0; px < mw; px++, q++) {
    if (mask[q] < 0) continue;
    const sx = px / scale, sy = py / scale;
    for (let b = 0; b < normals.length; b++) {
      const t = (sx - origins[b].x) * normals[b].x + (sy - origins[b].y) * normals[b].y;
      if (t > out[b]) out[b] = t;
    }
  }
  return out;
}

function bandsFor(id, u) {
  const cardH = CARD_H * u, cardW = CARD_W * u;
  const pitch = PITCH_PER_H * cardH;
  const clear = cardH / 2 + CLEAR * u;
  // The inset is per-AXIS because a card is a wide rectangle, not a disc: it needs half its width
  // clear of the left and right edges and only half its height clear of the top and bottom.
  const insetX = cardW / 2 + INSET * u, insetY = cardH / 2 + INSET * u;
  const truck = id.projector.L.t;
  const ax = isoBandAxes(truck, 0);   // projector.L.t is ALREADY vantage-rotated, so no extra turn
  const out = {};
  const ends = [ax.near, ax.far].map((e) => id.projector.P(e.a.x, e.a.y, e.a.z));
  const reach = silhouetteReach(id, ends, [ax.near.n, ax.far.n]);
  for (const [j, [name, e]] of [['near', ax.near], ['far', ax.far]].entries()) {
    const a = ends[j], b = id.projector.P(e.b.x, e.b.y, e.b.z);
    const p0 = { x: a.x + e.n.x * (reach[j] + clear), y: a.y + e.n.y * (reach[j] + clear) };
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const c = clipRay(p0, ax.dir, len, insetX, insetY, id.w, id.h);
    out[name] = { p0, dir: ax.dir, n: e.n, pitch, t0: c ? c.t0 : 0, t1: c ? c.t1 : 0 };
    out[name].slots = bandCapacity(out[name]);
  }
  return { cardW, cardH, pitch, axis: ax.axis, dir: ax.dir, ...out };
}

/** Clip p0 + dir*t, t in [0,len], to the canvas inset by insetX horizontally and insetY vertically. */
function clipRay(p0, dir, len, insetX, insetY, W, H) {
  let lo = 0, hi = len;
  const slab = (p, d, min, max) => {
    if (Math.abs(d) < 1e-9) { if (p < min || p > max) { lo = 1; hi = 0; } return; }
    let a = (min - p) / d, b = (max - p) / d; if (a > b) [a, b] = [b, a];
    lo = Math.max(lo, a); hi = Math.min(hi, b);
  };
  slab(p0.x, dir.x, insetX, W - insetX); slab(p0.y, dir.y, insetY, H - insetY);
  return hi > lo ? { t0: lo, t1: hi } : null;
}

/** Does a disc of radius `rad` at (cx,cy) sit entirely on piece i's own visible pixels? */
function discFits(id, i, cx, cy, rad) {
  const s = id.scale, r = rad * s, X = cx * s, Y = cy * s;
  if (id.mask[Math.round(Y) * id.mw + Math.round(X)] !== i) return false;
  for (let a = 0; a < 12; a++) {
    const th = (a / 12) * Math.PI * 2;
    for (const k of [0.55, 1]) {
      const x = Math.round(X + Math.cos(th) * r * k), y = Math.round(Y + Math.sin(th) * r * k);
      if (x < 0 || y < 0 || x >= id.mw || y >= id.mh) return false;
      if (id.mask[y * id.mw + x] !== i) return false;
    }
  }
  return true;
}

/** Would a leader from (ax,ay) to (bx,by) pass over a DIFFERENT piece? Its own is fine. */
function crossesOther(id, i, ax, ay, bx, by) {
  const s = id.scale, n = Math.ceil(Math.hypot(bx - ax, by - ay) * s);
  for (let k = 1; k <= n; k++) {
    const x = Math.round((ax + ((bx - ax) * k) / n) * s), y = Math.round((ay + ((by - ay) * k) / n) * s);
    if (x < 0 || y < 0 || x >= id.mw || y >= id.mh) continue;
    const m = id.mask[y * id.mw + x];
    if (m >= 0 && m !== i) return true;
  }
  return false;
}

/** Per piece, its visible pixel furthest along each band's outward normal — i.e. nearest that band. */
function nearestVisible(id, normals) {
  const out = id.rows.map(() => normals.map(() => ({ v: -Infinity, x: 0, y: 0 })));
  for (let q = 0; q < id.mask.length; q++) {
    const i = id.mask[q];
    if (i < 0) continue;
    const x = (q % id.mw) / id.scale, y = ((q / id.mw) | 0) / id.scale;
    for (let d = 0; d < normals.length; d++) {
      const v = x * normals[d].x + y * normals[d].y, e = out[i][d];
      if (v > e.v) { e.v = v; e.x = x; e.y = y; }
    }
  }
  return out;
}

/**
 * Plan the callouts for a report's set of views.
 *
 * @param {string} truckId
 * @param {{vantage:number, key:string, label:string}[]} views
 * @param {{width:number, endLabelPx?:number, under?:boolean, tier?:number}} opts
 * @returns {{views:Array, legend:Array, stats:Object}|null}
 */
export function planCallouts(truckId, views, { width = 1400, endLabelPx = 15, under = false, tier = 2, bandRoom = BAND_ROOM } = {}) {
  const truck = state.trucks.get(truckId);
  if (!truck) return null;
  const u = uiScale(width);

  // The identity pass runs at the SAME tier the picture will, so "does the code fit on this face"
  // is asked of the code that will actually be drawn.
  const passes = views.map((v) => isoIdentityPass(truckId, { vantage: v.vantage, width, endLabelPx, under, tier, bandRoom }));
  if (passes.some((p) => !p)) return null;
  const rows = passes[0].rows;
  const n = rows.length;
  // The codes and the printed key come from the SAME pass that drew the faces, so a card, a face and
  // the key cannot disagree about what letter a group has.
  const codeKey = passes[0].codeKey;
  const codeOf = new Map();
  for (const [id, sp] of passes[0].spots) codeOf.set(id, { g: sp.code, s: sp.subCode, showSup: !!sp.subCode });
  // A card names the sub-group where the plan has one, else the group — the same field the face's
  // letter keys, so the card reads as the long form of the code beside it.
  // The card names the GROUP and then its SUB-GROUP. The face carries a capital
  // for the group and a raised lowercase for the sub-group, so a card that prints the sub-group alone
  // is captioning a code it never expands - the group letter goes unexplained on every card.
  const nameFor = (r, c) => {
    const g = codeKey.find((k) => k.letter === c.g);
    if (!g) return { head: r.group?.label || r.item.description || '', sub: '' };
    const sub = c.s ? g.subs.find((x) => x.letter === c.s) : null;
    const head = g.name || r.item.description || '';
    const subName = (sub && sub.name) || g.only || '';
    return { head, sub: subName && subName !== head ? subName : '' };
  };

  // The card's identity chip. Colour from the piece's DISPLAY identity (a loaded
  // pallet paints as its unit, exactly as on the canvas); texture from the SAME isoTextureMap the 3D
  // faces are keyed by - order of appearance on this truck, not the hatch name.
  const texMap = isoTextureMap(rows.map((r) => r.group?.id));
  const swatchOf = (r) => ({ color: displayIdentity(r.item, r.placement, r.group).color,
                             tex: texMap.get(r.group?.id) || null });

  // A placement is a unit MEMBER when its unitId names ANOTHER piece: state.bindUnit self-binds the
  // base, so `unitId === item.id` is the pallet itself, not a carton riding it.
  // `code` is what a key card explains, so the allocator groups by the LETTER the faces carry rather
  // than by group id — two groups can never share a capital, and the letter is what the reader sees.
  const pieceOf = (r) => ({ id: r.item.id, item: r.item, group: r.group,
                            code: (codeOf.get(r.item.id) || {}).g || null,
                            onUnit: !!r.placement.unitId && r.placement.unitId !== r.item.id });

  const built = passes.map((id, k) => {
    const B = bandsFor(id, u);
    const near = nearestVisible(id, [B.near.n, B.far.n]);
    // Painter depth, used only to choose which view ghosts a never-visible piece — the one where it
    // sits nearest the front. Measured in the VANTAGE-ROTATED frame, since that is the whole point:
    // a piece buried at one corner may be near the front from the opposite one.
    const t0 = id.projector.L.t0 || id.projector.L.t, kq = id.projector.L.k || 0;
    const depthRank = new Array(n);
    rows.map((r, i) => {
      const f = footprint(r.item, r.placement.rot);
      const rr = rotateRectCW({ x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }, kq, t0.l, t0.w);
      return [isoDepth({ x: rr.x, y: rr.y, z: r.placement.z }), i];
    }).sort((a, b) => b[0] - a[0]).forEach(([, i], rank) => { depthRank[i] = rank; });

    const reach = [], fitsOnFace = [];
    for (let i = 0; i < n; i++) {
      // A piece "reads on its own face" only if BOTH are true: the face is big enough for a code at
      // all (the small tier of the three, decided by iso.js from the face geometry), AND the code's
      // own footprint is actually VISIBLE — a big face can be entirely behind the piece in front,
      // and only the identity buffer can tell that apart from a face that is simply too small.
      const sp = id.spots.get(rows[i].item.id);
      const readable = !!sp && sp.fs > 0 && id.visible[i] >= MIN_VISIBLE_PX
        && discFits(id, i, sp.cx, sp.cy, sp.fs * 0.55);
      fitsOnFace.push(readable);
      const r = {};
      ['near', 'far'].forEach((bn, d) => {
        const b = B[bn], a = near[i][d];
        if (!Number.isFinite(a.v) || id.visible[i] < MIN_VISIBLE_PX) { r[bn] = { ok: false }; return; }
        const q = (a.x - b.p0.x) * b.dir.x + (a.y - b.p0.y) * b.dir.y;
        const f = { x: b.p0.x + b.dir.x * q, y: b.p0.y + b.dir.y * q };
        // A foot far outside the band's clipped span can't be served without a long run along the
        // band, which is what starts producing near-parallel leaders over the picture.
        const inSpan = q >= b.t0 - b.pitch && q <= b.t1 + b.pitch;
        r[bn] = { ok: inSpan && !crossesOther(id, i, a.x, a.y, f.x, f.y), q,
                  exit: Math.hypot(f.x - a.x, f.y - a.y), ax: a.x, ay: a.y, fx: f.x, fy: f.y };
      });
      reach.push(r);
    }
    return { key: views[k].key, label: views[k].label, visible: id.visible, fitsOnFace, reach, depthRank,
             bands: { near: B.near, far: B.far }, tieEps: B.cardH, _id: id, _B: B };
  });

  // A card exists to say WHICH GROUP an anonymous piece belongs to. On a load with a single identity
  // code there is no such question — every card would read the same as every other and as the key, so
  // they are pure noise over the picture. Measured on the 8-piece pallet: three identical cards
  // reading "A Parts Cargo" on a load whose every visible face already says A.
  const oneCode = codeKey.length === 1 && (codeKey[0].subs.length < 2);
  const alloc = oneCode
    ? { perView: built.map(() => ({ onFace: [], leaders: [], ghosts: [] })), never: [], unplaceable: [], legend: [], badged: 0 }
    : allocateCallouts({ pieces: rows.map(pieceOf), views: built });
  if (oneCode) {
    // Ghosting still applies — a piece hidden from every angle needs its outline whatever the load's
    // group count — so run the allocator for that alone and take only its ghosts.
    const g = allocateCallouts({ pieces: rows.map(pieceOf), views: built });
    alloc.perView.forEach((v, k) => { v.ghosts = g.perView[k].ghosts; });
    alloc.never = g.never;
    alloc.legend = g.legend;
  }

  // --- turn the allocation into draw plans, in this canvas's CSS pixels
  const size = isoOffscreenSize(truck, views[0].vantage, width, null);
  const out = views.map((v, k) => {
    const b = built[k], a = alloc.perView[k];
    return {
      ...v,
      plan: {
        card: { cw: b._B.cardW, ch: b._B.cardH },
        leaders: a.leaders.map((L) => {
          const r = b.reach[L.i][L.band], band = b.bands[L.band];
          const c = codeOf.get(rows[L.i].item.id) || { g: '?', s: '' };
          const nm = nameFor(rows[L.i], c), sw = swatchOf(rows[L.i]);
          return { ax: r.ax, ay: r.ay, fx: r.fx, fy: r.fy,
                   sx: band.p0.x + band.dir.x * L.t, sy: band.p0.y + band.dir.y * L.t,
                   code: c.g, sup: c.showSup ? c.s : '',
                   head: nm.head, sub: nm.sub, name: nm.sub || nm.head,
                   color: sw.color, tex: sw.tex, key: !!L.key };
        }),
        // A FALLBACK card names a piece whose face is too small to name itself, so that face must not
        // also carry a code — the card is its label. A KEY card is the other way round: it expands a
        // letter that is already on the face, so suppressing that letter would delete the very thing
        // the card is captioning and leave the group unnamed again.
        cardedIds: new Set(a.leaders.filter((L) => !L.key).map((L) => rows[L.i].item.id)),
        // Unit members are already excluded upstream, by the allocator — see core/callout-alloc.js.
        ghostIds: new Set(a.ghosts.map((i) => rows[i].item.id)),
      },
      slots: b.bands.near.slots + b.bands.far.slots,
      axis: b._B.axis,
    };
  });

  return {
    views: out,
    legend: alloc.legend,
    // The KEY replaces the old per-piece badge index: one lookup learned once, not one per piece.
    // Taken from the render itself, so it lists exactly the letters the faces carry.
    key: codeKey,
    stats: {
      pieces: n, width, size,
      perViewVisible: built.map((b) => b.visible.filter((x) => x >= MIN_VISIBLE_PX).length),
      unionVisible: n - alloc.never.length,
      neverVisible: alloc.never.length,
      badged: alloc.badged,
      unplaceable: alloc.unplaceable.length,
      slotsPerView: out.map((v) => v.slots),
      leadersPerView: alloc.perView.map((v) => v.leaders.length),
      onFacePerView: alloc.perView.map((v) => v.onFace.length),
      overflow: alloc.perView.reduce((acc, v, k) => acc + v.leaders.filter((L) => {
        const bd = built[k].bands[L.band];
        return L.t < bd.t0 - 0.5 || L.t > bd.t1 + 0.5;
      }).length, 0),
      crossings: alloc.perView.reduce((acc, v, k) => acc + v.leaders.filter((L) => {
        const r = built[k].reach[L.i][L.band];
        return crossesOther(built[k]._id, L.i, r.ax, r.ay, r.fx, r.fy);
      }).length, 0),
      duplicates: (() => {
        const c = new Array(n).fill(0);
        alloc.perView.forEach((v) => { v.onFace.forEach((i) => c[i]++); v.leaders.forEach((L) => c[L.i]++); });
        return c.filter((x) => x > 1).length;
      })(),
    },
  };
}
