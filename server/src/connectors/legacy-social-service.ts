/** Authenticated orchestration for existing generic providers. This family
 * preserves legacy grants; it never installs native Google/Meta/Accounts data. */
import { createLegacySocialAuthority, LegacySocialActorSchema, type LegacySocialActor, type LegacySocialAuthority, type LegacySocialAuthorityLease } from "./legacy-social-authority.js";
import { createLegacySocialOperation } from "./legacy-social-operation.js";
import { cancelSocialAuthorizationAttempt, getStoredSocialConnection, listStoredSocialAccounts, listOwnedSocialAccountAttempts, socialAccountsStoreReady, prepareSocialAttemptReadFence, prepareSocialConnectionReadFence, prepareSocialConnectionAbsenceFence, socialAuthorizationAttemptPlatform, socialAuthorizationAttemptStatus, socialConnectionRef, type SocialAttemptView, type SocialAccountStart } from "./social-connection-store.js";
import { completeSocialOAuthCallback, completeSocialLinkedInOrganizationSelection, createSocialOAuthStart, disconnectSocialOAuth, getGenericSocialProviderAccounts, getLegacySocialApplicationSnapshot, getSocialOAuthSetupStatus, getSuperAdminSocialDiagnostics, saveSocialOAuthSetup, socialConnectV2Enabled, syncSocialAnalytics, type SocialAnalyticsPlatform } from "./social-analytics-connector.js";
import { appendSocialAnalyticsObservation, getSocialAudienceInsights, prepareSocialAnalyticsHistoryReadFence } from "../content/social-analytics-history.js";

