// inv-letter-codes.mjs — the identity CODE drawn on a piece's face.
//
// WHAT THIS GUARDS
// A capital per group, a raised lowercase per sub-group within it, assigned by position along the
// trailer. It replaced a numbered badge plus a 36-row index at the bottom of the page — a number
// means nothing without the index, so every piece cost the reader a lookup. A letter only works if
// three things hold, and each fails silently:
//
//   UNIQUENESS. Two groups sharing a letter is worse than no letter, because the reader has no way
//   to know it happened. This is why the letter is NOT derived from the name: "Quandrel Petroleum"
//   and "Quillon Industrial" both want B, and name-derived codes collide on exactly the loads that most need
//   telling apart.
//
//   ORDER. Sequencing nose to tail is what gives the letters a meaning of their own — they read in
//   order as you walk the load. A non-deterministic order would also re-letter the load on every
//   render, which is worse than arbitrary.
//
//   GLYPH SAFETY. The alphabets overflow into DIGITS, which puts letters and digits in one channel.
//   I/1 and O/0 are then the same mark at 20px, in greyscale, after JPEG; lowercase l as a
//   superscript simply IS a 1. Those five are omitted. That is invisible in code review and
//   invisible in testing unless something asserts it.

import { assignLetters, codeAt, supText, subIsInformative, GROUP_LETTERS, SUB_LETTERS } from '../js/core/letters.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

const row = (id, x, t1, t2, y = 0, z = 0) => ({ item: { id }, placement: { x, y, z }, __t1: t1, __t2: t2 });
const opts = (extra = {}) => ({ tier1Of: (r) => r.__t1, tier2Of: (r) => r.__t2, ...extra });

console.log('letter codes');

// --- 1. glyph safety -----------------------------------------------------------------------------
for (const bad of ['I', 'O']) ok(!GROUP_LETTERS.includes(bad), `group alphabet must not contain ${bad} — it collides with a digit in overflow`);
for (const bad of ['i', 'l', 'o']) ok(!SUB_LETTERS.includes(bad), `sub alphabet must not contain ${bad}`);
ok(GROUP_LETTERS.length === 24 && SUB_LETTERS.length === 23, `alphabets should be 24/23, got ${GROUP_LETTERS.length}/${SUB_LETTERS.length}`);
ok(new Set(GROUP_LETTERS).size === GROUP_LETTERS.length, 'group alphabet has a duplicate');
ok(new Set(SUB_LETTERS).size === SUB_LETTERS.length, 'sub alphabet has a duplicate');
ok(!/[a-z]/.test(GROUP_LETTERS) && !/[A-Z]/.test(SUB_LETTERS), 'the two alphabets must not share case');

// --- 2. overflow to digits ------------------------------------------------------------------------
ok(codeAt(0, GROUP_LETTERS) === 'A' && codeAt(23, GROUP_LETTERS) === 'Z', 'group letters run A..Z (less I, O)');
ok(codeAt(24, GROUP_LETTERS) === '1' && codeAt(25, GROUP_LETTERS) === '2', `overflow should start at 1, got ${codeAt(24, GROUP_LETTERS)}`);
ok(codeAt(23, SUB_LETTERS) === '1', `sub overflow should start at 1, got ${codeAt(23, SUB_LETTERS)}`);
ok(supText('1') === '¹' && supText('12') === '¹²', `digit sub-codes should render as superscripts, got ${supText('12')}`);
ok(supText('b') === 'b', 'a letter sub-code passes through unchanged');

// --- 3. assignment by position, nose to tail --------------------------------------------------------
{
  // Deliberately out of order in the input, and with names whose initials would collide.
  // The ids run OPPOSITE to the positions on purpose: with a broken axis the sort falls through to
  // the id tie-break, and same-direction ids would let it produce the right answer for the wrong
  // reason.
  const rows = [
    row('zz', 300, 'Quillon Industrial', 'Quillon Industrial'),
    row('mm', 100, 'Quandrel Petroleum', 'Quandrel Petroleum'),
    row('aa', 200, 'Quarn Shipping', 'Quarn Shipping'),
  ];
  const { codeOf, key } = assignLetters(rows, opts());
  ok(codeOf.get('mm').g === 'A', `nose-most piece gets A, got ${codeOf.get('mm').g}`);
  ok(codeOf.get('aa').g === 'B', `next along gets B, got ${codeOf.get('aa').g}`);
  ok(codeOf.get('zz').g === 'C', `tail-most gets C, got ${codeOf.get('zz').g}`);
  ok(new Set([...codeOf.values()].map((c) => c.g)).size === 3, 'three groups whose names all start with B still get three distinct letters');
  ok(key.map((g) => g.letter).join() === 'A,B,C', 'the key is in assignment order');
  ok(key.map((g) => g.name).join() === 'Quandrel Petroleum,Quarn Shipping,Quillon Industrial', 'the key names match the letters');

  // proof it can FAIL: initials would have collided
  ok(new Set(['Quandrel Petroleum', 'Quarn Shipping', 'Quillon Industrial'].map((n) => n[0])).size === 1,
    'the fixture must actually have colliding initials, or the uniqueness check proves nothing');
}

