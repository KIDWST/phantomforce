/** First-party hosted intake. One tenant-bound private document linearizes form
 * pause, content-bound retry receipts and triage. No provider data or publishing. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { businessError, businessProfiles, validBusinessTenant } from "./business-scope.js";

export const WORKSPACE_INTAKE_KINDS = ["question", "review", "concern"] as const;
export const WORKSPACE_INTAKE_PRIVACY = Object.freeze({ version: "workspace-intake-private-v1", text: "Your submission is private to this workspace's authorized team. It is not published as a testimonial or sent to a social platform." });
export const WORKSPACE_INTAKE_LIMITS = Object.freeze({ submissions: 1000, message: 2000, bytes: 12 * 1024 * 1024, projected: 200 });
const STUDIO_BRIEF_PRESET = "studio-brief";
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = integer.positive(), stamp = z.string().datetime({ offset: true }),
  opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/u), digest = z.string().regex(/^[a-f0-9]{64}$/u),
  line = (max: number) => z.string().trim().max(max).refine(value => !/[\u0000-\u001f\u007f]/u.test(value)),
  text = (max: number) => z.string().trim().max(max).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)).transform(value => value.replace(/\r\n/gu, "\n")),
  kind = z.enum(WORKSPACE_INTAKE_KINDS), preset = z.literal(STUDIO_BRIEF_PRESET).optional(), category = z.string().regex(/^[a-z][a-z0-9_-]{0,59}$/u);
export const WorkspaceIntakeSubmissionInput = z.object({ idempotencyKey: line(180).refine(value => value.length >= 8), kind, name: line(120).default(""),
  email: z.union([z.literal(""), z.string().trim().max(254).email()]).default(""), message: text(2000).refine(value => value.length > 0),
  startedAt: positive, website: line(300).default("") }).strict();
export const WorkspaceIntakeCreateInput = z.object({ expectedVersion: z.literal(0), idempotencyKey: line(180).refine(value => value.length >= 8), preset }).strict();
export const WorkspaceIntakePatchInput = z.object({ expectedVersion: positive, title: line(120).refine(value => value.length > 0).optional(), intro: text(1000).optional(), enabled: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 1);
const triage = z.object({ status: z.enum(["new", "open", "waiting", "resolved"]), priority: z.enum(["normal", "high"]), categoryId: category,
  assignee: line(180), notes: text(6000) }).strict();
export const WorkspaceIntakeTriageInput = triage.partial().extend({ expectedVersion: positive }).strict().refine(value => Object.keys(value).length > 1);
const submission = z.object({ id: z.string().uuid(), keyHash: digest, contentHash: digest, kind, name: line(120), email: z.union([z.literal(""), z.string().max(254).email()]),
  message: text(2000), createdAt: stamp, updatedAt: stamp, version: positive, verification: z.literal("visitor_submitted"), publicationStatus: z.literal("private"),
  quoteConsent: z.literal(false), privacyVersion: z.literal(WORKSPACE_INTAKE_PRIVACY.version), triage }).strict();
const form = z.object({ id: opaque, version: positive, createKeyHash: digest, enabled: z.boolean(), title: line(120).refine(value => value.length > 0), intro: text(1000), preset, createdAt: stamp, updatedAt: stamp }).strict();
const document = z.object({ schemaVersion: z.literal(1), tenantId: z.string(), revision: positive, form, submissions: z.array(submission).max(1000) }).strict();
export type WorkspaceIntakeSubmission = z.infer<typeof submission>;
export type WorkspaceIntakeDocument = z.infer<typeof document>;
export type WorkspaceIntakeStoreOptions = { root?: string; now?: () => number; authorize?: () => boolean | Promise<boolean> };
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."), defaultRoot = join(repo, "server/.local/workspace-intake"),
  codeRoots = [repo, resolve(repo, "../phantomforce-current"), resolve(repo, "../../deployments/phantomforce-live")],
  publicRoots = codeRoots.flatMap(root => ["app", "assets", "downloads", "support", "phantomstore"].map(name => join(root, name))), queues = new Map<string, Promise<unknown>>();
const canonical = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path),
  hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fail(code: "INPUT" | "NOT_FOUND" | "CONFLICT" | "CAPACITY" | "STORAGE" | "AUTHORITY", status?: number): never {
  throw businessError("INTAKE_" + code, { INPUT: "Check the intake form fields.", NOT_FOUND: "This intake form is not available.", CONFLICT: "This intake form or submission changed. Refresh and retry.",
    CAPACITY: "This intake form has reached its saved submission limit.", STORAGE: "Intake storage could not be verified. Saved submissions were preserved.", AUTHORITY: "Current workspace manager access is required." }[code], status ?? (code === "INPUT" ? 400 : code === "NOT_FOUND" ? 404 : code === "AUTHORITY" ? 403 : code === "STORAGE" ? 503 : 409));
}
export function validWorkspaceIntakeTenant(value: unknown): value is string {
  return validBusinessTenant(value) && value !== "occasionally-odd";
}
function input<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> { const checked = schema.safeParse(value); if (!checked.success) fail("INPUT"); return checked.data; }
function assertLocation(root: string) { const value = canonical(root); if (codeRoots.some(path => canonical(path) === value)
  || publicRoots.some(path => value === canonical(path) || value.startsWith(canonical(path) + sep))) fail("STORAGE"); }
async function privateRoot(root: string) {
  assertLocation(root); let current = resolve(root);
  while (true) { try { const info = await lstat(current), actual = await realpath(current); if (!info.isDirectory() || info.isSymbolicLink() || canonical(actual) !== canonical(current)) fail("STORAGE");
      const resolved = canonical(resolve(actual, relative(current, root))); assertLocation(resolved);
      for (const served of [...codeRoots, ...publicRoots]) { let actualServed: string; try { actualServed = canonical(await realpath(served)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
        if (resolved === actualServed || publicRoots.includes(served) && resolved.startsWith(actualServed + sep)) fail("STORAGE"); }
      return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = dirname(current); if (parent === current) fail("STORAGE"); current = parent; }
}
export function workspaceIntakeDocumentPath(tenantId: string, root?: string) { if (!validWorkspaceIntakeTenant(tenantId)) fail("INPUT"); const base = resolve(root || process.env.PHANTOMFORCE_WORKSPACE_INTAKE_DIR || defaultRoot); assertLocation(base); return join(base, "intake_" + hash(["workspace-intake-v1", tenantId]) + ".json"); }
function context(tenantId: string, options: WorkspaceIntakeStoreOptions) {
  const path = workspaceIntakeDocumentPath(tenantId, options.root), now = options.now || Date.now, authorize = options.authorize;
  return { tenantId, path, now: () => { const value = now(); if (!Number.isSafeInteger(value) || value < 1 || !Number.isFinite(new Date(value).getTime())) fail("STORAGE"); return value; },
    authorize: async () => { if (typeof authorize !== "function" || await authorize() !== true) fail("AUTHORITY"); } };
}
type Context = ReturnType<typeof context>;
type IntakeViewWitness = { ctx: Context; documentDigest: string };
const issuedViews = new WeakMap<object, IntakeViewWitness>();
function issueView<T>(view: T, ctx: Context, value: WorkspaceIntakeDocument | null): T {
  if (view && typeof view === "object") issuedViews.set(view, { ctx, documentDigest: hash(value) }); return view;
}
function viewSignature(ctx: Context) {
  let parent = dirname(ctx.path);
  while (true) try { const directory = lstatSync(parent); if (!directory.isDirectory() || directory.isSymbolicLink() || canonical(realpathSync(parent)) !== canonical(parent)) fail("STORAGE");
    const pin = [canonical(parent), directory.dev, directory.ino]; try { const leaf = lstatSync(ctx.path); if (!regular(leaf)) fail("STORAGE"); return JSON.stringify([pin, leaf.dev, leaf.ino, leaf.size, leaf.mtimeMs, leaf.ctimeMs]); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return JSON.stringify([pin, "missing"]); throw error; }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; const next = dirname(parent); if (next === parent) fail("STORAGE"); parent = next; }
}
/** The actual issued result is a WeakMap capability. No HTTP locator, caller
 * document, clone or boolean assertion can mint a private intake view. */
