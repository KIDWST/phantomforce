/** One explicitly enabled internal recipe. Source bodies never enter this
 * service's metadata or the member-readable task/approval graph. */
import { randomBytes } from "node:crypto";
import { configurationDocumentPath, definitionFileSignature, definitionRoot, hostedIntakeWorkflowsDocumentPath, withWorkspaceDefinitionGate } from "../customization/definition-gate.js";
import { readCustomizationDocument } from "../customization/customization-store.js";
import { getWorkspaceIntake, withHostedIntakeSource, workspaceIntakeDocumentPath } from "../business-workspaces/workspace-intake-store.js";
import { commitHostedIntakeFollowup, listHostedIntakeFollowups, prepareWorkGraphViewFence, type HostedIntakeFollowupRun } from "./work-graph.js";
import { WorkforceActorSchema, type WorkforceActor, type WorkforceAuthority } from "./workforce-authority.js";
import { HOSTED_INTAKE_RECIPE, HOSTED_INTAKE_WORKFLOW_LIMITS, HostedIntakeEnableInput, HostedIntakePauseInput, HostedIntakeRunInput,
  hostedIntakeDefinitionDigest, hostedIntakeDigest, hostedIntakeRecipeDefinition, listHostedIntakeWorkflowTenants, plannedHostedIntakeConfiguration,
  publishPreparedHostedIntakeDefinition, readHostedIntakeWorkflowDefinition, readHostedIntakeWorkflowDocument, supportedHostedIntakeDefinition,
  workflowFailure, writeHostedIntakeWorkflowDocument, type HostedIntakeEnableFields, type HostedIntakeWorkflowActivation } from "./hosted-intake-workflows-store.js";

type Options = { authority: WorkforceAuthority; root?: string; intakeRoot?: string; graphRoot?: string; now?: () => number;
  maintenanceReady?: () => boolean;
  /** Synthetic crash testing only; runtime wiring never supplies this hook. */
  testPhase?: (phase: "prepared" | "definition_published") => Promise<void> };
type Head = { definition: string | null; activation: string | null; source: string | null };
type Counts = { received: number | null; tasksCreated: number; pendingReviews: number; outcomes: number; openTasks: number; handledTasks: number };
const counts = (runs: readonly HostedIntakeFollowupRun[], received: number | null): Counts => ({ received, tasksCreated: runs.length,
  pendingReviews: runs.filter(row => row.state === "pending_review").length, outcomes: runs.filter(row => row.state !== "pending_review").length,
  openTasks: runs.filter(row => row.taskStatus === "open").length, handledTasks: runs.filter(row => row.taskStatus === "done").length });
