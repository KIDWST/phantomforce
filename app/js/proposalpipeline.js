import { currentTenantId, friendlyBackendError, session } from "./store.js?v=phantom-live-20261219-415";
import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261219-415";

const authHeaders = (json = false) => {
  const token = session.token();
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {}) };
};

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...authHeaders(Boolean(options.body)), ...(options.headers || {}) } });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = payload?.code || payload?.error;
    throw Object.assign(new Error(friendlyBackendError(response.status, payload?.error, { authMessage: "Sign in to load server-backed proposals." })), {
      status: response.status, ...(/^[a-z_]{4,90}$/i.test(code || "") ? { code } : {}),
    });
  }
  return payload;
}

export function proposalServerAvailable() {
  return Boolean(session.token());
}

export function proposalTenantQuery() {
  return `tenant_id=${encodeURIComponent(currentTenantId())}`;
}

export async function loadProposals() {
  return api(`/api/proposals?${proposalTenantQuery()}`);
}

export async function createProposal(proposal) {
  return api("/api/proposals", {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), proposal }),
  });
}

export async function updateProposal(proposalId, patch) {
  return api(`/api/proposals/${encodeURIComponent(proposalId)}`, {
    method: "POST",
    body: JSON.stringify({ tenant_id: currentTenantId(), patch }),
  });
}

export async function deleteProposal(proposalId) {
  return api(`/api/proposals/${encodeURIComponent(proposalId)}?${proposalTenantQuery()}`, { method: "DELETE" });
}

const chicagoShots = "client-chicagoshots";
const quoteId = /^[a-z0-9_-]{1,120}$/iu;
const versionHash = /^[a-f0-9]{64}$/u;
const quoteStatuses = new Set(["draft", "sent-ready", "sent", "won", "lost", "invoice-ready"]);
const quoteText = (value, limit) => typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value);
const invalidQuote = () => Object.assign(new Error("Saved quote data could not be confirmed. Refresh before continuing."), { code: "quote_response_invalid" });
const recordUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invoiceStatuses = new Set(["draft", "sent", "paid", "void"]);
const validRecordUuid = value => typeof value === "string" && recordUuid.test(value);
const validUpdatedAt = value => quoteText(value, 80) && Number.isFinite(Date.parse(value));
const invalidQuoteInvoice = () => new Error("The quote invoice response could not be verified.");

function validQuoteProjectSource(value) {
  return value && validRecordUuid(value.projectId) && validRecordUuid(value.clientContactId) &&
    validUpdatedAt(value.projectUpdatedAt) && quoteText(value.title, 180) && Boolean(value.title.trim());
}

export function sameQuoteProjectSource(saved, expected) {
  if (!saved || !expected) return saved === expected;
  return saved.projectId === expected.projectId && saved.clientContactId === expected.clientContactId &&
    saved.projectUpdatedAt === expected.projectUpdatedAt && (expected.title === undefined || saved.title === expected.title);
}

const requestDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const requestText = (value, limit) => typeof value === "string" && value.length <= limit &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);

function checkedOriginalRequest(value) {
  if (value === undefined) return undefined;
  const unavailable = { status: "unavailable" };
  if (!value || value.status !== "available") return unavailable;
  const { sportsCoverage, dateStart, dateEnd, timeStart, location, deliverables, brief, reference } = value;
  if ((sportsCoverage !== undefined && sportsCoverage !== "single-game" && sportsCoverage !== "multi-date") ||
      (dateStart !== undefined && !requestDate(dateStart)) || (dateEnd !== undefined && !requestDate(dateEnd)) ||
      (dateStart && dateEnd && dateEnd < dateStart) ||
      (timeStart !== undefined && (typeof timeStart !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(timeStart))) ||
      (location !== undefined && !requestText(location, 1000)) || (brief !== undefined && !requestText(brief, 6000)) ||
      (deliverables !== undefined && (!Array.isArray(deliverables) || deliverables.length > 60 ||
        !deliverables.every(item => requestText(item, 1000))))) return unavailable;
  const details = { sportsCoverage, dateStart, dateEnd, timeStart, location, deliverables, brief,
    reference: requestText(reference, 6000) && reference.trim() ? reference : undefined };
  return { status: "available", ...Object.fromEntries(Object.entries(details).filter(([, field]) => field !== undefined)) };
}

