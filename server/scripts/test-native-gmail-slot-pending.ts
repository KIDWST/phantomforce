/** Isolated authenticated pending-slot recovery; no provider or account calls. */
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import fs, { access, link, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createNativeGmailSlotStore, inspectNativeGmailSlotPending } from "../src/connectors/native-gmail-store.js";

const temporary = await mkdtemp(join(tmpdir(), "pf-native-slot-pending-")), root = join(temporary, "slots"), tenantId = "fixture-pending-brand";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: "fixture-native-slot-pending-master-not-production-0123456789", PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-pending-v1" };
const digest = createHash("sha256").update(JSON.stringify(["native-gmail-slot-tenant-v1", tenantId])).digest("hex"), path = join(root, "gslot_" + digest + ".json"), pending = path + ".pending";
const store = createNativeGmailSlotStore({ root, env }), inspect = (options = { root, env, quiescent: true as const }) => inspectNativeGmailSlotPending(digest, options);
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
async function denied(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code); checks++; }
async function absent(target: string) { await assert.rejects(access(target), error => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++; }
try {
  check(await inspect() === null, "Absent pending inspection returns no receipt and creates no root"); await absent(root);
  await store.update(tenantId, { expectedRevision: 0 }, draft => { draft.version = 1; }); const first = await readFile(path);
  await store.update(tenantId, { expectedRevision: 1 }, draft => { draft.version = 2; }); const second = await readFile(path);
  await store.update(tenantId, { expectedRevision: 2 }, draft => { draft.version = 3; }); const third = await readFile(path);
  await writeFile(path, first); await writeFile(pending, second);
  const receipt = await inspect();
  check(receipt?.path === pending && receipt.sha256 === createHash("sha256").update(second).digest("hex") && receipt.byteLength === second.length,
    "Exact tenant-bound next-revision pending returns only ciphertext hash/length/path");
  check(!JSON.stringify(receipt).includes(tenantId) && !JSON.stringify(receipt).includes(env.PHANTOMFORCE_OAUTH_VAULT_SECRET), "Startup receipt exposes no tenant or credential payload");
  check((await readFile(pending)).equals(second), "Read-only inspection preserves pending bytes");
  await denied(inspectNativeGmailSlotPending(digest, { root, env, quiescent: false } as unknown as Parameters<typeof inspectNativeGmailSlotPending>[1]), "GMAIL_SLOT_INPUT");
  await denied(inspectNativeGmailSlotPending(digest, { root, env, quiescent: true, unknown: true } as unknown as Parameters<typeof inspectNativeGmailSlotPending>[1]), "GMAIL_SLOT_INPUT");
  await denied(inspectNativeGmailSlotPending("f".repeat(64), { root, env, quiescent: true, now: () => NaN }), "GMAIL_SLOT_INPUT");
  await denied(inspect({ root, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: env.PHANTOMFORCE_OAUTH_VAULT_SECRET + "wrong" }, quiescent: true }), "GMAIL_SLOT_STORAGE");
  check((await readFile(pending)).equals(second), "Wrong-key inspection preserves all pending bytes");
  await store.update(tenantId, { expectedRevision: 1 }, draft => { draft.version = 7; });
  check((await store.read(tenantId)).version === 7, "Normal CAS discards authenticated uncommitted data rather than adopting it"); await absent(pending);
  const committed = await readFile(path), saved = await store.read(tenantId);
  await writeFile(pending, committed); check(Boolean(await inspect()), "Exact identical current ciphertext is a safe interrupted rename receipt");
  await store.update(tenantId, { expectedRevision: saved.revision }, () => undefined); await absent(pending);
  const canonical = await readFile(path), current = await store.read(tenantId), envelope = JSON.parse(canonical.toString());
  const key = createHash("sha256").update("phantomforce:native-gmail-slot:v1\0").update(env.PHANTOMFORCE_OAUTH_VAULT_SECRET).digest(), iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-gmail-slot.v1", digest, current.revision, env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID])));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(current)), cipher.final()]);
  const differentSameRevision = Buffer.from(JSON.stringify({ ...envelope, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }));
  const tooFar = await store.update(tenantId, { expectedRevision: current.revision }, draft => { draft.version++; });
  await store.update(tenantId, { expectedRevision: tooFar.revision }, draft => { draft.version++; }); const gap = await readFile(path); await writeFile(path, canonical);
  for (const invalid of [Buffer.from("partial private fixture ciphertext"), canonical.subarray(0, 20), differentSameRevision, first, gap, Buffer.alloc(196609, 65)]) {
    await writeFile(pending, invalid); await denied(inspect(), "GMAIL_SLOT_STORAGE");
    await denied(store.update(tenantId, { expectedRevision: current.revision }, () => undefined), "GMAIL_SLOT_STORAGE");
    check((await readFile(pending)).equals(invalid) && (await readFile(path)).equals(canonical), "Corrupt, stale, same-revision-different, gap or oversized pending is preserved without canonical change");
    await unlink(pending);
  }
  await link(path, pending); await denied(inspect(), "GMAIL_SLOT_STORAGE"); await denied(store.update(tenantId, { expectedRevision: current.revision }, () => undefined), "GMAIL_SLOT_STORAGE"); await unlink(pending);
  await unlink(path); await writeFile(pending, second); await denied(inspect(), "GMAIL_SLOT_STORAGE"); check((await readFile(pending)).equals(second), "Absent main accepts no revision beyond the first");
  await writeFile(pending, first); check(Boolean(await inspect()), "Absent main authenticates only revision-one pending for startup cleanup");
  await store.update(tenantId, { expectedRevision: 0 }, () => undefined); check((await store.read(tenantId)).version === 0, "First-write recovery never adopts provider state from pending"); await absent(pending);
  const fresh = await store.read(tenantId), freshBytes = await readFile(path), originalOpen = fs.open;
  let introduced = false;
  fs.open = (async (...args: Parameters<typeof fs.open>) => {
    if (!introduced && String(args[0]) === pending && args[1] === "wx") { introduced = true; await writeFile(pending, "unowned competing fixture"); }
    return originalOpen(...args);
  }) as typeof fs.open; syncBuiltinESMExports();
  try { await denied(store.update(tenantId, { expectedRevision: fresh.revision }, () => undefined), "GMAIL_SLOT_STORAGE"); }
  finally { fs.open = originalOpen; syncBuiltinESMExports(); }
  check(await readFile(pending, "utf8") === "unowned competing fixture" && (await readFile(path)).equals(freshBytes), "Failed wx ownership never unlinks a newly arrived unowned pending file");
  await unlink(pending);
  console.log(`Native Gmail slot pending: ${checks} checks passed (actual encrypted files, no providers).`);
} finally { await store.close(); assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep)); await rm(temporary, { recursive: true, force: true }); }
