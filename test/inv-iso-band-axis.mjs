// inv-iso-band-axis.mjs — the callout bands must follow the trailer's PROJECTED LONG AXIS at every
// vantage, and must lie outside the cargo.
//
// WHAT THIS GUARDS
// The 3D view draws a trailer as a diagonal band, leaving two big triangles of empty canvas. The
// piece labels live in those triangles, in strips laid along the trailer's long axis — that is the
// whole reason the labels fit at all: such a strip is much longer than the canvas is tall (measured
// 17 slots per band versus about 15 for a vertical margin column, which overflowed on the busiest
// real load).
//
// WHY IT EXISTS
// `vantageTruck` swaps l and w at odd quarter-turns, so at those vantages the long side — and with
// it both dead triangles — MOVES. The first implementation hardcoded +x and collapsed the bands to
// three slots each at vantages 1 and 3, which is a silent, total failure: labels simply have
// nowhere to go and get dropped.
//
// This is the THIRD time a quarter-turn has swapped dimensions somewhere the code assumed they were
// fixed — after the footprint l/w swap and the portrait poster transpose — which is why it gets an
// invariant rather than a comment.

import { isoBandAxes, vantageTruck, toIso } from '../js/core/geometry.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.error('  FAIL:', m); fails++; } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

const TRUCKS = [
  { label: '40HQ container', l: 473, w: 92, h: 106 },
  { label: "53' dry van", l: 636, w: 100, h: 110 },
  { label: 'wide-short pallet', l: 40, w: 48, h: 60 },   // w > l even at vantage 0
  { label: 'flatbed', l: 576, w: 102, h: 0, kind: 'flatbed' },
];

const proj = (p) => { const s = toIso(p.x, p.y, p.z, 1); return { x: s.sx, y: s.sy }; };
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const norm = (v) => { const m = Math.hypot(v.x, v.y) || 1; return { x: v.x / m, y: v.y / m }; };
const dot = (a, b) => a.x * b.x + a.y * b.y;
const corners = (t, H) => {
  const out = [];
  for (const x of [0, t.l]) for (const y of [0, t.w]) for (const z of [0, H]) out.push(proj({ x, y, z }));
  return out;
};

console.log('iso band axis');

for (const truck of TRUCKS) {
  for (let k = 0; k < 4; k++) {
    const tag = `${truck.label} v${k}`;
    const t = vantageTruck(truck, k);
    const H = t.kind === 'flatbed' ? 0 : t.h;
    const ax = isoBandAxes(truck, k);

    // 1. the declared axis is the LONGER projected side, not just "+x"
    const alongX = norm(sub(proj({ x: t.l, y: 0, z: 0 }), proj({ x: 0, y: 0, z: 0 })));
    const alongY = norm(sub(proj({ x: 0, y: t.w, z: 0 }), proj({ x: 0, y: 0, z: 0 })));
    const lenX = Math.hypot(proj({ x: t.l, y: 0, z: 0 }).x, proj({ x: t.l, y: 0, z: 0 }).y);
    const lenY = Math.hypot(proj({ x: 0, y: t.w, z: 0 }).x, proj({ x: 0, y: t.w, z: 0 }).y);
    const want = lenX >= lenY ? alongX : alongY;
    ok(near(ax.dir.x, want.x, 1e-9) && near(ax.dir.y, want.y, 1e-9),
      `${tag}: band axis (${ax.dir.x.toFixed(3)},${ax.dir.y.toFixed(3)}) is not the longer projected side (${want.x.toFixed(3)},${want.y.toFixed(3)})`);
    ok(ax.axis === (t.l >= t.w ? 'x' : 'y'), `${tag}: axis label "${ax.axis}" disagrees with l=${t.l} w=${t.w}`);

    // 2. both band edges run PARALLEL to that axis — a band at an angle to the trailer would cut
    //    across the picture instead of hugging it
    for (const [name, e] of [['near', ax.near], ['far', ax.far]]) {
      const d = norm(sub(proj(e.b), proj(e.a)));
      ok(near(Math.abs(dot(d, ax.dir)), 1, 1e-9), `${tag} ${name}: edge is not parallel to the band axis`);
      ok(Math.hypot(proj(e.b).x - proj(e.a).x, proj(e.b).y - proj(e.a).y) > 0, `${tag} ${name}: zero-length edge`);
      // 3. the outward normal is perpendicular to the axis and unit length
      ok(near(dot(e.n, ax.dir), 0, 1e-9), `${tag} ${name}: normal is not perpendicular to the axis`);
      ok(near(Math.hypot(e.n.x, e.n.y), 1, 1e-9), `${tag} ${name}: normal is not unit length`);
    }

    // 4. the bands are OUTSIDE the cargo: every projected corner of the envelope is on the inward
    //    side of each edge. A band that overlapped the freight would put labels on top of it.
    const cs = corners(t, H);
    for (const [name, e] of [['near', ax.near], ['far', ax.far]]) {
      const p0 = proj(e.a);
      const worst = Math.max(...cs.map((c) => dot(sub(c, p0), e.n)));
      ok(worst <= 1e-6, `${tag} ${name}: band sits INSIDE the cargo (a corner is ${worst.toFixed(2)} past it)`);
    }

    // 5. the two bands are on OPPOSITE sides
    ok(near(dot(ax.near.n, ax.far.n), -1, 1e-9), `${tag}: the two bands are not on opposite sides`);
  }
}

// 6. the band length is the LONG side — the property that makes the capacity argument true
{
  const t = { label: 'x', l: 473, w: 92, h: 106 };
  for (let k = 0; k < 4; k++) {
    const ax = isoBandAxes(t, k);
    const len = Math.hypot(proj(ax.near.b).x - proj(ax.near.a).x, proj(ax.near.b).y - proj(ax.near.a).y);
    ok(len > 400, `v${k}: band length ${len.toFixed(0)} is the SHORT side — the axis followed the wrong dimension`);
  }
}

// 7. proof it can FAIL — the bug this file was written for, replayed
if (!fails) {
  const hardcodedX = (t, k) => {
    const vt = vantageTruck(t, k);
    return { a: { x: 0, y: vt.w, z: 0 }, b: { x: vt.l, y: vt.w, z: 0 } };
  };
  const t = { l: 473, w: 92, h: 106 };
  const bad = hardcodedX(t, 1);                       // at v1 the long side is +y, not +x
  const badLen = Math.hypot(proj(bad.b).x - proj(bad.a).x, proj(bad.b).y - proj(bad.a).y);
  ok(badLen < 400, 'known-bad input (band axis hardcoded to +x at an odd vantage) was NOT rejected');
  const good = isoBandAxes(t, 1);
  ok(Math.hypot(proj(good.near.b).x - proj(good.near.a).x, proj(good.near.b).y - proj(good.near.a).y) > 400,
    'the corrected axis should give a long band at v1');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — band axis follows the projected long axis at every vantage');
process.exit(fails ? 1 : 0);
