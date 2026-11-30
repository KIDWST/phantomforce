import assert from "node:assert/strict";
import { createHash, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, writeFile, mkdir, rm, unlink, rename, rmdir, lstat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle, type GoogleLifecycleActor, type GoogleLifecycleOptions } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantRevokeGroupId, googleGrantDocumentPath, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { nativeGooglePrivateRoots } from "../src/connectors/native-gmail-paths.js";
import { readNativeGoogleStartupPlan } from "../src/connectors/native-google-startup.js";
import { verifyNativeYouTubeChannel } from "../src/connectors/native-youtube-channel.js";
import { readNativeYouTubeComments, type NativeYouTubeInboxBinding } from "../src/connectors/native-youtube-comments.js";
import { YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE, YOUTUBE_ENDPOINTS } from "../src/connectors/native-youtube-transport.js";
import { youtubeWorkspaceCachePath, type YouTubeWorkspaceCacheRequest } from "../src/connectors/youtube-workspace-cache.js";
import { gmailMailboxFamilyId } from "../src/connectors/gmail-mailbox-cache.js";
import { withGmailSyncWorkerAuthority } from "../src/connectors/gmail-runtime-authority.js";
import { withGoogleProjectGate, googleProjectGatePath } from "../src/connectors/google-grant-lifecycle-gate.js";
import { nativeYouTubeAuthorizationFixture, nativeYouTubeRefreshFixture } from "./native-youtube-authorization-fixture.js";

