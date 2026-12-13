import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { BusinessRecord } from "../src/business-workspaces/business-records.js";
import { chicagoDate } from "../src/finance/recorded-business-date.js";
import {
  acceptProposalVersion,
  convertAcceptedProposal,
  createProposalDraft,
  deleteProposalDraft,
  getProposalDocument,
  ProposalPolicyError,
  publicProposalDocument,
  updateProposalDraft,
  type ProposalDraft,
} from "../src/proposals/proposal-store.js";

type TestHeaders = Record<string, string>;
type DraftSummary = { id: string; number: string; projectId: string; status: string };
type ProjectChoice = {
  id: string; title: string; customer: string; clientContactId: string; updatedAt: string; hasInvoices: boolean;
};
type DraftView = { ok: true; tenant_id: string; invoice: DraftSummary | null; projects: ProjectChoice[] };
type DraftSave = { ok: true; tenant_id: string; invoice: DraftSummary; created: boolean };

async function assertQuoteInvoiceDraftHttp(options: {
  app: FastifyInstance; owner: TestHeaders; member: TestHeaders; tenantId: string; quoteId: string;
  accepted: { version_id: string; payload_hash: string; acceptance_receipt_id: string; totalMinor: number; currency: string; evidenceReference: string };
  clientId: string;
}) {
  const { app, owner, member, tenantId, quoteId, accepted, clientId } = options;
  const { createBusinessRecord } = await import("../src/business-workspaces/business-records.js");
  const { createInvoice, getInvoiceDocument } = await import("../src/finance/invoice-store.js");
  const actor = "fixture-owner";
  const existingJob = await createBusinessRecord(tenantId, {
    kind: "project", status: "briefing", title: "Existing fixture project", customer: "League North", clientContactId: clientId,
  }, actor);
  const differentJob = await createBusinessRecord(tenantId, {
    kind: "project", status: "production", title: "Another fixture project", customer: "League North", clientContactId: clientId,
  }, actor);
  const missingClientJob = await createBusinessRecord(tenantId, {
    kind: "project", title: "Unavailable CRM fixture", clientContactId: randomUUID(),
  }, actor, undefined, async () => true);
  const noClientJob = await createBusinessRecord(tenantId, { kind: "project", title: "No CRM link fixture" }, actor);
  const foreignJob = await createBusinessRecord("foreign-quote-invoice-fixture", { kind: "project", title: "Other workspace fixture" }, actor);
  const unrelated = await createInvoice({ tenantId, actor, idempotencyKey: randomUUID(), invoice: {
    status: "draft", projectId: existingJob.id, clientContactId: clientId, clientName: "Prior fixture invoice",
    currency: accepted.currency, lineItems: [{ description: "Separate agreement", quantity: 1, unitPriceMinor: 500 }],
  } });

  const proposalUrl = `/api/proposals/${quoteId}/invoice-draft`;
  const query = `?tenant_id=${tenantId}`;
  const get = (headers: TestHeaders = owner, url = proposalUrl + query) => app.inject({ method: "GET", url, headers });
  const attempt = {
    tenant_id: tenantId, version_id: accepted.version_id, payload_hash: accepted.payload_hash,
    acceptance_receipt_id: accepted.acceptance_receipt_id, project_id: existingJob.id,
    project_updated_at: existingJob.updatedAt, client_contact_id: clientId,
  };
  const post = (payload: Record<string, unknown> = attempt, headers: TestHeaders = owner, url = proposalUrl) =>
    app.inject({ method: "POST", url, headers, payload });
  const before = await getInvoiceDocument(tenantId, actor);

  for (const response of await Promise.all([get({}), post(attempt, {}), get(member), post(attempt, member)])) {
    assert.ok([401, 403].includes(response.statusCode), response.body);
    assert.doesNotMatch(response.body, /Existing fixture project|evidenceReference/u);
  }
  for (const response of await Promise.all([
    get(owner, proposalUrl + "?tenant_id=org-alpha"), post({ ...attempt, tenant_id: "org-alpha" }),
  ])) {
    assert.ok([400, 403, 404].includes(response.statusCode), response.body);
    assert.doesNotMatch(response.body, /Existing fixture project|evidenceReference/u);
  }

  const available = await get();
  assert.equal(available.statusCode, 200, available.body);
  assert.equal(available.headers["cache-control"], "private, no-store");
  const read = available.json<DraftView>();
  assert.equal(read.ok, true);
  assert.equal(read.tenant_id, tenantId);
  assert.equal(read.invoice, null, "another invoice on the same project does not count as this quote's invoice");
  assert.deepEqual(read.projects.find(row => row.id === existingJob.id), {
    id: existingJob.id, title: existingJob.title, customer: existingJob.customer,
    clientContactId: clientId, updatedAt: existingJob.updatedAt, hasInvoices: true,
  });
  assert.equal(read.projects.find(row => row.id === differentJob.id)?.hasInvoices, false);
  for (const record of [noClientJob, missingClientJob, foreignJob]) {
    assert.ok(!read.projects.some(project => project.id === record.id), "Only verified same-tenant project/CRM links are selectable.");
  }
  assert.ok(!available.body.includes(accepted.evidenceReference));
  assert.deepEqual(await getInvoiceDocument(tenantId, actor), before, "GET must not write an invoice or receipt");

  const acceptedVersionEdits = [
    { version_id: randomUUID() }, { payload_hash: "0".repeat(64) }, { acceptance_receipt_id: randomUUID() },
  ];
  for (const change of acceptedVersionEdits) {
    const response = await post({ ...attempt, ...change });
    assert.equal(response.statusCode, 409, response.body);
  }
  for (const change of [
    { project_updated_at: "2000-01-01T00:00:00.000Z" }, { client_contact_id: randomUUID() },
    ...[noClientJob, missingClientJob, foreignJob].map(project => ({ project_id: project.id, project_updated_at: project.updatedAt })),
  ]) {
    const response = await post({ ...attempt, ...change });
    assert.ok([404, 409].includes(response.statusCode), response.body);
  }
  assert.equal((await post({ ...attempt, totalMinor: 1 })).statusCode, 400, "POST cannot supply billing terms");
  assert.deepEqual(await getInvoiceDocument(tenantId, actor), before, "rejected commands must not mutate native invoices");

  const acknowledgments = await Promise.all(Array.from({ length: 4 }, () => post()));
  const successes = acknowledgments.map(response => {
    assert.ok([200, 201].includes(response.statusCode), response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.ok(!response.body.includes(accepted.evidenceReference));
    return response.json<DraftSave>();
  });
  const [first] = successes;
  assert.equal(successes.filter(row => row.created).length, 1, "concurrent retries create only one invoice");
  assert.ok(successes.every(row => row.ok && row.tenant_id === tenantId));
  for (const row of successes) assert.deepEqual(row.invoice, first.invoice);
  assert.equal(first.invoice.projectId, existingJob.id);
  assert.equal(first.invoice.status, "draft");
  assert.match(first.invoice.number, /^INV-/u);
  assert.notEqual(first.invoice.id, unrelated.result.invoice.id);
  const created = await getInvoiceDocument(tenantId, actor);
  assert.equal(created.invoices.length, before.invoices.length + 1);
  const draft = created.invoices.find(invoice => invoice.id === first.invoice.id);
  assert.ok(draft);
  assert.equal(draft.status, "draft");
  assert.equal(draft.issuedOn, undefined);
  assert.equal(draft.projectId, existingJob.id);
  assert.equal(draft.clientContactId, clientId);
  assert.equal(draft.currency, accepted.currency);
  assert.equal(draft.subtotalMinor, accepted.totalMinor);
  assert.equal(draft.totalMinor, accepted.totalMinor);
  assert.equal(draft.taxMinor, 0);
  assert.equal(draft.discountMinor, 0);
  assert.equal(draft.lineItems.length, 1);
  assert.deepEqual(draft.lineItems.map(({ quantity, unitPriceMinor, amountMinor }) => ({ quantity, unitPriceMinor, amountMinor })), [
    { quantity: 1, unitPriceMinor: accepted.totalMinor, amountMinor: accepted.totalMinor },
  ]);
  assert.ok(!JSON.stringify(draft).includes(accepted.evidenceReference));
  assert.deepEqual((await get()).json<DraftView>().invoice, first.invoice);
  const edited = await app.inject({ method: "PATCH", url: `/api/invoices/${draft.id}/draft`, headers: owner, payload: {
    tenant_id: tenantId, expected_updated_at: draft.updatedAt, request_id: randomUUID(), invoice: {
      clientName: draft.clientName, clientCompany: draft.clientCompany ?? "", clientEmail: draft.clientEmail,
      clientAddress: draft.clientAddress, issueDate: draft.issueDate, dueDate: draft.dueDate, currency: draft.currency,
      taxRatePct: 0, discountMinor: 0, notes: "Owner's independent draft edit",
      lineItems: [{ description: draft.lineItems[0].description, quantity: 1, unitPriceMinor: accepted.totalMinor + 750 }],
    },
  } });
  assert.equal(edited.statusCode, 200, edited.body);
  const editedStore = await getInvoiceDocument(tenantId, actor);
  assert.equal(editedStore.invoices.find(invoice => invoice.id === draft.id)?.totalMinor, accepted.totalMinor + 750);
  const retry = await post();
  assert.equal(retry.statusCode, 200, retry.body);
  assert.deepEqual(retry.json<DraftSave>(), { ok: true, tenant_id: tenantId, created: false, invoice: first.invoice });
  assert.deepEqual((await get()).json<DraftView>().invoice, first.invoice);
  assert.deepEqual(await getInvoiceDocument(tenantId, actor), editedStore, "retrying must not replace an edited native invoice");
  return { existingJob, differentJob, noClientJob, foreignJob };
}

async function assertProjectBoundQuoteHttp(options: {
  app: FastifyInstance; owner: TestHeaders; member: TestHeaders; tenantId: string;
  projects: { existingJob: BusinessRecord; differentJob: BusinessRecord; noClientJob: BusinessRecord; foreignJob: BusinessRecord };
  client: { id: string; name: string; organization: string | null }; otherClientId: string;
}) {
  const { app, owner, member, tenantId, projects, client, otherClientId } = options;
  const { existingJob, differentJob, noClientJob, foreignJob } = projects;
  const { updateBusinessRecord } = await import("../src/business-workspaces/business-records.js");
  const { getInvoiceDocument } = await import("../src/finance/invoice-store.js");
  const actor = "fixture-owner";
  const api = "/api/proposals";
  const query = `?tenant_id=${tenantId}`;
  const post = (url: string, payload: Record<string, unknown>) => app.inject({ method: "POST", url, headers: owner, payload });
  const get = (url: string, headers: TestHeaders = owner) => app.inject({ method: "GET", url, headers });
  const draftContext = (id: string) => `${api}/project-draft${query}&project_id=${id}`;
  const currentQuotes = () => getProposalDocument(tenantId, actor);
  const before = await currentQuotes();
  const draft = await get(draftContext(existingJob.id));
  assert.equal(draft.statusCode, 200, draft.body);
  assert.equal(draft.headers["cache-control"], "private, no-store");
  type DraftContext = { id: string; title: string; updatedAt: string; clientContactId: string; buyer: string; contact: string };
  const context = draft.json<{ ok: true; tenant_id: string; project: DraftContext }>();
  assert.deepEqual(context, { ok: true, tenant_id: tenantId, project: {
    id: existingJob.id, title: existingJob.title, updatedAt: existingJob.updatedAt,
    clientContactId: client.id, buyer: client.organization, contact: client.name,
  } });
  for (const response of await Promise.all([get(draftContext(existingJob.id), {}), get(draftContext(existingJob.id), member)])) {
    assert.ok([401, 403].includes(response.statusCode), response.body);
    assert.doesNotMatch(response.body, /Existing fixture project|Fixture CRM name/u);
  }
  for (const project of [noClientJob, foreignJob]) {
    const response = await get(draftContext(project.id));
    assert.ok([404, 409].includes(response.statusCode), response.body);
  }
  const { buyer, contact, updatedAt } = context.project;
  const projectSource = { projectId: existingJob.id, clientContactId: client.id, projectUpdatedAt: updatedAt };
  const expectedSource = { ...projectSource, title: existingJob.title };
  const proposal = {
    id: randomUUID(), client: buyer, contact, priceMinor: 62500, currency: "CAD", scope: ["Fixture event photography"],
    timeline: "One fixture event", pkg: "custom", status: "draft", pain: "", retainer: "", projectSource,
  };
  const create = (fields = proposal) => post(api, { tenant_id: tenantId, proposal: fields });
  for (const input of [
    { ...proposal, client: "Unrelated buyer" }, { ...proposal, contact: "Unrelated contact" },
    { ...proposal, projectSource: { ...projectSource, clientContactId: otherClientId } },
    { ...proposal, projectSource: { ...projectSource, projectUpdatedAt: "2000-01-01T00:00:00.000Z" } },
  ]) {
    const denied = await create(input);
    assert.equal(denied.statusCode, 409, denied.body);
    assert.equal(denied.json().code, "proposal_project_changed");
  }
  assert.deepEqual(await currentQuotes(), before, "draft context and rejected project bindings do not save quotes");
  const created = await create();
  assert.equal(created.statusCode, 200, created.body);
  const original = created.json<{ proposal: ProposalDraft }>().proposal;
  assert.equal(original.client, buyer);
  assert.equal(original.contact, contact);
  assert.deepEqual(original.projectSource, expectedSource);
  assert.deepEqual(original.versions[0].projectSource, expectedSource);
  const afterCreate = await currentQuotes();
  const edit = (patch: Record<string, unknown>) => post(`${api}/${original.id}`, {
    tenant_id: tenantId, patch, expected_version_id: original.activeVersionId, expected_payload_hash: original.versions[0].payloadHash,
  });
  for (const patch of [{ client: "Another buyer" }, { contact: "Different contact" }]) {
    const denied = await edit(patch);
    assert.equal(denied.statusCode, 409, denied.body);
    assert.equal(denied.json().code, "proposal_project_buyer_fixed");
  }
  assert.equal((await edit({ projectSource: { ...projectSource, projectId: differentJob.id } })).statusCode, 400);
  assert.deepEqual(await currentQuotes(), afterCreate, "denied buyer and source edits do not change the saved quote");
  const editedPrice = 65750;
  const revised = await edit({ priceMinor: editedPrice });
  assert.equal(revised.statusCode, 200, revised.body);
  const editedQuote = revised.json<{ proposal: ProposalDraft }>().proposal;
  const active = editedQuote.versions.at(-1)!;
  assert.equal(editedQuote.versions.length, 2);
  assert.deepEqual(editedQuote.versions[0], original.versions[0]);
  assert.deepEqual(active.projectSource, expectedSource);
  assert.deepEqual(editedQuote.projectSource, expectedSource);
  assert.equal(active.priceMinor, editedPrice);
  const renamed = await updateBusinessRecord(tenantId, existingJob.id, {
    title: "Renamed fixture project", expectedVersion: existingJob.version,
  }, actor);
  assert.notEqual(renamed.updatedAt, existingJob.updatedAt);
  const afterEdit = await currentQuotes();
  const retry = await create();
  assert.equal(retry.statusCode, 200, retry.body);
  assert.deepEqual(retry.json<{ proposal: ProposalDraft }>().proposal, afterEdit.proposals.find(row => row.id === original.id));
  assert.deepEqual(await currentQuotes(), afterEdit, "an exact original retry does not rewrite the quote after the job changes");
  const staleBinding = await create({ ...proposal, id: randomUUID() });
  assert.equal(staleBinding.statusCode, 409, staleBinding.body);
  assert.equal(staleBinding.json().code, "proposal_project_changed");
  const forgedRetry = await create({ ...proposal, projectSource: { ...projectSource, projectId: differentJob.id } });
  assert.equal(forgedRetry.statusCode, 409, forgedRetry.body);
  assert.deepEqual(await currentQuotes(), afterEdit);

  const acceptance = await post(`${api}/${original.id}/accept`, {
    tenant_id: tenantId, version_id: active.id, payload_hash: active.payloadHash,
    accepted_on: chicagoDate(new Date()), evidence_reference: "Fixture buyer's approval of the revised scope",
  });
  assert.equal(acceptance.statusCode, 200, acceptance.body);
  const receipt = acceptance.json<{ acceptance_receipt: NonNullable<ProposalDraft["acceptanceReceipt"]> }>().acceptance_receipt;
  assert.equal(receipt.payloadHash, active.payloadHash);
  assert.equal(receipt.totalMinor, editedPrice);
  const invoiceUrl = `${api}/${original.id}/invoice-draft`;
  const available = await get(invoiceUrl + query);
  assert.equal(available.statusCode, 200, available.body);
  assert.deepEqual(available.json<DraftView>().projects.map(({ id, updatedAt, clientContactId }) => ({ id, updatedAt, clientContactId })), [
    { id: existingJob.id, updatedAt: renamed.updatedAt, clientContactId: client.id },
  ]);
  const invoiceInput = {
    tenant_id: tenantId, version_id: active.id, payload_hash: active.payloadHash, acceptance_receipt_id: receipt.id,
    project_id: existingJob.id, project_updated_at: renamed.updatedAt, client_contact_id: client.id,
  };
  const beforeInvoice = await getInvoiceDocument(tenantId, actor);
  for (const change of [
    { project_id: differentJob.id, project_updated_at: differentJob.updatedAt }, { client_contact_id: otherClientId },
  ]) {
    const denied = await post(invoiceUrl, { ...invoiceInput, ...change });
    assert.equal(denied.statusCode, 409, denied.body);
  }
  assert.deepEqual(await getInvoiceDocument(tenantId, actor), beforeInvoice, "forged job and client selections never save an invoice");
  const billed = await post(invoiceUrl, invoiceInput);
  assert.equal(billed.statusCode, 200, billed.body);
  const invoice = billed.json<DraftSave>();
  assert.equal(invoice.created, true);
  assert.equal(invoice.invoice.projectId, existingJob.id);
  assert.equal(invoice.invoice.status, "draft");
  const persisted = await getInvoiceDocument(tenantId, actor);
  assert.equal(persisted.invoices.length, beforeInvoice.invoices.length + 1);
  const stored = persisted.invoices.find(row => row.id === invoice.invoice.id);
  assert.ok(stored);
  assert.equal(stored.clientContactId, client.id);
  assert.equal(stored.totalMinor, editedPrice);
  assert.equal(stored.currency, "CAD");
  assert.deepEqual(stored.quoteSource, {
    proposalId: original.id, versionId: active.id, payloadHash: active.payloadHash, receiptId: receipt.id,
    projectId: existingJob.id, clientContactId: client.id,
  });
}

async function assertQuoteEmailDraftHttp(options: {
  app: FastifyInstance; owner: TestHeaders; member: TestHeaders; tenantId: string;
  client: { id: string; name: string; organization: string | null; email: string | null };
  otherClientId: string; setClientEmail(email: string | null): Promise<unknown>;
}) {
  const { app, owner, member, tenantId, client, otherClientId, setClientEmail } = options;
  const { createBusinessRecord, listBusinessRecords, updateBusinessRecord } = await import("../src/business-workspaces/business-records.js");
  const { getInvoiceDocument } = await import("../src/finance/invoice-store.js");
  const { financeLedgerRoot } = await import("../src/finance/finance-ledger-store.js");
  const actor = "fixture-owner";
  const job = await createBusinessRecord(tenantId, {
    kind: "project", title: "Fixture job for an email draft", status: "briefing", customer: client.organization ?? client.name,
    clientContactId: client.id,
  }, actor);
  const proposal = {
    id: randomUUID(), client: client.organization ?? client.name, contact: client.organization ? client.name : "",
    priceMinor: 52500, currency: "USD", scope: ["Fixture game coverage"], pkg: "custom", status: "draft",
    projectSource: { projectId: job.id, clientContactId: client.id, projectUpdatedAt: job.updatedAt },
  };
  const api = "/api/proposals";
  const create = (fields: Record<string, unknown>) => app.inject({ method: "POST", url: api, headers: owner,
    payload: { tenant_id: tenantId, proposal: fields },
  });
  const saved = await create(proposal);
  assert.equal(saved.statusCode, 200, saved.body);
  const quote = saved.json<{ proposal: ProposalDraft }>().proposal;
  const activeVersion = (row: ProposalDraft) => {
    const version = row.versions.find(entry => entry.id === row.activeVersionId);
    assert.ok(version);
    return version;
  };
  const prepare = (row: ProposalDraft, headers: TestHeaders = owner, overrides: Record<string, string> = {}) => {
    const version = activeVersion(row);
    const query = new URLSearchParams({ tenant_id: tenantId, version_id: version.id, payload_hash: version.payloadHash, ...overrides });
    return app.inject({ method: "GET", url: `${api}/${row.id}/email-draft?${query}`, headers });
  };
  const ledgerPath = join(financeLedgerRoot(), `${tenantId}.json`);
  const applicationRecords = () => Promise.all([
    getProposalDocument(tenantId, actor), listBusinessRecords(tenantId), getInvoiceDocument(tenantId, actor),
    readFile(ledgerPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    }),
  ]);
  const preparedAddress = (row: ProposalDraft, recipient: string) => ({
    ok: true, tenant_id: tenantId, draft: { proposalId: row.id, versionId: row.activeVersionId, payloadHash: activeVersion(row).payloadHash, recipient },
  });
  assert.ok(client.email);
  const original = await applicationRecords();
  const fetchBefore = globalThis.fetch;
  let outboundCalls = 0;
  globalThis.fetch = async () => {
    outboundCalls++;
    throw new Error("Unexpected outbound call while preparing a quote email.");
  };
  try {
    for (const response of await Promise.all([prepare(quote), prepare(quote)])) {
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers["cache-control"], "private, no-store");
      const { ok, tenant_id, draft, outbound_action_executed } = response.json();
      assert.deepEqual({ ok, tenant_id, draft }, preparedAddress(quote, client.email));
      assert.notEqual(outbound_action_executed, true);
    }
    for (const [headers, expected] of [[{}, 401], [member, 403]] as const) {
      const response = await prepare(quote, headers);
      assert.equal(response.statusCode, expected, response.body);
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.ok(!response.body.includes(client.email));
    }
    const outOfScope = await prepare(quote, { ...owner, "x-phantomforce-business": "phantomforce" }, { tenant_id: "phantomforce" });
    assert.equal(outOfScope.statusCode, 403, outOfScope.body);
    assert.ok(!outOfScope.body.includes(client.email));
    for (const overrides of [{ version_id: randomUUID() }, { payload_hash: "0".repeat(64) }]) {
      const mismatch = await prepare(quote, owner, overrides);
      assert.equal(mismatch.statusCode, 409, mismatch.body);
      assert.equal(mismatch.json().code, "proposal_version_changed");
      assert.ok(!mismatch.body.includes(client.email));
    }
    const suppliedRecipient = await prepare(quote, owner, { recipient: "spoofed@example.test" });
    assert.equal(suppliedRecipient.statusCode, 400, suppliedRecipient.body);
    assert.deepEqual(await applicationRecords(), original, "repeated preparation and rejected reads do not change quotes, jobs, invoices, or ledger");

    const changed = await app.inject({ method: "POST", url: `${api}/${quote.id}`, headers: owner, payload: {
      tenant_id: tenantId, patch: { priceMinor: 55000 }, expected_version_id: quote.activeVersionId,
      expected_payload_hash: activeVersion(quote).payloadHash,
    } });
    assert.equal(changed.statusCode, 200, changed.body);
    const revised = changed.json<{ proposal: ProposalDraft }>().proposal;
    assert.notEqual(revised.activeVersionId, quote.activeVersionId);
    const stale = await prepare(quote);
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().code, "proposal_version_changed");
    assert.ok(!stale.body.includes(client.email));
    const unlinked = await create({ ...proposal, id: randomUUID(), projectSource: undefined });
    assert.equal(unlinked.statusCode, 200, unlinked.body);
    const unlinkedResponse = await prepare(unlinked.json<{ proposal: ProposalDraft }>().proposal);
    assert.equal(unlinkedResponse.statusCode, 409, unlinkedResponse.body);
    assert.equal(unlinkedResponse.json().code, "proposal_email_project_required");
    assert.ok(!unlinkedResponse.body.includes(client.email));

    for (const email of [null, "not-an-email", "fixture@example.test\r\nBcc: another@example.test"]) {
      await setClientEmail(email);
      const missing = await prepare(revised);
      assert.equal(missing.statusCode, 409, missing.body);
      assert.equal(missing.json().code, "proposal_email_recipient_unavailable");
      assert.ok(!missing.body.includes(client.email));
    }
    const updatedEmail = "Fixture.Updated+ops@Example.Test";
    await setClientEmail(`  ${updatedEmail}  `);
    const current = await prepare(revised);
    assert.equal(current.statusCode, 200, current.body);
    const { ok, tenant_id, draft } = current.json();
    assert.deepEqual({ ok, tenant_id, draft }, preparedAddress(revised, updatedEmail));

    await updateBusinessRecord(tenantId, job.id, { expectedVersion: job.version, clientContactId: otherClientId }, actor);
    const afterClientChange = await applicationRecords();
    const wrongClient = await prepare(revised);
    assert.equal(wrongClient.statusCode, 409, wrongClient.body);
    assert.equal(wrongClient.json().code, "proposal_email_project_changed");
    assert.ok(!wrongClient.body.includes(updatedEmail) && !wrongClient.body.includes("other-fixture@example.test"));
    assert.deepEqual(await applicationRecords(), afterClientChange, "the changed job cannot silently redirect or mutate the saved quote");
  } finally {
    globalThis.fetch = fetchBefore;
    await setClientEmail(client.email);
  }
  assert.equal(outboundCalls, 0, "email preparation never calls a mail or other external provider");
}

