// Acceptance — a box has THREE distinct resting faces, and all three are reachable.
//
// `tipped` used to be a boolean: upright, or laid on its side (W↔H). That reaches only two of a
// box's three faces — the orientation where its LENGTH is vertical (resting on the W×H face) was
// unreachable through any UI path, so a long rectangular carton could never be stood on its end to
// fit a narrow gap. `tipped` is now an enum ('side' | 'end'), with the legacy boolean `true` still
// meaning 'side' forever so saved plans keep loading correctly.
import { orient, footprint, tipLabel } from '../js/core/geometry.js';
import { createPlacement } from '../js/core/model.js';
import { pieceRect, pieceZSpan } from '../js/core/envelope.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// Deliberately three DIFFERENT dimensions, so every face is distinguishable — a cube or any
// two-equal-sides box would make this test vacuous (several orientations would look identical).
const box = { id: 'x', l: 60, w: 40, h: 20 };
const faceOf = (tipped, rot) => { const o = orient(box, tipped); const f = footprint(o, rot); return { w: f.w, d: f.d, h: o.h }; };

// --- all three resting faces, each with both rotations = six orientations, no duplicates ---
{
  const seen = new Map();
  for (const t of [false, 'side', 'end']) for (const r of [0, 90]) {
    const f = faceOf(t, r);
    seen.set(`${f.w}x${f.d}x${f.h}`, `${t || 'upright'}/${r}`);
  }
  ok(seen.size === 6, `all six orientations are distinct (got ${seen.size}: ${[...seen.keys()].join(', ')})`);
  const heights = new Set([faceOf(false, 0).h, faceOf('side', 0).h, faceOf('end', 0).h]);
  ok(heights.size === 3, `the three tip states give three different standing heights (got ${[...heights].join(', ')})`);
}

// --- each state puts the RIGHT original dimension vertical ---
ok(faceOf(false, 0).h === box.h, `upright stands H tall (${faceOf(false, 0).h})`);
ok(faceOf('side', 0).h === box.w, `'side' stands W tall — rests on its L×H face (${faceOf('side', 0).h})`);
ok(faceOf('end', 0).h === box.l, `'end' stands L tall — rests on its W×H face (${faceOf('end', 0).h})`);

// --- the gap this closes: without 'end', a W×H footprint is unreachable ---
{
  const wanted = new Set([`${box.w}x${box.h}`, `${box.h}x${box.w}`]);   // 40x20 / 20x40
  const reachableWithoutEnd = [false, 'side'].flatMap((t) => [0, 90].map((r) => { const f = faceOf(t, r); return `${f.w}x${f.d}`; }));
  ok(!reachableWithoutEnd.some((k) => wanted.has(k)),
     `the W×H footprint really was unreachable before (side/upright give: ${reachableWithoutEnd.join(', ')})`);
  const withEnd = [0, 90].map((r) => { const f = faceOf('end', r); return `${f.w}x${f.d}`; });
  ok(withEnd.some((k) => wanted.has(k)), `'end' reaches it (${withEnd.join(', ')})`);
}

// --- LEGACY: the stored boolean must keep meaning exactly what it always meant ---
{
  const legacy = faceOf(true, 0), side = faceOf('side', 0);
  ok(legacy.w === side.w && legacy.d === side.d && legacy.h === side.h,
     `a saved plan's tipped:true still means 'side' (${JSON.stringify(legacy)} vs ${JSON.stringify(side)})`);
}

// --- the tip enum flows through the envelope layer, not just raw geometry ---
{
  const p = createPlacement({ itemId: box.id, truckId: 't', x: 10, y: 5, z: 0, rot: 0, tipped: 'end' });
  const r = pieceRect(box, p), z = pieceZSpan(box, p);
  ok(r.w === box.h && r.d === box.w, `pieceRect honours 'end' (got ${r.w}×${r.d}, expected ${box.h}×${box.w})`);
  ok(Math.abs(z.z1 - z.z0 - box.l) < 1e-9, `pieceZSpan honours 'end' — the piece stands L tall (got ${z.z1 - z.z0})`);
}

// --- one shared wording, so no surface can describe the same state differently ---
ok(tipLabel(false) === '' && tipLabel('side') === 'on its side' && tipLabel(true) === 'on its side' && tipLabel('end') === 'on its end',
   `tipLabel covers every state incl. legacy true (got "${tipLabel(true)}" / "${tipLabel('end')}")`);

console.log(`\naccept-tip-axes: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