// Actual encrypted native stores/gates, synthetic verified Google endpoints and
// injected current-role sources only. No live accounts/provider/config I/O.
const childMode = process.argv[2] === "--pending-crash" ? process.argv[4] : null;
const temporary = childMode ? resolve(process.argv[3]) : await mkdtemp(join(tmpdir(), "pf-youtube-lifecycle-"));
let clock = childMode ? Number(process.argv[5]) : Date.parse("2026-11-29T18:00:00Z");
const projectId = "fixture-youtube-project", clientA = "fixture-alpha.apps.googleusercontent.com", clientB = "fixture-beta.apps.googleusercontent.com";
const principal = { issuer: "https://accounts.google.com" as const, subject: "fixture-native-google-principal" };
const owner = { kind: "human" as const, actorId: "fixture-owner", sessionId: "fixture-owner-session-1234567890" }, member = { ...owner, actorId: "fixture-member", sessionId: "fixture-member-session-1234567890" };
const scopes = ["openid", "https://www.googleapis.com/auth/gmail.readonly", YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE];
const clients = [clientA, clientB].map((clientId, index) => ({ key: "client-" + index, projectId, clientId, clientSecret: "fixture-secret-never-live",
  redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox", "youtube-inbox"] }));
const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: join(temporary, "private"), PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-youtube-native-master-32-characters-DO-NOT-USE",
  PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1", PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify(clients), PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: "complete-managed" };
const paths = nativeGooglePrivateRoots(env).projects[0];
const allowed = new Set(["hot-flash-docs", "gridiron-queens", "chicagoshots"]);
let denyTriage = false, failRecoveryAfterRevision = 0, failurePath = "", workerAccepted = false, trapDisconnectJournal = false;
const config: GoogleLifecycleOptions = { root: paths.lifecycle, vault: { root: paths.vault, env, now: () => clock }, env, now: () => clock,
  registry: { projectId, revision: 1, clientIds: [clientA, clientB], legacyCoverage: "complete-managed" }, remoteTimeoutMs: 30,
  authorize: ({ actor, action, tenantIds }) => actor.kind === "human" && [owner.actorId, member.actorId].includes(actor.actorId)
    && (action === "read" || actor.actorId === owner.actorId) && tenantIds.every(tenant => allowed.has(tenant)),
  mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (actor, request, context) => {
    context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
  } },
  youtube: { root: paths.youtube, authorize: async (_actor, request) => {
    if (childMode && request.operation === (childMode === "purge" ? "purge" : childMode === "stage" ? "sync" : "triage")) {
      try { if ((await lstat(youtubeWorkspaceCachePath(request.resource, paths.youtube) + ".pending")).isFile()) process.exit(73); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    if (request.operation === "triage" && denyTriage) throw new Error("fixture-denied");
    if (request.operation === "recover" && failRecoveryAfterRevision && failurePath) {
      let sealed: { revision: number } | null = null; try { sealed = JSON.parse(await readFile(failurePath, "utf8")); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (sealed && sealed.revision >= failRecoveryAfterRevision) throw new Error("fixture-lost-after-leaf");
    }
    if (request.operation === "purge" && trapDisconnectJournal) { trapDisconnectJournal = false; await rename(lifecycle.journalPath, lifecycle.journalPath + ".fixture-accepted"); await mkdir(lifecycle.journalPath); }
    return { ...request, authorityRevision: "fixture-current-roles" };
  } },
};
const lifecycle = createGoogleGrantLifecycle(config);
const channelA = "UCabcdefghijklmnopqrstuv", channelB = "UCABCDEFGHIJKLMNOPQRSTUV", channelC = "UC0123456789012345678901", channelD = "UCzyxwvutsrqponmlkjihgfe";
const grantBinding = (tenantId: string, clientId: string, channelId: string, subject = principal.subject): GoogleGrantBinding => ({ tenantId,
  identity: { projectId, clientId, principal: { ...principal, subject }, authorizationContext: { kind: "youtube_channel", channelId, authorizationId: randomBytes(32).toString("base64url") } }, resourceType: "youtube_channel", resourceId: channelId });
const yt1: GoogleGrantBinding = childMode ? JSON.parse(process.argv[6]) : grantBinding("hot-flash-docs", clientA, channelA), yt2 = grantBinding("gridiron-queens", clientB, channelB), yt3 = grantBinding("chicagoshots", clientA, channelC),
  otherPrincipal = grantBinding("chicagoshots", clientB, channelD, "fixture-other-google-principal");
const gm: GoogleGrantBinding = { tenantId: yt1.tenantId, identity: { projectId, clientId: clientA, principal, authorizationContext: { kind: "gmail_mailbox", authorizationId: randomBytes(32).toString("base64url") } }, resourceType: "gmail_mailbox", resourceId: principal.subject };
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, (error: unknown) => {
  const value = error as { code?: string; message?: string }; return typeof value.code === "string" && (!code || value.code === code)
    && !/fixture-access|fixture-refresh|private-note/u.test(value.message || ""); }); checks++; }
const token = (suffix: string) => ({ accessToken: "fixture-access-" + suffix, refreshToken: "fixture-refresh-" + suffix, expiresAt: new Date(clock + 3_600_000).toISOString(), scopes: [...scopes] });
function response(url: string, body: unknown) { const result = new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }); Object.defineProperty(result, "url", { value: url }); return result; }
function verifier(binding: GoogleGrantBinding): typeof fetch {
  return (async value => { const url = String(value); return response(url, url === YOUTUBE_ENDPOINTS.userinfo ? { sub: binding.identity.principal.subject }
    : { items: [{ id: binding.resourceId, snippet: { title: "Fixture channel", description: "Fixture description" } }] }); }) as typeof fetch;
}
type Installed = { binding: GoogleGrantBinding; box: NativeYouTubeInboxBinding; familyId: string; epoch: string; cacheRevision: number; recordId: string; authorizationAttemptVersion: number };
async function install(binding: GoogleGrantBinding, suffix: string, target = lifecycle): Promise<Installed> {
  const status = await target.inspectBinding(owner, binding), authorizationFence = await target.captureAuthorizationFence(owner, { tenantId: binding.tenantId, clientId: binding.identity.clientId });
  const authorization = await nativeYouTubeAuthorizationFixture({ binding, actor: owner, authorizationFence, root: join(temporary, "authorization-fixtures"), now: clock, tokens: token(suffix) });
  const tokens = authorization.tokens, channelProof = await verifyNativeYouTubeChannel({ ...tokens, identity: binding.identity, credentialRevision: status.credentialRevision + 1 }, binding.resourceId,
    { fetcher: verifier(binding), now: () => clock });
  const connected = await target.connect(owner, { ...binding, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, tokens,
    { credentialRevision: status.credentialRevision, bindingRevision: status.bindingRevision, authorizationFence, channelProof,
      authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion, recordId: authorization.recordId });
  const context = { recordId: authorization.recordId!, authorizationAttemptVersion: authorization.authorizationAttemptVersion }, refreshed = await nativeYouTubeRefreshFixture(target, owner, binding, context, clock);
  const box = { tenantId: binding.tenantId, connectionId: googleGrantBindingId(binding), principalId: binding.identity.principal.subject, channelId: binding.resourceId, revision: String(connected.bindingRevision) },
    epoch = "fixture_youtube_epoch_" + suffix;
  const installed = await target.completeYouTubeInstall(owner, binding, box, { ...context, epoch, channelProof: refreshed.channelProof, expectedCredentialRevision: refreshed.credentialRevision, expectedBindingRevision: refreshed.bindingRevision });
  check(installed.installed && installed.cacheRevision === 1, "Actual native vault and encrypted cache install under verified channel proof");
  return { binding, box, familyId: installed.familyId!, epoch, cacheRevision: installed.cacheRevision!, ...context };
}
async function journalSnapshot() {
  const envelope = JSON.parse(await readFile(lifecycle.journalPath, "utf8")), key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, envelope.projectDigest, envelope.revision, env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString());
}
async function failedFreshInstall(binding: GoogleGrantBinding, preservePeer: boolean) {
  const authorizationFence = await lifecycle.captureAuthorizationFence(owner, { tenantId: binding.tenantId, clientId: binding.identity.clientId });
  const authorization = await nativeYouTubeAuthorizationFixture({ binding, actor: owner, authorizationFence, root: join(temporary, "authorization-fixtures"), now: clock, tokens: token("pre-vault-failure") });
  const channelProof = await verifyNativeYouTubeChannel({ ...authorization.tokens, identity: binding.identity, credentialRevision: 1 }, binding.resourceId, { fetcher: verifier(binding), now: () => clock });
  const originalOpen = fs.open, pending = googleGrantDocumentPath(binding.identity, config.vault) + ".pending";
  fs.open = (async (...args: Parameters<typeof fs.open>) => { if (String(args[0]) === pending && args[1] === "wx") throw Object.assign(new Error("fixture pre-vault failure"), { code: "EACCES" }); return originalOpen(...args); }) as typeof fs.open;
  syncBuiltinESMExports();
  try { await rejects(lifecycle.connect(owner, { ...binding, capabilities: ["youtube.readonly", "youtube.analytics.readonly"] }, authorization.tokens,
    { credentialRevision: 0, bindingRevision: 0, authorizationFence, channelProof, authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion, recordId: authorization.recordId })); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  check((await journalSnapshot()).groups.some((group: any) => group.pendingMutation?.kind === "connect" && group.bindings.some((row: any) => googleGrantBindingId(row.binding) === googleGrantBindingId(binding))), "Actual pre-vault fault occurs after authenticated YouTube connect WAL");
  const result = await lifecycle.recoverYouTubeAuthorization(owner, binding, { recordId: authorization.recordId!, authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  check(!result.recovered && result.requiresFreshAuthorization, "Unstored YouTube recovery requires fresh authorization without replaying code");
  const snapshot = await journalSnapshot(), group = snapshot.groups.find((value: any) => value.id === googleGrantRevokeGroupId(binding.identity));
  check(!snapshot.groups.flatMap((value: any) => value.bindings).some((row: any) => googleGrantBindingId(row.binding) === googleGrantBindingId(binding)), "Failed YouTube binding is removed rather than left falsely active");
  check(preservePeer ? group?.principal?.subject === binding.identity.principal.subject && group.bindings.some((row: any) => googleGrantBindingId(row.binding) === googleGrantBindingId(gm))
    : !JSON.stringify(snapshot).includes(binding.identity.principal.subject), preservePeer ? "Rollback preserves the real shared Gmail principal and binding" : "An empty failed YouTube group cannot retain its raw Google principal");
}
if (childMode) {
  const metadata = await lifecycle.youtubeMetadata(owner, yt1), cached = await lifecycle.readYouTube(owner, yt1, metadata.familyId);
  if (childMode === "purge") await lifecycle.disconnectYouTube(owner, yt1, 1);
  else if (childMode !== "stage") await lifecycle.patchYouTubeTriage(owner, yt1, metadata.familyId, { expectedRevision: metadata.cacheRevision,
    itemId: cached.comments[0].comment.id, expectedItemVersion: cached.comments[0].version, patch: { notes: "ORPHAN_PRIVATE_TRIAGE_NOTE" } });
  else {
    const original = cached.comments[0].comment, id = "uncommitted-stage-top";
    await lifecycle.stageYouTubeComments(owner, yt1, metadata.familyId, { expectedRevision: metadata.cacheRevision, syncId: "fixture_crash_stage_sync123", batchId: "fixture_crash_stage_batch123",
      windowStart: new Date(clock - 2 * 86400_000).toISOString(), observedAt: new Date(clock).toISOString(), items: [{ ...original, id, threadId: "uncommitted-thread", sourceId: `youtube:${original.channelId}:${id}`,
        body: "ORPHAN_UNCOMMITTED_PROVIDER_BODY", sourceUrl: `https://www.youtube.com/watch?v=${original.videoId}&lc=${id}` }], continuation: { fixturePageToken: "ORPHAN_UNCOMMITTED_PROVIDER_CURSOR" }, complete: false });
  }
  throw new Error("Crash fixture did not reach fsync-before-rename boundary.");
} else try {
  await lifecycle.initialize();
  const twenty = Array.from({ length: 20 }, (_, index) => `fixture-${index}.apps.googleusercontent.com`);
  const twentyLife = createGoogleGrantLifecycle({ ...config, root: join(temporary, "registry20"), vault: { ...config.vault, root: join(temporary, "vault20") }, youtube: { root: join(temporary, "yt20") }, registry: { ...config.registry, clientIds: twenty } });
  check((await twentyLife.initialize()).projectAuthEpoch === 1, "Twenty configured clients are usable at the lifecycle boundary");
  assert.throws(() => createGoogleGrantLifecycle({ ...config, registry: { ...config.registry, clientIds: [...twenty, "twentyone.apps.googleusercontent.com"] } }), (error: any) => error.code === "GOOGLE_LIFECYCLE_INPUT"); checks++;
  await failedFreshInstall(grantBinding("hot-flash-docs", clientA, channelD, "fixture-uninstalled-principal-only"), false);
  const fence = await lifecycle.captureAuthorizationFence(owner, { tenantId: gm.tenantId, clientId: clientA });
  const gmailAuthorization = await nativeYouTubeAuthorizationFixture({ binding: gm, actor: owner, feature: "gmail-inbox", authorizationFence: fence, root: join(temporary, "authorization-fixtures"), now: clock, tokens: token("gmail") });
  const connectedGmail = await lifecycle.connect(owner, { ...gm, capabilities: ["gmail.readonly"] }, gmailAuthorization.tokens, { credentialRevision: 0, bindingRevision: 0, authorizationFence: fence,
    authorizationReceipt: gmailAuthorization.authorizationReceipt, authorizationAttemptVersion: gmailAuthorization.authorizationAttemptVersion });
  const mail = { tenantId: gm.tenantId, connectionId: googleGrantBindingId(gm), principalId: principal.subject, mailboxEmail: "dedicated@example.test", revision: String(connectedGmail.bindingRevision) }, mailResource = { tenantId: mail.tenantId, connectionId: mail.connectionId, principalId: mail.principalId, mailboxEmail: mail.mailboxEmail };
  const mailEpoch = "fixture_gmail_epoch_123456789";
  await lifecycle.completeNativeInstall(owner, gm, mail, { epoch: mailEpoch, expectedCredentialRevision: 0, expectedBindingRevision: 0,
    policy: { version: 1, resource: mailResource, bindingRevision: mail.revision, epoch: mailEpoch, revision: 1, state: "active", delegates: [] } });
  const peerVault = await readFile(googleGrantDocumentPath(gm.identity, config.vault));
  await failedFreshInstall(grantBinding("hot-flash-docs", clientA, channelD), true);
  check((await readFile(googleGrantDocumentPath(gm.identity, config.vault))).equals(peerVault) && (await lifecycle.readMailbox(owner, gm, gmailMailboxFamilyId(mailResource))).revision === 1, "Failed social install preserves the Gmail peer's exact credential bytes and readable cache/ACL");
  const one = await install(yt1, "one"), two = await install(yt2, "two"), three = await install(yt3, "three"), other = await install(otherPrincipal, "other");
  const duplicateContext = { ...yt1, tenantId: "gridiron-queens" }, narrowTokens = { ...token("scope-drop"), scopes: ["openid", YOUTUBE_READONLY_SCOPE] }, beforeScopeFailure = await readFile(lifecycle.journalPath, "utf8");
  const narrowAuthorization = await nativeYouTubeAuthorizationFixture({ binding: duplicateContext, actor: owner, authorizationFence: fence, feature: "youtube-inbox", root: join(temporary, "authorization-fixtures"), now: clock, tokens: narrowTokens });
  const narrowProof = await verifyNativeYouTubeChannel({ ...narrowTokens, identity: yt1.identity, credentialRevision: 2 }, channelA, { fetcher: verifier(yt1), now: () => clock });
  await rejects(lifecycle.connect(owner, { ...duplicateContext, capabilities: ["youtube.readonly"] }, narrowTokens, { credentialRevision: 1, bindingRevision: 0, authorizationFence: fence, channelProof: narrowProof,
    authorizationReceipt: narrowAuthorization.authorizationReceipt, authorizationAttemptVersion: narrowAuthorization.authorizationAttemptVersion, recordId: narrowAuthorization.recordId }), "GOOGLE_LIFECYCLE_INPUT");
  check(await readFile(lifecycle.journalPath, "utf8") === beforeScopeFailure && (await lifecycle.load(owner, yt1, "youtube.readonly")).accessToken === token("one").accessToken,
    "Same channel authorization context cannot silently drop another workspace's active analytics permission");
  check((await lifecycle.load(owner, gm, "gmail.readonly")).accessToken === token("gmail").accessToken
    && (await lifecycle.load(owner, yt1, "youtube.readonly")).accessToken === token("one").accessToken
    && (await lifecycle.load(owner, yt3, "youtube.readonly")).accessToken === token("three").accessToken,
    "Separate YouTube channel contexts retain independent token bundles alongside unchanged same-client Google Gmail grant");
  check((await lifecycle.readMailbox(owner, gm, gmailMailboxFamilyId(mailResource))).revision === 1, "YouTube resource installation preserves committed Gmail family and policy");
  check((await lifecycle.readYouTube(member, yt1, one.familyId)).comments.length === 0, "Current tenant members can read social data without mailbox delegation");
  await rejects(lifecycle.readYouTubeStage(member, yt1, one.familyId), "GOOGLE_LIFECYCLE_AUTHORITY");
  await rejects(lifecycle.patchYouTubeTriage(member, yt1, one.familyId, { expectedRevision: 1, itemId: "top", expectedItemVersion: 1, patch: { status: "open" } }), "GOOGLE_LIFECYCLE_AUTHORITY");
  check((await lifecycle.readYouTube(owner, yt1, one.familyId)).revision === 1, "Denied stage/triage leaves owner read available");
  await rejects(lifecycle.readYouTube(owner, yt2, one.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
  const noAdapter = createGoogleGrantLifecycle({ ...config, youtube: undefined });
  await rejects(noAdapter.inspectBinding(owner, gm), "GOOGLE_LIFECYCLE_COVERAGE");
  const currentGrant = await lifecycle.loadYouTubeVerificationGrant(owner, yt1), channelProof = await verifyNativeYouTubeChannel(currentGrant, yt1.resourceId, { fetcher: verifier(yt1), now: () => clock });
  await rejects(lifecycle.loadYouTubeVerificationGrant(member, yt1), "GOOGLE_LIFECYCLE_AUTHORITY");
  await rejects(lifecycle.completeYouTubeInstall(owner, yt1, one.box, { recordId: one.recordId, authorizationAttemptVersion: one.authorizationAttemptVersion, epoch: one.epoch, expectedCredentialRevision: currentGrant.credentialRevision, expectedBindingRevision: currentGrant.bindingRevision, channelProof: structuredClone(channelProof) }), "YOUTUBE_PROOF_REQUIRED");
  check((await lifecycle.youtubeMetadata(member, yt1)).cacheRevision === 1, "Social metadata uses read permission and rejects serialized channel proofs without blocking the grant");
  const parent = { id: "top", snippet: { channelId: channelA, videoId: "a1234567890", textDisplay: "Published concern text", authorDisplayName: "Fixture viewer", publishedAt: "2026-11-28T12:00:00Z", updatedAt: "2026-11-28T12:00:00Z", likeCount: 0 } };
  const reply = { id: "reply", snippet: { ...parent.snippet, parentId: "top", textDisplay: "Published reply" } };
  const readerOptions = { now: () => clock, maxItems: 1, fetcher: (async value => { const url = String(value); return response(url, url.startsWith(YOUTUBE_ENDPOINTS.threads)
    ? { items: [{ id: "thread-top", snippet: { channelId: channelA, videoId: "a1234567890", totalReplyCount: 1, topLevelComment: parent } }] } : { items: [reply] }); }) as typeof fetch };
  const batch1 = await readNativeYouTubeComments({ grant: currentGrant, channelProof, binding: one.box }, readerOptions);
  const staged1 = await lifecycle.stageYouTubeComments(owner, yt1, one.familyId, { expectedRevision: 1, syncId: "fixture_sync_1234567890", batchId: "fixture_batch_1234567890", windowStart: batch1.coverage.windowStart, observedAt: batch1.observedAt, items: [...batch1.items], continuation: batch1.continuation, complete: batch1.complete });
  check(staged1.revision === 2 && (await lifecycle.readYouTube(member, yt1, one.familyId)).comments.length === 0, "Capped reader batch stages privately without exposing incomplete committed comments");
  const savedStage = await lifecycle.readYouTubeStage(owner, yt1, one.familyId);
  check(savedStage.stage?.continuation && !JSON.stringify(await lifecycle.readYouTube(member, yt1, one.familyId)).includes("grantFingerprint"), "Only managed sync reads receive the encrypted internal continuation");
  const batch2 = await readNativeYouTubeComments({ grant: currentGrant, channelProof, binding: one.box, continuation: savedStage.stage!.continuation }, readerOptions);
  const staged2 = await lifecycle.stageYouTubeComments(owner, yt1, one.familyId, { expectedRevision: 2, syncId: "fixture_sync_1234567890", batchId: "fixture_batch_2345678901", windowStart: batch2.coverage.windowStart, observedAt: batch2.observedAt, items: [...batch2.items], continuation: batch2.continuation, complete: batch2.complete });
  const committed = await lifecycle.commitYouTubeComments(owner, yt1, one.familyId, { expectedRevision: staged2.revision, syncId: "fixture_sync_1234567890" });
  check(committed.revision === 4 && committed.comments === 2 && batch2.complete, "Real resumed reader, stage and atomic promotion agree on exhausted window");
  const oldCipher = await readFile(youtubeWorkspaceCachePath({ tenantId: one.box.tenantId, connectionId: one.box.connectionId, principalId: one.box.principalId, channelId: one.box.channelId }, paths.youtube));
  const patched = await lifecycle.patchYouTubeTriage(owner, yt1, one.familyId, { expectedRevision: 4, itemId: "top", expectedItemVersion: 1, patch: { notes: "private-note-triage", status: "waiting" } });
  check(patched.revision === 5 && !JSON.stringify(patched).includes("private-note"), "Triage receipt contains revision/count only");
  await rejects(lifecycle.patchYouTubeTriage(owner, yt1, one.familyId, { expectedRevision: 5, itemId: "top", expectedItemVersion: 1, patch: { status: "resolved" } }));
  check((await lifecycle.readYouTube(owner, yt1, one.familyId)).comments[0].triage.status === "waiting", "Stale per-item CAS safely clears unchanged intent and preserves owner read");
  denyTriage = true;
  await rejects(lifecycle.patchYouTubeTriage(owner, yt1, one.familyId, { expectedRevision: 5, itemId: "top", expectedItemVersion: 2, patch: { status: "resolved" } }), "GOOGLE_LIFECYCLE_AUTHORITY"); denyTriage = false;
  check((await lifecycle.readYouTube(owner, yt1, one.familyId)).revision === 5, "Denied canonical triage admission creates no blocking mutation");
  failurePath = youtubeWorkspaceCachePath({ tenantId: one.box.tenantId, connectionId: one.box.connectionId, principalId: one.box.principalId, channelId: one.box.channelId }, paths.youtube);
  const latestCipher = await readFile(failurePath); await writeFile(failurePath, oldCipher);
  await rejects(lifecycle.readYouTube(owner, yt1, one.familyId), "GOOGLE_LIFECYCLE_CONFLICT"); await writeFile(failurePath, latestCipher);
  check((await lifecycle.readYouTube(owner, yt1, one.familyId)).revision === 5, "Old valid encrypted leaf cannot roll back journal-fenced private triage");
  failRecoveryAfterRevision = 6;
  await rejects(lifecycle.patchYouTubeTriage(owner, yt1, one.familyId, { expectedRevision: 5, itemId: "top", expectedItemVersion: 2, patch: { status: "resolved" } }), "YOUTUBE_CACHE_AUTHORITY");
  await rejects(lifecycle.readYouTube(owner, yt1, one.familyId), "GOOGLE_LIFECYCLE_BLOCKED"); failRecoveryAfterRevision = 0;
  const recovered = await lifecycle.recoverYouTubeMutation(owner, yt1, one.familyId);
  check(recovered.revision === 6 && (await lifecycle.readYouTube(owner, yt1, one.familyId)).comments[0].triage.status === "resolved", "Authenticated +1 recovery accepts committed lost-response mutation without overwriting it");
  const analytics = await lifecycle.writeYouTubeAnalytics(owner, yt1, one.familyId, { expectedRevision: 6, channelId: channelA, observedAt: new Date(clock).toISOString(), period: { startDate: "2026-11-27", endDate: "2026-11-28", timeZone: "America/Los_Angeles" }, observations: [{ date: "2026-11-27", metrics: { views: 10, estimatedMinutesWatched: 2, likes: 0, comments: 1, shares: 0, subscribersGained: 0, subscribersLost: 0 } }] });
  const profile = await lifecycle.updateYouTubeProfile(owner, yt1, one.familyId, { expectedRevision: analytics.revision, profile: { channelId: channelA, title: "Fixture channel", description: "Fixture brand", verifiedAt: new Date(clock).toISOString() } });
  check((await lifecycle.readYouTube(member, yt1, one.familyId)).analytics.length === 1 && profile.revision === 8, "Daily analytics/profile use same encrypted exact resource and index");
  check(!String(await readFile(failurePath)).includes("Published concern") && !String(await readFile(failurePath)).includes("private-note"), "Provider comments, private notes and analytics persist only as ciphertext");
  const metadata = await lifecycle.youtubeMetadata(member, yt1);
  check(metadata.commentCount === 2 && metadata.profile?.title === "Fixture channel" && !JSON.stringify(metadata).includes("Published concern") && !JSON.stringify(metadata).includes("private-note"), "Read metadata returns profile/coverage/counts without comment bodies or private notes");
  let releaseGate!: () => void, announceGate!: () => void;
  const holdingGate = new Promise<void>(resolve => { announceGate = resolve; }), gateRelease = new Promise<void>(resolve => { releaseGate = resolve; });
  const heldGate = withGoogleProjectGate({ root: paths.lifecycle, projectId }, async () => { announceGate(); await gateRelease; });
  await holdingGate;
  const mutableActor = { ...owner }, mutableBinding = structuredClone(yt1), mutablePatch = { expectedRevision: 8, itemId: "top", expectedItemVersion: 3, patch: { notes: "private-note-snapshot-kept" } };
  const queuedPatch = lifecycle.patchYouTubeTriage(mutableActor, mutableBinding, one.familyId, mutablePatch);
  mutableActor.actorId = member.actorId; mutableActor.sessionId = member.sessionId; mutableBinding.tenantId = yt2.tenantId;
  if (mutableBinding.identity.authorizationContext?.kind !== "youtube_channel") throw new Error("Fixture requires its exact YouTube context.");
  mutableBinding.identity.authorizationContext.channelId = channelB; mutablePatch.expectedRevision = 0; mutablePatch.patch.notes = "caller-mutated-after-admission";
  releaseGate(); await heldGate; const queueResult = await queuedPatch;
  const queueRead = await lifecycle.readYouTube(owner, yt1, one.familyId);
  check(queueResult.revision === 9 && queueRead.comments[0].triage.notes === "private-note-snapshot-kept" && queueRead.binding.tenantId === yt1.tenantId,
    "Queued typed mutation snapshots actor, workspace, channel context, patch and expected revisions before awaiting the project gate");
  const startup = await readNativeGoogleStartupPlan(env, { quiescent: true });
  check(startup.complete && startup.manifest.filter(row => row.kind === "youtube-cache").length === 4 && startup.manifest.some(row => row.kind === "acl"), "Startup authenticates Gmail plus exact indexed YouTube lock ownership");
  const unknownPath = join(paths.youtube, "youtube_" + "f".repeat(64) + ".json.lock"); await writeFile(unknownPath, "fixture-preserve");
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete && await readFile(unknownPath, "utf8") === "fixture-preserve", "An unindexed YouTube-shaped lock remains untouched and pauses startup"); await unlink(unknownPath);
  const unsupported = { kind: "sync_worker", actorId: owner.actorId, workerCapability: {} } as GoogleLifecycleActor;
  await rejects(lifecycle.readYouTube(unsupported, yt1, one.familyId));
  const workerScope = { approvalId: "fixture_approval_12345678", jobId: "fixture_worker_job_123456", approverUserId: owner.actorId, tenantId: gm.tenantId, connectionId: googleGrantBindingId(gm), connectionVersion: 1, groupId: currentGrant.groupEpoch ? (await import("../src/connectors/google-grant-vault.js")).googleGrantRevokeGroupId(gm.identity) : "", groupEpoch: currentGrant.groupEpoch, bindingRevision: "1", resourceEpoch: mailEpoch, policyRevision: "1" };
  await withGmailSyncWorkerAuthority(workerScope, async workerCapability => { workerAccepted = true; await rejects(lifecycle.readYouTube({ kind: "sync_worker", actorId: owner.actorId, workerCapability }, yt1, one.familyId), "GOOGLE_LIFECYCLE_AUTHORITY"); });
  check(workerAccepted, "Even a real live Gmail worker capability cannot read/manage YouTube");
  const beforeDisconnectPeer = await lifecycle.readYouTube(owner, yt2, two.familyId);
  trapDisconnectJournal = true;
  await rejects(lifecycle.disconnectYouTube(owner, yt3, 1));
  await rmdir(lifecycle.journalPath); await rename(lifecycle.journalPath + ".fixture-accepted", lifecycle.journalPath);
  await rejects(lifecycle.readYouTube(owner, yt3, three.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
  const disconnected = await lifecycle.resumeYouTubeDisconnect(owner, yt3);
  check(disconnected.disconnected && !disconnected.providerRevoked && (await lifecycle.readYouTube(owner, yt2, two.familyId)).revision === beforeDisconnectPeer.revision,
    "Lost purge receipt resumes an exact scoped tombstone, detaches only target and preserves peers");
  await rejects(lifecycle.readYouTube(owner, yt3, three.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
  const oldFence = await lifecycle.captureAuthorizationFence(owner, { tenantId: yt1.tenantId, clientId: clientA });
  const preview = await lifecycle.previewRevocation(owner, yt1.identity);
  check(preview.resourceFamilies === 4 && preview.affected.length === 4, "Project/principal revoke preview covers Gmail +all three YouTube resources across two clients/three tenants");
  const operation = await lifecycle.beginRevocation(owner, { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: "fixture-revoke-shared" });
  await rejects(lifecycle.loadYouTubeVerificationGrant(owner, yt1), "GOOGLE_LIFECYCLE_BLOCKED");
  await rejects(lifecycle.readYouTube(owner, yt1, one.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
  const firstPurge = await lifecycle.purgeRevocationBatch(owner, operation.operationId, 1);
  check(firstPurge.remainingBindings === 4 && firstPurge.remainingResources === 2 && !firstPurge.localComplete, "A one-resource purge budget does not spill into token detach loops");
  let receipt = firstPurge; for (let count = 0; count < 10 && !receipt.localComplete; count++) receipt = await lifecycle.purgeRevocationBatch(owner, operation.operationId, 1);
  check(receipt.localComplete && !receipt.complete && receipt.blocked, "All local Gmail/YouTube data/tokens purge while unknown remote outcome stays blocked");
  const remote = await lifecycle.runRemoteRevocationAttempt(owner, operation.operationId, async () => "unknown");
  check(remote.blocked && !remote.complete, "Unknown project/principal remote revoke never reopens channel visibility");
  check((await lifecycle.readYouTube(owner, otherPrincipal, other.familyId)).revision === 1, "Unrelated principal in the same Cloud project remains readable");
  const newStart = await lifecycle.captureAuthorizationFence(owner, { tenantId: otherPrincipal.tenantId, clientId: clientB });
  check(newStart.projectAuthEpoch > oldFence.projectAuthEpoch, "Pre-revoke unknown-principal starts are fenced while new unrelated starts work");
  const lateBinding = grantBinding("gridiron-queens", clientB, channelB, "third-principal"), lateTokens = token("late"),
    lateProof = await verifyNativeYouTubeChannel({ ...lateTokens, identity: lateBinding.identity, credentialRevision: 1 }, channelB, { fetcher: verifier(lateBinding), now: () => clock });
  const lateAuthorization = await nativeYouTubeAuthorizationFixture({ binding: lateBinding, actor: owner, authorizationFence: oldFence, feature: "youtube-inbox", root: join(temporary, "authorization-fixtures"), now: clock, tokens: lateTokens });
  await rejects(lifecycle.connect(owner, { ...lateBinding, capabilities: ["youtube.readonly"] }, lateTokens, { credentialRevision: 0, bindingRevision: 0, authorizationFence: oldFence, channelProof: lateProof,
    authorizationReceipt: lateAuthorization.authorizationReceipt, authorizationAttemptVersion: lateAuthorization.authorizationAttemptVersion, recordId: lateAuthorization.recordId }), "GOOGLE_LIFECYCLE_CONFLICT");
  const revokedCipher = await readFile(failurePath, "utf8"); check(!revokedCipher.includes("private-note") && JSON.parse(revokedCipher).revision > 8, "Revocation leaves an authenticated newer cache tombstone, not triage content");
  for (const mode of ["triage", "stage", "triage-then-purge", "purge"]) {
    const savedClock = clock; clock = Date.now();
    const scenarioRoot = join(temporary, "pending-" + mode), scenarioEnv = { ...env, PHANTOMFORCE_GOOGLE_DATA_DIR: join(scenarioRoot, "private") }, scenarioPaths = nativeGooglePrivateRoots(scenarioEnv).projects[0];
    const scenarioConfig: GoogleLifecycleOptions = { ...config, root: scenarioPaths.lifecycle, env: scenarioEnv, vault: { root: scenarioPaths.vault, env: scenarioEnv, now: () => clock }, mailbox: undefined,
      youtube: { root: scenarioPaths.youtube, authorize: config.youtube!.authorize } };
    const scenario = createGoogleGrantLifecycle(scenarioConfig); await scenario.initialize(); const installed = await install(yt1, "crash_" + mode, scenario);
    const id = "crash-top", occurred = new Date(clock - 86400_000).toISOString();
    const cacheComment = { id, sourceId: `youtube:${channelA}:${id}`, channelId: channelA, threadId: "thread-crash-top", videoId: "a1234567890", parentId: null,
      kind: "comment" as const, body: "ORPHAN_PROVIDER_COMMITTED_BODY", bodyTruncated: false, author: "Fixture viewer", authorChannelId: null, publishedAt: occurred, updatedAt: occurred,
      likeCount: 0, sourceUrl: `https://www.youtube.com/watch?v=a1234567890&lc=${id}` };
    const staged = await scenario.stageYouTubeComments(owner, yt1, installed.familyId, { expectedRevision: 1, syncId: "fixture_pending_base_sync123", batchId: "fixture_pending_base_batch123", windowStart: new Date(clock - 2 * 86400_000).toISOString(), observedAt: new Date(clock).toISOString(), items: [cacheComment], continuation: null, complete: true });
    await scenario.commitYouTubeComments(owner, yt1, installed.familyId, { expectedRevision: staged.revision, syncId: "fixture_pending_base_sync123" });
    const code = await new Promise<number | null>((resolveChild, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--pending-crash", scenarioRoot, mode, String(clock), JSON.stringify(yt1)], { stdio: ["ignore", "pipe", "pipe"] });
      let error = ""; child.stderr.on("data", chunk => { error += chunk; }); child.on("error", reject); child.on("exit", status => status === 73 ? resolveChild(status) : reject(new Error("Synthetic pending child failed: " + error.slice(0, 500))));
    });
    check(code === 73, "Actual child exits after encrypted pending fsync and before committed rename: " + mode);
    const committedPath = youtubeWorkspaceCachePath(installed.box, scenarioPaths.youtube), pendingPath = committedPath + ".pending", beforePending = await readFile(pendingPath),
      actualPendingSha256 = createHash("sha256").update(beforePending).digest("hex");
    check(JSON.parse(beforePending.toString()).revision === 4 && JSON.parse(await readFile(committedPath, "utf8")).revision === 3,
      "Crashed write leaves one deterministic authenticated next-revision artifact: " + mode);
    // Isolated fixture child has exited. These two exact known writer markers
    // belong only to that verified-dead fixture, never production processes.
    await unlink(committedPath + ".lock"); await unlink(googleProjectGatePath(projectId, scenarioPaths.lifecycle));
    const index = await scenario.readStartupLeafLockIndex({ quiescent: true });
    check(index.pending.length === 1 && index.pending[0].path === pendingPath && index.pending[0].sha256 === actualPendingSha256 && index.pending[0].byteLength === beforePending.byteLength,
      "Authenticated journal index emits only the exact scoped pending content receipt: " + mode);
    const startup = await readNativeGoogleStartupPlan(scenarioEnv, { quiescent: true }), pendingReceipt = startup.manifest.find(row => row.kind === "youtube-pending");
    check(startup.complete && startup.remainingLocks === 1 && pendingReceipt?.lockPath === pendingPath && pendingReceipt.kind === "youtube-pending"
      && pendingReceipt.sha256 === actualPendingSha256 && pendingReceipt.byteLength === beforePending.byteLength && Object.keys(pendingReceipt).length === 5,
      "Startup private manifest matches exclusive-handle pending cleanup contract: " + mode);
    check(!JSON.stringify(startup).includes("ORPHAN_") && await readFile(pendingPath).then(bytes => bytes.equals(beforePending)), "Read-only startup planning neither exposes nor mutates pending API data: " + mode);
    if (mode === "purge") {
      const restarted = createGoogleGrantLifecycle(scenarioConfig);
      await rejects(restarted.recoverYouTubeMutation(owner, yt1, installed.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
      const purged = await restarted.resumeYouTubeDisconnect(owner, yt1);
      check(purged.disconnected && !purged.providerRevoked, "Fresh coordinator resumes actual fsync-before-rename purge intent without treating it as a triage transaction");
      await assert.rejects(lstat(pendingPath), (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
      const detached = await restarted.inspectBinding(owner, yt1);
      check(detached.state === "not_connected" && detached.bindingRevision === 2 && JSON.parse(await readFile(committedPath, "utf8")).revision === 4,
        "Resumed purge commits its exact tombstone and detaches the matching vault binding once");
      await rejects(restarted.youtubeMetadata(owner, yt1), "GOOGLE_LIFECYCLE_BLOCKED");
      check((await readNativeGoogleStartupPlan(scenarioEnv, { quiescent: true })).remainingLocks === 0,
        "True purge crash recovery leaves no temporary payload or unresolved startup artifact");
      clock = savedClock; continue;
    }
    if (mode === "triage-then-purge") {
      await scenario.recoverYouTubeMutation(owner, yt1, installed.familyId);
      const purged = await scenario.disconnectYouTube(owner, yt1, 1);
      check(purged.disconnected && !purged.providerRevoked, "Scoped purge discards authenticated uncommitted API copy before reporting local disconnect");
      await assert.rejects(lstat(pendingPath), (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
      check(JSON.parse(await readFile(committedPath, "utf8")).revision === 4 && (await readNativeGoogleStartupPlan(scenarioEnv, { quiescent: true })).remainingLocks === 0,
        "Successful purge leaves only the indexed tombstone with no temporary payload or unresolved startup artifact");
      clock = savedClock; continue;
    }
    clock += 29 * 86400_000 + 1; allowed.clear();
    const expired = await scenario.expireYouTubeDataBatch({ limit: 1 });
    check(expired.visited === 1 && expired.expired === 1 && expired.unavailable === 0, "System metadata recovery expires interrupted cache intent without a human login: " + mode);
    await assert.rejects(lstat(pendingPath), (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
    for (const tenant of ["hot-flash-docs", "gridiron-queens", "chicagoshots"]) allowed.add(tenant);
    await rejects(scenario.readYouTube(owner, yt1, installed.familyId), "GOOGLE_LIFECYCLE_BLOCKED");
    const sealedAfter = JSON.parse(await readFile(committedPath, "utf8")), cacheKey = createHash("sha256").update("phantomforce:youtube-workspace-cache:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), cacheDecipher = createDecipheriv("aes-256-gcm", cacheKey, Buffer.from(sealedAfter.iv, "base64"));
    cacheDecipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.youtube-workspace-cache", 1, projectId, googleGrantRevokeGroupId(yt1.identity), installed.familyId, sealedAfter.revision, env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID]))); cacheDecipher.setAuthTag(Buffer.from(sealedAfter.tag, "base64"));
    const after = JSON.parse(Buffer.concat([cacheDecipher.update(Buffer.from(sealedAfter.ciphertext, "base64")), cacheDecipher.final()]).toString());
    check(after.comments.length === 0 && sealedAfter.revision === 4 && !JSON.stringify(after).includes("ORPHAN_"), "TTL removes committed rows and every authenticated temporary API copy without publishing uncommitted data: " + mode);
    if (mode === "triage") {
      await writeFile(pendingPath, '{"version":1,"ciphertext":"partial-corrupt-preserve"'); clock += 3600_000 + 1;
      const failedSweep = await scenario.expireYouTubeDataBatch({ limit: 1 });
      check(failedSweep.unavailable === 1 && (await readFile(pendingPath, "utf8")).includes("partial-corrupt-preserve"), "Partial unauthenticated artifact is preserved and surfaced for explicit repair");
      const badPlan = await readNativeGoogleStartupPlan(scenarioEnv, { quiescent: true });
      check(!badPlan.complete && !badPlan.manifest.some(row => row.kind === "youtube-pending"), "A corrupt pending artifact never receives a trusted cleanup receipt");
      await rejects(scenario.disconnectYouTube(owner, yt1, 1));
      check((await readFile(pendingPath, "utf8")).includes("partial-corrupt-preserve"), "Purge cannot falsely claim completion by deleting an unauthenticated artifact");
    }
    clock = savedClock;
  }
  clock += 29 * 86400_000 + 1;
  const maintained = await lifecycle.expireYouTubeDataBatch({ limit: 1 });
  check(maintained.visited === 1 && maintained.unavailable === 0 && !JSON.stringify(maintained).includes("channel"), "Internal expiry uses no human login and returns only bounded maintenance counts");
  await rejects(lifecycle.expireYouTubeDataBatch({ limit: 21 }), "GOOGLE_LIFECYCLE_INPUT");
  const empty = createGoogleGrantLifecycle({ ...config, root: join(temporary, "empty-journal"), vault: { ...config.vault, root: join(temporary, "empty-vault") }, youtube: { root: join(temporary, "unindexed-youtube") } });
  await mkdir(join(temporary, "unindexed-youtube")); await writeFile(join(temporary, "unindexed-youtube", "youtube_" + "a".repeat(64) + ".json"), "preserve-unknown");
  await rejects(empty.initialize(), "GOOGLE_LIFECYCLE_COVERAGE");
  check(await readFile(join(temporary, "unindexed-youtube", "youtube_" + "a".repeat(64) + ".json"), "utf8") === "preserve-unknown", "Unknown YouTube data cannot be silently adopted or erased during initialization");
  const recoveryBinding = grantBinding("gridiron-queens", clientB, channelC, "fixture-install-recovery"), recoveryTokens = token("install-recovery");
  const recoveryStart = await lifecycle.captureAuthorizationFence(owner, { tenantId: recoveryBinding.tenantId, clientId: clientB });
  const recoveryAuthorization = await nativeYouTubeAuthorizationFixture({ binding: recoveryBinding, actor: owner, authorizationFence: recoveryStart, feature: "youtube-inbox", root: join(temporary, "authorization-fixtures"), now: clock, tokens: recoveryTokens });
  const recoveryProof = await verifyNativeYouTubeChannel({ ...recoveryTokens, identity: recoveryBinding.identity, credentialRevision: 1 }, channelC, { fetcher: verifier(recoveryBinding), now: () => clock });
  await lifecycle.connect(owner, { ...recoveryBinding, capabilities: ["youtube.readonly"] }, recoveryTokens, { credentialRevision: 0, bindingRevision: 0, authorizationFence: recoveryStart, channelProof: recoveryProof,
    authorizationReceipt: recoveryAuthorization.authorizationReceipt, authorizationAttemptVersion: recoveryAuthorization.authorizationAttemptVersion, recordId: recoveryAuthorization.recordId });
  const recoveryContext = { recordId: recoveryAuthorization.recordId!, authorizationAttemptVersion: recoveryAuthorization.authorizationAttemptVersion }, recoveryRefresh = await nativeYouTubeRefreshFixture(lifecycle, owner, recoveryBinding, recoveryContext, clock);
  const recoveryBox = { tenantId: recoveryBinding.tenantId, connectionId: googleGrantBindingId(recoveryBinding), principalId: recoveryBinding.identity.principal.subject, channelId: channelC, revision: "1" }, recoveryEpoch = "fixture_recovery_epoch_1234";
  failurePath = youtubeWorkspaceCachePath({ tenantId: recoveryBox.tenantId, connectionId: recoveryBox.connectionId, principalId: recoveryBox.principalId, channelId: recoveryBox.channelId }, paths.youtube); failRecoveryAfterRevision = 1;
  await rejects(lifecycle.completeYouTubeInstall(owner, recoveryBinding, recoveryBox, { ...recoveryContext, epoch: recoveryEpoch, expectedCredentialRevision: recoveryRefresh.credentialRevision, expectedBindingRevision: recoveryRefresh.bindingRevision, channelProof: recoveryRefresh.channelProof }), "YOUTUBE_CACHE_AUTHORITY");
  await rejects(lifecycle.youtubeMetadata(owner, recoveryBinding), "GOOGLE_LIFECYCLE_BLOCKED"); failRecoveryAfterRevision = 0;
  const recoveredGrant = await lifecycle.loadYouTubeVerificationGrant(owner, recoveryBinding), recoveredProof = await verifyNativeYouTubeChannel(recoveredGrant, channelC, { fetcher: verifier(recoveryBinding), now: () => clock });
  const recoveredInstall = await lifecycle.completeYouTubeInstall(owner, recoveryBinding, recoveryBox, { ...recoveryContext, epoch: recoveryEpoch, expectedCredentialRevision: recoveredGrant.credentialRevision, expectedBindingRevision: recoveredGrant.bindingRevision, channelProof: recoveredProof });
  check(recoveredInstall.installed && recoveredInstall.cacheRevision === 1, "Crashed accepted install re-proves the stored grant outside gates and resumes activated +1 leaf without code replay");
  const expiryConfig: GoogleLifecycleOptions = { ...config, root: join(temporary, "expiry", "journal"), vault: { ...config.vault, root: join(temporary, "expiry", "vault") }, mailbox: undefined, youtube: { root: join(temporary, "expiry", "youtube") } };
  const expiryLife = createGoogleGrantLifecycle(expiryConfig); await expiryLife.initialize();
  const expiryBindings = [grantBinding("hot-flash-docs", clientA, channelA, "expiry-a"), grantBinding("gridiron-queens", clientB, channelB, "expiry-b"), grantBinding("chicagoshots", clientA, channelC, "expiry-c")];
  const expiryInstalled: Installed[] = [];
  for (let index = 0; index < expiryBindings.length; index++) {
    const installed = await install(expiryBindings[index], "expiry_" + index, expiryLife); expiryInstalled.push(installed);
    await expiryLife.updateYouTubeProfile(owner, installed.binding, installed.familyId, { expectedRevision: 1, profile: { channelId: installed.box.channelId, title: "Expires privately", description: "Provider API metadata", verifiedAt: new Date(clock).toISOString() } });
  }
  const ordered = [...expiryInstalled].sort((left, right) => (googleGrantRevokeGroupId(left.binding.identity) + left.familyId).localeCompare(googleGrantRevokeGroupId(right.binding.identity) + right.familyId));
  const expiryPath = (value: Installed) => youtubeWorkspaceCachePath({ tenantId: value.box.tenantId, connectionId: value.box.connectionId, principalId: value.box.principalId, channelId: value.box.channelId }, expiryConfig.youtube!.root);
  const preserved = await readFile(expiryPath(ordered[0])); await writeFile(expiryPath(ordered[0]), "fixture-corrupt-preserve");
  clock += 29 * 86400_000 + 1; allowed.clear();
  const corruptSweep = await expiryLife.expireYouTubeDataBatch({ limit: 1 });
  check(corruptSweep.visited === 1 && corruptSweep.unavailable === 1 && await readFile(expiryPath(ordered[0]), "utf8") === "fixture-corrupt-preserve", "Corrupt expired family fails closed and is never silently reset");
  const restartedExpiry = createGoogleGrantLifecycle(expiryConfig);
  const laterSweep = await restartedExpiry.expireYouTubeDataBatch({ limit: 1 }), finalSweep = await restartedExpiry.expireYouTubeDataBatch({ limit: 1 });
  check(laterSweep.expired === 1 && finalSweep.expired === 1 && laterSweep.unavailable === 0 && finalSweep.unavailable === 0,
    "Persisted expiry cursor reaches later workspaces after corruption and process restart without a borrowed login");
  check(JSON.parse(await readFile(expiryPath(ordered[1]), "utf8")).revision === 3 && JSON.parse(await readFile(expiryPath(ordered[2]), "utf8")).revision === 3,
    "Expiration durably advances both later encrypted leaf/journal revisions");
  await writeFile(expiryPath(ordered[0]), preserved);
  const repairedSweep = await restartedExpiry.expireYouTubeDataBatch({ limit: 1 });
  check(repairedSweep.expired === 1 && repairedSweep.unavailable === 0, "Exact restored leaf retains indexed revision and can be expired without resetting other tenants");
  console.log(`Native YouTube lifecycle integration passed: ${checks}`);
} finally {
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true });
}
