/** Private v1 graph custody. Lock order: workflow definition -> hosted intake
 * -> this graph. Leftover/foreign pending files and locks are never adopted or
 * removed by a reader. A proven-quiescent recovery owner must resolve them. */
import { randomUUID, createHash } from "node:crypto";
import { constants, lstatSync, realpathSync, readSync, openSync, fstatSync, closeSync, writeFileSync, fsyncSync, renameSync, unlinkSync, readdirSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { resolve, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { WorkGraphDocument } from "./work-graph.js";
import { WORK_GRAPH_LIMITS, validateWorkGraph, workGraphTenant, workGraphError, HostedIntakeRecipeBindingSchema, graphDigest, type HostedIntakeRecipeBinding } from "./work-graph-schema.js";
import { assertWorkforceRecoveryLease, type WorkforceRecoveryLease } from "./workforce-recovery-lease.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), queues = new Map<string, Promise<unknown>>();
const canonical = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
export function graphPath(tenantId: string, root: string) { return resolve(root, workGraphTenant(tenantId) + ".json"); }
function privateDirectory(root: string) {
  const resolved = resolve(root), codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")], served = codeRoots.flatMap(base => ["app", "assets", "downloads", "support", "phantomstore"].map(name => resolve(base, name)));
  if (codeRoots.some(base => canonical(resolved) === canonical(base)) || served.some(path => canonical(resolved) === canonical(path) || canonical(resolved).startsWith(canonical(path) + sep))) workGraphError("STORAGE");
  let current = resolved;
  while (true) {
    try { const stat = lstatSync(current); if (!stat.isDirectory() || stat.isSymbolicLink() || canonical(realpathSync(current)) !== canonical(current)) workGraphError("STORAGE"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(current); if (parent === current) break; current = parent;
  }
}
const byteDigest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function boundedRead(fd: number, maximum: number) { const chunks: Buffer[] = []; let size = 0; for (;;) { const buffer = Buffer.alloc(Math.min(16384, maximum + 1 - size)), count = readSync(fd, buffer, 0, buffer.length, null); if (!count) return Buffer.concat(chunks, size); size += count; if (size > maximum) workGraphError("STORAGE"); chunks.push(buffer.subarray(0, count)); } }
export function graphHead(tenantId: string, root: string): { document: WorkGraphDocument | null; signature: string } {
  privateDirectory(root); const path = graphPath(tenantId, root); let fd: number | undefined;
  try {
    const before = lstatSync(path); if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > WORK_GRAPH_LIMITS.bytes) workGraphError("STORAGE");
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = fstatSync(fd), bytes = boundedRead(fd, WORK_GRAPH_LIMITS.bytes), after = lstatSync(path);
    if ([opened, after].some(stat => !stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.mtimeMs !== before.mtimeMs || stat.ctimeMs !== before.ctimeMs) || bytes.length > WORK_GRAPH_LIMITS.bytes) workGraphError("STORAGE");
    privateDirectory(root);
    return { document: validateWorkGraph(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), tenantId), signature: JSON.stringify([canonical(path), before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs, byteDigest(bytes)]) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && fd === undefined) return { document: null, signature: JSON.stringify([canonical(path), null]) };
    if (String((error as { code?: string }).code).startsWith("WORK_GRAPH_")) throw error; return workGraphError("STORAGE");
  } finally { if (fd !== undefined) closeSync(fd); }
}
declare const gateBrand: unique symbol;
export type WorkGraphGate = Readonly<{ [gateBrand]: true }>;
const gates = new WeakMap<object, { live: boolean; path: string; tenantId: string; root: string; fd: number; dev: number; ino: number; bytes: Buffer }>();
export function assertWorkGraphGate(gate: WorkGraphGate, tenantId: string, root: string) {
  const state = gates.get(gate); if (!state?.live || state.tenantId !== tenantId || state.root !== resolve(root)) workGraphError("AUTHORITY");
  privateDirectory(root);
  for (const stat of [lstatSync(state.path), fstatSync(state.fd)]) if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== state.bytes.length || stat.dev !== state.dev || stat.ino !== state.ino) workGraphError("STORAGE");
  if (!pinnedBytes(state.path, 8192)?.equals(state.bytes)) workGraphError("STORAGE");
}
export async function withWorkGraphGate<T>(tenantId: string, root: string, work: (gate: WorkGraphGate) => Promise<T>, recipe?: HostedIntakeRecipeBinding): Promise<T> {
  tenantId = workGraphTenant(tenantId); root = resolve(root); const path = graphPath(tenantId, root) + ".lock", key = canonical(path), previous = queues.get(key) || Promise.resolve();
  const marker = recipe ? HostedIntakeRecipeBindingSchema.parse(structuredClone(recipe)) : undefined;
  if (marker && marker.tenantId !== tenantId) workGraphError("SCOPE");
  const current = previous.catch(() => undefined).then(async () => {
    privateDirectory(root); await mkdir(root, { recursive: true, mode: 0o700 }); privateDirectory(root);
    const deadline = performance.now() + 3000; let handle;
    while (!handle) { try { handle = await open(path, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; if (performance.now() >= deadline) workGraphError("BUSY"); await delay(15); } }
    const stat = await handle.stat(), gate = Object.freeze(Object.create(null)) as WorkGraphGate;
    let state: { live: boolean; tenantId: string; root: string; path: string; fd: number; dev: number; ino: number; bytes: Buffer } | undefined;
    try {
      const bytes = marker ? Buffer.from(JSON.stringify({ version: 1, purpose: "hosted-intake-followup-v1", baseHead: fileReceipt(pinnedBytes(graphPath(tenantId, root))), ...marker }) + "\n") : Buffer.alloc(0);
      if (bytes.length) { await handle.writeFile(bytes); await handle.sync(); }
      state = { live: true, tenantId, root, path, fd: handle.fd, dev: stat.dev, ino: stat.ino, bytes }; gates.set(gate, state);
      assertWorkGraphGate(gate, tenantId, root);
      if (readdirSync(root).some(name => name.startsWith(tenantId + ".json.") && name !== tenantId + ".json.lock")) workGraphError("STORAGE");
      return await work(gate);
    } finally { try { if (state) assertWorkGraphGate(gate, tenantId, root); else { const current = lstatSync(path); if (!current.isFile() || current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino) workGraphError("STORAGE"); } unlinkSync(path); } finally { if (state) state.live = false; await handle.close(); } }
  });
  queues.set(key, current); try { return await current; } finally { if (queues.get(key) === current) queues.delete(key); }
}
export async function publishWorkGraph(input: { gate: WorkGraphGate; tenantId: string; root: string; expectedHead: string; document: WorkGraphDocument; admit: () => Promise<void>; assertCurrent: () => void }) {
  const { gate, tenantId, root, expectedHead, admit, assertCurrent } = input, document = structuredClone(input.document), path = graphPath(tenantId, root), pending = path + "." + randomUUID() + ".pending", serialized = Buffer.from(JSON.stringify(document, null, 2) + "\n"), expectedBytes = byteDigest(serialized);
  validateWorkGraph(document, tenantId); if (serialized.length > WORK_GRAPH_LIMITS.bytes) workGraphError("CAPACITY");
  let owned = false, pin: { dev: number; ino: number; size: number } | undefined;
  const pendingCurrent = () => { const stat = lstatSync(pending), bytes = pinnedBytes(pending); return Boolean(pin && bytes && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.dev === pin.dev && stat.ino === pin.ino && stat.size === pin.size && byteDigest(bytes) === expectedBytes); };
  try {
    assertWorkGraphGate(gate, tenantId, root); let fd: number | undefined;
    try { fd = openSync(pending, "wx", 0o600); owned = true; writeFileSync(fd, serialized); fsyncSync(fd); const stat = fstatSync(fd); pin = { dev: stat.dev, ino: stat.ino, size: stat.size }; } finally { if (fd !== undefined) closeSync(fd); }
    await admit(); assertCurrent(); assertWorkGraphGate(gate, tenantId, root);
    if (graphHead(tenantId, root).signature !== expectedHead || !pendingCurrent()) workGraphError("CONFLICT");
    // No await between the last authority/head/gate assertions and publication.
    renameSync(pending, path); owned = false;
    const head = graphHead(tenantId, root); if (!head.document || byteDigest(pinnedBytes(path)!) !== expectedBytes) workGraphError("CONFLICT");
    await admit(); assertCurrent(); if (graphHead(tenantId, root).signature !== head.signature) workGraphError("CONFLICT");
    return head;
  } finally { if (owned) { try { if (pendingCurrent()) unlinkSync(pending); } catch {} } }
}

type FileReceipt = { sha256: string; byteLength: number };
export type HostedIntakeGraphRecoveryPlan = { status: "none" | "recoverable" | "attention"; tenantId: string; root: string; main: FileReceipt | null; lock: FileReceipt | null; pending: (FileReceipt & { name: string }) | null; recipe?: HostedIntakeRecipeBinding };
function pinnedBytes(path: string, maximum = WORK_GRAPH_LIMITS.bytes): Buffer | null {
  let fd: number | undefined;
  try { const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maximum) workGraphError("STORAGE");
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const bytes = boundedRead(fd, maximum), after = lstatSync(path), opened = fstatSync(fd);
    if ([after, opened].some(row => !row.isFile() || row.nlink !== 1 || row.dev !== stat.dev || row.ino !== stat.ino || row.size !== stat.size || row.mtimeMs !== stat.mtimeMs || row.ctimeMs !== stat.ctimeMs) || bytes.length > maximum) workGraphError("STORAGE"); return bytes;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT" && fd === undefined) return null; throw error; } finally { if (fd !== undefined) closeSync(fd); }
}
const fileReceipt = (bytes: Buffer | null): FileReceipt | null => bytes ? { sha256: byteDigest(bytes), byteLength: bytes.length } : null;
function sameBinding(meta: unknown, binding: HostedIntakeRecipeBinding) { const result = HostedIntakeRecipeBindingSchema.safeParse(meta); return result.success && graphDigest(result.data) === graphDigest(binding); }
function bindingFromAction(row: WorkGraphDocument["actions"][number]): HostedIntakeRecipeBinding | null { const meta = row.metadata?.hostedIntakeFollowup; return meta ? { tenantId: row.tenantId, actorId: row.proposedByActor, activationId: meta.activationId, workflowId: meta.workflowId, definitionDigest: meta.definitionDigest, formId: meta.formId, submissionId: meta.submissionId, sourceDigest: meta.sourceDigest } : null; }
function exactInternalDelta(current: WorkGraphDocument | null, candidate: WorkGraphDocument, binding: HostedIntakeRecipeBinding) {
  const task = candidate.actions.find(row => row.metadata?.hostedIntakeFollowup?.step === "task" && sameBinding(bindingFromAction(row), binding));
  if (!task?.metadata?.hostedIntakeFollowup) workGraphError("STORAGE"); const meta = task.metadata.hostedIntakeFollowup, review = candidate.actions.find(row => row.id === meta.reviewActionId)!;
  if (review.status !== "awaiting_approval" || review.receipt !== null || candidate.version !== (current?.version || 1) + 1 || current?.actions.some(row => row.id === task.id || row.id === review.id)) workGraphError("STORAGE");
  const rest = { ...candidate, actions: candidate.actions.filter(row => row.id !== task.id && row.id !== review.id), tasks: candidate.tasks.filter(row => row.id !== meta.taskId), audit: candidate.audit.filter(row => row.actionId !== task.id && row.actionId !== review.id) };
  const source = current || { schemaVersion: 1, tenantId: binding.tenantId, actions: [], tasks: [], notes: [], contacts: [], drafts: [], audit: [] };
  const body = (value: object) => { const { version: _version, updatedAt: _updated, updatedBy: _actor, checksum: _checksum, ...data } = value as Record<string, unknown>; return data; };
  if (candidate.audit.length - rest.audit.length !== 2 || graphDigest(body(rest)) !== graphDigest(body(source))) workGraphError("STORAGE");
}
/** Sanitized fixed-recipe inventory, never an admission or stale-lock proof. */
export function inspectHostedIntakeGraphRecovery(input: { tenantId: string; root: string }): HostedIntakeGraphRecoveryPlan {
  const tenantId = workGraphTenant(input.tenantId), root = resolve(input.root), plan: HostedIntakeGraphRecoveryPlan = { status: "attention", tenantId, root, main: null, lock: null, pending: null };
  try {
    privateDirectory(root); const path = graphPath(tenantId, root), main = pinnedBytes(path), lock = pinnedBytes(path + ".lock", 8192); plan.main = fileReceipt(main); plan.lock = fileReceipt(lock);
    const current = main ? validateWorkGraph(JSON.parse(main.toString("utf8")), tenantId) : null;
    let names: string[]; try { names = readdirSync(root).filter(name => name.startsWith(tenantId + ".json.") && name !== tenantId + ".json.lock"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; names = []; }
    if (!lock && names.length === 0) { plan.status = "none"; return plan; }
    if (!lock || !lock.length || names.length > 1 || names.some(name => !new RegExp("^" + tenantId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\.json\\.[a-f0-9-]{36}\\.pending$", "u").test(name))) return plan;
    const marker = JSON.parse(lock.toString("utf8")), { version, purpose, baseHead, ...raw } = marker;
    if (version !== 1 || purpose !== "hosted-intake-followup-v1") return plan;
    if (baseHead !== null && (!baseHead || typeof baseHead.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(baseHead.sha256) || !Number.isSafeInteger(baseHead.byteLength) || baseHead.byteLength < 1 || baseHead.byteLength > WORK_GRAPH_LIMITS.bytes || Object.keys(baseHead).sort().join() !== "byteLength,sha256")) return plan;
    const recipe = HostedIntakeRecipeBindingSchema.parse(raw); if (recipe.tenantId !== tenantId) return plan; plan.recipe = recipe;
    if (names.length) { if (graphDigest(baseHead) !== graphDigest(plan.main)) return plan; const bytes = pinnedBytes(resolve(root, names[0]))!; plan.pending = { name: names[0], ...fileReceipt(bytes)! }; exactInternalDelta(current, validateWorkGraph(JSON.parse(bytes.toString("utf8")), tenantId), recipe); }
    else if (graphDigest(baseHead) !== graphDigest(plan.main) && !current?.actions.some(row => row.metadata?.hostedIntakeFollowup?.step === "task" && sameBinding(bindingFromAction(row), recipe))) return plan;
    plan.status = "recoverable"; return plan;
  } catch { return plan; }
}
/** Called only under a distinct authenticated, proven-quiescent workforce
 * recovery lease and the original definition+source gates. Never general graph
 * cleanup: a generic/email lock or any uncertain pending bytes remain intact. */
export async function recoverHostedIntakeGraph(input: { binding: HostedIntakeRecipeBinding; root: string; repoRoot: string; lease: WorkforceRecoveryLease; planDigest: string; expectedGraphPlan: HostedIntakeGraphRecoveryPlan; admit: () => Promise<void>; assertCurrent: () => void }) {
  const { lease, admit, assertCurrent } = input, binding = HostedIntakeRecipeBindingSchema.parse(structuredClone(input.binding)), root = resolve(input.root), repoRoot = resolve(input.repoRoot), planDigest = input.planDigest, expected = structuredClone(input.expectedGraphPlan);
  const check = () => { assertWorkforceRecoveryLease(lease, { repoRoot, planDigest }); assertCurrent(); };
  check(); await admit(); check();
  if (expected.status !== "recoverable" || !sameBinding(expected.recipe, binding) || graphDigest(inspectHostedIntakeGraphRecovery({ tenantId: binding.tenantId, root })) !== graphDigest(expected)) workGraphError("CONFLICT");
  const path = graphPath(binding.tenantId, root), lockPath = path + ".lock", lockPin = lstatSync(lockPath);
  if (expected.pending) {
    const candidatePath = resolve(root, expected.pending.name), candidate = pinnedBytes(candidatePath)!;
    exactInternalDelta(graphHead(binding.tenantId, root).document, validateWorkGraph(JSON.parse(candidate.toString("utf8")), binding.tenantId), binding);
    await admit(); check(); if (graphDigest(inspectHostedIntakeGraphRecovery({ tenantId: binding.tenantId, root })) !== graphDigest(expected)) workGraphError("CONFLICT");
    renameSync(candidatePath, path);
  }
  check(); const currentLock = lstatSync(lockPath); if (!currentLock.isFile() || currentLock.nlink !== 1 || currentLock.dev !== lockPin.dev || currentLock.ino !== lockPin.ino || graphDigest(fileReceipt(pinnedBytes(lockPath, 8192))) !== graphDigest(expected.lock)) workGraphError("CONFLICT");
  unlinkSync(lockPath); await admit(); check(); return graphHead(binding.tenantId, root);
}
