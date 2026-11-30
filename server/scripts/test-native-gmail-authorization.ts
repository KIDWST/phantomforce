/** Actual encrypted stores and OAuth/OIDC/profile flows. Only provider transport
 * and current membership are synthetic; no production paths or live grants. */
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import fs, { access, readFile, writeFile, unlink } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { nativeGmailFixture, fixtureClient } from "./native-gmail-fixture.js";
import { createNativeGmailRuntime } from "../src/connectors/native-gmail-runtime.js";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { connectGoogleGrant, googleGrantBindingId, googleGrantDocumentPath, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { withGoogleProjectGate, issueGoogleGrantCapability } from "../src/connectors/google-grant-lifecycle-gate.js";
import { createGmailMailboxAccessPolicy, createGmailMailboxAuthorizer } from "../src/connectors/gmail-mailbox-access.js";
import { gmailMailboxFamilyId } from "../src/connectors/gmail-mailbox-cache.js";
import { gmailMailboxPolicyDocumentPath } from "../src/connectors/gmail-mailbox-policy-store.js";
import type { NativeGmailActive } from "../src/connectors/native-gmail-store.js";
import { runNativeGoogleRegistryMaintenance } from "../src/connectors/native-google-registry-maintenance.js";

type Fixture = Awaited<ReturnType<typeof nativeGmailFixture>>;
const startBody = { clientKey: fixtureClient.key, intent: "connect" as const, expectedConnectionVersion: 0,
  routing: { mode: "dedicated" as const }, autoSync: { enabled: false } };
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function equal(actual: unknown, expected: unknown, message: string) { assert.deepEqual(actual, expected, message); checks++; }
async function denied(work: Promise<unknown>, code?: string) {
  await assert.rejects(work, error => !code || (error as { code?: string }).code === code); checks++;
}
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
function decrypt(envelope: any, key: Buffer, aad: Buffer) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(aad); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8"));
}
async function oauthState(fixture: Fixture, authorizationUrl: string) {
  const state = new URL(authorizationUrl).searchParams.get("state")!, digest = sha(state);
  const raw = await readFile(join(fixture.runtime.roots.state, digest + ".json"), "utf8"), envelope = JSON.parse(raw);
  const key = createHash("sha256").update("phantomforce/google/oauth-state/v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  return { raw, record: decrypt(envelope, key, Buffer.from(JSON.stringify(["phantomforce.google-oauth-state", 1, digest, envelope.expiresAt, envelope.keyId]))) };
}
async function projectJournal(fixture: Fixture) {
  const path = join(fixture.runtime.roots.projects[0].lifecycle, "gproject_" + sha(JSON.stringify(fixtureClient.projectId)) + ".json");
  const envelope = JSON.parse(await readFile(path, "utf8"));
  const key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  return decrypt(envelope, key, Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, envelope.projectDigest, envelope.revision, envelope.keyId])));
}
function privateLeaves(fixture: Fixture, active: NativeGmailActive) {
  const paths = fixture.runtime.roots.projects[0], groupId = googleGrantRevokeGroupId(active.binding.identity);
  const familyId = gmailMailboxFamilyId({ tenantId: active.mailbox.tenantId, connectionId: active.id, principalId: active.mailbox.principalId, mailboxEmail: active.mailbox.mailboxEmail });
  return [googleGrantDocumentPath(active.binding.identity, { root: paths.vault }), join(paths.cache, familyId + ".json"),
    gmailMailboxPolicyDocumentPath({ projectId: active.projectId, groupId, groupEpoch: active.groupEpoch, binding: active.mailbox, epoch: active.epoch }, { root: paths.policies })];
}
async function exists(path: string) {
  try { await access(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
function binding(fixture: Fixture, authorizationId?: string): GoogleGrantBinding {
  return { tenantId: fixture.ctx.tenantId, identity: { projectId: fixtureClient.projectId, clientId: fixtureClient.clientId,
    principal: { issuer: "https://accounts.google.com", subject: "109876543210123456789" },
    ...(authorizationId ? { authorizationContext: { kind: "gmail_mailbox" as const, authorizationId } } : {}) },
    resourceType: "gmail_mailbox", resourceId: "109876543210123456789" };
}
async function finish(fixture: Fixture, start: Awaited<ReturnType<Fixture["runtime"]["start"]>>, version: number, runtime = fixture.runtime) {
  return runtime.complete(fixture.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: version, ...fixture.authorize(start) });
}
async function syncAll(fixture: Fixture, id: string, version: number) {
  for (let step = 0; step < 12; step++) { const result = await fixture.runtime.sync(fixture.ctx, id, { expectedConnectionVersion: version }); if (!result.sync.stage.pending) return; }
  throw new Error("Synthetic snapshot exceeded its bound");
}

// Seed a pre-update encrypted legacy snapshot without a production bypass. The
// raw vault primitive remains compatible with old credentials; the test-owned
// journal fixture records that already installed binding. All later actions run
// through real runtime authorization, state consumption and lifecycle gates.
async function seedLegacy(fixture: Fixture) {
  const start = await fixture.runtime.start(fixture.ctx, startBody), code = fixture.authorize(start);
  await fixture.runtime.cancelAttempt(fixture.ctx, start.attemptId, start.attemptVersion);
  const grant = binding(fixture), id = googleGrantBindingId(grant), groupId = googleGrantRevokeGroupId(grant.identity), paths = fixture.runtime.roots.projects[0];
  const coordinator = createGoogleGrantLifecycle({ root: paths.lifecycle, vault: { root: paths.vault, env: fixture.env }, env: fixture.env, now: fixture.options.now, nativeRegistry: { gmailRoot: fixture.runtime.roots.attempts },
    registry: { projectId: fixtureClient.projectId, revision: 1, clientIds: [fixtureClient.clientId], legacyCoverage: "complete-managed" },
    authorize: async ({ actor, action, tenantIds }) => {
      if (actor.kind !== "human") return false;
      const session = await fixture.loadCurrentSession(actor.sessionId);
      return Boolean(session && session.userId === actor.actorId && tenantIds.every(tenantId => session.memberships?.some(row => row.orgId === tenantId && (action === "read" || ["owner", "admin"].includes(row.role)))));
    },
    mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (actor, request, context) => {
      assert.equal(actor.kind, "human"); if (actor.kind !== "human") throw new Error("Unexpected fixture worker");
      const session = await fixture.loadCurrentSession(actor.sessionId); assert.ok(session);
      return createGmailMailboxAuthorizer({ ...session, orgId: fixture.ctx.tenantId, businessTenantId: fixture.ctx.tenantId },
        { loadCurrentSession: fixture.loadCurrentSession, loadPolicy: context.loadPolicy, assertLifecycle: context.assertLifecycle })(request);
    } },
  });
  await withGoogleProjectGate({ root: paths.lifecycle, projectId: fixtureClient.projectId }, async gate => {
    const number = code.code.split("_").at(-1)!;
    await connectGoogleGrant({ ...grant, capabilities: ["gmail.readonly"] }, { accessToken: "fixture_native_access_" + number, refreshToken: "fixture_native_refresh_" + number,
      scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"], expiresAt: new Date(fixture.options.now() + 3600000).toISOString() },
      { root: paths.vault, lifecycleRoot: paths.lifecycle, env: fixture.env, now: fixture.options.now, actor: fixture.ctx.userId, expectedCredentialRevision: 0, expectedBindingRevision: 0,
        capability: issueGoogleGrantCapability(gate, { groupId, epoch: 1, operation: "connect", resourceId: id, storageRoot: paths.vault }) });
    const raw = JSON.parse(await readFile(coordinator.journalPath, "utf8")), key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
    const aad = (revision: number) => Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, raw.projectDigest, revision, raw.keyId]));
    const document = decrypt(raw, key, aad(raw.revision)); equal(document.groups, [], "Legacy fixture starts from a real empty project journal");
    document.groups.push({ id: groupId, principal: grant.identity.principal, epoch: 1, inventoryRevision: 1, state: "active", pendingMutation: null,
      reconnect: null, localDisconnect: null, youtubeDisconnect: null, bindings: [{ binding: grant, capabilities: ["gmail.readonly"], state: "active", detachedAt: null }], resources: [], youtubeResources: [] });
    document.revision++; const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(document.revision));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]);
    await writeFile(coordinator.journalPath, JSON.stringify({ ...raw, revision: document.revision, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") }));
  });
  const actor = { kind: "human" as const, actorId: fixture.ctx.userId, sessionId: fixture.ctx.authSessionId }, box = { tenantId: fixture.ctx.tenantId, connectionId: id, principalId: grant.resourceId, mailboxEmail: "brand@example.test", revision: "1" };
  const epoch = "fixture-legacy-resource-epoch-123456", policy = createGmailMailboxAccessPolicy((await fixture.loadCurrentSession(fixture.ctx.authSessionId))!, box, { epoch });
  const installed = await coordinator.completeNativeInstall(actor, grant, box, { epoch, expectedCredentialRevision: 0, expectedBindingRevision: 0, policy });
  check(installed.installed, "Real coordinator installs the already accepted legacy snapshot cache and ACL");
  const slot = await fixture.store.read(fixture.ctx.tenantId);
  const legacySlot = structuredClone(slot); legacySlot.revision++; legacySlot.version = 1; legacySlot.attempt = null;
  legacySlot.active = { id, clientKey: fixtureClient.key, projectId: fixtureClient.projectId, binding: grant, mailbox: box, groupEpoch: 1, epoch,
    status: "connected", committedRevision: installed.cacheRevision!, committedAt: null, lastSyncedAt: null, lastErrorCode: null, autoSync: { enabled: false, approval: null } };
  // Captured pre-M8 slot, never introduced through the new ordinary write API.
  const slotPath = join(fixture.runtime.roots.attempts, "gslot_" + sha(JSON.stringify(["native-gmail-slot-tenant-v1", fixture.ctx.tenantId])) + ".json"), envelope = JSON.parse(await readFile(slotPath, "utf8"));
  const key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, legacySlot.revision, envelope.keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacySlot)), cipher.final()]);
  await writeFile(slotPath, JSON.stringify({ ...envelope, documentRevision: legacySlot.revision, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
  for (let tick = 0; tick < 4; tick++) {
    const registry = await runNativeGoogleRegistryMaintenance(coordinator, { root: fixture.runtime.roots.attempts, env: fixture.env, now: fixture.options.now,
      registryProjects: fixture.runtime.roots.projects.map(value => ({ projectId: value.projectId, gateRoot: value.lifecycle })), forceCoverage: true });
    if (registry.coverageReady && !registry.unavailable) break;
    if (tick === 3) throw new Error("Synthetic legacy registry migration exceeded its bound");
    fixture.advance(5001);
  }
  return grant;
}

const fixture = await nativeGmailFixture();
try {
  const start = await fixture.runtime.start(fixture.ctx, startBody), saved = (await fixture.store.read(fixture.ctx.tenantId)).attempt!;
  check(/^[A-Za-z0-9_-]{43}$/u.test(saved.authorizationId!), "Fresh native start persists a server-random authorization identity");
  const state = await oauthState(fixture, start.authorizationUrl);
  equal(state.record.authorizationId, saved.authorizationId, "Actual encrypted OAuth state binds the previously persisted attempt nonce");
  check(!state.raw.includes(saved.authorizationId!), "Pending authorization identity is encrypted at rest");
  const receipt = await finish(fixture, start, 0); check("received" in receipt && receipt.received, "Fresh exact sealed OAuth receipt reaches the actual lifecycle install");
  const active = (await fixture.store.read(fixture.ctx.tenantId)).active!;
  equal(active.binding.identity.authorizationContext, { kind: "gmail_mailbox", authorizationId: saved.authorizationId }, "Installed binding retains the exact attempt nonce");
  const firstPath = googleGrantDocumentPath(active.binding.identity, { root: fixture.runtime.roots.projects[0].vault }), oldEnvelope = await readFile(firstPath);
  await syncAll(fixture, active.id, 1); let messages = await fixture.runtime.messages(fixture.ctx, active.id);
  await fixture.runtime.triage(fixture.ctx, active.id, "m_1", { expectedConnectionVersion: 1, expectedCacheRevision: messages.cacheRevision, expectedItemVersion: 1, patch: { notes: "Preserve private nonce triage" } });
  await fixture.addDelegate(["read"]);
  const reconnect = await fixture.runtime.start(fixture.ctx, { ...startBody, intent: "reconnect", connectionId: active.id, expectedConnectionVersion: 1 });
  const reconnectAttempt = (await fixture.store.read(fixture.ctx.tenantId)).attempt!;
  equal(reconnectAttempt.authorizationId, saved.authorizationId, "Nonce reconnect pins the existing credential context");
  equal((await oauthState(fixture, reconnect.authorizationUrl)).record.authorizationId, saved.authorizationId, "Reconnect OAuth state pins that same nonce");
  const reconnected = await finish(fixture, reconnect, 1); check("received" in reconnected && reconnected.connectionId === active.id && reconnected.connectionVersion === 2, "Nonce reconnect preserves binding ID with positive CAS");
  messages = await fixture.runtime.messages(fixture.ctx, active.id);
  equal(messages.items.find(item => item.id === "m_1")?.triage.notes, "Preserve private nonce triage", "Reconnect keeps committed private triage");
  check((await fixture.runtime.list(fixture.delegateCtx)).mailboxes[0]?.readReady, "Reconnect keeps explicit delegates");
  const beforeDisconnect = fixture.calls.length;
  await fixture.runtime.disconnect(fixture.ctx, active.id, { expectedConnectionVersion: 2 });
  equal(fixture.calls.length, beforeDisconnect, "Full local unlink performs no provider operation");
  const fresh = await fixture.runtime.start(fixture.ctx, { ...startBody, expectedConnectionVersion: 3 }), freshAttempt = (await fixture.store.read(fixture.ctx.tenantId)).attempt!;
  check(freshAttempt.authorizationId !== saved.authorizationId, "Fully unlinked new authorization receives a different nonce");
  const newBinding = binding(fixture, freshAttempt.authorizationId), newPath = googleGrantDocumentPath(newBinding.identity, { root: fixture.runtime.roots.projects[0].vault });
  check(newPath !== firstPath && googleGrantBindingId(newBinding) !== active.id, "Fresh nonce selects new credential and connection paths");
  await writeFile(newPath, oldEnvelope);
  const callsBeforeReplay = fixture.calls.length;
  await denied(finish(fixture, fresh, 3));
  check(fixture.calls.length > callsBeforeReplay, "Old envelope rejection follows a fresh synthetic provider exchange, never a borrowed stored grant");
  check((await readFile(newPath)).equals(oldEnvelope), "Replayed valid old ciphertext is preserved and rejected at the new identity path");
  equal((await fixture.runtime.list(fixture.ctx)).mailboxes, [], "Old valid encrypted grant cannot reinstall or expose an unlinked mailbox");
  await unlink(newPath);
  const retry = await fixture.runtime.start(fixture.ctx, { ...startBody, expectedConnectionVersion: 3 });
  const freshReceipt = await finish(fixture, retry, 3);
  check("received" in freshReceipt && freshReceipt.connectionId !== active.id && freshReceipt.connectionVersion === 4, "Fresh authorization succeeds independently after old ciphertext is removed");
  if (!("connectionId" in freshReceipt)) throw new Error("Missing fresh fixture receipt");
  equal((await fixture.runtime.messages(fixture.ctx, freshReceipt.connectionId)).items, [], "New authorization inherits no old messages or triage");
  equal((await fixture.runtime.list(fixture.delegateCtx)).mailboxes, [], "New authorization inherits no old delegates");
} finally { await fixture.close(); }

for (const directCallback of [true, false]) {
  const legacyPending = await nativeGmailFixture();
  try {
    const start = await legacyPending.runtime.start(legacyPending.ctx, startBody), slot = await legacyPending.store.read(legacyPending.ctx.tenantId), callback = legacyPending.authorize(start);
    await legacyPending.store.update(legacyPending.ctx.tenantId, { expectedRevision: slot.revision }, draft => { delete draft.attempt!.authorizationId; });
    const before = legacyPending.calls.length;
    if (directCallback) {
      await denied(legacyPending.runtime.complete(legacyPending.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...callback }), "FRESH_AUTHORIZATION_REQUIRED");
      const status = await legacyPending.runtime.attemptStatus(legacyPending.ctx, start.attemptId, start.attemptVersion);
      check("errorCode" in status && status.errorCode === "FRESH_AUTHORIZATION_REQUIRED" && status.pending === false, "Legacy fresh callback becomes an honest terminal restart state");
    }
    const retry = await legacyPending.runtime.start(legacyPending.ctx, startBody), current = (await legacyPending.store.read(legacyPending.ctx.tenantId)).attempt!;
    check(retry.attemptVersion > start.attemptVersion && Boolean(current.authorizationId), "Legacy unconsumed pending authorization can restart with a fresh persisted nonce");
    equal(legacyPending.calls.length, before, "Legacy pending restart never consumes or exchanges the old code");
    check("received" in await finish(legacyPending, retry, 0), "Restarted authorization can complete without a failed callback loop");
  } finally { await legacyPending.close(); }
}

const legacy = await nativeGmailFixture();
try {
  const grant = await seedLegacy(legacy), id = googleGrantBindingId(grant);
  await syncAll(legacy, id, 1); const messages = await legacy.runtime.messages(legacy.ctx, id);
  await legacy.runtime.triage(legacy.ctx, id, "m_1", { expectedConnectionVersion: 1, expectedCacheRevision: messages.cacheRevision, expectedItemVersion: 1, patch: { notes: "Preserve legacy private triage" } });
  await legacy.addDelegate(["read"]);
  const reconnect = await legacy.runtime.start(legacy.ctx, { ...startBody, intent: "reconnect", connectionId: id, expectedConnectionVersion: 1 });
  check(!(await legacy.store.read(legacy.ctx.tenantId)).attempt!.authorizationId && !(await oauthState(legacy, reconnect.authorizationUrl)).record.authorizationId, "Installed legacy reconnect preserves undefined context and legacy OAuth state");
  const receipt = await finish(legacy, reconnect, 1);
  check("received" in receipt && receipt.connectionId === id && receipt.connectionVersion === 2, "Legacy installed positive-CAS reconnect remains supported");
  check(!(await legacy.store.read(legacy.ctx.tenantId)).active!.binding.identity.authorizationContext, "Successful legacy reconnect does not silently migrate identity");
  equal((await legacy.runtime.messages(legacy.ctx, id)).items.find(item => item.id === "m_1")?.triage.notes, "Preserve legacy private triage", "Legacy reconnect retains cache and triage");
  check((await legacy.runtime.list(legacy.delegateCtx)).mailboxes[0]?.readReady, "Legacy reconnect retains explicit delegates");
} finally { await legacy.close(); }

const omitted = await nativeGmailFixture();
let omittedRuntime: ReturnType<typeof createNativeGmailRuntime> | undefined;
try {
  const fetcher: typeof fetch = async (url, init) => {
    const response = await omitted.options.transport.fetcher(url, init);
    if (String(url) !== "https://oauth2.googleapis.com/token") return response;
    const payload = await response.json(); delete payload.refresh_token;
    const copy = new Response(JSON.stringify(payload), { status: response.status, headers: response.headers }); Object.defineProperty(copy, "url", { value: response.url }); return copy;
  };
  omittedRuntime = createNativeGmailRuntime({ ...omitted.options, transport: { fetcher } });
  const start = await omittedRuntime.start(omitted.ctx, startBody), receipt = await finish(omitted, start, 0, omittedRuntime);
  check("received" in receipt && receipt.received, "Exact sealed receipt preserves omitted refresh intent rather than converting it to null");
} finally { await omittedRuntime?.close(); await omitted.close(); }

const maintenance = await nativeGmailFixture();
try {
  const start = await maintenance.runtime.start(maintenance.ctx, startBody), callback = maintenance.authorize(start);
  const installed = await maintenance.runtime.complete(maintenance.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...callback });
  check("received" in installed, "Maintenance fixture starts from a real authorized native install");
  const retiring = (await maintenance.store.read(maintenance.ctx.tenantId)).active!;
  await syncAll(maintenance, retiring.id, 1);
  const peerCtx = { ...maintenance.ctx, tenantId: "gridiron-queens" }, peerStart = await maintenance.runtime.start(peerCtx, startBody);
  const peerReceipt = await maintenance.runtime.complete(peerCtx, { attemptId: peerStart.attemptId, attemptVersion: peerStart.attemptVersion, expectedConnectionVersion: 0,
    ...maintenance.authorize(peerStart, { subject: "209876543210123456789", email: "peer@example.test" }) });
  check("received" in peerReceipt, "A separately verified active workspace peer is installed in the same project");
  const peer = (await maintenance.store.read(peerCtx.tenantId)).active!;
  for (let step = 0; step < 12; step++) {
    const synced = await maintenance.runtime.sync(peerCtx, peer.id, { expectedConnectionVersion: 1 });
    if (!synced.sync.stage.pending) break;
    if (step === 11) throw new Error("Peer fixture snapshot exceeded its bound");
  }
  const peerMessages = await maintenance.runtime.messages(peerCtx, peer.id);
  await maintenance.runtime.triage(peerCtx, peer.id, "m_1", { expectedConnectionVersion: 1, expectedCacheRevision: peerMessages.cacheRevision, expectedItemVersion: 1, patch: { notes: "Active peer private notes remain" } });
  const peerBefore = await maintenance.runtime.messages(peerCtx, peer.id), retiredPaths = privateLeaves(maintenance, retiring), peerPaths = privateLeaves(maintenance, peer);
  const peerBytes = await Promise.all(peerPaths.map(path => readFile(path)));
  check(peerBefore.items.length === 17 && peerBefore.items.find(item => item.id === "m_1")?.triage.notes === "Active peer private notes remain", "Peer cache has real committed mail and triage before cleanup");
  const providerBefore = maintenance.calls.length;
  const disconnected = await maintenance.runtime.disconnect(maintenance.ctx, retiring.id, { expectedConnectionVersion: 1 });
  equal([disconnected.disconnected, disconnected.providerRevoked], [true, false], "Retirement starts with local-only disconnect");
  const unlinkedSlot = await maintenance.store.read(maintenance.ctx.tenantId), unlinkedText = JSON.stringify(unlinkedSlot);
  check(unlinkedSlot.active === null && unlinkedSlot.attempt === null && unlinkedSlot.version === 2, "Native disconnect clears only its installed slot and matching completed attempt before background retirement");
  check(!unlinkedText.includes(retiring.mailbox.mailboxEmail) && !unlinkedText.includes(retiring.binding.identity.principal.subject)
    && !unlinkedText.includes(retiring.binding.identity.authorizationContext!.authorizationId!), "Successful unlink removes terminal mailbox/principal/authorization locators from its native slot");
  await denied(maintenance.runtime.attemptStatus(maintenance.ctx, start.attemptId, start.attemptVersion), "NATIVE_GMAIL_ATTEMPT");
  await denied(maintenance.runtime.complete(maintenance.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...callback }), "NATIVE_GMAIL_ATTEMPT");
  await denied(maintenance.runtime.disconnect(maintenance.ctx, retiring.id, { expectedConnectionVersion: 1 }), "NATIVE_GMAIL_CONFLICT");
  equal((await maintenance.store.read(maintenance.ctx.tenantId)).version, 2, "Old status/callback/disconnect retries neither reinstall nor advance the cleared slot");
  check((await Promise.all(retiredPaths.map(exists))).every(Boolean), "Disconnect leaves three indexed empty encrypted tombstones for bounded retirement");
  maintenance.setLogin(false); maintenance.setStableRole(null);
  await denied(maintenance.runtime.list(maintenance.ctx), "NATIVE_GMAIL_ACCESS");
  let ticks = 0, previous = 3, progressed = false, finished = false;
  for (; ticks < 12; ticks++) {
    const report = await maintenance.runtime.runMaintenanceBatch({ limit: 5, budgetMs: 10000 });
    equal(report.unavailable, 0, "Bounded maintenance tick advances indexed cleanup without human authority");
    const remaining = (await Promise.all(retiredPaths.map(exists))).filter(Boolean).length;
    if (remaining < previous) progressed = true;
    previous = remaining;
    const journal = await projectJournal(maintenance);
    if (remaining === 0 && !journal.retirements.some((row: { bindingId: string }) => row.bindingId === retiring.id)) { finished = true; ticks++; break; }
  }
  check(finished && progressed && ticks > 1 && ticks <= 12, "Finite repeated maintenance ticks finish durable retirement rather than assuming one-call cleanup");
  const retiredArtifacts = retiredPaths.flatMap(path => [path, path + ".pending", path + ".lock"]);
  check(!(await Promise.all(retiredArtifacts.map(exists))).some(Boolean), "Retired indexed credential/cache/ACL and pending/lock artifacts are removed");
  const journal = await projectJournal(maintenance), journalText = JSON.stringify(journal);
  check(!journalText.includes(retiring.mailbox.mailboxEmail) && !journalText.includes(retiring.binding.identity.principal.subject)
    && !journalText.includes(retiring.binding.identity.authorizationContext!.authorizationId!), "Lifecycle journal compacts retired raw mailbox/principal/authorization locators");
  check(journal.groups.some((group: { bindings: Array<{ binding: GoogleGrantBinding }> }) => group.bindings.some(row => googleGrantBindingId(row.binding) === peer.id)), "Active peer remains indexed in the same project");
  equal(maintenance.calls.length, providerBefore, "Disconnect and all login-free retirement ticks make zero provider requests");
  const retiredSlotText = JSON.stringify(await maintenance.store.read(maintenance.ctx.tenantId));
  check(!retiredSlotText.includes(retiring.mailbox.mailboxEmail) && !retiredSlotText.includes(retiring.binding.identity.principal.subject), "Background retirement does not restore removed native slot locators");
  for (let index = 0; index < peerPaths.length; index++) equal(await readFile(peerPaths[index]), peerBytes[index], "Active peer credential/cache/ACL bytes remain unchanged");
  maintenance.setLogin(true); maintenance.setStableRole("owner");
  const peerAfter = await maintenance.runtime.messages(peerCtx, peer.id);
  equal([peerAfter.connectionVersion, peerAfter.cacheRevision, peerAfter.items], [peerBefore.connectionVersion, peerBefore.cacheRevision, peerBefore.items], "Active peer message bodies, triage, cache and connection versions survive retirement unchanged");
} finally { await maintenance.close(); }

