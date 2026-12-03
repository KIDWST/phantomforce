import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile, mkdir, symlink, link, unlink, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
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
console.log(`PASS Metricool encrypted store: ${passed} scope/authority/state/PKCE/CAS/encryption/path/concurrency/privacy checks; no provider calls, no real credentials.`);
