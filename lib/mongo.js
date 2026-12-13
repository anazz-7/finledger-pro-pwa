import { MongoClient } from 'mongodb';
import { attachDatabasePool } from '@vercel/functions';
import {
  DEFAULT_VAULT_ID,
  sanitizeTransaction,
  sanitizeVaultId,
  sanitizeWorkspaceSettings
} from './sync-service.js';

const globalKey = '__finledgerMongoState';
if (!globalThis[globalKey]) {
  globalThis[globalKey] = {
    client: null,
    connectPromise: null,
    uri: null,
    indexesReady: false
  };
}

function getMongoUri() {
  let uri = (process.env.MONGODB_URI || '').trim();
  if ((uri.startsWith('"') && uri.endsWith('"')) || (uri.startsWith("'") && uri.endsWith("'"))) {
    uri = uri.slice(1, -1).trim();
  }
  return uri;
}

export function formatMongoError(error) {
  const msg = String(error?.message || 'Unable to connect to MongoDB');
  if (msg.includes('SSL alert number 80') || msg.includes('tlsv1 alert internal error')) {
    return 'MongoDB Atlas rejected TLS handshake (SSL alert 80). In MongoDB Atlas → Security → Network Access, add 0.0.0.0/0 (Allow Access from Anywhere) so Vercel can connect.';
  }
  if (msg.includes('bad auth') || msg.includes('Authentication failed')) {
    return 'MongoDB authentication failed. Verify username/password in MONGODB_URI.';
  }
  return msg;
}

function getDbName() {
  return (process.env.MONGODB_DB || 'finledger_pro').trim() || 'finledger_pro';
}

export function isMongoConfigured() {
  return Boolean(getMongoUri());
}

export async function getMongoDb() {
  const uri = getMongoUri();
  if (!uri) {
    const err = new Error('MONGODB_URI environment variable is not configured.');
    err.code = 'MONGO_NOT_CONFIGURED';
    throw err;
  }

  const cache = globalThis[globalKey];
  if (cache.client && cache.uri === uri) {
    return cache.client.db(getDbName());
  }

  if (cache.connectPromise && cache.uri === uri) {
    await cache.connectPromise;
    return cache.client.db(getDbName());
  }

  if (cache.client && cache.uri !== uri) {
    try {
      await cache.client.close();
    } catch (_) {}
    cache.client = null;
    cache.indexesReady = false;
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 10,
    minPoolSize: 0,
    maxIdleTimeMS: 10000,
    serverSelectionTimeoutMS: 6000,
    connectTimeoutMS: 6000,
    autoSelectFamily: false
  });
  attachDatabasePool(client);

  cache.uri = uri;
  cache.connectPromise = client
    .connect()
    .then(async (connectedClient) => {
      cache.client = connectedClient;
      if (!cache.indexesReady) {
        const db = connectedClient.db(getDbName());
        const txCol = db.collection('transactions');
        await Promise.all([
          txCol.createIndex({ vaultId: 1, id: 1 }, { unique: true }),
          txCol.createIndex({ vaultId: 1, date: -1 }),
          txCol.createIndex({ vaultId: 1, updatedAt: -1 })
        ]);
        cache.indexesReady = true;
      }
      return connectedClient;
    })
    .catch((err) => {
      cache.client = null;
      cache.connectPromise = null;
      throw err;
    });

  await cache.connectPromise;
  return cache.client.db(getDbName());
}

export async function closeMongo() {
  const cache = globalThis[globalKey];
  if (cache.client) {
    await cache.client.close();
    cache.client = null;
    cache.connectPromise = null;
    cache.indexesReady = false;
  }
}

export async function pingMongo(vaultId = DEFAULT_VAULT_ID) {
  if (!isMongoConfigured()) {
    return {
      ok: true,
      configured: false,
      connected: false,
      dbName: getDbName(),
      message: 'Set MONGODB_URI in .env.local or Vercel Environment Variables to enable MongoDB Cloud Sync.'
    };
  }

  const startedAt = Date.now();
  const db = await getMongoDb();
  await db.command({ ping: 1 });
  const latencyMs = Date.now() - startedAt;

  const vId = sanitizeVaultId(vaultId);
  const [txCount, deletedCount, workspaceDoc] = await Promise.all([
    db.collection('transactions').countDocuments({ vaultId: vId, deletedAt: null }),
    db.collection('transactions').countDocuments({ vaultId: vId, deletedAt: { $ne: null } }),
    db.collection('workspaces').findOne({ _id: vId }, { projection: { updatedAt: 1, businesses: 1 } })
  ]);

  return {
    ok: true,
    configured: true,
    connected: true,
    dbName: db.databaseName,
    vaultId: vId,
    latencyMs,
    hasRemoteVault: Boolean(workspaceDoc),
    counts: {
      transactions: txCount,
      tombstones: deletedCount,
      businesses: Array.isArray(workspaceDoc?.businesses) ? workspaceDoc.businesses.length : 0
    },
    lastUpdatedAt: workspaceDoc?.updatedAt || null
  };
}

