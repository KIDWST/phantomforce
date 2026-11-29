/** Internal lock capabilities. These establish serialization, never actor authority. */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

declare const projectBrand: unique symbol;
declare const capabilityBrand: unique symbol;
export type GoogleProjectGate = { readonly [projectBrand]: true };
export type GoogleGrantGateCapability = { readonly [capabilityBrand]: true };
export type GoogleGrantGateOperation = "status" | "load" | "connect" | "refresh" | "detach" | "inventory" | "cache" | "purge" | "policy_read" | "policy_write";
const label = z.string().min(1).max(180).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);
const scopeSchema = z.object({ groupId: label, epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  operation: z.enum(["status", "load", "connect", "refresh", "detach", "inventory", "cache", "purge", "policy_read", "policy_write"]),
  resourceId: z.string().min(1).max(512).refine(value => !/[\s\u0000-\u001f\u007f]/u.test(value)), storageRoot: z.string().min(1).max(4096) }).strict();
export type GoogleGrantGateScope = z.infer<typeof scopeSchema>;
type LiveGate = { active: boolean; projectId: string; root: string; nonce: string };
const projects = new WeakMap<GoogleProjectGate, LiveGate>();
const capabilities = new WeakMap<GoogleGrantGateCapability, { gate: LiveGate; scope: GoogleGrantGateScope }>();
const queues = new Map<string, Promise<unknown>>();
function denied(): never { throw Object.assign(new Error("A current Google project gate is required."), { code: "GOOGLE_LIFECYCLE_GATE_REQUIRED", statusCode: 409 }); }
export function googleProjectGatePath(projectId: string, root: string) {
  if (!label.max(160).safeParse(projectId).success || typeof root !== "string" || !root) denied();
  return join(resolve(root), "gproject_" + createHash("sha256").update(projectId).digest("hex") + ".lock");
}
/** Non-reentrant. Never call this while holding a resource/credential/cache gate. */
export async function withGoogleProjectGate<T>(options: { root: string; projectId: string }, work: (gate: GoogleProjectGate) => Promise<T>): Promise<T> {
  const root = resolve(options.root), projectId = options.projectId, path = googleProjectGatePath(projectId, root);
  const prior = queues.get(path) || Promise.resolve();
  const current = prior.catch(() => undefined).then(async () => {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 5000; let lock;
    while (!lock) {
      try { lock = await open(path, "wx", 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw Object.assign(new Error("Google project lifecycle is busy."), { code: "GOOGLE_LIFECYCLE_BUSY", statusCode: 503 });
        await delay(20);
      }
    }
    const token = Object.freeze({}) as GoogleProjectGate, live: LiveGate = { active: true, projectId, root, nonce: randomUUID() };
    projects.set(token, live);
    try { return await work(token); }
    finally { live.active = false; await lock.close(); await unlink(path); }
  });
  queues.set(path, current);
  try { return await current; } finally { if (queues.get(path) === current) queues.delete(path); }
}
export function issueGoogleGrantCapability(gate: GoogleProjectGate, input: GoogleGrantGateScope): GoogleGrantGateCapability {
  const live = projects.get(gate), parsed = scopeSchema.safeParse(input);
  if (!live?.active || !parsed.success) denied();
  const scope = Object.freeze({ ...parsed.data, storageRoot: resolve(parsed.data.storageRoot) });
  const capability = Object.freeze({}) as GoogleGrantGateCapability;
  capabilities.set(capability, { gate: live, scope }); return capability;
}
export function assertGoogleGrantCapability(value: unknown, expected: Partial<GoogleGrantGateScope> & { projectId: string; gateRoot: string }) {
  const current = value && typeof value === "object" ? capabilities.get(value as GoogleGrantGateCapability) : undefined;
  if (!current?.gate.active || current.gate.projectId !== expected.projectId || current.gate.root !== resolve(expected.gateRoot)) denied();
  for (const field of ["groupId", "epoch", "operation", "resourceId", "storageRoot"] as const) {
    const wanted = expected[field];
    if (wanted !== undefined && current.scope[field] !== (field === "storageRoot" ? resolve(wanted as string) : wanted)) denied();
  }
  return Object.freeze({ ...current.scope, projectId: current.gate.projectId, gateRoot: current.gate.root });
}
