import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle, type GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";
import { createNativeGmailSlotStore, nativeGmailSlotRegistryWriteReceipts, type NativeGmailActive } from "../src/connectors/native-gmail-store.js";
import { nativeGmailRegistryActiveFields, nativeGoogleSlotDigest, consumeNativeGoogleRegistryForwardPermit, closeNativeGoogleRegistryPublication } from "../src/connectors/native-google-registry.js";
import { inspectNativeGoogleRegistryCoverage, observeLegacyNativeGoogleRegistry } from "../src/connectors/native-google-registry-inventory.js";

const root = await mkdtemp(join(tmpdir(), "pf-native-registry-lifecycle-")), projectId = "fixture-registry-lifecycle", clientId = "fixture.apps.googleusercontent.com", gateRoot = join(root, "lifecycle"), slotsRoot = join(root, "slots");
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-native-registry-lifecycle-key-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
let clock = Date.now(), checks = 0, allowed = true;
const actor: GoogleLifecycleHumanActor = { kind: "human", actorId: "fixture-owner", sessionId: "fixture-session-1234567890" };
const config = { root: gateRoot, vault: { root: join(root, "vault"), env, now: () => clock }, env, now: () => clock,
  registry: { projectId, clientIds: [clientId], revision: 1, legacyCoverage: "complete-managed" as const }, nativeRegistry: { gmailRoot: slotsRoot },
  authorize: () => allowed, mailbox: { root: join(root, "cache"), policyRoot: join(root, "policies"), authorize: async (_actor: unknown, request: any, context: any) => {
    context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
  } } };
