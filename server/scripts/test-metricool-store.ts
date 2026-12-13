import assert from "node:assert/strict";
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile, mkdir, symlink, link, unlink, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { z } from "zod";
import { createMetricoolStore, type MetricoolActor, type MetricoolOAuthContext, type MetricoolTokens, type MetricoolStoreOptions, type MetricoolOperation } from "../src/connectors/metricool-store.js";

const actor: MetricoolActor = { tenantId: "client-chicagoshots", userId: "fixture-owner-user", authSessionId: "fixture-auth-session-A" };
const oauth: MetricoolOAuthContext = { clientId: "fixture-public-client", redirectUri: "https://app.phantomforce.online/app/metricool-callback.html" };
const secret = "fixture-purpose-only-metricool-key-" + "q".repeat(64), keyId = "fixture-key", instant = Date.parse("2026-12-03T12:00:00.000Z");
const tokens = (): MetricoolTokens => ({ accessToken: "PRIVATE_ACCESS_TOKEN", refreshToken: "PRIVATE_REFRESH_TOKEN", expiresAt: instant + 3600000, scopes: ["mcp:read"], tokenType: "Bearer" });
const ownerHash = createHash("sha256").update(JSON.stringify([actor.tenantId, actor.userId])).digest("hex");
const file = (root: string) => join(root, "metricool_" + ownerHash + ".json");
if (process.argv[2] === "--race") {
  const root = process.argv[3], store = createMetricoolStore({ root, encryption: () => ({ secret, keyId }), authorize: async () => true, now: () => instant });
  try { await store.start(actor, { expectedVersion: 0, oauth }); process.stdout.write("created"); } catch (error) { process.stdout.write(String((error as { code?: string }).code)); }
  process.exit(0);
}
let passed = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); passed++; };
async function rejects(work: Promise<unknown>, code: string, label: string) { await assert.rejects(work, { code }, label); passed++; }
const temporary = await mkdtemp(join(tmpdir(), "pf-metricool-store-"));
let fixtureNumber = 0;
async function fixture(overrides: Partial<MetricoolStoreOptions> = {}) {
  const root = join(temporary, "fixture-" + ++fixtureNumber); let allowed = true, calls = 0, keyReads = 0;
  let hook: ((operation: MetricoolOperation, call: number) => void | Promise<void>) | undefined;
  const options: MetricoolStoreOptions = { root, now: () => instant, encryption: () => { keyReads++; return { secret, keyId }; }, authorize: async (who, operation) => { calls++; await hook?.(operation, calls); return allowed && who.userId === actor.userId && who.authSessionId === actor.authSessionId; }, ...overrides };
  const store = createMetricoolStore(options);
  return { root, options, store, deny: () => { allowed = false; }, allow: () => { allowed = true; }, hook: (value: typeof hook) => { hook = value; calls = 0; }, get calls() { return calls; }, get keyReads() { return keyReads; } };
}
async function installed(f: Awaited<ReturnType<typeof fixture>>) {
  const start = await f.store.start(actor, { expectedVersion: 0, oauth });
  const exchange = await f.store.consume(actor, { attemptId: start.attemptId, state: start.state });
  const status = await f.store.install(actor, exchange.lease, tokens());
  return { start, exchange, status, connection: await f.store.connection(actor, status.version) };
}
// Authenticated malformed/legacy fixtures use ONLY this test's synthetic key.
// They never read or write production custody and do not relax runtime admission.
async function fixtureClear(root: string) {
  const envelope = JSON.parse(await readFile(file(root), "utf8")), key = createHash("sha256").update("phantomforce.metricool.custody.key.v1\0").update(secret).digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.metricool.custody.v1", ownerHash, envelope.revision, keyId]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  return { envelope, key, document: JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8")) };
}
async function rewriteFixture(root: string, mutate: (document: ReturnType<typeof JSON.parse>) => void) {
  const { envelope, key, document } = await fixtureClear(root); mutate(document);
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.metricool.custody.v1", ownerHash, envelope.revision, keyId])));
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(document))), cipher.final()]);
  await writeFile(file(root), JSON.stringify({ ...envelope, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("base64") }));
}

