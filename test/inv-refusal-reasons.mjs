// Invariant — every refused drop says WHY, and explaining it changed nothing about WHAT is refused.
//
// The explanation layer (core/placement-check.js) made every placement rule return its own refusal
// instead of `false`, and moved the per-piece check out of render/canvas2d.js (single piece) and
// core/group-place.js (group member) into one checkPiece. That is a rewrite of the path behind every
// placement, so the guarantee is checked against the independent reference logic below: the old
// canStack / fits / passesStability, the old computeDrop decision, and the group loop with pallet deck rules. Over
// thousands of seeded random scenes, old and new must agree on `valid` and on `unstable` (the amber
// ghost). A fuzz that never reached a branch would agree vacuously, so coverage of every refusal path
// is asserted too.
//
// Then the explanations themselves: each rule's known-bad input yields exactly its code; a refusal is
// present exactly when the drop is refused; every code has its own sentence; uneven height is told
// apart from overhang (and a piece hidden under a supporting base does not make it "uneven"); the
// single-piece and group paths give the same code for the same situation; and the loose-carton
// policy — the one rule this changed on purpose — now exempts a pallet target in BOTH paths.
import { readFileSync } from 'node:fs';
import { footprint, footprintsOverlap, zRangesOverlap, canStack, fits, whyCantStack, whyNotFits, whyOverRoof } from '../js/core/geometry.js';
import { restingZ, supportAt, passesStability, whyUnstable } from '../js/core/stacking.js';
import { checkPiece, describeRefusal, describeFailures, looseIsBlocked, REFUSAL_ORDER } from '../js/core/placement-check.js';
import { SPELL_DP } from '../js/core/units.js';
import { resolveGroup } from '../js/core/group-place.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; if (fail <= 25) console.log('  ✗ ' + m); } };
const boxOf = (r) => { const f = footprint(r.item, r.placement.rot); return { x: r.placement.x, y: r.placement.y, w: f.w, d: f.d }; };

