import assert from "node:assert/strict";
import { createWebsiteSourceAuthority, type WebsiteSourceCurrentLogin } from "../src/business-workspaces/website-source-authority.js";

let checks = 0, now = Date.now(), reads = 0;
const actor = { tenantId: "hot-flash-docs", userId: "fixture-owner", authSessionId: "fixture-original-login" };
const original = (): WebsiteSourceCurrentLogin => ({ id: actor.authSessionId, userId: actor.userId, expiresAt: new Date(now + 60_000), revokedAt: null, memberships: [{ orgId: actor.tenantId, role: "owner" }] });
let row: WebsiteSourceCurrentLogin | null = original();
const authority = createWebsiteSourceAuthority({ now: () => now, loadLogin: async id => { reads++; assert.equal(id, actor.authSessionId); return row; } });
const denied = async (work: Promise<unknown>, code = "WEBSITE_AUTHORITY") => { await assert.rejects(work, { code }); checks++; };

const lease = await authority.requireCurrent(actor, "manage");
assert.equal(lease.canManage, true); checks++;
authority.assertCurrent(lease, actor, "manage"); checks++;
assert.throws(() => authority.assertCurrent({ ...lease }, actor, "manage"), { code: "WEBSITE_AUTHORITY" }); checks++;
assert.throws(() => authority.assertCurrent(lease, { ...actor, tenantId: "gridiron-queens" }, "manage"), { code: "WEBSITE_AUTHORITY" }); checks++;
assert.throws(() => authority.assertCurrent(lease, { ...actor, userId: "other-owner" }, "manage"), { code: "WEBSITE_AUTHORITY" }); checks++;
assert.throws(() => authority.assertCurrent(lease, { ...actor, authSessionId: "fixture-other-login" }, "manage"), { code: "WEBSITE_AUTHORITY" }); checks++;
assert.throws(() => authority.assertCurrent(lease, actor, "read"), { code: "WEBSITE_AUTHORITY" }); checks++;
for (const role of ["owner", "admin", "member", "client"]) {
  row = original(); row.memberships[0]!.role = role;
  const read = await authority.requireCurrent(actor, "read");
  assert.equal(read.canManage, role === "owner" || role === "admin"); checks++;
  if (role === "member" || role === "client") await denied(authority.requireCurrent(actor, "manage"));
  else { await authority.requireCurrent(actor, "manage"); checks++; }
}
for (const change of [
  (value: WebsiteSourceCurrentLogin) => { value.id = "fixture-other-login"; },
  (value: WebsiteSourceCurrentLogin) => { value.userId = "wrong-db-user"; },
  (value: WebsiteSourceCurrentLogin) => { value.revokedAt = new Date(now); },
  (value: WebsiteSourceCurrentLogin) => { value.expiresAt = new Date(now); },
  (value: WebsiteSourceCurrentLogin) => { value.memberships = [{ orgId: "gridiron-queens", role: "owner" }]; },
  (value: WebsiteSourceCurrentLogin) => { value.memberships.push({ orgId: actor.tenantId, role: "owner" }); },
  (value: WebsiteSourceCurrentLogin) => { value.memberships[0]!.role = "superadmin"; },
]) { row = original(); change(row); await denied(authority.requireCurrent(actor, "read")); }
row = null; await denied(authority.requireCurrent(actor, "read"));
const before = reads;
for (const tenantId of ["occasionally-odd", "../other", "", "a".repeat(81)]) await denied(authority.requireCurrent({ ...actor, tenantId }, "read"));
assert.equal(reads, before); checks++;
row = original();
const timed = await authority.requireCurrent(actor, "read"); now += 30_001;
assert.throws(() => authority.assertCurrent(timed, actor, "read"), { code: "WEBSITE_AUTHORITY" }); checks++;
row = original(); const rollback = await authority.requireCurrent(actor, "read"); now--;
assert.throws(() => authority.assertCurrent(rollback, actor, "read"), { code: "WEBSITE_AUTHORITY" }); checks++;
const unavailable = createWebsiteSourceAuthority({ loadLogin: async () => { throw Error("PRIVATE_DATABASE_DETAILS"); } });
await assert.rejects(unavailable.requireCurrent(actor, "read"), error => { assert.ok(!String(error).includes("PRIVATE_DATABASE")); return (error as { code?: string }).code === "WEBSITE_UNAVAILABLE"; }); checks++;
console.log(`PASS website source authority: ${checks} exact current database login/workspace/role/lease checks; synthetic database only.`);
