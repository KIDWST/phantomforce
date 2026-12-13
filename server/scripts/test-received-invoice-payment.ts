import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  addFinanceTransaction, getCurrentFinanceReceiptFile, getFinanceLedger, publicFinanceLedger,
  recordReceivedInvoicePayment, setFinanceInvoiceMatch, voidFinanceTransaction,
} from "../src/finance/finance-ledger-store.js";
import { createInvoice, InvoiceStoreError, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-invoice-received-payment-"));
const tenantId = "fixture-received-payment";
const actor = "fixture-owner";
const root = join(temporary, "ledger");
const invoiceRoot = join(temporary, "invoice");
const invoices = { tenantId, actor, root: invoiceRoot };
const ledger = { tenantId, actor, root, invoiceRoot };
const asOf = new Date("2030-04-05T04:50:00Z");
const invoice = (amount: number, status = "draft") => createInvoice({ ...invoices, invoice: {
  clientName: "Synthetic receipt client", currency: "USD", status, issueDate: "2030-03-20", dueDate: "2030-04-28",
  lineItems: [{ description: "Fixture billed work", quantity: 1, unitPriceMinor: amount }],
} });
const failed = (status: number, code: string) => (error: unknown) =>
  error instanceof InvoiceStoreError && error.statusCode === status && error.code === code;
const pdf = Buffer.from("%PDF-1.7\n%%EOF\n");

try {
  const draft = await invoice(25_001);
  const target = draft.result.invoice;
  const foreign = await createInvoice({ ...invoices, tenantId: "other-fixture", invoice: { amountMinor: 25_001 } });
  const declined = await invoice(24_000, "void");
  const storedBefore = await readFile(draft.path);
  const body = {
    tenant_id: tenantId, expected_updated_at: target.updatedAt, request_id: randomUUID(), amount_minor: 5_001,
    received_on: "2030-04-04", account: "  Fixture  checking ", attachment: {
      file_name: "Café  receipt.pdf", media_type: "application/pdf", content_base64: pdf.toString("base64"),
    },
  };
  const request = { ...ledger, invoiceId: target.id, input: body, asOf };
  await assert.rejects(recordReceivedInvoicePayment({ ...request, invoiceId: foreign.result.invoice.id }), failed(404, "INVOICE_NOT_FOUND"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, invoiceId: target.number }), failed(404, "INVOICE_NOT_FOUND"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, invoiceId: declined.result.invoice.id,
    input: { ...body, expected_updated_at: declined.result.invoice.updatedAt } }), failed(409, "INVOICE_PAYMENT_INELIGIBLE"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, received_on: "2030-04-05" } }), failed(400, "INVOICE_PAYMENT_DATE_FUTURE"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, amount_minor: 25_002 } }), failed(409, "INVOICE_PAYMENT_EXCEEDS_BALANCE"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, currency: "CAD" } }), failed(400, "INVOICE_PAYMENT_INPUT_INVALID"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, attachment: { ...body.attachment, file_name: "../receipt.pdf" } } }),
    failed(400, "INVOICE_PAYMENT_ATTACHMENT_INVALID"));
  assert.equal((await getFinanceLedger(tenantId, actor, root)).transactions.length, 0);

  const attempts = await Promise.all(Array.from({ length: 5 }, () => recordReceivedInvoicePayment(request)));
  assert.equal(attempts.filter(result => !result.result.replayed).length, 1);
  assert.ok(attempts.every(result => result.document.version === attempts[0].document.version));
  assert.equal(attempts[0].document.transactions.length, 1);
  const saved = attempts[0].result.transaction;
  const recorded = attempts[0].result.recorded;
  assert.equal(saved.date, body.received_on);
  assert.equal(saved.amountMinor, body.amount_minor);
  assert.equal(saved.currency, "USD");
  assert.equal(saved.category, "Service income");
  assert.equal(saved.source, "manual");
  assert.equal(saved.sourceReference, null);
  assert.equal(saved.account, "Fixture checking");
  assert.equal(saved.testMode, false);
  assert.equal(saved.reconciliationStatus, "unreconciled");
  assert.equal(saved.voidedAt, null);
  assert.deepEqual(recorded, { transactionId: saved.id, invoiceId: target.id, matchId: saved.invoiceMatch?.id });
  assert.equal(saved.receipt?.reference, "Café receipt.pdf");
  assert.equal(saved.receipt?.attachment?.fileName, body.attachment.file_name);
  assert.deepEqual((await getCurrentFinanceReceiptFile({ ...ledger, transactionId: saved.id, receiptId: saved.receipt!.id })).bytes, pdf);
  assert.equal(Object.hasOwn(publicFinanceLedger(attempts[0].document), "invoicePaymentRequests"), false);
  assert.deepEqual(attempts[0].document.audit.slice(-3).map(row => row.eventType),
    ["transaction_created", "transaction_invoice_matched", "transaction_receipt_saved"]);
  assert.deepEqual(await readFile(draft.path), storedBefore, "Recording an invoice payment must leave the invoice document unchanged.");
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, amount_minor: 6000 } }), failed(409, "INVOICE_PAYMENT_RETRY_CONFLICT"));
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, request_id: randomUUID(), amount_minor: 20_001 } }),
    failed(409, "INVOICE_PAYMENT_EXCEEDS_BALANCE"));

  const secondDraft = await invoice(25_001);
  await setFinanceInvoiceMatch({ ...ledger, transactionId: saved.id, invoiceId: null, expectedMatchId: recorded.matchId, requestId: randomUUID() });
  await setFinanceInvoiceMatch({ ...ledger, transactionId: saved.id, invoiceId: secondDraft.result.invoice.id, expectedMatchId: null, requestId: randomUUID() });
  const nowVoided = await voidFinanceTransaction({ ...ledger, transactionId: saved.id });
  const ledgerBeforeReplay = await readFile(attempts[0].path);
  const mtimeBefore = (await stat(attempts[0].path, { bigint: true })).mtimeNs;
  const replayed = await recordReceivedInvoicePayment(request);
  assert.equal(replayed.result.replayed, true);
  assert.deepEqual(replayed.result.recorded, recorded);
  assert.deepEqual(replayed.result.transaction, nowVoided.result);
  assert.equal(replayed.result.transaction.invoiceMatch?.invoiceId, secondDraft.result.invoice.id);
  assert.ok(replayed.result.transaction.voidedAt);
  assert.deepEqual(await readFile(attempts[0].path), ledgerBeforeReplay);
  assert.equal((await stat(attempts[0].path, { bigint: true })).mtimeNs, mtimeBefore);

  const sent = await setInvoiceStatus({ ...invoices, invoiceId: target.id, status: "sent" });
  await assert.rejects(recordReceivedInvoicePayment({ ...request, input: { ...body, request_id: randomUUID() } }),
    failed(409, "INVOICE_PAYMENT_STALE"));
  const otherPayment = { ...request, input: { ...body, request_id: randomUUID(), expected_updated_at: sent.result.invoice.updatedAt,
    amount_minor: 7500, account: "", attachment: null, receipt_reference: "  Manual ref  " } };
  const paid = await recordReceivedInvoicePayment(otherPayment);
  assert.equal(paid.result.transaction.account, "Manual ledger");
  assert.equal(paid.result.transaction.receipt?.reference, "Manual ref");
  assert.equal(paid.result.transaction.receipt?.attachment, undefined);

  const concurrentInvoice = await invoice(10_000);
  const existing = await addFinanceTransaction({ ...ledger, transaction: {
    description: "Existing receipt fixture", date: "2030-04-04", amountMinor: 8000, currency: "USD", category: "Service income",
  } });
  const competing = await Promise.allSettled([
    setFinanceInvoiceMatch({ ...ledger, transactionId: existing.result.transaction.id, invoiceId: concurrentInvoice.result.invoice.id,
      expectedMatchId: null, requestId: randomUUID() }),
    recordReceivedInvoicePayment({ ...request, invoiceId: concurrentInvoice.result.invoice.id, input: {
      ...body, request_id: randomUUID(), expected_updated_at: concurrentInvoice.result.invoice.updatedAt, amount_minor: 5000,
    } }),
  ]);
  assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
  const active = (await getFinanceLedger(tenantId, actor, root)).transactions.filter(row => row.invoiceMatch?.invoiceId === concurrentInvoice.result.invoice.id);
  assert.ok(active.reduce((total, row) => total + row.amountMinor, 0) <= 10_000);

  const blocked = join(temporary, "blocked-file-storage");
  await mkdir(blocked);
  await writeFile(join(blocked, "receipt-attachments"), "not a storage directory");
  await assert.rejects(recordReceivedInvoicePayment({ ...request, root: blocked, input: {
    ...body, expected_updated_at: sent.result.invoice.updatedAt, request_id: randomUUID(),
  } }));
  assert.deepEqual((await getFinanceLedger(tenantId, actor, blocked)).transactions, [], "Receipt storage failure cannot create a payment or a match.");
  console.log("PASS atomic received invoice payment, Chicago date/scope, receipt evidence, replay after later edits, and match serialization.");
} finally {
  if (dirname(resolve(temporary)) === base) await rm(temporary, { recursive: true, force: true });
}
