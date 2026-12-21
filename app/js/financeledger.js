import { currentTenantId, friendlyBackendError, session } from "./store.js?v=phantom-live-20261221-423";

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
    })), { status: response.status, code: typeof payload?.code === "string" ? payload.code : "" });
  }
  return payload;
}

export function financeServerAvailable() {
  return Boolean(session.token());
}

export function financeTenantQuery() {
  return `tenant_id=${encodeURIComponent(currentTenantId())}`;
}

function privateFinanceRead(signal, timeout = 25000) {
  const deadline = AbortSignal.timeout(timeout);
  return {
    cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  };
}

export async function loadFinanceLedger({ signal, verifyPayments = false, verifyExpenses = false } = {}) {
  const query = financeTenantQuery();
  if (!verifyPayments && !verifyExpenses) return api(`/api/finance/ledger?${query}`, privateFinanceRead(signal));
  const account = session.get() || {};
  const flag = verifyExpenses ? "verify_expenses" : "verify_payments";
  return api(`/api/finance/ledger?${query}&${flag}=1`, {
    ...privateFinanceRead(signal),
    headers: { "x-phantomforce-business": currentTenantId(), ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
  });
}

export async function createFinanceTransaction(transaction) {
  return api("/api/finance/transactions", {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), transaction }),
  });
}

export async function recordFinanceExpense(expense, { signal } = {}) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api("/api/finance/expenses", {
    ...privateFinanceRead(signal, 35000),
    method: "POST",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ ...expense, tenant_id: tenant }),
  });
}

export async function saveFinanceExpenseProjectLink(transactionId, { projectId, expectedRevision, requestId }, { signal } = {}) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api("/api/finance/transactions/" + encodeURIComponent(transactionId) + "/project-link", {
    ...privateFinanceRead(signal, 20000),
    method: "PATCH",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, project_id: projectId, expected_link_revision: expectedRevision, request_id: requestId }),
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

const receiptFileLimit = 5 * 1024 * 1024;
const receiptMediaTypes = Object.freeze({
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
});

function receiptFileType(name) {
  if (typeof name !== "string" || name.length > 180 || /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name)) return null;
  const extension = /^.+\.([a-z]+)$/iu.exec(name.trimEnd())?.[1].toLowerCase();
  return Object.hasOwn(receiptMediaTypes, extension) ? receiptMediaTypes[extension] : null;
}

export function financeReceiptAttachmentView(value) {
  const mediaType = receiptFileType(value?.fileName);
  if (!mediaType || mediaType !== value.mediaType ||
      !Number.isSafeInteger(value.byteLength) || value.byteLength < 1 || value.byteLength > receiptFileLimit ||
      typeof value.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(value.sha256)) return null;
  const { fileName, byteLength, sha256 } = value;
  return { fileName, mediaType, byteLength, sha256 };
}

export function validateFinanceReceiptFile(file) {
  const mediaType = receiptFileType(file.name);
  if (!mediaType) {
    throw new Error("Choose a PDF, JPEG, PNG, or WebP file.");
  }
  if (!file.size || file.size > receiptFileLimit) throw new Error("Choose a receipt file up to 5 MiB.");
  return mediaType;
}

async function receiptFileHash(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function encodeFinanceReceiptFile(file) {
  const mediaType = validateFinanceReceiptFile(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return {
    attachment: { file_name: file.name, media_type: mediaType, content_base64: btoa(binary) },
    sha256: await receiptFileHash(bytes),
  };
}

export async function readFinanceReceiptFile(transactionId, receipt, tenant, { signal } = {}) {
  const metadata = financeReceiptAttachmentView(receipt?.attachment);
  if (!metadata || tenant !== currentTenantId()) throw new Error("This receipt is unavailable in the current workspace.");
  const query = new URLSearchParams({ tenant_id: tenant, receipt_id: receipt.id });
  const response = await fetch(
    "/api/finance/transactions/" + encodeURIComponent(transactionId) + "/receipt/file?" + query,
    { ...privateFinanceRead(signal), headers: authHeaders() },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(friendlyBackendError(response.status, payload?.error, {
      authMessage: "Sign in to download this receipt.", fallbackPrefix: "Receipt download failed",
    }));
  }
  if (response.headers.get("Content-Type") !== metadata.mediaType) throw new Error("The saved receipt file could not be verified.");
  const blob = await response.blob();
  if (blob.size !== metadata.byteLength) throw new Error("The saved receipt file could not be verified.");
  const digest = await receiptFileHash(await blob.arrayBuffer());
  if (digest && digest !== metadata.sha256) {
    throw new Error("The saved receipt file could not be verified.");
  }
  return blob;
}

export async function saveFinanceReceiptReference(transactionId, { receiptId, reference, url, attachment }) {
  return api(`/api/finance/transactions/${encodeURIComponent(transactionId)}/receipt`, {
    method: "PATCH",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      tenant_id: currentTenantId(), expected_receipt_id: receiptId, reference, url: url || null,
      ...(attachment === undefined ? {} : { attachment }),
    }),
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
export async function loadInvoices({ signal } = {}) {
  return api(`/api/invoices?${financeTenantQuery()}`, privateFinanceRead(signal, 15000));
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
export async function importCustomerInvoiceOnServer(invoice, { idempotencyKey, originalAttachment, issuedOn, originalInvoiceNumber, signal }) {
  const tenant = currentTenantId(), account = session.get() || {};
  if (tenant !== "client-chicagoshots" || !session.token()) throw new Error("Open ChicagoShots Accounting to import an invoice.");
  return api("/api/invoices/import", {
    ...privateFinanceRead(signal, 35000),
    method: "POST",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, idempotencyKey, invoice, originalAttachment, issuedOn, originalInvoiceNumber }),
  });
}

export async function saveInvoiceOriginalOnServer(invoiceId, { expectedUpdatedAt, attachment, signal }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api(`/api/invoices/${encodeURIComponent(invoiceId)}/original`, {
    ...privateFinanceRead(signal, 35000),
    method: "PUT",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, expected_updated_at: expectedUpdatedAt, attachment }),
  });
}

