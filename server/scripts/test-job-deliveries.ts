import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createBusinessRecord, listBusinessRecords, updateBusinessRecord } from "../src/business-workspaces/business-records.js";
import { recordFinanceExpense } from "../src/finance/finance-ledger-store.js";
import { createInvoice } from "../src/finance/invoice-store.js";

const base = resolve(tmpdir());
const temporary = await mkdtemp(join(base, "pf-job-deliveries-"));
const root = join(temporary, "records");
const ledgerRoot = join(temporary, "ledger");
const invoicesRoot = join(temporary, "invoices");
const tenant = "client-chicagoshots";
const foreignTenant = "gridiron-queens";
const actor = "fixture-owner";
const today = "2025-04-04";
const midnight = "2025-04-05";
const asOf = new Date("2025-04-05T04:59:59Z");
const afterMidnight = new Date("2025-04-05T05:00:00Z");
const save = (input: unknown, time = asOf) => createBusinessRecord(tenant, input, actor, root, undefined, { asOf: time });
const update = (id: string, patch: unknown, time = asOf) => updateBusinessRecord(tenant, id, patch, actor, root, undefined, { asOf: time, ledgerRoot, invoicesRoot });
const code = (name: string, status: number) => ({ code: name, statusCode: status });

try {
  const project = await save({ kind: "project", title: "Original job", status: "production", notes: "Original brief" });
  const otherProject = await save({ kind: "project", title: "Other local job" });
  const shoot = await save({ kind: "shoot", title: "Other record kind" });
  const foreignProject = await createBusinessRecord(foreignTenant, { kind: "project", title: "Private foreign job" }, actor, root);
  const standalone = await save({ kind: "delivery", title: "Legacy standalone delivery", status: "complete" });
  assert.equal(standalone.projectId, undefined);
  assert.equal(standalone.deliveredOn, undefined);
  const legacyUpdate = await update(standalone.id, { notes: "Legacy updates stay available" });
  assert.equal(legacyUpdate.version, 2);
  assert.equal(legacyUpdate.deliveredOn, undefined);

  await recordFinanceExpense({
    tenantId: tenant, actor, root: ledgerRoot, projectRoot: root, asOf,
    input: { tenant_id: tenant, request_id: randomUUID(), spent_on: today, amount_minor: 2500,
      description: "Synthetic expense", currency: "USD", category: "Equipment", project_id: project.id },
  });
  const invoice = await createInvoice({ tenantId: tenant, actor, root: invoicesRoot, invoice: {
    clientName: "Synthetic customer", issueDate: today, dueDate: midnight,
    lineItems: [{ description: "Synthetic project service", quantity: 1, unitPriceMinor: 9500 }],
  } });
  const ledgerPath = join(ledgerRoot, tenant + ".json");
  const [initialLedger, initialInvoices] = await Promise.all([readFile(ledgerPath), readFile(invoice.path)]);

  const command = { kind: "delivery", title: "Edited photos", status: "draft", projectId: project.id,
    due: midnight, notes: "Original delivery notes", requestId: randomUUID() };
  await assert.rejects(
    createBusinessRecord(foreignTenant, { ...command, projectId: foreignProject.id }, actor, root),
    code("DELIVERY_LINK_INVALID", 400),
  );
  for (const projectId of [foreignProject.id, shoot.id, randomUUID()]) {
    await assert.rejects(save({ ...command, projectId }), code("DELIVERY_PROJECT_UNAVAILABLE", 409));
  }
  await assert.rejects(save({ ...command, projectId: "not-a-uuid" }), code("DELIVERY_LINK_INVALID", 400));
  await assert.rejects(save({ ...command, requestId: undefined }), code("DELIVERY_REQUEST_INVALID", 400));
  await assert.rejects(save({ ...command, requestId: "not-a-uuid" }), code("DELIVERY_REQUEST_INVALID", 400));
  await assert.rejects(save({ ...command, projectId: undefined }), code("DELIVERY_REQUEST_INVALID", 400));
  await assert.rejects(save({ kind: "shoot", title: "No project link", projectId: project.id }), code("DELIVERY_LINK_INVALID", 400));
  await assert.rejects(save({ kind: "project", title: "No delivery date", deliveredOn: today }), code("DELIVERY_LINK_INVALID", 400));
  await assert.rejects(update(project.id, { expectedVersion: 1, projectId: otherProject.id }), code("DELIVERY_LINK_INVALID", 400));
  await assert.rejects(update(shoot.id, { expectedVersion: 1, deliveredOn: today }), code("DELIVERY_LINK_INVALID", 400));
  await assert.rejects(save({ ...command, status: "complete" }), code("DELIVERY_DATE_REQUIRED", 400));
  await assert.rejects(save({ ...command, deliveredOn: today }), code("DELIVERY_DATE_INVALID", 400));
  await assert.rejects(save({ ...command, status: "complete", deliveredOn: "2025-02-29" }), code("DELIVERY_DATE_INVALID", 400));
  await assert.rejects(save({ ...command, status: "complete", deliveredOn: midnight }), code("DELIVERY_DATE_INVALID", 400));
  await assert.rejects(save({ ...command, status: "sent" }), code("VERIFIED_RECEIPT_REQUIRED", 409));

  const [first, retry] = await Promise.all([save(command), save({ ...command, requestId: command.requestId.toUpperCase() })]);
  assert.deepEqual(retry, first);
  assert.equal(first.projectId, project.id);
  assert.equal(first.deliveredOn, undefined);
  assert.equal("requestId" in first, false);
  assert.equal((await listBusinessRecords(tenant, root)).filter(record => record.projectId === project.id).length, 1);
  await assert.rejects(save({ ...command, projectId: otherProject.id }), code("DELIVERY_RETRY_CONFLICT", 409));
  await assert.rejects(save({ ...command, notes: "Different intent" }), code("DELIVERY_RETRY_CONFLICT", 409));
  await assert.rejects(createBusinessRecord(tenant, command, "other-owner", root), code("DELIVERY_RETRY_CONFLICT", 409));

  await assert.rejects(update(first.id, { notes: "Missing version" }), code("DELIVERY_VERSION_REQUIRED", 409));
  await assert.rejects(update(first.id, { expectedVersion: 1, status: "complete" }), code("DELIVERY_DATE_REQUIRED", 400));
  await assert.rejects(update(first.id, { expectedVersion: 1, status: "complete", deliveredOn: midnight }), code("DELIVERY_DATE_INVALID", 400));
  await assert.rejects(update(first.id, { expectedVersion: 1, projectId: foreignProject.id }), code("DELIVERY_PROJECT_UNAVAILABLE", 409));
  const complete = await update(first.id, { expectedVersion: 1, status: "complete", deliveredOn: today });
  assert.equal(complete.deliveredOn, today);
  assert.equal(complete.due, midnight);
  assert.equal(complete.completedOn, undefined);
  assert.deepEqual(await save(command), first, "Replay preserves the original acknowledgement after edits");
  const reopened = await update(first.id, { expectedVersion: 2, status: "review", notes: "Follow-up fix" });
  assert.equal(reopened.deliveredOn, today);
  assert.equal(reopened.projectId, project.id);
  await assert.rejects(update(first.id, { expectedVersion: 3, status: "complete" }), code("DELIVERY_DATE_REQUIRED", 400));
  await assert.rejects(update(first.id, { expectedVersion: 3, deliveredOn: null }), code("DELIVERY_DATE_INVALID", 400));
  await assert.rejects(update(first.id, { expectedVersion: 3, projectId: null }), code("DELIVERY_LINK_INVALID", 400));
  const finished = await update(first.id, { expectedVersion: 3, status: "complete", deliveredOn: midnight }, afterMidnight);
  assert.equal(finished.deliveredOn, midnight);
  const concurrent = await Promise.allSettled([
    update(first.id, { expectedVersion: 4, notes: "First correction" }),
    update(first.id, { expectedVersion: 4, notes: "Second correction" }),
  ]);
  assert.equal(concurrent.filter(result => result.status === "fulfilled").length, 1);
  const stale = concurrent.find(result => result.status === "rejected");
  assert.equal(stale?.reason.code, "BUSINESS_RECORD_CONFLICT");
  const moved = await update(first.id, { expectedVersion: 5, projectId: otherProject.id });
  assert.equal(moved.projectId, otherProject.id);
  assert.equal(moved.deliveredOn, midnight);
  await assert.rejects(save(command), code("DELIVERY_RETRY_CONFLICT", 409));

  await assert.rejects(update(standalone.id, { expectedVersion: 2, projectId: project.id }), code("DELIVERY_DATE_REQUIRED", 400));
  const linked = await update(standalone.id, { expectedVersion: 2, projectId: project.id, deliveredOn: today });
  assert.equal(linked.projectId, project.id);
  assert.equal(linked.deliveredOn, today);
  assert.equal(linked.title, standalone.title);
  assert.deepEqual((await listBusinessRecords(tenant, root)).find(record => record.id === project.id), project);
  assert.deepEqual((await listBusinessRecords(tenant, root)).find(record => record.id === otherProject.id), otherProject);
  assert.deepEqual(await listBusinessRecords(foreignTenant, root), [foreignProject]);
  assert.deepEqual(await readFile(ledgerPath), initialLedger);
  assert.deepEqual(await readFile(invoice.path), initialInvoices);

  const recordPath = join(root, createHash("sha256").update(tenant).digest("hex") + ".json");
  const savedBytes = await readFile(recordPath, "utf8");
  const savedDocument = JSON.parse(savedBytes);
  assert.equal(savedBytes.includes(command.requestId), false);
  assert.equal(savedDocument.deliveryCreateRequests.length, 1);
  savedDocument.records.push(project);
  await writeFile(recordPath, JSON.stringify(savedDocument));
  await assert.rejects(save({ ...command, requestId: randomUUID() }), code("DELIVERY_PROJECT_UNAVAILABLE", 409));
  await assert.rejects(update(linked.id, { expectedVersion: linked.version, notes: "Parent needs review" }), code("DELIVERY_PROJECT_UNAVAILABLE", 409));
  console.log("PASS ChicagoShots job deliveries and legacy records: scope and date checks, concurrency, exact replay, project and finance preservation.");
} finally {
  assert.equal(dirname(temporary), base);
  assert.ok(basename(temporary).startsWith("pf-job-deliveries-"));
  await rm(temporary, { recursive: true, force: true });
}
