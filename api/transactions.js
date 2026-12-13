import { metric } from '@vercel/functions';
import {
  isMongoConfigured,
  listTransactions,
  removeSingleTransaction,
  upsertSingleTransaction
} from '../lib/mongo.js';
import {
  authorizeRequest,
  extractVaultId,
  handleOptions,
  jsonResponse
} from '../lib/sync-service.js';

async function handleGet(request) {
  const startedAt = performance.now();
  let outcome = 'success';

  try {
    if (!authorizeRequest(request)) {
      outcome = 'unauthorized';
      return jsonResponse({ ok: false, error: 'Unauthorized sync key' }, 401);
    }
    if (!isMongoConfigured()) {
      outcome = 'unconfigured';
      return jsonResponse({ ok: false, configured: false, error: 'MONGODB_URI is not configured.' }, 503);
    }

    const url = new URL(request.url, 'http://localhost');
    const vaultId = extractVaultId(request);
    const transactions = await listTransactions(vaultId, {
      business: url.searchParams.get('business') || 'ALL',
      month: url.searchParams.get('month') || 'ALL',
      type: url.searchParams.get('type') || 'all',
      mode: url.searchParams.get('mode') || 'all'
    });
    return jsonResponse({ ok: true, vaultId, count: transactions.length, transactions }, 200);
  } catch (error) {
    outcome = 'error';
    console.error('GET /api/transactions failed:', error);
    return jsonResponse({ ok: false, error: error?.message || 'Failed to fetch transactions' }, 500);
  } finally {
    metric('finledger.transactions.requests', 1, { outcome, method: 'GET' });
    metric('finledger.transactions.duration_ms', performance.now() - startedAt, { outcome, method: 'GET' });
  }
}

async function handleUpsert(request, method) {
  const startedAt = performance.now();
  let outcome = 'success';

  try {
    if (!authorizeRequest(request)) {
      outcome = 'unauthorized';
      return jsonResponse({ ok: false, error: 'Unauthorized sync key' }, 401);
    }
    if (!isMongoConfigured()) {
      outcome = 'unconfigured';
      return jsonResponse({ ok: false, configured: false, error: 'MONGODB_URI is not configured.' }, 503);
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      outcome = 'invalid';
      return jsonResponse({ ok: false, error: 'Invalid transaction JSON body' }, 400);
    }
    const vaultId = extractVaultId(request, body);
    const saved = await upsertSingleTransaction(vaultId, body?.transaction || body);
    return jsonResponse({ ok: true, vaultId, transaction: saved }, 200);
  } catch (error) {
    outcome = error?.code === 'INVALID_PAYLOAD' ? 'invalid' : 'error';
    console.error(`${method} /api/transactions failed:`, error);
    return jsonResponse(
      { ok: false, error: error?.message || 'Failed to save transaction' },
      error?.code === 'INVALID_PAYLOAD' ? 400 : 500
    );
  } finally {
    metric('finledger.transactions.requests', 1, { outcome, method });
    metric('finledger.transactions.duration_ms', performance.now() - startedAt, { outcome, method });
  }
}

async function handleDelete(request) {
  const startedAt = performance.now();
  let outcome = 'success';

  try {
    if (!authorizeRequest(request)) {
      outcome = 'unauthorized';
      return jsonResponse({ ok: false, error: 'Unauthorized sync key' }, 401);
    }
    if (!isMongoConfigured()) {
      outcome = 'unconfigured';
      return jsonResponse({ ok: false, configured: false, error: 'MONGODB_URI is not configured.' }, 503);
    }

    const url = new URL(request.url, 'http://localhost');
    const body = await request.json().catch(() => ({}));
    const vaultId = extractVaultId(request, body);
    const id = url.searchParams.get('id') || body?.id;
    const result = await removeSingleTransaction(vaultId, id);
    return jsonResponse({ ok: true, vaultId, ...result }, 200);
  } catch (error) {
    outcome = error?.code === 'INVALID_PAYLOAD' ? 'invalid' : 'error';
    console.error('DELETE /api/transactions failed:', error);
    return jsonResponse(
      { ok: false, error: error?.message || 'Failed to delete transaction' },
      error?.code === 'INVALID_PAYLOAD' ? 400 : 500
    );
  } finally {
    metric('finledger.transactions.requests', 1, { outcome, method: 'DELETE' });
    metric('finledger.transactions.duration_ms', performance.now() - startedAt, { outcome, method: 'DELETE' });
  }
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return handleOptions();
    if (request.method === 'GET') return handleGet(request);
    if (request.method === 'POST') return handleUpsert(request, 'POST');
    if (request.method === 'PUT') return handleUpsert(request, 'PUT');
    if (request.method === 'DELETE') return handleDelete(request);
    return jsonResponse({ ok: false, error: `Method ${request.method} not allowed` }, 405);
  }
};
