import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Fastify from "fastify";
import { attachDatabaseSession, mintAccessSessionToken, readBearerToken, verifyAccessSessionTokenSid, type AccessSession } from "../src/access/session.js";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { bindBusinessRequest, CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import {
  readChicagoShotsUnbilledProjects, readStudioPriorities, registerChicagoShotsStudioPrioritiesRoute, registerChicagoShotsUnbilledProjectsRoute,
} from "../src/business-workspaces/studio-priorities.js";
import { addFinanceTransaction, setFinanceInvoiceMatch, voidFinanceTransaction } from "../src/finance/finance-ledger-store.js";
import { createInvoice, recordInvoiceIssued, type InvoiceStatus } from "../src/finance/invoice-store.js";
import { acceptProposalVersion, createProposalDraft, recordProposalSent, updateProposalDraft, type ProposalDraft } from "../src/proposals/proposal-store.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-studio-priorities-"));
const actor = "studio-priorities-fixture";
const projectsRoot = join(root, "project-records");
const projectPath = join(projectsRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
const invoicesRoot = join(root, "invoices");
const ledgerRoot = join(root, "ledger");
const proposalsRoot = join(root, "proposals");
const proposalsPath = join(proposalsRoot, tenantId + ".json");
const proposalScope = { tenantId, actor, root: proposalsRoot };
const invoiceScope = { tenantId, actor, root: invoicesRoot };
const ledgerScope = { tenantId, actor, root: ledgerRoot };
const asOf = new Date("2030-04-05T04:50:00Z");
const read = (canManageBilling = true) => readStudioPriorities({ asOf, canManageBilling, projectsRoot, invoicesRoot, ledgerRoot, proposalsRoot });
const readQueue = () => readChicagoShotsUnbilledProjects({ asOf, projectsRoot, invoicesRoot });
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

async function checkStudioRoutes(expected: Awaited<ReturnType<typeof readQueue>>, files: string[]) {
  const app = Fastify({ logger: false });
  const sessions = new Map<string, AccessSession>();
  function signedSession(role: "owner" | "admin" | "member", orgId = tenantId, bound = false) {
    const id = "db:fixture-" + randomUUID();
    sessions.set(id, {
      id, label: "Fixture session", role: "client", orgId, orgRole: role, canManageAccess: false,
      memberships: [{ orgId, orgName: "Fixture organization", role }],
      ...(bound ? { businessTenantId: orgId } : {}),
    });
    return "Bearer " + mintAccessSessionToken(id).token;
  }
  app.addHook("preHandler", async request => {
    const sid = verifyAccessSessionTokenSid(readBearerToken(request));
    const session = sid ? sessions.get(sid) : undefined;
    if (session) attachDatabaseSession(request, bindBusinessRequest(request, session));
  });
  registerChicagoShotsUnbilledProjectsRoute(app, { asOf, projectsRoot, invoicesRoot });
  registerChicagoShotsStudioPrioritiesRoute(app, { asOf, projectsRoot, invoicesRoot, ledgerRoot, proposalsRoot });
  const url = "/api/business-workspaces/chicagoshots/unbilled-projects";
  const owner = signedSession("owner");
  const admin = signedSession("admin");
  const member = signedSession("member");
  const other = signedSession("owner", "occasionally-odd", true);
  const [payload, signature] = owner.split(".");
  const badSignature = payload + "." + (signature[0] === "a" ? "b" : "a") + signature.slice(1);
  const readFiles = () => Promise.all(files.map(file => readFile(file, "utf8")));
  const before = await readFiles();
  try {
    for (const [headers, status] of [
      [{}, 401],
      [{ authorization: badSignature, "x-phantomforce-business": tenantId }, 401],
      [{ authorization: member, "x-phantomforce-business": tenantId }, 403],
      [{ authorization: owner }, 403],
      [{ authorization: other }, 403],
      [{ authorization: other, "x-phantomforce-business": tenantId }, 403],
    ] as const) {
      const response = await app.inject({ method: "GET", url, headers });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.ok(!Object.hasOwn(response.json(), "projects"), "The queue must stay private on every permission failure");
    }
    for (const authorization of [owner, admin]) {
      const response = await app.inject({ method: "GET", url, headers: { authorization, "x-phantomforce-business": tenantId } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.deepEqual(response.json(), { ok: true, tenant_id: tenantId, projects: expected });
    }
    const studioUrl = "/api/business-workspaces/chicagoshots/studio-priorities";
    const expectedStudio = await read();
    for (const [authorization, manager] of [[owner, true], [admin, true], [member, false]] as const) {
      const response = await app.inject({ url: studioUrl, headers: { authorization, "x-phantomforce-business": tenantId } });
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.deepEqual(response.json().awaitingQuotes, manager ? expectedStudio.awaitingQuotes : null);
      assert.deepEqual(response.json().dueProjects, expectedStudio.dueProjects);
      assert.doesNotMatch(response.body, /PRIVATE_QUOTE_/u);
    }
    for (const [headers, status] of [[{}, 401], [{ authorization: other }, 403]] as const) {
      const response = await app.inject({ url: studioUrl, headers });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.ok(!Object.hasOwn(response.json(), "awaitingQuotes"));
    }
    assert.deepEqual(await readFiles(), before, "Signed reads do not write projects, invoices, ledger or quotes");

    for (const index of [0, 1]) {
      const badData = "unavailable signed route fixture";
      await writeFile(files[index], badData, "utf8");
      try {
        const response = await app.inject({ method: "GET", url, headers: { authorization: owner, "x-phantomforce-business": tenantId } });
        assert.equal(response.statusCode, 503);
        assert.equal(response.headers["cache-control"], "private, no-store");
        assert.deepEqual(response.json(), { ok: false, code: "UNBILLED_PROJECTS_UNAVAILABLE",
          error: "Saved project and invoice links could not be verified." });
        assert.deepEqual(await readFiles(), before.map((source, fileIndex) => fileIndex === index ? badData : source),
          "A failed read does not rewrite a damaged source or any healthy file");
      } finally {
        await writeFile(files[index], before[index], "utf8");
      }
    }
  } finally {
    await app.close();
  }
}

async function checkQuoteFollowUps() {
  const create = async (client: string) => (await createProposalDraft({ ...proposalScope, proposal: {
    id: randomUUID(), pkg: "custom", status: "draft", client, contact: "PRIVATE_QUOTE_CONTACT",
    priceMinor: 32_001, currency: "USD", scope: ["PRIVATE_QUOTE_SCOPE"],
  } })).result;
  const select = (quote: ProposalDraft) => {
    const version = quote.versions.find(candidate => candidate.id === quote.activeVersionId);
    assert(version);
    return { ...proposalScope, proposalId: quote.id, expectedVersionId: version.id, expectedPayloadHash: version.payloadHash };
  };
  const send = async (quote: ProposalDraft, sentOn: string, now = asOf) => {
    const selection = select(quote);
    await recordProposalSent({ ...selection, versionId: selection.expectedVersionId, sentOn, now,
      evidenceReference: "PRIVATE_QUOTE_SEND_REFERENCE" });
    return { id: quote.id, versionId: selection.expectedVersionId, buyer: quote.client, title: null, sentOn };
  };

  const revised = await create("Revised buyer");
  const original = await send(revised, "2030-03-01");
  const editable = (await updateProposalDraft({ ...select(revised), patch: { client: "Buyer on revised version" } })).result;
  assert.deepEqual((await read()).awaitingQuotes, { count: 0, items: [] }, "A revision is not awaiting reply before its own receipt");
  const resent = await send(editable, "2030-03-03");
  assert.notEqual(resent.versionId, original.versionId);
  assert.deepEqual((await read()).awaitingQuotes, { count: 1, items: [resent] }, "Only the reopened, re-sent version is eligible");

  const oldest = await send(await create("Oldest verified buyer"), "2030-02-04");
  const tie = await send(await create("Same day buyer"), "2030-03-03");
  await send(await create("Outside preview"), "2030-04-04");
  await send(await create("Future to Chicago date"), "2030-04-05", new Date("2030-04-05T05:30:00Z"));
  const closed = await create("Closed quote");
  await send(closed, "2030-03-01");
  await updateProposalDraft({ ...select(closed), patch: { status: "lost" } });
  const accepted = await create("Accepted quote");
  const acceptedSelection = select(accepted);
  await send(accepted, "2030-03-01");
  await acceptProposalVersion({ ...acceptedSelection, versionId: acceptedSelection.expectedVersionId, acceptedOn: "2030-04-04",
    evidenceReference: "PRIVATE_QUOTE_ACCEPTANCE", now: asOf });
  const legacy = await create("Legacy manual sent status");
  const legacyBytes = await readFile(proposalsPath, "utf8");
  const withLegacy = JSON.parse(legacyBytes) as { proposals: ProposalDraft[] };
  const legacyStatus = withLegacy.proposals.find(quote => quote.id === legacy.id);
  assert(legacyStatus);
  legacyStatus.status = "sent";
  const saved = JSON.stringify(withLegacy);
  await writeFile(proposalsPath, saved, "utf8");

  const baseline = await read();
  assert.deepEqual(baseline.awaitingQuotes, {
    count: 4, items: [oldest, ...[resent, tie].sort((left, right) => left.id.localeCompare(right.id))],
  });
  assert.doesNotMatch(JSON.stringify(baseline.awaitingQuotes), /PRIVATE_QUOTE_|payloadHash|currency|priceMinor|contact/iu);
  assert.equal(await readFile(proposalsPath, "utf8"), saved);
  const changes: Array<(quote: ProposalDraft) => void> = [
    quote => { quote.activeVersionId = randomUUID(); },
    quote => { quote.versions.find(version => version.id === quote.activeVersionId)!.payloadHash = "1".repeat(64); },
    quote => { quote.sentReceipts!.at(-1)!.proposalId = randomUUID(); },
    quote => { quote.sentReceipts!.at(-1)!.payloadHash = "2".repeat(64); },
    quote => { quote.ws = "gridiron-queens"; },
    quote => { quote.acceptanceReceipt = { id: randomUUID() } as NonNullable<ProposalDraft["acceptanceReceipt"]>; },
  ];
  for (const tamper of changes) {
    const document = JSON.parse(saved) as { proposals: ProposalDraft[] };
    const quote = document.proposals.find(row => row.id === resent.id);
    assert(quote);
    tamper(quote);
    const tampered = JSON.stringify(document);
    await writeFile(proposalsPath, tampered, "utf8");
    assert.deepEqual(await read(), { ...baseline, awaitingQuotes: null }, "Unverifiable quote evidence affects only its own lane");
    assert.equal(await readFile(proposalsPath, "utf8"), tampered, "A quote follow-up read does not repair or rewrite saved evidence");
  }
  await writeFile(proposalsPath, "unavailable proposal source", "utf8");
  assert.deepEqual(await read(), { ...baseline, awaitingQuotes: null });
  assert.deepEqual(await read(false), {
    ...baseline, canManageBilling: false, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null, awaitingQuotes: null,
  }, "Staff still receives delivery and project priorities when private quote evidence is unreadable");
  await writeFile(proposalsPath, saved, "utf8");
}

try {
  const empty = { count: 0, items: [] };
  assert.deepEqual(await read(), { today: "2030-04-04", through: "2030-04-11", canManageBilling: true,
    dueProjects: empty, dueDeliveries: empty, unbilledWork: empty, invoiceDrafts: empty, overdueInvoices: empty, awaitingQuotes: empty });
  assert.deepEqual(await readQueue(), []);
  const [old, recent, today] = await Promise.all([
    project("Long overdue", "draft", { due: "2027-09-20" }),
    project("Recently overdue", "production", { due: "2030-04-02" }),
    project("Today", "review", { due: "2030-04-04", notes: "PRIVATE_PROJECT_NOTES" }),
    project("Cutoff day", "editing", { due: "2030-04-11" }),
    project("Beyond cutoff", "briefing", { due: "2030-04-12" }),
    project("Undated", "production"),
  ]);
  const shoot = await createBusinessRecord(tenantId, { kind: "shoot", title: "Not a project", status: "complete", due: "2030-03-01" }, actor, projectsRoot);
  const [newest, voidOnly, clientLink, noDate, hasInvoice, hasLegacySent, hasLegacyPaid, hasFutureIssue] = await Promise.all([
    project("Completed label only", "complete", { customer: "Same saved customer", completedOn: "2030-04-04", due: "2030-03-01" }),
    project("Void invoice only", "complete", { customer: "Saved customer", completedOn: "2030-04-02" }),
    project("Exact contact only", "complete", { clientContactId: randomUUID(), completedOn: "2030-04-01" }),
    project("Unknown completion date", "complete", { customer: "Saved customer" }),
    project("Already has invoice", "complete", { customer: "Same saved customer", completedOn: "2030-04-04" }),
    project("Completed label only", "complete", { customer: "Same saved customer", completedOn: "2030-04-04" }),
    project("Legacy paid invoice", "complete", { customer: "Saved customer", completedOn: "2030-04-04" }),
    project("Future documented issue date", "complete", { customer: "Saved customer", completedOn: "2030-04-04" }),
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
  const [standalone, sameDay, later, issuedDraft, legacySent, legacyPaid, futureIssue] = await Promise.all([
    invoice("draft", "2030-03-25", "CAD", -3_004, { issueDate: "2030-03-18", clientCompany: "Stored company name" }),
    invoice("draft", "2030-03-25", "USD", 0),
    invoice("draft", "2030-03-25", "USD", 10_000, { issueDate: "2030-03-21" }),
    invoice("draft", "2030-03-25", "USD", 4_000, { issueDate: "2030-03-16" }),
    invoice("sent", "2030-04-09"),
    invoice("paid", "2030-04-09"),
    invoice("sent", "2030-04-09", "USD", 0),
  ]);
  const invoicePath = partial.path;
  const rawInvoices = JSON.parse(await readFile(invoicePath, "utf8"));
  const directLinks = new Map([
    [linked.result.invoice.id, hasInvoice.id], [voided.result.invoice.id, voidOnly.id],
    [legacySent.result.invoice.id, hasLegacySent.id], [legacyPaid.result.invoice.id, hasLegacyPaid.id],
    [futureIssue.result.invoice.id, hasFutureIssue.id],
  ]);
  for (const row of rawInvoices.invoices) {
    if (directLinks.has(row.id)) row.projectId = directLinks.get(row.id);
    if (row.id === voided.result.invoice.id) row.status = "void";
    if (row.id === issuedDraft.result.invoice.id) row.issuedOn = "2030-03-16";
    if (row.id === futureIssue.result.invoice.id) row.issuedOn = "2030-04-05";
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

  await checkQuoteFollowUps();
  const paths = [projectPath, invoicePath, current.path, proposalsPath];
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
  assert.deepEqual(await read(false), { ...view, canManageBilling: false, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null, awaitingQuotes: null });
  assert.deepEqual(await Promise.all(paths.map(path => readFile(path, "utf8"))), before);

  await assert.rejects(readQueue(), /project and invoice links could not be verified/iu,
    "A duplicate project may not turn a conflicting row into a queue result");
  const queueRecords = JSON.parse(before[0]);
  const duplicateIndex = queueRecords.records.findLastIndex((row: typeof ambiguous) => row.id === ambiguous.id);
  queueRecords.records.splice(duplicateIndex, 1);
  const queueSource = JSON.stringify(queueRecords);
  await writeFile(projectPath, queueSource, "utf8");
  const allUnbilled = [newest, voidOnly, clientLink, noDate].map(({ id, version }) => ({ id, version }));
  assert.deepEqual(await readQueue(), allUnbilled,
    "The full queue keeps the fourth job without a completion date and excludes all exact non-void invoice links");
  assert.equal(await readFile(projectPath, "utf8"), queueSource);
  assert.equal(await readFile(invoicePath, "utf8"), before[1]);
  await checkStudioRoutes(allUnbilled, paths);
  const reopenedProject = await updateBusinessRecord(tenantId, clientLink.id, {
    status: "review", expectedVersion: clientLink.version,
  }, actor, projectsRoot, undefined, { asOf });
  const updatedProject = await updateBusinessRecord(tenantId, voidOnly.id, {
    notes: "Updated queue fixture", expectedVersion: voidOnly.version,
  }, actor, projectsRoot, undefined, { asOf });
  assert.equal(reopenedProject.completedOn, clientLink.completedOn);
  assert.deepEqual(await readQueue(), [newest, updatedProject, noDate].map(({ id, version }) => ({ id, version })),
    "Reopened projects leave the queue and rows carry the current saved version");

  const changeProject = (id: string, fields: Partial<typeof newest>) =>
    queueRecords.records.map((row: typeof newest) => row.id === id ? { ...row, ...fields } : row);
  await writeFile(projectPath, JSON.stringify({ ...queueRecords, records: changeProject(newest.id, { version: 0 }) }), "utf8");
  await assert.rejects(readQueue(), /project and invoice links could not be verified/iu);
  await writeFile(projectPath, JSON.stringify({ ...queueRecords, records: changeProject(newest.id, { id: "invalid-project-id" }) }), "utf8");
  await assert.rejects(readQueue(), /project and invoice links could not be verified/iu);
  await writeFile(projectPath, JSON.stringify({ ...queueRecords, records: [...queueRecords.records, { ...overdueDelivery, id: newest.id }] }), "utf8");
  await assert.rejects(readQueue(), /project and invoice links could not be verified/iu,
    "Reusing a project ID on a delivery is still ambiguous");
  await writeFile(projectPath, queueSource, "utf8");
  const invalidInvoiceDocument = JSON.parse(before[1]);
  const existingLinkedInvoice = invalidInvoiceDocument.invoices.find((row: { id: string }) => row.id === linked.result.invoice.id);
  invalidInvoiceDocument.invoices.push({ ...existingLinkedInvoice });
  await writeFile(invoicePath, JSON.stringify(invalidInvoiceDocument), "utf8");
  await assert.rejects(readQueue(), /project and invoice links could not be verified/iu);
  invalidInvoiceDocument.invoices.pop();
  existingLinkedInvoice.projectId = "unverified-link";
  await writeFile(invoicePath, JSON.stringify(invalidInvoiceDocument), "utf8");
  await assert.rejects(readQueue(), { code: "INVOICE_PROJECT_EVIDENCE_INVALID" });
  await writeFile(invoicePath, before[1], "utf8");

  await writeFile(current.path, "unavailable ledger source", "utf8");
  assert.deepEqual(await readQueue(), allUnbilled, "Unreadable payment evidence must not hide the unbilled-project queue");
  await writeFile(projectPath, before[0], "utf8");
  assert.deepEqual(await read(), { ...view, overdueInvoices: null });
  await writeFile(current.path, before[2], "utf8");
  await writeFile(invoicePath, "unavailable invoice source", "utf8");
  assert.deepEqual(await read(), { ...view, unbilledWork: null, invoiceDrafts: null, overdueInvoices: null });
  await writeFile(projectPath, queueSource, "utf8");
  await assert.rejects(readQueue());
  await writeFile(invoicePath, before[1], "utf8");
  await writeFile(projectPath, "unavailable project source", "utf8");
  assert.deepEqual(await read(), { ...view, dueProjects: null, dueDeliveries: null, unbilledWork: null });
  await assert.rejects(readQueue());
  partialRecords.records.push(foreign);
  await writeFile(projectPath, JSON.stringify(partialRecords), "utf8");
  assert.deepEqual(await read(), { ...view, dueProjects: null, dueDeliveries: null, unbilledWork: null });
  await assert.rejects(readQueue(), { code: "BUSINESS_RECORD_SCOPE_INVALID" });
  console.log("PASS Studio priorities, signed routes and exact-version quote follow-ups: scope, private caching, independent failures and read-only behavior.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
