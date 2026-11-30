import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGoogleGrantLifecycle } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantDocumentPath, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { verifyNativeYouTubeChannel } from "../src/connectors/native-youtube-channel.js";
import { YOUTUBE_ENDPOINTS, YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE } from "../src/connectors/native-youtube-transport.js";
import { nativeYouTubeAuthorizationFixture, nativeYouTubeRefreshFixture } from "./native-youtube-authorization-fixture.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";

// Real encrypted stores, consumed OAuth state, RSA OIDC exchange and actual
// refresh/channel proof paths. Every provider response is synthetic.
const root = await mkdtemp(join(tmpdir(), "pf-youtube-acceptance-"));
let clock = Date.parse("2026-11-29T22:00:00Z"), checks = 0;
const ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (a: unknown, b: unknown, message?: string) => { assert.deepEqual(a, b, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => typeof (error as { code?: string }).code === "string" && (!code || (error as { code?: string }).code === code)); checks++; }
const projectId = "fixture-acceptance", clientId = "fixture-acceptance.apps.googleusercontent.com", actor = { kind: "human" as const, actorId: "fixture-owner", sessionId: "fixture-session-1234567890123456789" },
  env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-acceptance-master-only-never-production-1234", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-key" },
  config = { root: join(root, "journal"), env, now: () => clock, vault: { root: join(root, "vault"), env, now: () => clock },
    registry: { projectId, clientIds: [clientId], revision: 1, legacyCoverage: "complete-managed" as const }, youtube: { root: join(root, "cache") }, authorize: () => true },
  coordinator = createGoogleGrantLifecycle(config), random = () => randomBytes(32).toString("base64url");
