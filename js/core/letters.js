// core/letters.js — the short IDENTITY CODE drawn on a piece's face: a capital for the group, a
// superscript lowercase for the sub-group within it. "Zafrin Oil" becomes A; its second consignment
// becomes Aᵇ.
//
// WHY A LETTER AND NOT A NAME
// The 3D view has to fit identity onto a box face that can be 20 screen pixels across, and into a
// callout card in a margin band. A name doesn't fit: 34 leaders each carrying "Quandrel Petroleum
// Pipes" would swallow the bands. A letter fits on the face itself, which removes the lookup
// entirely for most pieces — the defect this replaces was badging a piece "21" and putting the
// meaning in a 36-row index at the bottom of the page.
//
// WHY POSITION AND NOT THE NAME'S OWN INITIAL
// "Quandrel Petroleum" and "Quillon Industrial" both want B. Deriving the letter from the name means collisions
// on exactly the loads that most need telling apart, and no way to resolve them that a reader can
// predict. Sequencing by position along the trailer instead guarantees uniqueness AND gives the
// letters a meaning of their own: they read in order as you walk the load, nose to tail.
//
// WHY I, O, i, l AND o ARE MISSING
// The alphabets overflow into DIGITS once they run out, which puts letters and digits in the same
// channel. I/1 and O/0 are then the same glyph at 20px, in greyscale, after JPEG. Lowercase l is
// worse — as a superscript it is a 1. Dropping five glyphs costs nothing (24 groups on one truck
// is already unreachable) and removes a class of misread that would be invisible in testing.

import { palletTypeLabel } from './pallets.js';

/** Group letters — A..Z without I or O. 24 before overflow. */
export const GROUP_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
/** Sub-group letters — a..z without i, l or o. 23 before overflow. */
export const SUB_LETTERS = 'abcdefghjkmnpqrstuvwxyz';

/**
 * The nth code in an alphabet, overflowing to 1, 2, 3… once the letters run out.
 * The overflow is a safety valve, not a design: a truck with 24 consolidations on it does not
 * happen. It exists so that if it ever does, the labels stay unique instead of wrapping silently.
 */
export function codeAt(n, alphabet) {
  return n < alphabet.length ? alphabet[n] : String(n - alphabet.length + 1);
}

/** Superscript digits, so an overflow sub-group code still reads as a superscript. */
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
/** Render a sub-group code as superscript text. Letters have no reliable superscript glyph across
 *  fonts, so those are drawn raised-and-smaller by the renderer; digits can use real superscripts. */
export const supText = (code) => (/^\d+$/.test(code) ? [...code].map((d) => SUP[d]).join('') : code);

/**
 * Assign identity codes to every piece on a truck.
 *
 * @param {Array} rows manifest rows ({item, group, placement})
 * @param {{tier1Of:Function, tier2Of:Function, tier1Enabled?:boolean, axisOf?:Function}} opts
 *   tier1Of(row) -> the consolidation key ('' when the piece has none)
 *   tier2Of(row) -> the consignment key
 *   tier1Enabled — when false the plan has no tier 1, so the CAPITAL keys the sub-group and there
 *   is no superscript. Matches how core/labels drops the group field in the same case.
 *   axisOf(row) -> position along the trailer, nose to tail. Defaults to placement.x.
 * @returns {{codeOf:Map<string,{g:string,s:string,text:string}>, key:Array}}
 *   codeOf: itemId -> {g: capital, s: sub code or '', text: 'A' | 'Ab'}
 *   key:    [{letter, name, subs:[{letter, name}]}] in assignment order — the printed key.
 */
export function assignLetters(rows, { tier1Of, tier2Of, tier1Enabled = true, axisOf = (r) => r.placement.x } = {}) {
  const nameOf = (r) => palletTypeLabel(r.item) || r.item?.description || '';
  // Nose to tail. Ties broken by the across-width then the vertical position, so the order is
  // total and stable — two pieces at the same x must not swap between renders.
  const ordered = rows.slice().sort((a, b) =>
    axisOf(a) - axisOf(b) || a.placement.y - b.placement.y || a.placement.z - b.placement.z
    || String(a.item.id).localeCompare(String(b.item.id)));

  const key = [];
  const byTier1 = new Map();
  const codeOf = new Map();
  for (const r of ordered) {
    const t1raw = tier1Of(r) || '';
    const t2raw = tier2Of(r) || '';
    // With tier 1 off (or absent on this piece) the sub-group IS the identity, so it takes the capital.
    const flat = !tier1Enabled || !t1raw;
    // A piece with NEITHER tier has to be named by something, and the em dash it used to fall back
    // to is not a name: every pallet on the deck has no group, so every card pointing at one read
    // "A —" and captioned nothing. Measured on a five-pallet box truck: five of the seven callout
    // cards on the 3D picture were blank.
    //
    // A pallet is named by its TYPE, not by its own numbered description, so five pallets of one
    // type are one entry and one card — "A Wood 48x40 (GMA)" — rather than five near-identical
    // letters that push the real cargo groups down the alphabet. Anything else groupless falls back
    // to its description, which at least says what it is.
    const gName = flat ? (t2raw || nameOf(r) || '—') : t1raw;
    let g = byTier1.get(gName);
    if (!g) {
      g = { letter: codeAt(byTier1.size, GROUP_LETTERS), name: gName, subs: [], subByName: new Map(), flat };
      byTier1.set(gName, g); key.push(g);
    }
    let s = '';
    if (!flat && t2raw) {
      let sub = g.subByName.get(t2raw);
      if (!sub) {
        sub = { letter: codeAt(g.subByName.size, SUB_LETTERS), name: t2raw };
        g.subByName.set(t2raw, sub); g.subs.push(sub);
      }
      s = sub.letter;
    }
    codeOf.set(r.item.id, { g: g.letter, s, text: g.letter + (s ? supText(s) : '') });
  }
  for (const g of key) {
    delete g.subByName;
    // When a group has exactly ONE sub-group, no superscript is drawn (it would say nothing), so the
    // capital identifies both tiers at once. The key therefore has to name both — otherwise a reader
    // looking up `A` learns the consolidation ref and never learns the consignment, which is the name
    // on every other surface in the product and the one the sticker used to show.
    g.only = !g.flat && g.subs.length === 1 && g.subs[0].name !== g.name ? g.subs[0].name : '';
  }
  return { codeOf, key };
}

/**
 * A sub-group letter is only worth drawing when it says something. If a group has exactly one
 * sub-group, the superscript is the same on every piece of that group and carries no information —
 * it is pure clutter on the face and an extra glyph to keep legible after compression.
 */
export const subIsInformative = (key, letter) => (key.find((g) => g.letter === letter)?.subs.length || 0) > 1;
