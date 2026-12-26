import assert from "node:assert/strict";
import fs, { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createDecipheriv, createHash } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { nativeGmailFixture, fixtureClient } from "./native-gmail-fixture.js";
import { createNativeGmailRuntime } from "../src/connectors/native-gmail-runtime.js";
import { googleGrantBindingId, googleGrantDocumentPath, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";

let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
async function rejects(promise: Promise<unknown>, code?: string) { await assert.rejects(promise, error => !code || (error as { code?: string }).code === code); checks++; }
async function privateFixtureJournal(root: string, master: string) {
  const file = (await readdir(root)).find(name => /^gproject_[a-f0-9]{64}\.json$/u.test(name))!;
  const envelope = JSON.parse(await readFile(join(root, file), "utf8")), key = createHash("sha256").update("phantomforce:google-grant-lifecycle:v1\0").update(master).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.google-lifecycle", 1, envelope.projectDigest, envelope.revision, envelope.keyId]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8"));
}
const fixture = await nativeGmailFixture();
try {
  const runtime = fixture.runtime, ctx = fixture.ctx;
  const setup = createNativeGmailRuntime({ ...fixture.options, env: { ...fixture.env, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: "[]" } });
  equal((await setup.list(ctx)).readiness.state, "configuration_required", "Unconfigured registry is setup, never a fake live mailbox");
  const beforeSetup = fixture.calls.length;
  await rejects(setup.start(ctx, { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: true } }), "NATIVE_GMAIL_SETUP");
  equal(fixture.calls.length, beforeSetup, "Setup failure makes zero provider requests"); await setup.close();
  const empty = await runtime.list(ctx); equal([empty.canManage, empty.mailboxes.length, empty.connectionVersion], [true, 0, 0], "Fresh owner receives an empty dedicated slot CAS");
  await rejects(runtime.start(fixture.delegateCtx, { clientKey: fixtureClient.key, intent: "connect", expectedConnectionVersion: 0, routing: { mode: "dedicated" }, autoSync: { enabled: false } }), "NATIVE_GMAIL_MANAGER");
  const startBody = { clientKey: fixtureClient.key, intent: "connect" as const, expectedConnectionVersion: 0, routing: { mode: "dedicated" as const }, autoSync: { enabled: true } };
  const start = await runtime.start(ctx, startBody), sameStart = await runtime.start(ctx, startBody);
  equal([sameStart.attemptId, sameStart.attemptVersion, sameStart.authorizationUrl], [start.attemptId, start.attemptVersion, start.authorizationUrl], "Lost start response safely reuses exact current-login pending URL");
  const code = fixture.authorize(start);
  const callsBeforeWrongLogin = fixture.calls.length;
  await rejects(runtime.complete({ ...ctx, authSessionId: "another-native-session-123456" }, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code }), "NATIVE_GMAIL_ACCESS");
  await rejects(runtime.complete({ ...ctx, tenantId: "gridiron-queens" }, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code }), "NATIVE_GMAIL_ATTEMPT");
  equal(fixture.calls.length, callsBeforeWrongLogin, "Cross-login and cross-tenant callbacks never exchange codes");
  const connected = await runtime.complete(ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code });
  check("received" in connected && connected.received && connected.mailbox?.readReady, "Actual state/token/OIDC/profile/vault/ACL/cache install yields a verified connected receipt");
  if (!("connectionId" in connected)) throw new Error("Missing fixture install"); const id = connected.connectionId;
  equal([connected.connectionVersion, connected.mailbox.sendReady, connected.mailbox.autoSync.enabled], [1, false, true], "Initial install explicitly approves read-only recurring sync");
  const codeCalls = fixture.calls.filter(call => call.url.includes("oauth2.googleapis.com/token")).length;
  const replay = await runtime.complete(ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code });
  check("received" in replay && replay.received, "Completed callback retry returns the installed receipt"); equal(fixture.calls.filter(call => call.url.includes("oauth2.googleapis.com/token")).length, codeCalls, "One-time completion does not repeat code exchange");
  const deniedList = await runtime.list(fixture.delegateCtx); equal(deniedList.mailboxes, [], "Ordinary member cannot discover mailbox identities or message counts"); check(!("connectionVersion" in deniedList) && !("clients" in deniedList), "Nonmanager list contains no hidden slot or provider client inventory");
  await rejects(runtime.messages(fixture.delegateCtx, id), "GOOGLE_LIFECYCLE_AUTHORITY");
  let sync = await runtime.sync(ctx, id, { expectedConnectionVersion: 1 });
  check(sync.sync.stage.pending && sync.sync.committedRevision === 1, "Capped fetch is staged without claiming committed messages");
  equal((await runtime.messages(ctx, id)).items.length, 0, "Incomplete snapshot does not replace committed cache");
  for (let count = 0; sync.sync.stage.pending && count < 10; count++) sync = await runtime.sync(ctx, id, { expectedConnectionVersion: 1 });
  check(!sync.sync.stage.pending, "Durable bounded continuations eventually finish the 17-message snapshot");
  const page = await runtime.messages(ctx, id, { limit: 5 }); equal(page.items.length, 5, "Mailbox response paginates committed items"); check(Boolean(page.page.nextCursor) && page.items.every(item => typeof item.bodyTruncated === "boolean"), "Page cursor is opaque and text truncation is explicit");
  const second = await runtime.messages(ctx, id, { limit: 50, cursor: page.page.nextCursor! }); equal(second.items.length, 12, "Cache-only paging covers remaining messages");
  check(!JSON.stringify(page).includes("historyId") && !JSON.stringify(page).includes("refreshToken") && !JSON.stringify(page).includes("accessToken"), "No provider cursors or credentials cross mailbox HTTP DTOs");
  await rejects(runtime.messages({ ...ctx, authSessionId: fixture.delegateCtx.authSessionId, userId: fixture.delegateCtx.userId }, id, { cursor: page.page.nextCursor! }));
  const triaged = await runtime.triage(ctx, id, "m_1", { expectedConnectionVersion: 1, expectedCacheRevision: page.cacheRevision, expectedItemVersion: 1, patch: { notes: "Private native concern", categoryId: "concerns", status: "waiting" } });
  equal([triaged.item.triage.notes, triaged.item.version], ["Private native concern", 2], "Dedicated triage mutates encrypted metadata only");
  await rejects(runtime.triage(ctx, id, "m_1", { expectedConnectionVersion: 1, expectedCacheRevision: page.cacheRevision, expectedItemVersion: 1, patch: { notes: "stale" } }), "GMAIL_CACHE_CONFLICT");
  equal((await runtime.messages(ctx, id)).items.length, 17, "Stale triage never wedges owner reads");
  await fixture.addDelegate(["read"]);
  const delegated = await runtime.list(fixture.delegateCtx); check(delegated.mailboxes[0]?.readReady && !delegated.mailboxes[0].access.sync && !delegated.mailboxes[0].access.triage, "Canonical explicit delegate sees only approved mailbox operations");
  await rejects(runtime.sync(fixture.delegateCtx, id, { expectedConnectionVersion: 1 }));
  fixture.onCategories(async () => { fixture.onCategories(null); await fixture.addDelegate([]); });
  await rejects(runtime.messages(fixture.delegateCtx, id));
  equal((await runtime.list(fixture.delegateCtx)).mailboxes, [], "Delegate removal during awaited categories cannot return already-read private message text or identity");
  fixture.deleteMessage("m_2"); await runtime.sync(ctx, id, { expectedConnectionVersion: 1 });
  const history = await runtime.messages(ctx, id); equal(history.items.length, 16, "History deletion removes cached body and triage"); check(history.items.find(item => item.id === "m_1")?.labels.includes("STARRED"), "History label changes apply to the correct message");
  const reapproved = await runtime.settings(ctx, id, { expectedConnectionVersion: 1, autoSync: { enabled: true } }); equal(reapproved.connectionVersion, 2, "Explicit automatic-sync approval snapshots current ACL after delegation change");
  fixture.setLogin(false); const autoBefore = fixture.calls.length; fixture.advance(61_000);
  const worker = await runtime.runMaintenanceBatch({ limit: 5, budgetMs: 10_000 }); check(worker.synced === 1 && fixture.calls.length > autoBefore, "Recurring worker sync continues without borrowing the expired human login");
  await rejects(runtime.list(ctx), "NATIVE_GMAIL_ACCESS");
  fixture.setStableRole("member"); fixture.advance(61_000); const beforeDemotion = fixture.calls.length;
  const paused = await runtime.runMaintenanceBatch({ limit: 5, budgetMs: 10_000 }); check(paused.paused >= 1, "Stable approver demotion pauses automatic sync"); equal(fixture.calls.length, beforeDemotion, "Demoted approver triggers no provider fetch");
  fixture.setLogin(true); fixture.setStableRole("owner");
  const oldMessages = await runtime.messages(ctx, id), reconnect = await runtime.start(ctx, { clientKey: fixtureClient.key, intent: "reconnect", connectionId: id, expectedConnectionVersion: 2, routing: { mode: "dedicated" }, autoSync: { enabled: false } });
  equal((await runtime.messages(ctx, id)).items.length, oldMessages.items.length, "Reconnect popup leaves current mailbox readable");
  const wrong = fixture.authorize(reconnect, { subject: "209876543210123456789", email: "other@example.test" });
  await rejects(runtime.complete(ctx, { attemptId: reconnect.attemptId, attemptVersion: reconnect.attemptVersion, expectedConnectionVersion: 2, ...wrong }), "NATIVE_GMAIL_ACCOUNT");
  equal((await runtime.messages(ctx, id)).items.find(item => item.id === "m_1")?.triage.notes, "Private native concern", "Wrong Google account cannot overwrite the connected cache");
  const proper = await runtime.start(ctx, { clientKey: fixtureClient.key, intent: "reconnect", connectionId: id, expectedConnectionVersion: 2, routing: { mode: "dedicated" }, autoSync: { enabled: false } }), properCode = fixture.authorize(proper);
  const reconnected = await runtime.complete(ctx, { attemptId: proper.attemptId, attemptVersion: proper.attemptVersion, expectedConnectionVersion: 2, ...properCode });
  check("received" in reconnected && reconnected.connectionVersion === 3, "Same-account reconnect publishes a new connection version only after durable rebind");
  const preserved = await runtime.messages(ctx, id); equal([preserved.items.length, preserved.items.find(item => item.id === "m_1")?.triage.notes], [16, "Private native concern"], "Reconnect preserves committed mail and private triage");
  await runtime.prepareConfigurationChange();
  const publicClient = (({ clientSecret: _secret, ...client }) => ({ ...client, secretConfigured: true }))(fixtureClient);
  equal(await runtime.configurationChangeAllowed({ clients: [publicClient], legacyCoverage: "complete-managed" }, { clients: [{ ...publicClient, clientId: "changed.apps.googleusercontent.com" }], legacyCoverage: "complete-managed" }), false, "Active identities cannot be changed through operator config");
  await runtime.finishConfigurationChange(false); equal((await runtime.messages(ctx, id)).items.length, 16, "Rejected config edit resumes the old exact runtime");
  await runtime.prepareConfigurationChange(); check(await runtime.configurationChangeAllowed({ clients: [publicClient], legacyCoverage: "complete-managed" }, { clients: [publicClient], legacyCoverage: "complete-managed" }), "Same-identity secret rotation accepts public no-secret proof"); await runtime.finishConfigurationChange(false);
  const beforeDisconnect = fixture.calls.length, disconnected = await runtime.disconnect(ctx, id, { expectedConnectionVersion: 3 }); equal([disconnected.connectionVersion, disconnected.providerRevoked, disconnected.mailbox], [4, false, null], "Local disconnect purges this binding without pretending remote revoke"); equal(fixture.calls.length, beforeDisconnect, "Local disconnect performs zero provider calls");
  const after = await runtime.list(ctx); equal([after.mailboxes.length, after.connectionVersion], [0, 4], "Disconnected dedicated slot retains a monotonic connect CAS");
  const slotForCursor = await fixture.store.read(ctx.tenantId);
  await fixture.store.update("gridiron-queens", { expectedRevision: 0 }, draft => { draft.version = 1; });
  await fixture.store.update("client-chicagoshots", { expectedRevision: 0 }, draft => { draft.version = 1; });
  const cursorBatch = await runtime.runMaintenanceBatch({ limit: 1, budgetMs: 5000 }); check(cursorBatch.nextCursor, "Maintenance keeps a private bounded continuation across workspaces");
  fixture.advance(65_000); const resumedCursor = await runtime.runMaintenanceBatch({ limit: 1, budgetMs: 5000 }); check(resumedCursor.visited > 0, "An expired maintenance cursor resets and resumes instead of wedging every later batch");
  check(!JSON.stringify(await fixture.store.read(ctx.tenantId)).includes("Private native concern"), "Slot journal never stores mailbox bodies or triage");
  for (const file of await readdir(runtime.roots.attempts)) if (file.endsWith(".json")) { const raw = await readFile(join(runtime.roots.attempts, file), "utf8"); check(!raw.includes("brand@example.test") && !raw.includes("fixture-native-owner-session"), "Connection/attempt metadata is encrypted at rest"); }
  await runtime.close();
  const emptyFixture = await nativeGmailFixture();
  try {
    const oldRuntime = emptyFixture.runtime;
    const oldPublic = (({ clientSecret: _secret, ...client }) => ({ ...client, secretConfigured: true }))(fixtureClient), correctedPublic = { ...oldPublic, clientId: "corrected-native-client.apps.googleusercontent.com" };
    await oldRuntime.prepareConfigurationChange();
    check(await oldRuntime.configurationChangeAllowed({ clients: [oldPublic], legacyCoverage: "complete-managed" }, { clients: [], legacyCoverage: "complete-managed" }), "A never-initialized project can be removed before any private directory exists");
    await oldRuntime.finishConfigurationChange(false);
    const start = await oldRuntime.start(emptyFixture.ctx, startBody), originalSlot = await emptyFixture.store.read(emptyFixture.ctx.tenantId), oldAttempt = originalSlot.attempt!;
    const originalProjectRoot = oldRuntime.roots.projects[0], journalName = (await readdir(originalProjectRoot.lifecycle)).find(name => name.endsWith(".json"))!, journalPath = join(originalProjectRoot.lifecycle, journalName), originalJournal = await readFile(journalPath, "utf8");
    await oldRuntime.prepareConfigurationChange();
    equal(await oldRuntime.configurationChangeAllowed({ clients: [oldPublic], legacyCoverage: "complete-managed" }, { clients: [], legacyCoverage: "complete-managed" }), false, "Removing a persisted empty project is rejected before any cancellation or reconciliation");
    await oldRuntime.finishConfigurationChange(false);
    equal(await emptyFixture.store.read(emptyFixture.ctx.tenantId), originalSlot, "Rejected project retirement leaves the pending slot bytes and revisions unchanged");
    equal(await readFile(journalPath, "utf8"), originalJournal, "Rejected project retirement preserves the authenticated project journal unchanged");
    const restartPlan = createNativeGmailRuntime(emptyFixture.options);
    check(restartPlan.roots.projects.some(project => project.root === originalProjectRoot.root), "Unchanged saved configuration still recognizes the persisted project on restart"); await restartPlan.close();
    await oldRuntime.prepareConfigurationChange();
    check(await oldRuntime.configurationChangeAllowed({ clients: [oldPublic], legacyCoverage: "complete-managed" }, { clients: [correctedPublic], legacyCoverage: "complete-managed" }), "Failed first-popup client typo can reconcile an actual empty project journal without secrets");
    await oldRuntime.finishConfigurationChange(false);
    const restarted = await oldRuntime.start(emptyFixture.ctx, startBody), currentAttempt = (await emptyFixture.store.read(emptyFixture.ctx.tenantId)).attempt!;
    check(currentAttempt.authorizationFence!.projectAuthEpoch > oldAttempt.authorizationFence!.projectAuthEpoch && currentAttempt.authorizationFence!.registryRevision > oldAttempt.authorizationFence!.registryRevision, "Rejected operator save rolls empty registry back with newer fences rather than reviving old state");
    equal(new URL(restarted.authorizationUrl).searchParams.get("client_id"), fixtureClient.clientId, "Rolled-back runtime still uses its original exact OAuth client");
    await oldRuntime.prepareConfigurationChange();
    check(await oldRuntime.configurationChangeAllowed({ clients: [oldPublic], legacyCoverage: "complete-managed" }, { clients: [correctedPublic], legacyCoverage: "complete-managed" }), "Empty journal can safely accept the corrected client on retry");
    const replacementEnv = { ...emptyFixture.env, PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([{ ...fixtureClient, clientId: correctedPublic.clientId }]) };
    await oldRuntime.close(); await oldRuntime.finishConfigurationChange(true); const replacement = emptyFixture.replaceRuntime(replacementEnv);
    const correctedStart = await replacement.start(emptyFixture.ctx, startBody); equal(new URL(correctedStart.authorizationUrl).searchParams.get("client_id"), correctedPublic.clientId, "Fresh runtime reads persisted per-project registry revision after identity correction");
  } finally { await emptyFixture.close(); }
  const unknownFixture = await nativeGmailFixture();
  try {
    const paths = unknownFixture.runtime.roots.projects[0]; await mkdir(paths.vault, { recursive: true }); const unknown = join(paths.vault, "ggc_" + "a".repeat(64) + ".json"); await writeFile(unknown, "synthetic unknown encrypted provider payload");
    const oldPublic = (({ clientSecret: _secret, ...client }) => ({ ...client, secretConfigured: true }))(fixtureClient);
    await unknownFixture.runtime.prepareConfigurationChange();
    equal(await unknownFixture.runtime.configurationChangeAllowed({ clients: [oldPublic], legacyCoverage: "complete-managed" }, { clients: [], legacyCoverage: "complete-managed" }), false, "An existing unindexed project root cannot be removed from configuration");
    await unknownFixture.runtime.finishConfigurationChange(false);
    equal(await readFile(unknown, "utf8"), "synthetic unknown encrypted provider payload", "Missing journal never authorizes removing or resetting unindexed provider data");
  } finally { await unknownFixture.close(); }
  const interrupted = await nativeGmailFixture();
  try {
    const start = await interrupted.runtime.start(interrupted.ctx, startBody), code = interrupted.authorize(start), paths = interrupted.runtime.roots.projects[0];
    const attempt = (await interrupted.store.read(interrupted.ctx.tenantId)).attempt!;
    const binding: GoogleGrantBinding = { tenantId: interrupted.ctx.tenantId, identity: { projectId: fixtureClient.projectId, clientId: fixtureClient.clientId, principal: { issuer: "https://accounts.google.com", subject: "109876543210123456789" }, authorizationContext: { kind: "gmail_mailbox", authorizationId: attempt.authorizationId! } }, resourceType: "gmail_mailbox", resourceId: "109876543210123456789" };
    const leaf = googleGrantDocumentPath(binding.identity, { root: paths.vault }), originalOpen = fs.open;
    let intentSeen = false;
    // Fault exactly the first attempted vault write. Pre-creating an unindexed
    // lock is now correctly rejected by managed-root inventory before the WAL.
    fs.open = (async (...args: Parameters<typeof fs.open>) => {
      if (String(args[0]) === leaf + ".pending" && args[1] === "wx") {
        const slot = await interrupted.store.read(interrupted.ctx.tenantId), journal = await privateFixtureJournal(paths.lifecycle, interrupted.env.PHANTOMFORCE_OAUTH_VAULT_SECRET);
        intentSeen = slot.attempt?.phase === "installing" && googleGrantBindingId(slot.attempt.candidate!.binding) === googleGrantBindingId(binding)
          && journal.groups.some((group: { state: string; pendingMutation: { kind: string; bindingId: string } | null }) => group.state === "blocked" && group.pendingMutation?.kind === "connect" && group.pendingMutation.bindingId === googleGrantBindingId(binding));
        throw Object.assign(new Error("Synthetic exact vault write interruption"), { code: "EACCES" });
      }
      return originalOpen(...args);
    }) as typeof fs.open;
    syncBuiltinESMExports();
    try { await rejects(interrupted.runtime.complete(interrupted.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code }), "EACCES"); }
    finally { fs.open = originalOpen; syncBuiltinESMExports(); }
    check(intentSeen, "Authenticated initial-install WAL names the exact candidate before its first vault write");
    const beforeRepair = interrupted.calls.length, recovered = await interrupted.runtime.recoverAttempt(interrupted.ctx, start.attemptId, start.attemptVersion);
    check("errorCode" in recovered && recovered.errorCode === "FRESH_AUTHORIZATION_REQUIRED", "Pre-vault install interruption safely clears only its exact uncommitted intent");
    equal(interrupted.calls.length, beforeRepair, "Initial-install recovery never replays the consumed code");
    const repairedJournal = await privateFixtureJournal(paths.lifecycle, interrupted.env.PHANTOMFORCE_OAUTH_VAULT_SECRET);
    check(!JSON.stringify(repairedJournal).includes(binding.identity.principal.subject), "Failed fresh install recovery removes its uninstalled raw Google principal from the journal");
    check(repairedJournal.groups.every((group: { principal: unknown; bindings: unknown[]; resources: unknown[]; youtubeResources: unknown[] }) => group.principal === null && !group.bindings.length && !group.resources.length && !group.youtubeResources.length), "Empty recovered groups keep only opaque registry cleanup references");
    const retry = await interrupted.runtime.start(interrupted.ctx, startBody); check(retry.attemptVersion > start.attemptVersion, "A fresh authorization can proceed after uncommitted install recovery");
  } finally { await interrupted.close(); }
  const sentFixture = await nativeGmailFixture({ tenantId: "client-chicagoshots" });
  try {
    const start = await sentFixture.runtime.start(sentFixture.ctx, startBody), code = sentFixture.authorize(start);
    const connected = await sentFixture.runtime.complete(sentFixture.ctx, { attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...code });
    if (!("connectionId" in connected)) throw new Error("Missing ChicagoShots fixture install");
    let sync = await sentFixture.runtime.sync(sentFixture.ctx, connected.connectionId, { expectedConnectionVersion: 1 });
    for (let count = 0; sync.sync.stage.pending && count < 10; count++) sync = await sentFixture.runtime.sync(sentFixture.ctx, connected.connectionId, { expectedConnectionVersion: 1 });
    const page = await sentFixture.runtime.messages(sentFixture.ctx, connected.connectionId, { limit: 50 });
    const sentEvidence = await sentFixture.runtime.sentMessageEvidence(sentFixture.ctx, connected.connectionId, "m_1", { expectedConnectionVersion: "1", expectedCacheRevision: String(page.cacheRevision), expectedItemVersion: "1" });
    equal([sentEvidence.itemId, sentEvidence.subject, sentEvidence.to], ["m_1", "Private subject m_1", "brand@example.test"], "Owner-only sent evidence verifies the exact SENT label and returns minimal recipient metadata");
    equal([sentEvidence.cc, sentEvidence.bcc], ["", ""], "The owner-only verification path can check copied-recipient headers without exposing them in mailbox list results");
    check(!JSON.stringify(sentEvidence).includes("Private body"), "Sent evidence never returns cached message bodies");
    await rejects(sentFixture.runtime.sentMessageEvidence(sentFixture.delegateCtx, connected.connectionId, "m_1", { expectedConnectionVersion: "1", expectedCacheRevision: String(page.cacheRevision), expectedItemVersion: "1" }), "NATIVE_GMAIL_MANAGER");
    await rejects(sentFixture.runtime.sentMessageEvidence(sentFixture.ctx, connected.connectionId, "m_2", { expectedConnectionVersion: "1", expectedCacheRevision: String(page.cacheRevision), expectedItemVersion: "1" }), "NATIVE_GMAIL_INPUT");
    await rejects(sentFixture.runtime.sentMessageEvidence(sentFixture.ctx, connected.connectionId, "m_1", { expectedConnectionVersion: "1", expectedCacheRevision: String(page.cacheRevision), expectedItemVersion: "99" }), "NATIVE_GMAIL_CONFLICT");
  } finally { await sentFixture.close(); }
  console.log(`Native Gmail runtime: ${checks} checks passed (actual OAuth/OIDC/profile/vault/cache/ACL and synthetic provider).`);
} finally { await fixture.close(); }
