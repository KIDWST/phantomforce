/** Actual routes, one-use OAuth, encrypted custody, history and frontend DTO
 * normalization. Every account/provider response is synthetic; no network. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import Fastify from "fastify";
import { initializeSocialConnectionStore, closeSocialConnectionStore, getStoredSocialConnection, listStoredSocialAccounts, prepareSocialConnectionReadFence } from "../src/connectors/social-connection-store.js";
import { legacySocialPrivateRoots, LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { createLegacySocialAuthority } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialService } from "../src/connectors/legacy-social-service.js";
import { registerLegacySocialRoutes } from "../src/connectors/legacy-social-routes.js";
import { getLegacySocialApplicationSnapshot, type SocialAnalyticsPlatform } from "../src/connectors/social-analytics-connector.js";
import type { AccessSession } from "../src/access/session.js";

const { socialConnectorsFromResponse, socialAccountConnectorsFromResponse } = await import(new URL("../../app/js/social-connection-state.js", import.meta.url).href);
const { createGenericSocialOAuthClient } = await import(new URL("../../app/js/social-oauth-client.js", import.meta.url).href);
const root = await mkdtemp(join(tmpdir(), "pf-generic-social-accounts-")), tenant = "hot-flash-docs", peer = "gridiron-queens", origin = "https://app.phantomforce.online", prefix = "/phantom-ai/ops/social-oauth", analytics = "/phantom-ai/ops/social-analytics";
const master = "fixture-generic-multi-account-custody-" + "K".repeat(48), env = { PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(root, "private"), PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "old"), PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: master }, roots = legacySocialPrivateRoots(env);
const environment: Record<string, string> = { SOCIAL_OAUTH_REDIRECT_URI: origin + "/app/social-callback.html", LINKEDIN_API_VERSION: "202609", PHANTOMFORCE_SOCIAL_ANALYTICS_HISTORY_DIR: join(root, "history") };
for (const [platform, clientKey] of [["tiktok", "TIKTOK_CLIENT_KEY"], ["x", "X_CLIENT_ID"], ["linkedin", "LINKEDIN_CLIENT_ID"], ["pinterest", "PINTEREST_CLIENT_ID"]]) {
  environment[clientKey] = "fixture-app-" + platform; environment[platform.toUpperCase() + "_CLIENT_SECRET"] = "fixture-secret-" + platform;
  environment[platform.toUpperCase() + "_OAUTH_REDIRECT_URI"] = environment.SOCIAL_OAUTH_REDIRECT_URI;
}
const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]])); Object.assign(process.env, environment);
const actualNow=Date.now;let timeOffset=0;Date.now=()=>actualNow()+timeOffset;
await initializeSocialConnectionStore({ env });
const app = Fastify({ logger: false }), random = () => randomBytes(32).toString("base64url");
const sessionId = "fixture-original-login-123456", otherSession = "fixture-other-login-123456", userId = "fixture-owner";
let role = "owner", loginValid = true, checks = 0, rejectLinkedIn = false, authorityHold:ReturnType<typeof hold>|undefined,authorityHops=1;
const providerCalls: Array<{ url: string; token: string }> = [], accounts = new Map<string, { platform: string; resource: string }>();
let holdRead: { resource: string; entered: () => void; wait: Promise<void> } | undefined, sendHold: { entered: () => void; wait: Promise<void>; url?: string } | undefined;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (actual: unknown, expected: unknown, label: string) => { assert.deepEqual(actual, expected, label); checks++; };
function hold() { let entered!: () => void, resume!: () => void; const reached = new Promise<void>(resolve => entered = resolve), wait = new Promise<void>(resolve => resume = resolve); return { entered, resume, reached, wait }; }
const authority = createLegacySocialAuthority({ loadLogin: async id => {if(authorityHold&&--authorityHops<=0){const held=authorityHold;authorityHold=undefined;authorityHops=1;held.entered();await held.wait;}return loginValid && [sessionId, otherSession].includes(id) ? { id, userId, expiresAt: new Date(Date.now() + 3600000), revokedAt: null, isPlatformOwner: false,
  memberships: [{ orgId: tenant, role }, { orgId: peer, role }] } : null;} });
const providerFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input)), token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /u, "") || ""; providerCalls.push({ url: url.href, token });
  if (/\/oauth2?\/token\/?$|\/accessToken$/u.test(url.pathname)) {
    const form = new URLSearchParams(String(init?.body)), [platform, resource] = String(form.get("code")).split(":");
    const access = "fixture-access|" + platform + "|" + resource; accounts.set(access, { platform, resource });
    const scope = platform === "tiktok" ? "user.info.basic,user.info.profile,user.info.stats,video.list" : platform === "x" ? "users.read tweet.read offline.access" : platform === "pinterest" ? "user_accounts:read boards:read pins:read" : "openid profile r_organization_social rw_organization_admin";
    return Response.json({ access_token: access, refresh_token: "fixture-refresh|" + platform + "|" + resource, token_type: "Bearer", open_id: resource, expires_in: 3600, refresh_expires_in: 7200, scope });
  }
  const source = accounts.get(token); if (!source) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (holdRead && source.resource === holdRead.resource && (url.pathname.includes("users/me") || url.pathname.includes("user/info"))) { const held = holdRead; holdRead = undefined; held.entered(); await held.wait; }
  if (url.pathname === "/v2/user/info/") return Response.json({ error: { code: "ok" }, data: { user: { open_id: source.resource, display_name: "Fixture " + source.resource, username: "fixture-" + source.resource, follower_count: 21, likes_count: 10, video_count: 0 } } });
  if (url.pathname === "/v2/video/list/") return Response.json({ error: { code: "ok" }, data: { videos: [] } });
  if (url.pathname === "/2/users/me") return Response.json({ data: { id: source.resource, name: "Fixture " + source.resource, username: "fixture-" + source.resource, public_metrics: { followers_count: 42, tweet_count: 3 } } });
  if (url.pathname === "/v5/user_account") return Response.json({ id: source.resource, username: "fixture-" + source.resource, business_name: "Fixture Pinterest", follower_count: 9, pin_count: 2 });
  if (url.pathname === "/rest/organizationAcls") return Response.json({ elements: rejectLinkedIn ? [] : ["123", "456"].map(id => ({ organization: "urn:li:organization:" + id, role: "ADMINISTRATOR", state: "APPROVED" })), paging: { count: 25, start: 0, links: [] } });
  if (url.pathname === "/rest/organizations") return Response.json({ results: { "123": { id: 123, localizedName: "First organization" }, "456": { id: 456, localizedName: "Second organization" } }, statuses: { "123": 200, "456": 200 }, errors: {} });
  if (url.pathname === "/rest/organizationalEntityFollowerStatistics") return Response.json({ elements: [{ followerCounts: { totalFollowerCounts: 17 } }] });
  throw new Error("Unexpected synthetic provider endpoint " + url.pathname);
};
const service = createLegacySocialService({ authority, fetcher: providerFetch });
app.addHook("onSend", async (request, _reply, payload) => { if (sendHold && request.url === (sendHold.url || analytics + "/status")) { const held = sendHold; sendHold = undefined; held.entered(); await held.wait; } return payload; });
registerLegacySocialRoutes(app, { service, authorize: (request, reply) => {
  const id = request.headers["x-phantomforce-session"]; if (request.headers.authorization !== "Bearer fixture-login" || typeof id !== "string") { reply.code(401).send({ ok: false }); return; }
  return { id: "db:" + id, authSessionId: id, userId, label: "Synthetic owner", role: "client", canManageAccess: false, orgId: tenant, orgRole: role,
    memberships: [{ orgId: tenant, orgName: "Fixture", role }, { orgId: peer, orgName: "Peer fixture", role }] } as AccessSession;
} });
const headers = (scope = tenant, login = sessionId) => ({ authorization: "Bearer fixture-login", "x-phantomforce-session": login, "x-phantomforce-business": scope, origin, "content-type": "application/json", "sec-fetch-site": "same-origin" });
const request = (url: string, payload?: object, scope = tenant, login = sessionId) => app.inject({ method: payload ? "POST" : "GET", url, headers: headers(scope, login), ...(payload ? { payload } : {}) });
async function start(platform: SocialAnalyticsPlatform, fields: object = {}, scope = tenant) {
  const result = await request(prefix + "/start", { platform, intent: "add", requestId: random(), ...fields }, scope); equal(result.statusCode, 200, "Actual OAuth start succeeds"); return result.json();
}
async function complete(platform: SocialAnalyticsPlatform, oauth: any, resource: string, scope = tenant) {
  const result = await request(prefix + "/complete", { attemptId: oauth.attemptId, attemptVersion: 1, state: oauth.state, code: platform + ":" + resource }, scope); return result;
}
async function install(platform: SocialAnalyticsPlatform, resource: string, scope = tenant) {
  const begun = await start(platform, {}, scope), result = await complete(platform, begun.oauth, resource, scope); equal(result.statusCode, 200, "Actual exchanged account is saved"); return result.json().attempt.connectionId as string;
}
const target = (platform: SocialAnalyticsPlatform, connectionId: string, scope = tenant) => ({ platform, connectionId, expectedRevision: getStoredSocialConnection(platform, scope, connectionId)!.revision });
async function rewriteSynthetic(mutator: (document: any) => void) {
  const storage = createLegacySocialStorage({ path: roots.store, secret: master, keyId: "social-v1" }), document = structuredClone(storage.read()!); mutator(document); document.revision++;
  const iv = randomBytes(12), key = createHash("sha256").update("phantomforce.legacy-social.custody.key.v2\0").update(master).digest(), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.legacy-social.custody.v2", 2, LEGACY_SOCIAL_STORE_ID, document.revision, "social-v1"])));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(document)), cipher.final()]); await writeFile(roots.store, JSON.stringify({ version: 2, purpose: "phantomforce.legacy-social.custody.v2", storeId: LEGACY_SOCIAL_STORE_ID,
    revision: document.revision, keyId: "social-v1", iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: bytes.toString("base64") }));
}
try {
  const empty = await request(analytics + "/status"), normalized = socialConnectorsFromResponse(empty.json()); equal(normalized.length, 4, "Actual HTTP DTO passes strict frontend v3 normalization");
  check(normalized.every((row: any) => row.accounts.length === 0 && row.setup.remainingSlots === 16), "Empty account providers have honest independent capacity");
  const idA = await install("x", "account-a"), idB = await install("x", "account-b");
  const aBefore = getStoredSocialConnection("x", tenant, idA)!, bBefore = getStoredSocialConnection("x", tenant, idB)!;
  assert.throws(() => getStoredSocialConnection("x", tenant), { code: "SOCIAL_ACCOUNT_SELECTION_REQUIRED" }); checks++;
  const multi = (await request(analytics + "/status")).json(), flat = socialAccountConnectorsFromResponse(multi).filter((row: any) => row.platform === "x");
  equal(flat.map((row: any) => row.connectionId).sort(), [idA, idB].sort(), "Frontend analytics bridge retains both exact account sources");
  check(multi.social_connections.providers.find((row: any) => row.provider === "x").accounts.every((row: any) => row.canReconnect === true), "Verified original app contexts remain reconnectable");
  const serialized = JSON.stringify(multi); check(!serialized.includes("fixture-access") && !serialized.includes("fixture-secret") && !serialized.includes("fixture-app-x") && !serialized.includes("social-callback.html"), "Actual metadata omits custody, app keys and callback configuration");
  const disk = await readFile(roots.store, "utf8"); check(!disk.includes("account-a") && !disk.includes("fixture-access"), "Multiple account identity and credentials are encrypted at rest");
  const actorInput={tenantId:tenant,actorId:userId,sessionId}, startInput={platform:"pinterest" as SocialAnalyticsPlatform,intent:"add" as const,requestId:random()}, admission=hold();authorityHold=admission;
  const heldStart=service.start(actorInput,startInput);await admission.reached;actorInput.tenantId=peer;actorInput.actorId="changed-actor";startInput.platform="x";startInput.requestId=random();admission.resume();
  const originalStart=await heldStart;equal(originalStart.tenant_id,tenant,"Start snapshots the original actor scope before awaited authority");check("oauth" in originalStart&&originalStart.oauth.platform==="pinterest","Start snapshots the original provider intent before awaited authority");
  if("oauth" in originalStart)await request(prefix+"/attempts/"+originalStart.oauth.attemptId+"/cancel",{attemptVersion:1});

  const requestId = random(), first = await start("tiktok", { requestId }), retry = await start("tiktok", { requestId });
  equal(retry.oauth, first.oauth, "Same request nonce recovers the exact pending state, target and authorization URL");
  const stranger = await request(prefix + "/attempts/" + first.oauth.attemptId + "?attemptVersion=1", undefined, tenant, otherSession); check(stranger.statusCode >= 400, "Pending receipt remains bound to its original authenticated login");
  const peerAttempt = await start("tiktok"), owned = (await request(analytics + "/status")).json().social_connections.providers.find((row: any) => row.provider === "tiktok");
  equal(owned.pendingAttempts.length, 2, "Starting a sibling account does not cancel the original attempt");
  equal(socialConnectorsFromResponse((await request(analytics + "/status")).json()).length, 4, "Owned multiple pending receipts satisfy the real frontend parser");
  equal((await request(prefix + "/attempts/" + peerAttempt.oauth.attemptId + "/cancel", { attemptVersion: 1 })).statusCode, 200, "An exact sibling attempt can be cancelled");
  equal((await complete("tiktok", first.oauth, "tiktok-a")).statusCode, 200, "The surviving original pending account still completes");
  const terminalRetry = await start("tiktok", { requestId }); check(terminalRetry.recovered && terminalRetry.attempt.phase === "completed", "Terminal start retry returns saved status without new consent");

  const dupe = await start("x"), duplicate = await complete("x", dupe.oauth, "account-a"); equal(duplicate.statusCode, 409, "Verified duplicate cannot replace an installed sibling");equal(duplicate.json().code,"SOCIAL_ACCOUNT_ALREADY_CONNECTED","Duplicate consent has a fixed actionable error without raw provider data");
  equal(getStoredSocialConnection("x", tenant, idA), aBefore, "Duplicate consent preserves A's original custody and lineage");
  equal(getStoredSocialConnection("x", tenant, idB), bBefore, "Duplicate consent preserves B unchanged");
  const pendingB = await start("x", { intent: "reconnect", connectionId: idB, expectedRevision: 1 }), pendingA = await start("x", { intent: "reconnect", connectionId: idA, expectedRevision: 1 });
  equal((await request(prefix + "/attempts/" + pendingB.oauth.attemptId + "?attemptVersion=1")).json().attempt.phase, "pending", "A reconnect does not cancel B's pending reconnect");
  const reconnected = await complete("x", pendingA.oauth, "account-a"); equal(reconnected.json().attempt.connectionId, idA, "Reconnect preserves A's immutable account ID");
  equal(getStoredSocialConnection("x", tenant, idA)!.revision, 2, "Only A's revision advances"); equal(getStoredSocialConnection("x", tenant, idB), bBefore, "Reconnect preserves B's revision and token");
  await request(prefix + "/attempts/" + pendingB.oauth.attemptId + "/cancel", { attemptVersion: 1 });
  const wrong = await start("x", { intent: "reconnect", connectionId: idA, expectedRevision: 2 }), wrongResult = await complete("x", wrong.oauth, "foreign-account"); equal(wrongResult.statusCode, 409, "Reconnect cannot switch the verified provider resource");
  equal(getStoredSocialConnection("x", tenant, idA)!.accountId, "account-a", "Wrong-account consent never replaces A");

  await rewriteSynthetic(document => { const row = document.connections.find((row: any) => row.connection.incarnation === idA).connection; delete row.accountIdentity; row.appDigest = "f".repeat(64); });
  const beforeForeign = providerCalls.length, deniedForeign = await request(prefix + "/start", { platform: "x", intent: "reconnect", connectionId: idA, expectedRevision: 2, requestId: random() });
  equal(deniedForeign.statusCode, 409, "Old same-resource metadata without original client proof cannot reconnect"); equal(providerCalls.length, beforeForeign, "Unknown original app context is rejected before provider operations");
  const contextReview=(await request(analytics+"/status")).json(),reviewA=contextReview.social_connections.providers.find((row:any)=>row.provider==="x").accounts.find((row:any)=>row.connectionId===idA);
  check(reviewA.canReconnect===false,"Unknown context is explicit in the safe account DTO");equal([reviewA.displayName,reviewA.username,reviewA.selectedAssetName],["Fixture account-a","fixture-account-a","Fixture account-a"],"A saved account keeps its distinct labels while original app authority requires review");
  equal([reviewA.connectionStatus,reviewA.capabilityStatus,reviewA.grantedCapabilities],["REAUTH_REQUIRED","NONE",[]],"Saved labels do not invent current consent or granted capability");
  const reviewedClientA=socialAccountConnectorsFromResponse(contextReview).find((row:any)=>row.connectionId===idA);check(!reviewedClientA.configured&&!reviewedClientA.live&&reviewedClientA.savedConnection.accountName==="Fixture account-a","The real frontend retains saved identity without treating the review-required account as live");
  await rewriteSynthetic(document => { document.connections.find((row: any) => row.connection.incarnation === idA).connection.appDigest = getLegacySocialApplicationSnapshot("x").configurationDigest; });
  const originalProof = await start("x", { intent: "reconnect", connectionId: idA, expectedRevision: 2 }); equal((await complete("x", originalProof.oauth, "account-a")).statusCode, 200, "Original verified app digest and resource permit legacy-context reconnect");

  const pinterest = await install("pinterest", "123456"), pin = getStoredSocialConnection("pinterest", tenant, pinterest)!; equal(pin.accountId, "123456", "Pinterest installs only its stable provider ID");
  const linkedin = await start("linkedin"), staged = await complete("linkedin", linkedin.oauth, "admin-member"); equal(staged.json().attempt.phase, "selecting", "LinkedIn waits for explicit organization selection even with discovered grants");
  const selection = staged.json().attempt.organizationSelection; equal(selection.organizations.map((row: any) => row.id), ["123", "456"], "Safe receipt contains bounded issued organization choices");
  check(!JSON.stringify(staged.json()).includes("fixture-access"), "Organization selection never exposes the staged token");
  const selected = await request(prefix + "/attempts/" + linkedin.oauth.attemptId + "/organization", { attemptVersion: 1, selectionId: selection.selectionId, organizationId: "456" });
  equal(selected.statusCode, 200, "Actual selected organization is reverified and installed: " + selected.body); equal(getStoredSocialConnection("linkedin", tenant, selected.json().attempt.connectionId)!.accountId, "456", "Only the explicitly selected resource is installed");
  const rejectedStage = await start("linkedin"), secondStage = await complete("linkedin", rejectedStage.oauth, "admin-member"), secondSelection = secondStage.json().attempt.organizationSelection;
  rejectLinkedIn = true;
  equal((await request(prefix + "/attempts/" + rejectedStage.oauth.attemptId + "/organization", { attemptVersion: 1, selectionId: secondSelection.selectionId, organizationId: "123" })).statusCode, 409, "Revoked organization authority cannot install the staged token"); rejectLinkedIn = false;
  const expiredStage=await start("linkedin"),expiredComplete=await complete("linkedin",expiredStage.oauth,"admin-member");check(expiredComplete.json().attempt.organizationSelection,"A separate stage is available for expiry verification");
  await rewriteSynthetic(document=>{const stage=document.attempts.find((row:any)=>row.attemptId===expiredStage.oauth.attemptId).organizationSelection;stage.verifiedAt=new Date(Date.now()-60000).toISOString();stage.expiresAt=Date.now()-1;stage.tokenExpiresAt=new Date(stage.expiresAt).toISOString();});
  const expiredReceipt=(await request(prefix+"/attempts/"+expiredStage.oauth.attemptId+"?attemptVersion=1")).json().attempt;equal(expiredReceipt.phase,"failed","Organization stage expiry precedes the original attempt TTL");check(expiredReceipt.freshAuthRequired&&!expiredReceipt.organizationSelection,"Expired stage offers fresh sign-in without stale selection choices");
  const expiredOwned=(await request(analytics+"/status")).json().social_connections.providers.find((row:any)=>row.provider==="linkedin").pendingAttempts;check(expiredOwned.some((row:any)=>row.attemptId===expiredStage.oauth.attemptId&&row.freshAuthRequired),"An expired stage retains an actor-owned actionable cancellation receipt");await request(prefix+"/attempts/"+expiredStage.oauth.attemptId+"/cancel",{attemptVersion:1});

  const syncActor={tenantId:tenant,actorId:userId,sessionId},syncInput=target("x",idA),syncAdmission=hold();authorityHold=syncAdmission;const originalSync=service.sync(syncActor,syncInput);await syncAdmission.reached;syncActor.tenantId=peer;syncInput.connectionId=idB;syncAdmission.resume();
  equal((await originalSync).connectionId,idA,"Sync snapshots its original actor and exact account target before awaited authority");
  const syncA = await request(analytics + "/sync", target("x", idA)); equal(syncA.statusCode, 200, "Account-specific A metrics sync succeeds");
  equal(syncA.json().connectionId, idA, "Sync receipt echoes exact selected account"); equal(syncA.json().revision, target("x", idA).expectedRevision, "Sync receipt echoes original account revision");
  equal((await request(analytics + "/sync", target("x", idB))).statusCode, 200, "Sibling B metrics sync succeeds independently");
  const insight = (await request(analytics + "/insights")).json().insights.accounts.filter((row: any) => row.platform === "x"); equal(insight.map((row: any) => row.connectionId).sort(), [idA, idB].sort(), "History reports distinct original account lineages");
  const historyPath=join(root,"history",createHash("sha256").update(tenant).digest("hex")+".json"),historyBeforeExpiry=await readFile(historyPath);
  await rewriteSynthetic(document=>{document.connections.find((row:any)=>row.connection.incarnation===idB).connection.expiresAt=new Date(Date.now()+1000).toISOString();});
  const duringRead=hold();authorityHold=duringRead;authorityHops=2;const expiredSiblingRead=request(analytics+"/insights");await duringRead.reached;timeOffset+=2000;duringRead.resume();const partialHistory=await expiredSiblingRead;
  equal(partialHistory.statusCode,200,"A remains readable when B expires before history disclosure is selected");equal(partialHistory.json().insights.accounts.filter((row:any)=>row.platform==="x").map((row:any)=>row.connectionId),[idA],"Expired B history is omitted without rebinding A");check(!partialHistory.body.includes("account-b"),"The expired sibling's private identity does not escape through insights");
  equal(await readFile(historyPath),historyBeforeExpiry,"Expiry filtering preserves all original retained history bytes");
  await rewriteSynthetic(document=>{document.connections.find((row:any)=>row.connection.incarnation===idB).connection.expiresAt=new Date(Date.now()+1000).toISOString();});
  const lateExpiry=hold();sendHold={...lateExpiry,url:analytics+"/insights"};const issuedHistory=request(analytics+"/insights");await lateExpiry.reached;timeOffset+=2000;lateExpiry.resume();const deniedHistory=await issuedHistory;
  check(deniedHistory.statusCode>=400&&!deniedHistory.body.includes("account-b")&&!deniedHistory.body.includes('"followers":42'),"B expiry after result issuance denies the whole stale private response at onSend");
  const freshHistory=await request(analytics+"/insights");equal(freshHistory.statusCode,200,"A new bounded read recovers current A history after the denied stale response");equal(freshHistory.json().insights.accounts.filter((row:any)=>row.platform==="x").map((row:any)=>row.connectionId),[idA],"Fresh history never reincorporates expired B");
  equal(await readFile(historyPath),historyBeforeExpiry,"Late expiry fencing also leaves historical bytes exact");
  const expiredMetadata=(await request(analytics+"/status")).json(),expiredB=expiredMetadata.social_connections.providers.find((row:any)=>row.provider==="x").accounts.find((row:any)=>row.connectionId===idB);
  equal([expiredB.displayName,expiredB.username,expiredB.selectedAssetName],["Fixture account-b","fixture-account-b","Fixture account-b"],"Expired B retains its own saved label and handle beside current A");equal([expiredB.connectionStatus,expiredB.capabilityStatus,expiredB.grantedCapabilities],["REAUTH_REQUIRED","NONE",[]],"An expired saved label leaves authorization and capability unavailable");
  const expiredClientB=socialAccountConnectorsFromResponse(expiredMetadata).find((row:any)=>row.connectionId===idB);equal([expiredClientB.configured,expiredClientB.live,expiredClientB.savedConnection.connected,expiredClientB.savedConnection.accountName,expiredClientB.savedConnection.accountHandle],[false,false,false,"Fixture account-b","fixture-account-b"],"Actual HTTP expiry metadata normalizes into a distinct non-live saved frontend account");
  await rewriteSynthetic(document=>{const row=document.connections.find((row:any)=>row.connection.incarnation===idB).connection;row.accountName="\u0000<Private & saved> "+"🟦".repeat(300);row.accountHandle="\u0007fixture-account-b\u202e";});
  const boundedMetadata=(await request(analytics+"/status")).json(),boundedB=boundedMetadata.social_connections.providers.find((row:any)=>row.provider==="x").accounts.find((row:any)=>row.connectionId===idB);
  check(Array.from(boundedB.displayName).length===256&&!/[\u0000-\u001f\u202a-\u202e]/u.test(boundedB.displayName+boundedB.username),"Saved display labels are bounded by Unicode code point and omit control/bidi formatting");
  equal(boundedB.username,"fixture-account-b","Saved account handles omit control characters without changing the account reference");check(boundedB.displayName.startsWith("<Private & saved>")&&!boundedB.displayName.includes("&amp;"),"HTTP labels remain plain text for context escaping instead of double-encoded markup");
  const boundedClientB=socialAccountConnectorsFromResponse(boundedMetadata).find((row:any)=>row.connectionId===idB);equal(boundedClientB.savedConnection.selectedAssetName,boundedB.selectedAssetName,"The actual frontend parser preserves the bounded saved label exactly");equal([boundedB.connectionId,boundedB.revision,boundedB.accountId,boundedB.connectionStatus],[idB,bBefore.revision,bBefore.accountId,"REAUTH_REQUIRED"],"Display-only bounds preserve the expired account's exact reference and authorization status");
  const held = hold(); holdRead = { ...held, resource: "account-a" }; const inFlight = request(analytics + "/sync", target("x", idA)); await held.reached;
  const heldDisconnect=hold();sendHold={...heldDisconnect,url:prefix+"/disconnect"};const disconnectB=request(prefix+"/disconnect",target("x",idB));await heldDisconnect.reached;
  const siblingStart=await start("pinterest");await request(prefix+"/attempts/"+siblingStart.oauth.attemptId+"/cancel",{attemptVersion:1});heldDisconnect.resume();
  equal((await disconnectB).statusCode, 200, "A sibling attempt change cannot invalidate B's held exact disconnect receipt"); held.resume();
  equal((await inFlight).statusCode, 200, "An unrelated B change does not invalidate A's final account fence");
  equal(getStoredSocialConnection("x", tenant, idB), null, "Only the selected B account is removed"); check(getStoredSocialConnection("x", tenant, idA), "A remains installed after B disconnect");
  const heldA = hold(); holdRead = { ...heldA, resource: "account-a" }; const staleRead = request(analytics + "/sync", target("x", idA)); await heldA.reached;
  await request(prefix + "/disconnect", target("x", idA)); heldA.resume(); const staleResult = await staleRead;
  check(staleResult.statusCode >= 400 && !staleResult.body.includes('"followers":42'), "Disconnecting the original account fences its awaited private metrics response");

  const beforeCapacity = providerCalls.length;
  for (let index = 0; index < 16; index++) await start("x", {}, peer);
  const full = (await request(analytics + "/status", undefined, peer)).json().social_connections.providers.find((row: any) => row.provider === "x");
  equal(full.setup.reservedCount, 16, "Sixteen pending add records reserve all slots"); equal(full.setup.remainingSlots, 0, "Capacity is explicit before provider exchange"); equal(full.pendingAttempts.length, 16, "Owned pending accounts remain individually addressable");
  equal(socialConnectorsFromResponse((await request(analytics + "/status", undefined, peer)).json()).find((row: any) => row.id === "x").pendingAttempts.length, 16, "Maximum real metadata DTO passes the strict frontend parser");
  equal((await request(prefix + "/start", { platform: "x", intent: "add", requestId: random() }, peer)).statusCode, 409, "Seventeenth add is refused before provider work"); equal(providerCalls.length, beforeCapacity, "Capacity admission performs no provider operations");
  for (let index = 0; index < 16; index++) await install("pinterest", String(500000 + index), peer);
  equal(listStoredSocialAccounts(peer, "pinterest").length, 16, "Sixteen actual installed accounts survive encrypted publication");

  const httpClient = createGenericSocialOAuthClient({ tenantId: tenant, getTenant: () => tenant, getToken: () => "fixture-login", getSessionId: () => sessionId, eventTarget: new EventTarget(), fetcher: async (url: string, init: RequestInit) => {
    const result = await app.inject({ method: init.method as "GET" | "POST", url, headers: { ...(init.headers as Record<string, string>), origin, "sec-fetch-site": "same-origin" }, ...(init.body ? { payload: String(init.body) } : {}) }); return new Response(result.body, { status: result.statusCode, headers: result.headers as Record<string, string> }); } });
  const clientStart = await httpClient.start({ platform: "pinterest", intent: "add", requestId: random() }); equal(clientStart.oauth.intent, "add", "Real browser client composes with the real v3 start DTO");
  await httpClient.cancel({ platform: "pinterest", connectionId: clientStart.oauth.connectionId, attemptId: clientStart.oauth.attemptId, attemptVersion: 1 }); httpClient.destroy();
  const late = hold(); sendHold = late; const issued = request(analytics + "/status"); await late.reached; role = "member"; late.resume(); equal((await issued).statusCode, 403, "Final HTTP onSend rejects a held manager inventory after demotion"); role = "owner";
  loginValid = false; equal((await request(analytics + "/status")).statusCode, 403, "Revoked login cannot read private account inventory"); loginValid = true;
  for (const body of [{ platform: "x" }, { platform: "x", connectionId: random() }]) check((await request(prefix + "/disconnect", body)).statusCode >= 400, "Platform-only/stale clients cannot implicitly choose an account");
  console.log(`Generic social multi-account: ${checks} actual HTTP/custody/OAuth/history/frontend checks passed; synthetic providers only.`);
} finally {
  closeSocialConnectionStore(); await app.close();Date.now=actualNow; for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  const absolute = resolve(root); assert.ok(absolute.startsWith(resolve(tmpdir()) + sep) && absolute.includes("pf-generic-social-accounts-")); await rm(absolute, { recursive: true, force: true });
}
