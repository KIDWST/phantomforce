import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import { chicagoDate, recordedDate } from "../finance/recorded-business-date.js";

import { ProjectQuoteSelection, ProjectQuoteSource, readProjectQuoteDraft, sameProjectQuoteSelection } from "./project-quote-source.js";

export type ProposalStatus = "draft" | "sent-ready" | "sent" | "won" | "lost" | "invoice-ready";

export type ProposalVersion = {
  id: string;
  versionNumber: number;
  payloadHash: string;
  createdAt: string;
  createdBy: string;
  client: string;
  contact: string;
  pkg: string;
  priceMinor: number;
  currency: string;
  retainer: string;
  pain: string;
  scope: string[];
  timeline: string;
  leadId: string | null;
  expiresAt: string;
  projectSource?: ProjectQuoteSource;
};

export type ProposalAcceptanceReceipt = {
  id: string;
  tenantId: string;
  proposalId: string;
  versionId: string;
  versionNumber: number;
  payloadHash: string;
  acceptedAt: string;
  acceptedBy: string;
  acceptedOn?: string;
  evidenceReference?: string;
  totalMinor: number;
  currency: string;
};

export type ProposalConversionRecord = {
  id: string;
  tenantId: string;
  proposalId: string;
  acceptanceReceiptId: string;
  idempotencyKey: string;
  target: "invoice";
  status: "invoice-ready";
  createdAt: string;
  createdBy: string;
};

export type ProposalDraft = {
  id: string;
  tenantId: string;
  ws: string;
  client: string;
  contact: string;
  pkg: string;
  price: number;
  priceMinor: number;
  currency: string;
  retainer: string;
  status: ProposalStatus;
  pain: string;
  scope: string[];
  timeline: string;
  leadId: string | null;
  expiresAt: string;
  versions: ProposalVersion[];
  activeVersionId: string;
  acceptanceReceipt: ProposalAcceptanceReceipt | null;
  sentReceipts?: ProposalSentReceipt[];
  conversion: ProposalConversionRecord | null;
  setupSlotId: string;
  projectSource?: ProjectQuoteSource;
  createdAt: string;
  updated: string;
  updatedBy: string;
  serverBacked: true;
};

export type ProposalAuditEntry = {
  id: string;
  tenantId: string;
  actor: string;
  proposalId: string;
  eventType: "created" | "updated" | "versioned" | "sent" | "accepted" | "converted" | "deleted";
  summary: string;
  createdAt: string;
};

export type ProposalDocument = {
  schemaVersion: 2;
  tenantId: string;
  version: number;
  proposals: ProposalDraft[];
  audit: ProposalAuditEntry[];
  updatedAt: string;
  updatedBy: string;
  checksum: string;
};

const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultRoot = resolve(repoRoot, "server/.local/proposals");
const locks = new Map<string, Promise<unknown>>();
const STATUSES = new Set(["draft", "sent-ready", "sent", "won", "lost", "invoice-ready"]);
const acceptanceOnlyStatuses = new Set(["won", "invoice-ready"]);
const chicagoProposalStatuses = z.enum(["draft", "sent-ready", "sent", "lost"]);
const plainText = (length: number) => z.string().trim().max(length).regex(/^[^\u0000-\u001f\u007f]*$/u);
const evidenceReferenceSchema = plainText(240).min(1);
const sentReceiptSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.literal(CHICAGOSHOTS_TENANT_ID),
  proposalId: z.string().min(1).max(90),
  versionId: z.string().min(1).max(90),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/u),
  sentOn: z.string().date(),
  evidenceReference: evidenceReferenceSchema,
  recordedAt: z.string().datetime(),
  recordedBy: plainText(120).min(1),
}).strict();
type ProposalSentReceipt = z.output<typeof sentReceiptSchema>;
const sentReceiptsSchema = z.array(sentReceiptSchema);
const chicagoProposalContent = z.object({
  client: plainText(140).min(1),
  contact: plainText(140).optional(),
  priceMinor: z.number().int().positive().max(100_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  scope: z.array(plainText(240).min(1)).min(1).max(20),
  timeline: plainText(240).optional(),
});
const chicagoProposalCreate = chicagoProposalContent.extend({
  id: z.string().uuid(),
  pkg: z.literal("custom"),
  status: z.literal("draft"),
  pain: z.literal("").optional(),
  retainer: z.literal("").optional(),
  projectSource: ProjectQuoteSelection.optional(),
}).strict();
const chicagoProposalPatch = chicagoProposalContent.partial().extend({
  status: chicagoProposalStatuses.optional(),
}).strict();

export class ProposalPolicyError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number, message: string) {
    super(message);
  }
}

function proposalConflict(code: string, message: string): never {
  throw new ProposalPolicyError(code, 409, message);
}

