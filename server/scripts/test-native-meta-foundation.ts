import assert from "node:assert/strict";
import { createHash, createDecipheriv } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, readFile, writeFile, unlink, lstat, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createNativeMetaFoundation, type NativeMetaApplication, type NativeMetaActor, type NativeMetaFeature } from "../src/connectors/native-meta-foundation.js";
import { nativeMetaAppGatePath, withNativeMetaAppGate, assertNativeMetaAppGate } from "../src/connectors/native-meta-app-gate.js";

// Real encrypted state/configuration/grants and OS gates. All Graph responses,
// application secrets and role snapshots are synthetic; no live configuration.
const crashChild = process.argv[2] === "--crash-install", temporary = crashChild ? resolve(process.argv[3]!) : await mkdtemp(join(tmpdir(), "pf-native-meta-"));
let clock = crashChild ? Number(process.argv[4]) : Date.parse("2026-11-29T22:00:00Z"), checks = 0, managers = true, owner = true, armed = false, denyAtPending = false;
const appId = "123456789", root = join(temporary, "private-meta"), encryption = { secret: "fixture-private-meta-master-never-production-0123456789", keyId: "fixture-meta-v1" },
  actor: NativeMetaActor = { actorId: "fixture-owner", sessionId: "fixture-current-session-123456789012345", tenantId: "hot-flash-docs" },
  peer = { ...actor, tenantId: "gridiron-queens" }, otherSession = { ...actor, sessionId: "fixture-other-session-123456789012345" };
const config: NativeMetaApplication = { appId, appSecret: "fixture-meta-app-secret-only", authModel: "facebook_page_linked", configId: null, graphVersion: "v27.0", redirectUri: "https://app.example.test/meta-callback.html", enabled: true,
  permittedFeatures: ["facebook.comments.read", "facebook.reviews.read", "instagram.comments.read", "instagram.insights.read"] };
const granted = ["pages_show_list", "pages_read_engagement", "pages_read_user_content", "instagram_basic", "instagram_manage_comments", "instagram_manage_insights"];
const options = { root, appId, encryption, now: () => clock,
  authorizePlatformOwner: async (ctx: NativeMetaActor) => owner && ctx.actorId === actor.actorId,
  authorizeWorkspace: async (ctx: NativeMetaActor, action: "read" | "manage") => {
    if (crashChild && armed && await lstat(store.storagePath + ".pending").then(() => true, () => false)) process.exit(73);
    if (denyAtPending && action === "manage" && await lstat(store.storagePath + ".pending").then(() => true, () => false)) managers = false;
    return ctx.actorId === actor.actorId && [actor.tenantId, peer.tenantId].includes(ctx.tenantId) && (action === "read" || managers);
  } };
const store = createNativeMetaFoundation(options), equal = (actual: unknown, expected: unknown, message?: string) => { assert.deepEqual(actual, expected, message); checks++; },
  ok = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => typeof (error as { code?: string }).code === "string" && (!code || (error as { code?: string }).code === code)
  && !(error as Error).message.includes(config.appSecret) && !(error as Error).message.includes("fixture-page-token")); checks++; }
