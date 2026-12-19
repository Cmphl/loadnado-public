// test/inv-pallet-sets.mjs — A PALLET AND THE FREIGHT RIDING IT ARE ONE BLOCK IN THE MANIFEST.
// Guards core/report.js's baseOf rule and orderPalletSets.
//
// ── WHAT WENT WRONG ──────────────────────────────────────────────────────────────────────────
// The "On top of" column reported whatever was PHYSICALLY underneath a piece. On a real pallet
// build that is the slab for the bottom layer and another carton for every layer above it, so 20
// identical cartons on one pallet printed as two rows — "4 on Wood 48x40 (GMA) 1" and "16 on
// Product" — and the reader had to already know the pallet was four wide to see that those are one
// thing. Off a reported 105-piece box truck: 5 pallets became 15 manifest rows instead of 10.
//
// The interior stacking of a pallet is the PALLET'S OWN BUILD, not trailer-manifest information.
// What the manifest is asked is which pallet the freight leaves on. So a piece bound to a unit
// reports the unit's base whatever layer it sits in — and freight standing loose on the deck still
// reports its true support, because there the question is genuinely "what is holding this up".
//
// The pallets were also stranded at the bottom of the table, sorted away from their own cargo, and
// printed a group swatch and two em dashes in columns that mean nothing for a pallet.
//
// ── THE RULE ─────────────────────────────────────────────────────────────────────────────────
// Rows come back as SETS: the cargo lines for a pallet (one per shipment line — two groups on one
// pallet get two rows), then the pallet's own row closing the set. Every row is tagged with `setId`
// and `setPos`, so no renderer re-derives the grouping and none of them can disagree about where a
// set begins and ends.
//
// Each property below ships a known-bad input as well as a known-good one.

import { state, resetState, addItem, addGroup, addTruck, place, bindUnit } from '../js/core/state.js';
import { createPlacement } from '../js/core/model.js';
import { consolidatedRows, orderPalletSets } from '../js/core/report.js';

