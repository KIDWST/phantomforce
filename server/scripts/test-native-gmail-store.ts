import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { googleGrantBindingId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { createNativeGmailSlotStore, NativeGmailSlotSchema, NativeGmailSlotStoreError,
  type NativeGmailSlot, type NativeGmailActive } from "../src/connectors/native-gmail-store.js";

const master = "fixture-only-native-gmail-slot-master-not-for-production-0123456789";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-slot-v1" };
const now = Date.parse("2026-11-29T20:00:00.000Z"), at = new Date(now).toISOString();
const tenantId = "fixture-private-brand-a";
function documentPath(root: string, tenant: string) {
  return join(root, "gslot_" + createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenant])).digest("hex") + ".json");
}
if (process.argv[2] === "--child-cas") {
  const child = createNativeGmailSlotStore({ root: process.argv[3], env, now: () => now });
  try { await child.update("fixture-cross-process", { expectedRevision: 0 }, draft => { draft.version++; }); console.log("won"); }
  catch (error) { if (error instanceof NativeGmailSlotStoreError && error.code === "GMAIL_SLOT_CONFLICT") console.log("conflict"); else throw error; }
  process.exit(0);
}
const temporary = await mkdtemp(join(tmpdir(), "pf-native-gmail-slot-fixture-")), root = join(temporary, "slots");
const store = createNativeGmailSlotStore({ root, env, now: () => now });
const binding: GoogleGrantBinding = { tenantId, identity: { projectId: "fixture-private-project", clientId: "fixture-client.apps.googleusercontent.com",
  principal: { issuer: "https://accounts.google.com", subject: "fixture-private-subject" } }, resourceType: "gmail_mailbox", resourceId: "fixture-private-subject" };
const id = googleGrantBindingId(binding), epoch = "fixture-private-mailbox-epoch-0123456789";
function active(): NativeGmailActive {
  return { id, clientKey: "fixture-client", projectId: binding.identity.projectId, binding: structuredClone(binding),
    mailbox: { tenantId, connectionId: id, principalId: binding.identity.principal.subject, mailboxEmail: "private-brand@example.test", revision: "fixture-binding-1" },
    groupEpoch: 1, epoch, status: "connected", committedRevision: 0, committedAt: null, lastSyncedAt: null, lastErrorCode: null,
    autoSync: { enabled: true, approval: { id: "fixture-sync-approval-0123456789", approverUserId: "fixture-private-owner", approvedAt: at,
      connectionVersion: 1, bindingRevision: "fixture-binding-1", groupEpoch: 1, epoch, policyRevision: "1", nextRunAt: at, pausedReason: null } } };
}
function populated(): NativeGmailSlot {
  const state = "fixture-public-state-01234567890123456789";
  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.search = new URLSearchParams({ client_id: binding.identity.clientId, response_type: "code", state,
    scope: "openid https://www.googleapis.com/auth/gmail.readonly", redirect_uri: "https://app.example.test/api/google/callback" }).toString();
  return { schemaVersion: 1, tenantId, revision: 0, version: 1, pendingVersion: 1, active: active(),
    attempt: { id: "fixture-private-attempt-0123456789", version: 1, phase: "installing", intent: "connect", actorId: "fixture-private-owner",
      sessionHash: "a".repeat(64), clientKey: "fixture-client", projectId: binding.identity.projectId, clientConfigDigest: "b".repeat(64),
      createdAt: at, expiresAt: new Date(now + 600000).toISOString(), expectedConnectionVersion: 0, expectedCredentialRevision: 0,
      expectedBindingRevision: 0, expectedPrincipal: null, authorizationFence: { projectId: binding.identity.projectId, projectAuthEpoch: 0, registryRevision: 1 },
      stateDigest: createHash("sha256").update(state).digest("hex"), authorizationUrl: authorizationUrl.href, autoSync: true, errorCode: null,
      candidate: { binding: structuredClone(binding), mailbox: active().mailbox, expectedCredentialRevision: 0, expectedBindingRevision: 0,
        groupEpoch: 1, epoch, phase: "vault", verifiedAt: at } }, job: null };
}
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function denied(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => {
    assert.ok(error instanceof NativeGmailSlotStoreError); assert.equal(error.code, code);
    const details = JSON.stringify({ ...error, message: error.message, stack: error.stack });
    for (const value of [master, root, tenantId, binding.identity.principal.subject, "private-brand@example.test", "fixture-raw-error-secret"]) {
      assert.equal(details.includes(value), false);
    }
    return true;
  }); checks++;
}
function badFactory(options: Parameters<typeof createNativeGmailSlotStore>[0], code: string) {
  assert.throws(() => createNativeGmailSlotStore(options), (error: unknown) => error instanceof NativeGmailSlotStoreError && error.code === code); checks++;
}
function seal(slot: unknown, source: Record<string, unknown>) {
  const envelope: Record<string, unknown> & { iv: string; tag: string; ciphertext: string } = { ...source, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(master).digest();
  const cipher = createCipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, envelope.documentRevision, envelope.keyId])));
  envelope.ciphertext = Buffer.concat([cipher.update(JSON.stringify(slot)), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  return JSON.stringify(envelope);
}
function childCas() {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--child-cas", root], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", value => { output += String(value); }); child.stderr.on("data", value => { errors += String(value); });
    child.once("error", reject); child.once("exit", code => code === 0 ? resolve(output.trim()) : reject(new Error("Synthetic CAS child failed: " + errors)));
  });
}

