import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { activateGmailMailboxEpoch, purgeGmailMailboxCache, makeRetiredGmailMailboxRef, retiredGmailMailboxPath, inspectRetiredGmailMailbox, deleteRetiredGmailMailbox,
  type GmailMailboxCacheOptions, type RetiredGmailCacheOptions, type RetiredGmailCacheRef } from "../src/connectors/gmail-mailbox-cache.js";
import { createGmailMailboxAccessPolicy } from "../src/connectors/gmail-mailbox-access.js";
import { writeGmailMailboxPolicy, purgeGmailMailboxPolicy, makeRetiredGmailPolicyRef, retiredGmailPolicyPath, inspectRetiredGmailPolicy, deleteRetiredGmailPolicy,
  type GmailMailboxPolicyStoreOptions, type RetiredGmailPolicyOptions, type RetiredGmailPolicyRef } from "../src/connectors/gmail-mailbox-policy-store.js";
import { issueGoogleGrantCapability, withGoogleProjectGate, type GoogleProjectGate, type GoogleGrantGateCapability, type GoogleGrantGateOperation } from "../src/connectors/google-grant-lifecycle-gate.js";
import { googleGrantRevokeGroupId } from "../src/connectors/google-grant-vault.js";
import type { AccessSession } from "../src/access/session.js";

// Actual encrypted empty tombstones, fresh exact project gates and private
// fixture directories only. No account, provider, session DB or route is used.
const temporary = await mkdtemp(join(tmpdir(), "pf-gmail-retired-")), cacheRoot = join(temporary, "cache"), policyRoot = join(temporary, "policy"), gateRoot = join(temporary, "gates");
const master = "fixture-retirement-only-master-never-production-at-least-32-characters", env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: master, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-retired-key" };
const binding = { tenantId: "hot-flash-docs", connectionId: "fixture-private-connection", principalId: "fixture-private-principal", mailboxEmail: "private-fixture@example.test", revision: "1" };
const epoch = "fixture_mailbox_retirement_epoch_1", projectId = "fixture-retirement-project", groupEpoch = 1, at = Date.parse("2026-11-29T22:00:00Z");
const groupId = googleGrantRevokeGroupId({ projectId, clientId: "fixture.apps.googleusercontent.com", principal: { issuer: "https://accounts.google.com", subject: binding.principalId } });
const policyScope = { projectId, groupId, groupEpoch, binding, epoch }, cacheRef = makeRetiredGmailMailboxRef(binding, epoch, 2), policyRef = makeRetiredGmailPolicyRef(policyScope, 2);
const owner: AccessSession = { id: "db:fixture-retired-login-12345678", userId: "fixture-owner", authSessionId: "fixture-retired-login-12345678", label: "Fixture", role: "client", canManageAccess: false, businessTenantId: binding.tenantId, orgId: binding.tenantId, memberships: [{ orgId: binding.tenantId, orgName: "Fixture", role: "owner" }] };
const policy = createGmailMailboxAccessPolicy(owner, binding, { epoch });
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
async function denied(work: Promise<unknown>, expected?: string) { await assert.rejects(work, error => { const value = error as { code?: string; message?: string }; assert.ok(value.code); if (expected) assert.equal(value.code, expected); for (const privateValue of [master, temporary, binding.mailboxEmail, binding.principalId, "PRIVATE_"]) assert.equal((value.message || "").includes(privateValue), false); return true; }); checks++; }
function options(gate: GoogleProjectGate, root: string, operation: GoogleGrantGateOperation = "purge"): RetiredGmailCacheOptions & RetiredGmailPolicyOptions {
  return { root, gateRoot, projectId, groupId, groupEpoch, env, now: () => at, capability: issueGoogleGrantCapability(gate, { groupId, epoch: groupEpoch, operation, resourceId: cacheRef.familyId, storageRoot: root }) };
}
const gated = <T>(work: (gate: GoogleProjectGate) => Promise<T>) => withGoogleProjectGate({ root: gateRoot, projectId }, work);
async function initialize() {
  await gated(async gate => {
    const cacheOptions: GmailMailboxCacheOptions = { ...options(gate, cacheRoot, "cache"), actorId: owner.userId!, authorize: request => ({ ...request, policyRevision: "1" }) };
    await activateGmailMailboxEpoch(binding, { expectedRevision: 0, expectedEpoch: null, newEpoch: epoch }, cacheOptions);
    await writeGmailMailboxPolicy(policyScope, { expectedRevision: 0, expectedBinding: null, expectedEpoch: null, policy }, options(gate, policyRoot, "policy_write"));
  });
}
type Fixture = { kind: "cache" | "policy"; root: string; path: string; ref: RetiredGmailCacheRef | RetiredGmailPolicyRef; inspect: (ref: any, options: any) => Promise<{ state: string; revision: number; pending: boolean }>; remove: (ref: any, input: { allowMissing: boolean }, options: any) => Promise<{ deleted: true }> };
const fixtures: Fixture[] = [{ kind: "cache", root: cacheRoot, path: retiredGmailMailboxPath(cacheRef, cacheRoot), ref: cacheRef, inspect: inspectRetiredGmailMailbox, remove: deleteRetiredGmailMailbox },
  { kind: "policy", root: policyRoot, path: retiredGmailPolicyPath(policyRef, policyRoot), ref: policyRef, inspect: inspectRetiredGmailPolicy, remove: deleteRetiredGmailPolicy }];
