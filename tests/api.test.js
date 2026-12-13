import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import healthRoute from '../api/health.js';
import stateRoute from '../api/state.js';
import syncRoute from '../api/sync.js';
import txRoute from '../api/transactions.js';
import { formatMongoError, isMongoConfigured } from '../lib/mongo.js';
import {
  authorizeRequest,
  extractVaultId,
  sanitizeTransaction,
  sanitizeVaultId,
  sanitizeWorkspaceSettings
} from '../lib/sync-service.js';
import { createAppServer } from '../scripts/local-server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

test('sanitizeVaultId normalizes unsafe characters and defaults safely', () => {
  assert.equal(sanitizeVaultId(''), 'default');
  assert.equal(sanitizeVaultId('  Barakkath Main/2026! '), 'barakkath-main-2026-');
  assert.equal(sanitizeVaultId('periyakulam_vault-1'), 'periyakulam_vault-1');
});

test('sanitizeTransaction validates required fields and normalizes numbers', () => {
  const valid = sanitizeTransaction(
    {
      id: 'tx_100',
      business: 'BM Super Mart',
      type: 'income',
      category: 'Retail Counter Sales',
      amount: '12500.456',
      gst: '5',
      mode: 'Cash',
      date: '2026-12-13',
      note: '  Counter close  '
    },
    'my-vault'
  );
  assert.equal(valid.id, 'tx_100');
  assert.equal(valid.vaultId, 'my-vault');
  assert.equal(valid.amount, 12500.46);
  assert.equal(valid.gst, 5);
  assert.equal(valid.note, 'Counter close');

  assert.equal(sanitizeTransaction({ id: 'bad1', amount: -50, date: '2026-12-13' }), null);
  assert.equal(sanitizeTransaction({ id: 'bad2', amount: 100, date: 'invalid-date' }), null);
});

test('sanitizeWorkspaceSettings upgrades legacy string businesses and preserves defaults', () => {
  const settings = sanitizeWorkspaceSettings({
    businesses: ['Alpha Store', 'Beta Oils'],
    monthlyBudgetCap: 900000
  });
  assert.equal(settings.businesses.length, 2);
  assert.equal(settings.businesses[0].name, 'Alpha Store');
  assert.equal(settings.monthlyBudgetCap, 900000);
  assert.ok(settings.incomeCategories.length >= 4);
  assert.ok(settings.expenseCategories.length >= 4);
});

test('authorizeRequest enforces FINLEDGER_SYNC_KEY when configured', () => {
  const prev = process.env.FINLEDGER_SYNC_KEY;
  try {
    delete process.env.FINLEDGER_SYNC_KEY;
    assert.equal(authorizeRequest(new Request('http://localhost/api/health')), true);

    process.env.FINLEDGER_SYNC_KEY = 'secret-123';
    assert.equal(authorizeRequest(new Request('http://localhost/api/health')), false);
    assert.equal(
      authorizeRequest(
        new Request('http://localhost/api/health', {
          headers: { 'x-finledger-key': 'secret-123' }
        })
      ),
      true
    );
    assert.equal(
      authorizeRequest(
        new Request('http://localhost/api/health', {
          headers: { authorization: 'Bearer secret-123' }
        })
      ),
      true
    );
  } finally {
    if (prev === undefined) delete process.env.FINLEDGER_SYNC_KEY;
    else process.env.FINLEDGER_SYNC_KEY = prev;
  }
});

test('extractVaultId resolves query, header, and body precedence', () => {
  const req1 = new Request('http://localhost/api/sync?vaultId=Store-A', {
    headers: { 'x-finledger-vault': 'Store-B' }
  });
  assert.equal(extractVaultId(req1), 'store-a');
  assert.equal(extractVaultId(req1, { vaultId: 'Store_C' }), 'store_c');
});

test('API routes use Vercel fetch export, reject unsupported methods, and report unconfigured MongoDB', async () => {
  const prevUri = process.env.MONGODB_URI;
  const prevKey = process.env.FINLEDGER_SYNC_KEY;
  try {
    delete process.env.MONGODB_URI;
    delete process.env.FINLEDGER_SYNC_KEY;

    const healthRes = await healthRoute.fetch(new Request('http://localhost/api/health'));
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.configured, false);
    assert.equal(healthJson.connected, false);

    const methodRes = await syncRoute.fetch(new Request('http://localhost/api/sync', { method: 'GET' }));
    assert.equal(methodRes.status, 405);

    for (const call of [
      stateRoute.fetch(new Request('http://localhost/api/state')),
      stateRoute.fetch(new Request('http://localhost/api/state', { method: 'PUT', body: '{}' })),
      syncRoute.fetch(new Request('http://localhost/api/sync', { method: 'POST', body: '{}' })),
      txRoute.fetch(new Request('http://localhost/api/transactions')),
      txRoute.fetch(new Request('http://localhost/api/transactions', { method: 'POST', body: '{}' })),
      txRoute.fetch(new Request('http://localhost/api/transactions?id=t1', { method: 'DELETE' }))
    ]) {
      const res = await call;
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.configured, false);
    }
  } finally {
    if (prevUri !== undefined) process.env.MONGODB_URI = prevUri;
    if (prevKey !== undefined) process.env.FINLEDGER_SYNC_KEY = prevKey;
  }
});

