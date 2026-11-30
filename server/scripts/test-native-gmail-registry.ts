/** Real native install, encrypted slot, coordinator and one-use permits. */
import assert from "node:assert/strict";
import fs, { access, readFile, unlink } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { nativeGmailFixture, fixtureClient } from "./native-gmail-fixture.js";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { createGmailMailboxAuthorizer } from "../src/connectors/gmail-mailbox-access.js";
import { nativeGmailRegistryActiveFields, inspectNativeGoogleRegistryCleanupReceipt, consumeNativeGoogleRegistryForwardPermit, closeNativeGoogleRegistryPublication } from "../src/connectors/native-google-registry.js";
import { nativeGmailSlotRegistryWriteReceipts, cleanupNativeGmailRegistry, adoptNativeGmailRegistry } from "../src/connectors/native-gmail-store.js";
import { inspectNativeGoogleRegistryCoverage as inspectNativeGmailRegistryCoverage, observeLegacyNativeGoogleRegistry as observeLegacyNativeGmailRegistry } from "../src/connectors/native-google-registry-inventory.js";

const fixture = await nativeGmailFixture(), paths = fixture.runtime.roots.projects[0], actor = { kind: "human" as const, actorId: fixture.ctx.userId, sessionId: fixture.ctx.authSessionId };
const storeOptions = { root: fixture.runtime.roots.attempts, env: fixture.env, now: fixture.options.now,
  registryProjects: fixture.runtime.roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })) };