// --- 4. deterministic and total ordering ------------------------------------------------------------
{
  // Same x, same y, same z: the tie-break must still be total, or the load re-letters between renders.
  const a = [row('z', 10, 'G1', 'S'), row('a', 10, 'G2', 'S')];
  const c1 = assignLetters(a, opts()).codeOf;
  const c2 = assignLetters(a.slice().reverse(), opts()).codeOf;
  ok(c1.get('a').g === c2.get('a').g && c1.get('z').g === c2.get('z').g,
    'pieces at identical positions must letter the same whatever order they arrive in');
}

// --- 5. sub-groups within a group -------------------------------------------------------------------
{
  const rows = [
    row('a', 10, 'MAWB1', 'HAWB-A'),
    row('b', 20, 'MAWB1', 'HAWB-B'),
    row('c', 30, 'MAWB2', 'HAWB-C'),
    row('d', 40, 'MAWB1', 'HAWB-A'),
  ];
  const { codeOf, key } = assignLetters(rows, opts());
  ok(codeOf.get('a').text === 'Aa', `first sub of the first group is Aa, got ${codeOf.get('a').text}`);
  ok(codeOf.get('b').text === 'Ab', `second sub is Ab, got ${codeOf.get('b').text}`);
  ok(codeOf.get('c').text === 'Ba', `a new group restarts sub letters, got ${codeOf.get('c').text}`);
  ok(codeOf.get('d').text === 'Aa', 'a repeat of a known sub reuses its letter');
  ok(subIsInformative(key, 'A'), 'a group with two sub-groups should draw its superscript');
  ok(!subIsInformative(key, 'B'), 'a group with one sub-group should NOT — the superscript would say nothing');
  ok(key[0].only === '', 'a multi-sub group has no single-sub name to fold into the key');
  ok(key[1].only === 'HAWB-C', `a single-sub group folds its sub name into the key, got "${key[1].only}"`);
}

// --- 6. tier 1 disabled ------------------------------------------------------------------------------
{
  const rows = [row('a', 10, 'MAWB1', 'Vexley Chemical'), row('b', 20, 'MAWB1', 'Zafrin Oil')];
  const { codeOf, key } = assignLetters(rows, opts({ tier1Enabled: false }));
  ok(codeOf.get('a').g === 'A' && codeOf.get('b').g === 'B', 'with no tier 1, the SUB-groups take the capitals');
  ok(codeOf.get('a').s === '' && codeOf.get('b').s === '', 'and there is no superscript to draw');
  ok(key.map((g) => g.name).join() === 'Vexley Chemical,Zafrin Oil', 'the key names the sub-groups');
  ok(key.every((g) => g.flat), 'those key entries are marked flat');
}
// a piece with no tier-1 ref in a tier-1 plan also falls back to its sub-group
{
  const { codeOf } = assignLetters([row('a', 10, '', 'Loose')], opts());
  ok(codeOf.get('a').g === 'A' && codeOf.get('a').s === '', 'a piece with no consolidation ref keys off its sub-group');
}

// --- 7. overflow past the alphabets, end to end -------------------------------------------------------
{
  const rows = Array.from({ length: 27 }, (_, i) => row('g' + i, i * 10, 'G' + i, 'S' + i));
  const { codeOf } = assignLetters(rows, opts());
  const letters = rows.map((r) => codeOf.get(r.item.id).g);
  ok(new Set(letters).size === 27, `27 groups must get 27 distinct codes, got ${new Set(letters).size}`);
  ok(letters[23] === 'Z' && letters[24] === '1' && letters[26] === '3', `overflow sequence wrong: ...${letters.slice(23).join()}`);
  ok(!letters.includes('I') && !letters.includes('O'), 'overflow must not reintroduce I or O');
}

console.log(`\ninv-letter-codes: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
