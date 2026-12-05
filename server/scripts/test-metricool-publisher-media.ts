/** No provider, API startup, key bootstrap or user files: actual private asset
 * storage and Fastify injection, entirely under an owned synthetic OS temp. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile, mkdir, link, rm, lstat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { Writable } from "node:stream";
import Fastify from "fastify";
import { LocalDiskContentAssetProvider } from "../src/phantom-ai/content-asset-storage.js";
import { createMetricoolPublisherMedia, METRICOOL_PUBLISHER_MEDIA_LIMITS, MetricoolPublisherMediaError, type MetricoolPublisherMediaBinding } from "../src/connectors/metricool-publisher-media.js";
import { registerMetricoolPublisherMediaRoutes } from "../src/business-workspaces/metricool-publisher-media-routes.js";
import { createMetricoolPublisherStore } from "../src/connectors/metricool-publisher-store.js";
import { METRICOOL_PUBLISHER_CALLBACK_URI } from "../src/connectors/metricool-publisher-client.js";
import { makePaywallPreHandler } from "../src/access/paywall-guard.js";

let checks = 0;
function check(value: unknown, name: string): asserts value { assert.ok(value, name); checks++; }
function equal(actual: unknown, expected: unknown, name: string) { assert.deepEqual(actual, expected, name); checks++; }
async function denied(operation: Promise<unknown>, name: string) { let error: unknown; try { await operation; } catch (failure) { error = failure; } check(Boolean(error), name); return error; }
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
const digest = (value: Buffer) => createHash("sha256").update(value).digest("hex");
const root = await mkdtemp(join(tmpdir(), "pf-metricool-media-")), vault = join(root, "delivery"), provider = new LocalDiskContentAssetProvider(join(root, "assets"));
const actor = { tenantId: "client-chicagoshots" as const, userId: "SYNTHETIC_PRIVATE_OWNER", authSessionId: "SYNTHETIC_ORIGINAL_SESSION" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9kAAAAASUVORK5CYII=", "base64");
const encryption = () => ({ secret: "synthetic-private-media-key-".repeat(3), keyId: "synthetic-media-v1" });
let at = Date.now(), allowed = true, callbackCalls = 0;
const authorize = async (binding: Readonly<MetricoolPublisherMediaBinding>, phase: "issue" | "fetch") => {
  callbackCalls++; equal(binding.actor, actor, "Media authority uses the original exact actor.");
  check(["issue", "fetch"].includes(phase), "Delivery authority has an explicit operation.");
  return allowed;
};
const factory = (selectedRoot = vault) => createMetricoolPublisherMedia({ root: selectedRoot, provider, encryption, now: () => at, authorize });
const media = factory();
const app = Fastify({ logger: false });
let held: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
app.addHook("onSend", async (_request, reply, payload) => {
  if (held && reply.statusCode < 400) { const current = held; held = undefined; current.entered.resolve(); await current.release.promise; }
  return payload;
});
registerMetricoolPublisherMediaRoutes(app, { media });
let passed = false;
try {
  const created = await provider.putAsset({ ownerScope: actor.tenantId, dataUrl: "data:image/png;base64," + png.toString("base64"), originalName: "SYNTHETIC_PRIVATE_ORIGINAL.png" });
  check(created.ok, "Fixture saves a real original using the production asset store.");
  const asset = created.asset, ref = { assetId: asset.id, assetVersion: asset.version };
  const description = await media.describe(actor, ref, async () => true);
  equal(description.sha256, digest(png), "Description derives SHA from verified original bytes.");
  equal(description.sizeBytes, png.length, "Description reports actual bytes.");
  equal(description.originalName, asset.original_name, "Description preserves the exact original label privately.");
  check(!JSON.stringify(description).includes("url"), "Reviewing an original does not issue public delivery authority.");
  description.assertCurrent(); checks++;
  await denied(media.describe(actor, { ...ref, assetVersion: asset.version + 1 }, async () => true), "Stale original version is refused.");
  await denied(media.describe(actor, ref, async () => false), "Interactive review requires current native authority.");
  await denied(media.describe(actor, { ...ref, url: "https://arbitrary.invalid/media.png" } as any, async () => true), "Arbitrary remote URLs cannot masquerade as a saved original.");
  const privateOther = await provider.putAsset({ ownerScope: "other-tenant", dataUrl: "data:image/png;base64," + png.toString("base64") });
  check(privateOther.ok, "A sibling tenant can own the same deduplicated bytes.");
  await denied(media.describe(actor, { assetId: privateOther.asset.id, assetVersion: 1 }, async () => true), "Shared checksum never substitutes a sibling tenant record.");
  const binding = (overrides: Partial<MetricoolPublisherMediaBinding> = {}): MetricoolPublisherMediaBinding => ({ actor, authorizationId: randomBytes(32).toString("base64url"), authorizationDigest: "d".repeat(64), network: "instagram", selection: { ...ref, sha256: description.sha256 }, expiresAt: at + 8 * 86400000, ...overrides });
  await denied(media.issue(binding({ expiresAt: at + 8 * 86400000 + 1 })), "Capability cannot exceed the eight-day ceiling.");
  await denied(media.issue(binding({ selection: { ...ref, sha256: "0".repeat(64) } })), "Confirmed digest cannot substitute different original bytes.");
  allowed = false;
  await denied(media.issue(binding()), "Unconfirmed or revoked publisher authorization cannot issue a capability.");
  allowed = true;
  const issued = await media.issue(binding()), url = new URL(issued.url), parts = url.pathname.split("/"), id = parts.at(-3)!, token = parts.at(-2)!, filename = parts.at(-1)!;
  equal(url.origin, "https://app.phantomforce.online", "Delivery authority has one fixed production origin.");
  check(/^[A-Za-z0-9_-]{43}$/u.test(id) && /^[A-Za-z0-9_-]{43}$/u.test(token), "Each delivery has independent opaque ID and secret.");
  equal(filename, "original.png", "Public path carries no private original filename.");
  const file = join(vault, "cap_" + id + ".json"), encrypted = await readFile(file);
  check(!encrypted.includes(Buffer.from(token)) && !encrypted.includes(Buffer.from(actor.userId)) && !encrypted.includes(Buffer.from(asset.original_name)) && !encrypted.includes(png), "Persistence contains neither raw capability nor plaintext identity/original bytes.");
  const sealed = JSON.parse(encrypted.toString("utf8"));
  equal(sealed.tokenHash, createHash("sha256").update(token).digest("hex"), "Only the token digest is persisted.");
  equal((await media.delivery(id, token, filename)).body, png, "Delivery returns actual verified frozen bytes.");
  equal((await factory().delivery(id, token, filename)).body, png, "Approved delivery survives a factory restart with the original key.");
  await denied(createMetricoolPublisherMedia({ root: vault, provider, now: () => at, authorize, encryption: () => ({ secret: "different-synthetic-original-key".repeat(2), keyId: "synthetic-media-v1" }) }).delivery(id, token, filename), "A different key cannot reinterpret preserved delivery state.");
  // Use the actual publisher store's issued synchronous snapshot proof. The
  // authority fixture deliberately pauses AFTER its real file read, exactly
  // where an epoch/disconnect write could otherwise overtake an async return.
  const publisher = createMetricoolPublisherStore({ root: join(root, "publisher-fence"), encryption, now: () => at, authorize: async () => true });
  const oauth = { clientId: "synthetic-fence-client", redirectUri: METRICOOL_PUBLISHER_CALLBACK_URI };
  let publisherVersion = (await publisher.start(actor, { expectedVersion: 0, oauth })).version;
  let authorityPause: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const fencedMedia = createMetricoolPublisherMedia({ root: vault, provider, encryption, now: () => at, authorize: async () => {
    const fence = await publisher.prepareViewFence(actor, publisherVersion);
    if (authorityPause) { const pause = authorityPause; authorityPause = undefined; pause.entered.resolve(); await pause.release.promise; }
    return fence;
  } });
  const capturedView = await fencedMedia.delivery(id, token, filename);
  const pause = { entered: deferred(), release: deferred() }; authorityPause = pause;
  const preparingFence = denied(fencedMedia.prepareViewFence(capturedView), "Publisher snapshot changes during the held authority callback deny delivery.");
  await pause.entered.promise;
  publisherVersion = (await publisher.cancel(actor, publisherVersion)).version;
  pause.release.resolve(); await preparingFence;
  const currentView = await fencedMedia.delivery(id, token, filename), currentFence = await fencedMedia.prepareViewFence(currentView);
  publisherVersion = (await publisher.start(actor, { expectedVersion: publisherVersion, oauth })).version;
  assert.throws(() => currentFence.assertCurrent()); checks++;
  await provider.deleteAsset(asset.id, actor.tenantId); await provider.purgeAsset(asset.id, actor.tenantId);
  equal((await media.delivery(id, token, filename)).body, png, "Deleting the original cannot silently change the already approved payload.");
  await denied(media.describe(actor, ref, async () => true), "Deleted originals cannot receive new approvals.");

  const get = (headers: Record<string, string> = {}, path = url.pathname, method: "GET" | "HEAD" = "GET") => app.inject({ method, url: path, headers });
  const full = await get(); equal(full.statusCode, 200, "Anonymous possession-based GET reaches only the selected approved media.");
  equal(full.rawPayload, png, "HTTP response contains original media bytes, not a data URL or HTML shell.");
  check(/no-store/u.test(String(full.headers["cache-control"])) && full.headers["referrer-policy"] === "no-referrer" && full.headers["x-content-type-options"] === "nosniff", "Media responses forbid cache/referrer and MIME sniffing.");
  equal(full.headers["content-type"], "image/png", "Verified signature determines response MIME.");
  check(!String(full.headers["content-disposition"]).includes(asset.original_name), "HTTP headers reveal no private original label.");
  const head = await get({}, url.pathname, "HEAD"); equal(head.statusCode, 200, "HEAD supports provider validation."); equal(head.rawPayload.length, 0, "HEAD never returns file bytes."); equal(Number(head.headers["content-length"]), png.length, "HEAD reports exact selected byte length.");
  const partial = await get({ range: "bytes=3-8" }); equal(partial.statusCode, 206, "Single byte range is supported."); equal(partial.rawPayload, png.subarray(3, 9), "Range returns only the requested immutable bytes."); equal(partial.headers["content-range"], `bytes 3-8/${png.length}`, "Content-Range is exact.");
  equal((await get({ range: "bytes=-4" })).rawPayload, png.subarray(-4), "Suffix ranges are exact.");
  equal((await get({ range: "bytes=4-" })).rawPayload, png.subarray(4), "Open-ended ranges are exact.");
  for (const range of ["bytes=9-1", "bytes=1-2,5-6", "bytes=99999-", "bytes=-0", "bytes=999999999999999-", "items=0-1"]) equal((await get({ range })).statusCode, 416, "Malformed, multiple or unsatisfiable range is refused.");
  const ifRange = await get({ range: "bytes=1-2", "if-range": '"different"' }); equal(ifRange.statusCode, 200, "An unmatched If-Range receives a full verified body."); equal(ifRange.rawPayload, png, "No partial response is associated with a different entity tag.");
  const invalid = await get({}, url.pathname.replace(token, "x".repeat(43)));
  equal(invalid.statusCode, 404, "Unknown capability reveals no asset.");
  let keyLoads = 0;
  const preflightMedia = createMetricoolPublisherMedia({ root: vault, provider, now: () => at, authorize, encryption: () => { keyLoads++; return encryption(); } });
  await denied(preflightMedia.delivery(randomBytes(32).toString("base64url"), token, filename), "Unknown well-shaped capability is refused before loading a key.");
  await denied(preflightMedia.delivery(id, "x".repeat(43), filename), "Wrong token is refused before loading a key.");
  equal(keyLoads, 0, "Anonymous capability guessing cannot trigger key-unprotect work.");
  equal((await preflightMedia.delivery(id, token, filename)).body, png, "The same preflight still admits a genuine verified capability.");
  equal(keyLoads, 1, "A genuine encrypted delivery uses the configured original key.");
  for (const path of [url.pathname + "?tenant_id=other-tenant", url.pathname.replace(filename, "original.mp4"), url.pathname.replace(id, "short")]) equal((await get({}, path)).statusCode, 404, "Selectors, wrong filename and malformed references confer no authority.");
  const hold = () => { const value = { entered: deferred(), release: deferred() }; held = value; return value; };
  const authorityHold = hold(), heldResponse = get(); await authorityHold.entered.promise; allowed = false; authorityHold.release.resolve();
  const revoked = await heldResponse;
  equal(revoked.statusCode, 404, "Route-specific final fence withholds bytes after late membership/authorization loss.");
  equal(revoked.body, invalid.body, "Late authority denial is as generic as an unknown capability.");
  check(!revoked.headers.etag && !revoked.headers["content-range"] && !revoked.headers["content-disposition"], "Late denial removes private entity metadata.");
  allowed = true;
  const fileHold = hold(), changedResponse = get(); await fileHold.entered.promise; await writeFile(file, Buffer.concat([encrypted, Buffer.from(" ")])); fileHold.release.resolve();
  equal((await changedResponse).statusCode, 404, "Final fence refuses a replaced capability file after response capture.");
  await writeFile(file, encrypted);
  const view = await media.delivery(id, token, filename); view.body[0] ^= 1;
  await denied(media.prepareViewFence(view), "A mutable body cannot escape its original digest proof.");
  await denied(media.prepareViewFence({ ...view }), "A serialized or copied response cannot mint a view fence.");
  equal((await media.delivery(id, token, filename)).body, png, "Rejected response mutation never changes durable frozen bytes.");

  const unknown = Buffer.alloc(24); unknown.writeUInt32BE(24); unknown.write("ftyp", 4); unknown.write("heic", 8);
  const bogus = await provider.putAsset({ ownerScope: actor.tenantId, dataUrl: "data:video/mp4;base64," + unknown.toString("base64") });
  check(bogus.ok, "Fixture exposes legacy store's permissive unknown ftyp handling.");
  await denied(media.describe(actor, { assetId: bogus.asset.id, assetVersion: 1 }, async () => true), "HEIC cannot masquerade as a verified MP4 delivery.");
  const hardlinkRoot = join(root, "hardlink"); await mkdir(hardlinkRoot); await link(file, join(hardlinkRoot, "cap_" + id + ".json"));
  await denied(factory(hardlinkRoot).delivery(id, token, filename), "Hardlinked capability persistence is refused.");
  await rm(join(hardlinkRoot, "cap_" + id + ".json"));
  at += METRICOOL_PUBLISHER_MEDIA_LIMITS.lifetimeMs + 1;
  equal((await get()).statusCode, 404, "Expired capabilities stop delivering frozen private media.");
  const fresh = await provider.putAsset({ ownerScope: actor.tenantId, dataUrl: "data:image/png;base64," + png.toString("base64") }); check(fresh.ok, "A new original is available for cleanup testing.");
  const freshBinding = binding({ selection: { assetId: fresh.asset.id, assetVersion: 1, sha256: digest(png) }, expiresAt: at + 3600000 });
  await media.issue(freshBinding);
  equal((await readdir(vault)).filter(name => name.startsWith("cap_")).length, 1, "Only authenticated expired capability files are lazily removed.");
  const survivor = (await readdir(vault)).find(name => name.startsWith("cap_"))!;
  const badPath = join(vault, survivor); await writeFile(badPath, "not-an-authenticated-capability");
  const beforeBad = await readFile(badPath);
  await denied(media.issue(freshBinding), "Corrupt retained capability state requires attention instead of destructive cleanup.");
  equal(await readFile(badPath), beforeBad, "Corrupt prior state is preserved byte-for-byte.");
  // Actual Fastify/Pino output, including its raw-URL routeNotFound msg. A
  // request serializer alone is deliberately shown insufficient by control.
  const secret = randomBytes(32).toString("base64url"), capability = randomBytes(32).toString("base64url"), prefix = "/api/business-workspaces/metricool-publisher/media";
  const logging = () => {
    const lines: string[] = [], stream = new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } });
    return { lines, config: { level: "info", stream, serializers: { req: () => ({ url: "[redacted]" }) } } };
  };
  const controlLog = logging(), control = Fastify({ logger: controlLog.config });
  await control.inject({ method: "GET", url: "/no-route/" + secret }); await control.close();
  check(controlLog.lines.some(line => line.includes(secret) && line.includes("not found")), "Actual Fastify default404 interpolates the raw URL despite a redacted request serializer.");
  const liveLog = logging(), routing = Fastify({ logger: liveLog.config });
  let mediaCalls = 0, fenceCalls = 0, hookCalls = 0;
  routing.addHook("preHandler", async () => { hookCalls++; });
  routing.addHook("preHandler", makePaywallPreHandler(() => undefined));
  const routeBytes = Buffer.from("synthetic-approved-media");
  registerMetricoolPublisherMediaRoutes(routing, { media: {
    async delivery() { mediaCalls++; return { body: routeBytes, mimeType: "image/png", sizeBytes: routeBytes.length, sha256: digest(routeBytes), filename: "original.png", expiresAt: at + 3600000 }; },
    async prepareViewFence() { fenceCalls++; return { assertCurrent() {} }; },
  } as any });
  const exactPath = `${prefix}/${capability}/${secret}/original.png`;
  const malformedPaths = [prefix, prefix + "/", `${prefix}/${secret}`, `${prefix}/${capability}/${secret}`, exactPath + "/extra", `${prefix}//${capability}/${secret}/original.png`, `${prefix}/missing?capability=${secret}`, `${prefix}/${capability}/${encodeURIComponent(secret)}/extra/path`];
  let fallbackRequests = 0;
  for (const path of malformedPaths) for (const method of ["GET", "HEAD", "POST", "DELETE", "OPTIONS"] as const) {
    const response = await routing.inject({ method, url: path }); fallbackRequests++;
    equal(response.statusCode, method === "POST" || method === "DELETE" ? 401 : 404, "Malformed media family keeps global paywall/default-denial semantics.");
    check(/no-store/u.test(String(response.headers["cache-control"])) && response.headers["referrer-policy"] === "no-referrer" && response.headers["x-content-type-options"] === "nosniff", "Fallback and preHandler401 responses retain media privacy headers.");
    check(!response.body.includes(secret) && !response.body.includes(capability), "Malformed media response never echoes a capability path or token.");
    if (method === "HEAD") equal(response.rawPayload.length, 0, "Malformed media HEAD returns no body.");
  }
  equal(mediaCalls, 0, "Wrong methods and malformed paths never invoke media/key/delivery authority.");
  equal(fenceCalls, 0, "Malformed requests never mint a media response proof.");
  equal(hookCalls, fallbackRequests, "Every silent fallback still traverses existing global hooks.");
  const exact = await routing.inject({ method: "GET", url: exactPath });
  equal(exact.statusCode, 200, "The real exact GET route wins over its silent wildcard."); equal(exact.rawPayload, routeBytes, "Fallback does not shadow approved delivery bytes."); equal(mediaCalls, 1, "Only an exact GET invokes delivery."); equal(fenceCalls, 1, "Exact GET retains its final response fence.");
  const ordinary = await routing.inject({ method: "GET", url: "/ordinary-unmatched-route" });
  equal(ordinary.statusCode, 404, "Unrelated global404 behavior is preserved.");
  await routing.close();
  check(!liveLog.lines.join("").includes(secret) && !liveLog.lines.join("").includes(capability), "Actual logger messages and serialized fields contain no media secrets across malformed methods/shapes.");
  check(liveLog.lines.some(line => line.includes("ordinary-unmatched-route") && line.includes("not found")), "Logging outside the narrow media family remains unchanged.");
  equal(METRICOOL_PUBLISHER_MEDIA_LIMITS.encryptedBytes, 256 * 1024 * 1024, "Capacity accounting is explicitly bounded in encrypted persisted bytes.");
  // Actual encrypted frozen copies exercise the byte budget; their raw media
  // would still fit. This catches accidentally accounting only plaintext bytes.
  const large = Buffer.alloc(METRICOOL_PUBLISHER_MEDIA_LIMITS.assetBytes); png.copy(large);
  const largeAsset = await provider.putAsset({ ownerScope: actor.tenantId, dataUrl: "data:image/png;base64," + large.toString("base64"), originalName: "synthetic-capacity.png" });
  check(largeAsset.ok, "Largest supported original is saved in the synthetic store.");
  const capacityRoot = join(root, "encrypted-capacity"), capacity = factory(capacityRoot);
  let accepted = 0, capacityFailure: unknown;
  for (let index = 0; index < 17; index++) {
    try { await capacity.issue(binding({ selection: { assetId: largeAsset.asset.id, assetVersion: 1, sha256: digest(large) }, expiresAt: at + 3600000 })); accepted++; }
    catch (error) { capacityFailure = error; break; }
  }
  check(capacityFailure instanceof MetricoolPublisherMediaError && capacityFailure.code === "METRICOOL_MEDIA_CAPACITY", "Actual encrypted-file capacity stops further issuance with a typed refusal.");
  const capacityFiles = (await readdir(capacityRoot)).filter(name => name.startsWith("cap_"));
  const persistedSizes = await Promise.all(capacityFiles.map(async name => (await lstat(join(capacityRoot, name))).size));
  equal(capacityFiles.length, accepted, "Capacity refusal leaves no partial delivery record.");
  const persistedBytes = persistedSizes.reduce((sum, size) => sum + size, 0);
  check(persistedBytes <= METRICOOL_PUBLISHER_MEDIA_LIMITS.encryptedBytes && persistedBytes + Math.min(...persistedSizes) > METRICOOL_PUBLISHER_MEDIA_LIMITS.encryptedBytes, "The next ciphertext would exceed the exact persisted-byte ceiling.");
  check((accepted + 1) * large.length < METRICOOL_PUBLISHER_MEDIA_LIMITS.encryptedBytes, "Raw-byte accounting would have wrongly admitted the denied delivery.");
  check(callbackCalls > 20, "Issue, each fetch and final response use current authorization.");
  passed = true;
  console.log(`PASS Metricool publisher media: ${checks} checks; synthetic assets, frozen encrypted restart, exact ranges and final authority fences.`);
} finally {
  await app.close();
  if (passed) { const actual = await realpath(root), parent = resolve(tmpdir()), difference = relative(parent, actual); if (!isAbsolute(difference) && !difference.startsWith("..") && resolve(actual) === resolve(root) && !(await lstat(root)).isSymbolicLink() && difference.startsWith("pf-metricool-media-")) await rm(root, { recursive: true }); }
}
