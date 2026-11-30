import assert from "node:assert/strict";
import { createDecipheriv, createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle, type GoogleLifecycleActor } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { GMAIL_READONLY_SCOPE, type GmailInboxBinding, type GmailInboxItem } from "../src/connectors/gmail-inbox-reader.js";
import { gmailMailboxFamilyId } from "../src/connectors/gmail-mailbox-cache.js";
import { validateGmailMailboxAccessPolicy, type GmailMailboxAccessPolicy } from "../src/connectors/gmail-mailbox-access.js";
import { gmailMailboxPolicyDocumentPath, readGmailMailboxPolicy } from "../src/connectors/gmail-mailbox-policy-store.js";
import { issueGoogleGrantCapability, withGoogleProjectGate } from "../src/connectors/google-grant-lifecycle-gate.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";
import { assertGmailSyncWorkerCapability, isLiveGmailSyncWorkerCapability, withGmailSyncWorkerAuthority,
  type GmailSyncWorkerCapability, type GmailSyncWorkerScope } from "../src/connectors/gmail-runtime-authority.js";

// Actual encrypted coordinator/vault/cache/ACL and WeakMap worker authority.
// Only current actor roles and inert OAuth token values are fixtures; no network,
// production root, browser login, .env read or remote revoke is involved.
const root = await mkdtemp(join(tmpdir(), "pf-native-gmail-lifecycle-fixture-"));
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-native-lifecycle-master-secret-01234567890123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-lifecycle-key-v1" };
const now = Date.parse("2026-11-29T21:00:00.000Z"), projectId = "fixture-native-lifecycle", clientId = "fixture-client-a.apps.googleusercontent.com";
const otherClient = "fixture-client-b.apps.googleusercontent.com", ownerId = "fixture-current-owner";
const human: GoogleLifecycleActor = { kind: "human", actorId: ownerId, sessionId: "fixture-human-session-0123456789" };
let humanCurrentOwner = true, stableApproverCurrentOwner = true, workerSyncChecks = 0, revokeWorkerAtSyncCheck = 0;
let roleDropAfterPolicy: { path: string; previousRevision: number } | null = null;
let roleDropAfterCache: { path: string; previousRevision: number } | null = null;
let expectedWorkerScope: GmailSyncWorkerScope | null = null, networkCalls = 0, checks = 0, lifecycleChecks = 0, policyLoads = 0;
const seenPolicies = new Map<string, GmailMailboxAccessPolicy>();
const tokens = (suffix: string) => ({ accessToken: "fixture-access-" + suffix, refreshToken: "fixture-refresh-" + suffix,
  scopes: [GMAIL_READONLY_SCOPE], expiresAt: new Date(now + 3600000).toISOString() });