test('Local HTTP server serves static PWA assets from public/ and API routes cleanly', async () => {
  const prevUri = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;

  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('FinLedger'));
    assert.ok(htmlText.includes('id="refreshBtn"'));

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    const swText = await swRes.text();
    assert.ok(swText.includes("url.pathname.startsWith('/api/')"));

    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);

    const apiHealthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(apiHealthRes.status, 200);
    const apiHealthJson = await apiHealthRes.json();
    assert.equal(apiHealthJson.ok, true);

    const notAllowedRes = await fetch(`${baseUrl}/api/sync`, { method: 'GET' });
    assert.equal(notAllowedRes.status, 405);

    const missingRes = await fetch(`${baseUrl}/unknown-route`);
    assert.equal(missingRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevUri !== undefined) process.env.MONGODB_URI = prevUri;
  }
});

test('public/index.html inline script parses cleanly and preserves all original features, data, and theme', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

  for (const token of [
    '--bg: #09090b',
    '--surface: #111114',
    '--gold: #eab308',
    '--emerald: #10b981',
    '--rose: #f43f5e',
    'body.light'
  ]) {
    assert.ok(html.includes(token), `Missing theme token: ${token}`);
  }

  for (const marker of [
    'Barakkath Agencies',
    'BM Super Mart',
    'The Malabar Oils',
    'B-Core Organics',
    'id="businessFilter"',
    'id="monthFilter"',
    'id="refreshBtn"',
    'id="themeToggleBtn"',
    'id="topNewBtn"',
    'id="kpiGrid"',
    'id="trendChart"',
    'id="recurringOverviewList"',
    'id="businessMatrix"',
    'id="netLineChart"',
    'id="expenseDonutChart"',
    'id="entityHorizontalChart"',
    'id="pnlStatementBody"',
    'id="ledgerBody"',
    'id="settingsMongoPanel"'
  ]) {
    assert.ok(html.includes(marker), `Missing required marker: ${marker}`);
  }

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch && scriptMatch[1], 'Inline <script> not found in public/index.html');
  assert.doesNotThrow(() => {
    new vm.Script(scriptMatch[1], { filename: 'public/index.html' });
  });
});

function createInMemoryMongoClient() {
  const stores = new Map();

  function getStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  }

  function matchesFilter(doc, filter = {}) {
    return Object.entries(filter).every(([k, cond]) => {
      const val = doc[k];
      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        if ('$ne' in cond) return val !== cond.$ne;
        if ('$in' in cond) return cond.$in.includes(val);
        if ('$regex' in cond) return new RegExp(cond.$regex).test(String(val || ''));
      }
      return val === cond;
    });
  }

  function projectDoc(doc, projection) {
    if (!projection) return { ...doc };
    const out = {};
    for (const key of Object.keys(projection)) {
      if (projection[key]) out[key] = doc[key];
    }
    return out;
  }

  function createCollection(name) {
    const store = getStore(name);
    return {
      async createIndex() {},
      async countDocuments(filter) {
        let count = 0;
        for (const doc of store.values()) {
          if (matchesFilter(doc, filter)) count++;
        }
        return count;
      },
      async findOne(filter, options = {}) {
        for (const doc of store.values()) {
          if (matchesFilter(doc, filter)) return projectDoc(doc, options.projection);
        }
        return null;
      },
      find(filter, options = {}) {
        let items = [];
        for (const doc of store.values()) {
          if (matchesFilter(doc, filter)) items.push(projectDoc(doc, options.projection));
        }
        return {
          sort(sortSpec) {
            const entries = Object.entries(sortSpec || {});
            items.sort((a, b) => {
              for (const [k, dir] of entries) {
                const av = String(a[k] || '');
                const bv = String(b[k] || '');
                if (av !== bv) return dir < 0 ? bv.localeCompare(av) : av.localeCompare(bv);
              }
              return 0;
            });
            return this;
          },
          async toArray() {
            return items;
          }
        };
      },
      async updateOne(filter, update, options = {}) {
        let existingKey = null;
        let existingDoc = null;
        for (const [key, doc] of store.entries()) {
          if (matchesFilter(doc, filter)) {
            existingKey = key;
            existingDoc = doc;
            break;
          }
        }
        if (!existingDoc && !options.upsert) return { matchedCount: 0, modifiedCount: 0 };
        const base = existingDoc ? { ...existingDoc } : { ...filter };
        if (update.$setOnInsert && !existingDoc) Object.assign(base, update.$setOnInsert);
        if (update.$set) Object.assign(base, update.$set);
        const key = existingKey || base._id || `${base.vaultId || ''}:${base.id || store.size + 1}`;
        store.set(key, base);
        return { matchedCount: existingDoc ? 1 : 0, upsertedCount: existingDoc ? 0 : 1 };
      },
      async deleteMany(filter) {
        for (const [key, doc] of store.entries()) {
          if (matchesFilter(doc, filter)) store.delete(key);
        }
      },
      async bulkWrite(ops) {
        for (const op of ops) {
          if (op.updateOne) {
            await this.updateOne(op.updateOne.filter, op.updateOne.update, {
              upsert: op.updateOne.upsert
            });
          }
        }
      }
    };
  }

  return {
    db(dbName = 'finledger_pro') {
      return {
        databaseName: dbName,
        async command() {
          return { ok: 1 };
        },
        collection(name) {
          return createCollection(name);
        }
      };
    },
    async close() {}
  };
}