export async function prepareWorkspaceIntakeViewFence(view: object): Promise<{ assertCurrent: (access?: { canManage: boolean }) => void }> {
  const witness = view && typeof view === "object" ? issuedViews.get(view) : undefined; if (!witness) fail("AUTHORITY"); const { ctx } = witness;
  await ctx.authorize(); const before = viewSignature(ctx), current = await read(ctx); if (hash(current) !== witness.documentDigest) fail("CONFLICT"); await ctx.authorize();
  const started = ctx.now(), deadline = performance.now() + 60_000; let highWater = started;
  const guard = { assertCurrent(access?: { canManage: boolean }) { const at = ctx.now(); if (access && access.canManage !== true || at < highWater || at >= started + 60_000 || performance.now() >= deadline || viewSignature(ctx) !== before) fail("CONFLICT"); highWater = at; } };
  guard.assertCurrent({ canManage: true }); return guard;
}
const regular = (value: Stats) => value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && value.size <= WORKSPACE_INTAKE_LIMITS.bytes;
const same = (left: Stats, right: Stats) => regular(right) && left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
function validate(raw: unknown, ctx: Context) {
  const checked = document.safeParse(raw); if (!checked.success) fail("STORAGE"); const value = checked.data;
  if (value.tenantId !== ctx.tenantId || new Set(value.submissions.map(row => row.id)).size !== value.submissions.length || new Set(value.submissions.map(row => row.keyHash)).size !== value.submissions.length
    || value.submissions.some(row => row.contentHash !== hash(["hosted-intake-content-v1", row.kind, row.name, row.email, row.message, row.privacyVersion]))) fail("STORAGE"); return value;
}
async function read(ctx: Context): Promise<WorkspaceIntakeDocument | null> {
  let handle, existed = false;
  try { await privateRoot(dirname(ctx.path)); const before = await lstat(ctx.path); existed = true; if (!regular(before)) fail("STORAGE");
    handle = await open(ctx.path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); const opened = await handle.stat(); if (!same(before, opened)) fail("STORAGE");
    const chunks: Buffer[] = []; let total = 0;
    while (true) { const buffer = Buffer.alloc(16384), count = await handle.read(buffer, 0, buffer.length, null); if (!count.bytesRead) break; total += count.bytesRead; if (total > WORKSPACE_INTAKE_LIMITS.bytes) fail("STORAGE"); chunks.push(buffer.subarray(0, count.bytesRead)); }
    if (!same(opened, await handle.stat()) || !same(opened, await lstat(ctx.path))) fail("STORAGE"); await privateRoot(dirname(ctx.path));
    return validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))), ctx);
  } catch (error) { if (!existed && (error as NodeJS.ErrnoException).code === "ENOENT") return null; if (String((error as { code?: unknown }).code || "").startsWith("INTAKE_")) throw error; return fail("STORAGE"); }
  finally { await handle?.close(); }
}

