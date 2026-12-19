// core/labels.js — per-plan LABEL ORDER: which identity field (Group / Sub-group / Description) reads
// as the primary label, and in what order, independently per surface (2D plan, 3D iso, load report,
// groupings). Stored inside groupingProfile.labelOrder so it travels with the save file. Pure reads +
// a small helper set; the mutator lives in state.js (setLabelOrder) so a change persists + re-renders.

import { state } from './state.js';

/** The reorderable fields (stable keys + human labels for the dialog). */
export const LABEL_FIELDS = [
  { key: 'group', label: 'Group' },       // tier-1 (consolidation)
  { key: 'subgroup', label: 'Sub-group' },// tier-2 (consignment / the group's own label)
  { key: 'desc', label: 'Description' },   // the item description
];
export const LABEL_FIELD_KEYS = LABEL_FIELDS.map((f) => f.key);

/** The surfaces the order applies to. */
export const LABEL_SECTIONS = [
  { key: 'plan2d', label: '2D view', hint: 'labels on each footprint' },
  { key: 'plan3d', label: '3D view', hint: 'labels on each box' },
  { key: 'report', label: 'Load report', hint: 'left-to-right column order' },
  { key: 'groups', label: 'Groupings', hint: 'the group list on the left' },
  { key: 'staging', label: 'Staging & E mode', hint: 'the main label on staging tiles + rapid place' },
];

// Defaults preserve today's look: sub-group is the primary label in the views + group list; the report
// keeps Group as the leftmost identity column; staging leads with the description (its long-standing look).
const DEFAULTS = {
  plan2d: ['subgroup', 'group', 'desc'],
  plan3d: ['subgroup', 'group', 'desc'],
  report: ['group', 'subgroup', 'desc'],
  groups: ['subgroup', 'group', 'desc'],
  staging: ['desc', 'subgroup', 'group'],
};

/** The saved (or default) field order for a section, sanitised to exactly the known keys once each. */
export function getLabelOrder(section) {
  const def = DEFAULTS[section] || DEFAULTS.plan2d;
  const saved = state.groupingProfile?.labelOrder?.[section];
  if (!Array.isArray(saved)) return def.slice();
  const seen = new Set();
  const order = saved.filter((k) => LABEL_FIELD_KEYS.includes(k) && !seen.has(k) && seen.add(k));
  for (const k of def) if (!seen.has(k)) order.push(k); // append any missing key so all 3 are present
  return order;
}

/** Value of one identity field for an item (+ its group). Either may be null (e.g. group-only rows). */
export function fieldValue(key, item, group) {
  if (key === 'group') return item?.provenance?.consolidationRef || group?.consolidationRef || '';
  if (key === 'subgroup') return item?.provenance?.consignmentRef || group?.label || '';
  if (key === 'desc') return item?.description || '';
  return '';
}

/** Ordered, non-empty label parts for a section — [{key,value}], primary first. When tier-1 grouping
 *  is switched off for the plan, the Group field is dropped everywhere (matching the report/columns). */
export function labelParts(section, item, group) {
  const t1off = state.groupingProfile?.tier1Enabled === false;
  return getLabelOrder(section)
    .filter((k) => !(k === 'group' && t1off))
    .map((key) => ({ key, value: fieldValue(key, item, group) }))
    .filter((p) => p.value);
}

/** The single most-prominent label for a section (falls back to description, then a dash). */
export function primaryLabel(section, item, group) {
  const parts = labelParts(section, item, group);
  return parts.length ? parts[0].value : (item?.description || group?.label || '');
}