// ─── THE OLD LOGIC, FROZEN (as it stood before the explanation layer) ───────────────────────────
function OLD_canStack(base, mover, load = 0) {
  if (!base.bearsLoad) return false;
  if (!mover.canBeStacked) return false;
  if (base.maxWeightOnTop != null && load + mover.weight > base.maxWeightOnTop) return false;
  return true;
}
function OLD_fits(truck, box, occupied) {
  const m = truck.margins || { nose: 0, tail: 0, side: 0 };
  if (box.x < m.nose || box.y < m.side) return false;
  if (box.x + box.w > truck.l - m.tail || box.y + box.d > truck.w - m.side) return false;
  for (const o of occupied) if (footprintsOverlap(box, o)) return false;
  return true;
}
function OLD_passesStability(s, itemH, { minSupport = 0.9, tipG = 0.5 } = {}) {
  if (!(s.fraction >= minSupport - 1e-6 && s.centroidOK)) return false;
  if (tipG > 0 && s.lever < tipG * (itemH / 2) - 1e-6) return false;
  return true;
}
function OLD_deckSupportFrac(gx, gy, f, l, w) {
  const ix = Math.max(0, Math.min(gx + f.w, l) - Math.max(gx, 0));
  const iy = Math.max(0, Math.min(gy + f.d, w) - Math.max(gy, 0));
  const a = f.w * f.d;
  return a > 0 ? (ix * iy) / a : 0;
}
// render/canvas2d.js computeDrop's decision, minus the DOM and the height-finding.
function OLD_drop({ truck, item, rot, x, y, z, rows, stacking, loadOn }) {
  const f = footprint(item, rot);
  const box = { x, y, z, w: f.w, d: f.d };
  const occupied = rows.filter((r) => zRangesOverlap(z, item.h, r.placement.z, r.item.h)).map(boxOf);
  let valid, unstable = false;
  if (truck.kind === 'pallet') {
    const clear = !occupied.some((o) => footprintsOverlap(box, o));
    const underRoof = truck.kind === 'flatbed' || z + item.h <= truck.h + 1e-6;
    const onDeck = x > -f.w && y > -f.d && x < truck.l && y < truck.w;
    const baseOk = clear && underRoof && onDeck;
    if (z <= 1e-6) valid = baseOk && OLD_deckSupportFrac(x, y, f, truck.l, truck.w) >= 0.6;
    else {
      const sup = supportAt(item, rot, x, y, z, rows);
      const stackOk = sup.bases.every((b) => OLD_canStack(b.item, item, loadOn(b)));
      const stable = OLD_passesStability(sup, item.h, stacking);
      valid = baseOk && stackOk && stable; unstable = baseOk && stackOk && !stable;
    }
  } else {
    const boundsOk = OLD_fits(truck, box, occupied) && (truck.kind === 'flatbed' || z + item.h <= truck.h + 1e-6);
    if (z > 1e-6) {
      const sup = supportAt(item, rot, x, y, z, rows);
      const stackOk = sup.bases.every((b) => OLD_canStack(b.item, item, loadOn(b)));
      const stable = OLD_passesStability(sup, item.h, stacking);
      valid = boundsOk && stackOk && stable; unstable = boundsOk && stackOk && !stable;
    } else valid = boundsOk;
  }
  return { valid, unstable };
}
// core/group-place.js's loadOn and its old validation loop.
function OLD_loadOn(base, world) {
  const top = base.placement.z + base.item.h, bb = boxOf(base);
  let w = 0;
  for (const r of world) { if (r === base) continue; if (r.placement.z >= top - 1e-6 && footprintsOverlap(bb, boxOf(r))) w += r.item.weight; }
  return w;
}
function referenceGroupOk(rows, world, truck, stacking) {
  for (const r of rows) {
    const f = footprint(r.item, r.rot);
    const box = { x: r.x, y: r.y, z: r.z, w: f.w, d: f.d };
    const occ = world.filter((o) => o.placement.itemId !== r.itemId && zRangesOverlap(r.z, r.item.h, o.placement.z, o.item.h)).map(boxOf);
    // Pallets now use the independent single-carton deck oracle above.
    if (truck.kind === 'pallet') {
      const under = world.filter(o => o.placement.itemId !== r.itemId);
      if (!OLD_drop({ ...r, truck, stacking, rows: under, loadOn: b => OLD_loadOn(b, under) }).valid) return false;
      continue;
    }
    if (!OLD_fits(truck, box, occ)) return false;
    if (truck.kind !== 'flatbed' && r.z + r.item.h > truck.h + 1e-6) return false;
    if (r.z > 1e-6) {
      const under = world.filter((o) => o.placement.itemId !== r.itemId);
      const sup = supportAt(r.item, r.rot, r.x, r.y, r.z, under);
      if (!sup.bases.length) return false;
      if (!sup.bases.every((b) => OLD_canStack(b.item, r.item, OLD_loadOn(b, under)))) return false;
      if (!OLD_passesStability(sup, r.item.h, stacking)) return false;
    }
  }
  return true;
}

// ─── seeded random scenes ───────────────────────────────────────────────────────────────────────
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = mulberry32(0x10AD);
const pick = (a) => a[Math.floor(R() * a.length)];
const between = (a, b) => a + R() * (b - a);
const int = (a, b) => Math.floor(between(a, b + 1));
const maybeRound = (v) => (R() < 0.5 ? Math.round(v) : v);   // flush edges, so OVERLAP_EPS is exercised
const TRUCKS = [
  { kind: 'trailer', l: 120, w: 100, h: 110 },
  { kind: 'trailer', l: 120, w: 100, h: 90, margins: { nose: 6, tail: 12, side: 2 } },
  { kind: 'pallet', l: 48, w: 40, h: 60 },
  { kind: 'flatbed', l: 120, w: 100, h: 50 },
];
const randItem = (id) => ({ id, description: pick(['Crate', 'Carton', 'Drum', 'Machine parts']),
  l: int(10, 50), w: int(10, 45), h: int(8, 50), weight: int(10, 400), kind: pick(['carton', 'other']),
  bearsLoad: R() < 0.8, canBeStacked: R() < 0.85, maxWeightOnTop: R() < 0.3 ? int(20, 300) : null });
function scene() {
  const truck = pick(TRUCKS);
  const rows = [];
  for (let i = 0, n = int(0, 6); i < n; i++) {
    const item = randItem('r' + i), rot = pick([0, 90]), f = footprint(item, rot);
    const x = maybeRound(between(-5, truck.l - f.w + 5)), y = maybeRound(between(-5, truck.w - f.d + 5));
    rows.push({ item, placement: { itemId: item.id, x, y, z: restingZ(item, rot, x, y, rows), rot } });
  }
  const item = randItem('mover'), rot = pick([0, 90]), f = footprint(item, rot);
  const x = maybeRound(between(-f.w * 0.8, truck.l + 4)), y = maybeRound(between(-f.d * 0.8, truck.w + 4));
  const tops = [0, ...rows.map((r) => r.placement.z + r.item.h)];
  const roll = R();
  const z = roll < 0.6 ? restingZ(item, rot, x, y, rows) : roll < 0.9 ? pick(tops) : between(1, 80);
  const stacking = { minSupport: pick([0.9, 0.75, 0.5, 0]), tipG: pick([0.5, 0.5, 0]) };
  return { truck, rows, item, rot, x, y, z, stacking, loadOn: (b) => OLD_loadOn(b, rows) };
}

