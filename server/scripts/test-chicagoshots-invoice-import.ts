import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBusinessRecord } from "../src/business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import {
  createInvoice, getInvoiceDocument, setInvoiceOriginal, setInvoiceStatus, type Invoice,
} from "../src/finance/invoice-store.js";

const sandbox = await mkdtemp(join(tmpdir(), "pf-chicago-import-"));
const root = join(sandbox, "invoices");
const projects = join(sandbox, "projects");
const ledger = join(sandbox, "ledger");
const actor = "fixture-owner";
const foreignTenant = "phantomforce";
const invoicePath = join(root, tenantId + ".json");
const scope = { tenantId, actor, root };
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const originalBytes = Buffer.from("%PDF-1.7\nSynthetic dated invoice evidence.\n%%EOF");
const original = {
  file_name: "Recorded résumé.pdf", media_type: "application/pdf", content_base64: originalBytes.toString("base64"),
};
const fields = {
  status: "draft", source: "manual", clientName: "Synthetic league",
  clientCompany: "Example Company", clientEmail: "", clientAddress: "",
  issueDate: "2026-10-09", dueDate: "2026-11-02", currency: "EUR",
  lineItems: [{ description: "Synthetic studio service", quantity: 2.5, unitPriceMinor: 4751 }],
  taxRatePct: 3.4, discountMinor: 150, notes: "Historical fixture",
};
const request = {
  tenant_id: tenantId, idempotencyKey: randomUUID(), invoice: fields, originalAttachment: original,
};
const nativeCollection = "/api/invoices?tenant_id=" + tenantId;

Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", PHANTOMFORCE_ACCESS_DATA_DIR: join(sandbox, "access"),
  DATABASE_URL: "", PHANTOMFORCE_BUSINESS_RECORDS_DIR: projects,
  PHANTOMFORCE_FINANCE_LEDGER_DIR: ledger, PHANTOMFORCE_INVOICE_DIR: root,
  PHANTOMFORCE_DATA_DIR: join(sandbox, "data"), PHANTOM_LIVE_PROVIDERS_ENABLED: "false",
});