function json(url: string, value: unknown, status = 200) { const response = new Response(JSON.stringify(value), { status }); Object.defineProperty(response, "url", { value: url }); return response; }
type Scenario = { pageId?: string; igId?: string; subject?: string; appSecret?: string; tasks?: string[]; unified?: boolean; wrongApp?: boolean; wrongSubject?: boolean; wrongPageOwner?: boolean; wrongPage?: boolean; wrongLinkedIg?: boolean; wrongProfile?: boolean; missingBusiness?: boolean; scopes?: string[]; childScopes?: string[]; granular?: Array<{ scope: string; target_ids?: string[] }>; cycle?: boolean; duplicate?: boolean; expired?: boolean; hook?: () => void | Promise<void> };
function provider(scenario: Scenario = {}) {
  const calls: string[] = [], pageId = scenario.pageId || "200", igId = scenario.igId || "300", subject = scenario.subject || (scenario.unified ? "999" : "111"), access = scenario.unified ? "fixture-system-token" : "fixture-user-token", pageToken = "fixture-page-token-" + pageId;
  const fetcher: typeof fetch = async (raw, init) => { const url = new URL(String(raw)); calls.push(url.pathname); if (scenario.hook) await scenario.hook();
    assert.equal(url.origin, "https://graph.facebook.com"); assert.equal(init?.redirect, "error");
    const bearer = (new Headers(init?.headers).get("authorization") || "").replace(/^Bearer /u, "");
    if (url.pathname.endsWith("/oauth/access_token")) { assert.equal(url.searchParams.get("client_id"), appId); assert.equal(url.searchParams.get("client_secret"), scenario.appSecret || config.appSecret); return json(url.href, { access_token: access, token_type: "bearer", expires_in: 3600 }); }
    if (url.pathname.endsWith("/debug_token")) { const child = url.searchParams.get("input_token") === pageToken;
      return json(url.href, { data: { app_id: scenario.wrongApp ? "987654321" : appId, is_valid: true, user_id: child && scenario.wrongPageOwner || scenario.wrongSubject ? "222" : subject,
        scopes: child ? scenario.childScopes || scenario.scopes || granted : scenario.scopes || granted, expires_at: scenario.expired ? Math.floor(clock / 1000) - 1 : 0, data_access_expires_at: 0,
        ...(scenario.granular ? { granular_scopes: scenario.granular } : {}), ...(child ? { profile_id: scenario.wrongProfile ? "201" : pageId } : {}) } }); }
    if (url.pathname.endsWith("/me/accounts")) {
      assert.equal(bearer, access); const item = { id: pageId, name: "Private fixture Page " + pageId, access_token: pageToken, tasks: scenario.tasks || ["MODERATE"], instagram_business_account: { id: igId, username: "private_fixture_" + igId } };
      return json(url.href, { data: scenario.duplicate ? [item, item] : [item], ...(scenario.cycle ? { paging: { next: "https://untrusted.invalid/never-follow", cursors: { after: "same_cursor" } } } : {}) }); }
    if (url.pathname.endsWith("/me/assigned_instagram_accounts")) return json(url.href, { data: [{ id: igId, username: "private_unified_" + igId }] });
    if (url.pathname.endsWith("/me")) {
      if (bearer === pageToken) { assert.equal(url.searchParams.get("fields"), "id,name", "Page token never requests the user-token-only Instagram link field"); return json(url.href, { id: scenario.wrongPage ? "201" : pageId, name: "Private fixture Page" }); }
      return json(url.href, { id: subject, ...(scenario.unified && !scenario.missingBusiness ? { client_business_id: "777" } : {}) }); }
    if (url.pathname.endsWith("/" + pageId)) { assert.equal(bearer, access, "Fresh Page-to-Instagram link uses this consumed grant's original user token"); return json(url.href, { id: pageId, instagram_business_account: { id: scenario.wrongLinkedIg ? "301" : igId, username: "private_current_" + igId } }); }
    if (url.pathname.endsWith("/" + igId)) return json(url.href, { id: igId, username: "private_unified_" + igId });
    throw new Error("Unexpected synthetic Meta endpoint");
  };
  return { fetcher, calls, pageId, igId, subject, access, pageToken };
}
async function flow(target = store, ctx = actor, scenario: Scenario = {}, features: NativeMetaFeature[] = ["facebook.comments.read", "facebook.reviews.read", "instagram.comments.read"]) {
  const mock = provider(scenario), start = await target.startAuthorization(ctx, features), state = new URL(start.authorizationUrl).searchParams.get("state")!, consumed = await target.consumeAuthorization(ctx, state), exchange = await target.exchangeAuthorization(ctx, consumed, "fixture-code", { fetcher: mock.fetcher });
  return { mock, start, state, consumed, exchange };
}
async function decrypt() {
  const sealed = JSON.parse(await readFile(store.storagePath, "utf8")), key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(encryption.secret).digest(), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "hex"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, appId, sealed.revision, encryption.keyId]))); decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "hex")), decipher.final()]).toString());
}
if (crashChild) {
  const current = await flow(store, actor, { pageId: "500", igId: "501" }, ["facebook.comments.read"]), proof = await store.verifySelection(actor, current.exchange.authorization, [{ kind: "facebook_page", id: "500" }], { fetcher: current.mock.fetcher });
  armed = true; await store.installSelection(actor, proof, { expectedAttemptVersion: 1 }); throw new Error("Expected process exit before pending rename");
}
const realFetch = globalThis.fetch; globalThis.fetch = (async () => { throw new Error("No live Meta account/provider calls"); }) as typeof fetch;
try {
  owner = false; await rejects(store.configure(actor, { expectedConfigRevision: 0, application: config }), "META_AUTHORITY"); owner = true;
  await store.configure(actor, { expectedConfigRevision: 0, application: config });
  const publicConfig = await store.configurationStatus(actor); ok(publicConfig.configured && !publicConfig.activationReady && !JSON.stringify(publicConfig).includes(config.appSecret), "Encrypted owner configuration has a sanitized foundation-only status");
  managers = false; await rejects(store.startAuthorization(actor, ["facebook.comments.read"]), "META_AUTHORITY"); managers = true;
  const wrongTenant = await store.startAuthorization(actor, ["facebook.comments.read"]), wrongState = new URL(wrongTenant.authorizationUrl).searchParams.get("state")!;
  await rejects(store.consumeAuthorization(peer, wrongState), "META_CONFLICT");
  const consumed = await store.consumeAuthorization(actor, wrongState); await rejects(store.consumeAuthorization(actor, wrongState), "META_CONFLICT");
  const firstMock = provider(); await rejects(store.exchangeAuthorization(actor, structuredClone(consumed), "fixture-code", { fetcher: firstMock.fetcher }), "META_PROOF_REQUIRED"); equal(firstMock.calls.length, 0);
  await rejects(store.exchangeAuthorization(otherSession, consumed, "fixture-code", { fetcher: firstMock.fetcher }), "META_PROOF_REQUIRED");
  const first = await store.exchangeAuthorization(actor, consumed, "fixture-code", { fetcher: firstMock.fetcher });
  await rejects(store.exchangeAuthorization(actor, consumed, "fixture-code", { fetcher: firstMock.fetcher }), "META_PROOF_REQUIRED");
  equal(first.assets.map(asset => asset.kind), ["facebook_page"]); ok(!JSON.stringify(first).includes(firstMock.pageToken) && !JSON.stringify(first).includes(firstMock.access), "Discovery returns only selected-workspace sanitized asset descriptors");
  await rejects(store.verifySelection(actor, first.authorization, [{ kind: "facebook_page", id: "666" }], { fetcher: firstMock.fetcher }), "META_PROOF_REQUIRED");
  for (const scenario of [{ wrongApp: true }, { wrongSubject: true }, { scopes: ["pages_show_list"] }, { duplicate: true }, { cycle: true }, { expired: true }]) await rejects(flow(store, actor, scenario));
  const full = await flow(), exposed = JSON.stringify(full.exchange);
  ok(!exposed.includes(config.appSecret) && !exposed.includes(full.mock.access) && !exposed.includes(full.mock.pageToken) && full.exchange.assets.length === 2, "Actual consumed-state Meta proof covers Page and linked professional account without leaking credentials");
  for (const scenario of [{ wrongPageOwner: true }, { wrongProfile: true }, { wrongPage: true }]) await rejects(store.verifySelection(actor, full.exchange.authorization, [{ kind: "facebook_page", id: "200" }], { fetcher: provider(scenario).fetcher }), "META_AUTH_REQUIRED");
  await rejects(store.verifySelection(actor, full.exchange.authorization, [{ kind: "instagram_professional", id: "300" }], { fetcher: provider({ wrongLinkedIg: true }).fetcher }), "META_AUTH_REQUIRED");
  const proof = await store.verifySelection(actor, full.exchange.authorization, [{ kind: "facebook_page", id: "200" }, { kind: "instagram_professional", id: "300" }], { fetcher: full.mock.fetcher });
  await rejects(store.installSelection(actor, structuredClone(proof), { expectedAttemptVersion: 1 }), "META_PROOF_REQUIRED");
  const installed = await store.installSelection(actor, proof, { expectedAttemptVersion: 1 }); equal(installed.bindings.length, 2); ok(!installed.activationReady && installed.bindings.every(binding => !binding.inboxReady && !binding.analyticsReady && !binding.publishingReady), "Verified custody never falsely activates provider readers or senders");
  equal((await store.installSelection(actor, proof, { expectedAttemptVersion: 1 })).repeated, true, "Exact live proof retry observes committed install without duplicating credentials");
  const page = installed.bindings.find(binding => binding.asset.kind === "facebook_page")!, instagram = installed.bindings.find(binding => binding.asset.kind === "instagram_professional")!;
  equal((await store.loadVerifiedGrant(actor, page.bindingId, "facebook.comments.read")).accessToken, full.mock.pageToken, "Transport loader uses only the exact selected Page token");
  await rejects(store.loadVerifiedGrant(peer, page.bindingId, "facebook.comments.read"), "META_CONFLICT"); await rejects(store.loadVerifiedGrant(actor, page.bindingId, "instagram.comments.read"), "META_CONFLICT");
  equal((await store.status(peer)).bindings, [], "Other workspaces receive no asset identities or counts");
  const bytes = await readFile(store.storagePath, "utf8"); for (const sensitive of [config.appSecret, full.mock.access, full.mock.pageToken, "Private fixture Page"]) ok(!bytes.includes(sensitive), "Configuration, tokens and provider metadata are encrypted at rest");
  const wrongKey = createNativeMetaFoundation({ ...options, encryption: { ...encryption, secret: "fixture-wrong-key-never-regenerate-existing-data" } }); await rejects(wrongKey.status(actor), "META_STORAGE"); equal(await readFile(store.storagePath, "utf8"), bytes);
  await rejects(store.configure(actor, { expectedConfigRevision: 0, application: config }), "META_CONFLICT"); equal(await readFile(store.storagePath, "utf8"), bytes);
  await rejects(store.configure(actor, { expectedConfigRevision: 1, application: { ...config, authModel: "instagram_unified", configId: "99" } }), "META_CONFLICT");
  const stale = await flow(store, peer, { pageId: "700", igId: "701" }, ["facebook.comments.read"]), staleProof = await store.verifySelection(peer, stale.exchange.authorization, [{ kind: "facebook_page", id: "700" }], { fetcher: stale.mock.fetcher });
  const ownPending = await flow(store, actor, { pageId: "710", igId: "711" }, ["facebook.comments.read"]), ownPendingProof = await store.verifySelection(actor, ownPending.exchange.authorization, [{ kind: "facebook_page", id: "710" }], { fetcher: ownPending.mock.fetcher });
  const retiredPage = await store.retireBinding(actor, page.bindingId, { expectedBindingRevision: 1 }); ok(retiredPage.retired && !retiredPage.providerRevoked && retiredPage.runtimeRegistryCleanupRequired, "Local retirement removes exactly one binding and does not claim remote/global completion");
  const installedPeer = await store.installSelection(peer, staleProof, { expectedAttemptVersion: 1 });
  equal((await store.loadVerifiedGrant(peer, installedPeer.bindings[0]!.bindingId, "facebook.comments.read")).asset.id, "700", "A local retirement preserves another workspace's actual consumed pending consent and installed token");
  await rejects(store.installSelection(actor, ownPendingProof, { expectedAttemptVersion: 1 }), "META_CONFLICT");
  equal((await store.retireBinding(actor, page.bindingId, { expectedBindingRevision: 1 })).repeated, true); await rejects(store.retireBinding(actor, page.bindingId, { expectedBindingRevision: 2 }), "META_CONFLICT");
  equal((await store.loadVerifiedGrant(actor, instagram.bindingId, "instagram.comments.read")).accessToken, full.mock.pageToken, "Retiring Page activity preserves the separately selected linked Instagram binding");
  const afterRetire = await decrypt(); equal(afterRetire.grants[0].bindings.length, 1); ok(afterRetire.retirementReceipts.every((receipt: unknown) => !JSON.stringify(receipt).includes("111")), "Bounded local retirement receipts carry no provider principal/asset locator");

  const denyFlow = await flow(store, peer, { pageId: "900", igId: "901" }, ["facebook.comments.read"]), denyProof = await store.verifySelection(peer, denyFlow.exchange.authorization, [{ kind: "facebook_page", id: "900" }], { fetcher: denyFlow.mock.fetcher }), beforeDeny = await readFile(store.storagePath);
  denyAtPending = true; await rejects(store.installSelection(peer, denyProof, { expectedAttemptVersion: 1 }), "META_AUTHORITY"); denyAtPending = false; managers = true;
  equal(await readFile(store.storagePath), beforeDeny, "Fresh role loss after pending fsync prevents credential publication");
  await assert.rejects(lstat(store.storagePath + ".pending"), (error: NodeJS.ErrnoException) => error.code === "ENOENT"); checks++;
  const realOpen = fs.open; let foreignWritten = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => { if (!foreignWritten && String(args[0]) === store.storagePath + ".pending" && args[1] === "wx+") { foreignWritten = true; const handle = await realOpen(...args); await handle.writeFile("foreign-unowned-pending"); await handle.close(); throw Object.assign(new Error("Fixture foreign pending race"), { code: "EEXIST" }); } return realOpen(...args); }) as typeof fs.open; syncBuiltinESMExports();
  try { await assert.rejects(store.startAuthorization(actor, ["facebook.comments.read"])); checks++; } finally { fs.open = realOpen; syncBuiltinESMExports(); }
  equal(await readFile(store.storagePath + ".pending", "utf8"), "foreign-unowned-pending", "Failed exclusive creation never removes a foreign pending file");
  equal(await readFile(store.storagePath), beforeDeny); await unlink(store.storagePath + ".pending");
  let vanished = false; const disappeared = store.storagePath + ".fixture-held";
  fs.open = (async (...args: Parameters<typeof fs.open>) => { if (!vanished && String(args[0]) === store.storagePath && args[1] === "r") { vanished = true; await fs.rename(store.storagePath, disappeared); } return realOpen(...args); }) as typeof fs.open; syncBuiltinESMExports();
  try { await rejects(store.startAuthorization(actor, ["facebook.comments.read"]), "META_STORAGE"); } finally { fs.open = realOpen; syncBuiltinESMExports(); await fs.rename(disappeared, store.storagePath); }
  equal(await readFile(store.storagePath), beforeDeny, "A path disappearing after successful lstat cannot reset existing storage to an initial document");
  let replaced = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => { const handle = await realOpen(...args); if (!replaced && String(args[0]) === store.storagePath && args[1] === "r") { const realRead = handle.read.bind(handle); handle.read = (async (...readArgs: unknown[]) => { const result = await (realRead as (...args: unknown[]) => Promise<{ bytesRead: number }>)(...readArgs); if (!replaced && result.bytesRead > 0) { replaced = true; await fs.rename(store.storagePath, disappeared); await writeFile(store.storagePath, beforeDeny); } return result; }) as typeof handle.read; } return handle; }) as typeof fs.open; syncBuiltinESMExports();
  try { await rejects(store.status(actor), "META_STORAGE"); } finally { fs.open = realOpen; syncBuiltinESMExports(); if (replaced) { await unlink(store.storagePath); await fs.rename(disappeared, store.storagePath); } }
  equal(await readFile(store.storagePath), beforeDeny, "A replaced path holding identical valid ciphertext still fails the pinned-file stability check");

  // A separate process actually exits after pending fsync and before rename.
  const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--crash-install", temporary, String(clock)], { cwd: process.cwd(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let childOutput = ""; child.stdout.on("data", bytes => { childOutput += bytes; }); child.stderr.on("data", bytes => { childOutput += bytes; });
  const exit = await new Promise<number | null>((resolveExit, reject) => { child.once("error", reject); child.once("exit", resolveExit); }); equal(exit, 73, childOutput.slice(-500));
  // This fixture controls the known child and has observed its exit. Production
  // recovery remains gated on a future verified startup inventory/helper.
  await unlink(nativeMetaAppGatePath(root, appId));
  const pending = await readFile(store.storagePath + ".pending"), receipt = await store.inspectPending({ quiescent: true });
  equal([receipt?.sha256, receipt?.byteLength], [createHash("sha256").update(pending).digest("hex"), pending.length], "Pending receipt hashes exactly the authenticated indexed bytes");
  ok(!(await store.status(actor)).bindings.some(binding => binding.asset.id === "500"), "Uncommitted provider data never becomes visible after process restart");
  await createNativeMetaFoundation(options).runMaintenanceBatch(); await assert.rejects(lstat(store.storagePath + ".pending"), (error: NodeJS.ErrnoException) => error.code === "ENOENT"); checks++;
  ok(!(await store.status(actor)).bindings.some(binding => binding.asset.id === "500"), "Typed pending cleanup discards the uncommitted copy without promoting its tokens");
  await writeFile(store.storagePath + ".pending", "fixture-unknown-corrupt-pending"); await rejects(store.runMaintenanceBatch(), "META_STORAGE"); equal(await readFile(store.storagePath + ".pending", "utf8"), "fixture-unknown-corrupt-pending"); await unlink(store.storagePath + ".pending");
  const unknown = join(root, "unknown-file-preserved.json"); await writeFile(unknown, "unknown-preserved"); await store.runMaintenanceBatch(); equal(await readFile(unknown, "utf8"), "unknown-preserved"); await unlink(unknown);

  // Configure a different Meta app store for the distinct portfolio principal.
  const unifiedRoot = join(temporary, "unified"), unified = createNativeMetaFoundation({ ...options, root: unifiedRoot }), unifiedConfig: NativeMetaApplication = { ...config, authModel: "instagram_unified", configId: "9900", permittedFeatures: ["instagram.comments.read", "instagram.insights.read"] };
  await unified.configure(actor, { expectedConfigRevision: 0, application: unifiedConfig });
  await rejects(flow(unified, actor, { unified: true, missingBusiness: true }, ["instagram.comments.read"]));
  const system = await flow(unified, actor, { unified: true, igId: "400" }, ["instagram.comments.read"]), systemProof = await unified.verifySelection(actor, system.exchange.authorization, [{ kind: "instagram_professional", id: "400" }], { fetcher: system.mock.fetcher }), systemGrant = await unified.installSelection(actor, systemProof, { expectedAttemptVersion: 1 }), systemBinding = systemGrant.bindings[0]!;
  equal((await unified.loadVerifiedGrant(actor, systemBinding.bindingId, "instagram.comments.read")).principal, { kind: "business_integration_system_user", systemUserId: "999", clientBusinessId: "777" }, "Unified authority binds verified business/system user separately from Instagram asset ID");
  const staleConfig = await flow(unified, peer, { unified: true, igId: "401" }, ["instagram.comments.read"]), staleConfigProof = await unified.verifySelection(peer, staleConfig.exchange.authorization, [{ kind: "instagram_professional", id: "401" }], { fetcher: staleConfig.mock.fetcher });
  await unified.configure(actor, { expectedConfigRevision: 1, application: unifiedConfig }); await rejects(unified.installSelection(peer, staleConfigProof, { expectedAttemptVersion: 1 }), "META_CONFLICT");
  equal((await unified.status(actor)).bindings[0]!.recordId, systemBinding.recordId, "Configuration fencing preserves accepted asset identity");
  let entered!: () => void, release!: () => void; const held = new Promise<void>(resolveHeld => { entered = resolveHeld; }), released = new Promise<void>(resolveReleased => { release = resolveReleased; });
  const gateWork = withNativeMetaAppGate({ root: unifiedRoot, appId }, async gate => { assertNativeMetaAppGate(gate, { root: unifiedRoot, appId }); entered(); await released; }); await held;
  const rotationSecret = "fixture-rotated-before-await-secret", mutableConfig = { expectedConfigRevision: 2, application: { ...unifiedConfig, appSecret: rotationSecret } }, queued = unified.configure(actor, mutableConfig);
  mutableConfig.expectedConfigRevision = 0; mutableConfig.application.appSecret = "fixture-mutated-after-admission-secret"; mutableConfig.application.enabled = false; release(); await gateWork; await queued;
  ok((await unified.configurationStatus(actor)).enabled, "Queued configuration captures caller-owned fields and expected revisions before waiting for its app gate");
  const rotatedFlow = await flow(unified, peer, { unified: true, igId: "402", appSecret: rotationSecret }, ["instagram.comments.read"]);
  ok(rotatedFlow.mock.calls[0]!.endsWith("/oauth/access_token"), "The accepted captured secret is used by actual subsequent code exchange");
  const scoped = createNativeMetaFoundation({ ...options, root: join(temporary, "granular") }); await scoped.configure(actor, { expectedConfigRevision: 0, application: config });
  await rejects(flow(scoped, actor, { granular: [{ scope: "pages_read_user_content", target_ids: ["201"] }] }, ["facebook.comments.read"]), "META_SCOPE_REQUIRED");
  const limited = await flow(scoped, actor, { scopes: ["pages_show_list", "pages_read_engagement", "instagram_basic", "instagram_manage_insights"] }, ["instagram.comments.read", "instagram.insights.read"]);
  equal(limited.exchange.missingFeatures, ["instagram.comments.read"]);
  const limitedProof = await scoped.verifySelection(actor, limited.exchange.authorization, [{ kind: "instagram_professional", id: "300" }], { fetcher: provider({ childScopes: granted }).fetcher }), limitedInstall = await scoped.installSelection(actor, limitedProof, { expectedAttemptVersion: 1 });
  equal(limitedInstall.bindings[0]!.capabilities, ["instagram.insights.read"], "A broader Page token cannot restore a permission missing from the actual parent authorization");
  await rejects(scoped.loadVerifiedGrant(actor, limitedInstall.bindings[0]!.bindingId, "instagram.comments.read"), "META_CONFLICT");
  const analyst = createNativeMetaFoundation({ ...options, root: join(temporary, "analyst") }); await analyst.configure(actor, { expectedConfigRevision: 0, application: { ...config, permittedFeatures: [...config.permittedFeatures, "facebook.insights.read"] } });
  const analystFlow = await flow(analyst, actor, { tasks: ["ANALYZE"], scopes: [...granted, "read_insights"] }, ["facebook.insights.read", "facebook.comments.read", "facebook.reviews.read"]);
  equal(analystFlow.exchange.assets[0]!.capabilities, ["facebook.insights.read"], "Actual ANALYZE task admits insights without silently granting comment/review access");
  const analystProof = await analyst.verifySelection(actor, analystFlow.exchange.authorization, [{ kind: "facebook_page", id: "200" }], { fetcher: provider({ childScopes: [...granted, "read_insights"] }).fetcher }), analystGrant = await analyst.installSelection(actor, analystProof, { expectedAttemptVersion: 1 });
  equal((await analyst.loadVerifiedGrant(actor, analystGrant.bindings[0]!.bindingId, "facebook.insights.read")).capability, "facebook.insights.read");
  await rejects(analyst.loadVerifiedGrant(actor, analystGrant.bindings[0]!.bindingId, "facebook.comments.read"), "META_CONFLICT");

  const expiryFlow = await flow(scoped, peer, { pageId: "230", igId: "330" }, ["facebook.comments.read"]), expiryProof = await scoped.verifySelection(peer, expiryFlow.exchange.authorization, [{ kind: "facebook_page", id: "230" }], { fetcher: expiryFlow.mock.fetcher }), savedClock = clock;
  clock += 300001; await rejects(scoped.installSelection(peer, expiryProof, { expectedAttemptVersion: 1 }), "META_PROOF_REQUIRED"); clock = savedClock;
  await rejects(scoped.installSelection(peer, expiryProof, { expectedAttemptVersion: 1 }), "META_PROOF_REQUIRED");

  await store.retireBinding(peer, installedPeer.bindings[0]!.bindingId, { expectedBindingRevision: 1 });

  // The foundation's own verification deadline is finite even when Meta reports
  // a currently valid, explicitly non-expiring token.
  clock += 28 * 86400000;
  const younger = await flow(store, peer, { pageId: "800", igId: "801", subject: "333" }, ["facebook.comments.read"]), youngProof = await store.verifySelection(peer, younger.exchange.authorization, [{ kind: "facebook_page", id: "800" }], { fetcher: younger.mock.fetcher }), young = await store.installSelection(peer, youngProof, { expectedAttemptVersion: 1 });
  clock += 2 * 86400000;
  const independentPending = await flow(store, peer, { pageId: "810", igId: "811", subject: "333" }, ["facebook.comments.read"]), independentProof = await store.verifySelection(peer, independentPending.exchange.authorization, [{ kind: "facebook_page", id: "810" }], { fetcher: independentPending.mock.fetcher });
  equal((await store.status(actor)).bindings.length, 0, "Expired verification hides provider metadata without waiting for a maintenance write");
  await store.runMaintenanceBatch({ limit: 1 });
  ok((await decrypt()).grants.every((grant: { principal: { appScopedUserId: string } }) => grant.principal.appScopedUserId !== "111"), "Deadline maintenance physically removes the last expired principal/token/asset from the authenticated document");
  const afterExpiryPeer = await store.installSelection(peer, independentProof, { expectedAttemptVersion: 1 });
  equal(afterExpiryPeer.bindings[0]!.asset.id, "810", "A expiry cleanup preserves a different workspace's actual pending authorization");
  equal((await store.status(peer)).bindings.find(binding => binding.recordId === young.bindings[0]!.recordId)!.recordId, young.bindings[0]!.recordId, "Expiration preserves a younger independent workspace connection");
  await rejects(store.retireBinding(actor, page.bindingId, { expectedBindingRevision: 1 }), "META_CONFLICT");
  await store.retireBinding(peer, young.bindings[0]!.bindingId, { expectedBindingRevision: 1 }); await store.retireBinding(peer, afterExpiryPeer.bindings[0]!.bindingId, { expectedBindingRevision: 1 }); equal((await decrypt()).grants, [], "Final local retirement forgets all principal and provider token data");
  console.log(JSON.stringify({ ok: true, checks, actualEncryptedStores: true, actualConsumedState: true, actualProcessCrash: true, syntheticMetaOnly: true, activationReady: false }));
} finally { globalThis.fetch = realFetch; const absolute = resolve(temporary); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("pf-native-meta-")); await rm(absolute, { recursive: true, force: true }); }
