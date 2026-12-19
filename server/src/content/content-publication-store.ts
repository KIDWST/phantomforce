import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export type PublicationStatus =
  | "draft"
  | "scheduled"
  | "approval_required"
  | "blocked"
  | "publishing"
  | "published"
  | "partial"
  | "failed"
  | "cancelled"
  | "manual_record";

export type PublicationChannelResult = {
  channel: string;
  status: "pending" | "submitted" | "published" | "failed";
  provider: string | null;
  submissionReceiptId: string | null;
  providerReceiptId: string | null;
  publicUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
};

export type ContentPublication = {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  status: PublicationStatus;
  channels: string[];
  channelResults: PublicationChannelResult[];
  caption: string;
  campaignId: string | null;
  projectId: string | null;
  clientContactId: string | null;
  sourceAssetId: string | null;
  thumbnailAssetId: string | null;
  postType: string;
  timezone: string;
  scheduledFor: string | null;
  approvalId: string | null;
  approvedTargets: Record<string, string>;
  approvedAt: string | null;
  approvedBy: string | null;
  dispatchClaimId: string | null;
  dispatchClaimedAt: string | null;
  dispatchClaimedBy: string | null;
  blockedReason: string | null;
  remediation: string | null;
  providerEventIds: string[];
  externalSent: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
};

type PublicationDocument = { schemaVersion: 1; tenantId: string; publications: ContentPublication[] };
const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultRoot = resolve(repoRoot, "server/.local/content-publications");
const locks = new Map<string, Promise<unknown>>();

