// ui/presentation.js — HOW A LOAD READS: colour, texture, identity letters, label tier.
//
// One store, read by the on-screen trailer views AND by the load report, so an operator who sets
// it up on screen prints what they saw. There is no second path: the report does not carry its own
// copy of any of this.
//
// A PER-OPERATOR PREFERENCE, deliberately, and never serialised into a plan. Reports pass literal
// values rather than reading live view state so a crew gets deterministic output; per-operator keeps
// most of that guarantee — one operator's reports always look the same, so their crew builds a habit.
// Per-plan would mean the SAME operator's reports differ depending on what they last changed, which
// is worse than two operators differing.
//   The exception is UNITS, which are not here: they live in ui/session.js and a saved plan's own
//   prefs still override them on open (document.js applyPrefs). That predates this module and is
//   defensible on its own terms — a plan quoted in centimetres should reopen in centimetres, which is
//   a property of the shipment rather than of whoever opens it.
//
// The storage key still says "report.iso" because that is where these settings started. Renaming it
// would silently reset every existing operator's preferences (see ui/flags.js on exactly this), and
// an opaque storage key is not worth that.

const STORE = 'loadnado.report.iso';

/** The evidence for each of these is in the commit that introduced the bar; the short version:
 *   labels 'on'   — the only identity channel that stayed legible through greyscale AND a
 *                   1600px + JPEG q0.7 messaging round-trip. Measured on the 36-piece container.
 *   ink 'full'    — unchanged from what shipped; colour is free on a screen.
 *   tex 'auto'    — on where colour has been spent down, off in full colour. At pane size in colour
 *                   the texture is noise, because hue already separates the groups; in greyscale it
 *                   is the difference between three distinguishable groups and three identical ones.
 *   tier 2        — a CEILING, not a floor (see below). Costs nothing where it can't be honoured.
 */
export const PRESENTATION_DEFAULTS = Object.freeze({ ink: 'full', tex: 'auto', labels: true, tier: 2, ghosts: true });

/** Report COMPOSITION — which pages exist. Not presentation; kept here only because it shares the key. */
// `page` is the PAPER's shape and `iso3d` is how the two 3D views sit on it. They used to be one
// boolean, `landscape`, which turned the whole document AND switched the views to side-by-side — so
// landscape+stacked and portrait+side-by-side were unreachable, and the control was named after only
// half of what it did. Splitting them costs nothing: see the migration in read().
//
// Default page portrait + views stacked, on measured evidence. Printed picture width across three
// fixtures (40HQ 36pc / 26' box 54pc / 53' van 109pc):
//   portrait + stacked      141 / 130 / 149 mm    <- widest on all three
//   landscape + side by side 123 / 123 / 123 mm
//   landscape + stacked      103 /  95 / 109 mm
//   portrait + side by side   91 /  91 /  91 mm
// Portrait+stacked is also the only combination clearing the capital threshold for every piece on
// the 40HQ (72/72). The other three are SMALLER, not wrong — an operator choosing adjacency over
// size is making a real trade, so nothing warns about them.
// `funnel` is a PRESET, not another section toggle: it swaps the whole document for a single
// summary sheet carrying the totals, the 3D, the manifest and the top-down plan. It therefore
// SETTLES several of the options beside it rather than combining with them — see optionsBar().
//
// IT USED TO BE CALLED "One page", and the name was a promise the sheet cannot keep. It holds one
// page for the load it was designed against and for most real ones, but a long manifest genuinely
// does not fit — the honest answers to that are in core/funnel-fit.js, and the last of them prints a
// shorter manifest rather than a second sheet. A control named "One page" makes every one of those
// concessions read as a bug. "Funnel" names what the sheet DOES — it narrows the whole report to a
// point — without promising a page count, and it keeps the storm vocabulary the build names use.
//   `funnelPlan` picks how the top-down plan carries identity: 'plain' prints the group name and load
// order inside each footprint; 'leaders' adds the labelled callout boxes down both margins, which
// read at print size but cost the 3D view 44% of its area and the manifest three columns. Measured
// both ways; neither is wrong, so it is an option rather than a decision.
//   `margin` is the paper margin for the WHOLE report. It was fixed at 10mm, which is already
// narrower than Word's Narrow preset, so the useful range is below it. 'minimum' (5mm) is inside the
// unprintable border of many inkjets at the FOOT of the page, which is where the page number lives —
// so it is offered, not defaulted.
//   `credit` prints a copyright line in the footer. Off by default: the funnel sheet is the one that
// leaves the building, and whose name is on a document going to a customer is not a default to pick
// for someone.
const COMPOSITION_DEFAULTS = Object.freeze({ on: false, both: false, page: 'portrait', iso3d: 'stacked',
                                             walls: true, exc: true, mapMode: 'order', funnel: false,
                                             funnelPlan: 'plain', margin: 'narrow', credit: false });

