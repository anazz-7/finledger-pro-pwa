/**
 * Shared normalization, validation, and sync helpers for FinLedger Pro.
 * Pure functions so they work identically in serverless handlers, Node server, and unit tests.
 */

export const DEFAULT_VAULT_ID = 'default';

export function sanitizeVaultId(raw) {
  const cleaned = String(raw || DEFAULT_VAULT_ID)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .slice(0, 64);
  return cleaned || DEFAULT_VAULT_ID;
}

export function getDefaultWorkspaceSeed() {
  return {
    lightMode: false,
    businesses: [
      { id: 'b1', name: 'Barakkath Agencies', type: 'Wholesale Distribution', location: 'Periyakulam', gstin: '' },
      { id: 'b2', name: 'BM Super Mart', type: 'Retail Supermarket', location: 'Vadagarai Periyakulam', gstin: '' },
      { id: 'b3', name: 'The Malabar Oils', type: 'Private Label Brand', location: 'Periyakulam', gstin: '' },
      { id: 'b4', name: 'B-Core Organics', type: 'Private Label Brand', location: 'Periyakulam', gstin: '' }
    ],
    incomeCategories: ['Wholesale Sales', 'Retail Counter Sales', 'Distributor Supply', 'Other Income'],
    expenseCategories: [
      'Stock Purchase (COGS)',
      'Packaging & Raw Material',
      'Staff Salaries',
      'Shop & Godown Rent',
      'Transport & Freight',
      'Electricity & Utilities',
      'Marketing & Ads',
      'Other OpEx'
    ],
    quickPresets: [
      { label: '+ Counter Sales', type: 'income', business: 'BM Super Mart', category: 'Retail Counter Sales', amount: 25000, note: 'Daily Counter Closing' },
      { label: '+ Wholesale Order', type: 'income', business: 'Barakkath Agencies', category: 'Wholesale Sales', amount: 100000, note: 'Wholesale Dispatch' },
      { label: '− Stock Purchase', type: 'expense', business: 'Barakkath Agencies', category: 'Stock Purchase (COGS)', amount: 75000, note: 'Inventory Purchase' },
      { label: '− Tempo Freight', type: 'expense', business: 'The Malabar Oils', category: 'Transport & Freight', amount: 4500, note: 'Delivery Tempo Freight' }
    ],
    monthlyBudgetCap: 1500000,
    recurringTemplates: [
      { id: 'r1', business: 'BM Super Mart', category: 'Shop & Godown Rent', amount: 35000, gst: 0, note: 'Monthly Supermarket Rent' },
      { id: 'r2', business: 'Barakkath Agencies', category: 'Staff Salaries', amount: 85000, gst: 0, note: 'Distribution & Billing Staff' },
      { id: 'r3', business: 'The Malabar Oils', category: 'Transport & Freight', amount: 24000, gst: 5, note: 'Regional Oil Delivery Tempo' },
      { id: 'r4', business: 'BM Super Mart', category: 'Electricity & Utilities', amount: 14500, gst: 0, note: 'EB & Freezer Power Bill' }
    ]
  };
}

export function sanitizeTransaction(raw, vaultId = DEFAULT_VAULT_ID, fallbackNow = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  const amount = Number(raw.amount);
  const type = raw.type === 'expense' ? 'expense' : 'income';
  const date = String(raw.date || '').slice(0, 10);
  if (!id || !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }

  return {
    id,
    vaultId: sanitizeVaultId(vaultId),
    business: String(raw.business || 'Barakkath Agencies').trim() || 'Barakkath Agencies',
    type,
    category: String(raw.category || (type === 'income' ? 'Other Income' : 'Other OpEx')).trim(),
    amount: Math.round(amount * 100) / 100,
    gst: Number.isFinite(Number(raw.gst)) ? Math.max(0, Math.min(100, Number(raw.gst))) : 0,
    mode: String(raw.mode || 'UPI / Bank').trim() || 'UPI / Bank',
    date,
    note: String(raw.note || '').trim().slice(0, 400),
    createdAt: raw.createdAt ? String(raw.createdAt) : fallbackNow,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : fallbackNow,
    deletedAt: raw.deletedAt ? String(raw.deletedAt) : null
  };
}

