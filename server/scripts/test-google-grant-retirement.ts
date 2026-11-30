import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, link, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { withGoogleProjectGate, issueGoogleGrantCapability, type GoogleGrantGateOperation } from "../src/connectors/google-grant-lifecycle-gate.js";
import { connectGoogleGrant, disconnectGoogleGrantBinding, refreshGoogleGrantTokens, loadGoogleGrantTokens, googleGrantCredentialId, googleGrantBindingId,
  googleGrantRevokeGroupId, googleGrantCredentialDocumentPath, inspectGoogleGrantRetirement, retireGoogleGrantBinding, inspectGoogleGrantPending,
  type GoogleGrantBinding, type GoogleGrantIdentity, type GoogleGrantVaultOptions, type GoogleGrantRetirementRef } from "../src/connectors/google-grant-vault.js";

let checks = 0;
const equal = (actual: unknown, expected: unknown) => { assert.deepEqual(actual, expected); checks++; };
const ok = (actual: unknown) => { assert.ok(actual); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code); checks++; }
async function absent(path: string) { await assert.rejects(access(path), error => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++; }
const temporary = await mkdtemp(join(tmpdir(), "pf-google-retirement-")), root = join(temporary, "vault"), gateRoot = join(temporary, "gate"), now = Date.parse("2026-11-29T12:00:00Z");
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-only-google-retirement-master-not-production-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
const identity = { projectId: "fixture-project", clientId: "fixture.apps.googleusercontent.com", principal: { issuer: "https://accounts.google.com" as const, subject: "fixture-subject" },
  authorizationContext: { kind: "youtube_channel" as const, channelId: "UC" + "a".repeat(22), authorizationId: "A".repeat(43) } } satisfies GoogleGrantIdentity;
const binding: GoogleGrantBinding = { tenantId: "hot-flash-docs", identity, resourceType: "youtube_channel", resourceId: identity.authorizationContext!.channelId }, peer = { ...binding, tenantId: "gridiron-queens" };
const groupId = googleGrantRevokeGroupId(identity), credentialId = googleGrantCredentialId(identity), path = googleGrantCredentialDocumentPath(credentialId, { root });
const options = { root, lifecycleRoot: gateRoot, env, now: () => now }, actor = "fixture-owner", tokens = { accessToken: "fixture-channel-access", refreshToken: "fixture-channel-refresh", expiresAt: new Date(now + 3600_000).toISOString(), scopes: ["openid", "https://www.googleapis.com/auth/youtube.readonly"] };
async function gate<T>(selected: GoogleGrantBinding, operation: GoogleGrantGateOperation, work: (options: GoogleGrantVaultOptions & { projectId: string; groupId: string; groupEpoch: number }) => Promise<T>) {
  return withGoogleProjectGate({ root: gateRoot, projectId: identity.projectId }, async live => work({ ...options, projectId: identity.projectId, groupId, groupEpoch: 1,
    capability: issueGoogleGrantCapability(live, { groupId, epoch: 1, operation, resourceId: googleGrantBindingId(selected), storageRoot: root }) }));
}
const ref = (selected: GoogleGrantBinding, expectedBindingRevision: number): GoogleGrantRetirementRef => ({ credentialId: googleGrantCredentialId(selected.identity), bindingId: googleGrantBindingId(selected), expectedBindingRevision });
try {
  const secondIdentity = { ...identity, authorizationContext: { ...identity.authorizationContext!, authorizationId: "B".repeat(43) } };
  ok(googleGrantCredentialId(secondIdentity) !== credentialId); equal(googleGrantRevokeGroupId(secondIdentity), groupId);
  const legacy = { ...identity, authorizationContext: { kind: "youtube_channel" as const, channelId: binding.resourceId } };
  ok(googleGrantCredentialId(legacy) !== credentialId);
  const otherChannel = { ...identity, authorizationContext: { ...identity.authorizationContext!, channelId: "UC" + "b".repeat(22) } };
  ok(googleGrantCredentialId(otherChannel) !== credentialId);
  await gate(binding, "connect", cfg => connectGoogleGrant({ ...binding, capabilities: ["youtube.readonly"] }, tokens, { ...cfg, actor, expectedCredentialRevision: 0, expectedBindingRevision: 0 }));
  await gate(peer, "connect", cfg => connectGoogleGrant({ ...peer, capabilities: ["youtube.readonly"] }, { ...tokens, accessToken: "fixture-shared-access" }, { ...cfg, actor, expectedCredentialRevision: 1, expectedBindingRevision: 0 }));
  await gate(binding, "purge", async cfg => {
    equal((await inspectGoogleGrantRetirement(ref(binding, 1), cfg)).state, "active");
    await rejects(retireGoogleGrantBinding(ref(binding, 1), { expectedDocumentRevision: 2, allowMissing: false }, cfg), "GOOGLE_GRANT_CONFLICT");
  });
  await gate(binding, "detach", cfg => disconnectGoogleGrantBinding(binding, { ...cfg, actor, expectedBindingRevision: 1 }));
  let expiredCapability: GoogleGrantVaultOptions["capability"];
  await gate(binding, "purge", async cfg => {
    expiredCapability = cfg.capability;
    const metadata = await inspectGoogleGrantRetirement(ref(binding, 2), cfg);
    equal([metadata.state, metadata.documentRevision, metadata.credentialRevision, metadata.activeBindings, metadata.canDeleteCredential], ["detached", 3, 2, 1, false]);
    ok(!JSON.stringify(metadata).includes(identity.principal.subject)); ok(!JSON.stringify(metadata).includes(tokens.accessToken));
    await rejects(inspectGoogleGrantRetirement(ref(binding, 1), cfg), "GOOGLE_GRANT_CONFLICT");
    await rejects(retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 2, allowMissing: false }, cfg), "GOOGLE_GRANT_CONFLICT");
  });
  await rejects(inspectGoogleGrantRetirement(ref(binding, 2), { ...options, projectId: identity.projectId, groupId, groupEpoch: 1, capability: expiredCapability }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
  // Let a valid operation reach its async publication boundary, then end the
  // parent gate. It must preserve the committed peer credential unchanged.
  let signal!: () => void, unawaited!: Promise<unknown>; const entered = new Promise<void>(resolve => { signal = resolve; }), beforePrune = await readFile(path);
  await gate(binding, "purge", async cfg => {
    unawaited = retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 3, allowMissing: false }, { ...cfg, now: () => { signal(); return now; } });
    void unawaited.catch(() => undefined); await entered;
  });
  await rejects(unawaited, "GOOGLE_LIFECYCLE_GATE_REQUIRED"); equal(await readFile(path), beforePrune); await absent(path + ".pending");
  await gate(binding, "purge", async cfg => {
    const retired = await retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 3, allowMissing: false }, cfg);
    equal([retired.retired, retired.credentialDeleted, retired.documentRevision, retired.credentialRevision], [true, false, 4, 2]);
    equal((await inspectGoogleGrantRetirement(ref(binding, 2), cfg)).state, "pruned");
    equal((await retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 3, allowMissing: false }, cfg)).documentRevision, 4);
    await rejects(retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 4, allowMissing: false }, cfg), "GOOGLE_GRANT_CONFLICT");
  });
  await gate(peer, "load", async cfg => { const saved = await loadGoogleGrantTokens(peer, "youtube.readonly", cfg); equal([saved.accessToken, saved.refreshToken, saved.credentialRevision], ["fixture-shared-access", tokens.refreshToken, 2]); });
  await gate(peer, "detach", cfg => disconnectGoogleGrantBinding(peer, { ...cfg, actor, expectedBindingRevision: 1 }));
  const retiredBytes = await readFile(path);
  await gate(binding, "purge", async cfg => {
    await rejects(retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 3, allowMissing: false }, cfg), "GOOGLE_GRANT_CONFLICT");
    equal(await retireGoogleGrantBinding(ref(binding, 2), { expectedDocumentRevision: 3, allowMissing: true }, cfg), { retired: true, credentialDeleted: false, documentRevision: 5, credentialRevision: 3 });
    equal(await readFile(path), retiredBytes);
  });
  await gate(peer, "purge", async cfg => {
    equal((await inspectGoogleGrantRetirement(ref(peer, 2), cfg)).canDeleteCredential, true);
    equal((await retireGoogleGrantBinding(ref(peer, 2), { expectedDocumentRevision: 5, allowMissing: false }, cfg)).credentialDeleted, true); await absent(path);
    await rejects(retireGoogleGrantBinding(ref(peer, 2), { expectedDocumentRevision: 5, allowMissing: false }, cfg), "GOOGLE_GRANT_CONFLICT");
    equal(await retireGoogleGrantBinding(ref(peer, 2), { expectedDocumentRevision: 5, allowMissing: true }, cfg), { retired: true, credentialDeleted: true, documentRevision: 6, credentialRevision: null });
  });
  const fresh = { ...binding, identity: secondIdentity }, freshId = googleGrantCredentialId(secondIdentity), freshPath = googleGrantCredentialDocumentPath(freshId, { root });
  await gate(fresh, "connect", cfg => connectGoogleGrant({ ...fresh, capabilities: ["youtube.readonly"] }, { ...tokens, accessToken: "fixture-new-consent" }, { ...cfg, actor, expectedCredentialRevision: 0, expectedBindingRevision: 0 }));
  const first = await readFile(freshPath);
  await writeFile(path, retiredBytes);
  await gate(fresh, "load", async cfg => equal((await loadGoogleGrantTokens(fresh, "youtube.readonly", cfg)).accessToken, "fixture-new-consent"));
  await writeFile(freshPath, retiredBytes);
  await gate(fresh, "load", cfg => rejects(loadGoogleGrantTokens(fresh, "youtube.readonly", cfg), "GOOGLE_GRANT_STORAGE_INVALID")); await writeFile(freshPath, first);
  await gate(fresh, "refresh", cfg => refreshGoogleGrantTokens(fresh, { accessToken: "fixture-second-consent", expiresAt: tokens.expiresAt }, { ...cfg, actor, expectedCredentialRevision: 1, expectedBindingRevision: 1 }));
  const second = await readFile(freshPath); await writeFile(freshPath, first); await writeFile(freshPath + ".pending", second);
  const pendingRef = { credentialId: freshId, projectId: identity.projectId, groupId };
  const receipt = await inspectGoogleGrantPending(pendingRef, { ...options, quiescent: true });
  equal(receipt, { path: freshPath + ".pending", sha256: createHash("sha256").update(second).digest("hex"), byteLength: second.length });
  equal(await readFile(freshPath + ".pending"), second);
  await rejects(inspectGoogleGrantPending({ ...pendingRef, groupId: "ggr_" + "e".repeat(64) }, { ...options, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID");
  await rejects(inspectGoogleGrantPending(pendingRef, { ...options, quiescent: false } as unknown as Parameters<typeof inspectGoogleGrantPending>[1]), "GOOGLE_GRANT_INPUT_INVALID");
  await gate(fresh, "refresh", cfg => refreshGoogleGrantTokens(fresh, { accessToken: "fixture-after-recovery", expiresAt: tokens.expiresAt }, { ...cfg, actor, expectedCredentialRevision: 1, expectedBindingRevision: 1 }));
  await absent(freshPath + ".pending");
  await gate(fresh, "load", async cfg => equal((await loadGoogleGrantTokens(fresh, "youtube.readonly", cfg)).accessToken, "fixture-after-recovery"));
  await writeFile(freshPath + ".pending", second); const committed = await readFile(freshPath);
  await gate(fresh, "refresh", cfg => rejects(refreshGoogleGrantTokens(fresh, { accessToken: "must-not-save", expiresAt: tokens.expiresAt }, { ...cfg, actor, expectedCredentialRevision: 2, expectedBindingRevision: 1 }), "GOOGLE_GRANT_STORAGE_INVALID"));
  equal(await readFile(freshPath), committed); equal(await readFile(freshPath + ".pending"), second); await unlink(freshPath + ".pending");
  await writeFile(freshPath + ".pending", "partial-ciphertext");
  await rejects(inspectGoogleGrantPending(pendingRef, { ...options, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID");
  await gate(fresh, "refresh", cfg => rejects(refreshGoogleGrantTokens(fresh, { accessToken: "must-not-save", expiresAt: tokens.expiresAt }, { ...cfg, actor, expectedCredentialRevision: 2, expectedBindingRevision: 1 }), "GOOGLE_GRANT_STORAGE_INVALID"));
  equal(await readFile(freshPath + ".pending", "utf8"), "partial-ciphertext"); await unlink(freshPath + ".pending");
  await link(freshPath, freshPath + ".pending");
  await rejects(inspectGoogleGrantPending(pendingRef, { ...options, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID"); await unlink(freshPath + ".pending");
  const publicRoot = resolve("app", "must-not-create-private-vault");
  await rejects(inspectGoogleGrantPending(pendingRef, { ...options, root: publicRoot, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID"); await absent(publicRoot);
  // Fully detached Gmail credentials also get a fresh authorization namespace.
  // Retiring a mixed Google principal must not reopen its old mailbox filename.
  const mailboxIdentity: GoogleGrantIdentity = { ...identity, authorizationContext: { kind: "gmail_mailbox", authorizationId: "C".repeat(43) } },
    mailbox: GoogleGrantBinding = { tenantId: binding.tenantId, identity: mailboxIdentity, resourceType: "gmail_mailbox", resourceId: identity.principal.subject },
    mailTokens = { ...tokens, accessToken: "fixture-mail-old", scopes: ["openid", "https://www.googleapis.com/auth/gmail.readonly"] },
    mailboxPath = googleGrantCredentialDocumentPath(googleGrantCredentialId(mailboxIdentity), { root });
  ok(googleGrantCredentialId(mailboxIdentity) !== credentialId); equal(googleGrantRevokeGroupId(mailboxIdentity), groupId);
  assert.throws(() => googleGrantBindingId({ ...binding, identity: mailboxIdentity }), error => (error as { code?: string }).code === "GOOGLE_GRANT_INPUT_INVALID"); checks++;
  assert.throws(() => googleGrantBindingId({ ...mailbox, identity }), error => (error as { code?: string }).code === "GOOGLE_GRANT_INPUT_INVALID"); checks++;
  await gate(mailbox, "connect", cfg => connectGoogleGrant({ ...mailbox, capabilities: ["gmail.readonly"] }, mailTokens, { ...cfg, actor, expectedCredentialRevision: 0, expectedBindingRevision: 0 }));
  const oldMail = await readFile(mailboxPath);
  await gate(mailbox, "detach", cfg => disconnectGoogleGrantBinding(mailbox, { ...cfg, actor, expectedBindingRevision: 1 }));
  const detachedMail = await readFile(mailboxPath); await writeFile(mailboxPath, oldMail); await writeFile(mailboxPath + ".pending", detachedMail);
  await rejects(inspectGoogleGrantPending({ credentialId: googleGrantCredentialId(mailboxIdentity), projectId: identity.projectId, groupId: "ggr_" + "e".repeat(64) }, { ...options, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID");
  await rejects(inspectGoogleGrantPending({ credentialId: googleGrantCredentialId(mailboxIdentity), projectId: "wrong-project", groupId }, { ...options, quiescent: true }), "GOOGLE_GRANT_STORAGE_INVALID");
  equal((await inspectGoogleGrantPending({ credentialId: googleGrantCredentialId(mailboxIdentity), projectId: identity.projectId, groupId }, { ...options, quiescent: true }))?.sha256, createHash("sha256").update(detachedMail).digest("hex"));
  await writeFile(mailboxPath, detachedMail); await unlink(mailboxPath + ".pending");
  await gate(mailbox, "purge", async cfg => { equal((await retireGoogleGrantBinding(ref(mailbox, 2), { expectedDocumentRevision: 2, allowMissing: false }, cfg)).credentialDeleted, true); }); await absent(mailboxPath);
  const newMailbox = { ...mailbox, identity: { ...mailboxIdentity, authorizationContext: { kind: "gmail_mailbox" as const, authorizationId: "D".repeat(43) } } },
    newMailboxPath = googleGrantCredentialDocumentPath(googleGrantCredentialId(newMailbox.identity), { root });
  ok(newMailboxPath !== mailboxPath);
  await gate(newMailbox, "connect", cfg => connectGoogleGrant({ ...newMailbox, capabilities: ["gmail.readonly"] }, { ...mailTokens, accessToken: "fixture-mail-new" }, { ...cfg, actor, expectedCredentialRevision: 0, expectedBindingRevision: 0 }));
  const newMail = await readFile(newMailboxPath); await writeFile(mailboxPath, oldMail);
  await gate(newMailbox, "load", async cfg => equal((await loadGoogleGrantTokens(newMailbox, "gmail.readonly", cfg)).accessToken, "fixture-mail-new"));
  await writeFile(newMailboxPath, oldMail);
  await gate(newMailbox, "load", cfg => rejects(loadGoogleGrantTokens(newMailbox, "gmail.readonly", cfg), "GOOGLE_GRANT_STORAGE_INVALID"));
  equal(await readFile(newMailboxPath), oldMail); await writeFile(newMailboxPath, newMail);
  console.log(JSON.stringify({ ok: true, checks, suite: "google-grant-retirement", actualEncryptedStoresAndLiveGates: true, syntheticInterruptedPublication: true, providerCalls: 0 }));
} finally { assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true }); }
