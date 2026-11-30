/** Actual consumed authorization, shared encrypted custody and fixed synthetic
 * Graph transport. No production configuration, provider grant or real account. */
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createNativeMetaFoundation, type NativeMetaDocument, type ConsumedNativeMetaAuthorization, type VerifiedNativeMetaAuthorization } from "../src/connectors/native-meta-foundation.js";
import { nativeInstagramFixture } from "./native-instagram-fixture.js";
import { createNativeMetaController } from "../src/connectors/native-meta-controller.js";
let checks = 0;
const equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; }, check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const temporary = await mkdtemp(join(tmpdir(), "pf-instagram-foundation-")), cleanups: Array<() => Promise<void>> = [], sha = (value: string) => createHash("sha256").update(value).digest("hex");
async function setup(name: string) {
  const root = join(temporary, name); await mkdir(root); const f = nativeInstagramFixture(root); let mode = "normal", selecting = false, inspectedDeadline = 0, hookCalls = 0;
  const exchangeRedirects: string[] = [];
  const fetcher: typeof fetch = async (input, init) => { const url = new URL(String(input)), original = await f.options.fetcher(input, init), long = url.searchParams.has("fb_exchange_token"), inspected = url.searchParams.get("input_token") || "";
    if (url.pathname.endsWith("/oauth/access_token") && !long) exchangeRedirects.push(url.searchParams.get("redirect_uri") || "");
    if (url.pathname.endsWith("/oauth/access_token") && long && mode.startsWith("long-expiry-")) { const body = await original.json(); if (mode === "long-expiry-missing") delete body.expires_in; else body.expires_in = mode === "long-expiry-null" ? null : mode === "long-expiry-zero" ? 0 : "5184000"; return new Response(JSON.stringify(body), { headers: original.headers }); }
    if (url.pathname.endsWith("/debug_token")) { const body = await original.json();
      if (mode === "short-page" && inspected.startsWith("synthetic-short-user-")) body.data.type = "PAGE";
      if (mode === "long-page" && inspected.startsWith("synthetic-long-user-")) body.data.type = "PAGE";
      if (mode === "long-subject" && inspected.startsWith("synthetic-long-user-")) body.data.user_id = "888";
      if (mode === "user-partial" && inspected.startsWith("synthetic-long-user-")) body.data.scopes = body.data.scopes.filter((scope: string) => scope !== "instagram_manage_insights");
      if (selecting && inspected.startsWith("synthetic-long-user-")) {
        if (["selection-expiry", "selection-data-expiry"].includes(mode)) { inspectedDeadline = f.now + 1000; body.data[mode === "selection-expiry" ? "expires_at" : "data_access_expires_at"] = Math.floor(inspectedDeadline / 1000); }
        if (mode === "selection-narrow") { body.data.expires_at = Math.floor((f.now + 60000) / 1000); body.data.data_access_expires_at = Math.floor((f.now + 90000) / 1000); body.data.scopes = body.data.scopes.filter((scope: string) => scope !== "instagram_manage_insights"); inspectedDeadline = body.data.expires_at * 1000; }
      }
      return new Response(JSON.stringify(body), { headers: original.headers });
    }
    if (selecting && url.pathname === "/v27.0/666" && ["selection-expiry", "selection-data-expiry"].includes(mode)) f.now += 2000;
    return original;
  };
  const options = { ...f.options, fetcher, onVerifiedPrivateMutation: () => { hookCalls++; } }, base = createNativeMetaFoundation({ ...options, runtime: options, instagramRuntime: options }), service = base.instagram!, pages = base.pages!;
  cleanups.push(async () => { await service.close(); await pages.close(); await f.service.close(); await f.facebook.close(); });
  const key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(f.encryption.secret).digest();
  async function document() { const envelope = JSON.parse(await readFile(base.storagePath, "utf8")), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, envelope.revision, f.encryption.keyId]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString()) as NativeMetaDocument; }
  async function seed(value: NativeMetaDocument) { const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, value.revision, f.encryption.keyId]))); const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value))), cipher.final()]); await writeFile(base.storagePath, JSON.stringify({ version: 1, appId: f.appId, revision: value.revision, keyId: f.encryption.keyId, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") })); }
  const configure = () => pages.configure(f.actor, { expectedConfigRevision: 0, application: { appId: f.appId, appSecret: f.appSecret, webhookVerifyToken: f.verifyToken, graphVersion: "v27.0", enabled: true, features: { comments: true, analytics: true, liveUpdates: false }, instagramFeatures: f.features } });
  async function start() { const index = await service.list(f.actor); return service.start(f.actor, { appKey: index.apps[0]!.appKey, intent: "connect", expectedConnectionVersion: 0, features: f.features, autoSync: { enabled: false }, shareWithWorkspace: false }); }
  async function complete() { const attempt = await start(), result = await service.complete(f.actor, { attemptId: attempt.attemptId, attemptVersion: 1, state: attempt.state, code: "synthetic-code" }); return { attempt, result }; }
  return { f, base, service, pages, options, configure, start, complete, document, seed, exchangeRedirects, get mode() { return mode; }, set mode(value: string) { mode = value; }, set selecting(value: boolean) { selecting = value; }, get inspectedDeadline() { return inspectedDeadline; }, get hookCalls() { return hookCalls; } };
}
try {
  for (const mode of ["selection-expiry", "selection-data-expiry"]) {
    const c = await setup(mode); await c.configure(); const started = await c.complete(); c.mode = mode; c.selecting = true;
    await assert.rejects(c.service.select(c.f.actor, started.attempt.attemptId, { attemptVersion: 1, selectionKey: started.result.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 }), { code: "META_PROOF_REQUIRED" }); checks++;
    check(c.inspectedDeadline < c.f.now, "Freshly inspected User deadline actually elapsed during final identity response"); equal((await c.service.list(c.f.actor)).records, [], "An elapsed fresh token or data-access expiry cannot publish connected identity"); equal((await c.document()).instagram.records, [], "Expired selection never installs a credential in encrypted custody");
  }
  {
    const c = await setup("selection-narrow"); await c.configure(); const started = await c.complete(); c.mode = "selection-narrow"; c.selecting = true;
    const installed = await c.service.select(c.f.actor, started.attempt.attemptId, { attemptVersion: 1, selectionKey: started.result.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 }), doc = await c.document(), row = doc.instagram.records[0]!, grant = doc.grants.find(grant => grant.id === row.grantId)!;
    equal(row.credential.expiresAt, c.inspectedDeadline, "Fresh source token expiry narrowing is persisted"); equal(row.credential.dataAccessExpiresAt, c.inspectedDeadline + 30000, "Fresh data-access expiry narrowing is independently persisted"); equal(Date.parse(installed.record!.verificationDeadlineAt!), c.inspectedDeadline, "Installed read deadline cannot exceed fresh User expiry");
    check(!row.features.analytics && row.features.comments && row.features.media, "Current User scopes independently narrow installed capabilities"); check(!grant.scopes.includes("instagram_manage_insights"), "Page-token permissions cannot restore a withheld User scope");
    equal(row.credential.purpose.tokenDigest, sha(row.credential.accessToken), "Credential purpose uses raw SHA256 bytes of the actual long-lived token"); equal(row.credential.purpose.authorizationId, grant.authorizationId, "Credential nonce matches the actual consumed authorization"); check(row.credential.purpose.longLivedExchange && row.credential.purpose.tokenType === "USER" && row.credential.accessToken.startsWith("synthetic-long-user-"), "Only actual original long-lived USER exchange establishes credential purpose");
    const before = c.f.calls; c.f.now = c.inspectedDeadline; equal((await c.service.list(c.f.actor)).records[0]?.displayName, null, "Identity disappears exactly at the narrowed deadline"); equal(c.f.calls, before, "Expiry reads never obtain a replacement grant");
  }
  for (const mode of ["short-page", "long-page", "long-subject", "long-expiry-missing", "long-expiry-null", "long-expiry-zero", "long-expiry-string"]) {
    const c = await setup(mode); await c.configure(); c.mode = mode; const attempt = await c.start(); await assert.rejects(c.service.complete(c.f.actor, { attemptId: attempt.attemptId, attemptVersion: 1, state: attempt.state, code: "synthetic-code" }), { code: mode.startsWith("long-expiry-") ? "META_RESPONSE" : "META_AUTH_REQUIRED" }); checks++;
    const doc = await c.document(); equal(doc.instagram.records, [], "Invalid token type, principal or finite lifetime never installs a credential"); check(doc.instagram.attempts.every(attempt => attempt.candidate === null), "Rejected exchange leaves no retained token candidate");
  }
  {
    const c = await setup("namespace"); await c.configure(); const ig = await c.start(), fbIndex = await c.pages.list(c.f.actor), fb = await c.pages.start(c.f.actor, { appKey: fbIndex.apps[0]!.appKey, intent: "connect", expectedConnectionVersion: 0, features: { comments: true, analytics: true, liveUpdates: false }, autoSync: { enabled: false }, shareWithWorkspace: false });
    equal(new URL(ig.authorizationUrl).searchParams.get("redirect_uri"), "https://app.phantomforce.online/app/instagram-callback.html", "Instagram attempt binds its exact dedicated redirect"); equal(new URL(fb.authorizationUrl).searchParams.get("redirect_uri"), "https://app.phantomforce.online/app/meta-callback.html", "Facebook keeps its original redirect");
    const before = c.f.calls, bytes = await readFile(c.base.storagePath, "utf8");
    await assert.rejects(c.service.complete(c.f.actor, { attemptId: fb.attemptId, attemptVersion: 1, state: fb.state, code: "synthetic-code" }), { code: "META_CONFLICT" }); checks++;
    await assert.rejects(c.pages.complete(c.f.actor, { attemptId: ig.attemptId, attemptVersion: 1, state: ig.state, code: "synthetic-code" }), { code: "META_CONFLICT" }); checks++;
    equal(c.f.calls, before, "Cross-namespace completion fails before code exchange"); equal(await readFile(c.base.storagePath, "utf8"), bytes, "Cross-namespace rejection preserves both pending attempts");
    await assert.rejects(c.service.recover(c.f.actor, fb.attemptId, { attemptVersion: 1 }), { code: "META_CONFLICT" }); checks++;
    await assert.rejects(c.pages.recover(c.f.actor, ig.attemptId, { attemptVersion: 1 }), { code: "META_CONFLICT" }); checks++;
    equal(await readFile(c.base.storagePath, "utf8"), bytes, "Cross-namespace recovery cannot remove another runtime's pending attempt");
    await c.service.complete(c.f.actor, { attemptId: ig.attemptId, attemptVersion: 1, state: ig.state, code: "synthetic-code" }); equal(c.exchangeRedirects.at(-1), "https://app.phantomforce.online/app/instagram-callback.html", "Actual code exchange reuses captured per-attempt redirect");
    const consumed = await c.base.consumeAuthorization(c.f.actor, fb.state);
    await assert.rejects(c.base.exchangeAuthorization(c.f.actor, {} as ConsumedNativeMetaAuthorization, "synthetic-code", { fetcher: c.f.options.fetcher }), { code: "META_PROOF_REQUIRED" }); checks++;
    await assert.rejects(c.base.verifySelection(c.f.actor, {} as VerifiedNativeMetaAuthorization, [{ kind: "instagram_professional", id: "666" }], { fetcher: c.f.options.fetcher }), { code: "META_PROOF_REQUIRED" }); checks++;
    check(consumed && typeof consumed === "object", "Positive consumed reference came from actual one-time durable state");
  }
  {
    const c = await setup("candidate-restart"); await c.configure(); const started = await c.complete(), beforeCodeExchanges = c.exchangeRedirects.length;
    const restored = createNativeMetaFoundation({ ...c.options, runtime: c.options, instagramRuntime: c.options }); cleanups.push(async () => { await restored.instagram!.close(); await restored.pages!.close(); });
    const installed = await restored.instagram!.select(c.f.actor, started.attempt.attemptId, { attemptVersion: 1, selectionKey: started.result.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 });
    check(installed.record?.state === "connected", "Cold recovery verifies its actual authenticated purpose-bound original User token"); equal(c.exchangeRedirects.length, beforeCodeExchanges, "Cold candidate recovery never re-exchanges the authorization code");
  }
  {
    const c = await setup("shared-config");
    const facebookFeatures = { comments: true, analytics: true, liveUpdates: false };
    await c.pages.configure(c.f.actor, { expectedConfigRevision: 0, application: { appId: c.f.appId, appSecret: c.f.appSecret, webhookVerifyToken: c.f.verifyToken, graphVersion: "v27.0", enabled: true, features: facebookFeatures } });
    equal((await c.pages.configuration(c.f.actor)).instagramFeatures, { comments: false, media: false, analytics: false, liveUpdates: false }, "New Instagram feature flags default off"); equal((await c.service.list(c.f.actor)).apps, [], "Default-off app cannot offer Instagram authorization");
    const index = await c.pages.list(c.f.actor), started = await c.pages.start(c.f.actor, { appKey: index.apps[0]!.appKey, intent: "connect", expectedConnectionVersion: 0, features: facebookFeatures, autoSync: { enabled: false }, shareWithWorkspace: false }), completed = await c.pages.complete(c.f.actor, { attemptId: started.attemptId, attemptVersion: 1, state: started.state, code: "synthetic-code" }), installed = await c.pages.select(c.f.actor, started.attemptId, { attemptVersion: 1, selectionKey: completed.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 });
    check(installed.record?.state === "connected", "Actual original Facebook grant is installed before Instagram configuration"); const before = await c.document(), calls = c.f.calls;
    await c.pages.configure(c.f.actor, { expectedConfigRevision: 1, application: { appId: c.f.appId, graphVersion: "v27.0", enabled: true, features: facebookFeatures, instagramFeatures: c.f.features } });
    equal((await c.document()).grants, before.grants, "Enabling Instagram preserves original Facebook grant tokens, capabilities, nonce and deadlines exactly"); equal((await c.pages.list(c.f.actor)).records[0]?.state, "connected", "Shared app change preserves active Facebook eligibility");
    await c.pages.configure(c.f.actor, { expectedConfigRevision: 2, application: { appId: c.f.appId, graphVersion: "v27.0", enabled: true, features: facebookFeatures } });
    equal((await c.pages.configuration(c.f.actor)).instagramFeatures, c.f.features, "Omitted Instagram flags preserve the accepted configuration");
    await c.pages.configure(c.f.actor, { expectedConfigRevision: 3, application: { appId: c.f.appId, graphVersion: "v27.0", enabled: false, features: facebookFeatures } });
    equal((await c.pages.list(c.f.actor)).records[0]?.displayName, null, "Shared explicit app disable hides existing private identity");
    await c.pages.configure(c.f.actor, { expectedConfigRevision: 4, application: { appId: c.f.appId, graphVersion: "v27.0", enabled: true, features: facebookFeatures } });
    equal((await c.pages.configuration(c.f.actor)).instagramFeatures, c.f.features, "Reenable does not reset Instagram options"); equal((await c.document()).grants, before.grants, "Disable/reenable does not broaden or revoke original grants"); equal(c.f.calls, calls, "Configuration and cached views make no provider calls");
  }
  {
    const c = await setup("signed-authority"); await c.configure(); const started = await c.complete(), bytes = await readFile(c.base.storagePath, "utf8"), payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "777", issued_at: Math.floor(c.f.now / 1000) })).toString("base64url"), signature = createHmac("sha256", c.f.appSecret).update(payload, "ascii").digest("base64url");
    await assert.rejects(c.pages.acceptDeauthorization({ signedRequest: "A".repeat(43) + "." + payload }), { code: "META_PROOF_REQUIRED" }); checks++;
    equal(c.hookCalls, 0, "Unverified signed callback cannot invoke the cross-runtime private mutation hook"); equal(await readFile(c.base.storagePath, "utf8"), bytes, "Unverified callback preserves pending credentials and durable bytes");
    const accepted = await c.pages.acceptDeauthorization({ signedRequest: signature + "." + payload }); check(accepted.accepted, "Actual current-secret callback durably accepts cleanup"); equal(c.hookCalls, 1, "Only verified callback invokes the shared invalidation hook");
    equal((await c.document()).instagram.attempts, [], "Verified ASID cleanup removes its actual candidate and original User-token copy");
    const before = c.f.calls; await assert.rejects(c.service.select(c.f.actor, started.attempt.attemptId, { attemptVersion: 1, selectionKey: started.result.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 }), { code: "META_CONFLICT" }); checks++; equal(c.f.calls, before, "Invalidated private source evidence cannot trigger provider work after cleanup");
  }
  {
    const actor = { actorId: "synthetic-controller-owner", sessionId: "synthetic-controller-session-123456789", tenantId: "synthetic-controller-workspace" }, now = Date.parse("2026-11-30T12:00:00Z"); let providerCalls = 0;
    const controller = await createNativeMetaController({ env: { PHANTOMFORCE_META_DATA_DIR: join(temporary, "controller"), PHANTOMFORCE_META_VAULT_SECRET: "synthetic-controller-encryption-secret-012345678901", PHANTOMFORCE_NATIVE_META_MAINTENANCE_READY: "true", PHANTOMFORCE_NATIVE_META_MAINTENANCE_GENERATION: randomBytes(32).toString("base64url") }, now: () => now, log: { warn() {} }, categories: async () => [{ id: "general", name: "General" }], fetcher: (async () => { providerCalls++; throw Error("Provider forbidden"); }) as typeof fetch,
      authority: { loadLogin: async () => ({ userId: actor.actorId, expiresAt: new Date(now + 60000), revokedAt: null, isPlatformOwner: true, memberships: [{ orgId: actor.tenantId, role: "owner" }] }), loadMemberships: async () => [{ role: "owner" }] } }); cleanups.push(() => controller.close());
    const input = { application: { appId: "123456", appSecret: "synthetic-controller-app-secret", webhookVerifyToken: "V".repeat(43), graphVersion: "v27.0" as const, enabled: true, features: { comments: true, analytics: true, liveUpdates: false } } };
    const configured = await controller.configure(actor, { ...input, expectedConfigRevision: 0 }); equal(configured.instagramFeatures, { comments: false, media: false, analytics: false, liveUpdates: false }, "Actual controller defaults Instagram off"); check(controller.service() && controller.instagramService(), "Controller constructs both runtimes over the same authenticated app");
    await controller.configure(actor, { application: { ...input.application, instagramFeatures: { comments: true, media: true, analytics: true, liveUpdates: false } }, expectedConfigRevision: 1 });
    const preserved = await controller.configure(actor, { ...input, expectedConfigRevision: 2 }); check(preserved.instagramFeatures?.media && preserved.instagramFeatures.comments && preserved.instagramFeatures.analytics, "Controller omission preserves accepted Instagram settings"); equal(providerCalls, 0, "Controller setup does not fabricate provider grant or perform authorization");
  }
  {
    const c = await setup("purpose-validation"); await c.configure(); const started = await c.complete(), selected = await c.service.select(c.f.actor, started.attempt.attemptId, { attemptVersion: 1, selectionKey: started.result.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 }); check(selected.record, "Positive installed source exists for authenticated corruption boundaries"); const original = await c.document();
    for (const mutate of [(doc: NativeMetaDocument) => doc.instagram.records[0]!.credential.purpose.tokenDigest = sha(JSON.stringify(doc.instagram.records[0]!.credential.accessToken)), (doc: NativeMetaDocument) => doc.instagram.records[0]!.credential.purpose.authorizationId = "N".repeat(43), (doc: NativeMetaDocument) => doc.instagram.records[0]!.credential.expiresAt = null]) {
      const changed = structuredClone(original); mutate(changed); await c.seed(changed); const bytes = await readFile(c.base.storagePath, "utf8"), before = c.f.calls;
      await assert.rejects(c.base.inspectApplicationMetadata(), { code: "META_STORAGE" }); checks++; equal(await readFile(c.base.storagePath, "utf8"), bytes, "Semantically corrupt authenticated credential is preserved for repair"); equal(c.f.calls, before, "Corrupt purpose, nonce or infinite lifetime never triggers provider recovery");
    }
    await c.seed(original);
  }
  console.log(`PASS native Instagram foundation: ${checks} actual encrypted source-purpose/namespace/expiry checks; synthetic provider only.`);
} finally { for (const close of cleanups.reverse()) await close(); const target = resolve(temporary); assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.split(sep).at(-1)!.startsWith("pf-instagram-foundation-")); await rm(target, { recursive: true, force: true }); }
