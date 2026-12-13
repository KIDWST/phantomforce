import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addFinanceTransaction,
  getFinanceLedger,
  importFinanceTransactions,
  publicFinanceLedger,
  reconcileFinanceTransaction,
  saveFinanceReceiptReference,
  setFinanceInvoiceMatch,
  voidFinanceTransaction,
} from "../src/finance/finance-ledger-store.js";
import { createInvoice } from "../src/finance/invoice-store.js";

const root = await mkdtemp(join(tmpdir(), "phantomforce-finance-ledger-"));

try {
  const empty = publicFinanceLedger(await getFinanceLedger("org-empty", "owner", root));
  assert.deepEqual(empty.summary, {
    hasData: false,
    currency: null,
    cashInMinor: null,
    cashOutMinor: null,
    netMinor: null,
    transactionCount: 0,
    testTransactionCount: 0,
    unreconciledCount: 0,
  }, "an empty ledger must remain unknown instead of inventing zero-dollar results");

  const income = await addFinanceTransaction({
    tenantId: "org-a",
    actor: "owner@example.test",
    root,
    transaction: {
      date: "2026-07-23",
      description: "Paiement client – Montréal",
      amountMinor: 1001,
      currency: "cad",
      category: "Sales",
      account: "Business checking",
      sourceReference: "manual-income-1",
    },
  });
  assert.equal(income.result.created, true);

  const expense = await addFinanceTransaction({
    tenantId: "org-a",
    actor: "owner@example.test",
    root,
    transaction: {
      date: "2026-07-23",
      description: "Fournisseur 東京",
      amount: -2.35,
      currency: "CAD",
      category: "Supplies",
      account: "Business checking",
      sourceReference: "manual-expense-1",
    },
  });
  assert.equal(expense.result.transaction.amountMinor, -235, "decimal input must be normalized once into minor units");

  const duplicate = await addFinanceTransaction({
    tenantId: "org-a",
    actor: "owner@example.test",
    root,
    transaction: {
      date: "2026-07-23",
      description: "Paiement client – Montréal",
      amountMinor: 1001,
      currency: "CAD",
      category: "Sales",
      account: "Business checking",
      sourceReference: "manual-income-1",
    },
  });
  assert.equal(duplicate.result.duplicate, true);
  assert.equal(duplicate.result.transaction.id, income.result.transaction.id);

  const receiptRequest = {
    tenantId: "org-a", actor: "owner@example.test", root, transactionId: income.result.transaction.id,
    expectedReceiptId: null, reference: "Vendor receipt 001", url: "https://files.example.test/receipt/001",
  };
  const beforeReceipt = publicFinanceLedger(await getFinanceLedger("org-a", "owner", root));
  await assert.rejects(saveFinanceReceiptReference({ ...receiptRequest, tenantId: "org-b" }), /transaction_not_found/u);
  for (const url of ["http://files.example.test/receipt", "javascript:alert(1)", "https://person@files.example.test/receipt"]) {
    await assert.rejects(saveFinanceReceiptReference({ ...receiptRequest, url }), /invalid_receipt_url/u);
  }
  const firstReceipt = await saveFinanceReceiptReference(receiptRequest);
  assert.equal(firstReceipt.result.changed, true);
  assert.deepEqual(publicFinanceLedger(firstReceipt.document).summary, beforeReceipt.summary);
  assert.equal(firstReceipt.document.transactions.length, beforeReceipt.transactions.length);
  assert.equal(firstReceipt.document.audit.at(-1)?.eventType, "transaction_receipt_saved");
  const persisted = await getFinanceLedger("org-a", "owner", root);
  assert.deepEqual(persisted.transactions.find(row => row.id === receiptRequest.transactionId)?.receipt, firstReceipt.result.receipt);
  const retry = await saveFinanceReceiptReference(receiptRequest);
  assert.equal(retry.result.changed, false);
  assert.equal(retry.document.version, firstReceipt.document.version);
  assert.equal(retry.document.audit.length, firstReceipt.document.audit.length);
  const simultaneousEdits = ["Receipt A", "Receipt B"].map(reference => saveFinanceReceiptReference({
    ...receiptRequest, reference, url: null, expectedReceiptId: firstReceipt.result.receipt.id,
  }));
  const outcomes = await Promise.allSettled(simultaneousEdits);
  assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
  const rejectedEdit = outcomes.find(outcome => outcome.status === "rejected");
  assert.match(String(rejectedEdit?.reason), /receipt_conflict/u);
  await assert.rejects(saveFinanceReceiptReference({ ...receiptRequest, reference: "Stale override" }), /receipt_conflict/u);

  const firstImport = await importFinanceTransactions({
    tenantId: "org-a",
    actor: "owner@example.test",
    idempotencyKey: "sha256:file-a",
    sourceName: "bank-export.csv",
    root,
    transactions: [
      {
        date: "2026-07-22",
        description: "Consulting deposit",
        amountMinor: 5000,
        currency: "CAD",
        account: "Business checking",
        sourceReference: "bank-row-1",
      },
      {
        date: "2026-07-22",
        description: "Consulting deposit",
        amountMinor: 5000,
        currency: "CAD",
        account: "Business checking",
        sourceReference: "bank-row-1",
      },
      {
        date: "2026-07-22",
        description: "Sandbox transaction",
        amountMinor: 999_999,
        currency: "CAD",
        account: "Test account",
        sourceReference: "test-row-1",
        testMode: true,
      },
    ],
  });
  assert.equal(firstImport.result.received, 3);
  assert.equal(firstImport.result.created, 2);
  assert.equal(firstImport.result.duplicates, 1);

  const repeatedImport = await importFinanceTransactions({
    tenantId: "org-a",
    actor: "owner@example.test",
    idempotencyKey: "sha256:file-a",
    sourceName: "renamed-export.csv",
    root,
    transactions: [{ amountMinor: 1234, description: "must not be inserted" }],
  });
  assert.equal(repeatedImport.result.id, firstImport.result.id, "an import retry must return the persisted batch");

  const reconciled = await reconcileFinanceTransaction({
    tenantId: "org-a",
    actor: "bookkeeper@example.test",
    transactionId: expense.result.transaction.id,
    status: "reconciled",
    root,
  });
  assert.equal(reconciled.result.reconciliationStatus, "reconciled");
  assert.equal(reconciled.result.reconciledBy, "bookkeeper@example.test");
  assert.ok(reconciled.result.reconciledAt);

  let ledger = publicFinanceLedger(await getFinanceLedger("org-a", "owner@example.test", root));
  assert.equal(ledger.summary.currency, "CAD");
  assert.equal(ledger.summary.cashInMinor, 6001);
  assert.equal(ledger.summary.cashOutMinor, 235);
  assert.equal(ledger.summary.netMinor, 5766);
  assert.equal(ledger.summary.testTransactionCount, 1, "test money must be counted separately");
  assert.equal(ledger.summary.transactionCount, 3, "test money must not enter actual transaction totals");
  assert.equal(ledger.transactions.find((transaction) => transaction.id === expense.result.transaction.id)?.reconciliationStatus, "reconciled");

  const voided = await voidFinanceTransaction({
    tenantId: "org-a",
    actor: "owner@example.test",
    transactionId: income.result.transaction.id,
    root,
  });
  assert.ok(voided.result.voidedAt);
  ledger = publicFinanceLedger(await getFinanceLedger("org-a", "owner@example.test", root));
  assert.equal(ledger.summary.cashInMinor, 5000, "voided records must remain auditable but leave actual totals");
  assert.ok(ledger.transactions.some((transaction) => transaction.id === income.result.transaction.id && transaction.voidedAt));

  const otherTenant = publicFinanceLedger(await getFinanceLedger("org-b", "other@example.test", root));
  assert.equal(otherTenant.transactions.length, 0, "tenant ledgers must not share records");
  assert.notEqual(otherTenant.checksum, ledger.checksum);

  const forgedMetadata = {
    id: "forged-id",
    tenantId: "different-tenant",
    source: "provider_sync",
    reconciliationStatus: "reconciled",
    reconciledAt: "2001-01-01T00:00:00.000Z",
    reconciledBy: "forged-reviewer",
    voidedAt: "2001-01-01T00:00:00.000Z",
    voidedBy: "forged-voider",
    createdAt: "2001-01-01T00:00:00.000Z",
    createdBy: "forged-creator",
    fingerprint: "forged-fingerprint",
  };
  const bookkeepingInput = {
    date: "2026-07-24", description: "Owner-entered bank row", amountMinor: 12345,
    currency: "USD", category: "Transfers", account: "Business checking",
    sourceReference: "customer-supplied-row-reference", testMode: true,
  };
  const beforeCreate = Date.now();
  const manual = await addFinanceTransaction({
    tenantId: "org-provenance", actor: "signed-in-actor", root,
    transaction: { ...bookkeepingInput, ...forgedMetadata },
  });
  function assertFreshMetadata(transaction: typeof manual.result.transaction, source: "manual" | "file_import") {
    assert.equal(transaction.tenantId, "org-provenance");
    assert.notEqual(transaction.id, forgedMetadata.id, "New identity must be generated by the server");
    assert.equal(transaction.source, source, "The write path decides provenance, not caller claims");
    assert.equal(transaction.reconciliationStatus, "unreconciled");
    assert.equal(transaction.reconciledAt, null);
    assert.equal(transaction.reconciledBy, null);
    assert.equal(transaction.voidedAt, null);
    assert.equal(transaction.voidedBy, null);
    assert.equal(transaction.createdBy, "signed-in-actor");
    assert.ok(Date.parse(transaction.createdAt) >= beforeCreate && Date.parse(transaction.createdAt) <= Date.now());
    assert.notEqual(transaction.fingerprint, forgedMetadata.fingerprint);
    assert.equal(transaction.date, bookkeepingInput.date);
    assert.equal(transaction.description, bookkeepingInput.description);
    assert.equal(transaction.amountMinor, bookkeepingInput.amountMinor);
    assert.equal(transaction.currency, bookkeepingInput.currency);
    assert.equal(transaction.category, bookkeepingInput.category);
    assert.equal(transaction.account, bookkeepingInput.account);
    assert.equal(transaction.sourceReference, bookkeepingInput.sourceReference, "References remain bookkeeping deduplication inputs");
    assert.equal(transaction.testMode, true);
  }
  assertFreshMetadata(manual.result.transaction, "manual");
  const repeatManual = await addFinanceTransaction({
    tenantId: "org-provenance", actor: "signed-in-actor", root,
    transaction: { ...bookkeepingInput, ...forgedMetadata, source: "file_import", id: "another-forged-id" },
  });
  assert.equal(repeatManual.result.duplicate, true, "Forged source or audit fields cannot bypass manual deduplication");
  assert.equal(repeatManual.result.transaction.id, manual.result.transaction.id);

  const imported = await importFinanceTransactions({
    tenantId: "org-provenance", actor: "signed-in-actor", root,
    idempotencyKey: "provenance-import", sourceName: "untrusted-export.csv",
    transactions: [{ ...bookkeepingInput, ...forgedMetadata }],
  });
  const importedTransaction = imported.document.transactions.find((transaction) => transaction.id === imported.result.transactionIds[0]);
  assert.ok(importedTransaction);
  assertFreshMetadata(importedTransaction, "file_import");
  const replayImport = await importFinanceTransactions({
    tenantId: "org-provenance", actor: "signed-in-actor", root,
    idempotencyKey: "provenance-import", sourceName: "renamed-export.csv",
    transactions: [{ ...bookkeepingInput, ...forgedMetadata, reconciliationStatus: "matched" }],
  });
  assert.deepEqual(replayImport.result.transactionIds, imported.result.transactionIds);
  const reviewed = await reconcileFinanceTransaction({
    tenantId: "org-provenance", actor: "real-reviewer", root,
    transactionId: manual.result.transaction.id, status: "reconciled",
  });
  assert.equal(reviewed.result.reconciliationStatus, "reconciled", "The dedicated review action remains available");
  assert.equal(reviewed.result.reconciledBy, "real-reviewer");
  const afterReload = await getFinanceLedger("org-provenance", "reader", root);
  assert.equal(afterReload.transactions.find((transaction) => transaction.id === manual.result.transaction.id)?.reconciledBy, "real-reviewer");

  // Existing stored provenance is preserved on read; this fix constrains fresh
  // untrusted writes rather than rewriting historical ledger evidence.
  const legacy = structuredClone(reviewed.document);
  legacy.transactions[0].source = "provider_sync";
  legacy.transactions[0].createdBy = "historical-adapter";
  await writeFile(reviewed.path, JSON.stringify(legacy), "utf8");
  const legacyReload = await getFinanceLedger("org-provenance", "reader", root);
  assert.equal(legacyReload.transactions[0].source, "provider_sync");
  assert.equal(legacyReload.transactions[0].createdBy, "historical-adapter");
  assert.equal(legacyReload.transactions[0].reconciledBy, "real-reviewer");

  const matchOptions = { tenantId: "org-matching", actor: "owner-fixture", root, invoiceRoot: join(root, "invoices") };
  const invoiceStore = { tenantId: matchOptions.tenantId, actor: matchOptions.actor, root: matchOptions.invoiceRoot };
  const invoiceDetails = { clientName: "Matching fixture", currency: "USD", lineItems: [{ description: "Photo session", quantity: 1, unitPriceMinor: 10_000 }] };
  const firstInvoice = await createInvoice({ ...invoiceStore, invoice: { ...invoiceDetails, totalMinor: 999_999 } });
  const invoiceId = firstInvoice.result.invoice.id;
  assert.equal(firstInvoice.result.invoice.totalMinor, 10_000, "Invoice line items determine the balance.");
  const secondInvoice = await createInvoice({ ...invoiceStore, invoice: invoiceDetails });
  const foreignInvoice = await createInvoice({ ...invoiceStore, tenantId: "org-foreign", invoice: invoiceDetails });
  const voidInvoice = await createInvoice({ ...invoiceStore, invoice: { ...invoiceDetails, status: "void" } });
  const ledgerPayment = async (description: string, amountMinor: number, extras: Record<string, unknown> = {}) =>
    (await addFinanceTransaction({
      ...matchOptions,
      transaction: { description, amountMinor, currency: "USD", category: "Sales income", ...extras },
    })).result.transaction;
  const firstPayment = await ledgerPayment("First partial payment", 4_000, { invoiceMatch: { invoiceId } });
  const secondPayment = await ledgerPayment("Second partial payment", 6_000, { category: "Service income" });
  const overpayment = await ledgerPayment("Too much", 6_001);
  assert.equal(firstPayment.invoiceMatch, undefined, "Manual input cannot choose an invoice match.");
  const receipt = await saveFinanceReceiptReference({
    ...matchOptions, transactionId: firstPayment.id, reference: "Fixture receipt", url: null, expectedReceiptId: null,
  });
  const invoiceBytes = await readFile(firstInvoice.path, "utf8");
  const originalAttach = {
    ...matchOptions, transactionId: firstPayment.id, expectedMatchId: null, invoiceId, requestId: "initial-attach",
  };
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, tenantId: "org-foreign" }), /transaction_not_found/u);
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, invoiceId: foreignInvoice.result.invoice.id }), /invoice_not_found/u);
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, invoiceId: voidInvoice.result.invoice.id }), /invoice_ineligible/u);
  const wrongCurrency = await ledgerPayment("Different currency", 2_000, { currency: "CAD" });
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, transactionId: wrongCurrency.id }), /invoice_currency_mismatch/u);
  const ineligible = await Promise.all([
    ledgerPayment("Refund", -500),
    ledgerPayment("Loan", 500, { category: "Loan" }),
    ledgerPayment("Transfer", 600, { category: "Transfer" }),
    ledgerPayment("Uncategorized inflow", 700, { category: "Uncategorized" }),
    ledgerPayment("Test fixture", 800, { testMode: true }),
    ledgerPayment("Voided fixture", 900),
  ]);
  await voidFinanceTransaction({ ...matchOptions, transactionId: ineligible.at(-1)!.id });
  for (const payment of ineligible) {
    await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, transactionId: payment.id }), /invoice_payment_ineligible/u);
  }
  const beforeMatching = publicFinanceLedger(await getFinanceLedger(matchOptions.tenantId, matchOptions.actor, root));
  const attach = await setFinanceInvoiceMatch(originalAttach);
  assert.ok(attach.result.match);
  assert.equal(attach.result.match.invoiceId, invoiceId);
  assert.equal(attach.result.replayed, false);
  assert.equal(attach.document.audit.at(-1)?.eventType, "transaction_invoice_matched");
  assert.deepEqual(attach.document.transactions.find(row => row.id === firstPayment.id)?.receipt, receipt.result.receipt);
  assert.deepEqual(publicFinanceLedger(attach.document).summary, beforeMatching.summary);
  assert.equal(attach.document.transactions.length, beforeMatching.transactions.length);
  assert.equal(Object.hasOwn(publicFinanceLedger(attach.document), "invoiceMatchRequests"), false);
  const attachRetry = await setFinanceInvoiceMatch(originalAttach);
  assert.equal(attachRetry.result.replayed, true);
  assert.deepEqual(attachRetry.result.match, attach.result.match);
  assert.equal(attachRetry.document.version, attach.document.version);
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, invoiceId: secondInvoice.result.invoice.id }), /invoice_match_request_conflict/u);
  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, invoiceId: secondInvoice.result.invoice.id, requestId: "relink",
    expectedMatchId: attach.result.match.id }), /invoice_match_conflict/u);

  await assert.rejects(setFinanceInvoiceMatch({ ...originalAttach, transactionId: overpayment.id, requestId: "too-much" }), /invoice_payment_exceeds_balance/u);
  const competingPayment = await ledgerPayment("Competing remainder", 6_000);
  const balanceRace = await Promise.allSettled([secondPayment, competingPayment].map(payment =>
    setFinanceInvoiceMatch({ ...originalAttach, transactionId: payment.id, requestId: payment.id })));
  assert.equal(balanceRace.filter(result => result.status === "fulfilled").length, 1, "Concurrent matches share the canonical remaining balance.");
  const raceRejection = balanceRace.find(result => result.status === "rejected");
  assert.match(String(raceRejection?.reason), /invoice_payment_exceeds_balance/u);
  const detach = { ...originalAttach, invoiceId: null, requestId: "detach-original", expectedMatchId: attach.result.match.id };
  const removed = await setFinanceInvoiceMatch(detach);
  assert.equal(removed.result.match, null);
  assert.equal(removed.document.audit.at(-1)?.eventType, "transaction_invoice_unmatched");
  assert.equal(removed.document.audit.at(-1)?.invoiceMatchId, attach.result.match.id);
  assert.deepEqual(removed.document.transactions.find(row => row.id === firstPayment.id)?.receipt, receipt.result.receipt);
  const lateAttach = await setFinanceInvoiceMatch(originalAttach);
  assert.equal(lateAttach.result.replayed, true);
  assert.deepEqual(lateAttach.result.match, attach.result.match);
  assert.equal(lateAttach.document.transactions.find(row => row.id === firstPayment.id)?.invoiceMatch, undefined);
  assert.equal(lateAttach.document.version, removed.document.version);
  const newMatch = await setFinanceInvoiceMatch({ ...originalAttach, requestId: "attach-to-other-invoice", invoiceId: secondInvoice.result.invoice.id });
  assert.ok(newMatch.result.match);
  const lateRemove = await setFinanceInvoiceMatch(detach);
  assert.equal(lateRemove.result.replayed, true);
  assert.equal(lateRemove.result.match, null);
  assert.deepEqual(lateRemove.document.transactions.find(row => row.id === firstPayment.id)?.invoiceMatch, newMatch.result.match);
  await assert.rejects(setFinanceInvoiceMatch({ ...detach, requestId: "new-stale-removal" }), /invoice_match_conflict/u);
  assert.equal(await readFile(firstInvoice.path, "utf8"), invoiceBytes, "Matching must not change invoice bytes or status.");

  console.log(JSON.stringify({
    ok: true,
    product: "Accounting ledger",
    minorUnitArithmetic: true,
    unknownVsZero: true,
    duplicateSuppression: true,
    importIdempotency: true,
    testDataExcluded: true,
    reconciliationPersisted: true,
    voidAuditPreserved: true,
    internationalData: true,
    tenantIsolation: true,
    callerProvenanceIgnored: true,
    serverOwnedAuditMetadata: true,
    historicalReadPreserved: true,
    invoiceMatchesAreScopedAndWhole: true,
    invoiceMatchReplayAndConcurrency: true,
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
