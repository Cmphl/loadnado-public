import assert from 'node:assert/strict';
import { addGroup, addItem, addTruck, place, state } from '../js/core/state.js';
import { initHistory, undo, redo } from '../js/core/history.js';
import { activePlanTab, addPlanTab, captureDocumentPlan, loadDocumentPlan, planTabs, renamePlanTab, selectPlanTab, transferGroup, validateDocumentPlan } from '../js/core/plan-tabs.js';
import { validatePlan } from '../js/core/persist.js';

const group = (id) => ({ id, label: id, color: '#112233', hatch: 'diag' });
const piece = (id, groupId) => ({ id, groupId, l: 3, w: 3, h: 3, weight: 1, description: 'Synthetic piece' });
const equipment = (id, kind) => ({ id, kind, label: id, l: 100, w: 80, h: 90 });

loadDocumentPlan({ items: [], groups: [], trucks: [], placements: [] });
addGroup(group('Alpha')); addItem(piece('a', 'Alpha'));
addGroup(group('Bravo')); addItem(piece('b', 'Bravo'));
addTruck(equipment('truck', 'trailer'));
place({ itemId: 'b', truckId: 'truck', x: 0, y: 0, z: 0, rot: 0 });
initHistory(null);

assert.equal(captureDocumentPlan().version, 4);
addPlanTab('Outbound');
const outbound = activePlanTab();
assert.equal(state.trucks.size, 0);
assert.equal(state.groups.size, 0);
assert.equal(state.items.size, 0);
assert.throws(() => renamePlanTab(outbound, 'Main'), /already/);
renamePlanTab(outbound, 'Friday');
selectPlanTab('main');
assert.equal(state.placements.get('b').truckId, 'truck');
assert.throws(() => transferGroup('Bravo', outbound), /off its trailer/);
assert.equal(state.groups.size, 2);
transferGroup('Alpha', outbound);
assert.equal(state.items.has('a'), false);
assert.match(undo(), /Move group/);
assert.equal(state.items.has('a'), true);
assert.match(redo(), /Move group/);
selectPlanTab(outbound);
assert.equal(state.items.get('a').groupId, 'Alpha');
assert.equal(state.items.has('b'), false);
assert.equal(state.trucks.size, 0);

const saved = JSON.parse(JSON.stringify(captureDocumentPlan()));
assert.throws(() => validatePlan(saved), /unsupported plan version/);
assert.throws(() => validateDocumentPlan({ ...saved, activeTabId: 'absent' }), /Invalid tabbed/);
loadDocumentPlan(validateDocumentPlan(saved));
assert.equal(activePlanTab(), outbound);
assert.equal(planTabs().find((tab) => tab.id === outbound).name, 'Friday');
selectPlanTab('main');
assert.equal(state.placements.get('b').truckId, 'truck');

addGroup(group('Charlie')); addItem(piece('c', 'Charlie'));
addGroup(group('Delta')); addItem(piece('d', 'Delta'));
addTruck(equipment('pallet', 'pallet'));
place({ itemId: 'c', truckId: 'pallet', x: 0, y: 0, z: 0, rot: 0 });
place({ itemId: 'd', truckId: 'pallet', x: 5, y: 0, z: 0, rot: 0 });
assert.throws(() => transferGroup('Charlie', outbound), /shares a pallet/);
assert.equal(state.placements.get('c').truckId, 'pallet');
assert.equal(state.placements.get('d').truckId, 'pallet');
console.log('Tab persistence, isolated workspaces, atomic transfer, undo/redo, and legacy safety passed.');
