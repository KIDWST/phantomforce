import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import {
  addFinanceTransaction, FinanceExpenseError, getCurrentFinanceReceiptFile, getFinanceLedger, importFinanceTransactions, publicFinanceLedger,
  recordFinanceExpense, saveFinanceReceiptReference, voidFinanceTransaction,
} from "../src/finance/finance-ledger-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-record-expense-"));
const tenantId = "client-chicagoshots";
const otherTenantId = "fixture-other-business";
const actor = "fixture-owner";
const root = join(temporary, "ledger");
const projectRoot = join(temporary, "projects");
const asOf = new Date("2030-04-05T04:50:00Z");
const options = { tenantId, actor, root, projectRoot, asOf };
const pdf = Buffer.from("%PDF-1.7\n%%EOF\n");
const failed = (status: number, code: string) => (error: unknown) =>
  error instanceof FinanceExpenseError && error.statusCode === status && error.code === code;

try {
  const clientContactId = randomUUID();
  const project = await createBusinessRecord(tenantId, {
    kind: "project", status: "complete", title: "Fixture tournament coverage", completedOn: "2030-04-04", clientContactId,
  }, actor, projectRoot, async (scope, contact) => scope === tenantId && contact === clientContactId, { asOf });
  const wrongRecord = await createBusinessRecord(tenantId, { kind: "gear", status: "available", title: "Fixture tripod" }, actor, projectRoot);
  const foreignProject = await createBusinessRecord(otherTenantId, { kind: "project", title: "Foreign fixture project" }, actor, projectRoot);
  const attachment = { file_name: "Parking receipt.pdf", media_type: "application/pdf", content_base64: pdf.toString("base64") };
  const body = {
    tenant_id: tenantId, request_id: randomUUID(), spent_on: "2030-04-04", description: "  Venue parking ",
    amount_minor: 1_025, currency: "USD", category: "Travel", account: "  Business  card ", project_id: project.id, attachment,
  };
  const request = { ...options, input: body };
  const invalid = { ...body, request_id: randomUUID() };
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, tenant_id: undefined } }), failed(400, "EXPENSE_INPUT_INVALID"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, tenant_id: otherTenantId } }), failed(403, "EXPENSE_SCOPE"));
  await assert.rejects(recordFinanceExpense({ ...options, tenantId: "fixture-edge-", input: { ...invalid, tenant_id: "fixture-edge-" } }), failed(403, "EXPENSE_SCOPE"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, amount_minor: -1025 } }), failed(400, "EXPENSE_INPUT_INVALID"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, spent_on: "2030-02-31" } }), failed(400, "EXPENSE_INPUT_INVALID"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, spent_on: "2030-04-05" } }), failed(400, "EXPENSE_DATE_FUTURE"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, client_contact_id: clientContactId } }), failed(400, "EXPENSE_INPUT_INVALID"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, project_id: foreignProject.id } }), failed(404, "EXPENSE_PROJECT_NOT_FOUND"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, project_id: wrongRecord.id } }), failed(404, "EXPENSE_PROJECT_NOT_FOUND"));
  await assert.rejects(recordFinanceExpense({ ...options, input: { ...invalid, attachment: { ...attachment, content_base64: "cG5n" } } }),
    failed(400, "EXPENSE_ATTACHMENT_INVALID"));
  assert.equal((await getFinanceLedger(tenantId, actor, root)).transactions.length, 0);

  const attempts = await Promise.all(Array.from({ length: 5 }, () => recordFinanceExpense(request)));
  assert.equal(attempts.filter(result => !result.replayed).length, 1);
  assert.ok(attempts.every(result => result.transactionId === attempts[0].transactionId));
  assert.equal(attempts[0].document.transactions.length, 1);
  const saved = (await getFinanceLedger(tenantId, actor, root)).transactions[0];
  assert.equal(saved.id, attempts[0].transactionId);
  assert.equal(saved.tenantId, tenantId);
  assert.equal(saved.amountMinor, -body.amount_minor);
  assert.equal(saved.description, "Venue parking");
  assert.equal(saved.category, "Travel");
  assert.equal(saved.account, "Business card");
  assert.equal(saved.projectId, project.id);
  assert.equal(saved.projectTitle, project.title);
  assert.equal(saved.clientContactId, clientContactId);
  assert.equal(saved.receipt?.reference, attachment.file_name);
  assert.deepEqual((await getCurrentFinanceReceiptFile({ ...options, transactionId: saved.id, receiptId: saved.receipt!.id })).bytes, pdf);
  await assert.rejects(getCurrentFinanceReceiptFile({ ...options, tenantId: otherTenantId, transactionId: saved.id, receiptId: saved.receipt!.id }));
  assert.equal(Object.hasOwn(publicFinanceLedger(attempts[0].document), "expenseRequests"), false);
  await assert.rejects(recordFinanceExpense({ ...request, input: { ...body, category: "Meals" } }), failed(409, "EXPENSE_RETRY_CONFLICT"));
  await assert.rejects(recordFinanceExpense({ ...request, input: { ...body, project_id: null } }), failed(409, "EXPENSE_RETRY_CONFLICT"));
  await assert.rejects(recordFinanceExpense({ ...request, input: { ...body, attachment: null } }), failed(409, "EXPENSE_RETRY_CONFLICT"));

  const replaceReceipt = await saveFinanceReceiptReference({
    ...options, transactionId: saved.id, expectedReceiptId: saved.receipt!.id, reference: "Revised reference", url: null, attachment: null,
  });
  await updateBusinessRecord(tenantId, project.id, { title: "Updated project title" }, actor, projectRoot, async () => true);
  const voided = await voidFinanceTransaction({ ...options, transactionId: saved.id });
  const beforeRetry = await readFile(voided.path);
  const replayed = await recordFinanceExpense(request);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.transactionId, saved.id);
  assert.ok(replayed.document.transactions[0].voidedAt);
  assert.deepEqual(replayed.document.transactions[0].receipt, replaceReceipt.result.receipt);
  assert.equal(replayed.document.transactions[0].projectTitle, project.title);
  assert.deepEqual(await readFile(voided.path), beforeRetry);

  const separate = await recordFinanceExpense({ ...request, input: { ...body, request_id: randomUUID() } });
  assert.notEqual(separate.transactionId, saved.id);
  assert.equal(separate.document.transactions[0].projectTitle, "Updated project title");
  const unattached = { ...body, tenant_id: otherTenantId, project_id: null, attachment: null, account: "", receipt_reference: "Vendor memo" };
  const other = await recordFinanceExpense({ ...options, tenantId: otherTenantId, input: unattached });
  assert.equal(other.replayed, false, "The same key in another workspace stays independent.");
  assert.equal(other.document.transactions[0].account, "Manual ledger");
  assert.equal(other.document.transactions[0].receipt?.reference, "Vendor memo");
  assert.equal(other.document.transactions[0].projectId, undefined);

  const legacy = await addFinanceTransaction({ ...options, transaction: {
    date: body.spent_on, amountMinor: -body.amount_minor, description: "Venue parking", category: body.category, account: "Business card",
    receipt: saved.receipt, projectId: project.id, projectTitle: project.title, clientContactId,
  } });
  assert.equal(legacy.result.created, true, "The expense request does not deduplicate legacy records.");
  assert.equal(legacy.result.transaction.projectId, undefined, "Caller cannot write project metadata via the legacy route.");
  assert.equal(legacy.result.transaction.receipt, undefined, "Caller cannot write receipt metadata via the legacy route.");

  const nearCapacity = { ...legacy.document, transactions: [
    ...Array.from({ length: 10_000 - legacy.document.transactions.length }, () => ({ ...legacy.result.transaction, id: randomUUID() })),
    ...legacy.document.transactions,
  ] };
  const fullLedger = JSON.stringify(nearCapacity);
  await writeFile(legacy.path, fullLedger);
  const newTransaction = { date: body.spent_on, amountMinor: -486, description: "Separate expense" };
  await assert.rejects(addFinanceTransaction({ ...options, transaction: newTransaction }), failed(409, "EXPENSE_LEDGER_CAPACITY"));
  await assert.rejects(importFinanceTransactions({ ...options, idempotencyKey: randomUUID(), sourceName: "Fixture CSV", transactions: [newTransaction] }),
    failed(409, "EXPENSE_LEDGER_CAPACITY"));
  assert.equal(await readFile(legacy.path, "utf8"), fullLedger, "At capacity, legacy writes preserve original expense evidence.");
  assert.equal((await recordFinanceExpense(request)).transactionId, saved.id, "A full ledger still acknowledges a recorded expense.");

  const blocked = join(temporary, "blocked-file-storage");
  await mkdir(blocked);
  await writeFile(join(blocked, "receipt-attachments"), "not a storage directory");
  await assert.rejects(recordFinanceExpense({ ...request, root: blocked }));
  assert.deepEqual((await getFinanceLedger(tenantId, actor, blocked)).transactions, []);
  console.log("PASS expenses, workspace and project evidence, private receipts, concurrent retry, and legacy preservation.");
} finally {
  if (dirname(resolve(temporary)) === base) await rm(temporary, { recursive: true, force: true });
}
