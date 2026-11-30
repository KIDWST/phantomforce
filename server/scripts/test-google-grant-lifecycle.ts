import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createGoogleGrantLifecycle, type GoogleLifecycleOptions } from "../src/connectors/google-grant-lifecycle.js";
import { getGoogleGrantStatus, connectGoogleGrant, googleGrantBindingId, googleGrantDocumentPath, googleGrantRevokeGroupId, type GoogleGrantBinding, type GoogleGrantCapability } from "../src/connectors/google-grant-vault.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";
import { withGoogleProjectGate, issueGoogleGrantCapability, assertGoogleGrantCapability, type GoogleGrantGateCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { gmailMailboxFamilyId, purgeGmailMailboxCache, type GmailMailboxAuthorizationRequest } from "../src/connectors/gmail-mailbox-cache.js";
import { readGmailMailboxPolicy, gmailMailboxPolicyDocumentPath } from "../src/connectors/gmail-mailbox-policy-store.js";
import type { GmailInboxBinding, GmailInboxItem } from "../src/connectors/gmail-inbox-reader.js";

const projectId = "fixture-lifecycle-project", clientA = "fixture-alpha.apps.googleusercontent.com", clientB = "fixture-beta.apps.googleusercontent.com";
const principal = { issuer: "https://accounts.google.com" as const, subject: "109876543210123456789" };
const b1: GoogleGrantBinding = { tenantId: "hot-flash-docs", identity: { projectId, clientId: clientA, principal, authorizationContext: { kind: "gmail_mailbox", authorizationId: "a".repeat(43) } }, resourceType: "gmail_mailbox", resourceId: principal.subject };
const b2: GoogleGrantBinding = { ...b1, tenantId: "gridiron-queens", identity: { ...b1.identity, clientId: clientB } }, b3: GoogleGrantBinding = { ...b1, tenantId: "client-chicagoshots" };
const actor = { kind: "human" as const, actorId: "fixture-owner", sessionId: "fixture-current-login-session-1234" }, env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-lifecycle-master-encryption-secret-32-characters", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
const time = 1_795_980_000_000, scopes = ["openid", "https://www.googleapis.com/auth/gmail.readonly"];
const tokens = { accessToken: "fixture-lifecycle-access", refreshToken: "fixture-lifecycle-refresh", scopes, expiresAt: new Date(time + 3600_000).toISOString() };
const mailbox: GmailInboxBinding = { tenantId: b1.tenantId, connectionId: googleGrantBindingId(b1), principalId: principal.subject, mailboxEmail: "private@example.test", revision: "1" };
const resource = { tenantId: mailbox.tenantId, connectionId: mailbox.connectionId, principalId: mailbox.principalId, mailboxEmail: mailbox.mailboxEmail }, familyId = gmailMailboxFamilyId(resource);
async function verifiedConnect(target: ReturnType<typeof createGoogleGrantLifecycle>, binding: GoogleGrantBinding & { capabilities: GoogleGrantCapability[] }, input: { accessToken: string; refreshToken?: string; expiresAt: string; scopes: string[] },
  expected: Parameters<ReturnType<typeof createGoogleGrantLifecycle>["connect"]>[3]) {
  const { capabilities: _caps, ...locator } = binding, authorization = await nativeGoogleAuthorizationFixture({ binding: locator, actor, feature: "gmail-inbox", authorizationFence: expected.authorizationFence,
    root: join(dirname(target.journalPath), "../fixture-oauth"), now: time, tokens: input });
  return target.connect(actor, binding, authorization.tokens, { ...expected, authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
}
let checks = 0;
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejects(promise: Promise<unknown>, code: string) { await assert.rejects(promise, error => (error as { code?: string }).code === code && !(error as Error).message.includes(tokens.refreshToken)); checks++; }
function fixture(root: string, options: { allowed?: Set<string>; now?: () => number; coverage?: "complete-managed" | "unknown"; timeout?: number; denyMailbox?: (request: GmailMailboxAuthorizationRequest) => boolean | Promise<boolean> } = {}) {
  const allowed = options.allowed || new Set([b1.tenantId, b2.tenantId, b3.tenantId]);
  const config: GoogleLifecycleOptions = { root: join(root, "lifecycle"), vault: { root: join(root, "vault"), env }, env, now: options.now || (() => time), remoteTimeoutMs: options.timeout || 100,
    registry: { projectId, revision: 1, clientIds: [clientA, clientB], legacyCoverage: options.coverage || "complete-managed" },
    authorize: ({ actor: current, tenantIds }) => current.actorId === actor.actorId && current.sessionId === actor.sessionId && tenantIds.every(tenant => allowed.has(tenant)),
    mailbox: { root: join(root, "cache"), policyRoot: join(root, "policies"), authorize: async (current, request, context) => {
      if (current.actorId !== actor.actorId || !allowed.has(request.resource.tenantId) || await options.denyMailbox?.(request)) throw new Error("Fixture denied");
      context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
    } } };
  return { config, lifecycle: createGoogleGrantLifecycle(config) };
}
async function child(root: string, mode: string, extra: string[] = []) {
  return new Promise<string>((resolveChild, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), mode, root, ...extra], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = ""; processChild.stdout.on("data", chunk => { output += chunk; }); processChild.stderr.on("data", chunk => { errors += chunk; }); processChild.on("error", reject);
    processChild.on("exit", code => code === 0 ? resolveChild(output.trim()) : reject(new Error("Fixture child failed: " + errors.slice(0, 400))));
  });
}
if (process.argv[2]?.startsWith("--child-")) {
  const { lifecycle } = fixture(process.argv[3]);
  try {
    if (process.argv[2] === "--child-load") { await lifecycle.load(actor, b1, "gmail.readonly"); process.stdout.write("loaded"); }
    else { await lifecycle.beginRevocation(actor, { previewId: process.argv[4], impactDigest: process.argv[5], idempotencyKey: process.argv[6] }); process.stdout.write("begun"); }
  } catch (error) { const code = (error as { code?: string }).code; if (code === "GOOGLE_LIFECYCLE_BLOCKED" || code === "GOOGLE_LIFECYCLE_CONFLICT") process.stdout.write("blocked"); else throw error; }
} else {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-google-lifecycle-")), allowed = new Set([b1.tenantId, b2.tenantId, b3.tenantId]);
  let denyTriage = false, denyAtRevision: number | null = null;
  const { lifecycle, config } = fixture(root, { allowed, denyMailbox: async request => {
    if (request.operation !== "triage") return false;
    if (denyTriage) return true;
    if (denyAtRevision !== null) { const envelope = JSON.parse(await readFile(join(root, "cache", familyId + ".json"), "utf8")); return envelope.documentRevision === denyAtRevision; }
    return false;
  } });
  try {
    const initialFence = await lifecycle.initialize(); equal(initialFence.projectAuthEpoch, 1, "New managed project starts at one authorization epoch");
    for (const badAuthority of ["true", "false", 1, {}, []]) {
      const malformedAuthority = createGoogleGrantLifecycle({ ...config, authorize: (() => badAuthority) as unknown as GoogleLifecycleOptions["authorize"] });
      await rejects(malformedAuthority.captureAuthorizationFence(actor, { tenantId: b1.tenantId, clientId: clientA }), "GOOGLE_LIFECYCLE_AUTHORITY");
    }
    const unknownPrincipalFence = await lifecycle.captureAuthorizationFence(actor, { tenantId: b1.tenantId, clientId: clientA });
    const first = await verifiedConnect(lifecycle, { ...b1, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 0, bindingRevision: 0, authorizationFence: unknownPrincipalFence });
    equal([first.credentialRevision, first.bindingRevision, first.groupEpoch], [1, 1, 1], "Real vault connection is created through project gate and journal");
    await verifiedConnect(lifecycle, { ...b2, capabilities: ["gmail.readonly"] }, { ...tokens, accessToken: "fixture-second-client-access" }, { credentialRevision: 0, bindingRevision: 0, authorizationFence: initialFence });
    await verifiedConnect(lifecycle, { ...b3, capabilities: ["gmail.readonly"] }, { accessToken: "fixture-third-brand-access", expiresAt: tokens.expiresAt, scopes }, { credentialRevision: 1, bindingRevision: 0, authorizationFence: initialFence });
    const loaded = await lifecycle.load(actor, b1, "gmail.readonly"); equal(loaded.refreshToken, tokens.refreshToken, "Shared-client brand binding preserves the actual encrypted refresh token");
    equal(loaded.credentialRevision, 2, "Separate clients keep independent credential revisions");
    const refreshed = await lifecycle.refresh(actor, b1, { accessToken: "fixture-refreshed-through-coordinator", expiresAt: tokens.expiresAt },
      { credentialRevision: 2, bindingRevision: 1, groupEpoch: loaded.groupEpoch, authorizationFence: loaded.authorizationFence });
    equal(refreshed.credentialRevision, 3, "Real refresh transport result commits through guarded CAS");
    await rejects(lifecycle.refresh(actor, b1, { accessToken: "fixture-invalid-refresh", expiresAt: "invalid-date" }, { credentialRevision: 3, bindingRevision: 1, groupEpoch: loaded.groupEpoch, authorizationFence: loaded.authorizationFence }), "GOOGLE_LIFECYCLE_INPUT");
    equal((await lifecycle.load(actor, b1, "gmail.readonly")).credentialRevision, 3, "Invalid provider token shape never writes a group-blocking intent");
    await rejects(lifecycle.refresh(actor, b1, { accessToken: "fixture-stale-refresh", expiresAt: tokens.expiresAt },
      { credentialRevision: 2, bindingRevision: 1, groupEpoch: loaded.groupEpoch, authorizationFence: loaded.authorizationFence }), "GOOGLE_LIFECYCLE_CONFLICT");
    await rejects(getGoogleGrantStatus(b1, config.vault), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    await rejects(getGoogleGrantStatus(b1, { ...config.vault, lifecycleRoot: config.root, capability: {} as GoogleGrantGateCapability }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    let expired: GoogleGrantGateCapability | undefined;
    await withGoogleProjectGate({ root: config.root, projectId }, async handle => { expired = issueGoogleGrantCapability(handle, { groupId: googleGrantRevokeGroupId(b1.identity), epoch: 1, operation: "status", resourceId: googleGrantBindingId(b1), storageRoot: config.vault.root! }); });
    await rejects(getGoogleGrantStatus(b1, { ...config.vault, lifecycleRoot: config.root, capability: expired }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    await withGoogleProjectGate({ root: join(root, "wrong-project-namespace"), projectId }, async handle => {
      const capability = issueGoogleGrantCapability(handle, { groupId: googleGrantRevokeGroupId(b1.identity), epoch: 1, operation: "status", resourceId: googleGrantBindingId(b1), storageRoot: config.vault.root! });
      await rejects(getGoogleGrantStatus(b1, { ...config.vault, lifecycleRoot: config.root, capability }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    });
    const prepared = await lifecycle.prepareMailboxPolicy(actor, b1, mailbox, { epoch: "fixture_mail_epoch_one_1234", expectedRevision: 0, expectedBinding: null, expectedEpoch: null,
      policy: { version: 1, resource, bindingRevision: mailbox.revision, epoch: "fixture_mail_epoch_one_1234", revision: 1, state: "active", delegates: [] } });
    equal([prepared.state, prepared.policyRevision, prepared.familyId], ["active", 1, familyId], "Canonical ACL is indexed and encrypted before cache activation");
    const activated = await lifecycle.activateMailbox(actor, b1, mailbox, { expectedRevision: 0, expectedEpoch: null, newEpoch: "fixture_mail_epoch_one_1234" }); equal(activated.revision, 1, "Cache activation is journaled before the real encrypted leaf write");
    const item: GmailInboxItem = { id: "fixture_message_1", sourceId: `gmail:${mailbox.connectionId}:fixture_message_1`, threadId: "fixture_thread_1", historyId: "100", mailboxEmail: mailbox.mailboxEmail,
      subject: "Private fixture mailbox subject", body: "Private fixture mailbox body", bodyState: "plain", bodyTruncated: false, headers: { from: "sender@example.test", to: mailbox.mailboxEmail, cc: "", replyTo: "", date: "", messageId: "", inReplyTo: "" }, labels: ["INBOX"], occurredAt: new Date(time).toISOString() };
    await lifecycle.stageMailbox(actor, b1, familyId, { expectedRevision: 1, syncId: "fixture_sync_identifier_1234", mode: "snapshot", anchorHistoryId: "100", items: [item], deletions: [], labelChanges: [], continuation: null, complete: true, cursor: { ...mailbox, historyId: "100" } });
    await lifecycle.commitMailbox(actor, b1, familyId, { expectedRevision: 2, syncId: "fixture_sync_identifier_1234" });
    const cached = await lifecycle.readMailbox(actor, b1, familyId); equal(cached.committed.items.length, 1, "Actual cache data reads through the same live parent project gate");
    const cachePath = join(config.mailbox!.root, familyId + ".json"), oldCacheEnvelope = await readFile(cachePath, "utf8");
    await lifecycle.patchMailboxTriage(actor, b1, familyId, { expectedRevision: 3, itemId: item.id, expectedItemVersion: 1, patch: { notes: "Private fixture triage concern" } });
    denyTriage = true;
    await rejects(lifecycle.patchMailboxTriage(actor, b1, familyId, { expectedRevision: 4, itemId: item.id, expectedItemVersion: 2, patch: { notes: "Denied fixture notes" } }), "GOOGLE_LIFECYCLE_AUTHORITY");
    denyTriage = false; equal((await lifecycle.readMailbox(actor, b1, familyId)).revision, 4, "Denied triage leaves legitimate owner reads available");
    await rejects(lifecycle.patchMailboxTriage(actor, b1, familyId, { expectedRevision: 3, itemId: item.id, expectedItemVersion: 2, patch: { notes: "Stale fixture notes" } }), "GMAIL_CACHE_CONFLICT");
    equal((await lifecycle.readMailbox(actor, b1, familyId)).revision, 4, "Unchanged-leaf stale CAS rolls back only its intent");
    await rejects(lifecycle.stageMailbox(actor, b1, familyId, { expectedRevision: 4, syncId: "fixture_invalid_stage_1234", mode: "snapshot", anchorHistoryId: "100", items: [], deletions: [], labelChanges: [], continuation: null, complete: false, cursor: null }), "GMAIL_CACHE_STAGE_INVALID");
    equal((await lifecycle.readMailbox(actor, b1, familyId)).revision, 4, "Invalid stage cannot wedge the project group");
    denyAtRevision = 5;
    await rejects(lifecycle.patchMailboxTriage(actor, b1, familyId, { expectedRevision: 4, itemId: item.id, expectedItemVersion: 2, patch: { notes: "Committed before lost permission receipt" } }), "GMAIL_CACHE_ACCESS_DENIED");
    denyAtRevision = null;
    await rejects(lifecycle.readMailbox(actor, b1, familyId), "GOOGLE_LIFECYCLE_BLOCKED");
    equal(await lifecycle.recoverMailboxMutation(actor, b1, familyId), { recovered: true, revision: 5 }, "Lost response reconciles the exact already-committed leaf revision");
    const recoveredTriage = (await lifecycle.readMailbox(actor, b1, familyId)).committed.items[0];
    equal([recoveredTriage.triage.notes, recoveredTriage.version], ["Committed before lost permission receipt", 3], "Recovery preserves the committed triage and item version without rewriting data");
    const policyPath = gmailMailboxPolicyDocumentPath({ projectId, groupId: googleGrantRevokeGroupId(b1.identity), groupEpoch: 1, binding: mailbox, epoch: activated.epoch }, { root: config.mailbox!.policyRoot! }), oldPolicyEnvelope = await readFile(policyPath, "utf8");
    await lifecycle.prepareMailboxPolicy(actor, b1, mailbox, { epoch: activated.epoch, expectedRevision: 1, expectedBinding: mailbox, expectedEpoch: activated.epoch,
      policy: { version: 1, resource, bindingRevision: mailbox.revision, epoch: activated.epoch, revision: 2, state: "active", delegates: [] } });
    const currentPolicyEnvelope = await readFile(policyPath, "utf8");
    await writeFile(policyPath, oldPolicyEnvelope); await rejects(lifecycle.readMailbox(actor, b1, familyId), "GOOGLE_LIFECYCLE_AUTHORITY");
    await writeFile(policyPath, currentPolicyEnvelope); equal((await lifecycle.readMailbox(actor, b1, familyId)).revision, 5, "Journal revision fence rejects a valid old ACL envelope without wedging current access");
    const currentCacheEnvelope = await readFile(cachePath, "utf8"); await writeFile(cachePath, oldCacheEnvelope);
    await rejects(lifecycle.readMailbox(actor, b1, familyId), "GOOGLE_LIFECYCLE_CONFLICT");
    await rejects(lifecycle.readMailboxStage(actor, b1, familyId), "GOOGLE_LIFECYCLE_CONFLICT");
    await rejects(lifecycle.patchMailboxTriage(actor, b1, familyId, { expectedRevision: 3, itemId: item.id, expectedItemVersion: 1, patch: { notes: "Replayed stale cache write" } }), "GOOGLE_LIFECYCLE_CONFLICT");
    await writeFile(cachePath, currentCacheEnvelope); equal((await lifecycle.readMailbox(actor, b1, familyId)).revision, 5, "Restoring exact current cache leaves owner access available without an intent");
    await rejects(lifecycle.localDetach(actor, b1, 1), "GOOGLE_LIFECYCLE_BLOCKED");
    allowed.delete(b2.tenantId); await rejects(lifecycle.previewRevocation(actor, b1.identity), "GOOGLE_LIFECYCLE_AUTHORITY"); allowed.add(b2.tenantId);
    const stalePreview = await lifecycle.previewRevocation(actor, b1.identity);
    await lifecycle.localDetach(actor, b3, 1);
    const detachedMailbox = { ...mailbox, tenantId: b3.tenantId, connectionId: googleGrantBindingId(b3), revision: "2" };
    await rejects(lifecycle.activateMailbox(actor, b3, detachedMailbox, { expectedRevision: 0, expectedEpoch: null, newEpoch: "fixture_detached_mail_epoch" }), "GOOGLE_LIFECYCLE_BLOCKED");
    await rejects(lifecycle.prepareMailboxPolicy(actor, b3, detachedMailbox, { epoch: "fixture_detached_mail_epoch", expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy: { version: 1, resource: { tenantId: detachedMailbox.tenantId, connectionId: detachedMailbox.connectionId, principalId: detachedMailbox.principalId, mailboxEmail: detachedMailbox.mailboxEmail }, bindingRevision: "2", epoch: "fixture_detached_mail_epoch", revision: 1, state: "active", delegates: [] } }), "GOOGLE_LIFECYCLE_BLOCKED");
    await rejects(lifecycle.beginRevocation(actor, { previewId: stalePreview.previewId, impactDigest: stalePreview.impactDigest, idempotencyKey: "fixture-stale-preview" }), "GOOGLE_LIFECYCLE_CONFLICT");
    const freshFence = await lifecycle.captureAuthorizationFence(actor, { tenantId: b3.tenantId, clientId: clientA });
    await verifiedConnect(lifecycle, { ...b3, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 3, bindingRevision: 2, authorizationFence: freshFence });
    const preview = await lifecycle.previewRevocation(actor, b1.identity); equal(new Set(preview.affected.map(row => row.tenantId)).size, 3, "Preview includes all three tenants across both clients"); equal(preview.resourceFamilies, 1, "Preview includes the separately indexed mailbox family");
    const processResults = await Promise.all([child(root, "--child-begin", [preview.previewId, preview.impactDigest, "fixture-process-a"]), child(root, "--child-begin", [preview.previewId, preview.impactDigest, "fixture-process-b"])]);
    equal(processResults.sort(), ["begun", "blocked"], "Independent processes serialize the preview CAS under the same project lock");
    const winningKey = processResults[0] === "begun" ? "fixture-process-a" : "fixture-process-b";
    // Sorting above is presentation only; recover the same operation by its encrypted receipt with either idempotency key.
    let operation: Awaited<ReturnType<typeof lifecycle.beginRevocation>>;
    try { operation = await lifecycle.beginRevocation(actor, { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: winningKey }); }
    catch { operation = await lifecycle.beginRevocation(actor, { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: winningKey === "fixture-process-a" ? "fixture-process-b" : "fixture-process-a" }); }
    check(operation.blocked && !operation.complete, "Initial durable block precedes all provider and purge work");
    await rejects(lifecycle.load(actor, b1, "gmail.readonly"), "GOOGLE_LIFECYCLE_BLOCKED"); equal(await child(root, "--child-load"), "blocked", "Another process observes the same durable visibility block");
    const afterBlockFence = await lifecycle.captureAuthorizationFence(actor, { tenantId: b1.tenantId, clientId: clientA }); check(afterBlockFence.projectAuthEpoch > initialFence.projectAuthEpoch, "New unknown-principal starts capture the advanced project fence");
    await rejects(verifiedConnect(lifecycle, { ...b1, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 4, bindingRevision: 1, authorizationFence: afterBlockFence }), "GOOGLE_LIFECYCLE_BLOCKED");
    await rejects(verifiedConnect(lifecycle, { ...b2, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 1, bindingRevision: 1, authorizationFence: unknownPrincipalFence }), "GOOGLE_LIFECYCLE_CONFLICT");
    await rejects(lifecycle.refresh(actor, b1, { accessToken: "fixture-late-provider-result", expiresAt: tokens.expiresAt }, { credentialRevision: 4, bindingRevision: 1, groupEpoch: 1, authorizationFence: initialFence }), "GOOGLE_LIFECYCLE_BLOCKED");
    await rejects(lifecycle.readMailbox(actor, b1, familyId), "GOOGLE_LIFECYCLE_BLOCKED");
    // Simulate a leaf purge succeeding just before the journal progress receipt was lost.
    await withGoogleProjectGate({ root: config.root, projectId }, async handle => {
      const capability = issueGoogleGrantCapability(handle, { groupId: googleGrantRevokeGroupId(b1.identity), epoch: operation.groupEpoch, operation: "purge", resourceId: familyId, storageRoot: config.mailbox!.root });
      await purgeGmailMailboxCache(mailbox, { epoch: activated.epoch, expectedRevision: 5 }, { root: config.mailbox!.root, env, actorId: actor.actorId, projectId, groupId: googleGrantRevokeGroupId(b1.identity), groupEpoch: operation.groupEpoch, gateRoot: config.root, capability,
        authorize: request => ({ ...request, policyRevision: "fixture-purge-recovery" }) });
    });
    const partialPurge = await lifecycle.purgeRevocationBatch(actor, operation.operationId, 1); equal(partialPurge.remainingResources, 0, "Resumed purge accepts the exact already-purged cache tombstone"); check(partialPurge.remainingBindings > 0 && !partialPurge.localComplete, "Purge work stays bounded to the requested batch");
    const reopened = fixture(root).lifecycle;
    let receipt = await reopened.purgeRevocationBatch(actor, operation.operationId, 1);
    while (!receipt.localComplete) receipt = await reopened.purgeRevocationBatch(actor, operation.operationId, 1);
    check(receipt.localComplete && !receipt.complete && receipt.blocked, "Physical purge can finish while remote outcome remains unconfirmed");
    await withGoogleProjectGate({ root: config.root, projectId }, async handle => {
      const groupId = googleGrantRevokeGroupId(b1.identity), policyCapability = issueGoogleGrantCapability(handle, { groupId, epoch: operation.groupEpoch, operation: "policy_read", resourceId: familyId, storageRoot: config.mailbox!.policyRoot! });
      const acl = await readGmailMailboxPolicy({ projectId, groupId, groupEpoch: operation.groupEpoch, binding: mailbox, epoch: activated.epoch }, { root: config.mailbox!.policyRoot!, gateRoot: config.root, env, capability: policyCapability });
      equal([acl.state, acl.policy], ["revoked", null], "Group purge erases the actual canonical ACL and all delegate identities");
      for (const binding of [b1, b2, b3]) {
        const capability = issueGoogleGrantCapability(handle, { groupId, epoch: operation.groupEpoch, operation: "status", resourceId: googleGrantBindingId(binding), storageRoot: config.vault.root! });
        const status = await getGoogleGrantStatus(binding, { ...config.vault, lifecycleRoot: config.root, capability }); equal([status.state, status.hasRefreshToken], ["not_connected", false], "Every client/workspace loses its ordinary encrypted token binding");
      }
    });
    const timeoutLifecycle = fixture(root, { timeout: 10 }).lifecycle;
    const unknown = await timeoutLifecycle.runRemoteRevocationAttempt(actor, operation.operationId, async ({ signal }) => { await delay(40); check(signal.aborted, "Bounded remote adapter receives cancellation"); return "confirmed"; });
    equal(unknown.remote, "unknown", "A timed-out provider request is not represented as successful revoke");
    const principalB = { ...principal, subject: "209876543210123456789" }, independent: GoogleGrantBinding = { ...b2, identity: { ...b2.identity, principal: principalB }, resourceId: principalB.subject };
    const independentFence = await reopened.captureAuthorizationFence(actor, { tenantId: independent.tenantId, clientId: independent.identity.clientId });
    const independentConnect = await verifiedConnect(reopened, { ...independent, capabilities: ["gmail.readonly"] }, { ...tokens, accessToken: "fixture-independent-principal-access", refreshToken: "fixture-independent-principal-refresh" }, { credentialRevision: 0, bindingRevision: 0, authorizationFence: independentFence });
    equal(independentConnect.state, "stored", "An unknown revoke for principal A does not block a fresh principal B authorization");
    const independentLoad = await reopened.load(actor, independent, "gmail.readonly");
    const independentRefresh = await reopened.refresh(actor, independent, { accessToken: "fixture-independent-refreshed", expiresAt: tokens.expiresAt }, { credentialRevision: independentLoad.credentialRevision, bindingRevision: independentLoad.bindingRevision, groupEpoch: independentLoad.groupEpoch, authorizationFence: independentLoad.authorizationFence });
    equal(independentRefresh.credentialRevision, 2, "Unrelated principal B can refresh with the current project fence while A remains blocked");
    await rejects(reopened.load(actor, b1, "gmail.readonly"), "GOOGLE_LIFECYCLE_BLOCKED");
    await delay(50); equal((await reopened.operationStatus(actor, operation.operationId)).remote, "unknown", "Late adapter completion cannot reopen or rewrite the durable outcome");
    let gateFree = false;
    const complete = await reopened.runRemoteRevocationAttempt(actor, operation.operationId, async ({ token }) => {
      equal(token, tokens.refreshToken, "Remote adapter receives only an exact encrypted managed grant token");
      await withGoogleProjectGate({ root: config.root, projectId }, async () => { gateFree = true; }); return "confirmed";
    });
    check(gateFree && complete.complete && complete.remote === "confirmed" && !complete.blocked, "Remote I/O runs outside locks and only confirmed+purged completes revoke");
    const journal = await readFile(lifecycle.journalPath, "utf8");
    for (const secretValue of [tokens.accessToken, tokens.refreshToken, principal.subject, b1.tenantId, mailbox.mailboxEmail, actor.actorId, actor.sessionId, item.subject, item.body, "Private fixture triage concern"]) check(!journal.includes(secretValue), "All sensitive journal identity/token/impact data remains encrypted");
    const postFence = await reopened.captureAuthorizationFence(actor, { tenantId: b1.tenantId, clientId: clientA }); check(postFence.projectAuthEpoch > unknownPrincipalFence.projectAuthEpoch, "Finalization leaves a newer project-wide authorization fence");
    await rejects(verifiedConnect(reopened, { ...b1, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 5, bindingRevision: 2, authorizationFence: initialFence }), "GOOGLE_LIFECYCLE_CONFLICT");
    const post = await verifiedConnect(reopened, { ...b1, capabilities: ["gmail.readonly"] }, tokens, { credentialRevision: 5, bindingRevision: 2, authorizationFence: postFence }); check(post.groupEpoch > operation.groupEpoch, "Only a fresh explicit post-revocation authorization opens a new group epoch");
    const unknownCoverage = fixture(join(root, "unknown-coverage"), { coverage: "unknown" }).lifecycle; await rejects(unknownCoverage.initialize(), "GOOGLE_LIFECYCLE_COVERAGE");
    const unindexedRoot = join(root, "unindexed-cache"), unindexed = fixture(unindexedRoot);
    await mkdir(unindexed.config.mailbox!.root, { recursive: true }); await writeFile(join(unindexed.config.mailbox!.root, "a".repeat(64) + ".json"), "synthetic-unindexed-encrypted-leaf-placeholder");
    await rejects(unindexed.lifecycle.initialize(), "GOOGLE_LIFECYCLE_COVERAGE");
    const unindexedPolicyRoot = join(root, "unindexed-policy"), unindexedPolicy = fixture(unindexedPolicyRoot);
    await mkdir(unindexedPolicy.config.mailbox!.policyRoot!, { recursive: true }); await writeFile(join(unindexedPolicy.config.mailbox!.policyRoot!, "gpolicy_" + "b".repeat(64) + ".json"), "synthetic-unindexed-encrypted-policy-placeholder");
    await rejects(unindexedPolicy.lifecycle.initialize(), "GOOGLE_LIFECYCLE_COVERAGE");
    const changedRegistry = createGoogleGrantLifecycle({ ...config, registry: { ...config.registry, revision: 2 } }); await rejects(changedRegistry.operationStatus(actor, operation.operationId), "GOOGLE_LIFECYCLE_COVERAGE");
    const validJournal = await readFile(lifecycle.journalPath, "utf8"), tampered = JSON.parse(validJournal); tampered.revision++;
    await writeFile(lifecycle.journalPath, JSON.stringify(tampered)); await rejects(reopened.load(actor, b1, "gmail.readonly"), "GOOGLE_LIFECYCLE_STORAGE"); equal(await readFile(lifecycle.journalPath, "utf8"), JSON.stringify(tampered), "Tampered project state is preserved rather than reset"); await writeFile(lifecycle.journalPath, validJournal);
    const credentialPath = googleGrantDocumentPath(b1.identity, config.vault), beforeCredential = await readFile(credentialPath, "utf8");
    const current = await reopened.load(actor, b1, "gmail.readonly"); await writeFile(credentialPath + ".lock", "fixture-held-leaf");
    const interrupted = reopened.refresh(actor, b1, { accessToken: "fixture-never-committed-refresh", expiresAt: tokens.expiresAt }, { credentialRevision: current.credentialRevision, bindingRevision: current.bindingRevision, groupEpoch: current.groupEpoch, authorizationFence: current.authorizationFence }); void interrupted.catch(() => undefined);
    await delay(50); await writeFile(credentialPath, "{fixture-corrupt-leaf"); await unlink(credentialPath + ".lock"); await rejects(interrupted, "GOOGLE_GRANT_STORAGE_INVALID"); await writeFile(credentialPath, beforeCredential);
    await rejects(reopened.load(actor, b1, "gmail.readonly"), "GOOGLE_LIFECYCLE_BLOCKED");
    const recoveryPreview = await reopened.previewRevocation(actor, b1.identity); const recovery = await reopened.beginRevocation(actor, { previewId: recoveryPreview.previewId, impactDigest: recoveryPreview.impactDigest, idempotencyKey: "fixture-recover-interrupted-mutation" });
    await reopened.purgeRevocationBatch(actor, recovery.operationId, 50); const recovered = await reopened.runRemoteRevocationAttempt(actor, recovery.operationId, async () => "confirmed"); check(recovered.complete, "Durable pre-leaf mutation intent remains indexed and can recover through explicit full purge");
    equal((await readdir(config.root)).filter(name => /\.lock$|\.tmp$/u.test(name)), [], "Completed coordinator calls leave no owned gate locks or temporary writes");
    console.log(`Google grant lifecycle: ${checks} isolated checks passed (real encrypted vault/cache adapters; synthetic remote outcomes).`);
  } finally { const absolute = resolve(root); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("phantomforce-google-lifecycle-")); await rm(absolute, { recursive: true, force: true }); }
}
