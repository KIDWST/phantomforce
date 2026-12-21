import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createBusinessRecord, listBusinessRecords, saveCompletedClientWork, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import { readClientBusinessHistory } from "../src/business-workspaces/client-business-history.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-completed-client-work-"));
const actor = "fixture-owner";
const contactId = randomUUID();
const active = { id: contactId, orgId: tenantId, status: "won", type: "client", crmStage: "Active Client",
  organization: "Saved Studio Company", name: "Saved Studio Contact" };
const input = { tenant_id: tenantId, client_contact_id: contactId, title: "  Fixture completed work  ",
  completed_on: "2030-04-04", notes: "  Fixture internal notes  ", request_id: randomUUID() };
const asOf = new Date("2030-04-05T04:50:00Z");
const scope = { tenantId, root, actor, input, asOf };
const documentPath = join(root, createHash("sha256").update(tenantId).digest("hex") + ".json");
const statusCode = (expected: number, code?: string) => (error: unknown) =>
  error instanceof Error && "statusCode" in error && error.statusCode === expected && (!code || ("code" in error && error.code === code));

try {
  let lookups = 0;
  const lookup = async (requestedTenant: string, requestedContact: string) => {
    lookups++;
    assert.equal(requestedTenant, tenantId);
    assert.equal(requestedContact, contactId);
    return active;
  };
  const save = () => saveCompletedClientWork({ ...scope, lookup });
  await assert.rejects(saveCompletedClientWork({ ...scope, tenantId: "foreign-fixture", lookup }), statusCode(403, "COMPLETED_WORK_SCOPE"));
  await assert.rejects(saveCompletedClientWork({ ...scope, input: { ...input, tenant_id: "foreign-fixture" }, lookup }), statusCode(403, "COMPLETED_WORK_SCOPE"));
  for (const fields of [{ title: " " }, { title: "x".repeat(181) }, { notes: "x".repeat(6001) },
    { completed_on: "2030-02-29" }, { completed_on: "2030-04-05" }, { customer: "Untrusted supplied label" }]) {
    await assert.rejects(saveCompletedClientWork({ ...scope, input: { ...input, ...fields }, lookup }), statusCode(400));
  }
  assert.equal(lookups, 0);
  for (const invalidContact of [
    null, { ...active, orgId: "foreign-fixture" }, { ...active, id: randomUUID() },
    { ...active, status: "lost" }, { ...active, crmStage: "Archived" },
    { ...active, status: "new", type: "prospect", crmStage: "Prospect" },
  ]) {
    await assert.rejects(saveCompletedClientWork({ ...scope, lookup: async () => invalidContact }),
      statusCode(404, "COMPLETED_WORK_CLIENT_NOT_FOUND"));
  }
  assert.deepEqual(await listBusinessRecords(tenantId, root), []);
  const requests = await Promise.all(Array.from({ length: 6 }, save));
  assert.equal(lookups, 1);
  assert.equal(requests.filter(result => result.created).length, 1);
  const record = requests[0].record;
  assert.ok(requests.every(result => result.record.id === record.id && result.record.version === 1));
  assert.deepEqual(record, {
    id: record.id, tenantId, ws: tenantId, businessId: tenantId,
    kind: "project", status: "complete", title: "Fixture completed work", notes: "Fixture internal notes",
    customer: "Saved Studio Company", clientContactId: contactId, completedOn: "2030-04-04", due: "", metadata: {},
    version: 1, createdAt: record.createdAt, updatedAt: record.createdAt, updatedBy: actor,
  });
  const source = JSON.parse(await readFile(documentPath, "utf8"));
  assert.equal(source.completedWorkRequests.length, 1);
  assert.equal(source.completedWorkRequests[0].projectId, record.id);
  assert.doesNotMatch(JSON.stringify(source.completedWorkRequests), /Fixture internal notes|Fixture completed work/u);
  assert.equal(JSON.stringify(source.completedWorkRequests).includes(input.request_id), false);
  assert.equal(Object.hasOwn(record, "completedWorkRequests"), false);
  const history = await readClientBusinessHistory({ tenantId, contactId, projectsRoot: root,
    invoicesRoot: join(root, "invoices"), ledgerRoot: join(root, "ledger"), asOf });
  assert.deepEqual(history.projects, [{ id: record.id, title: record.title, status: "complete", due: null, completedOn: "2030-04-04" }]);
  assert.deepEqual(history.invoices, []);

  const reopened = await updateBusinessRecord(tenantId, record.id, {
    expectedVersion: 1, title: "Edited fixture project", status: "production", clientContactId: null, completedOn: null,
  }, "other-manager", root, undefined, { ledgerRoot: join(root, "ledger"), invoicesRoot: join(root, "invoices"), asOf });
  assert.equal(reopened.version, 2);
  await createBusinessRecord(tenantId, { kind: "project", title: "Separate fixture project" }, actor, root);
  const laterBytes = await readFile(documentPath);
  const laterStat = await stat(documentPath, { bigint: true });
  const replay = await saveCompletedClientWork({ ...scope, actor: "other-manager",
    input: { ...input, title: input.title.trim(), notes: input.notes.trim() }, lookup: async () => null });
  assert.deepEqual(replay, { record, created: false }, "Lost-response retry acknowledges the original save even after later edits.");
  assert.deepEqual(await readFile(documentPath), laterBytes);
  assert.equal((await stat(documentPath, { bigint: true })).mtimeNs, laterStat.mtimeNs);
  for (const fields of [{ title: "Different title" }, { notes: "Different notes" }, { completed_on: "2030-04-03" }, { client_contact_id: randomUUID() }]) {
    await assert.rejects(saveCompletedClientWork({ ...scope, input: { ...input, ...fields }, lookup }),
      statusCode(409, "COMPLETED_WORK_RETRY_CONFLICT"));
  }
  assert.deepEqual(await readFile(documentPath), laterBytes);
  assert.equal(lookups, 1);
  assert.deepEqual((await listBusinessRecords(tenantId, root)).find(row => row.id === record.id), reopened);

  const secondKey = randomUUID();
  const second = { ...input, request_id: secondKey, notes: undefined };
  const contactWithoutCompany = async () => ({ ...active, organization: "", status: "new", crmStage: null });
  const created = await saveCompletedClientWork({ ...scope, input: second, lookup: contactWithoutCompany });
  assert.equal(created.record.customer, "Saved Studio Contact");
  const emptyNotesRetry = await saveCompletedClientWork({ ...scope, input: { ...second, notes: " " }, lookup: contactWithoutCompany });
  assert.deepEqual(emptyNotesRetry, { record: created.record, created: false });

  const undatedInput = { ...input, completed_on: null, title: "Earlier client media work", request_id: randomUUID() };
  const undated = await saveCompletedClientWork({ ...scope, input: undatedInput, lookup: contactWithoutCompany });
  assert.equal(undated.created, true);
  assert.equal(undated.record.completedOn, null);
  assert.deepEqual(await saveCompletedClientWork({ ...scope, input: undatedInput, lookup: async () => null }),
    { record: undated.record, created: false }, "An unknown date remains in the exact retry receipt.");
  const undatedHistory = await readClientBusinessHistory({ tenantId, contactId, projectsRoot: root,
    invoicesRoot: join(root, "invoices"), ledgerRoot: join(root, "ledger"), asOf });
  assert.ok(undatedHistory.projects?.some(row => row.id === undated.record.id && row.completedOn === null));

  console.log("PASS completed work active-client scope, known or unknown date, immutable retry receipts and native project/history linkage.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
