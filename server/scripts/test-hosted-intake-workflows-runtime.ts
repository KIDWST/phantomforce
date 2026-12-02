import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { AccessSession } from "../src/access/session.js";
import { createWorkspaceIntake, patchWorkspaceIntake, submitWorkspaceIntake, triageWorkspaceIntake, withHostedIntakeSource } from "../src/business-workspaces/workspace-intake-store.js";
import { configurationDocumentPath, hostedIntakeWorkflowsDocumentPath } from "../src/customization/definition-gate.js";
import { readCustomizationDocument, persistConfiguration } from "../src/customization/customization-store.js";
import { createWorkforceAuthority } from "../src/workforce/workforce-authority.js";
import { createHostedIntakeWorkflowService } from "../src/workforce/hosted-intake-workflows-service.js";
import { listHostedIntakeWorkflowTenants, readHostedIntakeWorkflowDocument, type HostedIntakeEnableFields } from "../src/workforce/hosted-intake-workflows-store.js";
import { decideWorkAction, getWorkGraphDocument } from "../src/workforce/work-graph.js";
import { startHostedIntakeWorkflowRunner } from "../src/workforce/hosted-intake-workflows-runner.js";

if (process.argv[2] === "--worker") {
  const [root, intakeRoot, graphRoot, tenantId, userId] = process.argv.slice(3);
  if ([root, intakeRoot, graphRoot].some(value => !resolve(value).startsWith(resolve(tmpdir()) + sep) || !value.includes("pf-internal-workflow-runtime-"))) throw Error("Synthetic worker requires its named temporary root");
  const authority = createWorkforceAuthority({ loadLogin: async () => undefined, loadEnablingUser: async (id, scope) => id === userId && scope === tenantId ? { userId: id, tenantId: scope, role: "owner", canWrite: true } : undefined });
  globalThis.fetch = (async () => { throw Error("Synthetic restart worker never calls a provider"); }) as typeof fetch;
  console.log(JSON.stringify(await createHostedIntakeWorkflowService({ authority, root, intakeRoot, graphRoot }).runDue())); process.exit(0);
}

const directory = await mkdtemp(join(tmpdir(), "pf-internal-workflow-runtime-")), root = join(directory, "definitions"), intakeRoot = join(directory, "intake"), graphRoot = join(directory, "graph"),
  tenantId = "workflow-business-a", userId = "fixture-workflow-owner", authSessionId = "fixture-workflow-login-original", actor = { tenantId, userId, authSessionId }, now = Date.now(), nonce = () => randomBytes(32).toString("base64url");
let role = "owner", revoked = false, writable = true, crash: "prepared" | "definition_published" | "" = "", providerCalls = 0, checks = 0;
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw Error("No provider request is authorized by this fixture"); }) as typeof fetch;
const authority = createWorkforceAuthority({ now: () => now, loadLogin: async id => revoked ? undefined : ({ id: "db:" + id, userId, authSessionId: id,
  memberships: [{ orgId: tenantId, orgName: "Synthetic workflow business", role }], orgId: tenantId, clientId: tenantId, role: "client" }) as AccessSession,
  loadEnablingUser: async (id, scope) => scope === tenantId && id === userId ? { userId: id, tenantId: scope, role, canWrite: writable } : undefined });
const service = () => createHostedIntakeWorkflowService({ authority, root, intakeRoot, graphRoot, now: () => now, testPhase: async phase => { if (crash === phase) { crash = ""; throw Error("Synthetic process interruption"); } } });
let runtime = service();
const check = (condition: unknown, detail: string) => { assert.ok(condition, detail); checks++; };
const rejects = async (work: Promise<unknown>, code?: string) => { await assert.rejects(work, error => !code || (error as { code?: string }).code === code); checks++; };
async function submit(formId: string, key = nonce(), scope = tenantId) { return submitWorkspaceIntake(scope, formId, { idempotencyKey: key, kind: "question", name: "Private Visitor Fixture", email: "visitor@fixture.example", message: "PRIVATE FIXTURE INTAKE MESSAGE", startedAt: now - 2000, website: "" }, { root: intakeRoot, now: () => now }); }
function enableBody(view: Awaited<ReturnType<typeof runtime.status>>, formId: string): HostedIntakeEnableFields { const row = view.workflows.find(row => row.workflowId === "hosted_intake_followup")!;
  return { workflowId: row.workflowId, expectedDefinitionVersion: row.definitionVersion, expectedDefinitionDigest: row.definitionDigest, formId, expectedRevision: row.revision, requestId: nonce() }; }