// ─── 1. old and new agree, single piece ─────────────────────────────────────────────────────────
const seen = {};
let validCount = 0, agree = 0, N = 20000, mismatch = null;
for (let i = 0; i < N; i++) {
  const s = scene();
  const old = OLD_drop(s);
  const c = checkPiece({ ...s, palletRules: s.truck.kind === 'pallet' });
  if (old.valid === c.valid && old.unstable === c.unstable) agree++;
  else if (!mismatch) mismatch = { old, valid: c.valid, unstable: c.unstable, codes: c.refusals.map((r) => r.code), kind: s.truck.kind, z: s.z };
  if (c.valid) validCount++;
  if (c.valid !== (c.refusals.length === 0)) { ok(false, 'a refusal is present exactly when the drop is refused'); break; }
  for (const r of c.refusals) seen[r.code] = (seen[r.code] || 0) + 1;
}
ok(agree === N, `single-piece verdicts agree with the old logic in all ${N} scenes (${agree})${mismatch ? ' — first mismatch ' + JSON.stringify(mismatch) : ''}`);
ok(validCount > 1000 && validCount < N - 1000, `the fuzz reaches both valid and refused drops (${validCount} valid)`);
for (const code of ['hits', 'pastFloor', 'roof', 'moverNoStack', 'baseNoLoad', 'weightCap', 'overhang', 'uneven', 'floating', 'tip', 'offPallet', 'deck']) {
  ok((seen[code] || 0) >= 10, `the fuzz reached the "${code}" refusal (${seen[code] || 0}×) — else agreement there proves nothing`);
}

// ─── 2. old and new agree, group move ───────────────────────────────────────────────────────────
let gAgree = 0, gN = 4000, gOk = 0, gMismatch = null;
let gCollectBad = null, gMulti = 0;
for (let i = 0; i < gN; i++) {
  const s = scene();
  const base = randItem('g0'), top = randItem('g1'), side = randItem('g2');
  const members = [{ itemId: 'g0', item: base, rot: 0, tipped: false, ddx: 0, ddy: 0, ddz: 0 }];
  if (R() < 0.6) members.push({ itemId: 'g1', item: top, rot: 0, tipped: false, ddx: int(-5, 10), ddy: int(-5, 10), ddz: base.h });
  if (R() < 0.4) members.push({ itemId: 'g2', item: side, rot: 0, tipped: false, ddx: base.l + int(0, 6), ddy: 0, ddz: 0 });
  const gArgs = { members, truck: s.truck, others: s.rows, at: { x: maybeRound(between(-5, s.truck.l)), y: maybeRound(between(-5, s.truck.w)) },
    reseat: R() < 0.5, stacking: s.stacking };
  const res = resolveGroup(gArgs);
  // `collect` (every failing member, for the tooltip) changes WHAT IS REPORTED, never the verdict or
  // the first failure — the nearest-fit search and the commit read those without it.
  const all = resolveGroup({ ...gArgs, collect: true });
  if (all.ok !== res.ok || all.why !== res.why || all.failed !== res.failed || all.failures.length < res.failures.length
    || (!res.ok && res.failures.length !== 1)) { gCollectBad = gCollectBad || { res: res.why, all: all.why, n: all.failures.length }; }
  if (all.failures.length > 1) gMulti++;
  const world = [...s.rows, ...res.rows.map((r) => ({ item: r.item, placement: { itemId: r.itemId, x: r.x, y: r.y, z: r.z, rot: r.rot } }))];
  const old = referenceGroupOk(res.rows, world, s.truck, s.stacking);
  if (old === res.ok) gAgree++; else if (!gMismatch) gMismatch = { old, new: res.ok, why: res.why };
  if (res.ok) gOk++;
  if (!res.ok && !(res.refusals?.length && res.why === res.refusals[0].code && res.failed)) { ok(false, 'a refused group names its reason and its member'); break; }
}
ok(!gCollectBad, `collecting every failure leaves the verdict and the first failure alone${gCollectBad ? ' — ' + JSON.stringify(gCollectBad) : ''}`);
ok(gMulti > 50, `and the fuzz reaches groups with more than one failing member (${gMulti})`);
ok(gAgree === gN, `group verdicts agree with the reference loop in all ${gN} scenes (${gAgree})${gMismatch ? ' — ' + JSON.stringify(gMismatch) : ''}`);
ok(gOk > 200 && gOk < gN - 200, `the group fuzz reaches both outcomes (${gOk} ok)`);