const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, env: fixture.env, now: fixture.options.now, vault: { root: paths.vault, env: fixture.env, now: fixture.options.now },
  nativeRegistry: { gmailRoot: storeOptions.root }, registry: { projectId: fixtureClient.projectId, revision: 1, clientIds: [fixtureClient.clientId], legacyCoverage: "complete-managed" }, youtube: { root: paths.youtube },
  authorize: async ({ actor: caller, action, tenantIds }) => {
    if (caller.kind !== "human") return false; const session = await fixture.loadCurrentSession(caller.sessionId);
    return Boolean(session && session.userId === caller.actorId && tenantIds.every(id => session.memberships?.some(row => row.orgId === id && (action === "read" || ["owner", "admin"].includes(row.role)))));
  }, mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (caller, request, context) => {
    if (caller.kind !== "human") throw new Error("No fixture worker authority"); const session = await fixture.loadCurrentSession(caller.sessionId); assert.ok(session);
    return createGmailMailboxAuthorizer({ ...session, orgId: request.resource.tenantId, businessTenantId: request.resource.tenantId }, { loadCurrentSession: fixture.loadCurrentSession,
      loadPolicy: context.loadPolicy, assertLifecycle: context.assertLifecycle })(request);
  } },
});
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function equal(actual: unknown, expected: unknown, message: string) { assert.deepEqual(actual, expected, message); checks++; }
async function denied(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => !code || (error as { code?: string }).code === code); checks++; }
try {
  const start = await fixture.runtime.start(fixture.ctx, { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: true } });
  await fixture.runtime.complete(fixture.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start) });
  let slot = await fixture.store.read(fixture.ctx.tenantId), active = slot.active!;
  check(Boolean(active.registryInstance && slot.attempt?.registryInstance), "Actual native installation publishes indexed active and candidate attempt instances");
  const slotDigest = createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", fixture.ctx.tenantId])).digest("hex"), slotPath = join(storeOptions.root, "gslot_" + slotDigest + ".json");
  const original = await readFile(slotPath);
  await denied(fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision }, draft => { draft.active!.mailbox.mailboxEmail = "unproved@example.test"; }), "GMAIL_SLOT_INPUT");
  equal(await readFile(slotPath), original, "Provider payload cannot change under a stale registry reference");
  await denied(fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision }, draft => { delete draft.active!.registryInstance; }), "GMAIL_SLOT_REGISTRY");
  equal(await readFile(slotPath), original, "Ordinary mutation cannot strip a provider instance's registry protection");
  slot = await fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision }, draft => {
    const approval = draft.active!.autoSync.approval!;
    draft.job = { id: randomBytes(24).toString("base64url"), connectionVersion: draft.version, approvalId: approval.id, phase: "claimed",
      startedAt: new Date(fixture.options.now()).toISOString(), expiresAt: new Date(fixture.options.now() + 30000).toISOString() };
  });
  const oldInstance = slot.active!.registryInstance!, fence = await coordinator.captureAuthorizationFence(actor, { tenantId: fixture.ctx.tenantId, clientId: fixtureClient.clientId });
  const prepared = await coordinator.prepareNativeGmailRegistryWrite(actor, active.binding, { providerFields: nativeGmailRegistryActiveFields(slot.active!),
    instanceId: randomBytes(32).toString("base64url"), expectedSlotRevision: slot.revision, authorizationFence: fence });
  slot = await fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision, registryWrites: [{ instance: prepared.instance, permit: prepared.permit }] }, draft => { draft.active!.registryInstance = prepared.instance; });
  const receipts = nativeGmailSlotRegistryWriteReceipts(slot); check(receipts.length === 1, "Real installed proof produces one sealed post-publication receipt");
  await coordinator.acknowledgeNativeGmailRegistryWrite(receipts[0]);
  const newer = await fixture.store.read(fixture.ctx.tenantId), newerBytes = await readFile(slotPath), calls = fixture.calls.length;
  fixture.advance(5001);
  let claim = (await coordinator.claimNativeRegistryCleanup()).claim; check(claim?.scope.instance.instanceId === oldInstance.instanceId, "Cleanup claim is bound to the overwritten old active incarnation");
  if (!claim) throw new Error("Missing fixture cleanup claim");
  const newerPending = await coordinator.prepareNativeGmailRegistryWrite(actor, newer.active!.binding, { providerFields: nativeGmailRegistryActiveFields(newer.active!),
    instanceId: randomBytes(32).toString("base64url"), expectedSlotRevision: newer.revision,
    authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId: fixture.ctx.tenantId, clientId: fixtureClient.clientId }) });
  const pendingPublication = consumeNativeGoogleRegistryForwardPermit(newerPending.permit, { projectId: fixtureClient.projectId, gateRoot: paths.lifecycle,
    storageRoot: storeOptions.root, expectedSlotRevision: newer.revision, instance: newerPending.instance, purpose: "write" });
  const pendingSnapshot = structuredClone(newer); pendingSnapshot.revision++; pendingSnapshot.active!.registryInstance = newerPending.instance;
  const pendingHeader = JSON.parse(newerBytes.toString()), pendingIv = randomBytes(12), pendingKey = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), pendingCipher = createCipheriv("aes-256-gcm", pendingKey, pendingIv);
  pendingCipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", pendingHeader.tenantDigest, pendingSnapshot.revision, pendingHeader.keyId])));
  const pendingCiphertext = Buffer.concat([pendingCipher.update(JSON.stringify(pendingSnapshot)), pendingCipher.final()]);
  const pendingBytes = Buffer.from(JSON.stringify({ ...pendingHeader, documentRevision: pendingSnapshot.revision, iv: pendingIv.toString("base64"), tag: pendingCipher.getAuthTag().toString("base64"), ciphertext: pendingCiphertext.toString("base64") }));
  await fs.writeFile(slotPath + ".pending", pendingBytes);
  await denied(cleanupNativeGmailRegistry(claim, storeOptions), "GMAIL_SLOT_REGISTRY");
  equal(await readFile(slotPath), newerBytes, "Old absent-instance claim preserves the newer canonical slot");
  equal(await readFile(slotPath + ".pending"), pendingBytes, "Old absent-instance claim cannot discard a newer unrelated authenticated pending publication");
  // Controlled synthetic startup repair, after the pending writer is quiescent.
  await unlink(slotPath + ".pending"); closeNativeGoogleRegistryPublication(pendingPublication); fixture.advance(5001);
  claim = (await coordinator.claimNativeRegistryCleanup()).claim; if (!claim) throw new Error("Missing retry of exact old claim");
  const receipt = await cleanupNativeGmailRegistry(claim, storeOptions);
  equal(inspectNativeGoogleRegistryCleanupReceipt(receipt).outcome, "absent", "Old-instance cleanup recognizes the newer exact component without deleting it");
  await coordinator.acknowledgeNativeRegistryCleanup(receipt);
  equal(await fixture.store.read(fixture.ctx.tenantId), newer, "Cleanup preserves newer active, separate attempt, worker job and all generations");
  equal(await readFile(slotPath), newerBytes, "Absent old-instance cleanup performs no slot write");
  await denied(cleanupNativeGmailRegistry(claim, storeOptions));
  equal(await readFile(slotPath), newerBytes, "One-use cleanup capability cannot be replayed");
  equal(fixture.calls.length, calls, "Registry rewrite and old-instance cleanup make no provider requests");
  const coverage = await coordinator.claimNativeRegistryCoverage(); check(Boolean(coverage.claim), "Expired forward leases permit a complete typed coverage claim");
  if (!coverage.claim) throw new Error("Missing fixture coverage claim");
  const coverageReceipt = await inspectNativeGmailRegistryCoverage(coverage.claim, storeOptions);
  equal((await coordinator.attestNativeRegistryCoverage(coverageReceipt)).coverage, "managed", "Actual authenticated slot inventory attests only known project instances");
  const unusedPendingClaim = (await coordinator.claimNativeRegistryCleanup()).claim;
  check(unusedPendingClaim?.scope.instance.instanceId === newerPending.instance.instanceId, "Controlled pending repair reconciles only the unpublished newer instance");
  if (!unusedPendingClaim) throw new Error("Missing repaired pending instance claim");
  await coordinator.acknowledgeNativeRegistryCleanup(await cleanupNativeGmailRegistry(unusedPendingClaim, storeOptions));
  slot = await fixture.store.read(fixture.ctx.tenantId); active = slot.active!;
  const expiring = await coordinator.prepareNativeGmailRegistryWrite(actor, active.binding, { providerFields: nativeGmailRegistryActiveFields(active),
    instanceId: randomBytes(32).toString("base64url"), expectedSlotRevision: slot.revision,
    authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId: fixture.ctx.tenantId, clientId: fixtureClient.clientId }) });
  const beforeExpiry = await readFile(slotPath), originalOpen = fs.open;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    if (String(args[0]) === slotPath + ".pending" && args[1] === "wx") {
      const originalSync = handle.sync.bind(handle); handle.sync = async () => { await originalSync(); fixture.advance(5001); };
    }
    return handle;
  }) as typeof fs.open; syncBuiltinESMExports();
  try { await denied(fixture.store.update(fixture.ctx.tenantId, { expectedRevision: slot.revision, registryWrites: [{ instance: expiring.instance, permit: expiring.permit }] }, draft => { draft.active!.registryInstance = expiring.instance; }), "GMAIL_SLOT_REGISTRY"); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  equal(await readFile(slotPath), beforeExpiry, "Permit expiration after fsync prevents rename of private provider data");
  await assert.rejects(access(slotPath + ".pending"), error => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
  const coverAgain = await coordinator.claimNativeRegistryCoverage(); check(Boolean(coverAgain.claim), "A failed publication's durable lease is bounded rather than permanent");
  if (!coverAgain.claim) throw new Error("Missing post-expiry coverage claim");
  await coordinator.attestNativeRegistryCoverage(await inspectNativeGmailRegistryCoverage(coverAgain.claim, storeOptions));
  const expiredClaim = (await coordinator.claimNativeRegistryCleanup()).claim;
  check(expiredClaim?.scope.instance.instanceId === expiring.instance.instanceId, "Complete inventory retires the unpublished forward instance");
  if (!expiredClaim) throw new Error("Missing expired fixture claim");
  await coordinator.acknowledgeNativeRegistryCleanup(await cleanupNativeGmailRegistry(expiredClaim, storeOptions));
  equal(await readFile(slotPath), beforeExpiry, "Recovery of unpublished instance preserves the current connection bytes");
  // Captured pre-M8 main snapshot: provider data remains authenticated, but
  // neither component contains an instance ref. No ordinary writer can create
  // this state; the migration path must observe and verify existing data.
  const legacy = await fixture.store.read(fixture.ctx.tenantId); delete legacy.active!.registryInstance; delete legacy.attempt!.registryInstance;
  const envelope = JSON.parse((await readFile(slotPath)).toString()), iv = randomBytes(12), key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, legacy.revision, envelope.keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacy)), cipher.final()]);
  await fs.writeFile(slotPath, JSON.stringify({ ...envelope, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
  const legacyClaim = (await coordinator.claimNativeRegistryCoverage()).claim; if (!legacyClaim) throw new Error("Missing legacy fixture coverage");
  await denied(coordinator.attestNativeRegistryCoverage(await inspectNativeGmailRegistryCoverage(legacyClaim, storeOptions)), "GOOGLE_LIFECYCLE_COVERAGE");
  check(!(await fixture.store.read(fixture.ctx.tenantId)).active!.registryInstance, "Failed coverage attestation leaves legacy components uncovered until explicit adoption");
  const beforeAdoptionCalls = fixture.calls.length;
  fixture.setLogin(false); fixture.setStableRole(null);
  for (let component = 0; component < 2; component++) {
    const migration = (await coordinator.claimNativeRegistryCoverage()).claim; if (!migration) throw new Error("Missing controlled migration claim");
    const observed = await observeLegacyNativeGmailRegistry(migration, storeOptions);
    check(observed.complete && observed.unavailable === 0 && observed.observations.length === 2 - component, "Only authenticated main legacy components yield bounded opaque observations");
    const preparedAdoption = await coordinator.prepareNativeGmailRegistryAdoption(observed.observations[0]);
    check(!preparedAdoption.cleanupOnly, "Actual installed grant/cache/ACL proof permits metadata-only adoption without a human token or provider request");
    const beforeAdoption = await fixture.store.read(fixture.ctx.tenantId);
    await denied(fixture.store.update(fixture.ctx.tenantId, { expectedRevision: beforeAdoption.revision,
      registryWrites: [{ instance: preparedAdoption.instance, permit: preparedAdoption.permit }] }, draft => { draft[preparedAdoption.instance.component]!.registryInstance = preparedAdoption.instance; }), "GMAIL_SLOT_REGISTRY");
    const adopted = await adoptNativeGmailRegistry({ instance: preparedAdoption.instance, permit: preparedAdoption.permit, expectedRevision: preparedAdoption.expectedSlotRevision }, storeOptions);
    if (component === 0) {
      // The adoption receipt can be delayed independently from its slot write.
      // A newer normal publication must win even if it ACKs first.
      fixture.setLogin(true); fixture.setStableRole("owner");
      const current = await fixture.store.read(fixture.ctx.tenantId), newer = await coordinator.prepareNativeGmailRegistryWrite(actor, current.active!.binding,
        { providerFields: nativeGmailRegistryActiveFields(current.active!), instanceId: randomBytes(32).toString("base64url"), expectedSlotRevision: current.revision,
          authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId: fixture.ctx.tenantId, clientId: fixtureClient.clientId }) });
      const published = await fixture.store.update(fixture.ctx.tenantId, { expectedRevision: current.revision, registryWrites: [{ instance: newer.instance, permit: newer.permit }] }, draft => { draft.active!.registryInstance = newer.instance; });
      await coordinator.acknowledgeNativeGmailRegistryWrite(nativeGmailSlotRegistryWriteReceipts(published)[0]);
      const latestBytes = await readFile(slotPath);
      await denied(coordinator.acknowledgeNativeGmailRegistryWrite(adopted), "GOOGLE_LIFECYCLE_BLOCKED");
      equal(await readFile(slotPath), latestBytes, "Late positive-adoption ACK cannot retire or rewrite the newer already-acknowledged publication");
      fixture.setLogin(false); fixture.setStableRole(null);
    } else await coordinator.acknowledgeNativeGmailRegistryWrite(adopted);
    const afterAdoption = await fixture.store.read(fixture.ctx.tenantId), normalized = structuredClone(afterAdoption);
    normalized.revision = beforeAdoption.revision; delete normalized[preparedAdoption.instance.component]!.registryInstance;
    equal(normalized, beforeAdoption, "Adoption changes only one verified ref and document CAS, preserving callback versions, nonces, jobs and provider fields");
    fixture.advance(5001);
  }
  const migratedCoverage = (await coordinator.claimNativeRegistryCoverage()).claim; if (!migratedCoverage) throw new Error("Missing migrated coverage");
  await coordinator.attestNativeRegistryCoverage(await inspectNativeGmailRegistryCoverage(migratedCoverage, storeOptions));
  for (let index = 0; index < 4; index++) { const old = (await coordinator.claimNativeRegistryCleanup()).claim; if (!old) break;
    await coordinator.acknowledgeNativeRegistryCleanup(await cleanupNativeGmailRegistry(old, storeOptions)); }
  equal(fixture.calls.length, beforeAdoptionCalls, "Legacy observation, positive verification, adoption and superseded cleanup make zero provider calls");
  fixture.setLogin(true); fixture.setStableRole("owner");
  active = (await fixture.store.read(fixture.ctx.tenantId)).active!;
  const oldTerminal = await fixture.store.read(fixture.ctx.tenantId), preservedActive = structuredClone(oldTerminal.active), preservedJob = structuredClone(oldTerminal.job);
  oldTerminal.attempt!.phase = "failed"; oldTerminal.attempt!.intent = "reconnect"; oldTerminal.attempt!.expectedConnectionVersion = oldTerminal.version;
  oldTerminal.attempt!.expectedPrincipal = structuredClone(active.binding.identity.principal); oldTerminal.attempt!.candidate = null;
  oldTerminal.attempt!.authorizationId = randomBytes(32).toString("base64url"); delete oldTerminal.attempt!.registryInstance;
  const terminalEnvelope = JSON.parse((await readFile(slotPath)).toString()), terminalIv = randomBytes(12), terminalCipher = createCipheriv("aes-256-gcm", key, terminalIv);
  terminalCipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", terminalEnvelope.tenantDigest, oldTerminal.revision, terminalEnvelope.keyId])));
  const terminalBytes = Buffer.concat([terminalCipher.update(JSON.stringify(oldTerminal)), terminalCipher.final()]);
  await fs.writeFile(slotPath, JSON.stringify({ ...terminalEnvelope, iv: terminalIv.toString("base64"), tag: terminalCipher.getAuthTag().toString("base64"), ciphertext: terminalBytes.toString("base64") }));
  const terminalClaim = (await coordinator.claimNativeRegistryCoverage()).claim; if (!terminalClaim) throw new Error("Missing terminal legacy observation claim");
  const terminalObserved = await observeLegacyNativeGmailRegistry(terminalClaim, storeOptions);
  check(terminalObserved.observations.length === 1, "A terminal legacy expected principal is observed independently from the active incarnation");
  const terminalAdoption = await coordinator.prepareNativeGmailRegistryAdoption(terminalObserved.observations[0]);
  check(terminalAdoption.cleanupOnly, "Same subject with a different nonce cannot borrow the active mailbox's installed identity proof");
  await coordinator.acknowledgeNativeGmailRegistryWrite(await adoptNativeGmailRegistry({ instance: terminalAdoption.instance, permit: terminalAdoption.permit, expectedRevision: terminalAdoption.expectedSlotRevision }, storeOptions));
  fixture.advance(5001); let removedTerminal = false;
  for (let index = 0; index < 4; index++) { const selected = (await coordinator.claimNativeRegistryCleanup()).claim; if (!selected) break;
    const receipt = await cleanupNativeGmailRegistry(selected, storeOptions); if (selected.scope.instance.instanceId === terminalAdoption.instance.instanceId) removedTerminal = inspectNativeGoogleRegistryCleanupReceipt(receipt).outcome === "cleared";
    await coordinator.acknowledgeNativeRegistryCleanup(receipt); }
  const afterTerminal = await fixture.store.read(fixture.ctx.tenantId);
  check(removedTerminal && afterTerminal.attempt === null, "Cleanup-only adoption retires the old terminal principal metadata");
  equal([afterTerminal.active, afterTerminal.job, afterTerminal.version], [preservedActive, preservedJob, oldTerminal.version], "Terminal nonce cleanup preserves the newer active identity, job and connection generation");
  await fixture.runtime.start(fixture.ctx, { clientKey: fixtureClient.key, intent: "reconnect", connectionId: active.id, expectedConnectionVersion: afterTerminal.version, routing: { mode: "dedicated" }, autoSync: { enabled: true } });
  const peerCtx = { ...fixture.ctx, tenantId: "gridiron-queens" }, peerStart = await fixture.runtime.start(peerCtx,
    { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: false } });
  const peerReceipt = await fixture.runtime.complete(peerCtx, { attemptId: peerStart.attemptId, attemptVersion: peerStart.attemptVersion, expectedConnectionVersion: 0,
    ...fixture.authorize(peerStart, { subject: "209876543210123456789", email: "peer@example.test" }) });
  if (!("connectionId" in peerReceipt)) throw new Error("Missing peer fixture install");
  const peerBefore = await fixture.store.read(peerCtx.tenantId);
  const preview = await coordinator.previewRevocation(actor, active.binding.identity);
  await coordinator.beginRevocation(actor, { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: "fixture-registry-cleanup-only" });
  const providerBeforeCleanup = fixture.calls.length;
  fixture.advance(5001);
  fixture.setLogin(false); fixture.setStableRole(null);
  let cleared = 0;
  for (let index = 0; index < 4; index++) {
    const selected = (await coordinator.claimNativeRegistryCleanup()).claim; if (!selected) break;
    const before = await fixture.store.read(fixture.ctx.tenantId), component = selected.scope.instance.component;
    await denied(cleanupNativeGmailRegistry({ scope: selected.scope, capability: {} } as typeof selected, storeOptions));
    const wrongRoot = join(fixture.root, "wrong-registry-target");
    await denied(cleanupNativeGmailRegistry(selected, { ...storeOptions, root: wrongRoot }));
    await assert.rejects(access(wrongRoot), error => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
    await denied(coordinator.load(selected.capability as unknown as typeof actor, active.binding, "gmail.readonly"), "GOOGLE_LIFECYCLE_INPUT");
    const cleaned = await cleanupNativeGmailRegistry(selected, storeOptions), after = await fixture.store.read(fixture.ctx.tenantId);
    equal(inspectNativeGoogleRegistryCleanupReceipt(cleaned).outcome, "cleared", "Cleanup-only capability removes its exact stored component without a human login");
    if (component === "active") {
      check(after.active === null && after.job === null && after.version === before.version + 1, "Active cleanup clears only its owned job and advances callback connection generation");
      equal(after.attempt, before.attempt, "Active cleanup preserves the separate attempt component");
    } else {
      check(after.attempt === null && after.pendingVersion === before.pendingVersion + 1, "Attempt cleanup clears its callback generation");
      equal([after.active, after.job, after.version], [before.active, before.job, before.version], "Attempt cleanup preserves active mailbox, job and connection generation");
    }
    await coordinator.acknowledgeNativeRegistryCleanup(cleaned); cleared++;
    equal(await fixture.store.read(peerCtx.tenantId), peerBefore, "Exact component cleanup preserves another workspace's current native state");
  }
  check(cleared === 2 && (await fixture.store.read(fixture.ctx.tenantId)).active === null && (await fixture.store.read(fixture.ctx.tenantId)).attempt === null, "Both accepted-revocation components are independently cleared and acknowledged");
  equal(fixture.calls.length, providerBeforeCleanup, "Typed registry cleanup neither reads provider data nor replays authorization");
  fixture.setLogin(true); fixture.setStableRole("owner");
  await denied(fixture.runtime.attemptStatus(fixture.ctx, start.attemptId, start.attemptVersion), "NATIVE_GMAIL_ATTEMPT");
  check((await fixture.runtime.list(peerCtx)).mailboxes[0]?.readReady, "Independent peer remains authorized after A's native registry cleanup");
  console.log(`Native Gmail registry: ${checks} checks passed (actual encrypted stores, issued capabilities and synthetic native authorization).`);
} finally { await fixture.close(); }
