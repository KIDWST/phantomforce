import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readStudioPriorities } from "../src/business-workspaces/studio-priorities.js";
import { readChicagoShotsProjectAccountingExport } from "../src/business-workspaces/chicagoshots-project-accounting-export.js";
import { addFinanceTransaction, recordReceivedInvoicePayment, setFinanceInvoiceMatch, voidFinanceInvoice, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, getInvoiceDocument, InvoiceStoreError, recordInvoiceIssued, setInvoiceStatus, type Invoice } from "../src/finance/invoice-store.js";
import { chicagoDate } from "../src/finance/recorded-business-date.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-chicago-invoice-void-"));
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const projectsRoot = join(root, "projects");
const actor = "fixture-owner";
const asOf = new Date("2030-04-05T04:45:00Z");
const today = "2030-04-04"; // Chicago is still on April 4.
const anotherBusiness = "phantomforce";
const invoices = { tenantId, actor, root: invoicesRoot };
const ledger = { tenantId, actor, root: ledgerRoot, invoiceRoot: invoicesRoot };
const authority = { ...invoices, ledgerRoot, asOf };
const invoicePath = join(invoicesRoot, tenantId + ".json");
const ledgerPath = join(ledgerRoot, tenantId + ".json");

Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", PHANTOMFORCE_ACCESS_DATA_DIR: join(root, "access"),
  DATABASE_URL: "", PHANTOMFORCE_BUSINESS_RECORDS_DIR: projectsRoot,
  PHANTOMFORCE_FINANCE_LEDGER_DIR: ledgerRoot, PHANTOMFORCE_INVOICE_DIR: invoicesRoot,
  PHANTOMFORCE_DATA_DIR: join(root, "data"), PHANTOM_LIVE_PROVIDERS_ENABLED: "false",
});

const request = (invoice: Invoice, changes: Record<string, unknown> = {}) => ({
  tenant_id: tenantId, request_id: randomUUID(), expected_updated_at: invoice.updatedAt,
  voided_on: today, reason: "Fixture booking cancelled.", ...changes,
});
const isCode = (code: string, statusCode?: number) => (error: unknown) =>
  error instanceof InvoiceStoreError && error.code === code && (statusCode === undefined || error.statusCode === statusCode);
const voidInvoice = (invoice: Invoice, changes: Record<string, unknown> = {}) =>
  voidFinanceInvoice({ ...authority, invoiceId: invoice.id, input: request(invoice, changes) });

