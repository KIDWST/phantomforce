/** Validate existing v1 graphs without normalizing, repairing, or discarding
 * unknown extension fields. The checksum authenticates the exact JSON value. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { ActionSchema } from "@phantomforce/contracts";
import type { WorkGraphDocument } from "./work-graph.js";

export const WORK_GRAPH_LIMITS = Object.freeze({ actions: 500, artifacts: 1000, audit: 2000, bytes: 16 * 1024 * 1024 });
export function workGraphError(code: "INPUT" | "SCOPE" | "STORAGE" | "CONFLICT" | "CAPACITY" | "AUTHORITY" | "BUSY"): never {
  throw Object.assign(new Error("Work graph " + ({ INPUT: "input is invalid.", SCOPE: "scope requires review.", STORAGE: "storage requires review. Saved work was preserved.", CONFLICT: "changed. Refresh before continuing.", CAPACITY: "capacity was reached. Saved work was preserved.", AUTHORITY: "requires current authority.", BUSY: "is busy or requires controlled recovery." }[code])), { code: "WORK_GRAPH_" + code, statusCode: ["AUTHORITY"].includes(code) ? 403 : code === "INPUT" ? 400 : code === "STORAGE" || code === "BUSY" ? 503 : 409 });
}
export function workGraphTenant(value: string) { if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/u.test(value) || value.endsWith(".") || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(value) || value.includes(":")) workGraphError("SCOPE"); return value; }
export const graphDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function graphChecksum(document: object) { const { checksum: _checksum, ...body } = document as Record<string, unknown>; return graphDigest(body); }
const id = z.string().uuid(), nonempty = z.string().min(1), stamp = z.string().datetime({ offset: true }), digest = z.string().regex(/^[a-f0-9]{64}$/u), opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), ext = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();
export const HostedFollowupMetadataSchema = z.object({ recipe: z.literal("hosted_intake_followup_v1"), step: z.enum(["task", "review"]), activationId: opaque, workflowId: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u), definitionDigest: digest, formId: opaque, submissionId: id, sourceDigest: digest, taskActionId: id, taskId: id, reviewActionId: id, receiptId: id }).strict();
export const HostedIntakeRecipeBindingSchema = HostedFollowupMetadataSchema.pick({ activationId: true, workflowId: true, definitionDigest: true, formId: true, submissionId: true, sourceDigest: true }).extend({ tenantId: z.string(), actorId: z.string().regex(/^[\x21-\x7e]{1,180}$/u) }).strict();
export type HostedIntakeRecipeBinding = z.infer<typeof HostedIntakeRecipeBindingSchema>;
export const HostedIntakeTaskStatusMetadataSchema = z.object({ taskId: id, taskActionId: id, reviewActionId: id, sourceDigest: digest, requestId: opaque, previousRevision: z.number().int().positive().safe(), revision: z.number().int().positive().safe(), previousStatus: z.enum(["open", "done"]), status: z.enum(["open", "done"]) }).strict();
const receipt = ext({ id, actionId: id, correlationId: nonempty, outcome: z.enum(["verified_complete", "blocked", "failed"]), summary: z.string(), artifactType: z.string().nullable(), artifactId: z.string().nullable(), verifiedAt: stamp.nullable(), blockedReason: z.string().nullable(), remediation: z.string().nullable(), createdAt: stamp,
  providerReceipt: ext({ provider: z.enum(["gmail", "outlook", "other"]), messageId: nonempty, threadId: z.string().nullable(), deliveryStatus: z.enum(["submitted", "delivered", "bounced", "replied"]), submittedAt: stamp, lastEventAt: stamp, replyCount: z.number().int().nonnegative().safe(), events: z.array(ext({ eventId: nonempty, eventType: z.enum(["delivered", "bounced", "replied"]), occurredAt: stamp, sequence: z.number().int().nonnegative().safe(), replyPreview: z.string().nullable() })).max(100) }).optional() });
export const OrdinaryTaskStatusDecisionSchema = z.object({ taskId: id, actorId: z.string().regex(/^[\x21-\x7e]{1,180}$/u), requestId: opaque, decision: z.enum(["handle", "reopen"]), expectedRevision: z.number().int().positive().safe(), previousStatus: z.enum(["open", "done"]), revision: z.number().int().positive().safe(), status: z.enum(["open", "done"]), recordedAt: stamp, receiptId: id, auditId: id, payloadDigest: digest, externalSend: z.literal(false) }).strict();
export const OrdinaryTaskManualStatusSchema = z.object({ schemaVersion: z.literal(1), baseRevision: z.number().int().positive().safe(), baseStatus: z.enum(["open", "done"]), decisions: z.array(OrdinaryTaskStatusDecisionSchema).min(1).max(WORK_GRAPH_LIMITS.audit) }).strict();
export const ordinaryTaskStatusPayloadDigest = (tenantId: string, taskId: string, actorId: string, requestId: string, decision: "handle" | "reopen", expectedRevision: number) => graphDigest({ tenantId, taskId, actorId, requestId, decision, expectedRevision });
export const ordinaryTaskStatusSummary = (decision: "handle" | "reopen", payloadDigest: string) => `Manager recorded an ordinary task as ${decision === "handle" ? "handled" : "reopened"}. No message, reply or delivery was performed. Command ${payloadDigest}.`;
const action = ext({ id, tenantId: nonempty, type: nonempty, payload: z.record(z.string(), z.unknown()), policy: ext({ surface: z.enum(["internal", "external"]), reversible: z.boolean(), requiresApproval: z.boolean() }), status: z.enum(["awaiting_approval", "executing", "verified_complete", "blocked", "failed", "rejected"]), proposedBy: z.enum(["ai", "user", "system"]), proposedByActor: nonempty, rationale: z.string(), idempotencyKey: nonempty, correlationId: nonempty,
  approval: ext({ required: z.boolean(), status: z.enum(["not_required", "pending", "approved", "rejected"]), decidedBy: z.string().nullable(), decidedAt: stamp.nullable(), note: z.string().nullable() }), receipt: receipt.nullable(), createdAt: stamp, updatedAt: stamp,
  metadata: ext({ hostedIntakeFollowup: HostedFollowupMetadataSchema.optional(), hostedIntakeTaskStatus: HostedIntakeTaskStatusMetadataSchema.optional() }).optional() });
const artifactBase = { id, actionId: id, createdAt: stamp };
const audit = ext({ id, tenantId: nonempty, actor: nonempty, actionId: id, correlationId: nonempty, eventType: z.enum(["proposed", "approved", "rejected", "executing", "verified_complete", "blocked", "failed"]), summary: z.string(), prevHash: digest.nullable(), hash: digest, createdAt: stamp });
const document = ext({ schemaVersion: z.literal(1), tenantId: nonempty, version: z.number().int().positive().safe(), actions: z.array(action).max(WORK_GRAPH_LIMITS.actions), tasks: z.array(ext({ ...artifactBase, title: z.string(), status: z.enum(["open", "done"]), version: z.number().int().positive().safe().optional(), updatedAt: stamp.optional(), dueAt: z.string().nullable(), priority: z.enum(["low", "medium", "high"]), project: z.string().nullable(), manualStatus: OrdinaryTaskManualStatusSchema.optional() })).max(WORK_GRAPH_LIMITS.artifacts), notes: z.array(ext({ ...artifactBase, title: z.string(), body: z.string(), tags: z.array(z.string()) })).max(WORK_GRAPH_LIMITS.artifacts), contacts: z.array(ext({ ...artifactBase, name: z.string(), email: z.string().nullable(), phone: z.string().nullable(), organization: z.string().nullable(), updatedAt: stamp })).max(WORK_GRAPH_LIMITS.artifacts), drafts: z.array(ext({ ...artifactBase, kind: z.enum(["email", "calendar"]), title: z.string(), payload: z.record(z.string(), z.unknown()), status: z.literal("draft") })).max(WORK_GRAPH_LIMITS.artifacts), audit: z.array(audit).max(WORK_GRAPH_LIMITS.audit), updatedAt: stamp, updatedBy: nonempty, checksum: digest });
export function validateWorkGraph(raw: unknown, tenantId: string): WorkGraphDocument {
  workGraphTenant(tenantId);
  const parsed = document.safeParse(raw); if (!parsed.success) workGraphError("STORAGE");
  const value = raw as WorkGraphDocument;
  if (value.tenantId !== tenantId || graphChecksum(value) !== value.checksum) workGraphError("SCOPE");
  for (const rows of [value.actions, value.tasks, value.notes, value.contacts, value.drafts, value.audit]) if (new Set(rows.map(row => row.id)).size !== rows.length) workGraphError("STORAGE");
  const actions = new Map(value.actions.map(row => [row.id, row])), dedupe = new Set<string>();
  for (const row of value.actions) {
    const key = JSON.stringify([row.type, row.idempotencyKey]); if (dedupe.has(key) || row.tenantId !== tenantId) workGraphError("SCOPE"); dedupe.add(key);
    for (const key of ["orgId", "ws", "businessId"] as const) if (key in row && (row as unknown as Record<string, unknown>)[key] !== tenantId) workGraphError("SCOPE");
    if (!ActionSchema.safeParse({ type: row.type, payload: row.payload, policy: row.policy, proposedBy: row.proposedBy, rationale: row.rationale }).success || row.approval.required !== row.policy.requiresApproval) workGraphError("STORAGE");
    if (row.receipt && (row.receipt.actionId !== row.id || row.receipt.correlationId !== row.correlationId || row.receipt.outcome !== row.status)) workGraphError("SCOPE");
    const meta = row.metadata?.hostedIntakeFollowup;
    const command = row.metadata?.hostedIntakeTaskStatus;
    if (row.type === "intake.task.status" ? !command || Boolean(meta) : Boolean(command)) workGraphError("STORAGE");
    if (command) {
      const origin = actions.get(command.taskActionId), original = origin?.metadata?.hostedIntakeFollowup, task = value.tasks.find(item => item.id === command.taskId);
      if (!original || !task || original.step !== "task" || original.taskId !== command.taskId || original.reviewActionId !== command.reviewActionId || original.sourceDigest !== command.sourceDigest || row.payload.taskId !== command.taskId || row.payload.reviewActionId !== command.reviewActionId || row.payload.sourceRef !== graphDigest([tenantId, original.formId, original.submissionId]) || row.payload.requestId !== command.requestId || row.payload.expectedRevision !== command.previousRevision || command.revision !== command.previousRevision + 1 || command.previousStatus === command.status || command.status !== (row.payload.decision === "handle" ? "done" : "open") || row.proposedBy !== "user" || row.status !== "verified_complete" || row.approval.status !== "not_required" || row.receipt?.artifactType !== "hosted_intake_task_status" || row.receipt.artifactId !== task.id || row.receipt.verifiedAt !== row.createdAt || row.receipt.createdAt !== row.createdAt || row.idempotencyKey !== "hosted-intake-task-status-v1:" + graphDigest([tenantId, command.requestId]) || row.receipt.providerReceipt) workGraphError("SCOPE");
    }
    if (row.type === "intake.review" && (!meta || meta.step !== "review")) workGraphError("STORAGE");
    if (meta) {
      const taskAction = actions.get(meta.taskActionId), review = actions.get(meta.reviewActionId), task = value.tasks.find(item => item.id === meta.taskId);
      if (!taskAction || !review || !task || taskAction.type !== "task.create" || review.type !== "intake.review" || task.actionId !== taskAction.id || taskAction.receipt?.id !== meta.receiptId || taskAction.receipt?.artifactId !== task.id || taskAction.status !== "verified_complete" || row.id !== (meta.step === "task" ? meta.taskActionId : meta.reviewActionId)) workGraphError("SCOPE");
      const peerMeta = meta.step === "task" ? review.metadata?.hostedIntakeFollowup : taskAction.metadata?.hostedIntakeFollowup;
      if (!peerMeta || graphDigest({ ...meta, step: undefined }) !== graphDigest({ ...peerMeta, step: undefined })) workGraphError("SCOPE");
      if (review.payload.taskId !== task.id || review.payload.sourceRef !== graphDigest([tenantId, meta.formId, meta.submissionId]) || taskAction.idempotencyKey !== "hosted-intake-followup-v1:" + graphDigest([tenantId, meta.activationId, meta.workflowId, meta.formId, meta.submissionId, "task"]) || review.idempotencyKey !== "hosted-intake-followup-v1:" + graphDigest([tenantId, meta.activationId, meta.workflowId, meta.formId, meta.submissionId, "review"])) workGraphError("SCOPE");
    }
  }
  for (const task of value.tasks) {
    const origin = actions.get(task.actionId)?.metadata?.hostedIntakeFollowup; if (!origin || origin.step !== "task") continue;
    const commands = value.actions.filter(row => row.metadata?.hostedIntakeTaskStatus?.taskId === task.id).sort((a, b) => a.metadata!.hostedIntakeTaskStatus!.revision - b.metadata!.hostedIntakeTaskStatus!.revision);
    if (!commands.length) { if ((task.version ?? 1) !== 1) workGraphError("SCOPE"); continue; }
    for (let index = 0; index < commands.length; index++) { const item = commands[index].metadata!.hostedIntakeTaskStatus!, previous = commands[index - 1]?.metadata!.hostedIntakeTaskStatus;
      if (item.previousRevision !== index + 1 || previous && item.previousStatus !== previous.status || index && Date.parse(commands[index].createdAt) < Date.parse(commands[index - 1].createdAt)) workGraphError("SCOPE"); }
    const last = commands.at(-1)!; if (task.version !== last.metadata!.hostedIntakeTaskStatus!.revision || task.status !== last.metadata!.hostedIntakeTaskStatus!.status || task.updatedAt !== last.createdAt) workGraphError("SCOPE");
  }
  const ordinaryRequests = new Set<string>(), ordinaryReceipts = new Set(value.actions.flatMap(row => row.receipt ? [row.receipt.id] : []));
  let ordinaryCount = 0;
  for (const task of value.tasks) {
    if (task.manualStatus === undefined) continue;
    const journal = OrdinaryTaskManualStatusSchema.parse(task.manualStatus), parent = actions.get(task.actionId);
    if (!parent || parent.type !== "task.create" || parent.metadata?.hostedIntakeFollowup || parent.status !== "verified_complete" || parent.receipt?.artifactType !== "task" || parent.receipt.artifactId !== task.id || parent.policy.surface !== "internal" || parent.policy.requiresApproval) workGraphError("SCOPE");
    let revision = journal.baseRevision, status = journal.baseStatus, timestamp = Date.parse(task.createdAt);
    for (const entry of journal.decisions) {
      const auditEvent = value.audit.find(row => row.id === entry.auditId), payloadDigest = ordinaryTaskStatusPayloadDigest(tenantId, task.id, entry.actorId, entry.requestId, entry.decision, entry.expectedRevision);
      if (++ordinaryCount > WORK_GRAPH_LIMITS.audit || ordinaryRequests.has(entry.requestId) || ordinaryReceipts.has(entry.receiptId) || entry.taskId !== task.id || entry.expectedRevision !== revision || entry.previousStatus !== status || entry.revision !== revision + 1 || entry.status === status || entry.status !== (entry.decision === "handle" ? "done" : "open") || Date.parse(entry.recordedAt) < timestamp || entry.payloadDigest !== payloadDigest || !auditEvent || auditEvent.actor !== entry.actorId.slice(0, 120) || auditEvent.actionId !== parent.id || auditEvent.correlationId !== parent.correlationId || auditEvent.createdAt !== entry.recordedAt || auditEvent.eventType !== "verified_complete" || auditEvent.summary !== ordinaryTaskStatusSummary(entry.decision, payloadDigest)) workGraphError("SCOPE");
      ordinaryRequests.add(entry.requestId); ordinaryReceipts.add(entry.receiptId); revision = entry.revision; status = entry.status; timestamp = Date.parse(entry.recordedAt);
    }
    if ((task.version ?? 1) !== revision || task.status !== status || task.updatedAt !== journal.decisions.at(-1)!.recordedAt) workGraphError("SCOPE");
  }
  // Old v1 pruning may have retained an artifact after its action aged out;
  // preserve that historical artifact. Any present parent must match its kind.
  for (const [rows, kinds] of [[value.tasks, ["task.create"]], [value.notes, ["note.create", "intake.review"]], [value.contacts, ["contact.upsert"]], [value.drafts, ["email.draft", "calendar.event.propose"]]] as const) for (const row of rows) {
    const parent = actions.get(row.actionId); if (parent && !(kinds as readonly string[]).includes(parent.type)) workGraphError("SCOPE");
    for (const key of ["tenantId", "orgId", "ws"] as const) if (key in row && (row as unknown as Record<string, unknown>)[key] !== tenantId) workGraphError("SCOPE");
  }
  for (let index = 0; index < value.audit.length; index++) {
    const row = value.audit[index]; if (row.tenantId !== tenantId || index && row.prevHash !== value.audit[index - 1].hash) workGraphError("SCOPE");
    const body = { tenantId: row.tenantId, actor: row.actor, actionId: row.actionId, correlationId: row.correlationId, eventType: row.eventType, summary: row.summary, prevHash: row.prevHash, createdAt: row.createdAt };
    if (graphDigest(body) !== row.hash) workGraphError("STORAGE");
  }
  return structuredClone(value);
}
export function assertWorkGraphCapacity(value: WorkGraphDocument) {
  if (value.actions.length > WORK_GRAPH_LIMITS.actions || [value.tasks, value.notes, value.contacts, value.drafts].some(rows => rows.length > WORK_GRAPH_LIMITS.artifacts) || value.audit.length > WORK_GRAPH_LIMITS.audit || Buffer.byteLength(JSON.stringify(value, null, 2) + "\n") > WORK_GRAPH_LIMITS.bytes) workGraphError("CAPACITY");
}