function grant(tenantId: string, subject: string, client = clientId): GoogleGrantBinding {
  return { tenantId, identity: { projectId, clientId: client, principal: { issuer: "https://accounts.google.com", subject },
    authorizationContext: { kind: "gmail_mailbox", authorizationId: createHash("sha256").update(JSON.stringify([projectId, client, subject])).digest("base64url") } }, resourceType: "gmail_mailbox", resourceId: subject };
}
const primary = grant("hot-flash-docs", "fixture-subject-a"), otherPrincipal = grant("hot-flash-docs", "fixture-subject-b"),
  sharedClient = grant("hot-flash-docs", "fixture-subject-a", otherClient), sharedTenant = grant("gridiron-queens", "fixture-subject-a");
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) {
  await assert.rejects(work, (error: unknown) => {
    const value = error as { code?: string; message?: string };
    return Boolean(value.code && (!code || value.code === code) && !/fixture-access|fixture-refresh|private fixture body|private fixture triage/u.test(value.message || ""));
  }); checks++;
}
function sameWorker(actor: Extract<GoogleLifecycleActor, { kind: "sync_worker" }>) {
  if (!expectedWorkerScope || !stableApproverCurrentOwner || actor.actorId !== ownerId) return false;
  assertGmailSyncWorkerCapability(actor.workerCapability, expectedWorkerScope); return true;
}
const lifecycle = createGoogleGrantLifecycle({ root: join(root, "journal"), vault: { root: join(root, "vault"), env, now: () => now }, env, now: () => now,
  registry: { projectId, revision: 1, clientIds: [clientId, otherClient], legacyCoverage: "complete-managed" },
  authorize: async ({ actor, action, bindings }) => {
    if (actor.kind === "sync_worker") return action === "read" && bindings.length === 1 && sameWorker(actor);
    if (roleDropAfterPolicy && action === "manage") {
      const envelope = JSON.parse(await readFile(roleDropAfterPolicy.path, "utf8"));
      if (envelope.documentRevision > roleDropAfterPolicy.previousRevision) { roleDropAfterPolicy = null; humanCurrentOwner = false; }
    }
    if (roleDropAfterCache && action === "manage") {
      const envelope = JSON.parse(await readFile(roleDropAfterCache.path, "utf8"));
      if (envelope.documentRevision > roleDropAfterCache.previousRevision) { roleDropAfterCache = null; humanCurrentOwner = false; }
    }
    return humanCurrentOwner && actor.actorId === ownerId && actor.sessionId === human.sessionId;
  },
  mailbox: { root: join(root, "cache"), policyRoot: join(root, "policies"), authorize: async (actor, request, ctx) => {
    ctx.assertLifecycle(request); lifecycleChecks++;
    const policy = await ctx.loadPolicy(); policyLoads++; seenPolicies.set(request.resource.connectionId, policy);
    if (actor.kind === "sync_worker") {
      if (request.operation !== "read" && request.operation !== "sync") throw new Error("fixture-worker-read-sync-only");
      if (request.operation === "sync" && revokeWorkerAtSyncCheck && ++workerSyncChecks >= revokeWorkerAtSyncCheck) stableApproverCurrentOwner = false;
      if (!sameWorker(actor)) throw new Error("fixture-stable-owner-role-unavailable");
      assertGmailSyncWorkerCapability(actor.workerCapability, { tenantId: request.resource.tenantId, connectionId: request.resource.connectionId,
        bindingRevision: request.bindingRevision, resourceEpoch: request.epoch, policyRevision: String(policy.revision) });
    } else if (!humanCurrentOwner || actor.actorId !== ownerId || actor.sessionId !== human.sessionId) throw new Error("fixture-human-owner-unavailable");
    ctx.assertLifecycle(request); lifecycleChecks++;
    return { ...request, policyRevision: String(policy.revision) };
  } },
});
type Installed = { grant: GoogleGrantBinding; mailbox: GmailInboxBinding; familyId: string; epoch: string };
function item(mailbox: GmailInboxBinding, id = "message-a", historyId = "100"): GmailInboxItem {
  return { id, sourceId: `gmail:${mailbox.connectionId}:${id}`, threadId: "thread-" + id, historyId, mailboxEmail: mailbox.mailboxEmail,
    subject: "private fixture subject", body: "private fixture body", bodyState: "plain", bodyTruncated: false,
    headers: { from: "fixture@example.test", to: mailbox.mailboxEmail, cc: "", replyTo: "", date: "", messageId: "", inReplyTo: "" },
    labels: ["INBOX"], occurredAt: new Date(now).toISOString() };
}
async function install(binding: GoogleGrantBinding, email: string, epochSuffix: string): Promise<Installed> {
  const before = await lifecycle.inspectBinding(human, binding), authorizationFence = await lifecycle.captureAuthorizationFence(human, { tenantId: binding.tenantId, clientId: binding.identity.clientId });
  const authorization = await proof(binding, tokens(epochSuffix), authorizationFence);
  const connected = await lifecycle.connect(human, { ...binding, capabilities: ["gmail.readonly"] }, authorization.tokens, {
    credentialRevision: before.credentialRevision, bindingRevision: before.bindingRevision, authorizationFence,
    authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  const mailbox: GmailInboxBinding = { tenantId: binding.tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.identity.principal.subject,
    mailboxEmail: email, revision: String(connected.bindingRevision) }, epoch = "fixture-mailbox-epoch-" + epochSuffix;
  const { revision, ...resource } = mailbox;
  const policy = validateGmailMailboxAccessPolicy({ version: 1, resource, bindingRevision: revision, epoch, revision: 1, state: "active",
    delegates: [{ userId: "fixture-private-reader", permissions: ["read", "triage"] }] });
  const prepared = await lifecycle.prepareMailboxPolicy(human, binding, mailbox, { epoch, expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy });
  await lifecycle.activateMailbox(human, binding, mailbox, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch });
  const cache = await lifecycle.readMailbox(human, binding, prepared.familyId), syncId = "fixture-initial-sync-" + epochSuffix;
  const staged = await lifecycle.stageMailbox(human, binding, prepared.familyId, { expectedRevision: cache.revision, syncId, mode: "snapshot", anchorHistoryId: "100",
    items: [item(mailbox)], deletions: [], labelChanges: [], continuation: null, complete: true, cursor: { ...mailbox, historyId: "100" } });
  await lifecycle.commitMailbox(human, binding, prepared.familyId, { expectedRevision: staged.revision, syncId });
  return { grant: binding, mailbox, familyId: prepared.familyId, epoch };
}
async function workerScope(installed: Installed): Promise<GmailSyncWorkerScope> {
  const metadata = await lifecycle.mailboxMetadata(human, installed.grant);
  return { approvalId: "fixture-approved-recurring-sync", jobId: "fixture-approved-worker-job-0001", approverUserId: ownerId, tenantId: installed.grant.tenantId,
    connectionId: metadata.mailbox.connectionId, connectionVersion: 1, groupId: googleGrantRevokeGroupId(installed.grant.identity), groupEpoch: metadata.groupEpoch,
    bindingRevision: metadata.mailbox.revision, resourceEpoch: metadata.epoch, policyRevision: metadata.policyRevision };
}
async function reconnectFields(binding: GoogleGrantBinding, newEpoch: string, verifiedMailboxEmail: string) {
  const current = await lifecycle.load(human, binding, "gmail.readonly");
  return { credentialRevision: current.credentialRevision, bindingRevision: current.bindingRevision, authorizationFence: current.authorizationFence, newEpoch, verifiedMailboxEmail };
}
async function proof(binding: GoogleGrantBinding, input: ReturnType<typeof tokens>, authorizationFence: Awaited<ReturnType<typeof lifecycle.captureAuthorizationFence>>) {
  return nativeGoogleAuthorizationFixture({ binding, actor: human as Extract<GoogleLifecycleActor, { kind: "human" }>, tokens: input,
    root: join(root, "oauth-fixture"), now, authorizationFence, feature: "gmail-inbox" });
}
async function reconnect(binding: GoogleGrantBinding, input: ReturnType<typeof tokens>, fields: Awaited<ReturnType<typeof reconnectFields>>) {
  const authorization = await proof(binding, input, fields.authorizationFence);
  return lifecycle.installReconnect(human, binding, authorization.tokens, { ...fields,
    authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
}
function decryptCache(raw: string) {
  const envelope = JSON.parse(raw), key = createHash("sha256").update("phantomforce:gmail-mailbox-cache:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.gmail-mailbox-cache.v1", envelope.familyId, envelope.bindingDigest, envelope.documentRevision, envelope.keyId])));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8"));
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { networkCalls++; throw new Error("No network is allowed in lifecycle fixtures."); }) as typeof fetch;
try {
  await lifecycle.initialize();
  const installed = await install(primary, "private-a@example.test", "primary-0000001");
  const principalPeer = await install(otherPrincipal, "private-b@example.test", "principal-peer-01");
  const clientPeer = await install(sharedClient, "private-a@example.test", "client-peer-0001");
  const tenantPeer = await install(sharedTenant, "private-a@example.test", "tenant-peer-0001");
  const cachePath = join(root, "cache", installed.familyId + ".json");
  let committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  await lifecycle.patchMailboxTriage(human, primary, installed.familyId, { expectedRevision: committed.revision, itemId: "message-a", expectedItemVersion: 1,
    patch: { notes: "private fixture triage", status: "waiting", priority: "high" } });
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  check(committed.committed.items[0].triage.notes === "private fixture triage", "Primary mailbox has actual committed private triage");
  expectedWorkerScope = await workerScope(installed);
  let expired: GmailSyncWorkerCapability | undefined;
  await withGmailSyncWorkerAuthority(expectedWorkerScope, async workerCapability => {
    expired = workerCapability; const worker: GoogleLifecycleActor = { kind: "sync_worker", actorId: ownerId, workerCapability };
    check(isLiveGmailSyncWorkerCapability(workerCapability) && !Object.hasOwn(worker, "sessionId"), "Live worker authority has no human login/session requirement");
    const loaded = await lifecycle.load(worker, primary, "gmail.readonly");
    check(loaded.accessToken.startsWith("fixture-access-"), "Approved stable-user worker can load the exact Gmail credential");
    const read = await lifecycle.readMailbox(worker, primary, installed.familyId);
    check(read.committed.items[0].message.body === "private fixture body", "Worker reads the exact current approved mailbox");
    await lifecycle.refresh(worker, primary, { accessToken: "fixture-access-worker-refreshed", expiresAt: new Date(now + 7200000).toISOString() }, {
      credentialRevision: loaded.credentialRevision, bindingRevision: loaded.bindingRevision, groupEpoch: loaded.groupEpoch, authorizationFence: loaded.authorizationFence });
    const syncId = "fixture-worker-sync-000001", staged = await lifecycle.stageMailbox(worker, primary, installed.familyId, { expectedRevision: read.revision,
      syncId, mode: "history", anchorHistoryId: "100", items: [], deletions: [], labelChanges: [], continuation: null, complete: true,
      cursor: { ...installed.mailbox, historyId: "101" } });
    await lifecycle.commitMailbox(worker, primary, installed.familyId, { expectedRevision: staged.revision, syncId });
    check((await lifecycle.readMailboxStage(worker, primary, installed.familyId)).stage === null, "Worker completes real stage/commit and reads a cleared continuation");
    const fields = await reconnectFields(primary, "fixture-reconnect-worker-denied", installed.mailbox.mailboxEmail);
    const policy = seenPolicies.get(installed.mailbox.connectionId)!;
    await rejects(lifecycle.captureAuthorizationFence(worker, { tenantId: primary.tenantId, clientId }));
    await rejects(lifecycle.inspectBinding(worker, primary));
    await rejects(lifecycle.connect(worker, { ...primary, capabilities: ["gmail.readonly"] }, tokens("denied"), fields));
    await rejects(lifecycle.installReconnect(worker, primary, tokens("denied"), fields));
    await rejects(lifecycle.resumeReconnect(worker, primary));
    await rejects(lifecycle.disconnectMailbox(worker, primary, loaded.bindingRevision));
    await rejects(lifecycle.localDetach(worker, primary, loaded.bindingRevision));
    await rejects(lifecycle.patchMailboxTriage(worker, primary, installed.familyId, { expectedRevision: staged.revision + 1,
      itemId: "message-a", expectedItemVersion: 2, patch: { notes: "worker must not triage" } }));
    await rejects(lifecycle.prepareMailboxPolicy(worker, primary, installed.mailbox, { epoch: installed.epoch, expectedRevision: 1,
      expectedBinding: installed.mailbox, expectedEpoch: installed.epoch, policy }));
    await rejects(lifecycle.activateMailbox(worker, primary, installed.mailbox, { expectedRevision: 1, expectedEpoch: null, newEpoch: installed.epoch }));
    await rejects(lifecycle.load(worker, primary, "youtube.readonly"));
    await rejects(lifecycle.load(worker, otherPrincipal, "gmail.readonly"));
    await rejects(lifecycle.load({ ...worker, workerCapability: {} as GmailSyncWorkerCapability }, primary, "gmail.readonly"));
    await rejects(lifecycle.load({ ...worker, workerCapability: structuredClone(workerCapability) }, primary, "gmail.readonly"));
  });
  check(!isLiveGmailSyncWorkerCapability(expired), "Authority expires immediately when its approved operation exits");
  await rejects(lifecycle.load({ kind: "sync_worker", actorId: ownerId, workerCapability: expired! }, primary, "gmail.readonly"));
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  const pendingSyncId = "fixture-uncommitted-sync-0001";
  const pending = await lifecycle.stageMailbox(human, primary, installed.familyId, { expectedRevision: committed.revision, syncId: pendingSyncId,
    mode: "history", anchorHistoryId: "101", items: [item(installed.mailbox, "message-uncommitted", "102")], deletions: [], labelChanges: [],
    continuation: null, complete: true, cursor: { ...installed.mailbox, historyId: "102" } });
  const beforeDeniedCommit = await readFile(cachePath);
  workerSyncChecks = 0; revokeWorkerAtSyncCheck = 2;
  await withGmailSyncWorkerAuthority(expectedWorkerScope, async workerCapability => {
    await rejects(lifecycle.commitMailbox({ kind: "sync_worker", actorId: ownerId, workerCapability }, primary, installed.familyId,
      { expectedRevision: pending.revision, syncId: pendingSyncId }));
  });
  check(!stableApproverCurrentOwner && (await readFile(cachePath)).equals(beforeDeniedCommit), "Fresh approver-role loss during commit cannot publish or modify encrypted mail");
  stableApproverCurrentOwner = true; revokeWorkerAtSyncCheck = 0;
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  check(committed.committed.cursor?.historyId === "101" && committed.stage?.complete, "Denied worker commit retains the previous committed cursor and staging for authorized recovery");

  const newEpoch = "fixture-reconnected-mailbox-epoch-0002", fields = await reconnectFields(primary, newEpoch, installed.mailbox.mailboxEmail);
  await rejects(reconnect(primary, tokens("wrong-email"), { ...fields, verifiedMailboxEmail: "different@example.test" }), "GOOGLE_LIFECYCLE_CONFLICT");
  await rejects(reconnect(primary, tokens("stale-cas"), { ...fields, credentialRevision: fields.credentialRevision - 1 }), "GOOGLE_LIFECYCLE_CONFLICT");
  check((await lifecycle.readMailbox(human, primary, installed.familyId)).committed.cursor?.historyId === "101", "Wrong mailbox and stale reconnect CAS preserve old authorized reads");
  const oldDelegates = structuredClone(seenPolicies.get(installed.mailbox.connectionId)!.delegates);
  const reconnected = await reconnect(primary, tokens("reconnected"), fields);
  check(reconnected.installed && reconnected.mailbox.revision === "2", "Verified reconnect publishes a new exact binding revision");
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  check(committed.stage === null && committed.committed.items.length === 1 && committed.committed.items[0].message.body === "private fixture body"
    && committed.committed.items[0].triage.notes === "private fixture triage", "Reconnect preserves committed bodies/private triage and discards unpublished staging");
  check(committed.committed.cursor?.historyId === "101" && committed.committed.cursor.revision === "2", "Reconnect preserves cursor history while updating its exact binding revision");
  const newPolicy = seenPolicies.get(installed.mailbox.connectionId)!;
  check(newPolicy.revision === 2 && newPolicy.epoch === newEpoch && newPolicy.bindingRevision === "2"
    && JSON.stringify(newPolicy.delegates) === JSON.stringify(oldDelegates), "Canonical ACL advances once and preserves approved delegates");
  installed.mailbox = reconnected.mailbox; installed.epoch = newEpoch;
  const metadata = await lifecycle.mailboxMetadata(human, primary);
  const policyPath = gmailMailboxPolicyDocumentPath({ projectId, groupId: googleGrantRevokeGroupId(primary.identity), groupEpoch: metadata.groupEpoch,
    binding: installed.mailbox, epoch: installed.epoch }, { root: join(root, "policies") });
  roleDropAfterPolicy = { path: policyPath, previousRevision: JSON.parse(await readFile(policyPath, "utf8")).documentRevision };
  const interruptedFields = await reconnectFields(primary, "fixture-reconnected-mailbox-epoch-0003", installed.mailbox.mailboxEmail);
  await rejects(reconnect(primary, tokens("interrupted-policy"), interruptedFields), "GOOGLE_LIFECYCLE_AUTHORITY");
  check(!humanCurrentOwner && !roleDropAfterPolicy, "Fixture removes manager authority immediately after durable policy rebind");
  humanCurrentOwner = true;
  await rejects(lifecycle.readMailbox(human, primary, installed.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
  const resumed = await lifecycle.resumeReconnect(human, primary);
  check(resumed.installed && resumed.mailbox.revision === "3", "Authorized resume idempotently reconciles a policy write completed before interruption");
  installed.mailbox = resumed.mailbox; installed.epoch = interruptedFields.newEpoch;
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  check(committed.committed.items[0].triage.notes === "private fixture triage" && seenPolicies.get(installed.mailbox.connectionId)!.revision === 3,
    "Resuming reconnect neither drops private triage nor increments the ACL twice");
  roleDropAfterCache = { path: cachePath, previousRevision: committed.revision };
  const cacheInterruptedFields = await reconnectFields(primary, "fixture-reconnected-mailbox-epoch-0004", installed.mailbox.mailboxEmail);
  await rejects(reconnect(primary, tokens("interrupted-cache"), cacheInterruptedFields), "GMAIL_CACHE_ACCESS_DENIED");
  check(!humanCurrentOwner && !roleDropAfterCache, "Fixture removes manager authority after the durable cache rebind before publication");
  humanCurrentOwner = true;
  const cacheResumed = await lifecycle.resumeReconnect(human, primary);
  check(cacheResumed.installed && cacheResumed.mailbox.revision === "4", "Authorized resume reconciles an already-rebound cache without repeating its mutation");
  installed.mailbox = cacheResumed.mailbox; installed.epoch = cacheInterruptedFields.newEpoch;
  committed = await lifecycle.readMailbox(human, primary, installed.familyId);
  check(committed.committed.cursor?.revision === "4" && committed.committed.items[0].triage.notes === "private fixture triage", "Both interrupted phases preserve committed mailbox content and cursor");

  const peers = [principalPeer, clientPeer, tenantPeer], peerBytes = await Promise.all(peers.map(peer => readFile(join(root, "cache", peer.familyId + ".json"))));
  const disconnected = await lifecycle.disconnectMailbox(human, primary, 4);
  check(disconnected.disconnected && disconnected.providerRevoked === false, "Local disconnect explicitly reports no provider revocation");
  await rejects(lifecycle.load(human, primary, "gmail.readonly")); await rejects(lifecycle.readMailbox(human, primary, installed.familyId));
  const purged = decryptCache(await readFile(cachePath, "utf8"));
  check(purged.state === "purged" && purged.committed === null && purged.stage === null && purged.binding === null,
    "Disconnect removes committed bodies, private triage, cursor and staging from the encrypted cache");
  const purgedPolicy = await withGoogleProjectGate({ root: join(root, "journal"), projectId }, gate => readGmailMailboxPolicy({ projectId,
    groupId: googleGrantRevokeGroupId(primary.identity), groupEpoch: cacheResumed.groupEpoch, binding: installed.mailbox, epoch: installed.epoch }, {
    root: join(root, "policies"), gateRoot: join(root, "journal"), env, now: () => now,
    capability: issueGoogleGrantCapability(gate, { groupId: googleGrantRevokeGroupId(primary.identity), epoch: cacheResumed.groupEpoch,
      operation: "policy_read", resourceId: gmailMailboxFamilyId({ tenantId: installed.mailbox.tenantId, connectionId: installed.mailbox.connectionId,
        principalId: installed.mailbox.principalId, mailboxEmail: installed.mailbox.mailboxEmail }), storageRoot: join(root, "policies") }),
  }));
  check(purgedPolicy.state === "revoked" && purgedPolicy.policy === null, "Disconnect leaves an authenticated ACL tombstone with all private delegates erased");
  for (let index = 0; index < peers.length; index++) {
    const peer = peers[index], loaded = await lifecycle.load(human, peer.grant, "gmail.readonly"), read = await lifecycle.readMailbox(human, peer.grant, peer.familyId);
    check(loaded.accessToken.startsWith("fixture-access-") && read.committed.items[0].message.body === "private fixture body"
      && (await readFile(join(root, "cache", peer.familyId + ".json"))).equals(peerBytes[index]), "Disconnect preserves other principal/client/tenant grants and exact encrypted cache bytes");
  }
  check((await lifecycle.inspectBinding(human, primary)).state === "not_connected", "Only the chosen binding is detached");
  check(lifecycleChecks > 0 && policyLoads > 0 && networkCalls === 0, "All mailbox access uses current lifecycle+encrypted-policy checks and no remote request occurs");
  async function files(directory: string): Promise<string[]> {
    const result: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name); if (entry.isDirectory()) result.push(...await files(path)); else result.push(path);
    }
    return result;
  }
  for (const path of await files(root)) {
    const raw = await readFile(path, "utf8");
    check(!/private fixture body|private fixture triage|fixture-access-|fixture-refresh-/u.test(raw), "Journal/vault/cache/ACL fixture files contain no plaintext mail, triage or tokens");
  }
  console.log(`Native Gmail lifecycle: ${checks} checks passed (actual encrypted stores and synthetic current-role sources only).`);
} finally {
  globalThis.fetch = originalFetch;
  const absolute = resolve(root); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("pf-native-gmail-lifecycle-fixture-"));
  await rm(absolute, { recursive: true, force: true });
}