const coordinator = createGoogleGrantLifecycle(config), store = createNativeGmailSlotStore({ root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] });
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejected(work: Promise<unknown>, code?: string) { await assert.rejects(work, (error: any) => typeof error.code === "string" && (!code || error.code === code)); checks++; }
function grant(tenantId: string, subject: string): GoogleGrantBinding {
  return { tenantId, resourceType: "gmail_mailbox", resourceId: subject, identity: { projectId, clientId, principal: { issuer: "https://accounts.google.com", subject }, authorizationContext: { kind: "gmail_mailbox", authorizationId: randomBytes(32).toString("base64url") } } };
}
async function install(binding: GoogleGrantBinding) {
  const authorizationFence = await coordinator.captureAuthorizationFence(actor, { tenantId: binding.tenantId, clientId }), before = await coordinator.inspectBinding(actor, binding);
  const authorization = await nativeGoogleAuthorizationFixture({ binding, actor, authorizationFence, now: clock, root: join(root, "oauth"), feature: "gmail-inbox",
    tokens: { accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: new Date(clock + 3600000).toISOString(), scopes: ["openid", "https://www.googleapis.com/auth/gmail.readonly"] } });
  const connected = await coordinator.connect(actor, { ...binding, capabilities: ["gmail.readonly"] }, authorization.tokens, { credentialRevision: before.credentialRevision, bindingRevision: before.bindingRevision, authorizationFence,
    authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  const mailbox = { tenantId: binding.tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.resourceId, mailboxEmail: binding.resourceId + "@example.test", revision: String(connected.bindingRevision) }, epoch = randomBytes(24).toString("base64url"), { revision: _revision, ...resource } = mailbox;
  const installed = await coordinator.completeNativeInstall(actor, binding, mailbox, { epoch, expectedCredentialRevision: before.credentialRevision, expectedBindingRevision: before.bindingRevision,
    policy: { version: 1, resource, bindingRevision: mailbox.revision, epoch, revision: 1, state: "active", delegates: [] } });
  check(installed.installed, "Actual encrypted vault/cache/ACL installation succeeds");
  const active: NativeGmailActive = { id: googleGrantBindingId(binding), clientKey: "fixture-client", projectId, binding, mailbox, groupEpoch: connected.groupEpoch, epoch, status: "connected",
    committedRevision: 1, committedAt: null, lastSyncedAt: null, lastErrorCode: null, autoSync: { enabled: false, approval: null } };
  return active;
}
async function publish(active: NativeGmailActive) {
  const slot = await store.read(active.binding.tenantId), authorizationFence = await coordinator.captureAuthorizationFence(actor, { tenantId: active.binding.tenantId, clientId });
  const prepared = await coordinator.prepareNativeGmailRegistryWrite(actor, active.binding, { providerFields: nativeGmailRegistryActiveFields(active), expectedSlotRevision: slot.revision,
    instanceId: randomBytes(32).toString("base64url"), authorizationFence });
  const changed = await store.update(active.binding.tenantId, { expectedRevision: slot.revision, registryWrites: [{ permit: prepared.permit, instance: prepared.instance }] }, draft => { draft.version++; draft.active = { ...active, registryInstance: prepared.instance }; });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(changed)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
  return changed;
}
async function coverage() {
  const offered = await coordinator.claimNativeRegistryCoverage(); check(Boolean(offered.claim), "Coverage claim is available after forward leases");
  return coordinator.attestNativeRegistryCoverage(await inspectNativeGoogleRegistryCoverage(offered.claim!, { root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] }));
}
async function cleanupOne() {
  const offered = await coordinator.claimNativeRegistryCleanup(); check(Boolean(offered.claim), "Exact-instance cleanup claim is available");
  const receipt = await store.cleanupRegistry(offered.claim!); const ack = await coordinator.acknowledgeNativeRegistryCleanup(receipt);
  check((await coordinator.acknowledgeNativeRegistryCleanup(receipt)).acknowledged, "Lost cleanup acknowledgment is idempotent"); return ack;
}
try {
  await coordinator.initialize(); check((await coverage()).coverage === "managed", "Actual empty typed store attests coverage without a boolean bypass");
  const staleCoverage = (await coordinator.claimNativeRegistryCoverage()).claim!;
  await coverage();
  check(!(await coordinator.recordNativeRegistryCoverageFailure(staleCoverage, "scan_failed")).recorded && (await coordinator.nativeRegistryCleanupStatus()).coverage === "managed", "An old failed scan cannot downgrade newer successful coverage");
  const expiredCoverage = (await coordinator.claimNativeRegistryCoverage()).claim!; clock += 5001;
  await rejected(inspectNativeGoogleRegistryCoverage(expiredCoverage, { root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] }), "GOOGLE_NATIVE_REGISTRY_PERMIT");
  check((await coordinator.recordNativeRegistryCoverageFailure(expiredCoverage, "scan_expired")).recorded && (await coordinator.nativeRegistryCleanupStatus()).coverage === "unverified", "Expired issued scan evidence can invalidate its matching old coverage only");
  await coverage();
  const first = grant("hot-flash-docs", "principal-a"), peer = grant("gridiron-queens", "principal-b"), activeA = await install(first), activeB = await install(peer);
  await publish(activeA); await publish(activeB); const peerPath = join(slotsRoot, "gslot_" + nativeGoogleSlotDigest(peer.tenantId) + ".json"), peerBytes = await readFile(peerPath);
  await coordinator.disconnectMailbox(actor, first, 1);
  const beforeExpiry = await coordinator.claimNativeRegistryCleanup(); check(beforeExpiry.claim === null && beforeExpiry.waiting > 0, "Absent/present cleanup waits the durable forward lease");
  clock += 5001; allowed = false; await cleanupOne(); allowed = true;
  check((await store.read(first.tenantId)).active === null, "Accepted deletion clears the exact active instance with no borrowed human session");
  check((await readFile(peerPath)).equals(peerBytes), "Other workspace/principal slot remains byte-identical");
  for (let index = 0; index < 8; index++) await coordinator.runGoogleRetirementBatch({ limit: 20 });
  check(!(await coordinator.nativeRegistryCleanupStatus()).runtimeRegistryCleanupRequired, "Registry cleanup requirement closes after indexed and registry acknowledgments");
  const lateOld = grant("chicagoshots", "principal-late-old"); await publish(await install(lateOld)); await coordinator.disconnectMailbox(actor, lateOld, 1); clock += 5001;
  const lateClaim = (await coordinator.claimNativeRegistryCleanup()).claim; check(Boolean(lateClaim), "Old incarnation cleanup is claimed before replacement publishes");
  const lateNew = grant(lateOld.tenantId, "principal-late-new"); await publish(await install(lateNew));
  const latePath = join(slotsRoot, "gslot_" + nativeGoogleSlotDigest(lateNew.tenantId) + ".json"), lateBytes = await readFile(latePath);
  await coordinator.acknowledgeNativeRegistryCleanup(await store.cleanupRegistry(lateClaim!));
  check((await readFile(latePath)).equals(lateBytes) && (await store.read(lateNew.tenantId)).active?.id === googleGrantBindingId(lateNew), "Late old cleanup cannot remove or rewrite a new account in the same workspace");
  for (let index = 0; index < 8; index++) await coordinator.runGoogleRetirementBatch({ limit: 20 });
  const replacement = grant(first.tenantId, "principal-a"), replacementActive = await install(replacement); await publish(replacementActive);
  const slot = await store.read(first.tenantId), staleFence = await coordinator.captureAuthorizationFence(actor, { tenantId: first.tenantId, clientId });
  const delayed = await coordinator.prepareNativeGmailRegistryWrite(actor, replacement, { providerFields: nativeGmailRegistryActiveFields(replacementActive), expectedSlotRevision: slot.revision,
    instanceId: randomBytes(32).toString("base64url"), authorizationFence: staleFence });
  const abandoned = await coordinator.prepareNativeGmailRegistryWrite(actor, replacement, { providerFields: nativeGmailRegistryActiveFields(replacementActive), expectedSlotRevision: slot.revision,
    instanceId: randomBytes(32).toString("base64url"), authorizationFence: staleFence });
  const expected = { projectId, gateRoot, storageRoot: slotsRoot, expectedSlotRevision: slot.revision, instance: abandoned.instance, purpose: "write" as const }, publication = consumeNativeGoogleRegistryForwardPermit(abandoned.permit, expected);
  closeNativeGoogleRegistryPublication(publication); // Simulated aborted writer cannot publish again.
  await coordinator.disconnectMailbox(actor, replacement, 1);
  check((await coordinator.claimNativeRegistryCleanup()).claim === null, "Revocation captures scheduled instances before a late writer publishes");
  const latePublished = await store.update(first.tenantId, { expectedRevision: slot.revision, registryWrites: [{ instance: delayed.instance, permit: delayed.permit }] }, draft => {
    draft.active!.registryInstance = delayed.instance;
  });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(latePublished)) await rejected(coordinator.acknowledgeNativeGmailRegistryWrite(receipt), "GOOGLE_LIFECYCLE_BLOCKED");
  clock += 5001;
  await cleanupOne(); await cleanupOne(); await cleanupOne();
  check((await store.read(first.tenantId)).active === null, "An indexed-but-unpublished instance is safely acknowledged absent after lease expiry");
  const again = grant(first.tenantId, "principal-c"), activeC = await install(again); await publish(activeC);
  await coordinator.disconnectMailbox(actor, again, 1); clock += 86400001;
  const expired = await coordinator.nativeRegistryCleanupStatus();
  check(expired.repairRequired && expired.runtimeRegistryCleanupRequired && !expired.privacyComplete, "Expired unfinished job becomes nonprincipal repair coverage, never false privacy completion");
  await rejected(coordinator.captureAuthorizationFence(actor, { tenantId: peer.tenantId, clientId }), "GOOGLE_LIFECYCLE_REPAIR_REQUIRED");
  check((await coordinator.load(actor, peer, "gmail.readonly")).bindingRevision === 1, "Independent active peer remains available behind registry repair barrier");
  check((await createGoogleGrantLifecycle(config).nativeRegistryCleanupStatus()).repairRequired, "Registry repair barrier survives process recreation");
  // Actual pre-M8 committed-main candidate: grant B exists, but its predicted
  // next mailbox revision was never installed. Metadata cleanup must not claim
  // that this ambiguous accepted grant was compensated or revoke it broadly.
  const legacy = await store.read(peer.tenantId), beforeAmbiguous = await coordinator.load(actor, peer, "gmail.readonly"), at = new Date(clock).toISOString();
  legacy.pendingVersion++;
  legacy.attempt = { id: randomBytes(32).toString("base64url"), version: legacy.pendingVersion, phase: "failed", intent: "reconnect", actorId: actor.actorId, sessionHash: "a".repeat(64),
    clientKey: "fixture-client", projectId, clientConfigDigest: "b".repeat(64), createdAt: at, expiresAt: new Date(clock + 600000).toISOString(), expectedConnectionVersion: legacy.version,
    expectedCredentialRevision: beforeAmbiguous.credentialRevision, expectedBindingRevision: beforeAmbiguous.bindingRevision, expectedPrincipal: peer.identity.principal,
    authorizationId: peer.identity.authorizationContext!.authorizationId, authorizationFence: beforeAmbiguous.authorizationFence, stateDigest: null, authorizationUrl: null, autoSync: false, errorCode: "FRESH_AUTHORIZATION_REQUIRED",
    candidate: { binding: peer, mailbox: { ...activeB.mailbox, revision: String(beforeAmbiguous.bindingRevision + 1) }, expectedCredentialRevision: beforeAmbiguous.credentialRevision,
      expectedBindingRevision: beforeAmbiguous.bindingRevision, groupEpoch: beforeAmbiguous.groupEpoch, epoch: randomBytes(24).toString("base64url"), phase: "vault", verifiedAt: at } };
  const envelope = JSON.parse((await readFile(peerPath)).toString()), iv = randomBytes(12), key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  const cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, legacy.revision, envelope.keyId])));
  const sealed = Buffer.concat([cipher.update(JSON.stringify(legacy)), cipher.final()]);
  await writeFile(peerPath, JSON.stringify({ ...envelope, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: sealed.toString("base64") }));
  const observationClaim = (await coordinator.claimNativeRegistryCoverage()).claim!, observed = await observeLegacyNativeGoogleRegistry(observationClaim, { root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] });
  check(observed.observations.length === 1 && observed.unavailable === 0, "Only authenticated legacy MAIN candidate supplies migration evidence");
  const adoption = await coordinator.prepareNativeGmailRegistryAdoption(observed.observations[0]);
  check(adoption.cleanupOnly && (await coordinator.nativeRegistryCleanupStatus()).coverage === "unverified", "Ambiguous candidate adoption is cleanup-only and atomically invalidates managed coverage");
  await coordinator.acknowledgeNativeGmailRegistryWrite(await store.adoptRegistry({ instance: adoption.instance, permit: adoption.permit, expectedRevision: adoption.expectedSlotRevision }));
  check((await coordinator.load(actor, peer, "gmail.readonly")).authorizationFence.projectAuthEpoch > beforeAmbiguous.authorizationFence.projectAuthEpoch, "Ambiguous stored grant creates a durable nonprincipal owner-recovery fence");
  clock += 5001; await cleanupOne();
  check((await store.read(peer.tenantId)).attempt === null && (await coordinator.load(actor, peer, "gmail.readonly")).accessToken === beforeAmbiguous.accessToken
    && !(await coordinator.nativeRegistryCleanupStatus()).privacyComplete, "Metadata cleanup preserves the active peer grant and keeps privacy completion false pending owner recovery");
  const unknown = join(slotsRoot, "unknown-private-copy.bin"), unknownBytes = Buffer.from("fixture unknown data preserved"); await writeFile(unknown, unknownBytes);
  const scan = (await coordinator.claimNativeRegistryCoverage()).claim!, bad = await inspectNativeGoogleRegistryCoverage(scan, { root: slotsRoot, env, now: () => clock, registryProjects: [{ projectId, gateRoot }] });
  await rejected(coordinator.attestNativeRegistryCoverage(bad), "GOOGLE_LIFECYCLE_COVERAGE");
  check((await coordinator.recordNativeRegistryCoverageFailure(bad, "unknown_entry")).recorded && !(await coordinator.nativeRegistryCleanupStatus()).privacyComplete,
    "Authenticated bad scan invalidates coverage instead of retaining earlier completion");
  check((await readFile(unknown)).equals(unknownBytes), "Coverage failure preserves unknown artifacts for controlled repair");
  console.log(`Native Google registry lifecycle: ${checks} actual-store checks passed.`);
} finally { await store.close(); assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); await rm(root, { recursive: true, force: true }); }
