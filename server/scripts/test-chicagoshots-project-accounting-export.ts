import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readChicagoShotsProjectAccountingExport } from "../src/business-workspaces/chicagoshots-project-accounting-export.js";
import { addFinanceTransaction, recordFinanceExpense, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, setInvoiceOriginal, setInvoiceProjectLink, setInvoiceStatus } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-chicagoshots-project-export-"));
const actor = "fixture-owner";
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const asOf = new Date("2030-04-05T04:45:00Z"); // Still April 4 in Chicago.
const nextDay = new Date("2030-04-05T05:01:00Z");
const through = "2030-04-04";
const tomorrow = "2030-04-05";
Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", PHANTOMFORCE_ACCESS_DATA_DIR: join(root, "access"),
  DATABASE_URL: "", PHANTOMFORCE_BUSINESS_RECORDS_DIR: projectsRoot,
  PHANTOMFORCE_FINANCE_LEDGER_DIR: ledgerRoot, PHANTOMFORCE_INVOICE_DIR: invoicesRoot,
  PHANTOMFORCE_DATA_DIR: join(root, "data"), PHANTOM_LIVE_PROVIDERS_ENABLED: "false",
});
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const read = (projectId: string, at = asOf) =>
  readChicagoShotsProjectAccountingExport({ projectsRoot, invoicesRoot, ledgerRoot, asOf: at, projectId });
const setupProject = (kind: "project" | "shoot" = "project") => createBusinessRecord(tenantId, {
  kind, title: "Fixture Sports Media", customer: "Same fixture label",
}, actor, projectsRoot);
const receiptBytes = Buffer.from("%PDF-1.7\n%%EOF\n");
const invoicePath = join(invoicesRoot, tenantId + ".json");
const ledgerPath = join(ledgerRoot, tenantId + ".json");
const projectsPath = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");

