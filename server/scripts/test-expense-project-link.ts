import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import { readChicagoShotsProjectFinances } from "../src/business-workspaces/chicagoshots-project-finances.js";
import {
  addFinanceTransaction, FinanceExpenseError, getCurrentFinanceReceiptFile, getFinanceLedger, importFinanceTransactions, publicFinanceLedger,
  reconcileFinanceTransaction, recordFinanceExpense, saveFinanceReceiptReference, setFinanceExpenseProject, type FinanceTransaction,
  voidFinanceTransaction,
} from "../src/finance/finance-ledger-store.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-expense-project-link-"));
const tenantId = "client-chicagoshots";
const foreignTenant = "other-test-workspace";
const actor = "fixture-owner";
const root = join(temporary, "ledger");
const projectRoot = join(temporary, "projects");
const invoicesRoot = join(temporary, "invoices");
const date = "2025-10-10", asOf = new Date("2025-10-10T18:00:00Z");
const options = { tenantId, actor, root, projectRoot, asOf };
const attachment = Buffer.from("%PDF-1.7\n%%EOF\n");
const failure = (status: number, code: string) => (error: unknown) =>
  error instanceof FinanceExpenseError && error.statusCode === status && error.code === code;
const sawRow = (rows: FinanceTransaction[], id: string) => rows.find(row => row.id === id)!;
const read = () => getFinanceLedger(tenantId, actor, root, { strictScope: true, strictProjectEvidence: true });
const readProject = (projectId: string) => readChicagoShotsProjectFinances({ projectId, ledgerRoot: root, projectsRoot: projectRoot, invoicesRoot });
function request(transactionId: string, projectId: string | null, revision: string | null = null, requestId = randomUUID()) {
  return { ...options, transactionId, input: { tenant_id: tenantId, project_id: projectId, expected_link_revision: revision, request_id: requestId } };
}
function originalFacts(transaction: FinanceTransaction) {
  const { projectId, projectTitle, clientContactId, projectLinkRevision, ...facts } = transaction;
  return facts;
}

