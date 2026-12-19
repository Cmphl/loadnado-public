// Invariant — every row of the equipment catalog is internally coherent, and the factory that
// builds a truck from one hands back a DEEP COPY.
//
// This catalog had no test at all through twelve entries. It is pure data, which is exactly why a
// wrong number survives: a mistyped axle x is not a crash, it is a centre-of-gravity readout that
// is quietly wrong on every load ever planned on that equipment. The Sprinter rows added here were
// hand-computed (steer 60" ahead of the cargo floor, drive at wheelbase - 60), so the arithmetic
// that placed them is the arithmetic this pins.
//
// The load-bearing relationship is the one worth stating: `supports` is the two-point approximation
// the weight model actually reads, and `axles` is what gets DRAWN. They are separate fields that
// must agree, or the picture shows an axle where no load is carried. In every row the LAST axle's
// x is the SECOND support's x — a trailer's rear tandem, a box truck's or van's drive axle. The
// first support is the other bearing point and is NOT an axle: a trailer's kingpin (at `kingpin`,
// no cap, because the tractor carries it) or a cab-forward vehicle's steer axle, which sits AHEAD
// of the cargo box and therefore at a NEGATIVE x.
//
// PROOF IT CAN FAIL: the row checks live in ONE function (rowProblems) that is run over the real
// catalog and over known-bad rows — a real row with one number mistyped — each of which must be named.
import { EQUIPMENT, equipmentList, truckFromEquipment } from '../js/core/equipment.js';
import { DOT_BASELINE } from '../js/core/model.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

ok(EQUIPMENT.length >= 10, `catalog is populated (${EQUIPMENT.length} entries)`);
ok(new Set(EQUIPMENT.map((e) => e.id)).size === EQUIPMENT.length, 'equipment ids are unique');
ok(equipmentList().length === EQUIPMENT.length, 'equipmentList() covers the catalog');

/** Every way a row can be incoherent, as named problems — empty for a good row. ONE function, run
 *  over the real catalog AND over known-bad rows below, so the checks are shown to bite. */
function rowProblems(e) {
  const bad = [];
  const need = (c, m) => { if (!c) bad.push(m); };
  need([e.l, e.w, e.h].every((n) => Number.isFinite(n) && n > 0), 'l/w/h are positive numbers');
  need(Number.isFinite(e.gross) && e.gross > 0, 'gross payload is a positive number');
  need(Array.isArray(e.supports) && e.supports.length === 2, 'has exactly two support points');
  need(Array.isArray(e.axles) && e.axles.length >= 1, 'has at least one axle');
  if (!Array.isArray(e.supports) || e.supports.length !== 2 || !Array.isArray(e.axles) || !e.axles.length) return bad;
  // A cap names a real DOT_BASELINE key, or is null (the kingpin — the tractor carries that load).
  for (const s of e.supports) need(s.cap === null || Object.hasOwn(DOT_BASELINE, s.cap), `support cap "${s.cap}" is a real limit key`);
  // The drawn rear axle and the rear bearing point are the same place.
  const rearAxle = e.axles[e.axles.length - 1];
  need(rearAxle.x === e.supports[1].x, `rear axle x (${rearAxle.x}) === rear support x (${e.supports[1].x})`);
  // The rear axle carries the box, so it lies under it — never off either end.
  need(rearAxle.x > 0 && rearAxle.x < e.l, `rear axle ${rearAxle.x} lies within the cargo length 0..${e.l}`);
  // Front bearing point: a kingpin at `kingpin`, or a steer axle AHEAD of the cargo box.
  if (e.kingpin != null) {
    need(e.supports[0].x === e.kingpin, `kingpin support sits at kingpin (${e.kingpin})`);
    need(e.supports[0].cap === null, 'kingpin carries no axle cap (the tractor does)');
  } else {
    need(e.supports[0].x < 0, `steer axle is ahead of the cargo box (x=${e.supports[0].x})`);
  }
  return bad;
}

for (const e of EQUIPMENT) for (const m of rowProblems(e)) ok(false, `${e.id}: ${m}`);
pass += EQUIPMENT.length;

// --- PROOF IT CAN FAIL. Each known-bad row is a real row with ONE number mistyped — the failure this
// file exists for, which is not a crash but a quietly wrong readout — and must be named.
{
  const base = EQUIPMENT.find((e) => e.kingpin != null), van = EQUIPMENT.find((e) => e.kingpin == null);
  const clone = (e) => JSON.parse(JSON.stringify(e));
  const cases = [];
  if (base) {
    const a = clone(base); a.axles[a.axles.length - 1].x += 12; cases.push(['rear axle moved off the rear support', a, /rear axle x/]);
    const b = clone(base); b.supports[0].cap = Object.keys(DOT_BASELINE)[0]; cases.push(['kingpin given an axle cap', b, /kingpin carries no axle cap/]);
    const c = clone(base); c.supports[0].x = base.kingpin + 6; cases.push(['kingpin support off the kingpin', c, /kingpin support sits at kingpin/]);
    const d = clone(base); d.axles[d.axles.length - 1].x = d.supports[1].x = d.l + 10; cases.push(['rear axle beyond the tail', d, /lies within the cargo length/]);
  }
  if (van) { const e = clone(van); e.supports[0].x = 30; cases.push(['steer axle under the cargo box', e, /steer axle is ahead/]); }
  ok(cases.length === 5, `built the known-bad rows (${cases.length})`);
  for (const [name, row, want] of cases) ok(rowProblems(row).some((m) => want.test(m)), `known-bad (${name}) was NOT caught: ${JSON.stringify(rowProblems(row))}`);
}

// --- The two rows this change added, pinned by the arithmetic that produced them.
for (const [id, wb] of [['spr144', 144], ['spr170', 170]]) {
  const e = EQUIPMENT.find((x) => x.id === id);
  ok(!!e, `${id} is in the catalog`);
  if (!e) continue;   // report the miss; never throw past it — a crashed test tells you nothing
  ok(e.supports[0].x === -60, `${id}: steer 60" ahead of the cargo floor (same cab on both)`);
  ok(e.axles[0].x === wb - 60, `${id}: drive axle at wheelbase - 60 = ${wb - 60}`);
  ok(e.w === 53, `${id}: width is the between-the-arches figure, not the 70" max interior width`);
  ok(e.h === 79, `${id}: high-roof standing height`);
}

// --- The factory DEEP-COPIES. A shared axle array would let one truck's edit rewrite the catalog
// for every truck built afterwards, which is a corruption that outlives the plan that caused it.
// truckFromEquipment throws on an unknown id (correctly), so run this against whatever the first
// catalog row actually is rather than a hard-coded id — an earlier assertion already reports a
// missing row, and this section should test copying, not re-report that.
const probe = EQUIPMENT[0], ax0 = probe.axles[0].x, sp0 = probe.supports[0].x;
const a = truckFromEquipment(probe.id);
a.axles[0].x = 9999; a.supports[0].x = 9999;
const b = truckFromEquipment(probe.id);
ok(b.axles[0].x === ax0, 'mutating a built truck does not rewrite the catalog (axles)');
ok(b.supports[0].x === sp0, 'mutating a built truck does not rewrite the catalog (supports)');
ok(EQUIPMENT[0].axles[0].x === ax0, 'catalog entry itself is untouched');

console.log(fail ? `inv-equipment-catalog: ${pass} passed, ${fail} FAILED` : `inv-equipment-catalog: ${pass} passed`);
process.exit(fail ? 1 : 0);
