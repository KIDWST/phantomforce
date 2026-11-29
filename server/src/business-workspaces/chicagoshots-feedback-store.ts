import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { businessError, CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

export const CHICAGOSHOTS_QUOTE_POLICY_VERSION = "chicagoshots-website-quote-v1";
export const CHICAGOSHOTS_QUOTE_POLICY_TEXT = "ChicagoShots may quote this feedback on its website using my name.";
const singleLine = (maximum: number) => z.string().trim().max(maximum).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const message = z.string().trim().min(1).max(1200).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)).transform(value => value.replace(/\r\n/gu, "\n"));
export const ChicagoShotsFeedbackInput = z.object({
  idempotencyKey: singleLine(180).refine(value => value.length >= 8), name: singleLine(120).refine(value => value.length >= 1),
  projectType: singleLine(120).default(""), message, quoteConsent: z.boolean(),
  startedAt: z.number().int().positive(), website: z.string().trim().max(300).default(""),
}).strict();
const stamp = z.string().datetime({ offset: true });
const feedbackSchema = z.object({
  id: z.string().uuid(), tenantId: z.literal(CHICAGOSHOTS_TENANT_ID), keyHash: z.string().regex(/^[a-f0-9]{64}$/u), contentHash: z.string().regex(/^[a-f0-9]{64}$/u),
  name: singleLine(120).refine(value => value.length >= 1), projectType: singleLine(120), message,
  source: z.literal("chicagoshots.com/reviews"), verification: z.literal("visitor_submitted"), publicationStatus: z.literal("private"),
  quoteConsent: z.object({ allowed: z.boolean(), policyVersion: z.literal(CHICAGOSHOTS_QUOTE_POLICY_VERSION),
    policyText: z.literal(CHICAGOSHOTS_QUOTE_POLICY_TEXT), recordedAt: stamp }).strict(),
  createdAt: stamp,
}).strict();
const documentSchema = z.object({ schemaVersion: z.literal(1), tenantId: z.literal(CHICAGOSHOTS_TENANT_ID), feedback: z.array(feedbackSchema).max(2000) }).strict();
export type ChicagoShotsFeedback = z.infer<typeof feedbackSchema>;
type Document = z.infer<typeof documentSchema>;
export type ChicagoShotsFeedbackStoreOptions = { file?: string; now?: () => number; capacity?: number; beforeCreate?: () => void };
const defaultFile = resolve(dirname(fileURLToPath(import.meta.url)), "../../.local/chicagoshots-feedback/feedback.json");
const localLocks = new Map<string, Promise<unknown>>();
export const chicagoShotsFeedbackDocumentPath = (override?: string) => resolve(override || process.env.PHANTOMFORCE_CHICAGOSHOTS_FEEDBACK_FILE || defaultFile);
const emptyDocument = (): Document => ({ schemaVersion: 1, tenantId: CHICAGOSHOTS_TENANT_ID, feedback: [] });
function contentHash(value: Pick<z.infer<typeof ChicagoShotsFeedbackInput>, "name" | "projectType" | "message" | "quoteConsent">) {
  return createHash("sha256").update(JSON.stringify([value.name, value.projectType, value.message, value.quoteConsent])).digest("hex");
}
function invalidDocument() { return businessError("FEEDBACK_STORAGE_INVALID", "Feedback storage needs administrator review. Saved records were preserved.", 503); }
async function readDocument(file?: string): Promise<Document> {
  try {
    const parsed = documentSchema.safeParse(JSON.parse(await readFile(chicagoShotsFeedbackDocumentPath(file), "utf8")));
    if (!parsed.success) throw invalidDocument();
    const ids = new Set<string>(), keys = new Set<string>();
    for (const item of parsed.data.feedback) {
      if (ids.has(item.id) || keys.has(item.keyHash) || item.contentHash !== contentHash({ ...item, quoteConsent: item.quoteConsent.allowed })
        || item.quoteConsent.recordedAt !== item.createdAt) throw invalidDocument();
      ids.add(item.id); keys.add(item.keyHash);
    }
    return parsed.data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyDocument();
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw invalidDocument();
    throw error;
  }
}
async function fileLock(file: string) {
  const target = file + ".lock", deadline = Date.now() + 5000;
  while (true) {
    try {
      const handle = await open(target, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ pid: process.pid })); }
      catch (error) { await handle.close(); await unlink(target).catch(() => undefined); throw error; }
      return async () => { await handle.close(); await unlink(target); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw businessError("FEEDBACK_STORAGE_BUSY", "Feedback could not be saved yet. Retry with your details intact.", 503);
      await delay(20);
    }
  }
}
/** Records private feedback only. No publication, email, CRM or approval queue is executed. */
export async function createChicagoShotsFeedback(input: unknown, options: ChicagoShotsFeedbackStoreOptions = {}) {
  const parsed = ChicagoShotsFeedbackInput.safeParse(input);
  if (!parsed.success || parsed.data.website) throw businessError("FEEDBACK_INPUT_INVALID", "Please check your name and feedback.", 400);
  const value = parsed.data, path = chicagoShotsFeedbackDocumentPath(options.file), prior = localLocks.get(path) || Promise.resolve();
  const pending = prior.catch(() => undefined).then(async () => {
    await mkdir(dirname(path), { recursive: true });
    const release = await fileLock(path), temporary = path + "." + randomUUID() + ".tmp";
    try {
      const document = await readDocument(options.file), keyHash = createHash("sha256").update(`${CHICAGOSHOTS_TENANT_ID}:website-feedback:${value.idempotencyKey}`).digest("hex");
      const fingerprint = contentHash(value), existing = document.feedback.find(row => row.keyHash === keyHash);
      if (existing) {
        if (existing.contentHash !== fingerprint) throw businessError("FEEDBACK_RETRY_CONFLICT", "This retry belongs to different feedback. Your details are still here; reload before submitting a new entry.", 409);
        return { feedback: existing, created: false };
      }
      const capacity = Math.max(1, Math.min(2000, Math.floor(options.capacity || 2000)));
      if (document.feedback.length >= capacity) throw businessError("FEEDBACK_CAPACITY", "Feedback could not be saved. Please use the email option.", 503);
      options.beforeCreate?.();
      const createdAt = new Date((options.now || Date.now)()).toISOString();
      const feedback: ChicagoShotsFeedback = { id: randomUUID(), tenantId: CHICAGOSHOTS_TENANT_ID, keyHash, contentHash: fingerprint,
        name: value.name, projectType: value.projectType, message: value.message, source: "chicagoshots.com/reviews", verification: "visitor_submitted",
        publicationStatus: "private", quoteConsent: { allowed: value.quoteConsent, policyVersion: CHICAGOSHOTS_QUOTE_POLICY_VERSION,
          policyText: CHICAGOSHOTS_QUOTE_POLICY_TEXT, recordedAt: createdAt }, createdAt };
      document.feedback.push(feedback); documentSchema.parse(document);
      await writeFile(temporary, JSON.stringify(document, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      await rename(temporary, path); return { feedback, created: true };
    } finally { await unlink(temporary).catch(() => undefined); await release(); }
  });
  localLocks.set(path, pending);
  try { return await pending; } finally { if (localLocks.get(path) === pending) localLocks.delete(path); }
}
export async function listChicagoShotsFeedback(limit = 2000, file?: string) {
  const document = await readDocument(file), bounded = Math.max(1, Math.min(2000, Math.floor(limit || 2000)));
  return [...document.feedback].sort((left, right) => right.createdAt.localeCompare(left.createdAt) || left.id.localeCompare(right.id)).slice(0, bounded);
}
