import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Load .env and .env.local if present (without overriding existing shell env vars).
 */
function loadEnvFiles() {
  for (const envName of ['.env', '.env.local']) {
    const filePath = path.join(__dirname, envName);
    if (!fs.existsSync(filePath)) continue;
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

loadEnvFiles();

const [{ closeMongo }, healthRoute, stateRoute, syncRoute, txRoute] = await Promise.all([
  import('./lib/mongo.js'),
  import('./api/health.js'),
  import('./api/state.js'),
  import('./api/sync.js'),
  import('./api/transactions.js')
]);

const API_ROUTES = {
  '/api/health': healthRoute,
  '/api/state': stateRoute,
  '/api/sync': syncRoute,
  '/api/transactions': txRoute
};

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' },
  '/manifest.webmanifest': { file: 'manifest.webmanifest', type: 'application/manifest+json; charset=utf-8', cache: 'public, max-age=3600' },
  '/sw.js': { file: 'sw.js', type: 'application/javascript; charset=utf-8', cache: 'no-cache, no-store, must-revalidate' },
  '/icon.svg': { file: 'icon.svg', type: 'image/svg+xml; charset=utf-8', cache: 'public, max-age=86400' }
};

async function readNodeRequestBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return undefined;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export function createAppServer() {
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || 'localhost:3000';
      const url = new URL(req.url || '/', `http://${host}`);
      const pathname = url.pathname;

      const routeModule = API_ROUTES[pathname];
      if (routeModule) {
        const handler = routeModule[req.method || 'GET'];
        if (!handler) {
          res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: `Method ${req.method} not allowed` }));
          return;
        }

        const body = await readNodeRequestBody(req);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
        }

        const webRequest = new Request(url.toString(), {
          method: req.method,
          headers,
          body
        });

        const webResponse = await handler(webRequest);
        const respHeaders = {};
        webResponse.headers.forEach((value, key) => {
          respHeaders[key] = value;
        });

        const buf = Buffer.from(await webResponse.arrayBuffer());
        res.writeHead(webResponse.status, respHeaders);
        res.end(buf);
        return;
      }

      const staticEntry = STATIC_FILES[pathname];
      if (staticEntry) {
        const targetPath = path.join(__dirname, staticEntry.file);
        const content = await fs.promises.readFile(targetPath);
        res.writeHead(200, {
          'Content-Type': staticEntry.type,
          'Cache-Control': staticEntry.cache
        });
        res.end(content);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    } catch (error) {
      console.error('Server request error:', error);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Internal server error' }));
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();

  server.listen(port, () => {
    const mongoFlag = process.env.MONGODB_URI ? 'configured' : 'not configured (offline vault fallback active)';
    console.log(`FinLedger Pro PWA running at http://localhost:${port} · MongoDB: ${mongoFlag}`);
  });

  const shutdown = async () => {
    server.close();
    await closeMongo().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