function clean(value: unknown, max = 300) {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, max) : "";
}
function cleanRecordId(value: unknown) {
  const id = clean(value, 36).toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id) ? id : null;
}
function safeTenant(value: string) {
  return clean(value, 80).replace(/[^a-zA-Z0-9_.:-]+/gu, "-").replace(/^-+|-+$/gu, "") || "unknown";
}
function storageRoot(root?: string) {
  return resolve(root || process.env.PHANTOMFORCE_CONTENT_PUBLICATION_DIR || defaultRoot);
}
function pathFor(tenantId: string, root?: string) {
  const base = storageRoot(root);
  const target = resolve(base, `${safeTenant(tenantId)}.json`);
  if (dirname(target) !== base) throw new Error("invalid_publication_tenant");
  return target;
}
function validTimezone(value: unknown) {
  const candidate = clean(value, 100) || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format();
    return candidate;
  } catch {
    return "UTC";
  }
}
function dateOrNull(value: unknown) {
  const text = clean(value, 80);
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}
function normalizeTargets(value: unknown, channels: string[]): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  return Object.fromEntries(channels.flatMap((channel) => {
    const target = clean(source[channel], 300);
    return target ? [[channel, target]] : [];
  }));
}
function normalizeChannelResult(value: Partial<PublicationChannelResult>, now: string): PublicationChannelResult {
  const status = ["pending", "submitted", "published", "failed"].includes(String(value.status))
    ? value.status as PublicationChannelResult["status"]
    : "pending";
  return {
    channel: clean(value.channel, 80),
    status,
    provider: clean(value.provider, 120) || null,
    submissionReceiptId: clean(value.submissionReceiptId, 300) || null,
    providerReceiptId: clean(value.providerReceiptId, 200) || null,
    publicUrl: clean(value.publicUrl, 1_000) || null,
    errorCode: clean(value.errorCode, 100) || null,
    errorMessage: clean(value.errorMessage, 400) || null,
    updatedAt: dateOrNull(value.updatedAt) || now,
  };
}
function normalize(raw: Partial<ContentPublication>, tenantId: string): ContentPublication {
  const now = new Date().toISOString();
  const status = ["draft", "scheduled", "approval_required", "blocked", "publishing", "published", "partial", "failed", "cancelled", "manual_record"].includes(String(raw.status))
    ? raw.status as PublicationStatus
    : "draft";
  const channels = [...new Set((Array.isArray(raw.channels) ? raw.channels : []).map((item) => clean(item, 80)).filter(Boolean))].slice(0, 12);
  return {
    id: clean(raw.id, 100) || randomUUID(),
    tenantId: safeTenant(tenantId),
    idempotencyKey: clean(raw.idempotencyKey, 180) || randomUUID(),
    status,
    channels,
    channelResults: Array.isArray(raw.channelResults)
      ? raw.channelResults.map((result) => normalizeChannelResult(result, now)).filter((result) => channels.includes(result.channel))
      : channels.map((channel) => normalizeChannelResult({ channel }, now)),
    caption: typeof raw.caption === "string" ? raw.caption.replace(/\r\n?/gu, "\n").trim().slice(0, 8_000) : "",
    campaignId: clean(raw.campaignId, 180) || null,
    projectId: cleanRecordId(raw.projectId),
    clientContactId: cleanRecordId(raw.clientContactId),
    sourceAssetId: clean(raw.sourceAssetId, 140) || null,
    thumbnailAssetId: clean(raw.thumbnailAssetId, 140) || null,
    postType: clean(raw.postType, 80) || "auto",
    timezone: validTimezone(raw.timezone),
    scheduledFor: dateOrNull(raw.scheduledFor),
    approvalId: clean(raw.approvalId, 140) || null,
    approvedTargets: normalizeTargets(raw.approvedTargets, channels),
    approvedAt: dateOrNull(raw.approvedAt),
    approvedBy: clean(raw.approvedBy, 140) || null,
    dispatchClaimId: clean(raw.dispatchClaimId, 140) || null,
    dispatchClaimedAt: dateOrNull(raw.dispatchClaimedAt),
    dispatchClaimedBy: clean(raw.dispatchClaimedBy, 140) || null,
    blockedReason: clean(raw.blockedReason, 400) || null,
    remediation: clean(raw.remediation, 600) || null,
    providerEventIds: [...new Set((Array.isArray(raw.providerEventIds) ? raw.providerEventIds : []).map((value) => clean(value, 180)).filter(Boolean))].slice(-500),
    externalSent: Boolean(raw.externalSent) || (Array.isArray(raw.channelResults) && raw.channelResults.some((row) => row?.status === "published")),
    createdAt: dateOrNull(raw.createdAt) || now,
    updatedAt: dateOrNull(raw.updatedAt) || now,
    createdBy: clean(raw.createdBy, 140) || "system",
  };
}
function hasActiveObligation(publication: ContentPublication) {
  if (publication.blockedReason === "external_outcome_unknown" || publication.channelResults.some((row) => row.status === "submitted")) return true;
  if (["published", "partial", "failed", "cancelled", "manual_record"].includes(publication.status)) return false;
  return Boolean(publication.dispatchClaimId) || publication.status === "publishing"
    || Boolean(publication.approvalId && ["scheduled", "approval_required"].includes(publication.status));
}
function retainPublications(publications: ContentPublication[]) {
  let historicalCount = 0;
  // An approved schedule or unresolved outbound request is a durable obligation,
  // regardless of age or queue size. Only other records share the history cap.
  return publications.filter((publication) => hasActiveObligation(publication) || historicalCount++ < 2_000);
}
async function readDocument(tenantId: string, root?: string): Promise<PublicationDocument> {
  const tenant = safeTenant(tenantId);
  try {
    const parsed = JSON.parse(await readFile(pathFor(tenant, root), "utf8")) as Partial<PublicationDocument>;
    return {
      schemaVersion: 1,
      tenantId: tenant,
      publications: Array.isArray(parsed.publications)
        ? retainPublications(parsed.publications.map((record) => normalize(record, tenant)))
        : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, tenantId: tenant, publications: [] };
    throw error;
  }
}
function processIsGone(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

// A second server process must not claim the same outbound post. Never steal a
// live or unreadable lock. The reaper gate prevents competing stale-lock removals
// from accidentally removing the next writer's lock.
async function reapDeadWriter(lockPath: string) {
  let gate;
  try { gate = await open(`${lockPath}.reap`, "wx"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return; throw error; }
  try {
    const owner = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: number };
    if (Number.isInteger(owner.pid) && owner.pid! > 0 && processIsGone(owner.pid!)) await unlink(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  } finally {
    await gate.close();
    await unlink(`${lockPath}.reap`).catch(() => undefined);
  }
}

async function acquireDocumentLock(target: string) {
  const lockPath = `${target}.lock`;
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      const handle = await open(lockPath, "wx");
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(lockPath).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(lockPath); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await reapDeadWriter(lockPath);
      if (Date.now() >= deadline) throw new Error("publication_store_busy");
      await delay(20);
    }
  }
}

