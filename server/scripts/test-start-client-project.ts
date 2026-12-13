import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  listBusinessRecords, saveCompletedClientWork, startClientProject, updateBusinessRecord,
} from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readClientBusinessHistory } from "../src/business-workspaces/client-business-history.js";

const temporaryRoot = resolve(tmpdir());
const root = await mkdtemp(join(temporaryRoot, "pf-start-client-project-"));
const actor = "fixture-owner";
const contactId = randomUUID();
const active = {
  id: contactId, orgId: tenantId, status: "won", type: "client", crmStage: "Active Client",
  organization: "Saved Fixture Studio", name: "Saved Fixture Contact",
};
const input = {
  tenant_id: tenantId, client_contact_id: contactId, title: "  Active fixture project  ",
  due_on: "2024-02-29", notes: "  Private fixture brief  ", request_id: randomUUID(),
};
const scope = { tenantId, root, actor, input };
const ledgerRoot = join(root, "ledger"), invoicesRoot = join(root, "invoices");
const asOf = new Date("2030-04-05T04:50:00Z");
const documentPath = join(root, createHash("sha256").update(tenantId).digest("hex") + ".json");
const statusCode = (expected: number, code: string) => (error: unknown) =>
  error instanceof Error && "statusCode" in error && error.statusCode === expected
  && "code" in error && error.code === code;

