// ui/flags.js — the persistence primitive behind every named on/off switch the operator owns:
// beta feature preferences.
//
// It exists so those two can't drift apart. Both need exactly the same four behaviours, and each is
// a small trap on its own:
//   - default OFF, so a typo'd or removed id can never read as "on";
//   - unknown ids dropped ON READ, so a flag deleted when its feature graduated cannot resurrect
//     itself months later if the id is ever reused for something else;
//   - localStorage failures swallowed, because a private window or a full quota must degrade to
//     "everything off" rather than take the app down at boot;
//   - a subscribe hook, so a panel that reacts to a switch doesn't have to poll.
//
// Flags live in THIS BROWSER. They are an operator preference, not part of a shipment, so they must
// never travel in a saved plan — a plan that carried its own feature switches would mean two
// different things on two machines.

/**
 * Make a namespaced flag store.
 * @param {string} storeKey   localStorage key. Changing it silently resets every user's switches.
 * @param {string[]} knownIds ids this store recognises; anything else is dropped on read.
 */
export function makeFlagStore(storeKey, knownIds) {
  const known = new Set(knownIds);
  let flags = {};
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey) || 'null');
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) if (known.has(k)) flags[k] = !!v;
    }
  } catch { flags = {}; }

  const subs = new Set();
  const save = () => { try { localStorage.setItem(storeKey, JSON.stringify(flags)); } catch {} };

  return {
    /** Is this switch on? Unknown ids are always false — a typo can never open a gate. */
    isOn: (id) => !!flags[id],
    /** Turn a switch on/off and persist. No-op for an unknown id. */
    set(id, on) {
      if (!known.has(id)) return;
      flags[id] = !!on;
      save();
      for (const fn of subs) fn({ id, on: !!on });
    },
    /** Subscribe to changes; returns an unsubscribe. */
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    /** Every known switch's current state — for diagnostics, so a bug report says what was on. */
    state() { const out = {}; for (const id of known) out[id] = !!flags[id]; return out; },
    /** ids with at least one switch on — handy for "is anything enabled at all". */
    enabledIds() { return [...known].filter((id) => flags[id]); },
  };
}
