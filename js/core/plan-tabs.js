import { resetState, state, withAction } from './state.js';
import { PLAN_VERSION, serializePlan, validatePlan } from './persist.js';

// Ordinary plans retain their existing format. A tabbed document has its own version so
// an older client rejects it instead of overwriting the inactive plans.
export const TABBED_PLAN_VERSION = 5;
const MAX_TABS = 24;
const MAIN_ID = 'main';
let tabs = null, activeId = MAIN_ID, revision = 0;
export const planViewRevision = () => revision;
export const hasPlanTabs = () => tabs !== null;
export const activePlanTab = () => activeId;
export const planTabs = () => (tabs || [{ id: MAIN_ID, name: 'Main' }]).map(({ id, name }) => ({ id, name }));

export function captureDocumentPlan(prefs = null) {
  const current = serializePlan(state, prefs);
  if (!tabs) return current;
  return { app: 'loadnado', version: TABBED_PLAN_VERSION, prefs, activeTabId: activeId,
    tabs: tabs.map((tab) => tab.id === activeId ? { ...tab, plan: current } : tab) };
}

export function validateDocumentPlan(plan) {
  if (plan?.version !== TABBED_PLAN_VERSION) return validatePlan(plan);
  const validId = (id) => typeof id === 'string' && /^[a-z0-9-]{1,80}$/i.test(id);
  const validName = (name) => typeof name === 'string' && name === name.trim() && name.length > 0 && name.length <= 60;
  if (plan.app !== 'loadnado' || !Array.isArray(plan.tabs) || !plan.tabs.length || plan.tabs.length > MAX_TABS ||
      plan.tabs.some((tab) => !validId(tab?.id) || !validName(tab?.name) || tab.plan?.version !== PLAN_VERSION) ||
      new Set(plan.tabs.map((tab) => tab.id)).size !== plan.tabs.length ||
      new Set(plan.tabs.map((tab) => tab.name.toLowerCase())).size !== plan.tabs.length ||
      !plan.tabs.some((tab) => tab.id === plan.activeTabId)) throw new Error('Invalid tabbed Loadnado plan.');
  for (const tab of plan.tabs) validatePlan(tab.plan);
  return plan;
}

export function loadDocumentPlan(plan, options = {}) {
  const copy = structuredClone(plan);
  const tabbed = !!tabs || copy.version === TABBED_PLAN_VERSION;
  revision++;
  tabs = copy.version === TABBED_PLAN_VERSION ? copy.tabs : null;
  activeId = tabs ? copy.activeTabId : MAIN_ID;
  resetState(tabs ? tabs.find((tab) => tab.id === activeId).plan : copy, { ...options, tabbed });
}

function currentDocument() {
  return hasPlanTabs() ? captureDocumentPlan() : { app: 'loadnado', version: TABBED_PLAN_VERSION,
    activeTabId: MAIN_ID, tabs: [{ id: MAIN_ID, name: 'Main', plan: serializePlan(state) }] };
}

function applyTabEdit(candidate, label) {
  withAction({ label, category: 'plan', coalesce: false }, () => loadDocumentPlan(candidate, { tabEdit: true }));
}

function cleanName(candidate, name, id) {
  const value = String(name).trim();
  if (!value || value.length > 60) throw new Error('Use a tab name between 1 and 60 characters.');
  if (candidate.tabs.some((tab) => tab.id !== id && tab.name.toLowerCase() === value.toLowerCase())) {
    throw new Error('A tab already uses that name.');
  }
  return value;
}

export function nextTabName() {
  const names = new Set(planTabs().map((tab) => tab.name.toLowerCase()));
  let n = 2;
  while (names.has('tab ' + n)) n++;
  return 'Tab ' + n;
}

export function addPlanTab(name) {
  const candidate = currentDocument();
  if (candidate.tabs.length >= MAX_TABS) throw new Error('This plan already has 24 tabs.');
  const id = globalThis.crypto.randomUUID();
  const plan = { app: 'loadnado', version: PLAN_VERSION, items: [], groups: [], trucks: [], placements: [],
    groupingProfile: state.groupingProfile };
  candidate.tabs.push({ id, name: cleanName(candidate, name), plan });
  candidate.activeTabId = id;
  applyTabEdit(candidate, 'Add plan tab');
}