try {
  let lookups = 0;
  const lookup = async (requestedTenant: string, requestedContact: string) => {
    lookups++;
    assert.equal(requestedTenant, tenantId);
    assert.equal(requestedContact, contactId);
    return active;
  };
  await assert.rejects(startClientProject({ ...scope, tenantId: "foreign-fixture", lookup }), statusCode(403, "START_PROJECT_SCOPE"));
  await assert.rejects(startClientProject({ ...scope, input: { ...input, tenant_id: "foreign-fixture" }, lookup }), statusCode(403, "START_PROJECT_SCOPE"));
  for (const fields of [
    { title: " " }, { title: "x".repeat(181) }, { notes: "x".repeat(6001) }, { due_on: "2030-02-29" },
    { due_on: "2024-02-29T09:00:00-06:00" }, { due_on: "" }, { customer: "Untrusted company" },
    { completed_on: "2024-02-29" }, { status: "complete" }, { request_id: "short" },
  ]) {
    await assert.rejects(startClientProject({ ...scope, input: { ...input, ...fields }, lookup }), statusCode(400, "START_PROJECT_INVALID"));
  }
  assert.equal(lookups, 0);
  for (const contact of [
    null, { ...active, orgId: "foreign-fixture" }, { ...active, id: randomUUID() }, { ...active, status: "lost" },
    { ...active, crmStage: "Archived" }, { ...active, status: "new", type: "prospect", crmStage: "Prospect" },
  ]) {
    await assert.rejects(startClientProject({ ...scope, lookup: async () => contact }), statusCode(404, "START_PROJECT_CLIENT_NOT_FOUND"));
  }
  assert.deepEqual(await listBusinessRecords(tenantId, root), []);

  const attempts = await Promise.all(Array.from({ length: 6 }, () => startClientProject({ ...scope, lookup })));
  assert.equal(lookups, 1);
  assert.equal(attempts.filter(result => result.created).length, 1);
  const record = attempts[0].record;
  assert.ok(attempts.every(result => result.record.id === record.id && result.record.version === 1));
  assert.deepEqual(record, {
    id: record.id, tenantId, businessId: tenantId, ws: tenantId, kind: "project", status: "briefing",
    title: "Active fixture project", due: "2024-02-29", notes: "Private fixture brief", customer: "Saved Fixture Studio",
    clientContactId: contactId, metadata: {}, version: 1, createdAt: record.createdAt, updatedAt: record.createdAt, updatedBy: actor,
  });
  const durable = JSON.parse(await readFile(documentPath, "utf8"));
  assert.equal(durable.startedClientProjectRequests.length, 1);
  assert.equal(durable.startedClientProjectRequests[0].projectId, record.id);
  const serializedReceipts = JSON.stringify(durable.startedClientProjectRequests);
  assert.doesNotMatch(serializedReceipts, /Private fixture brief|Active fixture project/u);
  assert.ok(!serializedReceipts.includes(input.request_id));

  const completed = await saveCompletedClientWork({
    tenantId, root, actor, asOf, lookup,
    input: { tenant_id: tenantId, client_contact_id: contactId, title: "Independent finished work",
      completed_on: "2030-04-04", notes: "", request_id: input.request_id },
  });
  assert.notEqual(completed.record.id, record.id, "Start and completed operations keep independently namespaced acknowledgements.");
  const history = await readClientBusinessHistory({ tenantId, contactId, projectsRoot: root, invoicesRoot, ledgerRoot, asOf });
  assert.deepEqual(history.projects, [
    { id: record.id, title: record.title, status: "briefing", due: "2024-02-29", completedOn: null },
    { id: completed.record.id, title: completed.record.title, status: "complete", due: null, completedOn: "2030-04-04" },
  ]);
  assert.deepEqual(history.invoices, []);

  const revised = await updateBusinessRecord(tenantId, record.id, {
    expectedVersion: 1, title: "Renamed fixture project", notes: "Revised fixture notes", status: "complete",
    completedOn: "2030-04-04", clientContactId: null,
  }, "fixture-admin", root, undefined, { ledgerRoot, invoicesRoot, asOf });
  const beforeReplayBytes = await readFile(documentPath);
  const beforeReplayStat = await stat(documentPath, { bigint: true });
  const doNotLookup = async () => { throw new Error("Exact retry must not consult CRM."); };
  const replay = await startClientProject({
    ...scope, actor: "fixture-admin", input: { ...input, title: input.title.trim(), notes: input.notes.trim() }, lookup: doNotLookup,
  });
  assert.deepEqual(replay, { record, created: false });
  for (const changes of [
    { title: "Changed request" }, { notes: "Changed request" }, { due_on: null }, { due_on: "2030-08-01" }, { client_contact_id: randomUUID() },
  ]) {
    await assert.rejects(startClientProject({ ...scope, input: { ...input, ...changes }, lookup: doNotLookup }),
      statusCode(409, "START_PROJECT_RETRY_CONFLICT"));
  }
  assert.deepEqual(await readFile(documentPath), beforeReplayBytes);
  assert.equal((await stat(documentPath, { bigint: true })).mtimeNs, beforeReplayStat.mtimeNs);
  assert.deepEqual((await listBusinessRecords(tenantId, root)).find(row => row.id === record.id), revised);

  const noDeadline = { ...input, request_id: randomUUID(), due_on: undefined, notes: undefined };
  const { record: withoutDate } = await startClientProject({
    ...scope, input: noDeadline, lookup: async () => ({ ...active, organization: " " }),
  });
  assert.equal(withoutDate.due, "");
  assert.equal(withoutDate.notes, "");
  assert.equal(withoutDate.customer, active.name);
  assert.deepEqual(await startClientProject({ ...scope, input: { ...noDeadline, due_on: null, notes: " " }, lookup: doNotLookup }),
    { record: withoutDate, created: false });

  const corrupt = JSON.parse(await readFile(documentPath, "utf8"));
  corrupt.startedClientProjectRequests.push(corrupt.startedClientProjectRequests[0]);
  await writeFile(documentPath, JSON.stringify(corrupt), "utf8");
  const corruptBytes = await readFile(documentPath);
  await assert.rejects(startClientProject({ ...scope, lookup: doNotLookup }), statusCode(503, "START_PROJECT_RECEIPTS_INVALID"));
  assert.deepEqual(await readFile(documentPath), corruptBytes);

  console.log("PASS start client project scope, active client, private date and brief, exact original replay, and native history linkage.");
} finally {
  if (dirname(resolve(root)) === temporaryRoot) await rm(root, { recursive: true, force: true });
}
