// Public-support diagnostics are purposefully limited to non-document context.
import { state } from '../core/state.js';
import { betaState } from './beta.js';
import { APP_VERSION } from '../version.js';

export function buildDiagnostics({ crash } = {}) {
  return {
    tool: 'loadnado', kind: 'diagnostics', version: APP_VERSION,
    beta: betaState(),
    summary: { items: state.items.size, groups: state.groups.size, trucks: state.trucks.size, placements: state.placements.size },
    ...(crash && { errorType: crash.kind === 'error' ? 'error' : 'rejection' }),
  };
}

/** A filename-stamped download of a JSON object (blob → anchor click). Returns the filename. */
export function downloadJson(prefix, obj) {
  const name = `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  a.click(); URL.revokeObjectURL(a.href);
  return name;
}