function binding(tenantId = "hot-flash-docs", channelId = "UC" + "a".repeat(22), authorizationId = random()): GoogleGrantBinding {
  return { tenantId, resourceType: "youtube_channel", resourceId: channelId, identity: { projectId, clientId, principal: { issuer: "https://accounts.google.com", subject: "fixture-principal" }, authorizationContext: { kind: "youtube_channel", channelId, authorizationId } } };
}
async function authorization(value: GoogleGrantBinding, recordId = random(), refresh = true) {
  const authorizationFence = await coordinator.captureAuthorizationFence(actor, { tenantId: value.tenantId, clientId }), current = await coordinator.inspectBinding(actor, value),
    result = await nativeYouTubeAuthorizationFixture({ binding: value, actor, recordId, authorizationFence, now: clock, root: join(root, "oauth"), tokens: {
      accessToken: "fixture-access-" + recordId, ...(refresh ? { refreshToken: "fixture-refresh-" + recordId } : {}), expiresAt: new Date(clock + 3600000).toISOString(), scopes: ["openid", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE] } });
  const channelProof = await verifyNativeYouTubeChannel({ ...result.tokens, identity: value.identity, credentialRevision: current.credentialRevision + 1 }, value.resourceId, { now: () => clock, fetcher: (async raw => {
    const url = String(raw), response = new Response(JSON.stringify(url === YOUTUBE_ENDPOINTS.userinfo ? { sub: value.identity.principal.subject } : { items: [{ id: value.resourceId, snippet: { title: "Fixture", description: "Fixture" } }] })); Object.defineProperty(response, "url", { value: url }); return response;
  }) as typeof fetch });
  const expected = { credentialRevision: current.credentialRevision, bindingRevision: current.bindingRevision, authorizationFence, channelProof, authorizationReceipt: result.authorizationReceipt, authorizationAttemptVersion: result.authorizationAttemptVersion, recordId };
  return { result, expected, channelProof, context: { recordId, authorizationAttemptVersion: result.authorizationAttemptVersion } };
}
try {
  await coordinator.initialize();
  const absentRefresh = binding(), bad = await authorization(absentRefresh, random(), false);
  await rejects(coordinator.connect(actor, { ...absentRefresh, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, bad.result.tokens, bad.expected));
  equal((await coordinator.inspectBinding(actor, absentRefresh)).state, "not_connected", "Missing offline refresh token never installs a credential");

  const first = binding(), auth = await authorization(first);
  const connected = await coordinator.connect(actor, { ...first, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, auth.result.tokens, auth.expected),
    box = { tenantId: first.tenantId, connectionId: googleGrantBindingId(first), principalId: first.identity.principal.subject, channelId: first.resourceId, revision: String(connected.bindingRevision) }, epoch = random();
  await rejects(coordinator.completeYouTubeInstall(actor, first, box, { ...auth.context, epoch, expectedCredentialRevision: connected.credentialRevision, expectedBindingRevision: connected.bindingRevision, channelProof: auth.channelProof }), "GOOGLE_LIFECYCLE_CONFLICT");
  ok((await coordinator.youtubeAuthorizationStatus(actor, first, auth.context)).requiresRefresh, "OAuth and selected-channel proof alone do not produce read readiness");
  const credentialBefore = await readFile(googleGrantDocumentPath(first.identity, config.vault));
  const duplicateRecord = binding(), duplicateAuth = await authorization(duplicateRecord);
  await rejects(coordinator.connect(actor, { ...duplicateRecord, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, duplicateAuth.result.tokens, duplicateAuth.expected), "GOOGLE_LIFECYCLE_CONFLICT");
  equal(await readFile(googleGrantDocumentPath(first.identity, config.vault)), credentialBefore, "Concurrent second record cannot reserve the same tenant/channel or alter its accepted peer");
  const reusedNamespace = { ...first, tenantId: "gridiron-queens" }, reuseAuth = await authorization(reusedNamespace);
  await rejects(coordinator.connect(actor, { ...reusedNamespace, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, reuseAuth.result.tokens, reuseAuth.expected), "GOOGLE_LIFECYCLE_CONFLICT");
  equal(await readFile(googleGrantDocumentPath(first.identity, config.vault)), credentialBefore, "Another workspace cannot overwrite an active native credential namespace");
  const refreshed = await nativeYouTubeRefreshFixture(coordinator, actor, first, auth.context, clock);
  equal(refreshed.credentialRevision, connected.credentialRevision + 1, "Actual refresh proof advances exactly the accepted credential revision");
  await rejects(coordinator.completeYouTubeInstall(actor, first, box, { ...auth.context, recordId: random(), epoch, expectedCredentialRevision: refreshed.credentialRevision, expectedBindingRevision: refreshed.bindingRevision, channelProof: refreshed.channelProof }), "GOOGLE_LIFECYCLE_CONFLICT");
  await rejects(coordinator.completeYouTubeInstall(actor, first, box, { ...auth.context, epoch, expectedCredentialRevision: refreshed.credentialRevision, expectedBindingRevision: refreshed.bindingRevision, channelProof: structuredClone(refreshed.channelProof) }), "YOUTUBE_PROOF_REQUIRED");
  const installed = await coordinator.completeYouTubeInstall(actor, first, box, { ...auth.context, epoch, expectedCredentialRevision: refreshed.credentialRevision, expectedBindingRevision: refreshed.bindingRevision, channelProof: refreshed.channelProof });
  ok(installed.installed, "Only exact accepted authorization plus actual current refresh proof installs the encrypted cache");
  await rejects(coordinator.refresh(actor, first, { accessToken: "arbitrary-replacement", expiresAt: new Date(clock + 3600000).toISOString(), scopes: refreshed.tokens.scopes }, { credentialRevision: refreshed.credentialRevision, bindingRevision: refreshed.bindingRevision, groupEpoch: connected.groupEpoch, authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId: first.tenantId, clientId }) }), "GOOGLE_LIFECYCLE_INPUT");
  const before = await coordinator.youtubeMetadata(actor, first); clock -= 1;
  await rejects(coordinator.youtubeMetadata(actor, first), "GOOGLE_LIFECYCLE_BLOCKED"); clock += 1;
  equal((await coordinator.youtubeMetadata(actor, first)).cacheRevision, before.cacheRevision, "A future verification timestamp denies access without rewriting cached data");
  const beforeReplay = await readFile(googleGrantDocumentPath(first.identity, config.vault));
  await rejects(coordinator.acceptYouTubeRefresh(actor, first, { ...auth.context, authorizationFence: await coordinator.captureAuthorizationFence(actor, { tenantId: first.tenantId, clientId }), credentialRevision: refreshed.credentialRevision, bindingRevision: refreshed.bindingRevision, groupEpoch: connected.groupEpoch, tokens: refreshed.tokens, channelProof: refreshed.channelProof, refreshProof: refreshed.refreshProof }), "YOUTUBE_PROOF_REQUIRED");
  equal(await readFile(googleGrantDocumentPath(first.identity, config.vault)), beforeReplay, "A prior successful refresh proof cannot rewrite the next credential generation");
  const compensated = await coordinator.compensateYouTubeAuthorization(actor, first, { ...auth.context, expectedBindingRevision: connected.bindingRevision });
  ok(compensated.compensated, "Explicit prepublication compensation detaches only its accepted target");
  const afterCompensation = binding(), replacement = await authorization(afterCompensation);
  const replacementGrant = await coordinator.connect(actor, { ...afterCompensation, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, replacement.result.tokens, replacement.expected);
  ok(replacementGrant.bindingRevision === 1, "Exact compensation releases the channel reservation for fresh consent and a new record");

} finally { await rm(root, { recursive: true, force: true }); }

// A completed MAIN publication is stronger evidence than an expired pending
// authorization. Recovery after downtime must neither repeat code exchange nor
// discard already committed, independently verified channel data.
const fixture = await nativeYouTubeRuntimeFixture();
try {
  const { runtime, ctx, client } = fixture, start = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 }), code = fixture.authorize(start), originalRename = fs.rename;
  let published = false, fault = false;
  fs.rename = (async (...args: Parameters<typeof fs.rename>) => {
    if (published && !fault && /gproject_[a-f0-9]{64}\.json$/u.test(String(args[1]))) { fault = true; throw Object.assign(new Error("Synthetic publication ACK interruption"), { code: "EACCES" }); }
    const result = await originalRename(...args);
    if (/yslot_[a-f0-9]{64}\.json$/u.test(String(args[1]))) { const current = (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === start.recordId); if (current?.active && current.attempt?.phase === "completed") published = true; }
    return result;
  }) as typeof fs.rename; syncBuiltinESMExports();
  try { await assert.rejects(runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code })); checks++; }
  finally { fs.rename = originalRename; syncBuiltinESMExports(); }
  ok(fault && published, "Actual committed active MAIN precedes the injected coordinator ACK failure");
  const calls = fixture.calls.length; fixture.advance(25 * 3600000);
  const recovered = await runtime.recoverAttempt(ctx, start.recordId, start.attemptId, start.attemptVersion);
  ok("received" in recovered && recovered.received, "Authenticated committed MAIN finalizes its accepted publication after the authorization retry deadline");
  equal(fixture.calls.length, calls, "Late publication recovery performs no authorization exchange or provider refresh");
  equal((await runtime.list(ctx)).records.filter(row => row.recordId === start.recordId && row.readReady).length, 1, "Recovered published connection remains ready within its verified-data retention deadline");
  const siblingStart = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
  await runtime.complete(ctx, { recordId: siblingStart.recordId, attemptId: siblingStart.attemptId, attemptVersion: siblingStart.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(siblingStart, { channelId: "UC" + "b".repeat(22) }) });
  const slot = await fixture.store.read(ctx.tenantId), active = slot.records.find(row => row.recordId === start.recordId)!.active!, sibling = slot.records.find(row => row.recordId === siblingStart.recordId)!.active!, paths = runtime.roots.projects[0],
    human = { kind: "human" as const, actorId: ctx.userId, sessionId: ctx.authSessionId }, lifecycle = createGoogleGrantLifecycle({ root: paths.lifecycle, env: fixture.env, now: fixture.options.now, vault: { root: paths.vault, env: fixture.env, now: fixture.options.now },
      youtube: { root: paths.youtube }, nativeRegistry: { gmailRoot: runtime.roots.attempts }, registry: { projectId: client.projectId, clientIds: [client.clientId], revision: 1, legacyCoverage: "complete-managed" }, authorize: ({ actor }) => actor.kind === "human" && actor.actorId === ctx.userId });
  const source = await lifecycle.loadYouTubeVerificationGrant(human, active.binding, { recordId: start.recordId, authorizationAttemptVersion: start.attemptVersion }),
    stale = { recordId: start.recordId, authorizationAttemptVersion: start.attemptVersion, credentialRevision: source.credentialRevision, bindingRevision: source.bindingRevision, groupEpoch: source.groupEpoch, authorizationFence: source.authorizationFence, reason: "permanent" as const };
  const renewed = await nativeYouTubeRefreshFixture(lifecycle, human, active.binding, { recordId: start.recordId, authorizationAttemptVersion: start.attemptVersion }, fixture.options.now());
  await rejects(lifecycle.recordYouTubeVerificationLoss(human, active.binding, stale), "GOOGLE_LIFECYCLE_CONFLICT");
  ok(!(await lifecycle.youtubeAuthorizationStatus(human, active.binding, { recordId: start.recordId })).verificationLost, "An older failed verification cannot disable a newer successfully refreshed credential");
  const failure = { ...stale, credentialRevision: renewed.credentialRevision }, peerBefore = await readFile(googleGrantDocumentPath(sibling.binding.identity, { root: paths.vault }));
  await rejects(lifecycle.recordYouTubeVerificationLoss({ ...human, actorId: "fixture-member" }, active.binding, failure), "GOOGLE_LIFECYCLE_AUTHORITY");
  const loss = await lifecycle.recordYouTubeVerificationLoss(human, active.binding, failure);
  ok(loss.recorded && loss.verificationLost && loss.retireAt === fixture.options.now() + 86400_000, "Exact current manager/source records permanent manual loss with a bounded reconnect grace");
  await rejects(lifecycle.youtubeMetadata(human, active.binding), "GOOGLE_LIFECYCLE_BLOCKED");
  equal(await readFile(googleGrantDocumentPath(sibling.binding.identity, { root: paths.vault })), peerBefore, "Manual loss never revokes or rewrites a sibling channel grant");
  ok((await lifecycle.youtubeMetadata(human, sibling.binding)).familyId, "An independently authorized sibling remains readable after exact manual verification loss");
  fixture.advance(3600000);
  const retry = await lifecycle.recordYouTubeVerificationLoss(human, active.binding, failure);
  equal([retry.lostAt, retry.retireAt], [loss.lostAt, loss.retireAt], "Repeated loss receipts cannot extend the first failure's reconnect grace");
  const thirdStart = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
  await runtime.complete(ctx, { recordId: thirdStart.recordId, attemptId: thirdStart.attemptId, attemptVersion: thirdStart.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(thirdStart, { channelId: "UC" + "c".repeat(22) }) });
  const third = (await fixture.store.read(ctx.tenantId)).records.find(row => row.recordId === thirdStart.recordId)!.active!, thirdBytes = await readFile(googleGrantDocumentPath(third.binding.identity, { root: paths.vault })),
    originalBytes = await readFile(googleGrantDocumentPath(active.binding.identity, { root: paths.vault }));
  // Authenticated pre-M9 shape: an indexed installed resource without the
  // additive verification record. There is no production/test bypass issuer.
  const envelope = JSON.parse(await readFile(lifecycle.journalPath, "utf8")), key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(fixture.env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")),
    aad = Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, envelope.projectDigest, envelope.revision, envelope.keyId]));
  decipher.setAAD(aad); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  const legacy = JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString());
  for (const group of legacy.groups) group.youtubeAuthorizations = group.youtubeAuthorizations.filter((row: { bindingId: string }) => row.bindingId !== googleGrantBindingId(sibling.binding));
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacy)), cipher.final()]);
  await writeFile(lifecycle.journalPath, JSON.stringify({ ...envelope, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") }));
  await rejects(lifecycle.youtubeMetadata(human, sibling.binding), "GOOGLE_LIFECYCLE_BLOCKED");
  const legacyStatus = await lifecycle.nativeRegistryCleanupStatus(); ok(legacyStatus.unverifiedYouTubeRequiresCleanup && !legacyStatus.privacyComplete, "Known unverified legacy metadata remains explicit cleanup work rather than false privacy completion");
  ok((await lifecycle.youtubeMetadata(human, third.binding)).familyId, "Missing legacy verification never blocks an independently verified channel");
  const unknownPath = join(paths.youtube, "unrecognized-fixture-artifact.json"), unknown = "Unknown data is never inferred or erased";
  await writeFile(unknownPath, unknown); await rejects(lifecycle.runGoogleRetirementBatch({ limit: 1 }), "GOOGLE_LIFECYCLE_COVERAGE");
  equal(await readFile(unknownPath, "utf8"), unknown, "Legacy cleanup preserves unknown artifacts and fails closed"); await unlink(unknownPath);
  const retired = await lifecycle.runGoogleRetirementBatch({ limit: 1 });
  equal(retired.unavailable, 0, "Typed metadata-only legacy retirement accepts only its authenticated indexed target");
  equal((await lifecycle.inspectBinding(human, sibling.binding)).state, "not_connected", "Unverified legacy connection is locally detached without fabricated deadline or Google revocation");
  equal(await readFile(googleGrantDocumentPath(active.binding.identity, { root: paths.vault })), originalBytes, "Legacy retirement preserves another grant's exact encrypted bytes");
  equal(await readFile(googleGrantDocumentPath(third.binding.identity, { root: paths.vault })), thirdBytes, "Legacy retirement preserves verified sibling token bytes");
  ok((await lifecycle.youtubeMetadata(human, third.binding)).familyId, "Verified sibling remains readable after exact legacy retirement");
} finally { await fixture.close(); }
console.log(JSON.stringify({ ok: true, checks, actualStores: true, actualConsumedAuthorization: true, actualRefreshProof: true, syntheticTransportOnly: true }));