function stripMongoTransaction(doc) {
  const { _id, vaultId, ...rest } = doc;
  return rest;
}

export async function getVaultSnapshot(vaultId = DEFAULT_VAULT_ID) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);

  const [workspaceDoc, txDocs, deletedDocs] = await Promise.all([
    db.collection('workspaces').findOne({ _id: vId }),
    db
      .collection('transactions')
      .find({ vaultId: vId, deletedAt: null })
      .sort({ date: -1, updatedAt: -1 })
      .toArray(),
    db
      .collection('transactions')
      .find({ vaultId: vId, deletedAt: { $ne: null } }, { projection: { id: 1, deletedAt: 1 } })
      .toArray()
  ]);

  const exists = Boolean(workspaceDoc) || txDocs.length > 0;
  const settings = workspaceDoc ? sanitizeWorkspaceSettings(workspaceDoc) : null;

  return {
    exists,
    vaultId: vId,
    syncedAt: new Date().toISOString(),
    state: exists
      ? {
          ...(settings || sanitizeWorkspaceSettings({})),
          transactions: txDocs.map(stripMongoTransaction)
        }
      : null,
    tombstones: deletedDocs.map((d) => ({ id: d.id, deletedAt: d.deletedAt }))
  };
}

export async function replaceVaultSnapshot(vaultId = DEFAULT_VAULT_ID, rawState) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);
  const now = new Date().toISOString();

  const settings = sanitizeWorkspaceSettings({
    ...rawState,
    settingsUpdatedAt: rawState?.settingsUpdatedAt || now
  });

  await db.collection('workspaces').updateOne(
    { _id: vId },
    {
      $set: {
        ...settings,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );

  const txCol = db.collection('transactions');
  await txCol.deleteMany({ vaultId: vId });

  const cleanTxs = (Array.isArray(rawState?.transactions) ? rawState.transactions : [])
    .map((tx) => sanitizeTransaction(tx, vId, now))
    .filter(Boolean);

  if (cleanTxs.length) {
    await txCol.bulkWrite(
      cleanTxs.map((tx) => ({
        updateOne: {
          filter: { vaultId: vId, id: tx.id },
          update: {
            $set: {
              ...tx,
              _id: `${vId}:${tx.id}`,
              deletedAt: null
            }
          },
          upsert: true
        }
      })),
      { ordered: false }
    );
  }

  return getVaultSnapshot(vId);
}

/**
 * Bidirectional offline-first sync:
 * - If remote vault doesn't exist yet and client sends `initialState`, seeds MongoDB cleanly.
 * - Applies client `upserts` (only if newer than remote or missing), `deletes` (tombstone),
 *   and `settings` updates (only if `settingsUpdatedAt` >= remote).
 * - Returns the canonical merged vault snapshot.
 */
export async function syncVault(vaultId = DEFAULT_VAULT_ID, payload = {}) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);
  const now = new Date().toISOString();

  if (payload.replaceAll && payload.state) {
    return replaceVaultSnapshot(vId, payload.state);
  }

  const workspacesCol = db.collection('workspaces');
  const txCol = db.collection('transactions');
  const existingWorkspace = await workspacesCol.findOne({ _id: vId });

  // Bootstrap empty remote vault from local PWA data on first connect
  if (!existingWorkspace && payload.initialState) {
    return replaceVaultSnapshot(vId, payload.initialState);
  }

  // Merge workspace settings using last-write-wins timestamp
  if (payload.settings && typeof payload.settings === 'object') {
    const incomingSettings = sanitizeWorkspaceSettings(payload.settings);
    const incomingTs = Date.parse(incomingSettings.settingsUpdatedAt || '') || Date.now();
    const remoteTs = Date.parse(existingWorkspace?.settingsUpdatedAt || existingWorkspace?.updatedAt || '') || 0;

    if (!existingWorkspace || incomingTs >= remoteTs) {
      await workspacesCol.updateOne(
        { _id: vId },
        {
          $set: {
            ...incomingSettings,
            updatedAt: now
          },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );
    }
  }

  // Apply transaction upserts & deletes idempotently
  const upserts = Array.isArray(payload.upserts) ? payload.upserts : [];
  const deletes = Array.isArray(payload.deletes) ? payload.deletes : [];

  const affectedIds = [
    ...upserts.map((t) => String(t?.id || '').trim()).filter(Boolean),
    ...deletes.map((d) => String(typeof d === 'string' ? d : d?.id || '').trim()).filter(Boolean)
  ];

  const existingDocs = affectedIds.length
    ? await txCol.find({ vaultId: vId, id: { $in: affectedIds } }).toArray()
    : [];
  const existingMap = new Map(existingDocs.map((doc) => [doc.id, doc]));

  const bulkOps = [];

  for (const rawTx of upserts) {
    const clean = sanitizeTransaction(rawTx, vId, now);
    if (!clean) continue;
    const existing = existingMap.get(clean.id);
    const incomingTs = Date.parse(clean.updatedAt) || Date.now();
    const existingTs = Math.max(
      Date.parse(existing?.updatedAt || '') || 0,
      Date.parse(existing?.deletedAt || '') || 0
    );
    if (!existing || incomingTs >= existingTs) {
      bulkOps.push({
        updateOne: {
          filter: { vaultId: vId, id: clean.id },
          update: {
            $set: {
              ...clean,
              _id: `${vId}:${clean.id}`,
              deletedAt: null
            }
          },
          upsert: true
        }
      });
    }
  }

  for (const rawDel of deletes) {
    const delId = String(typeof rawDel === 'string' ? rawDel : rawDel?.id || '').trim();
    if (!delId) continue;
    const delAt =
      typeof rawDel === 'object' && rawDel?.deletedAt ? String(rawDel.deletedAt) : now;
    const existing = existingMap.get(delId);
    const delTs = Date.parse(delAt) || Date.now();
    const existingTs = Date.parse(existing?.updatedAt || '') || 0;

    if (!existing || delTs >= existingTs) {
      bulkOps.push({
        updateOne: {
          filter: { vaultId: vId, id: delId },
          update: {
            $set: {
              id: delId,
              vaultId: vId,
              deletedAt: delAt,
              updatedAt: delAt
            },
            $setOnInsert: {
              _id: `${vId}:${delId}`,
              createdAt: delAt
            }
          },
          upsert: true
        }
      });
    }
  }

  if (bulkOps.length) {
    await txCol.bulkWrite(bulkOps, { ordered: false });
  }

  return getVaultSnapshot(vId);
}

