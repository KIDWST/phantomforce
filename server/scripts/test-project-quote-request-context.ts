import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Fastify from "fastify";
import type { AccessSession } from "../src/access/session.js";
import { createBusinessRecord, listBusinessRecords } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { projectDefinition, type ProjectFormDefinition } from "../src/business-workspaces/project-booking-schema.js";
import { createProjectBookingService } from "../src/business-workspaces/project-booking-service.js";
import { createProjectBookingStore } from "../src/business-workspaces/project-booking-storage.js";
import { createProjectHandoffService } from "../src/business-workspaces/project-handoff-service.js";
import { registerProjectQuoteDraftRoute } from "../src/proposals/project-quote-draft-route.js";
import { ProjectQuoteSourceError } from "../src/proposals/project-quote-source.js";

const workRoot = await mkdtemp(join(tmpdir(), "pf-quote-request-context-"));
const bookingRoot = join(workRoot, "bookings"), recordRoot = join(workRoot, "jobs");
const encrypted = { secret: randomBytes(64).toString("base64url"), keyId: "fixture" };
const encryption = async () => ({ ...encrypted });
const actor = { tenantId, userId: randomUUID(), authSessionId: randomUUID() };
const fixtureClient = {
  id: randomUUID(), orgId: tenantId, name: "Saved CRM contact", organization: "Saved CRM buyer",
  status: "client", type: "client", crmStage: "Client",
};
const native = (role: "owner" | "admin" | "member"): AccessSession => ({
  id: "db:" + actor.authSessionId, label: "Synthetic quote manager", role: "client", canManageAccess: false, ...actor,
  businessTenantId: tenantId, memberships: [{ orgId: tenantId, orgName: "ChicagoShots fixture", role }],
});
let role: "owner" | "admin" | "member" = "owner";
let decryptionReads = 0;
const loadCurrentSession = async (id: string) => id === actor.authSessionId ? native(role) : undefined;
const now = Date.now();
const store = createProjectBookingStore({ root: bookingRoot, encryption, authorize: async () => true });
const booking = createProjectBookingService({ store, now: () => now });
const handoff = createProjectHandoffService({
  root: bookingRoot, recordRoot, encryption, loadCurrentSession, authorize: async () => true, admitWrite: async () => {},
  lookupClient: async (tenant, id) => tenant === tenantId && id === fixtureClient.id ? fixtureClient : null,
});
const app = Fastify({ logger: false });
let beforePublish: (() => void | Promise<void>) | undefined;
app.addHook("onSend", async () => {
  const action = beforePublish;
  beforePublish = undefined;
  await action?.();
});
registerProjectQuoteDraftRoute(app, {
  bookingRoot, recordRoot, loadCurrentSession,
  encryption: async () => { decryptionReads++; return encryption(); },
  authorize(request, reply) {
    const authorization = request.headers.authorization;
    if (authorization === "Bearer fixture-native") return native("owner");
    if (authorization === "Bearer fixture-member") return native("member");
    if (authorization === "Bearer fixture-legacy") return { ...native("owner"), id: "legacy-manager", authSessionId: undefined };
    reply.code(401).send({ ok: false });
    return undefined;
  },
  async readDraft(id) {
    const job = (await listBusinessRecords(tenantId, recordRoot)).find(row => row.id === id);
    if (!job) throw new ProjectQuoteSourceError("quote_project_not_available", 404, "Choose a saved job.");
    return { job, project: {
      id: job.id, title: job.title, updatedAt: job.updatedAt, clientContactId: fixtureClient.id,
      buyer: fixtureClient.organization, contact: fixtureClient.name,
    } };
  },
});