try {
  const project = await setupProject();
  const other = await setupProject();
  const shoot = await setupProject("shoot");
  const empty = (await read(project.id))!;
  assert.deepEqual(empty.project, { id: project.id, title: project.title });
  assert.equal(empty.today, through);
  assert.equal(empty.as_of, asOf.toISOString());
  assert.deepEqual(empty.invoices, []);
  assert.deepEqual(empty.document, { schemaVersion: 1, tenantId, transactions: [] });
  assert.match(empty.export_revision, /^[a-f0-9]{64}$/u);
  assert.equal(await read(randomUUID()), null);
  assert.equal(await read(shoot.id), null);

  async function draft(total: number, currency = "USD", projectId = project.id, issueDate = "2030-03-20") {
    return (await createInvoice({ ...invoiceScope, invoice: {
      projectId, status: "draft", currency, issueDate, dueDate: "2030-04-13",
      clientName: "Fixture Client", clientCompany: "Fixture Company", clientEmail: "exclude-address@example.invalid",
      notes: "PRIVATE_INVOICE_NOTE", lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: total }],
    } })).result.invoice;
  }
  async function issue(total: number, currency = "USD", issuedOn = through, at = asOf) {
    const invoice = await draft(total, currency);
    return (await recordInvoiceIssued({ ...invoiceScope, invoiceId: invoice.id, issuedOn, asOf: at,
      expectedUpdatedAt: invoice.updatedAt, requestId: randomUUID(),
    })).result.invoice;
  }
  async function pay(invoiceId: string, amountMinor: number, description: string, currency = "USD", date = through) {
    const transaction = (await addFinanceTransaction({ ...ledgerScope, transaction: {
      description, amountMinor, date, currency, category: "Sales income",
    } })).result.transaction;
    await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot,
      transactionId: transaction.id, invoiceId, expectedMatchId: null });
    return transaction.id;
  }
  async function expense(projectId: string | null, amountMinor: number, description: string, currency = "USD", spentOn = through, attachment = false) {
    return (await recordFinanceExpense({ ...ledgerScope, projectRoot: projectsRoot, asOf: nextDay, input: {
      tenant_id: tenantId, request_id: randomUUID(), spent_on: spentOn, description,
      amount_minor: amountMinor, currency, category: "Travel", project_id: projectId,
      ...(attachment ? { receipt_reference: "Original parking receipt", attachment: {
        file_name: "Parking.pdf", media_type: "application/pdf", content_base64: receiptBytes.toString("base64"),
      } } : {}),
    } })).transactionId;
  }

  const issued = await issue(25_001);
  const international = await draft(12_000, "CAD");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: international.id, status: "sent" });
  const withDeposit = await draft(30_000, "EUR");
  const unpaidDraft = await draft(45_000);
  const voidInvoice = await draft(29_000);
  const future = await issue(500, "USD", tomorrow, nextDay);
  const otherInvoice = await draft(22_000, "USD", other.id);

  const payment = await pay(issued.id, 10_000, "Matched job payment");
  const canadianPayment = await pay(international.id, 6_000, "International payment", "CAD");
  const deposit = await pay(withDeposit.id, 7_000, "Matched draft deposit", "EUR");
  const voidPayment = await pay(issued.id, 125, "Voided payment");
  const futurePayment = await pay(issued.id, 175, "Future payment", "USD", tomorrow);
  const mismatched = await pay(issued.id, 222, "Currency-mismatched payment");
  await voidFinanceTransaction({ ...ledgerScope, transactionId: voidPayment });
  await pay(voidInvoice.id, 400, "Payment on void invoice");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: voidInvoice.id, status: "void" });
  await pay(otherInvoice.id, 300, "Other job payment");
  await addFinanceTransaction({ ...ledgerScope, transaction: {
    description: "Unmatched payment", amountMinor: 2_222, date: through, currency: "USD", category: "Sales income",
  } });

  const cost = await expense(project.id, 1_234, "Venue parking", "USD", through, true);
  const canadianCost = await expense(project.id, 876, "International transport", "CAD");
  const voidCost = await expense(project.id, 543, "Voided expense");
  await voidFinanceTransaction({ ...ledgerScope, transactionId: voidCost });
  const testCost = await expense(project.id, 333, "Test expense");
  const historicalTransfer = await expense(project.id, 111, "Linked historical transfer");
  const futureCost = await expense(project.id, 555, "Future expense", "USD", tomorrow);
  await expense(null, 1_400, "Unassigned same-name expense");
  await expense(other.id, 800, "Other job cost");
  const rawLedger = JSON.parse(await readFile(ledgerPath, "utf8"));
  rawLedger.transactions.find((row: { id: string }) => row.id === testCost).testMode = true;
  rawLedger.transactions.find((row: { id: string }) => row.id === historicalTransfer).category = "Transfer";
  rawLedger.transactions.find((row: { id: string }) => row.id === mismatched).currency = "EUR";
  await writeFile(ledgerPath, JSON.stringify(rawLedger), "utf8");

  // Represent an older document import whose reference was carried in notes.
  const legacyInvoices = JSON.parse(await readFile(invoicePath, "utf8"));
  const legacy = legacyInvoices.invoices.find((row: { id: string }) => row.id === international.id);
  legacy.source = "document_analysis";
  legacy.notes = "Original invoice number: LEGACY-240\nPRIVATE_INVOICE_NOTE";
  await writeFile(invoicePath, JSON.stringify(legacyInvoices), "utf8");

  const beforeOriginal = (await read(project.id))!;
  const original = (await setInvoiceOriginal({ ...invoiceScope, invoiceId: issued.id, input: {
    tenant_id: tenantId, expected_updated_at: issued.updatedAt,
    attachment: { file_name: "Original invoice.pdf", media_type: "application/pdf", content_base64: receiptBytes.toString("base64") },
  } })).result.invoice;
  const saved = (await read(project.id))!;
  assert.notEqual(saved.export_revision, empty.export_revision);
  assert.notEqual(saved.export_revision, beforeOriginal.export_revision);
  assert.deepEqual(saved.document, beforeOriginal.document, "Adding an original changes the invoice evidence without changing ledger rows.");
  assert.deepEqual(saved.invoices.find(row => row.id === issued.id)?.originalAttachment, original.originalAttachment);
  assert.equal(original.originalAttachment?.sha256, createHash("sha256").update(receiptBytes).digest("hex"));
  assert.doesNotMatch(JSON.stringify(saved), /content_base64/u);
  assert.deepEqual(new Set(saved.invoices.map(row => row.id)), new Set([issued.id, international.id, withDeposit.id]));
  assert.equal(saved.invoices.some(row => row.id === unpaidDraft.id), false);
  assert.equal(saved.invoices.find(row => row.id === international.id)?.originalInvoiceNumber, "LEGACY-240");
  assert.equal(saved.invoices.find(row => row.id === withDeposit.id)?.originalInvoiceNumber, undefined);
  assert.deepEqual(new Set(saved.document.transactions.map(row => row.id)),
    new Set([payment, canadianPayment, deposit, cost, canadianCost]));
  assert.equal(saved.document.transactions.find(row => row.id === canadianPayment)?.currency, "CAD");
  assert.equal(saved.document.transactions.find(row => row.id === canadianCost)?.amountMinor, -876);
  const attachment = saved.document.transactions.find(row => row.id === cost)?.receipt?.attachment;
  assert.equal(attachment?.sha256, createHash("sha256").update(receiptBytes).digest("hex"));
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_|exclude-address@example|Other job |Unassigned same-name|Voided |Test expense/);

  const later = (await read(project.id, new Date(asOf.getTime() + 30_000)))!;
  assert.equal(later.export_revision, saved.export_revision);
  assert.notEqual(later.as_of, saved.as_of);
  await expense(other.id, 777, "Other job added since export");
  assert.equal((await read(project.id))!.export_revision, saved.export_revision);
  const dayChanged = (await read(project.id, nextDay))!;
  assert.notEqual(dayChanged.export_revision, saved.export_revision);
  assert.equal(dayChanged.today, tomorrow);
  assert.ok(dayChanged.invoices.some(row => row.id === future.id));
  assert.ok(dayChanged.document.transactions.some(row => row.id === futureCost));
  assert.ok(dayChanged.document.transactions.some(row => row.id === futurePayment));

  const before = await Promise.all([readFile(ledgerPath, "utf8"), readFile(invoicePath, "utf8"), readFile(projectsPath, "utf8")]);
  assert.equal((await read(project.id))!.export_revision, saved.export_revision);
  assert.deepEqual(await Promise.all([readFile(ledgerPath, "utf8"), readFile(invoicePath, "utf8"), readFile(projectsPath, "utf8")]), before);

  const revisedReference = JSON.parse(before[1]);
  revisedReference.invoices.find((row: { id: string }) => row.id === international.id).originalInvoiceNumber = "SOURCE-241";
  await writeFile(invoicePath, JSON.stringify(revisedReference), "utf8");
  const revised = (await read(project.id))!;
  assert.equal(revised.invoices.find(row => row.id === international.id)?.originalInvoiceNumber, "SOURCE-241");
  assert.notEqual(revised.export_revision, saved.export_revision);
  assert.deepEqual(revised.document, saved.document);
  await writeFile(invoicePath, before[1], "utf8");

  const malformedReceipt = JSON.parse(before[0]);
  malformedReceipt.transactions.find((row: { id: string }) => row.id === cost).receipt.savedAt = "unverifiable";
  await writeFile(ledgerPath, JSON.stringify(malformedReceipt), "utf8");
  await assert.rejects(read(project.id), /accounting records could not be verified/u);
  await writeFile(ledgerPath, before[0], "utf8");

  const oversizedAllocation = JSON.parse(before[0]);
  oversizedAllocation.transactions.find((row: { id: string }) => row.id === payment).amountMinor = issued.totalMinor + 1;
  await writeFile(ledgerPath, JSON.stringify(oversizedAllocation), "utf8");
  await assert.rejects(read(project.id), /accounting records could not be verified/u);
  await writeFile(ledgerPath, before[0], "utf8");

  const badTotal = JSON.parse(before[1]);
  badTotal.invoices.find((row: { id: string }) => row.id === issued.id).totalMinor = 5;
  await writeFile(invoicePath, JSON.stringify(badTotal), "utf8");
  await assert.rejects(read(project.id), /accounting records could not be verified/u);
  await writeFile(invoicePath, before[1], "utf8");

  const duplicate = JSON.parse(before[2]);
  duplicate.records.push(duplicate.records.find((row: { id: string }) => row.id === project.id));
  await writeFile(projectsPath, JSON.stringify(duplicate), "utf8");
  await assert.rejects(read(project.id), /accounting records could not be verified/u);
  await writeFile(projectsPath, before[2], "utf8");

  await setInvoiceProjectLink({ ...invoiceScope, invoiceId: issued.id, projectsRoot, input: {
    tenant_id: tenantId, project_id: other.id, expected_updated_at: original.updatedAt, request_id: randomUUID(),
  } });
  const relinked = (await read(project.id))!;
  assert.notEqual(relinked.export_revision, saved.export_revision);
  assert.ok(!relinked.invoices.some(row => row.id === issued.id));
  assert.ok(!relinked.document.transactions.some(row => row.id === payment));
  assert.ok((await read(other.id))?.document.transactions.some(row => row.id === payment));

  const { app } = await import("../src/index.js");
  try {
    const route = (id: string) => "/api/business-workspaces/chicagoshots/projects/" + id + "/accounting-export";
    const login = async (sessionId: string) => {
      const response = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(response.statusCode, 200, response.body);
      return "Bearer " + response.json().token;
    };
    const authorization = await login("admin-jordan");
    const member = await login("client-chicagoshots");
    const headers = { authorization, "x-phantomforce-business": tenantId };
    const owner = await app.inject({ method: "GET", url: route(project.id), headers });
    assert.equal(owner.statusCode, 200, owner.body);
    assert.equal(owner.headers["cache-control"], "private, no-store");
    const expectedAt = new Date(owner.json().as_of);
    assert.deepEqual(owner.json(), { ok: true, tenant_id: tenantId,
      ...JSON.parse(JSON.stringify(await read(project.id, expectedAt))) });
    const unknown = await app.inject({ method: "GET", url: route(randomUUID()), headers });
    assert.equal(unknown.statusCode, 404);
    const invalid = await app.inject({ method: "GET", url: route("unverified"), headers });
    assert.equal(invalid.statusCode, 400);
    const noScope = await app.inject({ method: "GET", url: route(project.id), headers: { authorization } });
    assert.equal(noScope.statusCode, 403);
    const wrongScope = await app.inject({ method: "GET", url: route(project.id),
      headers: { authorization, "x-phantomforce-business": "phantomforce" } });
    assert.equal(wrongScope.statusCode, 403);
    const denied = await app.inject({ method: "GET", url: route(project.id), headers: { ...headers, authorization: member } });
    assert.equal(denied.statusCode, 403);
    const anonymous = await app.inject({ method: "GET", url: route(project.id) });
    assert.equal(anonymous.statusCode, 401);
    assert.equal(anonymous.headers["cache-control"], "private, no-store");
    for (const response of [unknown, invalid, noScope, wrongScope, denied, anonymous]) {
      assert.equal(response.json().document, undefined);
      assert.equal(response.json().invoices, undefined);
    }
    await writeFile(ledgerPath, "{", "utf8");
    const corrupt = await app.inject({ method: "GET", url: route(project.id), headers });
    assert.equal(corrupt.statusCode, 503);
    assert.equal(corrupt.headers["cache-control"], "private, no-store");
    assert.equal(corrupt.json().document, undefined);
  } finally {
    await app.close();
  }
  console.log("PASS ChicagoShots project Accounting export scope, mixed currencies, receipt evidence, snapshot revision, source failures, and authenticated route.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
