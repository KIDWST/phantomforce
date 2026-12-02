/** Private owner activations share the definition gate, but never the generic
 * configuration writer. Declarative enabled flags cannot mint this journal. */
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { assertWorkspaceDefinitionGate, definitionRoot, exactDefinitionTenant, hostedIntakeWorkflowsDocumentPath,
  readDefinitionJson, writeDefinitionJson, type WorkspaceDefinitionGate } from "../customization/definition-gate.js";
import { makeAudit, makeVersion, readCustomizationDocument, type TenantCustomizationDocument } from "../customization/customization-store.js";
import { configurationDocumentPath } from "../customization/definition-gate.js";
import { defaultOrganizationConfiguration } from "../customization/customization-service.js";
import { OrganizationConfigurationSchema, WorkflowSchema, type OrganizationConfiguration } from "../customization/schemas.js";

export const HOSTED_INTAKE_RECIPE = "hosted_intake_followup_v1" as const;
export const HOSTED_INTAKE_WORKFLOW_LIMITS = Object.freeze({ activations: 128, boundary: 1000, batch: 20, tenants: 20, bytes: 8 * 1024 * 1024 });
export const HostedIntakeOpaqueId = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const version = z.number().int().positive().safe(), revision = z.number().int().nonnegative().safe(), digest = z.string().regex(/^[a-f0-9]{64}$/u),
  actorId = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/u), workflowId = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u), stamp = z.string().datetime();
export const HostedIntakeEnableInput = z.object({ workflowId, expectedDefinitionVersion: revision, expectedDefinitionDigest: digest,
  formId: HostedIntakeOpaqueId, requestId: HostedIntakeOpaqueId, expectedRevision: revision }).strict();
export const HostedIntakePauseInput = z.object({ activationId: HostedIntakeOpaqueId, expectedRevision: version, requestId: HostedIntakeOpaqueId }).strict();
export const HostedIntakeRunInput = z.object({ activationId: HostedIntakeOpaqueId, expectedRevision: version }).strict();
export const HostedIntakeWorkflowActivationSchema = z.object({ activationId: HostedIntakeOpaqueId, workflowId, recipe: z.literal(HOSTED_INTAKE_RECIPE),
  formId: HostedIntakeOpaqueId, definitionVersion: version, definitionDigest: digest, version, state: z.enum(["preparing", "enabled", "paused"]),
  enabledByUserId: actorId, enabledAt: stamp, enableRequestId: HostedIntakeOpaqueId, enableExpectedRevision: revision,
  enableInputDigest: digest, plan: z.object({ previousVersion: revision, previousDigest: digest.nullable(), plannedDigest: digest, installDefinition: z.boolean() }).strict(),
  boundary: z.array(z.string().uuid()).max(HOSTED_INTAKE_WORKFLOW_LIMITS.boundary),
  pausedAt: stamp.optional(), pausedByUserId: actorId.optional(), pauseRequestId: HostedIntakeOpaqueId.optional(), pauseExpectedRevision: version.optional() }).strict();
const DocumentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.string().refine(exactDefinitionTenant), revision: version,
  activations: z.array(HostedIntakeWorkflowActivationSchema).max(HOSTED_INTAKE_WORKFLOW_LIMITS.activations) }).strict();
export type HostedIntakeWorkflowActivation = z.infer<typeof HostedIntakeWorkflowActivationSchema>;
export type HostedIntakeWorkflowDocument = z.infer<typeof DocumentSchema>;
export type HostedIntakeEnableFields = z.infer<typeof HostedIntakeEnableInput>;
export type HostedIntakePauseFields = z.infer<typeof HostedIntakePauseInput>;
export type HostedIntakeRunFields = z.infer<typeof HostedIntakeRunInput>;
export class HostedIntakeWorkflowError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 409) {
    super(({ WORKFLOW_INPUT: "Check the workflow request fields.", WORKFLOW_AUTHORITY: "Current workspace owner or administrator access is required.",
      WORKFLOW_DEFINITION: "Publish the supported intake review definition, then refresh before enabling it.", WORKFLOW_CHANGED: "This workflow or its definition changed. Refresh before continuing.",
      WORKFLOW_NOT_FOUND: "This workflow activation is unavailable.", WORKFLOW_SOURCE: "The original intake form could not be verified.",
      WORKFLOW_CAPACITY: "Workflow storage is full. Existing work was preserved for review.", WORKFLOW_STORAGE: "Workflow storage could not be verified. Existing work was preserved.",
      WORKFLOW_STARTUP: "Internal workflow startup verification needs review. Saved sources and work were preserved." } as Record<string, string>)[code] || "The workflow could not be verified.");
  }
}
export function workflowFailure(code: string, status = 409): never { throw new HostedIntakeWorkflowError(code, status); }
export const hostedIntakeRecipeDefinition = () => ({ id: "hosted_intake_followup", name: "Review new intake submissions", recipe: HOSTED_INTAKE_RECIPE,
  enabled: false, trigger: "form_submitted" as const, actions: [{ type: "internal_update" as const, target: "task.create", requiresApproval: false }, { type: "request_approval" as const, target: "intake.review", requiresApproval: true }] });
