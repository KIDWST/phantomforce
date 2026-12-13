import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CHICAGOSHOTS_TENANT_ID as tenantId } from "../src/business-workspaces/business-scope.js";
import {
  createInvoice, getInvoiceDocument, getCurrentInvoiceOriginalFile, recordInvoiceVoided, setInvoiceOriginal,
  type Invoice,
} from "../src/finance/invoice-store.js";
import { chicagoDate } from "../src/finance/recorded-business-date.js";

const folder = resolve(tmpdir());
const sandbox = await mkdtemp(join(folder, "pf-chicago-original-"));
const root = join(sandbox, "invoices");
const foreignTenant = "phantomforce";
const actor = "fixture-owner";
const invoicePath = join(root, tenantId + ".json");
const setup = { tenantId, actor, root };
const pdfBytes = Buffer.from("%PDF-1.7\nSynthetic invoice evidence.\n%%EOF");
const otherBytes = Buffer.from("%PDF-1.7\nDifferent synthetic invoice evidence.\n%%EOF");
const pdf = { file_name: "Original résumé.pdf", media_type: "application/pdf", content_base64: pdfBytes.toString("base64") };
const alternate = { file_name: "Revised.pdf", media_type: "application/pdf", content_base64: otherBytes.toString("base64") };
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const ownerDraft = async (extra: Record<string, unknown> = {}, tenant = tenantId) =>
  (await createInvoice({ ...setup, tenantId: tenant, invoice: {
    clientName: "Synthetic owner client", issueDate: "2026-10-09", dueDate: "2026-11-02", currency: "EUR",
    lineItems: [{ description: "Synthetic studio service", quantity: 2, unitPriceMinor: 4750 }],
    taxRatePct: 3.4, discountMinor: 150, notes: "Historical fixture", ...extra,
  } })).result.invoice;
const invoiceBody = (invoice: Invoice, attachment: typeof pdf | null = pdf) => ({
  tenant_id: tenantId, expected_updated_at: invoice.updatedAt, attachment,
});
const storeOriginal = (invoice: Invoice, attachment: typeof pdf | null = pdf) =>
  setInvoiceOriginal({ ...setup, invoiceId: invoice.id, input: invoiceBody(invoice, attachment) });

Object.assign(process.env, {
  NODE_ENV: "development", PHANTOMFORCE_SERVER_LISTEN: "false", PHANTOMFORCE_SERVER_LOGGER: "false",
  PHANTOMFORCE_AUTH_PROVIDER: "demo", PHANTOMFORCE_ENABLE_DEMO_AUTH: "true",
  PHANTOMFORCE_SKIP_SERVER_DOTENV: "true", PHANTOMFORCE_ALLOW_UNSIGNED_SESSION_HEADER: "false",
  PHANTOMFORCE_ACCESS_REPOSITORY: "json-file", PHANTOMFORCE_ACCESS_DATA_DIR: join(sandbox, "access"),
  DATABASE_URL: "", PHANTOMFORCE_BUSINESS_RECORDS_DIR: join(sandbox, "projects"),
  PHANTOMFORCE_FINANCE_LEDGER_DIR: join(sandbox, "ledger"), PHANTOMFORCE_INVOICE_DIR: root,
  PHANTOMFORCE_DATA_DIR: join(sandbox, "data"), PHANTOM_LIVE_PROVIDERS_ENABLED: "false",
});

