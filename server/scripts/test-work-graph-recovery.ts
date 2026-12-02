/** Synthetic OS-temp crash seeds. No provider, operational service or real
 * credential root is used. The authenticated broker suite consumes these seeds. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, basename } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { commitHostedIntakeFollowup, recoverHostedIntakeFollowup, proposeWorkAction } from "../src/workforce/work-graph.js";
import { graphChecksum } from "../src/workforce/work-graph-schema.js";
import { inspectHostedIntakeGraphRecovery } from "../src/workforce/work-graph-storage.js";
import { createWorkspaceIntake, patchWorkspaceIntake, submitWorkspaceIntake, withHostedIntakeSource } from "../src/business-workspaces/workspace-intake-store.js";
const args = process.argv.slice(2);
async function seed(root: string, phase: string) {
  const delta = relative(resolve(tmpdir()), resolve(root)); if (!delta || delta.startsWith("..") || isAbsolute(delta) || !/^(?:pf-|phantomforce-)/u.test(basename(root))) throw Error("Synthetic temp root required.");
  await mkdir(root, { recursive: true }); const tenantId = "client-chicagoshots", intakeRoot = join(root, "intake"), graphRoot = join(root, "graph"), access = { root: intakeRoot, authorize: async () => true };
  const { form } = await createWorkspaceIntake(tenantId, { expectedVersion: 0, idempotencyKey: "fixture-create" }, access); await patchWorkspaceIntake(tenantId, { expectedVersion: 1, enabled: true }, access);
  const row = await submitWorkspaceIntake(tenantId, form.formId, { idempotencyKey: "fixture-submission", kind: "question", name: "", email: "", message: "Synthetic private regression", startedAt: Date.now() - 3000, website: "" }, access);
  if (phase === "pending-existing") await proposeWorkAction({ tenantId, root: graphRoot, actor: "fixture-owner", idempotencyKey: "existing-work", action: { type: "task.create", rationale: "Retain existing work", policy: { surface: "internal", reversible: true, requiresApproval: false }, payload: { title: "Existing internal task" } } });
  await withHostedIntakeSource({ tenantId, ...access }, async snapshot => {
    const proof = snapshot.source(row.receiptId), binding = { tenantId, actorId: "fixture-owner", activationId: randomBytes(32).toString("base64url"), workflowId: "hosted_followup", definitionDigest: "e".repeat(64), formId: form.formId, submissionId: row.receiptId, sourceDigest: proof.contentHash };
    await writeFile(join(root, "fixture.json"), JSON.stringify({ binding, intakeRoot, graphRoot }));
    const stop = phase === "before" ? 2 : phase.startsWith("pending") ? 3 : 4; let admissions = 0;
    await commitHostedIntakeFollowup({ ...binding, root: graphRoot, sourceProof: proof, admit: async () => { if (++admissions === stop) process.exit(77); } });
    throw Error("Crash point did not execute.");
  });
}
if (args[0] === "--seed-recovery") { await seed(args[1], args[2]); process.exit(1); }
const temporary = await mkdtemp(join(tmpdir(), "pf-work-graph-recovery-")); let checks = 0;
try {
  for (const phase of ["before", "pending", "pending-existing", "after"]) {
    const root = join(temporary, "pf-" + phase);
    const code = await new Promise<number | null>((done, reject) => { const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--seed-recovery", root, phase], { windowsHide: true, stdio: "pipe" }); let output = ""; child.stderr.on("data", value => output += value); child.once("error", reject); child.once("exit", code => code === 77 ? done(code) : reject(Error(output))); }); assert.equal(code, 77); checks++;
    const fixture = JSON.parse(await readFile(join(root, "fixture.json"), "utf8")), plan = inspectHostedIntakeGraphRecovery({ tenantId: fixture.binding.tenantId, root: fixture.graphRoot });
    assert.equal(plan.status, "recoverable"); checks++; assert.deepEqual(plan.recipe, fixture.binding); checks++;
    assert.equal(Boolean(plan.pending), phase.startsWith("pending")); checks++; assert.equal(Boolean(plan.main), phase === "after" || phase === "pending-existing"); checks++;
    const before = await Promise.all((await readdir(fixture.graphRoot)).map(async name => [name, await readFile(join(fixture.graphRoot, name), "utf8")]));
    await assert.rejects(recoverHostedIntakeFollowup({ ...fixture.binding, root: fixture.graphRoot, sourceProof: {} as any, admit: async () => {}, repoRoot: resolve("."), lease: {} as any, planDigest: "f".repeat(64), expectedGraphPlan: plan })); checks++;
    assert.deepEqual(await Promise.all((await readdir(fixture.graphRoot)).map(async name => [name, await readFile(join(fixture.graphRoot, name), "utf8")])), before); checks++;
    if (plan.pending) { const path = join(fixture.graphRoot, plan.pending.name), bytes = await readFile(path); await writeFile(path, "UNKNOWN_OR_TRUNCATED_PENDING"); assert.equal(inspectHostedIntakeGraphRecovery({ tenantId: fixture.binding.tenantId, root: fixture.graphRoot }).status, "attention"); checks++; assert.equal(await readFile(path, "utf8"), "UNKNOWN_OR_TRUNCATED_PENDING"); checks++; await writeFile(path, bytes); }
    if (phase === "pending-existing") { const path = join(fixture.graphRoot, fixture.binding.tenantId + ".json"), bytes = await readFile(path), changed = JSON.parse(bytes.toString()); changed.updatedBy = "different-writer"; changed.checksum = graphChecksum(changed); await writeFile(path, JSON.stringify(changed)); assert.equal(inspectHostedIntakeGraphRecovery({ tenantId: fixture.binding.tenantId, root: fixture.graphRoot }).status, "attention"); checks++; assert.equal(JSON.parse((await readFile(path)).toString()).updatedBy, "different-writer"); checks++; await writeFile(path, bytes); }
    await writeFile(join(fixture.graphRoot, fixture.binding.tenantId + ".json.foreign.pending"), "PRESERVE"); assert.equal(inspectHostedIntakeGraphRecovery({ tenantId: fixture.binding.tenantId, root: fixture.graphRoot }).status, "attention"); checks++;
  }
  console.log(JSON.stringify({ ok: true, checks, crashPoints: ["before pending", "after fsync", "after rename"], forgedLeaseRejected: true, authenticatedRecovery: "covered by dedicated startup broker suite" }));
} finally { await rm(temporary, { recursive: true, force: true }); }
