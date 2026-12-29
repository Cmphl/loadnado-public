// ui/beta.js — the BETA FEATURE registry: opt-in switches for work that is real and usable but not
// finished enough to be on by default.
//
// Why a registry rather than a boolean per feature: a beta flag has a lifecycle. It goes on when the
// feature ships behind it, gets promoted when the feature graduates (the flag is deleted and the
// affordance becomes unconditional), or gets pulled if the idea doesn't work out. Keeping them in ONE
// list with an id, a label and a note means the Settings panel is generated from the list rather than
// hand-maintained alongside it, so adding the next flag is one entry here and nothing else.
//
// SCOPE: a flag gates the INPUT AFFORDANCE — whether you can create this kind of thing — never the
// interpretation of data that already exists. A plan that already contains drums keeps drawing them
// as drums with the flag off; you simply can't enter new ones. Anything else would make the flag a
// data-destroying switch, and a plan would silently mean different things on two machines.
//
// Persistence (default-off, unknown ids dropped, storage failures swallowed) lives in ui/flags.js,
// shared with the custom-format switches so the two can't drift apart.

import { makeFlagStore } from './flags.js';

/** The flags themselves. `id` is the stable key written to localStorage — renaming one silently
 *  resets it for every existing user, so don't. */
export const INTAKE_PROFILES_BETA = 'custom-intake-profiles';
export const PLAN_TABS_BETA = 'plan-tabs';

export const BETA_FEATURES = [
  { id: PLAN_TABS_BETA, label: 'Group tabs', note: 'Keep separate groups, staging and loads in one file. Tabbed files need a version of Loadnado that supports tabs.' },
  {
    id: INTAKE_PROFILES_BETA,
    label: 'Custom intake profiles',
    note: 'Build and reuse your own packing-list and text-manifest formats. Files are read in this browser.',
  },
  {
    id: 'drums',
    label: 'Drums, barrels & canisters',
    note: 'Adds a Shape toggle (Box / Drum) to the entry form. A drum’s length and width stay '
        + 'linked as its diameter, and it draws as a circle on the plan. Collision and packing still '
        + 'treat it as its bounding square — rolling, nesting and drum-specific handling rules '
        + 'are not built yet.',
  },
];

const store = makeFlagStore('loadnado.beta', BETA_FEATURES.map((f) => f.id));

/** Subscribe to flag changes. Returns an unsubscribe. Fires {type:'beta:change', id, on}. */
export function onBeta(fn) { return store.subscribe(({ id, on }) => fn({ type: 'beta:change', id, on })); }
/** Is a beta feature switched on? Unknown ids are always false. */
export function isBetaOn(id) { return store.isOn(id); }
/** Turn a beta feature on/off and persist it. No-op for an unknown id. */
export function setBeta(id, on) { store.set(id, on); }
/** Every flag's current state — for diagnostics, so a bug report says which betas were live. */
export function betaState() { return store.state(); }