export function renamePlanTab(id, name) {
  const candidate = currentDocument();
  const tab = candidate.tabs.find((entry) => entry.id === id);
  if (!tab) throw new Error('The tab no longer exists.');
  const newName = cleanName(candidate, name, id);
  if (tab.name === newName) return;
  tab.name = newName;
  applyTabEdit(candidate, 'Rename plan tab');
}

// Move the workspace as a unit. Its ID, active selection and cargo never change.
export function reorderPlanTab(id, index) {
  if (!tabs) return;
  const from = tabs.findIndex(tab => tab.id === id);
  if (from < 0 || !Number.isInteger(index) || index < 0 || index >= tabs.length || from === index) return;
  const candidate = captureDocumentPlan();
  const [entry] = candidate.tabs.splice(from, 1);
  candidate.tabs.splice(index, 0, entry);
  applyTabEdit(candidate, 'Reorder plan tabs');
}

export function selectPlanTab(id) {
  if (!tabs || id === activeId || !tabs.some((tab) => tab.id === id)) return;
  loadDocumentPlan({ ...captureDocumentPlan(), activeTabId: id }, { tabSwitch: true });
}

export function transferGroup(groupId, targetId) {
  if (!tabs || targetId === activeId) return;
  const candidate = captureDocumentPlan();
  const source = candidate.tabs.find((tab) => tab.id === activeId).plan;
  const destination = candidate.tabs.find((tab) => tab.id === targetId)?.plan;
  const group = source.groups.find((entry) => entry.id === groupId);
  if (!destination || !group) throw new Error('The source group or destination tab no longer exists.');
  const items = source.items.filter((item) => item.groupId === groupId);
  const itemIds = new Set(items.map((item) => item.id));
  const placements = source.placements.filter((placement) => itemIds.has(placement.itemId));
  const truckIds = new Set(placements.map((placement) => placement.truckId));
  const trucks = source.trucks.filter((truck) => truckIds.has(truck.id));
  if (trucks.length !== truckIds.size || trucks.some((truck) => truck.kind !== 'pallet')) {
    throw new Error('Move this group off its trailer before transferring it to another tab.');
  }
  if (source.placements.some((placement) => truckIds.has(placement.truckId) && !itemIds.has(placement.itemId))) {
    throw new Error('This group shares a pallet with other cargo. Separate the pallet contents first.');
  }
  if (destination.groups.some((entry) => entry.id === groupId) ||
      destination.items.some((item) => itemIds.has(item.id)) || destination.trucks.some((truck) => truckIds.has(truck.id))) {
    throw new Error('This group conflicts with an existing item in the destination tab.');
  }
  const order = source.loadOrder?.overrides || [];
  const movedOrder = order.filter((entry) => itemIds.has(entry.placementId));
  if (source.loadOrder) source.loadOrder = { ...source.loadOrder, overrides: order.filter((entry) => !itemIds.has(entry.placementId)) };
  if (movedOrder.length) destination.loadOrder = { overrides: [...(destination.loadOrder?.overrides || []), ...movedOrder] };
  source.groups = source.groups.filter((entry) => entry.id !== groupId);
  source.items = source.items.filter((item) => !itemIds.has(item.id));
  source.placements = source.placements.filter((placement) => !itemIds.has(placement.itemId));
  source.trucks = source.trucks.filter((truck) => !truckIds.has(truck.id));
  if (truckIds.has(source.activeTruckId)) source.activeTruckId = null;
  destination.groups = [...destination.groups, group];
  destination.items = [...destination.items, ...items];
  destination.placements = [...destination.placements, ...placements];
  destination.trucks = [...destination.trucks, ...trucks];
  applyTabEdit(candidate, 'Move group to ' + candidate.tabs.find((tab) => tab.id === targetId).name);
}
