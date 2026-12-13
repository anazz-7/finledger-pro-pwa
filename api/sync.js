import { metric } from '@vercel/functions';
import { formatMongoError, isMongoConfigured, syncVault } from '../lib/mongo.js';
import {
  authorizeRequest,
  extractVaultId,
  handleOptions,
  jsonResponse
} from '../lib/sync-service.js';

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return handleOptions();
    if (request.method !== 'POST') {
      return jsonResponse({ ok: false, error: `Method ${request.method} not allowed` }, 405);
    }

    const startedAt = performance.now();
    let outcome = 'success';
    let mode = 'merge';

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

      const body = await request.json().catch(() => ({}));
      if (body?.replaceAll) mode = 'replace';
      else if (body?.initialState && !body?.upserts?.length && !body?.deletes?.length) mode = 'bootstrap';

      const vaultId = extractVaultId(request, body);
      const snapshot = await syncVault(vaultId, body);
      return jsonResponse({ ok: true, ...snapshot }, 200);
    } catch (error) {
      outcome = 'error';
      console.error('POST /api/sync failed:', error);
      return jsonResponse(
        { ok: false, configured: isMongoConfigured(), error: formatMongoError(error) },
        500
      );
    } finally {
      metric('finledger.sync.requests', 1, { outcome, mode });
      metric('finledger.sync.duration_ms', performance.now() - startedAt, { outcome });
    }
  }
};
