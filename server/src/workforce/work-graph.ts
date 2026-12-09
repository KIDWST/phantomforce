import { createHash, randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ActionSchema, type ActionPolicy, type ActionType } from "@phantomforce/contracts";
import { prisma } from "../access/prisma-runtime.js";
import { getEmailDeliveryConnectorStatus, submitEmailDelivery, type EmailProviderEvent } from "../connectors/email-delivery-connector.js";
import { assertHostedIntakeSourceProof } from "../business-workspaces/workspace-intake-store.js";
import { graphChecksum, graphDigest, validateWorkGraph, assertWorkGraphCapacity, workGraphError, workGraphTenant, HostedFollowupMetadataSchema, HostedIntakeTaskStatusMetadataSchema, OrdinaryTaskManualStatusSchema, ordinaryTaskStatusPayloadDigest, ordinaryTaskStatusSummary, WORK_GRAPH_LIMITS, type HostedIntakeRecipeBinding } from "./work-graph-schema.js";
import { graphHead, withWorkGraphGate, publishWorkGraph, recoverHostedIntakeGraph, type HostedIntakeGraphRecoveryPlan } from "./work-graph-storage.js";
import { assertWorkforceRecoveryLease, type WorkforceRecoveryLease } from "./workforce-recovery-lease.js";
import type { z } from "zod";

export type WorkGraphAuthority = { admit?: () => Promise<void>; assertCurrent?: () => void };
function captureInput<T extends WorkGraphAuthority>(input: T): T { const { admit, assertCurrent, ...plain } = input; return { ...structuredClone(plain), ...(admit ? { admit } : {}), ...(assertCurrent ? { assertCurrent } : {}) } as T; }
function authority(input: WorkGraphAuthority = {}) { const admit = input.admit || (async () => {}), assertCurrent = input.assertCurrent || (() => {}); return { admit: async () => { await admit(); assertCurrent(); }, assertCurrent }; }
type HostedFollowupMetadata = z.infer<typeof HostedFollowupMetadataSchema>;
type HostedIntakeTaskStatusMetadata = z.infer<typeof HostedIntakeTaskStatusMetadataSchema>;
type OrdinaryTaskManualStatus = z.infer<typeof OrdinaryTaskManualStatusSchema>;

export type WorkGraphStatus =
  | "awaiting_approval"
  | "executing"
  | "verified_complete"
  | "blocked"
  | "failed"
  | "rejected";

export type WorkGraphReceipt = {
  id: string;
  actionId: string;
  correlationId: string;
  outcome: "verified_complete" | "blocked" | "failed";
  summary: string;
  artifactType: string | null;
  artifactId: string | null;
  verifiedAt: string | null;
  blockedReason: string | null;
  remediation: string | null;
  providerReceipt?: {
    provider: "gmail" | "outlook" | "other";
    messageId: string;
    threadId: string | null;
    deliveryStatus: "submitted" | "delivered" | "bounced" | "replied";
    submittedAt: string;
    lastEventAt: string;
    replyCount: number;
    events: Array<{
      eventId: string;
      eventType: "delivered" | "bounced" | "replied";
      occurredAt: string;
      sequence: number;
      replyPreview: string | null;
    }>;
  };
  createdAt: string;
};

export type WorkGraphAction = {
  id: string;
  tenantId: string;
  type: ActionType;
  payload: Record<string, unknown>;
  policy: ActionPolicy;
  status: WorkGraphStatus;
  proposedBy: "ai" | "user" | "system";
  proposedByActor: string;
  rationale: string;
  idempotencyKey: string;
  correlationId: string;
  approval: {
    required: boolean;
    status: "not_required" | "pending" | "approved" | "rejected";
    decidedBy: string | null;
    decidedAt: string | null;
    note: string | null;
  };
  receipt: WorkGraphReceipt | null;
  createdAt: string;
  updatedAt: string;
  metadata?: { hostedIntakeFollowup?: HostedFollowupMetadata; hostedIntakeTaskStatus?: HostedIntakeTaskStatusMetadata; [key: string]: unknown };
};

export type WorkGraphTask = {
  id: string;
  actionId: string;
  title: string;
  status: "open" | "done";
  manualStatus?: OrdinaryTaskManualStatus;
  version?: number;
  updatedAt?: string;
  dueAt: string | null;
  priority: "low" | "medium" | "high";
  project: string | null;
  createdAt: string;
};

export type WorkGraphNote = {
  id: string;
  actionId: string;
  title: string;
  body: string;
  tags: string[];
  createdAt: string;
};