function reseal(raw: Buffer, kind: Fixture["kind"], documentRevision: number) {
  const sealed = JSON.parse(raw.toString()), key = createHash("sha256").update(kind === "cache" ? "phantomforce:gmail-mailbox-cache:v1\0" : "phantomforce:gmail-mailbox-policy:v1\0").update(master).digest();
  const aad = () => Buffer.from(JSON.stringify(kind === "cache" ? ["phantomforce.gmail-mailbox-cache.v1", sealed.familyId, sealed.bindingDigest, sealed.documentRevision, sealed.keyId] : ["phantomforce.gmail-mailbox-policy.v1", sealed.documentId, sealed.familyId, sealed.bindingDigest, sealed.documentRevision, sealed.keyId]));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64")); decipher.setAAD(aad()); decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  const payload = JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString()); sealed.documentRevision = documentRevision; if (kind === "policy") payload.documentRevision = documentRevision;
  sealed.iv = randomBytes(12).toString("base64"); const cipher = createCipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64")); cipher.setAAD(aad()); sealed.ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]).toString("base64"); sealed.tag = cipher.getAuthTag().toString("base64"); return Buffer.from(JSON.stringify(sealed));
}
const fetchOriginal = globalThis.fetch; globalThis.fetch = (async () => { throw Error("No provider transport in opaque retirement fixtures."); }) as typeof fetch;
try {
  check(!JSON.stringify([cacheRef, policyRef]).includes(binding.mailboxEmail) && !JSON.stringify([cacheRef, policyRef]).includes(binding.principalId) && !JSON.stringify([cacheRef, policyRef]).includes(binding.tenantId), "Opaque retirement refs contain no mailbox or raw ownership locators.");
  check(cacheRef.retiredBindingDigest !== policyRef.retiredBindingDigest, "Cache and ACL binding digests retain their distinct domains.");
  await initialize(); const active = await Promise.all(fixtures.map(row => readFile(row.path)));
  for (const row of fixtures) await gated(async gate => {
    await denied(row.inspect(row.ref, options(gate, row.root))); await denied(row.remove(row.ref, { allowMissing: true }, options(gate, row.root)));
    check((await readFile(row.path)).equals(active[fixtures.indexOf(row)]), "An opaque helper refuses and preserves active data: " + row.kind);
  });
  await gated(async gate => {
    await purgeGmailMailboxCache(binding, { epoch, expectedRevision: 1 }, { ...options(gate, cacheRoot), actorId: owner.userId!, authorize: request => ({ ...request, policyRevision: "1" }) });
    await purgeGmailMailboxPolicy(policyScope, { expectedRevision: 1 }, options(gate, policyRoot));
  });
  for (const row of fixtures) {
    const saved = await readFile(row.path), pendingPath = row.path + ".pending";
    await gated(async gate => { const value = await row.inspect(row.ref, options(gate, row.root)); check(value.state === (row.kind === "cache" ? "purged" : "revoked") && value.revision === 2 && value.pending === false && Object.keys(value).length === 3, "Inspection returns only empty-tombstone metadata: " + row.kind); });
    for (const mutation of [{ revision: 1 }, { epoch: "fixture_other_retired_epoch_2" }, { retiredBindingDigest: "f".repeat(64) }]) await gated(gate => denied(row.remove({ ...row.ref, ...mutation }, { allowMissing: false }, options(gate, row.root))));
    await gated(gate => denied(row.inspect({ ...row.ref, rawBinding: binding }, options(gate, row.root))));
    for (const invalid of [undefined, {}]) await denied(row.inspect(row.ref, { root: row.root, gateRoot, projectId, groupId, groupEpoch, env, capability: invalid, quiescent: true }));
    let expired!: GoogleGrantGateCapability; await gated(async gate => { expired = options(gate, row.root).capability; });
    await denied(row.remove(row.ref, { allowMissing: true }, { root: row.root, gateRoot, projectId, groupId, groupEpoch, env, capability: expired }));
    for (const mismatch of ["operation", "family", "root", "group", "epoch", "project", "gateRoot"]) await gated(async gate => {
      const selected = options(gate, row.root); if (mismatch === "operation") selected.capability = options(gate, row.root, "cache").capability;
      else if (mismatch === "family") selected.capability = issueGoogleGrantCapability(gate, { groupId, epoch: groupEpoch, operation: "purge", resourceId: "e".repeat(64), storageRoot: row.root });
      else if (mismatch === "root") selected.root = join(temporary, "different-private-root"); else if (mismatch === "group") selected.groupId = "ggr_" + "e".repeat(64); else if (mismatch === "epoch") selected.groupEpoch++;
      else if (mismatch === "project") selected.projectId = "different-project"; else selected.gateRoot = join(temporary, "different-gate-root");
      await denied(row.inspect(row.ref, selected));
    });
    await writeFile(pendingPath, active[fixtures.indexOf(row)]); await gated(gate => denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root))));
    check((await readFile(row.path)).equals(saved) && (await readFile(pendingPath)).equals(active[fixtures.indexOf(row)]), "An active pending payload is preserved and never authorizes retirement: " + row.kind); await unlink(pendingPath);
    await writeFile(pendingPath, "PRIVATE_CORRUPT_PENDING"); await gated(gate => denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root)))); check((await readFile(row.path)).equals(saved) && await readFile(pendingPath, "utf8") === "PRIVATE_CORRUPT_PENDING", "A corrupt pending artifact prevents partial deletion: " + row.kind); await unlink(pendingPath);
    await writeFile(row.path, "PRIVATE_CORRUPT_MAIN"); await gated(gate => denied(row.inspect(row.ref, options(gate, row.root)))); check(await readFile(row.path, "utf8") === "PRIVATE_CORRUPT_MAIN", "Corrupt committed storage remains untouched: " + row.kind); await writeFile(row.path, saved);
    await gated(gate => denied(row.inspect(row.ref, { ...options(gate, row.root), env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: "wrong-synthetic-master-more-than-32-characters" } })));
    const linked = join(temporary, "hardlink-" + row.kind); await link(row.path, linked); await gated(gate => denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root)))); check((await readFile(linked)).equals(saved), "Hardlinked tombstones are refused: " + row.kind); await unlink(linked);
    await unlink(row.path); const leafTarget = join(temporary, "leaf-target-" + row.kind); await mkdir(leafTarget); await symlink(leafTarget, row.path, process.platform === "win32" ? "junction" : "dir"); await gated(gate => denied(row.remove(row.ref, { allowMissing: true }, options(gate, row.root)))); check((await readdir(leafTarget)).length === 0, "Reparse leaves never become deletion authority: " + row.kind); await unlink(row.path); await writeFile(row.path, saved);
    await writeFile(pendingPath, reseal(saved, row.kind, 4)); await gated(gate => denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root)))); check((await readFile(row.path)).equals(saved), "Pending revisions beyond current plus one preserve committed tombstones: " + row.kind); await unlink(pendingPath);
    await writeFile(pendingPath, reseal(saved, row.kind, 3)); await gated(async gate => { const before = await readFile(pendingPath), value = await row.inspect(row.ref, options(gate, row.root)); check(value.pending && (await readFile(pendingPath)).equals(before), "Read-only inspection authenticates a current-plus-one empty pending tombstone: " + row.kind); });
    await gated(async gate => { const mutableRef = structuredClone(row.ref), mutableOptions = options(gate, row.root), pending = row.inspect(mutableRef, mutableOptions); mutableRef.epoch = "fixture_mutated_epoch_after_start"; mutableOptions.root = join(temporary, "mutated-root"); mutableOptions.capability = {} as GoogleGrantGateCapability; check((await pending).revision === 2, "Opaque input and gate fields are captured before asynchronous I/O: " + row.kind); });
    await gated(async gate => { check((await row.remove(row.ref, { allowMissing: false }, options(gate, row.root))).deleted, "Exact tombstone and pending copy retire together: " + row.kind); });
    await assert.rejects(lstatAbsent(row.path), { code: "ENOENT" }); checks++; await assert.rejects(lstatAbsent(pendingPath), { code: "ENOENT" }); checks++;
    await gated(async gate => { const value = await row.inspect(row.ref, options(gate, row.root)); check(value.state === "missing" && value.revision === 0 && !value.pending, "Retired absence is explicit and returns no raw binding: " + row.kind); await denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root))); check((await row.remove(row.ref, { allowMissing: true }, options(gate, row.root))).deleted, "A coordinator deleting-phase retry can admit exact absence: " + row.kind); });
    await writeFile(pendingPath, saved); await gated(gate => denied(row.remove(row.ref, { allowMissing: false }, options(gate, row.root)))); check((await readFile(pendingPath)).equals(saved), "Missing-main preflight does not delete a pending copy before the deleting phase: " + row.kind); await gated(async gate => { check((await row.remove(row.ref, { allowMissing: true }, options(gate, row.root))).deleted, "A deleting-phase retry cleans an authenticated pending-only tombstone: " + row.kind); });
    await writeFile(row.path, saved); const races = await gated(gate => Promise.allSettled([row.remove(row.ref, { allowMissing: false }, options(gate, row.root)), row.remove(row.ref, { allowMissing: false }, options(gate, row.root))])); check(races.filter(value => value.status === "fulfilled").length === 1 && races.filter(value => value.status === "rejected").length === 1, "Shared leaf gates serialize concurrent retirement without false absence receipts: " + row.kind);
    await writeFile(row.path, saved); let late!: Promise<unknown>; await gated(async gate => { late = row.remove(row.ref, { allowMissing: true }, options(gate, row.root)); void late.catch(() => undefined); }); await denied(late); check((await readFile(row.path)).equals(saved), "An operation escaping its parent gate cannot delete a retired file: " + row.kind);
    const displaced = join(temporary, "displaced-" + row.kind), aliasTarget = join(temporary, "alias-target-" + row.kind); await mkdir(aliasTarget); await rename(row.root, displaced); await symlink(aliasTarget, row.root, process.platform === "win32" ? "junction" : "dir");
    await gated(gate => denied(row.remove(row.ref, { allowMissing: true }, options(gate, row.root)))); check((await readdir(aliasTarget)).length === 0, "A reparse storage ancestor is rejected before writing or deleting any target: " + row.kind); await unlink(row.root); await rename(displaced, row.root);
  }
  check(!(await readdir(cacheRoot)).some(name => name.endsWith(".lock")) && !(await readdir(policyRoot)).some(name => name.endsWith(".lock")), "Opaque helpers release their exact leaf gates.");
  console.log(JSON.stringify({ ok: true, suite: "gmail-retired-storage", checks, opaqueRefsOnly: true, exactLivePurgeGates: true, activeDataPreserved: true, noProviderCalls: true }));
} finally { globalThis.fetch = fetchOriginal; assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + sep) && temporary.includes("pf-gmail-retired-")); await rm(temporary, { recursive: true, force: true }); }
async function lstatAbsent(path: string) { const { lstat } = await import("node:fs/promises"); return lstat(path); }
