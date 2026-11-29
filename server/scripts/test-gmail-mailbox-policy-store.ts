import assert from "node:assert/strict";
import { createDecipheriv, createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import type { AccessSession } from "../src/access/session.js";
import { createGmailMailboxAccessPolicy, createGmailMailboxAuthorizer, replaceGmailMailboxDelegates } from "../src/connectors/gmail-mailbox-access.js";
import { activateGmailMailboxEpoch, gmailMailboxFamilyId, readGmailMailboxCache } from "../src/connectors/gmail-mailbox-cache.js";
import { googleGrantRevokeGroupId } from "../src/connectors/google-grant-vault.js";
import { assertGoogleGrantCapability, issueGoogleGrantCapability, withGoogleProjectGate, type GoogleGrantGateCapability, type GoogleGrantGateOperation, type GoogleGrantGateScope } from "../src/connectors/google-grant-lifecycle-gate.js";
import { GmailMailboxPolicyStoreError, gmailMailboxPolicyDocumentPath, purgeGmailMailboxPolicy, readGmailMailboxPolicy, writeGmailMailboxPolicy,
  type GmailMailboxPolicyScope, type GmailMailboxPolicyStoreOptions } from "../src/connectors/gmail-mailbox-policy-store.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-gmail-policy-fixture-"));
const root = join(temporary, "acl"), gateRoot = join(temporary, "lifecycle");
const master = "fixture-oauth-master-64bytes-private-DO-NOT-USE-IN-PRODUCTION-0123456789";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-policy-key-v1" };
const now = Date.parse("2026-11-29T20:00:00.000Z");
const binding = { tenantId: "hot-flash-docs", connectionId: "fixture-private-connection-a", principalId: "fixture-private-principal-a", mailboxEmail: "private-brand@example.test", revision: "fixture-binding-revision-1" };
const identity = { projectId: "fixture-google-project-a", clientId: "fixture-client.apps.googleusercontent.com", principal: { issuer: "https://accounts.google.com" as const, subject: binding.principalId } };
const scope: GmailMailboxPolicyScope = { projectId: identity.projectId, groupId: googleGrantRevokeGroupId(identity), groupEpoch: 1, binding, epoch: "fixture-cache-epoch-one-1234567890" };
const authSessionId = "fixture-internal-owner-session-1234567890";
const owner: AccessSession = { id: "db:" + authSessionId, authSessionId, userId: "fixture-private-owner", label: "Fixture", role: "client", canManageAccess: false,
  businessTenantId: binding.tenantId, orgId: binding.tenantId, memberships: [{ orgId: binding.tenantId, orgName: "Fixture", role: "owner" }] };
