// ui/diagnostics.js — one place that assembles a self-contained diagnostics bundle: the FULL
// serialized plan (a dev can reload it verbatim), the environment, and per-truck/-group summaries.
// Used by BOTH the hidden manual export (Ctrl/Cmd+Shift+D) and the crash auto-dump. `extra` folds in
// crash / progress context. Never throws for want of a field — a diagnostic must survive a broken app.

import { state, manifestForTruck } from '../core/state.js';
import { betaState } from './beta.js';
import { serializePlan } from '../core/persist.js';
import { APP_VERSION } from '../version.js';
import { session } from './session.js';

/** Build the diagnostics object. `extra` is merged last (e.g. { crash, progress, recentSteps }). */
export function buildDiagnostics(extra = {}) {
  const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
  const prefs = { lengthUnit: session.lengthUnit, weightUnit: session.weightUnit, gridStep: session.gridStep };
  const plan = safe(() => { const s = serializePlan(state, prefs); s.savedAt = new Date().toISOString(); return s; }, null);
  const trucks = safe(() => [...state.trucks.values()].map((t) => {
    const rows = manifestForTruck(t.id);
    return {
      id: t.id, label: t.label, kind: t.kind, l: t.l, w: t.w, h: t.h, margins: t.margins, limits: t.limits,
      pieces: rows.length, stacked: rows.filter((r) => r.placement.z > 0).length,
      grossLb: rows.reduce((s, r) => s + (r.item.weight || 0), 0),
      usedCubeIn3: rows.reduce((s, r) => s + r.item.l * r.item.w * r.item.h, 0),
    };
  }), []);
  const itemsByGroup = safe(() => { const o = {}; for (const it of state.items.values()) { const k = it.groupId || '__none__'; o[k] = (o[k] || 0) + 1; } return o; }, {});
  return {
    tool: 'loadnado', kind: 'diagnostics', version: APP_VERSION, generatedAt: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    session: { lengthUnit: session.lengthUnit, weightUnit: session.weightUnit, gridStep: session.gridStep, workspace: session.workspace, snapStack: session.snapStack, snapEdge: session.snapEdge, alignShow: session.alignShow, alignSnap: session.alignSnap, lockUnitCargo: session.lockUnitCargo },
    beta: betaState(),      // which beta feature flags were switched on when this report was taken
    stacking: safe(() => state.stacking), looseLoadPolicy: safe(() => state.looseLoadPolicy), groupingProfile: safe(() => state.groupingProfile),
    summary: { items: state.items.size, groups: state.groups.size, trucks: state.trucks.size, placements: state.placements.size, activeTruckId: state.activeTruckId, itemsByGroup },
    groups: safe(() => [...state.groups.values()].map((g) => ({ id: g.id, label: g.label, color: g.color, hatch: g.hatch, expected: g.expected, consolidationRef: g.consolidationRef })), []),
    trucks,
    plan,
    ...extra,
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