const racingRecovery = await nativeGmailFixture();
try {
  const initial = await racingRecovery.runtime.start(racingRecovery.ctx, startBody);
  await finish(racingRecovery, initial, 0);
  const active = (await racingRecovery.store.read(racingRecovery.ctx.tenantId)).active!;
  const reconnect = await racingRecovery.runtime.start(racingRecovery.ctx, { ...startBody, intent: "reconnect", connectionId: active.id, expectedConnectionVersion: 1 });
  const vaultPath = privateLeaves(racingRecovery, active)[0], originalOpen = fs.open;
  let interrupted = false;
  // Simulate a process stopping after the real reconnect WAL but before its
  // first credential write. Also interrupt rollback's fingerprint read, leaving
  // the actual durable intent for the subsequent real recovery to reconcile.
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (String(args[0]) === vaultPath + ".pending" && args[1] === "wx") interrupted = true;
    if (interrupted && (String(args[0]) === vaultPath + ".pending" && args[1] === "wx" || String(args[0]) === vaultPath && args[1] === "r")) {
      throw Object.assign(new Error("Synthetic pre-credential reconnect interruption"), { code: "EACCES" });
    }
    return originalOpen(...args);
  }) as typeof fs.open;
  syncBuiltinESMExports();
  try { await denied(finish(racingRecovery, reconnect, 1), "EACCES"); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  const oldAttempt = (await racingRecovery.store.read(racingRecovery.ctx.tenantId)).attempt!;
  const groupId = googleGrantRevokeGroupId(active.binding.identity);
  check(oldAttempt.phase === "installing" && (await projectJournal(racingRecovery)).groups.some((group: any) => group.id === groupId && group.reconnect && group.pendingMutation?.kind === "reconnect"),
    "Fixture retains the actual installing attempt and authenticated pre-vault reconnect WAL");
  const slotPath = join(racingRecovery.runtime.roots.attempts, "gslot_" + sha(JSON.stringify(["native-gmail-slot-tenant-v1", racingRecovery.ctx.tenantId])) + ".json");
  let signalPaused!: () => void, releasePaused!: () => void, pauseOnce = true;
  const paused = new Promise<void>(resolve => { signalPaused = resolve; }), released = new Promise<void>(resolve => { releasePaused = resolve; });
  const originalLstat = fs.lstat;
  // Pause before capturing slot metadata, after the actual coordinator has
  // returned installed:false and released its project gate. This recreates a
  // slow store read without replacing a coordinator result or authorization.
  fs.lstat = (async (...args: Parameters<typeof fs.lstat>) => {
    if (pauseOnce && String(args[0]) === slotPath) {
      const group = (await projectJournal(racingRecovery)).groups.find((value: any) => value.id === groupId);
      if (group?.state === "active" && !group.reconnect && !group.pendingMutation) { pauseOnce = false; signalPaused(); await released; }
    }
    return originalLstat(...args);
  }) as typeof fs.lstat;
  syncBuiltinESMExports();
  const beforeRecovery = racingRecovery.calls.length;
  const recovery = racingRecovery.runtime.recoverAttempt(racingRecovery.ctx, reconnect.attemptId, reconnect.attemptVersion);
  void recovery.catch(() => undefined);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([paused, new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error("Synthetic recovery did not reach its bounded pause")), 5000); })]);
    clearTimeout(timeout);
    await racingRecovery.runtime.disconnect(racingRecovery.ctx, active.id, { expectedConnectionVersion: 1 });
    const fresh = await racingRecovery.runtime.start(racingRecovery.ctx, { ...startBody, expectedConnectionVersion: 2 });
    const savedFresh = await racingRecovery.store.read(racingRecovery.ctx.tenantId), slotBytes = await readFile(slotPath), freshState = await oauthState(racingRecovery, fresh.authorizationUrl);
    check(savedFresh.attempt!.version > oldAttempt.version && savedFresh.attempt!.authorizationId !== oldAttempt.authorizationId, "Concurrent unlink and new start create a newer independent attempt and nonce");
    releasePaused();
    await denied(recovery, "NATIVE_GMAIL_CONFLICT");
    equal(await racingRecovery.store.read(racingRecovery.ctx.tenantId), savedFresh, "Stale recovery failure cannot fail or clear the newer attempt/version/nonce");
    equal(await readFile(slotPath), slotBytes, "Stale recovery performs no encrypted slot write");
    equal((await oauthState(racingRecovery, fresh.authorizationUrl)).raw, freshState.raw, "Stale recovery preserves the new encrypted OAuth state bytes");
    equal(racingRecovery.calls.length, beforeRecovery, "Recovery, unlink and fresh start never exchange or replay a provider code");
  } finally {
    clearTimeout(timeout); releasePaused(); fs.lstat = originalLstat; syncBuiltinESMExports(); await recovery.catch(() => undefined);
  }
} finally { await racingRecovery.close(); }

console.log(`Native Gmail authorization: ${checks} checks passed (real encrypted stores, legacy/nonce reconnect and synthetic provider).`);