const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("No network is permitted in private slot fixtures."); }) as typeof fetch;
try {
  const absent = await store.read(tenantId);
  check(absent.revision === 0 && absent.version === 0 && absent.pendingVersion === 0 && absent.active === null && absent.attempt === null && absent.job === null,
    "Missing state has an empty unconnected journal without readiness or mailbox proof");
  check(!(await readdir(temporary)).includes("slots"), "Read of an absent root performs no filesystem mutation");
  for (const missing of [{}, { PHANTOMFORCE_OAUTH_VAULT_KEY_ID: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID },
    { PHANTOMFORCE_OAUTH_VAULT_SECRET: master }, { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }]) badFactory({ root, env: missing }, "GMAIL_SLOT_ENCRYPTION");
  badFactory({ root: "relative-path", env }, "GMAIL_SLOT_INPUT");
  badFactory({ root, env, now: () => NaN }, "GMAIL_SLOT_INPUT");
  await denied(store.read("../outside"), "GMAIL_SLOT_INPUT");
  await denied(store.update(tenantId, { expectedRevision: 0 }, draft => { Object.assign(draft, populated()); }), "GMAIL_SLOT_REGISTRY");
  // A captured pre-registry encrypted snapshot remains readable without making
  // an ordinary write API a way to introduce unindexed provider identities.
  const path = documentPath(root, tenantId), legacy = { ...populated(), revision: 1 };
  await writeFile(path, seal(legacy, { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenantId])).digest("hex"), documentRevision: 1, keyId: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID }));
  const installed = await store.read(tenantId);
  check(installed.revision === 1 && installed.active?.id === id && installed.attempt?.phase === "installing", "Authenticated pre-update snapshot retains its bounded legacy coordination journal");
  const canonical = await readFile(path, "utf8"), envelope = JSON.parse(canonical);
  check(/^gslot_[a-f0-9]{64}\.json$/u.test(basename(path)), "Canonical filename reveals only a tenant digest");
  for (const value of [master, tenantId, binding.identity.projectId, binding.identity.clientId, binding.identity.principal.subject,
    installed.active!.mailbox.mailboxEmail, installed.attempt!.authorizationUrl!, "fixture-private-owner", '"active"', '"sessionHash"']) {
    check(!canonical.includes(value), "Tenant/account/attempt/approval identity remains encrypted at rest");
  }
  assert.deepEqual(await store.read(tenantId), installed); checks++;
  check(!("authorizationId" in installed.attempt!) && !installed.active!.binding.identity.authorizationContext,
    "Existing legacy journals retain their omitted authorization context without migration");
  const nonced = structuredClone(installed), authorizationId = randomBytes(32).toString("base64url");
  nonced.attempt!.authorizationId = authorizationId;
  for (const target of [nonced.active!.binding, nonced.attempt!.candidate!.binding]) target.identity.authorizationContext = { kind: "gmail_mailbox", authorizationId };
  const noncedId = googleGrantBindingId(nonced.active!.binding);
  nonced.active!.id = nonced.active!.mailbox.connectionId = nonced.attempt!.candidate!.mailbox.connectionId = noncedId;
  check(NativeGmailSlotSchema.safeParse(nonced).success, "Nonced Gmail binding and exact attempt identity are accepted");
  await writeFile(path, seal(nonced, envelope));
  check((await store.read(tenantId)).attempt!.authorizationId === authorizationId, "Authorization identity survives authenticated encrypted journal reads");
  for (const mutate of [
    (draft: NativeGmailSlot) => { draft.attempt!.authorizationId = "short"; },
    (draft: NativeGmailSlot) => { delete draft.attempt!.authorizationId; },
    (draft: NativeGmailSlot) => { draft.attempt!.authorizationId = randomBytes(32).toString("base64url"); },
    (draft: NativeGmailSlot) => { draft.attempt!.intent = "reconnect"; draft.attempt!.expectedPrincipal = draft.active!.binding.identity.principal; draft.attempt!.candidate = null; draft.attempt!.authorizationId = randomBytes(32).toString("base64url"); },
  ]) {
    const invalid = structuredClone(nonced); mutate(invalid);
    check(!NativeGmailSlotSchema.safeParse(invalid).success, "Malformed or changed attempt authorization cannot alias a candidate or installed reconnect");
    await writeFile(path, seal(invalid, envelope)); await denied(store.read(tenantId), "GMAIL_SLOT_STORAGE");
  }
  await writeFile(path, canonical);
  const mutableRead = await store.read(tenantId); mutableRead.active!.mailbox.mailboxEmail = "changed@example.test";
  check((await store.read(tenantId)).active?.mailbox.mailboxEmail === "private-brand@example.test", "Returned objects cannot mutate persisted state");
  check((await store.read("fixture-private-brand-b")).active === null, "A second tenant never inherits a connection");
  const foreignPath = documentPath(root, "fixture-private-brand-b"); await writeFile(foreignPath, canonical);
  await denied(store.read("fixture-private-brand-b"), "GMAIL_SLOT_STORAGE"); await unlink(foreignPath);
  const changedEnv = { ...env }, captured = createNativeGmailSlotStore({ root, env: changedEnv, now: () => now });
  changedEnv.PHANTOMFORCE_OAUTH_VAULT_SECRET = "changed-after-context-capture-0123456789";
  changedEnv.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = "changed-key";
  check((await captured.read(tenantId)).revision === 1, "Factory snapshots its key and storage boundary before awaits");
  for (const wrong of [{ ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master + "wrong" }, { ...env, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "wrong-key-id" }]) {
    const locked = createNativeGmailSlotStore({ root, env: wrong, now: () => now });
    await denied(locked.read(tenantId), "GMAIL_SLOT_STORAGE");
    await denied(locked.update(tenantId, { expectedRevision: 1 }, () => undefined), "GMAIL_SLOT_STORAGE");
    check(await readFile(path, "utf8") === canonical, "Wrong key never resets or overwrites a document");
  }
  const damaged: Array<string | Buffer> = ["fixture-raw-error-secret", Buffer.from([255]), canonical.slice(0, -10),
    JSON.stringify({ ...envelope, extra: "fixture-raw-error-secret" }), JSON.stringify({ ...envelope, tenantDigest: "f".repeat(64) }),
    JSON.stringify({ ...envelope, documentRevision: 2 }), JSON.stringify({ ...envelope, tag: Buffer.alloc(16, 7).toString("base64") }),
    JSON.stringify({ ...envelope, iv: Buffer.alloc(11).toString("base64") }), JSON.stringify({ ...envelope, ciphertext: envelope.ciphertext.slice(0, -4) }),
    Buffer.alloc(192 * 1024 + 1, 65)];
  for (const invalid of damaged) {
    await writeFile(path, invalid); await denied(store.read(tenantId), "GMAIL_SLOT_STORAGE");
    await denied(store.update(tenantId, { expectedRevision: 1 }, () => undefined), "GMAIL_SLOT_STORAGE");
    check((await readFile(path)).equals(Buffer.from(invalid)), "Corrupt canonical data is preserved on read and attempted mutation");
  }
  await writeFile(path, canonical);
  const malformed: Array<(draft: NativeGmailSlot) => void> = [
    draft => { draft.active!.mailbox.tenantId = "foreign"; }, draft => { draft.active!.projectId = "foreign"; },
    draft => { draft.active!.id = "ggb_" + "f".repeat(40); }, draft => { draft.active!.mailbox.principalId = "foreign"; },
    draft => { draft.active!.binding.resourceType = "youtube_channel"; }, draft => { draft.active!.autoSync.approval = null; },
    draft => { draft.active!.autoSync.approval!.connectionVersion = 999; }, draft => { draft.active!.autoSync.approval!.epoch = "fixture-wrong-epoch-0123456789"; },
    draft => { draft.active!.autoSync.approval!.bindingRevision = "wrong"; }, draft => { draft.active!.committedRevision = -1; },
    draft => { draft.attempt!.version++; }, draft => { draft.attempt!.authorizationFence!.projectId = "foreign"; },
    draft => { draft.attempt!.stateDigest = "f".repeat(64); }, draft => { draft.attempt!.authorizationUrl = "https://attacker.example.test/o/oauth2/v2/auth"; },
    draft => { draft.attempt!.authorizationUrl = "fixture-invalid-url"; },
    draft => { draft.attempt!.authorizationUrl = "https://accounts.google.com/o/oauth2/v2/auth?code=not-allowed"; },
    draft => { draft.attempt!.candidate!.binding.tenantId = "foreign"; }, draft => { draft.attempt!.expectedPrincipal = { issuer: "https://accounts.google.com", subject: "foreign" }; },
    draft => { draft.attempt!.expiresAt = draft.attempt!.createdAt; },
    draft => { Object.assign(draft, { accessToken: "fixture-forbidden-token" }); },
    draft => { Object.assign(draft.attempt!, { sessionId: "fixture-forbidden-session" }); },
    draft => { Object.assign(draft.active!, { messages: ["fixture-forbidden-message-body"] }); },
  ];
  for (const mutate of malformed) {
    const invalid = structuredClone(installed); mutate(invalid);
    check(!NativeGmailSlotSchema.safeParse(invalid).success, "Strict exported schema rejects malformed or cross-bound journal state");
    await denied(store.update(tenantId, { expectedRevision: 1 }, mutate), "GMAIL_SLOT_INPUT");
    await writeFile(path, seal(invalid, envelope)); await denied(store.read(tenantId), "GMAIL_SLOT_STORAGE"); await writeFile(path, canonical);
  }
  await denied(store.update(tenantId, { expectedRevision: 0 }, () => undefined), "GMAIL_SLOT_CONFLICT");
  await denied(store.update(tenantId, { expectedRevision: 1 }, draft => { draft.revision++; }), "GMAIL_SLOT_INPUT");
  await denied(store.update(tenantId, { expectedRevision: 1 }, draft => { draft.tenantId = "foreign"; }), "GMAIL_SLOT_INPUT");
  await denied(store.update(tenantId, { expectedRevision: 1 }, () => { throw new Error("fixture-raw-error-secret"); }), "GMAIL_SLOT_INPUT");
  await denied(store.update(tenantId, { expectedRevision: 1 }, async draft => { await Promise.resolve(); draft.version = 999; throw new Error("fixture-raw-error-secret"); }), "GMAIL_SLOT_INPUT");
  check(await readFile(path, "utf8") === canonical, "Rejected mutators and async continuation cannot alter durable state");
  const races = await Promise.allSettled(Array.from({ length: 4 }, () => createNativeGmailSlotStore({ root, env, now: () => now })
    .update(tenantId, { expectedRevision: 1 }, draft => { draft.active!.status = "attention"; })));
  check(races.filter(value => value.status === "fulfilled").length === 1
    && races.filter(value => value.status === "rejected" && value.reason.code === "GMAIL_SLOT_CONFLICT").length === 3,
  "Independent store objects serialize CAS with one winner");
  check((await store.read(tenantId)).revision === 2, "Only the winning CAS advances document revision");
  const children = await Promise.all(Array.from({ length: 6 }, childCas));
  check(children.filter(value => value === "won").length === 1 && children.filter(value => value === "conflict").length === 5,
    "Independent processes use the stable lock and cannot both win revision zero");
  check((await store.read("fixture-cross-process")).revision === 1, "Cross-process writer persisted exactly one document revision");
  await writeFile(path + ".lock", "fixture-existing-lock");
  await denied(store.update(tenantId, { expectedRevision: 2 }, () => undefined), "GMAIL_SLOT_BUSY");
  check(await readFile(path + ".lock", "utf8") === "fixture-existing-lock", "A busy lock is never stolen or deleted as stale"); await unlink(path + ".lock");
  const hardlink = join(temporary, "hardlink-copy"); await link(path, hardlink);
  await denied(store.read(tenantId), "GMAIL_SLOT_STORAGE"); await unlink(hardlink);
  const outside = join(temporary, "outside"), linkedRoot = join(temporary, "linked-root"); await mkdir(outside);
  await writeFile(join(outside, "keep.txt"), "fixture-outside-preserved");
  await symlink(outside, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  const linkedStore = createNativeGmailSlotStore({ root: linkedRoot, env, now: () => now });
  await denied(linkedStore.read(tenantId), "GMAIL_SLOT_STORAGE");
  await denied(linkedStore.update(tenantId, { expectedRevision: 0 }, () => undefined), "GMAIL_SLOT_STORAGE");
  check(await readFile(join(outside, "keep.txt"), "utf8") === "fixture-outside-preserved", "Linked storage roots cannot read/write outside the boundary");

  for (let index = 0; index < 24; index++) await store.update("fixture-scan-" + index, { expectedRevision: 0 }, draft => { draft.version = index; });
  await writeFile(join(root, "gslot_" + "a".repeat(64) + ".json"), "fixture-corrupt-scan-entry");
  await writeFile(join(root, "unrelated.txt"), "fixture-ignored-entry");
  const seen = new Set<string>(); let cursor: string | undefined, unavailable = 0, visited = 0;
  do {
    const page = await store.scan({ limit: 3, ...(cursor ? { cursor } : {}) });
    check(page.visited <= 3 && page.items.length <= page.visited, "Every scan page bounds all visited entries, including irrelevant files");
    for (const item of page.items) { check(!seen.has(item.tenantId), "Paged scan does not repeat a journal"); seen.add(item.tenantId); }
    unavailable += page.unavailable; visited += page.visited; cursor = page.nextCursor || undefined;
  } while (cursor);
  check(seen.size === 26 && unavailable === 1 && visited === 28, "Root scan reports valid items, unavailable encrypted records and ignored entries explicitly");
  await denied(store.scan({ limit: 21 }), "GMAIL_SLOT_INPUT");
  await denied(store.scan({ cursor: "f".repeat(64) }), "GMAIL_SLOT_CURSOR");
  const first = await store.scan({ limit: 1 }); check(Boolean(first.nextCursor), "Bounded scans return opaque continuation cursors");
  await denied(createNativeGmailSlotStore({ root: outside, env, now: () => now }).scan({ cursor: first.nextCursor! }), "GMAIL_SLOT_CURSOR");
  await store.close(first.nextCursor!); await denied(store.scan({ cursor: first.nextCursor! }), "GMAIL_SLOT_CURSOR");
  let clock = now;
  const expiring = createNativeGmailSlotStore({ root, env, now: () => clock }), expires = await expiring.scan({ limit: 1 });
  clock += 60_001; await denied(expiring.scan({ cursor: expires.nextCursor! }), "GMAIL_SLOT_CURSOR"); await expiring.close();
  for (let index = 0; index < 4; index++) await store.scan({ limit: 1 });
  await denied(store.scan({ limit: 1 }), "GMAIL_SLOT_CAPACITY"); await store.close();
  const fresh = await store.scan({ limit: 1 }); check(Boolean(fresh.nextCursor), "Closing scan handles releases bounded cursor capacity"); await store.close();
  const absentRoot = join(temporary, "absent-scan"), absentStore = createNativeGmailSlotStore({ root: absentRoot, env, now: () => now });
  const missingScan = await absentStore.scan();
  check(!missingScan.nextCursor && missingScan.visited === 0 && missingScan.items.length === 0, "Scanning an absent root does not fabricate a journal"); await absentStore.close();
  console.log(`Native Gmail slot store: ${checks} checks passed (isolated encrypted fixtures and child processes only).`);
} finally {
  globalThis.fetch = originalFetch; await store.close();
  // This is an explicit test-created absolute temp subtree, never a computed
  // production storage root. Native removal stays in this shell/process.
  await rm(temporary, { recursive: true, force: true });
}
