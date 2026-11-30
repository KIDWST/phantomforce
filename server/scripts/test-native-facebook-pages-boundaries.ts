import assert from "node:assert/strict";
import { createHash, createDecipheriv } from "node:crypto";
import { mkdtemp, readFile, writeFile, readdir, lstat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";
import { createNativeFacebookPagesService } from "../src/connectors/native-facebook-pages-service.js";
import { createNativeMetaFoundation } from "../src/connectors/native-meta-foundation.js";
let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (a: unknown, b: unknown, label: string) => { if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) assert.ok(a.equals(b), label); else assert.deepEqual(a, b, label); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => typeof (error as { code?: unknown }).code === "string" && (!code || (error as { code?: unknown }).code === code)); checks++; }
const temporary = await mkdtemp(join(tmpdir(), "pf-facebook-boundaries-"));
async function setup(name: string) { const fixture = nativeFacebookPagesFixture(join(temporary, name)); await fixture.configure(); const installed = await fixture.connect(); await fixture.service.settings(fixture.actor, installed.record.recordId, { expectedConnectionVersion: 1, autoSync: { enabled: false } }); await fixture.service.sync(fixture.actor, installed.record.recordId, { expectedConnectionVersion: 2 }); return { fixture, id: installed.record.recordId }; }
async function mainPath(root: string) { return join(root, (await readdir(root)).find(name => /^meta_app_[a-f0-9]{64}\.json$/u.test(name))!); }
async function decrypt(fixture: ReturnType<typeof nativeFacebookPagesFixture>) { const sealed = JSON.parse(await readFile(await mainPath(fixture.options.root), "utf8")), key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(fixture.encryption.secret).digest(), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, fixture.appId, sealed.revision, fixture.encryption.keyId]))); decipher.setAuthTag(Buffer.from(sealed.tag, "hex")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]).toString("utf8")); }

// Configuration never advertises an unsupported version or an empty feature set.
{
  const f = nativeFacebookPagesFixture(join(temporary, "configuration")); await rejects(f.service.configure(f.actor, { expectedConfigRevision: 0, application: { appId: f.appId, appSecret: f.appSecret, webhookVerifyToken: f.verifyToken, graphVersion: "v27.0", enabled: true, features: { comments: false, analytics: false, liveUpdates: false } } }), "META_INPUT"); equal((await readdir(f.options.root)).filter(name => name.endsWith(".json")), [], "Invalid enabled setup does not create an app document");
  const legacy = createNativeMetaFoundation(f.options); await legacy.configure(f.actor, { expectedConfigRevision: 0, application: { appId: f.appId, appSecret: f.appSecret, authModel: "facebook_page_linked", configId: null, graphVersion: "v26.0", enabled: true, permittedFeatures: ["facebook.comments.read"], redirectUri: "https://app.phantomforce.online/app/meta-callback.html" } });
  const view = await f.service.configuration(f.actor); check(view.readiness.state === "attention" && !view.readiness.canConnect, "Authenticated older app metadata cannot advertise current transport readiness"); equal(f.calls, 0, "Unsupported configuration is inspected without any provider request"); await f.service.close();
}

// Exact granted features remain independent, including old retained bodies.
{
  const f = nativeFacebookPagesFixture(join(temporary, "cold-grant")), cold = createNativeMetaFoundation(f.options); await cold.configure(f.actor, { expectedConfigRevision: 0, application: { appId: f.appId, appSecret: f.appSecret, authModel: "facebook_page_linked", configId: null, graphVersion: "v27.0", enabled: true, permittedFeatures: ["facebook.comments.read"], redirectUri: "https://app.phantomforce.online/app/meta-callback.html" } });
  const start = await cold.startAuthorization(f.actor, ["facebook.comments.read"]), consumed = await cold.consumeAuthorization(f.actor, new URL(start.authorizationUrl).searchParams.get("state")!), exchanged = await cold.exchangeAuthorization(f.actor, consumed, "fixture-code", { fetcher: f.options.fetcher, now: f.options.now }), proof = await cold.verifySelection(f.actor, exchanged.authorization, [{ kind: "facebook_page", id: "555" }], { fetcher: f.options.fetcher, now: f.options.now }); await cold.installSelection(f.actor, proof, { expectedAttemptVersion: 1 });
  equal((await f.service.list(f.actor)).records, [], "Cold internal M11 grants cannot become activated native Pages"); const calls = f.calls; f.now += 29 * 86400_000 + 1; equal((await f.service.runMaintenanceBatch({ limit: 10 })).removed, 1, "Known unactivated legacy data still receives bounded expiry cleanup"); equal((await decrypt(f)).grants, [], "Expired cold-grant tokens and Page locators are physically removed"); equal(f.calls, calls, "Legacy expiry performs no provider request"); await f.service.close();
}