async function mutate<T>(tenantId: string, operation: (document: PublicationDocument) => T, root?: string) {
  const key = pathFor(tenantId, root).toLowerCase();
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    const target = pathFor(tenantId, root);
    await mkdir(dirname(target), { recursive: true });
    const release = await acquireDocumentLock(target);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const document = await readDocument(tenantId, root);
      const result = operation(document);
      document.publications = retainPublications(document.publications);
      const output = await open(temporary, "wx");
      try {
        await output.writeFile(`${JSON.stringify(document, null, 2)}\n`, "utf8");
        await output.sync();
      } finally { await output.close(); }
      await rename(temporary, target);
      return result;
    } finally {
      await unlink(temporary).catch(() => undefined);
      await release();
    }
  });
  locks.set(key, current);
  try { return await current; } finally { if (locks.get(key) === current) locks.delete(key); }
}

export async function listContentPublications(tenantId: string, root?: string) {
  return (await readDocument(tenantId, root)).publications.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function createContentPublication(options: {
  tenantId: string;
  actor: string;
  idempotencyKey: string;
  input: Partial<ContentPublication>;
  root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const key = clean(options.idempotencyKey, 180);
    if (!key) throw new Error("idempotency_key_required");
    const existing = document.publications.find((record) => record.idempotencyKey === key);
    if (existing) return { publication: existing, created: false };
    const now = new Date().toISOString();
    const publication = normalize({
      ...options.input,
      id: randomUUID(),
      tenantId: document.tenantId,
      idempotencyKey: key,
      approvalId: null,
      approvedTargets: {},
      approvedAt: null,
      approvedBy: null,
      dispatchClaimId: null,
      dispatchClaimedAt: null,
      dispatchClaimedBy: null,
      channelResults: undefined,
      providerEventIds: [],
      externalSent: false,
      createdAt: now,
      updatedAt: now,
      createdBy: options.actor,
    }, document.tenantId);
    if (!publication.channels.length) throw new Error("publication_channel_required");
    if (publication.status === "scheduled" && !publication.scheduledFor) throw new Error("valid_schedule_required");
    if (["publishing", "published", "partial"].includes(publication.status)) throw new Error("provider_transition_required");
    document.publications.unshift(publication);
    return { publication, created: true };
  }, options.root);
}

export async function approveContentPublication(options: {
  tenantId: string;
  publicationId: string;
  approvalId: string;
  actor: string;
  approvedTargets?: Record<string, string>;
  now?: string;
  root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (["published", "partial", "cancelled"].includes(publication.status)) throw new Error("publication_terminal");
    if (publication.dispatchClaimId || publication.status === "publishing" || publication.channelResults.some((row) => row.status !== "pending")) {
      throw new Error("publication_dispatch_already_claimed");
    }
    const approvalId = clean(options.approvalId, 140);
    if (!approvalId) throw new Error("approval_id_required");
    publication.approvalId = approvalId;
    publication.approvedTargets = normalizeTargets(options.approvedTargets, publication.channels);
    const approvedAt = dateOrNull(options.now) || new Date().toISOString();
    publication.approvedAt = approvedAt;
    publication.approvedBy = clean(options.actor, 140) || "system";
    publication.status = publication.scheduledFor && Date.parse(publication.scheduledFor) > Date.parse(approvedAt) ? "scheduled" : "approval_required";
    publication.blockedReason = null;
    publication.remediation = null;
    publication.updatedAt = approvedAt;
    return publication;
  }, options.root);
}

export async function claimContentPublicationDispatch(options: {
  tenantId: string; publicationId: string; actor?: string; claimId?: string; now?: string; root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    const declined = (reason: string) => ({ claimed: false, publication, reason });
    if (publication.dispatchClaimId || publication.status === "publishing" || publication.channelResults.some((row) => row.status !== "pending")) return declined("already_claimed");
    if (["published", "partial", "failed", "cancelled", "manual_record"].includes(publication.status)) return declined("terminal");
    if (!publication.approvalId || !publication.approvedAt) return declined("approval_required");
    if (!["scheduled", "approval_required"].includes(publication.status)) return declined("not_dispatchable");
    const claimedAt = dateOrNull(options.now) || new Date().toISOString();
    if (publication.scheduledFor && Date.parse(publication.scheduledFor) > Date.parse(claimedAt)) return declined("not_due");
    publication.dispatchClaimId = clean(options.claimId, 140) || randomUUID();
    publication.dispatchClaimedAt = claimedAt;
    publication.dispatchClaimedBy = clean(options.actor, 140) || "system";
    publication.status = "publishing";
    publication.blockedReason = null;
    publication.remediation = null;
    publication.updatedAt = claimedAt;
    return { claimed: true, publication, reason: null };
  }, options.root);
}