function invalidChicagoProposal(): never {
  throw new ProposalPolicyError("proposal_invalid", 400, "Review the client, amount, currency and scope before saving the quote.");
}

function isChicagoCustomProposal(tenantId: string, pkg: unknown) {
  return tenantId === CHICAGOSHOTS_TENANT_ID && cleanText(pkg, 80) === "custom";
}

function safeTenantId(tenantId: string) {
  return tenantId.trim().replace(/[^a-zA-Z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "unknown";
}

export function proposalRoot(override?: string) {
  return resolve(override || process.env.PHANTOMFORCE_PROPOSAL_DIR || defaultRoot);
}

function documentPath(tenantId: string, root?: string) {
  return resolve(proposalRoot(root), `${safeTenantId(tenantId)}.json`);
}

function checksum(document: Omit<ProposalDocument, "checksum">) {
  return createHash("sha256").update(JSON.stringify(document)).digest("hex");
}

async function withTenantLock<T>(tenantId: string, operation: () => Promise<T>): Promise<T> {
  const key = safeTenantId(tenantId);
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  locks.set(key, current);
  try {
    return await current;
  } finally {
    if (locks.get(key) === current) locks.delete(key);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown, max = 240) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanStatus(value: unknown): ProposalStatus {
  return typeof value === "string" && STATUSES.has(value) ? value as ProposalStatus : "draft";
}

function cleanPrice(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1_000_000, Math.round(number * 100) / 100)) : 0;
}

function cleanPriceMinor(value: unknown, fallbackPrice: unknown) {
  const minor = Number(value);
  if (Number.isInteger(minor) && minor >= 0) return Math.min(100_000_000, minor);
  return Math.round(cleanPrice(fallbackPrice) * 100);
}

function cleanCurrency(value: unknown) {
  const currency = cleanText(value, 3).toUpperCase();
  return /^[A-Z]{3}$/u.test(currency) ? currency : "USD";
}

function cleanIsoDate(value: unknown) {
  const text = cleanText(value, 80);
  if (!text) return "";
  const time = Date.parse(text);
  return Number.isFinite(time) ? new Date(time).toISOString() : "";
}

function cleanScope(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => cleanText(item, 240)).filter(Boolean).slice(0, 20);
}

function documentWithChecksum(document: Omit<ProposalDocument, "checksum">): ProposalDocument {
  return { ...document, checksum: checksum(document) };
}

function versionPayload(proposal: Pick<ProposalDraft, "client" | "contact" | "pkg" | "priceMinor" | "currency" | "retainer" | "pain" | "scope" | "timeline" | "leadId" | "expiresAt" | "projectSource">) {
  return {
    client: proposal.client,
    contact: proposal.contact,
    pkg: proposal.pkg,
    priceMinor: proposal.priceMinor,
    currency: proposal.currency,
    retainer: proposal.retainer,
    pain: proposal.pain,
    scope: [...proposal.scope],
    timeline: proposal.timeline,
    leadId: proposal.leadId,
    expiresAt: proposal.expiresAt,
    ...(proposal.projectSource ? { projectSource: proposal.projectSource } : {}),
  };
}

function payloadHash(payload: ReturnType<typeof versionPayload>) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function makeProposalVersion(proposal: ProposalDraft, actor: string, createdAt = new Date().toISOString()): ProposalVersion {
  const payload = versionPayload(proposal);
  return {
    id: randomUUID(),
    versionNumber: proposal.versions.length + 1,
    payloadHash: payloadHash(payload),
    createdAt,
    createdBy: cleanText(actor, 120) || "system",
    ...payload,
  };
}

function normalizeVersion(value: unknown, proposal: ProposalDraft, fallbackNumber: number): ProposalVersion | null {
  if (!isRecord(value)) {
    if (proposal.projectSource) throw new ProposalPolicyError("proposal_project_source_invalid", 503, "The quote's saved job could not be verified.");
    return null;
  }
  const priceMinor = cleanPriceMinor(value.priceMinor, value.price);
  const custom = isChicagoCustomProposal(proposal.tenantId, value.pkg || proposal.pkg);
  const normalized = {
    client: cleanText(value.client, 140) || proposal.client,
    contact: custom ? cleanText(value.contact, 140) : cleanText(value.contact, 140) || proposal.contact,
    pkg: cleanText(value.pkg, 80) || proposal.pkg,
    priceMinor,
    currency: cleanCurrency(value.currency),
    retainer: cleanText(value.retainer, 80),
    pain: custom ? cleanText(value.pain, 600) : cleanText(value.pain, 600) || proposal.pain,
    scope: cleanScope(value.scope),
    timeline: custom ? cleanText(value.timeline, 240) : cleanText(value.timeline, 240) || proposal.timeline,
    leadId: cleanText(value.leadId, 120) || null,
    expiresAt: cleanIsoDate(value.expiresAt),
    ...(proposal.projectSource ? { projectSource: proposal.projectSource } : {}),
  };
  if (proposal.tenantId === CHICAGOSHOTS_TENANT_ID && (value.projectSource !== undefined || proposal.projectSource)) {
    const source = ProjectQuoteSource.safeParse(value.projectSource);
    if (!source.success || !sameProjectQuoteSelection(source.data, proposal.projectSource) ||
        source.data.title !== proposal.projectSource?.title || value.payloadHash !== payloadHash(normalized)) {
      throw new ProposalPolicyError("proposal_project_source_invalid", 503, "The quote's saved job could not be verified.");
    }
  }
  return {
    id: cleanText(value.id, 90) || randomUUID(),
    versionNumber: Number.isInteger(value.versionNumber) && Number(value.versionNumber) > 0
      ? Number(value.versionNumber)
      : fallbackNumber,
    payloadHash: payloadHash(normalized),
    createdAt: cleanIsoDate(value.createdAt) || proposal.createdAt,
    createdBy: cleanText(value.createdBy, 120) || proposal.updatedBy,
    ...normalized,
  };
}

