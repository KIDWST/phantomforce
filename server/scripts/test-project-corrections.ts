import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createBusinessRecord, listBusinessRecords, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { getFinanceLedger, recordFinanceExpense, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, setInvoiceStatus, withInvoiceStoreLock } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-project-corrections-"));
const projectsRoot = join(temporary, "projects");
const ledgerRoot = join(temporary, "ledger");
const invoicesRoot = join(temporary, "invoices");
const tenantId = "client-chicagoshots";
const otherTenant = "gridiron-queens";
const actor = "fixture-owner";
const clientA = randomUUID();
const clientB = randomUUID();
const today = "2025-04-04";
const tomorrow = "2025-04-05";
const asOf = new Date("2025-04-05T04:50:00Z");
const tomorrowAsOf = new Date("2025-04-05T05:05:00Z");
const roots = { ledgerRoot, invoicesRoot, asOf };
const lookup = async (scope: string, client: string) => scope === tenantId && [clientA, clientB].includes(client);
const create = (input: unknown, time = asOf) => createBusinessRecord(tenantId, input, actor, projectsRoot, lookup, { asOf: time });
const correct = (id: string, patch: unknown, time = asOf) =>
  updateBusinessRecord(tenantId, id, patch, actor, projectsRoot, lookup, { ...roots, asOf: time });
const project = async (id: string) => (await listBusinessRecords(tenantId, projectsRoot)).find(row => row.id === id);
const rejected = (code: string, status: number) => (error: unknown) => error instanceof Error
  && "code" in error && error.code === code && "statusCode" in error && error.statusCode === status;
const badDate = rejected("PROJECT_COMPLETION_DATE_INVALID", 400);
const conflict = rejected("PROJECT_CLIENT_FINANCE_CONFLICT", 409);
const unavailable = rejected("PROJECT_CLIENT_FINANCE_UNAVAILABLE", 503);

async function expense(projectId: string, description: string) {
  return recordFinanceExpense({ tenantId, actor, root: ledgerRoot, projectRoot: projectsRoot, asOf, input: {
    tenant_id: tenantId, request_id: randomUUID(), spent_on: today, amount_minor: 12_500, description,
    currency: "USD", category: "Equipment", project_id: projectId,
    attachment: {
      file_name: "fixture-receipt.pdf", media_type: "application/pdf",
      content_base64: Buffer.from("%PDF-1.7\n%%EOF\n").toString("base64"),
    },
  } });
}

