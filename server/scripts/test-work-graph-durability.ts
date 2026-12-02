import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm, readdir, unlink, link, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { proposeWorkAction, getWorkGraphDocument, getWorkGraphHeartbeat, decideAllSafeWorkActions, prepareWorkGraphViewFence, commitHostedIntakeFollowup, listHostedIntakeFollowups, decideWorkAction } from "../src/workforce/work-graph.js";
import { graphChecksum } from "../src/workforce/work-graph-schema.js";
import { createWorkspaceIntake, patchWorkspaceIntake, submitWorkspaceIntake, withHostedIntakeSource, triageWorkspaceIntake } from "../src/business-workspaces/workspace-intake-store.js";

const action = (title = "Internal fixture task") => ({ type: "task.create", proposedBy: "system", rationale: "Synthetic internal regression", policy: { surface: "internal", reversible: true, requiresApproval: false }, payload: { title, priority: "medium" } });
const args = process.argv.slice(2);
if (args[0] === "--child") {
  await proposeWorkAction({ tenantId: "tenant-core", actor: "fixture-owner", root: args[1], idempotencyKey: args[2], action: action() });
  process.exit(0);
}
const temporary = await mkdtemp(join(tmpdir(), "pf-work-graph-core-")), root = join(temporary, "graph"), tenantId = "tenant-core", path = join(root, tenantId + ".json"); let checks = 0;
const equal = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
async function rejects(value: Promise<unknown>, code?: string) { await assert.rejects(value, error => !code || (error as { code?: string }).code === code); checks++; }
const put = (value: any) => writeFile(path, JSON.stringify({ ...value, checksum: graphChecksum(value) }) + "\n");
const base = { tenantId, actor: "fixture-owner", root, idempotencyKey: "fixture-task-1", action: action() };
function child(key: string) { return new Promise<void>((done, reject) => { const p = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--child", root, key], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let error = ""; p.stderr.on("data", value => error += value); p.once("error", reject); p.once("exit", code => code === 0 ? done() : reject(new Error(error))); }); }
try {
  const first = await proposeWorkAction(base), original = await readFile(path); equal(first.result.action.status, "verified_complete");
  const duplicate = await proposeWorkAction(base); equal(duplicate.result.replayed, true); equal(await readFile(path), original);
  await rejects(proposeWorkAction({ ...base, action: action("Changed meaning") }), "WORK_GRAPH_CONFLICT"); equal(await readFile(path), original);
  await Promise.all(Array.from({ length: 5 }, () => child("fixture-concurrent")));
  equal((await getWorkGraphDocument(tenantId, "fixture", root)).tasks.length, 2);
  await Promise.all([child("fixture-independent-a"), child("fixture-independent-b")]); equal((await getWorkGraphDocument(tenantId, "fixture", root)).tasks.length, 4);
  const document = await getWorkGraphDocument(tenantId, "fixture", root), saved = await readFile(path); const fixture = structuredClone(document) as any;
  fixture.harmlessExtension = { retained: true }; fixture.actions[0].harmlessExtension = "preserve"; await put(fixture); const extended = await readFile(path);
  await getWorkGraphDocument(tenantId, "fixture", root); equal(await readFile(path), extended);
  await proposeWorkAction({ ...base, idempotencyKey: "extension-preserved" }); const retained = JSON.parse((await readFile(path)).toString()); equal(retained.harmlessExtension, { retained: true }); equal(retained.actions.find((row: any) => row.harmlessExtension)?.harmlessExtension, "preserve");
  await writeFile(path, saved);
  for (const change of [(value: any) => value.tenantId = "tenant-other", (value: any) => value.actions[0].tenantId = "tenant-other", (value: any) => value.tasks[0].ws = "tenant-other", (value: any) => value.schemaVersion = 99]) {
    const bad = structuredClone(document); change(bad); await put(bad); const bytes = await readFile(path); await rejects(getWorkGraphDocument(tenantId, "fixture", root)); await rejects(proposeWorkAction({ ...base, idempotencyKey: "reject-corrupt" })); equal(await readFile(path), bytes);
  }
  await writeFile(path, JSON.stringify({ ...document, checksum: "0".repeat(64) })); await rejects(getWorkGraphDocument(tenantId, "fixture", root), "WORK_GRAPH_SCOPE");
  await writeFile(path, saved); await link(path, path + ".hardlink"); await rejects(getWorkGraphDocument(tenantId, "fixture", root), "WORK_GRAPH_STORAGE"); await unlink(path + ".hardlink");
  const alias = join(temporary, "alias"); await symlink(root, alias, "junction"); await rejects(getWorkGraphDocument(tenantId, "fixture", alias), "WORK_GRAPH_STORAGE"); await unlink(alias);
  await writeFile(path + ".foreign.pending", "PRESERVE_UNKNOWN"); await rejects(proposeWorkAction({ ...base, idempotencyKey: "unknown-pending" }), "WORK_GRAPH_STORAGE"); equal(await readFile(path + ".foreign.pending", "utf8"), "PRESERVE_UNKNOWN"); equal(await readFile(path), saved); await unlink(path + ".foreign.pending");
  let admitCount = 0; await rejects(proposeWorkAction({ ...base, idempotencyKey: "denied-before-rename", admit: async () => { if (++admitCount === 3) throw Object.assign(Error("fixture denied"), { code: "fixture_denied" }); } }), "fixture_denied"); equal(await readFile(path), saved); equal((await readdir(root)).filter(name => name.endsWith(".pending") || name.endsWith(".lock")), []);
  let finish!: () => void, entered!: () => void; const held = new Promise<void>(resolve => finish = resolve), started = new Promise<void>(resolve => entered = resolve);
  const mutable = { ...base, idempotencyKey: "captured-input", action: action("Captured original"), admit: async () => { entered(); await held; } }; const request = proposeWorkAction(mutable); await started; mutable.tenantId = "tenant-other"; mutable.action.payload.title = "MUTATED"; mutable.root = join(temporary, "foreign"); mutable.admit = async () => { throw Error("mutated callback"); }; finish(); const captured = await request; equal(captured.result.action.payload.title, "Captured original"); equal(captured.result.action.tenantId, tenantId);
  const stale = await getWorkGraphDocument(tenantId, "fixture", root), fence = await prepareWorkGraphViewFence(stale); await proposeWorkAction({ ...base, idempotencyKey: "new-head" }); assert.throws(fence.assertCurrent); checks++;
  await rejects(prepareWorkGraphViewFence(structuredClone(await getWorkGraphDocument(tenantId, "fixture", root))), "WORK_GRAPH_AUTHORITY");
  const tampered = await getWorkGraphDocument(tenantId, "fixture", root); tampered.actions[0].tenantId = "tenant-other"; await rejects(prepareWorkGraphViewFence(tampered), "WORK_GRAPH_CONFLICT");
  const beforeCas = await readFile(path); let casCalls = 0; const swapped = structuredClone(await getWorkGraphDocument(tenantId, "fixture", root)) as any; swapped.harmlessExternalWriter = "preserved";
  await rejects(proposeWorkAction({ ...base, idempotencyKey: "cas-conflict", admit: async () => { if (++casCalls === 3) await put(swapped); } }), "WORK_GRAPH_CONFLICT"); equal(JSON.parse((await readFile(path)).toString()).harmlessExternalWriter, "preserved"); await writeFile(path, beforeCas);
  const full = structuredClone(document) as any, templateAction = full.actions[0], templateTask = full.tasks.find((row: any) => row.actionId === templateAction.id);
  full.actions = []; full.tasks = [];
  for (let index = 0; index < 500; index++) { const id = randomUUID(), taskId = randomUUID(), receiptId = randomUUID(); full.actions.push({ ...templateAction, id, idempotencyKey: "full-" + index, receipt: { ...templateAction.receipt, id: receiptId, actionId: id, artifactId: taskId } }); full.tasks.push({ ...templateTask, id: taskId, actionId: id }); }
  await put(full); const capacityBytes = await readFile(path); await rejects(proposeWorkAction({ ...base, idempotencyKey: "capacity-new" }), "WORK_GRAPH_CAPACITY"); equal(await readFile(path), capacityBytes); equal((await proposeWorkAction({ ...base, idempotencyKey: "full-0" })).result.replayed, true); equal(await readFile(path), capacityBytes); await writeFile(path, beforeCas);

  const intakeRoot = join(temporary, "intake"), intakeTenant = "client-chicagoshots", graphRoot = join(temporary, "recipe"), access = { root: intakeRoot, authorize: async () => true };
  const { form } = await createWorkspaceIntake(intakeTenant, { expectedVersion: 0, idempotencyKey: "fixture-create-form" }, access); await patchWorkspaceIntake(intakeTenant, { expectedVersion: form.version, enabled: true }, access);
  const receipt = await submitWorkspaceIntake(intakeTenant, form.formId, { idempotencyKey: "fixture-submission", kind: "question", name: "PRIVATE_VISITOR", email: "private@example.test", message: "PRIVATE_MESSAGE", startedAt: Date.now() - 3000, website: "" }, access);
  const binding = { tenantId: intakeTenant, actorId: "fixture-owner", activationId: randomBytes(32).toString("base64url"), workflowId: "hosted_followup", definitionDigest: "e".repeat(64), formId: form.formId, submissionId: receipt.receiptId, root: graphRoot, admit: async () => {} };
  let sourceProof: object | undefined, sourceDigest = "";
  const committed = await withHostedIntakeSource({ tenantId: intakeTenant, formId: form.formId, ...access }, async snapshot => { sourceProof = snapshot.source(receipt.receiptId); sourceDigest = snapshot.submissions.find(row => row.submissionId === receipt.receiptId)!.contentHash; return commitHostedIntakeFollowup({ ...binding, sourceDigest, sourceProof }); });
  equal(committed.replayed, false); equal(committed.state, "pending_review"); await rejects(commitHostedIntakeFollowup({ ...binding, sourceDigest, sourceProof: sourceProof! }));
  await rejects(commitHostedIntakeFollowup({ ...binding, sourceDigest, sourceProof: { ...sourceProof } }));
  const again = () => withHostedIntakeSource({ tenantId: intakeTenant, ...access }, snapshot => commitHostedIntakeFollowup({ ...binding, sourceDigest, sourceProof: snapshot.source(receipt.receiptId) }));
  const twice = await again(); equal(twice.replayed, true); equal(twice.taskId, committed.taskId);
  await triageWorkspaceIntake(intakeTenant, receipt.receiptId, { expectedVersion: 1, notes: "Changed triage only" }, access); equal((await again()).taskId, committed.taskId);
  const runs = await listHostedIntakeFollowups({ tenantId: intakeTenant, root: graphRoot }); equal(runs.length, 1); const runFence = await prepareWorkGraphViewFence(runs); runFence.assertCurrent(); checks++;
  const recipe = await getWorkGraphDocument(intakeTenant, "fixture", graphRoot); equal([recipe.tasks.length, recipe.actions.length, recipe.notes.length], [1, 2, 0]); assert(!JSON.stringify(recipe).includes("PRIVATE_") && !JSON.stringify(recipe).includes("private@example")); checks++;
  const review = recipe.actions.find(row => row.id === committed.reviewActionId)!; await rejects(proposeWorkAction({ tenantId: intakeTenant, actor: "fixture", root: graphRoot, idempotencyKey: "forged-review", action: review }), "WORK_GRAPH_AUTHORITY");
  equal((await getWorkGraphHeartbeat(intakeTenant, "fixture", graphRoot)).safeBulkCount, 0); equal((await decideAllSafeWorkActions({ tenantId: intakeTenant, actor: "fixture", root: graphRoot })).result.completed.length, 0);
  await rejects(decideWorkAction({ tenantId: intakeTenant, actor: "fixture-owner", root: graphRoot, actionId: review.id, decision: "approve" }), "WORK_GRAPH_AUTHORITY");
  const decision = { tenantId: intakeTenant, actor: "fixture-owner", root: graphRoot, actionId: review.id, decision: "approve" as const, expectedHostedSource: { formId: form.formId, submissionId: receipt.receiptId, sourceDigest }, admit: async () => {}, assertCurrent() {} };
  await rejects(decideWorkAction({ ...decision, expectedHostedSource: { ...decision.expectedHostedSource, submissionId: randomUUID() } }), "WORK_GRAPH_CONFLICT");
  const originalFetch = globalThis.fetch; let providerCalls = 0; globalThis.fetch = (async () => { providerCalls++; throw Error("No external calls in the internal recipe."); }) as typeof fetch;
  try {
  const approved = await decideWorkAction(decision); equal(approved.result.action.receipt?.artifactType, "note"); equal(approved.result.action.status, "verified_complete");
  const final = await getWorkGraphDocument(intakeTenant, "fixture", graphRoot); equal(final.notes.length, 1); equal((await listHostedIntakeFollowups({ tenantId: intakeTenant, root: graphRoot }))[0].state, "approved"); await decideWorkAction(decision); equal((await getWorkGraphDocument(intakeTenant, "fixture", graphRoot)).notes.length, 1);
  equal(providerCalls, 0);
  // Capacity is refused before a legacy email's provider request too; adding
  // hard caps must not turn a delivery into an unrecorded side effect.
  const send = await proposeWorkAction({ ...base, idempotencyKey: "email-capacity", action: { type: "email.send", proposedBy: "user", rationale: "Synthetic capacity fence", policy: { surface: "external", reversible: false, requiresApproval: true }, payload: { to: ["fixture@example.test"], subject: "Fixture", body: "Fixture" } } });
  const crowded = await getWorkGraphDocument(tenantId, "fixture", root); crowded.audit = [];
  for (let index = 0; index < 1998; index++) { const body = { tenantId, actor: "fixture", actionId: send.result.action.id, correlationId: send.result.action.correlationId, eventType: "proposed" as const, summary: "Synthetic bounded history", prevHash: crowded.audit.at(-1)?.hash || null, createdAt: new Date().toISOString() }; crowded.audit.push({ id: randomUUID(), ...body, hash: createHash("sha256").update(JSON.stringify(body)).digest("hex") }); }
  await put(crowded); const crowdedBytes = await readFile(path); await rejects(decideWorkAction({ tenantId, actor: "fixture", root, actionId: send.result.action.id, decision: "approve" }), "WORK_GRAPH_CAPACITY"); equal(await readFile(path), crowdedBytes); equal(providerCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
  console.log(JSON.stringify({ ok: true, checks, concurrentWorkers: 5, recipe: "task + pending internal review + receipt", privateSourceCopied: false }));
} finally { await rm(temporary, { recursive: true, force: true }); }
