/** Real encrypted app boundaries with synthetic transport and private fixture keys. */
import assert from "node:assert/strict";
import { createHash, createHmac, createDecipheriv, createCipheriv, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeFacebookPagesFixture } from "./native-facebook-pages-fixture.js";
import { createNativeFacebookPagesService } from "../src/connectors/native-facebook-pages-service.js";
import { NATIVE_META_LIMITS, type NativeMetaActor } from "../src/connectors/native-meta-contracts.js";
import type { NativeMetaDocument } from "../src/connectors/native-meta-foundation.js";
let checks = 0;
const check = (value: unknown, label: string) => { assert.ok(value, label); checks++; }, equal = (a: unknown, b: unknown, label: string) => { assert.deepEqual(a, b, label); checks++; };
async function rejects(work: Promise<unknown>, code: string) { await assert.rejects(work, error => (error as { code?: string }).code === code); checks++; }
const root = await mkdtemp(join(tmpdir(), "pf-post-reactions-boundaries-"));
function storage(f: ReturnType<typeof nativeFacebookPagesFixture>) {
  const key = createHash("sha256").update("phantomforce:native-meta-foundation:v1\0").update(f.encryption.secret).digest();
  async function path() { return join(f.options.root, (await readdir(f.options.root)).find(name => /^meta_app_[a-f0-9]{64}\.json$/u.test(name))!); }
  function decrypt(bytes: Buffer): NativeMetaDocument { const envelope = JSON.parse(bytes.toString("utf8")), decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex")); decipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, envelope.revision, f.encryption.keyId]))); decipher.setAuthTag(Buffer.from(envelope.tag, "hex")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "hex")), decipher.final()]).toString("utf8")); }
  async function read() { return decrypt(await readFile(await path())); }
  async function seed(value: NativeMetaDocument, originalEnvelope: Buffer) { const envelope = JSON.parse(originalEnvelope.toString("utf8")), iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(Buffer.from(JSON.stringify(["phantomforce.native-meta.foundation", 1, f.appId, value.revision, f.encryption.keyId]))); const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]); await writeFile(await path(), JSON.stringify({ ...envelope, revision: value.revision, iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") })); }
  return { path, read, seed };
}
// Retention is measured per field; verification renews identity, never old data.
const f = nativeFacebookPagesFixture(join(root, "retention")), disk = storage(f);
try {
  await f.configure(); const record = (await f.connect()).record, id = record.recordId;
  await f.service.settings(f.actor, id, { expectedConnectionVersion: 1, autoSync: { enabled: false } }); const version = 2;
  f.hook = path => { if (/^\/v27\.0\/555_[0-9]+$/u.test(path)) f.now++; };
  await f.service.syncPostReactions(f.actor, id, { expectedConnectionVersion: version }); f.hook = null;
  const observed = (await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version })).posts[0]!, originalRaw = (await disk.read()).facebookPages.records[0]!.cache.reactions!;
  check(Date.parse(observed.totalReactions.expiresAt!) < Date.parse(observed.likesIncludingCare.expiresAt!), "Actual sequential fields can expire independently");
  const target = Date.parse(observed.totalReactions.expiresAt!);
  while (f.now + 12 * 3600_000 < target - 1) { f.now += 12 * 3600_000; const result = await f.service.runVerificationBatch({ limit: 1 }); assert.equal(result.verified, 1); }
  f.now = target - 1; check((await f.service.list(f.actor)).records[0]!.state === "connected", "Repeated actual provider verification keeps the connection eligible at the data deadline");
  const unchanged = (await disk.read()).facebookPages.records[0]!.cache.reactions!; equal(unchanged.posts, originalRaw.posts, "Repeated actual daily verification never changes any saved count or metadata timestamp");
  const held = await f.service.cachedPostReactions(f.actor), fence = await f.service.prepareViewFence(f.actor, held); f.now = target;
  assert.throws(() => fence.assertCurrent({ canManage: true }), { code: "META_CONFLICT" }); checks++;
  let current = await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version }); equal(current.posts[0]!.totalReactions.value, null, "One expired field is hidden even while its independently observed peer remains current"); equal(current.posts[0]!.likesIncludingCare.value, observed.likesIncludingCare.value, "Later LIKE observation remains eligible only until its own deadline");
  const calls = f.calls, retainedUntil = observed.likesIncludingCare.expiresAt; await f.service.runMaintenanceBatch({ limit: 1 }); equal(f.calls, calls, "Physical count retention maintenance is provider-free");
  let state = await disk.read(); equal(state.facebookPages.records[0]!.cache.reactions!.posts[0]!.totalReactions.value, null, "Expired count bytes are physically absent after bounded maintenance"); equal(state.facebookPages.records[0]!.cache.reactions!.posts[0]!.likesIncludingCare.expiresAt, retainedUntil, "Retention maintenance does not extend an untouched surviving field");
  f.now = Date.parse(observed.expiresAt); current = await f.service.postReactions(f.actor, id, { expectedConnectionVersion: version }); equal(current.posts, [], "Expired post identity suppresses the stable reference without waiting for the worker");
  const maintenance = await f.service.runMaintenanceBatch({ limit: 1 }); check(maintenance.visited === 1 && maintenance.remaining === 0, "Bounded maintenance visits data-only expiry and reports no hidden remaining post work");
  state = await disk.read(); equal(state.facebookPages.records[0]!.cache.reactions!.posts, [], "Post locator, opaque reference and both field snapshots are physically removed at retention"); check(!JSON.stringify(state).includes(observed.postRef), "The retired post reference is absent from the whole owned document");
  // A surviving connection reobserving the same provider post gets a new opaque
  // reference. The fake feed keeps its stable old publication time and will no
  // longer include that out-of-window post, so use a separate fresh fixture for
  // corruption/publication and source-CAS boundaries.
} finally { await f.service.close(); }

