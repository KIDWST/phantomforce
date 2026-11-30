import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { AccessSession } from "../src/access/session.js";
import { createGoogleGrantLifecycle, type GoogleLifecycleHumanActor } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantBindingId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { readGmailInbox, GMAIL_READONLY_SCOPE, type GmailInboxBinding, type GmailInboxContinuation } from "../src/connectors/gmail-inbox-reader.js";
import { createGmailMailboxAccessPolicy, createGmailMailboxAuthorizer, replaceGmailMailboxDelegates } from "../src/connectors/gmail-mailbox-access.js";
import { gmailMailboxFamilyId, type GmailMailboxBatch } from "../src/connectors/gmail-mailbox-cache.js";
import { createGoogleOAuthStart, consumeGoogleOAuthState, type GoogleOAuthStateContext } from "../src/connectors/google-oauth-state.js";
import { nativeGoogleAuthorizationFixture } from "./native-youtube-authorization-fixture.js";

// Actual coordinator, credential vault, encrypted cache, authorizer and reader.
// Only Google transport and current-session sources are synthetic fixtures.
// No production files, provider grants or network calls are used.
const root = await mkdtemp(join(tmpdir(), "phantomforce-mailbox-integration-"));
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-integration-master-secret-32-or-more-characters" };
const projectId = "fixture-mailbox-integration", clientId = "fixture-integration.apps.googleusercontent.com";
const grant: GoogleGrantBinding = { tenantId: "hot-flash-docs", identity: { projectId, clientId, principal: { issuer: "https://accounts.google.com", subject: "fixture-subject" },
  authorizationContext: { kind: "gmail_mailbox", authorizationId: randomBytes(32).toString("base64url") } },
  resourceType: "gmail_mailbox", resourceId: "fixture-subject" };
