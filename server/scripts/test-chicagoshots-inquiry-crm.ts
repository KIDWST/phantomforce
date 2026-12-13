import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, rmdir } from "node:fs/promises";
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
const bookingRoot = join(tempDir, "project-booking");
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
  PHANTOMFORCE_PROJECT_BOOKING_DATA_DIR: bookingRoot,
  PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR: join(tempDir, "social"),
  PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET: randomUUID() + randomUUID(),
});

const { app } = await import("../src/index.js");
const { prisma } = await import("../src/access/prisma-runtime.js");
const { assignOrgPlan, syncPlanCatalog } = await import("../src/access/entitlements.js");
const { mintDatabaseSessionToken } = await import("../src/access/session.js");
const { DB_SESSION_PREFIX } = await import("../src/access/user-accounts.js");
const { RETIRED_OCCASIONALLY_ODD_TENANT_ID: retiredOrgId } = await import("../src/business-workspaces/business-scope.js");
const { createChicagoShotsInquiry } = await import("../src/phantom-ai/chicagoshots-inquiry-store.js");
const { createProjectBookingStore } = await import("../src/business-workspaces/project-booking-storage.js");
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
  return { authorization: `${bearer.tokenType} ${bearer.token}`, "x-phantomforce-session": session.id };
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


  const bookingPath = "/api/business-workspaces/project-booking";
  const publicBooking = "/api/public/chicagoshots/booking-form";
  const privateBookingHeaders = { origin: "https://app.phantomforce.online", "x-phantomforce-business": orgId };
  const config = (await app.inject({ url: publicBooking })).json().form;
  const bookingStore = createProjectBookingStore({ root: bookingRoot, authorize: async () => true });
  async function requestFor(email: string, attribution?: Record<string, string>) {
    const result = await app.inject({
      method: "POST",
      url: publicBooking + "/submissions",
      headers: { origin: "https://chicagoshots.com" },
      payload: {
        idempotencyKey: randomUUID(),
        formId: config.formId,
        formVersion: config.version,
        formDigest: config.digest,
        answers: {
          name: "Reviewed fixture buyer",
          email,
          phone: "555-0100",
          project_type: "Sports or athlete",
          project_brief: "Private original request detail",
        },
        startedAt: Date.now() - 10000,
        ...(attribution ? { attribution } : {}),
      },
    });
    assert.equal(result.statusCode, 201, result.body);
    assert(!result.body.includes("sourceEvidence"));
    return String(result.json().submission.id);
  }
  async function proofFor(id: string) {
    return bookingStore.transaction(null, "read", tx => {
      const source = tx.doc.submissions.find(row => row.id === id);
      assert(source);
      return { expectedRevision: source.revision, formDigest: source.formDigest, contentHash: source.contentHash };
    });
  }
  function saveClient(requestId: string, payload: unknown, signed?: Record<string, string>, headers = privateBookingHeaders) {
    return app.inject({
      method: "POST",
      url: bookingPath + "/submissions/" + requestId + "/client",
      headers: { ...headers, ...signed },
      payload: payload as object,
    });
  }
  const projectEmail = emailPrefix + "-PROJECT@example.test";
  const projectId = await requestFor(projectEmail, {
    campaignTag: "pilot-winter-league", utmSource: "email", utmMedium: "outreach",
    landingUrl: "https://chicagoshots.com/sports/?fixture=private", referrerUrl: "https://outside.example/private",
  });
  const otherProjectId = await requestFor(projectEmail.toLowerCase());
  const matchId = await requestFor(emailPrefix + "-client-match@example.test");
  const ambiguousId = await requestFor(emailPrefix + "-client-ambiguous@example.test");
  const prospectId = await requestFor(emailPrefix + "-client-prospect@example.test");
  const requestFile = join(bookingRoot, (await readdir(bookingRoot)).find(name => /^project-booking_.*\.json$/u.test(name))!);
  const originalBriefBytes = await readFile(requestFile);
  const privateList = await app.inject({ url: bookingPath + "/submissions", headers: { ...privateBookingHeaders, ...owner } });
  const privateDetail = await app.inject({ url: bookingPath + "/submissions/" + projectId, headers: { ...privateBookingHeaders, ...admin } });
  const deniedDetail = await app.inject({ url: bookingPath + "/submissions/" + projectId, headers: { ...privateBookingHeaders, ...member } });
  const expectedSource = { campaign: "pilot-winter-league", source: "email", medium: "outreach", landingPath: "/sports" };
  assert.equal(privateList.statusCode, 200);
  assert.equal(privateDetail.statusCode, 200);
  assert.deepEqual(privateList.json().submissions.find((row: { id: string }) => row.id === projectId).sourceEvidence, expectedSource);
  assert.deepEqual(privateDetail.json().submission.sourceEvidence, expectedSource);
  assert(!Object.hasOwn(privateList.json().submissions.find((row: { id: string }) => row.id === otherProjectId), "sourceEvidence"));
  assert(!privateList.body.includes("outside.example") && !privateList.body.includes("fixture=private"));
  assert.equal(deniedDetail.statusCode, 403);
  assert(!deniedDetail.body.includes("pilot-winter-league"));
  assert((await readFile(requestFile)).equals(originalBriefBytes));
  const proof = await proofFor(projectId);
  const otherProof = await proofFor(otherProjectId);
  const command = { ...proof, company: "Reviewed fixture club" };
  const foreignContact = await db.contact.create({
    data: { orgId: foreignOrgId, name: "Foreign club contact", email: projectEmail, status: "won" },
  });
  const before = await db.contact.count({ where: { orgId } });
  assert.equal((await saveClient(projectId, command)).statusCode, 401);
  assert.equal((await saveClient(projectId, command, member)).statusCode, 403);
  assert.equal((await saveClient(projectId, command, foreign)).statusCode, 403);
  assert.equal((await saveClient(projectId, command, owner, { ...privateBookingHeaders, origin: "https://untrusted.example" })).statusCode, 403);
  assert.equal((await saveClient(projectId, { ...command, email: "caller@example.test" }, admin)).statusCode, 400);
  const wrongSource = await saveClient(projectId, { ...command, contentHash: "0".repeat(64) }, owner);
  assert.equal(wrongSource.statusCode, 409);
  assert.equal(wrongSource.json().code, "PROJECT_BOOKING_CLIENT_SOURCE_CHANGED");
  const staleReview = await saveClient(projectId, { ...command, expectedRevision: proof.expectedRevision + 1 }, owner);
  assert.equal(staleReview.statusCode, 409);
  assert.equal(staleReview.json().code, "PROJECT_BOOKING_CLIENT_SOURCE_CHANGED");
  assert.equal(await db.contact.count({ where: { orgId } }), before);

  const saves = await Promise.all([saveClient(projectId, command, owner), saveClient(projectId, command, admin),
    saveClient(otherProjectId, { ...otherProof, company: command.company }, admin)]);
  assert(saves.every(result => result.statusCode === 200), saves.map(result => result.body).join("\n"));
  const outcomes = saves.map(result => result.json());
  assert.deepEqual(outcomes.map(result => result.result).sort(), ["created", "matched", "matched"]);
  const clientId = outcomes[0].contactId;
  assert(outcomes.every(result => result.contactId === clientId && result.tenant_id === orgId && result.canManage));
  assert.notEqual(clientId, foreignContact.id);
  assert.deepEqual(outcomes[0].source, { submissionId: projectId, formVersion: config.version,
    formDigest: proof.formDigest, contentHash: proof.contentHash, revision: 1 });
  assert.deepEqual(outcomes[2].source, { submissionId: otherProjectId, formVersion: config.version,
    formDigest: otherProof.formDigest, contentHash: otherProof.contentHash, revision: 1 });
  assert(saves.every(response => response.headers["cache-control"] === "private, no-store" &&
    !response.body.includes("Reviewed fixture buyer") && !response.body.includes(projectEmail)));
  assert.equal(await db.contact.count({ where: { orgId } }), before + 1);
  const client = await db.contact.findUniqueOrThrow({ where: { id: clientId } });
  assert.equal(client.email, projectEmail.toLowerCase());
  assert.equal(client.organization, command.company);
  assert.equal(client.name, "Reviewed fixture buyer");
  assert.equal(client.phone, "555-0100");
  assert.equal(client.status, "won");
  assert.equal(client.type, "client");
  assert.equal(client.notes, null);
  const recorded = await db.auditEvent.findMany({ where: { orgId, targetType: "chicagoshots_project_request" } });
  assert.deepEqual(recorded.map(row => row.targetId).sort(), [projectId, otherProjectId].sort());
  for (const row of recorded) {
    const recordedProof = row.targetId === projectId ? proof : otherProof;
    assert.deepEqual(row.payload, { contactId: clientId, formVersion: config.version, formDigest: recordedProof.formDigest,
      contentHash: recordedProof.contentHash, revision: 1 });
  }

  const match = await db.contact.create({
    data: { orgId, email: emailPrefix + "-CLIENT-MATCH@example.test", name: "Existing verified client", organization: "Existing club",
      status: "won", notes: "Keep my CRM history" },
  });
  const matched = await saveClient(matchId, { ...await proofFor(matchId), company: "Unapplied company" }, admin);
  assert.equal(matched.statusCode, 200, matched.body);
  assert.equal(matched.json().result, "matched");
  assert.equal(matched.json().contactId, match.id);
  assert.deepEqual(await db.contact.findUnique({ where: { id: match.id } }), match);

  const prospect = await db.contact.create({
    data: { orgId, email: emailPrefix + "-client-prospect@example.test", name: "Prospect that must remain a prospect" },
  });
  const closed = await saveClient(prospectId, await proofFor(prospectId), owner);
  assert.equal(closed.statusCode, 409);
  assert.equal(closed.json().code, "PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE");
  assert.deepEqual(await db.contact.findUnique({ where: { id: prospect.id } }), prospect);

  await db.contact.createMany({ data: [
    { orgId, email: emailPrefix + "-client-ambiguous@example.test", name: "Active match", status: "won" },
    { orgId, email: emailPrefix + "-CLIENT-AMBIGUOUS@example.test", name: "Second match" },
  ] });
  const ambiguous = await saveClient(ambiguousId, await proofFor(ambiguousId), owner);
  assert.equal(ambiguous.statusCode, 409);
  assert.equal(ambiguous.json().code, "PROJECT_BOOKING_CLIENT_MATCH_AMBIGUOUS");

  await db.contact.update({ where: { id: clientId }, data: { email: emailPrefix + "-client-edited@example.test" } });
  const retryAfterEdit = await saveClient(projectId, { ...command, company: "Ignore changed company on receipt" }, admin);
  assert.equal(retryAfterEdit.statusCode, 200, retryAfterEdit.body);
  assert.equal(retryAfterEdit.json().contactId, clientId);
  assert.equal(retryAfterEdit.json().result, "matched");
  assert.equal((await db.contact.findUniqueOrThrow({ where: { id: clientId } })).organization, command.company);
  await db.contact.update({ where: { id: clientId }, data: { status: "lost" } });
  const inactive = await saveClient(projectId, command, owner);
  assert.equal(inactive.statusCode, 409);
  assert.equal(inactive.json().code, "PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE");
  await db.contact.delete({ where: { id: clientId } });
  const removed = await saveClient(projectId, command, owner);
  assert.equal(removed.statusCode, 409);
  assert.equal(removed.json().code, "PROJECT_BOOKING_CLIENT_LINK_CHANGED");
  assert.equal(await db.contact.count({ where: { orgId, email: { equals: projectEmail, mode: "insensitive" } } }), 0);
  assert.equal(await db.auditEvent.count({ where: { orgId, targetType: "chicagoshots_project_request" } }), 3);
  assert((await readFile(requestFile)).equals(originalBriefBytes), "Contact creation cannot change request stage or encrypted brief");
  console.log("PASS: Signed ChicagoShots request-to-client flow preserves source bytes, reuses the exact active contact, and audits durable cross-request retries.");

  const jobClientPath = `/orgs/${orgId}/crm/contacts/job-client`;
  const jobClient = { requestId: randomUUID(), name: `${emailPrefix} Historical client`,
    organization: "Historical fixture company", email: `${emailPrefix}-job-client@example.test` };
  const addJobClient = (payload: object, auth?: Record<string, string>, tenant = orgId, url = jobClientPath) =>
    app.inject({ method: "POST", url, payload, headers: { ...auth, "x-phantomforce-business": tenant } });
  const deniedJobClient = [
    [await addJobClient(jobClient), 401],
    [await addJobClient(jobClient, member), 403],
    [await addJobClient(jobClient, foreign, foreignOrgId, `/orgs/${foreignOrgId}/crm/contacts/job-client`), 403],
  ] as const;
  for (const [response, status] of deniedJobClient) {
    assert.equal(response.statusCode, status, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert(!Object.hasOwn(response.json(), "contact"));
  }
  const wrongSelectedOrg = await headers(foreignOrgId, "owner", { additionalOrg: orgId });
  assert.equal((await addJobClient(jobClient, wrongSelectedOrg)).json().code, "JOB_CLIENT_SCOPE");
  const invalidJobClient = await addJobClient({ ...jobClient, notes: "Unexpected metadata" }, owner);
  assert.equal(invalidJobClient.statusCode, 400);
  assert.equal(invalidJobClient.json().code, "JOB_CLIENT_INPUT");

  const attempts = await Promise.all([addJobClient(jobClient, owner), addJobClient(jobClient, admin)]);
  assert(attempts.every(response => response.statusCode === 200), attempts.map(response => response.body).join("\n"));
  assert.deepEqual(attempts.map(response => response.json().replayed).sort(), [false, true]);
  const historicalClient = attempts[0]!.json().contact;
  assert.equal(attempts[1]!.json().contact.id, historicalClient.id);
  assert.equal(historicalClient.ws, orgId);
  assert.equal(historicalClient.name, jobClient.name);
  assert.equal(historicalClient.type, "client");
  assert.equal(historicalClient.crmStage, "Active Client");
  const existingJobClient = await db.contact.findUniqueOrThrow({ where: { id: historicalClient.id } });
  for (const [payload, code] of [
    [{ ...jobClient, name: "Different input" }, "JOB_CLIENT_RETRY_CONFLICT"],
    [{ ...jobClient, requestId: randomUUID(), email: jobClient.email.toUpperCase() }, "JOB_CLIENT_EXISTS"],
    [{ ...jobClient, requestId: randomUUID(), email: prospect.email }, "JOB_CLIENT_EMAIL_NOT_ACTIVE"],
    [{ ...jobClient, requestId: randomUUID(), email: emailPrefix + "-client-ambiguous@example.test" }, "JOB_CLIENT_EMAIL_AMBIGUOUS"],
  ] as const) {
    const response = await addJobClient(payload, owner);
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().code, code);
    assert(!Object.hasOwn(response.json(), "contact") && !response.body.includes(historicalClient.id));
  }
  assert.deepEqual(await db.contact.findUniqueOrThrow({ where: { id: historicalClient.id } }), existingJobClient);
  assert.deepEqual(await db.contact.findUniqueOrThrow({ where: { id: prospect.id } }), prospect);
  await db.contact.update({ where: { id: historicalClient.id }, data: { crmStage: "Retention" } });
  const changedClientReplay = await addJobClient(jobClient, admin);
  assert.equal(changedClientReplay.statusCode, 409);
  assert.equal(changedClientReplay.json().code, "JOB_CLIENT_REPLAY_UNAVAILABLE");

  const nameOnly = { ...jobClient, requestId: randomUUID(), name: `${emailPrefix} Name only`, organization: "", email: "" };
  const blankAttempts = await Promise.all([addJobClient(nameOnly, owner), addJobClient(nameOnly, admin)]);
  assert(blankAttempts.every(response => response.statusCode === 200), blankAttempts.map(response => response.body).join("\n"));
  assert.deepEqual(blankAttempts.map(response => response.json().replayed).sort(), [false, true]);
  const blankContactId = blankAttempts[0]!.json().contact.id;
  assert.equal(blankAttempts[1]!.json().contact.id, blankContactId);
  assert.equal((await db.contact.findUniqueOrThrow({ where: { id: blankContactId } })).email, null);

  const competing = { ...jobClient, requestId: randomUUID(), email: `${emailPrefix}-job-competing@example.test` };
  const competingResults = await Promise.all([addJobClient(competing, owner), addJobClient({ ...competing, requestId: randomUUID() }, admin)]);
  assert.deepEqual(competingResults.map(response => response.statusCode).sort(), [200, 409]);
  assert.equal(competingResults.find(response => response.statusCode === 409)?.json().code, "JOB_CLIENT_EXISTS");
  const jobClientReceipts = await db.auditEvent.findMany({ where: { orgId, targetType: "chicagoshots_job_client_request" } });
  assert.equal(jobClientReceipts.length, 3);
  assert(jobClientReceipts.every(receipt => !JSON.stringify(receipt.payload).includes(emailPrefix)));

  const switched = await headers(orgId, "owner", { additionalOrg: foreignOrgId });
  assert.equal((await addJobClient(nameOnly, switched)).statusCode, 200); // Warm the ordinary cached session.
  await db.authSession.update({ where: { id: switched["x-phantomforce-session"] }, data: { activeOrgId: foreignOrgId } });
  const wrongWorkspaceReplay = await addJobClient(nameOnly, switched);
  assert.equal(wrongWorkspaceReplay.statusCode, 403);
  assert(!Object.hasOwn(wrongWorkspaceReplay.json(), "contact"));

  await db.contact.delete({ where: { id: blankContactId } });
  const missingReplay = await addJobClient(nameOnly, owner);
  assert.equal(missingReplay.statusCode, 409);
  assert.equal(missingReplay.json().code, "JOB_CLIENT_REPLAY_UNAVAILABLE");
  assert.equal(await db.contact.count({ where: { orgId, name: nameOnly.name } }), 0);
  assert((await readFile(requestFile)).equals(originalBriefBytes), "Creating a historical job client cannot alter intake.");
  console.log("PASS: Historical job client creation is exact on retry, supports name-only clients, and keeps email conflicts and other scopes separate.");

  const importRows = [
    { name: `${emailPrefix} Existing CSV row`, email: prospect.email!.toUpperCase(), notes: "Leave the saved prospect untouched." },
    { name: `${emailPrefix} CSV prospect`, organization: "Sports club", tags: ["consent:unknown"] },
    { name: `${emailPrefix} CSV PROSPECT`, organization: "sports club", email: `${emailPrefix}-csv@example.test` },
  ];
  const importCrm = (kind: "preview" | "apply", payload: object, auth?: Record<string, string>, tenant = orgId) =>
    app.inject({ method: "POST", url: `/orgs/${tenant}/crm/contacts/import/${kind}`, payload,
      headers: { ...auth, "x-phantomforce-business": tenant } });
  for (const [response, status] of [
    [await importCrm("preview", { rows: importRows }), 401],
    [await importCrm("preview", { rows: importRows }, member), 403],
    [await importCrm("preview", { rows: importRows }, foreign, foreignOrgId), 403],
    [await importCrm("preview", { rows: [] }, owner), 400],
    [await importCrm("preview", { rows: Array(501).fill(importRows[0]) }, owner), 400],
  ] as const) {
    assert.equal(response.statusCode, status, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert(!Object.hasOwn(response.json(), "rows"));
  }
  const countBeforeImport = await db.contact.count({ where: { orgId } });
  const [ownerPreview, adminPreview] = await Promise.all([
    importCrm("preview", { rows: importRows }, owner), importCrm("preview", { rows: importRows }, admin),
  ]);
  for (const response of [ownerPreview, adminPreview]) {
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.equal(response.json().tenant_id, orgId);
    assert.match(response.json().planId, /^[a-f0-9]{64}$/);
    assert.deepEqual(response.json().rows, [
      { name: importRows[0]!.name, organization: "", status: "existing" },
      { name: importRows[1]!.name, organization: "Sports club", status: "new" },
      { name: importRows[2]!.name, organization: "sports club", status: "duplicate" },
    ]);
  }
  assert.equal(await db.contact.count({ where: { orgId } }), countBeforeImport);
  const originalImport = { rows: importRows, planId: ownerPreview.json().planId };
  const sameBatch = await Promise.all([
    importCrm("apply", originalImport, owner), importCrm("apply", originalImport, owner),
  ]);
  for (const response of sameBatch) {
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.deepEqual(response.json(), { ok: true, tenant_id: orgId, created: 1, skipped: 2 });
  }
  const staleImport = await importCrm("apply", { rows: importRows, planId: adminPreview.json().planId }, admin);
  const modifiedImport = await importCrm("apply", {
    ...originalImport, rows: [{ ...importRows[0], notes: "Changed after review." }, ...importRows.slice(1)],
  }, owner);
  assert.equal(staleImport.statusCode, 409);
  assert.equal(modifiedImport.statusCode, 409);
  assert.equal(await db.contact.count({ where: { orgId } }), countBeforeImport + 1);
  assert.deepEqual(await db.contact.findUniqueOrThrow({ where: { id: prospect.id } }), prospect);
  const csvAudits = await db.auditEvent.findMany({ where: { orgId, targetType: "chicagoshots_crm_import" } });
  assert.equal(csvAudits.length, 1);
  assert.deepEqual(Object.keys(csvAudits[0]!.payload as object).sort(), ["created", "requestHash", "skipped"]);
  console.log("PASS: CSV import reviews scoped matches and applies the exact batch once without changing existing contacts.");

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
    await db.auditEvent.deleteMany({ where: { orgId, targetType: "chicagoshots_project_request" } });
    await db.auditEvent.deleteMany({ where: { orgId, targetType: "chicagoshots_job_client_request" } });
    await db.auditEvent.deleteMany({ where: { orgId, targetType: "chicagoshots_crm_import", actor: { in: userIds } } });
    await db.contact.deleteMany({ where: { orgId, OR: [{ email: { startsWith: emailPrefix } }, { name: { startsWith: emailPrefix } }] } });
  }
  if (userIds.length) await db.user.deleteMany({ where: { id: { in: userIds } } });
  if (createdForeignOrg) await db.org.delete({ where: { id: foreignOrgId } });
  if (createdRetiredOrg) await db.org.delete({ where: { id: retiredOrgId } });
  await db.$disconnect();
  await rm(inquiryFile, { force: true });
  for (const name of await readdir(bookingRoot).catch(() => [])) await rm(join(bookingRoot, name), { force: true });
  await rmdir(bookingRoot).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  await rmdir(tempDir);
}