// Enumeration never approves old planner records. A worker must still atomically
// claim each returned item immediately before contacting a provider.
export async function listApprovedDueContentPublications(options: { now?: string; limit?: number; root?: string } = {}) {
  const at = Date.parse(dateOrNull(options.now) || new Date().toISOString());
  const limit = Math.min(200, Math.max(1, Math.floor(options.limit || 25)));
  const base = storageRoot(options.root);
  let entries;
  try { entries = await readdir(base, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const due: ContentPublication[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const tenant = entry.name.slice(0, -5);
    if (safeTenant(tenant) !== tenant) continue;
    const document = await readDocument(tenant, options.root);
    due.push(...document.publications.filter((publication) => publication.status === "scheduled"
      && publication.approvalId && publication.approvedAt && publication.scheduledFor
      && Date.parse(publication.scheduledFor) <= at && !publication.dispatchClaimId
      && publication.channelResults.every((row) => row.status === "pending")));
  }
  return due.sort((left, right) => Date.parse(left.scheduledFor!) - Date.parse(right.scheduledFor!)).slice(0, limit);
}

export async function markContentPublicationDispatchUncertain(options: {
  tenantId: string; publicationId: string; claimId?: string; reason?: string; root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (!publication.dispatchClaimId) throw new Error("publication_dispatch_not_claimed");
    if (options.claimId && options.claimId !== publication.dispatchClaimId) throw new Error("dispatch_claim_mismatch");
    if (["published", "partial", "failed"].includes(publication.status)) return publication;
    publication.status = "publishing";
    publication.blockedReason = "external_outcome_unknown";
    publication.remediation = clean(options.reason, 400) || "The provider outcome is unknown. Reconcile the existing submission before attempting another post; automatic retry is disabled.";
    publication.updatedAt = new Date().toISOString();
    return publication;
  }, options.root);
}

function updatePublicationOutcome(publication: ContentPublication) {
  const publishedCount = publication.channelResults.filter((row) => row.status === "published").length;
  publication.externalSent = publication.externalSent || publishedCount > 0;
  if (publication.channelResults.every((row) => !["pending", "submitted"].includes(row.status))) {
    publication.status = publishedCount === publication.channelResults.length ? "published" : publishedCount ? "partial" : "failed";
    publication.blockedReason = null;
    publication.remediation = null;
  }
}

export async function blockContentPublication(options: {
  tenantId: string;
  publicationId: string;
  approvalId: string;
  reason: string;
  remediation: string;
  root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (["published", "partial", "cancelled"].includes(publication.status)) throw new Error("publication_terminal");
    if (publication.status === "failed" && publication.dispatchClaimId) return publication;
    if (publication.dispatchClaimId || publication.channelResults.some((row) => ["submitted", "published"].includes(row.status))) {
      publication.status = "publishing";
      publication.blockedReason = "external_outcome_unknown";
      publication.remediation = "A dispatch was already claimed. Reconcile the existing submission before another attempt; automatic retry is disabled.";
      publication.updatedAt = new Date().toISOString();
      return publication;
    }
    publication.approvalId = clean(options.approvalId, 140) || publication.approvalId;
    publication.status = "blocked";
    publication.blockedReason = clean(options.reason, 400) || "Social publishing is not configured.";
    publication.remediation = clean(options.remediation, 600) || "Connect and verify a publishing executor, then retry.";
    publication.updatedAt = new Date().toISOString();
    return publication;
  }, options.root);
}

