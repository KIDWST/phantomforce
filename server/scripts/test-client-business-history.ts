import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, updateBusinessRecord, type BusinessRecord } from "../src/business-workspaces/business-records.js";
import { readClientBusinessHistory } from "../src/business-workspaces/client-business-history.js";
import { addFinanceTransaction, recordFinanceExpense, saveFinanceReceiptReference, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-client-history-"));
const tenantId = "client-chicagoshots";
const actor = "history-fixture";
const contactId = randomUUID();
const otherContactId = randomUUID();
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const asOf = new Date("2030-04-05T04:50:00Z");
const read = (relatedContactIds?: string[]) => readClientBusinessHistory({ tenantId, contactId, relatedContactIds, projectsRoot, invoicesRoot, ledgerRoot, asOf });
const delivery = (projectId: string, title: string, status: string, deliveredOn?: string, time = asOf, notes?: string) =>
  createBusinessRecord(tenantId, { kind: "delivery", title, status, deliveredOn, projectId, requestId: randomUUID(), due: "2030-04-04", notes },
    actor, projectsRoot, undefined, { asOf: time });
const deliverySummary = ({ id, projectId, title, deliveredOn }: BusinessRecord) => ({ id, projectId, title, deliveredOn });

try {
  const fullCoverage = { invoices: true, payments: true, costs: true };
  const emptyDeliveries = { count: 0, items: [] };
  assert.deepEqual(await read(), {
    projects: [], deliveries: emptyDeliveries, invoices: [], finance: { through: "2030-04-04", coverage: fullCoverage, totals: [] },
  });
  const project = await createBusinessRecord(tenantId, {
    kind: "project", title: "Spring production", status: "complete", customer: "Same client", clientContactId: contactId,
    due: "2030-04-03", completedOn: "2030-04-04", notes: "PRIVATE_NOTES",
  }, actor, projectsRoot, async () => true, { asOf });
  // Reopen after the completed date, then read this fixture at an earlier report cutoff.
  const laterAsOf = new Date("2030-04-05T05:10:00Z");
  const future = await createBusinessRecord(tenantId, {
    kind: "project", title: "Future completion", status: "complete", clientContactId: contactId,
    due: "2030-04-09", completedOn: "2030-04-05",
  }, actor, projectsRoot, async () => true, { asOf: laterAsOf });
  await updateBusinessRecord(tenantId, future.id, { expectedVersion: future.version, status: "production" },
    actor, projectsRoot, undefined, { asOf: laterAsOf });
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Next production", status: "production", clientContactId: contactId, due: "2030-04-06",
  }, actor, projectsRoot, async () => true);
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Undated production", status: "briefing", clientContactId: contactId,
  }, actor, projectsRoot, async () => true);
  await createBusinessRecord(tenantId, {
    kind: "project", title: "Previous production", status: "complete", clientContactId: contactId, completedOn: "2030-03-27",
  }, actor, projectsRoot, async () => true, { asOf });
  const legacyProject = await createBusinessRecord(tenantId, {
    kind: "project", title: "LEGACY_NAME_ONLY", status: "complete", customer: "Same client",
  }, actor, projectsRoot);
  const wrongClientProject = await createBusinessRecord(tenantId, {
    kind: "project", title: "PRIVATE_SAME_NAME_WRONG_CLIENT", status: "production", customer: "Same client", clientContactId: otherContactId,
  }, actor, projectsRoot, async () => true);
  const wrongTenantProject = await createBusinessRecord("gridiron-queens", {
    kind: "project", title: "PRIVATE_WRONG_TENANT_PROJECT", clientContactId: contactId,
  }, actor, projectsRoot, async () => true);
  const [recentDelivery, tiedDelivery, olderDelivery, shipped] = await Promise.all([
    delivery(project.id, "Edited photo gallery", " COMPLETE ", "2030-04-04", asOf, "PRIVATE_DELIVERY_NOTES"),
    delivery(future.id, "Highlight video", "complete", "2030-04-04"),
    delivery(project.id, "Original footage", "complete", "2030-03-29"),
    delivery(project.id, "PRIVATE_REOPENED_DELIVERY", "complete", "2030-04-03"),
  ]);
  const reopenedDelivery = await updateBusinessRecord(tenantId, shipped.id, { expectedVersion: shipped.version, status: "review" },
    actor, projectsRoot, undefined, { asOf });
  assert.equal(reopenedDelivery.deliveredOn, "2030-04-03");
  await Promise.all([
    delivery(project.id, "PRIVATE_FUTURE_DELIVERY", "complete", "2030-04-05", laterAsOf),
    delivery(project.id, "PRIVATE_PENDING_DELIVERY", "ready"),
    delivery(legacyProject.id, "PRIVATE_NAME_ONLY_DELIVERY", "complete", "2030-04-04"),
    delivery(wrongClientProject.id, "PRIVATE_WRONG_CLIENT_DELIVERY", "complete", "2030-04-04"),
    createBusinessRecord(tenantId, { kind: "delivery", title: "PRIVATE_LEGACY_DELIVERY", status: "complete", due: "2030-04-04" }, actor, projectsRoot),
  ]);

  const invoice = { clientName: "Same client", issueDate: "2030-04-02", dueDate: "2030-04-30",
    lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: 25_000 }], currency: "USD" };
  const [first, second, legacy] = await Promise.all([
    createInvoice({ ...invoiceScope, invoice }),
    createInvoice({ ...invoiceScope, invoice: { ...invoice, status: "paid" } }),
    createInvoice({ ...invoiceScope, invoice: { ...invoice, clientEmail: "private-legacy@example.test" } }),
  ]);
  const sent = (currency: string, amountMinor: number, dates = {}) => ({
    ...invoice, ...dates, currency, status: "sent",
    lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: amountMinor }],
  });
  const [projectLegacy, projectDirect, otherClientInvoice, futureIssuance, futureLegacy] = await Promise.all([
    createInvoice({ ...invoiceScope, invoice: sent("CAD", 8_000) }),
    createInvoice({ ...invoiceScope, invoice: sent("CAD", 11_000) }),
    createInvoice({ ...invoiceScope, invoice: sent("CAD", 75_000) }),
    createInvoice({ ...invoiceScope, invoice: sent("USD", 70_000) }),
    createInvoice({ ...invoiceScope, invoice: sent("USD", 65_000, { issueDate: "2030-04-05" }) }),
  ]);
  const projectLegacyId = projectLegacy.result.invoice.id;
  const projectDirectId = projectDirect.result.invoice.id;
  const otherClientInvoiceId = otherClientInvoice.result.invoice.id;
  const invoiceId = first.result.invoice.id;
  const paidId = second.result.invoice.id;
  const invoiceFile = first.path;
  const stored = JSON.parse(await readFile(invoiceFile, "utf8"));
  // Link existing synthetic rows in this isolated store without a client database dependency.
  for (const row of stored.invoices) {
    if (row.id !== legacy.result.invoice.id && row.id !== projectLegacyId) row.clientContactId = contactId;
    if ([projectLegacyId, projectDirectId, otherClientInvoiceId].includes(row.id)) row.projectId = project.id;
    if (row.id === otherClientInvoiceId) row.clientContactId = otherContactId;
    if (row.id === projectDirectId) row.issuedOn = "2030-04-03";
    if (row.id === futureIssuance.result.invoice.id) row.issuedOn = "2030-04-05";
  }
  await writeFile(invoiceFile, JSON.stringify(stored), "utf8");

  async function match(description: string, amountMinor: number, date: string, target = invoiceId, currency = "USD") {
    const result = await addFinanceTransaction({ ...ledgerScope,
      transaction: { description, amountMinor, date, currency, category: "Sales income" },
    });
    const transactionId = result.result.transaction.id;
    await setFinanceInvoiceMatch({ ...ledgerScope, transactionId, invoiceId: target, invoiceRoot: invoicesRoot, expectedMatchId: null });
    return transactionId;
  }
  const paymentId = await match("PRIVATE_DESCRIPTION", 10_000, "2030-04-04");
  const savedReceipt = await saveFinanceReceiptReference({
    ...ledgerScope, transactionId: paymentId, expectedReceiptId: null, reference: "Studio receipt", url: "https://example.test/receipt",
    attachment: { file_name: "Studio receipt.pdf", media_type: "application/pdf",
      content_base64: Buffer.from("%PDF-1.7\n%%EOF\n").toString("base64") },
  });
  await match("Future payment", 2_000, "2030-04-05");
  const voidedPayment = await match("Voided payment", 1_000, "2030-04-04");
  const ledger = await voidFinanceTransaction({ ...ledgerScope, transactionId: voidedPayment });
  const legacyPaymentId = await match("CAD project payment", 3_000, "2030-04-03", projectLegacyId, "CAD");
  const testPaymentId = await match("Test payment", 1_500, "2030-04-04");
  const laterMatchId = await match("Later match", 2_400, "2030-04-04");
  const addExpense = (description: string, amount: number, currency: string, projectId: string | null, spentOn = "2030-04-04") =>
    recordFinanceExpense({
      ...ledgerScope, projectRoot: projectsRoot, asOf: laterAsOf,
      input: {
        tenant_id: tenantId, request_id: randomUUID(), spent_on: spentOn,
        amount_minor: amount, currency, description, category: "Materials", project_id: projectId,
      },
    });
  const usdExpense = await addExpense("USD project expense", 2_600, "USD", project.id);
  await addExpense("CAD project expense", 12_000, "CAD", project.id);
  await addExpense("Future project expense", 1_000, "USD", project.id, "2030-04-05");
  await addExpense("Unassigned expense", 1_000, "USD", null);
  const voidedCost = await addExpense("Void project expense", 1_000, "USD", project.id);
  await voidFinanceTransaction({ ...ledgerScope, transactionId: voidedCost.transactionId });
  const testCost = await addExpense("Test project expense", 1_000, "USD", project.id);
  const persistedLedger = JSON.parse(await readFile(ledger.path, "utf8"));
  persistedLedger.transactions.find((row: { id: string }) => row.id === testPaymentId).testMode = true;
  persistedLedger.transactions.find((row: { id: string }) => row.id === testCost.transactionId).testMode = true;
  persistedLedger.transactions.find((row: { id: string }) => row.id === laterMatchId).invoiceMatch.matchedAt = laterAsOf.toISOString();
  const wrongCurrencyPayment = persistedLedger.transactions.find((row: { id: string }) => row.id === legacyPaymentId);
  persistedLedger.transactions.push({ ...wrongCurrencyPayment, id: randomUUID(), currency: "USD" });
  await writeFile(ledger.path, JSON.stringify(persistedLedger), "utf8");

  const projectsFile = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
  const before = await Promise.all([projectsFile, invoiceFile, ledger.path].map(file => readFile(file, "utf8")));
  const history = await read();
  assert.deepEqual(history.projects?.find(row => row.id === project.id), {
    id: project.id, title: "Spring production", status: "complete", due: "2030-04-03", completedOn: "2030-04-04",
  });
  assert.equal(history.projects?.find(row => row.title === "Future completion")?.completedOn, null);
  assert.deepEqual(history.projects?.map(row => row.title),
    ["Next production", "Future completion", "Undated production", "Spring production", "Previous production"]);
  const clientDeliveries = [recentDelivery, tiedDelivery]
    .sort((left, right) => left.id.localeCompare(right.id)).concat(olderDelivery).map(deliverySummary);
  assert.deepEqual(history.deliveries, { count: 3, items: clientDeliveries });
  assert.equal(history.invoices?.length, 6);
  assert.deepEqual(history.finance, {
    through: "2030-04-04", coverage: fullCoverage, totals: [
      { currency: "CAD", billedMinor: 19_000, collectedMinor: 3_000, outstandingMinor: 16_000, costMinor: 12_000, netCashMinor: -9_000 },
      { currency: "USD", billedMinor: 25_000, collectedMinor: 10_000, outstandingMinor: 0, costMinor: 2_600, netCashMinor: 7_400 },
    ],
  });
  const attributed = history.invoices?.find(row => row.id === projectLegacyId);
  assert.deepEqual([attributed?.linkedViaProject, attributed?.linkedProjectId, attributed?.matchedMinor], [true, project.id, 3_000]);
  assert.equal(history.invoices?.find(row => row.id === projectDirectId)?.linkedViaProject, undefined);
  assert.equal(history.invoices?.some(row => row.id === otherClientInvoiceId || row.id === legacy.result.invoice.id), false);
  assert.deepEqual(history.invoices?.find(row => row.id === invoiceId), {
    id: invoiceId, number: first.result.invoice.number, issueDate: "2030-04-02", dueDate: "2030-04-30",
    status: "draft", totalMinor: 25_000, currency: "USD", matchedMinor: 10_000, balanceMinor: 15_000,
    payments: [{ id: paymentId, date: "2030-04-04", amountMinor: 10_000, receipt: {
      id: savedReceipt.result.receipt.id, reference: "Studio receipt", url: "https://example.test/receipt",
      attachment: savedReceipt.result.receipt.attachment,
    } }],
  });
  const paid = history.invoices?.find(row => row.id === paidId);
  assert.deepEqual([paid?.matchedMinor, paid?.balanceMinor, paid?.payments], [0, 25_000, []]);
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE_|LEGACY_NAME_ONLY|private-legacy@example/);
  assert.deepEqual(await Promise.all([projectsFile, invoiceFile, ledger.path].map(file => readFile(file, "utf8"))), before);

  const companyHistory = await read([otherContactId]);
  assert.ok(companyHistory.projects?.some(row => row.id === wrongClientProject.id), "Company history includes work linked to another contact in the same account.");
  assert.ok(companyHistory.invoices?.some(row => row.id === otherClientInvoiceId), "Company history includes invoices billed to another contact in the same account.");
  assert.ok(companyHistory.invoices?.every(row => row.id !== legacy.result.invoice.id), "Company rollup still excludes invoices without saved contact or project links.");
  assert.ok(companyHistory.projects?.every(row => row.id !== wrongTenantProject.id), "Company rollup does not cross the tenant boundary.");

  const partialProjects = JSON.parse(before[0]);
  const forgedDelivery = (changes: Partial<BusinessRecord>) => ({
    ...olderDelivery, id: randomUUID(), title: "PRIVATE_CORRUPT_DELIVERY", ...changes,
  });
  const duplicateDelivery = forgedDelivery({});
  partialProjects.records.push(
    duplicateDelivery, { ...duplicateDelivery },
    forgedDelivery({ projectId: wrongTenantProject.id }),
    forgedDelivery({ projectId: randomUUID() }),
    forgedDelivery({ projectId: recentDelivery.id }),
    forgedDelivery({ id: "invalid-delivery-id" }),
    forgedDelivery({ projectId: "invalid-project-id" }),
    forgedDelivery({ deliveredOn: "2030-02-31" }),
    forgedDelivery({ deliveredOn: undefined, completedOn: "2030-04-04", due: "2030-04-04" }),
  );
  const validOverflow = Array.from({ length: 51 }, (_, index) => forgedDelivery({ title: "Archived asset " + (index + 1) }));
  partialProjects.records.push(...validOverflow);
  await writeFile(projectsFile, JSON.stringify(partialProjects), "utf8");
  const expectedOverflow = [recentDelivery, tiedDelivery, olderDelivery, ...validOverflow].map(deliverySummary)
    .sort((left, right) => right.deliveredOn!.localeCompare(left.deliveredOn!) || left.id.localeCompare(right.id));
  assert.deepEqual((await read()).deliveries, { count: expectedOverflow.length, items: expectedOverflow.slice(0, 50) });
  const reassignedProject = JSON.parse(before[0]);
  reassignedProject.records.find((row: { id: string }) => row.id === future.id).clientContactId = otherContactId;
  await writeFile(projectsFile, JSON.stringify(reassignedProject), "utf8");
  assert.deepEqual((await read()).deliveries, { count: 2, items: clientDeliveries.filter(row => row.id !== tiedDelivery.id) });
  await writeFile(projectsFile, before[0], "utf8");

  await setInvoiceStatus({ ...invoiceScope, invoiceId, status: "void" });
  const voidInvoice = (await read()).invoices?.find(row => row.id === invoiceId);
  assert.equal(voidInvoice?.balanceMinor, null);
  assert.equal(voidInvoice?.matchedMinor, 10_000, "Historic evidence remains available for a void invoice.");
  assert.deepEqual((await read()).finance?.totals.find(row => row.currency === "USD"),
    { currency: "USD", billedMinor: 25_000, collectedMinor: 0, outstandingMinor: 0, costMinor: 2_600, netCashMinor: -2_600 });

  const corruptedExpense = JSON.parse(before[2]);
  delete corruptedExpense.transactions.find((row: { id: string }) => row.id === usdExpense.transactionId).testMode;
  await writeFile(ledger.path, JSON.stringify(corruptedExpense), "utf8");
  const expenseUnavailable = await read();
  assert.deepEqual(expenseUnavailable.finance?.coverage, { invoices: true, payments: true, costs: false });
  assert.ok(expenseUnavailable.finance?.totals.every(row => row.costMinor === null && row.netCashMinor === null));

  const unverifiedMatch = JSON.parse(before[2]);
  delete unverifiedMatch.transactions.find((row: { id: string }) => row.id === paymentId).testMode;
  await writeFile(ledger.path, JSON.stringify(unverifiedMatch), "utf8");
  const matchUnavailable = await read();
  assert.deepEqual(matchUnavailable.finance?.coverage, { invoices: true, payments: false, costs: true });
  assert.equal(matchUnavailable.finance?.totals.find(row => row.currency === "USD")?.costMinor, 2_600);
  assert.equal(matchUnavailable.invoices?.find(row => row.id === invoiceId)?.payments, null);

  const conflictingCost = JSON.parse(before[2]);
  conflictingCost.transactions.find((row: { id: string }) => row.id === usdExpense.transactionId).clientContactId = otherContactId;
  await writeFile(ledger.path, JSON.stringify(conflictingCost), "utf8");
  assert.deepEqual((await read()).finance?.coverage, { invoices: true, payments: true, costs: false });

  const duplicatePayment = JSON.parse(before[2]);
  duplicatePayment.transactions.push({ ...duplicatePayment.transactions.find((row: { id: string }) => row.id === paymentId) });
  await writeFile(ledger.path, JSON.stringify(duplicatePayment), "utf8");
  assert.deepEqual((await read()).finance?.coverage, { invoices: true, payments: false, costs: false });
  await writeFile(ledger.path, before[2], "utf8");

  const duplicateInvoice = JSON.parse(before[1]);
  const duplicate = duplicateInvoice.invoices.find((row: { id: string }) => row.id === invoiceId);
  duplicateInvoice.invoices.push({ ...duplicate, clientContactId: otherContactId });
  await writeFile(invoiceFile, JSON.stringify(duplicateInvoice), "utf8");
  const ambiguousInvoice = await read();
  assert.deepEqual(ambiguousInvoice.finance?.coverage, { invoices: false, payments: false, costs: true });
  assert.equal(ambiguousInvoice.invoices?.some(row => row.id === invoiceId), false);
  assert.ok(ambiguousInvoice.invoices?.some(row => row.id === paidId));

  const inconsistentInvoice = JSON.parse(before[1]);
  inconsistentInvoice.invoices.find((row: { id: string }) => row.id === paidId).totalMinor += 1;
  await writeFile(invoiceFile, JSON.stringify(inconsistentInvoice), "utf8");
  const inconsistentTotal = await read();
  assert.deepEqual(inconsistentTotal.finance?.coverage, { invoices: false, payments: false, costs: true });
  assert.equal(inconsistentTotal.invoices?.find(row => row.id === paidId)?.totalMinor, 25_000);
  assert.equal(inconsistentTotal.invoices?.some(row => row.id === projectLegacyId), false);

  const invalidIssuance = JSON.parse(before[1]);
  invalidIssuance.invoices.find((row: { id: string }) => row.id === futureIssuance.result.invoice.id).issuedOn = "2030-02-31";
  await writeFile(invoiceFile, JSON.stringify(invalidIssuance), "utf8");
  const issuanceUnavailable = await read();
  assert.equal(issuanceUnavailable.invoices, null);
  assert.deepEqual(issuanceUnavailable.finance?.coverage, { invoices: false, payments: false, costs: true });

  const legacyCredit = JSON.parse(before[1]);
  const credit = legacyCredit.invoices.find((row: { id: string }) => row.id === paidId);
  credit.lineItems[0].unitPriceMinor = -25_000;
  credit.lineItems[0].amountMinor = -25_000;
  credit.subtotalMinor = -25_000;
  credit.totalMinor = -25_000;
  await writeFile(invoiceFile, JSON.stringify(legacyCredit), "utf8");
  const creditHistory = await read();
  assert.equal(creditHistory.invoices?.find(row => row.id === paidId)?.totalMinor, -25_000);
  assert.deepEqual(creditHistory.finance?.coverage, { invoices: false, payments: false, costs: true });

  await writeFile(invoiceFile, before[1], "utf8");
  const historicalProject = JSON.parse(before[0]);
  historicalProject.records.push({
    ...historicalProject.records.find((row: { id: string }) => row.id === project.id),
    id: "historical-project-id", title: "Historical job", clientContactId: null,
  });
  await writeFile(projectsFile, JSON.stringify(historicalProject), "utf8");
  assert.deepEqual((await read()).finance?.coverage, fullCoverage);
  const duplicateProject = JSON.parse(before[0]);
  duplicateProject.records.push({ ...duplicateProject.records.find((row: { id: string }) => row.id === project.id), clientContactId: otherContactId });
  await writeFile(projectsFile, JSON.stringify(duplicateProject), "utf8");
  const ambiguousProject = await read();
  assert.deepEqual(ambiguousProject.finance?.coverage, { invoices: false, payments: false, costs: false });
  assert.deepEqual(ambiguousProject.deliveries, { count: 1, items: [deliverySummary(tiedDelivery)] });
  assert.equal(ambiguousProject.invoices?.some(row => row.id === projectLegacyId), false);
  assert.ok(ambiguousProject.invoices?.find(row => row.id === invoiceId)?.payments?.some(row => row.id === paymentId));
  const unverifiedProject = JSON.parse(before[0]);
  unverifiedProject.records.find((row: { id: string }) => row.id === project.id).title = "";
  await writeFile(projectsFile, JSON.stringify(unverifiedProject), "utf8");
  const unverifiedLinkedHistory = await read();
  assert.equal(unverifiedLinkedHistory.projects, null);
  assert.equal(unverifiedLinkedHistory.deliveries, null);
  const unverifiedScope = JSON.parse(before[0]);
  unverifiedScope.records.push(wrongTenantProject);
  await writeFile(projectsFile, JSON.stringify(unverifiedScope), "utf8");
  assert.equal((await read()).deliveries, null);
  await writeFile(projectsFile, "corrupt project fixture", "utf8");
  const directHistory = await read();
  assert.equal(directHistory.projects, null);
  assert.equal(directHistory.deliveries, null);
  assert.equal(directHistory.invoices?.length, 5);
  assert.deepEqual(directHistory.finance?.coverage, { invoices: false, payments: false, costs: false });
  await writeFile(projectsFile, before[0], "utf8");

  const mixedLedger = JSON.parse(before[2]);
  mixedLedger.transactions.find((row: { id: string }) => row.id === paymentId).tenantId = "unrelated-fixture";
  await writeFile(ledger.path, JSON.stringify(mixedLedger), "utf8");
  const partial = await read();
  assert.equal(partial.projects?.length, 5);
  assert.equal(partial.invoices?.length, 6);
  assert.deepEqual(partial.finance?.coverage, { invoices: true, payments: false, costs: false });
  assert.equal(partial.finance?.totals.find(row => row.currency === "USD")?.billedMinor, 25_000);
  assert.ok(partial.invoices?.every(row => row.matchedMinor === null && row.balanceMinor === null && row.payments === null));
  await writeFile(invoiceFile, "corrupt invoice fixture", "utf8");
  const missingInvoiceSource = await read();
  assert.equal(missingInvoiceSource.projects?.length, 5);
  assert.equal(missingInvoiceSource.invoices, null);
  await writeFile(projectsFile, "corrupt project fixture", "utf8");
  assert.deepEqual(await read(), {
    projects: null, deliveries: null, invoices: null,
    finance: { through: "2030-04-04", coverage: { invoices: false, payments: false, costs: false }, totals: [] },
  });

  const otherTenantId = "unrelated-fixture";
  const otherTenantInvoice = await createInvoice({ ...invoiceScope, tenantId: otherTenantId, invoice });
  const otherDocument = JSON.parse(await readFile(otherTenantInvoice.path, "utf8"));
  otherDocument.invoices[0].clientContactId = contactId;
  await writeFile(otherTenantInvoice.path, JSON.stringify(otherDocument), "utf8");
  const otherTenant = await readClientBusinessHistory({ tenantId: otherTenantId, contactId, projectsRoot, invoicesRoot, ledgerRoot, asOf });
  assert.deepEqual(Object.keys(otherTenant).sort(), ["invoices", "projects"]);
  assert.deepEqual(otherTenant.projects, []);
  assert.deepEqual(otherTenant.invoices?.map(row => row.id), [otherTenantInvoice.result.invoice.id]);
  assert.equal(otherTenant.invoices?.[0]?.linkedViaProject, undefined);

  console.log("PASS client history, exact deliveries and project attribution, scoped finance evidence, partial sources, and tenant isolation.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