export async function listTransactions(vaultId = DEFAULT_VAULT_ID, filters = {}) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);
  const query = { vaultId: vId, deletedAt: null };
  if (filters.business && filters.business !== 'ALL') query.business = filters.business;
  if (filters.type && filters.type !== 'all') query.type = filters.type;
  if (filters.mode && filters.mode !== 'all') query.mode = filters.mode;
  if (filters.month && filters.month !== 'ALL') {
    query.date = { $regex: `^${String(filters.month).replace(/[^0-9-]/g, '')}` };
  }

  const docs = await db
    .collection('transactions')
    .find(query)
    .sort({ date: -1, updatedAt: -1 })
    .toArray();
  return docs.map(stripMongoTransaction);
}

export async function upsertSingleTransaction(vaultId = DEFAULT_VAULT_ID, rawTx) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);
  const now = new Date().toISOString();
  const clean = sanitizeTransaction(rawTx, vId, now);
  if (!clean) {
    const err = new Error('Invalid transaction payload: id, valid date (YYYY-MM-DD), and positive amount are required.');
    err.code = 'INVALID_PAYLOAD';
    throw err;
  }

  await db.collection('transactions').updateOne(
    { vaultId: vId, id: clean.id },
    {
      $set: {
        ...clean,
        _id: `${vId}:${clean.id}`,
        deletedAt: null,
        updatedAt: now
      }
    },
    { upsert: true }
  );

  return clean;
}

export async function removeSingleTransaction(vaultId = DEFAULT_VAULT_ID, id) {
  const db = await getMongoDb();
  const vId = sanitizeVaultId(vaultId);
  const txId = String(id || '').trim();
  if (!txId) {
    const err = new Error('Transaction id is required.');
    err.code = 'INVALID_PAYLOAD';
    throw err;
  }
  const now = new Date().toISOString();
  await db.collection('transactions').updateOne(
    { vaultId: vId, id: txId },
    {
      $set: {
        id: txId,
        vaultId: vId,
        deletedAt: now,
        updatedAt: now
      },
      $setOnInsert: {
        _id: `${vId}:${txId}`,
        createdAt: now
      }
    },
    { upsert: true }
  );
  return { deleted: true, id: txId, deletedAt: now };
}
