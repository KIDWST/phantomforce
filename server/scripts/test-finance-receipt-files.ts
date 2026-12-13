import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  addFinanceTransaction, getCurrentFinanceReceiptFile, getFinanceLedger, publicFinanceLedger,
  saveFinanceReceiptReference, voidFinanceTransaction,
} from "../src/finance/finance-ledger-store.js";
import { prepareReceiptAttachment, receiptAttachmentDisposition, type ReceiptAttachmentInput } from "../src/finance/finance-receipt-files.js";

const base = resolve(tmpdir());
const root = await mkdtemp(join(base, "pf-receipt-attachments-"));
const tenantId = "receipt-fixture";
const scope = { root, tenantId, actor: "fixture-owner" };
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
const pdfInput: ReceiptAttachmentInput = { file_name: "Café  receipt.PDF", media_type: "application/pdf", content_base64: pdf.toString("base64") };

try {
  const original = await addFinanceTransaction({ ...scope, transaction: {
    date: "2026-11-14", description: "Synthetic receipt payment", amountMinor: 57_001,
    currency: "USD", category: "Service income", receipt: { attachment: pdfInput },
  } });
  const transactionId = original.result.transaction.id;
  assert.equal(original.result.transaction.receipt, undefined);
  const update = { ...scope, transactionId, expectedReceiptId: null, reference: "Matching file", url: null, attachment: pdfInput };
  const direct = await Promise.all(Array.from({ length: 4 }, () => saveFinanceReceiptReference(update)));
  const saved = direct.find(result => result.result.changed);
  assert.ok(saved);
  assert.equal(direct.filter(result => result.result.changed).length, 1);
  assert.ok(direct.every(result => result.result.receipt.id === saved.result.receipt.id && result.document.version === saved.document.version));
  const initialReceipt = saved.result.receipt;
  assert.deepEqual(initialReceipt.attachment, { fileName: pdfInput.file_name, mediaType: "application/pdf", byteLength: pdf.length, sha256: hash(pdf) });
  assert.ok(initialReceipt.attachment);
  assert.match(receiptAttachmentDisposition(initialReceipt.attachment), /^attachment; filename="receipt.pdf"; filename\*=UTF-8''Caf%C3%A9%20%20receipt\.PDF$/u);
  assert.equal((await readFile(saved.path, "utf8")).includes(pdfInput.content_base64), false);
  assert.deepEqual(publicFinanceLedger(original.document).summary, publicFinanceLedger(saved.document).summary);
  const open = { ...scope, transactionId, receiptId: initialReceipt.id };
  assert.deepEqual((await getCurrentFinanceReceiptFile(open)).bytes, pdf);
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, tenantId: "other-workspace" }), /receipt_attachment_not_found/u);
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, transactionId: "other-transaction" }), /receipt_attachment_not_found/u);

  const updated = await saveFinanceReceiptReference({
    ...scope, transactionId, reference: "Updated description", url: "https://example.test/receipt", expectedReceiptId: initialReceipt.id,
  });
  assert.deepEqual(updated.result.receipt.attachment, initialReceipt.attachment, "Omission preserves an existing attachment.");
  await assert.rejects(getCurrentFinanceReceiptFile(open), /receipt_attachment_not_found/u);
  const currentReceiptId = updated.result.receipt.id;
  assert.deepEqual((await getCurrentFinanceReceiptFile({ ...open, receiptId: currentReceiptId })).bytes, pdf);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const pngInput: ReceiptAttachmentInput = { file_name: "replacement.png", media_type: "image/png", content_base64: png.toString("base64") };
  const folder = join(root, "receipt-attachments", hash(tenantId));
  assert.deepEqual(await readdir(folder), [hash(pdf)]);
  await assert.rejects(saveFinanceReceiptReference({ ...update, expectedReceiptId: initialReceipt.id, attachment: pngInput }), /receipt_conflict/u);
  assert.deepEqual(await readdir(folder), [hash(pdf)], "A stale request writes no blob.");
  for (const invalid of [
    { ...pdfInput, file_name: "../receipt.pdf" }, { ...pdfInput, file_name: "receipt.png" },
    { ...pdfInput, file_name: "receipt.pdf\n" }, { ...pdfInput, content_base64: pdfInput.content_base64 + "\n" },
    { ...pngInput, content_base64: pdfInput.content_base64 },
  ]) await assert.rejects(saveFinanceReceiptReference({ ...update, expectedReceiptId: currentReceiptId, attachment: invalid }), /invalid_receipt_attachment/u);
  const tooBig = Buffer.alloc(5 * 1024 * 1024 + 1, 32);
  pdf.copy(tooBig);
  await assert.rejects(saveFinanceReceiptReference({ ...update, expectedReceiptId: currentReceiptId,
    attachment: { ...pdfInput, content_base64: tooBig.toString("base64") } }), /receipt_attachment_too_large/u);
  const max = tooBig.subarray(0, tooBig.length - 1);
  const replacement = { ...update, expectedReceiptId: currentReceiptId, attachment: { ...pdfInput, content_base64: max.toString("base64") } };
  const full = await saveFinanceReceiptReference(replacement);
  const fullId = full.result.receipt.id;
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, receiptId: currentReceiptId }), /receipt_attachment_not_found/u);
  assert.deepEqual((await getCurrentFinanceReceiptFile({ ...open, receiptId: fullId })).bytes, max);
  assert.equal((await saveFinanceReceiptReference(replacement)).document.version, full.document.version);

  const removal = { ...update, expectedReceiptId: fullId, attachment: null };
  const detached = await saveFinanceReceiptReference(removal);
  assert.equal(detached.result.receipt.attachment, undefined);
  assert.equal((await saveFinanceReceiptReference(removal)).document.version, detached.document.version);
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, receiptId: fullId }), /receipt_attachment_not_found/u);
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, receiptId: detached.result.receipt.id }), /receipt_attachment_not_found/u);
  assert.equal((await getFinanceLedger(tenantId, scope.actor, root)).transactions[0].receipt?.attachment, undefined);

  const pngReceipt = await saveFinanceReceiptReference({ ...update, expectedReceiptId: detached.result.receipt.id, attachment: pngInput });
  const pngId = pngReceipt.result.receipt.id;
  await writeFile(join(folder, hash(png)), Buffer.alloc(png.length, 88));
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, receiptId: pngId }), /receipt_attachment_unavailable/u);
  await voidFinanceTransaction({ ...scope, transactionId });
  await assert.rejects(getCurrentFinanceReceiptFile({ ...open, receiptId: pngId }), /receipt_attachment_not_found/u);

  const webp = Buffer.alloc(20);
  webp.write("RIFF", 0, "ascii");
  webp.writeUInt32LE(12, 4);
  webp.write("WEBPVP8X", 8, "ascii");
  assert.equal(prepareReceiptAttachment({ file_name: "sample.webp", media_type: "image/webp",
    content_base64: webp.toString("base64") }).metadata.mediaType, "image/webp");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00]);
  assert.equal(prepareReceiptAttachment({ file_name: "sample.jpeg", media_type: "image/jpeg",
    content_base64: jpeg.toString("base64") }).metadata.mediaType, "image/jpeg");

  const failedRoot = join(root, "blocked-file-storage");
  const failedScope = { ...scope, root: failedRoot };
  const pending = await addFinanceTransaction({ ...failedScope, transaction: { description: "Storage failure fixture", amountMinor: 100 } });
  await writeFile(join(failedRoot, "receipt-attachments"), "not a storage directory");
  const beforeFailure = await readFile(pending.path);
  await assert.rejects(saveFinanceReceiptReference({ ...update, ...failedScope, transactionId: pending.result.transaction.id }));
  assert.deepEqual(await readFile(pending.path), beforeFailure, "Blob storage failure cannot commit receipt metadata.");
  console.log("PASS private receipt attachments, file validation and max size, exact retries, scope and integrity.");
} finally {
  if (dirname(resolve(root)) === base) await rm(root, { recursive: true, force: true });
}
