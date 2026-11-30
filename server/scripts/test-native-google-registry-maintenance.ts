/** Actual encrypted stores and coordinator; no provider reads during maintenance. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { nativeGmailFixture, fixtureClient } from "./native-gmail-fixture.js";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { nativeGoogleSlotDigest, nativeGmailRegistryActiveFields } from "../src/connectors/native-google-registry.js";
import { nativeGmailSlotRegistryWriteReceipts } from "../src/connectors/native-gmail-store.js";
import { runNativeGoogleRegistryMaintenance } from "../src/connectors/native-google-registry-maintenance.js";

const fixture = await nativeGmailFixture(), paths = fixture.runtime.roots.projects[0];
let checks = 0, humanAllowed = true;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, env: fixture.env, now: fixture.options.now,
  vault: { root: paths.vault, env: fixture.env, now: fixture.options.now }, nativeRegistry: { gmailRoot: fixture.runtime.roots.attempts },
  registry: { projectId: fixtureClient.projectId, revision: 1, clientIds: [fixtureClient.clientId], legacyCoverage: "complete-managed" }, authorize: () => humanAllowed,
  mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (_actor, request, context) => {
    context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
  } } });
const options = { root: fixture.runtime.roots.attempts, env: fixture.env, now: fixture.options.now,
  registryProjects: fixture.runtime.roots.projects.map(row => ({ projectId: row.projectId, gateRoot: row.lifecycle })), forceCoverage: true };
const run = () => runNativeGoogleRegistryMaintenance(coordinator, options);
try {
  await coordinator.initialize();
  const empty = await run();
  check(empty.coverageReady && empty.unavailable === 0 && empty.visited === 0, "Actual empty native namespace attests immediately");
  const started = await fixture.runtime.start(fixture.ctx, { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: false } });
  await fixture.runtime.complete(fixture.ctx, { attemptId: started.attemptId, attemptVersion: started.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(started) });
  let installed = await fixture.store.read(fixture.ctx.tenantId);
  const slotPath = join(options.root, "gslot_" + nativeGoogleSlotDigest(fixture.ctx.tenantId) + ".json");
  check(installed.active?.registryInstance && installed.attempt?.registryInstance, "Real callback publishes separately indexed active and attempt instances");
  fixture.advance(5001);
  check((await run()).coverageReady, "Bounded driver inventories an actual installed connection");
  for (let count = 0; count < 6; count++) { await run(); fixture.advance(5001); }
  equal((await coordinator.nativeRegistryCleanupStatus()).pending, 0, "Earlier callback incarnations are fully drained before the starvation regression");
  const owner = { kind: "human" as const, actorId: fixture.ctx.userId, sessionId: fixture.ctx.authSessionId },
    authorizationFence = await coordinator.captureAuthorizationFence(owner, { tenantId: fixture.ctx.tenantId, clientId: fixtureClient.clientId }),
    replacement = await coordinator.prepareNativeGmailRegistryWrite(owner, installed.active!.binding, { providerFields: nativeGmailRegistryActiveFields(installed.active!),
      expectedSlotRevision: installed.revision, instanceId: randomBytes(32).toString("base64url"), authorizationFence });
  installed = await fixture.store.update(fixture.ctx.tenantId, { expectedRevision: installed.revision, registryWrites: [{ instance: replacement.instance, permit: replacement.permit }] }, draft => { draft.active!.registryInstance = replacement.instance; });
  for (const receipt of nativeGmailSlotRegistryWriteReceipts(installed)) await coordinator.acknowledgeNativeGmailRegistryWrite(receipt);
  fixture.advance(5001);
  equal((await coordinator.nativeRegistryCleanupStatus()).pending, 1, "Exactly the replaced active incarnation awaits cleanup before controlled legacy adoption");
  // Reproduce a pre-M8 authenticated snapshot rather than bypassing the normal writer.
  const legacy = structuredClone(installed); delete legacy.active!.registryInstance; delete legacy.attempt!.registryInstance;
  const envelope = JSON.parse((await readFile(slotPath)).toString()), iv = randomBytes(12),
    key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, legacy.revision, envelope.keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacy)), cipher.final()]);
  await writeFile(slotPath, JSON.stringify({ ...envelope, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
  const providerCalls = fixture.calls.length;
  humanAllowed = false; fixture.setLogin(false); fixture.setStableRole(null);
  for (let component = 0; component < 2; component++) {
    const migrated = await run();
    equal(migrated.adopted, 1, "Driver adopts exactly one authenticated installed legacy component per invocation: " + JSON.stringify(migrated));
    if (component === 0) check(migrated.visited === 2 && migrated.unavailable > 0, "A failed cleanup awaiting legacy adoption cannot starve the independent bounded migration opportunity");
    check(!migrated.coverageReady && migrated.waiting > 0, "Adoption requires a later fresh coverage inventory");
    equal((await coordinator.nativeRegistryCleanupStatus()).coverage, "unverified", "Successful adoption durably downgrades previous managed coverage until a full scan");
    fixture.advance(5001);
  }
  for (let count = 0; count < 4; count++) { await run(); fixture.advance(5001); }
  const migrated = await fixture.store.read(fixture.ctx.tenantId), normalized = structuredClone(migrated);
  normalized.revision = legacy.revision; delete normalized.active!.registryInstance; delete normalized.attempt!.registryInstance;
  equal(normalized, legacy, "Migration preserves all connection/callback generations and private provider metadata");
  check((await run()).coverageReady, "Fresh complete typed inventory restores managed coverage without a human session");
  const unknown = join(options.root, "unrecognized-private-entry.json"); await writeFile(unknown, "synthetic unknown data");
  const failed = await run();
  check(!failed.coverageReady && failed.unavailable > 0, "Unknown native namespace entry fails bounded coverage closed");
  const status = await coordinator.nativeRegistryCleanupStatus();
  check(status.coverage === "unverified" && !status.privacyComplete && status.runtimeRegistryCleanupRequired, "Failed scan durably invalidates previous coverage and cannot report complete privacy cleanup");
  equal(await readFile(unknown, "utf8"), "synthetic unknown data", "Unknown entry is preserved for repair");
  await unlink(unknown);
  check((await run()).coverageReady, "A later complete authenticated inventory can verify a repaired namespace");
  equal(fixture.calls.length, providerCalls, "All maintenance, migration, failure and repair checks perform zero provider calls");
  humanAllowed = true;
  const actor = { kind: "human" as const, actorId: fixture.ctx.userId, sessionId: fixture.ctx.authSessionId };
  await coordinator.disconnectMailbox(actor, migrated.active!.binding, Number(migrated.active!.mailbox.revision));
  humanAllowed = false; fixture.advance(5001);
  for (let count = 0; count < 4; count++) { await run(); fixture.advance(5001); }
  const cleaned = await fixture.store.read(fixture.ctx.tenantId);
  check(!cleaned.active && !cleaned.attempt, "Indexed local unlink is projected into exact native component cleanup without a login");
  equal(fixture.calls.length, providerCalls, "Registry cleanup never calls Google or sends mail");
  console.log(`Native Google registry maintenance: ${checks} passed`);
} finally { await fixture.close(); }
