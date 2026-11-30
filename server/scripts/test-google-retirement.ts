import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile, lstat, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createGoogleGrantLifecycle, type GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, googleGrantCredentialId, googleGrantDocumentPath, googleGrantRevokeGroupId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { nativeGooglePrivateRoots } from "../src/connectors/native-gmail-paths.js";
import { readNativeGoogleStartupPlan } from "../src/connectors/native-google-startup.js";
import { verifyNativeYouTubeChannel } from "../src/connectors/native-youtube-channel.js";
import { YOUTUBE_ENDPOINTS, YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE } from "../src/connectors/native-youtube-transport.js";
import { youtubeWorkspaceCachePath } from "../src/connectors/youtube-workspace-cache.js";
import { GMAIL_READONLY_SCOPE } from "../src/connectors/gmail-inbox-reader.js";
import { nativeGoogleAuthorizationFixture, nativeYouTubeRefreshFixture } from "./native-youtube-authorization-fixture.js";

// Real encrypted stores/gates/state/OIDC/receipts. Provider responses and current
// roles are synthetic; no live provider, credentials or production data used.
const temporary = await mkdtemp(join(tmpdir(), "pf-google-retirement-")), projectId = "fixture-retirement-project", clientId = "fixture-retirement.apps.googleusercontent.com";
let clock = Date.now(), sequence = 0, checks = 0;
const actor: GoogleLifecycleHumanActor = { kind: "human", actorId: "fixture-owner", sessionId: "fixture-current-session-1234567890" };
const client = { key: "fixture-client", projectId, clientId, clientSecret: "fixture-client-secret-only", redirectUri: "https://app.example.test/app/google-mailbox-callback.html", features: ["gmail-inbox", "youtube-inbox", "youtube-analytics"] };
const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: join(temporary, "private"), PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]), PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: "complete-managed",
  PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-retirement-master-not-production-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-retirement-v1" };
const paths = nativeGooglePrivateRoots(env).projects[0], allowed = new Set(["hot-flash-docs", "gridiron-queens", "chicagoshots"]);
const config = { root: paths.lifecycle, vault: { root: paths.vault, env, now: () => clock }, env, now: () => clock,
  registry: { projectId, revision: 1, clientIds: [clientId], legacyCoverage: "complete-managed" as const },
  authorize: ({ actor: current, tenantIds }: { actor: { actorId: string }; tenantIds: string[] }) => current.actorId === actor.actorId && tenantIds.every(id => allowed.has(id)),
  youtube: { root: paths.youtube }, mailbox: { root: paths.cache, policyRoot: paths.policies, authorize: async (_actor: unknown, request: any, context: any) => {
    context.assertLifecycle(request); const policy = await context.loadPolicy(); return { ...request, policyRevision: String(policy.revision) };
  } } };
