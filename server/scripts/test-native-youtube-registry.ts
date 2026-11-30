import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeYouTubeSlotStore, NativeYouTubeSlotSchema, inspectNativeYouTubeSlotCurrent, inspectNativeYouTubeSlotPending,
  type NativeYouTubeActive, type NativeYouTubeSlot } from "../src/connectors/native-youtube-store.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { withGoogleProjectGate } from "../src/connectors/google-grant-lifecycle-gate.js";
import { issueNativeGoogleRegistryCoverageClaim, deriveNativeGoogleRegistryCoverageClaim, closeNativeGoogleRegistryCoverage,
  inspectNativeGoogleRegistryCoverageReceipt, inspectNativeYouTubeRegistryLegacyObservation, issueNativeGoogleRegistryForwardPermit,
  consumeNativeGoogleRegistryForwardPermit, closeNativeGoogleRegistryPublication, inspectNativeGoogleRegistryWriteReceipt,
  nativeYouTubeRegistryActiveFields, nativeGoogleRegistryPayloadDigest, nativeGoogleBindingFingerprint, nativeYouTubeSlotDigest,
  type NativeGoogleRegistryCoverageClaim, type NativeYouTubeRegistryInstance } from "../src/connectors/native-google-registry.js";

// Only synthetic encrypted files and actual parent/child/one-use capabilities.
// No provider transport, real account, credential or production path is used.
let checks = 0, clock = Date.parse("2026-11-29T22:00:00Z");
const temporary = await mkdtemp(join(tmpdir(), "pf-youtube-registry-")), root = join(temporary, "attempts"), gateRoot = join(temporary, "gate"),
  projectId = "fixture-project", tenantId = "gridiron-queens", master = "fixture-youtube-registry-master-never-real-at-least32";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-registry" }, now = () => clock,
  options = { root, env, now, registryProjects: [{ projectId, gateRoot }] }, store = createNativeYouTubeSlotStore(options), hash = nativeYouTubeSlotDigest(tenantId),
  path = join(root, "yslot_" + hash + ".json"), random = () => randomBytes(32).toString("base64url");
const equal = (actual: unknown, expected: unknown, message?: string) => { assert.deepEqual(actual, expected, message); checks++; };
const ok = (actual: unknown, message: string) => { assert.ok(actual, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => (!code || (error as { code?: string }).code === code)
  && !(error as Error).message.includes(master)); checks++; }
