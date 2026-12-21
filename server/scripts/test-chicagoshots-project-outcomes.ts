import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { attachDatabaseSession, type AccessSession } from "../src/access/session.js";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import {
  readChicagoShotsProjectOutcomes, registerChicagoShotsProjectOutcomesRoutes,
} from "../src/business-workspaces/chicagoshots-project-outcomes.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { createProjectBookingService } from "../src/business-workspaces/project-booking-service.js";
import { createProjectBookingStore } from "../src/business-workspaces/project-booking-storage.js";
import { createProjectHandoffService } from "../src/business-workspaces/project-handoff-service.js";
import { createChicagoShotsCampaign } from "../src/phantom-ai/chicagoshots-campaign-store.js";
import { addFinanceTransaction, setFinanceInvoiceMatch } from "../src/finance/finance-ledger-store.js";
import { createInvoice, importInvoice, recordInvoiceIssued, setInvoiceStatus } from "../src/finance/invoice-store.js";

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

async function issue(projectId: string | undefined, amountMinor: number, currency = "USD", late = false, issuedOn = "2030-03-07") {
  const draft = await createDraft(projectId, amountMinor, currency);
  return (await recordInvoiceIssued({
    ...invoiceScope, invoiceId: draft.id, expectedUpdatedAt: draft.updatedAt, requestId: randomUUID(),
    issuedOn: late ? "2030-04-05" : issuedOn, asOf: late ? afterMidnight : asOf,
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
    paidWork: { jobs: 0, repeatClients: 0 },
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
    paidWork: { jobs: 1, repeatClients: 0 },
  };
  assert.deepEqual(await read(), report);
  assert.deepEqual(await read(90), {
    ...report, days: 90, from: "2030-01-05",
    projectsStarted: 6, projectCreationDays: 4, projectsInvoiced: 4, projectsCollected: 2,
  });

  const app = Fastify({ logger: false });
  let beforeSourceSend: (() => Promise<void>) | undefined;
  app.addHook("onSend", async (_request, _reply, payload) => {
    const change = beforeSourceSend;
    beforeSourceSend = undefined;
    await change?.();
    return payload;
  });
  const sessionFor = (role: NonNullable<AccessSession["orgRole"]>, orgId: string, bound = true): AccessSession => ({
    id: "db:fixture", authSessionId: "fixture", userId: actor, label: "Fixture session", role: "client",
    canManageAccess: false, orgRole: role, orgId,
    memberships: [{ orgId, orgName: "Fixture organization", role }],
    ...(bound ? { businessTenantId: orgId } : {}),
  });
  app.addHook("preHandler", async request => {
    const role = request.headers["x-fixture-role"] as AccessSession["orgRole"] | undefined;
    if (!role) return;
    const orgId = request.headers["x-fixture-org"] === "other" ? "fixture-other-org" : tenantId;
    attachDatabaseSession(request, sessionFor(role, orgId, request.headers["x-fixture-org"] !== "unbound"));
  });
  const bookingRoot = join(root, "website-requests");
  const campaignFile = join(root, "campaigns.json");
  const campaign = await createChicagoShotsCampaign({ name: "Paid sports fixture", template: "sports",
    targetOutcome: "Verify tracked paid work in fixture tests.", attributionTag: "FVPD.Winter 2026/Media#1", actor, root: campaignFile });
  const bookingSecret = randomBytes(64).toString("base64url");
  let bookingReady = true;
  let managerCurrent = true;
  let bookingReads = 0;
  const encryption = async () => ({ secret: bookingSecret, keyId: "synthetic-outcomes" });
  registerChicagoShotsProjectOutcomesRoutes(app, {
    ...roots, now: () => asOf, bookingRoot, campaignFile,
    bookingEncryption: async () => {
      bookingReads++;
      if (!bookingReady) throw new Error("PRIVATE_CUSTODY_FAILURE");
      return encryption();
    },
    loadCurrentSession: async id => id === "fixture" && managerCurrent ? sessionFor("owner", tenantId) : undefined,
  });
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
      const response = await app.inject({ method: "GET", url: route, headers: { "x-fixture-role": role, "x-phantomforce-business": tenantId } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.deepEqual(response.json(), {
        ok: true, tenant_id: tenantId, ...report, paidRequestSources: [{ source: "no-linked-request", jobs: 1 }], paidCampaigns: [],
        unlinkedCampaignTags: [],
      });
      assert.doesNotMatch(response.body, /PRIVATE_|private@example|fixture-actor/);
      assert.ok(!response.body.includes(collected.id) && !response.body.includes(usd.id) && !response.body.includes(matched));
    }
    for (const query of ["days=3", "days=30&days=90", "days=30&tenant_id=fixture-other-org", "days=30&bare=true"]) {
      const response = await app.inject({ method: "GET", url: route + "?" + query, headers: { "x-fixture-role": "owner" } });
      assert.equal(response.statusCode, 400);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
    assert.equal(bookingReads, 2, "The owner-only report reads the encrypted website request journal to check campaign tags.");

    const requestTime = asOf.getTime() - 8 * 60 * 60 * 1000;
    const now = () => requestTime;
    const store = createProjectBookingStore({ root: bookingRoot, encryption, now, authorize: () => true });
    const requests = createProjectBookingService({ store, now });
    const form = (await requests.publicForm()).form;
    const requestActor = { tenantId, userId: actor, authSessionId: "fixture" } as const;
    const handoff = createProjectHandoffService({
      root: bookingRoot, recordRoot: projectsRoot, encryption, now,
      loadCurrentSession: async () => sessionFor("owner", tenantId),
      authorize: async () => true, admitWrite: async () => {},
    });
    async function paidRequest(landingUrl: string, campaignTags: { campaignTag?: string; utmCampaign?: string; utmSource?: string; utmContent?: string } = {}, paymentCurrency = "USD", paymentAmount = 500) {
      const submitted = await requests.submit({
        idempotencyKey: "sample-" + randomUUID(), formId: form.formId, formVersion: form.version, formDigest: form.digest,
        answers: { project_type: "Sports or athlete", project_brief: "PRIVATE_REQUEST_BRIEF", name: "PRIVATE_REQUEST_NAME",
          email: "private@fixture.test" }, startedAt: requestTime - 10000, website: "",
        attribution: { landingUrl, utmSource: campaignTags.utmSource ?? "PRIVATE_SOURCE", utmCampaign: campaignTags.utmCampaign ?? "PRIVATE_CAMPAIGN",
          campaignTag: campaignTags.campaignTag ?? "", ...(campaignTags.utmContent ? { utmContent: campaignTags.utmContent } : {}) },
      });
      const source = (await handoff.get(requestActor, submitted.submission.id)).source;
      const { plan } = await handoff.create(requestActor, submitted.submission.id, {
        requestId: randomBytes(32).toString("base64url"), expectedRevision: source.revision,
        formDigest: source.formDigest, contentHash: source.contentHash,
      });
      assert.ok(plan);
      await updateBusinessRecord(tenantId, plan.id, { expectedVersion: plan.version, status: "complete",
        completedOn: "2030-03-01" }, actor, projectsRoot, undefined, { asOf });
      await createDelivery(plan.id, "2030-03-03");
      await pay((await issue(plan.id, paymentAmount, paymentCurrency)).id, paymentAmount, paymentCurrency, "2030-03-18");
      return plan;
    }
    const linked = await paidRequest("https://www.chicagoshots.com/sports/basketball-coverage/index.html?details=PRIVATE_QUERY",
      { campaignTag: campaign.attributionTag, utmCampaign: campaign.attributionTag, utmSource: "instagram", utmContent: "gq-reel-01" });
    await paidRequest("https://www.chicagoshots.com/sports/basketball-coverage/",
      { campaignTag: campaign.attributionTag, utmCampaign: campaign.attributionTag, utmSource: "instagram", utmContent: "gq-photo-carousel-02" }, "USD", 200);
    await paidRequest("https://chicagoshots.com/private-unknown-landing",
      { campaignTag: campaign.attributionTag, utmCampaign: "conflicting-campaign" });
    await paidRequest("https://www.chicagoshots.com/sports/basketball-coverage/", { utmCampaign: campaign.attributionTag, utmSource: "facebook" }, "CAD");
    await paidRequest("https://www.chicagoshots.com/sports/basketball-coverage/",
      { utmCampaign: "cs-wedding-2026-09-26", utmSource: "email", utmContent: "cs-wedding-discovery-email" });
    await requests.submit({
      idempotencyKey: "sample-" + randomUUID(), formId: form.formId, formVersion: form.version, formDigest: form.digest,
      answers: { project_type: "Sports or athlete", project_brief: "PRIVATE_NEW_REQUEST_BRIEF", name: "PRIVATE_NEW_REQUEST_NAME",
        email: "private-new@fixture.test" }, startedAt: requestTime - 10000, website: "",
      attribution: { landingUrl: "https://www.chicagoshots.com/sports/basketball-coverage/", utmSource: "email",
        utmMedium: "outreach", utmCampaign: "fvpd-winter-basketball", campaignTag: "" },
    });
    const scopedReport = () => app.inject({ method: "GET", url: route,
      headers: { "x-fixture-role": "owner", "x-phantomforce-business": tenantId } });
    const tagged = await scopedReport();
    assert.equal(tagged.statusCode, 200);
    assert.equal(tagged.headers["cache-control"], "private, no-store");
    assert.deepEqual(tagged.json().paidWork, { jobs: 6, repeatClients: 0 });
    assert.deepEqual(tagged.json().paidCampaigns, [{ campaignId: campaign.id, name: campaign.name, jobs: 3,
      amountsByCurrency: [{ currency: "CAD", totalMinor: 500 }, { currency: "USD", totalMinor: 700 }],
      paidChannels: [
        { source: "facebook", jobs: 1, amountsByCurrency: [{ currency: "CAD", totalMinor: 500 }] },
        { source: "instagram", jobs: 2, amountsByCurrency: [{ currency: "USD", totalMinor: 700 }] },
      ],
      paidPosts: [
        { source: "facebook", content: null, jobs: 1, amountsByCurrency: [{ currency: "CAD", totalMinor: 500 }] },
        { source: "instagram", content: "gq-photo-carousel-02", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 200 }] },
        { source: "instagram", content: "gq-reel-01", jobs: 1, amountsByCurrency: [{ currency: "USD", totalMinor: 500 }] },
      ] }]);
    assert.deepEqual(tagged.json().paidRequestSources.toSorted((a: { source: string }, b: { source: string }) => a.source.localeCompare(b.source)), [
      { source: "/sports/basketball-coverage", jobs: 4 }, { source: "landing-unavailable", jobs: 1 },
      { source: "no-linked-request", jobs: 1 },
    ]);
    assert.deepEqual(tagged.json().unlinkedCampaignTags, [
      { tag: "cs-wedding-2026-09-26", requests: 1, matchingPlans: 0, paidJobs: 1,
        amountsByCurrency: [{ currency: "USD", totalMinor: 500 }],
        paidPosts: [{ source: "email", content: "cs-wedding-discovery-email", jobs: 1,
          amountsByCurrency: [{ currency: "USD", totalMinor: 500 }] }] },
      { tag: "fvpd-winter-basketball", requests: 1, matchingPlans: 0, paidJobs: 0, amountsByCurrency: null, paidPosts: [] },
    ], "Unmatched request tags retain exact fully-paid job, invoice, source, and post-label evidence separately from saved campaigns.");
    assert.doesNotMatch(tagged.body, /PRIVATE_|fixture-actor|private@fixture|private-unknown-landing|https:\/\//u);
    assert.ok(!tagged.body.includes(linked.id) && !tagged.body.includes(linked.projectRequestSource!.submissionId));

    const savedCampaignFile = await readFile(campaignFile, "utf8");
    const changedCampaignFile = JSON.parse(savedCampaignFile);
    changedCampaignFile.campaigns[0].name = "PRIVATE_CHANGED_CAMPAIGN";
    beforeSourceSend = () => writeFile(campaignFile, JSON.stringify(changedCampaignFile));
    const changedCampaign = (await scopedReport()).json();
    assert.deepEqual(changedCampaign.paidWork, { jobs: 6, repeatClients: 0 });
    assert.equal(changedCampaign.paidCampaigns, null, "A campaign journal change during response sending invalidates its attribution summary.");
    assert.equal(changedCampaign.unlinkedCampaignTags, null, "A campaign change during response sending invalidates the unlinked-tag summary.");
    await writeFile(campaignFile, savedCampaignFile);

    const beforeUnavailable = await Promise.all(files.map(file => readFile(file, "utf8")));
    const changedPlan = JSON.parse(beforeUnavailable[0]);
    changedPlan.records.find((record: { id: string }) => record.id === linked.id).title = "PRIVATE_CHANGED_PLAN";
    beforeSourceSend = () => writeFile(projectsPath, JSON.stringify(changedPlan));
    const lateChange = (await scopedReport()).json();
    assert.deepEqual(lateChange.paidWork, { jobs: 6, repeatClients: 0 });
    assert.equal(lateChange.paidRequestSources, null);
    assert.equal(lateChange.paidCampaigns, null);
    assert.equal(lateChange.unlinkedCampaignTags, null);
    await writeFile(projectsPath, beforeUnavailable[0]);

    bookingReady = false;
    const offline = (await scopedReport()).json();
    assert.deepEqual(offline.paidWork, { jobs: 6, repeatClients: 0 });
    assert.equal(offline.paidRequestSources, null);
    assert.equal(offline.paidCampaigns, null);
    assert.equal(offline.unlinkedCampaignTags, null);
    bookingReady = true;
    managerCurrent = false;
    const revoked = await scopedReport();
    assert.ok([200, 403].includes(revoked.statusCode));
    assert.equal(revoked.json().paidRequestSources ?? null, null);
    managerCurrent = true;

    const conflicted = JSON.parse(beforeUnavailable[0]);
    conflicted.records.find((record: { id: string }) => record.id === linked.id).projectRequestSource.contentHash = "0".repeat(64);
    await writeFile(projectsPath, JSON.stringify(conflicted));
    const mismatch = (await scopedReport()).json();
    assert.deepEqual(mismatch.paidWork, { jobs: 6, repeatClients: 0 });
    assert.equal(mismatch.paidRequestSources, null);
    assert.equal(mismatch.paidCampaigns, null);
    await Promise.all(files.map((file, i) => writeFile(file, before[i])));
  } finally {
    await app.close();
  }
  assert.deepEqual(await Promise.all(files.map(file => readFile(file, "utf8"))), before);

  const invalidProjectDates = JSON.parse(before[0]);
  invalidProjectDates.records.find((row: { id: string }) => row.id === collected.id).completedOn = "2030-02-30";
  invalidProjectDates.records.find((row: { id: string }) => row.id === delivery.id).deliveredOn = "not a date";
  await writeFile(projectsPath, JSON.stringify(invalidProjectDates));
  assert.deepEqual(await read(), { ...report, projectsCompleted: null, projectsDelivered: null, paidWork: null });
  invalidProjectDates.records.push(invalidProjectDates.records[0]);
  await writeFile(projectsPath, JSON.stringify(invalidProjectDates));
  const unavailable = await read();
  assert.deepEqual(Object.values(unavailable).slice(3), Array(8).fill(null));
  await writeFile(projectsPath, before[0]);

  const badLedger = JSON.parse(before[2]);
  const original = badLedger.transactions.find((row: { id: string }) => row.id === matched);
  badLedger.transactions.push({ ...original, id: randomUUID() });
  await writeFile(ledgerPath, JSON.stringify(badLedger));
  assert.deepEqual(await read(), { ...report, projectsCollected: null, paidWork: null });
  await writeFile(ledgerPath, before[2]);

  const badInvoices = JSON.parse(before[1]);
  badInvoices.invoices.push(badInvoices.invoices[0]);
  await writeFile(invoicePath, JSON.stringify(badInvoices));
  assert.deepEqual(await read(), {
    ...report, projectsInvoiced: null, projectsCollected: null, projectsMissingIssueDate: null, paidWork: null,
  });
  await writeFile(invoicePath, before[1]);

  async function completedJob(title: string, completedOn: string, deliveredOn: string) {
    const project = await createProject(title, completedOn);
    await createDelivery(project.id, deliveredOn);
    return project;
  }

  const earlier = await completedJob("PRIVATE_HISTORICAL_IMPORT", "2025-02-22", "2025-02-24");
  const imported = await importInvoice({ ...invoiceScope, input: {
    tenant_id: tenantId, idempotencyKey: randomUUID(), issuedOn: "2025-02-25", originalInvoiceNumber: "PRIVATE_ORIGINAL_42",
    invoice: {
      projectId: earlier.id, clientName: "PRIVATE_BILLING_NAME", clientCompany: "", clientEmail: "", clientAddress: "",
      currency: "USD", issueDate: "2025-02-25", dueDate: "2025-03-10",
      lineItems: [{ description: "PRIVATE_IMPORTED_LINE", quantity: 1, unitPriceMinor: 100 }],
      taxRatePct: 0, discountMinor: 0, notes: "",
    },
    originalAttachment: {
      file_name: "PRIVATE_OLD_INVOICE.pdf", media_type: "application/pdf",
      content_base64: Buffer.from("%PDF-1.7\nSynthetic historical paid work.\n%%EOF").toString("base64"),
    },
  } });
  await pay(imported.result.invoice.id, 100, "USD", "2025-02-26");

  const february = await completedJob("PRIVATE_LAST_QUARTER", "2030-02-20", "2030-02-22");
  await pay((await issue(february.id, 100, "USD", false, "2030-02-23")).id, 100, "USD", "2030-02-26");

  const returnJob = await completedJob("PRIVATE_RETURN_JOB", "2030-03-11", "2030-03-12");
  await createDelivery(returnJob.id, "2030-03-29");
  const returnUsd = await issue(returnJob.id, 1_000);
  await pay(returnUsd.id, 300, "USD", "2030-03-20"); // Store intentionally out of economic date order.
  await pay(returnUsd.id, 700, "USD", "2030-03-09");
  await pay((await issue(returnJob.id, 900, "CAD")).id, 900, "CAD", "2030-03-15");

  const returnAgain = await completedJob("PRIVATE_RETURN_AGAIN", "2030-03-22", "2030-03-22");
  await pay((await issue(returnAgain.id, 200)).id, 200, "USD", "2030-03-23");

  const sameDay = await completedJob("PRIVATE_SAME_DAY", "2030-03-12", "2030-03-12");
  await pay((await issue(sameDay.id, 150)).id, 150, "USD", "2030-03-12");
  const sameDayAgain = await completedJob("PRIVATE_SAME_DAY_AGAIN", "2030-03-10", "2030-03-12");
  await pay((await issue(sameDayAgain.id, 200)).id, 200, "USD", "2030-03-05");

  const lateDelivery = await completedJob("PRIVATE_DELIVERED_AFTER_PAYMENT", "2030-03-27", "2030-04-03");
  const lateInvoice = await issue(lateDelivery.id, 250);
  const latePaymentId = await pay(lateInvoice.id, 250, "USD", "2030-03-20");

  const partialJob = await completedJob("PRIVATE_PARTIAL_FINAL_INVOICE", "2030-03-20", "2030-03-25");
  await pay((await issue(partialJob.id, 100)).id, 100, "USD", "2030-03-24");
  await pay((await issue(partialJob.id, 1_000, "CAD")).id, 500, "CAD", "2030-03-24");
  await pay((await createDraft(partialJob.id, 500, "CAD")).id, 500, "CAD", "2030-03-24");

  const draftJob = await completedJob("PRIVATE_DRAFT_DEPOSIT", "2030-03-21", "2030-03-30");
  await pay((await createDraft(draftJob.id, 500, "USD")).id, 500, "USD", "2030-03-24");

  const undatedIssue = await completedJob("PRIVATE_UNDATED_ACTUAL_ISSUE", "2030-03-22", "2030-03-30");
  const undatedInvoice = await createDraft(undatedIssue.id, 500, "USD");
  await setInvoiceStatus({ ...invoiceScope, invoiceId: undatedInvoice.id, status: "paid" });
  await pay(undatedInvoice.id, 500, "USD", "2030-03-24");

  const ready = JSON.parse(await readFile(projectsPath, "utf8"));
  const returningClient = randomUUID();
  const concurrentClient = randomUUID();
  for (const record of ready.records as { id: string; clientContactId?: string; createdAt: string }[]) {
    // Supply verified client associations for the synthetic locally linked job records.
    if ([earlier.id, returnJob.id, returnAgain.id].includes(record.id)) record.clientContactId = returningClient;
    if ([sameDay.id, sameDayAgain.id].includes(record.id)) record.clientContactId = concurrentClient;
    if (record.id === earlier.id) record.createdAt = "2030-04-04T18:00:00.000Z";
  }
  await writeFile(projectsPath, JSON.stringify(ready));

  assert.deepEqual((await read()).paidWork, { jobs: 6, repeatClients: 1 });
  assert.deepEqual((await read(90)).paidWork, { jobs: 7, repeatClients: 1 });
  const beforeLastSplit = await readChicagoShotsProjectOutcomes({ ...roots, asOf: new Date("2030-03-19T01:00:00Z") });
  assert.deepEqual(beforeLastSplit.paidWork, { jobs: 3, repeatClients: 0 });
  const olderProjects = await readChicagoShotsProjectOutcomes({ ...roots, asOf: new Date("2030-04-21T19:00:00Z") });
  assert.deepEqual(olderProjects.paidWork, { jobs: 3, repeatClients: 1 });

  const savedInvoices = JSON.parse(await readFile(invoicePath, "utf8"));
  const clientless = savedInvoices.invoices.find((row: { id: string }) => row.id === lateInvoice.id);
  clientless.clientContactId = concurrentClient;
  await writeFile(invoicePath, JSON.stringify(savedInvoices));
  assert.deepEqual((await read()).paidWork, { jobs: 6, repeatClients: 1 });
  const inconsistentClients = structuredClone(savedInvoices);
  inconsistentClients.invoices.find((row: { id: string }) => row.id === returnUsd.id).clientContactId = concurrentClient;
  await writeFile(invoicePath, JSON.stringify(inconsistentClients));
  const conflictingClientOutcome = await read();
  assert.equal(conflictingClientOutcome.projectsInvoiced, null,
    "Invoice counts are unavailable when a project invoice points to a different client.");
  assert.equal(conflictingClientOutcome.projectsCollected, null,
    "Collected project counts are unavailable when a project invoice points to a different client.");
  assert.equal(conflictingClientOutcome.projectsMissingIssueDate, null,
    "Issue-date metrics are unavailable when client links conflict.");
  assert.equal(conflictingClientOutcome.paidWork, null,
    "Paid-work and campaign attribution are unavailable when project/client links conflict.");
  await writeFile(invoicePath, JSON.stringify(savedInvoices));

  const storedLedger = JSON.parse(await readFile(ledgerPath, "utf8"));
  const latePayment = storedLedger.transactions.find((row: { id: string }) => row.id === latePaymentId);
  const inconsistent = structuredClone(storedLedger);
  inconsistent.transactions.find((row: { id: string }) => row.id === latePaymentId).currency = "EUR";
  await writeFile(ledgerPath, JSON.stringify(inconsistent));
  assert.equal((await read()).paidWork, null);
  await writeFile(ledgerPath, JSON.stringify(storedLedger));
  await setFinanceInvoiceMatch({ ...ledgerScope, invoiceRoot: invoicesRoot, invoiceId: null,
    transactionId: latePaymentId, expectedMatchId: latePayment.invoiceMatch.id });
  assert.deepEqual((await read()).paidWork, { jobs: 5, repeatClients: 1 });
} finally {
  if (previousProjectRoot === undefined) delete process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR;
  else process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = previousProjectRoot;
  await rm(root, { recursive: true, force: true });
}

console.log("PASS ChicagoShots project cohorts, verified paid work and linked booking sources, concurrent change, historical imports, return clients, privacy and scope.");