try {
  const clientId = randomUUID();
  const firstProject = await createBusinessRecord(tenantId, { kind: "project", title: "Synthetic project A", clientContactId: clientId },
    actor, projectRoot, async (scope, id) => scope === tenantId && id === clientId);
  const secondProject = await createBusinessRecord(tenantId, { kind: "project", title: "Synthetic project B" }, actor, projectRoot);
  const foreignProject = await createBusinessRecord(foreignTenant, { kind: "project", title: "Synthetic foreign project" }, actor, projectRoot);
  const gear = await createBusinessRecord(tenantId, { kind: "gear", title: "Synthetic camera", status: "available" }, actor, projectRoot);
  const base = { date, currency: "USD", account: "Fixture card", category: "Equipment" };
  const created = await importFinanceTransactions({ ...options, idempotencyKey: "fixture-cost-csv",
    sourceName: "fixture.csv", transactions: [
      { ...base, description: "Original equipment import", amountMinor: -1_325, sourceReference: "bank-export-line-2" },
      { ...base, description: "Originally synced fixture", amountMinor: -2_695, sourceReference: "provider-42" },
      { ...base, description: "Transfer fixture", amountMinor: -50_000, category: "tRaNsFeR" },
      { ...base, description: "Owner draw fixture", amountMinor: -80_000, category: "Owner draw" },
      { ...base, description: "Refund fixture", amountMinor: -20_000, category: "Refund" },
      { ...base, description: "Sales correction", amountMinor: -20_000, category: "Sales income" },
      { ...base, description: "Service correction", amountMinor: -20_000, category: "Service income" },
      { ...base, description: "Cash in fixture", amountMinor: 5_100 },
      { ...base, description: "Test fixture", amountMinor: -500, testMode: true },
      { ...base, description: "Voided fixture", amountMinor: -700 },
      { ...base, description: "Future fixture", amountMinor: -85, date: "2025-10-11" },
    ],
  });
  const [importId, providerId, transferId, drawId, refundId, salesId, serviceId, incomeId, testId, voidId, futureId] = created.result.transactionIds;
  await voidFinanceTransaction({ ...options, transactionId: voidId });
  const currentDocument = await read();
  const raw = JSON.parse(await readFile(created.path, "utf8"));
  // The current import API deliberately cannot set provider provenance. This fixture represents an existing provider entry.
  sawRow(raw.transactions, providerId).source = "provider_sync";
  await writeFile(created.path, JSON.stringify(raw), "utf8");
  assert.equal(currentDocument.transactions.length, 11);
  const savedReceipt = await saveFinanceReceiptReference({ ...options, transactionId: importId, expectedReceiptId: null,
    reference: "Original vehicle cost", url: null,
    attachment: { file_name: "Original receipt.pdf", media_type: "application/pdf", content_base64: attachment.toString("base64") },
  });
  assert.ok(savedReceipt.result.receipt);
  await reconcileFinanceTransaction({ ...options, transactionId: importId, status: "reconciled" });
  const original = await read();
  const originalExpense = sawRow(original.transactions, importId);
  const untouched = await readFile(created.path, "utf8");
  const first = request(importId, firstProject.id);
  await assert.rejects(setFinanceExpenseProject({ ...first, input: { ...first.input, tenant_id: foreignTenant } }),
    failure(403, "EXPENSE_PROJECT_LINK_SCOPE"));
  await assert.rejects(setFinanceExpenseProject({ ...first, tenantId: foreignTenant }), failure(403, "EXPENSE_PROJECT_LINK_SCOPE"));
  await assert.rejects(setFinanceExpenseProject({ ...first, input: { ...first.input, amount_minor: 1 } }),
    failure(400, "EXPENSE_PROJECT_LINK_INVALID"));
  await assert.rejects(setFinanceExpenseProject(request(randomUUID(), firstProject.id)), failure(404, "EXPENSE_TRANSACTION_NOT_FOUND"));
  await assert.rejects(setFinanceExpenseProject(request(importId, foreignProject.id)), failure(404, "EXPENSE_PROJECT_NOT_FOUND"));
  await assert.rejects(setFinanceExpenseProject(request(importId, gear.id)), failure(404, "EXPENSE_PROJECT_NOT_FOUND"));
  for (const id of [transferId, drawId, refundId, salesId, serviceId, incomeId, testId, voidId, futureId]) {
    await assert.rejects(setFinanceExpenseProject(request(id, firstProject.id)), failure(409, "EXPENSE_PROJECT_LINK_INELIGIBLE"));
  }
  assert.equal(await readFile(created.path, "utf8"), untouched);

  const linked = await Promise.all(Array.from({ length: 5 }, () => setFinanceExpenseProject(first)));
  assert.equal(linked.filter(result => !result.replayed).length, 1);
  assert.equal(new Set(linked.map(result => result.revision)).size, 1);
  const firstRevision = linked[0].revision;
  assert.ok(firstRevision);
  assert.equal(linked[0].projectId, firstProject.id);
  const linkedExpense = sawRow(linked[0].document.transactions, importId);
  assert.equal(linkedExpense.projectId, firstProject.id);
  assert.equal(linkedExpense.projectTitle, firstProject.title);
  assert.equal(linkedExpense.clientContactId, clientId);
  assert.equal(linkedExpense.projectLinkRevision, firstRevision);
  assert.deepEqual(originalFacts(linkedExpense), originalFacts(originalExpense));
  assert.deepEqual(linked[0].document.importBatches, original.importBatches);
  assert.deepEqual(linked[0].document.transactions.filter(row => row.id !== importId), original.transactions.filter(row => row.id !== importId));
  assert.equal(Object.hasOwn(publicFinanceLedger(linked[0].document), "projectLinkRequests"), false);
  const audit = linked[0].document.audit.filter(row => row.eventType === "transaction_project_link_changed");
  assert.deepEqual(audit.map(row => [row.transactionId, row.previousProjectId, row.projectId]), [[importId, null, firstProject.id]]);
  assert.deepEqual((await getCurrentFinanceReceiptFile({ ...options, transactionId: importId, receiptId: linkedExpense.receipt!.id })).bytes, attachment);
  const firstView = (await readProject(firstProject.id))!;
  assert.equal(firstView.currency_totals[0].expenses_minor, 1_325);
  assert.equal(firstView.expenses!.items[0].id, importId);
  assert.equal(firstView.expenses!.items[0].receipt!.id, linkedExpense.receipt!.id);

  const mismatchedClientId = randomUUID();
  const conflictedLedger = JSON.parse(await readFile(created.path, "utf8"));
  sawRow(conflictedLedger.transactions, importId).clientContactId = mismatchedClientId;
  await writeFile(created.path, JSON.stringify(conflictedLedger), "utf8");
  const conflictedView = await readProject(firstProject.id);
  assert.equal(conflictedView?.expenses, null, "A wrong expense client link is withheld until repaired.");
  assert.deepEqual(conflictedView?.client_link_conflicts, { invoices: false, expenses: true });
  const repaired = await setFinanceExpenseProject(request(importId, firstProject.id, firstRevision));
  const repairedExpense = sawRow(repaired.document.transactions, importId);
  assert.equal(repaired.projectId, firstProject.id);
  assert.notEqual(repaired.revision, firstRevision, "Reaffirming the current project repairs the client link with a new revision.");
  assert.equal(repairedExpense.clientContactId, clientId);
  assert.equal(repairedExpense.projectLinkRevision, repaired.revision);
  assert.deepEqual(originalFacts(repairedExpense), originalFacts(originalExpense));
  assert.equal((await readProject(firstProject.id))!.expenses!.items[0].id, importId,
    "The repaired expense returns to the exact project's verified expense list.");
  const repairAudit = repaired.document.audit.filter(row => row.eventType === "transaction_project_link_changed").at(-1)!;
  assert.equal(repairAudit.summary, "Reconciled recorded expense to its saved project and client.");
  assert.equal(repairAudit.previousClientContactId, mismatchedClientId);
  assert.equal(repairAudit.clientContactId, clientId);

  await assert.rejects(setFinanceExpenseProject({ ...first, input: { ...first.input, project_id: secondProject.id } }),
    failure(409, "EXPENSE_PROJECT_LINK_RETRY_CONFLICT"));
  const reassign = request(importId, secondProject.id, repaired.revision);
  const raced = await Promise.allSettled([setFinanceExpenseProject(reassign), setFinanceExpenseProject(request(importId, null, firstRevision))]);
  assert.equal(raced[0].status, "fulfilled");
  assert.equal(raced[1].status, "rejected");
  if (raced[0].status !== "fulfilled" || raced[1].status !== "rejected") throw new Error("Expected one winning update.");
  assert.ok(failure(409, "EXPENSE_PROJECT_LINK_CONFLICT")(raced[1].reason));
  const secondRevision = raced[0].value.revision;
  assert.ok(secondRevision);
  const moved = sawRow(raced[0].value.document.transactions, importId);
  assert.equal(moved.projectTitle, secondProject.title);
  assert.equal(moved.clientContactId, undefined);
  assert.deepEqual(originalFacts(moved), originalFacts(originalExpense));
  assert.equal((await readProject(firstProject.id))!.expenses!.count, 0);
  assert.equal((await readProject(secondProject.id))!.currency_totals[0].expenses_minor, 1_325);

  const removed = await setFinanceExpenseProject(request(importId, null, secondRevision));
  const unlinked = sawRow(removed.document.transactions, importId);
  assert.ok(unlinked.projectLinkRevision);
  assert.notEqual(unlinked.projectLinkRevision, firstRevision);
  assert.notEqual(unlinked.projectLinkRevision, secondRevision);
  assert.equal(unlinked.projectId, undefined);
  assert.equal(unlinked.projectTitle, undefined);
  assert.equal(unlinked.clientContactId, undefined);
  assert.deepEqual(originalFacts(unlinked), originalFacts(originalExpense));
  assert.equal((await readProject(secondProject.id))!.expenses!.count, 0);
  await assert.rejects(setFinanceExpenseProject(request(importId, firstProject.id)), failure(409, "EXPENSE_PROJECT_LINK_CONFLICT"));

  const untouchedAfterUnlink = await readFile(created.path, "utf8");
  const replayed = await setFinanceExpenseProject(first);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.projectId, firstProject.id);
  assert.equal(replayed.revision, firstRevision);
  assert.equal(sawRow(replayed.document.transactions, importId).projectId, undefined);
  assert.equal(await readFile(created.path, "utf8"), untouchedAfterUnlink);

  const providerOriginal = sawRow((await read()).transactions, providerId);
  const providerRequest = request(providerId, firstProject.id);
  const fromProvider = await setFinanceExpenseProject(providerRequest);
  const providerLinked = sawRow(fromProvider.document.transactions, providerId);
  assert.equal(providerLinked.source, "provider_sync");
  assert.deepEqual(originalFacts(providerLinked), originalFacts(providerOriginal));
  assert.equal((await readProject(firstProject.id))!.currency_totals[0].expenses_minor, 2_695);

  const legacy = JSON.parse(await readFile(created.path, "utf8"));
  for (const id of [transferId, futureId]) {
    Object.assign(sawRow(legacy.transactions, id), { projectId: firstProject.id, projectTitle: firstProject.title, clientContactId: clientId });
  }
  await writeFile(created.path, JSON.stringify(legacy), "utf8");
  for (const id of [transferId, futureId]) {
    const result = await setFinanceExpenseProject(request(id, null));
    assert.equal(sawRow(result.document.transactions, id).projectId, undefined);
    assert.ok(sawRow(result.document.transactions, id).projectLinkRevision);
  }
  await assert.rejects(recordFinanceExpense({ ...options, input: { tenant_id: tenantId, description: "Bad transfer link",
    request_id: randomUUID(), amount_minor: 200, project_id: firstProject.id, spent_on: date, currency: "USD", category: "Transfer" } }),
    failure(409, "EXPENSE_PROJECT_LINK_INELIGIBLE"));

  const manual = await addFinanceTransaction({ ...options, transaction: { ...base, description: "Manual historic cost", amountMinor: -17 } });
  const manualLinked = await setFinanceExpenseProject(request(manual.result.transaction.id, firstProject.id));
  assert.equal(sawRow(manualLinked.document.transactions, manual.result.transaction.id).source, "manual");
  await voidFinanceTransaction({ ...options, transactionId: providerId });
  await assert.rejects(setFinanceExpenseProject(request(providerId, null, fromProvider.revision)),
    failure(409, "EXPENSE_PROJECT_LINK_INELIGIBLE"));
  const replayAfterVoid = await setFinanceExpenseProject(providerRequest);
  assert.equal(replayAfterVoid.replayed, true);
  assert.equal(replayAfterVoid.revision, fromProvider.revision);
  assert.ok(sawRow(replayAfterVoid.document.transactions, providerId).voidedAt);
  assert.equal((await readProject(firstProject.id))!.currency_totals[0].expenses_minor, 17);

  const corrupt = JSON.parse(await readFile(created.path, "utf8"));
  sawRow(corrupt.transactions, transferId).date = "corrupt legacy date";
  const corruptText = JSON.stringify(corrupt);
  await writeFile(created.path, corruptText, "utf8");
  await assert.rejects(setFinanceExpenseProject(request(transferId, firstProject.id, sawRow(corrupt.transactions, transferId).projectLinkRevision!)),
    /expense_project_transaction_evidence_invalid/);
  assert.equal(await readFile(created.path, "utf8"), corruptText);
  console.log("PASS scoped project expense links, imported/provider preservation, receipts, exact retry, revisions, and refreshed job totals.");
} finally {
  assert.ok(temporary.startsWith(resolve(tmpdir()) + (process.platform === "win32" ? "\\" : "/")));
  await rm(temporary, { recursive: true, force: true });
}