function active(channel: string, authorizationId = random()): NativeYouTubeActive {
  const binding: GoogleGrantBinding = { tenantId, resourceType: "youtube_channel", resourceId: channel, identity: { projectId,
    clientId: "fixture.apps.googleusercontent.com", principal: { issuer: "https://accounts.google.com", subject: "fixture-principal" },
    authorizationContext: { kind: "youtube_channel", channelId: channel, authorizationId } } };
  return { clientKey: "fixture-google", projectId, binding, youtube: { tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.identity.principal.subject,
    channelId: channel, revision: "1" }, groupEpoch: 1, epoch: random(), feature: "youtube-inbox", status: "connected", committedRevision: 1,
    verifiedCredentialRevision: 2, lastSyncedAt: null, lastErrorCode: null };
}
function instance(recordId: string, value: NativeYouTubeActive): NativeYouTubeRegistryInstance {
  return { kind: "youtube", projectId, tenantId, recordId, slotDigest: hash, component: "active", instanceId: random(),
    payloadDigest: nativeGoogleRegistryPayloadDigest(nativeYouTubeRegistryActiveFields(value)), bindingFingerprint: nativeGoogleBindingFingerprint(value.binding) };
}
function seal(slot: NativeYouTubeSlot) {
  const iv = randomBytes(12), keyId = env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, key = createHash("sha256").update("phantomforce:native-youtube-slot:v1\0").update(master).digest(), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-youtube-slot.v1", hash, slot.revision, keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(slot)), cipher.final()]);
  return Buffer.from(JSON.stringify({ schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: hash, documentRevision: slot.revision, keyId,
    iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
}
async function parent() { return withGoogleProjectGate({ root: gateRoot, projectId }, async gate => issueNativeGoogleRegistryCoverageClaim(gate,
  { projectId, gateRoot, storageRoot: root, registryEpoch: 1, coverageRevision: 1, claimId: random(), notBefore: clock, expiresAt: clock + 5000, namespace: "all" }, now)); }
async function scan(work: (child: NativeGoogleRegistryCoverageClaim, parent: NativeGoogleRegistryCoverageClaim) => Promise<unknown>) {
  const claim = await parent(), child = deriveNativeGoogleRegistryCoverageClaim(claim, "youtube");
  try { return await work(child, claim); } finally { closeNativeGoogleRegistryCoverage(child.capability); closeNativeGoogleRegistryCoverage(claim.capability); }
}
async function coverage() { return scan(async child => inspectNativeGoogleRegistryCoverageReceipt(await store.inspectRegistryCoverage(child))); }
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("No live provider requests"); }) as typeof fetch;
try {
  let value = await coverage() as ReturnType<typeof inspectNativeGoogleRegistryCoverageReceipt>;
  equal([value.scope.namespace, value.complete, value.unavailable, value.instances, value.committedMainInstances], ["youtube", true, 0, [], []]);
  equal(await store.scanConfiguration(), { complete: true, slots: 0, records: 0, items: [] });
  const p = await parent();
  await rejects(store.inspectRegistryCoverage(p), "YOUTUBE_SLOT_REGISTRY");
  const gmail = deriveNativeGoogleRegistryCoverageClaim(p, "gmail"); await rejects(store.inspectRegistryCoverage(gmail), "YOUTUBE_SLOT_REGISTRY");
  closeNativeGoogleRegistryCoverage(gmail.capability); closeNativeGoogleRegistryCoverage(p.capability);
  await scan(async child => rejects(store.inspectRegistryCoverage({ ...child, capability: {} as never }), "GOOGLE_NATIVE_REGISTRY_PERMIT"));
  const created = await store.createRecord(tenantId, { expectedRevision: 0 }), second = await store.createRecord(tenantId, { expectedRevision: 1 });
  let slot = second.slot; const a = created.recordId, b = second.recordId, channelA = "UC" + "a".repeat(22), channelB = "UC" + "b".repeat(22);
  // Simulate an authenticated pre-registry format; normal typed commands cannot
  // publish these provider fields without their required registry permits.
  slot.records[0]!.active = active(channelA); slot.records[0]!.connectionVersion = 1;
  slot.records[1]!.active = active(channelB); slot.records[1]!.connectionVersion = 1;
  NativeYouTubeSlotSchema.parse(slot); await writeFile(path, seal(slot));
  const legacyBytes = await readFile(path);
  const configuration = await store.scanConfiguration();
  equal([configuration.complete, configuration.slots, configuration.records, configuration.items.length], [true, 1, 2, 2]);
  equal(configuration.items, [{ projectId, clientKey: "fixture-google", feature: "youtube-inbox", component: "active" }, { projectId, clientKey: "fixture-google", feature: "youtube-inbox", component: "active" }]);
  ok(!JSON.stringify(configuration).includes("fixture-principal") && !JSON.stringify(configuration).includes(channelA)
    && !JSON.stringify(configuration).includes(a), "Configuration scan returns no provider or record locators");
  const unfinished = structuredClone(slot), unfinishedActive = unfinished.records[0]!.active!;
  unfinished.records[0]!.pendingVersion = 1;
  unfinished.records[0]!.attempt = { id: random(), version: 1, phase: "preparing", intent: "reconnect", actorId: "fixture-owner", sessionHash: "c".repeat(64),
    clientKey: unfinishedActive.clientKey, projectId, clientConfigDigest: "d".repeat(64), feature: "youtube-inbox", createdAt: new Date(clock).toISOString(), expiresAt: new Date(clock + 600_000).toISOString(),
    expectedConnectionVersion: 1, expectedCredentialRevision: 0, expectedBindingRevision: 0, expectedPrincipal: unfinishedActive.binding.identity.principal,
    expectedChannelId: unfinishedActive.youtube.channelId, authorizationId: random(), authorizationFence: null, stateDigest: null, authorizationUrl: null, errorCode: null, candidate: null };
  const unfinishedBytes = seal(unfinished); await writeFile(path, unfinishedBytes);
  await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_CONFLICT"); equal(await readFile(path), unfinishedBytes);
  unfinished.records[0]!.attempt!.phase = "cancelled"; const terminalBytes = seal(unfinished); await writeFile(path, terminalBytes);
  equal((await store.scanConfiguration()).items.filter(row => row.component === "attempt").length, 1, "Terminal attempts retain their referenced client in configuration metadata");
  const jobSlot = structuredClone(slot); jobSlot.records[0]!.job = { id: random(), connectionVersion: 1, startedAt: new Date(clock).toISOString(), expiresAt: new Date(clock + 60_000).toISOString(), phase: "claimed" };
  await writeFile(path, seal(jobSlot)); await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_CONFLICT"); await writeFile(path, legacyBytes);
  await writeFile(path + ".lock", ""); await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_CONFLICT"); equal(await readFile(path + ".lock", "utf8"), ""); await unlink(path + ".lock");
  value = await coverage() as typeof value; equal(value.instances.length, 0); equal(value.unavailable, 2);
  let observations: Awaited<ReturnType<typeof store.observeLegacyRegistry>>;
  await scan(async child => { observations = await store.observeLegacyRegistry(child); });
  equal([observations!.complete, observations!.unavailable, observations!.observations.length], [true, 0, 2]);
  const observed = observations!.observations.map(inspectNativeYouTubeRegistryLegacyObservation);
  equal(observed.map(row => [row.scope.namespace, row.value.recordId]).sort(), [["youtube", a], ["youtube", b]].sort());
  ok(observed.every(row => row.value.binding?.resourceType === "youtube_channel"), "Observations contain only authenticated MAIN typed binding metadata");
  assert.throws(() => inspectNativeYouTubeRegistryLegacyObservation(structuredClone(observations!.observations[0]))); checks++;
  equal(await readFile(path), legacyBytes, "Coverage and legacy observations do not rewrite records");

  // Actual adopt-only permit: exactly one record's missing registry metadata
  // changes; channel bindings and both connection generations stay untouched.
  const originalA = structuredClone(slot.records[0]!), originalB = structuredClone(slot.records[1]!), adoptedInstance = instance(a, originalA.active!);
  const expected = { projectId, gateRoot, storageRoot: root, expectedSlotRevision: slot.revision, instance: adoptedInstance, purpose: "adopt" as const };
  const adoptPermit = await withGoogleProjectGate({ root: gateRoot, projectId }, async gate => issueNativeGoogleRegistryForwardPermit(gate,
    { ...expected, groupId: googleGrantRevokeGroupId(originalA.active!.binding.identity), groupEpoch: 1, registryEpoch: 1, leaseId: random(), writeLeaseExpiresAt: clock + 5000 }, now));
  const receipt = await store.adoptRegistry({ instance: adoptedInstance, permit: adoptPermit, expectedRevision: slot.revision });
  equal(inspectNativeGoogleRegistryWriteReceipt(receipt).scope.instance, adoptedInstance);
  slot = await store.read(tenantId); const normalizedA = structuredClone(slot.records[0]!); delete normalizedA.active!.registryInstance;
  equal(normalizedA, originalA); equal(slot.records[1], originalB); equal(slot.revision, second.slot.revision + 1);
  await rejects(store.adoptRegistry({ instance: adoptedInstance, permit: adoptPermit, expectedRevision: slot.revision }), "GOOGLE_NATIVE_REGISTRY_PERMIT");
  value = await coverage() as typeof value;
  equal(value.instances, [adoptedInstance]); equal(value.committedMainInstances, [adoptedInstance]); equal(value.unavailable, 1);
  // Direct MAIN metadata never exports record/principal/provider fields.
  const metadata = await inspectNativeYouTubeSlotCurrent(hash, { ...options, quiescent: true }); equal(Object.keys(metadata!).sort(), ["byteLength", "path", "sha256"]);
  ok(!JSON.stringify(metadata).includes("fixture-principal") && !JSON.stringify(metadata).includes(channelA), "Startup metadata has no account fields");

  // Indexed pending replacement is visible in coverage, but never falsely
  // counted as committed MAIN evidence for publish-to-ACK recovery.
  const pending = structuredClone(slot); pending.revision++;
  const nextActive = active(channelA); nextActive.registryInstance = instance(a, nextActive); pending.records[0]!.active = nextActive;
  pending.records[0]!.connectionVersion++;
  const pendingBytes = seal(pending); await writeFile(path + ".pending", pendingBytes);
  await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_CONFLICT"); equal(await readFile(path + ".pending"), pendingBytes);
  value = await coverage() as typeof value;
  equal(value.instances.map(row => row.instanceId).sort(), [adoptedInstance.instanceId, nextActive.registryInstance.instanceId].sort());
  equal(value.committedMainInstances, [adoptedInstance]);
  const pendingMeta = await inspectNativeYouTubeSlotPending(hash, { ...options, quiescent: true });
  equal(pendingMeta, { path: path + ".pending", sha256: createHash("sha256").update(pendingBytes).digest("hex"), byteLength: pendingBytes.length });
  await scan(async child => { const observed = await store.observeLegacyRegistry(child); equal(observed.observations.length, 1, "Pending cannot mint a MAIN observation"); });
  equal(await readFile(path + ".pending"), pendingBytes); await unlink(path + ".pending");

  // Only exact known Gmail counterparts are ignored by this child. The shared
  // parent combiner must still receive the actual Gmail child's authentication.
  const counterpart = join(root, "gslot_" + "f".repeat(64) + ".json"); await writeFile(counterpart, "synthetic counterpart checked by the other child");
  value = await coverage() as typeof value; equal(value.unavailable, 1); equal(value.scope.namespace, "youtube"); await unlink(counterpart);
  const unknown = join(root, "unindexed-private-file"); await writeFile(unknown, "private-unknown");
  await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_STORAGE");
  value = await coverage() as typeof value; equal(value.unavailable, 2); equal(await readFile(unknown, "utf8"), "private-unknown"); await unlink(unknown);
  const mainBefore = await readFile(path); await writeFile(path, "partial-ciphertext");
  await rejects(store.scanConfiguration(), "YOUTUBE_SLOT_STORAGE");
  value = await coverage() as typeof value; equal(value.unavailable, 1); equal(value.instances.length, 0); equal(await readFile(path, "utf8"), "partial-ciphertext"); await writeFile(path, mainBefore);
  // Pending-only legacy source is never accepted as an account observation.
  const absentMain = structuredClone(slot); absentMain.revision = 1; delete absentMain.records[0]!.active!.registryInstance;
  await unlink(path); await writeFile(path + ".pending", seal(absentMain));
  await scan(async child => { const result = await store.observeLegacyRegistry(child); equal(result.observations, []); ok(result.unavailable > 0, "Pending-only legacy account remains unavailable"); });
  ok(Boolean(await inspectNativeYouTubeSlotPending(hash, { ...options, quiescent: true })), "Authenticated first pending revision can be planned at proven startup quiescence");
  absentMain.revision = 2; await writeFile(path + ".pending", seal(absentMain));
  await rejects(inspectNativeYouTubeSlotPending(hash, { ...options, quiescent: true }), "YOUTUBE_SLOT_STORAGE");
  const corruptPending = await readFile(path + ".pending"); value = await coverage() as typeof value; ok(value.unavailable > 0, "A revision gap cannot produce coverage"); equal(await readFile(path + ".pending"), corruptPending);
  await unlink(path + ".pending"); await writeFile(path, mainBefore);
  // Wrong-root observations/capabilities cannot decrypt or return a result.
  await scan(async child => { const wrong = createNativeYouTubeSlotStore({ ...options, root: join(temporary, "wrong") });
    try { await rejects(wrong.inspectRegistryCoverage(child), "YOUTUBE_SLOT_REGISTRY"); } finally { await wrong.close(); }
  });
  await scan(async (child, claim) => { closeNativeGoogleRegistryCoverage(claim.capability); await rejects(store.inspectRegistryCoverage(child), "GOOGLE_NATIVE_REGISTRY_PERMIT"); });
  // A write-purpose permit cannot be relabeled into adoption.
  const bInstance = instance(b, originalB.active!), writeExpected = { ...expected, expectedSlotRevision: slot.revision, instance: bInstance, purpose: "write" as const };
  const writePermit = await withGoogleProjectGate({ root: gateRoot, projectId }, async gate => issueNativeGoogleRegistryForwardPermit(gate,
    { ...writeExpected, groupId: googleGrantRevokeGroupId(originalB.active!.binding.identity), groupEpoch: 1, registryEpoch: 1, leaseId: random(), writeLeaseExpiresAt: clock + 5000 }, now));
  try { await rejects(store.adoptRegistry({ instance: bInstance, permit: writePermit, expectedRevision: slot.revision }), "GOOGLE_NATIVE_REGISTRY_PERMIT"); }
  finally { closeNativeGoogleRegistryPublication(consumeNativeGoogleRegistryForwardPermit(writePermit, writeExpected)); }
  equal(await readFile(path), mainBefore);
  console.log(`Native YouTube registry: ${checks} checks passed; typed child coverage, MAIN-only adoption and encrypted pending, no provider calls.`);
} finally { globalThis.fetch = originalFetch; await store.close(); await rm(temporary, { recursive: true, force: true }); }