export function hostedIntakeDefinitionDigest(value: z.infer<typeof WorkflowSchema>) { return createHash("sha256").update(JSON.stringify(WorkflowSchema.parse(value))).digest("hex"); }
export const hostedIntakeDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function supportedHostedIntakeDefinition(value: z.infer<typeof WorkflowSchema>) {
  return value.recipe === HOSTED_INTAKE_RECIPE && value.trigger === "form_submitted" && JSON.stringify(value.actions) === JSON.stringify(hostedIntakeRecipeDefinition().actions);
}
export async function readHostedIntakeWorkflowDefinition(tenantId: string, id: string, root?: string) {
  const document = await readCustomizationDocument(tenantId, root), definition = document?.current.workflows.find(row => row.id === id);
  if (!document || !definition || !supportedHostedIntakeDefinition(definition)) workflowFailure("WORKFLOW_DEFINITION");
  return { definition, version: document.current.version, digest: hostedIntakeDefinitionDigest(definition) };
}
export function plannedHostedIntakeConfiguration(before: TenantCustomizationDocument | null, tenantId: string, activation: HostedIntakeWorkflowActivation) {
  if (!activation.plan.installDefinition) return before?.current || workflowFailure("WORKFLOW_CHANGED");
  const current = before?.current || defaultOrganizationConfiguration(tenantId, activation.enabledByUserId);
  return OrganizationConfigurationSchema.parse({ ...current, version: activation.definitionVersion, updatedAt: activation.enabledAt, updatedBy: activation.enabledByUserId,
    workflows: [...current.workflows, { ...hostedIntakeRecipeDefinition(), id: activation.workflowId }] });
}
/** Fixed-recipe publication inside the already held parent gate. This cannot
 * modify or upgrade any previously published custom workflow or record type. */