let fails = 0;
const ok = (c, m) => { if (!c) { console.log('  FAIL: ' + m); fails++; } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

console.log('pallet sets');

// ── The fixture: two pallets, plus loose freight stacked on the deck. Pallet A is deliberately
// placed FURTHER DOWN the trailer than pallet B so "nose to tail" and "sorted by label" disagree.
const PALLET_W = 48, PALLET_D = 40;
function build({ twoGroups = false, emptyPallet = false } = {}) {
  resetState({});
  addTruck({ id: 'tk', label: "26' box truck", l: 312, w: 100, h: 102, kind: 'box' });
  addGroup({ id: 'gz', label: 'Zafrin Oil', consolidationRef: 'Zafrin Oil' });
  addGroup({ id: 'gv', label: 'Vexley Chemical', consolidationRef: 'Vexley Chemical' });

  const slab = (id, desc, x) => {
    addItem({ id, description: desc, l: PALLET_W, w: PALLET_D, h: 5.5, weight: 37, kind: 'pallet',
              palletType: 'wood4840', bearsLoad: true, canBeStacked: false, groupId: null });
    place(createPlacement({ itemId: id, truckId: 'tk', x, y: 0, z: 0, rot: 0 }));
  };
  // "A" sits at x=120, "B" at x=0 — label order and deck order are opposites.
  slab('palA', 'Wood 48x40 (GMA) A', 120);
  slab('palB', 'Wood 48x40 (GMA) B', 0);

  // 20 cartons on each pallet, 4 per layer x 5 layers — so 4 rest on the slab and 16 on cartons.
  const CW = 20.87, CD = 18.5, CH = 10.24;
  const load = (slabId, x0, n, gid) => {
    for (let i = 0; i < n; i++) {
      const id = `${slabId}c${i}`;
      addItem({ id, description: 'Product', l: CW, w: CD, h: CH, weight: 25.57, kind: 'carton',
                bearsLoad: true, canBeStacked: true, keepUpright: true, groupId: gid });
      place(createPlacement({ itemId: id, truckId: 'tk',
        x: x0 + (i % 2) * CW, y: (Math.floor(i / 2) % 2) * CD, z: 5.5 + Math.floor(i / 4) * CH, rot: 0 }));
    }
  };
  load('palA', 120, 20, 'gz');
  if (!emptyPallet) load('palB', 0, twoGroups ? 12 : 20, 'gz');
  if (twoGroups && !emptyPallet) {
    for (let i = 0; i < 8; i++) {
      const id = `palBv${i}`;
      addItem({ id, description: 'Valve kit', l: CW, w: CD, h: CH, weight: 9, kind: 'carton',
                bearsLoad: true, canBeStacked: true, keepUpright: true, groupId: 'gv' });
      place(createPlacement({ itemId: id, truckId: 'tk',
        x: (i % 2) * CW, y: (Math.floor(i / 2) % 2) * CD, z: 5.5 + (3 + Math.floor(i / 4)) * CH, rot: 0 }));
    }
  }
  // Loose freight on the DECK: one carton on the floor with a second stacked on it.
  addItem({ id: 'lo1', description: 'Crate, oversize', l: 30, w: 24, h: 12, weight: 60, kind: 'carton',
            bearsLoad: true, canBeStacked: true, groupId: 'gv' });
  addItem({ id: 'lo2', description: 'Crate, oversize', l: 30, w: 24, h: 12, weight: 60, kind: 'carton',
            bearsLoad: true, canBeStacked: true, groupId: 'gv' });
  place(createPlacement({ itemId: 'lo1', truckId: 'tk', x: 240, y: 0, z: 0, rot: 0 }));
  place(createPlacement({ itemId: 'lo2', truckId: 'tk', x: 240, y: 0, z: 12, rot: 0 }));

  bindUnit('palA');
  if (!emptyPallet) bindUnit('palB');
}
const detailed = () => consolidatedRows('tk', new Map(), new Map(), { byBase: true });
const show = (rows) => rows.map((r) => `${r.setPos || '-'}:${r.nHere}x${r.desc}${r.isPallet ? '(P)' : ''}`).join(' | ');

// ---------------------------------------------------------------------------------------------
// (1) FREIGHT ON A PALLET IS ONE LINE. The layer a carton happens to be in must not split it.
// ---------------------------------------------------------------------------------------------
{
  build();
  const rows = detailed();
  const cargoA = rows.filter((r) => !r.isPallet && r.setId === 'palA');
  ok(cargoA.length === 1, `one cargo line per shipment line on a pallet, got ${cargoA.length}: ${show(cargoA)}`);
  ok(cargoA[0] && cargoA[0].nHere === 20, `all 20 on one line, got ${cargoA[0] && cargoA[0].nHere}`);
  ok(cargoA[0] && cargoA[0].base === 'Wood 48x40 (GMA) A',
    `and it names the PALLET, not the carton beneath it — got "${cargoA[0] && cargoA[0].base}"`);

  // PROOF IT CAN FAIL: restore baseOf to the immediate support (drop the unitId branch) and this
  // pallet's 20 cartons come back as 4 + 16, exactly the reported defect.
  ok(!rows.some((r) => !r.isPallet && r.base === 'Product'),
    `no line may report a carton as its base while riding a pallet: ${show(rows)}`);
}

// ---------------------------------------------------------------------------------------------
// (2) LOOSE FREIGHT STILL REPORTS ITS TRUE SUPPORT. The rule is about pallets, not about hiding
// stacking — a carton standing on another carton on the deck is a different fact and still splits.
// ---------------------------------------------------------------------------------------------
{
  const rows = detailed();
  const loose = rows.filter((r) => !r.setId);
  ok(loose.length === 2, `the two loose crates stay two rows, got ${loose.length}: ${show(loose)}`);
  ok(loose.some((r) => r.base === ''), 'one of them stands on the deck');
  ok(loose.some((r) => r.base === 'Crate, oversize'), 'and the other reports the crate under it');
  // PROOF IT CAN FAIL: resolve EVERY base to a unit (or to '') and these two collapse into one row.
}

// ---------------------------------------------------------------------------------------------
// (2b) LOOSE STACKING COLLAPSES BY DESCRIPTION, NOT BY WHICH PIECE. The bucket key for a pallet is
// the pallet's item id — two pallets with the same description are still two sets. For everything
// else it must be the base's DESCRIPTION, so eight cartons standing on eight different cartons are
// ONE line reading "on Crate", which is what the column is for.
//
// This is pinned because adding pallet sets broke it: keying every base by item id gave a row per
// piece, and a 16-carton two-layer stack went from 2 rows to 9. Nothing else in this file noticed —
// the pallet fixture has one supporting slab, so id and description agree there.
// ---------------------------------------------------------------------------------------------
{
  resetState({});
  addTruck({ id: 'tk', label: 'van', l: 312, w: 100, h: 102, kind: 'box' });
  addGroup({ id: 'g', label: 'Ashfold', consolidationRef: 'Ashfold' });
  for (let i = 0; i < 8; i++) for (const lvl of [0, 1]) {
    const id = `st${i}_${lvl}`;
    addItem({ id, description: 'Crate', l: 24, w: 20, h: 12, weight: 40, kind: 'carton',
              bearsLoad: true, canBeStacked: true, groupId: 'g' });
    place(createPlacement({ itemId: id, truckId: 'tk', x: i * 24, y: 0, z: lvl * 12, rot: 0 }));
  }
  const rows = detailed();
  ok(rows.length === 2, `eight two-high columns are 2 rows, not one per piece — got ${rows.length}`);
  ok(rows.every((r) => r.nHere === 8), `8 on the floor and 8 on crates — got ${show(rows)}`);
}

// ---------------------------------------------------------------------------------------------
// (2c) PALLETIZED CARGO IS NOT A PALLET. A crate — a pallet the operator entered as one line, or
// any self-contained palletized unit — carries kind 'pallet' exactly as a slab does. ONLY THE SLAB
// CARRIES A palletType, and that is the entire difference between the deck this app puts under
// cargo and a piece of freight that ships as one.
//
// Reading the bare kind is the trap, and it is not cosmetic. On a reported load, 165 crates of real
// freight were labelled pallets: their group and sub-group were blanked — and with them the colour
// swatch, which lives inside that cell, so the whole manifest lost its identity colours — and each
// crate was bracketed as a pallet set of one.
// ---------------------------------------------------------------------------------------------
{
  resetState({});
  addTruck({ id: 'tk', label: 'van', l: 636, w: 100, h: 110, kind: 'trailer' });
  addGroup({ id: 'gm', label: 'Margo', consolidationRef: 'Margo' });
  // A real slab, and a crate. Same kind; only one has a palletType.
  addItem({ id: 'slab', description: 'Wood 48x40 (GMA) 1', l: 48, w: 40, h: 5.5, weight: 37,
            kind: 'pallet', palletType: 'wood4840', bearsLoad: true, canBeStacked: false, groupId: null });
  place(createPlacement({ itemId: 'slab', truckId: 'tk', x: 0, y: 0, z: 0, rot: 0 }));
  addItem({ id: 'ctn', description: 'Miniparts', l: 8, w: 12, h: 14, weight: 44, kind: 'carton',
            bearsLoad: true, canBeStacked: true, groupId: 'gm' });
  place(createPlacement({ itemId: 'ctn', truckId: 'tk', x: 0, y: 0, z: 5.5, rot: 0 }));
  bindUnit('slab');
  for (let i = 0; i < 3; i++) {
    addItem({ id: 'crate' + i, description: 'Parts', l: 48, w: 40, h: 45, weight: 300,
              kind: 'pallet', bearsLoad: true, canBeStacked: true, keepUpright: true, groupId: 'gm' });
    place(createPlacement({ itemId: 'crate' + i, truckId: 'tk', x: 120 + i * 48, y: 0, z: 0, rot: 0 }));
  }
  const rows = detailed();
  const slabRow = rows.find((r) => r.desc.startsWith('Wood'));
  const crateRow = rows.find((r) => r.desc === 'Parts');
  ok(slabRow && slabRow.isPallet, 'the slab IS a pallet');
  ok(crateRow && !crateRow.isPallet, `a crate is NOT a pallet — got isPallet=${crateRow && crateRow.isPallet}`);
  ok(crateRow && crateRow.tier1 === 'Margo' && crateRow.tier2 === 'Margo',
    `and it keeps its group and sub-group — got "${crateRow && crateRow.tier1}" / "${crateRow && crateRow.tier2}"`);
  ok(crateRow && !crateRow.setId, 'and it is not bracketed as a set of one');
  ok(crateRow && crateRow.nHere === 3, `three identical crates are one line — got ${crateRow && crateRow.nHere}`);
  ok(rows.filter((r) => r.isPallet).length === 1, 'exactly one row on this trailer is a pallet');
  // PROOF IT CAN FAIL: swap isPalletSlab(raw) for raw.kind === 'pallet' in core/report.js and the
  // crate row comes back isPallet, unbracketed group and sub-group, and a set of its own.
}

// ---------------------------------------------------------------------------------------------
// (3) A SET IS CONTIGUOUS AND CLOSES WITH ITS PALLET.
// ---------------------------------------------------------------------------------------------
{
  const rows = detailed();
  const setIds = rows.filter((r) => r.setId).map((r) => r.setId);
  const runs = setIds.filter((id, i) => id !== setIds[i - 1]);
  ok(runs.length === new Set(runs).size, `each set appears as ONE contiguous run: ${setIds.join(',')}`);
  for (const id of new Set(setIds)) {
    const block = rows.filter((r) => r.setId === id);
    ok(block[block.length - 1].isPallet, `${id}: the pallet closes the set — got ${show(block)}`);
    ok(block.slice(0, -1).every((r) => !r.isPallet), `${id}: only cargo above the pallet`);
    ok(block[0].setPos === 'top' && block[block.length - 1].setPos === 'bot',
      `${id}: the bracket is tagged top..bot — got ${block.map((r) => r.setPos).join(',')}`);
    ok(block.slice(1, -1).every((r) => r.setPos === 'mid'), `${id}: interior rows are 'mid'`);
  }
  ok(rows.filter((r) => !r.setId).every((r) => !r.setPos), 'loose freight carries no set tag');
}

// ---------------------------------------------------------------------------------------------
// (4) TWO GROUPS ON ONE PALLET GET TWO ROWS ABOVE IT, in shipment-line order.
// ---------------------------------------------------------------------------------------------
{
  build({ twoGroups: true });
  const rows = detailed();
  const block = rows.filter((r) => r.setId === 'palB');
  ok(block.length === 3, `two groups + the pallet = 3 rows, got ${block.length}: ${show(block)}`);
  ok(block[0].tier1 === 'Vexley Chemical' && block[1].tier1 === 'Zafrin Oil',
    `cargo rows sort by shipment line — got ${block.slice(0, 2).map((r) => r.tier1).join(', ')}`);
  ok(block[0].nHere === 8 && block[1].nHere === 12, `8 + 12, got ${block[0].nHere} + ${block[1].nHere}`);
  ok(block[2].isPallet, 'and the pallet still closes the set');
}

// ---------------------------------------------------------------------------------------------
// (5) NOTHING IS LOST OR DOUBLE-COUNTED. Reordering rows is exactly the operation that can silently
// drop one, so the totals are checked against the pieces, never against the row count.
// ---------------------------------------------------------------------------------------------
{
  for (const opts of [{}, { twoGroups: true }, { emptyPallet: true }]) {
    build(opts);
    const rows = detailed();
    const pieces = rows.reduce((n, r) => n + r.nHere, 0);
    const gross = rows.reduce((n, r) => n + r.weight, 0);
    const truePieces = [...state.placements.values()].filter((p) => p.truckId === 'tk').length;
    const trueGross = [...state.placements.values()].filter((p) => p.truckId === 'tk')
      .reduce((n, p) => n + state.items.get(p.itemId).weight, 0);
    const tag = JSON.stringify(opts);
    ok(pieces === truePieces, `${tag}: summed qty ${pieces} must equal ${truePieces} pieces`);
    ok(near(gross, trueGross), `${tag}: summed weight ${gross.toFixed(2)} must equal ${trueGross.toFixed(2)}`);
    ok(new Set(rows).size === rows.length, `${tag}: no row appears twice`);
  }
}

// ---------------------------------------------------------------------------------------------
// (6) A PALLET WITH NOTHING ON IT IS STILL A SET OF ONE. It is a real piece on the deck; an
// ordering that only emits sets it found cargo for would silently drop it from the manifest.
// ---------------------------------------------------------------------------------------------
{
  build({ emptyPallet: true });
  const rows = detailed();
  const b = rows.filter((r) => r.setId === 'palB');
  ok(b.length === 1 && b[0].isPallet, `the bare pallet survives as its own set, got ${show(b)}`);
  ok(b[0].setPos === 'only', `and is tagged 'only' so the bracket closes on itself, got ${b[0].setPos}`);
  // PROOF IT CAN FAIL: build the sets only from cargo rows and this pallet vanishes from the table.
}

// ---------------------------------------------------------------------------------------------
// (7) SETS ARE ORDERED NOSE TO TAIL — the order the deck is walked, not the order labels sort in.
// The fixture puts pallet "A" at x=120 and "B" at x=0 precisely so the two answers differ.
// ---------------------------------------------------------------------------------------------
{
  build();
  const rows = detailed();
  const order = rows.filter((r) => r.isPallet).map((r) => r.desc);
  ok(order[0] === 'Wood 48x40 (GMA) B' && order[1] === 'Wood 48x40 (GMA) A',
    `nose-to-tail puts B (x=0) before A (x=120) — got ${order.join(', ')}`);
  // PROOF IT CAN FAIL: sort sets by label and this reverses.

  // orderPalletSets is pure — same rows, same answer, and it must not mutate its input's length.
  const before = rows.length;
  ok(orderPalletSets([...rows]).length === before, 'reordering never changes the row count');
}

console.log(fails ? `\n${fails} FAILURE(S)` : '\nOK — pallets carry their freight in one block, loose stacking still splits, nothing is lost');
process.exit(fails ? 1 : 0);
