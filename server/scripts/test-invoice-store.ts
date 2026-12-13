import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInvoice, getInvoiceDocument, InvoiceStoreError, publicInvoices, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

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

  const issuanceDraft = await createInvoice({ ...store, invoice: {
    ...draft, issueDate: "2030-04-09", dueDate: "2030-04-30", issuedOn: "2030-04-01",
  } });
  const pending = issuanceDraft.result.invoice;
  assert.equal(pending.issuedOn, undefined, "New invoice input cannot claim recorded issuance.");
  const issue = {
    ...store, invoiceId: pending.id, issuedOn: "2030-04-04", expectedUpdatedAt: pending.updatedAt,
    requestId: randomUUID(), asOf: new Date("2030-04-05T04:50:00Z"),
  };
  const originalBytes = await readFile(issuanceDraft.path, "utf8");
  const reject = (status: number, code: string) => (error: unknown) => error instanceof InvoiceStoreError && error.statusCode === status && error.code === code;
  await assert.rejects(recordInvoiceIssued({ ...issue, issuedOn: "2030-02-29" }), reject(400, "INVOICE_ISSUANCE_INPUT_INVALID"));
  await assert.rejects(recordInvoiceIssued({ ...issue, issuedOn: "2030-04-05" }), reject(400, "INVOICE_ISSUANCE_DATE_FUTURE"));
  await assert.rejects(recordInvoiceIssued({ ...issue, expectedUpdatedAt: "not a timestamp" }), reject(400, "INVOICE_ISSUANCE_INPUT_INVALID"));
  await assert.rejects(recordInvoiceIssued({ ...issue, tenantId: "separate-invoice-fixture" }), reject(404, "INVOICE_NOT_FOUND"));
  await assert.rejects(recordInvoiceIssued({ ...issue, invoiceId: pending.number }), reject(404, "INVOICE_NOT_FOUND"));
  await assert.rejects(recordInvoiceIssued({ ...issue, invoiceId: legacy.result.invoice.id,
    expectedUpdatedAt: legacy.result.invoice.updatedAt }), conflict("INVOICE_ISSUANCE_STATUS_CONFLICT"));
  assert.equal(await readFile(issuanceDraft.path, "utf8"), originalBytes);
  const competing = await Promise.all(Array.from({ length: 5 }, () => recordInvoiceIssued(issue)));
  const completed = competing.find(result => !result.result.replayed);
  assert.ok(completed);
  assert.equal(competing.filter(result => !result.result.replayed).length, 1);
  assert.ok(competing.every(result => result.document.version === issuanceDraft.document.version + 1));
  assert.ok(competing.every(result => result.result.invoice.updatedAt > pending.updatedAt));
  for (const attempt of competing) {
    assert.deepEqual(attempt.result.invoice, {
      ...pending, status: "sent", issuedOn: "2030-04-04", updatedAt: completed.result.invoice.updatedAt,
    }, "Issuance preserves the entire saved invoice snapshot and its document issue date.");
  }
  assert.equal(completed.document.counter, issuanceDraft.document.counter);
  assert.equal(completed.document.invoices.length, issuanceDraft.document.invoices.length);
  assert.equal(completed.document.audit.at(-1)?.eventType, "invoice_issued");
  assert.equal(Object.hasOwn(publicInvoices(completed.document), "issuanceRequests"), false);
  const afterIssueBytes = await readFile(completed.path, "utf8");
  await assert.rejects(recordInvoiceIssued({ ...issue, issuedOn: "2030-04-03" }), conflict("INVOICE_ISSUANCE_RETRY_CONFLICT"));
  await assert.rejects(recordInvoiceIssued({ ...issue, expectedUpdatedAt: completed.result.invoice.updatedAt }), conflict("INVOICE_ISSUANCE_RETRY_CONFLICT"));
  await assert.rejects(recordInvoiceIssued({ ...issue, requestId: randomUUID() }), conflict("INVOICE_ISSUANCE_STALE"));
  assert.equal(await readFile(completed.path, "utf8"), afterIssueBytes);
  const currentVoid = await setInvoiceStatus({ ...store, invoiceId: pending.id, status: "void" });
  const lateRetry = await recordInvoiceIssued(issue);
  assert.equal(lateRetry.result.replayed, true);
  assert.deepEqual(lateRetry.result.invoice, currentVoid.result.invoice);
  assert.equal(lateRetry.result.invoice.issuedOn, issue.issuedOn);
  assert.equal(lateRetry.result.invoice.status, "void");
  assert.equal(lateRetry.document.version, currentVoid.document.version);
  const reopened = await setInvoiceStatus({ ...store, invoiceId: pending.id, status: "draft" });
  assert.equal(reopened.result.invoice.issuedOn, issue.issuedOn);
  await assert.rejects(recordInvoiceIssued({ ...issue, requestId: randomUUID(),
    expectedUpdatedAt: reopened.result.invoice.updatedAt }), conflict("INVOICE_ISSUANCE_STATUS_CONFLICT"));
  assert.equal((await getInvoiceDocument(tenantId, actor, root)).invoices.find(row => row.id === pending.id)?.issuedOn, issue.issuedOn);
  console.log("PASS invoice store retry, tenant scope, immutable labels, and collision checks (synthetic only).");
  console.log("PASS explicit issuance date, exact replay, timestamp conflicts, preserved snapshots, and legacy status compatibility (synthetic only).");
} finally {
  if (dirname(resolve(root)) === tempBase) await rm(root, { recursive: true, force: true });
}
