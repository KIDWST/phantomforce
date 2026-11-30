import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { withGoogleProjectGate } from "../src/connectors/google-grant-lifecycle-gate.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import * as registry from "../src/connectors/native-google-registry.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-native-registry-cap-")), gateRoot = join(temporary, "project"), storageRoot = join(temporary, "slots");
let clock = Date.now(), checks = 0;
const projectId = "fixture-registry-project", binding: GoogleGrantBinding = { tenantId: "hot-flash-docs", resourceType: "gmail_mailbox", resourceId: "fixture-subject",
  identity: { projectId, clientId: "fixture-client.apps.googleusercontent.com", principal: { issuer: "https://accounts.google.com", subject: "fixture-subject" },
    authorizationContext: { kind: "gmail_mailbox", authorizationId: randomBytes(32).toString("base64url") } } };
const mailbox = { tenantId: binding.tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.resourceId, mailboxEmail: "fixture@example.test", revision: "1" };
const projection = registry.nativeGmailRegistryActiveFields({ binding, mailbox });
const instance: registry.NativeGoogleRegistryInstance = { kind: "gmail", projectId, tenantId: binding.tenantId, component: "active", slotDigest: registry.nativeGoogleSlotDigest(binding.tenantId),
  instanceId: randomBytes(32).toString("base64url"), payloadDigest: registry.nativeGoogleRegistryPayloadDigest(projection), bindingFingerprint: registry.nativeGoogleBindingFingerprint(binding) };
