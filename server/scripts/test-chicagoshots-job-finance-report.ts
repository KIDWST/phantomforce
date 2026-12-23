import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readChicagoShotsJobFinanceReport } from "../src/business-workspaces/chicagoshots-job-finance-report.js";
import { readChicagoShotsProjectFinances } from "../src/business-workspaces/chicagoshots-project-finances.js";
import { addFinanceTransaction, recordFinanceExpense, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-chicagoshots-job-finance-report-"));
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const actor = "fixture-owner";
const asOf = new Date("2030-04-05T04:45:00Z"); // April 4 in Chicago.
const nextDay = new Date("2030-04-05T05:01:00Z");
const today = "2030-04-04";
const tomorrow = "2030-04-05";
const priorProjectRoot = process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = projectsRoot;
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const roots = { projectsRoot, invoicesRoot, ledgerRoot };
const read = (query: { currency?: string; page?: number; asOf?: Date } = {}) =>
  readChicagoShotsJobFinanceReport({ ...roots, asOf, ...query });
const project = (title: string, customer = "", ownerLabor?: { totalMinutes: number; rateMinorPerHour: number; currency: string }) =>
  createBusinessRecord(tenantId, {
    kind: "project", title, customer, ...(ownerLabor ? { metadata: { ownerLabor } } : {}),
  }, actor, projectsRoot);

try {
  assert.deepEqual(await read(), {
    today, sources: { invoices: true, ledger: true }, currencies: [], currency: null,
    page: 1, page_size: 20, total: 0, items: [],
  });
  const atlasLabor = { totalMinutes: 150, rateMinorPerHour: 8_000, currency: "USD" };
  const atlas = await project("Atlas fixture", "Saved client", atlasLabor);
  const beta = await project("Beta fixture", "Saved client");
  const costOnly = await project("Costs only");
  const draftOnly = await project("Draft without evidence");
  const later = await project("Issue tomorrow");
  const voidOnly = await project("Voided work");
  const foreign = await createBusinessRecord("fixture-other-workspace", { kind: "project", title: "Foreign job" }, actor, projectsRoot);

  async function draft(projectId: string | undefined, total: number, currency = "USD") {
    const result = await createInvoice({ ...invoiceScope, invoice: {
      projectId, status: "draft", currency, issueDate: "2030-03-20", dueDate: "2030-04-13",
      clientName: "PRIVATE_INVOICE_CLIENT", clientEmail: "private@example.test", notes: "PRIVATE_NOTE",
      lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: total }],
    } });
    return result.result.invoice;
  }

  async function issue(projectId: string | undefined, total: number, currency = "USD", date = today, at = asOf) {
    const invoice = await draft(projectId, total, currency);
    return (await recordInvoiceIssued({ ...invoiceScope, invoiceId: invoice.id, issuedOn: date, asOf: at,
      expectedUpdatedAt: invoice.updatedAt, requestId: randomUUID(),
    })).result.invoice;
  }

  async function pay(invoiceId: string, amountMinor: number, date = today) {
    const transaction = await addFinanceTransaction({ ...ledgerScope, transaction: {
      description: "PRIVATE_PAYMENT", amountMinor, date, currency: "USD", category: "Sales income",
    } });
    await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, transactionId: transaction.result.transaction.id,
      invoiceId, expectedMatchId: null });
    return transaction.result.transaction.id;
  }

  function spend(projectId: string | null, amountMinor: number, currency = "USD", spentOn = today) {
    return recordFinanceExpense({ ...ledgerScope, projectRoot: projectsRoot, asOf: nextDay, input: {
      tenant_id: tenantId, request_id: randomUUID(), description: "PRIVATE_EXPENSE",
      amount_minor: amountMinor, category: "Travel", currency, spent_on: spentOn, project_id: projectId,
    } });
  }

  const issued = await issue(atlas.id, 25_001);
  const markedPaid = await issue(atlas.id, 2_001);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: markedPaid.id, status: "paid" });
  const legacySent = await draft(atlas.id, 2_500);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: legacySent.id, status: "sent" });
  const atlasDraft = await draft(atlas.id, 20_000);
  const betaDraft = await draft(beta.id, 3_000);
  const voided = await draft(voidOnly.id, 8_000);
  await draft(draftOnly.id, 8_000, "GBP");
  await issue(later.id, 600, "USD", tomorrow, nextDay);
  await issue(atlas.id, -499, "CAD");
  await issue(undefined, 500, "GBP"); // Standalone accounting is not attributed to a job.

  await pay(issued.id, 10_000);
  await pay(issued.id, 300, tomorrow);
  await pay(atlasDraft.id, 1_000);
  await pay(betaDraft.id, 2_000);
  await pay(voided.id, 120);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: voided.id, status: "void" });
  const reversedPayment = await pay(atlasDraft.id, 90);
  await voidFinanceTransaction({ ...ledgerScope, transactionId: reversedPayment });

  const atlasCost = await spend(atlas.id, 1_025);
  await spend(atlas.id, 550, "CAD");
  await spend(atlas.id, 888, "USD", tomorrow);
  await spend(beta.id, 68_000);
  await spend(costOnly.id, 400);
  await spend(null, 48_000, "GBP");
  const reversedCost = await spend(atlas.id, 250);
  await voidFinanceTransaction({ ...ledgerScope, transactionId: reversedCost.transactionId });
  const testExpense = await spend(atlas.id, 90_000);
  const testExpenseId = testExpense.transactionId;

  const invoicePath = join(invoicesRoot, tenantId + ".json");
  const ledgerPath = join(ledgerRoot, tenantId + ".json");
  const projectsPath = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
  const rawLedger = JSON.parse(await readFile(ledgerPath, "utf8"));
  rawLedger.transactions.find((row: { id: string }) => row.id === testExpenseId).testMode = true;
  await writeFile(ledgerPath, JSON.stringify(rawLedger), "utf8");

  const before = await Promise.all([projectsPath, invoicePath, ledgerPath].map(path => readFile(path, "utf8")));
  const usd = await read();
  assert.equal(usd.today, today);
  assert.equal(usd.currency, "USD");
  assert.deepEqual(usd.currencies, ["CAD", "USD"]);
  assert.deepEqual(usd.sources, { invoices: true, ledger: true });
  assert.equal(usd.total, 3);
  assert.equal(usd.page, 1);
  assert.deepEqual(usd.items, [
    { id: atlas.id, title: atlas.title, clientLabel: "Saved client",
      invoiced_minor: 27_002, received_minor: 11_000, outstanding_minor: 15_001, expenses_minor: 1_025,
      owner_labor_minor: 20_000, net_cash_minor: 9_975, contribution_after_owner_labor_minor: -10_025 },
    { id: beta.id, title: beta.title, clientLabel: "Saved client",
      invoiced_minor: 0, received_minor: 2_000, outstanding_minor: 0, expenses_minor: 68_000,
      owner_labor_minor: null, net_cash_minor: -66_000, contribution_after_owner_labor_minor: null },
    { id: costOnly.id, title: costOnly.title, clientLabel: null,
      invoiced_minor: 0, received_minor: 0, outstanding_minor: 0, expenses_minor: 400,
      owner_labor_minor: null, net_cash_minor: -400, contribution_after_owner_labor_minor: null },
  ]);
  assert.deepEqual((await read({ currency: "CAD" })).items, [{
    id: atlas.id, title: atlas.title, clientLabel: "Saved client",
    invoiced_minor: -499, received_minor: 0, outstanding_minor: 0, expenses_minor: 550,
    owner_labor_minor: null, net_cash_minor: -550, contribution_after_owner_labor_minor: null,
  }]);
  assert.equal((await read({ currency: "GBP" })).currency, "USD");
  assert.doesNotMatch(JSON.stringify(usd), /PRIVATE_|private@example|Foreign job/);
  const details = await readChicagoShotsProjectFinances({ ...roots, asOf, projectId: atlas.id });
  const summary = usd.items[0];
  assert.deepEqual(details?.currency_totals.find(row => row.currency === "USD"), {
    currency: "USD", invoiced_minor: summary.invoiced_minor, received_minor: summary.received_minor,
    outstanding_minor: summary.outstanding_minor, expenses_minor: summary.expenses_minor, net_cash_minor: summary.net_cash_minor,
    owner_labor_minor: 20_000, contribution_after_owner_labor_minor: -10_025,
  });
  assert.deepEqual(await Promise.all([projectsPath, invoicePath, ledgerPath].map(path => readFile(path, "utf8"))), before);

  const next = await read({ asOf: nextDay });
  assert.equal(next.items.find(row => row.id === later.id)?.invoiced_minor, 600);
  assert.equal(next.items.find(row => row.id === atlas.id)?.net_cash_minor, 9_387);
  assert.equal(next.items.find(row => row.id === atlas.id)?.contribution_after_owner_labor_minor, -10_613);

  const invalidLedger = JSON.parse(before[2]);
  invalidLedger.transactions.find((row: { id: string }) => row.id === atlasCost.transactionId).date = "invalid expense day";
  await writeFile(ledgerPath, JSON.stringify(invalidLedger), "utf8");
  const noLedger = await read();
  assert.deepEqual(noLedger.sources, { invoices: true, ledger: false });
  assert.deepEqual(noLedger.items, [{
    id: atlas.id, title: atlas.title, clientLabel: "Saved client",
    invoiced_minor: 27_002, received_minor: null, outstanding_minor: null, expenses_minor: null,
    owner_labor_minor: 20_000, net_cash_minor: null, contribution_after_owner_labor_minor: null,
  }]);

  const duplicateInvoices = JSON.parse(before[1]);
  duplicateInvoices.invoices.push(duplicateInvoices.invoices[0]);
  await writeFile(invoicePath, JSON.stringify(duplicateInvoices), "utf8");
  const ownerLaborOnly = await read();
  assert.deepEqual(ownerLaborOnly, {
    today, sources: { invoices: false, ledger: false }, currencies: ["USD"], currency: "USD",
    page: 1, page_size: 20, total: 1, items: [{
      id: atlas.id, title: atlas.title, clientLabel: "Saved client",
      invoiced_minor: null, received_minor: null, outstanding_minor: null, expenses_minor: null,
      owner_labor_minor: 20_000, net_cash_minor: null, contribution_after_owner_labor_minor: null,
    }],
  });
  await writeFile(ledgerPath, before[2], "utf8");
  const noInvoices = await read();
  assert.deepEqual(noInvoices.sources, { invoices: false, ledger: true });
  assert.deepEqual(noInvoices.items[0], {
    id: atlas.id, title: atlas.title, clientLabel: "Saved client",
    invoiced_minor: null, received_minor: null, outstanding_minor: null, expenses_minor: 1_025,
    owner_labor_minor: 20_000, net_cash_minor: null, contribution_after_owner_labor_minor: null,
  });
  await writeFile(invoicePath, before[1], "utf8");

  for (let index = 0; index < 21; index++) {
    const saved = await project("Paged fixture " + String(index).padStart(2, "0"));
    await issue(saved.id, 0, "EUR"); // Explicit zero-price issued work is still verified evidence.
  }
  const first = await read({ currency: "EUR", page: 1 });
  const last = await read({ currency: "EUR", page: 25 });
  assert.equal(first.total, 21);
  assert.equal(first.items.length, 20);
  assert.equal(first.items[0].title, "Paged fixture 00");
  assert.equal(first.items[19].title, "Paged fixture 19");
  assert.equal(last.page, 2);
  assert.equal(last.items[0].title, "Paged fixture 20");
  assert.equal(last.items[0].invoiced_minor, 0);
  assert.equal(last.items[0].net_cash_minor, 0);

  const ambiguous = JSON.parse(await readFile(projectsPath, "utf8"));
  ambiguous.records.push(ambiguous.records.find((row: { id: string }) => row.id === atlas.id));
  await writeFile(projectsPath, JSON.stringify(ambiguous), "utf8");
  await assert.rejects(() => read(), /identity is ambiguous/u);
  assert.notEqual(foreign.id, atlas.id);
  console.log("PASS ChicagoShots job financial report, matched cash, issued evidence, partial sources, exact scope, currency and paging.");
} finally {
  if (priorProjectRoot === undefined) delete process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
  else process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = priorProjectRoot;
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