export async function readInvoiceOriginalFile(invoiceId, attachment, tenant, { signal } = {}) {
  const metadata = financeReceiptAttachmentView(attachment), account = session.get() || {};
  if (!metadata || tenant !== "client-chicagoshots" || tenant !== currentTenantId() || !session.token()) {
    throw new Error("This original is unavailable in the current workspace.");
  }
  const query = new URLSearchParams({ tenant_id: tenant });
  const response = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/original?${query}`, {
    ...privateFinanceRead(signal),
    headers: { ...authHeaders(), "x-phantomforce-business": tenant,
      ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw Object.assign(new Error(friendlyBackendError(response.status, payload?.error, {
      authMessage: "Sign in to download this original.", fallbackPrefix: "Original download failed",
    })), { status: response.status });
  }
  if (response.headers.get("Content-Type") !== metadata.mediaType) {
    void response.body?.cancel().catch(() => {});
    throw new Error("The saved original could not be verified.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The saved original could not be verified.");
  const bytes = new Uint8Array(metadata.byteLength);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error("The saved original could not be verified.");
      }
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== bytes.length || await receiptFileHash(bytes) !== metadata.sha256) {
    throw new Error("The saved original could not be verified.");
  }
  return new Blob([bytes], { type: metadata.mediaType });
}

export async function recordInvoicePaymentOnServer(invoiceId, payment, { signal } = {}) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api("/api/invoices/" + encodeURIComponent(invoiceId) + "/payments", {
    ...privateFinanceRead(signal, 35000),
    method: "POST",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ ...payment, tenant_id: tenant }),
  });
}

export async function updateInvoiceDraftOnServer(invoiceId, { expectedUpdatedAt, requestId, invoice, signal }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api("/api/invoices/" + encodeURIComponent(invoiceId) + "/draft", {
    ...privateFinanceRead(signal, 20000),
    method: "PATCH",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, expected_updated_at: expectedUpdatedAt, request_id: requestId, invoice }),
  });
}

export async function saveInvoiceProjectLink(invoiceId, { projectId, clientContactId, repairClientLink, expectedUpdatedAt, requestId, signal }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api("/api/invoices/" + encodeURIComponent(invoiceId) + "/project-link", {
    ...privateFinanceRead(signal, 20000),
    method: "PATCH",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, project_id: projectId, expected_updated_at: expectedUpdatedAt, request_id: requestId,
      ...(repairClientLink ? { repair_client_link: true, client_contact_id: clientContactId } : {}) }),
  });
}

export async function recordInvoiceIssuedOnServer(invoiceId, { issuedOn, expectedUpdatedAt, requestId, mode }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api(`/api/invoices/${encodeURIComponent(invoiceId)}/issue`, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({
      tenant_id: tenant, issued_on: issuedOn, expected_updated_at: expectedUpdatedAt, request_id: requestId,
      ...(mode === "historical" ? { mode } : {}),
    }),
  });
}

export async function voidInvoiceOnServer(invoiceId, { voidedOn, reason, expectedUpdatedAt, requestId, signal }) {
  const tenant = currentTenantId(), account = session.get() || {};
  return api(`/api/invoices/${encodeURIComponent(invoiceId)}/void`, {
    ...privateFinanceRead(signal, 25000),
    method: "POST",
    headers: { "x-phantomforce-business": tenant, ...(account.sessionId ? { "x-phantomforce-session": account.sessionId } : {}) },
    body: JSON.stringify({ tenant_id: tenant, voided_on: voidedOn, reason, expected_updated_at: expectedUpdatedAt, request_id: requestId }),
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