function normalizeAcceptance(value: unknown, proposal: ProposalDraft): ProposalAcceptanceReceipt | null {
  if (!isRecord(value)) return null;
  const version = proposal.versions.find((candidate) => candidate.id === cleanText(value.versionId, 90));
  if (!version || cleanText(value.payloadHash, 64) !== version.payloadHash) return null;
  const acceptedOn = recordedDate(value.acceptedOn);
  const evidence = evidenceReferenceSchema.safeParse(value.evidenceReference);
  return {
    id: cleanText(value.id, 90) || randomUUID(),
    tenantId: proposal.tenantId,
    proposalId: proposal.id,
    versionId: version.id,
    versionNumber: version.versionNumber,
    payloadHash: version.payloadHash,
    acceptedAt: cleanIsoDate(value.acceptedAt) || proposal.updated,
    acceptedBy: cleanText(value.acceptedBy, 120) || "system",
    ...(acceptedOn && evidence.success ? { acceptedOn, evidenceReference: evidence.data } : {}),
    totalMinor: version.priceMinor,
    currency: version.currency,
  };
}

function readSentReceipts(value: unknown, proposal: ProposalDraft): ProposalSentReceipt[] | undefined {
  if (value === undefined || proposal.tenantId !== CHICAGOSHOTS_TENANT_ID) return;
  const parsed = sentReceiptsSchema.safeParse(value);
  const versions = new Map<string, string | null>();
  for (const version of proposal.versions) {
    versions.set(version.id, versions.has(version.id) ? null : version.payloadHash);
  }
  if (!parsed.success || proposal.pkg !== "custom" ||
      new Set(parsed.data.map(receipt => receipt.id)).size !== parsed.data.length ||
      new Set(parsed.data.map(receipt => receipt.versionId)).size !== parsed.data.length ||
      parsed.data.some(receipt => receipt.proposalId !== proposal.id || versions.get(receipt.versionId) !== receipt.payloadHash ||
        receipt.sentOn > chicagoDate(new Date(receipt.recordedAt)))) {
    throw new ProposalPolicyError("proposal_sent_receipts_invalid", 503, "The saved quote send history could not be verified.");
  }
  return parsed.data.length ? parsed.data : undefined;
}

function normalizeConversion(value: unknown, proposal: ProposalDraft): ProposalConversionRecord | null {
  if (!isRecord(value) || !proposal.acceptanceReceipt) return null;
  if (cleanText(value.acceptanceReceiptId, 90) !== proposal.acceptanceReceipt.id) return null;
  return {
    id: cleanText(value.id, 90) || randomUUID(),
    tenantId: proposal.tenantId,
    proposalId: proposal.id,
    acceptanceReceiptId: proposal.acceptanceReceipt.id,
    idempotencyKey: cleanText(value.idempotencyKey, 180) || `proposal-conversion:${proposal.acceptanceReceipt.id}`,
    target: "invoice",
    status: "invoice-ready",
    createdAt: cleanIsoDate(value.createdAt) || proposal.updated,
    createdBy: cleanText(value.createdBy, 120) || "system",
  };
}

export function defaultProposalDocument(tenantId: string, actor = "system"): ProposalDocument {
  const now = new Date().toISOString();
  return documentWithChecksum({
    schemaVersion: 2,
    tenantId: safeTenantId(tenantId),
    version: 1,
    proposals: [],
    audit: [],
    updatedAt: now,
    updatedBy: actor,
  });
}