// ─── 3. the yes/no forms are the old ones ───────────────────────────────────────────────────────
let yn = 0;
for (let i = 0; i < 20000; i++) {
  const a = randItem('a'), b = randItem('b'), load = R() < 0.5 ? 0 : int(0, 300);
  const t = pick(TRUCKS), box = { x: maybeRound(between(-10, t.l)), y: maybeRound(between(-10, t.w)), w: int(5, 60), d: int(5, 60) };
  const occ = Array.from({ length: int(0, 3) }, () => ({ x: maybeRound(between(0, t.l)), y: maybeRound(between(0, t.w)), w: int(5, 40), d: int(5, 40) }));
  const sup = { fraction: R(), centroidOK: R() < 0.8, lever: between(0, 30) }, h = int(5, 60);
  const st = { minSupport: pick([0.9, 0.5, 0]), tipG: pick([0.5, 0]) };
  if (canStack(a, b, load) === OLD_canStack(a, b, load) && fits(t, box, occ) === OLD_fits(t, box, occ)
    && passesStability(sup, h, st) === OLD_passesStability(sup, h, st)) yn++;
}
ok(yn === 20000, `canStack / fits / passesStability answer exactly as before (${yn}/20000)`);

// ─── 4. each rule's known-bad input yields exactly its code ─────────────────────────────────────
const crate = { description: 'Crate', bearsLoad: true, canBeStacked: true, maxWeightOnTop: 200, weight: 100 };
ok(whyCantStack(crate, { ...crate, canBeStacked: false })?.code === 'moverNoStack', 'a piece that can’t be stacked → moverNoStack');
ok(whyCantStack({ ...crate, bearsLoad: false }, crate)?.code === 'baseNoLoad', 'a base that bears no load → baseNoLoad');
const wc = whyCantStack(crate, { ...crate, weight: 150 }, 110);
ok(wc?.code === 'weightCap' && wc.cap === 200 && wc.would === 260, `over the weight cap → weightCap with its numbers (${JSON.stringify(wc)})`);
const T = { kind: 'trailer', l: 100, w: 80, h: 90, margins: { nose: 6, tail: 10, side: 2 } };
ok(whyNotFits(T, { x: 3, y: 10, w: 10, d: 10 }, [])?.side === 'nose', 'inside the nose clearance → pastFloor/nose');
ok(whyNotFits(T, { x: 85, y: 10, w: 10, d: 10 }, [])?.side === 'tail', 'into the tail clearance → pastFloor/tail');
ok(whyNotFits(T, { x: 20, y: 75, w: 10, d: 10 }, [])?.side === 'side', 'past the side clearance → pastFloor/side');
const hit = whyNotFits(T, { x: 20, y: 10, w: 10, d: 10 }, [{ x: 25, y: 12, w: 10, d: 10, name: 'Fennet pallet' }]);
ok(hit?.code === 'hits' && hit.name === 'Fennet pallet', 'a collision names what it hits');
const rf = whyOverRoof(T, 80, 18);
ok(rf?.code === 'roof' && rf.top === 98 && rf.ceiling === 90, 'over the ceiling → roof with top and ceiling');
ok(whyOverRoof({ kind: 'flatbed', h: 50 }, 80, 18) === null, 'a flatbed has no ceiling');
ok(whyOverRoof({ kind: 'pallet', h: 60 }, 50, 18)?.pallet === true, 'a pallet’s ceiling is flagged as its max height');
ok(whyUnstable({ fraction: 0.5, centroidOK: true, lever: 20 }, 10, { minSupport: 0.9 })?.code === 'overhang', 'too little support → overhang');
ok(whyUnstable({ fraction: 1, centroidOK: true, lever: 2 }, 40, { minSupport: 0.9, tipG: 0.5 })?.code === 'tip', 'too tall for its lever → tip');

