import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { businessProfiles, authorizedBusinessWorkspaces, bindBusinessRequest } from "../src/business-workspaces/business-scope.js";
import { createBusinessRecord, listBusinessRecords } from "../src/business-workspaces/business-records.js";
import type { AccessSession } from "../src/access/session.js";

process.env.PHANTOMFORCE_BUSINESS_WORKSPACES = "";
const tenants = ["hot-flash-docs", "gridiron-queens"];
const owner: AccessSession = { id: "audience-owner", label: "Fixture owner", role: "admin", canManageAccess: true, isSuperAdmin: true };
const viewer: AccessSession = { id: "audience-viewer", label: "Fixture viewer", role: "client", orgId: tenants[0], memberships: [{ orgId: tenants[0], orgName: "Hot Flash Docs", role: "member" }] };
const root = await mkdtemp(join(tmpdir(), "pf-audience-business-"));
try {
  const catalog = authorizedBusinessWorkspaces(owner);
  assert.ok(tenants.every(id => catalog.some(item => item.tenantId === id && item.businessId === id)));
  assert.ok(!catalog.some(item => item.tenantId === "occasionally-odd"));
  assert.deepEqual(authorizedBusinessWorkspaces(viewer).map(item => item.tenantId), [tenants[0]]);
  const request = (tenant: string) => ({ headers: { "x-phantomforce-business": tenant }, url: "/api/business-workspaces/records", query: {}, body: {}, params: {} });
  assert.throws(() => bindBusinessRequest(request(tenants[1]), viewer), /access to this business/);
  for (const tenant of tenants) {
    const stage = tenant === "hot-flash-docs" ? "recording" : "production";
    const record = await createBusinessRecord(tenant, { kind: "project", title: `${tenant} private plan`, status: stage }, owner.id, root);
    assert.equal(record.tenantId, tenant);
    await assert.rejects(createBusinessRecord(tenant, { kind: "project", title: "Invalid stage", status: "shipped" }, owner.id, root), /configured for this business/);
    await assert.rejects(createBusinessRecord(tenant, { kind: "project", title: "Fabricated publication", status: "published" }, owner.id, root), /connected workflow/);
  }
  const first = await listBusinessRecords(tenants[0], root);
  const second = await listBusinessRecords(tenants[1], root);
  assert.equal(first.length, 1); assert.equal(second.length, 1);
  assert.notEqual(first[0].id, second[0].id);
  assert.ok(first.every(item => !item.title.includes(tenants[1])));
  assert.ok(second.every(item => !item.title.includes(tenants[0])));
  const dry = spawnSync(process.execPath, ["--import", "tsx", "server/scripts/migrate-business-workspaces.ts", "--tenant-id", tenants[0], "--tenant-id", tenants[1]], {
    cwd: new URL("../../", import.meta.url), env: { ...process.env, DATABASE_URL: undefined }, encoding: "utf8", windowsHide: true,
  });
  assert.equal(dry.status, 0, dry.stderr);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.databaseContacted, false);
  assert.deepEqual(plan.plan.map((item: { tenantId: string }) => item.tenantId), tenants);
  assert.ok(businessProfiles().some(profile => profile.name === "Hot Flash Docs"));
  assert.ok(businessProfiles().some(profile => profile.name === "Gridiron Queens"));
  const retired = spawnSync(process.execPath, ["--import", "tsx", "server/scripts/migrate-business-workspaces.ts", "--tenant-id", "occasionally-odd"], { cwd: new URL("../../", import.meta.url), encoding: "utf8", windowsHide: true });
  assert.notEqual(retired.status, 0); assert.match(retired.stderr, /Retired workspaces/);
  console.log("Audience workspace isolation, workflows, additive offline bootstrap and retirement guards passed.");
} finally { await rm(root, { recursive: true, force: true }); }
