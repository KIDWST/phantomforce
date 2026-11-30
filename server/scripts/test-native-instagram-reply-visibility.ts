/** A reply is readable/writable only while its exact parent is readable too.
 * Actual encrypted stores/proofs; all accounts and Graph responses synthetic. */
import assert from "node:assert/strict";
import { createHash, createDecipheriv, createHmac } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { NativeMetaDocument } from "../src/connectors/native-meta-foundation.js";
import { nativeInstagramFixture } from "./native-instagram-fixture.js";
let checks = 0;
const equal = (a: unknown, b: unknown, message: string) => { assert.deepEqual(a, b, message); checks++; }, check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const root = await mkdtemp(join(tmpdir(), "pf-instagram-reply-visibility-")), f = nativeInstagramFixture(join(root, "apps"));
async function snapshot() {
  const filename = (await readdir(f.options.root)).find(value => /^meta_app_[a-f0-9]{64}\.json$/u.test(value))!;
  const bytes = await readFile(join(f.options.root, filename)), envelope = JSON.parse(bytes.toString()), key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(f.encryption.secret).digest(), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, envelope.revision, f.encryption.keyId]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  const document = JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString()) as NativeMetaDocument;
  return { document, digest: createHash("sha256").update(bytes).digest("hex") };
}
async function poll(recordId: string) {
  let moved = false; f.hook = path => { if (!moved && path.endsWith("/replies")) { moved = true; f.now++; } };
  try { let result = await f.service.sync(f.actor, recordId, { expectedConnectionVersion: 1, operation: "comments" }), ticks = 1;
    while (result.sync.comments.canContinue && ticks < 20) { result = await f.service.sync(f.actor, recordId, { expectedConnectionVersion: 1, operation: "comments" }); ticks++; }
    check(ticks < 20 && !result.sync.comments.pending, "Actual parent/reply readback completes within its bounded fixture window");
  } finally { f.hook = null; }
}
try {
  await f.configure(); f.parentCount = 1; f.replyCount = 1; const recordId = (await f.connect()).record.recordId;
  await poll(recordId); let current = await f.service.items(f.actor, recordId, { expectedConnectionVersion: 1 });
  const oldReply = current.items.find(value => value.kind === "reply")!; check(Boolean(oldReply), "Fixture has a genuinely observed and bound reply");
  const batch = await f.service.cachedActivity(f.actor), signedFence = await f.service.prepareViewFence(f.actor, batch), calls = f.calls;
  const body = JSON.stringify({ object: "instagram", entry: [{ id: "666", changes: [{ field: "comments", value: { id: "999" } }] }] });
  await f.facebook.acceptWebhook({ rawBody: Buffer.from(body), signature: "sha256=" + createHmac("sha256", f.appSecret).update(body).digest("hex") });
  equal(f.calls, calls, "Signed invalidation is local and cannot invent provider readback"); assert.throws(() => signedFence.assertCurrent({ canManage: true }), { code: "META_CONFLICT" }); checks++;
  current = await f.service.items(f.actor, recordId, { expectedConnectionVersion: 1 }); equal(current.items, [], "Signed invalidation hides cached parent and reply bodies");
  equal((await f.service.cachedActivity(f.actor)).records[0]!.items, [], "Request-local cached activity honors the same invalidation mask");
  const invalidated = await snapshot();
  await assert.rejects(f.service.triage(f.actor, recordId, oldReply.id, { expectedConnectionVersion: 1, expectedCacheRevision: current.cacheRevision, expectedItemVersion: oldReply.version, patch: { notes: "Forbidden during invalidation" } }), { code: "META_NOT_FOUND" }); checks++;
  equal((await snapshot()).digest, invalidated.digest, "Rejected hidden-reply triage leaves the actual encrypted document unchanged");
  await poll(recordId); current = await f.service.items(f.actor, recordId, { expectedConnectionVersion: 1 });
  const parent = current.items.find(value => value.kind === "comment")!, reply = current.items.find(value => value.kind === "reply")!;
  equal(reply.id, oldReply.id, "Exact actual readback restores the same relationship reference");
  check(Date.parse(reply.expiresAt) > Date.parse(parent.expiresAt), "Independent reply observation expires one millisecond after its parent");
  const baseline = await f.service.triage(f.actor, recordId, reply.id, { expectedConnectionVersion: 1, expectedCacheRevision: current.cacheRevision, expectedItemVersion: reply.version, patch: { notes: "Baseline private reply notes" } });
  let verified = 0; for (let index = 0; index < 57; index++) { f.now += 12 * 3600_000; verified += (await f.service.runVerificationBatch({ limit: 1 })).verified; }
  equal(verified, 57, "Real verification jobs keep identity current without renewing comment-body observations");
  const expiry = Date.parse(parent.expiresAt); f.now = expiry - 1;
  current = await f.service.items(f.actor, recordId, { expectedConnectionVersion: 1 }); equal(current.items.length, 2, "Both bodies are genuinely readable immediately before parent expiry");
  const before = await snapshot(), expiringBatch = await f.service.cachedActivity(f.actor), expiryFence = await f.service.prepareViewFence(f.actor, expiringBatch);
  let authorityChecks = 0; f.authorityHook = (_who, action) => { if (action === "manage" && ++authorityChecks === 3) f.now = expiry; };
  try { await assert.rejects(f.service.triage(f.actor, recordId, reply.id, { expectedConnectionVersion: 1, expectedCacheRevision: current.cacheRevision, expectedItemVersion: baseline.item.version, patch: { notes: "Must not commit after parent expiry" } }), { code: "META_NOT_FOUND" }); checks++; }
  finally { f.authorityHook = null; }
  check(authorityChecks >= 3 && f.now === expiry, "Parent expires inside final fresh write authority, after initial readability admission");
  const after = await snapshot(), retained = after.document.instagram.records[0]!.cache.items.find(value => value.id === reply.id)!;
  equal([retained.notes, retained.version], [baseline.item.notes, baseline.item.version], "Expired parent prevents a hidden reply mutation rather than only suppressing its final response");
  equal(after.digest, before.digest, "No encrypted main-document commit occurs across the expired-parent race");
  assert.throws(() => expiryFence.assertCurrent({ canManage: true }), { code: "META_CONFLICT" }); checks++;
  const readCalls = f.calls; current = await f.service.items(f.actor, recordId, { expectedConnectionVersion: 1 }); equal(current.items, [], "Dedicated GET never exposes a reply after its parent expires");
  equal((await f.service.cachedActivity(f.actor)).records[0]!.items, [], "Cached unified activity never exposes the parentless reply"); equal(f.calls, readCalls, "All expiry checks remain provider-free");
  check(Date.parse(reply.expiresAt) > f.now, "Denial comes from exact parent readability while the reply's own observation remains unexpired");
  const alreadyExpired = await snapshot(); await assert.rejects(f.service.triage(f.actor, recordId, reply.id, { expectedConnectionVersion: 1, expectedCacheRevision: current.cacheRevision, expectedItemVersion: baseline.item.version, patch: { notes: "Must not mutate already-hidden reply" } }), { code: "META_NOT_FOUND" }); checks++;
  equal((await snapshot()).digest, alreadyExpired.digest, "Already-hidden reply triage also fails before any encrypted write");
  console.log(JSON.stringify({ ok: true, suite: "native-instagram-reply-visibility", checks, actualEncryptedStore: true, actualSignedInvalidation: true, finalWriteExpiryRace: true, syntheticProviderOnly: true }));
} finally {
  await f.service.close(); await f.facebook.close();
  if (dirname(resolve(root)).toLowerCase() === resolve(tmpdir()).toLowerCase() && basename(root).startsWith("pf-instagram-reply-visibility-")) await rm(root, { recursive: true, force: true });
}
