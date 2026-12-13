import { currentTenantId, friendlyBackendError, session } from "./store.js?v=phantom-live-20261212-316";

const authHeaders = (json = false) => {
  const token = session.token();
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {}) };
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...authHeaders(Boolean(options.body)), ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(friendlyBackendError(response.status, payload?.error, {
      authMessage: "Sign in to load the authoritative accounting ledger.",
    })), { status: response.status });
  }
  return payload;
}

export function financeServerAvailable() {
  return Boolean(session.token());
}

export function financeTenantQuery() {
  return `tenant_id=${encodeURIComponent(currentTenantId())}`;
}

export async function loadFinanceLedger() {
  return api(`/api/finance/ledger?${financeTenantQuery()}`);
}

export async function createFinanceTransaction(transaction) {
  return api("/api/finance/transactions", {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), transaction }),
  });
}

export async function importFinanceLedger({ idempotencyKey, sourceName, transactions }) {
  return api("/api/finance/import", {
    method: "POST",
    body: JSON.stringify({
      tenant_id: currentTenantId(),
      idempotency_key: idempotencyKey,
      source_name: sourceName,
      transactions,
    }),
  });
}

export async function reconcileFinanceLedgerTransaction(transactionId, status = "reconciled") {
  return api(`/api/finance/transactions/${encodeURIComponent(transactionId)}/reconcile`, {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), status }),
  });
}

export async function saveFinanceReceiptReference(transactionId, { receiptId, reference, url }) {
  return api(`/api/finance/transactions/${encodeURIComponent(transactionId)}/receipt`, {
    method: "PATCH",
    cache: "no-store",
    redirect: "error",
    body: JSON.stringify({ tenant_id: currentTenantId(), expected_receipt_id: receiptId, reference, url: url || null }),
  });
}

export async function saveFinanceInvoiceMatch(transactionId, { invoiceId, expectedMatchId, requestId }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api(`/api/finance/transactions/${encodeURIComponent(transactionId)}/invoice-match`, {
    method: "PATCH",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, invoice_id: invoiceId, expected_match_id: expectedMatchId, request_id: requestId }),
  });
}

export function financeReceiptLink(value) {
  if (typeof value !== "string" || value.length > 2048 || !/^https:\/\//iu.test(value) || /[\s\u0000-\u001f\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && url.href.length <= 2048) return url.href;
  } catch {}
  return null;
}

export async function voidFinanceLedgerTransaction(transactionId) {
  return api(`/api/finance/transactions/${encodeURIComponent(transactionId)}?${financeTenantQuery()}`, {
    method: "DELETE",
  });
}

/* ---- Invoices ---- */
export async function loadInvoices() {
  return api(`/api/invoices?${financeTenantQuery()}`);
}
export async function createInvoiceOnServer(invoice, { idempotencyKey, signal } = {}) {
  const tenant = currentTenantId();
  const account = session.get() || {};
  return api("/api/invoices", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, invoice, ...(idempotencyKey ? { idempotencyKey } : {}) }),
  });
}
export async function recordInvoiceIssuedOnServer(invoiceId, { issuedOn, expectedUpdatedAt, requestId }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api(`/api/invoices/${encodeURIComponent(invoiceId)}/issue`, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, issued_on: issuedOn, expected_updated_at: expectedUpdatedAt, request_id: requestId }),
  });
}

export async function setInvoiceStatusOnServer(invoiceId, status) {
  return api(`/api/invoices/${encodeURIComponent(invoiceId)}/status`, {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), status }),
  });
}

export async function financeContentKey(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
  }
  let hash = 2166136261;
  bytes.forEach((value) => {
    hash ^= value;
    hash = Math.imul(hash, 16777619);
  });
  return `fallback-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
