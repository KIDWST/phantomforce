import assert from "node:assert/strict";
import { createLegacySocialAuthority, legacySocialActorFromSession, type LegacySocialActor, type LegacySocialCurrentLogin } from "../src/connectors/legacy-social-authority.js";
import { createLegacySocialOperation, assertLegacySocialOperation, legacySocialAuthorizedFetcher } from "../src/connectors/legacy-social-operation.js";
let checks = 0, at = Date.UTC(2026, 10, 30), role = "owner", userId = "fixture-owner", sessionId = "fixture-current-session-123456789", revoked = false, memberships: Array<{orgId: string;role: string}> | null = null;
const actor: LegacySocialActor = { tenantId: "hot-flash-docs", actorId: userId, sessionId };
const reader = async (): Promise<LegacySocialCurrentLogin> => ({ id: sessionId, userId, expiresAt: new Date(at + 60_000), revokedAt: revoked ? new Date(at) : null, isPlatformOwner: true, memberships: memberships || [{ orgId: actor.tenantId, role }] });
const authority = createLegacySocialAuthority({ loadLogin: reader, now: () => at });
const check = (value: unknown, label: string) => { assert.ok(value,label); checks++; };
async function denied(work: Promise<unknown>) { await assert.rejects(work, { code: "SOCIAL_AUTHORITY" }); checks++; }
const lease = await authority.requireCurrent(actor,"manage"); authority.assertCurrent(lease,actor,"manage"); check(lease.canManage,"An actual exact owner can manage");
assert.throws(() => authority.assertCurrent({...lease},actor,"manage"), { code:"SOCIAL_AUTHORITY" }); checks++;
for(const changed of [{...actor,tenantId:"gridiron-queens"},{...actor,actorId:"another-owner"},{...actor,sessionId:"another-session-123456789"}]) { assert.throws(()=>authority.assertCurrent(lease,changed,"manage"),{code:"SOCIAL_AUTHORITY"}); checks++; }
assert.throws(()=>authority.assertCurrent(lease,actor,"read"),{code:"SOCIAL_AUTHORITY"}); checks++;
for(role of ["member","client"]) { await denied(authority.requireCurrent(actor,"manage")); check(!(await authority.requireCurrent(actor,"read")).canManage,"Read membership does not become management"); }
role="admin"; check((await authority.requireCurrent(actor,"manage")).canManage,"A current exact workspace admin can manage");
memberships=[]; await denied(authority.requireCurrent(actor,"read")); await denied(authority.requireCurrent(actor,"manage")); check((await authority.requireCurrent(actor,"platform")).role==="","Platform setup is distinct from brand membership");
memberships=[{orgId:actor.tenantId,role:"owner"},{orgId:actor.tenantId,role:"member"}]; await denied(authority.requireCurrent(actor,"manage"));
memberships=null; role="owner"; revoked=true; await denied(authority.requireCurrent(actor,"manage")); revoked=false;
userId="another-user"; await denied(authority.requireCurrent(actor,"manage")); userId=actor.actorId;
const expiring=await authority.requireCurrent(actor,"manage"); at+=30_000; assert.throws(()=>authority.assertCurrent(expiring,actor,"manage"),{code:"SOCIAL_AUTHORITY"}); checks++;
const rollback=await authority.requireCurrent(actor,"manage"); at--; assert.throws(()=>authority.assertCurrent(rollback,actor,"manage"),{code:"SOCIAL_AUTHORITY"}); checks++;
await denied(authority.requireCurrent({...actor,tenantId:"occasionally-odd"},"manage"));
assert.throws(()=>legacySocialActorFromSession({id:"demo",label:"Demo",role:"admin",canManageAccess:true},actor.tenantId),{code:"SOCIAL_AUTHORITY"}); checks++;
const captured=legacySocialActorFromSession({id:"db:"+actor.sessionId,label:"Current",role:"client",canManageAccess:false,userId:actor.actorId,authSessionId:actor.sessionId},actor.tenantId); check(Object.isFrozen(captured)&&captured.tenantId===actor.tenantId,"Only exact authenticated DB identity is captured; role still reloads");
const operation=createLegacySocialOperation(actor,authority); assert.throws(()=>assertLegacySocialOperation(operation,actor.tenantId),{code:"SOCIAL_AUTHORITY"}); checks++;
await operation.admit(); assertLegacySocialOperation(operation,actor.tenantId); checks++;
assert.throws(()=>assertLegacySocialOperation({...operation},actor.tenantId),{code:"SOCIAL_AUTHORITY"}); checks++;
assert.throws(()=>assertLegacySocialOperation(operation,"gridiron-queens"),{code:"SOCIAL_AUTHORITY"}); checks++;
let calls=0; role="member"; await denied(legacySocialAuthorizedFetcher(operation,async()=>{calls++; return Response.json({ok:true});})("https://fixture.invalid")); check(calls===0,"A newly demoted manager cannot start another provider step");
role="owner"; await denied(legacySocialAuthorizedFetcher(operation,async()=>{calls++; role="member"; return Response.json({private:"held"});})("https://fixture.invalid")); check(calls===1,"A late demotion cannot return the held provider response");
console.log(`PASS legacy social authority: ${checks} current login/exact workspace/role/lease checks; synthetic database only.`);