// ─── 5. uneven vs overhang, built by hand ───────────────────────────────────────────────────────
const TR = { kind: 'trailer', l: 300, w: 100, h: 110 };
const row = (id, l, w, h, x, y, z, extra = {}) => ({ item: { id, description: id, l, w, h, weight: 100, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, ...extra }, placement: { itemId: id, x, y, z, rot: 0 } });
const mover = { id: 'M', description: 'Carton', l: 40, w: 40, h: 18, weight: 40, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null };
{ // straddles a 45" crate and a 40" crate side by side → rests on the 45, 50% carried, the rest over a LOWER top
  const rows = [row('High crate', 30, 40, 45, 0, 0, 0), row('Low crate', 30, 40, 40, 30, 0, 0)];
  const c = checkPiece({ truck: TR, item: mover, x: 10, y: 0, z: 45, rows });
  const u = c.refusals.find((r) => r.code === 'uneven');
  ok(!!u && u.high === 45 && u.low === 40, `spanning a 45 top and a 40 top → uneven 45/40 (${JSON.stringify(c.refusals)})`);
  ok(/two heights, 45 inches and 40 inches/.test(describeRefusal(u || {})), 'and says both heights');
}
{ // hangs off the crate over EMPTY floor → overhang, not uneven
  const rows = [row('Crate', 30, 40, 45, 0, 0, 0)];
  const c = checkPiece({ truck: TR, item: mover, x: 10, y: 0, z: 45, rows });
  ok(c.refusals.some((r) => r.code === 'overhang') && !c.refusals.some((r) => r.code === 'uneven'), 'over empty floor → overhang, not uneven');
}
{ // a short piece hidden UNDER the supporting crate is not "under the mover" — still overhang
  const rows = [row('Pad', 30, 40, 5, 0, 0, 0), row('Crate', 30, 40, 40, 0, 0, 5)];
  const c = checkPiece({ truck: TR, item: mover, x: 10, y: 0, z: 45, rows });
  ok(c.refusals.some((r) => r.code === 'overhang') && !c.refusals.some((r) => r.code === 'uneven'), 'a piece hidden beneath the base does not make it uneven');
}
{ // W/S level with nothing under it
  const c = checkPiece({ truck: TR, item: mover, x: 150, y: 0, z: 30, rows: [] });
  ok(c.refusals[0]?.code === 'floating', 'a height with nothing under it → floating');
}

// ─── 6. single piece and group give the same code for the same situation ────────────────────────
for (const [label, rows, at, want] of [
  ['onto a crate that bears no load', [row('Crate', 50, 50, 45, 0, 0, 0, { bearsLoad: false })], { x: 5, y: 5 }, 'baseNoLoad'],
  ['into another piece', [row('Crate', 50, 50, 45, 0, 0, 0)], { x: 5, y: 5, z: 0 }, 'hits'],
  ['through the roof', [row('Tall crate', 50, 50, 100, 0, 0, 0)], { x: 5, y: 5 }, 'roof'],
]) {
  const z = at.z ?? restingZ(mover, 0, at.x, at.y, rows);
  const single = checkPiece({ truck: TR, item: mover, x: at.x, y: at.y, z, rows, loadOn: (b) => OLD_loadOn(b, rows) });
  const group = resolveGroup({ members: [{ itemId: 'M', item: mover, rot: 0, tipped: false, ddx: 0, ddy: 0, ddz: z }], truck: TR, others: rows, at: { x: at.x, y: at.y } });
  ok(single.refusals[0]?.code === want && group.why === want, `${label}: single "${single.refusals[0]?.code}" and group "${group.why}" both say ${want}`);
}

// ─── 7. every code has its own sentence, and the numbers read right ─────────────────────────────
const samples = { looseBlocked: {}, palletOnPallet: {}, moverNoStack: {}, baseNoLoad: { base: 'Crate' }, layers: { limit: 2, layer: 3 },
  weightCap: { base: 'Crate', cap: 200, would: 260 }, crush: { base: 'Crate', mover: 120, under: 80 }, roof: { top: 98, ceiling: 90 },
  hits: { name: 'Fennet pallet' }, pastFloor: { side: 'tail', margin: 6 }, offPallet: {}, uneven: { high: 45, low: 40 },
  overhang: { carried: 0.6, need: 0.9 }, floating: {}, tip: {}, deck: { onDeck: 0.4, need: 0.6 } };
