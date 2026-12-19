// Acceptance — the operator's free-text "Note for the AI" reaches the model as CONTEXT, without
// displacing the standard prompt.
//
// The standing rule for this feature: the built-in prompts describe industry-standard manifest
// layouts and the exact JSON the app can consume, and they keep governing. An operator's note is for
// resolving ambiguity in the paste in front of them ("the third column is pallets, not pieces";
// "sizes are inches") — not for changing the task. So it goes in as its OWN system message after the
// standard one, wrapped in an instruction that says exactly that, and the output contract is
// restated so a note like "just summarise this" can't quietly break the parse.
//
// Driven through the real parseWithAI/mapTableWithAI with an injected fetch, so this checks the
// request that would actually go over the wire, not a re-implementation of it.
import { parseWithAI, mapTableWithAI, SYSTEM_PROMPT, MAP_SYSTEM_PROMPT } from '../js/ui/ai.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

/** A fetch stand-in that records the request body and returns a minimal valid response. */
function recorder(payload) {
  const seen = {};
  const fetchImpl = async (_url, init) => {
    seen.body = JSON.parse(init.body);
    seen.auth = init.headers.Authorization;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] }) };
  };
  return { seen, fetchImpl };
}
const ITEMS = { items: [{ qty: 1, description: 'Crate', l: 40, w: 30, h: 20, dimUnit: 'in', weight: 100, weightUnit: 'lb', weightBasis: 'total' }] };
const COLS = { columns: { qty: 0, description: 1, l: 2, w: 3, h: 4 }, dimUnit: 'in', weightUnit: 'lb', weightBasis: 'total' };

const NOTE = 'the third column is pallets, not pieces; sizes are in inches';

// --- with a note: three messages, in order, standard prompt still first ---
{
  const { seen, fetchImpl } = recorder(ITEMS);
  await parseWithAI('some manifest text', { key: 'sk-test', fetchImpl, hint: NOTE });
  const msgs = seen.body.messages;
  ok(msgs.length === 3, `system + note + user = 3 messages (got ${msgs.length})`);
  ok(msgs[0].role === 'system' && msgs[0].content === SYSTEM_PROMPT, 'the STANDARD prompt is still message 0, verbatim');
  ok(msgs[1].role === 'system', 'the note is its own system message, not appended into the standard prompt');
  ok(msgs[1].content.includes(NOTE), 'the note text is carried through');
  ok(msgs[2].role === 'user' && msgs[2].content === 'some manifest text', 'the paste is still the user message');
}

// --- the wrapper says what a note may and may not do ---
{
  const { seen, fetchImpl } = recorder(ITEMS);
  await parseWithAI('text', { key: 'sk-test', fetchImpl, hint: NOTE });
  const wrapper = seen.body.messages[1].content;
  ok(/does NOT change your task or your output format/i.test(wrapper), 'the wrapper states the note cannot change the task or format');
  ok(/follow the format/i.test(wrapper), 'and names the tie-breaker if the note contradicts the format');
  ok(wrapper.indexOf(NOTE) > wrapper.indexOf('NOTE FROM THE OPERATOR'), 'the note is quoted AFTER its framing, not before it');
}

// --- without a note: the request is byte-for-byte the old two-message shape ---
for (const hint of [undefined, '', '   ']) {
  const { seen, fetchImpl } = recorder(ITEMS);
  await parseWithAI('text', { key: 'sk-test', fetchImpl, hint });
  ok(seen.body.messages.length === 2, `hint ${JSON.stringify(hint)} adds no message (got ${seen.body.messages.length})`);
  ok(seen.body.messages.every((m) => m.role !== 'system' || m.content === SYSTEM_PROMPT),
    `hint ${JSON.stringify(hint)} leaves the system message untouched`);
}

// --- the note reaches the OTHER parse entry point too (column mapping), same shape ---
{
  const { seen, fetchImpl } = recorder(COLS);
  await mapTableWithAI(['Qty', 'Desc', 'L', 'W', 'H'], [['1', 'Crate', '40', '30', '20']], { key: 'sk-test', fetchImpl, hint: NOTE });
  const msgs = seen.body.messages;
  ok(msgs.length === 3 && msgs[0].content === MAP_SYSTEM_PROMPT, 'column mapping keeps its own standard prompt first');
  ok(msgs[1].content.includes(NOTE), 'and carries the same operator note');
}

// --- a runaway note can't blow up the request ---
{
  const { seen, fetchImpl } = recorder(ITEMS);
  await parseWithAI('text', { key: 'sk-test', fetchImpl, hint: 'x'.repeat(50000) });
  const noteLen = seen.body.messages[1].content.length;
  ok(noteLen < 3000, `a 50k-character note is capped before sending (message is ${noteLen} chars)`);
}

// --- the key still gates everything, note or not ---
{
  let threw = null;
  try { await parseWithAI('text', { key: '', fetchImpl: async () => { throw new Error('should not be called'); }, hint: NOTE }); }
  catch (e) { threw = e.message; }
  ok(/API key/i.test(threw || ''), `no key still refuses before any request (got ${JSON.stringify(threw)})`);
}

console.log(`\naccept-ai-note: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
