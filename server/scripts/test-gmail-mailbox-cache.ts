import assert from "node:assert/strict";
import { createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as cache from "../src/connectors/gmail-mailbox-cache.js";
import { gmailMailboxFamilyId, type GmailMailboxCacheOptions, type GmailMailboxPermit, type GmailMailboxResource, type GmailMailboxBatch } from "../src/connectors/gmail-mailbox-cache.js";
import { withGoogleProjectGate, issueGoogleGrantCapability, type GoogleProjectGate, type GoogleGrantGateCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import type { GmailInboxBinding, GmailInboxItem, GmailInboxCursor } from "../src/connectors/gmail-inbox-reader.js";

// Synthetic encrypted fixture only. There is no provider transport, connection
// activation, auth session, mailbox, HTTP route, or production storage access.
const binding: GmailInboxBinding = { tenantId: "hot-flash-docs", connectionId: "fixture-connection-a", principalId: "fixture-canonical-principal-a", mailboxEmail: "fixture@example.com", revision: "verified-binding-a" };
const resource: GmailMailboxResource = { tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail };
const epoch = "fixture-epoch-a-0000001", nextEpoch = "fixture-epoch-b-0000002", syncId = "fixture-sync-a-00000001";
const master = "fixture-oauth-master-only-never-production-at-least-32";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-key-1" };
const at = "2026-11-29T20:00:00.000Z", actorId = "fixture-database-user-a", policyRevision = "fixture-policy-revision-a";
type FixtureOptions = Omit<GmailMailboxCacheOptions, "projectId" | "groupId" | "groupEpoch" | "gateRoot" | "capability">;
const projectId = "fixture-google-project", groupId = "fixture-grant-group", groupEpoch = 1;
function gateOptions(options: FixtureOptions, gate: GoogleProjectGate, operation: "cache" | "purge", target = binding): GmailMailboxCacheOptions {
  const root = resolve(options.root!), gateRoot = join(root, ".fixture-project-gates");
  const resourceId = gmailMailboxFamilyId({ tenantId: target.tenantId, connectionId: target.connectionId, principalId: target.principalId, mailboxEmail: target.mailboxEmail });
  return { ...options, root, projectId, groupId, groupEpoch, gateRoot, capability: issueGoogleGrantCapability(gate, { groupId, epoch: groupEpoch, operation, resourceId, storageRoot: root }) };
}
function gated<I, R>(operation: "cache" | "purge", run: (target: GmailInboxBinding, input: I, options: GmailMailboxCacheOptions) => Promise<R>) {
  return (target: GmailInboxBinding, input: I, options: FixtureOptions) => {
    const capturedOptions = { ...options }, gateRoot = join(resolve(options.root!), ".fixture-project-gates");
    return withGoogleProjectGate({ root: gateRoot, projectId }, gate => run(target, input, gateOptions(capturedOptions, gate, operation, target)));
  };
}
const activateGmailMailboxEpoch = gated("cache", cache.activateGmailMailboxEpoch), readGmailMailboxCache = gated("cache", cache.readGmailMailboxCache), readGmailMailboxSyncStage = gated("cache", cache.readGmailMailboxSyncStage);
const stageGmailMailboxBatch = gated("cache", cache.stageGmailMailboxBatch), commitGmailMailboxStage = gated("cache", cache.commitGmailMailboxStage), patchGmailMailboxTriage = gated("cache", cache.patchGmailMailboxTriage);
const abandonGmailMailboxStage = gated("cache", cache.abandonGmailMailboxStage), purgeGmailMailboxCache = gated("purge", cache.purgeGmailMailboxCache);
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function equals(actual: unknown, expected: unknown, message: string) { assert.deepEqual(actual, expected, message); checks++; }
async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, error => { const failure = error as { code?: string; message?: string }; return failure.code === code && !failure.message?.includes(master) && !failure.message?.includes("PRIVATE_"); }); checks++;
}
const authorize: GmailMailboxCacheOptions["authorize"] = request => ({ ...request, policyRevision });
const cursor = (historyId: string, target = binding): GmailInboxCursor => ({ ...target, historyId });
const item = (id: string, extra: Partial<GmailInboxItem> = {}): GmailInboxItem => ({ id, sourceId: `gmail:${binding.connectionId}:${id}`, threadId: `thread-${id}`, historyId: "100", mailboxEmail: binding.mailboxEmail,
  subject: "PRIVATE_SUBJECT_" + id, body: "PRIVATE_BODY_" + id, bodyState: "plain", bodyTruncated: false,
  headers: { from: "PRIVATE_FROM <fixture-author@example.com>", to: binding.mailboxEmail, cc: "PRIVATE_CC", replyTo: "PRIVATE_REPLYTO", date: "PRIVATE_DATE", messageId: "PRIVATE_MESSAGEID", inReplyTo: "PRIVATE_PARENT" },
  labels: ["INBOX", "UNREAD"], occurredAt: at, ...extra });