for (const code of REFUSAL_ORDER) {
  const t = describeRefusal({ code, ...samples[code] });
  ok(t && !/can.t go here$/.test(t), `"${code}" has its own wording (${t})`);
}
ok(/only 89% supported — it needs 90%/.test(describeRefusal({ code: 'overhang', carried: 0.896, need: 0.9 })), 'carried support rounds DOWN, so it never reads "90% — needs 90%"');
ok(/reach 90\.1 inches, but the roof is 90 inches — 0\.1 inches too high/.test(describeRefusal({ code: 'roof', top: 90.01, ceiling: 90 })), 'an amount over the roof rounds UP, never "0 inches too high" — and so does the height it reaches, or it reads "90 inches, but the roof is 90 inches"');
ok(/the roof is 101\.6 centimeters — 25\.4 centimeters too high/.test(describeRefusal({ code: 'roof', top: 50, ceiling: 40 }, { lengthUnit: 'cm' })), 'lengths follow the operator’s unit');

// GRAMMAR. Every reason is a whole sentence: capitalised, no article before a number ("a 18 in top"
// shipped — the article depends on how a number is SAID, so the sentences never put one there), and
// a group move names the failing member AS the subject ("Crate would…"), never as a "Crate: " label
// stuck in front of a sentence about "this piece".
const forms = [{}, { lengthUnit: 'cm', weightUnit: 'kg' }, { subject: 'Crate' }];
const bad = [];
for (const code of REFUSAL_ORDER) for (const o of forms) {
  const t = describeRefusal({ code, ...samples[code] }, o);
  if (!/^[A-Z]/.test(t)) bad.push(`not capitalised: ${t}`);
  if (/\b(a|an) \d/i.test(t)) bad.push(`article before a number: ${t}`);
  if (/^\w+: /.test(t)) bad.push(`label prefix: ${t}`);
  if (o.subject && /this piece/i.test(t)) bad.push(`subject given but still "this piece": ${t}`);
}
ok(!bad.length, `every reason reads as a sentence:\n    ${bad.join('\n    ')}`);
ok(/^Crate would be only 60% supported/.test(describeRefusal({ code: 'overhang', ...samples.overhang }, { subject: 'Crate' })), 'a group names its member as the subject');
// PROOF IT CAN FAIL: the wording that shipped trips both rules.
ok(/\b(a|an) \d/i.test('Spans a 45 in top and a 18 in top — can’t sit level') && /^\w+: /.test('Crate: Only 64% supported — needs 90%'),
  'known-bad wording was NOT caught by the grammar checks');

// UNITS. Every measure in every reason is spelled out ("8 inches", not "8 in") and in the OPERATOR'S
// units — no inch or pound leaks into a metric sentence — and the number is the right conversion at
// that unit's precision. Checked for every code, every length unit, both weight units.
{
  const LEN = { in: ['inch', 'inches', 1], cm: ['centimeter', 'centimeters', 2.54], mm: ['millimeter', 'millimeters', 25.4],
    m: ['meter', 'meters', 0.0254], ft: ['foot', 'feet', 1 / 12], yd: ['yard', 'yards', 1 / 36] };
  const WT = { lb: ['pound', 'pounds', 1], kg: ['kilogram', 'kilograms', 1 / 2.2046226218] };
  const allWords = [...Object.values(LEN), ...Object.values(WT)].flatMap((v) => v.slice(0, 2));
  const abbrev = /\d\s?(in|cm|mm|m|ft|yd|lb|kg)\b/;
  const leaks = [];
  // Canonical measures each sample carries, so the printed numbers can be checked against them.
  const lens = { roof: [98, 90, 8], pastFloor: [6], uneven: [45, 40] }, wts = { weightCap: [200, 260], crush: [120, 80] };
  for (const [lu, [, lPl, lPer]] of Object.entries(LEN)) for (const [wu, [, wPl, wPer]] of Object.entries(WT)) {
    for (const code of REFUSAL_ORDER) {
      const t = describeRefusal({ code, ...samples[code] }, { lengthUnit: lu, weightUnit: wu });
      if (abbrev.test(t)) leaks.push(`[${lu}/${wu}] abbreviation: ${t}`);
      // Words of any OTHER unit must not appear. ("inch" also matches inside "inches": compare whole words.)
      for (const w of allWords) if (new RegExp(`\\b${w}\\b`).test(t) && ![...LEN[lu].slice(0, 2), ...WT[wu].slice(0, 2)].includes(w)) leaks.push(`[${lu}/${wu}] wrong unit "${w}": ${t}`);
      const nums = (re) => [...t.matchAll(re)].map((m) => Number(m[1].replace(/,/g, '')));
      if (lens[code]) for (const v of nums(new RegExp(`([\\d,.]+) (?:${LEN[lu][0]}|${lPl})\\b`, 'g'))) {
        if (!lens[code].some((c) => Math.abs(c * lPer - v) <= 10 ** -(SPELL_DP[lu]) + 1e-9)) leaks.push(`[${lu}] ${v} ${lPl} is no sample length: ${t}`);
      }
      if (wts[code]) for (const v of nums(new RegExp(`([\\d,.]+) (?:${WT[wu][0]}|${wPl})\\b`, 'g'))) {
        if (!wts[code].some((c) => Math.abs(c * wPer - v) <= 10 ** -(SPELL_DP[wu]) + 1e-9)) leaks.push(`[${wu}] ${v} ${wPl} is no sample weight: ${t}`);
      }
    }
  }
  ok(!leaks.length, `every reason follows the operator's units, spelled out:\n    ${leaks.slice(0, 12).join('\n    ')}`);
  ok(describeRefusal({ code: 'pastFloor', side: 'tail', margin: 12 }, { lengthUnit: 'ft' }).includes('(1 foot)'), 'exactly one reads singular');
  ok(/0\.025 meters too high/.test(describeRefusal({ code: 'roof', top: 110.98, ceiling: 110 }, { lengthUnit: 'm' })),
    'metres keep millimetre precision — one decimal would say 0.1 m, which is ten centimetres off');
  // PROOF IT CAN FAIL: the wording that shipped is caught by the abbreviation rule.
  ok(abbrev.test('The stack would reach 118 in — 8 in over'), 'known-bad (abbreviated units) was NOT caught');
}

