import { pingMongo } from '../lib/mongo.js';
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
  if (!authorizeRequest(request)) {
    return jsonResponse({ ok: false, error: 'Unauthorized sync key' }, 401);
  }

  const vaultId = extractVaultId(request);
  try {
    const status = await pingMongo(vaultId);
    return jsonResponse(status, 200);
  } catch (error) {
    console.error('MongoDB health check failed:', error);
    return jsonResponse(
      {
        ok: false,
        configured: true,
        connected: false,
        vaultId,
        error: error?.message || 'Unable to connect to MongoDB'
      },
      503
    );
  }
}
