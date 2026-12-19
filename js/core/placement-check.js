// core/placement-check.js — WHY a piece can or can't go where it is aimed. Pure logic (no DOM).
//
// THE EXPLANATION LAYER. It never re-checks anything. Each rule family (core/geometry.js
// whyNotFitsAll / whyOverRoof / whyCantStackAll, core/stacking.js whyUnstableAll) returns EVERY
// refusal that fires — not the first, because the operator sees them all and should not fix one to
// discover the next; the single-reason and yes/no forms are defined from these. checkPiece runs them
// for one piece at one resolved position and collects what fired; describeRefusal turns a refusal
// into a sentence, and describeFailures does it for every member of a group. A drop is valid exactly when nothing fired — so
// "it's red" and "here is why" cannot disagree, because they are the same list.
//
// ONE SEQUENCE, TWO CALLERS. The single-piece drop (render/canvas2d.js computeDrop, used by drag
// and E-mode) and each member of a group move (core/group-place.js resolveGroup) used to write this
// sequence out separately, and the copies had drifted: only the group checked "nothing underneath",
// only the single piece had the pallet branch, and the roof check was inline in three places. How
// each caller FINDS the height still differs, legitimately — a single piece tucks under overhangs
// (restingZ) or takes a W/S level; a group resolves its members together — so the height is an
// input, not something this module decides.
//
// THE GUARANTEE for every rule that already existed: nothing changes what is allowed. Each `why*`
// returns null exactly where its yes/no form returned true, `valid` is "no refusals", and `unstable`
// keeps its old meaning — test/inv-refusal-reasons.mjs holds a frozen copy of the old logic and
// compares. The one deliberate change: the loose-carton policy joins the check (see looseIsBlocked).

import { footprint, footprintsOverlap, zRangesOverlap, OVERLAP_EPS, whyNotFitsAll, whyHitsAll, whyOverRoof, whyCantStackAll, whyOverLayers } from './geometry.js';
import { supportAt, whyUnstableAll } from './stacking.js';
import { spellLength, spellWeight } from './units.js';

const EPS = 1e-6;
/** A carton dropped on a pallet's deck must rest at least this much ON the deck; the rest may hang over. */
export const PALLET_DECK_MIN = 0.6;

const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };

/** Fraction of a footprint at (gx,gy) that rests ON a pallet deck [0,l]×[0,w]. */
export function deckSupportFrac(gx, gy, f, l, w) {
  const ix = Math.max(0, Math.min(gx + f.w, l) - Math.max(gx, 0));
  const iy = Math.max(0, Math.min(gy + f.d, w) - Math.max(gy, 0));
  const a = f.w * f.d;
  return a > 0 ? (ix * iy) / a : 0;
}

/**
 * The order refusals are shown in: first the reason NO AMOUNT OF NUDGING FIXES, because that is the
 * one that tells an operator to stop trying this spot. `layers` and `crush` are the two optional
 * placement rules (Respect stack limits, No crush).
 */
export const REFUSAL_ORDER = Object.freeze([
  'looseBlocked', 'palletOnPallet', 'moverNoStack', 'baseNoLoad', 'layers', 'weightCap', 'crush',
  'roof', 'hits', 'pastFloor', 'offPallet', 'uneven', 'overhang', 'floating', 'tip', 'deck',
]);
const STABILITY = new Set(['uneven', 'overhang', 'floating', 'tip']);

/**
 * The plan's "block loose cartons" policy, as ONE rule. It used to be written twice, both checked
 * only on RELEASE (so the ghost showed green and the drop was then refused), and the copies differed:
 * only the E-mode one exempted a pallet as the target. So under 'block', dragging a carton from
 * staging onto a PALLET was refused — the very thing the policy asks for. A carton already on a
 * truck is being moved, not loaded loose, and stays exempt.
 */
export function looseIsBlocked({ policy, item, fromStaging, truck }) {
  return policy === 'block' && item?.kind === 'carton' && !!fromStaging && truck?.kind !== 'pallet';
}

/**
 * Is part of the footprint over a LOWER top — does the piece span surfaces at different heights?
 * Returns the highest such lower top, or null. Sampled, because it only chooses WORDS: it runs after
 * the support rule has already refused the drop, and cannot change pass/fail. A piece hidden under a
 * supporting base is not "under" the mover, so points under a base are skipped.
 */
