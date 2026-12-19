// core/callout-alloc.js — who gets a badge, where, and what the legend says.
//
// The load report draws the same trailer from two opposite corners. Those two pictures are ONE
// DOCUMENT, so which piece is labelled where is a property of the report, not of either render. This
// module makes that decision once, over the pair.
//
// It is deliberately DOM-free and pixel-free. Everything that needs a canvas — rendering the identity
// buffer, deciding whether a badge fits on a face, testing whether a leader would cross other
// freight — happens in render/iso-callouts.js and arrives here as plain numbers. That split is what
// makes the decisions testable: the allocation rules are where the bugs live, and they are the part
// a headless test can actually reach.
//
// THE RULES, and why each one is here:
//
//   One badge per piece, across the pair. A piece visible from both corners gets ONE number, in one
//   view; the other view draws it plain. Roughly halves the leaders per view, which is what takes
//   band capacity out of the binding path.
//
//   Owned by the view where it reads best — larger visible area wins, ties by view order.
//
//   Transferred if its owner can't place it. The owning view may have no band the leader can reach
//   without crossing other freight. Falling back to the other view keeps the piece labelled and still
//   badges it exactly once. Measured worth 5 extra labelled pieces out of 36 at pane size; without
//   it they would silently become legend-only rows.
//
//   Never-visible pieces are a separate class. A third of a full container is invisible from any one
//   corner and roughly two pieces are invisible from BOTH. Those can't be badged by any scheme, so
//   they are marked for a ghost outline instead, in whichever view they sit nearest the front.
//
//   The legend carries everything. Gappy badge numbering is only honest if every piece has a row —
//   including the ones with no badge at all. Row count must equal the piece count the calc layer
//   reports, the same assertion inv-row-count makes about the manifest.

/** A piece with less visible area than this (in CSS px²) has nowhere to put an anchor. */
export const MIN_VISIBLE_PX = 12;

/**
 * Pack labels into a band: keep them in order, at least `pitch` apart, inside [t0, t1].
 *
 * Two passes. The forward pass walks the desired positions keeping the minimum gap; that alone can
 * march the tail of a run past the end of the band, which is how the first version reported overflow
 * with two thirds of its slots still free. The backward pass then pulls the run back inside. The
 * result is exactly overflow-free whenever the count fits, and never reorders, so leaders in one
 * band cannot cross each other.
 *
 * @param {{t0:number,t1:number,pitch:number}} band
 * @param {number[]} desired positions along the band axis, ASCENDING
 * @returns {number[]} the allocated positions, same order
 */
export function packSlots(band, desired) {
  const n = desired.length;
  if (!n) return [];
  const { t0, t1, pitch } = band;
  const t = [];
  for (let i = 0; i < n; i++) {
    const want = Math.min(t1, Math.max(t0, desired[i]));
    t.push(i ? Math.max(t[i - 1] + pitch, want) : want);
  }
  if (t[n - 1] > t1) {
    t[n - 1] = t1;
    for (let i = n - 2; i >= 0; i--) t[i] = Math.min(t[i], t[i + 1] - pitch);
  }
  return t;
}

/** How many labels a band can hold. */
export const bandCapacity = (band) => (band.t1 <= band.t0 ? 0 : Math.floor((band.t1 - band.t0) / band.pitch) + 1);

/**
 * Allocate badges across the report's views.
 *
 * @param {Object} input
 * @param {Array} input.pieces        one entry per piece, in manifest order; index+1 is its number.
 *   Each is { id, item, group, onUnit, code } — `onUnit` marks a piece riding a pallet (a unit
 *   MEMBER, not the pallet itself), which changes only what happens when it turns out to be
 *   invisible: see below. `code` is the piece's identity capital, used only to give every group on
 *   the truck one key card; absent, the group id stands in.
 * @param {Array} input.views         per view: { key, label, visible[], fitsOnFace[], bands:{near,far}, reach[], depthRank[] }
 *   visible[i]     visible area of piece i in CSS px² (0 = not visible)
 *   fitsOnFace[i]  a badge fits on the piece's own visible face
 *   bands          { near:{t0,t1,pitch}, far:{...} } in band-axis units
 *   reach[i]       { near: {ok:boolean, q:number} , far: {...} } — can a leader reach that band, and where
 *   depthRank[i]   0 = nearest the viewer; used only to pick a ghost's view
 * @param {number} [input.minVisible]
 */