{
  const f = await fixture(); f.deny(); await rejects(f.store.status(actor), "METRICOOL_AUTHORITY", "Denied authority precedes reads");
  check(f.keyReads === 0, "No encryption key is read before authority");
  await assert.rejects(readdir(f.root), { code: "ENOENT" }); passed++;
  const malformed = { ...actor, tenantId: "hot-flash-docs" } as unknown as MetricoolActor;
  await rejects(f.store.status(malformed), "METRICOOL_INPUT", "Tenant cannot be selected by arbitrary input");
  check(f.calls === 1, "Malformed scope does not consult authority or custody");
  f.allow(); check((await f.store.status(actor)).version === 0, "Fresh authorized storage is empty without key bootstrap");
  check((await readdir(f.root)).length === 0, "Reads create no persistent credentials or secret");
}
{
  const f = await fixture(), start = await f.store.start(actor, { expectedVersion: 0, oauth });
  check(/^[A-Za-z0-9_-]{43}$/.test(start.state) && start.state !== start.attemptId, "State and attempt identities are independent opaque nonces");
  const bytes = await readFile(file(f.root), "utf8");
  check(!bytes.includes(start.state) && !bytes.includes(oauth.clientId) && !bytes.includes(actor.userId), "Encrypted pending exposes no state, client or owner identifier");
  check(!JSON.stringify(await f.store.status(actor)).includes(start.state), "Safe pending status does not expose OAuth state");
  await rejects(f.store.consume(actor, { attemptId: start.attemptId, state: "a".repeat(43) }), "METRICOOL_CONFLICT", "Wrong state is rejected without consuming");
  const otherSession = { ...actor, authSessionId: "fixture-other-session" };
  const other = createMetricoolStore({ ...f.options, authorize: async () => true });
  await rejects(other.consume(otherSession, { attemptId: start.attemptId, state: start.state }), "METRICOOL_CONFLICT", "Even another valid owner session cannot consume the original session-bound state");
  const exchange = await f.store.consume(actor, { attemptId: start.attemptId, state: start.state });
  check(createHash("sha256").update(exchange.codeVerifier).digest("base64url") === start.codeChallenge, "Actual PKCE verifier matches the public challenge");
  check((await f.store.status(actor)).pending?.phase === "exchanging", "Consumption is durable before any provider exchange");
  const restarted = createMetricoolStore(f.options);
  await rejects(restarted.consume(actor, { attemptId: start.attemptId, state: start.state }), "METRICOOL_CONFLICT", "Restart never replays an exchanging OAuth code");
  await rejects(restarted.install(actor, exchange.lease, tokens()), "METRICOOL_CONFLICT", "An issued lease cannot be forged across runtime constructors");
  const status = await f.store.install(actor, exchange.lease, tokens());
  check(status.connected && status.pending === null && status.version === 3, "Installation atomically replaces consumed pending with connection");
  const connection = await f.store.connection(actor, status.version);
  check(connection.tokens.accessToken === tokens().accessToken, "Only internal connection access returns the stored token");
  const persisted = await readFile(file(f.root), "utf8"), safe = JSON.stringify(status);
  check(!persisted.includes("PRIVATE_") && !safe.includes("PRIVATE_") && !safe.includes("codeVerifier") && !safe.includes("clientId"), "Credentials stay encrypted and outside public metadata");
  await rejects(f.store.install(actor, exchange.lease, tokens()), "METRICOOL_CONFLICT", "Consumed installation lease is single outcome only");
  await rejects(f.store.assertConnection(otherSession, connection.lease), "METRICOOL_AUTHORITY", "Provider lease requires its current exact authenticated actor");
}
{
  const f = await fixture(), { connection, status } = await installed(f);
  const withBrands = await f.store.setBrands(actor, connection.lease, [{ id: "verified-brand-A", name: "ChicagoShots", timezone: "America/Chicago" }, { id: "verified-brand-B", name: "Other verified brand" }]);
  check((await f.store.brands(actor)).brands.length === 2, "Only safe verified brand descriptors are available in the owner read");
  check((await createMetricoolStore(f.options).brands(actor)).brands[0]?.timezone === "America/Chicago", "Verified brand timezone survives encrypted storage and a fresh store instance");
  check(!Object.hasOwn((await f.store.brands(actor)).brands[1]!, "timezone"), "A missing provider timezone is preserved as unknown without fabricating UTC");
  await rejects(f.store.selectBrand(actor, withBrands.lease, "unverified-brand"), "METRICOOL_INPUT", "A submitted name or unknown ID cannot select a brand");
  const selected = await f.store.selectBrand(actor, withBrands.lease, "verified-brand-A");
  check(selected.connection?.selectedBrand?.id === "verified-brand-A", "Selection binds one exact verified brand ID");
  check(selected.connection?.selectedBrand?.timezone === "America/Chicago" && (await createMetricoolStore(f.options).status(actor)).connection?.selectedBrand?.timezone === "America/Chicago", "Selected brand retains its actual timezone in safe metadata across restart");
  await rejects(f.store.refresh(actor, connection.lease, tokens()), "METRICOOL_CONFLICT", "A stale pre-selection credential refresh cannot overwrite the brand choice");
  let current = await f.store.connection(actor, selected.version);
  const artifact = { brandId: "verified-brand-A", network: "instagram", from: "2026-12-01", to: "2026-12-03", metricIds: ["reach"], result: { dates: ["2026-12-01"], values: [7], providerDetail: "PRIVATE_VERIFIED_QUERY" }, observedAt: "2026-12-03T12:00:00.000Z" };
  await rejects(f.store.storeArtifact(actor, current.lease, { ...artifact, brandId: "verified-brand-B" }), "METRICOOL_CONFLICT", "Artifact cannot be rebound to an unselected sibling brand");
  const cached = await f.store.storeArtifact(actor, current.lease, artifact);
  check(JSON.stringify(await f.store.artifact(actor)) === JSON.stringify(artifact), "Private artifact retains verified structure without inventing chart values");
  check(!JSON.stringify(cached).includes("PRIVATE_VERIFIED_QUERY") && !(await readFile(file(f.root), "utf8")).includes("PRIVATE_VERIFIED_QUERY"), "Raw structured responses remain private encrypted data");
  current = await f.store.connection(actor, cached.version);
  const beforeReselect = await readFile(file(f.root)), sameBrand = await f.store.selectBrand(actor, current.lease, "verified-brand-A");
  check(sameBrand.version === cached.version && sameBrand.connection?.updatedAt === cached.connection?.updatedAt, "Reconfirming the exact selected brand preserves version and update timestamp");
  check(beforeReselect.equals(await readFile(file(f.root))), "Same-brand selection preserves the exact authenticated ciphertext");
  check(JSON.stringify(await f.store.artifact(actor)) === JSON.stringify(artifact), "Same-brand selection preserves the existing verified report");
  const changed = await f.store.selectBrand(actor, current.lease, "verified-brand-B");
  check(await f.store.artifact(actor) === null, "Selecting another brand clears the prior brand's cached artifact");
  current = await f.store.connection(actor, changed.version);
  const refreshed = await f.store.refresh(actor, current.lease, { ...tokens(), accessToken: "NEW_PRIVATE_ACCESS", refreshToken: undefined });
  check(refreshed.tokens.refreshToken === "PRIVATE_REFRESH_TOKEN", "Refresh responses omitting refresh_token retain the original refresh credential");
  const disconnected = await f.store.disconnect(actor, { expectedVersion: refreshed.version });
  check(!disconnected.connected && disconnected.pending === null && await f.store.artifact(actor) === null && !(await f.store.brands(actor)).brands.length, "Disconnect atomically removes tokens, pending, selection and artifact");
  await rejects(f.store.refresh(actor, refreshed.lease, tokens()), "METRICOOL_CONFLICT", "Late refresh cannot resurrect a disconnected epoch");
  const start = await f.store.start(actor, { expectedVersion: disconnected.version, oauth }), exchange = await f.store.consume(actor, { attemptId: start.attemptId, state: start.state }), newStatus = await f.store.install(actor, exchange.lease, tokens());
  check(newStatus.connection?.epoch !== status.connection?.epoch && newStatus.connection?.connectionId !== status.connection?.connectionId, "New authorization has a new disconnect epoch and connection identity");
}

