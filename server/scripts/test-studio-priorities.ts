import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readStudioPriorities } from "../src/business-workspaces/studio-priorities.js";
import { addFinanceTransaction, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, type InvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-studio-priorities-"));
const actor = "studio-priorities-fixture";
const projectsRoot = join(root, "project-records");
const projectPath = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const asOf = new Date("2030-04-05T04:50:00Z");
const read = (canManageBilling = true) => readStudioPriorities({ asOf, canManageBilling, projectsRoot, invoicesRoot, ledgerRoot });
const project = (title: string, status: string, details: object = {}) =>
  createBusinessRecord(tenantId, { kind: "project", title, status, ...details }, actor, projectsRoot, async () => true, { asOf });
const delivery = (projectId: string, title: string, status: string, due: string, details: object = {}) =>
  createBusinessRecord(tenantId, { kind: "delivery", projectId, requestId: randomUUID(), title, status, due, ...details },
    actor, projectsRoot, undefined, { asOf });
const invoice = (status: InvoiceStatus, dueDate: string, currency = "USD", amount = 25_001,
  draft: { issueDate?: string; clientCompany?: string } = {}) =>
  createInvoice({ ...invoiceScope, invoice: {
    clientName: "Saved invoice client", clientEmail: "PRIVATE_EMAIL@example.test", clientAddress: "PRIVATE_INVOICE_ADDRESS",
    status, issueDate: "2030-03-20", dueDate, currency,
    lineItems: [{ description: "PRIVATE_INVOICE_ITEM", quantity: 1, unitPriceMinor: amount }],
    ...draft,
  } });

const draftRow = (invoice: Awaited<ReturnType<typeof createInvoice>>["result"]["invoice"]) => ({
  id: invoice.id, number: invoice.number, issueDate: invoice.issueDate, currency: invoice.currency,
  totalMinor: invoice.totalMinor, clientLabel: invoice.clientCompany || invoice.clientName,
});

try {
  const empty = { count: 0, items: [] };
  assert.deepEqual(await read(), { today: "2030-04-04", through: "2030-04-11", canManageBilling: true,
    dueProjects: empty, dueDeliveries: empty, unbilledWork: empty, invoiceDrafts: empty, overdueInvoices: empty });
  const [old, recent, today] = await Promise.all([
    project("Long overdue", "draft", { due: "2027-09-20" }),
    project("Recently overdue", "production", { due: "2030-04-02" }),
    project("Today", "review", { due: "2030-04-04", notes: "PRIVATE_PROJECT_NOTES" }),
    project("Cutoff day", "editing", { due: "2030-04-11" }),
    project("Beyond cutoff", "briefing", { due: "2030-04-12" }),
    project("Undated", "production"),
  ]);
  const shoot = await createBusinessRecord(tenantId, { kind: "shoot", title: "Not a project", status: "complete", due: "2030-03-01" }, actor, projectsRoot);
  const [newest, voidOnly, clientLink, noDate, hasInvoice] = await Promise.all([
    project("Completed label only", "complete", { customer: "Same saved customer", completedOn: "2030-04-04", due: "2030-03-01" }),
    project("Void invoice only", "complete", { customer: "Saved customer", completedOn: "2030-04-02" }),
    project("Exact contact only", "complete", { clientContactId: randomUUID(), completedOn: "2030-04-01" }),
    project("Unknown completion date", "complete", { customer: "Saved customer" }),
    project("Already has invoice", "complete", { customer: "Same saved customer", completedOn: "2030-04-04" }),
    project("No client evidence", "complete", { completedOn: "2030-04-04" }),
  ]);
  const [overdueDelivery, todayDelivery, shipped, cutoffDelivery] = await Promise.all([
    delivery(old.id, "Gallery edits", "preparing", "2030-04-02", { notes: "PRIVATE_DELIVERY_NOTES" }),
    delivery(recent.id, "Highlight film", " READY ", "2030-04-04"),
    delivery(hasInvoice.id, "Corrected footage", "complete", "2030-04-04", { deliveredOn: "2030-04-01" }),
    delivery(old.id, "Delivery on cutoff", "draft", "2030-04-11"),
  ]);
  const reopenedDelivery = await updateBusinessRecord(tenantId, shipped.id, { expectedVersion: shipped.version, status: "review" }, actor, projectsRoot, undefined, { asOf });
  assert.equal(reopenedDelivery.deliveredOn, "2030-04-01");
  await Promise.all([
    delivery(old.id, "PRIVATE_OUTSIDE_WINDOW", "ready", "2030-04-12"),
    delivery(old.id, "PRIVATE_UNDATED_DELIVERY", "ready", ""),
    delivery(old.id, "PRIVATE_FAKE_DATE", "ready", "2030-02-30"),
    delivery(old.id, "PRIVATE_COMPLETE_DELIVERY", "complete", "2030-03-02", { deliveredOn: "2030-03-03" }),
    createBusinessRecord(tenantId, { kind: "delivery", title: "PRIVATE_LEGACY_DELIVERY", status: "ready", due: "2030-03-01" }, actor, projectsRoot),
  ]);
  const foreign = await createBusinessRecord("gridiron-queens", { kind: "project", title: "PRIVATE_FOREIGN_JOB" }, actor, projectsRoot);
  const ambiguous = await project("Ambiguous project identifier", "draft");
  const partialRecords = JSON.parse(await readFile(projectPath, "utf8"));
  const tamperedDelivery = (projectId: string, title: string) => ({ ...overdueDelivery, id: randomUUID(), due: "2030-03-01", projectId, title });
  const duplicateDelivery = tamperedDelivery(old.id, "PRIVATE_DUPLICATE_DELIVERY");
  partialRecords.records.push(
    { ...ambiguous },
    duplicateDelivery, { ...duplicateDelivery },
    tamperedDelivery(ambiguous.id, "PRIVATE_LINK_WITH_MULTIPLE_PARENTS"),
    tamperedDelivery(foreign.id, "PRIVATE_WRONG_TENANT_DELIVERY"),
    tamperedDelivery(shoot.id, "PRIVATE_LINK_WITH_WRONG_KIND"),
    tamperedDelivery(randomUUID(), "PRIVATE_LINK_WITH_MISSING_PARENT"),
    tamperedDelivery("malformed", "PRIVATE_MALFORMED_PROJECT_ID"),
    { ...tamperedDelivery(old.id, "PRIVATE_UNKNOWN_STAGE"), status: "sent" },
    { ...tamperedDelivery(old.id, "PRIVATE_MALFORMED_DELIVERY_ID"), id: "malformed" },
  );
  await writeFile(projectPath, JSON.stringify(partialRecords), "utf8");
  const nextDay = await readStudioPriorities({
    asOf: new Date("2030-04-05T05:01:00Z"), canManageBilling: false, projectsRoot, invoicesRoot, ledgerRoot,
  });
  assert.equal(nextDay.today, "2030-04-05");
  assert.equal(nextDay.through, "2030-04-12");
  assert.equal(nextDay.dueDeliveries?.count, 5);

  const [partial, cad, paid, third, fourth, linked, voided] = await Promise.all([
    invoice("draft", "2030-03-25"), invoice("sent", "2030-03-26", "CAD", 30_001), invoice("sent", "2030-03-27", "USD", 900),
    invoice("sent", "2030-03-28"), invoice("sent", "2030-03-29"), invoice("draft", "2030-03-20"), invoice("draft", "2030-03-21"),
    invoice("sent", "2030-04-04"), invoice("paid", "2030-03-20"),
  ]);
  const [standalone, sameDay, later, issuedDraft] = await Promise.all([
    invoice("draft", "2030-03-25", "CAD", -3_004, { issueDate: "2030-03-18", clientCompany: "Stored company name" }),
    invoice("draft", "2030-03-25", "USD", 0),
    invoice("draft", "2030-03-25", "USD", 10_000, { issueDate: "2030-03-21" }),
    invoice("draft", "2030-03-25", "USD", 4_000, { issueDate: "2030-03-16" }),
  ]);
  const invoicePath = partial.path;
  const rawInvoices = JSON.parse(await readFile(invoicePath, "utf8"));
  const directLinks = new Map([[linked.result.invoice.id, hasInvoice.id], [voided.result.invoice.id, voidOnly.id]]);
  for (const row of rawInvoices.invoices) {
    if (directLinks.has(row.id)) row.projectId = directLinks.get(row.id);
    if (row.id === voided.result.invoice.id) row.status = "void";
    if (row.id === issuedDraft.result.invoice.id) row.issuedOn = "2030-03-16";
  }
  await writeFile(invoicePath, JSON.stringify(rawInvoices), "utf8");
  const beforeIssue = await read();
  assert.equal(beforeIssue.invoiceDrafts?.count, 5);
  assert.ok(!beforeIssue.overdueInvoices?.items.some(row => row.id === partial.result.invoice.id));
  await recordInvoiceIssued({ ...invoiceScope, invoiceId: partial.result.invoice.id, issuedOn: "2030-03-22",
    expectedUpdatedAt: partial.result.invoice.updatedAt, requestId: randomUUID(), asOf: new Date("2030-04-05T04:50:00Z"),
  });

  async function match(invoiceId: string, description: string, amountMinor: number, date: string) {
    const record = await addFinanceTransaction({ ...ledgerScope, transaction: { description, amountMinor, date, currency: "USD", category: "Sales income" } });
    const transactionId = record.result.transaction.id;
    await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, transactionId, invoiceId, expectedMatchId: null });
    return { transactionId, path: record.path };
  }
  const partialId = partial.result.invoice.id;
  const current = await match(partialId, "PRIVATE_PAYMENT_DESCRIPTION", 10_000, "2030-04-04");
  await match(partialId, "Future match", 9_000, "2030-04-05");
  const reversed = await match(partialId, "Payment later voided", 5_000, "2030-04-03");
  await voidFinanceTransaction({ ...ledgerScope, transactionId: reversed.transactionId });
  await match(paid.result.invoice.id, "Fully covered sent invoice", 900, "2030-04-03");

  const paths = [projectPath, invoicePath, current.path];
  const before = await Promise.all(paths.map(path => readFile(path, "utf8")));
  const view = await read();
  assert.deepEqual(view.dueProjects, { count: 4, items: [old, recent, today].map(row => ({ id: row.id, title: row.title, due: row.due })) });
  const deliveryRow = (record: typeof overdueDelivery, projectTitle: string) => ({
    id: record.id, projectId: record.projectId, title: record.title, projectTitle, due: record.due,
  });
  const tiedDeliveries = [deliveryRow(todayDelivery, recent.title), deliveryRow(reopenedDelivery, hasInvoice.title)]
    .sort((left, right) => left.id.localeCompare(right.id));
  assert.equal(cutoffDelivery.due, view.through);
  assert.deepEqual(view.dueDeliveries, { count: 4, items: [deliveryRow(overdueDelivery, old.title), ...tiedDeliveries] });
  assert.deepEqual(view.unbilledWork, { count: 4, items: [newest, voidOnly, clientLink].map(row => ({
    id: row.id, title: row.title, completedOn: row.completedOn, clientLabel: row.customer || null,
  })) });
  assert.equal(noDate.completedOn, undefined);
  const sameDateRows = [linked, sameDay].map(row => draftRow(row.result.invoice))
    .sort((left, right) => left.id.localeCompare(right.id));
  assert.deepEqual(view.invoiceDrafts, { count: 4, items: [draftRow(standalone.result.invoice), ...sameDateRows] });
  assert.ok(!view.invoiceDrafts?.items.some(row => row.id === later.result.invoice.id));
  assert.deepEqual(view.overdueInvoices, { count: 4, items: [partial, cad, third].map(({ result }, index) => ({
    id: result.invoice.id, number: result.invoice.number, dueDate: result.invoice.dueDate, currency: result.invoice.currency,
    balanceMinor: result.invoice.totalMinor - (index === 0 ? 10_000 : 0),
  })) });
  assert.ok(!view.overdueInvoices?.items.some(row => row.id === fourth.result.invoice.id));
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_/);
  assert.doesNotMatch(JSON.stringify(view.unbilledWork), /Already has invoice|No client evidence/);
  assert.deepEqual(await read(false), { ...view, canManageBilling: false, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null });
  assert.deepEqual(await Promise.all(paths.map(path => readFile(path, "utf8"))), before);

  await writeFile(current.path, "unavailable ledger source", "utf8");
  assert.deepEqual(await read(), { ...view, overdueInvoices: null });
  await writeFile(current.path, before[2], "utf8");
  await writeFile(invoicePath, "unavailable invoice source", "utf8");
  assert.deepEqual(await read(), { ...view, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null });
  await writeFile(invoicePath, before[1], "utf8");
  await writeFile(projectPath, "unavailable project source", "utf8");
  assert.deepEqual(await read(), { ...view, dueProjects: null, dueDeliveries: null, unbilledWork: null });
  partialRecords.records.push(foreign);
  await writeFile(projectPath, JSON.stringify(partialRecords), "utf8");
  assert.deepEqual(await read(), { ...view, dueProjects: null, dueDeliveries: null, unbilledWork: null });
  console.log("PASS Studio priorities date windows, exact delivery and invoice joins, visible counts, payment evidence, source isolation and read-only behavior.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