/** Paper margin presets, in millimetres, for the whole report. */
export const MARGIN_MODES = [
  ['normal', 'Normal'],
  ['narrow', 'Narrow'],
  ['minimum', 'Minimum'],
];
export const MARGIN_MM = Object.freeze({ normal: 10, narrow: 7, minimum: 5 });
/** How the funnel sheet's top-down plan carries identity. */
export const FUNNEL_PLAN_MODES = [
  ['plain', 'In the footprints'],
  ['leaders', 'Leader labels'],
];

export const INK_MODES = [
  ['full', 'Full colour'],
  ['reduced', 'Reduced colour'],
  ['bw', 'Black & white'],
];
// Tier is a segment, not a dropdown: one native select in a bar of pills reproduces the
// mixed-control problem at smaller scale, and a select cannot show the inert state Labels-off needs.
export const TIER_MODES = [
  [1, 'Group'],
  [2, 'Group + sub'],
];
export const TEX_MODES = [
  ['auto', 'Auto'],
  ['on', 'On'],
  ['off', 'Off'],
];

const DEFAULTS = { ...COMPOSITION_DEFAULTS, ...PRESENTATION_DEFAULTS };

/**
 * MIGRATION off the old `landscape` boolean, applied in place to a merged options object.
 *
 * Measured before it was written: `landscape:true` produced a whole-document landscape sheet AND
 * side-by-side views — PDFs read straight out of Chromium, 13 pages all 612x792 pt with it off, 18
 * pages all 792x612 with it on. So it maps to BOTH new values. Mapping it to portrait, as the brief
 * first specified, would have re-laid every stored landscape report onto portrait paper.
 *
 * The page half reads the EFFECTIVE value, because pageStyle() was gated on the 3D page existing:
 * a stored { on:false, landscape:true } printed PORTRAIT and has to keep printing portrait.
 *
 * @param {object} o    the merged defaults+stored object, mutated in place
 * @param {object|null} raw  what was actually in storage — an explicit `page` beats a stale flag
 */
export function migratePageKeys(o, raw) {
  if (typeof o.landscape === 'boolean' && raw && !('page' in raw)) {
    o.page = (o.landscape && o.on) ? 'landscape' : 'portrait';
    o.iso3d = o.landscape ? 'side' : 'stacked';
  }
  delete o.landscape;
  if (o.page !== 'landscape') o.page = 'portrait';
  if (o.iso3d !== 'side') o.iso3d = 'stacked';
  return o;
}

/**
 * MIGRATION off `onePage`, applied in place to a merged options object.
 *
 * The rename is cosmetic to the code and NOT cosmetic to an operator: someone who had the summary
 * sheet switched on must find it still switched on, under its new name, without having to discover
 * that a control they were using has been replaced by one that looks the same. So a stored `onePage`
 * is carried across, once, and the old key is dropped so it cannot come back and fight the new one.
 *
 * An explicit `funnel` in storage always wins — that is a value the operator set under the new name.
 *
 * @param {object} o    the merged defaults+stored object, mutated in place
 * @param {object|null} raw  what was actually in storage
 */
export function migrateFunnelKeys(o, raw) {
  if (typeof o.onePage === 'boolean' && raw && !('funnel' in raw)) o.funnel = o.onePage;
  delete o.onePage;
  o.funnel = !!o.funnel;
  return o;
}

let cache = null;
function read() {
  if (cache) return cache;
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch {}
  const o = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) };
  // `labels` used to be a tri-state (null = follow the ink mode). It is a plain boolean now: the
  // measured answer is that letters are the strongest channel in every mode, so there is nothing for
  // them to follow. An old null reads as the new default rather than as "off".
  if (o.labels == null) o.labels = PRESENTATION_DEFAULTS.labels;
  // The hidden-piece outline is a presentation choice, not an identity channel — a plan
  // with it switched off still says what every VISIBLE piece is, so blockedReason() never guards it.
  if (o.ghosts == null) o.ghosts = PRESENTATION_DEFAULTS.ghosts;
  if (!INK_MODES.some(([v]) => v === o.ink)) o.ink = PRESENTATION_DEFAULTS.ink;
  if (!TEX_MODES.some(([v]) => v === o.tex)) o.tex = PRESENTATION_DEFAULTS.tex;
  o.tier = o.tier === 1 ? 1 : 2;
  if (o.mapMode !== 'group') o.mapMode = 'order';
  migrateFunnelKeys(o, raw);
  if (!MARGIN_MODES.some(([v]) => v === o.margin)) o.margin = COMPOSITION_DEFAULTS.margin;
  if (!FUNNEL_PLAN_MODES.some(([v]) => v === o.funnelPlan)) o.funnelPlan = COMPOSITION_DEFAULTS.funnelPlan;
  o.credit = !!o.credit;
  migratePageKeys(o, raw);
  cache = o;
  return cache;
}