try {
  const form = (await booking.publicForm()).form;
  const answers = {
    project_type: "Sports or athlete", name: "Original buyer field", email: "not-exposed@example.invalid", phone: "000-000-0123",
    project_brief: "Cover the league opener and championship, focusing on two courts.",
    deliverables: ["Highlight film", "Social clips"],
    references: "https://fixture.example.invalid/league-schedule\nPool assignments and finals notes",
    date_start: "2027-01-02", date_end: "2027-01-04", time_start: "17:30", time_end: "21:00",
    location: "Chicago fixture fieldhouse",
  };
  async function submit(fields: Record<string, unknown>, sportsCoverage?: "multi-date", published = form) {
    const saved = await booking.submit({
      idempotencyKey: randomUUID(), formId: published.formId, formDigest: published.digest, formVersion: published.version,
      answers: fields, sportsCoverage, startedAt: now - 10_000,
    });
    assert("submission" in saved && saved.submission);
    return saved.submission.id;
  }
  async function makePlan(submissionId: string) {
    const { source } = await handoff.get(actor, submissionId);
    const plan = await handoff.create(actor, submissionId, {
      expectedRevision: source.revision, formDigest: source.formDigest, contentHash: source.contentHash,
      requestId: randomBytes(32).toString("base64url"), clientContactId: fixtureClient.id,
    });
    assert(plan.plan?.projectRequestSource);
    return plan.plan;
  }
  const submissionId = await submit(answers, "multi-date");
  const plan = await makePlan(submissionId);
  const { references, ...answersWithoutReference } = answers;
  const olderPlan = await makePlan(await submit(answersWithoutReference));
  const blankReferencePlan = await makePlan(await submit({ ...answersWithoutReference, references: "  " }));
  const standalone = await createBusinessRecord(tenantId, { kind: "project", title: "Standalone job" }, actor.userId, recordRoot);
  function get(id: string, authorization = "fixture-native", business: string = tenantId) {
    return app.inject({ url: "/api/proposals/project-draft?tenant_id=" + tenantId + "&project_id=" + id,
      headers: { ...(authorization ? { authorization: "Bearer " + authorization } : {}),
        ...(business ? { "x-phantomforce-business": business } : {}) } });
  }
  const requestFile = join(bookingRoot, (await readdir(bookingRoot)).find(name => name.endsWith(".json"))!);
  const recordFile = join(recordRoot, createHash("sha256").update(tenantId).digest("hex") + ".json");
  const originalBookingBytes = await readFile(requestFile);
  const originalJobBytes = await readFile(recordFile);
  const expected = {
    status: "available", sportsCoverage: "multi-date", dateStart: answers.date_start, dateEnd: answers.date_end,
    timeStart: answers.time_start, location: answers.location, deliverables: answers.deliverables, brief: answers.project_brief,
    reference: references,
  };

  let response = await get(plan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert.deepEqual(response.json().project.originalRequest, expected);
  assert.equal(response.json().project.buyer, fixtureClient.organization);
  assert.equal(response.json().project.contact, fixtureClient.name);
  for (const hidden of [answers.email, answers.phone, submissionId]) {
    assert(!response.body.includes(hidden));
  }

  response = await get(olderPlan.id);
  const { sportsCoverage: _coverage, reference: _reference, ...olderExpected } = expected;
  assert.deepEqual(response.json().project.originalRequest, olderExpected);
  assert.deepEqual((await get(blankReferencePlan.id)).json().project.originalRequest, olderExpected);
  response = await get(standalone.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(Object.hasOwn(response.json().project, "originalRequest"), false);

  response = await get(plan.id, "");
  assert.equal(response.statusCode, 401);
  assert.equal(response.headers["cache-control"], "private, no-store");
  assert(!response.body.includes(answers.project_brief));
  response = await get(plan.id, "fixture-member");
  assert.equal(response.statusCode, 403);
  assert(!response.body.includes(answers.project_brief));
  for (const [identity, scope] of [["fixture-legacy", tenantId], ["fixture-native", "foreign-workspace"]] as const) {
    response = await get(plan.id, identity, scope);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });
    assert(!response.body.includes(answers.project_brief));
  }

  role = "admin";
  assert.deepEqual((await get(plan.id)).json().project.originalRequest, expected);
  role = "member";
  const readsBeforeDenial = decryptionReads;
  response = await get(plan.id);
  assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });
  assert.equal(decryptionReads, readsBeforeDenial);
  role = "owner";

  beforePublish = () => { role = "member"; };
  response = await get(plan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });
  assert(!response.body.includes(answers.project_brief));
  role = "owner";

  assert.deepEqual(await readFile(requestFile), originalBookingBytes);
  assert.deepEqual(await readFile(recordFile), originalJobBytes);

  const mismatches = {
    submissionId: randomBytes(32).toString("base64url"),
    formId: randomBytes(32).toString("base64url"),
    formVersion: plan.projectRequestSource!.formVersion + 1,
    formDigest: "1".repeat(64),
    contentHash: "1".repeat(64),
  };
  for (const [field, value] of Object.entries(mismatches)) {
    const document = JSON.parse(originalJobBytes.toString("utf8"));
    document.records.find((record: { id: string }) => record.id === plan.id).projectRequestSource[field] = value;
    await writeFile(recordFile, JSON.stringify(document));
    response = await get(plan.id);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });
    assert(!response.body.includes(answers.project_brief));
  }
  await writeFile(recordFile, originalJobBytes);

  beforePublish = async () => {
    const document = JSON.parse(originalJobBytes.toString("utf8"));
    document.records.find((record: { id: string }) => record.id === plan.id).notes = "Concurrent fixture job edit";
    await writeFile(recordFile, JSON.stringify(document));
  };
  response = await get(plan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });
  await writeFile(recordFile, originalJobBytes);

  beforePublish = async () => {
    await submit({ ...answers, project_brief: "A different saved request." });
  };
  response = await get(plan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().project.originalRequest, { status: "unavailable" });

  async function publish(definition: ProjectFormDefinition) {
    const current = await booking.status(actor);
    const draft = await booking.draft(actor, current.version, definition);
    assert(draft.draft);
    return (await booking.publish(actor, draft.version, draft.draft.digest)).published;
  }
  const definition = projectDefinition(form);
  const referenceField = definition.fields.find(field => field.role === "reference");
  assert(referenceField);
  const customForm = await publish({
    ...definition,
    fields: definition.fields.map(field => field === referenceField
      ? { ...field, id: "league_schedule", label: "League schedule" }
      : field),
  });
  const longReference = references + "\n" + "x".repeat(6000 - references.length - 1);
  const customPlan = await makePlan(await submit({ ...answersWithoutReference, league_schedule: longReference }, "multi-date", customForm));

  const hiddenForm = await publish({
    ...definition,
    fields: [
      ...definition.fields.map(field => field === referenceField ? { ...field, id: "hidden_reference", visible: false } : field),
      { ...referenceField, role: undefined },
    ],
  });
  const wrongRoleAnswer = "ANSWER_WITHOUT_REFERENCE_ROLE";
  const hiddenPlan = await makePlan(await submit({ ...answersWithoutReference, references: wrongRoleAnswer }, undefined, hiddenForm));

  const readOnlyFiles = [requestFile, recordFile];
  const beforeReads = await Promise.all(readOnlyFiles.map(file => readFile(file)));
  response = await get(customPlan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().project.originalRequest, { ...expected, reference: longReference });
  response = await get(hiddenPlan.id);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().project.originalRequest, olderExpected);
  assert(!response.body.includes(wrongRoleAnswer));
  assert.deepEqual(await Promise.all(readOnlyFiles.map(file => readFile(file))), beforeReads);

  response = await get(randomUUID());
  assert.equal(response.statusCode, 404);
  assert.equal(response.headers["cache-control"], "private, no-store");
  console.log("PASS private quote request context: exact linked brief, schedule reference and v2 sports coverage, both access fences, tamper rejection and no quote writes.");
} finally {
  await app.close();
  assert.equal(dirname(resolve(workRoot)), resolve(tmpdir()));
  await rm(workRoot, { recursive: true, force: true });
}
