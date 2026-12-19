// inv-iso-texture-set.mjs — the 3D view may only paint textures that DON'T erase piece boundaries,
// and a load's groups must key onto them without colliding.
//
// WHAT THIS GUARDS
// A cargo face in the iso view is a parallelogram whose edges ARE its boundary against the piece
// beside it, drawn as a 1.1px stroke. A hatch running parallel to those edges, at a similar weight,
// hides them. Measured on the real 36-piece container: six stacked solar panels under `vert` read as
// a single striped wall, and the nine-pipe block under `horiz` lost its layer seams completely.
// That makes an edge-parallel texture actively WORSE than no texture — it destroys information the
// flat render already had. So the iso set is diagonals plus a dot field, and this file makes that a
// property of the code rather than a note in a comment.
//
// WHY THE KEYING IS TESTED TOO
// The first implementation mapped the ten group hatch NAMES onto the four. It passed a
// set-membership test and still collided on real data: the names a plan holds are spread
// arbitrarily through HATCHES, so `diag` and `horiz` both landed on `diag` — and on the fixture
// those two groups are physically adjacent, reintroducing the boundary problem the set exists to
// prevent. Keying by order of appearance on the truck is what fixes it, and "no two groups on one
// truck share a texture, up to the set size" is the property that has to hold.

import { HATCH_SPEC, HATCH_NAMES, ISO_TEXTURES, isoTextureMap } from '../js/render/hatch-spec.js';
import { HATCHES } from '../js/core/model.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };

// Edge-parallel = the pattern runs along a box edge: 0 (horizontal) or 90 (vertical) in face space.
const edgeParallel = (name) => {
  const s = HATCH_SPEC[name];
  return s.family === 'lines' && s.angles.some((a) => (((a % 180) + 180) % 180) % 90 === 0);
};

console.log('iso texture set');

// 1. every texture the iso view may paint is boundary-safe
for (const n of ISO_TEXTURES) {
  ok(HATCH_SPEC[n], `${n}: not a known hatch`);
  ok(!edgeParallel(n), `${n}: is edge-parallel and must not be in the iso set — it camouflages piece boundaries`);
}
ok(new Set(ISO_TEXTURES).size === ISO_TEXTURES.length, 'the iso set contains a duplicate');

// 2. keying: distinct groups get distinct textures, up to the size of the set
{
  const four = isoTextureMap(['a', 'b', 'c', 'd']);
  ok(new Set(four.values()).size === 4, `four groups collapsed onto ${new Set(four.values()).size} textures`);
  for (const t of four.values()) ok(ISO_TEXTURES.includes(t), `keyed to "${t}", which is not in the iso set`);

  // Repeats of one group must reuse ITS texture, not consume a new slot — a group appears once per
  // piece in manifest order, so this is the normal call shape, not an edge case.
  const rep = isoTextureMap(['a', 'a', 'b', 'a', 'c', 'b', 'd']);
  ok(rep.size === 4 && new Set(rep.values()).size === 4, 'repeated group ids must not consume extra textures');
  ok(rep.get('a') === four.get('a') && rep.get('d') === four.get('d'), 'keying must depend on first-appearance order only');

  // Null/undefined group (unbound cargo) must not take a slot.
  const withNull = isoTextureMap([null, 'a', undefined, 'b']);
  ok(withNull.size === 2 && !withNull.has(null), 'ungrouped pieces must not consume a texture slot');

  // Beyond the set size it wraps — unavoidable, but it must wrap rather than return undefined.
  const many = isoTextureMap(['a', 'b', 'c', 'd', 'e', 'f']);
  ok([...many.values()].every((t) => ISO_TEXTURES.includes(t)), 'a 5th/6th group must still get a real texture');
}

// 3. the name table and the spec table describe the same ten patterns
ok([...HATCHES].sort().join() === [...HATCH_NAMES].sort().join(),
  `core/model.HATCHES and hatch-spec HATCH_NAMES disagree: ${HATCHES} vs ${HATCH_NAMES}`);

// 4. proof it can FAIL — both real mistakes, replayed
if (!fails) {
  ok(edgeParallel('vert'), 'known-bad input (an edge-parallel pattern) was NOT detected as edge-parallel');
  // the name-keyed mapping that shipped in the first attempt, on the fixture's actual hatch names
  const NAME_MAP = { diag: 'diag', cross: 'cross', vert: 'diagback', dots: 'dots', horiz: 'diag' };
  const fixture = ['diag', 'dots', 'horiz'].map((n) => NAME_MAP[n]);      // Vexley Chemical, Zafrin Oil, BP
  ok(new Set(fixture).size < 3,
    'known-bad input (name-keyed mapping colliding Vexley Chemical and Quandrel Petroleum) was NOT rejected');
}

// 5. proof it can PASS on hand-checked values, independent of the tables
ok(!edgeParallel('diag') && !edgeParallel('diagback') && !edgeParallel('cross'), 'the three diagonals should read as safe');
ok(edgeParallel('vert') && edgeParallel('horiz') && edgeParallel('grid'), 'vert/horiz/grid should read as edge-parallel');

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — iso texture set is boundary-safe and keys without collision');
process.exit(fails ? 1 : 0);
