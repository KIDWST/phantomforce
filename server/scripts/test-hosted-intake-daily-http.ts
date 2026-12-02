/** Actual HTTP/source/graph lifecycle. Synthetic temp state only; no provider,
 * real login, environment file or database is read by this fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createWorkspaceIntake, patchWorkspaceIntake, submitWorkspaceIntake, triageWorkspaceIntake, workspaceIntakeDocumentPath } from "../src/business-workspaces/workspace-intake-store.js";
import { createWorkforceAuthority } from "../src/workforce/workforce-authority.js";
import { registerWorkforceRoutes } from "../src/workforce/workforce-routes.js";
import { createHostedIntakeWorkflowService } from "../src/workforce/hosted-intake-workflows-service.js";
import { getWorkGraphDocument } from "../src/workforce/work-graph.js";
import { graphChecksum } from "../src/workforce/work-graph-schema.js";

const { parseIntakeWorkflowMetadata, parseIntakeWorkflowActivity, createIntakeWorkflowClient } = await import(new URL("../../app/js/intake-workflow-client.js", import.meta.url).href);
// Test the exact shipped274 client, rather than a reconstruction of its schema
// check. It must reject new task semantics before an old panel can claim open.
const legacyClientSource = execFileSync("git", ["show", "9911956161bc091688eac5bd6fa7d2536edae658:app/js/intake-workflow-client.js"],
  { cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8", maxBuffer: 1024 * 1024 });
const legacyClient = await import("data:text/javascript;base64," + Buffer.from(legacyClientSource).toString("base64"));
const directory = await mkdtemp(join(tmpdir(), "pf-intake-daily-http-")), root = join(directory, "definitions"), intakeRoot = join(directory, "intake"), graphRoot = join(directory, "graph"),
  tenant = "hot-flash-docs", peer = "gridiron-queens", userId = "synthetic-owner", sessionId = "synthetic-daily-session", origin = "https://app.phantomforce.online",
  base = "/api/workforce/workflows/intake-review", activityPath = base + "/activity?days=7", nonce = () => randomBytes(32).toString("base64url");
let role = "owner", member = true, loginValid = true, writable = true, ready = true, checks = 0, providerCalls = 0, clock = Date.now,
  sendHold: { url: string; entered(): void; wait: Promise<void> } | undefined;
const check = (condition: unknown, label: string) => { assert.ok(condition, label); checks++; }, equal = (value: unknown, wanted: unknown, label: string) => { assert.deepEqual(value, wanted, label); checks++; };
const realFetch = globalThis.fetch; globalThis.fetch = (async () => { providerCalls++; throw Error("No external call is authorized by this fixture"); }) as typeof fetch;
function hold() { let entered!: () => void, resume!: () => void; const reached = new Promise<void>(resolve => entered = resolve), wait = new Promise<void>(resolve => resume = resolve); return { entered, resume, reached, wait }; }
function session(): AccessSession { return { id: "db:" + sessionId, userId, authSessionId: sessionId, label: "Synthetic login", role: "client", canManageAccess: false,
  memberships: member ? [{ orgId: tenant, orgName: "Synthetic", role: role as "owner" }] : [] }; }
const authority = createWorkforceAuthority({ loadLogin: async id => loginValid && id === sessionId ? session() : undefined,
  loadEnablingUser: async (id, scope) => id === userId && scope === tenant && member ? { userId, tenantId: tenant, role, canWrite: writable } : undefined });
const service = createHostedIntakeWorkflowService({ authority, root, intakeRoot, graphRoot, now: () => clock(), maintenanceReady: () => ready }), app = Fastify({ logger: false });
app.addHook("onSend", async (request, _reply, payload) => { if (sendHold && request.url === sendHold.url) { const held = sendHold; sendHold = undefined; held.entered(); await held.wait; } return payload; });
registerWorkforceRoutes(app, { authority, workflowService: service, graphRoot, intakeRoot, maintenanceReady: () => ready, authorize: (request, reply) => {
  if (request.headers.authorization !== "Bearer synthetic-daily") { reply.code(401).send({ ok: false }); return; } return session(); } });
const headers = (scope = tenant) => ({ authorization: "Bearer synthetic-daily", "x-phantomforce-business": scope, origin, "content-type": "application/json" }),
  request = (url: string, body?: object, scope = tenant) => app.inject({ method: body ? "POST" : "GET", url, headers: headers(scope), ...(body ? { payload: body } : {}) }),
  intakeOptions = { root: intakeRoot, authorize: () => true }, graphPath = join(graphRoot, tenant + ".json");
async function submit(formId: string) { return submitWorkspaceIntake(tenant, formId, { idempotencyKey: nonce(), kind: "question", name: "Private Synthetic Visitor", email: "private@example.test", message: "PRIVATE DAILY SOURCE BODY", startedAt: Date.now() - 2000, website: "" }, { root: intakeRoot }); }
try {
  equal((await app.inject({ method: "GET", url: activityPath })).statusCode, 401, "Anonymous activity reads require authentication");
  let response = await request(activityPath); equal(response.statusCode, 200, "An actual empty graph is a successful known observation");
  equal(response.json().totals, { allTime: { tasksCreated: 0, reviewsApproved: 0, reviewsRejected: 0, handledEvents: 0, reopenedEvents: 0 }, period: { tasksCreated: 0, reviewsApproved: 0, reviewsRejected: 0, handledEvents: 0, reopenedEvents: 0 }, current: { openTasks: 0, handledTasks: 0, pendingReviews: 0 } }, "Empty canonical activity has factual zero counts");
  equal(response.json().dateBuckets.length, 7, "The requested UTC period contains exactly seven inclusive calendar days");
  equal(response.json().period.endAt, response.json().generatedAt, "The period ends at the actual response observation");
  check(response.json().period.startAt.endsWith("T00:00:00.000Z"), "The activity period starts at a UTC calendar boundary");
  for (const days of ["0", "91", "1.5", "NaN"]) equal((await request(base + "/activity?days=" + days)).statusCode, 400, "Invalid period is rejected: " + days);
  equal((await request(base + "/activity?unexpected=1")).statusCode, 400, "Unknown activity fields cannot broaden the query");
  const form = (await createWorkspaceIntake(tenant, { expectedVersion: 0, idempotencyKey: nonce() }, intakeOptions)).form;
  await patchWorkspaceIntake(tenant, { expectedVersion: 1, enabled: true }, intakeOptions);
  const initial = (await request(base)).json(), selected = initial.workflows[0], enabled = (await request(base + "/enable", { workflowId: selected.workflowId,
    expectedDefinitionVersion: selected.definitionVersion, expectedDefinitionDigest: selected.definitionDigest, formId: form.formId, requestId: nonce(), expectedRevision: selected.revision })).json(), active = enabled.workflows[0];
  const firstSource = await submit(form.formId); await submit(form.formId);
  equal((await request(base + "/run", { activationId: active.activationId, expectedRevision: active.revision })).statusCode, 200, "The real enabled recipe creates two canonical tasks");
  let metadata = (await request(base)).json(), first = metadata.runs[0], second = metadata.runs[1];
  equal(metadata.taskLifecycleVersion, 1, "Metadata explicitly advertises current task lifecycle support");
  equal([metadata.counters.openTasks, metadata.counters.handledTasks, metadata.counters.pendingReviews], [2, 0, 2], "Open tasks are counted independently from pending reviews");
  equal([first.taskRevision, first.taskStatus, first.taskHandledAt, first.reviewedAt], [1, "open", null, null], "New tasks expose revision one and no invented decision timestamps");
  check(!JSON.stringify(metadata).includes("sourceDigest") && !JSON.stringify(metadata).includes("submissionId") && !JSON.stringify(metadata).includes("PRIVATE DAILY"), "Manager metadata never exposes original source locators or bodies");
  // Synthetic retained history: make only task creation old. Actual subsequent
  // reviews/commands remain stamped by the production core, proving event dates.
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString(), historical = JSON.parse(await readFile(graphPath, "utf8"));
  for (const action of historical.actions.filter((row: { type: string }) => row.type === "task.create")) action.createdAt = old;
  for (const task of historical.tasks) task.createdAt = old;
  historical.checksum = graphChecksum(historical); await writeFile(graphPath, JSON.stringify(historical));
  const path = "/api/workforce/tasks/" + first.taskId + "/decision", command = { decision: "handle", expectedRevision: 1, requestId: nonce() };
  equal((await request(path, { ...command, requestId: "guessable" })).statusCode, 400, "A short retry key is not accepted");
  equal((await request(path, { ...command, expectedRevision: 0 })).statusCode, 400, "A task command requires an exact positive revision");
  equal((await request(path, { ...command, tenant_id: peer })).statusCode, 403, "Body scope cannot retarget the original workspace");
  role = "member"; equal((await request(path, command)).statusCode, 403, "Current members cannot record manager work"); role = "owner";
  equal((await request(path, command, peer)).statusCode, 403, "A different workspace cannot borrow the original manager");
  equal((await request("/api/workforce/tasks/" + randomUUID() + "/decision", command)).statusCode, 404, "Unknown tasks cannot be completed through the hosted recipe");
  const handled = await request(path, command); equal(handled.statusCode, 200, "An explicit manager can record work handled before review");
  equal([handled.json().run.taskStatus, handled.json().run.taskRevision, handled.json().run.state, handled.json().externalSend], ["done", 2, "pending_review", false], "Manual handling does not approve the review or claim an external send");
  equal(Object.keys(handled.json().decision).sort(), ["decision", "receiptId", "recordedAt", "requestId", "taskRevision"].sort(), "The public command receipt exposes only the agreed safe fields");
  check(!handled.body.includes("sourceDigest") && !handled.body.includes("submissionId") && !handled.body.includes(userId) && !handled.body.includes("PRIVATE DAILY"), "A command response contains no original private source or actor identity");
  equal((await request(path, command)).json().replayed, true, "The exact nonce/command recovers its durable receipt");
  equal((await request(path, { ...command, requestId: nonce() })).statusCode, 409, "A different stale command cannot overwrite the task");
  equal((await request(path, { ...command, decision: "reopen" })).statusCode, 409, "A reused nonce with an edited command conflicts");
  await patchWorkspaceIntake(tenant, { expectedVersion: 2, enabled: false }, intakeOptions);
  equal((await request(base + "/pause", { activationId: active.activationId, expectedRevision: active.revision, requestId: nonce() })).statusCode, 200, "The workflow can be paused without losing existing work");
  const reopen = { decision: "reopen", expectedRevision: 2, requestId: nonce() }, reopened = await request(path, reopen);
  equal(reopened.statusCode, 200, "Existing manual work can be reopened while source and workflow are paused");
  equal([reopened.json().run.taskStatus, reopened.json().run.taskRevision], ["open", 3], "Reopening advances only the canonical task revision");
  const replay = (await request(path, command)).json(); equal(replay.decision, handled.json().decision, "A retry after later edits retains its original receipt");
  equal([replay.run.taskStatus, replay.run.taskRevision], ["open", 3], "That retry returns the CURRENT task rather than undoing a later reopen");
  const nextHandle = { decision: "handle", expectedRevision: 3, requestId: nonce() }, sourceFile = workspaceIntakeDocumentPath(tenant, intakeRoot), sourceBytes = await readFile(sourceFile), sourceDoc = JSON.parse(sourceBytes.toString());
  sourceDoc.form.id = nonce(); await writeFile(sourceFile, JSON.stringify(sourceDoc));
  equal((await request(path, nextHandle)).statusCode, 404, "A replaced original form cannot authorize a manual command");
  equal((await getWorkGraphDocument(tenant, userId, graphRoot)).tasks.find(row => row.id === first.taskId)!.status, "open", "A failed original-source fence leaves task state untouched");
  await writeFile(sourceFile, sourceBytes);
  const sourceHold = hold(); sendHold = { ...sourceHold, url: path }; const triageResponse = request(path, nextHandle); await sourceHold.reached;
  await triageWorkspaceIntake(tenant, firstSource.receiptId, { expectedVersion: 1, status: "open" }, intakeOptions); sourceHold.resume();
  equal((await triageResponse).statusCode, 200, "Unrelated triage changes do not falsely invalidate an immutable original source");
  equal((await request("/api/workforce/actions/" + first.reviewActionId + "/decision", { decision: "approve" })).statusCode, 200, "Review approval remains a separate explicit decision");
  equal((await request("/api/workforce/actions/" + second.reviewActionId + "/decision", { decision: "reject" })).statusCode, 200, "Review rejection is retained as its own actual event");
  metadata = (await request(base)).json(); first = metadata.runs.find((row: { taskId: string }) => row.taskId === first.taskId); second = metadata.runs.find((row: { taskId: string }) => row.taskId === second.taskId);
  equal([metadata.counters.openTasks, metadata.counters.handledTasks, metadata.counters.outcomes], [1, 1, 2], "Review outcomes never imply that the still-open sibling was handled");
  equal(first.taskDecisions.map((row: { decision: string }) => row.decision), ["handle", "reopen", "handle"], "All real manual decisions survive in chronological revision order");
  check(first.reviewedAt !== first.createdAt && second.reviewedAt !== second.createdAt, "Review dates come from actual approval/rejection rather than old task creation");
  response = await request(activityPath); equal(response.statusCode, 200, "Actual dated activity succeeds after real decisions"); const activity = response.json();
  equal(activity.totals.allTime, { tasksCreated: 2, reviewsApproved: 1, reviewsRejected: 1, handledEvents: 2, reopenedEvents: 1 }, "All-time activity counts each retained canonical event");
  equal(activity.totals.period, { tasksCreated: 0, reviewsApproved: 1, reviewsRejected: 1, handledEvents: 2, reopenedEvents: 1 }, "The period uses actual review/command dates, excluding old task creation");
  equal(activity.totals.current, { openTasks: 1, handledTasks: 1, pendingReviews: 0 }, "Current state remains distinct from dated event totals");
  equal(activity.coverage, { state: "complete", undatedReviews: 0, undatedHandledTasks: 0 }, "Complete dated evidence is labeled explicitly");
  equal(activity.dateBuckets.reduce((sum: number, row: { handledEvents: number }) => sum + row.handledEvents, 0), 2, "UTC date buckets retain both handles, including the one before reopening");
  check(!response.body.includes(first.taskId) && !response.body.includes(first.reviewActionId) && !response.body.includes(active.activationId) && !response.body.includes(form.formId) && !response.body.includes("PRIVATE DAILY"), "Activity contains no private task, source, activation or visitor identifiers");
  role = "member"; const memberActivity = (await request(activityPath)).json(), memberMetadata = (await request(base)).json();
  equal(memberActivity.totals, activity.totals, "A current member receives the same safe aggregate facts"); equal(memberMetadata.runs, [], "Member metadata exposes no individual run inventory");
  equal([memberMetadata.counters.openTasks, memberMetadata.counters.handledTasks], [1, 1], "Empty member run rows never imply zero current tasks"); role = "owner";
  writable = false; equal((await request(path, { decision: "reopen", expectedRevision: 4, requestId: nonce() })).statusCode, 403, "Current read-only account state cannot record a task change"); writable = true;
  ready = false; equal((await request(path, { decision: "reopen", expectedRevision: 4, requestId: nonce() })).statusCode, 503, "An unverified startup blocks new manual graph writes"); ready = true;
  const lateRole = hold(); sendHold = { ...lateRole, url: path }; const heldCommand = request(path, { decision: "reopen", expectedRevision: 4, requestId: nonce() }); await lateRole.reached;
  role = "member"; lateRole.resume(); const roleDenied = await heldCommand; equal(roleDenied.statusCode, 403, "Late manager demotion fences a committed command's HTTP response");
  check(!roleDenied.body.includes(first.taskId) && !roleDenied.body.includes("receiptId"), "Late-denied command responses leak no private result"); role = "owner";
  const lateMembership = hold(); sendHold = { ...lateMembership, url: activityPath }; const heldActivity = request(activityPath); await lateMembership.reached; member = false; lateMembership.resume();
  equal((await heldActivity).statusCode, 403, "Membership removal fences a held activity response"); member = true;
  const lateGraph = hold(); sendHold = { ...lateGraph, url: activityPath }; const staleActivity = request(activityPath); await lateGraph.reached;
  equal((await request(path, { decision: "handle", expectedRevision: 5, requestId: nonce() })).statusCode, 200, "A concurrent canonical edit can complete normally"); lateGraph.resume();
  equal((await staleActivity).statusCode, 409, "A held activity snapshot cannot escape after its graph changes");
  const lateSource = hold(); sendHold = { ...lateSource, url: path }; const heldSourceCommand = request(path, { decision: "reopen", expectedRevision: 6, requestId: nonce() }); await lateSource.reached;
  await writeFile(sourceFile, JSON.stringify(sourceDoc)); lateSource.resume(); const sourceDenied = await heldSourceCommand;
  equal(sourceDenied.statusCode, 409, "A changed original source is rechecked at the final command response"); check(!sourceDenied.body.includes("receiptId"), "The final source conflict returns no private committed result"); await writeFile(sourceFile, sourceBytes);
  const completeBytes = await readFile(graphPath), legacy = JSON.parse(completeBytes.toString());
  legacy.tasks.find((row: { id: string }) => row.id === second.taskId).status = "done";
  legacy.actions.find((row: { id: string }) => row.id === second.reviewActionId).approval.decidedAt = null;
  legacy.checksum = graphChecksum(legacy); await writeFile(graphPath, JSON.stringify(legacy));
  const partial = (await request(activityPath)).json(); equal(partial.coverage, { state: "partial", undatedReviews: 1, undatedHandledTasks: 1 }, "Legacy facts without actual dates are labeled partial");
  equal(partial.totals.allTime.reviewsRejected, 1, "A known historical review remains a factual all-time state");
  equal(partial.totals.period.reviewsRejected, 0, "An undated review is never plotted at a fabricated date");
  check(partial.totals.current.handledTasks > 0 && partial.totals.allTime.handledEvents === 3, "Legacy handled state never invents an extra manual receipt event");
  await writeFile(graphPath, completeBytes);
  const graphBytes = await readFile(graphPath); await writeFile(graphPath, "{invalid preserved synthetic graph"); response = await request(activityPath);
  equal(response.statusCode, 503, "Unavailable graph evidence cannot become successful zero activity"); check(!response.body.includes('"totals"'), "Unavailable activity has no fabricated counter payload"); await writeFile(graphPath, graphBytes);
  const actualNow = Date.now(); clock = () => actualNow - 86_400_000; equal((await request(activityPath)).statusCode, 503, "Future receipt dates cannot be counted beyond generatedAt"); clock = Date.now;
  loginValid = false; equal((await request(activityPath)).statusCode, 403, "A revoked exact login cannot read private aggregates"); loginValid = true;
  equal((await request(activityPath, undefined, peer)).statusCode, 403, "Peer workspaces cannot borrow activity facts");
  equal(parseIntakeWorkflowMetadata(metadata, tenant).taskLifecycleVersion, 1, "The actual extended metadata passes the real browser normalizer");
  equal(parseIntakeWorkflowActivity(activity, tenant, 7).totals, activity.totals, "The actual dated activity passes the strict browser normalizer");
  equal(activity.schemaVersion, 1, "Activity retains its independent schema version one");
  const client = createIntakeWorkflowClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => "synthetic-daily", getSessionId: () => sessionId, eventTarget: new EventTarget(),
    fetcher: async (url: string, init: RequestInit) => { const result = await app.inject({ method: init.method as "GET" | "POST", url, headers: { ...(init.headers as Record<string, string>), origin }, ...(init.body ? { payload: String(init.body) } : {}) }); return new Response(result.body, { status: result.statusCode, headers: { "content-type": "application/json" } }); } });
  const beforeClient = await client.status(), clientTarget = beforeClient.runs.find((row: { taskId: string }) => row.taskId === first.taskId);
  const clientDecision = await client.taskDecision({ taskId: first.taskId, decision: "handle", expectedRevision: clientTarget.taskRevision, requestId: nonce() });
  equal([clientDecision.run.taskStatus, clientDecision.run.taskRevision, clientDecision.run.lastTaskDecisionReceiptId], ["done", clientTarget.taskRevision + 1, clientDecision.decision.receiptId], "The real client accepts an actual exact-revision manual HTTP receipt");
  const clientActivity = await client.activity(7); equal(clientActivity.totals.current, { openTasks: 1, handledTasks: 1, pendingReviews: 0 }, "The real activity client retains canonical current task state");
  equal((await client.status()).counters.handledTasks, 1, "Client metadata uses saved completion rather than a local checkbox"); client.destroy();
  const actualStatus = (await request(base)).json(), currentStatus = parseIntakeWorkflowMetadata(actualStatus, tenant);
  equal(actualStatus.schemaVersion, 2, "Actual status explicitly versions its changed task semantics");
  equal(currentStatus.runs.find((row: { taskId: string }) => row.taskId === first.taskId).taskStatus, "done", "The current parser accepts actual version two and preserves handled state");
  const unsafeOldProjection = legacyClient.parseIntakeWorkflowMetadata({ ...actualStatus, schemaVersion: 1 }, tenant);
  equal(unsafeOldProjection.runs.find((row: { taskId: string }) => row.taskId === first.taskId).taskStatus, undefined, "The real shipped274 parser demonstrates why version one cannot carry handled semantics safely");
  assert.throws(() => legacyClient.parseIntakeWorkflowMetadata(actualStatus, tenant), error => (error as { code?: string }).code === "workflow_invalid"); checks++;
  let legacyAccepted: unknown;
  const opened274 = legacyClient.createIntakeWorkflowClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => "synthetic-daily", getSessionId: () => sessionId, eventTarget: new EventTarget(),
    fetcher: async (url: string, init: RequestInit) => { const result = await app.inject({ method: init.method as "GET", url, headers: { ...(init.headers as Record<string, string>), origin } }); return new Response(result.body, { status: result.statusCode, headers: { "content-type": "application/json" } }); } });
  try { await assert.rejects(async () => { legacyAccepted = await opened274.status(); }, error => (error as { code?: string }).code === "workflow_invalid"); checks++; }
  finally { opened274.destroy(); }
  equal(legacyAccepted, undefined, "An old opened274 client cannot accept the actual handled response or create a false-open projection");
  const actualLegacy = { ...actualStatus, schemaVersion: 1, taskLifecycleVersion: undefined };
  equal(parseIntakeWorkflowMetadata(actualLegacy, tenant).runs.find((row: { taskId: string }) => row.taskId === first.taskId).taskStatus, null, "The current parser still accepts genuine legacy metadata with explicitly unknown task status");
  equal(providerCalls, 0, "The daily task/activity lifecycle calls no provider, sender or arbitrary automation");
  console.log(`Hosted intake daily HTTP: ${checks} actual route/source/graph/activity checks passed; synthetic state only.`);
} finally {
  globalThis.fetch = realFetch; await app.close(); const absolute = resolve(directory); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("pf-intake-daily-http-")); await rm(directory, { recursive: true, force: true });
}