try {
  await assert.rejects(create({ kind: "project", title: "Invalid initial stage", status: "production", completedOn: today }), badDate);
  await assert.rejects(create({ kind: "project", title: "Invalid future date", status: "complete", completedOn: tomorrow }), badDate);
  const initial = await create({ kind: "project", title: "Normal project", status: "production" });
  await assert.rejects(correct(initial.id, { expectedVersion: 1, completedOn: today }), badDate);
  await assert.rejects(correct(initial.id, { expectedVersion: 1, status: "complete" }), badDate);
  await assert.rejects(correct(initial.id, { expectedVersion: 1, status: "complete", completedOn: tomorrow }), badDate);
  assert.deepEqual(await project(initial.id), initial);
  const complete = await correct(initial.id, { expectedVersion: 1, status: "complete", completedOn: today });
  assert.equal(complete.completedOn, today);
  await assert.rejects(correct(initial.id, { expectedVersion: 2, completedOn: null }), badDate);
  const reopened = await correct(initial.id, { expectedVersion: 2, status: "production" });
  assert.equal(reopened.completedOn, today);
  await assert.rejects(correct(initial.id, { expectedVersion: 3, status: "complete" }), badDate);
  const historicCorrection = await correct(initial.id, { expectedVersion: 3, completedOn: "2025-04-03" });
  assert.equal(historicCorrection.completedOn, "2025-04-03");
  const removed = await correct(initial.id, { expectedVersion: 4, completedOn: null });
  assert.equal(removed.completedOn, null);
  const final = await correct(initial.id, { expectedVersion: 5, status: "complete", completedOn: tomorrow }, tomorrowAsOf);
  assert.equal(final.completedOn, tomorrow);
  const legacy = await create({ kind: "project", title: "Legacy known complete", status: "complete" });
  assert.equal((await correct(legacy.id, { expectedVersion: 1, notes: "Legacy notes" })).completedOn, undefined);
  // A date recorded the next day is a future legacy value relative to the earlier checkout clock.
  assert.equal((await correct(initial.id, { expectedVersion: 6, notes: "Clock-tolerant edit", completedOn: tomorrow })).completedOn, tomorrow);
  // The correction policy belongs only to the private ChicagoShots project workflow.
  const independent = await createBusinessRecord(otherTenant, {
    kind: "project", title: "Other business", status: "production", completedOn: tomorrow,
  }, actor, projectsRoot);
  assert.equal(independent.completedOn, tomorrow);

  const costProject = await create({ kind: "project", title: "Client A cost project", clientContactId: clientA });
  const cost = await expense(costProject.id, "Already incurred rental");
  const ledgerPath = join(ledgerRoot, tenantId + ".json");
  const storedCost = await readFile(ledgerPath);
  await assert.rejects(correct(costProject.id, { expectedVersion: 1, clientContactId: clientB }), conflict);
  await assert.rejects(correct(costProject.id, { expectedVersion: 1, clientContactId: null }), conflict);
  assert.deepEqual(await project(costProject.id), costProject);
  assert.deepEqual(await readFile(ledgerPath), storedCost);

  const untouchedIdentity = await updateBusinessRecord(tenantId, costProject.id, {
    expectedVersion: 1, clientContactId: clientA, notes: "New notes with the same archival identity",
  }, actor, projectsRoot, async () => { throw new Error("CRM fixture should not be queried"); }, roots);
  assert.equal(untouchedIdentity.clientContactId, clientA);
  assert.deepEqual(await readFile(ledgerPath), storedCost);

  const invoiceProject = await create({ kind: "project", title: "Imported billing history" });
  const freeform = await createInvoice({ tenantId, actor, root: invoicesRoot, invoice: {
    clientName: "Original fixture billing snapshot", issueDate: today, dueDate: tomorrow,
    lineItems: [{ description: "Synthetic video edit", quantity: 1, unitPriceMinor: 9_500 }],
  } });
  const invoiceDocument = JSON.parse(await readFile(freeform.path, "utf8"));
  // Model an older finance file whose valid invoice predates a saved project/client link.
  const invoiceRow = invoiceDocument.invoices[0];
  invoiceRow.projectId = invoiceProject.id;
  await writeFile(freeform.path, JSON.stringify(invoiceDocument), "utf8");
  const invoiceProjectAssigned = await correct(invoiceProject.id, { expectedVersion: 1, clientContactId: clientB });
  assert.equal(invoiceProjectAssigned.clientContactId, clientB);

  const invoiceEntered = Promise.withResolvers<void>();
  const finishInvoice = Promise.withResolvers<void>();
  const savedLegacyInvoice = withInvoiceStoreLock(tenantId, async () => {
    invoiceEntered.resolve();
    await finishInvoice.promise;
    // Hold the same lock as createInvoice while committing its previously verified snapshot.
    invoiceRow.clientContactId = clientA;
    await writeFile(freeform.path, JSON.stringify(invoiceDocument), "utf8");
  });
  await invoiceEntered.promise;
  const racedInvoiceRelink = correct(invoiceProject.id, { expectedVersion: 2, clientContactId: null });
  const rejectedRace = assert.rejects(racedInvoiceRelink, conflict);
  finishInvoice.resolve();
  await Promise.all([savedLegacyInvoice, rejectedRace]);
  const invoiceBytes = await readFile(freeform.path);
  assert.equal((await project(invoiceProject.id))?.clientContactId, clientB);
  await assert.rejects(correct(invoiceProject.id, { expectedVersion: 2, clientContactId: null }), conflict);
  const repaired = await correct(invoiceProject.id, { expectedVersion: 2, clientContactId: clientA });
  assert.equal(repaired.clientContactId, clientA, "Can repair an older mismatch to the existing invoice client");
  assert.deepEqual(await readFile(freeform.path), invoiceBytes);
  await setInvoiceStatus({ tenantId, actor, root: invoicesRoot, invoiceId: invoiceRow.id, status: "void" });
  const changedAfterVoid = await correct(invoiceProject.id, { expectedVersion: 3, clientContactId: clientB });
  assert.equal(changedAfterVoid.clientContactId, clientB);

  await writeFile(freeform.path, "invalid saved fixture data", "utf8");
  await assert.rejects(correct(invoiceProject.id, { expectedVersion: 4, clientContactId: clientA }), unavailable);
  const independentEdit = await correct(invoiceProject.id, { expectedVersion: 4, title: "Title correction while billing is unavailable" });
  assert.equal(independentEdit.clientContactId, clientB);

  // Restore a verified source so the other direction of the finance lock can be tested.
  await writeFile(freeform.path, invoiceBytes);
  await voidFinanceTransaction({ tenantId, actor, transactionId: cost.transactionId, root: ledgerRoot });
  const moved = await correct(costProject.id, { expectedVersion: 2, clientContactId: clientB });
  assert.equal(moved.clientContactId, clientB);

  const raceProject = await create({ kind: "project", title: "Cost capture after client assignment", clientContactId: clientA });
  const lookupEntered = Promise.withResolvers<void>();
  const finishLookup = Promise.withResolvers<void>();
  const update = updateBusinessRecord(tenantId, raceProject.id, { expectedVersion: 1, clientContactId: clientB },
    actor, projectsRoot, async () => {
      lookupEntered.resolve();
      await finishLookup.promise;
      return true;
    }, roots);
  await lookupEntered.promise;
  const ledgerSave = expense(raceProject.id, "Expense arriving during client correction");
  finishLookup.resolve();
  const [winner, received] = await Promise.all([update, ledgerSave]);
  assert.equal(winner.clientContactId, clientB);
  const ledger = await getFinanceLedger(tenantId, actor, ledgerRoot, { strictScope: true });
  assert.equal(ledger.transactions.find(row => row.id === received.transactionId)?.clientContactId, clientB);

  const recordsFile = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
  const projectBytes = await readFile(recordsFile);
  await assert.rejects(correct(raceProject.id, { expectedVersion: 1, clientContactId: clientA }), rejected("BUSINESS_RECORD_CONFLICT", 409));
  assert.deepEqual(await readFile(recordsFile), projectBytes);
  console.log("PASS project correction contracts for dates, verified financial identity, preserved evidence, and serialized updates.");
} finally {
  if (dirname(temporary) === base && basename(temporary).startsWith("pf-project-corrections-")) {
    await rm(temporary, { recursive: true, force: true });
  }
}
