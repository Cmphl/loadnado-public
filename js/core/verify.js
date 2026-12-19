// verify.js — live group verification. Claimed (expected) vs actual (entered).
// Same instinct as Sumari shadow verification: surface the gap immediately, not at export.

import { densityPcf, densityLooksWrong } from './units.js';

/**
 * Aggregate the items currently assigned to a group.
 * @param {CargoItem[]} items  items already filtered to this group, OR pass all + groupId
 */
export function tallyGroup(items) {
  let pieces = 0, weight = 0, volumeIn3 = 0;
  for (const it of items) {
    pieces += 1;
    weight += it.weight;
    volumeIn3 += it.l * it.w * it.h;
  }
  return { pieces, weight, volumeIn3 };
}

/**
 * Compare a group's live tally against its expected target.
 * Returns per-field status: 'ok' | 'short' | 'over' | 'unset', plus row-level density flags.
 * @param {Group} group           has .expected {pieces, weight} or null
 * @param {CargoItem[]} items      items in this group
 * @param {Object} [tol]          tolerances {weightPct}
 */
export function verifyGroup(group, items, tol = { weightPct: 2 }) {
  const actual = tallyGroup(items);
  const exp = group.expected;

  const pieceStatus =
    !exp || exp.pieces == null ? 'unset'
    : actual.pieces < exp.pieces ? 'short'
    : actual.pieces > exp.pieces ? 'over' : 'ok';

  let weightStatus = 'unset';
  if (exp && exp.weight != null) {
    const band = exp.weight * (tol.weightPct / 100);
    weightStatus =
      actual.weight < exp.weight - band ? 'short'
      : actual.weight > exp.weight + band ? 'over' : 'ok';
  }

  // Row-level: any item whose density is implausible (likely a mis-keyed dim/unit).
  const densityFlags = items
    .map(it => ({ id: it.id, pcf: densityPcf(it) }))
    .filter(r => densityLooksWrong(r.pcf));

  return { actual, expected: exp, pieceStatus, weightStatus, densityFlags };
}