export async function publishPreparedHostedIntakeDefinition(gate: WorkspaceDefinitionGate, tenantId: string, activation: HostedIntakeWorkflowActivation,
  options: { root?: string; admit: () => Promise<void>; assertSourceCurrent: () => void }) {
  const root = definitionRoot(options.root), admit = options.admit, assertSourceCurrent = options.assertSourceCurrent;
  assertWorkspaceDefinitionGate(gate, tenantId, root); const before = await readCustomizationDocument(tenantId, root);
  if (before && before.current.version === activation.definitionVersion && hostedIntakeDigest(before.current) === activation.plan.plannedDigest) return;
  if ((before?.current.version || 0) !== activation.plan.previousVersion || (before ? hostedIntakeDigest(before.current) : null) !== activation.plan.previousDigest) workflowFailure("WORKFLOW_CHANGED");
  if (!activation.plan.installDefinition) { if (!before || hostedIntakeDigest(before.current) !== activation.plan.plannedDigest) workflowFailure("WORKFLOW_CHANGED"); return; }
  if (before?.current.workflows.some(row => row.id === activation.workflowId)) workflowFailure("WORKFLOW_CHANGED");
  const configuration = plannedHostedIntakeConfiguration(before, tenantId, activation);
  if (hostedIntakeDigest(configuration) !== activation.plan.plannedDigest) workflowFailure("WORKFLOW_CHANGED");
  const summary = "Published fixed internal intake review recipe after explicit owner enable", next: TenantCustomizationDocument = { current: configuration,
    versions: [...(before?.versions || []), makeVersion(configuration, summary, activation.enabledByUserId)].slice(-50),
    audit: [...(before?.audit || []), makeAudit(configuration, activation.enabledByUserId, "published", summary)].slice(-300) };
  await writeDefinitionJson(gate, { tenantId, root, path: configurationDocumentPath(tenantId, root), value: next, limit: 16 * 1024 * 1024,
    beforeCommit: async () => { await admit(); assertSourceCurrent(); }, validatePending: raw => {
      const serialized = JSON.stringify(raw);
      if (serialized !== JSON.stringify(next) && (!before || serialized !== JSON.stringify(before))) workflowFailure("WORKFLOW_STORAGE", 503);
    } });
}
function checked(raw: unknown, tenantId: string): HostedIntakeWorkflowDocument {
  const result = DocumentSchema.safeParse(raw); if (!result.success || result.data.tenantId !== tenantId) workflowFailure("WORKFLOW_STORAGE", 503);
  const doc = result.data, ids = new Set<string>(), nonces = new Set<string>(), enabled = new Set<string>();
  for (const row of doc.activations) {
    if (ids.has(row.activationId) || nonces.has(row.enableRequestId) || new Set(row.boundary).size !== row.boundary.length
      || row.state !== "paused" && (enabled.has(row.workflowId) || row.pausedAt || row.pausedByUserId || row.pauseRequestId || row.pauseExpectedRevision)
      || row.state === "paused" && (!row.pausedAt || !row.pausedByUserId || !row.pauseRequestId || !row.pauseExpectedRevision || row.version !== row.pauseExpectedRevision + 1)) workflowFailure("WORKFLOW_STORAGE", 503);
    ids.add(row.activationId); nonces.add(row.enableRequestId); if (row.state !== "paused") enabled.add(row.workflowId);
    if (row.pauseRequestId) { if (nonces.has(row.pauseRequestId)) workflowFailure("WORKFLOW_STORAGE", 503); nonces.add(row.pauseRequestId); }
  }
  return doc;
}
export async function readHostedIntakeWorkflowDocument(tenantId: string, root?: string) {
  const raw = await readDefinitionJson(hostedIntakeWorkflowsDocumentPath(tenantId, root), HOSTED_INTAKE_WORKFLOW_LIMITS.bytes);
  return raw === null ? null : checked(raw, tenantId);
}
export async function writeHostedIntakeWorkflowDocument(gate: WorkspaceDefinitionGate, tenantId: string, before: HostedIntakeWorkflowDocument | null,
  activations: HostedIntakeWorkflowActivation[], options: { root?: string; admit: () => Promise<void>; assertSourceCurrent?: () => void }) {
  const root = definitionRoot(options.root), admit = options.admit, assertSourceCurrent = options.assertSourceCurrent, previousRevision = before?.revision || 0, previousJson = before ? JSON.stringify(before) : null; assertWorkspaceDefinitionGate(gate, tenantId, root);
  const next = checked({ schemaVersion: 1, tenantId, revision: (before?.revision || 0) + 1, activations: structuredClone(activations) }, tenantId);
  await writeDefinitionJson(gate, { tenantId, root, path: hostedIntakeWorkflowsDocumentPath(tenantId, root), value: next, limit: HOSTED_INTAKE_WORKFLOW_LIMITS.bytes,
    beforeCommit: async () => { await admit(); assertSourceCurrent?.(); }, validatePending: raw => {
      const pending = checked(raw, tenantId), serialized = JSON.stringify(pending);
      if (![previousRevision, previousRevision + 1].includes(pending.revision) || serialized !== JSON.stringify(next) && serialized !== previousJson) workflowFailure("WORKFLOW_STORAGE", 503);
    } });
  return next;
}
/** Only this private journal directory is scanned. Unknown files are retained;
 * callers surface an attention outcome instead of inventing an empty inventory. */
export async function listHostedIntakeWorkflowTenants(options: { root?: string; after?: string; limit?: number } = {}) {
  const root = definitionRoot(options.root), after = options.after, directory = dirname(hostedIntakeWorkflowsDocumentPath("inventory", root)), limit = options.limit ?? HOSTED_INTAKE_WORKFLOW_LIMITS.tenants;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) workflowFailure("WORKFLOW_INPUT", 400);
  let names: string[]; try { names = await readdir(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tenants: [] as string[], next: null as string | null, attention: 0 }; throw error; }
  if (names.length > 10_000) workflowFailure("WORKFLOW_CAPACITY");
  const files = names.filter(name => /^workflows_[a-f0-9]{64}\.json$/u.test(name)).sort(), ordered = after ? files.filter(name => name > after) : files, selected = ordered.slice(0, limit), tenants: string[] = []; let attention = 0;
  for (const name of selected) try { const path = join(directory, name), raw = await readDefinitionJson(path, HOSTED_INTAKE_WORKFLOW_LIMITS.bytes), parsed = DocumentSchema.safeParse(raw);
    if (!parsed.success || resolve(hostedIntakeWorkflowsDocumentPath(parsed.data.tenantId, root)) !== resolve(path)) workflowFailure("WORKFLOW_STORAGE", 503);
    checked(raw, parsed.data.tenantId); tenants.push(parsed.data.tenantId); } catch { attention++; }
  return { tenants, next: ordered.length > selected.length ? selected.at(-1)! : null, attention };
}
