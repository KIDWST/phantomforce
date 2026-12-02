import { legacySocialFixture } from "./legacy-social-fixture.js";
import type { SocialAnalyticsPlatform } from "../src/connectors/social-analytics-connector.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessSession } from "../src/access/session.js";
import type { InjectOptions } from "fastify";

const root = mkdtempSync(join(tmpdir(), "pf-social-lifecycle-"));
const tenant = "client-chicagoshots";
const otherTenant = "hot-flash-docs";
Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true", PHANTOMFORCE_SKIP_SERVER_DOTENV: "true",
  PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false", PHANTOMFORCE_SESSION_SECRET: "synthetic-social-fixture-session-key-only-20261003",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", DATABASE_URL: "", PHANTOM_FREE_WRITE: "false",
  PHANTOMFORCE_DATA_DIR: join(root, "data"), PHANTOMFORCE_SOCIAL_DATA_DIR: join(root, "social"),
  PHANTOMFORCE_BUSINESS_RECORDS_DIR: join(root, "records"), PHANTOMFORCE_AI_CREDENTIALS_DIR: join(root, "credentials"),
  GOOGLE_OAUTH_CLIENT_ID: "fixture-google-id", GOOGLE_OAUTH_CLIENT_SECRET: "fixture-google-secret",
  META_APP_ID: "fixture-meta-id", META_APP_SECRET: "fixture-meta-secret",
  LINKEDIN_CLIENT_ID: "fixture-linkedin-id", LINKEDIN_CLIENT_SECRET: "fixture-linkedin-secret",
  TIKTOK_CLIENT_KEY: "fixture-tiktok-id", TIKTOK_CLIENT_SECRET: "fixture-tiktok-secret",
  X_CLIENT_ID: "fixture-x-id", X_CLIENT_SECRET: "fixture-x-secret",
  SOCIAL_OAUTH_REDIRECT_URI: "https://admin.phantomforce.online/phantom-ai/ops/social-oauth/callback",
});
for (const key of ["SOCIAL_CONNECT_V2", "SOCIAL_CONNECT_V2_DISABLED", "YOUTUBE_OAUTH_CLIENT_ID", "YOUTUBE_OAUTH_CLIENT_SECRET", "YOUTUBE_OAUTH_REDIRECT_URI", "FACEBOOK_OAUTH_REDIRECT_URI", "INSTAGRAM_OAUTH_REDIRECT_URI"]) delete process.env[key];
const connector = await import("../src/connectors/social-analytics-connector.js");
const fixture = await legacySocialFixture({root,now:()=>Date.now(),application:connector.getLegacySocialApplicationSnapshot});
const attempts=new Map<string,{attemptId:string,tenant:string}>();
const social={...connector,
 async createSocialOAuthStart(platform:SocialAnalyticsPlatform,scope=tenant){const current=["tiktok","x","linkedin","pinterest"].includes(platform)?store.getStoredSocialConnection(platform,scope):null;const account=["tiktok","x","linkedin","pinterest"].includes(platform)?{intent:current?"reconnect" as const:"add" as const,...(current?{connectionId:current.incarnation,expectedRevision:current.revision}:{}),requestId:randomBytes(32).toString("base64url")}:undefined;const value=await connector.createSocialOAuthStart(platform,scope,fixture.operation(scope),account);attempts.set(value.state,{attemptId:value.attemptId,tenant:scope});return value;},
 async completeSocialOAuthCallback(query:Record<string,unknown>,fetcher:typeof fetch){const row=attempts.get(String(query.state));if(!row)throw Error("Fixture state missing");return connector.completeSocialOAuthCallback({...query,attemptId:row.attemptId},fixture.operation(row.tenant),fetcher);},
 async selectSocialOAuthAsset(platform:SocialAnalyticsPlatform,id:string,page:string,scope:string){return connector.selectSocialOAuthAsset(platform,id,page,scope,fixture.operation(scope));},
 disconnectSocialOAuth(platform:SocialAnalyticsPlatform,scope:string){const current=["tiktok","x","linkedin","pinterest"].includes(platform)?store.getStoredSocialConnection(platform,scope):null;return connector.disconnectSocialOAuth(platform,scope,fixture.operation(scope),current?{connectionId:current.incarnation,expectedRevision:current.revision}:undefined);}
};
const store = await import("../src/connectors/social-connection-store.js");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const forbiddenFetch = async () => { throw new Error("Unmocked external network is forbidden."); };
let calls = 0;
let providerFixture: typeof fetch = forbiddenFetch as typeof fetch;
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => { calls += 1; return providerFixture(...args); }) as typeof fetch;
const customer = (platform: string, scope = tenant) => social.getCustomerSocialConnectionStatus(scope).providers.find((item) => item.provider === platform)!;
const page = (id: string, instagram = true) => ({ id, name: `Fixture Page ${id}`, access_token: `fixture-page-token-${id}`, ...(instagram ? { instagram_business_account: { id: `ig-${id}`, username: `fixture${id}` } } : {}) });
const metaFixture = (pages: unknown[], options: { secondPage?: unknown[]; grants?: string[] } = {}): typeof fetch => (async (input, init) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith("/oauth/access_token")) return json({ access_token: "fixture-meta-user-token", expires_in: 3600 });
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-meta-user-token");
  if (url.pathname.endsWith("/me/permissions")) return json({ data: [...(options.grants || ["pages_read_engagement", "read_insights", "instagram_basic", "instagram_manage_insights"]).map(permission => ({ permission, status: "granted" })), { permission: "pages_manage_posts", status: "declined" }] });
  if (url.pathname.endsWith("/me/accounts")) return json({ data: url.searchParams.has("after") ? options.secondPage : pages,
    ...(!url.searchParams.has("after") && options.secondPage ? { paging: { next: "https://untrusted.example/never-follow-this-url", cursors: { after: "next-fixture-page" } } } : {}) });
  throw new Error("Unexpected fixture request.");
}) as typeof fetch;
async function metaStart(platform: "facebook" | "instagram", pages: unknown[], scope = tenant, options = {}) {
  const start = await social.createSocialOAuthStart(platform, scope);
  return social.completeSocialOAuthCallback({ state: start.state, code: "fixture-code" }, metaFixture(pages, options));
}