try {
  const project = await createBusinessRecord(tenantId, { kind: "project", title: "Fixture project", status: "complete",
    completedOn: "2030-03-28", customer: "Fixture client" }, actor, projectsRoot, undefined, { asOf });
  const draft = async (extra: Record<string, unknown> = {}, selectedTenant = tenantId) =>
    (await createInvoice({ ...invoices, tenantId: selectedTenant, invoice: {
      issueDate: "2030-03-20", dueDate: "2030-03-28", clientName: "Fixture client", clientCompany: "Fixture company",
      clientEmail: "fixture@example.invalid", clientAddress: "Fixture address", currency: "USD", taxRatePct: 8,
      discountMinor: 123, notes: "Preserve fixture terms.", lineItems: [{ description: "Media service", quantity: 2, unitPriceMinor: 5000 }],
      ...extra,
    } })).result.invoice;
  const pending = await draft({ projectId: project.id });
  const unrelated = await draft();
  const issueInput = { ...invoices, invoiceId: pending.id, issuedOn: "2030-03-29",
    expectedUpdatedAt: pending.updatedAt, requestId: randomUUID(), asOf };
  const issued = (await recordInvoiceIssued(issueInput)).result.invoice;
  const pay = (invoice: Invoice, received_on = today) => recordReceivedInvoicePayment({
    ...ledger, invoiceId: invoice.id, asOf, input: {
      tenant_id: tenantId, request_id: randomUUID(), expected_updated_at: invoice.updatedAt,
      received_on, amount_minor: 1000, receipt_reference: "Original payment reference",
    },
  });
  const priorities = () => readStudioPriorities({ canManageBilling: true, projectsRoot, invoicesRoot, ledgerRoot, asOf });
  const projectSource = () => readChicagoShotsProjectAccountingExport({ projectId: project.id, projectsRoot, invoicesRoot, ledgerRoot, asOf });

  assert.equal((await priorities()).overdueInvoices?.items.some(row => row.id === issued.id), true);
  assert.equal((await projectSource())?.invoices.some(row => row.id === issued.id), true);
  await assert.rejects(voidInvoice(issued, { reason: "  " }), isCode("INVOICE_VOID_INPUT_INVALID", 400));
  await assert.rejects(voidInvoice(issued, { reason: "x".repeat(501) }), isCode("INVOICE_VOID_INPUT_INVALID", 400));
  await assert.rejects(voidInvoice(issued, { reason: "control\u0000character" }), isCode("INVOICE_VOID_INPUT_INVALID", 400));
  await assert.rejects(voidInvoice(issued, { tenant_id: anotherBusiness }), isCode("INVOICE_VOID_SCOPE", 403));
  await assert.rejects(voidInvoice(issued, { voided_on: "2030-04-05" }), isCode("INVOICE_VOID_DATE_FUTURE", 400));
  await assert.rejects(voidInvoice(issued, { voided_on: "2030-03-28" }), isCode("INVOICE_VOID_BEFORE_ISSUANCE", 400));
  await assert.rejects(voidInvoice(issued, { expected_updated_at: pending.updatedAt }), isCode("INVOICE_VOID_STALE", 409));
  await assert.rejects(voidFinanceInvoice({ ...authority, invoiceId: issued.number, input: request(issued) }),
    isCode("INVOICE_NOT_FOUND", 404));

  const payment = (await pay(issued)).result.transaction;
  const withPayment = await readFile(ledgerPath, "utf8");
  await assert.rejects(voidInvoice(issued), isCode("INVOICE_VOID_MATCHED_PAYMENTS", 409));
  assert.equal(await readFile(ledgerPath, "utf8"), withPayment);
  const forgedLedger = JSON.parse(withPayment);
  forgedLedger.transactions.find((row: { id: string }) => row.id === payment.id).currency = "EUR";
  await writeFile(ledgerPath, JSON.stringify(forgedLedger), "utf8");
  await assert.rejects(voidInvoice(issued), isCode("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503));
  await writeFile(ledgerPath, withPayment, "utf8");

  await voidFinanceTransaction({ ...ledger, transactionId: payment.id });
  const afterReversedReceipt = await readFile(ledgerPath, "utf8");
  const rawBefore = JSON.parse(await readFile(invoicePath, "utf8"));
  rawBefore.invoices.find((row: Invoice) => row.id === issued.id).historicSource = "KEEP ORIGINAL ISSUED SNAPSHOT";
  rawBefore.invoices.find((row: Invoice) => row.id === unrelated.id).historicSource = "KEEP OTHER SNAPSHOT";
  await writeFile(invoicePath, JSON.stringify(rawBefore), "utf8");
  const reasons = "Fixture booking cancelled.\nNo balance remains.";
  const input = request(issued, { reason: "  " + reasons + "  " });
  const action = { ...authority, invoiceId: issued.id, input };
  const attempts = await Promise.all([voidFinanceInvoice(action), voidFinanceInvoice(action)]);
  const initial = attempts.find(entry => !entry.result.replayed)!;
  const replay = attempts.find(entry => entry.result.replayed)!;
  assert.ok(initial && replay);
  assert.equal(initial.result.appliedUpdatedAt, initial.result.invoice.updatedAt);
  assert.ok(Date.parse(initial.result.appliedUpdatedAt) > Date.parse(issued.updatedAt));
  assert.deepEqual(initial.result.invoice, {
    ...issued, status: "void", voidedOn: today, voidReason: reasons, updatedAt: initial.result.appliedUpdatedAt,
  });
  assert.deepEqual(replay.result.invoice, initial.result.invoice);
  assert.equal(replay.document.version, initial.document.version);
  assert.equal(await readFile(ledgerPath, "utf8"), afterReversedReceipt);
  const rawAfter = JSON.parse(await readFile(invoicePath, "utf8"));
  assert.deepEqual(rawAfter.invoices.find((row: Invoice) => row.id === unrelated.id),
    rawBefore.invoices.find((row: Invoice) => row.id === unrelated.id));
  assert.deepEqual(rawAfter.invoices.find((row: Invoice) => row.id === issued.id),
    { ...rawBefore.invoices.find((row: Invoice) => row.id === issued.id), status: "void", voidedOn: today,
      voidReason: reasons, updatedAt: initial.result.appliedUpdatedAt });
  const audits = initial.document.audit.filter(entry => entry.eventType === "invoice_voided");
  assert.equal(audits.length, 1);
  assert.deepEqual({ ...audits[0], id: "", createdAt: "" }, {
    id: "", createdAt: "", invoiceId: issued.id, tenantId, actor, eventType: "invoice_voided",
    previousStatus: "sent", voidedOn: today, voidReason: reasons, summary: "Recorded a void for " + issued.number + ".",
  });
  assert.equal((await priorities()).overdueInvoices?.items.some(row => row.id === issued.id), false);
  assert.equal((await projectSource())?.invoices.some(row => row.id === issued.id), false);
  const oldIssue = await recordInvoiceIssued(issueInput);
  assert.equal(oldIssue.result.replayed, true);
  assert.equal(oldIssue.result.invoice.status, "void");
  assert.equal(oldIssue.result.invoice.issuedOn, issued.issuedOn);
  await assert.rejects(voidFinanceInvoice({ ...action, input: { ...input, reason: "Different decision." } }),
    isCode("INVOICE_VOID_RETRY_CONFLICT", 409));
  await assert.rejects(voidInvoice(initial.result.invoice), isCode("INVOICE_VOID_STATUS_CONFLICT", 409));
  await assert.rejects(pay(initial.result.invoice), isCode("INVOICE_PAYMENT_INELIGIBLE", 409));
  await assert.rejects(setInvoiceStatus({ ...invoices, invoiceId: issued.id, status: "draft" }),
    isCode("INVOICE_VOID_STATUS_CONFLICT", 409));

  // Payment evidence is needed for the first write, while the stored receipt proves the exact previous result.
  await writeFile(ledgerPath, "{", "utf8");
  assert.equal((await voidFinanceInvoice(action)).result.replayed, true);
  await assert.rejects(voidInvoice(unrelated), isCode("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503));
  await writeFile(ledgerPath, afterReversedReceipt, "utf8");
  const inconsistent = structuredClone(rawAfter);
  inconsistent.invoices.find((row: Invoice) => row.id === issued.id).voidReason = "Changed after storage";
  await writeFile(invoicePath, JSON.stringify(inconsistent), "utf8");
  await assert.rejects(voidFinanceInvoice(action), isCode("INVOICE_VOID_AUTHORITY_UNAVAILABLE", 503));
  await writeFile(invoicePath, JSON.stringify(rawAfter), "utf8");

  const draftVoid = (await voidInvoice(unrelated)).result.invoice;
  assert.equal(draftVoid.status, "void");
  assert.equal(draftVoid.issuedOn, undefined);
  const simultaneous = await draft();
  const paymentRace = await Promise.allSettled([pay(simultaneous), voidInvoice(simultaneous)]);
  assert.equal(paymentRace.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(paymentRace[0].status, "fulfilled");
  assert.ok(paymentRace[1].status === "rejected" && isCode("INVOICE_VOID_MATCHED_PAYMENTS")(paymentRace[1].reason));
  const matchTarget = await draft();
  const unassigned = (await addFinanceTransaction({ ...ledger, transaction: {
    description: "Unassigned evidence", amountMinor: 55, date: today, currency: "USD", category: "Sales income",
  } })).result.transaction;
  const matchRace = await Promise.allSettled([voidInvoice(matchTarget), setFinanceInvoiceMatch({
    ...ledger, transactionId: unassigned.id, invoiceId: matchTarget.id, expectedMatchId: null,
  })]);
  assert.equal(matchRace[0].status, "fulfilled");
  assert.ok(matchRace[1].status === "rejected" && matchRace[1].reason.message === "invoice_ineligible");

  const legacyPaid = await draft({ status: "paid" });
  await assert.rejects(voidInvoice(legacyPaid), isCode("INVOICE_VOID_STATUS_CONFLICT", 409));
  const { app } = await import("../src/index.js");
  try {
    const login = async (sessionId: string) => {
      const response = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(response.statusCode, 200, response.body);
      return "Bearer " + response.json().token;
    };
    const authorization = await login("admin-jordan");
    const member = await login("client-chicagoshots");
    const headers = { authorization, "x-phantomforce-business": tenantId };
    const target = await draft();
    const native = "/api/invoices/" + target.id + "/void";
    const legacy = "/api/invoices/" + target.id + "/status";
    const body = request(target, { voided_on: chicagoDate(new Date()) });
    const call = (url: string, payload: object, auth: Record<string, string> = headers) =>
      app.inject({ method: "POST", url, headers: auth, payload });

    const anonymous = await call(native, body, {});
    assert.equal(anonymous.statusCode, 401);
    assert.equal(anonymous.headers["cache-control"], "private, no-store");
    assert.equal((await call(native, body, { authorization })).statusCode, 403);
    assert.equal((await call(native, body, { ...headers, authorization: member })).statusCode, 403);
    assert.equal((await call(native, body, { authorization, "x-phantomforce-business": anotherBusiness })).statusCode, 403);
    assert.equal((await call(native, { ...body, tenant_id: anotherBusiness })).statusCode, 403);
    const { tenant_id: _missing, ...withoutScope } = body;
    assert.equal((await call(native, withoutScope)).statusCode, 400);
    const bypass = await call(legacy, { status: "void" });
    assert.equal(bypass.statusCode, 409);
    assert.equal(bypass.json().code, "INVOICE_VOID_ACTION_REQUIRED");
    const downgrade = await call("/api/invoices/" + legacyPaid.id + "/status", { status: "sent" });
    assert.equal(downgrade.statusCode, 409);
    const createBypass = await call("/api/invoices", { invoice: { status: "void", issueDate: "2030-01-01" } });
    assert.equal(createBypass.statusCode, 409);
    const good = await call(native, body);
    assert.equal(good.statusCode, 200, good.body);
    assert.equal(good.headers["cache-control"], "private, no-store");
    assert.equal(good.json().invoice.voidedOn, body.voided_on);
    assert.equal(good.json().invoice.status, "void");
    assert.equal(good.json().appliedUpdatedAt, good.json().invoice.updatedAt);
    assert.equal(good.json().replayed, false);
    const appliedAgain = await call(native, body);
    assert.equal(appliedAgain.statusCode, 200);
    assert.equal(appliedAgain.json().replayed, true);
    assert.equal((await call(legacy, { status: "draft" })).statusCode, 409);
    const ordinary = await draft();
    assert.equal((await call("/api/invoices/" + ordinary.id + "/status", { status: "sent" })).statusCode, 200);
    const other = await draft({}, anotherBusiness);
    const otherHeaders = { authorization, "x-phantomforce-business": anotherBusiness };
    assert.equal((await call("/api/invoices/" + other.id + "/status", { status: "void" }, otherHeaders)).statusCode, 200);
    assert.equal((await call("/api/invoices/" + other.id + "/status", { status: "draft" }, otherHeaders)).statusCode, 200);

    const issueEndpoint = (invoice: Invoice) => "/api/invoices/" + invoice.id + "/issue";
    const historicalBody = {
      tenant_id: tenantId, mode: "historical", issued_on: chicagoDate(new Date()),
      expected_updated_at: legacyPaid.updatedAt, request_id: randomUUID(),
    };
    const foreignLegacy = await draft({ status: "sent" }, anotherBusiness);
    const deniedHistory = [
      await call(issueEndpoint(legacyPaid), historicalBody, {}),
      await call(issueEndpoint(legacyPaid), historicalBody, { authorization }),
      await call(issueEndpoint(legacyPaid), historicalBody, { ...headers, authorization: member }),
      await call(issueEndpoint(legacyPaid), { ...historicalBody, tenant_id: anotherBusiness }),
      await call(issueEndpoint(foreignLegacy), {
        ...historicalBody, tenant_id: anotherBusiness, expected_updated_at: foreignLegacy.updatedAt,
      }, otherHeaders),
    ];
    assert.deepEqual(deniedHistory.map(response => response.statusCode), [401, 403, 403, 403, 403]);
    assert.ok(deniedHistory.every(response => response.headers["cache-control"] === "private, no-store"));
    assert.equal((await call(issueEndpoint(legacyPaid), { ...historicalBody, mode: "draft" })).statusCode, 400);
    const restored = await call(issueEndpoint(legacyPaid), historicalBody);
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.headers["cache-control"], "private, no-store");
    assert.equal(restored.json().replayed, false);
    assert.deepEqual(restored.json().invoice, {
      ...legacyPaid, issuedOn: historicalBody.issued_on, updatedAt: restored.json().invoice.updatedAt,
    });
    assert.equal(Object.hasOwn(restored.json().document, "issuanceRequests"), false);
    const confirmed = await call(issueEndpoint(legacyPaid), historicalBody);
    assert.equal(confirmed.statusCode, 200, confirmed.body);
    assert.equal(confirmed.json().replayed, true);
    const datedReport = await app.inject({ method: "GET", headers, url:
      "/api/business-workspaces/chicagoshots/billing-activity?kind=issued&from=" + historicalBody.issued_on + "&to=" + historicalBody.issued_on });
    assert.equal(datedReport.statusCode, 200, datedReport.body);
    assert.ok(datedReport.json().items.some((row: { invoiceId: string; date: string }) =>
      row.invoiceId === legacyPaid.id && row.date === historicalBody.issued_on));
    const normalDraft = await draft();
    const regularIssue = await call(issueEndpoint(normalDraft), {
      tenant_id: tenantId, issued_on: historicalBody.issued_on, expected_updated_at: normalDraft.updatedAt, request_id: randomUUID(),
    });
    assert.equal(regularIssue.statusCode, 200, regularIssue.body);
    assert.equal(regularIssue.json().invoice.status, "sent");

    const spendingDate = chicagoDate(new Date());
    const paidExpense = (await addFinanceTransaction({ ...ledger, transaction: {
      date: spendingDate, amountMinor: -1800, currency: "USD", category: "Equipment", description: "Fixture equipment cost",
    } })).result.transaction;
    const spendingReport = await app.inject({ method: "GET", headers, url:
      "/api/business-workspaces/chicagoshots/billing-activity?kind=spent&from=" + spendingDate + "&to=" + spendingDate });
    assert.equal(spendingReport.statusCode, 200, spendingReport.body);
    assert.ok(spendingReport.json().items.some((row: { id: string; date: string; amountMinor: number }) =>
      row.id === paidExpense.id && row.date === spendingDate && row.amountMinor === 1800));

    const expenseDetails = (auth: Record<string, string> = headers, query = "verify_expenses=1") =>
      app.inject({ method: "GET", url: "/api/finance/ledger?" + query, headers: auth });
    const deniedExpenses = await Promise.all([
      expenseDetails({}), expenseDetails({ authorization }), expenseDetails({ ...headers, authorization: member }),
      expenseDetails(otherHeaders),
    ]);
    assert.deepEqual(deniedExpenses.map(response => response.statusCode), [401, 403, 403, 403]);
    assert.ok(deniedExpenses.every(response => response.headers["cache-control"] === "private, no-store" &&
      !response.body.includes(paidExpense.id)));
    assert.equal((await expenseDetails(headers, "verify_expenses=true")).statusCode, 400);

    const ledgerBeforeRead = await readFile(ledgerPath, "utf8");
    const verifiedLedger = await expenseDetails();
    assert.equal(verifiedLedger.statusCode, 200, verifiedLedger.body);
    assert.equal(verifiedLedger.headers["cache-control"], "private, no-store");
    assert.equal(verifiedLedger.json().expense_evidence_verified, true);
    assert.equal(Object.hasOwn(verifiedLedger.json(), "payment_evidence_verified"), false);
    assert.deepEqual(verifiedLedger.json().document.transactions.find((row: { id: string }) => row.id === paidExpense.id), paidExpense);
    assert.equal(await readFile(ledgerPath, "utf8"), ledgerBeforeRead);

    const malformedLedger = JSON.parse(ledgerBeforeRead);
    malformedLedger.transactions.find((row: { id: string }) => row.id === paidExpense.id).currency = "not valid";
    await writeFile(ledgerPath, JSON.stringify(malformedLedger));
    try {
      const unverified = await expenseDetails();
      assert.equal(unverified.statusCode, 503, unverified.body);
      assert.equal(unverified.headers["cache-control"], "private, no-store");
      assert.equal(Object.hasOwn(unverified.json(), "document"), false);
      assert.equal((await expenseDetails(headers, "verify_payments=1")).statusCode, 200);
    } finally {
      await writeFile(ledgerPath, ledgerBeforeRead);
    }
  } finally {
    await app.close();
  }
  assert.equal((await getInvoiceDocument(tenantId, actor, invoicesRoot)).invoices.find(row => row.id === issued.id)?.status, "void");
  console.log("PASS audited ChicagoShots invoice void, exact retries, payment lock races, preserved evidence, and signed route scope.");
  console.log("PASS signed historical issue date route, ChicagoShots manager scope, correct dated report and existing draft issuance.");
  console.log("PASS signed spending evidence, exact native ledger read, current scope and raw-fact validation.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
