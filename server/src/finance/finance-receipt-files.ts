import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";

const maxFileBytes = 5 * 1024 * 1024;
const maxBase64Chars = 4 * Math.ceil(maxFileBytes / 3);
export const financeReceiptUploadBodyLimit = 7 * 1024 * 1024;
const allowedMedia = z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const extensions = {
  "application/pdf": ["pdf"], "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/webp": ["webp"],
};
export const FinanceReceiptAttachmentInput = z.object({
  file_name: z.string().min(1).max(180),
  media_type: allowedMedia,
  content_base64: z.string().min(1),
}).strict();
export type ReceiptAttachmentInput = z.infer<typeof FinanceReceiptAttachmentInput>;

const attachmentMetadata = z.object({
  fileName: z.string().min(1).max(180),
  mediaType: allowedMedia,
  byteLength: z.number().int().min(1).max(maxFileBytes),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type FinanceReceiptAttachment = z.infer<typeof attachmentMetadata>;
type PreparedReceiptAttachment = { metadata: FinanceReceiptAttachment; bytes: Buffer };

function sha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function validFilename(fileName: string, mediaType: FinanceReceiptAttachment["mediaType"]) {
  const extension = fileName.trimEnd().split(".").at(-1)?.toLowerCase();
  return !/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(fileName)
    && /^.+\.[^.]+$/u.test(fileName.trimEnd()) && Boolean(extension && extensions[mediaType].includes(extension));
}

function matchesMedia(bytes: Buffer, mediaType: FinanceReceiptAttachment["mediaType"]) {
  switch (mediaType) {
    case "application/pdf":
      return /^%PDF-[12]\.\d(?:\r|\n)/u.test(bytes.toString("ascii", 0, 12));
    case "image/jpeg":
      return bytes.length >= 5 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/webp":
      return bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF"
        && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString("ascii", 8, 12) === "WEBP"
        && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16));
  }
}

export function prepareReceiptAttachment(input: ReceiptAttachmentInput): PreparedReceiptAttachment {
  const value = FinanceReceiptAttachmentInput.safeParse(input);
  if (!value.success) throw new Error("invalid_receipt_attachment");
  const { file_name: fileName, media_type: mediaType, content_base64: encoded } = value.data;
  if (!validFilename(fileName, mediaType)) throw new Error("invalid_receipt_attachment");
  if (encoded.length > maxBase64Chars) throw new Error("receipt_attachment_too_large");
  if (encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) throw new Error("invalid_receipt_attachment");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > maxFileBytes) throw new Error("receipt_attachment_too_large");
  if (bytes.toString("base64") !== encoded || !matchesMedia(bytes, mediaType)) throw new Error("invalid_receipt_attachment");
  return { metadata: { fileName, mediaType, byteLength: bytes.length, sha256: sha256(bytes) }, bytes };
}

export function readReceiptAttachmentMetadata(value: unknown): FinanceReceiptAttachment | undefined {
  if (value === undefined) return;
  const parsed = attachmentMetadata.safeParse(value);
  if (!parsed.success || !validFilename(parsed.data.fileName, parsed.data.mediaType)) throw new Error("receipt_attachment_unavailable");
  return parsed.data;
}

export function sameReceiptAttachment(current?: FinanceReceiptAttachment, desired?: FinanceReceiptAttachment) {
  if (!current || !desired) return current === desired;
  return current.sha256 === desired.sha256 && current.fileName === desired.fileName
    && current.mediaType === desired.mediaType && current.byteLength === desired.byteLength;
}

function directory(ledgerRoot: string, tenantId: string) {
  return resolve(ledgerRoot, "receipt-attachments", sha256(tenantId));
}

export async function readReceiptAttachmentFile(ledgerRoot: string, tenantId: string, metadata: FinanceReceiptAttachment) {
  const handle = await open(resolve(directory(ledgerRoot, tenantId), metadata.sha256), "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== metadata.byteLength) throw new Error("receipt_attachment_unavailable");
    const buffer = Buffer.alloc(metadata.byteLength);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw new Error("receipt_attachment_unavailable");
      offset += bytesRead;
    }
    if (sha256(buffer) !== metadata.sha256 || !matchesMedia(buffer, metadata.mediaType)) throw new Error("receipt_attachment_unavailable");
    return buffer;
  } finally {
    await handle.close();
  }
}

/** Publish a complete private blob before committing any ledger reference to it. */
export async function writeReceiptAttachmentFile(ledgerRoot: string, tenantId: string, attachment: PreparedReceiptAttachment) {
  try {
    await readReceiptAttachmentFile(ledgerRoot, tenantId, attachment.metadata);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const folder = directory(ledgerRoot, tenantId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const destination = resolve(folder, attachment.metadata.sha256);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, attachment.bytes, { flag: "wx", mode: 0o600, flush: true });
    try {
      await link(temporary, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await readReceiptAttachmentFile(ledgerRoot, tenantId, attachment.metadata);
    }
  } finally {
    await unlink(temporary).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
  }
}

export function receiptAttachmentDisposition(attachment: FinanceReceiptAttachment, fallback: "receipt" | "original-invoice" = "receipt") {
  const name = encodeURIComponent(attachment.fileName).replace(/['()*]/gu, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}.${extensions[attachment.mediaType][0]}"; filename*=UTF-8''${name}`;
}