// Exact granted features remain independent, including old retained bodies.
{
  const { fixture: f, id } = await setup("features"), service = f.service, original = await service.items(f.actor, id, { expectedConnectionVersion: 2 });
  f.mode = "no-analytics-scope"; await service.sync(f.actor, id, { expectedConnectionVersion: 2 }); check((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items.length > 0, "Analytics loss preserves independently authorized comments"); equal((await service.analytics(f.actor, id, { expectedConnectionVersion: 2 })).metrics, [], "Revoked analytics is not exposed from old cache");
  f.mode = "normal"; await service.sync(f.actor, id, { expectedConnectionVersion: 2 });
  f.mode = "no-comments-scope"; f.now += 12 * 3600_000 + 1; const worker = await service.runVerificationBatch(); equal(worker.verified, 1, "Actual verification-only scope loss is accepted without global grant loss"); equal((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items, [], "Lost comment/review scopes hide retained bodies on every cached view"); check((await service.analytics(f.actor, id, { expectedConnectionVersion: 2 })).metrics.some(metric => metric.points.length), "Comment loss preserves independently authorized analytics");
  await rejects(service.triage(f.actor, id, original.items[0]!.id, { expectedConnectionVersion: 2, expectedCacheRevision: (await service.items(f.actor, id, { expectedConnectionVersion: 2 })).cacheRevision, expectedItemVersion: original.items[0]!.version, patch: { notes: "Cannot borrow a known ID" } }), "META_CONFLICT");
  f.mode = "normal"; await service.sync(f.actor, id, { expectedConnectionVersion: 2 }); check((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items.length > 0, "An actual successful operation may restore its exact feature");
  f.mode = "comments-scope-error"; await service.sync(f.actor, id, { expectedConnectionVersion: 2 }); equal((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items, [], "Actual comment endpoint denial cannot leave old body access open"); check((await service.analytics(f.actor, id, { expectedConnectionVersion: 2 })).metrics.some(metric => metric.points.length), "Endpoint-specific scope denial does not erase metrics");
  f.mode = "normal"; f.now += 12 * 3600_000 + 1; await service.runVerificationBatch(); equal((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items, [], "Verification alone cannot reactivate endpoint-denied bodies"); await service.sync(f.actor, id, { expectedConnectionVersion: 2 }); check((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items.length > 0, "Explicit actual comment re-read restores available content");
  const privateBatch = await service.cachedActivity(f.actor); f.manages = false; await rejects(service.prepareViewFence(f.actor, privateBatch), "META_AUTHORITY"); f.manages = true; const fence = await service.prepareViewFence(f.actor, privateBatch); assert.throws(() => fence.assertCurrent({ canManage: false }), { code: "META_AUTHORITY" }); checks++; await service.close();
}

// Last fresh authority and actual pending bytes are both checked before rename.
{
  const { fixture: f, id } = await setup("publication"), service = f.service, path = await mainPath(f.options.root), saved = await readFile(path), item = (await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items[0]!;
  let armed = true; f.authorityHook = async (_actor, action) => { if (armed && action === "manage" && await lstat(path + ".pending").then(() => true, () => false)) { armed = false; f.manages = false; } };
  await rejects(service.triage(f.actor, id, item.id, { expectedConnectionVersion: 2, expectedCacheRevision: (await decrypt(f)).facebookPages.records[0].cache.revision, expectedItemVersion: item.version, patch: { notes: "Forbidden after demotion" } }), "META_AUTHORITY"); f.manages = true; f.authorityHook = null; equal(await readFile(path), saved, "Role loss after fsync cannot durably publish private triage"); await assert.rejects(lstat(path + ".pending"), { code: "ENOENT" }); checks++;
  armed = true; f.authorityHook = async (_actor, action) => { if (armed && action === "manage" && await lstat(path + ".pending").then(() => true, () => false)) { armed = false; await writeFile(path + ".pending", "foreign-changed-pending"); } };
  await rejects(service.triage(f.actor, id, item.id, { expectedConnectionVersion: 2, expectedCacheRevision: (await decrypt(f)).facebookPages.records[0].cache.revision, expectedItemVersion: item.version, patch: { notes: "Cannot promote changed bytes" } }), "META_STORAGE"); f.authorityHook = null; equal(await readFile(path), saved, "Changed pending bytes cannot replace the authenticated main head"); equal(await readFile(path + ".pending", "utf8"), "foreign-changed-pending", "Unowned changed pending is preserved for controlled repair"); await unlink(path + ".pending");
  armed = true; const lock = path.replace(/\.json$/u, ".lock"); f.authorityHook = async (_actor, action) => { if (armed && action === "manage" && await lstat(path + ".pending").then(() => true, () => false)) { armed = false; await unlink(lock); await writeFile(lock, "foreign-replacement-lock"); } };
  await rejects(service.triage(f.actor, id, item.id, { expectedConnectionVersion: 2, expectedCacheRevision: (await decrypt(f)).facebookPages.records[0].cache.revision, expectedItemVersion: item.version, patch: { notes: "Cannot write after losing the app gate" } }), "META_GATE_REQUIRED"); f.authorityHook = null; equal(await readFile(path), saved, "Losing the actual OS app lock before rename prevents durable publication"); equal(await readFile(lock, "utf8"), "foreign-replacement-lock", "Gate cleanup never removes a foreign replacement lock"); await unlink(lock);
  const batch = await service.cachedActivity(f.actor), fence = await service.prepareViewFence(f.actor, batch); f.now -= 1; assert.throws(() => fence.assertCurrent()); checks++; f.now += 1;
  await service.close();
}

// Expired selection cannot leak through the list's final gate-release await.
{
  const f = nativeFacebookPagesFixture(join(temporary, "selection")); await f.configure(); const key = (await f.service.list(f.actor)).apps[0]!.appKey, start = await f.service.start(f.actor, { appKey: key, intent: "connect", expectedConnectionVersion: 0, features: f.features, autoSync: { enabled: false }, shareWithWorkspace: false }); await f.service.complete(f.actor, { attemptId: start.attemptId, attemptVersion: 1, state: start.state, code: "fixture-code" });
  f.now += 299999; const path = await mainPath(f.options.root), lock = path.replace(/\.json$/u, ".lock"); let inside = false, advanced = false;
  f.authorityHook = async (_actor, action) => { if (action !== "read") return; const held = await lstat(lock).then(() => true, () => false); if (held) inside = true; else if (inside && !advanced) { advanced = true; f.now += 2; } };
  await rejects(f.service.list(f.actor), "META_CONFLICT"); f.authorityHook = null; const expired = await f.service.attempt(f.actor, start.attemptId, 1); check(expired.attempt.requiresFreshAuthorization && expired.attempt.options.length === 0, "Expired Page selection truthfully requires a fresh authorization"); await f.service.close();
}

// Automatic approval loss pauses provider work without borrowing a human login.
{
  const { fixture: f, id } = await setup("worker"), service = f.service, before = (await service.list(f.actor)).records[0]!.verificationDeadlineAt;
  f.now += 12 * 3600_000 + 1; f.approver = false; const calls = f.calls, paused = await service.runVerificationBatch(); check(paused.paused === 1 && !paused.providerCalled && f.calls === calls, "Removed approver stops all provider requests before token use"); equal((await service.list(f.actor)).records[0]!.verificationDeadlineAt, before, "Missing approval never extends the verification deadline"); check((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items.length, "Eligible current-manager cached reads survive background approval pause");
  const peer = await f.connect(f.peer); f.now += 3600_000; f.approver = true; await service.sync(f.peer, peer.record.recordId, { expectedConnectionVersion: 1 }); f.now = Date.parse(before!) + 1;
  await rejects(service.items(f.actor, id, { expectedConnectionVersion: 2 }), "META_AUTH_REQUIRED"); const maintenance = await service.runMaintenanceBatch({ limit: 10 }); equal(maintenance.removed, 1, "Missed hard verification deadline triggers exact local cleanup"); check((await service.list(f.peer)).records.some(record => record.recordId === peer.record.recordId), "Deadline cleanup preserves freshly verified independent peers"); const state = await decrypt(f); check(!JSON.stringify(state).includes("Fixture Page A") && !state.facebookPages.records.some((record: { recordId: string }) => record.recordId === id), "Expired Page locators, tokens, cache and triage are removed from the owned document"); await service.close();
}

// Advancing clocks expose timestamp-coupling bugs hidden by fixed clocks.
{
  const f = nativeFacebookPagesFixture(join(temporary, "advancing")); await f.configure(); let tick = f.now; const service = createNativeFacebookPagesService({ ...f.options, now: () => ++tick }), key = (await service.list(f.actor)).apps[0]!.appKey, start = await service.start(f.actor, { appKey: key, intent: "connect", expectedConnectionVersion: 0, features: f.features, autoSync: { enabled: false }, shareWithWorkspace: false }), completed = await service.complete(f.actor, { attemptId: start.attemptId, attemptVersion: 1, state: start.state, code: "fixture-code" }), installed = await service.select(f.actor, start.attemptId, { attemptVersion: 1, selectionKey: completed.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 });
  f.mode = "many"; let sync = await service.sync(f.actor, installed.recordId!, { expectedConnectionVersion: 1 }); check(sync.sync.stage.pending, "Actual advancing clock permits a precisely bounded staged window"); for (let batch = 0; sync.sync.stage.pending && batch < 5; batch++) sync = await service.sync(f.actor, installed.recordId!, { expectedConnectionVersion: 1 }); equal((await service.items(f.actor, installed.recordId!, { expectedConnectionVersion: 1 })).items.length, 25, "Advancing clocks preserve actual OAuth/candidate/stage/retention invariants"); await service.close(); await f.service.close();
}

// Daily identity verification never renews old body, triage or metric retention.
{
  const { fixture: f, id } = await setup("retention"), service = f.service, first = await service.items(f.actor, id, { expectedConnectionVersion: 2 }), expires = Date.parse(first.items[0]!.expiresAt);
  await service.triage(f.actor, id, first.items[0]!.id, { expectedConnectionVersion: 2, expectedCacheRevision: first.cacheRevision, expectedItemVersion: first.items[0]!.version, patch: { notes: "Sensitive note must expire with its observed comment" } });
  for (let batch = 0; batch < 57; batch++) { f.now += 12 * 3600_000; const report = await service.runVerificationBatch(); assert.equal(report.verified, 1); }
  equal((await service.items(f.actor, id, { expectedConnectionVersion: 2 })).items[0]!.expiresAt, new Date(expires).toISOString(), "Repeated actual validity checks never extend untouched body or note expiry");
  f.now = expires + 1; const expired = await service.items(f.actor, id, { expectedConnectionVersion: 2 }); equal(expired.items, [], "Expired API bodies are hidden before a maintenance write"); equal(expired.coverage.comments.comments, 0, "Expired comment-count observation cannot survive through coverage metadata"); equal(expired.sync.committedAt, null, "Expired committed observation is not presented as current saved data");
  check((await service.analytics(f.actor, id, { expectedConnectionVersion: 2 })).metrics.every(metric => metric.points.length === 0), "Expired metric observations stay missing");
  await service.runMaintenanceBatch({ limit: 10 }); const state = await decrypt(f), record = state.facebookPages.records[0]; equal(record.cache.items, [], "Maintenance physically removes expired provider text and triage"); check(!JSON.stringify(state).includes("Sensitive note must expire"), "No owned main-document copy retains the expired private note"); check(record.cache.coverage.liveUpdates.state === "attention" && record.cache.coverage.liveUpdates.confirmedAt === null, "Old subscription observation expires instead of implying indefinite push readiness"); await service.close();
}

// A real expiring provider grant cannot outlive a held final response fence.
{
  const f = nativeFacebookPagesFixture(join(temporary, "short-expiry")); f.mode = "short-expiry"; await f.configure(); const installed = await f.connect(); await f.service.sync(f.actor, installed.record.recordId, { expectedConnectionVersion: 1 }); const view = await f.service.cachedActivity(f.actor), fence = await f.service.prepareViewFence(f.actor, view); f.now += 1001;
  assert.throws(() => fence.assertCurrent({ canManage: true })); checks++; await rejects(f.service.items(f.actor, installed.record.recordId, { expectedConnectionVersion: 1 }), "META_AUTH_REQUIRED"); await f.service.close();
}

// Replacement wins over an already-running old daily verification.
{
  const { fixture: f, id } = await setup("late-worker"); f.now += 12 * 3600_000 + 1; let enter!: () => void, release!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; }), blocked = new Promise<void>(resolve => { release = resolve; }); let once = true;
  f.hook = async path => { if (once && path.endsWith("/debug_token")) { once = false; enter(); await blocked; } }; const pending = f.service.runVerificationBatch(); await entered; f.hook = null;
  const key = (await f.service.list(f.actor)).apps[0]!.appKey, start = await f.service.start(f.actor, { appKey: key, intent: "reconnect", recordId: id, expectedConnectionVersion: 2, features: f.features, autoSync: { enabled: false }, shareWithWorkspace: false }), complete = await f.service.complete(f.actor, { attemptId: start.attemptId, attemptVersion: 1, state: start.state, code: "fixture-code" }); await f.service.select(f.actor, start.attemptId, { attemptVersion: 1, selectionKey: complete.attempt.options[0]!.selectionKey, expectedConnectionVersion: 2 }); const before = await readFile(await mainPath(f.options.root)); release(); const stale = await pending;
  equal(stale.verified, 0, "Late old provider verification cannot acknowledge a replacement epoch"); equal(await readFile(await mainPath(f.options.root)), before, "Stale worker success/error cannot modify the newly installed grant"); check((await f.service.items(f.actor, id, { expectedConnectionVersion: 3 })).items.length > 0, "Replacement retained accessible committed data after the worker race"); await f.service.close();
}

console.log(`PASS native Facebook Page boundaries: ${checks} actual private-store/authority/feature/expiry checks; synthetic provider only.`);