export type WorkGraphContact = {
  id: string;
  actionId: string;
  name: string;
  email: string | null;
  phone: string | null;
  organization: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WorkGraphDraft = {
  id: string;
  actionId: string;
  kind: "email" | "calendar";
  title: string;
  payload: Record<string, unknown>;
  status: "draft";
  createdAt: string;
};

export type WorkGraphAuditEvent = {
  id: string;
  tenantId: string;
  actor: string;
  actionId: string;
  correlationId: string;
  eventType: "proposed" | "approved" | "rejected" | "executing" | "verified_complete" | "blocked" | "failed";
  summary: string;
  prevHash: string | null;
  hash: string;
  createdAt: string;
};

export type WorkGraphDocument = {
  schemaVersion: 1;
  tenantId: string;
  version: number;
  actions: WorkGraphAction[];
  tasks: WorkGraphTask[];
  notes: WorkGraphNote[];
  contacts: WorkGraphContact[];
  drafts: WorkGraphDraft[];
  audit: WorkGraphAuditEvent[];
  updatedAt: string;
  updatedBy: string;
  checksum: string;
};

export type WorkGraphFocus = {
  kind: "approval" | "blocked" | "task" | "clear";
  urgency: "now" | "today" | "monitoring";
  title: string;
  detail: string;
  why: string;
  evidence: string;
  actionLabel: string | null;
  actionId: string | null;
  taskId: string | null;
  route: "approvals" | "settings" | "workforce" | null;
  settingsTarget: "connections" | null;
  canExecute: boolean;
};

const moduleDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(moduleDir, "../../..");
const defaultRoot = resolve(repoRoot, "server/.local/work-graph");

const now = () => new Date().toISOString();

function safeTenantId(value: string) {
  return workGraphTenant(value);
}

function cleanText(value: unknown, max = 240) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function cleanBody(value: unknown, max = 12_000) {
  return typeof value === "string" ? value.replace(/\r\n/g, "\n").trim().slice(0, max) : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return structuredClone(value) as Record<string, unknown>;
}

function checksum(document: Omit<WorkGraphDocument, "checksum">) {
  return graphChecksum(document);
}

function withChecksum(document: Omit<WorkGraphDocument, "checksum">): WorkGraphDocument {
  return { ...document, checksum: checksum(document) };
}

export function workGraphRoot(override?: string) {
  return resolve(override || process.env.PHANTOMFORCE_WORK_GRAPH_DIR || defaultRoot);
}

const issuedViews = new WeakMap<object, { tenantId: string; root: string; signature: string; valueDigest: string; access: ReturnType<typeof authority> }>();
function issue<T>(value: T, tenantId: string, root: string, signature: string, access: ReturnType<typeof authority>): T {
  if (value && typeof value === "object") { issuedViews.set(value as object, { tenantId, root, signature, valueDigest: graphDigest(value), access }); }
  return value;
}
function copyWitness<T extends object>(source: object, value: T): T { const witness = issuedViews.get(source); if (witness) issuedViews.set(value, { ...witness, valueDigest: graphDigest(value) }); return value; }
export async function prepareWorkGraphViewFence(view: object) {
  const witness = issuedViews.get(view); if (!witness) workGraphError("AUTHORITY");
  await witness.access.admit(); const started = Date.now(), deadline = performance.now() + 60_000; let highwater = started;
  const guard = { assertCurrent() { const at = Date.now(); witness.access.assertCurrent(); if (at < highwater || performance.now() >= deadline || graphDigest(view) !== witness.valueDigest || graphHead(witness.tenantId, witness.root).signature !== witness.signature) workGraphError("CONFLICT"); highwater = at; } };
  guard.assertCurrent(); return guard;
}

export function defaultWorkGraphDocument(tenantId: string, actor = "system"): WorkGraphDocument {
  const createdAt = now();
  return withChecksum({
    schemaVersion: 1,
    tenantId: safeTenantId(tenantId),
    version: 1,
    actions: [],
    tasks: [],
    notes: [],
    contacts: [],
    drafts: [],
    audit: [],
    updatedAt: createdAt,
    updatedBy: cleanText(actor, 120) || "system",
  });
}

export async function readWorkGraphDocument(tenantId: string, root?: string, options: WorkGraphAuthority = {}): Promise<WorkGraphDocument | null> {
  tenantId = safeTenantId(tenantId); const base = workGraphRoot(root), access = authority(options); await access.admit(); const head = graphHead(tenantId, base); await access.admit();
  if (graphHead(tenantId, base).signature !== head.signature) workGraphError("CONFLICT"); return issue(head.document, tenantId, base, head.signature, access);
}

export async function getWorkGraphDocument(tenantId: string, actor = "system", root?: string, options: WorkGraphAuthority = {}) {
  tenantId = safeTenantId(tenantId); const base = workGraphRoot(root), access = authority(options); await access.admit(); const head = graphHead(tenantId, base); await access.admit();
  if (graphHead(tenantId, base).signature !== head.signature) workGraphError("CONFLICT"); return issue(head.document ?? defaultWorkGraphDocument(tenantId, actor), tenantId, base, head.signature, access);
}

function appendAudit(
  document: WorkGraphDocument,
  input: Omit<WorkGraphAuditEvent, "id" | "tenantId" | "prevHash" | "hash" | "createdAt">,
) {
  const createdAt = now();
  const prevHash = document.audit.at(-1)?.hash ?? null;
  const body = {
    tenantId: document.tenantId,
    actor: cleanText(input.actor, 120) || "system",
    actionId: input.actionId,
    correlationId: input.correlationId,
    eventType: input.eventType,
    summary: cleanText(input.summary, 500),
    prevHash,
    createdAt,
  };
  const event: WorkGraphAuditEvent = {
    id: randomUUID(),
    ...body,
    hash: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
  };
  document.audit.push(event);
  return event;
}

async function mutateDocument<T>(
  tenantId: string,
  actor: string,
  operation: (document: WorkGraphDocument) => Promise<T> | T,
  root?: string,
  options: WorkGraphAuthority = {},
  recipe?: HostedIntakeRecipeBinding,
) {
  tenantId = safeTenantId(tenantId); const base = workGraphRoot(root), access = authority(options);
  await access.admit();
  return withWorkGraphGate(tenantId, base, async gate => {
    await access.admit(); const before = graphHead(tenantId, base), current = before.document ?? defaultWorkGraphDocument(tenantId, actor), previousValue = graphDigest(current);
    const result = await operation(current);
    const changed = !before.document || graphDigest(current) !== previousValue;
    const updated = withChecksum({
      ...current,
      ...(changed ? { version: current.version + 1, updatedAt: now(), updatedBy: cleanText(actor, 120) || "system" } : {}),
    });
    assertWorkGraphCapacity(updated); validateWorkGraph(updated, tenantId);
    let head = before;
    if (changed) head = await publishWorkGraph({ gate, tenantId, root: base, expectedHead: before.signature, document: updated, ...access });
    else { await access.admit(); if (graphHead(tenantId, base).signature !== before.signature) workGraphError("CONFLICT"); }
    const returned = { path: resolve(base, tenantId + ".json"), document: head.document!, result };
    issue(returned, tenantId, base, head.signature, access); issue(returned.document, tenantId, base, head.signature, access); issue(result, tenantId, base, head.signature, access);
    if (result && typeof result === "object" && "action" in result) issue((result as { action: object }).action, tenantId, base, head.signature, access);
    return returned;
  }, recipe);
}

function verifiedReceipt(action: WorkGraphAction, summary: string, artifactType: string, artifactId: string): WorkGraphReceipt {
  const createdAt = now();
  return {
    id: randomUUID(),
    actionId: action.id,
    correlationId: action.correlationId,
    outcome: "verified_complete",
    summary,
    artifactType,
    artifactId,
    verifiedAt: createdAt,
    blockedReason: null,
    remediation: null,
    createdAt,
  };
}

async function currentTemplateEmailRecipient(action: WorkGraphAction): Promise<boolean> {
  const { crmContactId, to, draftId } = action.payload;
  if (action.tenantId !== "client-chicagoshots" || !prisma || draftId || typeof crmContactId !== "string" || !Array.isArray(to) || to.length !== 1) return false;
  const contact = await prisma.contact.findFirst({ where: { id: crmContactId, orgId: action.tenantId }, select: { email: true, tags: true } }).catch(() => null);
  const permission = contact?.tags.filter(tag => tag.startsWith("consent:"));
  return Boolean(contact?.email && contact.email === to[0] && permission?.length === 1 && permission[0] === "consent:opt-in");
}

function blockedReceipt(action: WorkGraphAction, reason: string, remediation: string): WorkGraphReceipt {
  return {
    id: randomUUID(),
    actionId: action.id,
    correlationId: action.correlationId,
    outcome: "blocked",
    summary: `Blocked: ${reason}`,
    artifactType: null,
    artifactId: null,
    verifiedAt: null,
    blockedReason: reason,
    remediation,
    createdAt: now(),
  };
}

async function executeAction(document: WorkGraphDocument, action: WorkGraphAction, actor: string, admit: () => Promise<void> = async () => {}) {
  if (document.audit.length + 2 > WORK_GRAPH_LIMITS.audit) workGraphError("CAPACITY");
  // An approved legacy email still needs room for its bounded provider receipt
  // BEFORE requesting delivery. Internal recipes never enter this branch.
  if (action.type === "email.send" && Buffer.byteLength(JSON.stringify(document, null, 2) + "\n") + 32768 > WORK_GRAPH_LIMITS.bytes) workGraphError("CAPACITY");
  action.status = "executing";
  action.updatedAt = now();
  appendAudit(document, {
    actor,
    actionId: action.id,
    correlationId: action.correlationId,
    eventType: "executing",
    summary: `Executing ${action.type}.`,
  });

  const payload = action.payload;
  if (action.type === "task.create") {
    const task: WorkGraphTask = {
      id: randomUUID(),
      actionId: action.id,
      title: cleanText(payload.title, 300),
      status: "open",
      dueAt: cleanText(payload.due, 80) || null,
      priority: payload.priority === "low" || payload.priority === "high" ? payload.priority : "medium",
      project: cleanText(payload.project, 180) || null,
      createdAt: now(),
    };
    document.tasks.unshift(task);
    const verified = document.tasks.some((candidate) => candidate.id === task.id && candidate.actionId === action.id);
    if (!verified) throw new Error("Task write could not be verified.");
    action.receipt = verifiedReceipt(action, `Created and verified task: ${task.title}`, "task", task.id);
  } else if (action.type === "note.create") {
    const note: WorkGraphNote = {
      id: randomUUID(),
      actionId: action.id,
      title: cleanText(payload.title, 300),
      body: cleanBody(payload.body),
      tags: Array.isArray(payload.tags) ? payload.tags.map((tag) => cleanText(tag, 80)).filter(Boolean).slice(0, 30) : [],
      createdAt: now(),
    };
    document.notes.unshift(note);
    const verified = document.notes.some((candidate) => candidate.id === note.id && candidate.actionId === action.id);
    if (!verified) throw new Error("Note write could not be verified.");
    action.receipt = verifiedReceipt(action, `Created and verified note: ${note.title}`, "note", note.id);
  } else if (action.type === "contact.upsert") {
    const contactId = cleanText(payload.contactId, 80);
    const email = cleanText(payload.email, 320).toLowerCase();
    let contact = document.contacts.find((candidate) => (contactId && candidate.id === contactId) || (email && candidate.email === email));
    if (contact) {
      contact.name = cleanText(payload.name, 240);
      contact.email = email || null;
      contact.phone = cleanText(payload.phone, 80) || null;
      contact.organization = cleanText(payload.organization, 240) || null;
      contact.actionId = action.id;
      contact.updatedAt = now();
    } else {
      contact = {
        id: contactId || randomUUID(),
        actionId: action.id,
        name: cleanText(payload.name, 240),
        email: email || null,
        phone: cleanText(payload.phone, 80) || null,
        organization: cleanText(payload.organization, 240) || null,
        createdAt: now(),
        updatedAt: now(),
      };
      document.contacts.unshift(contact);
    }
    const verified = document.contacts.some((candidate) => candidate.id === contact!.id && candidate.name === contact!.name);
    if (!verified) throw new Error("Contact write could not be verified.");
    action.receipt = verifiedReceipt(action, `Upserted and verified contact: ${contact.name}`, "contact", contact.id);
  } else if (action.type === "email.draft") {
    const draft: WorkGraphDraft = {
      id: randomUUID(),
      actionId: action.id,
      kind: "email",
      title: cleanText(payload.subject, 300),
      payload: {
        to: Array.isArray(payload.to) ? payload.to.map((value) => cleanText(value, 320)).filter(Boolean).slice(0, 50) : [],
        subject: cleanText(payload.subject, 300),
        body: cleanBody(payload.body),
        threadId: cleanText(payload.threadId, 180) || null,
        crmContactId: cleanText(payload.crmContactId, 120) || null,
      },
      status: "draft",
      createdAt: now(),
    };
    document.drafts.unshift(draft);
    const verified = document.drafts.some((candidate) => candidate.id === draft.id && candidate.actionId === action.id);
    if (!verified) throw new Error("Email draft write could not be verified.");
    action.receipt = verifiedReceipt(action, `Prepared and verified email draft: ${draft.title}`, "email_draft", draft.id);
  } else if (action.type === "calendar.event.propose") {
    const proposal: WorkGraphDraft = {
      id: randomUUID(),
      actionId: action.id,
      kind: "calendar",
      title: cleanText(payload.title, 300),
      payload: {
        title: cleanText(payload.title, 300),
        start: cleanText(payload.start, 80),
        end: cleanText(payload.end, 80),
        attendees: Array.isArray(payload.attendees) ? payload.attendees.map((value) => cleanText(value, 320)).filter(Boolean).slice(0, 100) : [],
        description: cleanBody(payload.description, 4_000),
      },
      status: "draft",
      createdAt: now(),
    };
    document.drafts.unshift(proposal);
    const verified = document.drafts.some((candidate) => candidate.id === proposal.id && candidate.actionId === action.id);
    if (!verified) throw new Error("Calendar proposal write could not be verified.");
    action.receipt = verifiedReceipt(action, `Prepared and verified calendar proposal: ${proposal.title}`, "calendar_proposal", proposal.id);
  } else if (action.type === "intake.review") {
    const meta = action.metadata?.hostedIntakeFollowup; if (!meta || meta.step !== "review") workGraphError("SCOPE");
    const note: WorkGraphNote = { id: randomUUID(), actionId: action.id, title: "Hosted intake follow-up reviewed", body: "Internal follow-up reviewed. No external action was performed.", tags: ["hosted-intake", "reviewed"], createdAt: now() };
    document.notes.unshift(note); action.receipt = verifiedReceipt(action, "Saved the reviewed internal outcome. Nothing was sent or published.", "note", note.id);
  } else if (action.type === "email.send") {
    const connector = getEmailDeliveryConnectorStatus();
    if (action.idempotencyKey.startsWith("template-email:") && !await currentTemplateEmailRecipient(action)) {
      action.receipt = blockedReceipt(action, "Could not verify the template recipient's current address and consent.", "Review the contact’s email and permission in CRM before approving a new draft.");
    } else if (!connector.sendReady) {
      action.receipt = blockedReceipt(
        action,
        "No verified email delivery connector is active for this organization.",
        `Connect and verify Gmail or Outlook in Connections, then retry this approved action.${connector.reason ? ` Platform owner: ${connector.reason}` : ""}`,
      );
    } else {
      const linkedDraft = cleanText(payload.draftId, 120)
        ? document.drafts.find((draft) => draft.id === cleanText(payload.draftId, 120) && draft.kind === "email")
        : null;
      const deliveryPayload = linkedDraft?.payload || payload;
      await admit();
      const provider = await submitEmailDelivery({
        tenantId: action.tenantId,
        actionId: action.id,
        correlationId: action.correlationId,
        to: Array.isArray(deliveryPayload.to) ? deliveryPayload.to.map((value) => cleanText(value, 320)).filter(Boolean) : [],
        subject: cleanText(deliveryPayload.subject, 300),
        body: cleanBody(deliveryPayload.body, 50_000),
        threadId: cleanText(deliveryPayload.threadId, 300) || null,
        replyToMessageId: cleanText(deliveryPayload.replyToMessageId, 300) || null,
      });
      action.receipt = verifiedReceipt(
        action,
        `${provider.provider} accepted the approved email and returned message receipt ${provider.messageId}.`,
        "provider_email_message",
        provider.messageId,
      );
      action.receipt.verifiedAt = provider.submittedAt;
      action.receipt.providerReceipt = {
        provider: provider.provider,
        messageId: provider.messageId,
        threadId: provider.threadId,
        deliveryStatus: "submitted",
        submittedAt: provider.submittedAt,
        lastEventAt: provider.submittedAt,
        replyCount: 0,
        events: [],
      };
    }
  } else if (action.policy.surface === "external") {
    const reason = action.type === "calendar.event.commit"
        ? "No verified calendar write connector is active for this organization."
        : `No verified external executor is active for ${action.type}.`;
    const remediation = action.type === "calendar.event.commit"
        ? "Connect and verify a calendar account in Connections, then retry this approved action."
        : "Connect and verify the required provider, then retry the action.";
    action.receipt = blockedReceipt(action, reason, remediation);
  } else {
    action.receipt = blockedReceipt(
      action,
      `${action.type} does not yet have a verified internal executor.`,
      "Use a supported internal action or add a tested executor before retrying.",
    );
  }

  action.status = action.receipt.outcome;
  action.updatedAt = now();
  appendAudit(document, {
    actor,
    actionId: action.id,
    correlationId: action.correlationId,
    eventType: action.receipt.outcome,
    summary: action.receipt.summary,
  });
  return action;
}

export async function proposeWorkAction(options: {
  tenantId: string;
  actor: string;
  action: unknown;
  idempotencyKey: string;
  correlationId?: string;
  root?: string;
} & WorkGraphAuthority) {
  options = captureInput(options);
  const parsed = ActionSchema.safeParse(options.action);
  if (!parsed.success) throw new Error(`Invalid action: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  if (["intake.review", "intake.task.status"].includes(parsed.data.type)) workGraphError("AUTHORITY");
  const idempotencyKey = cleanText(options.idempotencyKey, 180);
  if (!idempotencyKey || idempotencyKey !== options.idempotencyKey) throw new Error("An exact bounded idempotency key is required.");
  return mutateDocument(options.tenantId, options.actor, async (document) => {
    const existing = document.actions.find((candidate) => candidate.idempotencyKey === idempotencyKey && candidate.type === parsed.data.type);
    if (existing) { if (graphDigest({ payload: existing.payload, policy: existing.policy }) !== graphDigest({ payload: parsed.data.payload, policy: parsed.data.policy })) workGraphError("CONFLICT"); return { action: existing, replayed: true }; }
    const createdAt = now();
    const action: WorkGraphAction = {
      id: parsed.data.id || randomUUID(),
      tenantId: document.tenantId,
      type: parsed.data.type,
      payload: asRecord(parsed.data.payload),
      policy: parsed.data.policy,
      status: parsed.data.policy.requiresApproval ? "awaiting_approval" : "executing",
      proposedBy: parsed.data.proposedBy,
      proposedByActor: cleanText(options.actor, 120) || "system",
      rationale: cleanBody(parsed.data.rationale, 2_000),
      idempotencyKey,
      correlationId: cleanText(options.correlationId, 180) || randomUUID(),
      approval: {
        required: parsed.data.policy.requiresApproval,
        status: parsed.data.policy.requiresApproval ? "pending" : "not_required",
        decidedBy: null,
        decidedAt: null,
        note: null,
      },
      receipt: null,
      createdAt,
      updatedAt: createdAt,
    };
    document.actions.unshift(action);
    appendAudit(document, {
      actor: options.actor,
      actionId: action.id,
      correlationId: action.correlationId,
      eventType: "proposed",
      summary: `Proposed ${action.type}; approval ${action.approval.required ? "required" : "not required"}.`,
    });
    if (!action.approval.required) await executeAction(document, action, options.actor, authority(options).admit);
    return { action, replayed: false };
  }, options.root, options);
}

export async function decideWorkAction(options: {
  tenantId: string;
  actionId: string;
  actor: string;
  decision: "approve" | "reject";
  note?: string;
  root?: string;
  expectedHostedSource?: { formId: string; submissionId: string; sourceDigest: string };
} & WorkGraphAuthority) {
  options = captureInput(options);
  return mutateDocument(options.tenantId, options.actor, async (document) => {
    const action = document.actions.find((candidate) => candidate.id === options.actionId);
    if (!action) throw new Error("Work action not found for this organization.");
    if (action.type === "intake.review") {
      if (typeof options.admit !== "function" || typeof options.assertCurrent !== "function" || !options.expectedHostedSource) workGraphError("AUTHORITY");
      const meta = action.metadata?.hostedIntakeFollowup, expected = options.expectedHostedSource;
      if (!meta || meta.formId !== expected.formId || meta.submissionId !== expected.submissionId || meta.sourceDigest !== expected.sourceDigest) workGraphError("CONFLICT");
    }
    if (!action.approval.required) return { action, replayed: true };
    if (action.approval.status !== "pending") return { action, replayed: true };
    action.approval.status = options.decision === "approve" ? "approved" : "rejected";
    action.approval.decidedBy = cleanText(options.actor, 120) || "owner";
    action.approval.decidedAt = now();
    action.approval.note = cleanBody(options.note, 1_200) || null;
    action.updatedAt = now();
    if (options.decision === "reject") {
      action.status = "rejected";
      appendAudit(document, {
        actor: options.actor,
        actionId: action.id,
        correlationId: action.correlationId,
        eventType: "rejected",
        summary: `Rejected ${action.type}; nothing executed.`,
      });
      return { action, replayed: false };
    }
    appendAudit(document, {
      actor: options.actor,
      actionId: action.id,
      correlationId: action.correlationId,
      eventType: "approved",
      summary: `Approved ${action.type}.`,
    });
    try {
      await executeAction(document, action, options.actor, authority(options).admit);
    } catch (error) {
      if (/^(?:WORK_GRAPH_|WORKFORCE_|INTAKE_|CUSTOMIZATION_)/u.test(String((error as { code?: string }).code || ""))) throw error;
      const message = error instanceof Error ? error.message : "Execution failed without a usable error.";
      action.status = "failed";
      action.receipt = {
        id: randomUUID(),
        actionId: action.id,
        correlationId: action.correlationId,
        outcome: "failed",
        summary: `Failed: ${message}`,
        artifactType: null,
        artifactId: null,
        verifiedAt: null,
        blockedReason: null,
        remediation: "Review the failure, correct the input or service, and retry with a new idempotency key.",
        createdAt: now(),
      };
      appendAudit(document, {
        actor: options.actor,
        actionId: action.id,
        correlationId: action.correlationId,
        eventType: "failed",
        summary: action.receipt.summary,
      });
    }
    return { action, replayed: false };
  }, options.root, options);
}

export async function decideAllSafeWorkActions(options: {
  tenantId: string;
  actor: string;
  root?: string;
} & WorkGraphAuthority) {
  options = captureInput(options);
  return mutateDocument(options.tenantId, options.actor, async (document) => {
    const candidates = document.actions.filter((action) => action.status === "awaiting_approval" && action.policy.surface === "internal" && action.type !== "intake.review").slice(0, 25);
    const completed: WorkGraphAction[] = [];
    for (const action of candidates) {
      action.approval.status = "approved";
      action.approval.decidedBy = cleanText(options.actor, 120) || "owner";
      action.approval.decidedAt = now();
      action.updatedAt = now();
      appendAudit(document, {
        actor: options.actor,
        actionId: action.id,
        correlationId: action.correlationId,
        eventType: "approved",
        summary: `Approved ${action.type} in safe bulk decision.`,
      });
      await executeAction(document, action, options.actor, authority(options).admit);
      completed.push(action);
    }
    return { completed, skippedExternal: document.actions.filter((action) => action.status === "awaiting_approval" && action.policy.surface === "external").length };
  }, options.root, options);
}

export async function recordWorkGraphEmailProviderEvent(options: {
  event: EmailProviderEvent;
  actor?: string;
  root?: string;
} & WorkGraphAuthority) {
  options = captureInput(options);
  const actor = cleanText(options.actor, 120) || `provider:${options.event.provider}`;
  return mutateDocument(options.event.tenantId, actor, (document) => {
    const action = document.actions.find((candidate) => candidate.type === "email.send" && candidate.receipt?.providerReceipt?.messageId === options.event.messageId);
    if (!action?.receipt?.providerReceipt) throw new Error("Email provider message receipt was not found for this organization.");
    const providerReceipt = action.receipt.providerReceipt;
    if (providerReceipt.provider !== options.event.provider) {
      const mismatch = new Error("Email provider event does not match the provider that submitted this message.") as Error & { code?: string };
      mismatch.code = "email_provider_mismatch";
      throw mismatch;
    }
    const existing = providerReceipt.events.find((event) => event.eventId === options.event.eventId);
    if (existing) return { action, event: existing, replayed: true, applied: true };
    const lastSequence = providerReceipt.events.reduce((largest, event) => Math.max(largest, event.sequence), -1);
    if (options.event.sequence <= lastSequence) {
      return { action, event: null, replayed: false, applied: false, reason: "out_of_order" };
    }
    const event = {
      eventId: options.event.eventId,
      eventType: options.event.eventType,
      occurredAt: options.event.occurredAt,
      sequence: options.event.sequence,
      replyPreview: options.event.eventType === "replied" ? cleanBody(options.event.replyPreview, 2_000) || null : null,
    };
    if (providerReceipt.events.length >= 100) workGraphError("CAPACITY");
    providerReceipt.events.push(event);
    providerReceipt.deliveryStatus = options.event.eventType;
    providerReceipt.lastEventAt = options.event.occurredAt;
    if (options.event.threadId) providerReceipt.threadId = options.event.threadId;
    if (options.event.eventType === "replied") providerReceipt.replyCount += 1;
    action.updatedAt = now();
    appendAudit(document, {
      actor,
      actionId: action.id,
      correlationId: action.correlationId,
      eventType: "verified_complete",
      summary: `Verified provider event: ${options.event.eventType} for email message ${options.event.messageId}.`,
    });
    return { action, event, replayed: false, applied: true };
  }, options.root, options);
}

export type OrdinaryTaskDecisionReceipt = { requestId: string; decision: "handle" | "reopen"; receiptId: string; recordedAt: string; revision: number; status: "open" | "done"; externalSend: false };
export type WorkGraphTaskSummary = { id: string; actionId: string; title: string; status: "open" | "done"; revision: number; priority: "low" | "medium" | "high"; dueAt: string | null; project: string | null; createdAt: string; updatedAt: string; origin: "ordinary" | "hosted_intake" | "unavailable"; canManage: boolean; creationReceiptId: string | null; lastDecision: OrdinaryTaskDecisionReceipt | null; intakeFocus?: { kind: "task"; taskId: string; expectedRevision: number } };
export type WorkGraphTaskDetail = WorkGraphTaskSummary & { decisionHistory: OrdinaryTaskDecisionReceipt[] };
function ordinaryTaskDecisionReceipt(entry: OrdinaryTaskManualStatus["decisions"][number]): OrdinaryTaskDecisionReceipt { return { requestId: entry.requestId, decision: entry.decision, receiptId: entry.receiptId, recordedAt: entry.recordedAt, revision: entry.revision, status: entry.status, externalSend: false }; }
function taskOrigin(document: WorkGraphDocument, task: WorkGraphTask): WorkGraphTaskSummary["origin"] {
  const parent = document.actions.find(row => row.id === task.actionId);
  if (parent?.metadata?.hostedIntakeFollowup?.step === "task") return "hosted_intake";
  return parent?.type === "task.create" && parent.status === "verified_complete" && parent.receipt?.artifactType === "task" && parent.receipt.artifactId === task.id && parent.policy.surface === "internal" && parent.policy.requiresApproval === false ? "ordinary" : "unavailable";
}
function taskProjection(document: WorkGraphDocument, task: WorkGraphTask, canManage: boolean, detail: true): WorkGraphTaskDetail;
function taskProjection(document: WorkGraphDocument, task: WorkGraphTask, canManage: boolean, detail?: false): WorkGraphTaskSummary;
function taskProjection(document: WorkGraphDocument, task: WorkGraphTask, canManage: boolean, detail = false): WorkGraphTaskSummary | WorkGraphTaskDetail {
  const parent = document.actions.find(row => row.id === task.actionId), origin = taskOrigin(document, task), entries = task.manualStatus?.decisions || [], last = entries.at(-1);
  return { id: task.id, actionId: task.actionId, title: task.title, status: task.status, revision: task.version ?? 1, priority: task.priority, dueAt: task.dueAt, project: task.project, createdAt: task.createdAt, updatedAt: task.updatedAt || task.createdAt, origin, canManage: canManage && origin === "ordinary", creationReceiptId: parent?.receipt?.id || null, lastDecision: last ? ordinaryTaskDecisionReceipt(last) : null, ...(origin === "hosted_intake" ? { intakeFocus: { kind: "task" as const, taskId: task.id, expectedRevision: task.version ?? 1 } } : {}), ...(detail ? { decisionHistory: entries.map(ordinaryTaskDecisionReceipt) } : {}) };
}
export async function listWorkGraphTasks(input: { tenantId: string; actorId: string; canManage: boolean; status?: "all" | "open" | "done"; root?: string } & WorkGraphAuthority) {
  const fields = captureInput(input); if (!["all", "open", "done"].includes(fields.status || "all") || typeof fields.canManage !== "boolean") workGraphError("INPUT");
  const document = await getWorkGraphDocument(fields.tenantId, fields.actorId, fields.root, fields), tasks = document.tasks.filter(task => !fields.status || fields.status === "all" || task.status === fields.status).slice().sort((a, b) => String(a.dueAt || "9999").localeCompare(String(b.dueAt || "9999")) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(task => taskProjection(document, task, fields.canManage));
  const view = { tenantId: document.tenantId, canManage: fields.canManage, taskLifecycleVersion: 1 as const, document_version: document.version, checksum: document.checksum, generated_at: now(), total: tasks.length, tasks, coverage: { kind: "complete" as const, limit: WORK_GRAPH_LIMITS.artifacts, returned: tasks.length, total: tasks.length } };
  if (Buffer.byteLength(JSON.stringify(view)) > 3 * 1024 * 1024) workGraphError("CAPACITY"); return copyWitness(document, view);
}
export async function getWorkGraphTask(input: { tenantId: string; actorId: string; taskId: string; canManage: boolean; root?: string } & WorkGraphAuthority) {
  const fields = captureInput(input); if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(fields.taskId) || typeof fields.canManage !== "boolean") workGraphError("INPUT");
  const document = await getWorkGraphDocument(fields.tenantId, fields.actorId, fields.root, fields), task = document.tasks.find(row => row.id === fields.taskId); if (!task) throw Object.assign(new Error("Task unavailable."), { code: "WORKFORCE_NOT_FOUND", statusCode: 404 });
  const view = { tenantId: document.tenantId, canManage: fields.canManage, taskLifecycleVersion: 1 as const, document_version: document.version, checksum: document.checksum, generated_at: now(), task: taskProjection(document, task, fields.canManage, true) };
  if (Buffer.byteLength(JSON.stringify(view)) > 3 * 1024 * 1024) workGraphError("CAPACITY"); return copyWitness(document, view);
}
export type OrdinaryTaskDecisionInput = { tenantId: string; actorId: string; taskId: string; decision: "handle" | "reopen"; expectedRevision: number; requestId: string; root?: string; admit: () => Promise<void>; assertCurrent: () => void };
export async function decideOrdinaryWorkGraphTask(input: OrdinaryTaskDecisionInput) {
  const fields = captureInput(input);
  if (typeof fields.admit !== "function" || typeof fields.assertCurrent !== "function" || typeof fields.actorId !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(fields.actorId)) workGraphError("AUTHORITY");
  if (!/^[A-Za-z0-9_-]{43}$/u.test(fields.requestId) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(fields.taskId) || !["handle", "reopen"].includes(fields.decision) || !Number.isSafeInteger(fields.expectedRevision) || fields.expectedRevision < 1 || fields.expectedRevision >= Number.MAX_SAFE_INTEGER) workGraphError("INPUT");
  const saved = await mutateDocument(fields.tenantId, fields.actorId, document => {
    fields.assertCurrent(); const task = document.tasks.find(row => row.id === fields.taskId); if (!task || taskOrigin(document, task) !== "ordinary") workGraphError("AUTHORITY");
    const payloadDigest = ordinaryTaskStatusPayloadDigest(document.tenantId, task.id, fields.actorId, fields.requestId, fields.decision, fields.expectedRevision), existing = document.tasks.flatMap(row => row.manualStatus?.decisions || []).find(row => row.requestId === fields.requestId);
    if (existing) { if (existing.payloadDigest !== payloadDigest || existing.actorId !== fields.actorId || existing.taskId !== task.id) workGraphError("CONFLICT"); return { tenantId: document.tenantId, taskLifecycleVersion: 1 as const, task: taskProjection(document, task, true, true), decision: ordinaryTaskDecisionReceipt(existing), replayed: true, externalSend: false as const }; }
    const revision = task.version ?? 1, status = fields.decision === "handle" ? "done" : "open"; if (revision !== fields.expectedRevision || task.status === status || Date.now() < Date.parse(task.updatedAt || task.createdAt)) workGraphError("CONFLICT");
    const parent = document.actions.find(row => row.id === task.actionId)!;
    const audit = appendAudit(document, { actor: fields.actorId, actionId: parent.id, correlationId: parent.correlationId, eventType: "verified_complete", summary: ordinaryTaskStatusSummary(fields.decision, payloadDigest) });
    const entry: OrdinaryTaskManualStatus["decisions"][number] = { taskId: task.id, actorId: fields.actorId, requestId: fields.requestId, decision: fields.decision, expectedRevision: fields.expectedRevision, previousStatus: task.status, revision: revision + 1, status, recordedAt: audit.createdAt, receiptId: randomUUID(), auditId: audit.id, payloadDigest, externalSend: false };
    const journal = task.manualStatus || { schemaVersion: 1 as const, baseRevision: revision, baseStatus: task.status, decisions: [] };
    task.manualStatus = { ...journal, decisions: [...journal.decisions, entry] }; task.status = status; task.version = revision + 1; task.updatedAt = audit.createdAt;
    return { tenantId: document.tenantId, taskLifecycleVersion: 1 as const, task: taskProjection(document, task, true, true), decision: ordinaryTaskDecisionReceipt(entry), replayed: false, externalSend: false as const };
  }, fields.root, fields);
  return copyWitness(saved, saved.result);
}

export type HostedIntakeTaskDecisionReceipt = { actionId: string; requestId: string; decision: "handle" | "reopen"; taskRevision: number; status: "open" | "done"; recordedAt: string; receiptId: string; externalSend: false };
export type HostedIntakeFollowupRun = Omit<HostedFollowupMetadata, "step" | "recipe"> & { tenantId: string; state: "pending_review" | "approved" | "rejected"; createdAt: string; outcomeReceiptId?: string; taskRevision: number; taskStatus: "open" | "done"; reviewedAt: string | null; outcomeAt: string | null; taskHandledAt: string | null; taskHandledReceiptId: string | null; taskReopenedAt: string | null; taskReopenedReceiptId: string | null; lastTaskDecisionAt: string | null; lastTaskDecisionReceiptId: string | null; taskDecisions: HostedIntakeTaskDecisionReceipt[] };
export type HostedIntakeFollowupInput = { tenantId: string; actorId: string; activationId: string; workflowId: string; definitionDigest: string; formId: string; submissionId: string; sourceDigest: string; sourceProof: object; admit: () => Promise<void>; assertCurrent?: () => void; root?: string };
const followupKey = (tenantId: string, value: Pick<HostedFollowupMetadata, "activationId" | "workflowId" | "formId" | "submissionId">, step: string) => "hosted-intake-followup-v1:" + graphDigest([tenantId, value.activationId, value.workflowId, value.formId, value.submissionId, step]);
function followupRun(document: WorkGraphDocument, action: WorkGraphAction): HostedIntakeFollowupRun {
  const meta = action.metadata!.hostedIntakeFollowup!, review = document.actions.find(row => row.id === meta.reviewActionId)!, task = document.tasks.find(row => row.id === meta.taskId)!;
  const { step: _step, recipe: _recipe, ...fields } = meta;
  const taskDecisions = document.actions.filter(row => row.metadata?.hostedIntakeTaskStatus?.taskId === task.id).sort((a, b) => a.metadata!.hostedIntakeTaskStatus!.revision - b.metadata!.hostedIntakeTaskStatus!.revision).map(taskDecisionReceipt), last = taskDecisions.at(-1), handled = [...taskDecisions].reverse().find(row => row.decision === "handle"), reopened = [...taskDecisions].reverse().find(row => row.decision === "reopen");
  return { ...fields, tenantId: document.tenantId, state: review.status === "rejected" ? "rejected" : review.status === "verified_complete" ? "approved" : "pending_review", createdAt: action.createdAt, ...(review.receipt?.outcome === "verified_complete" ? { outcomeReceiptId: review.receipt.id } : {}), taskRevision: task.version ?? 1, taskStatus: task.status, reviewedAt: ["approved", "rejected"].includes(review.approval.status) ? review.approval.decidedAt : null, outcomeAt: review.receipt?.outcome === "verified_complete" ? review.receipt.verifiedAt : null, taskHandledAt: handled?.recordedAt ?? null, taskHandledReceiptId: handled?.receiptId ?? null, taskReopenedAt: reopened?.recordedAt ?? null, taskReopenedReceiptId: reopened?.receiptId ?? null, lastTaskDecisionAt: last?.recordedAt ?? null, lastTaskDecisionReceiptId: last?.receiptId ?? null, taskDecisions };
}
function taskDecisionReceipt(action: WorkGraphAction): HostedIntakeTaskDecisionReceipt { const meta = action.metadata!.hostedIntakeTaskStatus!; return { actionId: action.id, requestId: meta.requestId, decision: action.payload.decision as "handle" | "reopen", taskRevision: meta.revision, status: meta.status, recordedAt: action.receipt!.verifiedAt!, receiptId: action.receipt!.id, externalSend: false }; }
export type HostedIntakeTaskDecisionInput = { tenantId: string; actorId: string; taskId: string; decision: "handle" | "reopen"; expectedRevision: number; requestId: string; expectedHostedSource: { formId: string; submissionId: string; sourceDigest: string }; root?: string; admit: () => Promise<void>; assertCurrent: () => void };
/** An explicit manager record, independent of review approval and workflow
 * enablement. Only the canonical hosted task can change; earlier receipts stay
 * immutable and a retry returns its original receipt plus the current run. */
export async function decideHostedIntakeFollowupTask(input: HostedIntakeTaskDecisionInput) {
  const fields = captureInput(input);
  if (typeof fields.admit !== "function" || typeof fields.assertCurrent !== "function" || typeof fields.actorId !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(fields.actorId)) workGraphError("AUTHORITY");
  if (!/^[A-Za-z0-9_-]{43}$/u.test(fields.requestId) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(fields.taskId) || !["handle", "reopen"].includes(fields.decision) || !Number.isSafeInteger(fields.expectedRevision) || fields.expectedRevision < 1 || fields.expectedRevision >= Number.MAX_SAFE_INTEGER) workGraphError("INPUT");
  const key = "hosted-intake-task-status-v1:" + graphDigest([fields.tenantId, fields.requestId]);
  const saved = await mutateDocument(fields.tenantId, fields.actorId, document => {
    fields.assertCurrent(); const task = document.tasks.find(row => row.id === fields.taskId), original = task && document.actions.find(row => row.id === task.actionId), meta = original?.metadata?.hostedIntakeFollowup;
    if (!task || !original || !meta || meta.step !== "task" || meta.taskId !== task.id) workGraphError("SCOPE");
    const source = fields.expectedHostedSource; if (!source || source.formId !== meta.formId || source.submissionId !== meta.submissionId || source.sourceDigest !== meta.sourceDigest) workGraphError("CONFLICT");
    const payload = { taskId: task.id, reviewActionId: meta.reviewActionId, sourceRef: graphDigest([fields.tenantId, meta.formId, meta.submissionId]), decision: fields.decision, expectedRevision: fields.expectedRevision, requestId: fields.requestId }, existing = document.actions.find(row => row.type === "intake.task.status" && row.idempotencyKey === key);
    if (existing) { if (existing.proposedByActor !== fields.actorId || graphDigest(existing.payload) !== graphDigest(payload) || existing.metadata?.hostedIntakeTaskStatus?.sourceDigest !== meta.sourceDigest) workGraphError("CONFLICT"); return { tenantId: fields.tenantId, taskId: task.id, run: followupRun(document, original), decision: taskDecisionReceipt(existing), replayed: true }; }
    const revision = task.version ?? 1, status = fields.decision === "handle" ? "done" : "open";
    if (revision !== fields.expectedRevision || task.status === status) workGraphError("CONFLICT");
    const at = now(); if (Date.parse(at) < Date.parse(task.updatedAt || task.createdAt)) workGraphError("CONFLICT");
    const command: WorkGraphAction = { id: randomUUID(), tenantId: fields.tenantId, type: "intake.task.status", payload, policy: { surface: "internal", reversible: true, requiresApproval: false }, status: "verified_complete", proposedBy: "user", proposedByActor: fields.actorId, rationale: "A workspace manager explicitly recorded an internal work status. No message is sent or published.", idempotencyKey: key, correlationId: original.correlationId, approval: { required: false, status: "not_required", decidedBy: null, decidedAt: null, note: null }, receipt: null, createdAt: at, updatedAt: at, metadata: { hostedIntakeTaskStatus: { taskId: task.id, taskActionId: original.id, reviewActionId: meta.reviewActionId, sourceDigest: meta.sourceDigest, requestId: fields.requestId, previousRevision: revision, revision: revision + 1, previousStatus: task.status, status } } };
    command.receipt = { ...verifiedReceipt(command, fields.decision === "handle" ? "Manager recorded the follow-up as handled. No send, reply or delivery was performed." : "Manager reopened the follow-up. Earlier internal receipts were preserved.", "hosted_intake_task_status", task.id), verifiedAt: at, createdAt: at };
    task.status = status; task.version = revision + 1; task.updatedAt = at; document.actions.unshift(command);
    appendAudit(document, { actor: fields.actorId, actionId: command.id, correlationId: command.correlationId, eventType: "verified_complete", summary: command.receipt.summary });
    return { tenantId: fields.tenantId, taskId: task.id, run: followupRun(document, original), decision: taskDecisionReceipt(command), replayed: false };
  }, fields.root, fields);
  return copyWitness(saved, saved.result);
}
/** Fixed, local recipe: one task, one pending internal review and the verified
 * task receipt share a single fsynced graph publication. Never dispatch a caller
 * action, webhook, arbitrary job or provider operation from here. */
export async function commitHostedIntakeFollowup(input: HostedIntakeFollowupInput) {
  const { sourceProof, admit, assertCurrent, ...plain } = input, fields = structuredClone(plain);
  if (typeof admit !== "function" || typeof fields.actorId !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(fields.actorId)) workGraphError("AUTHORITY");
  safeTenantId(fields.tenantId);
  const provisional = HostedFollowupMetadataSchema.parse({ activationId: fields.activationId, workflowId: fields.workflowId, definitionDigest: fields.definitionDigest, formId: fields.formId, submissionId: fields.submissionId, sourceDigest: fields.sourceDigest, recipe: "hosted_intake_followup_v1", step: "task", taskActionId: randomUUID(), taskId: randomUUID(), reviewActionId: randomUUID(), receiptId: randomUUID() });
  const expected = Object.freeze({ tenantId: fields.tenantId, formId: fields.formId, submissionId: fields.submissionId, contentHash: fields.sourceDigest });
  const sourceCurrent = () => { assertHostedIntakeSourceProof(sourceProof, expected); assertCurrent?.(); };
  sourceCurrent();
  const result = await mutateDocument(fields.tenantId, fields.actorId, document => {
    sourceCurrent(); const key = followupKey(fields.tenantId, provisional, "task"), existing = document.actions.find(row => row.type === "task.create" && row.idempotencyKey === key);
    if (existing) { const meta = existing.metadata?.hostedIntakeFollowup; if (!meta || meta.sourceDigest !== fields.sourceDigest || meta.definitionDigest !== fields.definitionDigest || existing.proposedByActor !== fields.actorId) workGraphError("CONFLICT"); return { ...followupRun(document, existing), replayed: true }; }
    const meta = provisional, at = now(), sourceRef = graphDigest([fields.tenantId, fields.formId, fields.submissionId]);
    const base = { tenantId: fields.tenantId, proposedBy: "system" as const, proposedByActor: fields.actorId, correlationId: "hosted-intake:" + sourceRef, createdAt: at, updatedAt: at };
    const taskAction: WorkGraphAction = { ...base, id: meta.taskActionId, type: "task.create", payload: { title: "Follow up on a hosted intake submission", priority: "medium", project: "Hosted intake" }, policy: { surface: "internal", reversible: true, requiresApproval: false }, status: "verified_complete", rationale: "An enabled workflow created an internal follow-up. Visitor details remain in protected intake.", idempotencyKey: key, approval: { required: false, status: "not_required", decidedBy: null, decidedAt: null, note: null }, receipt: null, metadata: { hostedIntakeFollowup: { ...meta } } };
    const task: WorkGraphTask = { id: meta.taskId, actionId: taskAction.id, title: "Follow up on a hosted intake submission", status: "open", version: 1, dueAt: null, priority: "medium", project: "Hosted intake", createdAt: at };
    taskAction.receipt = { ...verifiedReceipt(taskAction, "Created the internal follow-up task. Nothing was sent or published.", "task", task.id), id: meta.receiptId };
    const review: WorkGraphAction = { ...base, id: meta.reviewActionId, type: "intake.review", payload: { title: "Review hosted intake follow-up", taskId: task.id, sourceRef }, policy: { surface: "internal", reversible: true, requiresApproval: true }, status: "awaiting_approval", rationale: "Review the protected submission and record an internal outcome. Approval sends nothing.", idempotencyKey: followupKey(fields.tenantId, meta, "review"), approval: { required: true, status: "pending", decidedBy: null, decidedAt: null, note: null }, receipt: null, metadata: { hostedIntakeFollowup: { ...meta, step: "review" } } };
    document.actions.unshift(taskAction, review); document.tasks.unshift(task);
    appendAudit(document, { actor: fields.actorId, actionId: taskAction.id, correlationId: taskAction.correlationId, eventType: "verified_complete", summary: "Created a hosted-intake internal follow-up task." });
    appendAudit(document, { actor: fields.actorId, actionId: review.id, correlationId: review.correlationId, eventType: "proposed", summary: "Internal intake review is waiting for an owner decision. Nothing was sent or published." });
    return { ...followupRun(document, taskAction), replayed: false };
  }, fields.root, { admit, assertCurrent: sourceCurrent }, { tenantId: fields.tenantId, actorId: fields.actorId, activationId: fields.activationId, workflowId: fields.workflowId, definitionDigest: fields.definitionDigest, formId: fields.formId, submissionId: fields.submissionId, sourceDigest: fields.sourceDigest });
  return copyWitness(result, { ...result.result, documentVersion: result.document.version });
}
export async function listHostedIntakeFollowups(input: { tenantId: string; root?: string } & WorkGraphAuthority) {
  const fields = captureInput(input), document = await getWorkGraphDocument(fields.tenantId, "workflow-runtime", fields.root, fields);
  return copyWitness(document, document.actions.filter(row => row.metadata?.hostedIntakeFollowup?.step === "task").map(row => followupRun(document, row)));
}
export async function recoverHostedIntakeFollowup(input: HostedIntakeFollowupInput & { repoRoot: string; lease: WorkforceRecoveryLease; planDigest: string; expectedGraphPlan: HostedIntakeGraphRecoveryPlan }) {
  const { sourceProof, lease, admit, assertCurrent, ...plain } = input, fields = structuredClone(plain), root = workGraphRoot(fields.root), repoRoot = resolve(fields.repoRoot);
  const binding: HostedIntakeRecipeBinding = { tenantId: fields.tenantId, actorId: fields.actorId, activationId: fields.activationId, workflowId: fields.workflowId, definitionDigest: fields.definitionDigest, formId: fields.formId, submissionId: fields.submissionId, sourceDigest: fields.sourceDigest };
  const expected = Object.freeze({ tenantId: fields.tenantId, formId: fields.formId, submissionId: fields.submissionId, contentHash: fields.sourceDigest });
  const check = () => { assertWorkforceRecoveryLease(lease, { repoRoot, planDigest: fields.planDigest }); assertHostedIntakeSourceProof(sourceProof, expected); assertCurrent?.(); };
  check(); await recoverHostedIntakeGraph({ binding, root, repoRoot, lease, planDigest: fields.planDigest, expectedGraphPlan: fields.expectedGraphPlan, admit, assertCurrent: check });
  const result = await commitHostedIntakeFollowup({ ...binding, root, sourceProof, admit, assertCurrent: check });
  return copyWitness(result, { ...result, recovered: true });
}

function actionDisplayTitle(action: WorkGraphAction) {
  const payload = action.payload;
  return cleanText(payload.title, 180)
    || cleanText(payload.subject, 180)
    || cleanText(payload.name, 180)
    || cleanText(payload.business, 180)
    || action.type.replaceAll(".", " ");
}

function actionPriority(action: WorkGraphAction) {
  const priority = cleanText(action.payload.priority, 20);
  const priorityScore = priority === "high" ? 3 : priority === "medium" ? 2 : priority === "low" ? 1 : 0;
  const externalScore = action.policy.surface === "external" ? 1 : 0;
  return priorityScore * 10 + externalScore;
}

function taskDueTimestamp(task: WorkGraphTask) {
  if (!task.dueAt) return Number.POSITIVE_INFINITY;
  const timestamp = Date.parse(task.dueAt);
  return Number.isFinite(timestamp) ? timestamp : Number.POSITIVE_INFINITY;
}

function buildHeartbeatFocus(input: {
  needsYou: WorkGraphAction[];
  blocked: WorkGraphAction[];
  openTasks: WorkGraphTask[];
  version: number;
  checksum: string;
}): WorkGraphFocus {
  const approval = input.needsYou.slice().sort((left, right) => {
    const priorityDifference = actionPriority(right) - actionPriority(left);
    return priorityDifference || left.createdAt.localeCompare(right.createdAt);
  })[0];
  if (approval) {
    const external = approval.policy.surface === "external";
    return {
      kind: "approval",
      urgency: "now",
      title: actionDisplayTitle(approval),
      detail: cleanText(approval.rationale, 320) || "This work is ready for owner review.",
      why: external
        ? "This changes something outside PhantomForce, so execution is waiting for your approval."
        : "This is the highest-priority approved path that is waiting on you.",
      evidence: `Action ${approval.id.slice(0, 8)} is awaiting owner approval.`,
      actionLabel: "Approve & run",
      actionId: approval.id,
      taskId: null,
      route: "approvals",
      settingsTarget: null,
      canExecute: true,
    };
  }

  const blockedAction = input.blocked.slice().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  if (blockedAction) {
    const connectorBlocked = blockedAction.type.startsWith("email.") || blockedAction.type.startsWith("calendar.");
    return {
      kind: "blocked",
      urgency: "now",
      title: actionDisplayTitle(blockedAction),
      detail: cleanText(blockedAction.receipt?.blockedReason, 320)
        || cleanText(blockedAction.receipt?.summary, 320)
        || "Execution stopped before completion.",
      why: cleanText(blockedAction.receipt?.remediation, 320) || "Resolve this blocker before the workflow can continue.",
      evidence: blockedAction.receipt?.id
        ? `Blocked receipt ${blockedAction.receipt.id.slice(0, 8)} records that nothing was marked complete.`
        : `Action ${blockedAction.id.slice(0, 8)} remains ${blockedAction.status}.`,
      actionLabel: connectorBlocked ? "Fix connection" : "Review blocker",
      actionId: blockedAction.id,
      taskId: null,
      route: connectorBlocked ? "settings" : "approvals",
      settingsTarget: connectorBlocked ? "connections" : null,
      canExecute: false,
    };
  }

  const task = input.openTasks.slice().sort((left, right) => {
    const dueDifference = taskDueTimestamp(left) - taskDueTimestamp(right);
    if (dueDifference) return dueDifference;
    const weight = { high: 3, medium: 2, low: 1 } as const;
    return weight[right.priority] - weight[left.priority] || left.createdAt.localeCompare(right.createdAt);
  })[0];
  if (task) {
    const dueTimestamp = taskDueTimestamp(task);
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const dueToday = Number.isFinite(dueTimestamp) && dueTimestamp <= endOfToday.getTime();
    return {
      kind: "task",
      urgency: dueToday || task.priority === "high" ? "today" : "monitoring",
      title: task.title,
      detail: task.project ? `${task.priority} priority in ${task.project}.` : `${task.priority} priority task.`,
      why: dueToday ? "This is the nearest due commitment in the work graph." : "This is the next open commitment in the work graph.",
      evidence: task.dueAt ? `Tracked task ${task.id.slice(0, 8)} is due ${task.dueAt}.` : `Tracked task ${task.id.slice(0, 8)} remains open.`,
      actionLabel: "Open task",
      actionId: null,
      taskId: task.id,
      route: "workforce",
      settingsTarget: null,
      canExecute: false,
    };
  }

  return {
    kind: "clear",
    urgency: "monitoring",
    title: "You are clear",
    detail: "No approval, blocker, or open commitment needs owner attention.",
    why: "PhantomForce will promote the next verified work item here when one exists.",
    evidence: `Work graph version ${input.version}, checksum ${input.checksum.slice(0, 12)}.`,
    actionLabel: null,
    actionId: null,
    taskId: null,
    route: null,
    settingsTarget: null,
    canExecute: false,
  };
}

export async function getWorkGraphHeartbeat(tenantId: string, actor = "system", root?: string, options: WorkGraphAuthority = {}) {
  const document = await getWorkGraphDocument(tenantId, actor, root, options);
  const needsYou = document.actions.filter((action) => action.status === "awaiting_approval");
  const inMotion = document.actions.filter((action) => action.status === "executing");
  const verified = document.actions.filter((action) => action.status === "verified_complete").slice(0, 10);
  const blocked = document.actions.filter((action) => action.status === "blocked" || action.status === "failed").slice(0, 10);
  const openTasks = document.tasks.filter((task) => task.status === "open");
  const safeBulkCount = needsYou.filter((action) => action.policy.surface === "internal" && action.type !== "intake.review").length;
  return copyWitness(document, {
    tenantId: document.tenantId,
    generatedAt: now(),
    storage: "tenant_work_graph",
    version: document.version,
    checksum: document.checksum,
    needsYou,
    inMotion,
    verified,
    blocked,
    focus: buildHeartbeatFocus({ needsYou, blocked, openTasks, version: document.version, checksum: document.checksum }),
    nothingSlips: {
      openTaskCount: openTasks.length,
      nextTask: openTasks
        .slice()
        .sort((left, right) => String(left.dueAt || "9999").localeCompare(String(right.dueAt || "9999")))[0] ?? null,
    },
    canApproveAllSafe: safeBulkCount > 0,
    safeBulkCount,
    auditTail: document.audit.slice(-20).reverse(),
  });
}

export function publicWorkGraphAction(action: WorkGraphAction) {
  return copyWitness(action, structuredClone(action));
}
