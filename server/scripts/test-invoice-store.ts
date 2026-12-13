import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInvoice, getInvoiceDocument, InvoiceStoreError, publicInvoices, setInvoiceStatus } from "../src/finance/invoice-store.js";

const tempBase = resolve(tmpdir());
const root = await mkdtemp(join(tempBase, "pf-invoice-store-"));
const tenantId = "invoice-fixture";
const actor = "fixture-owner";
const store = { tenantId, actor, root };
const conflict = (code: string) => (error: unknown) => error instanceof InvoiceStoreError && error.statusCode === 409 && error.code === code;

try {
  const legacy = await createInvoice({ ...store, invoice: { id: "historical-invoice", client: "Original Client", amount: 165, description: "Historic work", status: "paid" } });
  assert.equal(legacy.result.invoice.clientName, "Original Client");
  assert.equal(legacy.result.invoice.status, "paid");
  assert.equal(legacy.result.invoice.totalMinor, 16500);
  assert.equal(Object.hasOwn(legacy.result.invoice, "clientCompany"), false);
  assert.equal(Object.hasOwn(legacy.result.invoice, "projectId"), false);

  const idempotencyKey = randomUUID();
  const draft = { clientName: "Invoice Recipient", clientCompany: "Invoice Company", issueDate: "2026-11-17", dueDate: "2026-12-17",
    currency: "usd", lineItems: [{ description: "Production", quantity: 1.25, unitPriceMinor: 40000 }], taxRatePct: 8.25, discountMinor: 750 };
  const attempts = await Promise.all(Array.from({ length: 6 }, () => createInvoice({ ...store, invoice: draft, idempotencyKey })));
  assert.equal(attempts.filter(row => row.result.created).length, 1);
  const original = attempts[0].result.invoice;
  for (const attempt of attempts) assert.deepEqual(attempt.result.invoice, original);
  assert.equal(original.totalMinor, 53375);
  assert.equal(original.clientCompany, draft.clientCompany);
  const saved = await getInvoiceDocument(tenantId, actor, root);
  assert.equal(saved.counter, 2);
  assert.equal(saved.invoices.length, 2);
  assert.equal(saved.audit.filter(row => row.invoiceId === original.id && row.eventType === "invoice_created").length, 1);
  assert.equal(Object.hasOwn(publicInvoices(saved), "creationRequests"), false);

  const path = attempts[0].path;
  const bytes = await readFile(path, "utf8");
  const reordered = Object.fromEntries(Object.entries(draft).reverse());
  const replay = await createInvoice({ ...store, invoice: reordered, idempotencyKey });
  assert.equal(replay.result.created, false);
  assert.deepEqual(replay.result.invoice, original);
  assert.equal(replay.document.version, saved.version);
  await assert.rejects(() => createInvoice({ ...store, invoice: { ...draft, clientCompany: "Different Company" }, idempotencyKey }), conflict("INVOICE_RETRY_CONFLICT"));
  await assert.rejects(() => createInvoice({ ...store, invoice: { ...draft, id: legacy.result.invoice.id } }), conflict("INVOICE_ID_CONFLICT"));
  await assert.rejects(() => createInvoice({ ...store, invoice: { ...draft, id: original.number } }), conflict("INVOICE_ID_CONFLICT"));
  assert.equal(await readFile(path, "utf8"), bytes);

  const changed = await setInvoiceStatus({ ...store, invoiceId: original.id, status: "sent" });
  const afterStatus = await createInvoice({ ...store, invoice: draft, idempotencyKey });
  assert.equal(afterStatus.result.created, false);
  assert.deepEqual(afterStatus.result.invoice, changed.result.invoice);
  assert.equal(afterStatus.document.version, changed.document.version);

  const anotherTenant = await createInvoice({ ...store, tenantId: "separate-invoice-fixture", invoice: draft, idempotencyKey });
  assert.equal(anotherTenant.result.created, true);
  assert.notEqual(anotherTenant.result.invoice.id, original.id);
  console.log("PASS invoice store retry, tenant scope, immutable labels, and collision checks (synthetic only).");
} finally {
  if (dirname(resolve(root)) === tempBase) await rm(root, { recursive: true, force: true });
}