type SendReceipt = {
  id: string; tenantId: string; proposalId: string; versionId: string; payloadHash: string;
  sentOn: string; evidenceReference: string; recordedAt: string; recordedBy: string;
};
type QuoteWithSendReceipts = ProposalDraft & { sentReceipts?: SendReceipt[] };
type SentResponse = {
  ok: true; tenant_id: string; sent_receipt: SendReceipt; proposal: QuoteWithSendReceipts; outbound_action_executed: boolean;
};

async function assertQuoteSendEvidenceHttp(options: { app: FastifyInstance; owner: TestHeaders; member: TestHeaders; tenantId: string }) {
  const { app, owner, member, tenantId } = options;
  const api = "/api/proposals";
  const today = chicagoDate(new Date());
  const currentQuotes = () => getProposalDocument(tenantId, "fixture-owner");
  const post = (url: string, payload: Record<string, unknown>, headers: TestHeaders = owner) =>
    app.inject({ method: "POST", url, headers, payload });
  const create = async (client: string, legacy = false) => {
    const response = await post(api, { tenant_id: tenantId, proposal: {
      id: randomUUID(), client, contact: "Fixture contact", priceMinor: 58000, currency: "USD",
      scope: ["Fixture sports coverage"], timeline: "One fixture game", pkg: legacy ? "growth" : "custom",
      status: legacy ? "sent" : "draft",
    } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<{ proposal: QuoteWithSendReceipts }>().proposal;
  };
  const activeVersion = (quote: QuoteWithSendReceipts) => {
    const current = quote.versions.find(version => version.id === quote.activeVersionId);
    assert.ok(current);
    return current;
  };
  const versionFields = (quote: QuoteWithSendReceipts) => ({
    version_id: quote.activeVersionId, payload_hash: activeVersion(quote).payloadHash,
  });
  const edit = (quote: QuoteWithSendReceipts, patch: Record<string, unknown>) => post(`${api}/${quote.id}`, {
    tenant_id: tenantId, expected_version_id: quote.activeVersionId, expected_payload_hash: activeVersion(quote).payloadHash, patch,
  });
  const sendFacts = (quote: QuoteWithSendReceipts, reference: string) => ({
    tenant_id: tenantId, ...versionFields(quote), sent_on: today, evidence_reference: reference,
  });
  const sendPath = (quote: QuoteWithSendReceipts) => `${api}/${quote.id}/record-sent`;
  const checkReceipt = (receipt: SendReceipt, quote: QuoteWithSendReceipts, reference: string) => {
    assert.equal(receipt.tenantId, tenantId);
    assert.equal(receipt.proposalId, quote.id);
    assert.equal(receipt.versionId, quote.activeVersionId);
    assert.equal(receipt.payloadHash, activeVersion(quote).payloadHash);
    assert.equal(receipt.sentOn, today);
    assert.equal(receipt.evidenceReference, reference);
    assert.ok(receipt.id && receipt.recordedBy && Number.isFinite(Date.parse(receipt.recordedAt)));
  };
  const versionOne = await create("Fixture send lifecycle");
  const changed = await edit(versionOne, { priceMinor: 62000 });
  assert.equal(changed.statusCode, 200, changed.body);
  const versionTwo = changed.json<{ proposal: QuoteWithSendReceipts }>().proposal;
  const reference = "Private fixture message ref  A";
  const facts = sendFacts(versionTwo, reference);
  const before = await currentQuotes();
  for (const response of await Promise.all([post(sendPath(versionTwo), facts, member), post(sendPath(versionTwo), facts, {})])) {
    assert.ok([401, 403].includes(response.statusCode), response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.ok(!response.body.includes(reference));
  }
  for (const input of [
    { evidence_reference: undefined }, { evidence_reference: "  " }, { evidence_reference: "x".repeat(241) },
    { evidence_reference: "Private fixture\nreference" }, { sent_on: "2026-02-30" },
    { sent_on: chicagoDate(new Date(Date.now() + 2 * 86_400_000)) },
  ]) {
    const denied = await post(sendPath(versionTwo), { ...facts, ...input });
    assert.equal(denied.statusCode, 400, denied.body);
  }
  for (const input of [sendFacts(versionOne, reference), { ...facts, payload_hash: "0".repeat(64) }]) {
    const denied = await post(sendPath(versionTwo), input);
    assert.equal(denied.statusCode, 409, denied.body);
    assert.equal(denied.json().code, "proposal_version_changed");
  }
  assert.deepEqual(await currentQuotes(), before, "rejected send commands do not add evidence or change the draft");

  const competing = await Promise.all(Array.from({ length: 4 }, () => post(sendPath(versionTwo), facts)));
  const recorded = competing.map(response => {
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    return response.json<SentResponse>();
  });
  const [first] = recorded;
  checkReceipt(first.sent_receipt, versionTwo, reference);
  for (const result of recorded) {
    assert.equal(result.ok, true);
    assert.equal(result.tenant_id, tenantId);
    assert.equal(result.outbound_action_executed, false);
    assert.equal(result.proposal.status, "sent");
    assert.equal(result.proposal.activeVersionId, versionTwo.activeVersionId);
    assert.deepEqual(result.sent_receipt, first.sent_receipt);
    assert.deepEqual(result.proposal.sentReceipts, [first.sent_receipt]);
  }
  const afterFirst = await currentQuotes();
  assert.equal(afterFirst.version, before.version + 1, "concurrent retries record one send and one durable revision");
  assert.ok(!JSON.stringify(afterFirst.audit).includes(reference), "private evidence references stay out of audit summaries");
  const deniedReader = await app.inject({ method: "GET", url: `${api}?tenant_id=${tenantId}`, headers: member });
  assert.equal(deniedReader.statusCode, 403, deniedReader.body);
  assert.ok(!deniedReader.body.includes(reference));
  const unchanged = await edit(first.proposal, { priceMinor: activeVersion(first.proposal).priceMinor });
  assert.equal(unchanged.statusCode, 200, unchanged.body);
  assert.equal(unchanged.json().proposal.status, "sent");
  assert.deepEqual(await currentQuotes(), afterFirst);

  const revised = await edit(first.proposal, { scope: ["Revised fixture coverage"] });
  assert.equal(revised.statusCode, 200, revised.body);
  const versionThree = revised.json<{ proposal: QuoteWithSendReceipts }>().proposal;
  assert.equal(versionThree.status, "draft");
  assert.notEqual(versionThree.activeVersionId, first.sent_receipt.versionId);
  assert.deepEqual(versionThree.sentReceipts, [first.sent_receipt]);
  assert.deepEqual(versionThree.versions.find(version => version.id === first.sent_receipt.versionId), activeVersion(versionTwo));
  const afterRevision = await currentQuotes();
  const historical = await post(sendPath(versionThree), facts);
  assert.equal(historical.statusCode, 200, historical.body);
  assert.deepEqual(historical.json<SentResponse>().sent_receipt, first.sent_receipt);
  assert.equal(historical.json<SentResponse>().proposal.status, "draft");
  const conflict = await post(sendPath(versionThree), { ...facts, evidence_reference: "Different fixture response" });
  assert.equal(conflict.statusCode, 409, conflict.body);
  assert.equal(conflict.json().code, "proposal_sent_evidence_conflict");
  assert.deepEqual(await currentQuotes(), afterRevision, "historical retry and conflicting evidence preserve the latest version");

  const secondReference = "Private fixture message ref B";
  const secondFacts = sendFacts(versionThree, secondReference);
  const secondResponse = await post(sendPath(versionThree), secondFacts);
  assert.equal(secondResponse.statusCode, 200, secondResponse.body);
  const second = secondResponse.json<SentResponse>();
  checkReceipt(second.sent_receipt, versionThree, secondReference);
  assert.equal(second.proposal.status, "sent");
  assert.notEqual(second.sent_receipt.id, first.sent_receipt.id);
  assert.deepEqual(second.proposal.sentReceipts, [first.sent_receipt, second.sent_receipt]);
  const accepted = await post(`${api}/${versionThree.id}/accept`, {
    tenant_id: tenantId, ...versionFields(versionThree), accepted_on: today, evidence_reference: "Fixture approval of the revised quote",
  });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.json().proposal.status, "won");
  assert.deepEqual(accepted.json().proposal.sentReceipts, second.proposal.sentReceipts);
  const afterAcceptance = await currentQuotes();
  const acceptedRetry = await post(sendPath(versionThree), secondFacts);
  assert.equal(acceptedRetry.statusCode, 200, acceptedRetry.body);
  assert.deepEqual(acceptedRetry.json<SentResponse>().sent_receipt, second.sent_receipt);
  assert.deepEqual(await currentQuotes(), afterAcceptance);

  const closing = await create("Fixture declined quote");
  const closingFacts = sendFacts(closing, "Fixture send before closing");
  const closingRecorded = await post(sendPath(closing), closingFacts);
  assert.equal(closingRecorded.statusCode, 200, closingRecorded.body);
  const sentBeforeClose = closingRecorded.json<SentResponse>();
  const closed = await edit(sentBeforeClose.proposal, { status: "lost" });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().proposal.status, "lost");
  assert.equal(closed.json().proposal.acceptanceReceipt, null);
  assert.equal(closed.json().outbound_action_executed, false);
  assert.deepEqual(closed.json().proposal.sentReceipts, sentBeforeClose.proposal.sentReceipts);
  const afterClose = await currentQuotes();
  const retryClosed = await post(sendPath(closing), closingFacts);
  assert.equal(retryClosed.statusCode, 200, retryClosed.body);
  assert.equal(retryClosed.json<SentResponse>().proposal.status, "lost");
  assert.deepEqual(retryClosed.json<SentResponse>().sent_receipt, sentBeforeClose.sent_receipt);
  const lostAcceptance = await post(`${api}/${closing.id}/accept`, {
    tenant_id: tenantId, ...versionFields(closing), accepted_on: today, evidence_reference: "Declined fixture quote",
  });
  assert.equal(lostAcceptance.statusCode, 409, lostAcceptance.body);
  const deleting = await app.inject({ method: "DELETE", url: `${api}/${closing.id}?tenant_id=${tenantId}`, headers: owner });
  assert.equal(deleting.statusCode, 409, deleting.body);
  assert.equal(deleting.json().code, "proposal_sent_immutable");
  assert.deepEqual(await currentQuotes(), afterClose, "closing and retries keep the original send receipt on the saved quote");

  const neverSent = await create("Fixture unshared closed quote");
  const closedDraft = await edit(neverSent, { status: "lost" });
  assert.equal(closedDraft.statusCode, 200, closedDraft.body);
  const beforeClosedSend = await currentQuotes();
  const deniedClosedSend = await post(sendPath(neverSent), sendFacts(neverSent, "No send occurred before closing"));
  assert.equal(deniedClosedSend.statusCode, 409, deniedClosedSend.body);
  assert.equal(deniedClosedSend.json().code, "proposal_sent_status_conflict");
  assert.deepEqual(await currentQuotes(), beforeClosedSend);

  const legacy = await create("Fixture legacy Chicago proposal", true);
  const legacyBefore = await currentQuotes();
  const legacySend = await post(sendPath(legacy), sendFacts(legacy, "Fixture legacy proposal"));
  assert.equal(legacySend.statusCode, 404, legacySend.body);
  assert.equal(legacySend.json().code, "proposal_sent_not_found");
  assert.equal(legacy.status, "sent");
  assert.ok(!legacy.sentReceipts?.length);
  assert.deepEqual(await currentQuotes(), legacyBefore);
  const otherTenant = "phantomforce";
  const external = await createProposalDraft({ tenantId: otherTenant, actor: "fixture-owner", proposal: {
    client: "Fixture other workspace", pkg: "growth", price: 10, status: "sent", scope: ["Fixture legacy scope"],
  } });
  const externalBefore = await readFile(external.path);
  const outside = await post(sendPath(external.result), {
    ...sendFacts(external.result, "Fixture other workspace reference"), tenant_id: otherTenant,
  }, { ...owner, "x-phantomforce-business": otherTenant });
  assert.equal(outside.statusCode, 403, outside.body);
  assert.equal(outside.json().code, "proposal_sent_scope");
  assert.deepEqual(await readFile(external.path), externalBefore, "foreign proposal records remain byte-for-byte unchanged");
}

// Use the migrated disposable database for the linked project and invoice HTTP scenario.
const testDatabase = process.env.PHANTOMFORCE_QUOTE_INVOICE_TEST_DATABASE_URL;
if (testDatabase) {
  const database = new URL(testDatabase);
  assert.equal(database.protocol, "postgresql:");
  assert.equal(database.hostname, "127.0.0.1");
  assert.equal(database.pathname, "/phantomforce_quote_invoice_test");
}
const root = await mkdtemp(join(tmpdir(), "phantom-proposals-"));

try {
  const created = await createProposalDraft({
    tenantId: "org-alpha",
    actor: "owner-alpha",
    root,
    proposal: {
      client: "Montréal Café 東京",
      contact: "Operations",
      pkg: "growth",
      price: 19.99,
      currency: "cad",
      status: "sent-ready",
      scope: ["Launch", "Mesure"],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  });
  assert.equal(created.result.priceMinor, 1999, "currency values must be stored in minor units");
  assert.equal(created.result.currency, "CAD");
  assert.equal(created.result.versions.length, 1);
  const firstVersion = structuredClone(created.result.versions[0]);

  const revised = await updateProposalDraft({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    actor: "owner-alpha",
    root,
    patch: { scope: ["Launch", "Mesure", "Reporting"], price: 24.5 },
  });
  assert.equal(revised.result.versions.length, 2, "content edits must append an immutable version");
  assert.deepEqual(revised.result.versions[0], firstVersion, "older proposal versions must remain immutable");
  assert.equal(revised.result.priceMinor, 2450);
  const activeVersion = revised.result.versions[1];
  assert.notEqual(activeVersion.payloadHash, firstVersion.payloadHash);

  const statusOnly = await updateProposalDraft({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    actor: "owner-alpha",
    root,
    patch: { status: "sent" },
  });
  assert.equal(statusOnly.result.versions.length, 2, "status changes must not fabricate content versions");

  await assert.rejects(
    acceptProposalVersion({
      tenantId: "org-alpha",
      proposalId: created.result.id,
      versionId: activeVersion.id,
      expectedPayloadHash: "0".repeat(64),
      actor: "client-alpha",
      root,
    }),
    /proposal_payload_changed/u,
    "acceptance must bind to the exact reviewed payload",
  );

  const accepted = await acceptProposalVersion({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    versionId: activeVersion.id,
    expectedPayloadHash: activeVersion.payloadHash,
    actor: "client-alpha",
    root,
  });
  assert.equal(accepted.result.totalMinor, 2450);
  assert.equal(accepted.result.currency, "CAD");
  assert.equal(accepted.result.versionId, activeVersion.id);

  const acceptedAgain = await acceptProposalVersion({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    versionId: activeVersion.id,
    expectedPayloadHash: activeVersion.payloadHash,
    actor: "client-alpha",
    root,
  });
  assert.equal(acceptedAgain.result.id, accepted.result.id, "repeated acceptance must be idempotent");

  const converted = await convertAcceptedProposal({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    idempotencyKey: "invoice-alpha-001",
    actor: "owner-alpha",
    root,
  });
  const convertedAgain = await convertAcceptedProposal({
    tenantId: "org-alpha",
    proposalId: created.result.id,
    idempotencyKey: "invoice-alpha-001",
    actor: "owner-alpha",
    root,
  });
  assert.equal(convertedAgain.result.id, converted.result.id, "downstream conversion must be idempotent");
  assert.equal(converted.document.proposals[0].status, "invoice-ready");

  const expired = await createProposalDraft({
    tenantId: "org-alpha",
    actor: "owner-alpha",
    root,
    proposal: {
      client: "Expired",
      price: 1,
      status: "sent",
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    },
  });
  await assert.rejects(
    acceptProposalVersion({
      tenantId: "org-alpha",
      proposalId: expired.result.id,
      versionId: expired.result.activeVersionId,
      expectedPayloadHash: expired.result.versions[0].payloadHash,
      actor: "client-alpha",
      root,
    }),
    /proposal_expired/u,
  );

  const otherTenant = await getProposalDocument("org-beta", "owner-beta", root);
  assert.equal(otherTenant.proposals.length, 0, "proposal records must not cross tenant boundaries");

  const persisted = await getProposalDocument("org-alpha", "owner-alpha", root);
  const publicDocument = publicProposalDocument(persisted);
  assert.equal(publicDocument.schemaVersion, 2);
  assert.equal(publicDocument.proposals.find((proposal) => proposal.id === created.result.id)?.versions.length, 2);

  const chicago = { tenantId: "client-chicagoshots", actor: "chicago-owner", root };
  const quote = {
    id: randomUUID(), pkg: "custom", status: "draft", priceMinor: 549_99, currency: "USD",
    client: "League North", contact: "", pain: "", retainer: "",
    scope: ["Game coverage", "Edited highlights"], timeline: "",
  };
  const policy = (code: string, statusCode: number) => (error: unknown) =>
    error instanceof ProposalPolicyError && error.code === code && error.statusCode === statusCode;
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, scope: [] } }), policy("proposal_invalid", 400));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, priceMinor: -1 } }), policy("proposal_invalid", 400));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, status: "won" } }), policy("proposal_invalid", 400));
  const [saved, retried] = await Promise.all([
    createProposalDraft({ ...chicago, proposal: quote }),
    createProposalDraft({ ...chicago, proposal: quote }),
  ]);
  assert.equal(saved.result.id, quote.id);
  assert.equal(saved.result.contact, "");
  assert.equal(saved.result.timeline, "");
  assert.equal(saved.result.pain, "");
  assert.equal(saved.document.version, retried.document.version);
  assert.equal(retried.document.proposals.length, 1);
  assert.deepEqual(saved.result.versions[0], retried.result.versions[0]);
  assert.equal(retried.document.audit.length, 1);
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, priceMinor: 1 } }), policy("proposal_create_conflict", 409));
  await assert.rejects(createProposalDraft({ ...chicago, proposal: { ...quote, pkg: "core" } }), policy("proposal_create_conflict", 409));

  const target = { ...chicago, proposalId: quote.id };
  const first = saved.result.versions[0];
  const initialVersion = { expectedVersionId: first.id, expectedPayloadHash: first.payloadHash };
  await assert.rejects(updateProposalDraft({ ...target, patch: { priceMinor: 57500 } }), policy("proposal_version_changed", 409));
  await assert.rejects(updateProposalDraft({ ...target, ...initialVersion, patch: { status: "won" } }), policy("proposal_invalid", 400));
  const edits = await Promise.allSettled([
    updateProposalDraft({ ...target, ...initialVersion, patch: { priceMinor: 57500 } }),
    updateProposalDraft({ ...target, ...initialVersion, patch: { priceMinor: 72500 } }),
  ]);
  const forged = edits[1];
  assert.ok(forged.status === "rejected" && policy("proposal_version_changed", 409)(forged.reason));
  assert.equal(edits[0].status, "fulfilled");
  const current = await getProposalDocument(chicago.tenantId, chicago.actor, root);
  const latest = current.proposals[0].versions[1];
  assert.equal(current.proposals[0].priceMinor, 57500);
  const retryAfterEdit = await createProposalDraft({ ...chicago, proposal: quote });
  assert.equal(retryAfterEdit.result.activeVersionId, latest.id);
  assert.deepEqual(retryAfterEdit.result.versions[0], first);
  assert.equal(retryAfterEdit.document.version, current.version);

  const now = new Date("2026-12-13T02:10:00.000Z"); // December 12 in Chicago.
  const agreement = {
    ...target, versionId: latest.id, expectedPayloadHash: latest.payloadHash,
    acceptedOn: "2026-12-12", evidenceReference: "  Email thread: rates  and scope approved  ", now,
  };
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: undefined }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-12-13" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-11-31" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "Client\nEmail" }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "x".repeat(241) }), policy("proposal_acceptance_evidence_required", 400));
  await assert.rejects(acceptProposalVersion({ ...agreement, versionId: first.id, expectedPayloadHash: first.payloadHash }), policy("proposal_version_changed", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, versionId: randomUUID() }), policy("proposal_version_changed", 409));
  const acceptedChicago = await acceptProposalVersion(agreement);
  const restoredChicago = await getProposalDocument(chicago.tenantId, chicago.actor, root);
  assert.equal(acceptedChicago.result.acceptedOn, "2026-12-12");
  assert.equal(acceptedChicago.result.evidenceReference, "Email thread: rates  and scope approved");
  assert.equal(acceptedChicago.result.acceptedAt, now.toISOString());
  assert.equal(acceptedChicago.result.totalMinor, 57500);
  assert.equal(restoredChicago.proposals[0].status, "won");
  assert.deepEqual(restoredChicago.proposals[0].acceptanceReceipt, acceptedChicago.result);
  const repeatChicago = await acceptProposalVersion(agreement);
  assert.deepEqual(repeatChicago.result, acceptedChicago.result);
  assert.equal(repeatChicago.document.version, acceptedChicago.document.version);
  await assert.rejects(acceptProposalVersion({ ...agreement, evidenceReference: "Different receipt" }), policy("proposal_acceptance_evidence_conflict", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, acceptedOn: "2026-12-11" }), policy("proposal_acceptance_evidence_conflict", 409));
  await assert.rejects(updateProposalDraft({ ...target, patch: { status: "draft" } }), policy("proposal_accepted_immutable", 409));
  await assert.rejects(updateProposalDraft({ ...target, expectedVersionId: latest.id, expectedPayloadHash: latest.payloadHash,
    patch: { priceMinor: 72000 } }), policy("proposal_accepted_immutable", 409));
  await assert.rejects(deleteProposalDraft(target), policy("proposal_accepted_immutable", 409));
  await assert.rejects(acceptProposalVersion({ ...agreement, tenantId: "org-beta" }), /not found/u);
  assert.equal((await getProposalDocument(chicago.tenantId, chicago.actor, root)).version, acceptedChicago.document.version);

  process.env.NODE_ENV = "development";
  process.env.PHANTOMFORCE_SERVER_LISTEN = "false";
  process.env.PHANTOMFORCE_SERVER_LOGGER = "false";
  process.env.PHANTOMFORCE_AUTH_PROVIDER = "demo";
  process.env.PHANTOMFORCE_ENABLE_DEMO_AUTH = "true";
  process.env.PHANTOMFORCE_SKIP_SERVER_DOTENV = "true";
  process.env.PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER = "false";
  process.env.PHANTOMFORCE_SESSION_SECRET = randomUUID() + randomUUID();
  process.env.PHANTOMFORCE_PROPOSAL_DIR = join(root, "http-proposals");
  process.env.PHANTOMFORCE_BUSINESS_RECORDS_DIR = join(root, "http-projects");
  process.env.PHANTOMFORCE_INVOICE_DIR = join(root, "http-invoices");
  process.env.PHANTOMFORCE_FINANCE_LEDGER_DIR = join(root, "http-ledger");
  process.env.PHANTOMFORCE_ACCESS_DATA_DIR = join(root, "http-access");
  process.env.PHANTOMFORCE_ACCESS_REPOSITORY = testDatabase ? "" : "json-file";
  process.env.PHANTOMFORCE_SEED_DEV_IDENTITIES = "false";
  if (testDatabase) process.env.DATABASE_URL = testDatabase;
  else delete process.env.DATABASE_URL;
  const { prisma } = await import("../src/access/prisma-runtime.js");
  const { app } = await import("../src/index.js");
  const fixtureClientIds: string[] = [];
  try {
    async function login(sessionId: string) {
      const result = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(result.statusCode, 200);
      return { authorization: `Bearer ${result.json<{ token: string }>().token}`, "x-phantomforce-business": chicago.tenantId };
    }
    const [owner, member] = await Promise.all([login("admin-jordan"), login("client-chicagoshots")]);
    const api = "/api/proposals";
    const quotePayload = { tenant_id: chicago.tenantId, proposal: quote };
    const asMember = await app.inject({ method: "POST", url: api, headers: member, payload: quotePayload });
    assert.equal(asMember.statusCode, 403);
    const createdHttp = await app.inject({ method: "POST", url: api, headers: owner, payload: quotePayload });
    assert.equal(createdHttp.statusCode, 200);
    assert.equal(createdHttp.headers["cache-control"], "private, no-store");
    const body = createdHttp.json<{ proposal: typeof saved.result }>();
    const httpVersion = body.proposal.versions[0];
    const acceptUrl = `${api}/${quote.id}/accept`;
    const withoutAcceptance = await app.inject({ method: "GET", headers: owner,
      url: `${api}/${quote.id}/invoice-draft?tenant_id=${chicago.tenantId}`,
    });
    assert.equal(withoutAcceptance.statusCode, 409, withoutAcceptance.body);
    assert.equal(withoutAcceptance.json().code, "QUOTE_INVOICE_ACCEPTANCE_REQUIRED");
    const httpAgreement = {
      tenant_id: chicago.tenantId,
      version_id: httpVersion.id,
      payload_hash: httpVersion.payloadHash,
      accepted_on: chicagoDate(new Date()),
      evidence_reference: "Acceptance from authorized client contact  A",
    };
    const missing = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: { ...httpAgreement, evidence_reference: undefined } });
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.json().code, "proposal_acceptance_evidence_required");
    const stale = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: { ...httpAgreement, version_id: randomUUID() } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, "proposal_version_changed");
    const receipt = await app.inject({ method: "POST", url: acceptUrl, headers: owner, payload: httpAgreement });
    assert.equal(receipt.statusCode, 200);
    assert.equal(receipt.json().acceptance_receipt.evidenceReference, httpAgreement.evidence_reference);
    assert.equal(receipt.json().outbound_action_executed, false);
    for (const headers of [member, {}]) {
      const hidden = await app.inject({ method: "GET", url: `${api}?tenant_id=${chicago.tenantId}`, headers });
      assert.ok([401, 403].includes(hidden.statusCode));
      assert.doesNotMatch(hidden.body, /authorized client contact|evidenceReference/u);
    }
    const listed = await app.inject({ method: "GET", url: `${api}?tenant_id=${chicago.tenantId}`, headers: owner });
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().document.proposals[0].acceptanceReceipt.id, receipt.json().acceptance_receipt.id);
    const accepted = receipt.json<{ acceptance_receipt: NonNullable<typeof saved.result.acceptanceReceipt> }>().acceptance_receipt;
    assert.ok(accepted.evidenceReference);
    const draftUrl = `${api}/${quote.id}/invoice-draft?tenant_id=${chicago.tenantId}`;
    const emptyHandoff = await app.inject({ method: "GET", url: draftUrl, headers: owner });
    assert.equal(emptyHandoff.statusCode, 200, emptyHandoff.body);
    assert.equal(emptyHandoff.headers["cache-control"], "private, no-store");
    assert.deepEqual(emptyHandoff.json(), { ok: true, tenant_id: chicago.tenantId, invoice: null, projects: [] });
    const hiddenHandoff = await app.inject({ method: "GET", url: draftUrl, headers: member });
    assert.equal(hiddenHandoff.statusCode, 403, hiddenHandoff.body);
    await assertQuoteSendEvidenceHttp({ app, owner, member, tenantId: chicago.tenantId });
    const unavailableProjectDraft = `${api}/project-draft?tenant_id=${chicago.tenantId}&project_id=${randomUUID()}`;
    const hiddenProjectDraft = await app.inject({ method: "GET", url: unavailableProjectDraft, headers: member });
    assert.equal(hiddenProjectDraft.statusCode, 403, hiddenProjectDraft.body);
    const missingProjectDraft = await app.inject({ method: "GET", url: unavailableProjectDraft, headers: owner });
    assert.equal(missingProjectDraft.statusCode, 404, missingProjectDraft.body);
    assert.equal(missingProjectDraft.headers["cache-control"], "private, no-store");
    const missingEmailDraft = `${api}/${randomUUID()}/email-draft?tenant_id=${chicago.tenantId}&version_id=${httpVersion.id}&payload_hash=${httpVersion.payloadHash}`;
    for (const [headers, statusCode] of [[{}, 401], [member, 403], [owner, 404]] as const) {
      const response = await app.inject({ method: "GET", url: missingEmailDraft, headers });
      assert.equal(response.statusCode, statusCode, response.body);
      assert.equal(response.headers["cache-control"], "private, no-store");
    }
    if (testDatabase) {
      assert.ok(prisma);
      await prisma.org.upsert({ where: { id: chicago.tenantId }, update: {}, create: { id: chicago.tenantId, name: "ChicagoShots fixture" } });
      const client = await prisma.contact.create({ data: {
        orgId: chicago.tenantId, name: "Fixture CRM name", organization: quote.client, email: "fixture@example.test",
        status: "client", type: "client", crmStage: "Client",
      } });
      fixtureClientIds.push(client.id);
      const otherClient = await prisma.contact.create({ data: {
        orgId: chicago.tenantId, name: "Different fixture client", email: "other-fixture@example.test",
        status: "client", type: "client", crmStage: "Client",
      } });
      fixtureClientIds.push(otherClient.id);
      const projects = await assertQuoteInvoiceDraftHttp({ app, owner, member, tenantId: chicago.tenantId, quoteId: quote.id, clientId: client.id,
        accepted: {
          version_id: accepted.versionId, payload_hash: accepted.payloadHash, acceptance_receipt_id: accepted.id,
          totalMinor: accepted.totalMinor, currency: accepted.currency, evidenceReference: accepted.evidenceReference,
        },
      });
      await assertProjectBoundQuoteHttp({ app, owner, member, tenantId: chicago.tenantId, projects, client, otherClientId: otherClient.id });
      await assertQuoteEmailDraftHttp({ app, owner, member, tenantId: chicago.tenantId, client, otherClientId: otherClient.id,
        setClientEmail: email => prisma.contact.update({ where: { id: client.id, orgId: chicago.tenantId }, data: { email } }),
      });
    }
  } finally {
    await app.close();
    if (fixtureClientIds.length) await prisma?.contact.deleteMany({ where: { id: { in: fixtureClientIds }, orgId: chicago.tenantId } });
    await prisma?.$disconnect();
  }

  console.log(JSON.stringify({
    ok: true,
    product: "Proposal lifecycle",
    immutableVersions: true,
    minorUnitMath: true,
    payloadBoundAcceptance: true,
    expirationEnforced: true,
    idempotentAcceptance: true,
    idempotentConversion: true,
    tenantIsolation: true,
    scopedQuoteAgreement: true,
    privateAgreementHttp: true,
    privateQuoteInvoiceDraftHttp: true,
    privateQuoteSendEvidenceHttp: true,
    privateQuoteEmailDraftHttp: true,
    linkedQuoteInvoiceDraftHttp: testDatabase ? "passed" : "skipped without PHANTOMFORCE_QUOTE_INVOICE_TEST_DATABASE_URL",
    projectBoundQuoteHttp: testDatabase ? "passed" : "skipped without PHANTOMFORCE_QUOTE_INVOICE_TEST_DATABASE_URL",
    quoteEmailDraftHttp: testDatabase ? "passed" : "skipped without PHANTOMFORCE_QUOTE_INVOICE_TEST_DATABASE_URL",
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