const initial = createGmailMailboxAccessPolicy(owner, binding, { epoch: scope.epoch });
const family = (value: typeof binding) => { const { revision: _revision, ...resource } = value; return gmailMailboxFamilyId(resource); };
const familyId = family(binding);
const documentPath = gmailMailboxPolicyDocumentPath(scope, { root });
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function denied(work: Promise<unknown>, code: string) {
  await assert.rejects(work, error => {
    assert.ok(error instanceof GmailMailboxPolicyStoreError); assert.equal(error.code, code);
    const detail = JSON.stringify({ ...error, message: error.message, stack: error.stack });
    for (const privateValue of [master, binding.mailboxEmail, binding.principalId, root, "fixture-raw-error-secret"]) assert.equal(detail.includes(privateValue), false);
    return true;
  }); checks++;
}
function capability(gate: Parameters<typeof issueGoogleGrantCapability>[0], operation: GoogleGrantGateOperation, value = scope, overrides: Partial<GoogleGrantGateScope> = {}) {
  return issueGoogleGrantCapability(gate, { groupId: value.groupId, epoch: value.groupEpoch, operation, resourceId: family(value.binding), storageRoot: root, ...overrides });
}
function access<T>(operation: GoogleGrantGateOperation, work: (options: GmailMailboxPolicyStoreOptions) => Promise<T>, value = scope, overrides: Partial<GoogleGrantGateScope> = {}) {
  return withGoogleProjectGate({ root: gateRoot, projectId: value.projectId }, gate => work({ root, gateRoot, env, now: () => now, capability: capability(gate, operation, value, overrides) }));
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("No network is permitted in policy registry fixtures."); }) as typeof fetch;
try {
  const absent = await access("policy_read", options => readGmailMailboxPolicy(scope, options));
  check(absent.state === "absent" && absent.revision === 0 && absent.policy === null, "Missing policies stay missing and never synthesize permissive owner ACLs.");
  const created = await access("policy_write", options => writeGmailMailboxPolicy(scope, { expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy: initial }, options));
  check(created.revision === 1 && created.policyRevision === 1, "Initial policy starts with independent document and policy revisions.");
  const firstBytes = await readFile(documentPath, "utf8");
  for (const privateValue of [master, binding.mailboxEmail, binding.principalId, binding.tenantId, binding.connectionId, identity.projectId, owner.userId!, '"delegates"', '"permissions"']) check(!firstBytes.includes(privateValue), "The complete identity and ACL are encrypted at rest.");
  check(!basename(documentPath).includes(binding.connectionId) && /^gpolicy_[a-f0-9]{64}\.json$/u.test(basename(documentPath)), "Only opaque digests appear in canonical filenames.");
  const read = await access("policy_read", options => readGmailMailboxPolicy(scope, options));
  assert.deepEqual(read.policy, initial); checks++;
  const delegated = replaceGmailMailboxDelegates(owner, initial, { expectedRevision: 1, delegates: [{ userId: "fixture-private-reader-a", permissions: ["read", "triage"] }] }, { currentMemberUserIds: [owner.userId!, "fixture-private-reader-a"] });
  await access("policy_write", options => writeGmailMailboxPolicy(scope, { expectedRevision: 1, expectedBinding: binding, expectedEpoch: scope.epoch, policy: delegated }, options));
  const third = replaceGmailMailboxDelegates(owner, delegated, { expectedRevision: 2, delegates: [] }, { currentMemberUserIds: [owner.userId!] });
  const race = await withGoogleProjectGate({ root: gateRoot, projectId: scope.projectId }, async gate => {
    const options = { root, gateRoot, env, capability: capability(gate, "policy_write"), now: () => now };
    return Promise.allSettled([writeGmailMailboxPolicy(scope, { expectedRevision: 2, expectedBinding: binding, expectedEpoch: scope.epoch, policy: third }, options),
      writeGmailMailboxPolicy(scope, { expectedRevision: 2, expectedBinding: binding, expectedEpoch: scope.epoch, policy: third }, options)]);
  });
  check(race.filter(value => value.status === "fulfilled").length === 1 && race.filter(value => value.status === "rejected" && value.reason.code === "GMAIL_POLICY_CONFLICT").length === 1, "Concurrent writers sharing one expected document revision have one winner.");
  await denied(access("policy_write", options => writeGmailMailboxPolicy(scope, { expectedRevision: 1, expectedBinding: binding, expectedEpoch: scope.epoch, policy: third }, options)), "GMAIL_POLICY_CONFLICT");
  await denied(access("policy_write", options => writeGmailMailboxPolicy(scope, { expectedRevision: 3, expectedBinding: binding, expectedEpoch: scope.epoch, policy: { ...third, revision: 9 } }, options)), "GMAIL_POLICY_CONFLICT");

  let escaped: GoogleGrantGateCapability | undefined;
  await withGoogleProjectGate({ root: gateRoot, projectId: scope.projectId }, async gate => { escaped = capability(gate, "policy_read"); });
  await denied(readGmailMailboxPolicy(scope, { root, gateRoot, env, capability: escaped! }), "GMAIL_POLICY_GATE");
  await denied(readGmailMailboxPolicy(scope, { root, gateRoot, env, capability: {} as GoogleGrantGateCapability }), "GMAIL_POLICY_GATE");
  for (const operation of ["cache", "load", "purge", "policy_write"] as const) await denied(access(operation, options => readGmailMailboxPolicy(scope, options)), "GMAIL_POLICY_GATE");
  for (const mismatch of [{ groupId: "ggr_" + "b".repeat(64) }, { epoch: 2 }, { resourceId: "foreign-family" }, { storageRoot: join(temporary, "other-acl") }])
    await denied(access("policy_read", options => readGmailMailboxPolicy(scope, options), scope, mismatch), "GMAIL_POLICY_GATE");
  await withGoogleProjectGate({ root: gateRoot, projectId: "fixture-other-project" }, async gate => {
    await denied(readGmailMailboxPolicy(scope, { root, gateRoot, env, capability: capability(gate, "policy_read") }), "GMAIL_POLICY_GATE");
  });
  await access("policy_read", async options => { await denied(readGmailMailboxPolicy(scope, { ...options, capability: structuredClone(options.capability) }), "GMAIL_POLICY_GATE");
    await denied(readGmailMailboxPolicy(scope, { ...options, gateRoot: join(temporary, "wrong-gate-root") }), "GMAIL_POLICY_GATE");
    await denied(writeGmailMailboxPolicy(scope, { expectedRevision: 3, expectedBinding: binding, expectedEpoch: scope.epoch, policy: { ...third, revision: 4 } }, options), "GMAIL_POLICY_GATE");
  });
  await access("policy_write", options => denied(purgeGmailMailboxPolicy(scope, { expectedRevision: 3 }, options), "GMAIL_POLICY_GATE"));

  const revokedScope = { ...scope, groupEpoch: 2 };
  const purged = await access("purge", options => purgeGmailMailboxPolicy(revokedScope, { expectedRevision: 3 }, options), revokedScope);
  check(purged.state === "revoked" && purged.revision === 4 && purged.policyRevision === null, "Revocation overwrites the ACL with an encrypted tombstone under the current group epoch.");
  const tombstoneRead = await access("policy_read", options => readGmailMailboxPolicy(revokedScope, options), revokedScope);
  check(tombstoneRead.policy === null && tombstoneRead.state === "revoked", "No old policy or delegates are returned after revocation.");
  for (const expectedRevision of [3, 4]) {
    await writeFile(documentPath + ".pending", firstBytes);
    check((await access("purge", options => purgeGmailMailboxPolicy(revokedScope, { expectedRevision }, options), revokedScope)).revision === 4, "Lost-response purge retries are idempotent at current or immediately preceding revision.");
    check(!(await readdir(root)).some(name => name.endsWith(".pending")), "Idempotent tombstone retries also remove a crashed pending copy of the private ACL.");
  }
  await denied(access("purge", options => purgeGmailMailboxPolicy(revokedScope, { expectedRevision: 2 }, options), revokedScope), "GMAIL_POLICY_CONFLICT");
  const wrongEpoch = { ...revokedScope, epoch: "fixture-wrong-cache-epoch-1234567890" };
  await denied(access("purge", options => purgeGmailMailboxPolicy(wrongEpoch, { expectedRevision: 4 }, options), wrongEpoch), "GMAIL_POLICY_STALE_BINDING");
  await denied(access("policy_write", options => writeGmailMailboxPolicy(revokedScope, { expectedRevision: 4, expectedBinding: binding, expectedEpoch: scope.epoch, policy: initial }, options), revokedScope), "GMAIL_POLICY_NEW_BINDING_REQUIRED");
  const newScope = { ...revokedScope, binding: { ...binding, revision: "fixture-binding-revision-2" }, epoch: "fixture-cache-epoch-two-1234567890" };
  const freshPolicy = createGmailMailboxAccessPolicy(owner, newScope.binding, { epoch: newScope.epoch });
  check(gmailMailboxPolicyDocumentPath(newScope, { root }) === documentPath, "Binding revisions share one canonical family file.");
  const reactivated = await access("policy_write", options => writeGmailMailboxPolicy(newScope, { expectedRevision: 4, expectedBinding: binding, expectedEpoch: scope.epoch, policy: freshPolicy }, options), newScope);
  check(reactivated.revision === 5 && reactivated.policyRevision === 1, "Fresh verified binding/epoch reset policy version while document CAS remains monotonic.");
  await denied(access("policy_read", options => readGmailMailboxPolicy(revokedScope, options), revokedScope), "GMAIL_POLICY_STALE_BINDING");
  await denied(access("purge", options => purgeGmailMailboxPolicy(revokedScope, { expectedRevision: 5 }, options), revokedScope), "GMAIL_POLICY_STALE_BINDING");
  const noPolicyScope = { ...newScope, binding: { ...newScope.binding, connectionId: "fixture-absent-family" } };
  check((await access("purge", options => purgeGmailMailboxPolicy(noPolicyScope, { expectedRevision: 0 }, options), noPolicyScope)).revision === 1, "Purging an absent family installs a tombstone against same-binding resurrection.");

  const canonical = await readFile(documentPath, "utf8"), envelope = JSON.parse(canonical);
  const second = replaceGmailMailboxDelegates(owner, freshPolicy, { expectedRevision: 1, delegates: [] }, { currentMemberUserIds: [owner.userId!] });
  const corrupted: Array<string | Buffer> = ["not-json fixture-raw-error-secret", Buffer.from([255]), canonical.slice(0, -10), JSON.stringify({ ...envelope, unexpected: "fixture-raw-error-secret" }),
    JSON.stringify({ ...envelope, tag: Buffer.alloc(16, 7).toString("base64") }), JSON.stringify({ ...envelope, bindingDigest: "a".repeat(64) }),
    JSON.stringify({ ...envelope, documentRevision: 6 }), JSON.stringify({ ...envelope, ciphertext: envelope.ciphertext.slice(0, -4) }), Buffer.alloc(192 * 1024 + 1, 65)];
  for (const damaged of corrupted) {
    await writeFile(documentPath, damaged);
    await denied(access("policy_read", options => readGmailMailboxPolicy(newScope, options), newScope), "GMAIL_POLICY_STORAGE");
    await denied(access("policy_write", options => writeGmailMailboxPolicy(newScope, { expectedRevision: 5, expectedBinding: newScope.binding, expectedEpoch: newScope.epoch, policy: second }, options), newScope), "GMAIL_POLICY_STORAGE");
    check((await readFile(documentPath)).equals(Buffer.from(damaged)), "Corrupt canonical state is preserved instead of reset or overwritten.");
  }
  await writeFile(documentPath, canonical);
  for (const changedEnv of [{ ...env, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-other-key" }, { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master + "changed" }])
    await denied(access("policy_read", options => readGmailMailboxPolicy(newScope, { ...options, env: changedEnv }), newScope), "GMAIL_POLICY_STORAGE");
  await denied(access("policy_read", options => readGmailMailboxPolicy(newScope, { ...options, env: {} }), newScope), "GMAIL_POLICY_ENCRYPTION");
  const foreign = { ...newScope, binding: { ...newScope.binding, connectionId: "fixture-foreign-family" } };
  await writeFile(gmailMailboxPolicyDocumentPath(foreign, { root }), canonical);
  await denied(access("policy_read", options => readGmailMailboxPolicy(foreign, options), foreign), "GMAIL_POLICY_STORAGE");

  const linkedCopy = join(temporary, "hardlink-fixture"); await link(documentPath, linkedCopy);
  await denied(access("policy_read", options => readGmailMailboxPolicy(newScope, options), newScope), "GMAIL_POLICY_STORAGE"); await unlink(linkedCopy);
  const linkedRoot = join(temporary, "linked-acl"), outside = join(temporary, "unrelated-fixture-folder"); await mkdir(outside);
  await symlink(outside, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  await withGoogleProjectGate({ root: gateRoot, projectId: newScope.projectId }, async gate => {
    await denied(readGmailMailboxPolicy(newScope, { root: linkedRoot, gateRoot, env, capability: capability(gate, "policy_read", newScope, { storageRoot: linkedRoot }) }), "GMAIL_POLICY_STORAGE");
  });
  check((await readdir(outside)).length === 0, "A linked registry root is rejected without touching its target."); await unlink(linkedRoot);
  await unlink(documentPath); await mkdir(documentPath);
  await denied(access("policy_read", options => readGmailMailboxPolicy(newScope, options), newScope), "GMAIL_POLICY_STORAGE"); await rmdir(documentPath); await writeFile(documentPath, canonical);

  const mutationScope = structuredClone(newScope), mutablePolicy = structuredClone(second), mutableBinding = structuredClone(newScope.binding), mutableEnv = { ...env };
  await withGoogleProjectGate({ root: gateRoot, projectId: newScope.projectId }, async gate => {
    const options = { root, gateRoot, env: mutableEnv, now: () => now, capability: capability(gate, "policy_write", newScope) };
    const fields = { expectedRevision: 5, expectedBinding: mutableBinding, expectedEpoch: newScope.epoch, policy: mutablePolicy };
    const operation = writeGmailMailboxPolicy(mutationScope, fields, options);
    mutationScope.binding.mailboxEmail = "mutated@example.test"; mutationScope.binding.revision = "mutated-revision"; mutationScope.epoch = "mutated-epoch-1234567890";
    mutableBinding.revision = "mutated-old-binding"; mutablePolicy.delegates.push({ userId: "mutated-private-delegate", permissions: ["read"] }); mutablePolicy.revision = 999;
    mutableEnv.PHANTOMFORCE_OAUTH_VAULT_SECRET = "mutated-key"; options.root = outside; options.now = () => NaN; fields.expectedRevision = 0;
    check((await operation).revision === 6, "Identity, expected CAS fields, nested policy, key/root and runtime callback are captured before filesystem awaits.");
  });
  const immutable = await access("policy_read", options => readGmailMailboxPolicy(newScope, options), newScope);
  check(immutable.policy?.revision === 2 && immutable.policy.delegates.length === 0, "Caller mutation cannot add an unauthorized delegate or replace the captured encryption key.");
  const beforeInterruptedWrite = await readFile(documentPath, "utf8");
  let reachedClock!: () => void, interruptedWrite!: Promise<unknown>;
  const clockReached = new Promise<void>(resolve => { reachedClock = resolve; });
  await withGoogleProjectGate({ root: gateRoot, projectId: newScope.projectId }, async gate => {
    interruptedWrite = writeGmailMailboxPolicy(newScope, { expectedRevision: 6, expectedBinding: newScope.binding, expectedEpoch: newScope.epoch, policy: { ...second, revision: 3 } },
      { root, gateRoot, env, capability: capability(gate, "policy_write", newScope), now: () => { reachedClock(); return now; } });
    void interruptedWrite.catch(() => undefined);
    await clockReached; // The leaf lock is held; deliberately return its parent.
  });
  await denied(interruptedWrite, "GMAIL_POLICY_GATE");
  check((await readFile(documentPath, "utf8")) === beforeInterruptedWrite, "Losing the parent capability while holding the leaf lock cannot commit an ACL replacement.");
  let expiredRead: Promise<unknown> | undefined;
  await withGoogleProjectGate({ root: gateRoot, projectId: newScope.projectId }, async gate => {
    expiredRead = readGmailMailboxPolicy(newScope, { root, gateRoot, env, capability: capability(gate, "policy_read", newScope) });
    void expiredRead.catch(() => undefined);
  });
  await denied(expiredRead!, "GMAIL_POLICY_GATE");
  check(!(await readdir(root)).some(name => name.endsWith(".lock") || name.endsWith(".pending")), "Expired operations leave no lock or encrypted staging copy behind.");
  const alternateGateRoot = join(temporary, "alternate-lifecycle-namespace");
  await withGoogleProjectGate({ root: alternateGateRoot, projectId: newScope.projectId }, async gate => {
    await denied(readGmailMailboxPolicy(newScope, { root, gateRoot: alternateGateRoot, env, capability: capability(gate, "policy_read", newScope) }), "GMAIL_POLICY_STORAGE");
  });
  await denied(readGmailMailboxPolicy(newScope, undefined as unknown as GmailMailboxPolicyStoreOptions), "GMAIL_POLICY_INPUT");

  await writeFile(documentPath + ".pending", canonical);
  const finalPurge = await access("purge", options => purgeGmailMailboxPolicy(newScope, { expectedRevision: 6 }, options), newScope);
  check(finalPurge.revision === 7 && !(await readdir(root)).some(name => name.endsWith(".pending")), "Successful purge removes stale encrypted pending copies as well as replacing the canonical ACL.");
  const finalEnvelope = JSON.parse(await readFile(documentPath, "utf8"));
  const key = createHash("sha256").update("phantomforce:gmail-mailbox-policy:v1\0").update(master).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(finalEnvelope.iv, "base64"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.gmail-mailbox-policy.v1", finalEnvelope.documentId, finalEnvelope.familyId, finalEnvelope.bindingDigest, finalEnvelope.documentRevision, finalEnvelope.keyId])));
  decipher.setAuthTag(Buffer.from(finalEnvelope.tag, "base64"));
  const tombstone = JSON.parse(Buffer.concat([decipher.update(Buffer.from(finalEnvelope.ciphertext, "base64")), decipher.final()]).toString("utf8"));
  check(tombstone.policy === null && tombstone.binding === null && !JSON.stringify(tombstone).includes(binding.mailboxEmail), "The authenticated tombstone contains no retired resource, mailbox address or delegate policy.");
  check(familyId === family(newScope.binding), "Registry capability family exactly matches the cache's exported family derivation.");
  const composedScope = { ...newScope, binding: { ...newScope.binding, connectionId: "fixture-composed-policy-cache" }, epoch: "fixture-composed-epoch-1234567890" };
  const composedPolicy = createGmailMailboxAccessPolicy(owner, composedScope.binding, { epoch: composedScope.epoch });
  const cacheRoot = join(temporary, "mailbox-cache");
  await withGoogleProjectGate({ root: gateRoot, projectId: composedScope.projectId }, async gate => {
    await writeGmailMailboxPolicy(composedScope, { expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy: composedPolicy },
      { root, gateRoot, env, capability: capability(gate, "policy_write", composedScope) });
    const policyReadCapability = capability(gate, "policy_read", composedScope);
    const cacheCapability = capability(gate, "cache", composedScope, { storageRoot: cacheRoot });
    let liveSession = structuredClone(owner);
    const authorize = createGmailMailboxAuthorizer(owner, {
      loadCurrentSession: async () => liveSession,
      loadPolicy: async (resource, bindingRevision, epoch) => (await readGmailMailboxPolicy({ ...composedScope, binding: { ...resource, revision: bindingRevision }, epoch },
        { root, gateRoot, env, capability: policyReadCapability })).policy,
      assertLifecycle: request => {
        assertGoogleGrantCapability(cacheCapability, { projectId: composedScope.projectId, gateRoot, groupId: composedScope.groupId, epoch: composedScope.groupEpoch,
          operation: "cache", resourceId: family(composedScope.binding), storageRoot: cacheRoot });
        assert.equal(request.epoch, composedScope.epoch); assert.equal(request.bindingRevision, composedScope.binding.revision);
      },
    });
    const options = { root: cacheRoot, gateRoot, env, actorId: owner.userId!, projectId: composedScope.projectId, groupId: composedScope.groupId,
      groupEpoch: composedScope.groupEpoch, capability: cacheCapability, authorize };
    await activateGmailMailboxEpoch(composedScope.binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: composedScope.epoch }, options);
    const cached = await readGmailMailboxCache(composedScope.binding, { epoch: composedScope.epoch }, options);
    check(cached.state === "active" && cached.committed.items.length === 0, "Fresh-session authorizer loads the canonical encrypted registry inside the cache leaf gate, and decimal policy revision1 is accepted.");
    liveSession = { ...liveSession, memberships: [] };
    await assert.rejects(readGmailMailboxCache(composedScope.binding, { epoch: composedScope.epoch }, options), error => (error as { code?: string }).code === "GMAIL_CACHE_ACCESS_DENIED"); checks++;
  });
  console.log(`Gmail mailbox policy registry: ${checks} assertions passed; isolated encrypted files and synthetic gate/session fixtures, no provider calls.`);
} finally {
  globalThis.fetch = originalFetch;
  const checkedRoot = resolve(temporary), expectedParent = resolve(tmpdir());
  if (!checkedRoot.startsWith(expectedParent + sep) || !basename(checkedRoot).startsWith("pf-gmail-policy-fixture-")) throw new Error("Unexpected fixture cleanup path.");
  await rm(checkedRoot, { recursive: true, force: true });
}
