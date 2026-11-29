/** Internal recurring-sync authority. No HTTP value or human login is a worker grant. */
import { z } from "zod";
declare const workerBrand: unique symbol;
export type GmailSyncWorkerCapability = { readonly [workerBrand]: true };
const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const scopeSchema = z.object({ approvalId: reference, jobId: reference, approverUserId: reference, tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u),
  connectionId: z.string().regex(/^ggb_[a-f0-9]{40}$/u), connectionVersion: integer, groupId: z.string().regex(/^ggr_[a-f0-9]{64}$/u),
  groupEpoch: integer, bindingRevision: reference, resourceEpoch: reference, policyRevision: reference }).strict();
export type GmailSyncWorkerScope = z.infer<typeof scopeSchema>;
const workers = new WeakMap<GmailSyncWorkerCapability, { live: boolean; deadline: number; scope: GmailSyncWorkerScope }>();
function denied(): never { throw Object.assign(new Error("Current approved mailbox sync authority is required."), { code: "GMAIL_WORKER_AUTHORITY_REQUIRED", statusCode: 403 }); }
/** Caller must verify the persisted approval and current stable-user owner/admin role
 * before entering and again before provider work/commit. Scope is server-owned. */
export async function withGmailSyncWorkerAuthority<T>(input: GmailSyncWorkerScope, work: (capability: GmailSyncWorkerCapability) => Promise<T>): Promise<T> {
  const result = scopeSchema.safeParse(input); if (!result.success || typeof work !== "function") denied();
  const capability = Object.freeze({}) as GmailSyncWorkerCapability, state = { live: true, deadline: performance.now() + 60_000, scope: Object.freeze(result.data) };
  workers.set(capability, state);
  try { return await work(capability); } finally { state.live = false; }
}
export function isLiveGmailSyncWorkerCapability(value: unknown): value is GmailSyncWorkerCapability {
  const worker = value && typeof value === "object" ? workers.get(value as GmailSyncWorkerCapability) : undefined;
  return Boolean(worker?.live && worker.deadline > performance.now());
}
export function assertGmailSyncWorkerCapability(value: unknown, expected: Partial<GmailSyncWorkerScope> = {}) {
  if (!isLiveGmailSyncWorkerCapability(value)) denied(); const worker = workers.get(value)!;
  for (const [key, wanted] of Object.entries(expected)) if (worker.scope[key as keyof GmailSyncWorkerScope] !== wanted) denied();
  return worker.scope;
}
