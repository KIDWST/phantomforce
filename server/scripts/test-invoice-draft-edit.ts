import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { addFinanceTransaction, editFinanceInvoiceDraft, getFinanceLedger, saveFinanceReceiptReference, setFinanceInvoiceMatch } from "../src/finance/finance-ledger-store.js";
import { createInvoice, getInvoiceDocument, InvoiceStoreError, publicInvoices, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-invoice-draft-edit-"));
const tenantId = "fixture-invoice-editor";
const actor = "fixture-owner";
const root = join(temporary, "invoice");
const ledgerRoot = join(temporary, "ledger");
const invoices = { tenantId, actor, root };
const ledger = { tenantId, actor, root: ledgerRoot, invoiceRoot: root };
const fields = {
  clientName: "Fixture recipient", clientCompany: "Fixture company", clientEmail: "invoices@example.test",
  clientAddress: "18 Fixture Avenue", issueDate: "2026-10-01", dueDate: "2026-10-15", currency: "USD",
  lineItems: [{ description: "First item", quantity: 1, unitPriceMinor: 10_000 }], taxRatePct: 0, discountMinor: 0, notes: "",
};
const isFailure = (status: number, code: string) => (error: unknown) =>
  error instanceof InvoiceStoreError && error.statusCode === status && error.code === code;

try {
  const first = await createInvoice({ ...invoices, invoice: { ...fields, purchaseOrderNumber: "PO-ORIGINAL", source: "phantom_ai" } });
  assert.equal(first.result.invoice.purchaseOrderNumber, "PO-ORIGINAL");
  await assert.rejects(createInvoice({ ...invoices, invoice: { ...fields, purchaseOrderNumber: "P".repeat(121) } }),
    isFailure(400, "INVOICE_INPUT_INVALID"));
  const invoiceId = first.result.invoice.id;
  const projectId = randomUUID();
  const clientContactId = randomUUID();
  const withLink = JSON.parse(await readFile(first.path, "utf8"));
  Object.assign(withLink.invoices[0], { projectId, clientContactId });
  await writeFile(first.path, JSON.stringify(withLink), "utf8");

  const payment = await addFinanceTransaction({ ...ledger, transaction: {
    date: "2026-10-04", description: "Fixture deposit", category: "Sales income", amountMinor: 9000, currency: "USD",
  } });
  const transactionId = payment.result.transaction.id;
  const receipt = await saveFinanceReceiptReference({ ...ledger, transactionId, expectedReceiptId: null, reference: "Fixture receipt", url: null });
  await setFinanceInvoiceMatch({ ...ledger, transactionId, invoiceId, expectedMatchId: null, requestId: randomUUID() });
  const originalLedger = await readFile(payment.path);
  const oldInvoiceBytes = await readFile(first.path);
  const edit = { ...invoices, ledgerRoot, invoiceId, input: {
    expected_updated_at: first.result.invoice.updatedAt, request_id: randomUUID(),
    invoice: { ...fields, purchaseOrderNumber: " PO   42 ", clientCompany: "", lineItems: [{ description: "Work updated", quantity: 1.25, unitPriceMinor: 16_003 }],
      taxRatePct: 7.25, discountMinor: 105, notes: "Updated internal fixture notes" },
  } };
  const requestWith = (change: object) => ({ ...edit, input: { ...edit.input, invoice: { ...edit.input.invoice, ...change } } });
  await assert.rejects(editFinanceInvoiceDraft(requestWith({ currency: "EUR" })), isFailure(409, "INVOICE_DRAFT_CURRENCY_CONFLICT"));
  await assert.rejects(editFinanceInvoiceDraft(requestWith({ lineItems: [{ description: "Too low", quantity: 1, unitPriceMinor: 100 }] })),
    isFailure(409, "INVOICE_DRAFT_MATCHED_TOTAL_CONFLICT"));
  for (const tampered of [{ projectId: randomUUID() }, { status: "sent" }, { source: "manual" }, { totalMinor: 5 },
    { dueDate: "2026-02-30" }, { currency: "US" }, { discountMinor: 1_000_000_000 },
    { lineItems: [{ description: "Untrusted", quantity: 1.123, unitPriceMinor: 100 }] },
    { lineItems: [{ description: "Untrusted", quantity: 1, unitPriceMinor: 100, amountMinor: 10 }] },
    { purchaseOrderNumber: "P".repeat(121) }, { purchaseOrderNumber: "PO\u0000-42" }]) {
    await assert.rejects(editFinanceInvoiceDraft(requestWith(tampered)), isFailure(400, "INVOICE_DRAFT_INPUT_INVALID"));
  }
  assert.deepEqual(await readFile(first.path), oldInvoiceBytes);
  const parallel = await Promise.all(Array.from({ length: 5 }, () => editFinanceInvoiceDraft(edit)));
  assert.equal(parallel.filter(row => !row.result.replayed).length, 1);
  assert.ok(parallel.every(row => row.result.changed));
  const updated = parallel[0].result.invoice;
  assert.equal(updated.id, invoiceId);
  assert.equal(updated.number, first.result.invoice.number);
  assert.equal(updated.source, first.result.invoice.source);
  assert.equal(updated.createdAt, first.result.invoice.createdAt);
  assert.equal(updated.createdBy, first.result.invoice.createdBy);
  assert.equal(updated.projectId, projectId);
  assert.equal(updated.clientContactId, clientContactId);
  assert.equal(updated.clientCompany, undefined);
  assert.equal(updated.purchaseOrderNumber, "PO 42");
  assert.equal(updated.status, "draft");
  assert.deepEqual(updated.lineItems, [{ description: "Work updated", quantity: 1.25, unitPriceMinor: 16_003, amountMinor: 20_004 }]);
  assert.equal(updated.taxMinor, 1450);
  assert.equal(updated.totalMinor, 21_349);
  assert.ok(parallel.every(row => row.result.appliedUpdatedAt === updated.updatedAt));
  assert.equal(parallel[0].document.audit.at(-1)?.eventType, "invoice_updated");
  assert.equal(Object.hasOwn(publicInvoices(parallel[0].document), "draftEditRequests"), false);
  assert.deepEqual(await readFile(payment.path), originalLedger);
  assert.deepEqual((await getFinanceLedger(tenantId, actor, ledgerRoot)).transactions[0].receipt, receipt.result.receipt);
  await assert.rejects(editFinanceInvoiceDraft(requestWith({ notes: "Same key, changed intent" })), isFailure(409, "INVOICE_DRAFT_RETRY_CONFLICT"));
  await assert.rejects(editFinanceInvoiceDraft({ ...edit, input: { ...edit.input, request_id: randomUUID() } }), isFailure(409, "INVOICE_DRAFT_STALE"));

  const noOp = { ...edit, input: { ...edit.input, request_id: randomUUID(), expected_updated_at: updated.updatedAt } };
  const unchanged = await editFinanceInvoiceDraft(noOp);
  assert.equal(unchanged.result.changed, false);
  assert.equal(unchanged.result.appliedUpdatedAt, updated.updatedAt);
  assert.equal(unchanged.document.audit.length, parallel[0].document.audit.length);
  assert.equal((await editFinanceInvoiceDraft(noOp)).document.version, unchanged.document.version);

  const entered = await recordInvoiceIssued({ ...invoices, invoiceId, requestId: randomUUID(), expectedUpdatedAt: updated.updatedAt,
    issuedOn: "2026-10-09" });
  const replay = await editFinanceInvoiceDraft(edit);
  assert.equal(replay.result.replayed, true);
  assert.equal(replay.result.appliedUpdatedAt, updated.updatedAt);
  assert.deepEqual(replay.result.invoice, entered.result.invoice);
  assert.equal(replay.document.version, entered.document.version);
  const reopened = await setInvoiceStatus({ ...invoices, invoiceId, status: "draft" });
  await assert.rejects(editFinanceInvoiceDraft({ ...noOp, input: { ...noOp.input, request_id: randomUUID(),
    expected_updated_at: reopened.result.invoice.updatedAt } }), isFailure(409, "INVOICE_DRAFT_STATUS_CONFLICT"));

  for (const editStartsFirst of [true, false]) {
    const pending = await createInvoice({ ...invoices, invoice: fields });
    const newInvoice = pending.result.invoice;
    const txn = await addFinanceTransaction({ ...ledger, transaction: {
      date: "2026-10-02", description: "Race payment " + String(editStartsFirst), category: "Service income", amountMinor: 7500, currency: "USD",
    } });
    const decrease = () => editFinanceInvoiceDraft({ ...invoices, ledgerRoot, invoiceId: newInvoice.id, input: {
      expected_updated_at: newInvoice.updatedAt, request_id: randomUUID(), invoice: {
        ...fields, lineItems: [{ description: "Reduced", quantity: 1, unitPriceMinor: 5000 }],
      },
    } });
    const addMatch = () => setFinanceInvoiceMatch({ ...ledger, transactionId: txn.result.transaction.id, invoiceId: newInvoice.id,
      expectedMatchId: null, requestId: randomUUID() });
    const race = await Promise.allSettled(editStartsFirst ? [decrease(), addMatch()] : [addMatch(), decrease()]);
    assert.equal(race.filter(outcome => outcome.status === "fulfilled").length, 1);
    const current = (await getInvoiceDocument(tenantId, actor, root)).invoices.find(row => row.id === newInvoice.id);
    const storedLedger = await getFinanceLedger(tenantId, actor, ledgerRoot);
    const allocation = storedLedger.transactions.find(row => row.id === txn.result.transaction.id)?.invoiceMatch ? 7500 : 0;
    assert.ok(current && current.totalMinor >= allocation);
  }

  const legacy = await createInvoice({ ...invoices, invoice: { ...fields, currency: "JPY" } });
  const legacyEdit = { ...invoices, ledgerRoot, invoiceId: legacy.result.invoice.id, input: {
    expected_updated_at: legacy.result.invoice.updatedAt, request_id: randomUUID(), invoice: { ...fields, currency: "JPY", notes: "Preserve currency" },
  } };
  const liveLedger = JSON.parse(await readFile(payment.path, "utf8"));
  delete liveLedger.transactions.find((row: { id: string }) => row.id === transactionId).testMode;
  await writeFile(payment.path, JSON.stringify(liveLedger), "utf8");
  assert.equal((await getFinanceLedger(tenantId, actor, ledgerRoot, { strictScope: true })).tenantId, tenantId,
    "Preexisting strict ledger readers retain legacy compatibility.");
  await assert.rejects(editFinanceInvoiceDraft(legacyEdit), isFailure(503, "INVOICE_DRAFT_PAYMENTS_UNAVAILABLE"));
  liveLedger.transactions.find((row: { id: string }) => row.id === transactionId).testMode = false;
  await writeFile(payment.path, JSON.stringify(liveLedger), "utf8");
  assert.equal((await editFinanceInvoiceDraft(legacyEdit)).result.invoice.currency, "JPY");

  const oldBilling = await createInvoice({ ...invoices, invoice: {
    ...fields, clientEmail: "legacy address", dueDate: "2026-09-29",
    lineItems: [{ description: "Legacy bundle", quantity: 1, unitPriceMinor: 1500, amountMinor: 900 },
      { description: "Legacy credit", quantity: 1, unitPriceMinor: -1500, amountMinor: -2100 }],
  } });
  const old = oldBilling.result.invoice;
  assert.equal(old.totalMinor, -1200);
  const oldTerms = { ...fields, clientEmail: old.clientEmail, dueDate: old.dueDate, notes: "Contact details confirmed",
    lineItems: old.lineItems.map(({ description, quantity, unitPriceMinor }) => ({ description, quantity, unitPriceMinor })) };
  oldTerms.lineItems[0].description = "Updated bundle text";
  const oldChange = { ...invoices, ledgerRoot, invoiceId: old.id, input: {
    expected_updated_at: old.updatedAt, request_id: randomUUID(), invoice: oldTerms,
  } };
  const detailEdit = await editFinanceInvoiceDraft(oldChange);
  assert.deepEqual(detailEdit.result.invoice.lineItems.map(row => row.amountMinor), [900, -2100]);
  assert.deepEqual([detailEdit.result.invoice.subtotalMinor, detailEdit.result.invoice.taxMinor, detailEdit.result.invoice.totalMinor],
    [old.subtotalMinor, old.taxMinor, old.totalMinor]);
  assert.equal(detailEdit.result.invoice.clientEmail, old.clientEmail);
  assert.equal(detailEdit.result.invoice.dueDate, old.dueDate);
  assert.equal((await getInvoiceDocument(tenantId, actor, root)).invoices.find(row => row.id === old.id)?.totalMinor, -1200);
  const nextEdit = { ...oldChange, input: { ...oldChange.input, expected_updated_at: detailEdit.result.invoice.updatedAt, request_id: randomUUID() } };
  for (const invoice of [{ ...oldTerms, taxRatePct: 1 }, { ...oldTerms, clientEmail: "another invalid address" },
    { ...oldTerms, issueDate: "2026-10-08" }]) {
    await assert.rejects(editFinanceInvoiceDraft({ ...nextEdit, input: { ...nextEdit.input, invoice } }),
      isFailure(400, "INVOICE_DRAFT_INPUT_INVALID"));
  }
  const repriced = await editFinanceInvoiceDraft({ ...nextEdit, input: { ...nextEdit.input, invoice: {
    ...oldTerms, lineItems: [{ description: "Repriced line", quantity: 1, unitPriceMinor: 2100 }],
  } } });
  assert.equal(repriced.result.invoice.totalMinor, 2100);
  console.log("PASS invoice draft edit scope, authoritative totals, exact durable receipts, and mutual exclusion with matched payments.");
} finally {
  if (dirname(resolve(temporary)) === base) await rm(temporary, { recursive: true, force: true });
}