try {
  const draft = await ownerDraft({ originalAttachment: {
    fileName: pdf.file_name, mediaType: pdf.media_type, byteLength: pdfBytes.length, sha256: digest(pdfBytes),
  } });
  assert.equal(draft.originalAttachment, undefined, "Create must not trust caller-supplied original metadata.");
  const first = await storeOriginal(draft);
  const applied = first.result.invoice;
  assert.equal(first.result.changed, true);
  assert.deepEqual(applied, { ...draft, updatedAt: applied.updatedAt, originalAttachmentUpdatedAt: applied.updatedAt, originalAttachment: {
    fileName: pdf.file_name, mediaType: pdf.media_type, byteLength: pdfBytes.length, sha256: digest(pdfBytes),
  } });
  const repeat = await storeOriginal(draft);
  assert.equal(repeat.result.changed, false);
  assert.equal(repeat.document.version, first.document.version);
  assert.deepEqual(repeat.result.invoice, applied);

  const races = await Promise.allSettled([storeOriginal(applied, alternate), storeOriginal(applied, null)]);
  assert.equal(races[0].status, "fulfilled");
  assert.equal(races[1].status, "rejected");
  if (races[0].status !== "fulfilled" || races[1].status !== "rejected") throw Error("Unexpected race result.");
  assert.equal(races[1].reason.code, "INVOICE_ORIGINAL_STALE");
  const revised = races[0].value.result.invoice;
  const latest = await getCurrentInvoiceOriginalFile({ tenantId, invoiceId: draft.id, root });
  assert.deepEqual(latest.bytes, otherBytes);

  const removed = await storeOriginal(revised, null);
  assert.equal(removed.result.invoice.originalAttachment, undefined);
  assert.equal((await storeOriginal(revised, null)).result.changed, false);
  await assert.rejects(getCurrentInvoiceOriginalFile({ tenantId, invoiceId: draft.id, root }),
    { code: "INVOICE_ORIGINAL_NOT_FOUND", statusCode: 404 });
  assert.equal((await getInvoiceDocument(tenantId, actor, root)).audit
    .filter(row => row.invoiceId === draft.id && row.eventType === "invoice_original_changed").length, 3);

  // Attaching evidence to a historical void must leave its recorded void and its exact replay valid.
  const legacy = await ownerDraft({ status: "sent" });
  const voidDate = chicagoDate(new Date());
  const voidRequest = { ...setup, invoiceId: legacy.id,
    input: { tenant_id: tenantId, request_id: randomUUID(), expected_updated_at: legacy.updatedAt,
      voided_on: voidDate, reason: "Synthetic historical void" } };
  const voided = (await recordInvoiceVoided(voidRequest, async () => {})).result.invoice;
  const voidOriginal = (await storeOriginal(voided)).result.invoice;
  assert.deepEqual(voidOriginal, { ...voided, originalAttachment: applied.originalAttachment,
    updatedAt: voidOriginal.updatedAt, originalAttachmentUpdatedAt: voidOriginal.updatedAt });
  const replayedVoid = await recordInvoiceVoided(voidRequest, async () => {});
  assert.equal(replayedVoid.result.replayed, true);
  assert.equal(replayedVoid.result.appliedUpdatedAt, voided.updatedAt);
  assert.equal(replayedVoid.result.invoice.voidReason, voided.voidReason);
  assert.equal((await storeOriginal(voidOriginal, null)).result.invoice.status, "void");

  const { app } = await import("../src/index.js");
  try {
    const login = async (sessionId: string) => {
      const reply = await app.inject({ method: "POST", url: "/auth/demo-login", payload: { sessionId } });
      assert.equal(reply.statusCode, 200, reply.body);
      return "Bearer " + reply.json().token;
    };
    const authorization = await login("admin-jordan");
    const member = await login("client-chicagoshots");
    const headers = { authorization, "x-phantomforce-business": tenantId };
    const signed = await ownerDraft({ status: "paid" });
    const foreign = await ownerDraft({}, foreignTenant);
    const path = "/api/invoices/" + signed.id + "/original";
    const put = (payload: object, scope: Record<string, string> = headers, url = path) =>
      app.inject({ method: "PUT", url, payload, headers: scope });
    const get = (scope: Record<string, string> = headers, url = path, tenant = tenantId) =>
      app.inject({ method: "GET", url: url + "?tenant_id=" + tenant, headers: scope });

    const anonymous = await put(invoiceBody(signed), {});
    const anonymousDownload = await get({});
    assert.deepEqual([anonymous, anonymousDownload].map(reply => reply.statusCode), [401, 401]);
    const denied = [
      await put(invoiceBody(signed), { authorization }),
      await put(invoiceBody(signed), { ...headers, authorization: member }),
      await put({ ...invoiceBody(signed), tenant_id: foreignTenant }),
      await put(invoiceBody(signed), { authorization, "x-phantomforce-business": foreignTenant }),
      await get({ ...headers, authorization: member }),
      await get(headers, path, foreignTenant),
    ];
    assert.deepEqual(denied.map(reply => reply.statusCode), [403, 403, 403, 403, 403, 403]);
    assert.ok([...denied, anonymous, anonymousDownload].every(reply =>
      reply.headers["cache-control"] === "private, no-store" && reply.headers["x-content-type-options"] === "nosniff"));
    assert.equal((await get()).statusCode, 404);
    assert.equal((await get(headers, "/api/invoices/" + foreign.id + "/original")).statusCode, 404);
    assert.equal((await put(invoiceBody(signed), headers, "/api/invoices/" + signed.number + "/original")).statusCode, 404);
    assert.equal((await put({ expected_updated_at: signed.updatedAt, attachment: pdf })).statusCode, 400);
    assert.equal((await put(invoiceBody(signed, { ...pdf, file_name: "Wrong.png" }))).statusCode, 400);

    // Exercise the real storage and Fastify body limit with the maximum raw upload size.
    const maximum = Buffer.concat([pdfBytes, Buffer.alloc(5 * 1024 * 1024 - pdfBytes.length)]);
    const attached = await put(invoiceBody(signed, { ...pdf, content_base64: maximum.toString("base64") }));
    assert.equal(attached.statusCode, 200, attached.body);
    const { invoice: saved, changed, version } = attached.json();
    assert.equal(changed, true);
    assert.equal(saved.status, "paid");
    assert.equal(saved.totalMinor, signed.totalMinor);
    assert.equal(saved.originalAttachment.sha256, digest(maximum));
    assert.equal(saved.originalAttachment.byteLength, maximum.length);
    assert.equal(typeof version, "number");
    assert.equal(Object.hasOwn(saved.originalAttachment, "content_base64"), false);
    assert.equal(Object.hasOwn(saved, "originalAttachmentUpdatedAt"), false);

    const downloaded = await get();
    assert.equal(downloaded.statusCode, 200);
    assert.equal(downloaded.headers["cache-control"], "private, no-store");
    assert.equal(downloaded.headers["x-content-type-options"], "nosniff");
    assert.equal(downloaded.headers["content-type"], "application/pdf");
    assert.match(String(downloaded.headers["content-disposition"]), /^attachment; filename="original-invoice\.pdf"; filename\*=UTF-8''Original%20r%C3%A9sum%C3%A9\.pdf$/u);
    assert.deepEqual(downloaded.rawPayload, maximum);
    const list = await app.inject({ method: "GET", url: "/api/invoices?tenant_id=" + tenantId, headers });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().invoices.find((row: Invoice) => row.id === signed.id).originalAttachment.sha256, digest(maximum));
    assert.equal(list.body.includes(maximum.subarray(0, 96).toString("base64")), false);
    assert.equal(list.body.includes("originalAttachmentUpdatedAt"), false);
    const memberList = await app.inject({ method: "GET", url: "/api/invoices?tenant_id=" + tenantId,
      headers: { ...headers, authorization: member } });
    assert.equal(memberList.statusCode, 200, memberList.body);
    const visible = memberList.json().invoices.find((row: Invoice) => row.id === signed.id);
    assert.ok(visible);
    assert.equal(Object.hasOwn(visible, "originalAttachment"), false);
    assert.equal(Object.hasOwn(visible, "originalAttachmentUpdatedAt"), false);

    // Damaged content must fail closed even when an exact save is retried.
    const currentBlob = join(root, "receipt-attachments", digest(tenantId), digest(maximum));
    await writeFile(currentBlob, Buffer.from(maximum).fill(0x65, maximum.length - 1));
    assert.equal((await get()).statusCode, 503);
    const corruptReplay = await put(invoiceBody(signed, { ...pdf, content_base64: maximum.toString("base64") }));
    assert.equal(corruptReplay.statusCode, 503);
  } finally {
    await app.close();
  }

  const onDisk = JSON.parse(await readFile(invoicePath, "utf8"));
  const original = onDisk.invoices.find((row: Invoice) => row.originalAttachment);
  assert.ok(original);
  original.originalAttachment.sha256 = "../host-file";
  await writeFile(invoicePath, JSON.stringify(onDisk));
  await assert.rejects(getInvoiceDocument(tenantId, actor, root), { code: "INVOICE_ORIGINAL_UNAVAILABLE", statusCode: 503 });
  console.log("PASS private ChicagoShots invoice originals, exact revisions and retries, paid/void preservation, maximum upload, and integrity.");
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