try {
  const project = await createBusinessRecord(tenantId, { kind: "project", title: "Synthetic media project" }, actor, projects);
  const legacy = (await createInvoice({
    ...scope, invoice: { ...fields, status: "sent", originalInvoiceNumber: "Ignored outside import" },
  })).result.invoice;
  assert.equal(legacy.originalInvoiceNumber, undefined);
  const legacyDocument = JSON.parse(await readFile(invoicePath, "utf8"));
  legacyDocument.invoices[0].privateMigrationMarker = "Legacy billing snapshot";
  await writeFile(invoicePath, JSON.stringify(legacyDocument), "utf8");
  const originalDocument = await readFile(invoicePath, "utf8");
  const { app } = await import("../src/index.js");
  try {
    const login = async (sessionId: string) => {
      const reply = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(reply.statusCode, 200, reply.body);
      return "Bearer " + reply.json().token;
    };
    const authorization = await login("admin-jordan");
    const memberAuthorization = await login("client-chicagoshots");
    const headers = { authorization, "x-phantomforce-business": tenantId };
    const submit = (payload: object, requestHeaders: Record<string, string> = headers) =>
      app.inject({ method: "POST", url: "/api/invoices/import", headers: requestHeaders, payload });
    const fileUrl = (id: string) => "/api/invoices/" + id + "/original?tenant_id=" + tenantId;
    const tryInput = (changes: object) => submit({ ...request, ...changes });
    const addLegacyOriginal = async (invoice: Invoice, attachment = original) => setInvoiceOriginal({
      ...scope, invoiceId: invoice.id, input: { tenant_id: tenantId, expected_updated_at: invoice.updatedAt, attachment },
    });

    const denied = [
      await submit(request, {}),
      await submit(request, { authorization }),
      await submit(request, { ...headers, authorization: memberAuthorization }),
      await submit(request, { authorization, "x-phantomforce-business": foreignTenant }),
      await tryInput({ tenant_id: foreignTenant }),
    ];
    assert.deepEqual(denied.map(reply => reply.statusCode), [401, 403, 403, 403, 403]);
    assert.ok(denied.every(reply => reply.headers["cache-control"] === "private, no-store" &&
      reply.headers["x-content-type-options"] === "nosniff"));

    for (const changes of [
      { tenant_id: undefined },
      { idempotencyKey: undefined },
      { issuedOn: "" },
      { issuedOn: null },
      { issuedOn: "2026-02-30" },
      { issuedOn: "0000-01-01" },
      { issuedOn: "9999-12-31" },
      { originalInvoiceNumber: "" },
      { originalInvoiceNumber: " \u00a0 " },
      { originalInvoiceNumber: null },
      { originalInvoiceNumber: "I".repeat(91) },
      { originalInvoiceNumber: "Invoice\ncontinued" },
      { originalInvoiceNumber: "Invoice\t123" },
      { originalInvoiceNumber: "Invoice\u202e123" },
      { originalInvoiceNumber: "Invoice\u2028123" },
      { originalAttachment: undefined },
      { originalAttachment: { ...original, file_name: "Not a JPEG.jpg", media_type: "image/jpeg" } },
      { invoice: { ...fields, issueDate: undefined } },
      { invoice: { ...fields, dueDate: "2026-10-08" } },
      { invoice: { ...fields, status: "paid" } },
      { invoice: { ...fields, clientName: "  " } },
      { invoice: { ...fields, clientEmail: "bad@local" } },
      { invoice: { ...fields, currency: "ZZZ" } },
      { invoice: { ...fields, projectId: "not-a-project-id" } },
      { invoice: { ...fields, lineItems: [{ description: "No direct negatives", quantity: 1, unitPriceMinor: -1 }] } },
      { invoice: { ...fields, lineItems: [{ description: "Out of bounds", quantity: 100_000, unitPriceMinor: 100_000_000_000 }] } },
      { invoice: { ...fields, discountMinor: 100_000 } },
    ]) {
      const response = await tryInput(changes);
      assert.equal(response.statusCode, 400, response.body);
    }
    assert.equal((await tryInput({ invoice: { ...fields, projectId: randomUUID() } })).statusCode, 404);
    assert.equal(await readFile(invoicePath, "utf8"), originalDocument, "Rejected imports leave invoice history untouched.");

    // Induce a private blob failure without modifying any financial record.
    const blobPath = join(root, "receipt-attachments", digest(tenantId), digest(originalBytes));
    await mkdir(dirname(blobPath), { recursive: true });
    await writeFile(blobPath, Buffer.alloc(originalBytes.length, 0x61));
    assert.equal((await submit(request)).statusCode, 503);
    assert.equal((await tryInput({ issuedOn: "2026-10-12" })).statusCode, 503);
    assert.equal(await readFile(invoicePath, "utf8"), originalDocument, "An unavailable original cannot leave any invoice or audit.");
    await rm(blobPath);

    const draftOriginalNumber = "CS/2026-078";
    const linkedRequest = { ...request, originalInvoiceNumber: " " + draftOriginalNumber + " ",
      invoice: { ...fields, projectId: project.id } };
    const simultaneousDuplicate = {
      ...linkedRequest, idempotencyKey: randomUUID(), originalInvoiceNumber: "Do not replace the reference",
      originalAttachment: { ...original, file_name: "Renamed source.pdf" },
      invoice: { ...linkedRequest.invoice, clientName: "Do not replace the saved client" },
    };
    const established = await submit(linkedRequest);
    assert.equal(established.statusCode, 200, established.body);
    const first = established.json();
    assert.equal(first.created, true);
    assert.equal(first.duplicateOriginal, false);
    assert.equal(first.originalSha256, digest(originalBytes));
    assert.equal(first.invoice.status, "draft");
    assert.equal(first.invoice.source, "document_analysis");
    assert.equal(first.invoice.projectId, project.id);
    assert.equal(first.invoice.issueDate, fields.issueDate);
    assert.equal(first.invoice.dueDate, fields.dueDate);
    assert.equal(first.invoice.currency, "EUR");
    assert.equal(first.invoice.subtotalMinor, 11878);
    assert.equal(first.invoice.taxMinor, 404);
    assert.equal(first.invoice.totalMinor, 12132);
    assert.equal(first.invoice.issuedOn, undefined);
    assert.equal(first.invoice.originalAttachment.fileName, original.file_name);
    assert.equal(first.invoice.originalAttachment.sha256, digest(originalBytes));
    assert.equal(first.invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.notEqual(first.invoice.number, draftOriginalNumber, "Import keeps the native invoice number independent.");
    assert.equal(first.document.invoices.find((row: Invoice) => row.id === first.invoice.id).originalInvoiceNumber, draftOriginalNumber);
    assert.doesNotMatch(established.body, /content_base64|originalAttachmentUpdatedAt|originalHash/u);
    assert.deepEqual(JSON.parse(await readFile(invoicePath, "utf8")).invoices.find((row: Invoice) => row.id === legacy.id),
      legacyDocument.invoices[0], "An import preserves the stored snapshot of every existing invoice.");
    assert.deepEqual((await app.inject({ method: "GET", url: fileUrl(first.invoice.id), headers })).rawPayload, originalBytes);

    const beforeRepeat = await readFile(invoicePath, "utf8");
    const repeated = await submit({ ...linkedRequest, originalInvoiceNumber: draftOriginalNumber });
    assert.equal(repeated.statusCode, 200, repeated.body);
    assert.equal(repeated.json().created, false);
    assert.equal(repeated.json().duplicateOriginal, false);
    assert.equal(repeated.json().originalSha256, digest(originalBytes));
    assert.equal(repeated.json().invoice.id, first.invoice.id);
    assert.equal(repeated.json().invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.equal(repeated.json().document.version, first.document.version);
    const duplicate = await submit(simultaneousDuplicate);
    assert.equal(duplicate.statusCode, 200, duplicate.body);
    assert.equal(duplicate.json().created, false);
    assert.equal(duplicate.json().duplicateOriginal, true);
    assert.equal(duplicate.json().invoice.clientName, fields.clientName);
    assert.equal(duplicate.json().invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.equal(duplicate.json().invoice.number, first.invoice.number);
    assert.equal(duplicate.json().invoice.originalAttachment.fileName, original.file_name);
    assert.equal(duplicate.json().originalSha256, digest(originalBytes));
    const fingerprintConflict = await submit({ ...linkedRequest, originalAttachment: { ...original, file_name: "Different title.pdf" } });
    assert.equal(fingerprintConflict.statusCode, 409, fingerprintConflict.body);
    assert.equal(fingerprintConflict.json().code, "INVOICE_RETRY_CONFLICT");
    for (const originalInvoiceNumber of ["CS/2026-079", undefined]) {
      const change = await submit({ ...linkedRequest, originalInvoiceNumber });
      assert.equal(change.statusCode, 409, change.body);
      assert.equal(change.json().code, "INVOICE_RETRY_CONFLICT");
    }
    const ordinaryAttempt = await app.inject({ method: "POST", url: "/api/invoices", headers,
      payload: { tenant_id: tenantId, idempotencyKey: linkedRequest.idempotencyKey, invoice: linkedRequest.invoice } });
    assert.equal(ordinaryAttempt.statusCode, 409, ordinaryAttempt.body);
    assert.equal(ordinaryAttempt.json().code, "INVOICE_RETRY_CONFLICT");
    const issuedOn = "2026-10-12";
    const attemptToIssueExistingDraft = await submit({ ...linkedRequest, issuedOn });
    assert.equal(attemptToIssueExistingDraft.statusCode, 409, attemptToIssueExistingDraft.body);
    assert.equal(attemptToIssueExistingDraft.json().code, "INVOICE_RETRY_CONFLICT");
    const duplicateDraft = await submit({ ...simultaneousDuplicate, issuedOn });
    assert.equal(duplicateDraft.statusCode, 200, duplicateDraft.body);
    assert.equal(duplicateDraft.json().duplicateOriginal, true);
    assert.equal(duplicateDraft.json().invoice.id, first.invoice.id);
    assert.equal(duplicateDraft.json().invoice.status, "draft");
    assert.equal(duplicateDraft.json().invoice.issuedOn, undefined);
    assert.equal(await readFile(invoicePath, "utf8"), beforeRepeat, "Exact replies and duplicate imports perform no write.");

    const { source: _source, status: _status, ...editable } = fields;
    const edited = await app.inject({ method: "PATCH", url: "/api/invoices/" + first.invoice.id + "/draft", headers,
      payload: { tenant_id: tenantId, request_id: randomUUID(), expected_updated_at: first.invoice.updatedAt,
        invoice: { ...editable, notes: "Reviewed historical details." } } });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.equal(edited.json().invoice.number, first.invoice.number);
    assert.equal(edited.json().invoice.originalAttachment.sha256, digest(originalBytes));

    const issuedBytes = Buffer.from("%PDF-1.7\nSynthetic already issued invoice evidence.\n%%EOF");
    const issuedOriginalNumber = "CS/2026-107";
    const issuedRequest = {
      ...linkedRequest, idempotencyKey: randomUUID(), issuedOn, originalInvoiceNumber: issuedOriginalNumber,
      originalAttachment: { ...original, file_name: "Previously issued.pdf", content_base64: issuedBytes.toString("base64") },
    };
    const issuedResponse = await submit(issuedRequest);
    assert.equal(issuedResponse.statusCode, 200, issuedResponse.body);
    const issuedImport = issuedResponse.json();
    assert.equal(issuedImport.created, true);
    assert.equal(issuedImport.duplicateOriginal, false);
    const issuedInvoice = issuedImport.invoice;
    assert.equal(issuedInvoice.status, "sent");
    assert.equal(issuedInvoice.projectId, project.id);
    assert.equal(issuedInvoice.issueDate, fields.issueDate);
    assert.equal(issuedInvoice.issuedOn, issuedOn);
    assert.equal(issuedInvoice.originalInvoiceNumber, issuedOriginalNumber);
    assert.notEqual(issuedInvoice.number, issuedOriginalNumber);
    assert.equal(issuedImport.originalSha256, digest(issuedBytes));
    assert.deepEqual((await app.inject({ method: "GET", url: fileUrl(issuedInvoice.id), headers })).rawPayload, issuedBytes);

    const beforeIssuedRetry = await readFile(invoicePath, "utf8");
    const issuedRetry = await submit(issuedRequest);
    assert.equal(issuedRetry.statusCode, 200, issuedRetry.body);
    assert.equal(issuedRetry.json().created, false);
    assert.equal(issuedRetry.json().duplicateOriginal, false);
    assert.deepEqual(issuedRetry.json().invoice, issuedInvoice);
    for (const changedDate of ["2026-10-13", undefined]) {
      const change = await submit({ ...issuedRequest, issuedOn: changedDate });
      assert.equal(change.statusCode, 409, change.body);
      assert.equal(change.json().code, "INVOICE_RETRY_CONFLICT");
    }
    const duplicateIssued = await submit({ ...issuedRequest, idempotencyKey: randomUUID(), issuedOn: "2026-10-13" });
    assert.equal(duplicateIssued.statusCode, 200, duplicateIssued.body);
    assert.equal(duplicateIssued.json().created, false);
    assert.equal(duplicateIssued.json().duplicateOriginal, true);
    assert.deepEqual(duplicateIssued.json().invoice, issuedInvoice);
    assert.equal(await readFile(invoicePath, "utf8"), beforeIssuedRetry);

    const issuedActivity = async (date: string) => {
      const response = await app.inject({ method: "GET", headers, url:
        "/api/business-workspaces/chicagoshots/billing-activity?kind=issued&from=" + date + "&to=" + date });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().items.find((row: { invoiceId: string }) => row.invoiceId === issuedInvoice.id);
    };
    const activityRow = await issuedActivity(issuedOn);
    assert.equal(activityRow?.date, issuedOn);
    assert.equal(activityRow?.amountMinor, issuedInvoice.totalMinor);
    assert.equal(await issuedActivity(fields.issueDate), undefined);

    const maximum = Buffer.concat([originalBytes, Buffer.alloc(5 * 1024 * 1024 - originalBytes.length)]);
    const maximumRequest = {
      ...linkedRequest, idempotencyKey: randomUUID(), originalInvoiceNumber: undefined,
      originalAttachment: { ...original, content_base64: maximum.toString("base64") },
    };
    const [concurrentFirst, concurrentOther] = await Promise.all([
      submit(maximumRequest),
      submit({ ...maximumRequest, idempotencyKey: randomUUID() }),
    ]);
    assert.equal(concurrentFirst.statusCode, 200, concurrentFirst.body);
    assert.equal(concurrentOther.statusCode, 200, concurrentOther.body);
    assert.equal(concurrentFirst.json().invoice.id, concurrentOther.json().invoice.id);
    assert.equal(concurrentFirst.json().invoice.originalInvoiceNumber, undefined);
    assert.equal(concurrentFirst.json().originalSha256, digest(maximum));
    assert.deepEqual([concurrentFirst.json().created, concurrentOther.json().created].sort(), [false, true]);
    assert.deepEqual([concurrentFirst.json().duplicateOriginal, concurrentOther.json().duplicateOriginal].sort(), [false, true]);
    const downloaded = await app.inject({ method: "GET", url: fileUrl(concurrentFirst.json().invoice.id), headers });
    assert.equal(downloaded.statusCode, 200);
    assert.deepEqual(downloaded.rawPayload, maximum);
    const oversized = await submit({
      ...maximumRequest, idempotencyKey: randomUUID(),
      originalAttachment: { ...original, content_base64: Buffer.concat([maximum, Buffer.from([0])]).toString("base64") },
    });
    assert.equal(oversized.statusCode, 413);
    assert.equal(oversized.headers["cache-control"], "private, no-store");

    const paid = (await setInvoiceStatus({ ...scope, invoiceId: first.invoice.id, status: "paid" })).result.invoice;
    await setInvoiceOriginal({
      ...scope, invoiceId: paid.id, input: { tenant_id: tenantId, expected_updated_at: paid.updatedAt, attachment: null },
    });
    const reimportAfterRemoval = await submit({ ...linkedRequest, idempotencyKey: randomUUID() });
    assert.equal(reimportAfterRemoval.statusCode, 200, reimportAfterRemoval.body);
    assert.equal(reimportAfterRemoval.json().duplicateOriginal, true);
    assert.equal(reimportAfterRemoval.json().originalSha256, digest(originalBytes));
    assert.equal(reimportAfterRemoval.json().invoice.status, "paid");
    assert.equal(reimportAfterRemoval.json().invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.equal(reimportAfterRemoval.json().invoice.originalAttachment, undefined);
    const exactAfterRemoval = await submit(linkedRequest);
    assert.equal(exactAfterRemoval.json().duplicateOriginal, false);
    assert.equal(exactAfterRemoval.json().originalSha256, digest(originalBytes));
    assert.equal(exactAfterRemoval.json().invoice.originalInvoiceNumber, draftOriginalNumber);
    assert.equal(exactAfterRemoval.json().invoice.originalAttachment, undefined);

    const standalone = Buffer.from("%PDF-1.7\nOriginal of a pre-existing manual invoice.\n%%EOF");
    const standaloneOriginal = { ...original, content_base64: standalone.toString("base64") };
    const attachedLegacy = (await addLegacyOriginal(legacy, standaloneOriginal)).result.invoice;
    const existingManual = await submit({ ...linkedRequest, idempotencyKey: randomUUID(), originalAttachment: standaloneOriginal });
    assert.equal(existingManual.statusCode, 200, existingManual.body);
    assert.equal(existingManual.json().duplicateOriginal, true);
    assert.equal(existingManual.json().invoice.id, legacy.id);
    assert.equal(existingManual.json().invoice.source, "manual");
    assert.equal(existingManual.json().originalSha256, digest(standalone));
    const linkedLegacy = (await addLegacyOriginal(attachedLegacy)).result.invoice;
    const beforeAmbiguous = await readFile(invoicePath, "utf8");
    const ambiguous = await submit({ ...linkedRequest, idempotencyKey: randomUUID() });
    assert.equal(ambiguous.statusCode, 409, ambiguous.body);
    assert.equal(ambiguous.json().code, "INVOICE_IMPORT_DUPLICATE_CONFLICT");
    assert.equal(await readFile(invoicePath, "utf8"), beforeAmbiguous);

    const view = await app.inject({ method: "GET", url: nativeCollection, headers: { ...headers, authorization: memberAuthorization } });
    assert.equal(view.statusCode, 200);
    assert.ok(view.json().invoices.some((row: Invoice) => row.id === linkedLegacy.id));
    assert.doesNotMatch(view.body, /Recorded résumé|originalAttachment|originalHash|originalSha256/u);
    const recorded = await getInvoiceDocument(tenantId, actor, root);
    assert.equal(recorded.invoices.length, 4);
    assert.equal(recorded.audit.filter(row => row.eventType === "invoice_created").length, 4);
    const issuanceAudit = recorded.audit.filter(row => row.eventType === "invoice_issued");
    assert.equal(issuanceAudit.length, 1);
    assert.equal(issuanceAudit[0]?.invoiceId, issuedInvoice.id);
    assert.equal(issuanceAudit[0]?.issuedOn, issuedOn);
    await assert.rejects(readFile(join(ledger, tenantId + ".json")), { code: "ENOENT" });
  } finally {
    await app.close();
  }
  console.log("PASS atomic ChicagoShots invoice imports, draft and historical issuance, original bytes, idempotency, duplicates, scope and maximum upload.");
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
