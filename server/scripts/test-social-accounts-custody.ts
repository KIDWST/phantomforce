/** Actual encrypted synthetic custody, gates and crash files; no providers. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { legacySocialPrivateRoots, LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { withLegacySocialGate } from "../src/connectors/legacy-social-gate.js";
import { GenericSocialPlatformSchema, LegacySocialDocumentSchema, migrateLegacySocialAccountsDocument, validateLegacySocialDocument, computeSocialAppSnapshotDigest,
  type LegacySocialDocument, type SocialAttempt, type StoredConnection } from "../src/connectors/legacy-social-schema.js";
import { readLegacySocialStartupPlan, runLegacySocialStartupOperation } from "../src/connectors/legacy-social-startup.js";

const secret = "fixture-only-social-accounts-custody-original-master-" + "k".repeat(40), keyId = "social-v1", now = Date.parse("2026-12-02T18:00:00Z"), at = new Date(now).toISOString();
const id = (text: string) => createHash("sha256").update(text).digest("base64url");
const temp = await mkdtemp(join(tmpdir(), "pf-social-accounts-")), env = { PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(temp, "private"), PHANTOMFORCE_SOCIAL_DATA_DIR: join(temp, "legacy"), PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: secret };
const roots = legacySocialPrivateRoots(env); await mkdir(roots.base, { recursive: true });
const storage = createLegacySocialStorage({ path: roots.store, secret, keyId }); let checks = 0;
const check = (condition: unknown, label: string) => { assert.ok(condition, label); checks++; };
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
const denied = async (work: Promise<unknown>, code?: string) => { await assert.rejects(work, error => !code || (error as {code?:string}).code === code); checks++; };
function connection(platform: StoredConnection["platform"], suffix: string): StoredConnection {
  return { provider: "fixture-" + platform, platform, accountId: "resource-" + suffix, accountName: "Original " + suffix, accessToken: "fixture-access-" + suffix, refreshToken: "fixture-refresh-" + suffix,
    connectedAt: at, updatedAt: at, expiresAt: "2026-11-01T00:00:00.000Z", incarnation: id("incarnation-" + suffix), revision: 23, issuerState: "legacy_unverified", appDigest: null, protocol: null, authorizationAttemptId: null };
}
function legacy(): LegacySocialDocument {
  const document: LegacySocialDocument = { version: 2, storeId: LEGACY_SOCIAL_STORE_ID, revision: 7, connections: [], attempts: [], migration: null };
  for (const platform of GenericSocialPlatformSchema.options) {
    const tenantId = "fixture-" + platform, installed = connection(platform, platform); document.connections.push({ tenantId, connection: installed });
    for (const phase of ["pending", "consumed", "completed", "failed", "cancelled"] as const) {
      const fields = { platform, protocol: "fixture-" + platform, clientId: "fixture-client", clientSecret: "fixture-client-secret", redirectUri: "https://app.example.test/callback", scopes: ["fixture.scope"] }, app = { ...fields, configurationDigest: computeSocialAppSnapshotDigest(fields) };
      const ref = { tenantId, platform, incarnation: installed.incarnation, revision: installed.revision, updatedAt: installed.updatedAt };
      document.attempts.push({ attemptId: id(platform + phase), version: 1, platform, tenantId, actorId: "fixture-owner", sessionHash: "a".repeat(64), stateDigest: "b".repeat(64), createdAt: now, expiresAt: now + 20 * 60000,
        phase, app: phase === "pending" || phase === "consumed" ? app : null, appDigest: app.configurationDigest, codeVerifier: phase === "pending" || phase === "consumed" ? "original-pkce-verifier" : null,
        expected: phase === "consumed" ? null : ref, completed: phase === "completed" ? ref : null, selection: null });
    }
  }
  // Distinct old state digests, including consumed attempts, remain unchanged.
  document.attempts.forEach(attempt => { attempt.stateDigest = createHash("sha256").update(attempt.attemptId).digest("hex"); });
  const meta = connection("facebook", "meta"), tenantId = "fixture-meta", fields = { platform: "facebook" as const, protocol: "fixture-meta", clientId: "fixture-client", redirectUri: "https://app.example.test/callback", scopes: [] };
  document.connections.push({ tenantId, connection: meta }); document.attempts.push({ attemptId: id("meta-selecting"), version: 1, platform: "facebook", tenantId, actorId: "fixture-owner", sessionHash: "c".repeat(64), stateDigest: "d".repeat(64), createdAt: now, expiresAt: now + 20 * 60000,
    phase: "selecting", app: { ...fields, configurationDigest: computeSocialAppSnapshotDigest(fields) }, appDigest: computeSocialAppSnapshotDigest(fields), codeVerifier: "original-meta-pkce", expected: null, completed: null,
    selection: { selectionId: id("meta-selection"), pages: [{ id: "123", name: "Original Page", accessToken: "original-page-token" }], scopes: [], expiresAt: now + 60000 } });
  validateLegacySocialDocument(document); return document;
}
function seal(document: LegacySocialDocument) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", createHash("sha256").update("phantomforce.legacy-social.custody.key.v2\0").update(secret).digest(), iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.legacy-social.custody.v2", 2, LEGACY_SOCIAL_STORE_ID, document.revision, keyId])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]);
  return Buffer.from(JSON.stringify({ version: 2, purpose: "phantomforce.legacy-social.custody.v2", storeId: LEGACY_SOCIAL_STORE_ID, revision: document.revision, keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("base64") }));
}
const originalFetch = globalThis.fetch; globalThis.fetch = (async () => { throw Error("No providers in custody fixtures"); }) as typeof fetch;
try {
  const original = legacy(), originalBytes = seal(original); await writeFile(roots.store, originalBytes);
  const current = storage.read()!; equal(current, original, "Original encrypted v2 schema is admitted without inferred account proof");
  equal(storage.accountsMigration(current), "required", "Read-only compatibility reports required migration"); check((await readFile(roots.store)).equals(originalBytes), "GET/read leaves v2 ciphertext unchanged");
  const mapped = migrateLegacySocialAccountsDocument(original); equal(mapped.revision, original.revision, "Pure transform changes no revision");
  const stripped = structuredClone(mapped); stripped.version = 2; stripped.attempts.forEach(attempt => { delete attempt.account; }); equal(stripped, original, "All identity/revision/timestamp/actor/session/app/PKCE/attempt/selection fields survive exactly");
  for (const attempt of mapped.attempts.filter(attempt => attempt.account)) {
    check(attempt.account!.connectionId === (attempt.expected?.incarnation || attempt.completed?.incarnation || migrateLegacySocialAccountsDocument(original).attempts.find(row => row.attemptId === attempt.attemptId)!.account!.connectionId), "Legacy target mapping is deterministic and original-ref bound");
    check(!attempt.account!.requestId && !attempt.authorizationState, "Migration never fabricates request nonce or OAuth state");
  }
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    await denied(storage.save(gate, current, mapped, async () => {}), "SOCIAL_MIGRATION_REQUIRED");
    const migrated = await storage.migrateAccounts(gate, current, async () => {}); equal(migrated, { ...mapped, revision: original.revision + 1 }, "Explicit gated migration only advances custody revision");
  });
  const migratedBytes = await readFile(roots.store), migrated = storage.read()!;
  equal(JSON.parse(migratedBytes.toString()).purpose, "phantomforce.legacy-social.custody.v2", "Envelope/key/AAD domain remains unchanged");
  check(!migratedBytes.includes(Buffer.from("original-pkce")) && !migratedBytes.includes(Buffer.from("fixture-access")), "Tokens/PKCE/account context remain encrypted");
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => { await storage.migrateAccounts(gate, migrated, async () => {}); });
  check((await readFile(roots.store)).equals(migratedBytes), "Already-v3 migration is idempotent without re-encryption");
  await denied(storage.migrateAccounts({} as never, migrated, async () => {})); check((await readFile(roots.store)).equals(migratedBytes), "Forged gate cannot migrate any scope");
  const next = { ...mapped, revision: original.revision + 1 }, pendingBytes = seal(next);
  await writeFile(roots.store, originalBytes); await writeFile(roots.store + ".pending", pendingBytes);
  const beforeResume = storage.read()!; equal(storage.accountsMigration(beforeResume), "resume_required", "Exact authenticated schema transformation is typed separately from generic pending");
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    assert.throws(() => storage.cleanPending(gate, beforeResume), { code: "SOCIAL_MIGRATION_REQUIRED" }); checks++;
    await storage.migrateAccounts(gate, beforeResume, async () => {}, { resumeOnly: true });
  });
  check((await readFile(roots.store)).equals(pendingBytes), "Crash resume promotes exact pending ciphertext rather than regenerating it");
  await assert.rejects(readFile(roots.store + ".pending"), { code: "ENOENT" }); checks++;
  await writeFile(roots.store, originalBytes);
  const ordinary = structuredClone(original); ordinary.revision++; ordinary.attempts[0].phase = "cancelled"; ordinary.attempts[0].app = null; ordinary.attempts[0].codeVerifier = null;
  await writeFile(roots.store + ".pending", seal(ordinary)); const ordinaryBefore = await readFile(roots.store + ".pending");
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    const head = storage.read()!; await storage.migrateAccounts(gate, head, async () => {}, { resumeOnly: true });
    check((await readFile(roots.store + ".pending")).equals(ordinaryBefore), "Resume-only never consumes ordinary pending authorization state");
    await denied(storage.migrateAccounts(gate, head, async () => {}), "SOCIAL_RECOVERY_REQUIRED"); storage.cleanPending(gate, head);
    await storage.migrateAccounts(gate, head, async () => {});
  });
  equal(storage.read()!.attempts[0].phase, "pending", "Ordinary recovery never adopts an uncommitted phase before migration");
  for (const bytes of [Buffer.from("corrupt ciphertext"), seal({ ...next, attempts: next.attempts.map((row, i) => i ? row : { ...row, actorId: "different-actor" }) })]) {
    await writeFile(roots.store, originalBytes); await writeFile(roots.store + ".pending", bytes);
    assert.throws(() => storage.pending(storage.read())); checks++;
    check((await readFile(roots.store)).equals(originalBytes) && (await readFile(roots.store + ".pending")).equals(bytes), "Corrupt/foreign pending is preserved rather than normalized"); await unlink(roots.store + ".pending");
  }
  const wrong = createLegacySocialStorage({ path: roots.store, secret: secret + "wrong", keyId }); assert.throws(() => wrong.read()); checks++;
  check((await readFile(roots.store)).equals(originalBytes), "Wrong master never triggers key regeneration or file replacement");
  const plan = await readLegacySocialStartupPlan(env); check(!plan.complete && plan.accountsMigration === "required" && /^[a-f0-9]{64}$/.test(plan.custodyDigest), "Startup binds the original custody bytes and pauses v2 readiness");
  await denied(runLegacySocialStartupOperation({ env, repoRoot: resolve("."), operation: "accounts-migrate", lease: {} as never, plan }), "SOCIAL_STARTUP_LEASE");
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => {
    const head = storage.read()!, options = { resumeOnly: true }; let enter!: () => void, release!: () => void;
    const entered = new Promise<void>(done => { enter = done; }), barrier = new Promise<void>(done => { release = done; }); let first = true;
    const held = storage.migrateAccounts(gate, head, async () => { if (first) { first = false; enter(); await barrier; } }, options);
    await entered; options.resumeOnly = false; head.attempts[0].actorId = "mutated-after-admission"; release(); const result = await held;
    check((await readFile(roots.store)).equals(originalBytes), "Held resume-only operation cannot widen through mutable options or caller head");
    equal(result!.attempts[0].actorId, original.attempts[0].actorId, "Captured authenticated head is independent of caller edits");
    let admissions = 0; await denied(storage.migrateAccounts(gate, storage.read(), async () => { if (++admissions === 3) throw Error("fixture-lost-parent-lease"); }));
    check((await readFile(roots.store)).equals(originalBytes), "Lost lease after fsync fences schema migration rename");
    await assert.rejects(readFile(roots.store + ".pending"), { code: "ENOENT" }); checks++;
  });

  // A changed connection must prove its client/resource against the consumed
  // encrypted app snapshot, beyond merely having valid AEAD and typed fields.
  const proofHead = migrateLegacySocialAccountsDocument(original), proofAttempt = proofHead.attempts.find(row => row.platform === "tiktok" && row.phase === "consumed")!;
  await writeFile(roots.store, seal(proofHead)); const proofPending = structuredClone(proofHead); proofPending.revision++;
  const installed: StoredConnection = { ...connection("tiktok", "new-resource"), incarnation: proofAttempt.account!.connectionId, revision: 1, issuerState: "authorization_exchange", appDigest: proofAttempt.appDigest, protocol: proofAttempt.app!.protocol,
    authorizationAttemptId: proofAttempt.attemptId, accountIdentity: { clientId: proofAttempt.app!.clientId, resourceId: "resource-new-resource", resourceKind: "account" } };
  proofPending.connections.push({ tenantId: proofAttempt.tenantId, connection: installed }); const completed = proofPending.attempts.find(row => row.attemptId === proofAttempt.attemptId)!;
  completed.phase = "completed"; completed.app = null; completed.codeVerifier = null; completed.completed = { tenantId: completed.tenantId, platform: completed.platform, incarnation: installed.incarnation, revision: installed.revision, updatedAt: installed.updatedAt };
  await writeFile(roots.store + ".pending", seal(proofPending)); check(Boolean(storage.pending(storage.read())), "Exact new-account pending publication has valid original app/resource proof"); await unlink(roots.store + ".pending");
  for (const change of [
    (row: StoredConnection) => { row.accountIdentity!.clientId = "foreign-client"; },
    (row: StoredConnection) => { row.accountIdentity!.resourceId = "foreign-resource"; },
    (row: StoredConnection) => { row.issuerState = "legacy_unverified"; row.appDigest = row.protocol = row.authorizationAttemptId = null; },
  ]) {
    const invalid = structuredClone(proofPending); change(invalid.connections.at(-1)!.connection); const bytes = seal(invalid); await writeFile(roots.store + ".pending", bytes);
    assert.throws(() => storage.pending(storage.read())); checks++; check((await readFile(roots.store + ".pending")).equals(bytes), "Malformed app/resource/issuer proof remains preserved and unavailable"); await unlink(roots.store + ".pending");
  }

  const full: LegacySocialDocument = { version: 3, storeId: LEGACY_SOCIAL_STORE_ID, revision: 1, connections: [], attempts: [], migration: null };
  for (const platform of GenericSocialPlatformSchema.options) for (let index = 0; index < 16; index++) {
    const row = connection(platform, platform + index); row.accessToken = "a".repeat(16384); row.refreshToken = "r".repeat(16384); row.accountName = "n".repeat(16384); row.accountHandle = "h".repeat(16384);
    row.accountIdentity = { clientId: "fixture-client", resourceId: platform + index, resourceKind: "account" }; full.connections.push({ tenantId: "fixture-full", connection: row });
    row.accountId = platform + index; row.issuerState = "authorization_exchange"; row.appDigest = "e".repeat(64); row.protocol = "fixture-generic"; row.authorizationAttemptId = id("verified-attempt-" + platform + index);
  }
  validateLegacySocialDocument(full); checks++; const fullBytes = seal(full); check(fullBytes.length < 8 * 1024 * 1024, "Sixteen large-token/name/handle records for all four providers fit original8MiB envelope");
  await writeFile(roots.store, fullBytes); equal(storage.read()!.connections.length, 64, "All64 independently installed accounts round-trip with original custody key/domain");
  const overflow = structuredClone(full); overflow.connections.push({ tenantId: "fixture-full", connection: connection("tiktok", "seventeenth") }); assert.throws(() => validateLegacySocialDocument(overflow)); checks++;
  const nativeOverflow = { ...full, connections: [...full.connections, { tenantId: "fixture-native", connection: connection("youtube", "native1") }, { tenantId: "fixture-native", connection: connection("youtube", "native2") }] }; assert.throws(() => validateLegacySocialDocument(nativeOverflow)); checks++;
  const nativeProof = structuredClone(full); nativeProof.connections[0].connection.platform = "youtube"; assert.throws(() => validateLegacySocialDocument(nativeProof)); checks++;
  const reservations: LegacySocialDocument = { version: 3, storeId: LEGACY_SOCIAL_STORE_ID, revision: 1, connections: [], attempts: [], migration: null };
  for (const platform of GenericSocialPlatformSchema.options) for (let index = 0; index < 16; index++) {
    const attempt = structuredClone(mapped.attempts.find(row => row.platform === platform && row.phase === "consumed")!);
    attempt.tenantId = "fixture-reserved"; attempt.attemptId = id("reservation-" + platform + index); attempt.authorizationState = id("state-" + platform + index); attempt.stateDigest = createHash("sha256").update(attempt.authorizationState).digest("hex");
    attempt.account = { connectionId: id("reserved-connection-" + platform + index), intent: "add", requestId: id("request-" + platform + index) }; attempt.app!.clientSecret = "s".repeat(16384); attempt.app!.configurationDigest = computeSocialAppSnapshotDigest(attempt.app!); attempt.appDigest = attempt.app!.configurationDigest;
    reservations.attempts.push(attempt);
  }
  validateLegacySocialDocument(reservations); checks++; const reservedBytes = seal(reservations); await writeFile(roots.store, reservedBytes); equal(storage.read()!.attempts.length, 64, "Sixteen large encrypted reservations per provider round-trip without losing app/PKCE/state");
  const excessReserved = structuredClone(reservations), extra = structuredClone(excessReserved.attempts[0]); extra.attemptId = id("reservation17"); extra.account!.connectionId = id("reserved17"); extra.stateDigest = "f".repeat(64); delete extra.authorizationState; excessReserved.attempts.push(extra); assert.throws(() => validateLegacySocialDocument(excessReserved)); checks++;
  const combined = structuredClone(reservations); combined.connections.push({ tenantId: "fixture-reserved", connection: connection("tiktok", "installed-outside-reservations") }); assert.throws(() => validateLegacySocialDocument(combined)); checks++;
  const organizationStage = structuredClone(reservations); organizationStage.attempts = organizationStage.attempts.filter(row => row.platform === "linkedin").slice(0, 1);
  const selected = organizationStage.attempts[0]; selected.phase = "selecting"; selected.organizationSelection = { selectionId: id("approved-org-selection"), accessToken: "a".repeat(16384), refreshToken: "r".repeat(16384), scopes: ["r_organization_social"], tokenExpiresAt: new Date(now + 3600000).toISOString(), expiresAt: now + 60000, verifiedAt: at,
    organizations: Array.from({ length: 100 }, (_, index) => ({ id: String(index + 1), name: "n".repeat(16384) })) };
  validateLegacySocialDocument(LegacySocialDocumentSchema.parse(organizationStage)); checks++;
  const organizationBytes = seal(organizationStage); check(organizationBytes.length < 8 * 1024 * 1024, "One maximum100-organization staged grant is bounded by the existing envelope");
  await writeFile(roots.store, organizationBytes); equal(storage.read()!.attempts[0].organizationSelection, selected.organizationSelection, "Approved organization token/stage remains encrypted and complete");
  for (const change of [
    (attempt: SocialAttempt) => { attempt.organizationSelection!.organizations[0].id = "1".repeat(31); },
    (attempt: SocialAttempt) => { attempt.selection = { selectionId: id("wrong-meta-stage"), pages: [], scopes: [], expiresAt: now + 1000 }; },
    (attempt: SocialAttempt) => { attempt.phase = "completed"; attempt.app = null; attempt.codeVerifier = null; },
  ]) { const invalid = structuredClone(organizationStage); change(invalid.attempts[0]); assert.throws(() => validateLegacySocialDocument(LegacySocialDocumentSchema.parse(invalid))); checks++; }
  await writeFile(roots.store, fullBytes);
  const oversized = structuredClone(full); oversized.connections.forEach(row => { row.connection.metadata = Object.fromEntries(Array.from({ length: 10 }, (_, index) => ["large" + index, "x".repeat(16384)])); });
  await withLegacySocialGate({ root: roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => { await denied(storage.save(gate, storage.read(), oversized, async () => {}), "SOCIAL_CAPACITY"); });
  check((await readFile(roots.store)).equals(fullBytes), "Global byte-cap overflow preserves every account; no eviction or truncation");
  console.log(`Social accounts custody: ${checks} encrypted migration/capacity checks passed;64 large accounts=${fullBytes.length}/8388608 bytes; no providers.`);
} finally { globalThis.fetch = originalFetch; assert.ok(resolve(temp).startsWith(resolve(tmpdir()) + sep)); await rm(temp, { recursive: true, force: true }); }
