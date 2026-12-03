import assert from "node:assert/strict";
import type { AccessSession } from "../src/access/session.js";
import { createCustomRecordAuthority } from "../src/business-workspaces/custom-records-access.js";

const tenantId = "hot-flash-docs", userId = "fixture-record-owner", authSessionId = "fixture-record-session";
const baseline: AccessSession = { id: "db:" + authSessionId, authSessionId, userId, label: "Synthetic", role: "client", canManageAccess: false,
  orgId: tenantId, subscriptionActive: true, memberships: [{ orgId: tenantId, orgName: "Synthetic", role: "owner" }] };
let current: AccessSession | undefined = structuredClone(baseline), paid = true, afterBilling: (() => void) | null = null, reads = 0, checks = 0;
const actor = { tenantId, userId, authSessionId };
const authority = createCustomRecordAuthority(actor, { loadCurrentSession: async id => { reads++; assert.equal(id, authSessionId); return current && structuredClone(current); },
  canWrite: async session => { assert.equal(session.businessTenantId, tenantId); assert.equal(session.orgId, tenantId); assert.equal(session.clientId, tenantId); afterBilling?.(); return paid; } });
const equal = (left: unknown, right: unknown, reason?: string) => { assert.deepEqual(left, right, reason); checks++; };
const denied = async (action: "view" | "create" | "edit" | "archive" = "view") => { await assert.rejects(authority(null, action), { code: "CUSTOM_RECORDS_AUTHORITY" }); checks++; };
const reset = () => { current = structuredClone(baseline); paid = true; afterBilling = null; };

equal(await authority(null, "view"), { actorId: userId, sessionId: authSessionId, role: "owner", canWrite: true });
equal(reads, 2, "Authority is reread after the awaited entitlement decision");
paid = false;
equal((await authority(null, "view")).canWrite, false, "Read access does not require a paid write grant");
for (const action of ["create", "edit", "archive"] as const) await denied(action);
reset();
afterBilling = () => { current!.memberships![0].role = "client"; };
equal((await authority(null, "view")).role, "client", "The exact fresh role reaches object-level permission checks");
reset(); afterBilling = () => { current!.memberships![0].role = "client"; }; await denied("create");
reset(); afterBilling = () => { current!.userId = "different-owner"; }; await denied();
reset(); afterBilling = () => { current!.authSessionId = "different-session"; }; await denied();
reset(); afterBilling = () => { current!.id = "legacy-api-key"; }; await denied();
reset(); afterBilling = () => { current = undefined; }; await denied();
reset(); afterBilling = () => { current!.memberships = []; current!.isSuperAdmin = true; current!.role = "admin"; }; await denied();
reset(); afterBilling = () => { current!.memberships!.push({ ...current!.memberships![0] }); }; await denied();
reset(); current!.memberships![0].orgId = "gridiron-queens"; await denied();
reset(); current!.memberships![0].role = "manager";
equal((await authority(null, "view")).role, "manager"); await denied("edit");
reset(); current!.id = "legacy-key";
const before = reads; await denied(); equal(reads - before, 1, "A non-database first identity cannot reach billing or a second account");
reset(); actor.tenantId = "gridiron-queens"; actor.userId = "other-user"; actor.authSessionId = "other-session";
equal((await authority(null, "view")).actorId, userId, "Caller mutation cannot retarget captured actor scope");
assert.throws(() => createCustomRecordAuthority({ tenantId: "occasionally-odd", userId, authSessionId }), { code: "CUSTOM_RECORDS_AUTHORITY" }); checks++;
assert.throws(() => createCustomRecordAuthority({ tenantId: "../other", userId, authSessionId }), { code: "CUSTOM_RECORDS_AUTHORITY" }); checks++;
console.log(`Shared Records current-account authority: ${checks} passed; no database/provider calls.`);
