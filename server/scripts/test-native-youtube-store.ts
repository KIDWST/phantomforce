import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { access, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createNativeYouTubeSlotStore, nativeYouTubeSlotRegistryWriteReceipts, NativeYouTubeSlotSchema,
  inspectNativeYouTubeSlotCurrent, inspectNativeYouTubeSlotPending, type NativeYouTubeActive, type NativeYouTubeAttempt,
  type NativeYouTubeConnectionRecord, type NativeYouTubeRecordCommand, type NativeYouTubeSlot, type NativeYouTubeSlotRegistryWrite } from "../src/connectors/native-youtube-store.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { withGoogleProjectGate } from "../src/connectors/google-grant-lifecycle-gate.js";
import { issueNativeGoogleRegistryForwardPermit, consumeNativeGoogleRegistryForwardPermit, closeNativeGoogleRegistryPublication,
  issueNativeGoogleRegistryCleanupClaim, inspectNativeGoogleRegistryCleanupReceipt, nativeYouTubeRegistryActiveFields, nativeYouTubeRegistryAttemptFields,
  nativeGoogleRegistryPayloadDigest, nativeGoogleBindingFingerprint, nativeYouTubeSlotDigest, nativeGoogleSlotDigest,
  type NativeGoogleRegistryInstance, type NativeGoogleRegistryStoreExpected } from "../src/connectors/native-google-registry.js";

