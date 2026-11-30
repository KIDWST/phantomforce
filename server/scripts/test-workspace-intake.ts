import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { access, link, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceIntake, getWorkspaceIntake, getPublicWorkspaceIntake, patchWorkspaceIntake, readWorkspaceIntakeSubmissions, submitWorkspaceIntake,
  triageWorkspaceIntake, workspaceIntakeDocumentPath } from "../src/business-workspaces/workspace-intake-store.js";
import { getOperationsInbox, mergeOperationsInboxEphemeral, syncOperationsInbox } from "../src/business-workspaces/operations-inbox.js";
import { createWorkspaceIntakeProjections } from "../src/business-workspaces/workspace-intake-projections.js";
import type { AccessSession } from "../src/access/session.js";
const temporary = await mkdtemp(join(tmpdir(), "pf-workspace-intake-")), root = join(temporary, "private"), A = "hot-flash-docs", B = "gridiron-queens", clock = Date.parse("2026-11-29T20:00:00Z");
let checks = 0;
const options = { root, now: () => clock, authorize: async () => true }, check = (value: unknown, message: string) => { assert.ok(value, message); checks++; },
  equal = (actual: unknown, expected: unknown, message = "") => { assert.deepEqual(actual, expected, message); checks++; };
async function rejects(work: Promise<unknown>, code?: string) { await assert.rejects(work, error => !code || (error as { code?: string }).code === code); checks++; }
const body = (key: string = randomUUID()) => ({ idempotencyKey: key, kind: "question", name: "Fixture visitor", email: "fixture@example.test", message: "PRIVATE_INTAKE_CANARY question", startedAt: clock - 2000, website: "" });
try {
  equal(await getWorkspaceIntake(A, options), null); await rejects(access(root));
  await rejects(createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: randomUUID() }, { ...options, authorize: async () => false }), "INTAKE_AUTHORITY"); await rejects(access(root));
  await rejects(submitWorkspaceIntake(A, "A".repeat(43), body(), options), "INTAKE_NOT_FOUND"); await rejects(access(root));
  const created = await createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: "fixture-create-key" }, options), form = created.form;
  check(created.created && !form.enabled && /^[A-Za-z0-9_-]{43}$/u.test(form.formId), "Only an authorized create assigns an immutable disabled random form");
  equal((await createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: "fixture-create-key" }, options)).form.formId, form.formId, "Create retry preserves public form identity");
  await rejects(createWorkspaceIntake(A, { expectedVersion: 0, idempotencyKey: "other-create-key" }, options), "INTAKE_CONFLICT");
  await rejects(getPublicWorkspaceIntake(A, form.formId, options), "INTAKE_NOT_FOUND"); await rejects(submitWorkspaceIntake(A, form.formId, body(), options), "INTAKE_NOT_FOUND");
  await rejects(patchWorkspaceIntake(A, { expectedVersion: 1, formId: "B".repeat(43), enabled: true }, options), "INTAKE_INPUT");
  await patchWorkspaceIntake(A, { expectedVersion: 1, enabled: true, title: "Listener questions", intro: "Send a private question." }, options);
  const publicView = await getPublicWorkspaceIntake(A, form.formId, options); equal(Object.keys(publicView).sort(), ["allowedKinds", "intro", "messageMaxLength", "privacy", "title"]);
  await rejects(submitWorkspaceIntake(B, form.formId, body(), options), "INTAKE_NOT_FOUND");
  for (const extra of [{ tenantId: B }, { status: "resolved" }, { quoteConsent: true }, { publicationStatus: "public" }, { url: "https://attacker.test" }]) await rejects(submitWorkspaceIntake(A, form.formId, { ...body(), ...extra }, options), "INTAKE_INPUT");
  for (const altered of [{ message: "" }, { message: "x".repeat(2001) }, { kind: "email" }, { email: "invalid" }, { startedAt: clock }, { startedAt: clock - 86400_001 }, { website: "honeypot" }]) await rejects(submitWorkspaceIntake(A, form.formId, { ...body(), ...altered }, options), "INTAKE_INPUT");
  const input = body("fixture-submission-key"), received = await submitWorkspaceIntake(A, form.formId, input, options); check(received.received && !received.duplicate && !received.quotePublished, "Receipt follows actual private durable commit");
  equal((await submitWorkspaceIntake(A, form.formId, input, options)).receiptId, received.receiptId); await rejects(submitWorkspaceIntake(A, form.formId, { ...input, message: "Changed content" }, options), "INTAKE_CONFLICT");
  equal((await getWorkspaceIntake(A, options))!.version, 2, "Submission writes do not invalidate manager configuration version");
  await patchWorkspaceIntake(A, { expectedVersion: 2, enabled: false }, options);
  equal((await submitWorkspaceIntake(A, form.formId, { ...input, startedAt: 1 }, options)).receiptId, received.receiptId, "Exact committed retry remains honest after pause/old timer");
  await rejects(submitWorkspaceIntake(A, form.formId, body(), options), "INTAKE_NOT_FOUND");
  await patchWorkspaceIntake(A, { expectedVersion: 3, enabled: true }, options);
  const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) => submitWorkspaceIntake(A, form.formId, body("concurrent-key-" + index), options)));
  equal(new Set(concurrent.map(row => row.receiptId)).size, 8, "Concurrent appends retain independent durable receipts");
  const triaged = await triageWorkspaceIntake(A, received.receiptId, { expectedVersion: 1, status: "open", notes: "PRIVATE_INTAKE_CANARY triage" }, options);
  equal([triaged.version, triaged.triage.status, triaged.message], [2, "open", input.message]); await rejects(triageWorkspaceIntake(A, received.receiptId, { expectedVersion: 1, status: "resolved" }, options), "INTAKE_CONFLICT");
  const saved = await readWorkspaceIntakeSubmissions(A, options); check(saved.submissions.every(row => row.publicationStatus === "private" && row.quoteConsent === false && row.verification === "visitor_submitted"), "Unverified private provenance cannot be changed by public input or triage");
  const path = workspaceIntakeDocumentPath(A, root), canonicalBytes = await readFile(path);
  const originalOpen = fs.open; let unownedPending = "";
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (!unownedPending && String(args[0]).startsWith(path + ".") && String(args[0]).endsWith(".pending") && args[1] === "wx") {
      unownedPending = String(args[0]); const foreign = await originalOpen(unownedPending, "wx", 0o600); try { await foreign.writeFile("FOREIGN_PENDING_PRESERVE"); } finally { await foreign.close(); }
    }
    return originalOpen(...args);
  }) as typeof fs.open; syncBuiltinESMExports();
  try { await rejects(patchWorkspaceIntake(A, { expectedVersion: 4, title: "Uncommitted change" }, options), "EEXIST"); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  check(Boolean(unownedPending) && await readFile(unownedPending, "utf8") === "FOREIGN_PENDING_PRESERVE", "A failed wx open never deletes a pending file this mutation did not create");
  check((await readFile(path)).equals(canonicalBytes), "Pending collision leaves canonical form/submission bytes unchanged"); await unlink(unownedPending);
  await writeFile(path, "corrupt-fixture"); await rejects(getWorkspaceIntake(A, options), "INTAKE_STORAGE"); await rejects(patchWorkspaceIntake(A, { expectedVersion: 4, enabled: false }, options), "INTAKE_STORAGE"); equal(await readFile(path, "utf8"), "corrupt-fixture"); await writeFile(path, canonicalBytes);
  const wrongScope = JSON.parse(canonicalBytes.toString()); wrongScope.tenantId = B; await writeFile(path, JSON.stringify(wrongScope)); await rejects(getWorkspaceIntake(A, options), "INTAKE_STORAGE"); await writeFile(path, canonicalBytes);
  const hardlink = path + ".fixture-hardlink"; await link(path, hardlink); await rejects(getWorkspaceIntake(A, options), "INTAKE_STORAGE"); await unlink(hardlink);
  const alias = join(temporary, "alias"); await symlink(root, alias, "junction"); await rejects(getWorkspaceIntake(A, { ...options, root: alias }), "INTAKE_STORAGE"); await unlink(alias);
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../.."); assert.throws(() => workspaceIntakeDocumentPath(A, join(repo, "app/intake-private"))); checks++;
  let calls = 0; const deniedRoot = join(temporary, "denied"); await rejects(createWorkspaceIntake(B, { expectedVersion: 0, idempotencyKey: "fixture-denied-key" }, { ...options, root: deniedRoot, authorize: async () => ++calls < 3 }), "INTAKE_AUTHORITY");
  await rejects(access(workspaceIntakeDocumentPath(B, deniedRoot))); equal((await readdir(deniedRoot)).length, 0, "Lost role before rename cleans only owned temporary/lock files");
  const full = JSON.parse(canonicalBytes.toString()), sample = full.submissions[0]; full.submissions = Array.from({ length: 1000 }, (_, index) => ({ ...sample, id: index ? randomUUID() : received.receiptId,
    keyHash: index ? createHash("sha256").update("filled-" + index).digest("hex") : sample.keyHash })); await writeFile(path, JSON.stringify(full));
  await rejects(submitWorkspaceIntake(A, form.formId, body("capacity-new-key"), options), "INTAKE_CAPACITY"); equal((await submitWorkspaceIntake(A, form.formId, input, options)).receiptId, received.receiptId, "Capacity never invalidates an existing receipt");
  const actor = { tenantId: A, userId: "fixture-owner", authSessionId: "fixture-session-123456789" }, session = { id: "db:" + actor.authSessionId, authSessionId: actor.authSessionId, userId: actor.userId,
    memberships: [{ orgId: A, orgName: A, role: "owner" }] } as AccessSession;
  const projected = await createWorkspaceIntakeProjections({ root, now: options.now, loadCurrentSession: async () => session }).inboxFactory(actor).read();
  equal(projected.items.length, 200); equal(projected.sources[0].inboxState, "partial");
  const base = await getOperationsInbox(A, { root: join(temporary, "generic-inbox") }), native = Array.from({ length: 1000 }, (_, index) => ({ ...projected.items[0]!, source: "native-youtube", sourceId: "synthetic-youtube-" + index,
    id: "inb_" + createHash("sha256").update("native-fixture-" + index).digest("hex").slice(0, 40) })), nativeSource = { ...projected.sources[0]!, id: "native-youtube", label: "YouTube comments" };
  equal(mergeOperationsInboxEphemeral(A, base, { items: [...native, ...projected.items], sources: [nativeSource, ...projected.sources] }).items.length, 1200, "Full bounded native and hosted views coexist without truncating peers");
  equal(mergeOperationsInboxEphemeral(A, base, { items: projected.items, sources: [{ ...nativeSource, available: false, inboxState: "error" }, ...projected.sources] }).items.length, 200, "Unavailable native peer preserves hosted rows");
  equal(mergeOperationsInboxEphemeral(A, base, { items: native, sources: [nativeSource, { ...projected.sources[0]!, available: false, inboxState: "error" }] }).items.length, 1000, "Unavailable hosted peer preserves native rows");
  await rejects(syncOperationsInbox(A, { root: join(temporary, "generic-inbox"), projectors: [{ source: projected.sources[0]!, load: async () => [] }] }), "INBOX_INPUT_INVALID");
  check(!JSON.stringify(publicView).includes(input.email) && !JSON.stringify(publicView).includes("PRIVATE_INTAKE_CANARY"), "Public form rendering exposes no stored submission or contact data");
  console.log(`Workspace intake store/projections: ${checks} checks passed; isolated private stores only.`);
} finally { await rm(temporary, { recursive: true, force: true }); }
