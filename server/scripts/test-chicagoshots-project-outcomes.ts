import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { attachDatabaseSession, type AccessSession } from "../src/access/session.js";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import {
  readChicagoShotsProjectOutcomes, registerChicagoShotsProjectOutcomesRoutes,
} from "../src/business-workspaces/chicagoshots-project-outcomes.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { addFinanceTransaction, setFinanceInvoiceMatch } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

const root = await mkdtemp(join(tmpdir(), "pf-project-outcomes-"));
const projectsRoot = join(root, "projects");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const projectsPath = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
const invoicePath = join(invoicesRoot, tenantId + ".json");
const ledgerPath = join(ledgerRoot, tenantId + ".json");
const previousProjectRoot = process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = projectsRoot;
const asOf = new Date("2030-04-05T04:45:00Z"); // April 4, 11:45 p.m. in Chicago.
const afterMidnight = new Date("2030-04-05T05:01:00Z");
const actor = "outcomes-fixture-actor";
const roots = { projectsRoot, invoicesRoot, ledgerRoot };
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const read = (days: 30 | 90 = 30) => readChicagoShotsProjectOutcomes({ ...roots, asOf, days });

const createProject = (title: string, completedOn?: string) => createBusinessRecord(tenantId, {
  kind: "project", title, ...(completedOn ? { status: "complete", completedOn } : {}),
}, actor, projectsRoot, undefined, { asOf });
const createDelivery = (projectId: string, deliveredOn: string) => createBusinessRecord(tenantId, {
  kind: "delivery", title: "PRIVATE_DELIVERY", status: "complete", projectId, deliveredOn, requestId: randomUUID(),
}, actor, projectsRoot, undefined, { asOf });

async function createDraft(projectId: string | undefined, amountMinor: number, currency: string) {
  return (await createInvoice({ ...invoiceScope, invoice: {
    projectId, currency, clientName: "PRIVATE_CLIENT", clientEmail: "private@example.test",
    issueDate: "2030-03-05", dueDate: "2030-04-10", notes: "PRIVATE_NOTES",
    lineItems: [{ description: "PRIVATE_LINE_ITEM", quantity: 1, unitPriceMinor: amountMinor }],
  } })).result.invoice;
}

async function issue(projectId: string | undefined, amountMinor: number, currency = "USD", late = false) {
  const draft = await createDraft(projectId, amountMinor, currency);
  return (await recordInvoiceIssued({
    ...invoiceScope, invoiceId: draft.id, expectedUpdatedAt: draft.updatedAt, requestId: randomUUID(),
    issuedOn: late ? "2030-04-05" : "2030-03-07", asOf: late ? afterMidnight : asOf,
  })).result.invoice;
}

async function pay(invoiceId: string, amountMinor: number, currency = "USD", date = "2030-03-03") {
  const result = await addFinanceTransaction({ ...ledgerScope, transaction: {
    date, amountMinor, currency, description: "PRIVATE_PAYMENT", category: "Sales income", sourceReference: randomUUID(),
  } });
  const transactionId = result.result.transaction.id;
  await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, invoiceId, transactionId, expectedMatchId: null });
  return transactionId;
}

