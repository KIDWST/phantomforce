/** Actual encrypted Gmail journals, grants, caches and one-use registry permits.
 * Every identity/token/file is synthetic; no production path or provider is used. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle, type GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantDocumentPath, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { gmailMailboxFamilyId } from "../src/connectors/gmail-mailbox-cache.js";
import { gmailMailboxPolicyDocumentPath } from "../src/connectors/gmail-mailbox-policy-store.js";
import { createNativeGmailSlotStore, nativeGmailLegacyRecordId, nativeGmailSlotRegistryWriteReceipts, type NativeGmailActive, type NativeGmailDocument } from "../src/connectors/native-gmail-store.js";
import { NativeGoogleRegistryInstanceSchema, nativeGoogleRegistryComponentKey, nativeGoogleSlotDigest, nativeYouTubeSlotDigest, nativeGmailRegistryActiveFields,
  consumeNativeGoogleRegistryForwardPermit, inspectNativeGoogleRegistryLegacyObservation, inspectNativeGoogleRegistryCleanupReceipt } from "../src/connectors/native-google-registry.js";
import { inspectNativeGoogleRegistryCoverage, observeLegacyNativeGoogleRegistry } from "../src/connectors/native-google-registry-inventory.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";

const root = await mkdtemp(join(tmpdir(), "pf-gmail-record-registry-")), projectId = "fixture-gmail-record-registry", tenantId = "hot-flash-docs",
  clientId = "fixture-records.apps.googleusercontent.com", gateRoot = join(root, "lifecycle"), slotsRoot = join(root, "slots"), cacheRoot = join(root, "cache"), policiesRoot = join(root, "policies"), vaultRoot = join(root, "vault");
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-record-registry-master-never-production-at-least32", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
let clock = Date.parse("2026-12-02T18:00:00Z"), checks = 0;
const random = () => randomBytes(32).toString("base64url"), actor: GoogleLifecycleHumanActor = { kind: "human", actorId: "fixture-owner", sessionId: "fixture-record-login-1234567890" };
const config = { root: gateRoot, env, now: () => clock, vault: { root: vaultRoot, env, now: () => clock },
  registry: { projectId, clientIds: [clientId], revision: 1, legacyCoverage: "complete-managed" as const }, nativeRegistry: { gmailRoot: slotsRoot }, authorize: () => true,
  mailbox: { root: cacheRoot, policyRoot: policiesRoot, authorize: async (_actor: unknown, request: any, context: any) => {
    context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
  } } };
let coordinator = createGoogleGrantLifecycle(config);
const options = { root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] }, store = createNativeGmailSlotStore(options);
const path = join(slotsRoot, "gslot_" + nativeGoogleSlotDigest(tenantId) + ".json");
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (actual: unknown, message: string) => { assert.ok(actual, message); checks++; };
async function rejected(work: Promise<unknown>, code?: string) {
  await assert.rejects(work, error => typeof (error as { code?: string }).code === "string" && (!code || (error as { code?: string }).code === code)); checks++;
}
function binding(subject: string): GoogleGrantBinding {
  return { tenantId, resourceType: "gmail_mailbox", resourceId: subject, identity: { projectId, clientId,
    principal: { issuer: "https://accounts.google.com", subject }, authorizationContext: { kind: "gmail_mailbox", authorizationId: random() } } };
}
async function install(value: GoogleGrantBinding): Promise<NativeGmailActive> {
  const authorizationFence = await coordinator.captureAuthorizationFence(actor, { tenantId, clientId }), before = await coordinator.inspectBinding(actor, value);
  const authorization = await nativeGoogleAuthorizationFixture({ binding: value, actor, authorizationFence, root: join(root, "oauth"), now: clock, feature: "gmail-inbox",
    tokens: { accessToken: "fixture-access-" + value.resourceId, refreshToken: "fixture-refresh-" + value.resourceId,
      expiresAt: new Date(clock + 3600000).toISOString(), scopes: ["openid", "https://www.googleapis.com/auth/gmail.readonly"] } });
  const connected = await coordinator.connect(actor, { ...value, capabilities: ["gmail.readonly"] }, authorization.tokens, { credentialRevision: before.credentialRevision,
    bindingRevision: before.bindingRevision, authorizationFence, authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  const mailbox = { tenantId, connectionId: googleGrantBindingId(value), principalId: value.resourceId, mailboxEmail: value.resourceId + "@example.test", revision: String(connected.bindingRevision) },
    epoch = random(), { revision: _revision, ...resource } = mailbox;
  const installed = await coordinator.completeNativeInstall(actor, value, mailbox, { epoch, expectedCredentialRevision: before.credentialRevision, expectedBindingRevision: before.bindingRevision,
    policy: { version: 1, resource, bindingRevision: mailbox.revision, epoch, revision: 1, state: "active", delegates: [] } });
  ok(installed.installed, "Actual synthetic grant, cache and policy install completes");
  return { id: googleGrantBindingId(value), clientKey: "fixture-client", projectId, binding: value, mailbox, groupEpoch: connected.groupEpoch, epoch,
    status: "connected", committedRevision: 1, committedAt: null, lastSyncedAt: null, lastErrorCode: null, autoSync: { enabled: false, approval: null } };
}
async function publish(active: NativeGmailActive, recordId: string, legacy = false) {
  const document = await store.readDocument(tenantId), authorizationFence = await coordinator.captureAuthorizationFence(actor, { tenantId, clientId });
  const prepared = await coordinator.prepareNativeGmailRegistryWrite(actor, active.binding, { ...(legacy ? {} : { recordId }), providerFields: nativeGmailRegistryActiveFields(active),
    instanceId: random(), expectedSlotRevision: document.revision, authorizationFence });
  const changed = await store.updateDocument(tenantId, { expectedRevision: document.revision, registryWrites: [{ instance: prepared.instance, permit: prepared.permit }] }, draft => {
    const record = draft.records.find(row => row.recordId === recordId);
    if (record) { record.version++; record.active = { ...active, registryInstance: prepared.instance }; }
    else draft.records.push({ recordId, registryLocator: legacy ? "legacy" : "record", version: 1, pendingVersion: 0, active: { ...active, registryInstance: prepared.instance }, attempt: null, job: null });
  });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(changed)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
  return prepared.instance;
}
async function coverage() {
  const offered = await coordinator.claimNativeRegistryCoverage(); ok(offered.claim, "Quiescent coverage claim is available");
  return coordinator.attestNativeRegistryCoverage(await inspectNativeGoogleRegistryCoverage(offered.claim!, options));
}
async function custody(active: NativeGmailActive) {
  const { revision: _revision, ...resource } = active.mailbox;
  const policyPath = gmailMailboxPolicyDocumentPath({ projectId, groupId: googleGrantRevokeGroupId(active.binding.identity),
    groupEpoch: active.groupEpoch, binding: active.mailbox, epoch: active.epoch }, { root: policiesRoot });
  // Policy path only uses the resource family/project; use the actual helper's
  // exact binding scope and preserve its encrypted bytes along with cache/vault.
  return Promise.all([readFile(googleGrantDocumentPath(active.binding.identity, { root: vaultRoot, env })),
    readFile(join(cacheRoot, gmailMailboxFamilyId(resource) + ".json")), readFile(policyPath)]);
}
async function resealCommitted(document: NativeGmailDocument) {
  const envelope = JSON.parse((await readFile(path)).toString()), iv = randomBytes(12), key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  const cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, document.revision, envelope.keyId])));
  const sealed = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]);
  await writeFile(path, JSON.stringify({ ...envelope, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: sealed.toString("base64") }));
}
try {
  await coordinator.initialize(); equal((await coverage()).coverage, "managed", "Actual empty typed inventory establishes coverage");
  const legacy = await install(binding("legacy-principal")), legacyId = nativeGmailLegacyRecordId(tenantId);
  // Seed the genuine old single-mailbox journal through its existing API, then
  // migrate only that journal. Its old registry locator must remain absent.
  const old = await store.read(tenantId), fence = await coordinator.captureAuthorizationFence(actor, { tenantId, clientId });
  const oldPrepared = await coordinator.prepareNativeGmailRegistryWrite(actor, legacy.binding, { providerFields: nativeGmailRegistryActiveFields(legacy),
    instanceId: random(), expectedSlotRevision: old.revision, authorizationFence: fence });
  const oldInstalled = await store.update(tenantId, { expectedRevision: old.revision, registryWrites: [{ instance: oldPrepared.instance, permit: oldPrepared.permit }] }, draft => {
    draft.version++; draft.active = { ...legacy, registryInstance: oldPrepared.instance };
  });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(oldInstalled)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
  const migrated = await store.migrateLegacy(tenantId, { expectedRevision: oldInstalled.revision, quiescent: true });
  equal(migrated.records[0].active!.registryInstance, oldPrepared.instance, "Quiescent migration preserves the exact original registry identity");
  equal(nativeGoogleRegistryComponentKey(oldPrepared.instance), JSON.stringify(["gmail", tenantId, null, "active"]), "Legacy registry key remains byte-for-byte compatible");
  ok(!Object.hasOwn(migrated.records[0].active!.registryInstance!, "recordId"), "Legacy record ID is never inserted into its old registry locator");

  const activeA = await install(binding("principal-a")), activeB = await install(binding("principal-b")), recordA = random(), recordB = random();
  const instanceA = await publish(activeA, recordA), instanceB = await publish(activeB, recordB);
  equal(instanceA.recordId, recordA, "A publication carries its exact record ID");
  equal(instanceB.recordId, recordB, "B publication carries its exact record ID");
  ok(nativeGoogleRegistryComponentKey(instanceA) !== nativeGoogleRegistryComponentKey(instanceB), "Independent Gmail records never share a retirement key");
  equal(nativeGoogleRegistryComponentKey({ ...instanceA, kind: "youtube", recordId: recordA, slotDigest: nativeYouTubeSlotDigest(tenantId) }), JSON.stringify(["youtube", tenantId, recordA, "active"]), "Existing YouTube component key is unchanged");
  ok(!NativeGoogleRegistryInstanceSchema.safeParse({ ...instanceA, recordId: "invalid" }).success, "Malformed record locators are rejected");
  clock += 5001;
  equal((await coordinator.claimNativeRegistryCleanup()).claim, null, "Installing B does not retire A or the legacy mailbox");
  coordinator = createGoogleGrantLifecycle(config);
  equal((await coordinator.nativeRegistryCleanupStatus()).pending, 0, "Record-aware locator isolation survives journal reload");
  equal((await coverage()).coverage, "managed", "Actual v2 inventory includes all three installed mailbox locators");

  const before = await store.readDocument(tenantId), stableB = before.records.find(row => row.recordId === recordB), stableLegacy = before.records.find(row => row.recordId === legacyId), aBytes = await custody(activeA), legacyBytes = await custody(legacy);
  // A sealed write permit cannot be redirected to another record even when all
  // provider fields and the tenant/path/revision are otherwise identical.
  const offered = await coordinator.prepareNativeGmailRegistryWrite(actor, activeA.binding, { recordId: recordA, providerFields: nativeGmailRegistryActiveFields(activeA),
    instanceId: random(), expectedSlotRevision: before.revision, authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId, clientId }) });
  assert.throws(() => consumeNativeGoogleRegistryForwardPermit(offered.permit, { projectId, gateRoot, storageRoot: slotsRoot, expectedSlotRevision: before.revision,
    instance: { ...offered.instance, recordId: recordB }, purpose: "write" }), error => (error as { code?: string }).code === "GOOGLE_NATIVE_REGISTRY_PERMIT"); checks++;
  const rewritten = await store.updateDocument(tenantId, { expectedRevision: before.revision, registryWrites: [{ instance: offered.instance, permit: offered.permit }] }, draft => {
    draft.records.find(row => row.recordId === recordA)!.active!.registryInstance = offered.instance;
  });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(rewritten)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
  clock += 5001;
  const stale = (await coordinator.claimNativeRegistryCleanup()).claim!;
  equal(stale.scope.instance.instanceId, instanceA.instanceId, "Rewriting A retires exactly its old incarnation");
  const beforeAbsent = await readFile(path), absent = await store.cleanupRegistry(stale);
  equal(inspectNativeGoogleRegistryCleanupReceipt(absent).outcome, "absent", "Old A cleanup sees only its already-replaced incarnation");
  await coordinator.acknowledgeNativeRegistryCleanup(absent);
  equal(await readFile(path), beforeAbsent, "Absent old A cleanup does not rewrite any current mailbox");
  await rejected(store.cleanupRegistry(stale), "GOOGLE_NATIVE_REGISTRY_PERMIT");
  const after = await store.readDocument(tenantId);
  equal(after.records.find(row => row.recordId === recordB), stableB, "A rewrite and stale cleanup preserve B version, metadata and registry reference");
  equal(after.records.find(row => row.recordId === legacyId), stableLegacy, "Record-aware cleanup preserves the legacy record exactly");

  // Simulate authenticated committed MAIN predating a registry index. The test
  // alone reseals synthetic bytes; ordinary runtime writes cannot strip refs.
  const unindexed = await store.readDocument(tenantId); delete unindexed.records.find(row => row.recordId === recordB)!.active!.registryInstance; await resealCommitted(unindexed);
  const claim = (await coordinator.claimNativeRegistryCoverage()).claim!, observations = await observeLegacyNativeGoogleRegistry(claim, options);
  equal(observations.observations.length, 1, "Only the unindexed committed-main record supplies adoption evidence");
  equal(inspectNativeGoogleRegistryLegacyObservation(observations.observations[0]).value.recordId, recordB, "Authenticated observation retains B's record locator");
  const adoption = await coordinator.prepareNativeGmailRegistryAdoption(observations.observations[0]);
  equal(adoption.instance.recordId, recordB, "Adoption reuses B's locator instead of the legacy locator");
  ok(!adoption.cleanupOnly, "Installed cache, ACL and verified grant establish metadata-only adoption");
  const adopted = await store.adoptRegistry({ instance: adoption.instance, permit: adoption.permit, expectedRevision: adoption.expectedSlotRevision });
  coordinator = createGoogleGrantLifecycle(config); // Lost response: exact sealed receipt remains retryable after journal reload.
  ok((await coordinator.acknowledgeNativeGmailRegistryWrite(adopted)).acknowledged, "Reloaded coordinator accepts the exact adopted publication receipt");
  ok((await coordinator.acknowledgeNativeGmailRegistryWrite(adopted)).acknowledged, "Adoption acknowledgment is idempotent");
  clock += 5001;
  const oldB = (await coordinator.claimNativeRegistryCleanup()).claim!;
  equal(oldB.scope.instance.instanceId, instanceB.instanceId, "Adoption retires B's older locator incarnation only");
  await coordinator.acknowledgeNativeRegistryCleanup(await store.cleanupRegistry(oldB));
  equal((await store.readDocument(tenantId)).records.find(row => row.recordId === recordA)!.active!.registryInstance, offered.instance, "B adoption leaves current A indexed");

  await coordinator.disconnectMailbox(actor, activeB.binding, 1); clock += 5001;
  const disconnect = (await coordinator.claimNativeRegistryCleanup()).claim!;
  equal(disconnect.scope.instance.recordId, recordB, "Local B disconnect claims only the exact B record");
  await coordinator.acknowledgeNativeRegistryCleanup(await store.cleanupRegistry(disconnect));
  const final = await store.readDocument(tenantId);
  equal(final.records.find(row => row.recordId === recordB)!.active, null, "B metadata is cleared by exact accepted disconnect");
  equal(final.records.find(row => row.recordId === recordA)!.active!.id, activeA.id, "A remains installed after B disconnect");
  equal(final.records.find(row => row.recordId === legacyId), stableLegacy, "Legacy mailbox remains installed after B disconnect");
  equal(await custody(activeA), aBytes, "B adoption/disconnect preserve A's encrypted grant, cache and ACL bytes");
  equal(await custody(legacy), legacyBytes, "B adoption/disconnect preserve legacy encrypted custody bytes");
  equal((await coordinator.load(actor, activeA.binding, "gmail.readonly")).bindingRevision, 1, "A remains readable through actual lifecycle authority");
  equal((await coordinator.load(actor, legacy.binding, "gmail.readonly")).bindingRevision, 1, "Legacy connection remains readable through actual lifecycle authority");

  const legacyUnindexed = await store.readDocument(tenantId), currentA = structuredClone(legacyUnindexed.records.find(row => row.recordId === recordA));
  delete legacyUnindexed.records.find(row => row.recordId === legacyId)!.active!.registryInstance; await resealCommitted(legacyUnindexed);
  const legacyClaim = (await coordinator.claimNativeRegistryCoverage()).claim!, legacyObserved = await observeLegacyNativeGoogleRegistry(legacyClaim, options);
  equal(legacyObserved.observations.length, 1, "Only unindexed legacy MAIN metadata requires adoption");
  ok(!Object.hasOwn(inspectNativeGoogleRegistryLegacyObservation(legacyObserved.observations[0]).value, "recordId"), "Legacy observation preserves locator omission after v2 migration");
  const legacyAdoption = await coordinator.prepareNativeGmailRegistryAdoption(legacyObserved.observations[0]);
  ok(!Object.hasOwn(legacyAdoption.instance, "recordId"), "Legacy adoption does not invent a record-aware registry identity");
  equal(nativeGoogleRegistryComponentKey(legacyAdoption.instance), nativeGoogleRegistryComponentKey(oldPrepared.instance), "Legacy adoption retains its original retirement namespace");
  assert.throws(() => consumeNativeGoogleRegistryForwardPermit(legacyAdoption.permit, { projectId, gateRoot, storageRoot: slotsRoot, expectedSlotRevision: legacyAdoption.expectedSlotRevision,
    instance: { ...legacyAdoption.instance, recordId: legacyId }, purpose: "adopt" }), error => (error as { code?: string }).code === "GOOGLE_NATIVE_REGISTRY_PERMIT"); checks++;
  await coordinator.acknowledgeNativeGmailRegistryWrite(await store.adoptRegistry({ instance: legacyAdoption.instance, permit: legacyAdoption.permit, expectedRevision: legacyAdoption.expectedSlotRevision }));
  clock += 5001;
  const retiredLegacy = (await coordinator.claimNativeRegistryCleanup()).claim!;
  equal(retiredLegacy.scope.instance.instanceId, oldPrepared.instance.instanceId, "Legacy adoption retires only its former legacy incarnation");
  await coordinator.acknowledgeNativeRegistryCleanup(await store.cleanupRegistry(retiredLegacy));
  const adoptedLegacy = await store.readDocument(tenantId);
  equal(adoptedLegacy.records.find(row => row.recordId === recordA), currentA, "Legacy adoption and retirement leave the independent A record intact");
  equal(adoptedLegacy.records.find(row => row.recordId === legacyId)!.active!.binding.identity, legacy.binding.identity, "Legacy adoption preserves the original authorization identity");
  equal(await custody(legacy), legacyBytes, "Legacy adoption changes metadata only, preserving encrypted grant/cache/policy custody");
  console.log(`Native Gmail record-aware registry: ${checks} actual encrypted isolation/recovery checks passed.`);
} finally {
  await store.close(); const absolute = resolve(root); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("pf-gmail-record-registry-"));
  await rm(absolute, { recursive: true, force: true });
}
