/** Actual encrypted journals only. No real credentials, providers or auth data. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { googleGrantBindingId, type GoogleGrantBinding } from "../src/connectors/google-grant-vault.js";
import { createNativeGmailSlotStore, NativeGmailDocumentSchema, NativeGmailSlotSchema, NativeGmailSlotStoreError,
  nativeGmailLegacyRecordId, NATIVE_GMAIL_MAX_PLAIN_BYTES, type NativeGmailActive, type NativeGmailAttempt,
  type NativeGmailDocument, type NativeGmailRecord, type NativeGmailSlot } from "../src/connectors/native-gmail-store.js";
import { nativeGmailRegistryActiveFields, nativeGmailRegistryAttemptFields, nativeGoogleBindingFingerprint,
  nativeGoogleRegistryPayloadDigest, nativeGoogleSlotDigest } from "../src/connectors/native-google-registry.js";

const master = "fixture-only-multi-gmail-journal-master-012345678901234567890123456789";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-multi-v1" };
let now = Date.parse("2026-12-02T09:00:00Z"), checks = 0;
const at = new Date(now).toISOString(), temporary = await mkdtemp(join(tmpdir(), "pf-gmail-multi-store-")), root = join(temporary, "slots");
const store = createNativeGmailSlotStore({ root, env, now: () => now });
const check = (condition: unknown, label: string) => { assert.ok(condition, label); checks++; };
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const denied = async (work: Promise<unknown>, code: string) => { await assert.rejects(work, error => error instanceof NativeGmailSlotStoreError && error.code === code); checks++; };
const digest = (tenantId: string) => createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenantId])).digest("hex");
const pathFor = (tenantId: string) => join(root, `gslot_${digest(tenantId)}.json`);
function seal(document: NativeGmailSlot | NativeGmailDocument): Buffer {
  const envelope = { schemaVersion: 1, algorithm: "aes-256-gcm", tenantDigest: digest(document.tenantId), documentRevision: document.revision,
    keyId: env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID, iv: randomBytes(12).toString("base64"), tag: "", ciphertext: "" };
  const key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(master).digest();
  const cipher = createCipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", envelope.tenantDigest, envelope.documentRevision, envelope.keyId])));
  envelope.ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]).toString("base64"); envelope.tag = cipher.getAuthTag().toString("base64");
  return Buffer.from(JSON.stringify(envelope));
}
const blank = (index: number): NativeGmailRecord => ({ recordId: createHash("sha256").update(`fixture-record-${index}`).digest("base64url"), registryLocator: "record",
  version: 0, pendingVersion: 0, active: null, attempt: null, job: null });
function populated(tenantId: string, phase: NativeGmailAttempt["phase"] = "pending", maximal = false): NativeGmailSlot {
  const length = (value: string, max: number) => maximal ? value.padEnd(max, "x") : value;
  const subject = length("fixture-principal", 255), projectId = length("fixture-project", 160), clientId = maximal ? "a".repeat(273) + ".apps.googleusercontent.com" : "fixture-client.apps.googleusercontent.com";
  const authorizationId = "a".repeat(43), binding: GoogleGrantBinding = { tenantId, identity: { projectId, clientId, principal: { issuer: "https://accounts.google.com", subject }, authorizationContext: { kind: "gmail_mailbox", authorizationId } }, resourceType: "gmail_mailbox", resourceId: subject };
  const connectionId = googleGrantBindingId(binding), epoch = length("fixture-epoch-0123456789", 180), revision = length("fixture-binding", 180);
  const mailbox: NativeGmailActive["mailbox"] = { tenantId, connectionId, principalId: subject, mailboxEmail: maximal ? "a".repeat(240) + "@example.test" : "fixture@example.test", revision };
  const active: NativeGmailActive = { id: connectionId, clientKey: length("fixture-client", 160), projectId, binding, mailbox, groupEpoch: 5, epoch,
    status: "connected", committedRevision: 23, committedAt: at, lastSyncedAt: at, lastErrorCode: null,
    autoSync: { enabled: true, approval: { id: length("fixture-approval-0123456789", 180), approverUserId: length("fixture-owner", 180), approvedAt: at,
      connectionVersion: 41, bindingRevision: revision, groupEpoch: 5, epoch, policyRevision: length("fixture-policy", 180), nextRunAt: at, pausedReason: null } } };
  let state = maximal ? "s".repeat(7600) : "fixture-state-01234567890123456789"; const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: clientId, response_type: "code", state, scope: "openid https://www.googleapis.com/auth/gmail.readonly" }).toString();
  if (maximal) { state += "s".repeat(8192 - url.href.length); url.searchParams.set("state", state); }
  const attempt: NativeGmailAttempt = { id: length("fixture-attempt-0123456789", 180), version: 17, phase, intent: "reconnect", actorId: length("fixture-owner", 180),
    sessionHash: "b".repeat(64), clientKey: active.clientKey, projectId, clientConfigDigest: "c".repeat(64), createdAt: at, expiresAt: new Date(now + 600_000).toISOString(),
    expectedConnectionVersion: 41, expectedCredentialRevision: 31, expectedBindingRevision: 37, expectedPrincipal: binding.identity.principal, authorizationId,
    authorizationFence: { projectId, projectAuthEpoch: 7, registryRevision: 29 }, stateDigest: createHash("sha256").update(state).digest("hex"), authorizationUrl: url.href,
    autoSync: true, errorCode: null, candidate: { binding, mailbox, expectedCredentialRevision: 31, expectedBindingRevision: 37, groupEpoch: 5, epoch, phase: "cache", verifiedAt: at } };
  return NativeGmailSlotSchema.parse({ schemaVersion: 1, tenantId, revision: 9, version: 41, pendingVersion: 17, active, attempt,
    job: { id: length("fixture-job-0123456789", 180), connectionVersion: 41, approvalId: active.autoSync.approval!.id, startedAt: at, expiresAt: new Date(now + 30_000).toISOString(), phase: "fetching" } });
}
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw Error("No network permitted in journal fixtures"); }) as typeof fetch;
try {
  equal(await store.readDocument("fixture-absent"), { schemaVersion: 2, tenantId: "fixture-absent", revision: 0, records: [] }, "Absent tenant has an empty collection, never a synthetic first mailbox");
  equal(await readdir(temporary), [], "Read is side-effect free");
  const tenantId = "fixture-fresh";
  let document = await store.updateDocument(tenantId, { expectedRevision: 0 }, draft => { draft.records.push(blank(1), blank(2)); });
  equal(document.records.map(record => record.version), [0, 0], "Independent records start at version zero");
  const second = structuredClone(document.records[1]);
  document = await store.updateDocument(tenantId, { expectedRevision: document.revision }, draft => { draft.records[0].version++; });
  equal(document.records[1], second, "A record update preserves the sibling exactly");
  await denied(store.read(tenantId), "GMAIL_SLOT_AMBIGUOUS");
  await denied(store.update(tenantId, { expectedRevision: document.revision }, () => {}), "GMAIL_SLOT_AMBIGUOUS");
  const otherStore = createNativeGmailSlotStore({ root, env, now: () => now });
  const races = await Promise.allSettled([store, otherStore].map(current => current.updateDocument(tenantId, { expectedRevision: document.revision }, draft => { draft.records[1].pendingVersion++; })));
  equal(races.filter(row => row.status === "fulfilled").length, 1, "Tenant CAS admits exactly one competing writer"); await otherStore.close();
  document = await store.readDocument(tenantId);
  const pristine = await readFile(pathFor(tenantId));
  for (const change of [
    (draft: NativeGmailDocument) => { draft.records.push(...Array.from({ length: 15 }, (_, index) => blank(index + 10))); },
    (draft: NativeGmailDocument) => { draft.records[1].recordId = draft.records[0].recordId; },
    (draft: NativeGmailDocument) => { draft.records[0].registryLocator = "legacy"; },
    (draft: NativeGmailDocument) => { draft.tenantId = "wrong-tenant"; },
    (draft: NativeGmailDocument) => { draft.revision++; },
  ]) {
    await denied(store.updateDocument(tenantId, { expectedRevision: document.revision }, change), "GMAIL_SLOT_INPUT");
    check((await readFile(pathFor(tenantId))).equals(pristine), "Invalid mutation preserves canonical ciphertext");
  }
  await denied(store.updateDocument(tenantId, { expectedRevision: document.revision }, (async () => {}) as never), "GMAIL_SLOT_INPUT");
  let full = await store.updateDocument("fixture-capacity", { expectedRevision: 0 }, draft => { draft.records = Array.from({ length: 16 }, (_, index) => blank(index)); });
  equal(full.records.length, 16, "Sixteen pending/empty record reservations count toward capacity");
  await denied(store.updateDocument(full.tenantId, { expectedRevision: full.revision }, draft => { draft.records.push(blank(17)); }), "GMAIL_SLOT_INPUT");

  // Every legacy phase is retained; migration does not resume OAuth, alter an
  // approval, synthesize authorization context, or touch any external ciphertext.
  const outside = ["grant-ciphertext", "cache-ciphertext", "policy-ciphertext"].map(name => join(temporary, name));
  for (const path of outside) await writeFile(path, randomBytes(80));
  const outsideBefore = await Promise.all(outside.map(path => readFile(path)));
  for (const phase of ["preparing", "pending", "exchanging", "installing", "completed", "failed", "cancelled"] as const) {
    const legacy = populated(`fixture-${phase}`, phase), path = pathFor(legacy.tenantId), bytes = seal(legacy); await writeFile(path, bytes);
    const view = await store.readDocument(legacy.tenantId);
    check((await readFile(path)).equals(bytes), "Normalizing legacy read changes no bytes");
    equal(view.records[0].recordId, nativeGmailLegacyRecordId(legacy.tenantId), "Legacy record identity is deterministic");
    equal(view.records[0].registryLocator, "legacy", "Existing registry locators remain explicitly legacy");
    await denied(store.updateDocument(legacy.tenantId, { expectedRevision: legacy.revision }, draft => { draft.records.push(blank(99)); }), "GMAIL_SLOT_MIGRATION");
    const next = await store.migrateLegacy(legacy.tenantId, { expectedRevision: legacy.revision, quiescent: true });
    const { recordId: _recordId, registryLocator: _locator, ...preserved } = next.records[0];
    const { schemaVersion: _schemaVersion, tenantId: _tenantId, revision: _revision, ...original } = legacy;
    equal(preserved, original, `Migration preserves all ${phase} journal/recovery/approval/job fields`);
    equal(next.revision, legacy.revision + 1, "Only document revision advances during migration");
    const committed = await readFile(path); equal(await store.migrateLegacy(legacy.tenantId, { expectedRevision: legacy.revision, quiescent: true }), next, "Lost migration response is idempotent");
    check((await readFile(path)).equals(committed), "Idempotent migration does not re-encrypt or rewrite");
    const added = await store.updateDocument(legacy.tenantId, { expectedRevision: next.revision }, draft => { draft.records.push(blank(99)); });
    equal(added.records[0], next.records[0], "Installing a sibling preserves migrated legacy record exactly");
  }
  equal(await Promise.all(outside.map(path => readFile(path))), outsideBefore, "Grant/cache/policy ciphertext outside coordination journal remains byte-identical");
  const emptyLegacy: NativeGmailSlot = { schemaVersion: 1, tenantId: "fixture-empty-legacy", revision: 3, version: 12, pendingVersion: 8, active: null, attempt: null, job: null };
  await writeFile(pathFor(emptyLegacy.tenantId), seal(emptyLegacy));
  const migratedEmpty = await store.migrateLegacy(emptyLegacy.tenantId, { expectedRevision: 3, quiescent: true });
  equal([migratedEmpty.records.length, migratedEmpty.records[0].version, migratedEmpty.records[0].pendingVersion], [1, 12, 8], "Empty legacy journal retains its generation counters and one explicit legacy record");
  const oldContext = populated("fixture-old-context");
  for (const binding of [oldContext.active!.binding, oldContext.attempt!.candidate!.binding]) delete binding.identity.authorizationContext;
  delete oldContext.attempt!.authorizationId;
  oldContext.active!.id = oldContext.active!.mailbox.connectionId = oldContext.attempt!.candidate!.mailbox.connectionId = googleGrantBindingId(oldContext.active!.binding);
  await writeFile(pathFor(oldContext.tenantId), seal(oldContext));
  const migratedOld = await store.migrateLegacy(oldContext.tenantId, { expectedRevision: oldContext.revision, quiescent: true });
  check(!migratedOld.records[0].active!.binding.identity.authorizationContext && !migratedOld.records[0].attempt!.authorizationId, "Migration never synthesizes omitted authorization context or changes old grant identity");
  check(!Object.hasOwn(migratedOld.records[0].attempt!, "startRequestId"), "Legacy reads never synthesize an idempotency key");
  const keyedAttempt = structuredClone(migratedOld.records[0].attempt!); keyedAttempt.startRequestId = "r".repeat(43);
  equal(nativeGmailRegistryAttemptFields(keyedAttempt), nativeGmailRegistryAttemptFields(migratedOld.records[0].attempt!), "Start request nonce does not change legacy immutable provider projection");
  const keyedDocument = await store.updateDocument(oldContext.tenantId, { expectedRevision: migratedOld.revision }, draft => { draft.records[0].attempt!.startRequestId = keyedAttempt.startRequestId; });
  equal((await store.readDocument(oldContext.tenantId)).records[0].attempt!.startRequestId, keyedAttempt.startRequestId, "Optional request nonce survives actual encrypted journal round-trip");
  await denied(store.updateDocument(oldContext.tenantId, { expectedRevision: keyedDocument.revision }, draft => { draft.records[0].attempt!.startRequestId = "bad"; }), "GMAIL_SLOT_INPUT");
  const legacy = populated("fixture-compatible"); await writeFile(pathFor(legacy.tenantId), seal(legacy));
  const compatible = await store.updateDocument(legacy.tenantId, { expectedRevision: legacy.revision }, draft => { draft.records[0].active!.lastErrorCode = "FIXTURE_ATTENTION"; });
  equal((await store.read(legacy.tenantId)).active!.lastErrorCode, "FIXTURE_ATTENTION", "Unambiguous legacy record mutation preserves v1 representation");
  await denied(store.migrateLegacy(legacy.tenantId, { expectedRevision: compatible.revision, quiescent: false } as never), "GMAIL_SLOT_INPUT");
  await denied(store.migrateLegacy(legacy.tenantId, { expectedRevision: compatible.revision - 1, quiescent: true }), "GMAIL_SLOT_CONFLICT");

  // Simulate process loss after encrypted pending sync and before rename.
  const interrupted = populated("fixture-interrupted", "installing"), path = pathFor(interrupted.tenantId), mainBytes = seal(interrupted);
  await writeFile(path, mainBytes); const view = await store.readDocument(interrupted.tenantId), next = { ...view, revision: view.revision + 1 };
  await writeFile(path + ".pending", seal(next));
  equal(await store.migrateLegacy(interrupted.tenantId, { expectedRevision: interrupted.revision, quiescent: true }), next, "Exact interrupted migration is promoted without replaying installation");
  await assert.rejects(readFile(path + ".pending"), error => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
  await writeFile(path, mainBytes);
  for (const pending of [Buffer.from("corrupt ciphertext"), seal({ ...next, records: [...next.records, blank(3)] }), seal({ ...interrupted, revision: interrupted.revision + 1 })]) {
    await writeFile(path + ".pending", pending);
    await denied(store.migrateLegacy(interrupted.tenantId, { expectedRevision: interrupted.revision, quiescent: true }), "GMAIL_SLOT_STORAGE");
    check((await readFile(path)).equals(mainBytes) && (await readFile(path + ".pending")).equals(pending), "Ambiguous or corrupt migration preserves main and pending bytes");
    await unlink(path + ".pending");
  }
  const originalOpen = fs.open, competing = seal({ ...interrupted, revision: interrupted.revision + 1 }); let arrived = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (!arrived && String(args[0]) === path + ".pending" && args[1] === "wx") { arrived = true; await writeFile(path + ".pending", competing); }
    return originalOpen(...args);
  }) as typeof fs.open; syncBuiltinESMExports();
  try { await denied(store.migrateLegacy(interrupted.tenantId, { expectedRevision: interrupted.revision, quiescent: true }), "GMAIL_SLOT_STORAGE"); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  check(arrived && (await readFile(path)).equals(mainBytes) && (await readFile(path + ".pending")).equals(competing), "Migration never deletes a pending file arriving after its absence check");
  await unlink(path + ".pending");

  // Exercise a deliberately maximal sixteen-record journal, including long
  // authorization URLs, independent registry refs, active grants and worker jobs.
  const maxTenant = "m".repeat(80), maxRecords: NativeGmailRecord[] = [];
  for (let index = 0; index < 16; index++) {
    const slot = populated(maxTenant, "installing", true), id = blank(index).recordId;
    slot.active!.binding.identity.principal.subject = `p${index}`.padEnd(255, "x"); slot.active!.binding.resourceId = slot.active!.binding.identity.principal.subject;
    slot.active!.mailbox.principalId = slot.active!.binding.identity.principal.subject; slot.active!.id = slot.active!.mailbox.connectionId = googleGrantBindingId(slot.active!.binding);
    slot.attempt!.expectedPrincipal = structuredClone(slot.active!.binding.identity.principal); slot.attempt!.id = `fixture-attempt-${index}`.padEnd(180, "x");
    slot.attempt!.candidate!.binding = structuredClone(slot.active!.binding); slot.attempt!.candidate!.mailbox = structuredClone(slot.active!.mailbox);
    for (const component of ["active", "attempt"] as const) {
      const fields = component === "active" ? nativeGmailRegistryActiveFields(slot.active!) : nativeGmailRegistryAttemptFields(slot.attempt!);
      slot[component]!.registryInstance = { kind: "gmail", tenantId: maxTenant, recordId: id, projectId: slot.active!.projectId, slotDigest: nativeGoogleSlotDigest(maxTenant), component,
        instanceId: createHash("sha256").update(`fixture-instance-${component}-${index}`).digest("base64url"), payloadDigest: nativeGoogleRegistryPayloadDigest(fields), bindingFingerprint: nativeGoogleBindingFingerprint(slot.active!.binding) };
    }
    const { schemaVersion: _schemaVersion, tenantId: _tenantId, revision: _revision, ...fields } = slot;
    maxRecords.push({ recordId: id, registryLocator: "record", ...fields });
  }
  const maximum = NativeGmailDocumentSchema.parse({ schemaVersion: 2, tenantId: maxTenant, revision: 1, records: maxRecords });
  const plainBytes = Buffer.byteLength(JSON.stringify(maximum)); check(plainBytes < NATIVE_GMAIL_MAX_PLAIN_BYTES, "Sixteen maximal journals fit the deliberate plaintext limit");
  await writeFile(pathFor(maxTenant), seal(maximum)); equal(await store.readDocument(maxTenant), maximum, "Maximal encrypted collection round-trips");
  const changed = await store.updateDocument(maxTenant, { expectedRevision: 1 }, draft => { draft.records[15].active!.lastErrorCode = "FIXTURE_ATTENTION"; });
  equal(changed.records.slice(0, 15), maximum.records.slice(0, 15), "Large last-record update preserves every preceding mailbox");
  const invalid = structuredClone(maximum); invalid.records[1].active!.registryInstance!.recordId = invalid.records[0].recordId;
  check(!NativeGmailDocumentSchema.safeParse(invalid).success, "Sibling registry references cannot be relabeled");
  invalid.records[1] = structuredClone(invalid.records[0]); invalid.records[1].recordId = blank(99).recordId;
  check(!NativeGmailDocumentSchema.safeParse(invalid).success, "Duplicate active connections and attempts cannot enter separate records");
  const largeBytes = await readFile(pathFor(maxTenant));
  await denied(store.updateDocument(maxTenant, { expectedRevision: changed.revision }, draft => { draft.records[0].active!.committedAt = "2026-12-02T09:00:00." + "1".repeat(NATIVE_GMAIL_MAX_PLAIN_BYTES) + "Z"; }), "GMAIL_SLOT_CAPACITY");
  check((await readFile(pathFor(maxTenant))).equals(largeBytes), "Oversized schema-valid values fail the byte limit without replacing ciphertext");
  const wrongKey = createNativeGmailSlotStore({ root, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: master + "wrong" } });
  await denied(wrongKey.migrateLegacy(maxTenant, { expectedRevision: changed.revision, quiescent: true }), "GMAIL_SLOT_STORAGE"); await wrongKey.close();
  check((await readFile(pathFor(maxTenant))).equals(largeBytes), "Wrong-key migration cannot rewrite existing ciphertext");
  const { recordId: _legacyRefId, registryLocator: _legacyRefLocator, ...legacyRefFields } = structuredClone(maximum.records[0]);
  for (const component of ["active", "attempt"] as const) delete legacyRefFields[component]!.registryInstance!.recordId;
  const legacyWithRefs = NativeGmailSlotSchema.parse({ schemaVersion: 1, tenantId: maxTenant, revision: 9, ...legacyRefFields }), refBytes = seal(legacyWithRefs);
  await writeFile(pathFor(maxTenant), refBytes);
  await denied(store.updateDocument(maxTenant, { expectedRevision: 9 }, draft => { delete draft.records[0].active!.registryInstance; }), "GMAIL_SLOT_REGISTRY");
  check((await readFile(pathFor(maxTenant))).equals(refBytes), "Legacy draft cannot mutate the authenticated prior snapshot to bypass publication checks");
  // The old timestamp schema accepts long fractional seconds. Preserve even a
  // journal at the original 128 KiB ceiling alongside fifteen large new records;
  // the new byte bound must not force truncation of valid legacy coordination.
  const maximumLegacy = populated(maxTenant, "installing", true), oldPlain = Buffer.byteLength(JSON.stringify(maximumLegacy)), stampPrefix = "2026-12-02T09:00:00.";
  maximumLegacy.active!.committedAt = stampPrefix + "1".repeat(128 * 1024 - 1 - oldPlain + at.length - stampPrefix.length - 1) + "Z";
  equal(Buffer.byteLength(JSON.stringify(maximumLegacy)), 128 * 1024 - 1, "Legacy preservation fixture reaches the original plaintext ceiling");
  await writeFile(pathFor(maxTenant), seal(maximumLegacy));
  const migratedMaximum = await store.migrateLegacy(maxTenant, { expectedRevision: maximumLegacy.revision, quiescent: true });
  const legacyPlusFifteen = NativeGmailDocumentSchema.parse({ ...migratedMaximum, records: [migratedMaximum.records[0], ...maximum.records.slice(1)] });
  const mixedBytes = Buffer.byteLength(JSON.stringify(legacyPlusFifteen)); check(mixedBytes < NATIVE_GMAIL_MAX_PLAIN_BYTES, "Original maximum legacy journal plus fifteen large records fits the bounded collection");
  await writeFile(pathFor(maxTenant), seal(legacyPlusFifteen)); equal(await store.readDocument(maxTenant), legacyPlusFifteen, "Sixteen-record collection preserves the largest old journal without truncation");
  const found: NativeGmailDocument[] = []; let cursor: string | undefined;
  do { const batch = await store.scanDocuments({ limit: 2, cursor }); check(batch.visited <= 2, "Discovery obeys bounded directory visitation"); found.push(...batch.items); cursor = batch.nextCursor || undefined; } while (cursor);
  check(found.some(row => row.tenantId === maxTenant && row.records.length === 16), "Bounded discovery includes full collections without first-record fallback");
  const batch = await store.scanDocuments({ limit: 1 }); if (batch.nextCursor) { now += 60_001; await denied(store.scanDocuments({ cursor: batch.nextCursor }), "GMAIL_SLOT_CURSOR"); }
  console.log(`Native Gmail multi-store: ${checks} checks passed; large16=${plainBytes}, maximumLegacy+15=${mixedBytes}/${NATIVE_GMAIL_MAX_PLAIN_BYTES} plaintext bytes; no providers or real auth data.`);
} finally {
  globalThis.fetch = originalFetch; await store.close();
  assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true });
}