export type HostedIntakeSourceReference = Readonly<{ tenantId:string; formId:string; submissionId:string; contentHash:string; kind:WorkspaceIntakeSubmission["kind"]; createdAt:string }>;
declare const sourceProofBrand:unique symbol;
export type HostedIntakeSourceProof = HostedIntakeSourceReference & { readonly [sourceProofBrand]:true };
export type HostedIntakeWorkflowSnapshot = Readonly<{ tenantId:string; formId:string; enabled:true; submissions:readonly HostedIntakeSourceReference[]; source(submissionId:string):HostedIntakeSourceProof; assertCurrent():void }>;
type HostedSourceState={ctx:Context;formId:string;requireEnabled:boolean;live:boolean;signature:string;value:WorkspaceIntakeDocument;highWater:number;deadline:number;started:number};
const hostedSourceProofs=new WeakMap<object,{state:HostedSourceState;reference:HostedIntakeSourceReference}>();
function readHostedSourceSync(ctx:Context):WorkspaceIntakeDocument {
  let fd:number|undefined;
  try {
    viewSignature(ctx);const before=lstatSync(ctx.path);if(!regular(before))fail("STORAGE");
    fd=openSync(ctx.path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));const opened=fstatSync(fd);if(!same(before,opened))fail("STORAGE");
    const bytes=Buffer.alloc(opened.size);let offset=0;
    while(offset<bytes.length){const count=readSync(fd,bytes,offset,Math.min(65536,bytes.length-offset),offset);if(!count)fail("STORAGE");offset+=count;}
    if(!same(opened,fstatSync(fd))||!same(opened,lstatSync(ctx.path)))fail("STORAGE");viewSignature(ctx);
    return validate(JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes)),ctx);
  }catch(error){if(String((error as {code?:unknown}).code||"").startsWith("INTAKE_"))throw error;return fail("STORAGE");}
  finally{if(fd!==undefined)closeSync(fd);}
}
function captureHostedSource(ctx:Context){const signature=viewSignature(ctx),value=readHostedSourceSync(ctx);if(viewSignature(ctx)!==signature)fail("CONFLICT");return {signature,value};}
function currentHostedSource(state:HostedSourceState) {
  const at=state.ctx.now();if(!state.live||at<state.highWater||at>=state.started+60000||performance.now()>=state.deadline)fail("AUTHORITY");state.highWater=at;
  const signature=viewSignature(state.ctx);if(signature!==state.signature){const captured=captureHostedSource(state.ctx);state.value=captured.value;state.signature=captured.signature;}
  if(state.value.form.id!==state.formId||state.requireEnabled&&!state.value.form.enabled)fail("CONFLICT");return state.value;
}
/** Graph publication accepts only a source capability issued inside the held
 * intake gate. Caller fields, clones and persisted proofs confer no authority. */
