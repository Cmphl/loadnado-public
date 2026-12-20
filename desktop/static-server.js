// desktop/static-server.js — serves the bundled frontend on a random localhost port
// so Electron can load it over http:// (ES modules don't work from file://). localhost
// is a secure context, so the File System Access "Sync to file…" feature still works.
// CommonJS so the Electron main process and a plain-node test can both use it.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

// The browser scopes localStorage per ORIGIN, and the origin includes the port. If the
// desktop app listened on a RANDOM port each launch, every run would be a fresh origin with
// empty localStorage — so the autosaved plan would appear lost on reopen even though it was
// written. We therefore bind a STABLE port so the origin (and its localStorage) persists. The
// list gives fall-backs in the rare case the preferred port is already taken by other software.
const PREFERRED_PORTS = [8981, 8982, 8983, 8984, 8985];

/**
 * Start a static server rooted at `root`. Tries the stable ports in order; only if every one
 * is busy does it fall back to an ephemeral port (progress-persistence is best-effort then).
 * Resolves { port, close }.
 */
function startServer(root, ports = PREFERRED_PORTS) {
  const makeServer = () => http.createServer((req, res) => {
    let url;
    try { url = decodeURIComponent(req.url.split('?')[0]); }
    catch { res.writeHead(400, { 'content-type': 'text/plain' }).end('Invalid path'); return; }
    const rel = path.normalize(url === '/' ? '/index.html' : url).replace(/^(\.\.[/\\])+/, '');
    fs.readFile(path.join(root, rel), (err, data) => {
      if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); }
      else { res.writeHead(200, { 'content-type': TYPES[path.extname(rel)] || 'application/octet-stream' }); res.end(data); }
    });
  });

  return new Promise((resolve, reject) => {
    // Try each candidate port; on EADDRINUSE move to the next, finally 0 (ephemeral).
    const queue = [...ports, 0];
    const tryNext = () => {
      const port = queue.shift();
      const server = makeServer();
      server.once('error', (e) => {
        server.close();
        if (e.code === 'EADDRINUSE' && queue.length) tryNext();
        else reject(e);
      });
      server.listen(port, '127.0.0.1', () => {
        resolve({ port: server.address().port, close: () => server.close() });
      });
    };
    tryNext();
  });
}

module.exports = { startServer };