// Real encrypted temp stores and live process-local permits only. No account,
// provider, session database, production root, real token or environment read.
const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-store-")), root = join(temporary, "attempts"), gateRoot = join(temporary, "gate"), tenantId = "chicagoshots";
const projectId = "fixture-youtube-project", clientId = "fixture-youtube.apps.googleusercontent.com", CHANNEL_A = "UC" + "a".repeat(22), CHANNEL_B = "UC" + "b".repeat(22);
const master = "fixture-youtube-store-master-never-production-longer-than32", env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
let clock = Date.parse("2026-11-29T20:00:00Z"), checks = 0;
const now = () => clock, stamp = () => new Date(clock).toISOString(), opaque = () => randomBytes(32).toString("base64url");
const options = { root, env, now, registryProjects: [{ projectId, gateRoot }] }, store = createNativeYouTubeSlotStore(options), hash = nativeYouTubeSlotDigest(tenantId), path = join(root, "yslot_" + hash + ".json");
function ok(value: unknown, message: string) { assert.ok(value, message); checks++; }
function equal(actual: unknown, expected: unknown, message?: string) { assert.deepEqual(actual, expected, message); checks++; }
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => {
  const failure = error as { code?: string; message?: string }; return (!code || failure.code === code) && !failure.message?.includes(master) && !failure.message?.includes("PRIVATE_");
}); checks++; }
const rec = (slot: NativeYouTubeSlot, id: string) => slot.records.find(value => value.recordId === id)!;
function attempt(record: NativeYouTubeConnectionRecord): NativeYouTubeAttempt {
  return { id: opaque(), version: record.pendingVersion + 1, phase: "preparing", intent: "connect", actorId: "fixture-manager", sessionHash: "c".repeat(64),
    clientKey: "fixture-youtube", projectId, clientConfigDigest: "d".repeat(64), feature: "youtube-analytics", createdAt: stamp(), expiresAt: new Date(clock + 600_000).toISOString(),
    expectedConnectionVersion: record.connectionVersion, expectedCredentialRevision: 0, expectedBindingRevision: 0, expectedPrincipal: null, expectedChannelId: null,
    authorizationId: opaque(), authorizationFence: null, stateDigest: null, authorizationUrl: null, errorCode: null, candidate: null };
}
function binding(a: NativeYouTubeAttempt, channelId: string): GoogleGrantBinding {
  return { tenantId, resourceType: "youtube_channel", resourceId: channelId, identity: { projectId, clientId,
    principal: { issuer: "https://accounts.google.com", subject: "fixture-subject" }, authorizationContext: { kind: "youtube_channel", channelId, authorizationId: a.authorizationId } } };
}
function intent(a: NativeYouTubeAttempt, channelId: string) {
  const grant = binding(a, channelId); return { binding: grant, youtube: { tenantId, connectionId: googleGrantBindingId(grant), principalId: grant.identity.principal.subject,
    channelId, revision: "1" }, expectedCredentialRevision: 0, expectedBindingRevision: 0, finalCredentialRevision: 2, groupEpoch: 1, epoch: opaque(), phase: "cache" as const, verifiedAt: stamp() };
}
function active(a: NativeYouTubeAttempt): NativeYouTubeActive {
  const candidate = a.candidate!; return { clientKey: a.clientKey, projectId: a.projectId, binding: candidate.binding, youtube: candidate.youtube, groupEpoch: candidate.groupEpoch,
    epoch: candidate.epoch, feature: a.feature, status: "connected", committedRevision: 1, verifiedCredentialRevision: candidate.finalCredentialRevision!, lastSyncedAt: null, lastErrorCode: null };
}
type Permit = { write: NativeYouTubeSlotRegistryWrite; expected: NativeGoogleRegistryStoreExpected };
async function permit(slot: NativeYouTubeSlot, recordId: string, component: "active" | "attempt", fields: ReturnType<typeof nativeYouTubeRegistryActiveFields> | ReturnType<typeof nativeYouTubeRegistryAttemptFields>, grant: GoogleGrantBinding, purpose: "write" | "adopt" = "write"): Promise<Permit> {
  const instance = { kind: "youtube" as const, projectId, tenantId, recordId, slotDigest: hash, component, instanceId: opaque(), payloadDigest: nativeGoogleRegistryPayloadDigest(fields), bindingFingerprint: nativeGoogleBindingFingerprint(grant) };
  return withGoogleProjectGate({ root: gateRoot, projectId }, async gate => {
    const expected = { projectId, gateRoot, storageRoot: root, expectedSlotRevision: slot.revision, instance, purpose };
    const value = issueNativeGoogleRegistryForwardPermit(gate, { ...expected, groupId: googleGrantRevokeGroupId(grant.identity), groupEpoch: 1, registryEpoch: 1, leaseId: opaque(), writeLeaseExpiresAt: clock + 5000 }, now);
    return { write: { instance, permit: value }, expected };
  });
}
function dispose(value: Permit) { try { closeNativeGoogleRegistryPublication(consumeNativeGoogleRegistryForwardPermit(value.write.permit, value.expected)); } catch { /* Already consumed/closed by the store. */ } }
async function update(slot: NativeYouTubeSlot, id: string, command: NativeYouTubeRecordCommand, writes: NativeYouTubeSlotRegistryWrite[] = []) {
  const record = rec(slot, id); return store.updateRecord(tenantId, id, { expectedRevision: slot.revision, expectedConnectionVersion: record.connectionVersion, expectedPendingVersion: record.pendingVersion, registryWrites: writes }, command);
}
function seal(slot: NativeYouTubeSlot) {
  const iv = randomBytes(12), keyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, key = createHash("sha256").update("phantomforce:native-youtube-slot:v1\0").update(master).digest(),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-youtube-slot.v1", hash, slot.revision, keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(slot)), cipher.final()]);
  return Buffer.from(JSON.stringify({ schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: slot.revision, keyId,
    iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
}
async function install(slot: NativeYouTubeSlot, id: string, channelId: string) {
  slot = await update(slot, id, { type: "begin_attempt", attempt: attempt(rec(slot, id)) });
  let a = rec(slot, id).attempt!;
  slot = await update(slot, id, { type: "patch_attempt", attemptId: a.id, attemptVersion: a.version, patch: { phase: "pending" } });
  slot = await update(slot, id, { type: "patch_attempt", attemptId: a.id, attemptVersion: a.version, patch: { phase: "exchanging" } });
  a = { ...rec(slot, id).attempt!, expectedPrincipal: binding(a, channelId).identity.principal, expectedChannelId: channelId, candidate: intent(a, channelId), phase: "installing" };
  const attemptPermit = await permit(slot, id, "attempt", nativeYouTubeRegistryAttemptFields(a), a.candidate!.binding);
  try { slot = await update(slot, id, { type: "patch_attempt", attemptId: a.id, attemptVersion: a.version, patch: { phase: "installing", expectedPrincipal: a.expectedPrincipal, expectedChannelId: channelId, candidate: a.candidate } }, [attemptPermit.write]); }
  finally { dispose(attemptPermit); }
  equal(nativeYouTubeSlotRegistryWriteReceipts(slot).length, 1, "Provider-bearing candidate publication returns exact opaque receipt");
  const current = rec(slot, id).attempt!, value = active(current), activePermit = await permit(slot, id, "active", nativeYouTubeRegistryActiveFields(value), value.binding);
  try { slot = await update(slot, id, { type: "publish_install", attemptId: current.id, attemptVersion: current.version, active: value }, [activePermit.write]); }
  finally { dispose(activePermit); }
  equal(nativeYouTubeSlotRegistryWriteReceipts(slot).length, 1); return slot;
}
async function cleanup(instance: NativeGoogleRegistryInstance) {
  return withGoogleProjectGate({ root: gateRoot, projectId }, async gate => issueNativeGoogleRegistryCleanupClaim(gate, { projectId, gateRoot, storageRoot: root,
    groupId: "ggr_" + "e".repeat(64), groupEpoch: 1, registryEpoch: 1, claimId: opaque(), instance, notBefore: clock - 1, expiresAt: clock + 5000 }, now));
}
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("No live provider calls in store fixtures"); }) as typeof fetch;
try {
  for (const invalidEnv of [{}, { PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }, { SESSION_SECRET: master }]) {
    assert.throws(() => createNativeYouTubeSlotStore({ ...options, env: invalidEnv }), error => (error as { code?: string }).code === "YOUTUBE_SLOT_ENCRYPTION"); checks++;
  }
  equal(await store.read(tenantId), { schemaVersion: 1, tenantId, revision: 0, records: [] });
  await assert.rejects(access(root)); checks++;
  ok(hash !== nativeGoogleSlotDigest(tenantId), "YouTube and Gmail file identity domains are separate");
  const first = await store.createRecord(tenantId, { expectedRevision: 0 }), second = await store.createRecord(tenantId, { expectedRevision: first.slot.revision });
  const a = first.recordId, b = second.recordId; let slot = second.slot;
  ok(a !== b && /^[A-Za-z0-9_-]{43}$/u.test(a) && /^[A-Za-z0-9_-]{43}$/u.test(b), "Record IDs are server-random and distinct");
  equal(rec(slot, a), { recordId: a, connectionVersion: 0, pendingVersion: 0, active: null, attempt: null, job: null });
  await rejects(store.createRecord(tenantId, { expectedRevision: 0 }), "YOUTUBE_SLOT_CONFLICT");
  await rejects(store.updateRecord(tenantId, a, { expectedRevision: slot.revision, expectedConnectionVersion: 0, expectedPendingVersion: 0 }, (() => undefined) as unknown as NativeYouTubeRecordCommand), "YOUTUBE_SLOT_INPUT");
  await rejects(update(slot, a, { type: "begin_attempt", attempt: { ...attempt(rec(slot, a)), accessToken: "PRIVATE_TOKEN" } } as unknown as NativeYouTubeRecordCommand), "YOUTUBE_SLOT_INPUT");
  slot = await install(slot, a, CHANNEL_A); const preservedA = structuredClone(rec(slot, a));
  slot = await install(slot, b, CHANNEL_B); equal(rec(slot, a), preservedA, "Installing B preserves A's entire record and callback generations");
  equal([rec(slot, a).connectionVersion, rec(slot, b).connectionVersion], [1, 1]);
  const bytes = await readFile(path); ok(!bytes.includes(Buffer.from("fixture-subject")) && !bytes.includes(Buffer.from(CHANNEL_A)), "Provider locators remain encrypted");
  equal((await readdir(root)).sort(), ["yslot_" + hash + ".json"]);
  const currentReceipt = await inspectNativeYouTubeSlotCurrent(hash, { ...options, quiescent: true });
  equal(currentReceipt, { path, sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length });
  equal(await inspectNativeYouTubeSlotPending(hash, { ...options, quiescent: true }), null);
  await rejects(inspectNativeYouTubeSlotCurrent(hash, { ...options, quiescent: false } as never), "YOUTUBE_SLOT_INPUT");
  await rejects(inspectNativeYouTubeSlotPending("../escape", { ...options, quiescent: true }), "YOUTUBE_SLOT_INPUT");
  const beforeB = structuredClone(rec(slot, b)), beforeVersions = structuredClone(slot.records.map(record => [record.recordId, record.connectionVersion, record.pendingVersion]));
  slot = await update(slot, a, { type: "patch_active", patch: { lastSyncedAt: stamp(), committedRevision: 2 } });
  equal(rec(slot, b), beforeB); equal(slot.records.map(record => [record.recordId, record.connectionVersion, record.pendingVersion]), beforeVersions);
  await rejects(update(slot, a, { type: "patch_active", patch: { binding: rec(slot, b).active!.binding } } as unknown as NativeYouTubeRecordCommand), "YOUTUBE_SLOT_INPUT");
  const job = { id: opaque(), connectionVersion: 1, startedAt: stamp(), expiresAt: new Date(clock + 60_000).toISOString(), phase: "claimed" as const };
  slot = await update(slot, b, { type: "set_job", expectedJobId: null, job });
  await rejects(update(slot, b, { type: "set_job", expectedJobId: null, job: null }), "YOUTUBE_SLOT_CONFLICT");
  await rejects(update(slot, b, { type: "remove_empty" }), "YOUTUBE_SLOT_CONFLICT");
  const activeA = rec(slot, a).active!, activeB = rec(slot, b).active!, instanceA = activeA.registryInstance!, instanceB = activeB.registryInstance!;
  const shadow = attempt(rec(slot, a)); shadow.intent = "reconnect"; shadow.expectedPrincipal = activeA.binding.identity.principal; shadow.expectedChannelId = CHANNEL_A;
  const shadowPermit = await permit(slot, a, "attempt", nativeYouTubeRegistryAttemptFields(shadow), activeA.binding);
  try { slot = await update(slot, a, { type: "begin_attempt", attempt: shadow }, [shadowPermit.write]); } finally { dispose(shadowPermit); }
  equal(rec(slot, a).active, activeA, "Fresh-nonce reconnect leaves the old verified active grant intact");
  ok(rec(slot, a).attempt!.authorizationId !== activeA.binding.identity.authorizationContext!.authorizationId, "Reconnect may use an independent fresh namespace");
  await rejects(update(slot, a, { type: "patch_attempt", attemptId: shadow.id, attemptVersion: shadow.version + 1, patch: { phase: "cancelled" } }), "YOUTUBE_SLOT_CONFLICT");
  slot = await update(slot, a, { type: "patch_attempt", attemptId: shadow.id, attemptVersion: shadow.version, patch: { phase: "cancelled" } });
  slot = await update(slot, a, { type: "clear_attempt", attemptId: shadow.id, attemptVersion: shadow.version });
  equal(rec(slot, a).active, activeA); equal(rec(slot, b).active, activeB); equal(rec(slot, b).job, job);

  // Every provider-field mutation requires the exact record's permit, not a
  // serialized, cross-record, cross-component or already consumed capability.
  const third = await store.createRecord(tenantId, { expectedRevision: slot.revision }); slot = third.slot; const c = third.recordId;
  let ca = attempt(rec(slot, c)); slot = await update(slot, c, { type: "begin_attempt", attempt: ca });
  slot = await update(slot, c, { type: "patch_attempt", attemptId: ca.id, attemptVersion: ca.version, patch: { phase: "pending" } });
  slot = await update(slot, c, { type: "patch_attempt", attemptId: ca.id, attemptVersion: ca.version, patch: { phase: "exchanging" } });
  ca = { ...ca, phase: "installing", expectedPrincipal: activeA.binding.identity.principal, expectedChannelId: "UC" + "c".repeat(22), candidate: intent(ca, "UC" + "c".repeat(22)) };
  const command = { type: "patch_attempt" as const, attemptId: ca.id, attemptVersion: ca.version, patch: { phase: "installing" as const, candidate: ca.candidate, expectedPrincipal: ca.expectedPrincipal, expectedChannelId: ca.expectedChannelId } };
  const unchanged = await readFile(path);
  await rejects(update(slot, c, command), "YOUTUBE_SLOT_REGISTRY");
  const valid = await permit(slot, c, "attempt", nativeYouTubeRegistryAttemptFields(ca), ca.candidate!.binding);
  try {
    await rejects(update(slot, c, command, [{ ...valid.write, permit: JSON.parse(JSON.stringify(valid.write.permit)) }]), "GOOGLE_NATIVE_REGISTRY_PERMIT");
    await rejects(update(slot, c, command, [{ ...valid.write, instance: { ...valid.write.instance, recordId: a } }]), "YOUTUBE_SLOT_REGISTRY");
    equal(await readFile(path), unchanged); slot = await update(slot, c, command, [valid.write]);
    await rejects(update(slot, c, { type: "patch_attempt", attemptId: ca.id, attemptVersion: ca.version, patch: { candidate: { ...ca.candidate!, youtube: { ...ca.candidate!.youtube, revision: "2" } } } }, [valid.write]));
  } finally { dispose(valid); }
  const noFinal = structuredClone(rec(slot, c).attempt!); delete noFinal.candidate!.finalCredentialRevision;
  slot = await update(slot, c, { type: "patch_attempt", attemptId: ca.id, attemptVersion: ca.version, patch: { candidate: noFinal.candidate } });
  await rejects(update(slot, c, { type: "publish_install", attemptId: ca.id, attemptVersion: ca.version, active: active({ ...ca, candidate: intent(ca, "UC" + "c".repeat(22)) }) }), "YOUTUBE_SLOT_CONFLICT");

  // A stale A cleanup cannot discard a valid pending publication belonging B.
  let pending = structuredClone(slot); pending.revision++; rec(pending, b).active!.committedRevision++;
  const pendingBytes = seal(pending); await writeFile(path + ".pending", pendingBytes);
  const pendingMetadata = await inspectNativeYouTubeSlotPending(hash, { ...options, quiescent: true });
  equal(pendingMetadata, { path: path + ".pending", sha256: createHash("sha256").update(pendingBytes).digest("hex"), byteLength: pendingBytes.length });
  const mainBefore = await readFile(path), claimA = await cleanup(instanceA);
  await rejects(store.cleanupRegistry(claimA), "YOUTUBE_SLOT_REGISTRY"); equal(await readFile(path), mainBefore); equal(await readFile(path + ".pending"), pendingBytes);
  await rejects(update(slot, a, { type: "patch_active", patch: { status: "attention" } }), "YOUTUBE_SLOT_STORAGE"); equal(await readFile(path + ".pending"), pendingBytes);
  await unlink(path + ".pending");
  // Owned pending contains only A's component change; B's record and worker
  // claim survive the complete exact-instance cleanup.
  pending = structuredClone(slot); pending.revision++; rec(pending, a).active!.status = "attention"; await writeFile(path + ".pending", seal(pending));
  const bBeforeCleanup = structuredClone(rec(slot, b)), claim = await cleanup(instanceA), receipt = await store.cleanupRegistry(claim);
  equal(inspectNativeGoogleRegistryCleanupReceipt(receipt).outcome, "cleared"); slot = await store.read(tenantId);
  equal(rec(slot, b), bBeforeCleanup); equal(rec(slot, a).active, null); equal(rec(slot, a).connectionVersion, 2);
  await assert.rejects(access(path + ".pending")); checks++;
  await rejects(store.cleanupRegistry(claim), "GOOGLE_NATIVE_REGISTRY_PERMIT");
  const absent = await store.cleanupRegistry(await cleanup(instanceA)); equal(inspectNativeGoogleRegistryCleanupReceipt(absent).outcome, "absent");
  equal(rec(await store.read(tenantId), b), bBeforeCleanup);

  // Wrong key, corruption, hardlinks and real Windows reparse points preserve
  // the encrypted main file instead of resetting its generation.
  const latest = await readFile(path), wrong = createNativeYouTubeSlotStore({ ...options, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master + "wrong" } });
  await rejects(wrong.read(tenantId), "YOUTUBE_SLOT_STORAGE"); await wrong.close(); equal(await readFile(path), latest);
  await writeFile(path, "partial-PRIVATE_CIPHERTEXT"); await rejects(store.read(tenantId), "YOUTUBE_SLOT_STORAGE"); equal(await readFile(path, "utf8"), "partial-PRIVATE_CIPHERTEXT"); await writeFile(path, latest);
  const linked = join(temporary, "hardlink"); await link(path, linked); await rejects(store.read(tenantId), "YOUTUBE_SLOT_STORAGE"); await unlink(linked); equal(await readFile(path), latest);
  const junction = join(temporary, "attempts-junction"); await symlink(root, junction, "junction"); const aliased = createNativeYouTubeSlotStore({ ...options, root: junction });
  await rejects(aliased.read(tenantId), "YOUTUBE_SLOT_STORAGE"); await aliased.close(); await unlink(junction);
  const malformed = structuredClone(slot); malformed.records.push(structuredClone(malformed.records[0]!)); ok(!NativeYouTubeSlotSchema.safeParse(malformed).success, "Duplicate record IDs are rejected");
  const wrongLink = structuredClone(slot); rec(wrongLink, b).active!.registryInstance!.recordId = a; ok(!NativeYouTubeSlotSchema.safeParse(wrongLink).success, "Instance cannot borrow another record");
  for (const bad of [-1, Number.MAX_SAFE_INTEGER + 1]) await rejects(store.createRecord(tenantId, { expectedRevision: bad }), "YOUTUBE_SLOT_INPUT");
  // Capacity is enforced before adding another random record.
  while (slot.records.length < 20) { const added = await store.createRecord(tenantId, { expectedRevision: slot.revision }); slot = added.slot; }
  await rejects(store.createRecord(tenantId, { expectedRevision: slot.revision }), "YOUTUBE_SLOT_CAPACITY");
  const emptyId = slot.records.at(-1)!.recordId; slot = await update(slot, emptyId, { type: "remove_empty" }); equal(slot.records.length, 19);
  const beforeClose = await readFile(path); await store.close(); await rejects(store.read(tenantId), "YOUTUBE_SLOT_CONFLICT"); equal(await readFile(path), beforeClose);
  console.log(`Native YouTube store: ${checks} checks passed; encrypted synthetic files, exact live permits, no provider calls.`);
} finally { globalThis.fetch = originalFetch; await store.close(); await rm(temporary, { recursive: true, force: true }); }