const base = { projectId, gateRoot, storageRoot, groupId: googleGrantRevokeGroupId(binding.identity), groupEpoch: 1, registryEpoch: 1, instance };
const forward = () => ({ ...base, leaseId: randomBytes(32).toString("base64url"), expectedSlotRevision: 7, writeLeaseExpiresAt: clock + 5000, purpose: "write" as const });
const expected = { projectId, gateRoot, storageRoot, expectedSlotRevision: 7, instance, purpose: "write" as const };
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const denied = (work: () => unknown) => { assert.throws(work, (error: any) => error.code === "GOOGLE_NATIVE_REGISTRY_PERMIT" || error.code === "GOOGLE_LIFECYCLE_GATE_REQUIRED"); checks++; };
async function cleanup(overrides: Partial<registry.NativeGoogleRegistryCleanupScope> = {}) {
  return withGoogleProjectGate({ projectId, root: gateRoot }, gate => Promise.resolve(registry.issueNativeGoogleRegistryCleanupClaim(gate,
    { ...base, claimId: randomBytes(32).toString("base64url"), notBefore: clock, expiresAt: clock + 5000, ...overrides }, () => clock)));
}
try {
  check(registry.assertNativeGmailRegistryProviderBinding(binding, projection).component === "active", "Exact provider projection binds verified mailbox");
  denied(() => registry.assertNativeGmailRegistryProviderBinding(binding, { component: "active", binding, mailbox: { ...mailbox, connectionId: "ggb_" + "a".repeat(40) } }));
  denied(() => registry.assertNativeGmailRegistryProviderBinding(binding, { component: "attempt", expectedPrincipal: null, candidate: null, authorizationId: binding.identity.authorizationContext!.authorizationId }));
  const scope = structuredClone(forward()), permit = await withGoogleProjectGate({ projectId, root: gateRoot }, gate => Promise.resolve(registry.issueNativeGoogleRegistryForwardPermit(gate, scope, () => clock)));
  scope.instance.payloadDigest = "a".repeat(64); // Caller mutation must not relabel the saved capability.
  for (const wrong of [{}, structuredClone(permit), JSON.parse(JSON.stringify(permit))]) denied(() => registry.consumeNativeGoogleRegistryForwardPermit(wrong, expected));
  for (const wrong of [{ ...expected, projectId: "other-project" }, { ...expected, gateRoot: join(temporary, "other-gate") }, { ...expected, storageRoot: join(temporary, "other-slots") },
    { ...expected, expectedSlotRevision: 8 }, { ...expected, instance: { ...instance, tenantId: "gridiron-queens" } }]) denied(() => registry.consumeNativeGoogleRegistryForwardPermit(permit, wrong));
  const publication = registry.consumeNativeGoogleRegistryForwardPermit(permit, expected);
  denied(() => registry.consumeNativeGoogleRegistryForwardPermit(permit, expected));
  registry.assertNativeGoogleRegistryPublication(publication, expected); checks++;
  const receipt = registry.completeNativeGoogleRegistryPublication(publication, expected, 8);
  check(registry.inspectNativeGoogleRegistryWriteReceipt(receipt).slotRevision === 8, "Write receipt seals actual next document revision");
  denied(() => registry.assertNativeGoogleRegistryPublication(publication, expected));
  denied(() => registry.inspectNativeGoogleRegistryWriteReceipt(structuredClone(receipt)));

  const timedScope = { ...forward(), instance: { ...instance, instanceId: randomBytes(32).toString("base64url") } };
  const timedExpected = { ...expected, instance: timedScope.instance }, timed = await withGoogleProjectGate({ projectId, root: gateRoot }, gate => Promise.resolve(registry.issueNativeGoogleRegistryForwardPermit(gate, timedScope, () => clock)));
  const timedPublication = registry.consumeNativeGoogleRegistryForwardPermit(timed, timedExpected);
  const originalClock = clock; clock += 10000;
  await assert.rejects(cleanup({ instance: timedScope.instance }), (error: any) => error.code === "GOOGLE_NATIVE_REGISTRY_PERMIT"); checks++;
  registry.closeNativeGoogleRegistryPublication(timedPublication); clock = originalClock;
  const shortScope = { ...forward(), instance: { ...instance, instanceId: randomBytes(32).toString("base64url") }, writeLeaseExpiresAt: clock + 20 };
  const shortExpected = { ...expected, instance: shortScope.instance }, shortPermit = await withGoogleProjectGate({ projectId, root: gateRoot }, gate => Promise.resolve(registry.issueNativeGoogleRegistryForwardPermit(gate, shortScope, () => clock)));
  const shortPublication = registry.consumeNativeGoogleRegistryForwardPermit(shortPermit, shortExpected); clock -= 10000; await delay(25);
  denied(() => registry.assertNativeGoogleRegistryPublication(shortPublication, shortExpected));
  denied(() => registry.consumeNativeGoogleRegistryForwardPermit(shortPermit, shortExpected));
  registry.closeNativeGoogleRegistryPublication(shortPublication); clock = originalClock;

  const claim = await cleanup({ notBefore: clock + 1 });
  for (const wrong of [{}, structuredClone(claim.capability)]) denied(() => registry.assertNativeGoogleRegistryCleanup(wrong, claim.scope));
  denied(() => registry.completeNativeGoogleRegistryCleanup(claim.capability, claim.scope, { outcome: "absent", slotRevision: 8 }));
  clock++;
  const removed = registry.completeNativeGoogleRegistryCleanup(claim.capability, claim.scope, { outcome: "absent", slotRevision: 8 });
  check(registry.inspectNativeGoogleRegistryCleanupReceipt(removed).outcome === "absent", "Absent receipt requires elapsed durable forward lease");
  denied(() => registry.completeNativeGoogleRegistryCleanup(claim.capability, claim.scope, { outcome: "cleared", slotRevision: 9 }));
  denied(() => registry.inspectNativeGoogleRegistryCleanupReceipt(structuredClone(removed)));
  const short = await cleanup({ expiresAt: clock + 20 }); clock -= 1000; await delay(25);
  denied(() => registry.assertNativeGoogleRegistryCleanup(short.capability, short.scope)); clock += 1000;

  const coverage = await withGoogleProjectGate({ projectId, root: gateRoot }, gate => Promise.resolve(registry.issueNativeGoogleRegistryCoverageClaim(gate,
    { projectId, gateRoot, storageRoot, registryEpoch: 1, coverageRevision: 1, claimId: randomBytes(32).toString("base64url"), notBefore: clock, expiresAt: clock + 5000 }, () => clock)));
  const gmailCoverage = registry.deriveNativeGoogleRegistryCoverageClaim(coverage, "gmail"), youtubeCoverage = registry.deriveNativeGoogleRegistryCoverageClaim(coverage, "youtube");
  const observedInput = { tenantId: binding.tenantId, slotRevision: 8, providerFields: structuredClone(projection), binding: structuredClone(binding) };
  const legacy = registry.issueNativeGoogleRegistryLegacyObservation(gmailCoverage.capability, gmailCoverage.scope, observedInput);
  observedInput.slotRevision = 99;
  check(registry.inspectNativeGoogleRegistryLegacyObservation(legacy).value.slotRevision === 8, "Legacy observation snapshots authenticated main metadata");
  denied(() => registry.inspectNativeGoogleRegistryLegacyObservation(structuredClone(legacy)));
  denied(() => registry.issueNativeGoogleRegistryLegacyObservation(structuredClone(gmailCoverage.capability), gmailCoverage.scope, observedInput));
  denied(() => registry.completeNativeGoogleRegistryCoverage(coverage.capability, coverage.scope, { instances: [instance], complete: true, unavailable: 0 }));
  denied(() => registry.completeNativeGoogleRegistryCoverage(youtubeCoverage.capability, youtubeCoverage.scope, { instances: [instance], complete: true, unavailable: 0 }));
  const gmailObserved = registry.completeNativeGoogleRegistryCoverage(gmailCoverage.capability, gmailCoverage.scope, { instances: [instance], committedMainInstances: [instance], complete: true, unavailable: 0 });
  const youtubeObserved = registry.completeNativeGoogleRegistryCoverage(youtubeCoverage.capability, youtubeCoverage.scope, { instances: [], complete: true, unavailable: 0 });
  const observed = registry.combineNativeGoogleRegistryCoverageReceipts(coverage, { gmail: gmailObserved, youtube: youtubeObserved });
  check(registry.inspectNativeGoogleRegistryLegacyObservation(legacy).value.providerFields.component === "active", "Observation remains usable within its own lease after scan closes, without granting reads");
  check(registry.inspectNativeGoogleRegistryCoverageReceipt(observed).instances.length === 1, "Coverage receipt carries only typed reference metadata");
  denied(() => registry.combineNativeGoogleRegistryCoverageReceipts(coverage, { gmail: gmailObserved, youtube: youtubeObserved }));
  denied(() => registry.inspectNativeGoogleRegistryCoverageReceipt(structuredClone(observed)));
  console.log(`Native Google registry permits: ${checks} isolated checks passed.`);
} finally { assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true }); }