export function allocateCallouts({ pieces, views, minVisible = MIN_VISIBLE_PX }) {
  const n = pieces.length;
  const seen = views.map((v) => v.visible.map((a) => a >= minVisible));
  const out = views.map((v) => ({ key: v.key, label: v.label, onFace: [], leaders: [], ghosts: [] }));
  const never = [], unplaceable = [];

  // --- ownership: the view where the piece reads best
  const owner = [];
  for (let i = 0; i < n; i++) {
    let best = -1, bestArea = -1;
    for (let k = 0; k < views.length; k++) if (seen[k][i] && views[k].visible[i] > bestArea) { bestArea = views[k].visible[i]; best = k; }
    owner.push(best);
    if (best < 0) never.push(i);
  }

  // --- placement, owner first then a transfer if the owner has nowhere to put it
  const load = views.map(() => ({ near: 0, far: 0 }));
  // A band can only hold so many cards. Without this the packer is handed more than fits, clamps
  // them all into the span, and the last one lands on top of its neighbour or past the end — a label
  // off the canvas edge is a silently missing label, which is worse than no label at all. A piece
  // that cannot be given a slot falls through to the other band, then to unplaceable.
  const cap = views.map((v) => ({ near: bandCapacity(v.bands.near), far: bandCapacity(v.bands.far) }));
  const pickBand = (k, i) => {
    const r = views[k].reach[i];
    const opts = ['near', 'far'].filter((b) => r && r[b] && r[b].ok && load[k][b] < cap[k][b]);
    if (!opts.length) return null;
    if (opts.length === 1) return opts[0];
    // Both clean: the shorter exit, and only if it's meaningfully shorter — otherwise the less
    // loaded band, so one band can't fill up while the other sits empty.
    const dn = r.near.exit, df = r.far.exit;
    if (Number.isFinite(dn) && Number.isFinite(df) && Math.abs(dn - df) > (views[k].tieEps || 0)) return dn < df ? 'near' : 'far';
    return load[k].near <= load[k].far ? 'near' : 'far';
  };
  for (let i = 0; i < n; i++) {
    const k0 = owner[i];
    if (k0 < 0) continue;
    if (views[k0].fitsOnFace[i]) { out[k0].onFace.push(i); continue; }
    let k = k0, band = pickBand(k0, i);
    if (!band) {
      const alt = views.map((_, j) => j).find((j) => j !== k0 && seen[j][i]);
      if (alt != null) {
        if (views[alt].fitsOnFace[i]) { out[alt].onFace.push(i); continue; }
        const b2 = pickBand(alt, i);
        if (b2) { k = alt; band = b2; }
      }
    }
    if (!band) { unplaceable.push(i); continue; }
    out[k].leaders.push({ i, band });
    load[k][band]++;
  }

  // --- KEY CARDS: every group gets one card on the picture, not just the anonymous pieces.
  //
  // A card was originally a fallback — the piece's face is too small for a letter, so the letter goes
  // on a card beside the trailer instead. That leaves a load whose faces are all comfortably large
  // with NO cards at all, and one where a single piece happens to be half-hidden with exactly one:
  // "Quandrel Petroleum" and "Ashfold Vexley Chemical" went unnamed on the picture while "Zafrin Oil" got a card,
  // for no reason a reader could see. The printed key under the views was right and complete, which
  // made the picture's own key look broken rather than absent.
  //
  // So after the fallback cards are placed, any group still without one gets a card anchored to its
  // most-visible piece. Those pieces KEEP their on-face letter: the card exists to expand the letter,
  // which is the opposite of the fallback case where the card REPLACES it. `key: true` marks them so
  // the renderer does not suppress the face code, and so the one-badge-per-piece rule still counts
  // only the identity cards.
  //
  // Deliberately anchored to a piece that already reads on its face: if a group's best piece needed a
  // card of its own it would already have one from the pass above, so requiring `fitsOnFace` here
  // cannot lose a group that was placeable, and it keeps a key card from ever being some piece's only
  // label — that piece's label is on its face, where it belongs.
  const keyOf = (i) => pieces[i].code ?? pieces[i].group?.id ?? null;
  const carded = new Set();
  for (const v of out) for (const L of v.leaders) { const g = keyOf(L.i); if (g != null) carded.add(g); }
  const byKey = new Map();
  for (let i = 0; i < n; i++) {
    const g = keyOf(i);
    if (g == null || owner[i] < 0 || carded.has(g)) continue;
    if (!byKey.has(g)) byKey.set(g, []);
    byKey.get(g).push(i);
  }
  // Biggest group first: with a band near capacity, the group covering the most freight is the one
  // whose letter is worth spending the last slot on.
  for (const [, idxs] of [...byKey.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const cands = [];
    for (const i of idxs) {
      for (let k = 0; k < views.length; k++) {
        if (seen[k][i] && views[k].fitsOnFace[i]) cands.push({ i, k, area: views[k].visible[i] });
      }
    }
    cands.sort((a, b) => b.area - a.area);
    for (const c of cands) {
      const band = pickBand(c.k, c.i);
      if (!band) continue;
      out[c.k].leaders.push({ i: c.i, band, key: true });
      load[c.k][band]++;
      break;
    }
  }

  // --- slots: order along the band, then pack
  for (let k = 0; k < views.length; k++) {
    for (const bn of ['near', 'far']) {
      const list = out[k].leaders.filter((L) => L.band === bn)
        .sort((a, b) => views[k].reach[a.i][bn].q - views[k].reach[b.i][bn].q);
      const ts = packSlots(views[k].bands[bn], list.map((L) => views[k].reach[L.i][bn].q));
      list.forEach((L, j) => { L.t = ts[j]; });
    }
  }

  // --- ghosts: the never-visible set, in the view where the piece sits nearest the front.
  //
  // EXCEPT a piece riding a pallet. Being invisible is what a ghost reports, and for a carton inside
  // a unit that report is worthless because it is GUARANTEED: a pallet's outer cartons hide its inner
  // ones by construction, on every load, from every angle. Measured across the four trailers of the
  // plan that prompted this: 44 of 44 ghosts were unit members, and on the one-sided report of the
  // busiest trailer they were 56 of 67 dashed boxes — a scribble over the pallet that identified
  // nothing and hid the freight underneath it. They stay in `never` and in the legend (the piece is
  // still accounted for); they just do not get an outline drawn over the picture.
  const buried = [];
  for (const i of never) {
    if (pieces[i]?.onUnit) { buried.push(i); continue; }
    let k = 0;
    for (let j = 1; j < views.length; j++) if (views[j].depthRank[i] < views[k].depthRank[i]) k = j;
    out[k].ghosts.push(i);
  }

  // --- legend: EVERY piece, saying where to look
  const where = new Array(n).fill(null);
  const mode = new Array(n).fill('unlabelled');
  out.forEach((v, k) => {
    for (const i of v.onFace) { where[i] = k; mode[i] = 'badge'; }
    // Key cards are skipped: the piece is already accounted for by the badge on its face, and the
    // legend must say where its IDENTITY is, not where its group's key card happened to land.
    for (const L of v.leaders) { if (L.key) continue; where[L.i] = k; mode[L.i] = 'leader'; }
    for (const i of v.ghosts) { where[i] = k; mode[i] = 'ghost'; }
  });
  // A buried unit member is not 'unlabelled' — it is accounted for, by the pallet that carries it.
  for (const i of buried) mode[i] = 'onunit';
  const legend = pieces.map((p, i) => ({
    n: i + 1, i, piece: p,
    view: where[i] == null ? null : views[where[i]].key,
    viewLabel: where[i] == null ? null : views[where[i]].label,
    mode: mode[i],
  }));

  return {
    perView: out, never, buried, unplaceable, legend,
    badged: out.reduce((a, v) => a + v.onFace.length + v.leaders.filter((L) => !L.key).length, 0),
    keyCards: out.reduce((a, v) => a + v.leaders.filter((L) => L.key).length, 0),
  };
}
