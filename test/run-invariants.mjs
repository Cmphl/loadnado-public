// test/run-invariants.mjs — runs every inv-*.mjs invariant in one shot. Each invariant file is a
// standalone process.exit()-ing script (so it can also be run alone: `node test/inv-<name>.mjs`), so
// this runner spawns each as its own child process rather than importing them — importing would let
// the first file's process.exit() kill the whole run before the rest execute.
//
// Order matches the locked build order (docs brief "executable invariants, phase 1"), not alphabetical
// — kept explicit here so a new invariant has to be added on purpose, not picked up silently by a glob.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = dirname(fileURLToPath(import.meta.url));
const INVARIANTS = [
  'inv-calc-purity.mjs',
  'inv-portrait-rotation.mjs',
  'inv-unit-resolution.mjs',
  'inv-carton-identity.mjs',
  'inv-weight-consistency.mjs',
  'inv-row-count.mjs',
  'inv-vantage-footprint.mjs',
  'inv-unit-envelope.mjs',
  'inv-unit-rotation.mjs',
  'inv-hatch-agreement.mjs',
  'inv-iso-texture-set.mjs',
  'inv-iso-band-axis.mjs',
  'inv-callout-alloc.mjs',
  'inv-group-key-cards.mjs',
  'inv-letter-codes.mjs',
  'inv-identity-channel.mjs',
  'inv-ghost-scope.mjs',
  'inv-funnel-cascade.mjs',
  'inv-group-place.mjs',
  'inv-settle-nearest.mjs',
  'inv-snap-mover.mjs',
  'inv-pallet-sets.mjs',
  'inv-identity-tier.mjs',
  'inv-equipment-catalog.mjs',
  'inv-total-rows.mjs',
  'inv-refusal-reasons.mjs',
  'inv-stack-options.mjs',
  'inv-stack-height.mjs',
  'inv-autopack-valid.mjs',
  'inv-pack-score.mjs',
  'inv-planner-audit.mjs',
];

let allOk = true;
const results = [];
for (const file of INVARIANTS) {
  const r = spawnSync(process.execPath, [join(DIR, file)], { encoding: 'utf8' });
  const outcome = r.status === 0 ? 'PASS' : 'FAIL';
  if (r.status !== 0) allOk = false;
  results.push({ file, outcome });
  console.log(`\n=== ${file} ===`);
  process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
}

console.log('\n--- summary ---');
for (const { file, outcome } of results) console.log(`  ${outcome === 'PASS' ? '✓' : '✗'} ${file}`);
console.log(allOk ? '\nAll invariants passed.' : '\nAt least one invariant FAILED.');
process.exit(allOk ? 0 : 1);
