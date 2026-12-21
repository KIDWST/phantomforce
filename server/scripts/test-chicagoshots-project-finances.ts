import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BusinessRecordPatch, createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readChicagoShotsProjectFinances } from "../src/business-workspaces/chicagoshots-project-finances.js";
import { addFinanceTransaction, recordFinanceExpense, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, setInvoiceStatus, type InvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-chicagoshots-project-finances-"));
const actor = "fixture-owner";
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const date = "2030-04-04";
const nextDate = "2030-04-05";
const asOf = new Date("2030-04-05T04:45:00Z"); // Still April 4 in Chicago.
const nextDay = new Date("2030-04-05T05:01:00Z");
const priorProjectRoot = process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = projectsRoot;
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const read = (projectId: string, at = asOf) =>
  readChicagoShotsProjectFinances({ projectsRoot, invoicesRoot, ledgerRoot, asOf: at, projectId });
const newProject = (title: string) => createBusinessRecord(tenantId, {
  kind: "project", status: "complete", title, customer: "Same fixture client", completedOn: date,
}, actor, projectsRoot, undefined, { asOf });

try {
  const project = await newProject("Selected project");
  const other = await newProject("Different project for same client");
  const foreign = await createBusinessRecord("fixture-other-workspace", { kind: "project", title: "Foreign record" }, actor, projectsRoot);
  const shoot = await createBusinessRecord(tenantId, { kind: "shoot", title: "Shoot record" }, actor, projectsRoot);
  const empty = { count: 0, items: [] };
  assert.deepEqual(await read(project.id), { today: date, invoices: empty, expenses: empty,
    project_version: project.version, owner_labor: null,
    client_link_conflicts: { invoices: false, expenses: false }, currency_totals: [] });
  const ownerLabor = { totalMinutes: 150, rateMinorPerHour: 8_000, currency: "USD" };
  const withOwnerLabor = await updateBusinessRecord(tenantId, project.id, {
    expectedVersion: project.version, metadata: { ownerLabor },
  }, actor, projectsRoot);
  assert.deepEqual(withOwnerLabor.metadata.ownerLabor, ownerLabor);
  assert.equal(BusinessRecordPatch.safeParse({ expectedVersion: withOwnerLabor.version,
    metadata: { ownerLabor: { ...ownerLabor, currency: "usd" } } }).success, false);
  assert.equal(BusinessRecordPatch.safeParse({ expectedVersion: withOwnerLabor.version,
    metadata: { ownerLabor: { ...ownerLabor, totalMinutes: 525_601 } } }).success, false);
  assert.equal(await read(randomUUID()), null);
  assert.equal(await read(foreign.id), null);
  assert.equal(await read(shoot.id), null);

  async function newInvoice(total: number, status: InvoiceStatus = "draft", currency = "USD", projectId = project.id) {
    const invoice = await createInvoice({ ...invoiceScope, invoice: {
      projectId, status: "draft", currency, issueDate: "2030-03-20", dueDate: "2030-04-13",
      clientName: "PRIVATE_CLIENT_NAME", clientEmail: "private@example.test",
      notes: "PRIVATE_INVOICE_NOTE", lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: total }],
    } });
    const saved = invoice.result.invoice;
    return status === "draft" ? saved : (await setInvoiceStatus({ ...invoiceScope, invoiceId: saved.id, status })).result.invoice;
  }
  async function issue(total: number, currency = "USD", issuedOn = date, at = asOf) {
    const invoice = await newInvoice(total, "draft", currency);
    return (await recordInvoiceIssued({ ...invoiceScope, invoiceId: invoice.id, issuedOn, asOf: at,
      expectedUpdatedAt: invoice.updatedAt, requestId: randomUUID(),
    })).result.invoice;
  }
  async function payment(invoiceId: string, amountMinor: number, description: string, currency = "USD", paidOn = date) {
    const entry = await addFinanceTransaction({ ...ledgerScope, transaction: {
      description, amountMinor, date: paidOn, currency, category: "Sales income",
    } });
    await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, transactionId: entry.result.transaction.id,
      invoiceId, expectedMatchId: null });
    return entry.result.transaction.id;
  }
  function expense(amountMinor: number, description: string, options: {
    projectId?: string | null; currency?: string; spentOn?: string; receipt?: boolean;
  } = {}) {
    return recordFinanceExpense({ ...ledgerScope, projectRoot: projectsRoot, asOf: nextDay, input: {
      tenant_id: tenantId, request_id: randomUUID(), description, amount_minor: amountMinor, category: "Travel",
      currency: options.currency || "USD", spent_on: options.spentOn || date, account: "PRIVATE_ACCOUNT",
      project_id: options.projectId === undefined ? project.id : options.projectId,
      ...(options.receipt ? { receipt_reference: "Local slip", attachment: {
        file_name: "Expense.pdf", media_type: "application/pdf",
        content_base64: Buffer.from("%PDF-1.7\n%%EOF\n").toString("base64"),
      } } : {}),
    } });
  }

  const sent = await issue(25_001);
  const markedPaid = await issue(2_001);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: markedPaid.id, status: "paid" });
  const legacySent = await newInvoice(2_500, "sent");
  const draft = await newInvoice(20_000);
  const voidedInvoice = await newInvoice(3_000);
  const tomorrowIssued = await issue(600, "USD", nextDate, nextDay);
  const cadInvoice = await issue(12_000, "CAD");
  const cadCredit = await issue(-499, "CAD");
  const otherInvoice = await newInvoice(3_000, "draft", "USD", other.id);

  await payment(sent.id, 10_000, "PRIVATE_PAYMENT_LABEL");
  await payment(sent.id, 300, "Future payment", "USD", nextDate);
  await payment(draft.id, 1_000, "Draft deposit");
  const voidedPayment = await payment(draft.id, 90, "Reversed deposit");
  await voidFinanceTransaction({ ...ledgerScope, transactionId: voidedPayment });
  await payment(voidedInvoice.id, 120, "Payment matched to now-void invoice");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: voidedInvoice.id, status: "void" });
  await payment(cadInvoice.id, 1_000, "International payment", "CAD");
  await payment(otherInvoice.id, 2_000, "Other project payment");

  const invoicePath = join(invoicesRoot, tenantId + ".json");
  const ledgerPath = join(ledgerRoot, tenantId + ".json");
  const receiptExpense = await expense(1_025, "Venue parking", { receipt: true });
  await expense(550, "International supplies", { currency: "CAD" });
  await expense(888, "Future expense", { spentOn: nextDate });
  const reversedExpense = await expense(250, "Reversed cost");
  await voidFinanceTransaction({ ...ledgerScope, transactionId: reversedExpense.transactionId });
  await expense(48_000, "Ordinary unassigned expense", { projectId: null });
  await expense(68_000, "Different job expense", { projectId: other.id });
  const testExpense = await expense(89_000, "Test entry must not affect totals");
  const withTestMode = JSON.parse(await readFile(ledgerPath, "utf8"));
  withTestMode.transactions.find((row: { id: string }) => row.id === testExpense.transactionId).testMode = true;
  await writeFile(ledgerPath, JSON.stringify(withTestMode), "utf8");

  const before = await Promise.all([readFile(invoicePath, "utf8"), readFile(ledgerPath, "utf8")]);
  const view = (await read(project.id))!;
  assert.equal(view.today, date);
  assert.deepEqual(view.currency_totals, [
    { currency: "CAD", invoiced_minor: 11_501, received_minor: 1_000, outstanding_minor: 11_000, expenses_minor: 550, net_cash_minor: 450,
      owner_labor_minor: null, contribution_after_owner_labor_minor: null },
    { currency: "USD", invoiced_minor: 27_002, received_minor: 11_000, outstanding_minor: 15_001, expenses_minor: 1_025, net_cash_minor: 9_975,
      owner_labor_minor: 20_000, contribution_after_owner_labor_minor: -10_025 },
  ]);
  assert.equal(view.project_version, withOwnerLabor.version);
  assert.deepEqual(view.owner_labor, { total_minutes: 150, rate_minor_per_hour: 8_000, currency: "USD" });
  assert.equal(view.invoices?.count, 8);
  assert.deepEqual(view.invoices?.items.find(row => row.id === sent.id), {
    id: sent.id, number: sent.number, status: "sent", issueDate: sent.issueDate, issuedOn: date, dueDate: sent.dueDate,
    currency: "USD", totalMinor: 25_001, matchedMinor: 10_000, balanceMinor: 15_001,
  });
  assert.equal(view.invoices?.items.find(row => row.id === legacySent.id)?.issuedOn, undefined);
  assert.equal(view.invoices?.items.find(row => row.id === legacySent.id)?.balanceMinor, null);
  assert.equal(view.invoices?.items.find(row => row.id === tomorrowIssued.id)?.issuedOn, undefined);
  assert.equal(view.invoices?.items.find(row => row.id === tomorrowIssued.id)?.balanceMinor, null);
  assert.equal(view.invoices?.items.find(row => row.id === voidedInvoice.id)?.matchedMinor, null);
  assert.equal(view.invoices?.items.find(row => row.id === cadCredit.id)?.totalMinor, -499);
  assert.equal(view.invoices?.items.find(row => row.id === cadCredit.id)?.balanceMinor, 0);
  assert.equal(view.invoices?.items.find(row => row.id === markedPaid.id)?.matchedMinor, 0);
  assert.equal(view.invoices?.items.find(row => row.id === markedPaid.id)?.balanceMinor, null);
  assert.equal(view.invoices?.items.find(row => row.id === draft.id)?.matchedMinor, 1_000);
  assert.equal(view.invoices?.items.find(row => row.id === otherInvoice.id), undefined);
  assert.equal(view.expenses?.count, 2);
  const storedReceipt = receiptExpense.document.transactions.find(row => row.id === receiptExpense.transactionId)!.receipt!;
  assert.deepEqual(view.expenses?.items.find(row => row.id === receiptExpense.transactionId), {
    id: receiptExpense.transactionId, date, description: "Venue parking", category: "Travel", currency: "USD",
    amountMinor: 1_025, receipt: { id: storedReceipt.id, reference: "Local slip", attachment: storedReceipt.attachment },
  });
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_|private@example|Different job expense|Future expense|Test entry/);
  assert.deepEqual(await Promise.all([readFile(invoicePath, "utf8"), readFile(ledgerPath, "utf8")]), before);
  const tomorrow = (await read(project.id, nextDay))!;
  assert.deepEqual(tomorrow.currency_totals.find(row => row.currency === "USD"),
    { currency: "USD", invoiced_minor: 27_602, received_minor: 11_300, outstanding_minor: 15_301, expenses_minor: 1_913, net_cash_minor: 9_387,
      owner_labor_minor: 20_000, contribution_after_owner_labor_minor: -10_613 });

  const corruptLedger = JSON.parse(before[1]);
  corruptLedger.transactions.find((row: { id: string }) => row.id === receiptExpense.transactionId).date = "invalid expense day";
  await writeFile(ledgerPath, JSON.stringify(corruptLedger), "utf8");
  const noLedger = (await read(project.id))!;
  assert.equal(noLedger.expenses, null);
  assert.equal(noLedger.invoices?.count, 8);
  assert.ok(noLedger.invoices?.items.every(row => row.matchedMinor === null && row.balanceMinor === null));
  assert.deepEqual(noLedger.currency_totals.find(row => row.currency === "USD"),
    { currency: "USD", invoiced_minor: 27_002, received_minor: null, outstanding_minor: null, expenses_minor: null, net_cash_minor: null,
      owner_labor_minor: 20_000, contribution_after_owner_labor_minor: null });
  await writeFile(ledgerPath, before[1], "utf8");

  const corruptInvoices = JSON.parse(before[0]);
  corruptInvoices.invoices.find((row: { id: string }) => row.id === sent.id).totalMinor = 0;
  await writeFile(invoicePath, JSON.stringify(corruptInvoices), "utf8");
  const noInvoices = (await read(project.id))!;
  assert.equal(noInvoices.invoices, null);
  assert.equal(noInvoices.expenses?.count, 2);
  assert.deepEqual(noInvoices.currency_totals.find(row => row.currency === "USD"),
    { currency: "USD", invoiced_minor: null, received_minor: null, outstanding_minor: null, expenses_minor: 1_025, net_cash_minor: null,
      owner_labor_minor: 20_000, contribution_after_owner_labor_minor: null });
  await writeFile(invoicePath, before[0], "utf8");

  for (let index = 0; index < 20; index++) await expense(1, "Fixture expense " + index);
  const overPreview = (await read(project.id))!;
  assert.equal(overPreview.expenses?.count, 22);
  assert.equal(overPreview.expenses?.items.length, 20);
  assert.equal(overPreview.currency_totals.find(row => row.currency === "USD")?.expenses_minor, 1_045);
  assert.equal(overPreview.currency_totals.find(row => row.currency === "USD")?.contribution_after_owner_labor_minor, -10_045);
  const clearedLabor = await updateBusinessRecord(tenantId, project.id, {
    expectedVersion: withOwnerLabor.version, metadata: { ownerLabor: null },
  }, actor, projectsRoot);
  assert.equal(Object.hasOwn(clearedLabor.metadata, "ownerLabor"), false);
  assert.equal((await read(project.id))?.owner_labor, null);

  const clientA = randomUUID(), clientB = randomUUID();
  const mismatchedProject = await createBusinessRecord(tenantId, {
    kind: "project", status: "briefing", title: "Client-link consistency fixture", customer: "Fixture client",
  }, actor, projectsRoot);
  const mismatchedInvoice = await createInvoice({ ...invoiceScope, invoice: {
    projectId: mismatchedProject.id, status: "draft", currency: "USD", issueDate: date, dueDate: nextDate,
    clientName: "Fixture client", lineItems: [{ description: "Link check", quantity: 1, unitPriceMinor: 5_000 }],
  } });
  const mismatchedExpense = await expense(750, "Client-link consistency expense", { projectId: mismatchedProject.id });
  await updateBusinessRecord(tenantId, mismatchedProject.id, {
    clientContactId: clientA, expectedVersion: mismatchedProject.version,
  }, actor, projectsRoot, async (scope, contactId) => scope === tenantId && contactId === clientA, {
    ledgerRoot, invoicesRoot,
  });
  const conflictedInvoices = JSON.parse(await readFile(invoicePath, "utf8"));
  conflictedInvoices.invoices.find((row: { id: string }) => row.id === mismatchedInvoice.result.invoice.id).clientContactId = clientB;
  await writeFile(invoicePath, JSON.stringify(conflictedInvoices), "utf8");
  const conflictedLedger = JSON.parse(await readFile(ledgerPath, "utf8"));
  conflictedLedger.transactions.find((row: { id: string }) => row.id === mismatchedExpense.transactionId).clientContactId = clientB;
  await writeFile(ledgerPath, JSON.stringify(conflictedLedger), "utf8");
  const linkMismatch = await read(mismatchedProject.id);
  assert.equal(linkMismatch?.invoices, null, "An invoice attached to a different client is hidden from project finance.");
  assert.equal(linkMismatch?.expenses, null, "An expense attached to a different client is hidden from project finance.");
  assert.deepEqual(linkMismatch?.client_link_conflicts, { invoices: true, expenses: true },
    "A client-link conflict is reported so the owner can repair the relationship.");
  assert.deepEqual(linkMismatch?.currency_totals, [], "A client-link conflict cannot create misleading project totals.");

  console.log("PASS project finances from exact issued invoice, live matched-payment evidence, and recorded expense relationships.");
} finally {
  if (priorProjectRoot === undefined) delete process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
  else process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = priorProjectRoot;
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
