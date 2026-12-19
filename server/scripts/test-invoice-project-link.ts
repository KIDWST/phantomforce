import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { readChicagoShotsJobFinanceReport } from "../src/business-workspaces/chicagoshots-job-finance-report.js";
import { readChicagoShotsProjectFinances } from "../src/business-workspaces/chicagoshots-project-finances.js";
import { addFinanceTransaction, saveFinanceReceiptReference, setFinanceInvoiceMatch } from "../src/finance/finance-ledger-store.js";
import {
  createInvoice, getInvoiceDocument, InvoiceStoreError, publicInvoices, recordInvoiceIssued,
  setInvoiceProjectLink, repairInvoiceProjectClientLink, setInvoiceStatus, type Invoice, type InvoiceDocument,
} from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-invoice-project-link-"));
const tenantId = "client-chicagoshots", otherTenant = "synthetic-foreign";
const actor = "fixture-owner";
const root = join(temporary, "invoices"), projectsRoot = join(temporary, "projects"), ledgerRoot = join(temporary, "ledger");
const invoices = { tenantId, actor, root };
const reports = { projectsRoot, invoicesRoot: root, ledgerRoot };
const ledger = { tenantId, actor, root: ledgerRoot, invoiceRoot: root };
const originalClient = randomUUID(), otherClient = randomUUID();
const verifiedClient = async (scope: string, id: string) => scope === tenantId && [originalClient, otherClient].includes(id);
const baseFields = {
  clientName: "Fixture customer", clientCompany: "Original company", clientEmail: "owner@example.test",
  clientAddress: "Synthetic address", issueDate: "2025-10-01", dueDate: "2025-10-15", currency: "USD",
  lineItems: [{ description: "Original work", quantity: 1.25, unitPriceMinor: 10_000, amountMinor: 11_050 }],
  taxRatePct: 7.25, discountMinor: 10, notes: "Synthetic billing memo", source: "document_analysis",
};

const failed = (status: number, suffix: string) => (error: unknown) =>
  error instanceof InvoiceStoreError && error.statusCode === status && error.code === "INVOICE_PROJECT_LINK_" + suffix;
const openInvoiceFile = async (path: string) => JSON.parse(await readFile(path, "utf8")) as InvoiceDocument;
const read = () => getInvoiceDocument(tenantId, actor, root, { strictScope: true, strictProjectEvidence: true });
const project = (title: string, clientContactId?: string) =>
  createBusinessRecord(tenantId, { kind: "project", title, clientContactId }, actor, projectsRoot, verifiedClient);
const jobFinance = (projectId: string) => readChicagoShotsProjectFinances({ ...reports, projectId });

function command(invoice: Invoice, projectId: string | null, requestId = randomUUID()) {
  return { ...invoices, projectsRoot, invoiceId: invoice.id, input: {
    tenant_id: tenantId, project_id: projectId, expected_updated_at: invoice.updatedAt, request_id: requestId,
  } };
}
function originFacts(invoice: Invoice) {
  const { projectId: _projectId, updatedAt: _updatedAt, ...facts } = invoice;
  return facts;
}
/** Existing invoices with an authoritative CRM link are simulated without requiring a CRM connection. */
async function fixtureInvoice(clientContactId?: string) {
  const initial = await createInvoice({ ...invoices, invoice: baseFields, idempotencyKey: randomUUID() });
  if (clientContactId) {
    const raw = await openInvoiceFile(initial.path);
    raw.invoices.find(row => row.id === initial.result.invoice.id)!.clientContactId = clientContactId;
    await writeFile(initial.path, JSON.stringify(raw), "utf8");
  }
  return initial;
}

