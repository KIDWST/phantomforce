import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeMetaFoundation, type NativeMetaApplication } from "../src/connectors/native-meta-foundation.js";
import { nativeMetaAppGatePath } from "../src/connectors/native-meta-app-gate.js";

// Actual encrypted app custody and exact OS lock-release seams. Every Meta
// request is synthetic; no live app, token, user or configuration is inspected.
const root = await mkdtemp(join(tmpdir(), "pf-meta-return-authority-")), NOW = Date.parse("2026-11-29T22:00:00Z"), appId = "123456789";
let clock = NOW, workspace = true, owner = true, checks = 0, releaseHook: (() => void) | null = null, remainingReleases = 0;
const actor = { actorId: "fixture-owner", sessionId: "fixture-current-session-123456789", tenantId: "hot-flash-docs" };
const application: NativeMetaApplication = { appId, appSecret: "fixture-meta-app-private", authModel: "facebook_page_linked", configId: null,
  graphVersion: "v27.0", redirectUri: "https://app.example.test/callback", enabled: true, permittedFeatures: ["facebook.comments.read"] };
const store = createNativeMetaFoundation({ root, appId, encryption: { secret: "fixture-private-master-for-meta-test-123456789", keyId: "fixture-key" }, now: () => clock,
  authorizePlatformOwner: async () => owner, authorizeWorkspace: async () => workspace });
const lockPath = nativeMetaAppGatePath(root, appId), originalUnlink = fs.unlink;
fs.unlink = (async (...args: Parameters<typeof fs.unlink>) => { const result = await originalUnlink(...args);
  if (String(args[0]) === lockPath && releaseHook && --remainingReleases === 0) { const action = releaseHook; releaseHook = null; action(); } return result;
}) as typeof fs.unlink; syncBuiltinESMExports();
const arm = (action: () => void, count = 1) => { remainingReleases = count; releaseHook = action; };
const equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code && !String((error as Error).message).includes("fixture-meta")); checks++; }
function provider(pageId = "200") {
  const userToken = "fixture-meta-user-private", pageToken = "fixture-meta-page-private-" + pageId;
  const fetcher = (async (raw, init) => { const url = new URL(String(raw)), bearer = new Headers(init?.headers).get("authorization") || ""; let payload: unknown;
    if (url.pathname.endsWith("/oauth/access_token")) payload = { access_token: userToken };
    else if (url.pathname.endsWith("/debug_token")) payload = { data: { app_id: appId, is_valid: true, user_id: "111", expires_at: 0, data_access_expires_at: 0,
      scopes: ["pages_show_list", "pages_read_engagement", "pages_read_user_content"], ...(url.searchParams.get("input_token") === pageToken ? { profile_id: pageId } : {}) } };
    else if (url.pathname.endsWith("/me/accounts")) payload = { data: [{ id: pageId, name: "Private synthetic Page", access_token: pageToken, tasks: ["MODERATE"] }] };
    else if (url.pathname.endsWith("/me")) payload = { id: bearer === "Bearer " + pageToken ? pageId : "111", name: "Private synthetic Page" };
    else throw new Error("Unexpected synthetic endpoint");
    const response = new Response(JSON.stringify(payload)); Object.defineProperty(response, "url", { value: url.href }); return response;
  }) as typeof fetch; return { fetcher };
}
async function consumed() { const start = await store.startAuthorization(actor, ["facebook.comments.read"]); return store.consumeAuthorization(actor, new URL(start.authorizationUrl).searchParams.get("state")!); }
async function proof(pageId = "200") { const mock = provider(pageId), reference = await consumed(), exchanged = await store.exchangeAuthorization(actor, reference, "fixture-code", mock), selection = await store.verifySelection(actor, exchanged.authorization, [{ kind: "facebook_page", id: pageId }], mock); return { selection, mock, exchanged }; }
try {
  await store.configure(actor, { expectedConfigRevision: 0, application });
  const first = await proof(), installed = await store.installSelection(actor, first.selection, { expectedAttemptVersion: 1 }), binding = installed.bindings[0]!;
  arm(() => { workspace = false; }); await rejects(store.status(actor), "META_AUTHORITY"); workspace = true;
  arm(() => { workspace = false; }); await rejects(store.loadVerifiedGrant(actor, binding.bindingId, "facebook.comments.read"), "META_AUTHORITY"); workspace = true;
  arm(() => { owner = false; }); await rejects(store.configurationStatus(actor), "META_AUTHORITY"); owner = true;
  const pendingExchange = await consumed(); arm(() => { workspace = false; }, 2);
  await rejects(store.exchangeAuthorization(actor, pendingExchange, "fixture-code", provider()), "META_AUTHORITY"); workspace = true;
  const second = await proof("300"); arm(() => { workspace = false; });
  await rejects(store.installSelection(actor, second.selection, { expectedAttemptVersion: 1 }), "META_AUTHORITY"); workspace = true;
  equal((await store.installSelection(actor, second.selection, { expectedAttemptVersion: 1 })).repeated, true, "Late lost authority returns no private receipt, while exact committed retry remains idempotent");
  equal((await store.status(actor)).bindings.length, 2, "Lost return authority never duplicates the committed grant");
  const expiredExchange = await consumed(); arm(() => { clock += 300_000; }, 2);
  await rejects(store.exchangeAuthorization(actor, expiredExchange, "fixture-code", provider()), "META_PROOF_REQUIRED"); clock = NOW;
  arm(() => { clock += 29 * 86400_000; }); const expiredStatus = await store.status(actor);
  equal([expiredStatus.bindings.length, expiredStatus.maintenanceRequired], [0, true], "A deadline crossed during gate release cannot expose expired private identifiers"); clock = NOW;
  arm(() => { clock += 29 * 86400_000; }); await rejects(store.loadVerifiedGrant(actor, binding.bindingId, "facebook.comments.read"), "META_CONFLICT");
  equal(releaseHook, null, "Every adverse condition occurred at the actual exact lock release");
  console.log(`Native Meta return authority: ${checks} actual gate-release/expiry checks passed; synthetic provider only.`);
} finally { fs.unlink = originalUnlink; syncBuiltinESMExports(); await rm(root, { recursive: true, force: true }); }
