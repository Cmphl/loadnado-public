import assert from 'node:assert/strict';
import { validatePlan } from '../js/core/persist.js';
import { fileRevision, writeText } from '../js/ui/file-sync.js';
import { parseWithAI, SYSTEM_PROMPT } from '../js/ui/ai.js';
import { buildDiagnostics } from '../js/ui/diagnostics.js';
import { addGroup, addItem, resetState } from '../js/core/state.js';

const plan = {
  version: 4, placements: [], trucks: [],
  groups: [{ id: 'group-a', label: 'R&D < Cold cargo >', color: 'not-a-color', hatch: 'not a hatch' }],
  items: [{ id: 'item-a', groupId: 'group-a', description: 'Demo crate', l: 48, w: 40, h: 60, weight: 400 }],
};
const checked = validatePlan(structuredClone(plan));
assert.equal(checked.groups[0].label, plan.groups[0].label);
assert.equal(checked.groups[0].color, '#8896a6');
assert.equal(checked.groups[0].hatch, 'diag');
assert.throws(() => validatePlan({ ...plan, items: [...plan.items, null] }), /Malformed/);
assert.throws(() => validatePlan({ ...plan, items: [plan.items[0], plan.items[0]] }), /Malformed/);
assert.throws(() => validatePlan({ ...plan, trucks: [{ id: 't', l: 100_000, w: 100, h: 110 }] }), /Malformed/);

let disk = 'original plan contents', shouldChange = false;
const fakeFile = {
  queryPermission: async () => 'granted',
  getFile: async () => ({ text: async () => disk }),
  createWritable: async () => {
    let staged;
    return {
      write: async (value) => { staged = value; if (shouldChange) disk = 'saved elsewhere'; },
      close: async () => { disk = staged; },
      abort: async () => { staged = undefined; },
    };
  },
};
assert.equal((await writeText(fakeFile, 'new plan contents', null)).status, 'conflict');
assert.equal(disk, 'original plan contents');
const prior = await fileRevision(disk);
const updated = await writeText(fakeFile, 'new plan contents', prior);
assert.equal(updated.status, 'saved');
assert.equal(updated.revision, await fileRevision(disk));
assert.equal((await writeText(fakeFile, 'do not write', prior)).status, 'conflict');
assert.equal(disk, 'new plan contents');
shouldChange = true;
assert.equal((await writeText(fakeFile, 'another edit', updated.revision)).status, 'conflict');
assert.equal(disk, 'saved elsewhere');

const validRow = { qty: 2, description: 'Demo box', l: 40, w: 30, h: 50, weight: null, dimUnit: 'in', weightUnit: 'lb' };
const mock = (item) => async (_url, request) => {
  const body = JSON.parse(request.body);
  assert.deepEqual(body.messages.filter((m) => m.role === 'system').map((m) => m.content), [SYSTEM_PROMPT]);
  assert.equal(body.tools, undefined);
  return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({items:[item]}) } }] }) };
};
const sample = {key: 'audit-placeholder', hint: 'The dimensions are inches.'};
assert.deepEqual(await parseWithAI('Example freight', { ...sample, fetchImpl: mock(validRow) }), [validRow]);
await assert.rejects(parseWithAI('Example freight', { ...sample, fetchImpl: mock({ ...validRow, qty: 20_001 }) }), /too many pieces/);
await assert.rejects(parseWithAI('Example freight', { ...sample, fetchImpl: mock({ ...validRow, dimUnit: 'unknown' }) }), /invalid cargo/);

resetState();
addGroup(checked.groups[0]);
addItem(checked.items[0]);
const report = buildDiagnostics({ crash: { kind: 'error', message: 'Demo crate', stack: 'local path' }, plan });
assert.deepEqual(report.summary, {items:1,groups:1,trucks:0,placements:0});
assert.doesNotMatch(JSON.stringify(report), /Demo crate|local path|Cold cargo|fileRecovery/);
assert.equal(report.plan, undefined);
console.log('OK - plan data validation, linked-file conflict checks, isolated AI inputs, and redacted support export');