try {
  const form = await createWorkspaceIntake(tenantId, { expectedVersion: 0, idempotencyKey: nonce() }, { root: intakeRoot, now: () => now, authorize: () => true });
  await patchWorkspaceIntake(tenantId, { expectedVersion: 1, enabled: true }, { root: intakeRoot, now: () => now, authorize: () => true });
  const historical = await submit(form.form.formId), initial = await runtime.status(actor), body = enableBody(initial, form.form.formId);
  check(initial.workflows[0].state === "off" && initial.workflows[0].canEnable, "A real enabled intake form exposes an explicit off recipe");
  check(await readCustomizationDocument(tenantId, root) === null && await readHostedIntakeWorkflowDocument(tenantId, root) === null, "GET status does not install a definition or activation");
  check((await runtime.runDue()).processed === 0, "Absent activations never process historical submissions");
  const enabled = await runtime.enable(actor, body), active = enabled.workflows[0];
  check(active.state === "enabled" && active.revision === 2 && active.definitionVersion === 1, "One explicit enable installs the definition and activates only after the prepared receipt");
  check((await readHostedIntakeWorkflowDocument(tenantId, root))!.activations[0].boundary.includes(historical.receiptId), "Activation excludes exact original source IDs, not timestamp guesses");
  const journal = await readFile(hostedIntakeWorkflowsDocumentPath(tenantId, root)); await runtime.enable(actor, body);
  check((await readFile(hostedIntakeWorkflowsDocumentPath(tenantId, root))).equals(journal), "Lost enable response retry keeps the original activation and boundary");
  check((await runtime.runDue()).processed === 0, "Enabling does not catch up preexisting submissions");
  const requestId = nonce(), received = await submit(form.form.formId, requestId); await submit(form.form.formId, requestId);
  check((await runtime.runDue()).processed === 1, "A new submission at the same clock instant creates one internal follow-up");
  check((await runtime.runDue()).processed === 0, "Retry and scheduler replay never duplicate accepted source work");
  await triageWorkspaceIntake(tenantId, received.receiptId, { expectedVersion: 1, notes: "PRIVATE TRIAGE NOTE", status: "open" }, { root: intakeRoot, now: () => now, authorize: () => true });
  await patchWorkspaceIntake(tenantId, { expectedVersion: 2, title: "Renamed synthetic intake" }, { root: intakeRoot, now: () => now, authorize: () => true });
  check((await runtime.runDue()).processed === 0, "Triage and form renaming cannot create another immutable submission event");
  const first = await runtime.status(actor), work = await getWorkGraphDocument(tenantId, userId, graphRoot), firstRun = first.runs[0];
  check(work.tasks.length === 1 && work.actions.length === 2 && first.counters.pendingReviews === 1, "Task, owner review and verified task receipt share the actual graph");
  check(!JSON.stringify(work).includes("Private Visitor Fixture") && !JSON.stringify(work).includes("visitor@fixture.example") && !JSON.stringify(work).includes("PRIVATE FIXTURE INTAKE MESSAGE"), "No visitor identity or content enters shared graph records");
  check(!JSON.stringify(first).includes(received.receiptId) && !JSON.stringify(first).includes("PRIVATE FIXTURE"), "Workflow metadata contains safe receipt locators, not source content");
  const reviewLease = await authority.interactive(actor, "manage");
  const meta = work.actions.find(row => row.id === firstRun.reviewActionId)!.metadata!.hostedIntakeFollowup!;
  await withHostedIntakeSource({ tenantId, formId: meta.formId, root: intakeRoot, now: () => now, authorize: reviewLease.authorize }, async snapshot => {
    await decideWorkAction({ tenantId, actionId: firstRun.reviewActionId, actor: userId, decision: "approve", root: graphRoot,
      expectedHostedSource: { formId: meta.formId, submissionId: meta.submissionId, sourceDigest: meta.sourceDigest },
      admit: async () => { await reviewLease.authorize(); }, assertCurrent: () => { reviewLease.assertCurrent(); snapshot.assertCurrent(); } });
  });
  const decided = await runtime.status(actor), afterDecision = await getWorkGraphDocument(tenantId, userId, graphRoot);
  check(decided.counters.outcomes === 1 && decided.runs[0].outcomeReceiptId && afterDecision.notes.length === 1, "Owner approval saves a real internal outcome and durable receipt");
  check(afterDecision.tasks[0].status === "open", "An internal review receipt does not fabricate completion of the owner's follow-up task");
  const paused = await runtime.pause(actor, { activationId: active.activationId, expectedRevision: active.revision, requestId: nonce() });
  await submit(form.form.formId); check((await runtime.runDue()).processed === 0 && paused.workflows[0].state === "paused", "An explicit pause fences future internal work");
  await rejects(runtime.run(actor, { activationId: active.activationId, expectedRevision: active.revision }), "WORKFLOW_CHANGED");
  const resumed = await runtime.enable(actor, enableBody(await runtime.status(actor), form.form.formId)), second = resumed.workflows[0];
  check(second.activationId !== active.activationId && (await runtime.runDue()).processed === 0, "Re-enabling creates a new explicit boundary and never catches up paused submissions");
  await submit(form.form.formId);
  const child = () => promisify(execFile)(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--worker", root, intakeRoot, graphRoot, tenantId, userId], { timeout: 15_000, windowsHide: true });
  const workers = await Promise.all([child(), child()]);
  check(workers.reduce((sum, value) => sum + JSON.parse(value.stdout).processed, 0) === 1 && (await runtime.status(actor)).runs.length === 2, "Two real processes reload standing activation and preserve one task/review pair per source");
  runtime = service(); check((await runtime.status(actor)).runs.length === 2 && (await runtime.runDue()).processed === 0, "Restart rehydrates durable activations and original deduplication receipts");
  let maintenanceReady = true;
  const gated = createHostedIntakeWorkflowService({ authority, root, intakeRoot, graphRoot, now: () => now, maintenanceReady: () => maintenanceReady }), readyView = await gated.status(actor), readyFence = await gated.prepareViewFence(readyView);
  maintenanceReady = false;
  check((await gated.runDue()).processed === 0 && (await gated.runDue()).attention === 1, "Unverified maintenance makes startup a bounded no-op with attention");
  const notReady = await gated.status(actor); check(notReady.workflows[0].state === "attention" && !notReady.workflows[0].canEnable && notReady.workflows[0].counters.received === null, "Missing startup verification never reports an enabled runner or a synthetic received zero");
  await rejects(gated.enable(actor, body), "WORKFLOW_STARTUP"); await rejects(gated.run(actor, { activationId: second.activationId, expectedRevision: second.revision }), "WORKFLOW_STARTUP");
  assert.throws(readyFence.assertCurrent); checks++; maintenanceReady = true;
  const fenceView = await runtime.status(actor), fence = await runtime.prepareViewFence(fenceView); fence.assertCurrent();
  await rejects(runtime.prepareViewFence(structuredClone(fenceView)), "WORKFLOW_AUTHORITY");
  await submit(form.form.formId); assert.throws(fence.assertCurrent); checks++;
  revoked = true; await rejects(runtime.prepareViewFence(fenceView)); revoked = false;
  role = "member"; const member = await runtime.status(actor); check(!member.canManage && !member.forms.length && !member.workflows.length && !member.runs.length, "Members cannot read private activation, source or owner-recovery metadata");
  check((await runtime.runDue()).processed === 0, "Standing execution reloads the original enabling user's current role");
  await rejects(runtime.enable(actor, body)); role = "owner";
  writable = false; check((await runtime.runDue()).processed === 0, "Standing execution also requires a currently writable account"); writable = true;
  const currentConfig = (await readCustomizationDocument(tenantId, root))!;
  await persistConfiguration({ configuration: { ...currentConfig.current, version: currentConfig.current.version + 1, updatedAt: new Date(now).toISOString(), workflows: currentConfig.current.workflows.map(row => ({ ...row, name: "Changed rule requiring review", enabled: true })) },
    actor: userId, summary: "Synthetic changed definition", eventType: "published", root, authorize: () => true });
  check((await runtime.status(actor)).workflows[0].state === "attention" && (await runtime.runDue()).processed === 0, "Changing a published rule or a declarative enabled flag cannot retarget or reactivate execution");

  // Both interruption windows use distinct isolated tenant roots and real source storage.
  for (const phase of ["prepared", "definition_published"] as const) {
    const crashRoot = join(directory, phase), crashing = createHostedIntakeWorkflowService({ authority, root: crashRoot, intakeRoot, graphRoot: join(directory, phase + "-graph"), now: () => now,
      testPhase: async point => { if (point === phase && crash) { crash = ""; throw Error("Synthetic crash"); } } });
    const before = await crashing.status(actor), request = enableBody(before, form.form.formId); crash = phase;
    await rejects(crashing.enable(actor, request)); const preparing = await crashing.status(actor);
    check(preparing.workflows[0].state === "preparing" && preparing.workflows[0].recovery?.enable.requestId === request.requestId, "Interrupted enable exposes only the original owner's exact explicit recovery request");
    check((await crashing.runDue()).processed === 0, "Startup cannot auto-finish an interrupted activation");
    await rejects(crashing.enable(actor, { ...request, formId: "Z".repeat(43) }), "WORKFLOW_CHANGED");
    const completed = await crashing.enable(actor, preparing.workflows[0].recovery!.enable);
    check(completed.workflows[0].state === "enabled" && completed.workflows[0].definitionVersion === 1, "Same-owned explicit retry verifies the exact old/planned definition and completes once");
    check((await readCustomizationDocument(tenantId, crashRoot))!.versions.length === 1, "Recovery does not duplicate definition publication history");
  }
  const revokeRoot = join(directory, "revoke-prepared"), revokeRuntime = createHostedIntakeWorkflowService({ authority, root: revokeRoot, intakeRoot, graphRoot: join(directory, "revoke-graph"), now: () => now,
    testPhase: async phase => { if (phase === "prepared") writable = false; } }), revokeRequest = enableBody(await revokeRuntime.status(actor), form.form.formId);
  await rejects(revokeRuntime.enable(actor, revokeRequest)); writable = true;
  check((await revokeRuntime.status(actor)).workflows[0].state === "preparing" && await readCustomizationDocument(tenantId, revokeRoot) === null, "Role/account loss after preparation cannot publish or activate the planned definition");
  check((await revokeRuntime.runDue()).processed === 0, "Restored membership cannot silently finish a previously interrupted grant");
  const preservedPath = hostedIntakeWorkflowsDocumentPath(tenantId, root), preserved = await readFile(preservedPath), damaged = JSON.parse(preserved.toString());
  damaged.activations[0].boundary.push(damaged.activations[0].boundary[0]); await writeFile(preservedPath, JSON.stringify(damaged));
  await rejects(readHostedIntakeWorkflowDocument(tenantId, root), "WORKFLOW_STORAGE");
  check((await readFile(preservedPath, "utf8")) === JSON.stringify(damaged), "Conflicting boundary data is preserved, never normalized away"); await writeFile(preservedPath, preserved);
  const corruptPath = join(dirname(preservedPath), "workflows_" + "0".repeat(64) + ".json"), corrupt = JSON.stringify({ schemaVersion: 999, tenantId: "unrecognized" }); await writeFile(corruptPath, corrupt);
  const inventory = await listHostedIntakeWorkflowTenants({ root });
  check(inventory.tenants.includes(tenantId) && inventory.attention === 1 && await readFile(corruptPath, "utf8") === corrupt, "A corrupt inventory sibling reports attention without starving valid tenants or deleting bytes");
  await rejects(runtime.enable({ ...actor, tenantId: "workflow-business-b" }, body));
  check(providerCalls === 0, "Every enable, startup, task, approval and recovery performed zero provider requests");
  let startup = 0; const stop = startHostedIntakeWorkflowRunner({ runDue: async () => { startup++; return { processed: 0, attention: 0 }; } } as never);
  await new Promise(resolve => setImmediate(resolve)); stop(); check(startup === 1, "The isolated runner performs one fixed startup wake and can be stopped");
  console.log(`Hosted intake workflow runtime: ${checks} checks passed; real isolated stores, synthetic authority, no provider work.`);
} finally { globalThis.fetch = originalFetch; await rm(directory, { recursive: true, force: true }); }
