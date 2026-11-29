import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MembershipRole } from "@prisma/client";

// Supply a disposable local Postgres database with the repository migrations applied.
const testDatabase = process.env.PHANTOMFORCE_CHICAGOSHOTS_TEST_DATABASE_URL;
assert(testDatabase, "PHANTOMFORCE_CHICAGOSHOTS_TEST_DATABASE_URL is required.");
const database = new URL(testDatabase);
assert.equal(database.protocol, "postgresql:");
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.pathname, "/phantomforce_chicagoshots_crm_test");

const tempDir = await mkdtemp(join(tmpdir(), "phantom-chicagoshots-crm-test-"));
const inquiryFile = join(tempDir, "inquiries.json");
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: testDatabase,
  PHANTOMFORCE_ACCESS_REPOSITORY: "",
  PHANTOMFORCE_AUTH_PROVIDER: "database",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true",
  PHANTOMFORCE_ENABLE_DEMO_AUTH: "false",
  PHANTOMFORCE_SEED_DEV_IDENTITIES: "false",
  PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_SESSION_SECRET: randomUUID(),
  PHANTOMFORCE_SERVER_LISTEN: "false",
  PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_CHICAGOSHOTS_INQUIRY_FILE: inquiryFile,
});

const { app } = await import("../src/index.js");
const { prisma } = await import("../src/access/prisma-runtime.js");
const { assignOrgPlan, syncPlanCatalog } = await import("../src/access/entitlements.js");
const { mintDatabaseSessionToken } = await import("../src/access/session.js");
const { DB_SESSION_PREFIX } = await import("../src/access/user-accounts.js");
const { RETIRED_OCCASIONALLY_ODD_TENANT_ID: retiredOrgId } = await import("../src/business-workspaces/business-scope.js");
const { createChicagoShotsInquiry } = await import("../src/phantom-ai/chicagoshots-inquiry-store.js");
const { CHICAGOSHOTS_WORKSPACE_ID: orgId, findChicagoShotsInquiryContacts } = await import("../src/phantom-ai/chicagoshots-inquiry-crm.js");
assert(prisma);
const db = prisma;
const foreignOrgId = "foreign-crm-fixture";
const userIds: string[] = [];
const inquiryIds: string[] = [];
const emailPrefix = randomUUID();
let createdForeignOrg = false;
let createdRetiredOrg = false;

async function headers(organization: string, role: MembershipRole, options: { additionalOrg?: string; platformOwner?: boolean } = {}) {
  const user = await db.user.create({
    data: { email: `${randomUUID()}@example.test`, activeOrgId: organization, isSuperAdmin: options.platformOwner ?? false },
  });
  userIds.push(user.id);
  await db.membership.create({ data: { orgId: organization, userId: user.id, role } });
  if (options.additionalOrg) await db.membership.create({ data: { orgId: options.additionalOrg, userId: user.id, role } });
  const session = await db.authSession.create({
    data: { userId: user.id, activeOrgId: organization, expiresAt: new Date(Date.now() + 60_000) },
  });
  const bearer = mintDatabaseSessionToken(`${DB_SESSION_PREFIX}${session.id}`);
  assert(bearer);
  return { authorization: `${bearer.tokenType} ${bearer.token}` };
}

function convert(inquiryId: string, auth?: Record<string, string>) {
  return app.inject({ method: "POST", url: `/phantom-ai/ops/chicagoshots/inquiries/${inquiryId}/crm`, headers: auth });
}

async function inquiry(email: string) {
  const result = await createChicagoShotsInquiry({
    idempotencyKey: randomUUID(),
    name: "Fixture client",
    email,
    projectType: "Sports photography",
    eventDate: "2027-01-02",
    message: "Coverage for the full game.",
  });
  inquiryIds.push(result.inquiry.id);
  return result.inquiry;
}

