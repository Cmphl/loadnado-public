// Acceptance — the Landscape boolean splits into Page and 3D layout WITHOUT changing what any saved
// report prints.
//
// The brief that ordered this split described the old control as changing arrangement on a page that
// stayed portrait. Measured, it did both: pageStyle() injected a document-level
// `@page { size: Letter landscape }` AND the stylesheet switched the two views to side by side.
// PDFs read straight out of Chromium: landscape off = 13 pages, all 612x792 pt; landscape on = 18
// pages, all 792x612. So `landscape:true` migrates to Page: LANDSCAPE + layout: side — mapping it to
// portrait, as first specified, would have re-laid every stored landscape report onto portrait paper.
//
// The page half reads the EFFECTIVE value, because pageStyle() was gated on the 3D page existing:
// a stored { on:false, landscape:true } printed PORTRAIT and has to keep printing portrait.
import { PRESENTATION_DEFAULTS, TIER_MODES, migratePageKeys } from '../js/ui/presentation.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// The store caches its read, so the migration is exercised through its own exported step rather
// than through a reload — and through the SHIPPED function, not a copy of it. A test that
// reimplements the rule it guards proves only that two copies of the rule agree with each other.
const DEFAULTS = { on: false, both: false, page: 'portrait', iso3d: 'stacked', walls: true, exc: true,
                   mapMode: 'order', ...PRESENTATION_DEFAULTS };
const migrate = (raw) => migratePageKeys({ ...DEFAULTS, ...raw }, raw);

// --- what today's two reachable states must become ---
{
  const a = migrate({ on: true, both: true, landscape: true });
  ok(a.page === 'landscape' && a.iso3d === 'side',
    `landscape:true -> landscape page + side by side (got ${a.page}/${a.iso3d})`);
  const b = migrate({ on: true, both: true, landscape: false });
  ok(b.page === 'portrait' && b.iso3d === 'stacked',
    `landscape:false -> portrait page + stacked (got ${b.page}/${b.iso3d})`);
}

// --- the case the naive migration gets wrong: the flag set while the 3D page is off ---
{
  // Reachable: turn the 3D page on, turn Landscape on, turn the 3D page off. pageStyle() was
  // `on && landscape`, so this printed portrait. It must still print portrait.
  const c = migrate({ on: false, landscape: true });
  ok(c.page === 'portrait', `{on:false, landscape:true} kept printing portrait (got ${c.page})`);
  ok(c.iso3d === 'side', 'the arrangement it stored is still carried forward');
}

// --- the boolean does not survive, in any form ---
{
  for (const raw of [{ landscape: true, on: true }, { landscape: false }, {}]) {
    const o = migrate(raw);
    ok(!('landscape' in o), `no 'landscape' key survives migration of ${JSON.stringify(raw)}`);
  }
}

// --- an already-migrated store is left alone (migration runs once, not every read) ---
{
  const o = migrate({ page: 'landscape', iso3d: 'stacked', landscape: false });
  ok(o.page === 'landscape' && o.iso3d === 'stacked',
    `an explicit page/iso3d beats a stale landscape flag (got ${o.page}/${o.iso3d})`);
}

// --- all four combinations are reachable, which is the point of the split ---
{
  const seen = new Set();
  for (const page of ['portrait', 'landscape']) for (const iso3d of ['stacked', 'side']) {
    const o = migrate({ page, iso3d });
    seen.add(`${o.page}/${o.iso3d}`);
  }
  ok(seen.size === 4, `all four page x layout combinations round-trip (got ${seen.size}: ${[...seen].join(', ')})`);
  ok(seen.has('landscape/stacked') && seen.has('portrait/side'),
    'the two that the single boolean could not express are reachable');
}

// --- the measured default ---
{
  ok(DEFAULTS.page === 'portrait' && DEFAULTS.iso3d === 'stacked',
    `default is portrait + stacked (got ${DEFAULTS.page}/${DEFAULTS.iso3d})`);
}

// --- Tier is a segment now, and still exactly two values ---
{
  ok(Array.isArray(TIER_MODES) && TIER_MODES.length === 2, 'Tier offers exactly two values');
  ok(TIER_MODES.map(([v]) => v).join(',') === '1,2', 'and they are the same 1 / 2 the store holds');
}

console.log(`\naccept-page-orientation: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