function lowerTopUnder(box, z, rows, bases) {
  const baseBoxes = bases.map(boxOf);
  const underBase = (px, py) => baseBoxes.some((b) => px > b.x && px < b.x + b.w && py > b.y && py < b.y + b.d);
  let low = null;
  for (const r of rows) {
    const top = r.placement.z + r.item.h;
    if (top >= z - 0.5) continue;
    const rb = boxOf(r);
    const x0 = Math.max(box.x, rb.x), x1 = Math.min(box.x + box.w, rb.x + rb.w);
    const y0 = Math.max(box.y, rb.y), y1 = Math.min(box.y + box.d, rb.y + rb.d);
    if (x1 - x0 <= OVERLAP_EPS || y1 - y0 <= OVERLAP_EPS) continue;
    let exposed = false;
    for (let i = 0; i < 5 && !exposed; i++) for (let j = 0; j < 5 && !exposed; j++) {
      if (!underBase(x0 + (x1 - x0) * (i + 0.5) / 5, y0 + (y1 - y0) * (j + 0.5) / 5)) exposed = true;
    }
    if (exposed) low = Math.max(low ?? -Infinity, top);
  }
  return low;
}

/**
 * Every rule for ONE piece at ONE resolved position.
 * @param {object} o
 * @param {object} o.truck      the container (a trailer, or a pallet mini-container)
 * @param {object} o.item       the piece, ORIENTED (a tipped piece carries its turned dimensions)
 * @param {number} o.rot, o.x, o.y, o.z   the resolved position; z is the underside
 * @param {Array}  o.rows       everything else on the container (manifest rows), the piece excluded
 * @param {object} [o.stacking] the plan's stacking rules — support, tip, and the two options
 *   `noCrush` and `stackLimits` (off unless set, so a caller that passes none gets neither)
 * @param {(base)=>number} [o.loadOn]  weight already resting on a base — each caller has its own
 * @param {boolean} [o.palletRules]    pallet branch: no walls, overhang allowed, deck support. The
 *   single-piece drop uses it on a pallet; the group move never has, so it passes false — a real
 *   divergence, preserved deliberately, and now visible here instead of hidden in two copies.
 * @param {boolean} [o.looseBlocked]   the loose-carton policy applies (looseIsBlocked)
 * @returns {{ valid:boolean, unstable:boolean, refusals:Array<{code:string}>, top:number, box:object }}
 */
export function checkPiece({ truck, item, rot = 0, x, y, z, rows = [], stacking, loadOn = () => 0, palletRules = false, looseBlocked = false }) {
  const f = footprint(item, rot);
  const box = { x, y, z, w: f.w, d: f.d };
  const occupied = rows.filter((r) => zRangesOverlap(z, item.h, r.placement.z, r.item.h))
    .map((r) => ({ ...boxOf(r), name: r.item.description || '' }));
  const refusals = [];
  if (looseBlocked) refusals.push({ code: 'looseBlocked' });
  if (palletRules) {
    // A pallet has no walls: a carton may hang over the deck, and support governs. So collision,
    // the ceiling, a corner still over the pallet — and, on the deck itself, enough of it ON the deck.
    refusals.push(...whyHitsAll(box, occupied));
    const roof = whyOverRoof(truck, z, item.h); if (roof) refusals.push(roof);
    if (!(x > -f.w && y > -f.d && x < truck.l && y < truck.w)) refusals.push({ code: 'offPallet' });
    if (z <= EPS) {
      const onDeck = deckSupportFrac(x, y, f, truck.l, truck.w);
      if (onDeck < PALLET_DECK_MIN) refusals.push({ code: 'deck', onDeck, need: PALLET_DECK_MIN });
    }
  } else {
    refusals.push(...whyNotFitsAll(truck, box, occupied));
    const roof = whyOverRoof(truck, z, item.h); if (roof) refusals.push(roof);
  }
  if (z > EPS) {
    const sup = supportAt(item, rot, x, y, z, rows);
    // Every base, every rule — and a reason that is about the MOVER ("can't be stacked on anything")
    // said once, however many bases it would sit on.
    const said = new Set();
    for (const b of sup.bases) for (const why of whyCantStackAll(b.item, item, loadOn(b), { noCrush: !!stacking?.noCrush })) {
      const k = JSON.stringify(why); if (!said.has(k)) { said.add(k); refusals.push(why); }
    }
    // Respect stack limits (an option): the pieces under this footprint form its column.
    if (stacking?.stackLimits) {
      const column = rows.filter((r) => r.placement.z + r.item.h <= z + 0.5 && footprintsOverlap(box, boxOf(r)))
        .map((r) => ({ item: r.item, z: r.placement.z, unitId: r.placement.unitId ?? null }));
      const why = whyOverLayers(item, column);
      if (why) refusals.push(why);
    }
    // With no base under it, the support rule fails on a 0% fraction anyway; name it for what it is.
    const stab = sup.bases.length ? whyUnstableAll(sup, item.h, stacking) : [{ code: 'floating' }];
    for (const r of stab) {
      if (r.code !== 'overhang') { refusals.push(r); continue; }
      const low = lowerTopUnder(box, z, rows, sup.bases);
      refusals.push(low != null ? { code: 'uneven', high: z, low, carried: r.carried, need: r.need } : r);
    }
  }
  refusals.sort((a, b) => REFUSAL_ORDER.indexOf(a.code) - REFUSAL_ORDER.indexOf(b.code));
  // `unstable` keeps its old meaning exactly: everything else checks out and ONLY stability failed —
  // "a real level, just not stable enough", which the E-mode ghost draws amber rather than red.
  const unstable = refusals.length > 0 && refusals.every((r) => STABILITY.has(r.code));
  return { valid: refusals.length === 0, unstable, refusals, top: z + item.h, box };
}