const lifecycle = createGoogleGrantLifecycle(config);
const channel = "UCabcdefghijklmnopqrstuv";
function binding(tenantId: string, subject: string, resourceType: "gmail_mailbox" | "youtube_channel", authorizationId = randomBytes(32).toString("base64url")): GoogleGrantBinding {
  return { tenantId, identity: { projectId, clientId, principal: { issuer: "https://accounts.google.com", subject }, authorizationContext: resourceType === "gmail_mailbox"
    ? { kind: "gmail_mailbox", authorizationId } : { kind: "youtube_channel", authorizationId, channelId: channel } }, resourceType, resourceId: resourceType === "gmail_mailbox" ? subject : channel };
}
const aMail = binding("hot-flash-docs", "principal-a", "gmail_mailbox"), aChannel = binding("hot-flash-docs", "principal-a", "youtube_channel"),
  sharedChannel = binding("gridiron-queens", "principal-a", "youtube_channel"), bMail = binding("chicagoshots", "principal-b", "gmail_mailbox");
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, (error: any) => typeof error.code === "string" && (!code || error.code === code)); checks++; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function journal() {
  const { createDecipheriv } = await import("node:crypto"), sealed = JSON.parse(await readFile(lifecycle.journalPath, "utf8")), key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, hash(projectId), sealed.revision, env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID]))); decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]).toString());
}
async function install(value: GoogleGrantBinding) {
  const status = await lifecycle.inspectBinding(actor, value), fence = await lifecycle.captureAuthorizationFence(actor, { tenantId: value.tenantId, clientId }),
    tokens = { accessToken: "fixture-access-" + ++sequence, refreshToken: "fixture-refresh-" + sequence, expiresAt: new Date(clock + 3600000).toISOString(), scopes: ["openid", GMAIL_READONLY_SCOPE, YOUTUBE_READONLY_SCOPE, YOUTUBE_ANALYTICS_READONLY_SCOPE] };
  const authorization = await nativeGoogleAuthorizationFixture({ binding: value, actor, authorizationFence: fence, root: join(temporary, "oauth"), now: clock, tokens, feature: value.resourceType === "gmail_mailbox" ? "gmail-inbox" : "youtube-analytics" });
  const channelProof = value.resourceType === "youtube_channel" ? await verifyNativeYouTubeChannel({ ...authorization.tokens, identity: value.identity, credentialRevision: status.credentialRevision + 1 }, channel, { now: () => clock,
    fetcher: (async url => { const response = new Response(JSON.stringify(String(url) === YOUTUBE_ENDPOINTS.userinfo ? { sub: value.identity.principal.subject } : { items: [{ id: channel, snippet: { title: "Private fixture channel", description: "Fixture" } }] })); Object.defineProperty(response, "url", { value: String(url) }); return response; }) as typeof fetch }) : undefined;
  const result = await lifecycle.connect(actor, { ...value, capabilities: value.resourceType === "gmail_mailbox" ? ["gmail.readonly"] : ["youtube.readonly", "youtube.analytics.readonly"] }, authorization.tokens,
    { credentialRevision: status.credentialRevision, bindingRevision: status.bindingRevision, authorizationFence: fence, authorizationReceipt: authorization.authorizationReceipt, authorizationAttemptVersion: authorization.authorizationAttemptVersion, ...(channelProof ? { channelProof, recordId: authorization.recordId } : {}) });
  const epoch = randomBytes(24).toString("base64url");
  if (value.resourceType === "youtube_channel") {
    const context = { recordId: authorization.recordId!, authorizationAttemptVersion: authorization.authorizationAttemptVersion }, refreshed = await nativeYouTubeRefreshFixture(lifecycle, actor, value, context, clock);
    const box = { tenantId: value.tenantId, connectionId: googleGrantBindingId(value), principalId: value.identity.principal.subject, channelId: channel, revision: String(result.bindingRevision) };
    const installed = await lifecycle.completeYouTubeInstall(actor, value, box, { ...context, epoch, expectedCredentialRevision: refreshed.credentialRevision, expectedBindingRevision: refreshed.bindingRevision, channelProof: refreshed.channelProof });
    return { familyId: installed.familyId!, epoch, box };
  }
  const mailboxEmail = value.identity.principal.subject + "@example.test", box = { tenantId: value.tenantId, connectionId: googleGrantBindingId(value), principalId: value.identity.principal.subject, mailboxEmail, revision: String(result.bindingRevision) },
    resource = { tenantId: box.tenantId, connectionId: box.connectionId, principalId: box.principalId, mailboxEmail };
  const installed = await lifecycle.completeNativeInstall(actor, value, box, { epoch, expectedCredentialRevision: status.credentialRevision, expectedBindingRevision: status.bindingRevision,
    policy: { version: 1, resource, bindingRevision: box.revision, epoch, revision: 1, state: "active", delegates: [] } });
  return { familyId: installed.installed ? installed.mailbox ? (await import("../src/connectors/gmail-mailbox-cache.js")).gmailMailboxFamilyId(resource) : "" : "", epoch, box };
}
async function drain(rounds = 16) { for (let index = 0; index < rounds; index++) { const result = await lifecycle.runGoogleRetirementBatch({ limit: 20 }); check(result.unavailable === 0, "Retirement batch remains available and bounded"); } }
try {
  await lifecycle.initialize(); const mailA = await install(aMail), ytA = await install(aChannel), ytShared = await install(sharedChannel), mailB = await install(bMail);
  const mailAFile = googleGrantDocumentPath(aMail.identity, { root: paths.vault }), mailABytes = await readFile(mailAFile), sharedBefore = await lifecycle.load(actor, sharedChannel, "youtube.readonly"),
    ytPath = youtubeWorkspaceCachePath(ytA.box as any, paths.youtube), originalChannelCredential = await readFile(googleGrantDocumentPath(aChannel.identity, { root: paths.vault }));
  await lifecycle.disconnectYouTube(actor, aChannel, 1);
  const planned = await lifecycle.runGoogleRetirementBatch({ limit: 1 });
  check(planned.visited === 1 && planned.pending === 1 && planned.unavailable === 0, "Opaque ownership is durable before deleting a retired channel authorization");
  const sharedCurrent = await lifecycle.loadYouTubeVerificationGrant(actor, sharedChannel), sharedBytes = await readFile(googleGrantDocumentPath(sharedChannel.identity, { root: paths.vault }));
  await rejects(lifecycle.refresh(actor, sharedChannel, { accessToken: "fixture-racing-shared-refresh", expiresAt: new Date(clock + 3600000).toISOString() },
    { credentialRevision: sharedCurrent.credentialRevision, bindingRevision: sharedCurrent.bindingRevision, groupEpoch: sharedCurrent.groupEpoch, authorizationFence: sharedCurrent.authorizationFence }), "GOOGLE_LIFECYCLE_INPUT");
  check((await lifecycle.readYouTube(actor, sharedChannel, ytShared.familyId)).revision === 1, "Separately authorized channel peer remains readable during another nonce's retirement");
  const racingPreview = await lifecycle.previewRevocation(actor, sharedChannel.identity);
  await rejects(lifecycle.beginRevocation(actor, { previewId: racingPreview.previewId, impactDigest: racingPreview.impactDigest, idempotencyKey: "fixture-racing-retirement-revoke" }), "GOOGLE_LIFECYCLE_BLOCKED");
  check((await readFile(googleGrantDocumentPath(sharedChannel.identity, { root: paths.vault }))).equals(sharedBytes), "Unverified refresh cannot mutate the independent peer token bundle");
  const peerRefresh = await nativeYouTubeRefreshFixture(lifecycle, actor, sharedChannel, { recordId: sharedCurrent.recordId!, authorizationAttemptVersion: sharedCurrent.authorizationAttemptVersion! }, clock);
  check(peerRefresh.credentialRevision === sharedCurrent.credentialRevision + 1 && (await lifecycle.readYouTube(actor, sharedChannel, ytShared.familyId)).revision === 1,
    "Actual verified refresh remains available to the independently authorized peer while retirement progresses");
  // A real-format authenticated next journal is an interrupted save, not a new
  // ownership source. Startup may issue only its exact ciphertext receipt.
  const old = await journal(), next = { ...old, revision: old.revision + 1 }, key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, hash(projectId), next.revision, env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID])));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(next)), cipher.final()]), pendingBytes = Buffer.from(JSON.stringify({ version: 1, projectDigest: hash(projectId), revision: next.revision, keyId: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: encrypted.toString("hex") }));
  await writeFile(lifecycle.journalPath + ".pending", pendingBytes);
  const plan = await readNativeGoogleStartupPlan(env, { quiescent: true }), receipt = plan.manifest.find(row => row.kind === "lifecycle-pending");
  check(plan.complete && receipt?.kind === "lifecycle-pending" && receipt.sha256 === createHash("sha256").update(pendingBytes).digest("hex") && receipt.byteLength === pendingBytes.byteLength, "Startup binds interrupted journal cleanup to actual project-authenticated bytes");
  await drain(); await assert.rejects(lstat(ytPath), (error: any) => error.code === "ENOENT"); checks++;
  await assert.rejects(lstat(lifecycle.journalPath + ".pending"), (error: any) => error.code === "ENOENT"); checks++;
  const afterLocal = await journal();
  check(!afterLocal.groups.flatMap((group: any) => group.bindings).some((row: any) => googleGrantBindingId(row.binding) === googleGrantBindingId(aChannel)), "Raw retired channel binding is removed from shared journal");
  check((await readFile(mailAFile)).equals(mailABytes) && (await lifecycle.load(actor, sharedChannel, "youtube.readonly")).accessToken === sharedBefore.accessToken,
    "Local channel retirement preserves separately authorized Gmail and same-channel peer token bundle");
  check((await lifecycle.readYouTube(actor, sharedChannel, ytShared.familyId)).revision === 1 && (await lifecycle.readMailbox(actor, aMail, mailA.familyId)).revision === 1, "Peer caches and ACL remain readable");
  check((await lifecycle.resumeYouTubeDisconnect(actor, aChannel)).disconnected, "Bounded opaque receipt preserves idempotent local disconnect after raw locator removal");
  const reauthorized = binding(aChannel.tenantId, aChannel.identity.principal.subject, "youtube_channel"), fresh = await install(reauthorized), newPath = googleGrantDocumentPath(reauthorized.identity, { root: paths.vault }), newBytes = await readFile(newPath);
  check(newPath !== googleGrantDocumentPath(aChannel.identity, { root: paths.vault }), "Fresh authorization nonce creates a new credential path after full target unlink");
  await writeFile(newPath, originalChannelCredential); await rejects(lifecycle.load(actor, reauthorized, "youtube.readonly")); await writeFile(newPath, newBytes);
  check((await lifecycle.readYouTube(actor, reauthorized, fresh.familyId)).revision === 1, "Old valid credential envelope cannot replay into a new authorization incarnation");
  const preview = await lifecycle.previewRevocation(actor, aMail.identity), operation = await lifecycle.beginRevocation(actor, { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: "fixture-unknown-revoke" });
  await lifecycle.runRemoteRevocationAttempt(actor, operation.operationId, async () => "unknown");
  allowed.delete("hot-flash-docs"); allowed.delete("gridiron-queens"); await drain(32);
  const compacted = await journal(), groupA = compacted.groups.find((group: any) => group.id === googleGrantRevokeGroupId(aMail.identity));
  check(groupA?.principal === null && groupA.bindings.length === 0 && groupA.resources.length === 0 && groupA.youtubeResources.length === 0,
    "Accepted local revocation cleanup retires A raw locators without a borrowed human session");
  await rejects(lifecycle.operationStatus(actor, operation.operationId), "GOOGLE_LIFECYCLE_AUTHORITY");
  check((await lifecycle.readMailbox(actor, bMail, mailB.familyId)).revision === 1, "Independent B remains readable before privacy deadline");
  check(Boolean(await lifecycle.captureAuthorizationFence(actor, { tenantId: bMail.tenantId, clientId })), "Unrelated principal can start a new authorization before deadline");
  clock += 86400_000 + 1; await drain(2);
  const forgotten = await journal(), text = JSON.stringify(forgotten);
  check(forgotten.projectRepairRequired?.reason === "unknown_google_revocation" && !text.includes("principal-a") && !text.includes(googleGrantRevokeGroupId(aMail.identity))
    && !text.includes(googleGrantCredentialId(aMail.identity)) && !text.includes(googleGrantBindingId(aChannel)), "Deadline atomically replaces A correlation with a nonprincipal project repair barrier");
  await rejects(lifecycle.captureAuthorizationFence(actor, { tenantId: bMail.tenantId, clientId }), "GOOGLE_LIFECYCLE_REPAIR_REQUIRED");
  await rejects(lifecycle.load(actor, aMail, "gmail.readonly"), "GOOGLE_LIFECYCLE_BLOCKED");
  const b = await lifecycle.load(actor, bMail, "gmail.readonly");
  const refreshed = await lifecycle.refresh(actor, bMail, { accessToken: "fixture-independent-b-refreshed", expiresAt: new Date(clock + 3600000).toISOString() }, { credentialRevision: b.credentialRevision, bindingRevision: b.bindingRevision, groupEpoch: b.groupEpoch, authorizationFence: b.authorizationFence });
  check(refreshed.credentialRevision > b.credentialRevision && (await lifecycle.readMailbox(actor, bMail, mailB.familyId)).revision === 1, "Existing independently authorized B refresh/read survives the project barrier");
  const restarted = createGoogleGrantLifecycle(config); check((await restarted.runGoogleRetirementBatch()).projectRepairRequired, "Repair barrier persists across restart without timer-based reopening");
  await rejects(restarted.reconcileEmptyRegistry({ nativeRefsAbsent: true, forceFence: true }), "GOOGLE_LIFECYCLE_REPAIR_REQUIRED");
  const startup = await readNativeGoogleStartupPlan(env, { quiescent: true }); check(startup.complete && startup.remainingLocks === 0, "Post-retirement startup derives ownership without deleted raw locators or stale pending data");
  const committedJournal = await readFile(lifecycle.journalPath), partial = Buffer.from("partial fixture ciphertext");
  await writeFile(lifecycle.journalPath + ".pending", partial);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "Corrupt journal pending cannot receive a startup cleanup receipt");
  await rejects(lifecycle.runGoogleRetirementBatch(), "GOOGLE_LIFECYCLE_STORAGE");
  check((await readFile(lifecycle.journalPath + ".pending")).equals(partial) && (await readFile(lifecycle.journalPath)).equals(committedJournal), "Corrupt pending preserves all bytes for explicit repair");
  await unlink(lifecycle.journalPath + ".pending");
  const unknownCopy = join(paths.lifecycle, "old-random-journal.tmp"); await writeFile(unknownCopy, committedJournal);
  check(!(await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "Unknown historical journal copies block startup rather than disappearing from the indexed-store claim");
  await rejects(lifecycle.runGoogleRetirementBatch(), "GOOGLE_LIFECYCLE_COVERAGE");
  check((await readFile(unknownCopy)).equals(committedJournal), "Unindexed encrypted copies are preserved for controlled repair");
  await unlink(unknownCopy);
  check((await readNativeGoogleStartupPlan(env, { quiescent: true })).complete, "Explicit fixture repair restores complete startup without clearing project repair barrier");
  console.log(`Google indexed-store retirement checks passed: ${checks}`);
} finally { assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true }); }