function checkedQuoteDraftProject(response, projectId) {
  const project = response?.project;
  if (response?.ok !== true || response.tenant_id !== chicagoShots || project?.id !== projectId ||
      !validQuoteProjectSource({ projectId: project.id, clientContactId: project.clientContactId,
        projectUpdatedAt: project.updatedAt, title: project.title }) ||
      !quoteText(project.buyer, 140) || !project.buyer.trim() || !quoteText(project.contact, 140)) throw invalidQuote();
  const { id, title, updatedAt, clientContactId, buyer, contact } = project;
  const originalRequest = checkedOriginalRequest(project.originalRequest);
  return { id, title, updatedAt, clientContactId, buyer, contact, ...(originalRequest === undefined ? {} : { originalRequest }) };
}

function checkedQuoteInvoice(response) {
  if (response?.ok !== true || response.tenant_id !== chicagoShots) throw invalidQuoteInvoice();
  const invoice = response.invoice;
  if (invoice === null) return null;
  if (!invoice || !validRecordUuid(invoice.id) || !quoteText(invoice.number, 90) || !invoice.number.trim() ||
      (invoice.projectId !== null && !validRecordUuid(invoice.projectId)) ||
      !invoiceStatuses.has(invoice.status)) throw invalidQuoteInvoice();
  return invoice;
}

function checkedQuoteInvoiceProjects(projects) {
  if (!Array.isArray(projects)) throw invalidQuoteInvoice();
  const ids = new Set();
  for (const project of projects) {
    if (!project || !validRecordUuid(project.id) || ids.has(project.id) || !validRecordUuid(project.clientContactId) ||
        !quoteText(project.title, 180) || !project.title.trim() || !quoteText(project.customer, 180) ||
        !validUpdatedAt(project.updatedAt) || typeof project.hasInvoices !== "boolean") throw invalidQuoteInvoice();
    ids.add(project.id);
  }
  return projects;
}

function quoteInvoicePath(id) {
  if (typeof id !== "string" || !quoteId.test(id)) throw invalidQuoteInvoice();
  return "/" + encodeURIComponent(id) + "/invoice-draft";
}

function sameQuoteTerms(left, right) {
  return left?.client === right.client && left.contact === right.contact && left.priceMinor === right.priceMinor &&
    left.currency === right.currency && left.timeline === right.timeline && JSON.stringify(left.scope) === JSON.stringify(right.scope);
}

const sentReceiptFields = ["id", "tenantId", "proposalId", "versionId", "payloadHash",
  "sentOn", "evidenceReference", "recordedAt", "recordedBy"];

function checkQuoteSentReceipts(quote) {
  if (quote.sentReceipts === undefined) return;
  if (!Array.isArray(quote.sentReceipts) || (quote.sentReceipts.length && quote.pkg !== "custom")) throw invalidQuote();
  const versions = new Set();
  const receipts = new Set();
  for (const receipt of quote.sentReceipts) {
    if (!receipt || typeof receipt.id !== "string" || !quoteId.test(receipt.id) || receipts.has(receipt.id) ||
        receipt.tenantId !== chicagoShots || receipt.proposalId !== quote.id ||
        !quoteText(receipt.versionId, 120) || !quoteId.test(receipt.versionId) || versions.has(receipt.versionId) ||
        typeof receipt.payloadHash !== "string" || !versionHash.test(receipt.payloadHash) ||
        !quoteText(receipt.evidenceReference, 240) || !receipt.evidenceReference.trim() ||
        !quoteText(receipt.recordedBy, 120) || !receipt.recordedBy.trim() || !validUpdatedAt(receipt.recordedAt) ||
        !validInvoiceIssuedOn(receipt.sentOn, invoiceIssuanceToday(new Date(receipt.recordedAt)))) throw invalidQuote();
    const matches = quote.versions.filter(version => version?.id === receipt.versionId);
    if (matches.length !== 1 || matches[0].payloadHash !== receipt.payloadHash ||
        !Number.isSafeInteger(matches[0].versionNumber) || matches[0].versionNumber < 1) throw invalidQuote();
    versions.add(receipt.versionId);
    receipts.add(receipt.id);
  }
}