/**
 * The vertical span a drop occupies — the lowest underside and the highest top across its members;
 * one piece is the one-member case. Each `item` must already be ORIENTED (a tipped piece stands on
 * its turned height) and a loaded pallet arrives as its built envelope, deck plus cartons. This is
 * the "Stack" number the hotkey box and the cursor tooltip show for a group, and for one piece it is
 * checkPiece's `top`: test/inv-stack-height.mjs holds both to the height the piece really reaches
 * once committed. Null for no members.
 */
export function stackSpan(members) {
  let z = Infinity, top = -Infinity;
  for (const m of members || []) {
    if (!m?.item || !Number.isFinite(m.z)) continue;
    z = Math.min(z, m.z); top = Math.max(top, m.z + m.item.h);
  }
  return Number.isFinite(z) ? { z, top } : null;
}

/**
 * The stack height as words, ONE formatter for the hotkey box and the cursor tooltip so the two
 * cannot read differently. Room under the roof rounds DOWN, so it never promises an inch that isn't
 * there; an amount over rounds UP, matching the roof refusal — a 0.03" overrun is refused, and both
 * surfaces say "0.1 in over" rather than one of them saying "0 in". No roof (a flatbed): no room.
 */
export function describeStackHeight({ top, roof = null, roofWord = 'roof', aboveDeck = false }, { lengthUnit = 'in' } = {}) {
  // On a pallet every height is measured from the top of the DECK (its ceiling is the catalog's
  // maxStack, cartons above the deck), so say so — "40 inches" there is not the pallet's overall height.
  const L = (n, round) => spellLength(n, lengthUnit, round);
  const room = typeof roof === 'number' ? roof - top : null;
  const over = room != null && room < -1e-6;
  // Over the ceiling the height itself rounds UP, as the roof refusal's does — or the box reads
  // "299.7 centimeters" beside a tooltip saying the stack would reach 299.8.
  const stack = `${L(top, over ? 'up' : undefined)}${aboveDeck ? ' above deck' : ''}`;
  const roomText = room == null ? '' : over ? `${L(-room, 'up')} over the ${roofWord}` : `${L(Math.max(0, room), 'down')} to the ${roofWord}`;
  return { stack, room: roomText, over, text: `Stack ${stack}${roomText ? ` · ${roomText}` : ''}` };
}

/**
 * One refusal as a sentence. Every code has its own wording — test/inv-refusal-reasons.mjs fails on
 * a code that falls through to the generic line. Percentages of what IS carried round DOWN, so a 89.6%
 * support never reads "90% supported — needs 90%"; an amount over the roof rounds UP, so it never
 * reads "0 in over".
 */