export function assertHostedIntakeSourceProof(proof:unknown,expected:{tenantId:string;formId:string;submissionId:string;contentHash:string}) {
  const saved=proof&&typeof proof==="object"?hostedSourceProofs.get(proof):undefined;if(!saved)fail("AUTHORITY");
  const checked=input(z.object({tenantId:z.string().refine(validWorkspaceIntakeTenant),formId:opaque,submissionId:z.string().uuid(),contentHash:digest}).strict(),structuredClone(expected));
  for(const key of ["tenantId","formId","submissionId","contentHash"] as const)if(saved.reference[key]!==checked[key])fail("AUTHORITY");
  const value=currentHostedSource(saved.state),row=value.submissions.find(candidate=>candidate.id===checked.submissionId);
  if(!row||row.contentHash!==checked.contentHash)fail("CONFLICT");return saved.reference;
}
/** Complete durable source inventory, never the Inbox's newest-200 projection.
 * Lock order is definition -> this intake gate -> graph. No source body or
 * contact identity is copied into workflow activation metadata or graph tasks. */
export async function withHostedIntakeSource<T>(options:{tenantId:string;formId?:string;root?:string;now?:()=>number;authorize:()=>boolean|Promise<boolean>},callback:(snapshot:HostedIntakeWorkflowSnapshot)=>Promise<T>):Promise<T> {
  const tenantId=options.tenantId,formId=options.formId===undefined?undefined:input(opaque,options.formId),ctx=context(tenantId,{root:options.root,now:options.now,authorize:options.authorize}),work=callback;
  if(typeof work!=="function")fail("INPUT");
  return mutation(ctx,ctx.authorize,async value=>{
    if(!value||formId!==undefined&&value.form.id!==formId||!value.form.enabled)fail("NOT_FOUND");
    const captured=captureHostedSource(ctx),started=ctx.now(),state:HostedSourceState={ctx,formId:value.form.id,requireEnabled:true,live:true,...captured,highWater:started,started,deadline:performance.now()+60000};currentHostedSource(state);
    const submissions=Object.freeze(captured.value.submissions.map(row=>Object.freeze({tenantId,formId:value.form.id,submissionId:row.id,contentHash:row.contentHash,kind:row.kind,createdAt:row.createdAt})));
    const snapshot:HostedIntakeWorkflowSnapshot=Object.freeze({tenantId,formId:value.form.id,enabled:true as const,submissions,assertCurrent(){currentHostedSource(state);},source(submissionId:string){
      currentHostedSource(state);const reference=submissions.find(row=>row.submissionId===submissionId);if(!reference)fail("NOT_FOUND");
      const proof=Object.freeze({...reference}) as HostedIntakeSourceProof;hostedSourceProofs.set(proof,{state,reference});assertHostedIntakeSourceProof(proof,{tenantId,formId:value.form.id,submissionId:reference.submissionId,contentHash:reference.contentHash});return proof;
    }});
    try {const result=await work(snapshot);snapshot.assertCurrent();return {value:captured.value,changed:false,result};}finally{state.live=false;}
  });
}
const hostedSubmissionViews=new WeakMap<object,{state:HostedSourceState;submissionId:string;contentHash:string}>();
/** Manager inspection of the original immutable source, including while its
 * form is paused. Inspection grants no quote consent or new workflow run. */