const g = nativeFacebookPagesFixture(join(root, "publication")), gdisk = storage(g);
try {
  await g.configure(); const record = (await g.connect()).record, id = record.recordId; await g.service.syncPostReactions(g.actor, id, { expectedConnectionVersion: 1 });
  const valid = await readFile(await gdisk.path()), base = await gdisk.read(), post = base.facebookPages.records[0]!.cache.reactions!.posts[0]!;
  for (const [name, mutate] of [
    ["duplicate opaque references", (doc: NativeMetaDocument) => { doc.facebookPages.records[0]!.cache.reactions!.posts.push(structuredClone(post)); }],
    ["invalid count retention", (doc: NativeMetaDocument) => { doc.facebookPages.records[0]!.cache.reactions!.posts[0]!.totalReactions.expiresAt = new Date(g.now + 30 * 86400_000).toISOString(); }],
    ["another Page post", (doc: NativeMetaDocument) => { const row = doc.facebookPages.records[0]!.cache.reactions!.posts[0]!; row.providerPostId = "999_100"; row.sourceUrl = "https://www.facebook.com/permalink.php?story_fbid=100&id=999"; }],
  ] as const) { const changed = structuredClone(base); mutate(changed); await gdisk.seed(changed, valid); const foreign = await readFile(await gdisk.path()); await rejects(g.service.postReactions(g.actor, id, { expectedConnectionVersion: 1 }), "META_STORAGE"); equal(await readFile(await gdisk.path()), foreign, "Authenticated malformed " + name + " is preserved, never reset or promoted"); await writeFile(await gdisk.path(), valid); }
  let interrupted = false; g.reactionTotal = 99; g.authorityHook = async (_ctx, action) => { if (interrupted || action !== "manage") return; const bytes = await readFile((await gdisk.path()) + ".pending").catch(() => null); if (!bytes) return;
    const temporary = JSON.parse(bytes.toString("utf8")); if (temporary.revision > base.revision + 1) { interrupted = true; g.manages = false; } };
  await rejects(g.service.syncPostReactions(g.actor, id, { expectedConnectionVersion: 1 }), "META_AUTHORITY"); g.manages = true; g.authorityHook = null;
  check(interrupted, "Actual fsynced next-count publication was reached before the final authority check"); equal((await gdisk.read()).facebookPages.records[0]!.cache.reactions, base.facebookPages.records[0]!.cache.reactions, "Role loss after fsync cannot publish a replacement snapshot");
  const peerInstall = await g.connect(g.peer), peerId = peerInstall.record.recordId; await g.service.syncPostReactions(g.peer, peerId, { expectedConnectionVersion: 1 }); const peerBefore = (await gdisk.read()).facebookPages.records.find(row => row.recordId === peerId)!.cache.reactions;
  let removed = false; g.hook = async path => { if (!removed && /^\/v27\.0\/555_[0-9]+$/u.test(path)) { removed = true; await g.service.disconnect(g.actor, id, { expectedConnectionVersion: 1 }); } };
  await rejects(g.service.syncPostReactions(g.actor, id, { expectedConnectionVersion: 1 }), "META_CONFLICT"); g.hook = null;
  check(!(await gdisk.read()).facebookPages.records.some(row => row.recordId === id), "An unlink that wins during provider work cannot be resurrected by the late actual proof"); equal((await gdisk.read()).facebookPages.records.find(row => row.recordId === peerId)!.cache.reactions, peerBefore, "Late-failure compensation preserves all unrelated peer count bytes");
  const fresh = (await g.connect()).record; await g.service.sync(g.actor, fresh.recordId, { expectedConnectionVersion: 1 }); await g.service.syncPostReactions(g.actor, fresh.recordId, { expectedConnectionVersion: 1 }); const owned = (await gdisk.read()).facebookPages.records.find(row => row.recordId === fresh.recordId)!.cache.reactions!;
  check(owned.posts.every(row => row.postRef !== post.postRef), "Full local retirement and fresh authorization never reuse a prior post identity");
  const graphBody = JSON.stringify({ object: "page", entry: [{ id: "555", time: g.now / 1000, changes: [{ field: "feed", value: { item: "reaction", verb: "add", post_id: "555_100", reaction_type: "LIKE", from: { id: "111222" } } }] }] });
  await g.service.acceptWebhook({ rawBody: Buffer.from(graphBody), signature: "sha256=" + createHmac("sha256", g.appSecret).update(graphBody).digest("hex") });
  equal((await gdisk.read()).facebookPages.records.find(row => row.recordId === fresh.recordId)!.cache.reactions, owned, "A signed reaction event cannot fabricate a count increment or refresh saved observation times");
  const signedBody = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "777", issued_at: g.now / 1000 })).toString("base64url"), signedRequest = createHmac("sha256", g.appSecret).update(signedBody).digest("base64url") + "." + signedBody;
  await g.service.acceptDataDeletion({ signedRequest }); const afterDeletion = await gdisk.read();
  check(!afterDeletion.facebookPages.records.some(row => row.recordId === fresh.recordId) && owned.posts.every(row => !JSON.stringify(afterDeletion).includes(row.postRef)), "Real signed owner deletion removes every owned count, locator, reference and continuation from the encrypted app document");
  equal(afterDeletion.facebookPages.records.find(row => row.recordId === peerId)!.cache.reactions, peerBefore, "Signed owner cleanup preserves independently authorized peer aggregate observations and original timestamps");
  equal((await g.service.postReactions(g.peer, peerId, { expectedConnectionVersion: 1 })).posts.length, 1, "A peer content privacy barrier does not remove safe, separately authorized aggregate reaction access");
} finally { await g.service.close(); }