export function describeRefusal(r, { lengthUnit = 'in', weightUnit = 'lb', subject = null } = {}) {
  // Measures spelled out in the operator's units (core/units.js spellLength / spellWeight).
  const L = (n, round) => spellLength(n, lengthUnit, round);
  const W = (n) => spellWeight(n, weightUnit);
  // Whole sentences with the piece as their subject. A group move names the member that failed
  // ("Crate would…") instead of prefixing a label to a sentence about "this piece". Nothing here puts
  // "a" before a number: "a 18 in top" is what that produces, and the article depends on how the
  // number is SAID, which no unit-aware formatter should be guessing.
  const S = subject || 'This piece', s = subject || 'this piece';
  const base = (name) => name || 'the piece below';
  const Base = (name) => name || 'The piece below';
  switch (r?.code) {
    case 'looseBlocked': return `This plan blocks loose cartons — palletize ${subject || 'it'} first`;
    case 'palletOnPallet': return 'A loaded pallet can’t go on another pallet';
    case 'moverNoStack': return `${S} can’t be stacked on anything — floor only`;
    case 'baseNoLoad': return `${Base(r.base)} doesn’t bear weight — nothing can go on it`;
    case 'layers': return `${S} would be layer ${r.layer} of a stack rated ${r.limit} high (Respect stack limits is on)`;
    case 'weightCap': return `${Base(r.base)} can take ${W(r.cap)} on top — this would make ${W(r.would)}`;
    case 'crush': return `${S} (${W(r.mover)}) is heavier than ${base(r.base)} (${W(r.under)}) — No crush is on`;
    case 'roof': return r.pallet
      ? `The stack would reach ${L(r.top, 'up')} above the deck, but the pallet’s max is ${L(r.ceiling)} — ${L(r.top - r.ceiling, 'up')} too high`
      : `The stack would reach ${L(r.top, 'up')}, but the roof is ${L(r.ceiling)} — ${L(r.top - r.ceiling, 'up')} too high`;
    case 'hits': return `${S} would hit ${r.name || 'another piece'}`;
    case 'pastFloor': {
      const z = { nose: ['nose wall', 'nose clearance'], tail: ['tail doors', 'tail-door clearance'], side: ['side wall', 'side clearance'] }[r.side] || ['wall', 'clearance'];
      return r.margin > 0 ? `${S} would cross into the ${z[1]} (${L(r.margin)})` : `${S} would be past the ${z[0]}`;
    }
    case 'offPallet': return `${S} would be off the edge of the pallet`;
    case 'uneven': return `${S} would straddle two heights, ${L(r.high)} and ${L(r.low)} — it can’t sit level`;
    case 'overhang': return `${S} would be only ${Math.floor(r.carried * 100 + 1e-9)}% supported — it needs ${Math.round(r.need * 100)}%`;
    case 'floating': return `${S} would have nothing underneath it`;
    case 'tip': return `${S} is too tall for its support — it would tip`;
    case 'deck': return `Only ${Math.floor(r.onDeck * 100 + 1e-9)}% of ${s} would be on the pallet deck — it needs ${Math.round(r.need * 100)}%`;
    default: return `${S} can’t go here`;
  }
}

/**
 * EVERY reason a landing is refused, as sentences — for one piece or a whole group. `failures` is
 * [{ itemId, refusals }] (one entry for a single piece; group-place's `collect` gives one per failing
 * member). `nameOf(itemId)` names a member when there is more than one piece moving, so each sentence
 * has its piece as the subject. Ordered by REFUSAL_ORDER across all members, so the reason no nudge
 * fixes still leads. Two kinds of repeat are dropped, because each says the same thing again: an
 * identical sentence (two riders on a base that "doesn't bear weight"), and every roof overrun but
 * the worst — the stack is one height, however many members reach past the roof.
 */
export function describeFailures(failures, { nameOf = null, lengthUnit = 'in', weightUnit = 'lb' } = {}) {
  const multi = typeof nameOf === 'function';
  const pairs = [];
  for (const f of failures || []) for (const r of f.refusals || []) pairs.push({ r, subject: multi ? nameOf(f.itemId) : null });
  const rank = (code) => { const i = REFUSAL_ORDER.indexOf(code); return i < 0 ? REFUSAL_ORDER.length : i; };
  pairs.sort((a, b) => rank(a.r.code) - rank(b.r.code));
  const roofs = pairs.filter((p) => p.r.code === 'roof');
  const worstRoof = roofs.reduce((w, p) => (!w || p.r.top > w.r.top ? p : w), null);
  const out = [];
  for (const p of pairs) {
    if (p.r.code === 'roof' && p !== worstRoof) continue;
    const t = describeRefusal(p.r, { lengthUnit, weightUnit, subject: p.subject });
    if (!out.includes(t)) out.push(t);
  }
  return out;
}