export async function readHostedIntakeWorkflowSubmission(expected:{tenantId:string;formId:string;submissionId:string;contentHash:string},options:WorkspaceIntakeStoreOptions={}){
  const fields=input(z.object({tenantId:z.string().refine(validWorkspaceIntakeTenant),formId:opaque,submissionId:z.string().uuid(),contentHash:digest}).strict(),structuredClone(expected)),ctx=context(fields.tenantId,{...options});
  await ctx.authorize();const observed=await read(ctx);if(!observed)fail("NOT_FOUND");await ctx.authorize();
  const captured=captureHostedSource(ctx),value=captured.value,row=value.submissions.find(candidate=>candidate.id===fields.submissionId);
  if(value.form.id!==fields.formId||!row)fail("NOT_FOUND");if(row.contentHash!==fields.contentHash)fail("CONFLICT");
  const {id,kind,name,email,message,createdAt,verification,publicationStatus,quoteConsent,privacyVersion}=row;
  const result=Object.freeze({formId:fields.formId,submission:Object.freeze({id,kind,name,email,message,createdAt,verification,publicationStatus,quoteConsent,privacyVersion})}),started=ctx.now();
  const state:HostedSourceState={ctx,formId:fields.formId,requireEnabled:false,live:true,...captured,highWater:started,started,deadline:performance.now()+60000};
  hostedSubmissionViews.set(result,{state,submissionId:fields.submissionId,contentHash:fields.contentHash});
  const current=currentHostedSource(state).submissions.find(candidate=>candidate.id===fields.submissionId);if(!current||current.contentHash!==fields.contentHash)fail("CONFLICT");return result;
}
export async function prepareHostedIntakeSubmissionViewFence(view:object){
  const witness=hostedSubmissionViews.get(view);if(!witness)fail("AUTHORITY");await witness.state.ctx.authorize();
  const guard=Object.freeze({assertCurrent(){const row=currentHostedSource(witness.state).submissions.find(candidate=>candidate.id===witness.submissionId);if(!row||row.contentHash!==witness.contentHash)fail("CONFLICT");}});
  guard.assertCurrent();return guard;
}
async function mutation<T>(ctx: Context, permission: () => Promise<void>, action: (value: WorkspaceIntakeDocument | null) => Promise<{ value: WorkspaceIntakeDocument; result: T; changed: boolean }>): Promise<T> {
  const previous = queues.get(ctx.path) || Promise.resolve();
  const work = previous.catch(() => undefined).then(async () => {
    await permission(); await privateRoot(dirname(ctx.path)); await mkdir(dirname(ctx.path), { recursive: true, mode: 0o700 }); await privateRoot(dirname(ctx.path));
    let lock, pending: string | undefined; const lockPath = ctx.path + ".lock", deadline = performance.now() + 2500;
    while (!lock) { try { lock = await open(lockPath, "wx", 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || performance.now() >= deadline) fail("STORAGE"); await delay(20); } }
    try {
      await permission(); const before = await read(ctx), result = await action(before); if (!result.changed) { await permission(); return issueView(result.result, ctx, result.value); }
      const next = validate({ ...result.value, revision: (before?.revision || 0) + 1 }, ctx), serialized = JSON.stringify(next) + "\n";
      if (Buffer.byteLength(serialized) > WORKSPACE_INTAKE_LIMITS.bytes) fail("CAPACITY");
      const candidate = ctx.path + "." + randomUUID() + ".pending", file = await open(candidate, "wx", 0o600); pending = candidate;
      try { await file.writeFile(serialized); await file.sync(); } finally { await file.close(); }
      await privateRoot(dirname(ctx.path)); await permission(); await rename(pending, ctx.path); pending = undefined; await permission(); return issueView(result.result, ctx, next);
    } finally { if (pending) await unlink(pending).catch(() => undefined); try { await unlink(lockPath); } finally { await lock.close(); } }
  });
  queues.set(ctx.path, work); try { return await work; } finally { if (queues.get(ctx.path) === work) queues.delete(ctx.path); }
}
function workspaceIntakeFormFields({ title, intro, preset }: WorkspaceIntakeDocument["form"]) {
  const studioBrief = preset === STUDIO_BRIEF_PRESET;
  return { title, intro, ...(preset ? { preset } : {}),
    allowedKinds: studioBrief ? ["question" as const] : [...WORKSPACE_INTAKE_KINDS],
    messageMaxLength: WORKSPACE_INTAKE_LIMITS.message,
    privacy: studioBrief ? { ...WORKSPACE_INTAKE_PRIVACY, text: "Your brief goes to the studio's authorized team for private review." } : WORKSPACE_INTAKE_PRIVACY };
}
export function workspaceIntakeManagementView(tenantId: string, value: WorkspaceIntakeDocument | null) {
  return value ? { formId: value.form.id, version: value.form.version, enabled: value.form.enabled, ...workspaceIntakeFormFields(value.form),
    shareUrl: "https://app.phantomforce.online/app/intake.html?workspace=" + encodeURIComponent(tenantId) + "&form=" + value.form.id,
    submissionCount: value.submissions.length, capacity: WORKSPACE_INTAKE_LIMITS.submissions } : null;
}
export async function getWorkspaceIntake(tenantId: string, options: WorkspaceIntakeStoreOptions = {}) { const ctx = context(tenantId, options); await ctx.authorize(); const value = await read(ctx); await ctx.authorize(); return workspaceIntakeManagementView(tenantId, value); }
export async function createWorkspaceIntake(tenantId: string, raw: unknown, options: WorkspaceIntakeStoreOptions = {}) {
  const fields = input(WorkspaceIntakeCreateInput, raw), ctx = context(tenantId, options);
  const key = hash(["hosted-intake-create-v1", fields.idempotencyKey, ...(fields.preset ? [fields.preset] : [])]);
  return mutation(ctx, ctx.authorize, async previous => {
    if (previous) { if (previous.form.createKeyHash !== key) fail("CONFLICT"); return { value: previous, changed: false, result: { created: false, form: workspaceIntakeManagementView(tenantId, previous)! } }; }
    const studioBrief = fields.preset === STUDIO_BRIEF_PRESET;
    const at = new Date(ctx.now()).toISOString(), value: WorkspaceIntakeDocument = { schemaVersion: 1, tenantId, revision: 1, form: { id: randomBytes(32).toString("base64url"), version: 1, createKeyHash: key, enabled: false,
      title: studioBrief ? "Project brief" : (businessProfiles().find(row => row.tenantId === tenantId)?.name || tenantId).slice(0, 120),
      intro: studioBrief ? "Tell us about your project, the deliverables you need, your timing, and the next decision you need to make." : "",
      ...(fields.preset ? { preset: fields.preset } : {}), createdAt: at, updatedAt: at }, submissions: [] };
    return { value, changed: true, result: { created: true, form: workspaceIntakeManagementView(tenantId, value)! } };
  });
}
export async function patchWorkspaceIntake(tenantId: string, raw: unknown, options: WorkspaceIntakeStoreOptions = {}) {
  const fields = input(WorkspaceIntakePatchInput, raw), ctx = context(tenantId, options);
  return mutation(ctx, ctx.authorize, async value => { if (!value) fail("NOT_FOUND"); if (value.form.version !== fields.expectedVersion) fail("CONFLICT");
    const { expectedVersion: _version, ...patch } = fields; Object.assign(value.form, patch, { version: value.form.version + 1, updatedAt: new Date(ctx.now()).toISOString() });
    return { value, changed: true, result: workspaceIntakeManagementView(tenantId, value)! }; });
}
export async function getPublicWorkspaceIntake(tenantId: string, formId: string, options: Pick<WorkspaceIntakeStoreOptions, "root" | "now"> = {}) {
  const ctx = context(tenantId, options), value = await read(ctx); if (!value || value.form.id !== formId || !value.form.enabled) fail("NOT_FOUND");
  return workspaceIntakeFormFields(value.form);
}
export async function submitWorkspaceIntake(tenantId: string, formId: string, raw: unknown, options: Pick<WorkspaceIntakeStoreOptions, "root" | "now"> & { beforeCreate?: () => void | Promise<void> } = {}) {
  const fields = input(WorkspaceIntakeSubmissionInput, raw), ctx = context(tenantId, options), beforeCreate = options.beforeCreate;
  const keyHash = hash(["hosted-intake-retry-v1", fields.idempotencyKey]), contentHash = hash(["hosted-intake-content-v1", fields.kind, fields.name, fields.email, fields.message, WORKSPACE_INTAKE_PRIVACY.version]);
  const observed = await read(ctx); if (!observed || observed.form.id !== formId) fail("NOT_FOUND");
  return mutation(ctx, async () => undefined, async value => {
    if (!value || value.form.id !== formId) fail("NOT_FOUND");
    const existing = value.submissions.find(row => row.keyHash === keyHash); if (existing) { if (existing.contentHash !== contentHash) fail("CONFLICT"); return { value, changed: false, result: { received: true as const, receiptId: existing.id, duplicate: true, quotePublished: false as const } }; }
    if (!value.form.enabled) fail("NOT_FOUND");
    if ((observed.form.preset === STUDIO_BRIEF_PRESET || value.form.preset === STUDIO_BRIEF_PRESET) && fields.kind !== "question") fail("INPUT");
    if (fields.website) fail("INPUT"); const elapsed = ctx.now() - fields.startedAt; if (elapsed < 1500 || elapsed > 86400_000) fail("INPUT");
    if (value.submissions.length >= WORKSPACE_INTAKE_LIMITS.submissions) fail("CAPACITY"); await beforeCreate?.();
    const at = new Date(ctx.now()).toISOString(), row: WorkspaceIntakeSubmission = { id: randomUUID(), keyHash, contentHash, kind: fields.kind, name: fields.name, email: fields.email, message: fields.message,
      createdAt: at, updatedAt: at, version: 1, verification: "visitor_submitted", publicationStatus: "private", quoteConsent: false, privacyVersion: WORKSPACE_INTAKE_PRIVACY.version,
      triage: { status: "new", priority: "normal", categoryId: fields.kind === "question" ? "questions" : fields.kind === "review" ? "reviews" : "concerns", assignee: "", notes: "" } };
    value.submissions.push(row); return { value, changed: true, result: { received: true as const, receiptId: row.id, duplicate: false, quotePublished: false as const } };
  });
}
export async function readWorkspaceIntakeSubmissions(tenantId: string, options: WorkspaceIntakeStoreOptions = {}) {
  const ctx = context(tenantId, options); await ctx.authorize(); const value = await read(ctx); await ctx.authorize();
  return issueView({ form: workspaceIntakeManagementView(tenantId, value), submissions: value ? structuredClone(value.submissions) : [] }, ctx, value);
}
export async function triageWorkspaceIntake(tenantId: string, id: string, raw: unknown, options: WorkspaceIntakeStoreOptions = {}) {
  const fields = input(WorkspaceIntakeTriageInput, raw), ctx = context(tenantId, options);
  return mutation(ctx, ctx.authorize, async value => { const row = value?.submissions.find(item => item.id === id); if (!value || !row) fail("NOT_FOUND"); if (row.version !== fields.expectedVersion) fail("CONFLICT");
    const { expectedVersion: _version, ...patch } = fields; Object.assign(row.triage, patch); row.version++; row.updatedAt = new Date(ctx.now()).toISOString();
    return { value, changed: true, result: structuredClone(row) }; });
}