export async function recordPublicationSubmission(options: {
  tenantId: string;
  publicationId: string;
  channel: string;
  accepted: boolean;
  provider?: string;
  submissionReceiptId?: string;
  submittedAt?: string;
  errorCode?: string;
  errorMessage?: string;
  root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (!publication.approvalId) throw new Error("approval_required");
    const channel = clean(options.channel, 80);
    const result = publication.channelResults.find((row) => row.channel === channel);
    if (!result) throw new Error("channel_not_selected");
    const receipt = clean(options.submissionReceiptId, 300);
    if (options.accepted && !receipt) throw new Error("submission_receipt_required");
    if (receipt && result.submissionReceiptId && receipt !== result.submissionReceiptId) throw new Error("submission_receipt_mismatch");
    // A signed platform event can arrive before this HTTP acknowledgment. Never
    // downgrade its final result or replace its platform post receipt.
    if (["published", "failed"].includes(result.status)) {
      if (!options.accepted && result.status === "published") throw new Error("submission_result_conflict");
      if (options.accepted && !result.submissionReceiptId) result.submissionReceiptId = receipt;
      if (!result.provider) result.provider = clean(options.provider, 120) || channel;
      updatePublicationOutcome(publication);
      return publication;
    }
    if (publication.status !== "publishing") throw new Error("publication_not_in_progress");
    if (result.status === "submitted") {
      if (!options.accepted) throw new Error("submission_result_conflict");
      return publication;
    }
    result.provider = clean(options.provider, 120) || channel;
    result.submissionReceiptId = receipt || null;
    result.status = options.accepted ? "submitted" : "failed";
    result.errorCode = options.accepted ? null : clean(options.errorCode, 100) || "provider_rejected";
    result.errorMessage = options.accepted ? null : clean(options.errorMessage, 400) || "The channel rejected the publication request.";
    result.updatedAt = dateOrNull(options.submittedAt) || new Date().toISOString();
    updatePublicationOutcome(publication);
    publication.updatedAt = new Date().toISOString();
    return publication;
  }, options.root);
}

export async function recordPublicationChannelResult(options: {
  tenantId: string;
  publicationId: string;
  actor: string;
  channel: string;
  status: "published" | "failed";
  providerReceiptId?: string;
  publicUrl?: string;
  errorCode?: string;
  errorMessage?: string;
  eventId?: string;
  submissionReceiptId?: string;
  root?: string;
}) {
  return mutate(options.tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === options.publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (!publication.approvalId) throw new Error("approval_required");
    const channel = clean(options.channel, 80);
    if (!publication.channels.includes(channel)) throw new Error("channel_not_selected");
    const receipt = clean(options.providerReceiptId, 200);
    if (options.status === "published" && !receipt) throw new Error("provider_receipt_required");
    const now = new Date().toISOString();
    const result = publication.channelResults.find((row) => row.channel === channel);
    if (!result) throw new Error("channel_not_selected");
    const eventId = clean(options.eventId, 180);
    if (eventId && publication.providerEventIds.includes(eventId)) return publication;
    const submissionReceiptId = clean(options.submissionReceiptId, 300);
    if (submissionReceiptId && result.submissionReceiptId && submissionReceiptId !== result.submissionReceiptId) {
      throw new Error("submission_receipt_mismatch");
    }
    if (result.status !== "submitted" && result.status !== "pending") {
      if (result.status !== options.status || result.providerReceiptId !== (receipt || null)) throw new Error("channel_result_already_final");
      if (eventId) publication.providerEventIds = [...publication.providerEventIds, eventId].slice(-500);
      return publication;
    }
    if (publication.status !== "publishing") throw new Error("publication_not_in_progress");
    if (submissionReceiptId) result.submissionReceiptId = submissionReceiptId;
    result.status = options.status;
    result.providerReceiptId = receipt || null;
    result.publicUrl = clean(options.publicUrl, 1_000) || null;
    result.errorCode = options.status === "failed" ? clean(options.errorCode, 100) || "provider_failed" : null;
    result.errorMessage = options.status === "failed" ? clean(options.errorMessage, 400) || "Channel publish failed." : null;
    result.updatedAt = now;
    if (eventId) publication.providerEventIds = [...publication.providerEventIds, eventId].slice(-500);
    updatePublicationOutcome(publication);
    publication.updatedAt = now;
    return publication;
  }, options.root);
}

export async function cancelContentPublication(tenantId: string, publicationId: string, root?: string) {
  return mutate(tenantId, (document) => {
    const publication = document.publications.find((record) => record.id === publicationId);
    if (!publication) throw new Error("publication_not_found");
    if (publication.externalSent || publication.dispatchClaimId || publication.status === "publishing"
      || publication.channelResults.some((row) => ["submitted", "published"].includes(row.status))) {
      throw new Error("published_content_cannot_be_cancelled");
    }
    publication.status = "cancelled";
    publication.updatedAt = new Date().toISOString();
    return publication;
  }, root);
}
