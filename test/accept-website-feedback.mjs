import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import worker from '../hosting/worker.mjs';
import { FEEDBACK_ISSUES, FEEDBACK_REPO, feedbackIssue, issueDraftLink, parsePublicFeedback } from '../js/core/feedback.js';

const endpoint = 'https://loadnado.test/api/feedback';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  FEEDBACK_GITHUB_INSTALLATION_ID: '123',
  FEEDBACK_GITHUB_CLIENT_ID: 'demo-feedback-app',
  FEEDBACK_GITHUB_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs1', format: 'pem' }),
  FEEDBACK_LIMIT: { limit: async () => ({ success: true }) },
  ASSETS: { fetch: async () => new Response('planner') },
};

function request(body, origin = new URL(endpoint).origin, url = endpoint) {
  return new Request(url, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ public: true, ...body }) });
}

const calls = [];
let privateRepo = false;
let issueStatus = 201;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  assert.equal(url.origin, 'https://api.github.com');
  calls.push({ path: url.pathname, body: options.body && JSON.parse(options.body) });
  if (url.pathname === '/app/installations/123/access_tokens') {
    const [header, claims, signature] = options.headers.Authorization.replace('Bearer ', '').split('.');
    assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, env.FEEDBACK_GITHUB_CLIENT_ID);
    assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), keys.publicKey, Buffer.from(signature, 'base64url')));
    assert.deepEqual(JSON.parse(options.body), { repositories: ['loadnado-public'], permissions: { issues: 'write' } });
    return Response.json({ token: 'mock-installation-token' }, { status: 201 });
  }
  if (url.pathname === `/repos/${FEEDBACK_REPO}`) {
    return Response.json({ full_name: FEEDBACK_REPO, private: privateRepo, has_issues: true });
  }
  assert.equal(url.pathname, `/repos/${FEEDBACK_REPO}/issues`);
  return Response.json({ number: 42 }, { status: issueStatus });
};

try {
  assert.equal(await (await worker.fetch(new Request('https://loadnado.test/'), env)).text(), 'planner');
  assert.deepEqual(await (await worker.fetch(new Request(endpoint), {})).json(), { available: false });
  assert.equal((await worker.fetch(request({ message: 'Hello' }), {})).status, 503);
  assert.equal((await worker.fetch(request({ message: 'Hello' }, 'https://other.test'), env)).status, 403);
  assert.equal((await worker.fetch(request({ message: 'Hello' }, 'http://loadnado.test', endpoint.replace('https:', 'http:')), env)).status, 503);
  const blocked = { ...env, FEEDBACK_LIMIT: { limit: async () => ({ success: false }) } };
  assert.equal((await worker.fetch(request({ message: 'Hello' }), blocked)).status, 429);
  assert.equal((await worker.fetch(request({ message: ' ' }), env)).status, 400);
  assert.equal((await worker.fetch(request({ message: 'x'.repeat(35_000) }), env)).status, 413);
  assert.equal((await worker.fetch(request({ message: 'Hello', public: false }), env)).status, 400);
  assert.equal((await worker.fetch(request({ message: 'Hello', email: 'test@example.test' }), env)).status, 400);
  assert.equal((await worker.fetch(request({ message: 'Hello', diagnostics: { version: '0.1.0', browser: 'Firefox', plan: {} } }), env)).status, 400);
  assert.equal(calls.length, 0, 'Rejected reports must not contact GitHub');

  const message = 'Test feedback\n@demo';
  const issue = feedbackIssue(parsePublicFeedback({ public: true, message }));
  const success = await worker.fetch(request({ message }), env);
  assert.equal(success.status, 201);
  assert.deepEqual(await success.json(), { number: 42 });
  assert.deepEqual(calls.at(-1).body, { title: 'Website feedback', body: '### Feedback\n\n    Test feedback\n    @demo' });
  const draft = issueDraftLink(issue);
  assert.equal(draft.prefilled, true);
  assert.deepEqual(Object.fromEntries(new URL(draft.url).searchParams), calls.at(-1).body);
  assert.deepEqual(issueDraftLink({ ...issue, body: 'é'.repeat(3000) }), { url: `${FEEDBACK_ISSUES}/new`, prefilled: false });

  assert.equal((await worker.fetch(request({ message, name: 'Test User', diagnostics: { version: '0.1.0 Public Edition', browser: 'Firefox' } }), env)).status, 201);
  assert.match(calls.at(-1).body.body, /### Public name\n\n    Test User/);
  assert.match(calls.at(-1).body.body, /### Technical diagnostics\n\n    App version: 0.1.0 Public Edition\n    Browser: Firefox/);

  privateRepo = true;
  assert.equal((await worker.fetch(request({ message }), env)).status, 502);
  assert.equal(calls.at(-1).path, `/repos/${FEEDBACK_REPO}`, 'Do not send public reports to a private repository');

  privateRepo = false;
  issueStatus = 422;
  assert.deepEqual(await (await worker.fetch(request({ message }), env)).json(), { error: 'delivery' });
  console.log('OK — public notice acknowledgement, validated payload, matching preview and issue, and fixed public GitHub destination');
} finally { globalThis.fetch = originalFetch; }
