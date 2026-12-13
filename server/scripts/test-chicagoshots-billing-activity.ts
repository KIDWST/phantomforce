import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { attachDatabaseSession, type AccessSession } from "../src/access/session.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readChicagoShotsBillingActivity, registerChicagoShotsBillingActivityRoutes } from "../src/business-workspaces/chicagoshots-billing-activity.js";
import { addFinanceTransaction, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

const root = await mkdtemp(join(tmpdir(), "pf-chicagoshots-billing-"));
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const invoicePath = join(invoicesRoot, tenantId + ".json");
const ledgerPath = join(ledgerRoot, tenantId + ".json");
const actor = "billing-fixture-owner";
const asOf = new Date("2030-04-05T04:45:00Z"); // April 4, 11:45 p.m. in Chicago.
const afterMidnight = new Date("2030-04-05T05:01:00Z");
const period = { from: "2030-04-01", to: "2030-04-04" };
const reading = { ...period, asOf, invoicesRoot, ledgerRoot };
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };

async function draft(amountMinor: number, currency = "USD", company = "Fixture client") {
  const result = await createInvoice({ ...invoiceScope, invoice: {
    currency, clientName: "Fixture name", clientCompany: company, clientEmail: "private@example.test",
    issueDate: "2030-03-15", dueDate: "2030-04-30", notes: "PRIVATE_NOTE",
    lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: amountMinor }],
  } });
  return result.result.invoice;
}

async function issue(amountMinor: number, issuedOn: string, currency = "USD", at = asOf) {
  const invoice = await draft(amountMinor, currency);
  const result = await recordInvoiceIssued({
    ...invoiceScope, invoiceId: invoice.id, expectedUpdatedAt: invoice.updatedAt,
    issuedOn, asOf: at, requestId: randomUUID(),
  });
  return result.result.invoice;
}

async function payment(invoiceId: string | null, amountMinor: number, date: string, currency = "USD") {
  const result = await addFinanceTransaction({
    ...ledgerScope, transaction: { date, amountMinor, currency, category: "Sales income", description: "PRIVATE_PAYMENT" },
  });
  const transactionId = result.result.transaction.id;
  if (invoiceId) await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, invoiceId, transactionId, expectedMatchId: null });
  return transactionId;
}