export const GENERIC_SOCIAL_PROVIDERS = Object.freeze(["tiktok","x","linkedin","pinterest"] as const);
export class LegacySocialServiceError extends Error {
  constructor(public readonly code: string, public readonly statusCode = 409) { super(code === "SOCIAL_NATIVE_CONNECTION_REQUIRED" ? "Use this workspace's native account connection." : code === "SOCIAL_CONFIGURATION" ? "Configure a supported private social callback before signing in." : "The social connection changed or could not be verified. Refresh its saved status."); this.name="LegacySocialServiceError"; }
}
function fail(code: string, status = 409): never { throw new LegacySocialServiceError(code,status); }
function captureActor(actor:LegacySocialActor):LegacySocialActor {return Object.freeze(LegacySocialActorSchema.parse(structuredClone(actor)));}
function generic(platform: SocialAnalyticsPlatform) { if (!(GENERIC_SOCIAL_PROVIDERS as readonly string[]).includes(platform)) fail("SOCIAL_NATIVE_CONNECTION_REQUIRED"); }
export function validateLegacySocialCallback(value: string) {
  let url: URL; try { url=new URL(value); } catch { return fail("SOCIAL_CONFIGURATION"); }
  if (!["https://app.phantomforce.online","https://admin.phantomforce.online"].includes(url.origin) || url.username || url.password || url.search || url.hash
    || !["/app/social-callback.html","/phantom-ai/ops/social-oauth/callback"].includes(url.pathname)) fail("SOCIAL_CONFIGURATION");
  return url;
}
function attemptView(value: SocialAttemptView) {
  if (value.phase === "selecting" && !value.organizationSelection) fail("SOCIAL_NATIVE_CONNECTION_REQUIRED");
  return { ...value, expiresAt:Date.parse(value.expiresAt) };
}
export type LegacySocialServiceOptions = { authority?: LegacySocialAuthority; fetcher?: typeof fetch; purgeLegacyYouTube?: (tenantId: string)=>Promise<{removed:number}> };
export function createLegacySocialService(options: LegacySocialServiceOptions = {}) {
  const authority=options.authority||createLegacySocialAuthority(), fetcher=options.fetcher||fetch;
  const issued = new WeakMap<object,{actor:LegacySocialActor;action:"read"|"manage"|"platform";guards:Array<{assertCurrent():void}>;canManage?:boolean;operational?:boolean}>();
  function issue<T extends object>(actor:LegacySocialActor,value:T,action:"read"|"manage"|"platform",guards:Array<{assertCurrent():void}>=[],flags:{canManage?:boolean;operational?:boolean}={}) {issued.set(value,{actor:{...actor},action,guards,...flags});return value;}
  function prepareViewFence(actor:LegacySocialActor,value:object) {
    actor=captureActor(actor);
    const source=issued.get(value);if(!source||source.actor.tenantId!==actor.tenantId||source.actor.actorId!==actor.actorId||source.actor.sessionId!==actor.sessionId)fail("SOCIAL_AUTHORITY",403);
    let lease:LegacySocialAuthorityLease|null=null;
    return Object.freeze({async authorize(){lease=await fresh(actor,source.action);},assertCurrent(){if(!lease)fail("SOCIAL_AUTHORITY",403);authority.assertCurrent(lease,actor,source.action);
      if(source.canManage!==undefined&&source.canManage!==lease.canManage||source.operational&&!lease.isPlatformOwner)fail("SOCIAL_AUTHORITY",403);for(const guard of source.guards)guard.assertCurrent();}});
  }
  async function fresh(actor: LegacySocialActor, action:"read"|"manage"|"platform") { const lease=await authority.requireCurrent(actor,action); authority.assertCurrent(lease,actor,action); return lease; }
  async function finalRead(actor: LegacySocialActor, initial: LegacySocialAuthorityLease, guards:Array<{assertCurrent():void}>, operational=false) {
    const lease=await fresh(actor,"read"); if(lease.canManage!==initial.canManage || operational && !lease.isPlatformOwner) fail("SOCIAL_AUTHORITY",403);
    for(const guard of guards)guard.assertCurrent(); authority.assertCurrent(lease,actor,"read");
  }
  async function issuedAttempt(actor: LegacySocialActor,id:string) {
    actor=captureActor(actor);
    await fresh(actor,"manage"); const platform=socialAuthorizationAttemptPlatform(id,actor);generic(platform);
    const app=getLegacySocialApplicationSnapshot(platform), raw=socialAuthorizationAttemptStatus(id,{actor,appDigest:app.configurationDigest}), fence=prepareSocialAttemptReadFence(raw);
    const lease=await fresh(actor,"manage"); if(getLegacySocialApplicationSnapshot(platform).configurationDigest!==app.configurationDigest)fail("SOCIAL_APP_CHANGED");
    fence.assertCurrent();authority.assertCurrent(lease,actor,"manage");return issue(actor,{ok:true as const,tenant_id:actor.tenantId,attempt:attemptView(raw)},"manage",[fence,{assertCurrent(){if(getLegacySocialApplicationSnapshot(platform).configurationDigest!==app.configurationDigest)fail("SOCIAL_APP_CHANGED");}}]);
  }
  return {
    prepareViewFence,
    async rejectAssetSelection(actor:LegacySocialActor):Promise<never> {actor=captureActor(actor);await fresh(actor,"manage");return fail("SOCIAL_NATIVE_CONNECTION_REQUIRED");},
    async status(actor:LegacySocialActor) {
      actor=captureActor(actor);
      const lease=await fresh(actor,"read"), rows=listStoredSocialAccounts(actor.tenantId), guards=[prepareSocialConnectionReadFence(rows)];
      const providers=GENERIC_SOCIAL_PROVIDERS.map(platform=>{
        const value=getGenericSocialProviderAccounts(actor.tenantId,platform), owned=lease.canManage?listOwnedSocialAccountAttempts(actor,platform):{attempts:[],limited:false};
        for(const attempt of owned.attempts)guards.push(prepareSocialAttemptReadFence(attempt));
        let canConnect=false;
        try { const app=getLegacySocialApplicationSnapshot(platform), digest=app.configurationDigest; validateLegacySocialCallback(app.redirectUri);
          canConnect=lease.canManage&&value.globallyAvailable&&socialAccountsStoreReady()&&value.capacity.remainingSlots>0;
          guards.push({assertCurrent(){if(getLegacySocialApplicationSnapshot(platform).configurationDigest!==digest)fail("SOCIAL_APP_CHANGED");}});
        } catch {canConnect=false;}
        return {provider:platform,name:value.name,globallyAvailable:value.globallyAvailable,setup:{state:value.globallyAvailable?"app_available" as const:"configuration_required" as const,canConnect,...value.capacity},
          accounts:value.accounts,pendingAttempts:owned.attempts.map(attemptView),...(owned.limited?{pendingAttemptsLimited:true}:{})};
      });
      const result={ok:true as const,tenant_id:actor.tenantId,read_only:true,social_connect_v2:socialConnectV2Enabled(),social_connections:{schemaVersion:3 as const,providers},can_manage_accounts:lease.canManage};
      await finalRead(actor,lease,guards);return issue(actor,result,"read",guards,{canManage:lease.canManage});
    },
    async setup(actor:LegacySocialActor) { actor=captureActor(actor);await fresh(actor,"platform");const setup=getSocialOAuthSetupStatus();const lease=await fresh(actor,"platform");authority.assertCurrent(lease,actor,"platform");return issue(actor,{ok:true as const,tenant_id:actor.tenantId,setup,secretsExposed:false},"platform"); },
    async saveSetup(actor:LegacySocialActor,input:Parameters<typeof saveSocialOAuthSetup>[0]) {
      actor=captureActor(actor);input=structuredClone(input);
      // App configuration remains the existing server-only configuration path.
      // These values are never copied into a browser or treated as a grant.
      if(typeof input.redirectUri==="string"&&input.redirectUri)validateLegacySocialCallback(input.redirectUri);
      const lease=await fresh(actor,"platform");authority.assertCurrent(lease,actor,"platform");const setup=saveSocialOAuthSetup(input);
      const final=await fresh(actor,"platform");authority.assertCurrent(final,actor,"platform");return issue(actor,{ok:true as const,tenant_id:actor.tenantId,setup,secretsExposed:false},"platform");
    },
    async diagnostics(actor:LegacySocialActor) {actor=captureActor(actor);await fresh(actor,"platform");const diagnostics=getSuperAdminSocialDiagnostics();const lease=await fresh(actor,"platform");authority.assertCurrent(lease,actor,"platform");return issue(actor,{ok:true as const,tenant_id:actor.tenantId,diagnostics},"platform");},
    async start(actor:LegacySocialActor,input:SocialAccountStart&{platform:SocialAnalyticsPlatform}) {
      actor=captureActor(actor);
      const {platform,...account}=structuredClone(input);
      const operation=createLegacySocialOperation(actor,authority);await operation.admit();generic(platform);validateLegacySocialCallback(getLegacySocialApplicationSnapshot(platform).redirectUri);
      const oauth=await createSocialOAuthStart(platform,actor.tenantId,operation,account), receipt=await issuedAttempt(actor,oauth.attemptId);
      if(receipt.attempt.phase!=="pending")return issue(actor,{...receipt,recovered:true as const},"manage",issued.get(receipt)!.guards);
      return issue(actor,{ok:true as const,tenant_id:actor.tenantId,external_send:false,approval_executed:false,oauth},"manage",issued.get(receipt)!.guards);
    },
    async complete(actor:LegacySocialActor,input:{attemptId:string;attemptVersion:1;state:string;code:string}) {
      actor=captureActor(actor);input=structuredClone(input);
      const before=await issuedAttempt(actor,input.attemptId);if(before.attempt.phase!=="pending")return before;
      const operation=createLegacySocialOperation(actor,authority);
      try {await completeSocialOAuthCallback(input,operation,fetcher);}
      catch(error) {if((error as {code?:string})?.code==="SOCIAL_ATTEMPT_UNAVAILABLE") {const current=await issuedAttempt(actor,input.attemptId);if(current.attempt.phase==="exchanging"||current.attempt.phase==="completed")return current;}throw error;}
      return issuedAttempt(actor,input.attemptId);
    },
    attempt:issuedAttempt,
    async cancel(actor:LegacySocialActor,id:string) {actor=captureActor(actor);const operation=createLegacySocialOperation(actor,authority);await operation.admit();const platform=socialAuthorizationAttemptPlatform(id,actor);generic(platform);
      const app=getLegacySocialApplicationSnapshot(platform);await cancelSocialAuthorizationAttempt(id,{actor,appDigest:app.configurationDigest,admit:async()=>{await operation.admit();if(getLegacySocialApplicationSnapshot(platform).configurationDigest!==app.configurationDigest)fail("SOCIAL_APP_CHANGED");}});return issuedAttempt(actor,id);},
    async organization(actor:LegacySocialActor,input:{attemptId:string;attemptVersion:1;selectionId:string;organizationId:string}) {
      actor=captureActor(actor);input=structuredClone(input);
      const before=await issuedAttempt(actor,input.attemptId);if(before.attempt.phase!=="selecting")return before;
      if(before.attempt.platform!=="linkedin")fail("SOCIAL_INPUT",400);
      await completeSocialLinkedInOrganizationSelection({attemptId:input.attemptId,selectionId:input.selectionId,organizationId:input.organizationId},createLegacySocialOperation(actor,authority),fetcher);return issuedAttempt(actor,input.attemptId);
    },
    async disconnect(actor:LegacySocialActor,input:{platform:SocialAnalyticsPlatform;connectionId:string;expectedRevision:number}) {actor=captureActor(actor);const {platform,...target}=structuredClone(input);generic(platform);const operation=createLegacySocialOperation(actor,authority);await operation.admit();const result=await disconnectSocialOAuth(platform,actor.tenantId,operation,target);
      const fence=prepareSocialConnectionAbsenceFence(platform,actor.tenantId,target.connectionId);await operation.admit();fence.assertCurrent();
      if(getStoredSocialConnection(platform,actor.tenantId,target.connectionId))fail("SOCIAL_CONNECTION_CHANGED");return issue(actor,{ok:true as const,...result},"manage",[fence]);},
    async sync(actor:LegacySocialActor,input:{platform:SocialAnalyticsPlatform;connectionId:string;expectedRevision:number}) {actor=captureActor(actor);const {platform,...target}=structuredClone(input);generic(platform);const operation=createLegacySocialOperation(actor,authority);await operation.admit();const analytics=await syncSocialAnalytics(platform,fetcher,actor.tenantId,operation,target),current=getStoredSocialConnection(platform,actor.tenantId,target.connectionId);
      if(!current||current.incarnation!==analytics.connectionIncarnation||current.revision!==analytics.connectionRevision)fail("SOCIAL_CONNECTION_CHANGED");
      const fence=prepareSocialConnectionReadFence(socialConnectionRef(current,actor.tenantId),{requireUnexpired:true});let historySaved=false,dropped=0;
      try {const saved=await appendSocialAnalyticsObservation({tenantId:actor.tenantId,snapshot:analytics,admit:operation.admit,overflowPolicy:"drop_oldest"});historySaved=true;dropped=saved.dropped||0;}catch{/* Current role/source are still required before a held result can return. */}
      await operation.admit();fence.assertCurrent();return issue(actor,{ok:true as const,tenant_id:actor.tenantId,read_only:true,connectionId:current.incarnation,revision:current.revision,analytics,history_saved:historySaved,history_dropped:dropped,
        ...(!historySaved?{history_reason:"History was not retained. Review current account authority and history storage before relying on trends."}:{})},"manage",[fence]);},
    async insights(actor:LegacySocialActor) {actor=captureActor(actor);const lease=await fresh(actor,"read"),rows=listStoredSocialAccounts(actor.tenantId),sourceFence=prepareSocialConnectionReadFence(rows),insights=await getSocialAudienceInsights(actor.tenantId,{admit:async()=>{await fresh(actor,"read");}}),historyFence=prepareSocialAnalyticsHistoryReadFence(insights);
      await finalRead(actor,lease,[sourceFence,historyFence]);return issue(actor,{ok:true as const,tenant_id:actor.tenantId,insights},"read",[sourceFence,historyFence],{canManage:lease.canManage});},
  };
}
export type LegacySocialService = ReturnType<typeof createLegacySocialService>;