function session(userId: string, role: "owner" | "member"): AccessSession {
  const authSessionId = "fixture-login-session-" + userId;
  return { id: "db:" + authSessionId, label: "Fixture", role: "client", canManageAccess: false, userId, authSessionId,
    businessTenantId: grant.tenantId, orgId: grant.tenantId, subscriptionActive: false,
    memberships: [{ orgId: grant.tenantId, orgName: "Fixture brand", role }] };
}
const owner = session("fixture-owner", "owner"), reader = session("fixture-reader", "member"), outsider = session("fixture-member", "member");
const currentSessions = new Map([owner, reader, outsider].map(value => [value.authSessionId!, value]));
const actor = (value: AccessSession): GoogleLifecycleHumanActor => ({ kind: "human", actorId: value.userId!, sessionId: value.authSessionId! });
let mailboxBinding: GmailInboxBinding, savedPolicy: ReturnType<typeof createGmailMailboxAccessPolicy>;
const epoch = "fixture-mailbox-epoch-0000001";
let checks = 0, providerCalls = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(promise: Promise<unknown>, code?: string) {
  await assert.rejects(promise, (error: unknown) => {
    const value = error as { code?: string; message?: string };
    return Boolean(value.code && (!code || value.code === code) && !/Sensitive fixture|fixture-integration-access/u.test(value.message || ""));
  }); checks++;
}
const lifecycle = createGoogleGrantLifecycle({ root: join(root, "journal"), vault: { root: join(root, "vault"), env }, env,
  registry: { projectId, revision: 1, clientIds: [clientId], legacyCoverage: "complete-managed" },
  authorize: async ({ actor: caller, action, tenantIds }) => {
    if (caller.kind !== "human") return false;
    const current = currentSessions.get(caller.sessionId);
    return Boolean(current && current.userId === caller.actorId && tenantIds.every(tenantId => current.memberships?.some(value => value.orgId === tenantId
      && (action === "read" || value.role === "owner" || value.role === "admin"))));
  },
  mailbox: { root: join(root, "cache"), policyRoot: join(root, "policies"), authorize: async (caller, request, policyContext) => {
    if (caller.kind !== "human") throw new Error("fixture-session-unavailable");
    const current = currentSessions.get(caller.sessionId);
    if (!current || current.userId !== caller.actorId) throw new Error("fixture-session-unavailable");
    const authorize = createGmailMailboxAuthorizer({ ...current, businessTenantId: request.resource.tenantId, orgId: request.resource.tenantId }, {
      loadCurrentSession: async id => currentSessions.get(id), loadPolicy: () => policyContext.loadPolicy(),
      assertLifecycle: policyContext.assertLifecycle,
    });
    return authorize(request);
  } },
});
const total = 17, subject = "Sensitive fixture message", body = "Sensitive fixture message body kept only in encrypted mailbox storage.";
const ref = (index: number) => ({ id: "message-" + index, threadId: "thread-" + index });
const profileHistory = () => historyMode ? "102" : "100";
let historyMode = false;
const provider = (async (resource: URL | RequestInfo, init?: RequestInit) => {
  providerCalls++;
  const url = new URL(String(resource));
  assert.equal(url.origin, "https://gmail.googleapis.com"); assert.equal(init?.method, "GET"); assert.equal(init?.redirect, "error");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-integration-access");
  const json = (value: unknown) => new Response(JSON.stringify(value));
  if (url.pathname.endsWith("/profile")) return json({ emailAddress: mailboxBinding.mailboxEmail, historyId: profileHistory() });
  if (url.pathname.endsWith("/history")) {
    assert.equal(url.searchParams.get("startHistoryId"), "100");
    return json({ historyId: "102", history: [{ id: "101", messagesDeleted: [{ message: ref(1) }] },
      { id: "102", labelsRemoved: [{ message: ref(2), labelIds: ["UNREAD"] }] }] });
  }
  if (url.pathname.endsWith("/messages")) {
    const offset = Number(url.searchParams.get("pageToken") || "0"), size = Number(url.searchParams.get("maxResults"));
    const end = Math.min(total, offset + size);
    return json({ messages: Array.from({ length: end - offset }, (_, index) => ref(offset + index + 1)), ...(end < total ? { nextPageToken: String(end) } : {}) });
  }
  const match = /\/messages\/message-(\d+)$/u.exec(url.pathname); assert.ok(match);
  const index = Number(match[1]);
  return json({ ...ref(index), historyId: historyMode ? "102" : "100", internalDate: "1795980000000", labelIds: historyMode && index === 2 ? ["INBOX"] : ["INBOX", "UNREAD"],
    snippet: body, payload: { mimeType: "text/plain", filename: "", headers: [{ name: "Subject", value: subject + " " + index }, { name: "From", value: "Fixture sender <fixture@example.test>" }],
      body: { size: Buffer.byteLength(body), data: Buffer.from(body).toString("base64url") } } });
}) as typeof fetch;
try {
  await lifecycle.initialize();
  const fence = await lifecycle.captureAuthorizationFence(actor(owner), { tenantId: grant.tenantId, clientId });
  const authorization = await nativeGoogleAuthorizationFixture({ binding: grant, actor: actor(owner), authorizationFence: fence, feature: "gmail-inbox",
    root: join(root, "authorization-proof"), now: Date.now(), tokens: { accessToken: "fixture-integration-access", refreshToken: "fixture-integration-refresh",
      scopes: ["openid", "email", GMAIL_READONLY_SCOPE], expiresAt: new Date(Date.now() + 3600000).toISOString() } });
  const connected = await lifecycle.connect(actor(owner), { ...grant, capabilities: ["gmail.readonly"] }, authorization.tokens,
    { credentialRevision: 0, bindingRevision: 0, authorizationFence: fence, authorizationReceipt: authorization.authorizationReceipt,
      authorizationAttemptVersion: authorization.authorizationAttemptVersion });
  mailboxBinding = { tenantId: grant.tenantId, connectionId: googleGrantBindingId(grant), principalId: grant.identity.principal.subject,
    mailboxEmail: "fixture@example.test", revision: String(connected.bindingRevision) };
  savedPolicy = createGmailMailboxAccessPolicy(owner, mailboxBinding, { epoch });
  let policyDocumentRevision = (await lifecycle.prepareMailboxPolicy(actor(owner), grant, mailboxBinding,
    { epoch, expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy: savedPolicy })).revision;
  await lifecycle.activateMailbox(actor(owner), grant, mailboxBinding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch });
  const familyId = gmailMailboxFamilyId({ tenantId: mailboxBinding.tenantId, connectionId: mailboxBinding.connectionId, principalId: mailboxBinding.principalId, mailboxEmail: mailboxBinding.mailboxEmail });
  const read = (who = owner) => lifecycle.readMailbox(actor(who), grant, familyId);
  const stageMeta = () => lifecycle.readMailboxStage(actor(owner), grant, familyId);
  let batches = 0, seen = new Set<string>();
  while (batches++ < 50) {
    const meta = await stageMeta(), continuation = meta.stage?.continuation?.state as GmailInboxContinuation | undefined;
    // Provider requests intentionally run outside project/resource/leaf locks.
    const result = await readGmailInbox({ binding: mailboxBinding, proof: { verified: true, principalId: mailboxBinding.principalId, mailboxEmail: mailboxBinding.mailboxEmail, scopes: [GMAIL_READONLY_SCOPE] },
      accessToken: "fixture-integration-access", continuation }, { fetcher: provider, limits: { pageSize: 3, maxMessages: 3, maxRequests: 4, maxMessagePages: 1 } });
    check(Boolean(result.binding && (result.continuation || result.cursor)), "Every bounded batch has a valid continuation or complete cursor");
    for (const item of result.items) { check(!seen.has(item.id), "Resumed batches do not re-fetch their first messages"); seen.add(item.id); }
    const batch: Omit<GmailMailboxBatch, "epoch"> = { expectedRevision: meta.revision, syncId: "fixture-snapshot-sync-00001", mode: "snapshot", anchorHistoryId: "100",
      items: result.items, deletions: result.deletedMessageIds, labelChanges: result.labelChanges, complete: result.coverage.complete, cursor: result.cursor,
      continuation: result.continuation ? { binding: mailboxBinding, state: result.continuation } : null };
    const staged = await lifecycle.stageMailbox(actor(owner), grant, familyId, batch);
    check((await read()).committed.cursor === null, "Partial staging does not advance the live cursor or reveal an incomplete snapshot");
    if (result.coverage.complete) { await lifecycle.commitMailbox(actor(owner), grant, familyId, { expectedRevision: staged.revision, syncId: batch.syncId }); break; }
  }
  const initial = await read();
  check(batches > 1 && seen.size === total && initial.committed.items.length === total && initial.committed.cursor?.historyId === "100", "Reader, staging, encryption and coordinator promote a complete multi-batch mailbox atomically");
  await rejects(read(outsider));
  check((await read()).committed.items.length === total, "Denied member reads do not block the owner's mailbox");
  savedPolicy = replaceGmailMailboxDelegates(owner, savedPolicy, { expectedRevision: savedPolicy.revision, delegates: [{ userId: reader.userId!, permissions: ["read"] }] },
    { currentMemberUserIds: [owner.userId!, reader.userId!, outsider.userId!] });
  policyDocumentRevision = (await lifecycle.prepareMailboxPolicy(actor(owner), grant, mailboxBinding,
    { epoch, expectedRevision: policyDocumentRevision, expectedBinding: mailboxBinding, expectedEpoch: epoch, policy: savedPolicy })).revision;
  check((await read(reader)).committed.items.length === total, "Explicit current mailbox delegates can read without inheriting billing writes");
  const beforeDenied = await read();
  await rejects(lifecycle.patchMailboxTriage(actor(reader), grant, familyId,
    { expectedRevision: beforeDenied.revision, itemId: ref(2).id, expectedItemVersion: 1, patch: { notes: "Unauthorized edit" } }));
  check((await read()).committed.items.find(row => row.message.id === ref(2).id)?.triage.notes === "", "Denied triage leaves data and legitimate mailbox access intact");
  const beforeNotes = await read();
  await lifecycle.patchMailboxTriage(actor(owner), grant, familyId, { expectedRevision: beforeNotes.revision, itemId: ref(2).id, expectedItemVersion: 1,
    patch: { notes: "Sensitive fixture triage note", priority: "high" } });
  const afterNotes = await read();
  await rejects(lifecycle.patchMailboxTriage(actor(owner), grant, familyId, { expectedRevision: beforeNotes.revision, itemId: ref(2).id, expectedItemVersion: 1,
    patch: { notes: "Stale overwrite" } }));
  check((await read()).revision === afterNotes.revision, "An ordinary optimistic conflict does not wedge the grant or overwrite newer triage");
  historyMode = true;
  const history = await readGmailInbox({ binding: mailboxBinding, proof: { verified: true, principalId: mailboxBinding.principalId, mailboxEmail: mailboxBinding.mailboxEmail, scopes: [GMAIL_READONLY_SCOPE] },
    accessToken: "fixture-integration-access", cursor: afterNotes.committed.cursor! }, { fetcher: provider });
  check(history.coverage.complete && history.cursor?.historyId === "102", "History deletions and labels finish at a complete provider cursor");
  const historyStage = await lifecycle.stageMailbox(actor(owner), grant, familyId, { expectedRevision: afterNotes.revision, syncId: "fixture-history-sync-00001", mode: "history", anchorHistoryId: "100",
    items: history.items, deletions: history.deletedMessageIds, labelChanges: history.labelChanges, continuation: null, complete: true, cursor: history.cursor });
  await lifecycle.commitMailbox(actor(owner), grant, familyId, { expectedRevision: historyStage.revision, syncId: "fixture-history-sync-00001" });
  const updated = await read();
  check(updated.committed.items.length === total - 1 && !updated.committed.items.some(row => row.message.id === ref(1).id), "A provider deletion purges its cached content and triage");
  const second = updated.committed.items.find(row => row.message.id === ref(2).id)!;
  check(!second.message.labels.includes("UNREAD") && second.triage.notes === "Sensitive fixture triage note", "Authoritative label refresh preserves encrypted private triage");
  currentSessions.delete(reader.authSessionId!);
  await rejects(read(reader));
  const beforeRevokeFence = await lifecycle.captureAuthorizationFence(actor(owner), { tenantId: grant.tenantId, clientId });
  const pendingContext: GoogleOAuthStateContext = { tenantId: grant.tenantId, sessionId: owner.authSessionId!, actorId: owner.userId!,
    client: { projectId, clientId, redirectUri: "https://app.example.test/api/google/callback" }, feature: "gmail-inbox",
    authorizationId: grant.identity.authorizationContext!.authorizationId, connectionRevision: connected.bindingRevision, authorizationFence: beforeRevokeFence };
  const stateOptions = { root: join(root, "pending-oauth"), secret: env.PHANTOMFORCE_OAUTH_VAULT_SECRET };
  const pendingStart = await createGoogleOAuthStart(pendingContext, stateOptions), opaqueState = new URL(pendingStart.authorizationUrl).searchParams.get("state")!;
  const preview = await lifecycle.previewRevocation(actor(owner), grant.identity);
  const operation = await lifecycle.beginRevocation(actor(owner), { previewId: preview.previewId, impactDigest: preview.impactDigest, idempotencyKey: "fixture-revoke-idempotency-0001" });
  await rejects(read());
  await rejects(lifecycle.load(actor(owner), grant, "gmail.readonly"));
  check((await lifecycle.operationStatus(actor(owner), operation.operationId)).blocked, "Revocation blocks both cached mail and credential loads immediately");
  let cleanup = await lifecycle.operationStatus(actor(owner), operation.operationId);
  for (let index = 0; index < 10 && !cleanup.localComplete; index++) cleanup = await lifecycle.purgeRevocationBatch(actor(owner), operation.operationId, 1);
  check(cleanup.localComplete && !cleanup.complete, "Bounded purge covers credentials, mail, triage, staging and canonical ACL while remote confirmation remains separate");
  const revoked = await lifecycle.runRemoteRevocationAttempt(actor(owner), operation.operationId, async ({ token, signal }) => {
    assert.ok(token && !signal.aborted); return "confirmed";
  });
  check(revoked.complete && revoked.remote === "confirmed", "Only complete local cleanup plus confirmed fixture revocation finalizes the operation");
  const afterRevokeFence = await lifecycle.captureAuthorizationFence(actor(owner), { tenantId: grant.tenantId, clientId });
  check(afterRevokeFence.projectAuthEpoch > beforeRevokeFence.projectAuthEpoch, "The project fence advances across revocation for all pending principals");
  await rejects(consumeGoogleOAuthState(opaqueState, { ...pendingContext, authorizationFence: afterRevokeFence }, stateOptions), "OAUTH_STATE_INVALID");
  async function files(directory: string): Promise<string[]> {
    const output: string[] = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name); if (entry.isDirectory()) output.push(...await files(path)); else output.push(path);
    }
    return output;
  }
  const storedFiles = await files(root);
  for (const path of storedFiles) {
    const raw = await readFile(path, "utf8");
    check(!raw.includes(subject) && !raw.includes(body) && !raw.includes("Sensitive fixture triage note") && !raw.includes("fixture-integration-access"), "No stored project/vault/cache file contains plaintext mail, triage or credential material");
  }
  check(providerCalls > total, "Fixture exercised profile, pagination and message transports rather than seeded cache data");
  console.log(`Gmail mailbox integration: ${checks} checks passed (actual stores, ACLs, gates and OAuth state; synthetic Google and login sources).`);
} finally {
  const target = resolve(root), parent = resolve(tmpdir()) + sep;
  assert.ok(target.startsWith(parent) && target.includes("phantomforce-mailbox-integration-"));
  await rm(target, { recursive: true, force: true });
}