function checkedQuotes(response) {
  const doc = response?.document;
  if (response?.ok !== true || response.tenant_id !== chicagoShots || doc?.tenantId !== chicagoShots ||
      !Number.isSafeInteger(doc.version) || doc.version < 0 || !Array.isArray(doc.proposals) || doc.proposals.length > 500) throw invalidQuote();
  const ids = new Set();
  for (const quote of doc.proposals) {
    if (!quote || quote.tenantId !== chicagoShots || quote.ws !== chicagoShots || quote.serverBacked !== true ||
        typeof quote.id !== "string" || !quoteId.test(quote.id) || ids.has(quote.id) || !quoteStatuses.has(quote.status) ||
        !quoteText(quote.client, 140) || !quote.client || !quoteText(quote.contact, 140) || !quoteText(quote.timeline, 240) ||
        !Number.isSafeInteger(quote.priceMinor) || quote.priceMinor < 0 || quote.priceMinor > 100_000_000 ||
        typeof quote.currency !== "string" || !/^[A-Z]{3}$/u.test(quote.currency) || !Array.isArray(quote.scope) ||
        quote.scope.length > 20 || quote.scope.some(line => !quoteText(line, 240))) throw invalidQuote();
    ids.add(quote.id);

    const versions = Array.isArray(quote.versions) ? quote.versions.filter(version => version?.id === quote.activeVersionId) : [];
    const active = versions[0];
    if (versions.length !== 1 || typeof active.id !== "string" || !quoteId.test(active.id) ||
        typeof active.payloadHash !== "string" || !versionHash.test(active.payloadHash) ||
        !Number.isSafeInteger(active.versionNumber) || active.versionNumber < 1 || !sameQuoteTerms(active, quote)) throw invalidQuote();
    if (quote.projectSource !== undefined && (!validQuoteProjectSource(quote.projectSource) || quote.pkg !== "custom")) throw invalidQuote();
    if (!sameQuoteProjectSource(active.projectSource, quote.projectSource)) throw invalidQuote();

    checkQuoteSentReceipts(quote);
    const receipt = quote.acceptanceReceipt;
    if (receipt != null) {
      if (receipt.tenantId !== chicagoShots || receipt.proposalId !== quote.id || receipt.versionId !== active.id ||
          receipt.versionNumber !== active.versionNumber || receipt.payloadHash !== active.payloadHash ||
          receipt.totalMinor !== quote.priceMinor || receipt.currency !== quote.currency ||
          !quoteText(receipt.id, 120) || !receipt.id || !quoteText(receipt.acceptedAt, 80) ||
          !Number.isFinite(Date.parse(receipt.acceptedAt)) || !quoteText(receipt.acceptedBy, 120) || !receipt.acceptedBy ||
          ((receipt.acceptedOn !== undefined || receipt.evidenceReference !== undefined) &&
           (!(typeof receipt.acceptedOn === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(receipt.acceptedOn)) ||
            !quoteText(receipt.evidenceReference, 240) || !receipt.evidenceReference.trim()))) throw invalidQuote();
    }
  }
  return doc.proposals;
}

function quotedInputMatches(quote, input) {
  const clean = value => String(value ?? "").replace(/\s+/gu, " ").trim();
  const timeline = clean(input.timeline);
  return sameQuoteTerms(quote, {
    client: quote.projectSource ? input.client : clean(input.client),
    contact: quote.projectSource ? input.contact : clean(input.contact), priceMinor: input.priceMinor,
    currency: input.currency, scope: input.scope.map(clean),
    timeline: timeline || (quote.timeline === "Timeline not set." ? quote.timeline : ""),
  });
}