export function normalizeProposalDraft(value: unknown, tenantId: string, actor: string, existing?: ProposalDraft): ProposalDraft {
  const source = isRecord(value) ? value : {};
  const now = new Date().toISOString();
  const client = cleanText(source.client ?? existing?.client, 140) || "New client";
  const custom = isChicagoCustomProposal(tenantId, source.pkg ?? existing?.pkg);
  const priceWasPatched = Object.prototype.hasOwnProperty.call(source, "price")
    && (!existing || Number(source.price) !== existing.price);
  const priceMinor = priceWasPatched && !Number.isInteger(Number(source.priceMinor))
    ? cleanPriceMinor(undefined, source.price)
    : cleanPriceMinor(source.priceMinor ?? existing?.priceMinor, source.price ?? existing?.price);
  return {
    id: cleanText(source.id ?? existing?.id, 90) || randomUUID(),
    tenantId: safeTenantId(tenantId),
    // The authenticated tenant is authoritative. A client-supplied ws value
    // must never make this record appear under another organization.
    ws: safeTenantId(tenantId),
    client,
    contact: cleanText(source.contact ?? existing?.contact, 140) || (custom ? "" : client),
    pkg: cleanText(source.pkg ?? existing?.pkg, 80) || "core",
    price: priceMinor / 100,
    priceMinor,
    currency: cleanCurrency(source.currency ?? existing?.currency),
    retainer: cleanText(source.retainer ?? existing?.retainer, 80),
    status: cleanStatus(source.status ?? existing?.status),
    pain: cleanText(source.pain ?? existing?.pain, 600) || (custom ? "" : "Capture the pain in one sentence."),
    scope: cleanScope(source.scope ?? existing?.scope),
    timeline: cleanText(source.timeline ?? existing?.timeline, 240) || (custom ? "" : "Timeline not set."),
    leadId: cleanText(source.leadId ?? existing?.leadId, 120) || null,
    expiresAt: cleanIsoDate(source.expiresAt ?? existing?.expiresAt),
    versions: existing?.versions.map((version) => structuredClone(version)) ?? [],
    activeVersionId: existing?.activeVersionId ?? "",
    acceptanceReceipt: existing?.acceptanceReceipt ? structuredClone(existing.acceptanceReceipt) : null,
    ...(existing?.sentReceipts ? { sentReceipts: structuredClone(existing.sentReceipts) } : {}),
    conversion: existing?.conversion ? structuredClone(existing.conversion) : null,
    setupSlotId: cleanText(source.setupSlotId ?? existing?.setupSlotId, 80),
    ...(existing?.projectSource ? { projectSource: existing.projectSource } : {}),
    createdAt: cleanText(existing?.createdAt ?? source.createdAt, 80) || now,
    updated: now,
    updatedBy: cleanText(actor, 120) || "system",
    serverBacked: true,
  };
}

function unverifiedQuoteFollowUps(): never {
  throw new ProposalPolicyError("proposal_followups_unavailable", 503, "The saved quote follow-ups could not be verified.");
}