try {
  const empty = await readChicagoShotsBillingActivity({ ...reading, kind: "received", page: 2 });
  assert.deepEqual(empty, {
    ...period, today: period.to, kind: "received", sources: { invoices: true, payments: true },
    unrecordedIssuanceCount: 0, currencies: [], page: 1, pageSize: 20, total: 0, items: [],
  });
  await assert.rejects(readFile(invoicePath), { code: "ENOENT" });
  await assert.rejects(readFile(ledgerPath), { code: "ENOENT" });

  const prior = await issue(20_000, "2030-03-28");
  const billed = await issue(25_001, period.from);
  const markedPaid = await issue(2_001, period.to, "EUR");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: markedPaid.id, status: "paid" });
  const credit = await issue(-499, period.to, "CAD");
  const legacy = await draft(3_000);
  const legacySent = (await setInvoiceStatus({ ...invoiceScope, invoiceId: legacy.id, status: "sent" })).result.invoice;
  const deposit = await draft(5_000);
  const voided = await issue(4_000, period.to);
  await payment(voided.id, 500, period.to);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: voided.id, status: "void" });
  await issue(600, "2030-04-05", "USD", afterMidnight);
  await createInvoice({ tenantId: "fixture-other-org", actor, root: invoicesRoot, invoice: {
    clientName: "FOREIGN_CLIENT", lineItems: [{ description: "Foreign", quantity: 1, unitPriceMinor: 10 }],
  } });

  const priorPayment = await payment(prior.id, 8_000, period.from);
  const depositPayment = await payment(deposit.id, 700, period.to);
  await payment(billed.id, 200, "2030-03-31");
  await payment(billed.id, 300, "2030-04-05");
  const lateMatch = await payment(billed.id, 900, period.to);
  const reversed = await payment(billed.id, 350, period.to);
  await voidFinanceTransaction({ ...ledgerScope, transactionId: reversed });
  await payment(null, 9_000, period.to);
  await addFinanceTransaction({ ...ledgerScope, transaction: {
    date: period.to, amountMinor: 23_000, currency: "USD", category: "Transfers", description: "Unrelated cash flow",
  } });

  const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
  ledger.transactions.find((row: { id: string }) => row.id === lateMatch).invoiceMatch.matchedAt = afterMidnight.toISOString();
  await writeFile(ledgerPath, JSON.stringify(ledger));
  const beforeInvoices = await readFile(invoicePath, "utf8");
  const beforeLedger = await readFile(ledgerPath, "utf8");

  const issued = await readChicagoShotsBillingActivity({ ...reading, kind: "issued" });
  assert.deepEqual(issued.sources, { invoices: true, payments: true });
  assert.equal(issued.unrecordedIssuanceCount, 1);
  assert.equal(issued.total, 3);
  assert.deepEqual(issued.currencies, [
    { currency: "CAD", issuedMinor: -499, issuedCount: 1, receivedMinor: 0, receivedCount: 0 },
    { currency: "EUR", issuedMinor: 2_001, issuedCount: 1, receivedMinor: 0, receivedCount: 0 },
    { currency: "USD", issuedMinor: 25_001, issuedCount: 1, receivedMinor: 8_700, receivedCount: 2 },
  ]);
  assert.deepEqual(new Set(issued.items.map(row => row.invoiceId)), new Set([billed.id, credit.id, markedPaid.id]));
  assert.equal(issued.items.find(row => row.id === billed.id)?.date, period.from, "Use recorded issuance instead of the draft's invoice date.");

  const received = await readChicagoShotsBillingActivity({ ...reading, kind: "received" });
  assert.equal(received.total, 2);
  assert.deepEqual(received.items, [
    { id: depositPayment, invoiceId: deposit.id, invoiceNumber: deposit.number, clientLabel: "Fixture client",
      date: period.to, currency: "USD", amountMinor: 700 },
    { id: priorPayment, invoiceId: prior.id, invoiceNumber: prior.number, clientLabel: "Fixture client",
      date: period.from, currency: "USD", amountMinor: 8_000 },
  ]);
  assert.doesNotMatch(JSON.stringify({ issued, received }), /PRIVATE_|private@example|FOREIGN_CLIENT/);
  assert.deepEqual(await Promise.all([invoicePath, ledgerPath].map(file => readFile(file, "utf8"))), [beforeInvoices, beforeLedger]);
  const next = await readChicagoShotsBillingActivity({ ...reading, to: "2030-04-05", kind: "received", asOf: afterMidnight });
  assert.equal(next.total, 4);
  assert.ok(next.items.some(row => row.id === lateMatch && row.date === period.to), "A later match attributes cash to its real received date.");

  const badLedger = JSON.parse(beforeLedger);
  badLedger.transactions.find((row: { id: string }) => row.id === priorPayment).invoiceMatch.matchedAt = "invalid";
  await writeFile(ledgerPath, JSON.stringify(badLedger));
  const partial = await readChicagoShotsBillingActivity({ ...reading, kind: "received", page: 9 });
  assert.deepEqual(partial.sources, { invoices: true, payments: false });
  assert.equal(partial.page, 1);
  assert.equal(partial.total, null);
  assert.deepEqual(partial.items, []);
  assert.ok(partial.currencies.every(row => row.issuedCount === 1 && row.receivedCount === null && row.receivedMinor === null));
  const duplicateMatch = JSON.parse(beforeLedger);
  const originalMatch = duplicateMatch.transactions.find((row: { id: string }) => row.id === priorPayment);
  duplicateMatch.transactions.push({ ...originalMatch, id: "duplicated-match" });
  await writeFile(ledgerPath, JSON.stringify(duplicateMatch));
  assert.equal((await readChicagoShotsBillingActivity({ ...reading, kind: "received" })).total, null,
    "A duplicate match identifier cannot count one receipt twice.");
  await writeFile(ledgerPath, beforeLedger);

  const badInvoices = JSON.parse(beforeInvoices);
  badInvoices.invoices.find((row: { id: string }) => row.id === billed.id).totalMinor = 1;
  await writeFile(invoicePath, JSON.stringify(badInvoices));
  const unavailable = await readChicagoShotsBillingActivity({ ...reading, kind: "issued" });
  assert.deepEqual(unavailable.sources, { invoices: false, payments: false });
  assert.equal(unavailable.unrecordedIssuanceCount, null);
  assert.equal(unavailable.total, null);
  assert.deepEqual(unavailable.items, []);
  await writeFile(invoicePath, beforeInvoices);

  const pageDate = "2030-03-20";
  const pageIds: string[] = [];
  for (let index = 0; index < 21; index++) pageIds.push((await issue(100, pageDate)).id);
  const pageRequest = { ...reading, from: pageDate, to: pageDate, kind: "issued" } as const;
  const firstPage = await readChicagoShotsBillingActivity(pageRequest);
  const lastPage = await readChicagoShotsBillingActivity({ ...pageRequest, page: 9 });
  assert.equal(firstPage.items.length, 20);
  assert.equal(lastPage.page, 2);
  assert.equal(lastPage.total, 21);
  assert.equal(lastPage.currencies[0]?.issuedMinor, 2_100);
  assert.deepEqual([...firstPage.items, ...lastPage.items].map(row => row.id),
    pageIds.sort((left, right) => left.localeCompare(right)));

  const app = Fastify({ logger: false });
  app.addHook("preHandler", async request => {
    const role = request.headers["x-fixture-role"] as AccessSession["orgRole"] | undefined;
    if (role === undefined) return;
    const orgId = request.headers["x-fixture-org"] === "other" ? "fixture-other-org" : tenantId;
    attachDatabaseSession(request, {
      id: "db:fixture", authSessionId: "fixture", userId: "fixture", label: "Fixture session", role: "client",
      canManageAccess: false, orgRole: role, orgId,
      memberships: [{ orgId, orgName: "Fixture organization", role: role ?? "member" }],
      ...(request.headers["x-fixture-org"] !== "unbound" ? { businessTenantId: orgId } : {}),
    });
  });
  registerChicagoShotsBillingActivityRoutes(app, { now: () => asOf, invoicesRoot, ledgerRoot });
  try {
    const path = "/api/business-workspaces/chicagoshots/billing-activity";
    const query = "from=2030-04-01&to=2030-04-04&kind=received";
    const endpoint = path + "?" + query;
    for (const [headers, expected] of [
      [{}, 401],
      [{ "x-fixture-role": "member" }, 403],
      [{ "x-fixture-role": "admin", "x-fixture-org": "other" }, 403],
      [{ "x-fixture-role": "owner", "x-fixture-org": "unbound" }, 403],
    ] as const) {
      const response = await app.inject({ method: "GET", url: endpoint, headers });
      assert.equal(response.statusCode, expected);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.doesNotMatch(response.body, /Fixture client|invoiceNumber|PRIVATE_/);
    }
    for (const role of ["owner", "admin"]) {
      const response = await app.inject({ method: "GET", url: endpoint + "&page=1&tenant_id=" + tenantId,
        headers: { "x-fixture-role": role } });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.deepEqual(response.json(), { ok: true, tenant_id: tenantId, ...received });
    }
    for (const badQuery of [
      "from=2030-02-30&to=2030-04-04&kind=issued", "from=2030-04-04&to=2030-04-01&kind=issued",
      "from=2030-04-01&to=2030-04-05&kind=issued", query + "&page=0",
      query + "&tenant_id=fixture-other-org", query + "&kind=issued",
    ]) {
      const response = await app.inject({ method: "GET", url: path + "?" + badQuery, headers: { "x-fixture-role": "owner" } });
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
  } finally {
    await app.close();
  }

  const secondLegacy = await draft(2_500);
  const legacyPaid = (await setInvoiceStatus({ ...invoiceScope, invoiceId: secondLegacy.id, status: "paid" })).result.invoice;
  const legacyPayment = await payment(legacyPaid.id, 2_500, period.from);
  const legacyLedger = await readFile(ledgerPath, "utf8");
  const legacyDocument = JSON.parse(await readFile(invoicePath, "utf8"));
  const paidSnapshot = legacyDocument.invoices.find((row: { id: string }) => row.id === legacyPaid.id);
  paidSnapshot.clientContactId = randomUUID();
  paidSnapshot.projectId = randomUUID();
  paidSnapshot.notes = "Original   billing notes";
  paidSnapshot.legacyProviderRef = "saved-provider-reference";
  const unaffectedSnapshot = legacyDocument.invoices.find((row: { id: string }) => row.id === billed.id);
  unaffectedSnapshot.legacyProviderRef = "unrelated-provider-reference";
  await writeFile(invoicePath, JSON.stringify(legacyDocument));
  const legacyBytes = await readFile(invoicePath, "utf8");
  const beforeRepair = await readChicagoShotsBillingActivity({ ...reading, kind: "issued" });
  assert.equal(beforeRepair.unrecordedIssuanceCount, 2);
  assert.equal(beforeRepair.total, 3);

  const recordHistorical = {
    ...invoiceScope, mode: "historical" as const, asOf, invoiceId: legacySent.id,
    issuedOn: period.from, expectedUpdatedAt: legacySent.updatedAt, requestId: randomUUID(),
  };
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, mode: undefined }), { code: "INVOICE_ISSUANCE_STATUS_CONFLICT" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, issuedOn: "2030-02-30" }), { code: "INVOICE_ISSUANCE_INPUT_INVALID" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, issuedOn: "2030-04-05" }), { code: "INVOICE_ISSUANCE_DATE_FUTURE" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, tenantId: "fixture-other-org" }), { code: "INVOICE_ISSUANCE_SCOPE" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, expectedUpdatedAt: "2030-03-01T00:00:00.000Z" }), { code: "INVOICE_ISSUANCE_STALE" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, invoiceId: deposit.id, expectedUpdatedAt: deposit.updatedAt }),
    { code: "INVOICE_ISSUANCE_STATUS_CONFLICT" });
  const voidSnapshot = legacyDocument.invoices.find((row: { id: string }) => row.id === voided.id);
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, invoiceId: voided.id, expectedUpdatedAt: voidSnapshot.updatedAt }),
    { code: "INVOICE_ISSUANCE_STATUS_CONFLICT" });
  assert.equal(await readFile(invoicePath, "utf8"), legacyBytes);

  const sentAttempts = await Promise.all(Array.from({ length: 3 }, () => recordInvoiceIssued(recordHistorical)));
  const [savedSent] = sentAttempts.filter(attempt => !attempt.result.replayed);
  assert.ok(savedSent);
  assert.equal(sentAttempts.filter(attempt => attempt.result.replayed).length, 2);
  assert.deepEqual(savedSent.result.invoice, { ...legacySent, issuedOn: period.from, updatedAt: savedSent.result.invoice.updatedAt });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, mode: undefined }), { code: "INVOICE_ISSUANCE_RETRY_CONFLICT" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, issuedOn: period.to }), { code: "INVOICE_ISSUANCE_RETRY_CONFLICT" });
  await assert.rejects(recordInvoiceIssued({ ...recordHistorical, expectedUpdatedAt: savedSent.result.invoice.updatedAt, requestId: randomUUID() }),
    { code: "INVOICE_ISSUANCE_STATUS_CONFLICT" });

  const paidRequest = { ...recordHistorical, invoiceId: legacyPaid.id, expectedUpdatedAt: legacyPaid.updatedAt,
    issuedOn: period.to, requestId: randomUUID() };
  const savedPaid = await recordInvoiceIssued(paidRequest);
  assert.equal(savedPaid.result.invoice.status, "paid");
  assert.equal(savedPaid.result.invoice.issueDate, paidSnapshot.issueDate);
  assert.ok(savedPaid.result.invoice.updatedAt > paidSnapshot.updatedAt);
  const repairedBytes = await readFile(invoicePath, "utf8");
  const repairedDocument = JSON.parse(repairedBytes);
  assert.deepEqual(repairedDocument.invoices.find((row: { id: string }) => row.id === legacyPaid.id), {
    ...paidSnapshot, issuedOn: period.to, updatedAt: savedPaid.result.invoice.updatedAt,
  });
  assert.deepEqual(repairedDocument.invoices.find((row: { id: string }) => row.id === billed.id), unaffectedSnapshot);
  const issueDateAudits = savedPaid.document.audit.filter(row => row.eventType === "invoice_issue_date_recorded");
  assert.deepEqual(issueDateAudits.map(row => [row.invoiceId, row.issuedOn, row.actor]),
    [[legacySent.id, period.from, actor], [legacyPaid.id, period.to, actor]]);
  assert.equal((await recordInvoiceIssued(paidRequest)).result.replayed, true);
  assert.equal(await readFile(invoicePath, "utf8"), repairedBytes);
  assert.equal(await readFile(ledgerPath, "utf8"), legacyLedger);

  const repairedIssued = await readChicagoShotsBillingActivity({ ...reading, kind: "issued" });
  assert.equal(repairedIssued.unrecordedIssuanceCount, 0);
  assert.equal(repairedIssued.total, 5);
  assert.deepEqual(repairedIssued.currencies.find(row => row.currency === "USD"),
    { currency: "USD", issuedMinor: 30_501, issuedCount: 3, receivedMinor: 11_200, receivedCount: 3 });
  assert.equal(repairedIssued.items.find(row => row.invoiceId === legacySent.id)?.date, period.from);
  assert.equal(repairedIssued.items.find(row => row.invoiceId === legacyPaid.id)?.date, period.to);
  const repairedReceived = await readChicagoShotsBillingActivity({ ...reading, kind: "received" });
  assert.equal(repairedReceived.items.find(row => row.id === legacyPayment)?.date, period.from);
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log("PASS ChicagoShots billing activity dates, matched receipts, currency totals, pagination, private route scope, and read-only evidence.");
console.log("PASS historical issue dates preserve sent and paid invoice snapshots, exact retries, and payment evidence.");