// Exercise both real runtime caps, not a fabricated schema-sized array. Each
// workspace separately consumes OAuth and selects the same owned Page; it never
// receives another workspace's snapshots or authority.
const cap = nativeFacebookPagesFixture(join(root, "capacity")); await cap.configure(); await cap.service.close();
const service = createNativeFacebookPagesService({ ...cap.options, authorizeWorkspace: async (actor, action) => actor.actorId === cap.actor.actorId && /^cap-[0-9]+$/u.test(actor.tenantId) && (action === "read" || action === "manage"), authorizeApprover: async () => true });
try {
  const rows: Array<{ actor: NativeMetaActor; id: string }> = []; cap.reactionPostCount = 100;
  for (let index = 0; index < 11; index++) { const actor = { ...cap.actor, tenantId: "cap-" + index }, appKey = (await service.list(actor)).apps[0]!.appKey, started = await service.start(actor, { appKey, intent: "connect", expectedConnectionVersion: 0, features: { comments: false, analytics: true, liveUpdates: false }, autoSync: { enabled: false }, shareWithWorkspace: false }), completed = await service.complete(actor, { attemptId: started.attemptId, attemptVersion: started.attemptVersion, state: started.state, code: "fixture-code" }), selected = await service.select(actor, started.attemptId, { attemptVersion: started.attemptVersion, selectionKey: completed.attempt.options[0]!.selectionKey, expectedConnectionVersion: 0 }), id = selected.recordId!;
    let result = await service.syncPostReactions(actor, id, { expectedConnectionVersion: 1 }), loops = 0; while (result.sync.canContinue && loops++ < 40) result = await service.syncPostReactions(actor, id, { expectedConnectionVersion: 1 }); check(loops < 40, "A bounded per-record scan terminates or explicitly pauses at capacity");
    const posts = (await service.cachedPostReactions(actor)).records[0]!.posts; equal(posts.length, index < 10 ? 100 : 0, "Per-record and app capacity never silently evict a previously stored snapshot");
    if (index === 10) check(result.coverage.state === "partial" && !result.coverage.scanComplete && /capacity/u.test(result.coverage.detail), "Global capacity is explicit partial coverage, never an empty ready Page total"); rows.push({ actor, id }); }
  const all = (await storage(cap).read()).facebookPages.records.flatMap(row => row.cache.reactions!.posts); equal(all.length, NATIVE_META_LIMITS.reactionPostsPerApp, "Actual separately consented records stop at the exact shared1000-post bound"); equal(new Set(all.map(post => post.postRef)).size, 1000, "Every same-provider post relationship has its own nonretargetable opaque reference");
  const first = rows[0]!, before = (await service.cachedPostReactions(first.actor)).records[0]!.posts;
  await service.syncPostReactions(rows[10]!.actor, rows[10]!.id, { expectedConnectionVersion: 1 }); equal((await service.cachedPostReactions(first.actor)).records[0]!.posts, before, "A full-app peer's failed allocation preserves all earlier count values, references and timestamps");
  await service.disconnect(rows[10]!.actor, rows[10]!.id, { expectedConnectionVersion: 1 }); equal((await service.cachedPostReactions(first.actor)).records[0]!.posts, before, "Disconnecting one full-capacity peer preserves separately authorized aggregate observations");
} finally { await service.close(); }
console.log(`PASS native Facebook post reaction boundaries: ${checks} actual retention/capacity/source/publication checks; synthetic provider only.`);