{
  let time = instant;
  const f = await fixture({ now: () => time }), initial = await installed(f);
  const brand = { id: "verified-brand", name: "ChicagoShots" };
  const inventory = await f.store.setBrands(actor, initial.connection.lease, [brand]);
  const selected = await f.store.selectBrand(actor, inventory.lease, brand.id);
  const connection = await f.store.connection(actor, selected.version);
  const report = {
    brandId: brand.id, network: "instagram", from: "2026-12-01", to: "2026-12-02",
    metricIds: ["IGEV05"], result: { value: 0 }, observedAt: "2026-12-03T12:00:00.000Z",
  };
  await f.store.storeArtifact(actor, connection.lease, report);
  async function reconnect() {
    const current = await f.store.status(actor), pending = await f.store.start(actor, { expectedVersion: current.version, oauth });
    return f.store.consume(actor, { attemptId: pending.attemptId, state: pending.state });
  }

  const expired = await reconnect();
  check(expired.reconnect, "The consumed attempt identifies an existing selected brand under its exchange lease.");
  await rejects(f.store.install(actor, expired.lease, tokens()), "METRICOOL_INPUT", "An existing brand cannot be replaced before checking the new grant's inventory.");
  time += 120001;
  await rejects(f.store.install(actor, expired.lease, tokens(), [brand]), "METRICOOL_CONFLICT", "Expired exchange leases cannot install previously fetched inventory.");
  await rejects(f.store.expireExchange(actor, expired.lease), "METRICOOL_CONFLICT", "Expired exchange leases cannot publish pending cleanup.");
  check(JSON.stringify(await f.store.artifact(actor)) === JSON.stringify(report), "Rejection leaves the original report and its saved date intact.");

  const retained = await reconnect();
  const renewed = await f.store.install(actor, retained.lease, tokens(), [brand]);
  check(renewed.connection?.selectedBrand?.id === brand.id && renewed.connection.selectedBrand.networks === undefined, "A verified exact-brand reconnection preserves the selection without inventing network inventory.");
  check(JSON.stringify(await f.store.artifact(actor)) === JSON.stringify(report), "An exact verified brand still owns its historical report when network inventory is unknown.");
  check(renewed.pending === null && renewed.connection?.epoch !== initial.status.connection?.epoch, "New consent rotates the custody epoch in the same write.");
  await rejects(f.store.expireExchange(actor, retained.lease), "METRICOOL_CONFLICT", "Cleanup cannot alter an already completed authorization.");

  const changed = await reconnect();
  const otherBrand = { ...brand, id: "different-brand" };
  const changedStatus = await f.store.install(actor, changed.lease, tokens(), [otherBrand]);
  check(changedStatus.connection?.selectedBrand === null && changedStatus.connection.brandCount === 1, "A similarly named new brand requires an explicit selection.");
  check((await f.store.artifacts(actor)).artifacts.length === 0 && await f.store.artifact(actor) === null, "A nonmatching new grant cannot retain old brand artifacts.");
}
{
  const f = await fixture(), { status } = await installed(f); const before = await readFile(file(f.root));
  let revoke = false;
  f.hook((operation, call) => { if (operation === "disconnect" && call === 5) { revoke = true; f.deny(); } });
  await rejects(f.store.disconnect(actor, { expectedVersion: status.version }), "METRICOOL_AUTHORITY", "Late demotion before atomic publication rejects the write");
  check(revoke && before.equals(await readFile(file(f.root))), "Late authority failure preserves the exact old ciphertext");
  check(!(await readdir(f.root)).some(name => name.endsWith(".pending") || name.endsWith(".lock")), "Only owned unpublished scratch files and lock are removed");
  f.allow(); f.hook(undefined); const lease = await f.store.connection(actor, status.version); f.deny();
  await rejects(f.store.assertConnection(actor, lease.lease), "METRICOOL_AUTHORITY", "Fresh provider admission is denied after revocation");
}
{
  const f = await fixture(); let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  f.hook(async (_operation, call) => { if (call === 1) { entered(); await held; } });
  const mutableActor = { ...actor }, mutableInput = { expectedVersion: 0, oauth: { ...oauth } };
  const pending = f.store.start(mutableActor, mutableInput); await waiting;
  mutableActor.userId = "attacker"; mutableActor.authSessionId = "attacker-session"; mutableInput.oauth.clientId = "attacker-client"; release();
  const start = await pending, consumed = await f.store.consume(actor, { attemptId: start.attemptId, state: start.state });
  check(consumed.oauth.clientId === oauth.clientId, "Actor and OAuth context are captured before the first authority await");
}
{
  const f = await fixture(), start = await f.store.start(actor, { expectedVersion: 0, oauth }), exchange = await f.store.consume(actor, { attemptId: start.attemptId, state: start.state });
  const before = await readFile(file(f.root)); await f.store.assertExchange(actor, exchange.lease);
  check(before.equals(await readFile(file(f.root))), "Fresh exchange admission checks authority and head without rewriting consumed state");
  f.deny(); await rejects(f.store.assertExchange(actor, exchange.lease), "METRICOOL_AUTHORITY", "Revocation after consume prevents the token exchange from starting"); f.allow();
  const current = await f.store.status(actor); await f.store.disconnect(actor, { expectedVersion: current.version });
  await rejects(f.store.assertExchange(actor, exchange.lease), "METRICOOL_CONFLICT", "Disconnect after consume prevents the token exchange from starting");
  const nextStart = await f.store.start(actor, { expectedVersion: (await f.store.status(actor)).version, oauth }), nextExchange = await f.store.consume(actor, { attemptId: nextStart.attemptId, state: nextStart.state });
  await f.store.start(actor, { expectedVersion: (await f.store.status(actor)).version, oauth });
  await rejects(f.store.assertExchange(actor, nextExchange.lease), "METRICOOL_CONFLICT", "A deliberately newer sign-in invalidates the older exchange admission");
}
{
  const f = await fixture(), { status } = await installed(f), another = createMetricoolStore(f.options);
  const races = await Promise.allSettled([f.store.disconnect(actor, { expectedVersion: status.version }), another.disconnect(actor, { expectedVersion: status.version })]);
  check(races.filter(result => result.status === "fulfilled").length === 1 && races.filter(result => result.status === "rejected").length === 1, "Concurrent store instances have one exact CAS winner");
  const processRoot = join(temporary, "separate-processes");
  async function worker() { return new Promise<string>((done, reject) => { const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--race", processRoot], { cwd: fileURLToPath(new URL("../../", import.meta.url)), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); let output = "", error = ""; child.stdout.on("data", bytes => { output += bytes; }); child.stderr.on("data", bytes => { error += bytes; }); child.on("error", reject); child.on("exit", code => code === 0 ? done(output) : reject(new Error(error))); }); }
  const independent = await Promise.all([worker(), worker()]);
  check(independent.filter(value => value === "created").length === 1 && independent.filter(value => value === "METRICOOL_CONFLICT").length === 1, "Actual independent processes serialize on a shared filesystem gate");
}
{
  const f = await fixture(), { status } = await installed(f), original = await readFile(file(f.root));
  const wrongKey = createMetricoolStore({ ...f.options, encryption: () => ({ secret: "wrong-key-" + "x".repeat(64), keyId }) });
  await rejects(wrongKey.status(actor), "METRICOOL_STORAGE", "A substituted master key cannot decrypt or replace original ciphertext");
  check(original.equals(await readFile(file(f.root))), "Original encrypted bytes survive a key mismatch");
  const decoded = JSON.parse(original.toString("utf8")); decoded.revision++; await writeFile(file(f.root), JSON.stringify(decoded));
  await rejects(f.store.status(actor), "METRICOOL_STORAGE", "AEAD authenticates the public revision and scope envelope");
  await writeFile(file(f.root), original);
  const foreign = { ...actor, userId: "other-owner" }, unscoped = createMetricoolStore({ ...f.options, authorize: async () => true });
  check(!(await unscoped.status(foreign)).connected, "Even another authorized owner has independent custody");
  const foreignHash = createHash("sha256").update(JSON.stringify([foreign.tenantId, foreign.userId])).digest("hex");
  await writeFile(join(f.root, "metricool_" + foreignHash + ".json"), original);
  await rejects(unscoped.status(foreign), "METRICOOL_ORIGINAL_KEY_REQUIRED", "Copying a valid ciphertext to another owner path does not transfer ownership");
  await writeFile(file(f.root) + ".pending", "unknown preserved residue");
  await rejects(f.store.disconnect(actor, { expectedVersion: status.version }), "METRICOOL_RECOVERY_REQUIRED", "Unknown pending residue is never implicitly promoted or discarded");
  check(await readFile(file(f.root) + ".pending", "utf8") === "unknown preserved residue", "Recovery attention preserves unknown pending bytes");
}
{
  const f = await fixture(), { status } = await installed(f);
  f.hook((operation, call) => { if (operation === "disconnect" && call === 6) f.deny(); });
  await rejects(f.store.disconnect(actor, { expectedVersion: status.version }), "METRICOOL_AUTHORITY", "Late final-response authority loss does not issue a success receipt");
  f.allow(); f.hook(undefined); const reopened = createMetricoolStore(f.options), current = await reopened.status(actor);
  check(!current.connected && current.version === status.version + 1, "A publication completed before lost acknowledgement remains one durable disconnected outcome across restart");
  await rejects(reopened.disconnect(actor, { expectedVersion: status.version }), "METRICOOL_CONFLICT", "An old command cannot silently replay over the current committed revision");
  const lock = file(f.root) + ".lock"; await writeFile(lock, "unknown writer identity");
  await rejects(reopened.status(actor), "METRICOOL_BUSY", "An existing unknown process lock is never reclaimed using PID or age guesses");
  check(await readFile(lock, "utf8") === "unknown writer identity", "Unknown lock bytes remain unchanged for controlled recovery");
}
{
  const f = await fixture(), { status } = await installed(f), original = await readFile(file(f.root));
  f.hook(async (operation, call) => { if (operation === "read" && call === 4) await writeFile(file(f.root), "replaced during final authority await"); });
  await rejects(f.store.status(actor), "METRICOOL_CONFLICT", "Read response checks the exact head after its final authority await");
  check(await readFile(file(f.root), "utf8") === "replaced during final authority await", "Foreign replacement bytes are preserved");
  await writeFile(file(f.root), original); f.hook(undefined);
  const alias = join(temporary, "metricool-linked-root"), physical = join(temporary, "metricool-physical-root"); await mkdir(physical); await symlink(physical, alias, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => createMetricoolStore({ ...f.options, root: alias }), { code: "METRICOOL_PRIVATE_ROOT" }); passed++;
  assert.throws(() => createMetricoolStore({ ...f.options, root: fileURLToPath(new URL("../../app", import.meta.url)) }), { code: "METRICOOL_PRIVATE_ROOT" }); passed++;
  assert.throws(() => createMetricoolStore({ ...f.options, root: "relative" }), { code: "METRICOOL_INPUT" }); passed++;
  const hardlink = join(temporary, "metricool-hardlink"); await link(file(f.root), hardlink);
  await rejects(f.store.status(actor), "METRICOOL_STORAGE", "Multiply linked custody files are rejected"); await unlink(hardlink);
  const renamed = f.root + "-retained"; let replaced = false, windowsPrevented = false;
  f.hook(async (operation, call) => { if (operation === "read" && call === 4) { try { await rename(f.root, renamed); } catch (error) { if (process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(String((error as NodeJS.ErrnoException).code))) windowsPrevented = true; throw error; } await mkdir(f.root); replaced = true; } });
  await assert.rejects(f.store.status(actor), (error: unknown) => ["METRICOOL_STORAGE", "METRICOOL_AUTHORITY_UNAVAILABLE"].includes(String((error as { code?: string }).code))); passed++;
  check((replaced || windowsPrevented) && (await readFile(replaced ? join(renamed, "metricool_" + ownerHash + ".json") : file(f.root))).equals(original), "Root replacement is denied by the exact witness or the held Windows file gate, preserving original credentials");
}
{
  let time = instant; const f = await fixture({ now: () => time }), start = await f.store.start(actor, { expectedVersion: 0, oauth }); time += 600001;
  await rejects(f.store.consume(actor, { attemptId: start.attemptId, state: start.state }), "METRICOOL_CONFLICT", "Expired state cannot be consumed");
  const g = await fixture(), { connection } = await installed(g), branded = await g.store.setBrands(actor, connection.lease, [{ id: "A", name: "ChicagoShots" }]), selected = await g.store.selectBrand(actor, branded.lease, "A"), current = await g.store.connection(actor, selected.version);
  const artifact = { brandId: "A", network: "instagram", from: "2026-12-01", to: "2026-12-03", metricIds: ["reach"], result: { value: 0 }, observedAt: "2026-12-03T12:00:00.000Z" };
  await rejects(g.store.storeArtifact(actor, current.lease, { ...artifact, to: "2026-12-04" }), "METRICOOL_INPUT", "Future report dates cannot be stored");
  await rejects(g.store.storeArtifact(actor, current.lease, { ...artifact, result: { invalid: NaN } }), "METRICOOL_INPUT", "Nonfinite provider values are not silently serialized to null");
  await rejects(g.store.storeArtifact(actor, current.lease, { ...artifact, result: { payload: "x".repeat(32769) } }), "METRICOOL_INPUT", "Oversized structured strings fail explicit bounds");
  await rejects(g.store.setBrands(actor, current.lease, [{ id: "A", name: "One" }, { id: "A", name: "Duplicate" }]), "METRICOOL_INPUT", "Duplicate provider brand identities fail closed");
  await rejects(g.store.setBrands(actor, current.lease, Array.from({ length: 101 }, (_, id) => ({ id: String(id), name: "brand" }))), "METRICOOL_INPUT", "Capacity never silently truncates a provider brand inventory");
  const beforeInvalidZone = await readFile(file(g.root));
  for (const timezone of ["Mars/Chicago", "x".repeat(101), "+01:00"]) await rejects(g.store.setBrands(actor, current.lease, [{ id: "A", name: "ChicagoShots", timezone }]), "METRICOOL_INPUT", "Invalid, oversized or non-IANA offset timezone cannot enter verified brands");
  check(beforeInvalidZone.equals(await readFile(file(g.root))), "Invalid timezone rejection preserves exact prior ciphertext and lease version");
  await rejects(g.store.start(actor, { expectedVersion: selected.version, oauth: { ...oauth, redirectUri: "https://attacker.example/callback" } as unknown as MetricoolOAuthContext }), "METRICOOL_INPUT", "OAuth callback cannot become a browser-supplied URL");
  await rejects(g.store.refresh(actor, current.lease, { ...tokens(), scopes: ["write"] as unknown as ["mcp:read"] }), "METRICOOL_INPUT", "Write-capable or unrecognized scopes cannot enter read-only custody");
  await rejects(g.store.refresh(actor, Object.freeze({}) as never, tokens()), "METRICOOL_CONFLICT", "A structurally similar object cannot forge a private lease");
}
{
  const f = await fixture(), initial = await installed(f);
  let current = await f.store.setBrands(actor, initial.connection.lease, [{ id: "A", name: "ChicagoShots", networks: ["instagram", "facebook", "youtube"] }, { id: "B", name: "No connected networks", networks: [] }]);
  const selected = await f.store.selectBrand(actor, current.lease, "A");
  const safeBrands = await createMetricoolStore(f.options).brands(actor);
  check(JSON.stringify(safeBrands.brands[0]?.networks) === JSON.stringify(["instagram", "facebook", "youtube"]), "Provider-observed connected networks survive encrypted restart");
  check(safeBrands.brands[1]?.networks?.length === 0 && Object.hasOwn(safeBrands.brands[1]!, "networks"), "Explicit empty network inventory stays distinct from unknown metadata");
  const makeReport = (network: string, value: number) => ({ brandId: "A", network, from: "2026-12-01", to: "2026-12-03", metricIds: ["reach"], result: { rows: [{ value }] }, observedAt: "2026-12-03T12:00:00.000Z" });
  let version = selected.version;
  for (const [index, network] of ["instagram", "facebook", "youtube", "tiktok"].entries()) {
    current = await f.store.connection(actor, version);
    version = (await f.store.storeArtifact(actor, current.lease, makeReport(network, index + 1))).version;
  }
  const beforeRead = await readFile(file(f.root)), restarted = createMetricoolStore(f.options), reports = await restarted.artifacts(actor);
  check(reports.version === version && JSON.stringify(reports.artifacts.map(report => report.network)) === JSON.stringify(["instagram", "facebook", "youtube", "tiktok"]), "All four network reports persist independently in deterministic public order with one exact version");
  check(beforeRead.equals(await readFile(file(f.root))), "Collection reads never rewrite the encrypted document");
  check((await restarted.artifact(actor))?.network === "tiktok", "Legacy last-report accessor stays the actual last stored report");
  const clear = (await fixtureClear(f.root)).document;
  check(clear.connection.artifacts.length === 3 && clear.connection.artifacts.every((report: { network: string }) => report.network !== clear.connection.artifact.network), "Each network payload is stored exactly once, with at most three non-latest archives");
  current = await restarted.connection(actor, reports.version);
  const updated = await restarted.storeArtifact(actor, current.lease, makeReport("facebook", 22));
  const afterUpsert = await restarted.artifacts(actor);
  check(afterUpsert.artifacts.length === 4 && JSON.stringify(afterUpsert.artifacts.find(report => report.network === "facebook")) === JSON.stringify(makeReport("facebook", 22)), "Refreshing one network replaces its report rather than adding duplicates");
  check(JSON.stringify(afterUpsert.artifacts.filter(report => report.network !== "facebook")) === JSON.stringify(reports.artifacts.filter(report => report.network !== "facebook")), "Refreshing Facebook preserves Instagram, YouTube and TikTok exactly");
  check((await restarted.artifact(actor))?.network === "facebook", "Upsert advances only the legacy latest accessor to the refreshed network");
  current = await restarted.connection(actor, updated.version);
  check(JSON.stringify(current.tokens) === JSON.stringify(tokens()) && (await restarted.status(actor)).connection?.epoch === initial.status.connection?.epoch, "Multi-report operations preserve the original credential, connection and disconnect epoch without reauthorization");
  const beforeSame = await readFile(file(f.root));
  check((await restarted.selectBrand(actor, current.lease, "A")).version === updated.version && beforeSame.equals(await readFile(file(f.root))), "Reselecting the current brand preserves all network reports and exact ciphertext");
  const invalidBefore = await readFile(file(f.root));
  await rejects(restarted.setBrands(actor, current.lease, [{ id: "A", name: "ChicagoShots", networks: ["instagram", "instagram"] }]), "METRICOOL_INPUT", "Duplicate observed networks are rejected");
  await rejects(restarted.setBrands(actor, current.lease, [{ id: "A", name: "ChicagoShots", networks: ["unverified"] as never }]), "METRICOOL_INPUT", "Unknown provider-network metadata is rejected");
  await rejects(restarted.storeArtifact(actor, current.lease, makeReport("linkedin", 1)), "METRICOOL_INPUT", "An unsupported fifth report cannot silently evict a supported network");
  const largeResult = { rows: Array.from({ length: 70 }, () => "x".repeat(30000)) };
  await rejects(restarted.storeArtifact(actor, current.lease, { ...makeReport("facebook", 23), result: largeResult }), "METRICOOL_CAPACITY", "An oversized replacement cannot drop other network reports to fit");
  check(invalidBefore.equals(await readFile(file(f.root))), "Metadata, registry and capacity failures preserve every report and original ciphertext");
  const corruptions = [
    (doc: typeof clear) => { doc.connection.artifacts.push(structuredClone(doc.connection.artifact)); },
    (doc: typeof clear) => { doc.connection.artifacts[0].network = doc.connection.artifact.network; },
    (doc: typeof clear) => { doc.connection.artifacts[0].brandId = "another-brand"; },
    (doc: typeof clear) => { doc.connection.artifact = null; },
    (doc: typeof clear) => { doc.connection.artifacts[0].network = "unknown-network"; },
  ];
  for (const corrupt of corruptions) {
    await rewriteFixture(f.root, corrupt); const malformed = await readFile(file(f.root));
    await assert.rejects(createMetricoolStore(f.options).artifacts(actor)); passed++;
    check(malformed.equals(await readFile(file(f.root))), "Authenticated corrupt report collections fail closed without repair or rewriting");
    await writeFile(file(f.root), invalidBefore);
  }
  current = await restarted.connection(actor, updated.version);
  const changed = await restarted.selectBrand(actor, current.lease, "B");
  check((await restarted.artifacts(actor)).artifacts.length === 0 && await restarted.artifact(actor) === null, "An explicit brand change clears the entire report family");
  await restarted.disconnect(actor, { expectedVersion: changed.version });
  check((await restarted.artifacts(actor)).artifacts.length === 0, "Disconnect clears all reports alongside credential custody");
}
{
  const f = await fixture(), { connection } = await installed(f), branded = await f.store.setBrands(actor, connection.lease, [{ id: "A", name: "ChicagoShots" }]), selected = await f.store.selectBrand(actor, branded.lease, "A");
  const report = { brandId: "A", network: "instagram", from: "2026-12-01", to: "2026-12-03", metricIds: ["reach"], result: { rows: [{ value: 0 }] }, observedAt: "2026-12-03T12:00:00.000Z" };
  const status = await f.store.storeArtifact(actor, (await f.store.connection(actor, selected.version)).lease, report);
  await rewriteFixture(f.root, doc => { delete doc.connection.artifacts; });
  const legacyBytes = await readFile(file(f.root)), legacy = createMetricoolStore(f.options), legacyReports = await legacy.artifacts(actor);
  check(legacyReports.version === status.version && JSON.stringify(legacyReports.artifacts) === JSON.stringify([report]), "Existing M28 single-report ciphertext is projected as one report without a migration");
  check(legacyBytes.equals(await readFile(file(f.root))) && JSON.stringify(await legacy.artifact(actor)) === JSON.stringify(report), "Legacy reports and original encrypted bytes remain unchanged on both read APIs");
  const priorSource = execFileSync("git", ["show", "8263adda:server/src/connectors/metricool-store.ts"], { cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8", windowsHide: true });
  const prefix = priorSource.slice(priorSource.indexOf("const opaque ="), priorSource.indexOf("export type MetricoolActor"));
  const exactPriorSchema = ts.transpileModule(prefix + "\n(documentSchema.safeParse(subject).success);", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const old = (subject: unknown) => vm.runInNewContext(exactPriorSchema, { subject, z, Intl });
  check(old((await fixtureClear(f.root)).document) === true, "The authenticated legacy fixture is accepted by the actual strict M28 document schema");
  await legacy.storeArtifact(actor, (await legacy.connection(actor, status.version)).lease, { ...report, network: "facebook" });
  check((await legacy.artifacts(actor)).artifacts.length === 2 && JSON.stringify((await legacy.artifacts(actor)).artifacts[0]) === JSON.stringify(report), "First explicit new report mutation retains the legacy network without reauthorizing");
  check(old((await fixtureClear(f.root)).document) === false, "The actual old strict M28 writer fails closed on the new collection field; backend backout must retain the new reader");
}
{
  const f = await fixture(), { connection } = await installed(f), branded = await f.store.setBrands(actor, connection.lease, [{ id: "A", name: "ChicagoShots" }]), selected = await f.store.selectBrand(actor, branded.lease, "A");
  let version = selected.version;
  const report = (network: string) => ({ brandId: "A", network, from: "2026-12-01", to: "2026-12-03", metricIds: ["reach"], result: { rows: Array.from({ length: 20 }, () => "x".repeat(30000)) }, observedAt: "2026-12-03T12:00:00.000Z" });
  for (const network of ["instagram", "facebook", "youtube"]) version = (await f.store.storeArtifact(actor, (await f.store.connection(actor, version)).lease, report(network))).version;
  const before = await readFile(file(f.root)), current = await f.store.connection(actor, version);
  await rejects(f.store.storeArtifact(actor, current.lease, report("tiktok")), "METRICOOL_CAPACITY", "Individually valid fourth report exceeding total cleartext capacity fails before publication");
  check(before.equals(await readFile(file(f.root))) && (await f.store.artifacts(actor)).artifacts.length === 3, "Capacity preserves the complete prior report collection, credential and version without evicting any network");
}
{
  const f = await fixture(), { status } = await installed(f), before = await readFile(file(f.root));
  const fence = await f.store.prepareViewFence(actor, status.version);
  check(fence.assertCurrent() === undefined, "Returned response fence succeeds synchronously after the transaction gate has closed");
  check(Object.isFrozen(fence) && JSON.stringify(fence) === "{}" && Object.keys(fence).length === 1, "View capability exposes no private paths, tokens or serialized snapshot");
  check(before.equals(await readFile(file(f.root))) && !(await readdir(f.root)).some(name => name.endsWith(".lock")), "Preparing a response fence changes no custody bytes and retains no gate");
  await createMetricoolStore(f.options).status(actor); const calls = f.calls;
  check(fence.assertCurrent() === undefined && f.calls === calls, "Unchanged read traffic remains valid and synchronous assertion performs no hidden async authority request");
  await rejects(f.store.prepareViewFence(actor, status.version - 1), "METRICOOL_CONFLICT", "A response captured at an older revision cannot prepare a current fence");
  await createMetricoolStore(f.options).disconnect(actor, { expectedVersion: status.version });
  assert.throws(() => fence.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "A disconnect completed after capture and gate close blocks the old response"); passed++;
}
{
  const f = await fixture(), { status } = await installed(f), before = await readFile(file(f.root)), fence = await f.store.prepareViewFence(actor, status.version);
  await writeFile(file(f.root) + ".pending", "unknown pending after response capture");
  assert.throws(() => fence.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "New pending publication residue blocks a previously prepared response"); passed++;
  check(await readFile(file(f.root) + ".pending", "utf8") === "unknown pending after response capture", "The response fence never deletes pending residue");
  await unlink(file(f.root) + ".pending");
  await writeFile(file(f.root), Buffer.concat([before, Buffer.from("\n")]));
  assert.throws(() => fence.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "Even an equivalent JSON document with the same revision fails the exact original ciphertext hash fence"); passed++;
  await writeFile(file(f.root), before); check(fence.assertCurrent() === undefined, "The untouched original authenticated head remains valid without repair or decryption");
  await unlink(file(f.root));
  assert.throws(() => fence.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "Removal of an observed owner file cannot become an empty successful response"); passed++;
}
{
  const f = await fixture(), { status } = await installed(f), before = await readFile(file(f.root)), fence = await f.store.prepareViewFence(actor, status.version);
  const retained = f.root + "-original-response-root"; await rename(f.root, retained); await mkdir(f.root); await writeFile(file(f.root), before);
  assert.throws(() => fence.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "An actual root replacement after gate close is rejected even with identical original ciphertext"); passed++;
  check((await readFile(join(retained, "metricool_" + ownerHash + ".json"))).equals(before) && (await readFile(file(f.root))).equals(before), "Root witness failure preserves both original and replacement bytes");
}
{
  const f = await fixture(); f.deny();
  await rejects(f.store.prepareViewFence(actor, 0), "METRICOOL_AUTHORITY", "Response fence preparation itself requires fresh authority before decrypting or reading");
  check(f.keyReads === 0, "Denied response capture never opens encryption custody");
  f.allow(); const empty = await f.store.prepareViewFence(actor, 0); check(empty.assertCurrent() === undefined, "A genuinely empty authenticated head can be fenced");
  await f.store.start(actor, { expectedVersion: 0, oauth });
  assert.throws(() => empty.assertCurrent(), { code: "METRICOOL_CONFLICT" }, "First authorization after an empty snapshot invalidates that old response"); passed++;
}
console.log(`PASS Metricool encrypted store: ${passed} scope/authority/state/PKCE/CAS/encryption/path/concurrency/privacy/response-fence checks; no provider calls, no real credentials.`);