try {
  const period = { days: 30, from: "2030-03-06", to: "2030-04-04" };
  const empty = {
    ...period, projectsStarted: 0, projectCreationDays: 0, projectsCompleted: 0,
    projectsDelivered: 0, projectsInvoiced: 0, projectsCollected: 0, projectsMissingIssueDate: 0,
  };
  assert.deepEqual(await read(), empty);
  for (const path of [projectsPath, invoicePath, ledgerPath]) await assert.rejects(readFile(path), { code: "ENOENT" });

  const collected = await createProject("PRIVATE_COLLECTED", "2030-03-01");
  const paidFlag = await createProject("PRIVATE_PAID_FLAG");
  const mixed = await createProject("PRIVATE_MIXED");
  const credit = await createProject("PRIVATE_CREDIT");
  const outside = await createProject("PRIVATE_OUTSIDE");
  const after = await createProject("PRIVATE_AFTER");
  const future = await createProject("PRIVATE_FUTURE");
  await createBusinessRecord("fixture-other-org", { kind: "project", title: "PRIVATE_OTHER_ORG" }, actor, projectsRoot);

  const delivery = await createDelivery(collected.id, "2030-03-02");
  await createDelivery(collected.id, "2030-03-03");
  const reopened = await createDelivery(paidFlag.id, "2030-03-06");
  await createDelivery(mixed.id, "2030-04-04");
  const onlyFutureDelivery = await createDelivery(credit.id, "2030-04-04");

  const projectDocument = JSON.parse(await readFile(projectsPath, "utf8"));
  const projectDate = (id: string) => projectDocument.records.find((row: { id: string }) => row.id === id);
  projectDate(collected.id).createdAt = "2030-03-06T06:01:00.000Z";
  projectDate(paidFlag.id).createdAt = "2030-03-06T20:00:00.000Z";
  projectDate(paidFlag.id).status = "complete"; // Legacy complete record without a recorded completion date.
  projectDate(mixed.id).createdAt = "2030-03-10T17:00:00.000Z";
  projectDate(credit.id).createdAt = "2030-04-05T04:40:00.000Z";
  projectDate(outside.id).createdAt = "2030-03-06T05:59:00.000Z";
  projectDate(after.id).createdAt = "2030-04-05T04:50:00.000Z";
  projectDate(future.id).createdAt = "2030-04-05T00:00:00.000Z";
  projectDate(reopened.id).status = "review";
  projectDate(onlyFutureDelivery.id).deliveredOn = "2030-04-05";
  await writeFile(projectsPath, JSON.stringify(projectDocument));

  const usd = await issue(collected.id, 1_000);
  const cad = await issue(collected.id, 900, "CAD");
  await pay(usd.id, 700);
  await pay(usd.id, 300, "USD", "2030-04-04");
  const matched = await pay(cad.id, 900, "CAD");
  const partial = await issue(paidFlag.id, 2_000);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: partial.id, status: "paid" });
  await pay(partial.id, 1_000);
  await pay(partial.id, 1_000, "USD", "2030-04-05");
  const dated = await issue(mixed.id, 1_000);
  await pay(dated.id, 1_000);
  const legacy = await createDraft(mixed.id, 500, "USD");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: legacy.id, status: "sent" });
  await issue(credit.id, -400);
  const voided = await issue(credit.id, 1_000);
  await setInvoiceStatus({ ...invoiceScope, invoiceId: voided.id, status: "void" });
  const draft = await createDraft(credit.id, 500, "USD");
  await pay(draft.id, 500);
  await pay((await issue(outside.id, 800)).id, 800);
  await issue(after.id, 1_000);
  await issue(future.id, 1_000, "USD", true);
  await issue(undefined, 1_000);

  const files = [projectsPath, invoicePath, ledgerPath];
  const before = await Promise.all(files.map(file => readFile(file, "utf8")));
  const report = {
    ...period, projectsStarted: 5, projectCreationDays: 3, projectsCompleted: 1,
    projectsDelivered: 2, projectsInvoiced: 3, projectsCollected: 1, projectsMissingIssueDate: 2,
  };
  assert.deepEqual(await read(), report);
  assert.deepEqual(await read(90), {
    ...report, days: 90, from: "2030-01-05",
    projectsStarted: 6, projectCreationDays: 4, projectsInvoiced: 4, projectsCollected: 2,
  });

  const app = Fastify({ logger: false });
  app.addHook("preHandler", async request => {
    const role = request.headers["x-fixture-role"] as AccessSession["orgRole"] | undefined;
    if (!role) return;
    const orgId = request.headers["x-fixture-org"] === "other" ? "fixture-other-org" : tenantId;
    attachDatabaseSession(request, {
      id: "db:fixture", authSessionId: "fixture", userId: actor, label: "Fixture session", role: "client",
      canManageAccess: false, orgRole: role, orgId,
      memberships: [{ orgId, orgName: "Fixture organization", role }],
      ...(request.headers["x-fixture-org"] !== "unbound" ? { businessTenantId: orgId } : {}),
    });
  });
  registerChicagoShotsProjectOutcomesRoutes(app, { ...roots, now: () => asOf });
  const route = "/api/business-workspaces/chicagoshots/project-outcomes";
  try {
    for (const [headers, status] of [
      [{}, 401], [{ "x-fixture-role": "member" }, 403],
      [{ "x-fixture-role": "owner", "x-fixture-org": "unbound" }, 403],
      [{ "x-fixture-role": "admin", "x-fixture-org": "other" }, 403],
    ] as const) {
      const response = await app.inject({ method: "GET", url: route, headers });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.doesNotMatch(response.body, /PRIVATE_|fixture-actor|projectsStarted/);
    }
    for (const role of ["owner", "admin"]) {
      const response = await app.inject({ method: "GET", url: route, headers: { "x-fixture-role": role } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.deepEqual(response.json(), { ok: true, tenant_id: tenantId, ...report });
      assert.doesNotMatch(response.body, /PRIVATE_|private@example|fixture-actor/);
      assert.ok(!response.body.includes(collected.id) && !response.body.includes(usd.id) && !response.body.includes(matched));
    }
    for (const query of ["days=3", "days=30&days=90", "days=30&tenant_id=fixture-other-org", "days=30&bare=true"]) {
      const response = await app.inject({ method: "GET", url: route + "?" + query, headers: { "x-fixture-role": "owner" } });
      assert.equal(response.statusCode, 400);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
  } finally {
    await app.close();
  }
  assert.deepEqual(await Promise.all(files.map(file => readFile(file, "utf8"))), before);

  const invalidProjectDates = JSON.parse(before[0]);
  invalidProjectDates.records.find((row: { id: string }) => row.id === collected.id).completedOn = "2030-02-30";
  invalidProjectDates.records.find((row: { id: string }) => row.id === delivery.id).deliveredOn = "not a date";
  await writeFile(projectsPath, JSON.stringify(invalidProjectDates));
  assert.deepEqual(await read(), { ...report, projectsCompleted: null, projectsDelivered: null });
  invalidProjectDates.records.push(invalidProjectDates.records[0]);
  await writeFile(projectsPath, JSON.stringify(invalidProjectDates));
  const unavailable = await read();
  assert.deepEqual(Object.values(unavailable).slice(3), Array(7).fill(null));
  await writeFile(projectsPath, before[0]);

  const badLedger = JSON.parse(before[2]);
  const original = badLedger.transactions.find((row: { id: string }) => row.id === matched);
  badLedger.transactions.push({ ...original, id: randomUUID() });
  await writeFile(ledgerPath, JSON.stringify(badLedger));
  assert.deepEqual(await read(), { ...report, projectsCollected: null });
  await writeFile(ledgerPath, before[2]);

  const badInvoices = JSON.parse(before[1]);
  badInvoices.invoices.push(badInvoices.invoices[0]);
  await writeFile(invoicePath, JSON.stringify(badInvoices));
  assert.deepEqual(await read(), {
    ...report, projectsInvoiced: null, projectsCollected: null, projectsMissingIssueDate: null,
  });
} finally {
  if (previousProjectRoot === undefined) delete process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
  else process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = previousProjectRoot;
  await rm(root, { recursive: true, force: true });
}

console.log("PASS ChicagoShots project outcomes cohort dates, exact delivery and collection, partial evidence, response privacy and scope.");