/** An explicit allowlist keeps original source locators out of manager metadata. */
export function projectHostedIntakeWorkflowRun(row: HostedIntakeFollowupRun) {
  const { activationId, workflowId, taskId, taskActionId, reviewActionId, receiptId, state, createdAt, outcomeReceiptId,
    taskRevision, taskStatus, reviewedAt, outcomeAt, taskHandledAt, taskHandledReceiptId, taskReopenedAt, taskReopenedReceiptId,
    lastTaskDecisionAt, lastTaskDecisionReceiptId, taskDecisions } = row;
  return { activationId, workflowId, taskId, taskActionId, reviewActionId, receiptId, state, createdAt, ...(outcomeReceiptId ? { outcomeReceiptId } : {}),
    taskRevision, taskStatus, reviewedAt, outcomeAt, taskHandledAt, taskHandledReceiptId, taskReopenedAt, taskReopenedReceiptId,
    lastTaskDecisionAt, lastTaskDecisionReceiptId, taskDecisions: taskDecisions.map(decision => ({ ...decision })) };
}
type EventCounts = { tasksCreated: number; reviewsApproved: number; reviewsRejected: number; handledEvents: number; reopenedEvents: number };
const emptyEvents = (): EventCounts => ({ tasksCreated: 0, reviewsApproved: 0, reviewsRejected: 0, handledEvents: 0, reopenedEvents: 0 });
function parse<T>(schema: { safeParse(value: unknown): { success: boolean; data?: T } }, value: unknown): T {
  const result = schema.safeParse(structuredClone(value)); if (!result.success) workflowFailure("WORKFLOW_INPUT", 400); return result.data!;
}
const capturedActor = (value: WorkforceActor) => parse(WorkforceActorSchema, value);
function latestFor(rows: readonly HostedIntakeWorkflowActivation[], workflowId: string) { return rows.filter(row => row.workflowId === workflowId).at(-1); }
function assertDefinition(activation: HostedIntakeWorkflowActivation, definition: { version: number; digest: string }) {
  if (definition.version !== activation.definitionVersion || definition.digest !== activation.definitionDigest) workflowFailure("WORKFLOW_CHANGED");
}
function recovery(row: HostedIntakeWorkflowActivation): HostedIntakeEnableFields {
  return { workflowId: row.workflowId, expectedDefinitionVersion: row.plan.previousVersion, expectedDefinitionDigest: row.definitionDigest,
    formId: row.formId, requestId: row.enableRequestId, expectedRevision: row.enableExpectedRevision };
}
export function createHostedIntakeWorkflowService(options: Options) {
  const authority = options.authority, root = definitionRoot(options.root), intakeRoot = options.intakeRoot, graphRoot = options.graphRoot,
    now = options.now || Date.now, testPhase = options.testPhase, maintenance = options.maintenanceReady || (() => true);
  let nextTenant: string | undefined, ticking = false; const nextActivation = new Map<string, number>();
  const issued = new WeakMap<object, { actor: WorkforceActor; head: Head | null; graph: object; fingerprint: string; canManage: boolean; maintenanceReady: boolean }>();
  const ready = () => { try { return maintenance() === true; } catch { return false; } };
  const requireReady = () => { if (!ready()) workflowFailure("WORKFLOW_STARTUP", 503); };
  function at() { const value = now(); if (!Number.isSafeInteger(value) || value <= 0 || !Number.isFinite(new Date(value).getTime())) workflowFailure("WORKFLOW_STORAGE", 503); return value; }
  function heads(tenantId: string): Head { return { definition: definitionFileSignature(configurationDocumentPath(tenantId, root)),
    activation: definitionFileSignature(hostedIntakeWorkflowsDocumentPath(tenantId, root)), source: definitionFileSignature(workspaceIntakeDocumentPath(tenantId, intakeRoot)) }; }
  function assertHead(tenantId: string, original: Head) { if (JSON.stringify(heads(tenantId)) !== JSON.stringify(original)) workflowFailure("WORKFLOW_CHANGED"); }
  async function interactive(actor: WorkforceActor, mode: "read" | "manage") {
    const lease = await authority.interactive(actor, mode), admit = async () => { if (await lease.authorize() !== true) workflowFailure("WORKFLOW_AUTHORITY", 403); lease.assertCurrent(); };
    await admit(); return { lease, admit };
  }
  async function standing(row: HostedIntakeWorkflowActivation, tenantId: string) { if (await authority.standing({ tenantId, actorId: row.enabledByUserId }) !== true) workflowFailure("WORKFLOW_AUTHORITY", 403); }
  function issue<T extends object>(value: T, actor: WorkforceActor, head: Head | null, graph: object, canManage: boolean): T {
    if (head) assertHead(actor.tenantId, head); issued.set(value, { actor, head, graph, fingerprint: hostedIntakeDigest(value), canManage, maintenanceReady: ready() }); return value;
  }
  async function status(input: WorkforceActor) {
    const actor = capturedActor(input), { lease, admit } = await interactive(actor, "read"), original = heads(actor.tenantId), startupReady = ready();
    const [configuration, document, runs] = await Promise.all([readCustomizationDocument(actor.tenantId, root), readHostedIntakeWorkflowDocument(actor.tenantId, root),
      listHostedIntakeFollowups({ tenantId: actor.tenantId, root: graphRoot, admit, assertCurrent: lease.assertCurrent })]);
    const form = lease.canManage ? await getWorkspaceIntake(actor.tenantId, { root: intakeRoot, now, authorize: lease.authorize }) : null;
    const definitions = lease.canManage ? configuration?.current.workflows || [] : [], ids = new Set(definitions.filter(row => row.recipe === HOSTED_INTAKE_RECIPE).map(row => row.id));
    if (lease.canManage) { ids.add(hostedIntakeRecipeDefinition().id); for (const row of document?.activations || []) ids.add(row.workflowId); }
    const workflows = [];
    for (const workflowId of ids) {
      const actual = definitions.find(row => row.id === workflowId), definition = actual || { ...hostedIntakeRecipeDefinition(), id: workflowId }, supported = supportedHostedIntakeDefinition(definition),
        activation = latestFor(document?.activations || [], workflowId), ownRuns = runs.filter(row => row.activationId === activation?.activationId), definitionDigest = hostedIntakeDefinitionDigest(definition);
      let state: "off" | "preparing" | "enabled" | "paused" | "attention" = activation?.state || "off", reason = "", received: number | null = activation ? null : 0, canFinish = false;
      if (!startupReady) { if (state === "enabled") state = "attention"; reason = "Internal workflow startup verification needs review before new work can run."; }
      else if (!supported) { state = "attention"; reason = "This saved definition is not the fixed internal intake review recipe."; }
      else if (activation?.state === "enabled") {
        if (!actual || configuration?.current.version !== activation.definitionVersion || definitionDigest !== activation.definitionDigest) { state = "attention"; reason = "The published definition changed. Pause and enable a reviewed version."; }
        else if (!form?.enabled || form.formId !== activation.formId) { state = "attention"; reason = "Enable the original hosted intake form before new work can run."; }
        else try { await standing(activation, actor.tenantId); received = await withHostedIntakeSource({ tenantId: actor.tenantId, formId: activation.formId, root: intakeRoot, now, authorize: lease.authorize }, async snapshot => snapshot.submissions.filter(row => !activation.boundary.includes(row.submissionId)).length); }
          catch (error) { if (String((error as { code?: string }).code || "").includes("AUTHORITY")) { state = "attention"; reason = "The enabling owner's current workspace authority needs review."; } else throw error; }
      } else if (activation?.state === "preparing") {
        const currentDigest = configuration ? hostedIntakeDigest(configuration.current) : null;
        canFinish = (configuration?.current.version || 0) === activation.plan.previousVersion && currentDigest === activation.plan.previousDigest
          || configuration?.current.version === activation.definitionVersion && currentDigest === activation.plan.plannedDigest;
        if (canFinish) reason = "Enabling was interrupted. The original owner can finish this exact request, or an owner can pause it.";
        else { state = "attention"; reason = "The prepared definition plan changed. Pause this request before enabling a reviewed version."; }
      }
      workflows.push({ workflowId, name: definition.name, recipe: HOSTED_INTAKE_RECIPE, definitionVersion: configuration?.current.version || 0, definitionDigest, supported,
        state, revision: activation?.version || 0, activationId: activation?.activationId || null, canEnable: startupReady && supported && Boolean(form?.enabled) && (!activation || activation.state === "paused"),
        ...(reason ? { reason } : {}), counters: counts(ownRuns, received), lastRunAt: ownRuns.map(row => row.createdAt).sort().at(-1) || null,
        ...(activation?.state === "preparing" && canFinish && activation.enabledByUserId === lease.actorId ? { recovery: { type: "finish_enabling" as const, enable: recovery(activation) } } : {}) });
    }
    await admit(); const graphFence = await prepareWorkGraphViewFence(runs); graphFence.assertCurrent(); assertHead(actor.tenantId, original); if (ready() !== startupReady) workflowFailure("WORKFLOW_CHANGED");
    const visibleRuns = lease.canManage ? runs.map(projectHostedIntakeWorkflowRun) : [];
    return issue({ ok: true as const, tenant_id: actor.tenantId, schemaVersion: 1 as const, taskLifecycleVersion: 1 as const, canManage: lease.canManage,
      ...(lease.canManage ? { recipeDefinition: hostedIntakeRecipeDefinition() } : {}), forms: form ? [{ formId: form.formId, enabled: form.enabled }] : [], workflows,
      runs: visibleRuns, counters: counts(runs, workflows.some(row => row.counters.received === null) ? null : workflows.reduce((sum, row) => sum + (row.counters.received || 0), 0)), externalSend: false as const }, actor, original, runs, lease.canManage);
  }
  async function activity(input: WorkforceActor, raw: { days: number }) {
    const actor = capturedActor(input), fields = structuredClone(raw);
    if (!fields || Object.keys(fields).length !== 1 || !Number.isSafeInteger(fields.days) || fields.days < 1 || fields.days > 90) workflowFailure("WORKFLOW_INPUT", 400);
    const { lease, admit } = await interactive(actor, "read"), runs = await listHostedIntakeFollowups({ tenantId: actor.tenantId, root: graphRoot, admit, assertCurrent: lease.assertCurrent });
    const end = at(), midnight = new Date(end); midnight.setUTCHours(0, 0, 0, 0);
    const start = midnight.getTime() - (fields.days - 1) * 86_400_000, allTime = emptyEvents(), period = emptyEvents(), buckets = new Map<string, EventCounts>();
    for (let day = start; day <= midnight.getTime(); day += 86_400_000) buckets.set(new Date(day).toISOString().slice(0, 10), emptyEvents());
    let undatedReviews = 0, undatedHandledTasks = 0;
    const event = (kind: keyof EventCounts, date: string | null) => {
      if (!date) { allTime[kind]++; return; }
      const time = Date.parse(date); if (!Number.isFinite(time) || time > end) workflowFailure("WORKFLOW_STORAGE", 503);
      allTime[kind]++; if (time < start) return;
      period[kind]++; const bucket = buckets.get(new Date(time).toISOString().slice(0, 10)); if (!bucket) workflowFailure("WORKFLOW_STORAGE", 503); bucket[kind]++;
    };
    for (const row of runs) {
      event("tasksCreated", row.createdAt);
      if (row.state !== "pending_review") { event(row.state === "approved" ? "reviewsApproved" : "reviewsRejected", row.reviewedAt); if (!row.reviewedAt) undatedReviews++; }
      for (const decision of row.taskDecisions) event(decision.decision === "handle" ? "handledEvents" : "reopenedEvents", decision.recordedAt);
      if (row.taskStatus === "done" && !row.taskHandledAt) undatedHandledTasks++;
    }
    await admit(); const graphFence = await prepareWorkGraphViewFence(runs); graphFence.assertCurrent();
    const current = counts(runs, null);
    return issue({ ok: true as const, tenant_id: actor.tenantId, schemaVersion: 1 as const, taskLifecycleVersion: 1 as const, canManage: lease.canManage,
      generatedAt: new Date(end).toISOString(), period: { days: fields.days, startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), timezone: "UTC" as const },
      coverage: { state: undatedReviews || undatedHandledTasks ? "partial" as const : "complete" as const, undatedReviews, undatedHandledTasks },
      totals: { allTime, period, current: { openTasks: current.openTasks, handledTasks: current.handledTasks, pendingReviews: current.pendingReviews } },
      dateBuckets: [...buckets].map(([date, events]) => ({ date, ...events })), externalSend: false as const }, actor, null, runs, lease.canManage);
  }
  async function enable(input: WorkforceActor, raw: unknown) {
    const actor = capturedActor(input), fields = parse(HostedIntakeEnableInput, raw), access = await interactive(actor, "manage"), lease = access.lease, inputDigest = hostedIntakeDigest(fields),
      admit = async () => { await access.admit(); requireReady(); }; await admit();
    await withWorkspaceDefinitionGate({ tenantId: actor.tenantId, root }, async gate => {
      await admit(); let document = await readHostedIntakeWorkflowDocument(actor.tenantId, root), activation = document?.activations.find(row => row.enableRequestId === fields.requestId);
      if (document?.activations.some(row => row.pauseRequestId === fields.requestId)) workflowFailure("WORKFLOW_CHANGED");
      if (activation && (activation.enabledByUserId !== lease.actorId || activation.enableInputDigest !== inputDigest || activation.state === "paused")) workflowFailure("WORKFLOW_CHANGED");
      if (activation?.state === "enabled") return;
      const configuration = await readCustomizationDocument(actor.tenantId, root);
      if (!activation) {
        const latest = latestFor(document?.activations || [], fields.workflowId), existing = configuration?.current.workflows.find(row => row.id === fields.workflowId), definition = existing || { ...hostedIntakeRecipeDefinition(), id: fields.workflowId };
        if (latest && latest.state !== "paused" || (latest?.version || 0) !== fields.expectedRevision) workflowFailure("WORKFLOW_CHANGED");
        if ((configuration?.current.version || 0) !== fields.expectedDefinitionVersion || !supportedHostedIntakeDefinition(definition) || hostedIntakeDefinitionDigest(definition) !== fields.expectedDefinitionDigest) workflowFailure("WORKFLOW_DEFINITION");
        if ((document?.activations.length || 0) >= HOSTED_INTAKE_WORKFLOW_LIMITS.activations) workflowFailure("WORKFLOW_CAPACITY");
        activation = { activationId: randomBytes(32).toString("base64url"), workflowId: fields.workflowId, recipe: HOSTED_INTAKE_RECIPE, formId: fields.formId,
          definitionVersion: (configuration?.current.version || 0) + (existing ? 0 : 1), definitionDigest: fields.expectedDefinitionDigest, version: 1, state: "preparing", enabledByUserId: lease.actorId,
          enabledAt: new Date(at()).toISOString(), enableRequestId: fields.requestId, enableExpectedRevision: fields.expectedRevision, enableInputDigest: inputDigest, boundary: [],
          plan: { previousVersion: configuration?.current.version || 0, previousDigest: configuration ? hostedIntakeDigest(configuration.current) : null, plannedDigest: "0".repeat(64), installDefinition: !existing } };
        activation.plan.plannedDigest = hostedIntakeDigest(plannedHostedIntakeConfiguration(configuration, actor.tenantId, activation));
      }
      const pending = activation;
      await withHostedIntakeSource({ tenantId: actor.tenantId, formId: fields.formId, root: intakeRoot, now, authorize: lease.authorize }, async snapshot => {
        const sourceCurrent = () => { requireReady(); snapshot.assertCurrent(); };
        const original = document?.activations.find(row => row.activationId === pending.activationId);
        if (!original) { pending.boundary = snapshot.submissions.map(row => row.submissionId); document = await writeHostedIntakeWorkflowDocument(gate, actor.tenantId, document || null, [...(document?.activations || []), pending], { root, admit, assertSourceCurrent: sourceCurrent }); await testPhase?.("prepared"); }
        else if (pending.boundary.some(id => !snapshot.submissions.some(row => row.submissionId === id))) workflowFailure("WORKFLOW_SOURCE");
        await publishPreparedHostedIntakeDefinition(gate, actor.tenantId, pending, { root, admit, assertSourceCurrent: sourceCurrent }); await testPhase?.("definition_published");
        assertDefinition(pending, await readHostedIntakeWorkflowDefinition(actor.tenantId, pending.workflowId, root)); await admit(); sourceCurrent();
        await writeHostedIntakeWorkflowDocument(gate, actor.tenantId, document || null, document!.activations.map(row => row.activationId === pending.activationId ? { ...row, state: "enabled", version: row.version + 1 } : row), { root, admit, assertSourceCurrent: sourceCurrent });
      });
    });
    return status(actor);
  }
  async function pause(input: WorkforceActor, raw: unknown) {
    const actor = capturedActor(input), fields = parse(HostedIntakePauseInput, raw), { lease, admit } = await interactive(actor, "manage");
    await withWorkspaceDefinitionGate({ tenantId: actor.tenantId, root }, async gate => { await admit(); const document = await readHostedIntakeWorkflowDocument(actor.tenantId, root), activation = document?.activations.find(row => row.activationId === fields.activationId);
      if (!document || !activation) workflowFailure("WORKFLOW_NOT_FOUND", 404);
      if (activation.state === "paused" && activation.pauseRequestId === fields.requestId && activation.pausedByUserId === lease.actorId && activation.pauseExpectedRevision === fields.expectedRevision) return;
      if (activation.state === "paused" || activation.version !== fields.expectedRevision || document.activations.some(row => row.enableRequestId === fields.requestId || row.pauseRequestId === fields.requestId)) workflowFailure("WORKFLOW_CHANGED");
      await writeHostedIntakeWorkflowDocument(gate, actor.tenantId, document, document.activations.map(row => row.activationId === activation.activationId ? { ...row, state: "paused", version: row.version + 1,
        pausedAt: new Date(at()).toISOString(), pausedByUserId: lease.actorId, pauseRequestId: fields.requestId, pauseExpectedRevision: fields.expectedRevision } : row), { root, admit }); });
    return status(actor);
  }
  async function execute(tenantId: string, activationId: string, expectedRevision?: number, interactiveAdmit?: () => Promise<void>, limit: number = HOSTED_INTAKE_WORKFLOW_LIMITS.batch) {
    return withWorkspaceDefinitionGate({ tenantId, root }, async () => {
      requireReady(); await interactiveAdmit?.(); const document = await readHostedIntakeWorkflowDocument(tenantId, root), activation = document?.activations.find(row => row.activationId === activationId);
      if (!activation) workflowFailure("WORKFLOW_NOT_FOUND", 404); if (activation.state !== "enabled" || expectedRevision !== undefined && activation.version !== expectedRevision) workflowFailure("WORKFLOW_CHANGED");
      assertDefinition(activation, await readHostedIntakeWorkflowDefinition(tenantId, activation.workflowId, root));
      const admit = async () => { await interactiveAdmit?.(); await standing(activation, tenantId); requireReady(); };
      await admit(); return withHostedIntakeSource({ tenantId, formId: activation.formId, root: intakeRoot, now, authorize: async () => { await admit(); return true; } }, async snapshot => {
        const old = await listHostedIntakeFollowups({ tenantId, root: graphRoot, admit }), seen = new Set(old.filter(row => row.activationId === activation.activationId).map(row => row.submissionId)),
          pending = snapshot.submissions.filter(row => !activation.boundary.includes(row.submissionId) && !seen.has(row.submissionId)).slice(0, limit), results = [];
        for (const row of pending) results.push(await commitHostedIntakeFollowup({ tenantId, actorId: activation.enabledByUserId, activationId: activation.activationId, workflowId: activation.workflowId,
          definitionDigest: activation.definitionDigest, formId: snapshot.formId, submissionId: row.submissionId, sourceDigest: row.contentHash, sourceProof: snapshot.source(row.submissionId), root: graphRoot, admit, assertCurrent: () => { requireReady(); snapshot.assertCurrent(); } }));
        return { processed: results.filter(row => !row.replayed).length, remaining: Math.max(0, snapshot.submissions.filter(row => !activation.boundary.includes(row.submissionId) && !seen.has(row.submissionId)).length - pending.length) };
      });
    });
  }
  async function run(input: WorkforceActor, raw: unknown) { const actor = capturedActor(input), fields = parse(HostedIntakeRunInput, raw), { admit } = await interactive(actor, "manage"); await execute(actor.tenantId, fields.activationId, fields.expectedRevision, admit); return status(actor); }
  async function runDue() {
    if (!ready()) return { visited: 0, processed: 0, attention: 1, busy: false };
    if (ticking) return { visited: 0, processed: 0, attention: 0, busy: true }; ticking = true;
    try { const scan = await listHostedIntakeWorkflowTenants({ root, after: nextTenant, limit: HOSTED_INTAKE_WORKFLOW_LIMITS.tenants }); nextTenant = scan.next || undefined; let processed = 0, attention = scan.attention;
      for (const tenantId of scan.tenants) try { const document = await readHostedIntakeWorkflowDocument(tenantId, root);
        const enabled = document?.activations.filter(row => row.state === "enabled") || [], start = (nextActivation.get(tenantId) || 0) % (enabled.length || 1); let tenantProcessed = 0;
        for (let offset = 0; offset < Math.min(2, enabled.length) && tenantProcessed < 2; offset++) { const activation = enabled[(start + offset) % enabled.length];
          nextActivation.set(tenantId, (start + offset + 1) % enabled.length); try { const count = (await execute(tenantId, activation.activationId, undefined, undefined, 2 - tenantProcessed)).processed; processed += count; tenantProcessed += count; } catch { attention++; } }
      } catch { attention++; }
      return { visited: scan.tenants.length, processed, attention, busy: false };
    } finally { ticking = false; }
  }
  async function prepareViewFence(view: object) {
    const witness = issued.get(view); if (!witness) workflowFailure("WORKFLOW_AUTHORITY", 403);
    const { lease, admit } = await interactive(witness.actor, "read"); if (lease.canManage !== witness.canManage) workflowFailure("WORKFLOW_AUTHORITY", 403);
    const graph = await prepareWorkGraphViewFence(witness.graph); await admit(); const start = at(), deadline = performance.now() + 30_000; let highwater = start;
    const guard = { assertCurrent() { const current = at(); if (current < highwater || current >= start + 30_000 || performance.now() >= deadline || hostedIntakeDigest(view) !== witness.fingerprint) workflowFailure("WORKFLOW_CHANGED");
      highwater = current; lease.assertCurrent(); graph.assertCurrent(); if (witness.head) assertHead(witness.actor.tenantId, witness.head); if (ready() !== witness.maintenanceReady) workflowFailure("WORKFLOW_CHANGED"); } };
    guard.assertCurrent(); return guard;
  }
  return Object.freeze({ status, enable, pause, run, activity, receipts: status, runDue, prepareViewFence });
}
export type HostedIntakeWorkflowService = ReturnType<typeof createHostedIntakeWorkflowService>;
