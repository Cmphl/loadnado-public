// Acceptance — a flagged load shows its flags in the WORKSPACE, whatever the report's Exceptions
// toggle is set to.
//
// The Exceptions section is optional, and deliberately carries no lock and no print warning: an
// operator omitting a summary they have already seen is making an informed choice, not falling into
// a trap. That reasoning only holds if the flags are unmissable on the plan itself. When it was
// checked, they were not — four of the five categories had no mark on a trailer at all:
//
//   overhang  drawn only inside Palletize (`if (isPallet(t))` on the caption note)
//   loose     drawn — amber dashed inset border
//   support   NOT drawn — supportAt/passesStability ran only during a drag, never on placed cargo
//   tipped    NOT drawn — no marker for a placed piece
//   roof      NOT drawn, and worst of the five: the clearance badge's guard is
//             `clr >= -0.01 && clr < 6`, so a piece stops being flagged at the exact moment it
//             breaks through the roof.
//
// core/report.exceptionFlags() is the shared scan both surfaces read. This file pins the two
// properties that matter: it finds every category, and it agrees with the printed summary exactly.
import { state, resetState, addTruck, addGroup, addItem, place, bindUnit, manifestForTruck } from '../js/core/state.js';
import { createTruck, createGroup, createItem, createPlacement } from '../js/core/model.js';
import { loadExceptions, exceptionFlags } from '../js/core/report.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// One load that trips all five at once, so no category can pass by being absent.
function buildFlaggedLoad() {
  resetState({});
  const truck = createTruck({ label: 'Trailer', l: 636, w: 100, h: 110, kind: 'trailer' }); addTruck(truck);
  const g = createGroup({ label: 'Acme', color: '#c0392b', hatch: 'diag' }); addGroup(g);
  const put = (o) => {
    const it = createItem({ description: o.d, l: o.l, w: o.w, h: o.h, weight: 100, kind: o.k || 'crate', groupId: g.id });
    addItem(it);
    place(createPlacement({ itemId: it.id, truckId: truck.id, x: o.x, y: o.y, z: o.z || 0, rot: 0, tipped: !!o.tip }));
    return it;
  };
  const slab = put({ d: 'Wood 48x40', l: 48, w: 40, h: 5.5, x: 0, y: 0, k: 'pallet' });
  const over = put({ d: 'Overhanging carton', l: 20, w: 16, h: 14, x: 36, y: 0, z: 5.5, k: 'carton' });
  bindUnit(slab.id, [over.id]);
  const loose = put({ d: 'Loose carton', l: 20, w: 16, h: 14, x: 100, y: 0, k: 'carton' });
  put({ d: 'Base', l: 20, w: 20, h: 30, x: 200, y: 0 });
  const perched = put({ d: 'Perched', l: 60, w: 40, h: 30, x: 180, y: 0, z: 30 });
  const tipped = put({ d: 'Tipped crate', l: 40, w: 30, h: 20, x: 300, y: 0, tip: true });
  const tall = put({ d: 'Tall crate', l: 40, w: 40, h: 130, x: 400, y: 0 });
  return { truck, over, loose, perched, tipped, tall };
}

const F = buildFlaggedLoad();
const rows = manifestForTruck(F.truck.id);
ok(rows.length === 7, `fixture places 7 pieces (got ${rows.length})`);

// --- every category is reported, and on the right piece ---
{
  const flags = exceptionFlags(F.truck.id);
  const has = (piece, kind) => !!flags.get(piece.id)?.has(kind);
  ok(has(F.over, 'overhang'), 'the carton hanging past its pallet deck is flagged overhang');
  ok(has(F.loose, 'loose'), 'the carton on the bare deck is flagged loose');
  ok(has(F.perched, 'support'), 'the piece perched on a smaller one is flagged support');
  ok(has(F.tipped, 'tipped'), 'the tipped crate is flagged tipped');
  ok(has(F.tall, 'roof'), 'the over-height crate is flagged roof');
  const kinds = new Set([...flags.values()].flatMap((s) => [...s]));
  ok(kinds.size === 5, `all five categories present (got ${kinds.size}: ${[...kinds].sort().join(', ')})`);
}

// --- the over-height case specifically, because the clearance badge excluded exactly this piece ---
{
  const flags = exceptionFlags(F.truck.id);
  const clr = F.truck.h - (0 + 130);
  ok(clr < 0, `the fixture really is through the roof (clearance ${clr}")`);
  ok(flags.get(F.tall.id)?.has('roof'),
    'a piece ABOVE the interior height is flagged — the case the clearance guard `clr >= -0.01` drops');
}

// --- the per-piece scan and the printed summary cannot disagree ---
{
  const summary = loadExceptions(F.truck.id);
  const flags = exceptionFlags(F.truck.id);
  const per = {};
  for (const ks of flags.values()) for (const k of ks) per[k] = (per[k] || 0) + 1;
  ok(summary.length === Object.keys(per).length,
    `same set of categories (summary ${summary.length}, flags ${Object.keys(per).length})`);
  for (const e of summary) {
    ok(per[e.kind] === e.n, `'${e.kind}' counts agree (summary ${e.n}, flags ${per[e.kind]})`);
  }
}

// --- a clean load flags nothing, so the "Nothing flagged" banner is a true assertion ---
{
  resetState({});
  const truck = createTruck({ label: 'Clean', l: 636, w: 100, h: 110, kind: 'trailer' }); addTruck(truck);
  const g = createGroup({ label: 'Acme', color: '#c0392b' }); addGroup(g);
  for (let i = 0; i < 3; i++) {
    const it = createItem({ description: 'Crate', l: 48, w: 40, h: 45, weight: 200, kind: 'pallet', groupId: g.id });
    addItem(it); place(createPlacement({ itemId: it.id, truckId: truck.id, x: i * 48, y: 0, z: 0, rot: 0 }));
  }
  ok(loadExceptions(truck.id).length === 0, 'a clean load reports no exceptions');
  ok(exceptionFlags(truck.id).size === 0, 'and marks no pieces — the banner only ever claims what is true');
}

console.log(`\naccept-exception-flags: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