export function sanitizeWorkspaceSettings(raw) {
  const seed = getDefaultWorkspaceSeed();
  const src = raw && typeof raw === 'object' ? raw : {};

  let businesses = seed.businesses;
  if (Array.isArray(src.businesses) && src.businesses.length) {
    businesses = src.businesses
      .map((b, idx) => {
        if (typeof b === 'string') {
          return { id: `b_${idx}`, name: b.trim(), type: 'Business Unit', location: '', gstin: '' };
        }
        if (!b || !String(b.name || '').trim()) return null;
        return {
          id: String(b.id || `b_${idx}`),
          name: String(b.name).trim(),
          type: String(b.type || 'Other Business'),
          location: String(b.location || '').trim(),
          gstin: String(b.gstin || '').trim()
        };
      })
      .filter(Boolean);
    if (!businesses.length) businesses = seed.businesses;
  }

  const incomeCategories = Array.isArray(src.incomeCategories) && src.incomeCategories.length
    ? [...new Set(src.incomeCategories.map((c) => String(c).trim()).filter(Boolean))]
    : seed.incomeCategories;

  const expenseCategories = Array.isArray(src.expenseCategories) && src.expenseCategories.length
    ? [...new Set(src.expenseCategories.map((c) => String(c).trim()).filter(Boolean))]
    : seed.expenseCategories;

  const quickPresets = Array.isArray(src.quickPresets)
    ? src.quickPresets
        .filter((p) => p && String(p.label || '').trim() && Number(p.amount) > 0)
        .map((p) => ({
          label: String(p.label).trim(),
          type: p.type === 'expense' ? 'expense' : 'income',
          business: String(p.business || businesses[0].name),
          category: String(p.category || (p.type === 'expense' ? expenseCategories[0] : incomeCategories[0])),
          amount: Number(p.amount),
          note: String(p.note || '').trim()
        }))
    : seed.quickPresets;

  const recurringTemplates = Array.isArray(src.recurringTemplates)
    ? src.recurringTemplates
        .filter((r) => r && String(r.note || '').trim() && Number(r.amount) > 0)
        .map((r, idx) => ({
          id: String(r.id || `r_${idx}`),
          business: String(r.business || businesses[0].name),
          category: String(r.category || expenseCategories[0]),
          amount: Number(r.amount),
          gst: Number(r.gst) || 0,
          note: String(r.note).trim()
        }))
    : seed.recurringTemplates;

  const capNum = Number(src.monthlyBudgetCap);

  return {
    lightMode: Boolean(src.lightMode),
    businesses,
    incomeCategories,
    expenseCategories,
    quickPresets,
    monthlyBudgetCap: Number.isFinite(capNum) && capNum > 0 ? capNum : seed.monthlyBudgetCap,
    recurringTemplates,
    settingsUpdatedAt: src.settingsUpdatedAt ? String(src.settingsUpdatedAt) : new Date().toISOString()
  };
}

export function buildCorsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-finledger-vault, x-finledger-key, Authorization',
    'Cache-Control': 'no-store, max-age=0'
  };
}

export function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: buildCorsHeaders()
  });
}

export function handleOptions() {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders()
  });
}

export function authorizeRequest(request) {
  const requiredKey = process.env.FINLEDGER_SYNC_KEY?.trim();
  if (!requiredKey) return true;
  const headerKey = request.headers.get('x-finledger-key')?.trim();
  const auth = request.headers.get('authorization')?.trim();
  const bearerKey = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  return headerKey === requiredKey || bearerKey === requiredKey;
}

export function extractVaultId(request, body = null) {
  const url = new URL(request.url, 'http://localhost');
  const raw =
    body?.vaultId ||
    url.searchParams.get('vaultId') ||
    request.headers.get('x-finledger-vault') ||
    DEFAULT_VAULT_ID;
  return sanitizeVaultId(raw);
}