// ALL REASONS. The tooltip shows every reason a landing is refused, not the first and a count —
// for a group, every failing member's (core/placement-check.describeFailures over group-place's
// `collect`). Two repeats are merged because they say the same thing twice: an identical sentence,
// and any roof overrun but the worst.
{
  const item = (id, extra = {}) => ({ id, description: id, l: 40, w: 40, h: 20, weight: 50, bearsLoad: true, canBeStacked: true, maxWeightOnTop: null, ...extra });
  const mem = (it, ddx, ddy, ddz) => ({ itemId: it.id, item: it, rot: 0, tipped: false, ddx, ddy, ddz });
  // Two riders on a lid that bears no load, beside each other: both fail, for the same base.
  const lid = item('Lid', { l: 80, bearsLoad: false });
  const a = item('Brillan'), b = item('Drexo');
  const members = [mem(lid, 0, 0, 0), mem(a, 0, 0, 20), mem(b, 40, 0, 20)];
  const first = resolveGroup({ members, truck: TR, others: [], at: { x: 50, y: 0 } });
  const all = resolveGroup({ members, truck: TR, others: [], at: { x: 50, y: 0 }, collect: true });
  ok(first.failures.length === 1 && all.failures.length === 2, `collect reports both riders (${all.failures.length}), the default stops at one`);
  const names = { Lid: 'Lid', Brillan: 'Brillan', Drexo: 'Drexo' };
  const said = describeFailures(all.failures, { nameOf: (id) => names[id] });
  ok(said.length === 1 && /^Lid doesn’t bear weight/.test(said[0]), `the same sentence twice is said once: ${JSON.stringify(said)}`);

  // Different reasons on different members: all of them, ordered by REFUSAL_ORDER across members.
  const f = [{ itemId: 'Brillan', refusals: [{ code: 'overhang', carried: 0.5, need: 0.9 }] },
             { itemId: 'Drexo', refusals: [{ code: 'hits', name: 'Fennet' }, { code: 'tip' }] }];
  const t = describeFailures(f, { nameOf: (id) => id });
  ok(t.length === 3, `three reasons, three sentences: ${JSON.stringify(t)}`);
  ok(/^Drexo would hit Fennet/.test(t[0]) && /^Brillan would be only 50%/.test(t[1]) && /^Drexo is too tall/.test(t[2]),
    `ordered hits → overhang → tip whatever member they came from: ${JSON.stringify(t)}`);
  // One stack, one height: only the worst roof overrun is said.
  const roofs = describeFailures([{ itemId: 'A', refusals: [{ code: 'roof', top: 112, ceiling: 110 }] },
    { itemId: 'B', refusals: [{ code: 'roof', top: 118, ceiling: 110 }] }], { nameOf: (id) => id });
  ok(roofs.length === 1 && /reach 118 inches/.test(roofs[0]), `only the worst overrun: ${JSON.stringify(roofs)}`);
  // A single piece: no member name, "This piece".
  ok(describeFailures([{ itemId: null, refusals: [{ code: 'tip' }, { code: 'hits', name: 'Fennet' }] }]).join(' | ')
    === 'This piece would hit Fennet | This piece is too tall for its support — it would tip', 'a single piece: every reason, in order');
  // ONE piece, several rules at once: each family reports EVERY reason, not its first. A 400 lb
  // carton onto a 300 lb crate that bears no load, with No crush on: the base rule AND the crush
  // rule both fire — the first-only form showed "doesn't bear weight" and hid the other.
  {
    const crate = row('Crate', 40, 40, 100, 0, 0, 0, { bearsLoad: false, weight: 300 });
    const heavy = { ...mover, weight: 400 };
    const c = checkPiece({ truck: TR, item: heavy, x: 0, y: 0, z: 100, rows: [crate], stacking: { noCrush: true } });
    const codes = c.refusals.map((r) => r.code);
    ok(['baseNoLoad', 'crush', 'roof'].every((k) => codes.includes(k)), `every rule that fires is reported: ${JSON.stringify(codes)}`);
    ok(whyCantStack(crate.item, heavy, 0, { noCrush: true })?.code === 'baseNoLoad', 'the single-reason form is still the first of them');
    // Two pieces hit: both named. Past a wall AND hitting: both said.
    const two = checkPiece({ truck: TR, item: mover, x: -5, y: 0, z: 0, rows: [row('Brillan', 20, 20, 20, 0, 0, 0), row('Drexo', 20, 20, 20, 0, 20, 0)] });
    const t2 = describeFailures([{ itemId: null, refusals: two.refusals }]);
    ok(t2.some((x) => /hit Brillan/.test(x)) && t2.some((x) => /hit Drexo/.test(x)) && t2.some((x) => /past the nose wall/.test(x)),
      `every collision and the wall: ${JSON.stringify(t2)}`);
    // PROOF IT CAN FAIL: the first-only forms say one of these and hide the rest.
    ok(c.refusals.length > 1 && two.refusals.length > 2, 'known-bad (first reason per rule family) was NOT shown to hide anything');
  }
  // PROOF IT CAN FAIL: the first reason alone — what the tooltip used to show — leaves two of three unsaid.
  ok(describeRefusal(f[0].refusals[0]) !== t.join(' | ') && t.length > 1, 'known-bad (first reason only) was NOT caught');
  // Structure: the tooltip is handed the LIST — no "+N more".
  const canvas = readFileSync(new URL('../js/render/canvas2d.js', import.meta.url), 'utf8');
  ok(/showTip\(canvas, reasons,/.test(canvas) && !/more\)`/.test(canvas), 'canvas2d hands the tooltip every reason');
  ok(/resolveStack\(L, gx, gy, drag\.stack, \{ collect: true \}\)/.test(canvas), 'the hover path collects every failing member');
}

// ─── 8. the loose-carton policy: the one rule changed on purpose ────────────────────────────────
const carton = { kind: 'carton' };
ok(looseIsBlocked({ policy: 'block', item: carton, fromStaging: true, truck: { kind: 'trailer' } }), 'block: a carton from staging onto a trailer is refused');
ok(!looseIsBlocked({ policy: 'block', item: carton, fromStaging: true, truck: { kind: 'pallet' } }), 'block: onto a PALLET it is allowed — palletizing is what the policy asks for');
ok(!looseIsBlocked({ policy: 'block', item: carton, fromStaging: false, truck: { kind: 'trailer' } }), 'block: a carton already on a truck, moved, is allowed');
ok(!looseIsBlocked({ policy: 'warn', item: carton, fromStaging: true, truck: { kind: 'trailer' } }), 'warn: not refused');
ok(!looseIsBlocked({ policy: 'block', item: { kind: 'other' }, fromStaging: true, truck: { kind: 'trailer' } }), 'block: a crate is not a loose carton');
const lb = checkPiece({ truck: TR, item: mover, x: 150, y: 0, z: 0, rows: [], looseBlocked: true });
ok(!lb.valid && lb.refusals[0].code === 'looseBlocked' && !lb.unstable, 'a blocked loose carton is refused first, and red rather than amber');

console.log(fail ? `inv-refusal-reasons: ${pass} passed, ${fail} FAILED` : `inv-refusal-reasons: ${pass} passed`);
process.exit(fail ? 1 : 0);