// Preserve the redirect actually authorized; record only provider-granted scopes.
const staleConfig = await social.createSocialOAuthStart("youtube", tenant);
process.env.SOCIAL_OAUTH_REDIRECT_URI = "https://admin.phantomforce.online/new-callback";
let staleConfigurationCalls=0;
await assert.rejects(social.completeSocialOAuthCallback({state:staleConfig.state,code:"fixture-old-app"},(async()=>{staleConfigurationCalls++;throw Error("Changed app cannot call provider");}) as typeof fetch));
assert.equal(staleConfigurationCalls,0,"Changed immutable app configuration is rejected before exchange");
process.env.SOCIAL_OAUTH_REDIRECT_URI = "https://admin.phantomforce.online/phantom-ai/ops/social-oauth/callback";
const google = await social.createSocialOAuthStart("youtube", tenant);
const googleFixture: typeof fetch = (async (input, init) => {
  if (String(input).includes("oauth2.googleapis.com/token")) {
    assert.equal(new URLSearchParams(String(init?.body)).get("redirect_uri"), google.redirectUri);
    return json({ access_token: "fixture-google-token", expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.readonly" });
  }
  return json({ items: [{ id: "fixture-youtube-channel", snippet: { title: "Fixture YouTube" } }] });
}) as typeof fetch;
const googleResult = await social.completeSocialOAuthCallback({ state: google.state, code: "fixture-code" }, googleFixture);
assert.equal(googleResult.tenant_id, tenant);
assert.deepEqual(googleResult.connected?.scopes, ["https://www.googleapis.com/auth/youtube.readonly"]);
assert.equal(customer("youtube").capabilityStatus, "ANALYTICS_READY");
assert.equal(customer("youtube").grantedCapabilities.includes("canPublishImage"), false);
assert.equal(customer("youtube").authorizationPending, false);
await assert.rejects(social.completeSocialOAuthCallback({ state: google.state, code: "replay" }, forbiddenFetch as typeof fetch));
assert.equal(customer("youtube", otherTenant).connectionStatus, "AVAILABLE_TO_CONNECT");

// Reconnect remains pending while the token exchange is in flight, and Disconnect wins.
const reconnect = await social.createSocialOAuthStart("youtube", tenant);
assert.equal(customer("youtube").authorizationPending, true);
const baselineRevision = customer("youtube").connectionUpdatedAt;
let releaseExchange!: () => void;
const held = new Promise<void>(resolve => { releaseExchange = resolve; });
const reconnectWork = social.completeSocialOAuthCallback({ state: reconnect.state, code: "fixture-reconnect" }, (async (input, init) => {
  if (String(input).includes("oauth2.googleapis.com/token")) await held;
  return googleFixture(input, init);
}) as typeof fetch);
assert.equal(customer("youtube").authorizationPending, true, "Consuming state must not end in-flight reconnect status.");
assert.equal(customer("youtube").connectionUpdatedAt, baselineRevision);
await social.disconnectSocialOAuth("youtube", tenant);
releaseExchange();
await assert.rejects(reconnectWork);
assert.equal(store.getStoredSocialConnection("youtube", tenant), null, "An in-flight callback cannot resurrect a disconnected account.");

// Meta enumerates subsequent result pages without following untrusted URLs and never picks first.
const staged = await metaStart("facebook", [page("one")], tenant, { secondPage: [page("two")] });
assert.equal(staged.type, "asset_selection_required");
assert.equal(staged.connected, null);
const selection = store.listPendingSocialAssetSelections(tenant)[0];
assert.equal(selection.pages.length, 2);
assert.equal(store.listPendingSocialAssetSelections(otherTenant).length, 0);
assert.equal(customer("facebook").connectionStatus, "ASSET_SELECTION_REQUIRED");
assert.equal(customer("facebook").authorizationPending, true);
assert.equal(store.getStoredSocialConnection("facebook", tenant), null);
assert.equal(JSON.stringify(social.getCustomerSocialConnectionStatus(tenant)).includes("fixture-page-token"), false);
await assert.rejects(social.selectSocialOAuthAsset("facebook", selection.selectionId, "two", otherTenant));
await assert.rejects(social.selectSocialOAuthAsset("facebook", selection.selectionId, "unknown", tenant));
assert.equal(store.listPendingSocialAssetSelections(tenant).length, 1, "Rejected scope/choice must not consume the valid selection.");
const selected = await social.selectSocialOAuthAsset("facebook", selection.selectionId, "two", tenant);
assert.equal(selected.connected?.pageId, "two");
assert.equal(selected.connected?.scopes.includes("pages_manage_posts"), false, "Declined permissions stay ungranted.");
assert.equal(customer("facebook").capabilityStatus, "ANALYTICS_READY");
assert.equal(customer("facebook").authorizationPending, false);
await assert.rejects(social.selectSocialOAuthAsset("facebook", selection.selectionId, "two", tenant), "Selections are single use.");
assert.equal(store.getStoredSocialConnection("instagram", tenant), null, "Choosing Facebook cannot change Instagram.");

// Instagram cannot report a Facebook-only Page as an Instagram account.
await assert.rejects(metaStart("instagram", [page("facebook-only", false)]));
assert.equal(store.getStoredSocialConnection("instagram", tenant), null);
const instagram = await metaStart("instagram", [page("unlinked", false), page("eligible")]);
assert.equal(instagram.type, "connected");
assert.equal(instagram.connected?.businessAccountId, "ig-eligible");
assert.equal(store.getStoredSocialConnection("facebook", tenant)?.pageId, "two");

// Later Connect and Disconnect invalidate earlier selections; expired candidates cannot be applied.
await metaStart("facebook", [page("three"), page("four")]);
const superseded = store.listPendingSocialAssetSelections(tenant)[0];
await social.createSocialOAuthStart("facebook", tenant);
await assert.rejects(social.selectSocialOAuthAsset("facebook", superseded.selectionId, "three", tenant));
await metaStart("facebook", [page("five"), page("six")]);
const expiring = store.listPendingSocialAssetSelections(tenant)[0];
const originalNow = Date.now;
Date.now = () => originalNow() + 20 * 60_000 + 1;
try {
  assert.equal(store.listPendingSocialAssetSelections(tenant).length, 0);
  await assert.rejects(social.selectSocialOAuthAsset("facebook", expiring.selectionId, "five", tenant));
} finally { Date.now = originalNow; }
await metaStart("facebook", [page("seven"), page("eight")]);
await social.disconnectSocialOAuth("facebook", tenant);
assert.equal(store.listPendingSocialAssetSelections(tenant).length, 0);
assert.equal(customer("instagram").connectionStatus, "CONNECTED", "Disconnect changes only the named provider.");

// Missing scopes never inherit requested permissions; unverified identities fail before persistence.
const scopeMissing = await social.createSocialOAuthStart("youtube", tenant);
await social.completeSocialOAuthCallback({ state: scopeMissing.state, code: "fixture" }, (async input => String(input).includes("oauth2.googleapis.com/token") ? json({ access_token: "fixture-no-scopes", expires_in: 3600 }) : json({ items: [{ id: "verified-id" }] })) as typeof fetch);
assert.equal(customer("youtube").capabilityStatus, "IDENTITY_ONLY");
for (const platform of ["youtube", "tiktok", "x"] as const) {
  const previous = store.getStoredSocialConnection(platform, tenant)?.updatedAt;
  const start = await social.createSocialOAuthStart(platform, tenant);
  await assert.rejects(social.completeSocialOAuthCallback({ state: start.state, code: "fixture" }, (async input => /token/.test(String(input)) ? json({ access_token: "fixture-no-identity", expires_in: 3600 }) : json({ items: [], data: { user: {} } })) as typeof fetch));
  assert.equal(store.getStoredSocialConnection(platform, tenant)?.updatedAt, previous);
}
for (const granted of ["user.info.basic", "user.info.basic,user.info.profile", "user.info.basic,user.info.stats,video.list"]) {
  const start = await social.createSocialOAuthStart("tiktok", tenant);
  await social.completeSocialOAuthCallback({ state: start.state, code: "fixture" }, (async input => {
    const url = new URL(String(input));
    if (url.pathname.includes("/oauth/token")) return json({ access_token: "fixture-tiktok",token_type:"Bearer",open_id:"fixture-tiktok-id",expires_in:3600, scope: granted });
    assert.equal(url.searchParams.get("fields")?.includes("username"), granted.includes("user.info.profile"), "TikTok identity requests only fields covered by granted scopes.");
    return json({ error:{code:"ok"}, data: { user: { open_id: "fixture-tiktok-id", display_name: "Fixture business" } } });
  }) as typeof fetch);
  assert.equal(customer("tiktok").capabilityStatus, granted.includes("user.info.stats") ? "ANALYTICS_READY" : "IDENTITY_ONLY");
}
const linkedin = await social.createSocialOAuthStart("linkedin", tenant);
let linkedinExchanges=0;
const linkedinFetch=(async (input, init) => {
  if (String(input).includes("accessToken")) { linkedinExchanges++; return json({ access_token: "fixture-linkedin", expires_in:3600,scope:"r_organization_social" }); }
  assert.equal(new Headers(init?.headers).get("LinkedIn-Version"), "202609", "LinkedIn uses a supported API version.");
  if(String(input).includes("organizationAcls"))return json({ elements: ["1","2"].map(id=>({ organization:"urn:li:organization:"+id,role:"ADMINISTRATOR",state:"APPROVED" })),paging:{start:0,count:25,links:[]} });
  if(String(input).includes("/rest/organizations?"))return json({results:{"1":{id:1,localizedName:"Fixture organization one"},"2":{id:2,localizedName:"Fixture organization two"}}});
  throw Error("Unexpected synthetic LinkedIn request");
}) as typeof fetch;
const linkedinStage=await social.completeSocialOAuthCallback({ state: linkedin.state, code: "fixture" },linkedinFetch);
assert.equal(linkedinStage.type,"organization_selection_required");
assert.equal(store.getStoredSocialConnection("linkedin", tenant), null,"Multiple authorized organizations never select the first or install before an explicit choice");
if(linkedinStage.type!=="organization_selection_required"||!linkedinStage.attempt.organizationSelection)throw Error("Missing LinkedIn selection");
assert.deepEqual(linkedinStage.attempt.organizationSelection.organizations.map(row=>row.id),["1","2"]);
await assert.rejects(connector.completeSocialLinkedInOrganizationSelection({attemptId:linkedin.attemptId,selectionId:linkedinStage.attempt.organizationSelection.selectionId,organizationId:"3"},fixture.operation(tenant),linkedinFetch));
const linkedinSaved=await connector.completeSocialLinkedInOrganizationSelection({attemptId:linkedin.attemptId,selectionId:linkedinStage.attempt.organizationSelection.selectionId,organizationId:"2"},fixture.operation(tenant),linkedinFetch);
assert.equal(linkedinSaved.accountId,"2","Only the explicitly selected, freshly authorized organization is installed");assert.equal(linkedinExchanges,1,"Selection never replays the accepted authorization code");

// The previous anonymous GET exchange/demo-role path is intentionally retired.
// Exercise the actual new route+service boundary with a synthetic current DB.
const Fastify=(await import("fastify")).default;
const {createLegacySocialService}=await import("../src/connectors/legacy-social-service.js");
const {createLegacySocialAuthority}=await import("../src/connectors/legacy-social-authority.js");
const {registerLegacySocialRoutes}=await import("../src/connectors/legacy-social-routes.js");
const actor=fixture.actor(tenant),viewerSession="fixture-viewer-current-login",otherSession="fixture-second-current-login";
const authority=createLegacySocialAuthority({loadLogin:async id=>({id,userId:id===viewerSession?"fixture-viewer":actor.actorId,expiresAt:new Date(Date.now()+60000),revokedAt:null,isPlatformOwner:false,memberships:[{orgId:tenant,role:id===viewerSession?"member":"owner"}]})});
const service=createLegacySocialService({authority,fetcher:globalThis.fetch}),app=Fastify({logger:false});
registerLegacySocialRoutes(app,{service,authorize(request,reply){const id=String(request.headers.authorization||"").replace(/^Bearer /u,"");if(![actor.sessionId,viewerSession,otherSession].includes(id)){reply.code(401).send({ok:false});return undefined;}const role=id===viewerSession?"member":"owner";return {id:"db:"+id,authSessionId:id,userId:id===viewerSession?"fixture-viewer":actor.actorId,label:"Fixture",role:"client",canManageAccess:false,clientId:tenant,orgId:tenant,orgRole:role,memberships:[{orgId:tenant,orgName:"Fixture",role}],subscriptionActive:true} as AccessSession;}});
let requests=0;const inject=async(options:InjectOptions)=>{requests++;return app.inject(options);};
const prefix="/phantom-ai/ops/social-oauth",headers=(id:string,scope=tenant)=>({authorization:"Bearer "+id,"x-phantomforce-business":scope,origin:"https://app.phantomforce.online","content-type":"application/json"});
try {
 const originalTikTok=store.getStoredSocialConnection("tiktok",tenant)!,originalTarget={platform:"tiktok",connectionId:originalTikTok.incarnation,expectedRevision:originalTikTok.revision};
 const addPayload=()=>({platform:"tiktok",intent:"add",requestId:randomBytes(32).toString("base64url")});
 for(const route of ["start","select-asset","disconnect"]){const payload=route==="disconnect"?originalTarget:addPayload();assert.equal((await inject({method:"POST",url:prefix+"/"+route,payload,headers:{origin:"https://app.phantomforce.online"}})).statusCode,401);assert.equal((await inject({method:"POST",url:prefix+"/"+route,payload,headers:headers(viewerSession)})).statusCode,403);}
 for(const platform of ["facebook","instagram","youtube"]){const result=await inject({method:"POST",url:prefix+"/start",headers:headers(actor.sessionId),payload:{...addPayload(),platform}});assert.equal(result.statusCode,400,result.body);assert.equal(result.json().code,"SOCIAL_INPUT","Generic start schema cannot authorize a native provider");}
 let exchanged=0;providerFixture=(async(input)=>{exchanged++;return json({unexpected:true});}) as typeof fetch;
 const relay=await inject({method:"GET",url:prefix+"/callback?state=untrusted&code=private-test-code"});assert.equal(relay.statusCode,200);assert.match(relay.body,/phantomforce.generic-social-oauth.v1/u);assert.equal(relay.body.includes("private-test-code"),false);assert.equal(exchanged,0,"Public GET relay performs no provider calls or consumption");
 const started=await inject({method:"POST",url:prefix+"/start",headers:headers(actor.sessionId),payload:addPayload()});assert.equal(started.statusCode,200,started.body);const oauth=started.json().oauth;
 const response={attemptId:oauth.attemptId,attemptVersion:1,state:oauth.state,code:"fixture-route-code"};
 const wrongLogin=await inject({method:"POST",url:prefix+"/complete",headers:headers(otherSession),payload:response});assert.equal(wrongLogin.statusCode,404,wrongLogin.body);assert.equal(exchanged,0);
 const wrongTenant=await inject({method:"POST",url:prefix+"/complete",headers:headers(actor.sessionId,otherTenant),payload:response});assert.equal(wrongTenant.statusCode,403,wrongTenant.body);assert.equal(exchanged,0);
 providerFixture=(async(input)=>{exchanged++;return String(input).includes("/oauth/token/")?json({access_token:"fixture-route-token",token_type:"Bearer",open_id:"route-open-id",expires_in:3600,scope:"user.info.basic"}):json({error:{code:"ok"},data:{user:{open_id:"route-open-id",display_name:"Fixture account"}}});}) as typeof fetch;
 const done=await inject({method:"POST",url:prefix+"/complete",headers:headers(actor.sessionId),payload:response});assert.equal(done.statusCode,200,done.body);assert.equal(done.json().attempt.phase,"completed");assert.equal(exchanged,2);assert.equal(done.body.includes("fixture-route-token"),false);
 const repeated=await inject({method:"POST",url:prefix+"/complete",headers:headers(actor.sessionId),payload:response});assert.equal(repeated.statusCode,200,repeated.body);assert.equal(exchanged,2,"A repeated complete never exchanges an accepted code again");
 const readonly=await inject({method:"GET",url:"/phantom-ai/ops/social-analytics/status",headers:headers(viewerSession)});assert.equal(readonly.statusCode,200,readonly.body);assert.equal(readonly.json().can_manage_accounts,false);assert.equal(readonly.json().social_connections.schemaVersion,3);assert.equal(readonly.json().social_connections.providers.length,4);for(const provider of readonly.json().social_connections.providers)assert.deepEqual(provider.pendingAttempts,[],"A member cannot see another login's unfinished authorization or organization choices");assert.doesNotMatch(readonly.body,/fixture-route-token|fixture-page-token|selectionId|accessToken|refreshToken/u);
 const routeAccount=store.getStoredSocialConnection("tiktok",tenant,oauth.connectionId)!;assert.equal(routeAccount.accountId,"route-open-id");
 const removed=await inject({method:"POST",url:prefix+"/disconnect",headers:headers(actor.sessionId),payload:{platform:"tiktok",connectionId:routeAccount.incarnation,expectedRevision:routeAccount.revision}});assert.equal(removed.statusCode,200,removed.body);assert.equal(store.getStoredSocialConnection("tiktok",tenant,routeAccount.incarnation),null);assert.deepEqual(store.getStoredSocialConnection("tiktok",tenant,originalTikTok.incarnation),originalTikTok,"Disconnecting the new account preserves its independently installed same-provider sibling");assert.equal(customer("instagram").connectionStatus,"CONNECTED","Generic disconnect preserves an independent installed legacy provider");
 const failedStart=await inject({method:"POST",url:prefix+"/start",headers:headers(actor.sessionId),payload:addPayload()}),failed=failedStart.json().oauth;assert.equal(failedStart.statusCode,200,failedStart.body);
 providerFixture=(async()=>json({error_description:"fixture-secret-token-leak <script>unsafe</script>"},400)) as typeof fetch;
 const errorReply=await inject({method:"POST",url:prefix+"/complete",headers:headers(actor.sessionId),payload:{attemptId:failed.attemptId,attemptVersion:1,state:failed.state,code:"fixture-error"}});assert.equal(errorReply.statusCode,502,errorReply.body);assert.equal(errorReply.body.includes("fixture-secret-token-leak"),false);assert.equal(errorReply.body.includes("<script>unsafe"),false);assert.equal(customer("tiktok").authorizationPending,false);
 console.log(JSON.stringify({ok:true,suite:"social-oauth-lifecycle",requests,fixtureProviderRequests:calls,explicitMetaSelection:true,tenantAndRoleIsolation:true,grantedScopesOnly:true,callbackReplayDenied:true,staleSelectionDenied:true,expiresIn20Minutes:true,disconnectWinsInFlight:true,immutableAppSnapshot:true,anonymousGetIsRelayOnly:true,authenticatedPostOnly:true,callbackSecretsRedacted:true}));
} finally {await app.close();fixture.close();}
