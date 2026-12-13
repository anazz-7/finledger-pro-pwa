import { metric } from '@vercel/functions';
import { getVaultSnapshot, isMongoConfigured, replaceVaultSnapshot } from '../lib/mongo.js';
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
      return jsonResponse(
        { ok: false, configured: false, error: 'MONGODB_URI is not configured on the server.' },
        503
      );
    }

    const vaultId = extractVaultId(request);
    const snapshot = await getVaultSnapshot(vaultId);
    return jsonResponse({ ok: true, ...snapshot }, 200);
  } catch (error) {
    outcome = 'error';
    console.error('GET /api/state failed:', error);
    return jsonResponse(
      { ok: false, configured: isMongoConfigured(), error: error?.message || 'Failed to read state' },
      500
    );
  } finally {
    metric('finledger.state.requests', 1, { outcome, method: 'GET' });
    metric('finledger.state.duration_ms', performance.now() - startedAt, { outcome, method: 'GET' });
  }
}

async function handlePut(request) {
  const startedAt = performance.now();
  let outcome = 'success';

  try {
    if (!authorizeRequest(request)) {
      outcome = 'unauthorized';
      return jsonResponse({ ok: false, error: 'Unauthorized sync key' }, 401);
    }

    if (!isMongoConfigured()) {
      outcome = 'unconfigured';
      return jsonResponse(
        { ok: false, configured: false, error: 'MONGODB_URI is not configured on the server.' },
        503
      );
    }

    const body = await request.json().catch(() => null);
    const vaultId = extractVaultId(request, body);
    const payloadState = body?.state || body;
    if (!payloadState || typeof payloadState !== 'object') {
      outcome = 'invalid';
      return jsonResponse({ ok: false, error: 'Invalid state payload' }, 400);
    }

    const snapshot = await replaceVaultSnapshot(vaultId, payloadState);
    return jsonResponse({ ok: true, ...snapshot }, 200);
  } catch (error) {
    outcome = 'error';
    console.error('PUT /api/state failed:', error);
    return jsonResponse(
      { ok: false, configured: isMongoConfigured(), error: error?.message || 'Failed to save state' },
      500
    );
  } finally {
    metric('finledger.state.requests', 1, { outcome, method: 'PUT' });
    metric('finledger.state.duration_ms', performance.now() - startedAt, { outcome, method: 'PUT' });
  }
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return handleOptions();
    if (request.method === 'GET') return handleGet(request);
    if (request.method === 'PUT') return handlePut(request);
    return jsonResponse({ ok: false, error: `Method ${request.method} not allowed` }, 405);
  }
};
