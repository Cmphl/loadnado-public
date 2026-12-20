// serve.mjs — zero-dependency static server for local use.
//   node serve.mjs [port]      (default 8080)
// ES modules need http:// (not file://), so use this (or any static server, e.g.
// `python3 -m http.server 8080`) and open the printed URL.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.argv[2]) || 8080;
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.md': 'text/markdown', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

const pages = new Set(['index.html', 'styles.css', 'LICENSE', 'NOTICE', 'TERMS.md', 'CHANGELOG.md']);
const assetPath = /^(?:js|assets)\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:js|css|woff2|svg|png|ico|json)$/i;
const reply = (res, status, message) => res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(message);

createServer(async (req, res) => {
  if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host || '')) return reply(res, 403, 'Forbidden');
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'Method not allowed');
  try {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const name = url === '/' ? 'index.html' : url.slice(1);
    if (!url.startsWith('/') || (!pages.has(name) && !assetPath.test(name))) return reply(res, 404, 'Not found');
    const data = await readFile(join(root, name));
    res.writeHead(200, {
      'content-type': TYPES[extname(name)] || 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    reply(res, 404, 'Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`Loadnado running at http://127.0.0.1:${port}`));
