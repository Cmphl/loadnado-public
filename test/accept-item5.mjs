// Acceptance for item 5 (persist layer, pure — the UI consent-gate flow is verified in the browser).
//   #7  a no-pallet v3 plan → recognised as older, migrates to v4, ZERO corruption detected. (Also
//       verified live against the user's real 1.6MB no-pallet Hitachi v3 plan, which isn't committed
//       to avoid storing real customer data — a small synthetic stand-in exercises the same paths.)
//   +   a corrupted round-trip v3 plan → migrates to v4, detection lists exactly the stale cartons
//       (transient slabs excluded) — DETECT-ONLY, migration transforms nothing.
import { PLAN_VERSION, planVersionOf, isOlderPlan, detectPalletCorruption, migratePlan, validatePlan } from '../js/core/persist.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };
const load = (f) => JSON.parse(readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8'));

ok(PLAN_VERSION === 4, 'PLAN_VERSION is 4');

// --- #7: clean no-pallet plan ---
{
  const obj = load('synthetic-nopallet.v3.json');
  ok(planVersionOf(obj) === 3 && isOlderPlan(obj), '#7 recognised as older (v3 < 4)');
  const det = detectPalletCorruption(obj);
  ok(det.corrupted.length === 0 && det.palletGroups.length === 0, '#7 NO corruption / no pallet groups');
  const groupsBefore = obj.groups.length, itemsBefore = obj.items.length;
  validatePlan(obj); // migrates in place
  ok(obj.version === 4, '#7 migrates to v4');
  ok(obj.groups.length === groupsBefore && obj.items.length === itemsBefore, '#7 migration transforms nothing (counts unchanged)');
}

// --- corrupted round-trip fixture ---
{
  const obj = load('pallet-roundtrip-v3-legacy.json');
  ok(isOlderPlan(obj), 'corrupted fixture is older');
  const det = detectPalletCorruption(obj);
  ok(det.corrupted.length === 2, `detects exactly 2 stale cartons (got ${det.corrupted.length})`);
  ok(det.corrupted.every((c) => c.kind === 'carton'), 'detected items are cartons (transient slabs excluded)');
  ok(det.palletGroups.length === 2, 'reports 2 minted pallet groups');
  // migration must NOT repair — the corrupted groupIds survive unchanged.
  const before = obj.items.filter((i) => det.corrupted.some((c) => c.id === i.id)).map((i) => i.groupId);
  migratePlan(obj);
  const after = obj.items.filter((i) => det.corrupted.some((c) => c.id === i.id)).map((i) => i.groupId);
  ok(JSON.stringify(before) === JSON.stringify(after) && obj.version === 4, 'DETECT-ONLY: stale groupIds untouched by migration');
}

// --- a current-version plan is NOT flagged older ---
ok(!isOlderPlan({ version: 4, items: [], trucks: [], placements: [] }), 'v4 plan not flagged older');

console.log(`\naccept-item5: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