try {
  assert.equal(await db.contact.count(), 0, "A fresh isolated test database is required.");
  await db.org.upsert({ where: { id: orgId }, create: { id: orgId, name: "ChicagoShots fixture" }, update: {} });
  await db.org.create({ data: { id: foreignOrgId, name: "Foreign fixture" } });
  createdForeignOrg = true;
  await syncPlanCatalog();
  await Promise.all([orgId, foreignOrgId].map(async (id) => {
    const assignment = await assignOrgPlan({ orgId: id, planKey: "professional", status: "active" });
    assert(assignment.ok);
  }));

  const [owner, admin, member, foreign] = await Promise.all([
    headers(orgId, "owner"), headers(orgId, "admin"), headers(orgId, "member"), headers(foreignOrgId, "owner"),
  ]);
  const first = await inquiry(`${emailPrefix}-new@example.test`);
  const sameEmail = await inquiry(`${emailPrefix}-NEW@example.test`);

  assert.equal((await convert(first.id)).statusCode, 401);
  assert.equal((await convert(first.id, member)).statusCode, 403);
  assert.equal((await convert(first.id, foreign)).statusCode, 403);
  assert.equal((await convert(first.id, { ...foreign, "x-phantomforce-business": orgId })).statusCode, 403);
  assert.equal((await convert("invalid-id", owner)).statusCode, 400);
  assert.equal((await convert(randomUUID(), owner)).statusCode, 404);
  assert.equal(await db.contact.count({ where: { orgId } }), 0);
  console.log("PASS: Anonymous, non-manager and foreign organization writes are denied.");

  const elsewhere = await db.contact.create({ data: { orgId: foreignOrgId, name: "Foreign contact", email: first.email } });
  const concurrent = await Promise.all([convert(first.id, owner), convert(first.id, admin), convert(sameEmail.id, admin)]);
  assert.deepEqual(concurrent.map((response) => response.statusCode).sort(), [200, 200, 201]);
  const created = concurrent.find((response) => response.statusCode === 201)!.json();
  assert.equal(typeof created.contactId, "string");
  assert.notEqual(created.contactId, elsewhere.id);
  assert.deepEqual(created, { ok: true, result: "created", contactId: created.contactId });
  for (const response of concurrent.filter((item) => item.statusCode === 200)) {
    assert.deepEqual(response.json(), { ok: true, result: "existing", contactId: created.contactId });
  }
  assert.equal(await db.contact.count({ where: { orgId } }), 1);
  const contact = await db.contact.findUniqueOrThrow({ where: { id: created.contactId } });
  assert.equal(contact.source, "ChicagoShots.com");
  assert.match(contact.notes ?? "", /Sports photography\nEvent date: 2027-01-02/);
  const crm = await app.inject({ method: "GET", url: `/orgs/${orgId}/crm`, headers: admin });
  assert.equal(crm.statusCode, 200);
  assert.deepEqual(crm.json<{ contacts: Array<{ id: string }> }>().contacts.map((item) => item.id), [created.contactId]);
  console.log("PASS: Concurrent conversions create one scoped CRM contact and return a stable receipt.");

  const existing = await db.contact.create({
    data: { orgId, name: "Edited contact", email: `${emailPrefix}-EXISTING@example.test`, notes: "Keep this CRM history", status: "follow-up" },
  });
  const third = await inquiry(`${emailPrefix}-existing@example.test`);
  assert.deepEqual((await convert(third.id, admin)).json(), { ok: true, result: "existing", contactId: existing.id });
  assert.deepEqual(await db.contact.findUnique({ where: { id: existing.id } }), existing);
  await db.contact.update({ where: { id: existing.id }, data: { email: `${emailPrefix}-edited@example.test` } });
  assert.deepEqual((await convert(third.id, owner)).json(), { ok: true, result: "existing", contactId: existing.id });
  const links = await findChicagoShotsInquiryContacts(db, [first, sameEmail, third]);
  assert.equal(links.get(first.id)?.contactId, created.contactId);
  assert.equal(links.get(sameEmail.id)?.contactId, created.contactId);
  assert.equal(links.get(third.id)?.contactId, existing.id);
  assert.equal(await db.auditEvent.count({ where: { orgId, targetType: "chicagoshots_inquiry" } }), 3);
  console.log("PASS: Existing contacts are preserved and stay linked when their email changes.");

  await db.org.create({ data: { id: retiredOrgId, name: "Retired fixture" } });
  createdRetiredOrg = true;
  const [both, other, retiredOnly, platformOwner] = await Promise.all([
    headers(retiredOrgId, "owner", { additionalOrg: orgId }),
    headers(retiredOrgId, "owner", { additionalOrg: foreignOrgId }),
    headers(retiredOrgId, "owner"),
    headers(retiredOrgId, "owner", { platformOwner: true }),
  ]);
  for (const { auth, expectedOrgId } of [
    { auth: both, expectedOrgId: orgId },
    { auth: other, expectedOrgId: foreignOrgId },
    { auth: retiredOnly, expectedOrgId: null },
    { auth: platformOwner, expectedOrgId: orgId },
  ]) {
    const session = await app.inject({ method: "GET", url: "/session", headers: auth });
    assert.equal(session.statusCode, 200);
    assert.equal(session.json().session.orgId, expectedOrgId);
    assert(!session.json().session.memberships.some((item: { orgId: string }) => item.orgId === retiredOrgId));
    const catalog = await app.inject({ method: "GET", url: "/api/business-workspaces", headers: auth });
    assert.equal(catalog.statusCode, 200);
    assert.equal(catalog.json().activeTenantId, expectedOrgId);
    assert(!catalog.json().workspaces.some((item: { tenantId: string }) => item.tenantId === retiredOrgId));
    const denied = await app.inject({ method: "POST", url: "/auth/switch-org", headers: auth, payload: { orgId: retiredOrgId } });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.json().error, "org_not_found");
  }
  assert.equal(await db.authSession.count({ where: { activeOrgId: retiredOrgId } }), 4);
  assert.equal(await db.membership.count({ where: { orgId: retiredOrgId } }), 4);
  assert.equal(await db.user.count({ where: { activeOrgId: retiredOrgId } }), 4);
  console.log("PASS: Retired workspaces disappear from database-auth choices and earlier sessions resolve to an authorized workspace.");
} finally {
  await app.close();
  if (inquiryIds.length) {
    await db.auditEvent.deleteMany({ where: { orgId, targetType: "chicagoshots_inquiry", targetId: { in: inquiryIds } } });
    await db.contact.deleteMany({ where: { orgId, email: { startsWith: emailPrefix } } });
  }
  if (userIds.length) await db.user.deleteMany({ where: { id: { in: userIds } } });
  if (createdForeignOrg) await db.org.delete({ where: { id: foreignOrgId } });
  if (createdRetiredOrg) await db.org.delete({ where: { id: retiredOrgId } });
  await db.$disconnect();
  await rm(inquiryFile, { force: true });
  await rmdir(tempDir);
}