const batch = (expectedRevision: number, extra: Partial<GmailMailboxBatch> = {}): GmailMailboxBatch => ({ epoch, expectedRevision, syncId, mode: "snapshot", anchorHistoryId: "100", items: [], deletions: [], labelChanges: [],
  continuation: { binding, state: { pageToken: "PRIVATE_PROVIDER_PAGE_TOKEN", pendingMessageReferences: ["PRIVATE_PENDING_REFERENCE"] } }, complete: false, cursor: null, ...extra });
const key = (purpose: string) => createHash("sha256").update(purpose).update(master).digest();
function decrypt(raw: string, purpose = "phantomforce:gmail-mailbox-cache:v1\0") {
  const envelope = JSON.parse(raw), decipher = createDecipheriv("aes-256-gcm", key(purpose), Buffer.from(envelope.iv, "base64"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.gmail-mailbox-cache.v1", envelope.familyId, envelope.bindingDigest, envelope.documentRevision, envelope.keyId])));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8"));
}
async function child(root: string, expectedRevision: number, expectedItemVersion: number) {
  return new Promise<string>((resolveChild, reject) => {
    const helper = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--triage-fixture", root, String(expectedRevision), String(expectedItemVersion)], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = ""; helper.stdout.on("data", chunk => output += chunk); helper.stderr.on("data", chunk => errors += chunk);
    helper.on("error", reject); helper.on("exit", code => code === 0 ? resolveChild(output.trim()) : reject(new Error("Fixture process failed: " + errors.slice(0, 300))));
  });
}
if (process.argv[2] === "--triage-fixture") {
  try { await patchGmailMailboxTriage(binding, { epoch, expectedRevision: Number(process.argv[4]), expectedItemVersion: Number(process.argv[5]), itemId: "one", patch: { notes: "PRIVATE_CHILD_TRIAGE" } }, { root: process.argv[3], env, actorId, authorize }); process.stdout.write("updated"); }
  catch (error) { if ((error as { code?: string }).code === "GMAIL_CACHE_CONFLICT") process.stdout.write("conflict"); else throw error; }
} else {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-gmail-cache-"));
  const options: FixtureOptions = { root, env, actorId, authorize, now: () => Date.parse(at) };
  const path = join(root, gmailMailboxFamilyId(resource) + ".json");
  const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("Real network is forbidden in cache fixtures."); }) as typeof fetch;
  try {
    await rejects(cache.readGmailMailboxCache(binding, { epoch }, options as GmailMailboxCacheOptions), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    let expiredOptions!: GmailMailboxCacheOptions;
    await withGoogleProjectGate({ root: join(root, ".fixture-project-gates"), projectId }, async gate => {
      const valid = gateOptions(options, gate, "cache"); expiredOptions = valid;
      for (const override of [
        { capability: {} as GoogleGrantGateCapability }, { projectId: "wrong-google-project" }, { groupId: "wrong-grant-group" }, { groupEpoch: 2 },
        { gateRoot: join(root, "wrong-project-gate-root") }, { root: join(root, "wrong-cache-root") },
        { capability: issueGoogleGrantCapability(gate, { groupId, epoch: groupEpoch, operation: "purge", resourceId: gmailMailboxFamilyId(resource), storageRoot: root }) },
        { capability: issueGoogleGrantCapability(gate, { groupId, epoch: groupEpoch, operation: "cache", resourceId: "wrong-resource-family", storageRoot: root }) },
      ]) await rejects(cache.readGmailMailboxCache(binding, { epoch }, { ...valid, ...override }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
      await rejects(cache.purgeGmailMailboxCache(binding, { epoch, expectedRevision: 0 }, valid), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    });
    await rejects(cache.readGmailMailboxCache(binding, { epoch }, expiredOptions), "GOOGLE_LIFECYCLE_GATE_REQUIRED");

    let releaseExpired!: () => void, enteredExpired!: () => void, expiredRead!: Promise<unknown>;
    const expiredReady = new Promise<void>(resolveReady => enteredExpired = resolveReady), expiredWait = new Promise<void>(resolveWait => releaseExpired = resolveWait);
    await withGoogleProjectGate({ root: join(root, ".fixture-project-gates"), projectId }, async gate => {
      expiredRead = cache.readGmailMailboxCache(binding, { epoch }, { ...gateOptions(options, gate, "cache"), authorize: async request => { enteredExpired(); await expiredWait; return { ...request, policyRevision }; } });
      await expiredReady;
    });
    releaseExpired(); await rejects(expiredRead, "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    equals((await readdir(root)).filter(name => name !== ".fixture-project-gates"), [], "Forged, expired or wrongly scoped project capabilities cannot touch private cache storage.");

    for (const invalidEnv of [{}, { PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }, { SESSION_SECRET: master, GOOGLE_ACCESS_TOKEN: "fixture-global-token" }]) await rejects(readGmailMailboxCache(binding, { epoch }, { ...options, env: invalidEnv }), "GMAIL_CACHE_ENCRYPTION_REQUIRED");
    equals((await readdir(root)).filter(name => name !== ".fixture-project-gates"), [], "Missing encryption cannot create plaintext cache files.");
    await rejects(activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, { ...options, authorize: (() => true) as unknown as GmailMailboxCacheOptions["authorize"] }), "GMAIL_CACHE_ACCESS_DENIED");
    for (const override of [{ actorId: "different-actor" }, { operation: "read" }, { epoch: nextEpoch }, { resource: { ...resource, tenantId: "gridiron-queens" } }, { bindingRevision: "foreign-binding" }]) {
      await rejects(activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, { ...options, authorize: request => ({ ...request, ...override, policyRevision } as GmailMailboxPermit) }), "GMAIL_CACHE_ACCESS_DENIED");
    }
    equals((await readdir(root)).filter(name => name !== ".fixture-project-gates"), [], "An inexact permission is rejected before cache decryption or resource file creation.");
    const initialized = await activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, options);
    equals([initialized.revision, initialized.epoch, initialized.state], [1, epoch, "active"], "Explicit verified activation creates its own resource epoch.");
    const empty = await readGmailMailboxCache(binding, { epoch }, options); equals([empty.committed.items.length, empty.committed.cursor], [0, null], "New mailbox epochs contain no generated mail or checkpoint.");
    await withGoogleProjectGate({ root: join(root, ".fixture-project-gates"), projectId }, async gate => {
      const mutableScope = gateOptions(options, gate, "cache");
      mutableScope.authorize = request => {
        mutableScope.projectId = "mutated-project"; mutableScope.groupId = "mutated-group"; mutableScope.groupEpoch = 7;
        mutableScope.gateRoot = join(root, "mutated-gate-root"); mutableScope.capability = {} as GoogleGrantGateCapability;
        return { ...request, policyRevision };
      };
      equals((await cache.readGmailMailboxCache(binding, { epoch }, mutableScope)).revision, 1, "Parent capability and its exact group/root scope are captured before asynchronous authorization.");
    });
    await rejects(activateGmailMailboxEpoch(binding, { expectedRevision: 1, expectedEpoch: epoch, newEpoch: nextEpoch }, options), "GMAIL_CACHE_NEW_BINDING_REQUIRED");

    const first = await stageGmailMailboxBatch(binding, batch(1, { items: [item("one")] }), options);
    equals([first.revision, first.stagedItems, first.stageComplete], [2, 1, false], "A bounded partial batch stages encrypted source data.");
    const beforeCommit = await readGmailMailboxCache(binding, { epoch }, options);
    equals([beforeCommit.committed.items.length, beforeCommit.committed.cursor], [0, null], "Partial staging never changes the live mailbox or cursor.");
    check(!JSON.stringify(beforeCommit).includes("PRIVATE_PROVIDER_PAGE_TOKEN"), "Normal cache reads do not expose provider continuation state.");
    const resumed = await readGmailMailboxSyncStage(binding, { epoch }, options);
    equals((resumed.stage?.continuation?.state as { pageToken: string }).pageToken, "PRIVATE_PROVIDER_PAGE_TOKEN", "Trusted sync can resume encrypted provider state instead of restarting page one.");
    await rejects(commitGmailMailboxStage(binding, { epoch, expectedRevision: 2, syncId }, options), "GMAIL_CACHE_STAGE_INCOMPLETE");
    await rejects(stageGmailMailboxBatch(binding, batch(2, { continuation: { binding: { ...binding, principalId: "foreign-principal" }, state: {} } }), options), "GMAIL_CACHE_STAGE_INVALID");
    await rejects(stageGmailMailboxBatch(binding, batch(2, { items: [item("foreign", { mailboxEmail: "foreign@example.com" })] }), options), "GMAIL_CACHE_STAGE_SCOPE_INVALID");
    await rejects(stageGmailMailboxBatch(binding, batch(2, { syncId: "another-sync-id-000001" }), options), "GMAIL_CACHE_STAGE_CONFLICT");
    await rejects(stageGmailMailboxBatch(binding, batch(2, { complete: true, continuation: null, cursor: cursor("105") }), options), "GMAIL_CACHE_STAGE_INVALID");
    const finished = await stageGmailMailboxBatch(binding, batch(2, { items: [item("two")], complete: true, continuation: null, cursor: cursor("100") }), options);
    equals([finished.revision, finished.stagedItems, finished.stageComplete], [3, 2, true], "Final stage stores all pages with its initial snapshot checkpoint.");
    equals((await readGmailMailboxCache(binding, { epoch }, options)).committed.cursor, null, "Even a completed stage cannot advance the public checkpoint before promotion.");
    const committed = await commitGmailMailboxStage(binding, { epoch, expectedRevision: 3, syncId }, options);
    equals([committed.revision, committed.items, committed.stagedItems], [4, 2, 0], "One atomic promotion commits data and cursor together.");
    const active = await readGmailMailboxCache(binding, { epoch }, options); equals(active.committed.cursor?.historyId, "100", "The promoted cursor matches exactly the stored snapshot.");
    const triage = await patchGmailMailboxTriage(binding, { epoch, expectedRevision: 4, itemId: "one", expectedItemVersion: 1, patch: { status: "waiting", priority: "high", notes: "PRIVATE_TRIAGE_NOTE", assignee: "PRIVATE_ASSIGNEE" } }, options);
    equals([triage.revision, triage.item.version, triage.item.triage.status], [5, 2, "waiting"], "Private triage has cache and item CAS versions.");
    const encrypted = await readFile(path, "utf8");
    for (const privateValue of [binding.tenantId, binding.connectionId, binding.principalId, binding.mailboxEmail, binding.revision, epoch, syncId, policyRevision, actorId, "PRIVATE_SUBJECT_", "PRIVATE_BODY_", "PRIVATE_FROM", "PRIVATE_TRIAGE_NOTE", "PRIVATE_ASSIGNEE", "historyId", "triage"]) check(!encrypted.includes(privateValue), "Mailbox identities, text, headers, triage and checkpoint keys are encrypted at rest.");
    assert.throws(() => decrypt(encrypted, "phantomforce:google-grant-vault:v1\0")); checks++;
    equals(decrypt(encrypted).committed.items[0].message.body, "PRIVATE_BODY_one", "The separate Gmail cache domain unlocks its expected encrypted fixture.");

    const historySync = "fixture-history-sync-001";
    await stageGmailMailboxBatch(binding, batch(5, { syncId: historySync, mode: "history", anchorHistoryId: "100", items: [item("one", { body: "PRIVATE_UPDATED_BODY", historyId: "110" })], deletions: ["two"], complete: true, continuation: null, cursor: cursor("110") }), options);
    await commitGmailMailboxStage(binding, { epoch, expectedRevision: 6, syncId: historySync }, options);
    const updated = await readGmailMailboxCache(binding, { epoch }, options);
    equals([updated.revision, updated.committed.items.length, updated.committed.cursor?.historyId], [7, 1, "110"], "History deletion and cursor commit are atomic.");
    equals([updated.committed.items[0].message.body, updated.committed.items[0].triage.notes, updated.committed.items[0].version], ["PRIVATE_UPDATED_BODY", "PRIVATE_TRIAGE_NOTE", 3], "Source updates preserve the latest encrypted user triage.");
    check(!JSON.stringify(decrypt(await readFile(path, "utf8"))).includes("PRIVATE_BODY_two"), "Deletion removes the full message, its headers and triage from the canonical cache.");
    await stageGmailMailboxBatch(binding, batch(7, { syncId: "fixture-label-sync-0001", mode: "history", anchorHistoryId: "110", labelChanges: [{ messageId: "one", threadId: "thread-one", historyId: "115", added: ["STARRED"], removed: ["UNREAD"] }], complete: true, continuation: null, cursor: cursor("120") }), options);
    await commitGmailMailboxStage(binding, { epoch, expectedRevision: 8, syncId: "fixture-label-sync-0001" }, options);
    const labeled = await readGmailMailboxCache(binding, { epoch }, options); equals(labeled.committed.items[0].message.labels.sort(), ["INBOX", "STARRED"], "Label deltas update encrypted snapshots without any provider write.");
    const races = await Promise.allSettled(Array.from({ length: 4 }, () => patchGmailMailboxTriage(binding, { epoch, expectedRevision: 9, itemId: "one", expectedItemVersion: 4, patch: { notes: "PRIVATE_CAS_WINNER" } }, options)));
    equals(races.filter(result => result.status === "fulfilled").length, 1, "Exactly one in-process CAS writer wins.");
    check(races.filter(result => result.status === "rejected").every(result => result.status === "rejected" && result.reason.code === "GMAIL_CACHE_CONFLICT"), "Losing private triage writers cannot overwrite the winner.");
    const crossProcess = await Promise.all([child(root, 10, 5), child(root, 10, 5), child(root, 10, 5)]);
    equals(crossProcess.filter(result => result === "updated").length, 1, "The stable family gate serializes independent processes.");
    equals(crossProcess.filter(result => result === "conflict").length, 2, "Independent process losers observe durable CAS state.");
    const afterProcesses = await readGmailMailboxCache(binding, { epoch }, options); equals(afterProcesses.revision, 11, "Cross-process writes leave one durable next revision.");

    const beforeDenied = await readFile(path, "utf8"); let authorizations = 0;
    await rejects(patchGmailMailboxTriage(binding, { epoch, expectedRevision: 11, itemId: "one", expectedItemVersion: 6, patch: { notes: "PRIVATE_MUST_NOT_COMMIT" } }, { ...options, authorize: request => { if (++authorizations >= 4) throw new Error("PRIVATE_REVOKED_POLICY"); return { ...request, policyRevision }; } }), "GMAIL_CACHE_ACCESS_DENIED");
    equals(await readFile(path, "utf8"), beforeDenied, "Revocation before encrypted rename leaves the previous data+cursor untouched.");
    equals((await readdir(root)).filter(name => name.endsWith(".pending") || name.endsWith(".lock")), [], "Failed writes leave no orphan private pending file or lock.");
    let policyChecks = 0;
    await rejects(readGmailMailboxCache(binding, { epoch }, { ...options, authorize: request => ({ ...request, policyRevision: ++policyChecks > 1 ? "fixture-policy-changed" : policyRevision }) }), "GMAIL_CACHE_AUTHORIZATION_CHANGED");
    const malformed = JSON.stringify({ ...JSON.parse(beforeDenied), documentRevision: 999 }); await writeFile(path, malformed);
    await rejects(readGmailMailboxCache(binding, { epoch }, { ...options, authorize: () => { throw new Error("PRIVATE_DENIED_ACTOR"); } }), "GMAIL_CACHE_ACCESS_DENIED");
    await rejects(readGmailMailboxCache(binding, { epoch }, options), "GMAIL_CACHE_STORAGE_INVALID");
    equals(await readFile(path, "utf8"), malformed, "Authenticated encryption failure never resets private cache data."); await writeFile(path, beforeDenied);

    let capacityRevision = 11, capacitySync = "fixture-capacity-sync-01", capacityHit = false;
    for (let batchNumber = 0; batchNumber < 6; batchNumber++) {
      try { const result = await stageGmailMailboxBatch(binding, batch(capacityRevision, { syncId: capacitySync, mode: "history", anchorHistoryId: "120", items: Array.from({ length: 200 }, (_value, index) => item(`capacity-${batchNumber}-${index}`, { body: "PRIVATE_CAPACITY_" + "x".repeat(11900) })) }), options); capacityRevision = result.revision; }
      catch (error) { check((error as { code?: string }).code === "GMAIL_CACHE_CAPACITY", "Capacity failure must be explicit, not an implicit tail trim."); capacityHit = true; break; }
    }
    check(capacityHit, "A large mailbox stage stops at a fixed encrypted capacity.");
    const capped = await readGmailMailboxCache(binding, { epoch }, options);
    equals(capped.revision, capacityRevision, "A rejected batch cannot change the durable cache revision."); equals(capped.committed.cursor?.historyId, "120", "Capacity does not advance the live history checkpoint.");
    await abandonGmailMailboxStage(binding, { epoch, expectedRevision: capacityRevision, syncId: capacitySync }, options);
    const afterAbandon = await readGmailMailboxCache(binding, { epoch }, options); check(!afterAbandon.stage && !JSON.stringify(decrypt(await readFile(path, "utf8"))).includes("PRIVATE_CAPACITY_"), "Abandon purges private staging while preserving committed mail.");
    const continuationBefore = await readFile(path, "utf8");
    await rejects(stageGmailMailboxBatch(binding, batch(afterAbandon.revision, { continuation: { binding, state: { token: "x".repeat(1024 * 1024 + 1) } } }), options), "GMAIL_CACHE_CONTINUATION_INVALID");
    equals(await readFile(path, "utf8"), continuationBefore, "Oversized private continuations cannot overwrite the cache.");

    const lateBatch = batch(afterAbandon.revision, { items: [item("late")] }); // Provider work finishes outside project/cache gates.
    const purged = await purgeGmailMailboxCache(binding, { epoch, expectedRevision: afterAbandon.revision }, options);
    await rejects(stageGmailMailboxBatch(binding, lateBatch, options), "GMAIL_CACHE_STALE_BINDING");
    equals([purged.state, purged.items, purged.stagedItems], ["purged", 0, 0], "Purge commits an encrypted resource epoch tombstone.");
    const tombstone = decrypt(await readFile(path, "utf8"));
    equals([tombstone.binding, tombstone.committed, tombstone.stage, tombstone.policyRevision, tombstone.updatedBy], [null, null, null, null, null], "Tombstones retain no old message, triage, stage or policy/actor identity.");
    check(!JSON.stringify(tombstone).includes("PRIVATE_") && !JSON.stringify(tombstone).includes(binding.mailboxEmail), "Tombstones contain only opaque family/binding fences, epoch and bookkeeping.");
    equals((await purgeGmailMailboxCache(binding, { epoch, expectedRevision: afterAbandon.revision }, options)).revision, purged.revision, "Crash recovery may repeat the same purge without a stale CAS failure.");
    await rejects(readGmailMailboxCache(binding, { epoch }, options), "GMAIL_CACHE_STALE_BINDING");
    await rejects(activateGmailMailboxEpoch(binding, { expectedRevision: purged.revision, expectedEpoch: epoch, newEpoch: nextEpoch }, options), "GMAIL_CACHE_NEW_BINDING_REQUIRED");
    const nextBinding = { ...binding, revision: "verified-binding-b" };
    const reconnected = await activateGmailMailboxEpoch(nextBinding, { expectedRevision: purged.revision, expectedEpoch: epoch, newEpoch: nextEpoch }, options);
    equals([reconnected.state, reconnected.epoch, reconnected.items], ["active", nextEpoch, 0], "Only an explicit new verified binding revision can enter a new empty epoch.");
    equals((await readdir(root)).filter(name => name.endsWith(".json")).length, 1, "Reconnect reuses one stable family document without orphan private revision files.");
    await rejects(stageGmailMailboxBatch(binding, batch(reconnected.revision, { items: [item("resurrection")] }), options), "GMAIL_CACHE_STALE_BINDING");
    const foreign = { ...nextBinding, tenantId: "gridiron-queens" }, foreignResource = { ...resource, tenantId: "gridiron-queens" }, foreignPath = join(root, gmailMailboxFamilyId(foreignResource) + ".json");
    await writeFile(foreignPath, await readFile(path)); await rejects(readGmailMailboxCache(foreign, { epoch: nextEpoch }, options), "GMAIL_CACHE_STORAGE_INVALID");

    const edgeRoot = join(root, "edge-cases"), edgeOptions: FixtureOptions = { ...options, root: edgeRoot, authorize: request => ({ ...request, policyRevision: "1" }) };
    const edgeActive = await activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, edgeOptions);
    equals(edgeActive.revision, 1, "A current decimal policy revision is valid without an entropy requirement.");
    await stageGmailMailboxBatch(binding, batch(1, { items: [item("one")], complete: true, continuation: null, cursor: cursor("100") }), edgeOptions);
    await commitGmailMailboxStage(binding, { epoch, expectedRevision: 2, syncId }, edgeOptions);
    const labelSync = "fixture-label-peers-0001";
    await stageGmailMailboxBatch(binding, batch(3, { syncId: labelSync, mode: "history", anchorHistoryId: "100", labelChanges: [
      { messageId: "one", threadId: "thread-one", historyId: "120", added: ["STARRED"], removed: [] },
      { messageId: "one", threadId: "thread-one", historyId: "110", added: ["IMPORTANT"], removed: [] },
      { messageId: "one", threadId: "thread-one", historyId: "120", added: [], removed: ["UNREAD", "IMPORTANT"] },
    ], complete: true, continuation: null, cursor: cursor("120") }), edgeOptions);
    await commitGmailMailboxStage(binding, { epoch, expectedRevision: 4, syncId: labelSync }, edgeOptions);
    const peerLabels = await readGmailMailboxCache(binding, { epoch }, edgeOptions);
    equals(peerLabels.committed.items[0].message.labels.sort(), ["INBOX", "STARRED"], "All label deltas in one history record apply, in history order.");

    let releaseCaptured!: () => void, capturedEntered!: () => void;
    const capturedReady = new Promise<void>(resolveReady => capturedEntered = resolveReady), capturedWait = new Promise<void>(resolveWait => releaseCaptured = resolveWait);
    const mutableBinding = structuredClone(binding), mutableBatch = structuredClone(batch(5, { mode: "history", anchorHistoryId: "120", items: [item("one", { body: "PRIVATE_CAPTURED_BODY", historyId: "130" })] }));
    const mutableOptions: FixtureOptions = { ...edgeOptions, env: { ...env }, authorize: async request => { capturedEntered(); await capturedWait; return { ...request, policyRevision: "1" }; } };
    const capturedWrite = stageGmailMailboxBatch(mutableBinding, mutableBatch, mutableOptions);
    await capturedReady;
    mutableBinding.tenantId = "different-workspace"; mutableBinding.revision = "different-binding";
    mutableBatch.items[0].body = "PRIVATE_MUTATED_BODY"; mutableBatch.epoch = nextEpoch; mutableBatch.syncId = "mutated-sync-id-00001";
    (mutableBatch.continuation!.state as { pageToken: string }).pageToken = "PRIVATE_MUTATED_TOKEN";
    mutableBatch.continuation!.binding.mailboxEmail = "foreign@example.com";
    mutableOptions.actorId = "different-actor"; mutableOptions.root = join(root, "wrong-root"); mutableOptions.env!.PHANTOMFORCE_OAUTH_VAULT_SECRET = "different-master-secret-at-least-thirty-two";
    mutableOptions.authorize = () => { throw new Error("Should not replace the captured trusted authorizer."); };
    releaseCaptured(); await capturedWrite;
    const capturedStage = await readGmailMailboxSyncStage(binding, { epoch }, edgeOptions);
    equals(capturedStage.stage?.items[0].body, "PRIVATE_CAPTURED_BODY", "Caller mutation after the first await cannot replace captured message content.");
    equals((capturedStage.stage?.continuation?.state as { pageToken: string }).pageToken, "PRIVATE_PROVIDER_PAGE_TOKEN", "Opaque continuation state is captured before asynchronous authorization.");
    equals(capturedStage.stage?.continuation?.binding, binding, "Binding, epoch, authorizer, actor and encryption options remain bound to their entry values.");
    console.log(JSON.stringify({ ok: true, suite: "gmail-mailbox-cache", checks, encryptedAllPrivateData: true, atomicCheckpoint: true, completeStagesOnly: true, resourceEpochFence: true, structuredAuthorization: true, crossProcessCAS: true, noProviderCalls: true }));
  } finally {
    globalThis.fetch = originalFetch;
    const directory = resolve(root); assert.ok(directory.startsWith(resolve(tmpdir()) + sep) && directory.includes("phantomforce-gmail-cache-")); await rm(directory, { recursive: true, force: true });
  }
}
