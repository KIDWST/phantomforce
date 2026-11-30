import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { activateGmailMailboxEpoch, stageGmailMailboxBatch, commitGmailMailboxStage, purgeGmailMailboxCache, rebindGmailMailboxEpoch,
  inspectGmailMailboxRegistryBinding, gmailMailboxFamilyId, makeRetiredGmailMailboxRef, type GmailMailboxCacheOptions,
  type GmailMailboxRegistryOptions } from "../src/connectors/gmail-mailbox-cache.js";
import { issueGoogleGrantCapability, withGoogleProjectGate, type GoogleProjectGate, type GoogleGrantGateCapability,
  type GoogleGrantGateOperation } from "../src/connectors/google-grant-lifecycle-gate.js";
import type { GmailInboxBinding, GmailInboxItem } from "../src/connectors/gmail-inbox-reader.js";

// Isolated real encrypted files and live gate handles only. No accounts, auth
// sessions, HTTP, providers, production paths, tokens or config are loaded.
const temporary = await mkdtemp(join(tmpdir(), "pf-gmail-registry-")), root = join(temporary, "cache"), gateRoot = join(temporary, "gate");
const projectId = "fixture-google-project", groupId = "fixture-group", groupEpoch = 2, epoch = "fixture-mailbox-epoch-a", at = "2026-11-29T18:00:00.000Z";
const binding: GmailInboxBinding = { tenantId: "chicagoshots", connectionId: "fixture-connection", principalId: "fixture-subject", mailboxEmail: "fixture@example.test", revision: "fixture-binding-a" };
const resource = { tenantId: binding.tenantId, connectionId: binding.connectionId, principalId: binding.principalId, mailboxEmail: binding.mailboxEmail };
const familyId = gmailMailboxFamilyId(resource), path = join(root, familyId + ".json"), master = "fixture-registry-master-never-production-at-least-32";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-registry-key" };
const fields = { projectId, groupId, groupEpoch, gateRoot, root, env, now: () => Date.parse(at) };
let checks = 0;
function equal(actual: unknown, expected: unknown) { assert.deepEqual(actual, expected); checks++; }
function ok(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function rejects(work: Promise<unknown>, code: string) {
  await assert.rejects(work, error => (error as { code?: string }).code === code
    && !JSON.stringify({ message: (error as Error).message, stack: (error as Error).stack }).includes(master)
    && !(error as Error).message.includes("PRIVATE_")); checks++;
}
const digest = () => makeRetiredGmailMailboxRef(binding, epoch, 1).retiredBindingDigest;
function opts(gate: GoogleProjectGate, operation: GoogleGrantGateOperation = "cache", selected = fields, resourceId = familyId): GmailMailboxRegistryOptions {
  return { ...selected, capability: issueGoogleGrantCapability(gate, { groupId: selected.groupId, epoch: selected.groupEpoch, operation, resourceId, storageRoot: selected.root }) };
}
function gate<T>(run: (options: GmailMailboxRegistryOptions) => Promise<T>, operation: GoogleGrantGateOperation = "cache") {
  return withGoogleProjectGate({ root: gateRoot, projectId }, live => run(opts(live, operation)));
}
function authorized(options: GmailMailboxRegistryOptions): GmailMailboxCacheOptions {
  return { ...options, actorId: "fixture-owner", authorize: request => ({ ...request, policyRevision: "fixture-policy-1" }) };
}
const absent = { revision: 0, state: "missing", bindingDigest: null, epoch: null };
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("No provider calls are permitted."); }) as typeof fetch;
try {
  await gate(async options => {
    equal(await inspectGmailMailboxRegistryBinding(binding, epoch, options), absent);
    equal(await readdir(temporary), ["gate"]); // Inspection does not create a root/lock.
    for (const invalidEnv of [{}, { PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }, { SESSION_SECRET: master }])
      await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, { ...options, env: invalidEnv }), "GMAIL_CACHE_ENCRYPTION_REQUIRED");
    equal(await readdir(temporary), ["gate"]);
  });
  let expired!: GmailMailboxRegistryOptions;
  await withGoogleProjectGate({ root: gateRoot, projectId }, async live => {
    const valid = opts(live); expired = valid;
    for (const override of [
      { capability: {} as GoogleGrantGateCapability }, { projectId: "wrong-project" }, { groupId: "wrong-group" }, { groupEpoch: groupEpoch + 1 },
      { gateRoot: join(temporary, "wrong-gate") }, { root: join(temporary, "wrong-cache") },
      { capability: issueGoogleGrantCapability(live, { groupId, epoch: groupEpoch, operation: "purge", resourceId: familyId, storageRoot: root }) },
      { capability: issueGoogleGrantCapability(live, { groupId, epoch: groupEpoch, operation: "load", resourceId: familyId, storageRoot: root }) },
      { capability: issueGoogleGrantCapability(live, { groupId, epoch: groupEpoch, operation: "cache", resourceId: "other-family", storageRoot: root }) },
    ]) await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, { ...valid, ...override }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    await rejects(inspectGmailMailboxRegistryBinding({ ...binding, tenantId: "hot-flash-docs" }, epoch, valid), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
  });
  await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, expired), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
  await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, { ...fields, capability: {} as GoogleGrantGateCapability }), "GOOGLE_LIFECYCLE_GATE_REQUIRED");

  await gate(options => activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, authorized(options)));
  const message: GmailInboxItem = { id: "fixture-message", sourceId: `gmail:${binding.connectionId}:fixture-message`, threadId: "fixture-thread", historyId: "123",
    mailboxEmail: binding.mailboxEmail, subject: "PRIVATE_SUBJECT", body: "PRIVATE_BODY", bodyState: "plain", bodyTruncated: false,
    headers: { from: "PRIVATE_FROM", to: "PRIVATE_TO", cc: "PRIVATE_CC", replyTo: "PRIVATE_REPLY", date: "PRIVATE_DATE", messageId: "PRIVATE_ID", inReplyTo: "PRIVATE_PARENT" },
    labels: ["INBOX"], occurredAt: at };
  await gate(options => stageGmailMailboxBatch(binding, { expectedRevision: 1, epoch, syncId: "fixture-complete-sync", mode: "snapshot", anchorHistoryId: "123",
    items: [message], deletions: [], labelChanges: [], continuation: null, complete: true, cursor: { ...binding, historyId: "123" } }, authorized(options)));
  await gate(options => commitGmailMailboxStage(binding, { expectedRevision: 2, epoch, syncId: "fixture-complete-sync" }, authorized(options)));
  const committed = await readFile(path), beforeNames = await readdir(root);
  await gate(async options => {
    // Even an extra throwing callback must never be used by metadata inspection.
    const inspected = await inspectGmailMailboxRegistryBinding(binding, epoch, { ...options, authorize() { throw new Error("Mailbox read authorization must not be invoked"); } } as GmailMailboxRegistryOptions);
    equal(inspected, { revision: 3, state: "active", bindingDigest: digest(), epoch });
    equal(Object.keys(inspected).sort(), ["bindingDigest", "epoch", "revision", "state"]);
    const text = JSON.stringify(inspected); ok(!text.includes("PRIVATE_") && !text.includes(binding.mailboxEmail) && !text.includes(binding.principalId)
      && !text.includes(binding.connectionId) && !text.includes("historyId") && !text.includes("policyRevision"), "No body, headers, cursor, policy or identity is returned");
    await rejects(inspectGmailMailboxRegistryBinding({ ...binding, revision: "different-binding" }, epoch, options), "GMAIL_CACHE_STALE_BINDING");
    await rejects(inspectGmailMailboxRegistryBinding(binding, "fixture-other-mail-epoch", options), "GMAIL_CACHE_STALE_BINDING");
    for (const badEnv of [{ ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master + "wrong" }, { ...env, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "wrong-key" }])
      await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, { ...options, env: badEnv }), "GMAIL_CACHE_STORAGE_INVALID");
  });
  equal(await readFile(path), committed); equal(await readdir(root), beforeNames);
  ok(!committed.includes(Buffer.from("PRIVATE_")), "Actual stored message fields remain encrypted");

  // Tampering and oversized files are preserved; never reset into empty active.
  for (const altered of [Buffer.from("not-json"), Buffer.from(JSON.stringify({ ...JSON.parse(committed.toString()), bindingDigest: "a".repeat(64) })),
    Buffer.from(JSON.stringify({ ...JSON.parse(committed.toString()), familyId: "b".repeat(64) })), Buffer.alloc(12 * 1024 * 1024 + 1, 33)]) {
    await writeFile(path, altered); await gate(options => rejects(inspectGmailMailboxRegistryBinding(binding, epoch, options), "GMAIL_CACHE_STORAGE_INVALID"));
    equal(createHash("sha256").update(await readFile(path)).digest("hex"), createHash("sha256").update(altered).digest("hex"));
    await writeFile(path, committed);
  }
  const hardlink = join(temporary, "fixture-hardlink"); await link(path, hardlink);
  await gate(options => rejects(inspectGmailMailboxRegistryBinding(binding, epoch, options), "GMAIL_CACHE_STORAGE_INVALID"));
  await unlink(hardlink); equal(await readFile(path), committed);
  // Windows directory junctions exercise real reparse denial without requiring
  // the privileged file-symlink right on the fixture host.
  const outside = join(temporary, "fixture-outside.json"), outsideDirectory = join(temporary, "fixture-outside-directory");
  await rename(path, outside); await mkdir(outsideDirectory); await symlink(outsideDirectory, path, "junction");
  await gate(options => rejects(inspectGmailMailboxRegistryBinding(binding, epoch, options), "GMAIL_CACHE_STORAGE_INVALID"));
  equal(await readFile(outside), committed); await unlink(path); await rename(outside, path);

  // Actual lstat-to-open substitution: a new exact-path file cannot be accepted
  // using the prior file's identity, even if both encrypted bytes match.
  const originalOpen = fs.open;
  let substituted = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (resolve(String(args[0])) === path && !substituted) { substituted = true; const pending = path + ".fixture-substitute";
      await writeFile(pending, committed); await rename(pending, path); }
    return originalOpen(...args);
  }) as typeof fs.open;
  syncBuiltinESMExports();
  try { await gate(options => rejects(inspectGmailMailboxRegistryBinding(binding, epoch, options), "GMAIL_CACHE_STORAGE_INVALID")); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  ok(substituted, "Substitution hook exercised the actual cache open"); equal(await readFile(path), committed);
  const replacement = path + ".fixture-closed-handle"; await writeFile(replacement, committed); await rename(replacement, path);
  equal(await readFile(path), committed); // A failed inspection closed its pin.

  // A valid capability becomes dead while the reader is awaiting its actual
  // filesystem open. The operation must fail after the parent gate exits.
  let entered!: () => void, release!: () => void, pending!: Promise<unknown>;
  const ready = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  fs.open = (async (...args: Parameters<typeof fs.open>) => { if (resolve(String(args[0])) === path) { entered(); await held; } return originalOpen(...args); }) as typeof fs.open;
  syncBuiltinESMExports();
  try {
    await gate(async options => { pending = inspectGmailMailboxRegistryBinding(binding, epoch, options); await ready; });
    release(); await rejects(pending, "GOOGLE_LIFECYCLE_GATE_REQUIRED");
  } finally { release(); fs.open = originalOpen; syncBuiltinESMExports(); await pending?.catch(() => undefined); }
  equal(await readFile(path), committed);

  // The final asynchronous close is also a boundary: no metadata may escape
  // after the parent gate dies between decryption and the return.
  let closing!: () => void, finishClose!: () => void, finalRead!: Promise<unknown>;
  const closeReady = new Promise<void>(resolve => { closing = resolve; }), closeHold = new Promise<void>(resolve => { finishClose = resolve; });
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    const handle = await originalOpen(...args);
    if (resolve(String(args[0])) === path) { const close = handle.close.bind(handle); handle.close = async () => { closing(); await closeHold; return close(); }; }
    return handle;
  }) as typeof fs.open;
  syncBuiltinESMExports();
  try {
    await gate(async options => { finalRead = inspectGmailMailboxRegistryBinding(binding, epoch, options); await closeReady; });
    finishClose(); await rejects(finalRead, "GOOGLE_LIFECYCLE_GATE_REQUIRED");
  } finally { finishClose(); fs.open = originalOpen; syncBuiltinESMExports(); await finalRead?.catch(() => undefined); }
  equal(await readFile(path), committed);

  // Options/binding/env mutations after the first await cannot retarget a read.
  let signalMutation!: () => void, releaseMutation!: () => void;
  const mutationReady = new Promise<void>(resolve => { signalMutation = resolve; }), mutationHold = new Promise<void>(resolve => { releaseMutation = resolve; });
  fs.open = (async (...args: Parameters<typeof fs.open>) => { if (resolve(String(args[0])) === path) { signalMutation(); await mutationHold; } return originalOpen(...args); }) as typeof fs.open;
  syncBuiltinESMExports();
  try {
    await gate(async options => {
      const mutableOptions = { ...options, env: { ...env } }, mutableBinding = { ...binding }, read = inspectGmailMailboxRegistryBinding(mutableBinding, epoch, mutableOptions);
      await mutationReady; mutableOptions.root = join(temporary, "wrong-root"); mutableOptions.groupId = "wrong-group"; mutableOptions.groupEpoch++;
      mutableOptions.gateRoot = join(temporary, "wrong-gate"); mutableOptions.capability = {} as GoogleGrantGateCapability;
      mutableOptions.env.PHANTOMFORCE_OAUTH_VAULT_SECRET = "wrong"; mutableBinding.tenantId = "gridiron-queens"; mutableBinding.revision = "wrong-revision";
      releaseMutation(); equal(await read, { revision: 3, state: "active", bindingDigest: digest(), epoch });
    });
  } finally { releaseMutation(); fs.open = originalOpen; syncBuiltinESMExports(); }

  // Root boundaries and canonical directories are enforced before decryption.
  await withGoogleProjectGate({ root: gateRoot, projectId }, async live => {
    const unsafe = opts(live, "cache", { ...fields, root: process.cwd() });
    await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, unsafe), "NATIVE_GOOGLE_PRIVATE_ROOT_INVALID");
  });
  const linkedRoot = root + "-junction"; await symlink(root, linkedRoot, "junction");
  try { await withGoogleProjectGate({ root: gateRoot, projectId }, live =>
    rejects(inspectGmailMailboxRegistryBinding(binding, epoch, opts(live, "cache", { ...fields, root: linkedRoot })), "GOOGLE_KEY_STORAGE")); }
  finally { await unlink(linkedRoot); }

  const rebound = { ...binding, revision: "fixture-binding-b" }, newEpoch = "fixture-mailbox-epoch-b";
  await gate(options => rebindGmailMailboxEpoch(binding, { epoch, expectedRevision: 3, newBinding: rebound, newEpoch }, authorized(options)));
  await gate(async options => {
    await rejects(inspectGmailMailboxRegistryBinding(binding, epoch, options), "GMAIL_CACHE_STALE_BINDING");
    equal(await inspectGmailMailboxRegistryBinding(rebound, newEpoch, options), { revision: 4, state: "active", bindingDigest: makeRetiredGmailMailboxRef(rebound, newEpoch, 1).retiredBindingDigest, epoch: newEpoch });
  });
  await gate(options => purgeGmailMailboxCache(rebound, { epoch: newEpoch, expectedRevision: 4 }, authorized(options)), "purge");
  await gate(async options => {
    const tombstone = { revision: 5, state: "purged", bindingDigest: makeRetiredGmailMailboxRef(rebound, newEpoch, 1).retiredBindingDigest, epoch: newEpoch };
    equal(await inspectGmailMailboxRegistryBinding(rebound, newEpoch, options), tombstone);
    equal(await inspectGmailMailboxRegistryBinding(binding, epoch, options), tombstone); // Honest inactive metadata, never active old binding.
  });
  const purged = await readFile(path); ok(!purged.includes(Buffer.from("PRIVATE_")), "Purge tombstone is encrypted and contains no messages");
  await unlink(path); await gate(options => inspectGmailMailboxRegistryBinding(binding, epoch, options).then(value => equal(value, absent)));
  equal(await readdir(root), []);
  console.log(`Gmail mailbox registry metadata: ${checks} synthetic checks passed; no live data or provider calls.`);
} finally { globalThis.fetch = originalFetch; await rm(temporary, { recursive: true, force: true }); }
