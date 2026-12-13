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

export function OPTIONS() {
  return handleOptions();
}

export async function GET(request) {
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

    const body = await request.json();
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

export async function POST(request) {
  return handleUpsert(request, 'POST');
}

export async function PUT(request) {
  return handleUpsert(request, 'PUT');
}

export async function DELETE(request) {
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