try {
  const [projectA, projectB, incompatible, unassigned] = await Promise.all([
    project("Fixture job A", originalClient), project("Fixture job B", originalClient),
    project("Fixture job for different CRM client", otherClient), project("Fixture without a CRM client"),
  ]);
  const elsewhere = await createBusinessRecord(otherTenant, { kind: "project", title: "Other company's job" }, actor, projectsRoot);
  const gear = await createBusinessRecord(tenantId, { kind: "gear", title: "Fixture camera", status: "available" }, actor, projectsRoot);
  const seed = await fixtureInvoice(originalClient);
  const issued = await recordInvoiceIssued({ ...invoices, invoiceId: seed.result.invoice.id,
    requestId: randomUUID(), expectedUpdatedAt: seed.result.invoice.updatedAt, issuedOn: "2025-10-02" });
  const before = issued.result.invoice;
  assert.equal(before.status, "sent");
  assert.equal(before.clientContactId, originalClient);
  const payment = await addFinanceTransaction({ ...ledger, transaction: {
    date: "2025-10-03", description: "Fixture already received", category: "Sales income", amountMinor: 3000, currency: "USD",
  } });
  const paymentId = payment.result.transaction.id;
  await saveFinanceReceiptReference({ ...ledger, transactionId: paymentId, expectedReceiptId: null, reference: "Receipt on existing receipt match", url: null });
  await setFinanceInvoiceMatch({ ...ledger, transactionId: paymentId, invoiceId: before.id, expectedMatchId: null, requestId: randomUUID() });
  const paymentBefore = await readFile(payment.path);
  const invoiceBefore = await readFile(seed.path);
  const first = command(before, projectA.id);
  for (const caller of [{ ...first, tenantId: otherTenant }, { ...first, input: { ...first.input, tenant_id: otherTenant } }]) {
    await assert.rejects(setInvoiceProjectLink(caller), failed(403, "SCOPE"));
  }
  for (const input of [{ ...first.input, totalMinor: 5 }, { ...first.input, project_id: undefined },
    { ...first.input, project_id: before.number }, { ...first.input, expected_updated_at: "yesterday" }]) {
    await assert.rejects(setInvoiceProjectLink({ ...first, input }), failed(400, "INVALID"));
  }
  await assert.rejects(setInvoiceProjectLink({ ...first, invoiceId: before.number }), failed(404, "NOT_FOUND"));
  for (const unavailable of [elsewhere, gear]) {
    await assert.rejects(setInvoiceProjectLink(command(before, unavailable.id)), failed(404, "NOT_FOUND"));
  }
  for (const mismatch of [incompatible, unassigned]) {
    await assert.rejects(setInvoiceProjectLink(command(before, mismatch.id)), failed(409, "CLIENT_CONFLICT"));
  }
  assert.deepEqual(await readFile(seed.path), invoiceBefore);

  const acknowledgements = await Promise.all(Array.from({ length: 5 }, () => setInvoiceProjectLink(first)));
  assert.equal(acknowledgements.filter(result => !result.result.replayed).length, 1);
  assert.ok(acknowledgements.every(result => result.result.changed && result.result.appliedProjectId === projectA.id));
  const linked = acknowledgements[0].result.invoice;
  assert.equal(linked.projectId, projectA.id);
  assert.notEqual(linked.updatedAt, before.updatedAt);
  assert.ok(acknowledgements.every(result => result.result.appliedUpdatedAt === linked.updatedAt));
  assert.deepEqual(originFacts(linked), originFacts(before));
  const audit = acknowledgements[0].document.audit.filter(row => row.eventType === "invoice_project_link_changed");
  assert.deepEqual(audit.map(row => [row.invoiceId, row.previousProjectId, row.projectId]), [[before.id, null, projectA.id]]);
  assert.equal(Object.hasOwn(publicInvoices(acknowledgements[0].document), "projectLinkRequests"), false);
  assert.equal((await jobFinance(projectA.id))?.invoices?.items[0]?.matchedMinor, 3000);
  assert.equal((await readChicagoShotsJobFinanceReport(reports)).items.find(row => row.id === projectA.id)?.invoiced_minor, before.totalMinor);

  const same = command(linked, projectA.id);
  const noChange = await setInvoiceProjectLink(same);
  assert.equal(noChange.result.changed, false);
  assert.equal(noChange.result.appliedUpdatedAt, linked.updatedAt);
  assert.deepEqual(noChange.document.audit, acknowledgements[0].document.audit);
  assert.equal((await setInvoiceProjectLink(same)).document.version, noChange.document.version);
  const stale = { ...first, input: { ...first.input, request_id: randomUUID() } };
  await assert.rejects(setInvoiceProjectLink(stale), failed(409, "STALE"));
  await assert.rejects(setInvoiceProjectLink({ ...first, input: { ...first.input, project_id: projectB.id } }), failed(409, "RETRY_CONFLICT"));

  const race = await Promise.allSettled([setInvoiceProjectLink(command(linked, projectB.id)), setInvoiceProjectLink(command(linked, null))]);
  assert.equal(race.filter(outcome => outcome.status === "fulfilled").length, 1);
  const [move, losingMove] = race;
  assert.equal(move.status, "fulfilled");
  assert.equal(losingMove.status, "rejected");
  if (move.status !== "fulfilled" || losingMove.status !== "rejected") throw new Error("Expected the first queued project link to win.");
  assert.ok(failed(409, "STALE")(losingMove.reason));
  assert.equal(move.value.result.invoice.projectId, projectB.id);
  assert.equal((await jobFinance(projectA.id))?.invoices?.count, 0);
  assert.equal((await jobFinance(projectB.id))?.invoices?.items[0]?.matchedMinor, 3000);

  const unlinked = await setInvoiceProjectLink(command(move.value.result.invoice, null));
  assert.equal(unlinked.result.appliedProjectId, null);
  assert.equal(unlinked.result.invoice.projectId, undefined);
  const voided = await setInvoiceStatus({ ...invoices, invoiceId: before.id, status: "void" });
  const invoiceAfter = await readFile(seed.path);
  const historic = await setInvoiceProjectLink(first);
  assert.equal(historic.result.replayed, true);
  assert.equal(historic.result.appliedProjectId, projectA.id);
  assert.equal(historic.result.appliedUpdatedAt, linked.updatedAt);
  assert.deepEqual(historic.result.invoice, voided.result.invoice);
  assert.deepEqual(await readFile(seed.path), invoiceAfter);
  await assert.rejects(setInvoiceProjectLink(command(voided.result.invoice, projectA.id)), failed(409, "STATUS_CONFLICT"));
  assert.deepEqual(await readFile(payment.path), paymentBefore);

  const legacy = await fixtureInvoice();
  const legacyPaid = await setInvoiceStatus({ ...invoices, invoiceId: legacy.result.invoice.id, status: "paid" });
  const legacyResult = await setInvoiceProjectLink(command(legacyPaid.result.invoice, incompatible.id));
  assert.equal(legacyResult.result.invoice.clientContactId, undefined);
  assert.equal(legacyResult.result.invoice.status, "paid");
  assert.deepEqual(originFacts(legacyResult.result.invoice), originFacts(legacyPaid.result.invoice));

  const conflicted = await fixtureInvoice(otherClient);
  const conflictedRaw = await openInvoiceFile(conflicted.path);
  const conflictedInvoice = conflictedRaw.invoices.find(row => row.id === conflicted.result.invoice.id)!;
  conflictedInvoice.projectId = projectA.id;
  await writeFile(conflicted.path, JSON.stringify(conflictedRaw), "utf8");
  const conflictedBefore = await readFile(conflicted.path);
  const repairInput = { tenant_id: tenantId, project_id: projectA.id, client_contact_id: originalClient,
    expected_updated_at: conflictedInvoice.updatedAt, request_id: randomUUID() };
  await assert.rejects(repairInvoiceProjectClientLink({ ...invoices, invoiceId: conflictedInvoice.id, projectsRoot,
    input: { ...repairInput, tenant_id: otherTenant }, verifyClient: async () => undefined }), failed(403, "SCOPE"));
  await assert.rejects(repairInvoiceProjectClientLink({ ...invoices, invoiceId: conflictedInvoice.id, projectsRoot,
    input: { ...repairInput, client_contact_id: otherClient }, verifyClient: async () => undefined }), failed(409, "CLIENT_CONFLICT"));
  assert.deepEqual(await readFile(conflicted.path), conflictedBefore);
  await assert.rejects(setInvoiceProjectLink({ ...invoices, projectsRoot, invoiceId: conflictedInvoice.id,
    input: { tenant_id: tenantId, project_id: projectA.id, expected_updated_at: conflictedInvoice.updatedAt, request_id: randomUUID() } }), failed(409, "CLIENT_CONFLICT"));
  const verifyActiveClient = async (scope: string, id: string) => {
    assert.equal(scope, tenantId);
    if (id !== originalClient) throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_INACTIVE", 409, "Synthetic inactive client.");
  };
  const repairCommand = { ...invoices, projectsRoot, invoiceId: conflictedInvoice.id, input: repairInput, verifyClient: verifyActiveClient };
  const repaired = await repairInvoiceProjectClientLink(repairCommand);
  assert.equal(repaired.result.changed, true);
  assert.equal(repaired.result.replayed, false);
  assert.equal(repaired.result.invoice.projectId, projectA.id);
  assert.equal(repaired.result.invoice.clientContactId, originalClient);
  assert.ok(Date.parse(repaired.result.invoice.updatedAt) > Date.parse(conflictedInvoice.updatedAt));
  const repairedFacts = (({ projectId: _projectId, clientContactId: _clientContactId, updatedAt: _updatedAt, ...facts }) => facts)(repaired.result.invoice);
  const originalFacts = (({ projectId: _projectId, clientContactId: _clientContactId, updatedAt: _updatedAt, ...facts }) => facts)(conflictedInvoice);
  assert.deepEqual(repairedFacts, originalFacts, "Repair changes only the CRM/project association and update timestamp, not billing facts.");
  const repairAudit = repaired.document.audit.filter(row => row.eventType === "invoice_client_link_repaired");
  assert.deepEqual(repairAudit.map(row => [row.invoiceId, row.projectId, row.previousClientContactId, row.clientContactId]),
    [[conflictedInvoice.id, projectA.id, otherClient, originalClient]]);
  const replayRepair = await repairInvoiceProjectClientLink(repairCommand);
  assert.equal(replayRepair.result.replayed, true);
  assert.equal(replayRepair.result.appliedClientContactId, originalClient);
  assert.deepEqual(replayRepair.document.audit, repaired.document.audit);
  await assert.rejects(repairInvoiceProjectClientLink({ ...repairCommand, input: { ...repairInput, request_id: randomUUID() } }), failed(409, "STALE"));
  const inactiveRepair = { ...repairCommand, input: { ...repairInput, expected_updated_at: repaired.result.invoice.updatedAt, request_id: randomUUID() },
    verifyClient: async () => { throw new InvoiceStoreError("INVOICE_PROJECT_LINK_CLIENT_INACTIVE", 409, "Synthetic inactive client."); } };
  await assert.rejects(repairInvoiceProjectClientLink(inactiveRepair), error =>
    error instanceof InvoiceStoreError && error.statusCode === 409 && error.code === "INVOICE_PROJECT_LINK_CLIENT_INACTIVE");
  assert.equal((await read()).invoices.find(row => row.id === conflictedInvoice.id)?.clientContactId, originalClient);

  const conflictedVoid = await fixtureInvoice(otherClient);
  const conflictedVoidRaw = await openInvoiceFile(conflictedVoid.path);
  const conflictedVoidInvoice = conflictedVoidRaw.invoices.find(row => row.id === conflictedVoid.result.invoice.id)!;
  conflictedVoidInvoice.projectId = projectA.id;
  await writeFile(conflictedVoid.path, JSON.stringify(conflictedVoidRaw), "utf8");
  const voidedMismatch = await setInvoiceStatus({ ...invoices, invoiceId: conflictedVoidInvoice.id, status: "void" });
  await assert.rejects(repairInvoiceProjectClientLink({ ...invoices, projectsRoot, invoiceId: conflictedVoidInvoice.id,
    input: { tenant_id: tenantId, project_id: projectA.id, client_contact_id: originalClient,
      expected_updated_at: voidedMismatch.result.invoice.updatedAt, request_id: randomUUID() }, verifyClient: verifyActiveClient }), failed(409, "STATUS_CONFLICT"));

  for (const correctionFirst of [true, false]) {
    const invoice = await fixtureInvoice(originalClient);
    const target = await project("Fixture client race " + correctionFirst, originalClient);
    const relink = () => setInvoiceProjectLink(command(invoice.result.invoice, target.id));
    const correct = () => updateBusinessRecord(tenantId, target.id, { expectedVersion: target.version, clientContactId: otherClient },
      actor, projectsRoot, verifiedClient, { ledgerRoot, invoicesRoot: root });
    const outcomes = await Promise.allSettled(correctionFirst ? [correct(), relink()] : [relink(), correct()]);
    assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
    const current = (await read()).invoices.find(row => row.id === invoice.result.invoice.id);
    const money = await jobFinance(target.id);
    assert.equal(money?.invoices?.count, current?.projectId === target.id ? 1 : 0);
  }

  const malformed = await fixtureInvoice();
  const healthy = await fixtureInvoice();
  const raw = await openInvoiceFile(malformed.path);
  const originalMalformed = raw.invoices.find(row => row.id === malformed.result.invoice.id)!;
  originalMalformed.totalMinor += 41;
  const originalHealthy = raw.invoices.find(row => row.id === healthy.result.invoice.id)!;
  Object.assign(originalHealthy, { historicalImport: { reference: "Synthetic source file" } });
  await writeFile(malformed.path, JSON.stringify(raw), "utf8");
  const rawBefore = await readFile(malformed.path);
  await assert.rejects(setInvoiceProjectLink(command(malformed.result.invoice, projectA.id)), failed(503, "UNAVAILABLE"));
  assert.deepEqual(await readFile(malformed.path), rawBefore);

  const healthyLink = await setInvoiceProjectLink(command(healthy.result.invoice, projectA.id));
  const linkedRaw = await openInvoiceFile(healthy.path);
  // Linking valid records leaves unrelated legacy pricing and opaque invoice metadata intact.
  assert.deepEqual(linkedRaw.invoices.find(row => row.id === originalMalformed.id), originalMalformed);
  assert.deepEqual(linkedRaw.invoices.find(row => row.id === originalHealthy.id), {
    ...originalHealthy, projectId: projectA.id, updatedAt: healthyLink.result.appliedUpdatedAt,
  });
  console.log("PASS exact invoice project links, immutable billing and ledger evidence, report agreement, exact replay, and concurrent client fencing.");
} finally {
  if (dirname(resolve(temporary)) === base) await rm(temporary, { recursive: true, force: true });
}