const subs = new Set();
/** Subscribe to any change. Returns an unsubscribe. */
export function onPresentation(fn) { subs.add(fn); return () => subs.delete(fn); }

/** Everything, presentation + composition. */
export const presentation = () => ({ ...read() });

/** Patch and persist. Silently refuses a patch that would leave no identity channel (see L1 below). */
export function setPresentation(patch) {
  const next = { ...read(), ...patch };
  if (identityChannels(next) === 0) return { ...read() };   // belt and braces; the UI disables first
  cache = next;
  try { localStorage.setItem(STORE, JSON.stringify(next)); } catch {}
  // Iterate a SNAPSHOT. A subscriber is allowed to re-render, and a re-render may unsubscribe and
  // re-subscribe itself — the report does exactly that. Mutating the live Set mid-iteration makes the
  // freshly added handler run again in the same pass, which re-renders, which re-subscribes: an
  // infinite loop that hangs the tab. Found by the L1a repair path, which is the one place a change
  // is fired from inside a handler.
  for (const fn of [...subs]) fn(next);
  return { ...next };
}

// ---------------------------------------------------------------------------------------------
// DERIVED STATE — the three identity channels, and the rule that at least one must survive.
//
// Colour, texture and letters each answer "which group is this". A plan with none of them on is
// reachable in one click from a bar of toggles and prints a picture where nothing distinguishes
// anything. So the LAST remaining channel cannot be switched off: its control disables and says why,
// rather than allowing the state and complaining afterwards.
//
// Colour is a three-way, not a boolean, so "switching colour off" means choosing black & white —
// when colour is the last channel it is the B&W option that locks, and Full and Reduced stay live.

/** Is hue still carrying identity? Reduced keeps 40% saturation, which is weaker but real. */
export const colourOn = (o = read()) => o.ink !== 'bw';
/** Auto means: on wherever colour has been spent down, off in full colour. */
export const textureOn = (o = read()) => (o.tex === 'auto' ? o.ink !== 'full' : o.tex === 'on');
/** Identity letters on the piece faces. */
export const labelsOn = (o = read()) => !!o.labels;
/** How many of the three are carrying identity right now. */
export const identityChannels = (o = read()) => [colourOn(o), textureOn(o), labelsOn(o)].filter(Boolean).length;

/**
 * Would this patch switch off the last identity channel? The UI calls this to DISABLE the control
 * before it can be used, which is the difference between a rule and a complaint.
 * @returns {string} '' if the patch is fine, else the reason to show in a tooltip.
 */
export function blockedReason(patch) {
  const next = { ...read(), ...patch };
  if (identityChannels(next) > 0) return '';
  const last = colourOn() ? 'Colour' : textureOn() ? 'Textures' : 'Labels';
  const others = last === 'Labels' ? 'colours or textures' : last === 'Textures' ? 'labels or colours' : 'labels or textures';
  return `${last} is the only thing identifying anything on this plan. Turn on ${others} first.`;
}

/**
 * COLOURS-ONLY is the dangerous configuration and it is legal — an operator printing in colour for
 * their own desk is entitled to it. It looks correct on screen and arrives unidentifiable after a
 * black-and-white print or a greyscale phone screenshot, which is the exact failure this whole line
 * of work exists to fix.
 *
 * So it is caught at PRINT/EXPORT, where the consequence is about to become real — not in the bar,
 * where a warning is dismissed once and never seen again.
 */
export const coloursOnly = (o = read()) => colourOn(o) && !textureOn(o) && !labelsOn(o);

/** The class that paints an ink mode onto a container. ONE implementation, two mount points: the
 *  report shell and the trailer-view workspace. See the INK MODES block in styles.css. */
export const inkClass = (o = read()) => (o.ink === 'full' ? '' : `rep-ink-${o.ink}`);
