import { Buffer } from 'node:buffer';
import { sign } from 'node:crypto';
import { FEEDBACK_REPO, feedbackIssue, parsePublicFeedback } from '../js/core/feedback.js';

const ENDPOINT = '/api/feedback';
const BODY_LIMIT = 32 * 1024;
const GITHUB_API = 'https://api.github.com';

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function feedbackConfigured(env) {
  return Boolean(env.FEEDBACK_GITHUB_CLIENT_ID && env.FEEDBACK_GITHUB_PRIVATE_KEY &&
    /^\d+$/.test(env.FEEDBACK_GITHUB_INSTALLATION_ID ?? '') && env.FEEDBACK_LIMIT);
}

// Bound the actual stream, not just Content-Length (which may be missing).
async function readPayload(request) {
  if (!request.body) throw new Error('No body');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) {
        await reader.cancel();
        throw new RangeError('Body too large');
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

function appJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = encode({ iat: now - 60, exp: now + 480, iss: env.FEEDBACK_GITHUB_CLIENT_ID });
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${claims}`;
  const signature = sign('RSA-SHA256', Buffer.from(unsigned), env.FEEDBACK_GITHUB_PRIVATE_KEY);
  return `${unsigned}.${signature.toString('base64url')}`;
}

function github(path, token, signal, body) {
  return fetch(`${GITHUB_API}${path}`, {
    method: body ? 'POST' : 'GET', signal, redirect: 'error',
    headers: {
      Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
      'User-Agent': 'Loadnado-feedback', 'X-GitHub-Api-Version': '2026-03-10',
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function createIssue(feedback, env) {
  const signal = AbortSignal.timeout(10000);
  const repositoryPath = `/repos/${FEEDBACK_REPO}`;
  const installation = await github(`/app/installations/${env.FEEDBACK_GITHUB_INSTALLATION_ID}/access_tokens`, appJwt(env), signal, {
    repositories: [FEEDBACK_REPO.split('/')[1]], permissions: { issues: 'write' },
  });
  if (installation.status !== 201) return false;
  const { token } = await installation.json();
  if (typeof token !== 'string' || !token) return false;

  const repository = await github(repositoryPath, token, signal);
  if (!repository.ok) return false;
  const target = await repository.json();
  if (target.private !== false || target.has_issues !== true ||
      target.full_name?.toLowerCase() !== FEEDBACK_REPO.toLowerCase()) return false;

  const created = await github(`${repositoryPath}/issues`, token, signal, feedbackIssue(feedback));
  if (created.status !== 201) return false;
  const { number } = await created.json();
  return Number.isSafeInteger(number) && number > 0 ? number : false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== ENDPOINT) return env.ASSETS.fetch(request);

    const secure = url.protocol === 'https:';
    const configured = secure && feedbackConfigured(env);
    if (request.method === 'GET') return json({ available: configured });
    if (request.method !== 'POST') return json({ error: 'method' }, 405, { Allow: 'GET, POST' });
    if (!configured) return json({ error: 'unavailable' }, 503);
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'origin' }, 403);
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json({ error: 'content-type' }, 415);
    }

    try {
      const limit = await env.FEEDBACK_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
      if (!limit.success) return json({ error: 'rate-limit' }, 429, { 'Retry-After': '60' });
    } catch { return json({ error: 'unavailable' }, 503); }

    let feedback;
    try { feedback = parsePublicFeedback(await readPayload(request)); }
    catch (error) { return json({ error: 'invalid' }, error instanceof RangeError ? 413 : 400); }
    if (!feedback) return json({ error: 'invalid' }, 400);

    try {
      const number = await createIssue(feedback, env);
      if (number) return json({ number }, 201);
    } catch { /* no report content, GitHub response data or credentials in logs */ }
    return json({ error: 'delivery' }, 502);
  },
};