export async function readProposalDocument(tenantId: string, root?: string, options: { strictQuoteFollowUps?: boolean } = {}): Promise<ProposalDocument | null> {
  try {
    const raw = JSON.parse(await readFile(documentPath(tenantId, root), "utf8")) as ProposalDocument;
    const strictFollowUps = tenantId === CHICAGOSHOTS_TENANT_ID && options.strictQuoteFollowUps;
    if (strictFollowUps && (raw.tenantId !== tenantId || !Array.isArray(raw.proposals))) unverifiedQuoteFollowUps();
    const authoritativeTenantId = safeTenantId(raw.tenantId || tenantId);
    if (tenantId === CHICAGOSHOTS_TENANT_ID && authoritativeTenantId !== tenantId) {
      throw new ProposalPolicyError("proposal_scope_mismatch", 409, "The saved quotes do not match this workspace.");
    }
    const proposals = Array.isArray(raw.proposals) ? raw.proposals.map((persisted) => {
      const proposal = normalizeProposalDraft(persisted, authoritativeTenantId, persisted.updatedBy || "system");
      const source: Record<string, unknown> = isRecord(persisted) ? persisted : {};
      if (authoritativeTenantId === CHICAGOSHOTS_TENANT_ID) {
        proposal.updated = cleanIsoDate(source.updated) || proposal.updated;
        if (source.projectSource !== undefined) {
          const checked = ProjectQuoteSource.safeParse(source.projectSource);
          if (!checked.success || proposal.pkg !== "custom" || !Array.isArray(source.versions) || !source.versions.length) {
            throw new ProposalPolicyError("proposal_project_source_invalid", 503, "The quote's saved job could not be verified.");
          }
          proposal.projectSource = checked.data;
        }
      }
      proposal.versions = Array.isArray(source.versions)
        ? source.versions.map((version: unknown, index: number) => normalizeVersion(version, proposal, index + 1)).filter((version: ProposalVersion | null): version is ProposalVersion => Boolean(version))
        : [];
      if (proposal.versions.length === 0) proposal.versions = [makeProposalVersion(proposal, proposal.updatedBy, proposal.createdAt)];
      proposal.versions.sort((left, right) => left.versionNumber - right.versionNumber);
      proposal.activeVersionId = proposal.versions.some((version) => version.id === cleanText(source.activeVersionId, 90))
        ? cleanText(source.activeVersionId, 90)
        : proposal.versions.at(-1)!.id;
      const sentReceipts = readSentReceipts(source.sentReceipts, proposal);
      if (sentReceipts) proposal.sentReceipts = sentReceipts;
      proposal.acceptanceReceipt = normalizeAcceptance(source.acceptanceReceipt, proposal);
      if (strictFollowUps && proposal.status === "sent" && sentReceipts) {
        // The general proposal view can recover older loose documents. Follow-ups
        // require the active version and any acceptance evidence actually saved.
        const active = proposal.versions.filter(version => version.id === source.activeVersionId);
        const savedVersions = Array.isArray(source.versions) ? source.versions : [];
        const savedActive = savedVersions.filter(version => isRecord(version) && version.id === source.activeVersionId);
        if (source.tenantId !== tenantId || source.ws !== tenantId || source.status !== "sent" || source.pkg !== "custom" ||
            active.length !== 1 || savedActive.length !== 1 || savedActive[0]?.payloadHash !== active[0]?.payloadHash ||
            source.acceptanceReceipt != null && !proposal.acceptanceReceipt) unverifiedQuoteFollowUps();
      }
      proposal.conversion = normalizeConversion(source.conversion, proposal);
      return proposal;
    }) : [];
    if (strictFollowUps && new Set(proposals.map(proposal => proposal.id)).size !== proposals.length) unverifiedQuoteFollowUps();
    return documentWithChecksum({
      schemaVersion: 2,
      tenantId: authoritativeTenantId,
      version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
      proposals,
      audit: Array.isArray(raw.audit) ? raw.audit.slice(-400) : [],
      updatedAt: cleanText(raw.updatedAt, 80) || new Date().toISOString(),
      updatedBy: cleanText(raw.updatedBy, 120) || "system",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function writeProposalDocumentUnlocked(document: ProposalDocument, root?: string) {
  const path = documentPath(document.tenantId, root);
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporaryPath, path);
  return path;
}

export async function getProposalDocument(tenantId: string, actor = "system", root?: string) {
  return await readProposalDocument(tenantId, root) ?? defaultProposalDocument(tenantId, actor);
}

function audit(tenantId: string, actor: string, proposalId: string, eventType: ProposalAuditEntry["eventType"], summary: string): ProposalAuditEntry {
  return { id: randomUUID(), tenantId, actor, proposalId, eventType, summary: summary.slice(0, 240), createdAt: new Date().toISOString() };
}

async function mutateProposalDocument<T>(tenantId: string, actor: string, operation: (document: ProposalDocument, replay: () => void) => T | Promise<T>, root?: string) {
  return withTenantLock(tenantId, async () => {
    const current = await getProposalDocument(tenantId, actor, root);
    let unchanged = false;
    const result = await operation(current, () => { unchanged = true; });
    if (unchanged) return { path: documentPath(current.tenantId, root), document: current, result };
    const now = new Date().toISOString();
    const document = documentWithChecksum({
      schemaVersion: 2,
      tenantId: current.tenantId,
      version: current.version + 1,
      proposals: current.proposals.slice(0, 500),
      audit: current.audit.slice(-400),
      updatedAt: now,
      updatedBy: actor,
    });
    const path = await writeProposalDocumentUnlocked(document, root);
    return { path, document, result };
  });
}

export async function createProposalDraft(options: { tenantId: string; proposal: unknown; actor: string; root?: string }) {
  return mutateProposalDocument(options.tenantId, options.actor, async (document, replay) => {
    const source = isRecord(options.proposal) ? options.proposal : {};
    const custom = isChicagoCustomProposal(document.tenantId, source.pkg);
    const checked = custom ? chicagoProposalCreate.safeParse(source) : null;
    if (checked && !checked.success) invalidChicagoProposal();
    if (document.tenantId === CHICAGOSHOTS_TENANT_ID && !custom && source.projectSource !== undefined) invalidChicagoProposal();
    const selection = checked?.success ? checked.data.projectSource : undefined;
    const proposal = normalizeProposalDraft(checked?.data ?? options.proposal, document.tenantId, options.actor);
    if (document.tenantId === CHICAGOSHOTS_TENANT_ID && acceptanceOnlyStatuses.has(proposal.status)) {
      proposalConflict("proposal_acceptance_required", "Record the client agreement to accept this quote.");
    }
    if (document.tenantId === CHICAGOSHOTS_TENANT_ID) {
      const existing = document.proposals.find(row => row.id === proposal.id);
      if (existing) {
        if (existing.projectSource) proposal.projectSource = existing.projectSource;
        if (!custom || !sameProjectQuoteSelection(selection, existing.projectSource) ||
            existing.versions[0]?.payloadHash !== payloadHash(versionPayload(proposal))) {
          proposalConflict("proposal_create_conflict", "This quote ID already belongs to different saved terms.");
        }
        replay();
        return existing;
      }
      if (document.proposals.length >= 500) {
        proposalConflict("proposal_capacity_reached", "The workspace quote limit is reached. Existing quotes were kept.");
      }
    }
    if (selection) {
      const project = await readProjectQuoteDraft(selection.projectId);
      if (project.clientContactId !== selection.clientContactId || project.updatedAt !== selection.projectUpdatedAt ||
          project.buyer !== proposal.client || project.contact !== proposal.contact) {
        proposalConflict("proposal_project_changed", "The job or its CRM buyer changed. Reopen the project to review it.");
      }
      proposal.projectSource = { ...selection, title: project.title };
    }
    const version = makeProposalVersion(proposal, options.actor, proposal.createdAt);
    proposal.versions = [version];
    proposal.activeVersionId = version.id;
    document.proposals.unshift(proposal);
    document.audit.push(audit(document.tenantId, options.actor, proposal.id, "created", `Created proposal draft for ${proposal.client}`));
    return proposal;
  }, options.root);
}

export async function updateProposalDraft(options: {
  tenantId: string; proposalId: string; patch: unknown; actor: string; root?: string;
  expectedVersionId?: string; expectedPayloadHash?: string;
}) {
  return mutateProposalDocument(options.tenantId, options.actor, (document, replay) => {
    const existing = document.proposals.find((proposal) => proposal.id === options.proposalId);
    if (!existing) throw new Error("Proposal draft not found.");
    const chicago = document.tenantId === CHICAGOSHOTS_TENANT_ID;
    if (chicago && existing.acceptanceReceipt) {
      proposalConflict("proposal_accepted_immutable", "The client agreement is recorded. Create a new quote for different terms.");
    }
    let patch = isRecord(options.patch) ? options.patch : {};
    const activeVersion = existing.versions.find((version) => version.id === existing.activeVersionId) ?? existing.versions.at(-1);
    const custom = isChicagoCustomProposal(document.tenantId, existing.pkg);
    if (custom) {
      if (!options.expectedVersionId || !options.expectedPayloadHash ||
          options.expectedVersionId !== activeVersion?.id || options.expectedPayloadHash !== activeVersion.payloadHash) {
        proposalConflict("proposal_version_changed", "The quote changed. Refresh and review the saved version first.");
      }
      const checked = chicagoProposalPatch.safeParse(options.patch);
      if (!checked.success) invalidChicagoProposal();
      patch = checked.data;
      if (existing.projectSource && ((patch.client !== undefined && patch.client !== existing.client) ||
          (patch.contact !== undefined && patch.contact !== existing.contact))) {
        proposalConflict("proposal_project_buyer_fixed", "The buyer and contact come from the job linked to this quote.");
      }
    }
    if (chicago && (acceptanceOnlyStatuses.has(cleanStatus(patch.status)) ||
        (!custom && isChicagoCustomProposal(document.tenantId, patch.pkg)))) {
      proposalConflict("proposal_acceptance_required", "Record the client agreement to accept a quote, or create a new custom draft.");
    }
    const nextSource: Record<string, unknown> = { ...existing, ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, "price") && !Object.prototype.hasOwnProperty.call(patch, "priceMinor")) {
      nextSource.priceMinor = undefined;
    }
    const next = normalizeProposalDraft(nextSource, document.tenantId, options.actor, existing);
    const nextHash = payloadHash(versionPayload(next));
    const termsChanged = activeVersion?.payloadHash !== nextHash;
    if (custom && existing.sentReceipts?.some(receipt => receipt.versionId === activeVersion?.id)) {
      if (existing.status === "lost" && (termsChanged || next.status !== "lost")) {
        proposalConflict("proposal_closed", "This sent quote is closed. Create a new quote for different terms.");
      }
      if (termsChanged) {
        if (patch.status === "lost") proposalConflict("proposal_close_terms_changed", "Close the saved quote before changing its terms.");
        next.status = "draft";
      } else if (next.status !== "sent" && next.status !== "lost") {
        proposalConflict("proposal_sent_status_fixed", "The quote was sent. Revise the terms or close the quote.");
      }
    }
    if (custom && !termsChanged && next.status === existing.status) {
      replay();
      return existing;
    }
    if (termsChanged) {
      const version = makeProposalVersion(next, options.actor);
      next.versions.push(version);
      next.activeVersionId = version.id;
      next.acceptanceReceipt = null;
      next.conversion = null;
      document.audit.push(audit(document.tenantId, options.actor, existing.id, "versioned", `Created immutable proposal version ${version.versionNumber} for ${next.client}`));
    }
    Object.assign(existing, next, { id: existing.id, createdAt: existing.createdAt });
    document.audit.push(audit(document.tenantId, options.actor, existing.id, "updated", `Updated proposal draft for ${existing.client}`));
    return existing;
  }, options.root);
}

export async function recordProposalSent(options: {
  tenantId: string;
  proposalId: string;
  versionId: string;
  expectedPayloadHash: string;
  actor: string;
  sentOn: string;
  evidenceReference: string;
  now?: Date;
  root?: string;
}) {
  if (options.tenantId !== CHICAGOSHOTS_TENANT_ID) {
    throw new ProposalPolicyError("proposal_sent_scope", 403, "Select ChicagoShots to record a sent quote.");
  }
  return mutateProposalDocument(options.tenantId, options.actor, (document, replay) => {
    const proposal = document.proposals.find(candidate => candidate.id === options.proposalId);
    if (!proposal || proposal.pkg !== "custom") {
      throw new ProposalPolicyError("proposal_sent_not_found", 404, "Choose a saved ChicagoShots quote.");
    }

    const version = proposal.versions.find(candidate => candidate.id === options.versionId);
    if (!version || version.payloadHash !== options.expectedPayloadHash) {
      proposalConflict("proposal_version_changed", "The quote changed. Refresh and review the version that was sent.");
    }
    const prior = proposal.sentReceipts?.find(receipt => receipt.versionId === version.id);
    if (!prior && version.id !== proposal.activeVersionId) {
      proposalConflict("proposal_version_changed", "The quote changed. Review the current version before recording a send.");
    }

    const now = options.now ?? new Date();
    const sentOn = recordedDate(options.sentOn);
    const evidence = evidenceReferenceSchema.safeParse(options.evidenceReference);
    if (!sentOn || sentOn > chicagoDate(now) || !evidence.success) {
      throw new ProposalPolicyError("proposal_sent_evidence_required", 400,
        "Enter the send date through today in Chicago and a short reference to the message or handoff.");
    }
    if (prior) {
      if (prior.sentOn !== sentOn || prior.evidenceReference !== evidence.data) {
        proposalConflict("proposal_sent_evidence_conflict", "This version already has a different recorded send.");
      }
      replay();
      return prior;
    }
    if (proposal.acceptanceReceipt || !["draft", "sent-ready", "sent"].includes(proposal.status)) {
      proposalConflict("proposal_sent_status_conflict", "Only an open, unaccepted quote can record a new send.");
    }

    const receipt: ProposalSentReceipt = {
      id: randomUUID(), tenantId: CHICAGOSHOTS_TENANT_ID, proposalId: proposal.id, versionId: version.id,
      payloadHash: version.payloadHash, sentOn, evidenceReference: evidence.data, recordedAt: now.toISOString(),
      recordedBy: cleanText(options.actor, 120) || "system",
    };
    (proposal.sentReceipts ??= []).push(receipt);
    proposal.status = "sent";
    proposal.updated = receipt.recordedAt;
    proposal.updatedBy = receipt.recordedBy;
    document.audit.push(audit(document.tenantId, options.actor, proposal.id, "sent", "Recorded the send for proposal version " + version.versionNumber));
    return receipt;
  }, options.root);
}

export async function acceptProposalVersion(options: {
  tenantId: string;
  proposalId: string;
  versionId: string;
  expectedPayloadHash: string;
  actor: string;
  acceptedOn?: string;
  evidenceReference?: string;
  now?: Date;
  root?: string;
}) {
  return mutateProposalDocument(options.tenantId, options.actor, (document, replay) => {
    const proposal = document.proposals.find((candidate) => candidate.id === options.proposalId);
    if (!proposal) throw new Error("Proposal draft not found.");
    const chicago = document.tenantId === CHICAGOSHOTS_TENANT_ID;
    const version = proposal.versions.find((candidate) => candidate.id === options.versionId);
    if (!version) {
      if (chicago) proposalConflict("proposal_version_changed", "The quote changed. Review the current terms before recording the agreement.");
      throw new Error("Proposal version not found.");
    }
    const now = options.now ?? new Date();
    if (version.id !== proposal.activeVersionId || version.payloadHash !== options.expectedPayloadHash) {
      if (chicago) proposalConflict("proposal_version_changed", "The quote changed. Review the current terms before recording the agreement.");
      throw new Error(version.id !== proposal.activeVersionId ? "proposal_version_not_active" : "proposal_payload_changed");
    }
    const acceptedOn = chicago ? recordedDate(options.acceptedOn) : null;
    const evidence = chicago ? evidenceReferenceSchema.safeParse(options.evidenceReference) : null;
    if (chicago && (!acceptedOn || acceptedOn > chicagoDate(now) || !evidence?.success)) {
      throw new ProposalPolicyError("proposal_acceptance_evidence_required", 400,
        "Enter the client acceptance date through today and a short plain-text reference to their agreement.");
    }
    if (proposal.acceptanceReceipt) {
      if (proposal.acceptanceReceipt.versionId === version.id && proposal.acceptanceReceipt.payloadHash === version.payloadHash &&
          (!chicago || (proposal.acceptanceReceipt.acceptedOn === acceptedOn &&
            evidence?.success && proposal.acceptanceReceipt.evidenceReference === evidence.data))) {
        replay();
        return proposal.acceptanceReceipt;
      }
      if (chicago) proposalConflict("proposal_acceptance_evidence_conflict", "This quote already has a different recorded agreement.");
      throw new Error("proposal_already_accepted");
    }
    if (version.expiresAt && Date.parse(version.expiresAt) <= now.getTime()) throw new Error("proposal_expired");
    if (proposal.status === "lost") throw new Error("lost_proposal_cannot_be_accepted");
    const receipt: ProposalAcceptanceReceipt = {
      id: randomUUID(),
      tenantId: document.tenantId,
      proposalId: proposal.id,
      versionId: version.id,
      versionNumber: version.versionNumber,
      payloadHash: version.payloadHash,
      acceptedAt: now.toISOString(),
      acceptedBy: cleanText(options.actor, 120) || "system",
      ...(acceptedOn && evidence?.success ? { acceptedOn, evidenceReference: evidence.data } : {}),
      totalMinor: version.priceMinor,
      currency: version.currency,
    };
    proposal.acceptanceReceipt = receipt;
    proposal.status = "won";
    proposal.updated = receipt.acceptedAt;
    proposal.updatedBy = receipt.acceptedBy;
    document.audit.push(audit(document.tenantId, options.actor, proposal.id, "accepted", `Accepted proposal version ${version.versionNumber} for ${proposal.client}`));
    return receipt;
  }, options.root);
}

export async function convertAcceptedProposal(options: {
  tenantId: string;
  proposalId: string;
  idempotencyKey?: string;
  actor: string;
  root?: string;
}) {
  return mutateProposalDocument(options.tenantId, options.actor, (document) => {
    const proposal = document.proposals.find((candidate) => candidate.id === options.proposalId);
    if (!proposal) throw new Error("Proposal draft not found.");
    if (!proposal.acceptanceReceipt) throw new Error("proposal_acceptance_required");
    const key = cleanText(options.idempotencyKey, 180) || `proposal-conversion:${proposal.acceptanceReceipt.id}`;
    if (proposal.conversion) {
      if (proposal.conversion.idempotencyKey === key) return proposal.conversion;
      throw new Error("proposal_already_converted");
    }
    const conversion: ProposalConversionRecord = {
      id: randomUUID(),
      tenantId: document.tenantId,
      proposalId: proposal.id,
      acceptanceReceiptId: proposal.acceptanceReceipt.id,
      idempotencyKey: key,
      target: "invoice",
      status: "invoice-ready",
      createdAt: new Date().toISOString(),
      createdBy: cleanText(options.actor, 120) || "system",
    };
    proposal.conversion = conversion;
    proposal.status = "invoice-ready";
    proposal.updated = conversion.createdAt;
    proposal.updatedBy = conversion.createdBy;
    document.audit.push(audit(document.tenantId, options.actor, proposal.id, "converted", `Converted accepted proposal for ${proposal.client} to invoice-ready`));
    return conversion;
  }, options.root);
}

export async function deleteProposalDraft(options: { tenantId: string; proposalId: string; actor: string; root?: string }) {
  return mutateProposalDocument(options.tenantId, options.actor, (document) => {
    const existing = document.proposals.find((proposal) => proposal.id === options.proposalId);
    if (document.tenantId === CHICAGOSHOTS_TENANT_ID && existing?.acceptanceReceipt) {
      proposalConflict("proposal_accepted_immutable", "The client agreement is recorded and must be kept with the quote.");
    }
    if (document.tenantId === CHICAGOSHOTS_TENANT_ID && existing?.sentReceipts?.length) {
      proposalConflict("proposal_sent_immutable", "The send history is recorded. Close the quote to keep it with its evidence.");
    }
    document.proposals = document.proposals.filter((proposal) => proposal.id !== options.proposalId);
    document.audit.push(audit(document.tenantId, options.actor, options.proposalId, "deleted", `Deleted proposal draft ${existing?.client || options.proposalId}`));
    return existing ?? null;
  }, options.root);
}

export function publicProposalDocument(document: ProposalDocument) {
  return structuredClone({
    schemaVersion: document.schemaVersion,
    tenantId: document.tenantId,
    version: document.version,
    proposals: document.proposals,
    audit: document.audit.slice(-25),
    updatedAt: document.updatedAt,
    updatedBy: document.updatedBy,
    checksum: document.checksum,
  });
}