test('formatMongoError translates Atlas SSL alert 80 and isMongoConfigured strips quotes', () => {
  const friendly = formatMongoError(
    new Error('80AEB4C6347F0000:error:0A000438:SSL routines:ssl3_read_bytes:tlsv1 alert internal error:ssl/record/rec_layer_s3.c:918:SSL alert number 80')
  );
  assert.ok(friendly.includes('0.0.0.0/0'));
  assert.ok(friendly.includes('Network Access'));

  const prev = process.env.MONGODB_URI;
  try {
    process.env.MONGODB_URI = '""';
    assert.equal(isMongoConfigured(), false);
    process.env.MONGODB_URI = '"mongodb+srv://u:p@example.mongodb.net"';
    assert.equal(isMongoConfigured(), true);
  } finally {
    if (prev === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prev;
  }
});

test('Full MongoDB API sync, CRUD, tombstones, and state lifecycle', async () => {
  const prevUri = process.env.MONGODB_URI;
  const prevCache = globalThis.__finledgerMongoState;
  const mockUri = 'mongodb://mock-host:27017/finledger_pro';

  try {
    process.env.MONGODB_URI = mockUri;
    delete process.env.FINLEDGER_SYNC_KEY;
    globalThis.__finledgerMongoState = {
      client: createInMemoryMongoClient(),
      connectPromise: null,
      uri: mockUri,
      indexesReady: true
    };

    const hRes = await healthRoute.fetch(new Request('http://localhost/api/health?vaultId=biz-group'));
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.connected, true);
    assert.equal(hJson.hasRemoteVault, false);

    const seedState = {
      businesses: [{ id: 'b1', name: 'Barakkath Agencies', type: 'Wholesale Distribution', location: 'Periyakulam', gstin: '' }],
      monthlyBudgetCap: 1500000,
      transactions: [
        { id: 't1', business: 'Barakkath Agencies', type: 'income', category: 'Wholesale Sales', amount: 100000, gst: 5, mode: 'UPI / Bank', date: '2026-12-04', note: 'Seed' }
      ]
    };
    const sync1 = await syncRoute.fetch(
      new Request('http://localhost/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vaultId: 'biz-group', initialState: seedState })
      })
    );
    assert.equal(sync1.status, 200);
    const sync1Json = await sync1.json();
    assert.equal(sync1Json.exists, true);
    assert.equal(sync1Json.state.transactions.length, 1);

    const createRes = await txRoute.fetch(
      new Request('http://localhost/api/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vaultId: 'biz-group',
          transaction: {
            id: 't2',
            business: 'Barakkath Agencies',
            type: 'expense',
            category: 'Transport & Freight',
            amount: 4500,
            gst: 5,
            mode: 'Cash',
            date: '2026-12-13',
            note: 'Tempo freight'
          }
        })
      })
    );
    assert.equal(createRes.status, 200);

    const listRes = await txRoute.fetch(new Request('http://localhost/api/transactions?vaultId=biz-group&mode=Cash'));
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.count, 1);
    assert.equal(listJson.transactions[0].id, 't2');

    const sync2 = await syncRoute.fetch(
      new Request('http://localhost/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vaultId: 'biz-group',
          upserts: [
            {
              id: 't2',
              business: 'Barakkath Agencies',
              type: 'expense',
              category: 'Transport & Freight',
              amount: 5200,
              gst: 5,
              mode: 'Cash',
              date: '2026-12-13',
              note: 'Updated Tempo freight',
              updatedAt: '2099-01-01T00:00:00.000Z'
            }
          ],
          deletes: [{ id: 't1', deletedAt: '2099-01-01T00:00:00.000Z' }]
        })
      })
    );
    assert.equal(sync2.status, 200);
    const sync2Json = await sync2.json();
    assert.equal(sync2Json.state.transactions.length, 1);
    assert.equal(sync2Json.state.transactions[0].id, 't2');
    assert.equal(sync2Json.state.transactions[0].amount, 5200);

    const stateRes = await stateRoute.fetch(new Request('http://localhost/api/state?vaultId=biz-group'));
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.state.transactions.length, 1);
    assert.equal(stateJson.state.transactions[0].note, 'Updated Tempo freight');
  } finally {
    if (prevUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevUri;
    globalThis.__finledgerMongoState = prevCache;
  }
});
