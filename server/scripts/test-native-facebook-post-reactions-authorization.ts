/** Actual encrypted runtime, legacy app catalog and partial consent; synthetic Meta only. */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeMetaFoundation, type NativeMetaApplication } from "../src/connectors/native-meta-foundation.js";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";

let checks = 0; const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; };
const root = await mkdtemp(join(tmpdir(), "pf-meta-post-consent-")), f = nativeFacebookPagesFixture(root);
const foundation = createNativeMetaFoundation({ root, appId: f.appId, encryption: f.encryption, now: f.options.now,
  authorizePlatformOwner: f.options.authorizePlatformOwner, authorizeWorkspace: f.options.authorizeWorkspace, runtime: f.options });
await f.configure();
const legacyApp: NativeMetaApplication = { appId: f.appId, appSecret: f.appSecret, authModel: "facebook_page_linked", configId: null,
  graphVersion: "v27.0", redirectUri: f.options.publicOrigin + "/app/meta-callback.html", enabled: true,
  permittedFeatures: ["facebook.comments.read", "facebook.insights.read", "facebook.reviews.read"] };
// The real owner API writes a valid old catalog while retaining the native
// encrypted analytics group. No ciphertext is edited or bypassed by the fixture.
await foundation.configure(f.actor, { expectedConfigRevision: 1, application: legacyApp });
const legacy = await f.connect(f.actor, { comments: true, analytics: false, liveUpdates: false });
const oldStatus = await foundation.status(f.actor), old = oldStatus.bindings.find(row => row.recordId === legacy.record.recordId)!;
check(old.capabilities.includes("facebook.comments.read") && !old.capabilities.includes("facebook.post_reactions.read"), "An existing grant retains its original explicit capabilities");
await assert.rejects(foundation.startAuthorization(f.actor, ["facebook.insights.read", "facebook.post_reactions.read"]), { code: "META_CONFIGURATION" }); checks++;
await assert.rejects(foundation.startAuthorization(f.actor, ["facebook.post_reactions.read"], { receivePostReactions: true }), { code: "META_CONFIGURATION" }); checks++;
const explicit = await foundation.startAuthorization(f.actor, ["facebook.insights.read", "facebook.post_reactions.read"], { receivePostReactions: true });
const url = new URL(explicit.authorizationUrl), scopes = new Set(url.searchParams.get("scope")!.split(","));
check(scopes.has("pages_read_engagement") && scopes.has("pages_read_user_content") && scopes.has("read_insights") && scopes.has("pages_show_list"), "New explicit analytics consent requests the exact separate feed and Insights scopes");
check(!scopes.has("pages_manage_metadata"), "Post snapshots do not silently request webhook management");
f.mode = "no-analytics-scope";
const consumed = await foundation.consumeAuthorization(f.actor, url.searchParams.get("state")!);
const authorization = await foundation.exchangeAuthorization(f.actor, consumed, "fixture-code", { fetcher: f.options.fetcher });
check(authorization.assets[0].capabilities.includes("facebook.post_reactions.read") && !authorization.assets[0].capabilities.includes("facebook.insights.read"), "Partial consent proves reactions independently while Insights remains ungranted");
await foundation.verifySelection(f.actor, authorization.authorization, [{ kind: "facebook_page", id: "555" }], { fetcher: f.options.fetcher }); checks++;
const peer = await f.connect(f.peer, { comments: false, analytics: true, liveUpdates: false });
check(peer.record.state === "connected", "The actual runtime can install a reactions-only Page after Insights is withheld");
const peerStatus = await foundation.status(f.peer), peerBinding = peerStatus.bindings.find(row => row.recordId === peer.record.recordId)!;
check(peerBinding.capabilities.includes("facebook.post_reactions.read") && !peerBinding.capabilities.includes("facebook.insights.read"), "Installed encrypted binding has the actual distinct reaction capability");
const beforeGet = f.calls, saved = await f.service.postReactions(f.peer, peer.record.recordId, { expectedConnectionVersion: peer.record.version });
check(saved.posts.length === 0 && f.calls === beforeGet, "Initial saved-post GET performs no provider work and invents no observations");
const after = await foundation.status(f.actor), original = after.bindings.find(row => row.bindingId === old.bindingId)!;
check(JSON.stringify(original.capabilities) === JSON.stringify(old.capabilities), "New consent in another workspace never relabels the old binding");
const configuration = await foundation.configurationStatus(f.actor);
check(!configuration.permittedFeatures?.includes("facebook.post_reactions.read"), "Explicit legacy derivation does not silently rewrite the app catalog");
const coldRoot = await mkdtemp(join(tmpdir(), "pf-meta-post-cold-"));
const cold = createNativeMetaFoundation({ root: coldRoot, appId: f.appId, encryption: f.encryption, now: f.options.now,
  authorizePlatformOwner: () => true, authorizeWorkspace: () => true });
await cold.configure(f.actor, { expectedConfigRevision: 0, application: legacyApp });
await assert.rejects(cold.startAuthorization(f.actor, ["facebook.insights.read", "facebook.post_reactions.read"], { receivePostReactions: true }), { code: "META_CONFIGURATION" }); checks++;
check(f.requests.every(row => !row.path.includes("instagram") && !row.path.includes("/likes")), "Fresh consent cannot borrow another integration or deprecated edge");
console.log(`PASS native Facebook post reaction authorization: ${checks} actual encrypted partial-consent/legacy-catalog checks; synthetic provider only.`);