export function createChicagoShotsQuoteClient({ isCurrent, signal, onAccessDenied }) {
  function request(path, body) {
    if (!isCurrent() || currentTenantId() !== chicagoShots) throw invalidQuote();
    const sessionId = session.get()?.sessionId;
    return api("/api/proposals" + path, {
      credentials: "same-origin", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { "x-phantomforce-business": chicagoShots, ...(sessionId ? { "x-phantomforce-session": sessionId } : {}) },
      ...(body ? { method: "POST", body: JSON.stringify({ tenant_id: chicagoShots, ...body }) } : {}),
    }).then(result => {
      if (!isCurrent()) throw invalidQuote();
      return result;
    }).catch(error => {
      if (isCurrent() && [401, 403].includes(error.status)) onAccessDenied();
      throw error;
    });
  }

  function checkedSavedQuote(response, id) {
    const quote = checkedQuotes(response).find(item => item.id === id);
    if (!quote || response.proposal?.id !== id || response.proposal.activeVersionId !== quote.activeVersionId) throw invalidQuote();
    return quote;
  }

  async function savedQuote(path, id, body) {
    if (typeof id !== "string" || !quoteId.test(id)) throw invalidQuote();
    return checkedSavedQuote(await request(path, body), id);
  }

  return {
    async loadQuotes() {
      return checkedQuotes(await request("?tenant_id=" + chicagoShots));
    },
    async loadQuoteDraftProject(projectId) {
      if (!validRecordUuid(projectId)) throw invalidQuote();
      const response = await request("/project-draft?tenant_id=" + chicagoShots + "&project_id=" + encodeURIComponent(projectId));
      return checkedQuoteDraftProject(response, projectId);
    },
    async prepareQuoteEmail(id, { versionId, payloadHash }) {
      if (typeof id !== "string" || !quoteId.test(id) || typeof versionId !== "string" || !quoteId.test(versionId) ||
          typeof payloadHash !== "string" || !versionHash.test(payloadHash)) throw invalidQuote();
      const query = new URLSearchParams({ tenant_id: chicagoShots, version_id: versionId, payload_hash: payloadHash });
      const response = await request("/" + encodeURIComponent(id) + "/email-draft?" + query);
      const draft = response?.draft;
      if (response?.ok !== true || response.tenant_id !== chicagoShots || draft?.proposalId !== id ||
          draft.versionId !== versionId || draft.payloadHash !== payloadHash ||
          typeof draft.recipient !== "string" || draft.recipient.length > 254 ||
          !/^[A-Z0-9_!$%&'*+\/=\x60{|}~^.-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/iu.test(draft.recipient)) throw invalidQuote();
      return draft.recipient;
    },
    async createQuote(proposal) {
      const quote = await savedQuote("", proposal.id, { proposal });
      const original = quote.versions.find(version => version?.versionNumber === 1);
      if (quote.pkg !== "custom" || !original || !quotedInputMatches(original, proposal) ||
          !sameQuoteProjectSource(quote.projectSource, proposal.projectSource) ||
          !sameQuoteProjectSource(original.projectSource, quote.projectSource)) throw invalidQuote();
      return quote;
    },
    async editQuote(id, { patch, versionId, payloadHash }) {
      const quote = await savedQuote("/" + encodeURIComponent(id), id, {
        patch, expected_version_id: versionId, expected_payload_hash: payloadHash,
      });
      if (!quotedInputMatches(quote, patch)) throw invalidQuote();
      return quote;
    },
    async recordQuoteSent(id, { versionId, payloadHash, sentOn, evidenceReference }) {
      if (typeof id !== "string" || !quoteId.test(id)) throw invalidQuote();
      const response = await request("/" + encodeURIComponent(id) + "/record-sent", {
        version_id: versionId, payload_hash: payloadHash, sent_on: sentOn, evidence_reference: evidenceReference,
      });
      const quote = checkedSavedQuote(response, id);
      const receipt = quote.sentReceipts?.find(item => item.versionId === versionId);
      if (!receipt || receipt.payloadHash !== payloadHash || receipt.sentOn !== sentOn ||
          receipt.evidenceReference !== evidenceReference.trim() ||
          !sentReceiptFields.every(key => receipt[key] === response.sent_receipt?.[key])) throw invalidQuote();
      return quote;
    },
    async closeQuote(id, { versionId, payloadHash }) {
      const quote = await savedQuote("/" + encodeURIComponent(id), id, {
        patch: { status: "lost" }, expected_version_id: versionId, expected_payload_hash: payloadHash,
      });
      const version = quote.versions.find(item => item?.id === quote.activeVersionId);
      if (quote.status !== "lost" || quote.acceptanceReceipt || version.id !== versionId ||
          version.payloadHash !== payloadHash) throw invalidQuote();
      return quote;
    },
    async acceptQuote(id, { versionId, payloadHash, acceptedOn, evidenceReference }) {
      const quote = await savedQuote("/" + encodeURIComponent(id) + "/accept", id, {
        version_id: versionId, payload_hash: payloadHash, accepted_on: acceptedOn, evidence_reference: evidenceReference,
      });
      const receipt = quote.acceptanceReceipt;
      if (!receipt || receipt.versionId !== versionId || receipt.payloadHash !== payloadHash ||
          receipt.acceptedOn !== acceptedOn || receipt.evidenceReference !== evidenceReference.trim()) throw invalidQuote();
      return quote;
    },
    async loadQuoteInvoiceDraft(id) {
      const response = await request(quoteInvoicePath(id) + "?tenant_id=" + chicagoShots);
      return { invoice: checkedQuoteInvoice(response), projects: checkedQuoteInvoiceProjects(response.projects) };
    },
    async createQuoteInvoiceDraft(id, { versionId, payloadHash, acceptanceReceiptId, projectId, projectUpdatedAt, clientContactId }) {
      const response = await request(quoteInvoicePath(id), {
        version_id: versionId, payload_hash: payloadHash, acceptance_receipt_id: acceptanceReceiptId,
        project_id: projectId, project_updated_at: projectUpdatedAt, client_contact_id: clientContactId,
      });
      const invoice = checkedQuoteInvoice(response);
      if (!invoice || typeof response.created !== "boolean" ||
          (response.created && (invoice.projectId !== projectId || invoice.status !== "draft"))) throw invalidQuoteInvoice();
      return { invoice, created: response.created };
    },
  };
}
