import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { connectGoogleGrant as rawConnect, disconnectGoogleGrantBinding as rawDisconnect, getGoogleGrantStatus as rawStatus, googleGrantBindingId, googleGrantCredentialId,
  googleGrantDocumentPath, googleGrantRevokeGroupId, listGoogleGrantInventory as rawInventory, loadGoogleGrantTokens as rawLoad, refreshGoogleGrantTokens as rawRefresh,
  closeGoogleGrantInventory, sweepGoogleGrantInventoryCursors, GOOGLE_GRANT_INVENTORY_IDLE_TTL_MS,
  type GoogleGrantBinding, type GoogleGrantIdentity, type GoogleGrantVaultOptions } from "../src/connectors/google-grant-vault.js";
import { withGoogleProjectGate, issueGoogleGrantCapability, type GoogleGrantGateOperation } from "../src/connectors/google-grant-lifecycle-gate.js";

const identity: GoogleGrantIdentity = { projectId: "fixture-cloud-project", clientId: "fixture-client.apps.googleusercontent.com",
  principal: { issuer: "https://accounts.google.com", subject: "109876543210123456789" } };
const binding: GoogleGrantBinding = { tenantId: "hot-flash-docs", identity, resourceType: "gmail_mailbox", resourceId: identity.principal.subject };
const otherBinding: GoogleGrantBinding = { ...binding, tenantId: "gridiron-queens" };
const secret = "fixture-only-oauth-vault-secret-at-least-32-characters";
const env = { PHANTOMFORCE_OAUTH_VAULT_SECRET: secret, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "fixture-v1" };
const now = 1_795_980_000_000;
const tokens = { accessToken: "fixture-access-do-not-expose", refreshToken: "fixture-refresh-do-not-expose", expiresAt: new Date(now + 3600_000).toISOString(),
  scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"] };
const actor = "fixture-authorized-owner";
const mutation = { actor, expectedCredentialRevision: 0, expectedBindingRevision: 0 };
async function fixtureGate<T>(binding: GoogleGrantBinding, operation: GoogleGrantGateOperation, options: GoogleGrantVaultOptions, work: (options: GoogleGrantVaultOptions) => Promise<T>) {
  binding = { tenantId: binding.tenantId, identity: binding.identity, resourceType: binding.resourceType, resourceId: binding.resourceId };
  const root = dirname(googleGrantDocumentPath(binding.identity, options));
  return withGoogleProjectGate({ root: join(root, ".fixture-project-gates"), projectId: binding.identity.projectId }, async handle => work({ ...options, lifecycleRoot: join(root, ".fixture-project-gates"),
    capability: issueGoogleGrantCapability(handle, { groupId: operation === "inventory" ? "project" : googleGrantRevokeGroupId(binding.identity), epoch: 1,
      operation, resourceId: operation === "inventory" ? "inventory" : googleGrantBindingId(binding), storageRoot: root }) }));
}
const getGoogleGrantStatus = (binding: GoogleGrantBinding, options: GoogleGrantVaultOptions = {}) => fixtureGate(binding, "status", options, rawOptions => rawStatus(binding, rawOptions));
const loadGoogleGrantTokens = (...args: Parameters<typeof rawLoad>) => fixtureGate(args[0], "load", args[2] || {}, rawOptions => rawLoad(args[0], args[1], rawOptions));
const connectGoogleGrant = (...args: Parameters<typeof rawConnect>) => fixtureGate(args[0], "connect", args[2], rawOptions => rawConnect(args[0], args[1], { ...args[2], ...rawOptions }));
const refreshGoogleGrantTokens = (...args: Parameters<typeof rawRefresh>) => fixtureGate(args[0], "refresh", args[2], rawOptions => rawRefresh(args[0], args[1], { ...args[2], ...rawOptions }));
const disconnectGoogleGrantBinding = (...args: Parameters<typeof rawDisconnect>) => fixtureGate(args[0], "detach", args[1], rawOptions => rawDisconnect(args[0], { ...args[1], ...rawOptions }));
const listGoogleGrantInventory = (options: Parameters<typeof rawInventory>[0]) => {
  if (!options || typeof options !== "object" || Array.isArray(options)) return rawInventory(options);
  const hasMaintenance = Object.hasOwn(options, "internalMaintenance"), hasTenants = Object.hasOwn(options, "authorizedTenantIds");
  if (hasMaintenance === hasTenants || (hasMaintenance && options.internalMaintenance !== true) || (hasTenants && (!Array.isArray(options.authorizedTenantIds) || options.authorizedTenantIds.length === 0))) return rawInventory(options);
  if (hasTenants && (new Set(options.authorizedTenantIds).size !== options.authorizedTenantIds!.length || !options.authorizedTenantIds!.every(value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(value)))) return rawInventory(options);
  return fixtureGate(binding, "inventory", options, rawOptions => rawInventory({ ...options, ...rawOptions, projectId: identity.projectId }));
};
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function equals(actual: unknown, expected: unknown, message: string) { assert.deepEqual(actual, expected, message); checks++; }
async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    const value = error as { code?: string; message?: string };
    return value.code === code && ![secret, tokens.accessToken, tokens.refreshToken].some(token => value.message?.includes(token));
  }); checks++;
}
function throws(work: () => unknown, code = "GOOGLE_GRANT_INPUT_INVALID") {
  assert.throws(work, error => (error as { code?: string }).code === code); checks++;
}
async function child(root: string) {
  return new Promise<string>((resolveChild, reject) => {
    const processChild = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--refresh-fixture", root], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    processChild.stdout.on("data", chunk => { output += chunk; }); processChild.stderr.on("data", chunk => { errors += chunk; });
    processChild.on("error", reject);
    processChild.on("exit", code => code === 0 ? resolveChild(output.trim()) : reject(new Error("Fixture child failed: " + errors.slice(0, 500))));
  });
}
async function behindHeldLock<T>(options: GoogleGrantVaultOptions, start: () => Promise<T>, alterCaller: () => void) {
  const lock = googleGrantDocumentPath(identity, options) + ".lock";
  await writeFile(lock, "fixture-held-lock", { flag: "wx" });
  let pending: Promise<T> | undefined;
  try {
    pending = start(); void pending.catch(() => undefined);
    await delay(40); alterCaller();
  } finally { await unlink(lock); }
  return pending!;
}

if (process.argv[2] === "--refresh-fixture") {
  try {
    await refreshGoogleGrantTokens(binding, { accessToken: "fixture-child-refreshed", expiresAt: tokens.expiresAt },
      { root: process.argv[3], env, now: () => now, actor, expectedCredentialRevision: 1, expectedBindingRevision: 1 });
    process.stdout.write("updated");
  } catch (error) { if ((error as { code?: string }).code === "GOOGLE_GRANT_CONFLICT") process.stdout.write("conflict"); else throw error; }
} else {
  const root = await mkdtemp(join(tmpdir(), "phantomforce-google-grant-"));
  const options: GoogleGrantVaultOptions = { root, env, now: () => now };
  const path = googleGrantDocumentPath(identity, options);
  try {
    for (const badEnv of [{}, { PHANTOMFORCE_OAUTH_VAULT_SECRET: "short" }, { PHANTOMFORCE_OAUTH_VAULT_SECRET: " " + secret },
      { PHANTOMFORCE_OAUTH_VAULT_SECRET: secret + "\n" }, { PHANTOMFORCE_OAUTH_VAULT_SECRET: secret + "\ninside" },
      { PHANTOMFORCE_OAUTH_VAULT_SECRET: "x".repeat(4097) }, { SESSION_SECRET: secret, PHANTOMFORCE_AI_VAULT_SECRET: secret, GOOGLE_ACCESS_TOKEN: "fixture-global-token" }]) {
      await rejects(getGoogleGrantStatus(binding, { ...options, env: badEnv }), "GOOGLE_GRANT_ENCRYPTION_REQUIRED");
    }
    equals((await readdir(root)).filter(name => name.endsWith(".json")).length, 0, "Missing dedicated key writes no credential files");
    await rejects(rawStatus(binding, options), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    await rejects(rawLoad(binding, "gmail.readonly", options), "GOOGLE_LIFECYCLE_GATE_REQUIRED");
    const initial = await getGoogleGrantStatus(binding, options);
    equals([initial.state, initial.credentialRevision, initial.bindingRevision], ["not_connected", 0, 0], "Absent credential is explicitly unavailable");
    const first = await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...options, ...mutation });
    equals([first.state, first.credentialRevision, first.bindingRevision], ["stored", 1, 1], "Explicit credential and binding start at revision one");
    equals(first.availableCapabilities, ["gmail.readonly"], "Only granted read capability becomes available");
    check(!first.providerAuthorizationVerifiedByVault && !first.providerCalled && !first.secretReturned && !("readReady" in first) && !("sendReady" in first), "Vault status makes no live authorization or transport claims");
    check(!JSON.stringify(first).includes(tokens.accessToken) && !JSON.stringify(first).includes(tokens.refreshToken), "Status contains no actual synthetic credential values");
    check(!("accessToken" in first) && !("refreshToken" in first) && !("scopes" in first), "Status never exposes raw token/scope bundle");
    const encrypted = await readFile(path, "utf8");
    for (const privateValue of [tokens.accessToken, tokens.refreshToken, identity.projectId, identity.clientId, identity.principal.subject, binding.tenantId, actor, tokens.scopes[2]]) {
      check(!encrypted.includes(privateValue), "Token, identity, binding and provenance fields are encrypted at rest");
    }
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", options)).accessToken, tokens.accessToken, "Trusted transport gets its exact binding token");
    await rejects(loadGoogleGrantTokens(otherBinding, "gmail.readonly", options), "GOOGLE_GRANT_NOT_AUTHORIZED");
    equals((await getGoogleGrantStatus(otherBinding, options)).state, "not_connected", "Matching principal never auto-connects another brand");
    await rejects(loadGoogleGrantTokens(binding, "youtube.readonly", options), "GOOGLE_GRANT_NOT_AUTHORIZED");
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", { ...options, now: () => now + 3600_000 })).requiresRefresh, true, "Expired access token requires refresh rather than claiming fresh access");

    const second = await connectGoogleGrant({ ...otherBinding, capabilities: ["gmail.readonly"] },
      { accessToken: "fixture-second-brand-access", expiresAt: tokens.expiresAt, scopes: tokens.scopes },
      { ...options, actor, expectedCredentialRevision: 1, expectedBindingRevision: 0 });
    equals([second.credentialRevision, second.bindingRevision], [2, 1], "Second brand is an explicit separate binding");
    equals((await loadGoogleGrantTokens(otherBinding, "gmail.readonly", options)).refreshToken, tokens.refreshToken, "Omitted provider refresh token preserves only the exact CAS credential");
    equals((await getGoogleGrantStatus(binding, options)).bindingRevision, 1, "Binding another brand preserves the original binding revision");
    await rejects(connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...options, ...mutation }), "GOOGLE_GRANT_CONFLICT");
    const refreshed = await refreshGoogleGrantTokens(binding, { accessToken: "fixture-refreshed-access", refreshToken: undefined, expiresAt: tokens.expiresAt },
      { ...options, actor, expectedCredentialRevision: 2, expectedBindingRevision: 1 });
    equals(refreshed.credentialRevision, 3, "Refresh advances the shared credential revision");
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", options)).refreshToken, tokens.refreshToken, "Undefined refresh token cannot erase a saved refresh token");
    await refreshGoogleGrantTokens(binding, { accessToken: "fixture-narrowed-access", refreshToken: "fixture-rotated-refresh", expiresAt: tokens.expiresAt, scopes: ["openid"] },
      { ...options, actor, expectedCredentialRevision: 3, expectedBindingRevision: 1 });
    equals((await getGoogleGrantStatus(otherBinding, options)).availableCapabilities, [], "Scope narrowing affects all bindings without inventing authorization");
    await rejects(loadGoogleGrantTokens(binding, "gmail.readonly", options), "GOOGLE_GRANT_NOT_AUTHORIZED");
    await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, { ...tokens, refreshToken: null },
      { ...options, actor, expectedCredentialRevision: 4, expectedBindingRevision: 1 });
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", options)).refreshToken, null, "Explicit null during connect clears refresh token");
    const races = await Promise.allSettled(Array.from({ length: 5 }, () => refreshGoogleGrantTokens(binding,
      { accessToken: "fixture-concurrent-refresh", expiresAt: tokens.expiresAt }, { ...options, actor, expectedCredentialRevision: 5, expectedBindingRevision: 2 })));
    equals(races.filter(result => result.status === "fulfilled").length, 1, "Concurrent refresh permits exactly one revision winner");
    check(races.filter(result => result.status === "rejected").every(result => result.status === "rejected" && result.reason.code === "GOOGLE_GRANT_CONFLICT"), "Losing refreshes fail with optimistic conflicts");
    equals((await readdir(root)).filter(name => /\.lock$|\.tmp$/u.test(name)), [], "Completed writes leave no lock or temporary file");

    for (const changed of [
      { ...identity, clientId: "different-client.apps.googleusercontent.com" },
      { ...identity, projectId: "different-project" },
      { ...identity, principal: { ...identity.principal, subject: "209876543210123456789" } },
    ]) {
      check(googleGrantCredentialId(changed) !== googleGrantCredentialId(identity), "Credential identity includes client, project and verified principal");
      const changedBinding: GoogleGrantBinding = { ...binding, identity: changed, resourceId: changed.principal.subject };
      await connectGoogleGrant({ ...changedBinding, capabilities: ["gmail.readonly"] }, { accessToken: "fixture-other-access", expiresAt: tokens.expiresAt, scopes: tokens.scopes },
        { ...options, ...mutation });
      equals((await loadGoogleGrantTokens(changedBinding, "gmail.readonly", options)).refreshToken, null, "Other client/project/principal never inherits a refresh token");
    }
    equals(googleGrantRevokeGroupId({ ...identity, clientId: "different-client.apps.googleusercontent.com" }), googleGrantRevokeGroupId(identity), "Project revoke grouping spans clients");
    check(googleGrantRevokeGroupId({ ...identity, projectId: "different-project" }) !== googleGrantRevokeGroupId(identity), "Revocation group does not cross Cloud projects");
    check(googleGrantBindingId(otherBinding) !== googleGrantBindingId(binding), "Workspace is part of exact binding identity");
    check(googleGrantCredentialId({ ...identity, projectId: "Fixture-cloud-project" }) !== googleGrantCredentialId(identity), "Labels preserve case without alias normalization");
    for (const invalid of [
      { ...identity, projectId: " fixture-project" }, { ...identity, projectId: "../fixture-project" },
      { ...identity, clientId: identity.clientId + " " }, { ...identity, principal: { issuer: "accounts.google.com", subject: identity.principal.subject } },
      { ...identity, principal: { ...identity.principal, subject: "person@example.test" } }, { ...identity, extra: true },
    ]) throws(() => googleGrantCredentialId(invalid as GoogleGrantIdentity));
    throws(() => googleGrantBindingId({ ...binding, tenantId: "../hot-flash-docs" }));
    throws(() => googleGrantBindingId({ ...binding, resourceId: "other-mailbox" }));
    throws(() => googleGrantBindingId({ ...binding, resourceType: "youtube_channel", resourceId: "arbitrary-channel" }));
    await rejects(connectGoogleGrant({ ...binding, capabilities: ["youtube.readonly"] }, tokens, { ...options, actor, expectedCredentialRevision: 6, expectedBindingRevision: 2 }), "GOOGLE_GRANT_CAPABILITY_REQUIRED");
    await rejects(refreshGoogleGrantTokens(binding, { ...tokens, unexpected: true }, { ...options, actor, expectedCredentialRevision: 6, expectedBindingRevision: 2 }), "GOOGLE_GRANT_INPUT_INVALID");
    await rejects(getGoogleGrantStatus({ ...binding, unexpected: true } as GoogleGrantBinding, options), "GOOGLE_GRANT_INPUT_INVALID");

    const valid = await readFile(path, "utf8"), envelope = JSON.parse(valid);
    await rejects(getGoogleGrantStatus(binding, { ...options, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_SECRET: secret + "different" } }), "GOOGLE_GRANT_STORAGE_INVALID");
    await rejects(getGoogleGrantStatus(binding, { ...options, env: { ...env, PHANTOMFORCE_OAUTH_VAULT_KEY_ID: "other-key-id" } }), "GOOGLE_GRANT_STORAGE_INVALID");
    for (const altered of [ { ...envelope, documentRevision: envelope.documentRevision + 1 }, { ...envelope, tag: Buffer.alloc(16).toString("base64") },
      { ...envelope, ciphertext: Buffer.alloc(20).toString("base64") }, { ...envelope, extra: "unexpected" } ]) {
      const serialized = JSON.stringify(altered); await writeFile(path, serialized);
      await rejects(getGoogleGrantStatus(binding, options), "GOOGLE_GRANT_STORAGE_INVALID");
      await rejects(refreshGoogleGrantTokens(binding, { accessToken: "fixture-no-reset", expiresAt: tokens.expiresAt },
        { ...options, actor, expectedCredentialRevision: 6, expectedBindingRevision: 2 }), "GOOGLE_GRANT_STORAGE_INVALID");
      equals(await readFile(path, "utf8"), serialized, "Tampered data is preserved and never silently reset");
    }
    await writeFile(path, valid);
    const copyIdentity = { ...identity, projectId: "copy-target-project" }, copyPath = googleGrantDocumentPath(copyIdentity, options);
    await writeFile(copyPath, valid);
    await rejects(getGoogleGrantStatus({ ...binding, identity: copyIdentity }, options), "GOOGLE_GRANT_STORAGE_INVALID");

    const detached = await disconnectGoogleGrantBinding(otherBinding, { ...options, actor, expectedBindingRevision: 1 });
    equals([detached.state, detached.bindingRevision, detached.providerRevoked], ["not_connected", 2, false], "Local detach advances its binding without pretending provider revoke");
    equals((await getGoogleGrantStatus(binding, options)).state, "stored", "Other explicit brand binding remains intact");
    const last = await disconnectGoogleGrantBinding(binding, { ...options, actor, expectedBindingRevision: 2 });
    equals([last.state, last.credentialRevision, last.bindingRevision], ["not_connected", 7, 3], "Last detach erases credential but retains revision tombstones");
    await rejects(loadGoogleGrantTokens(binding, "gmail.readonly", options), "GOOGLE_GRANT_NOT_AUTHORIZED");
    await rejects(refreshGoogleGrantTokens(binding, { accessToken: "fixture-stale-resurrection", expiresAt: tokens.expiresAt },
      { ...options, actor, expectedCredentialRevision: 6, expectedBindingRevision: 2 }), "GOOGLE_GRANT_CONFLICT");
    await rejects(connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...options, ...mutation }), "GOOGLE_GRANT_CONFLICT");
    const reconnected = await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, { accessToken: "fixture-reconnected-no-refresh", expiresAt: tokens.expiresAt, scopes: tokens.scopes },
      { ...options, actor, expectedCredentialRevision: 7, expectedBindingRevision: 3 });
    equals([reconnected.credentialRevision, reconnected.bindingRevision, reconnected.hasRefreshToken], [8, 4, false], "Explicit reconnect honors tombstones without resurrecting erased refresh token");

    for (let index = 0; index < 7; index++) {
      const rowIdentity = { ...identity, clientId: "inventory-client-" + index + ".apps.googleusercontent.com" };
      await connectGoogleGrant({ ...binding, tenantId: index % 2 ? "hot-flash-docs" : "gridiron-queens", identity: rowIdentity, capabilities: ["gmail.readonly"] }, tokens,
        { ...options, ...mutation });
    }
    const collected: Awaited<ReturnType<typeof listGoogleGrantInventory>>["items"] = []; let cursor: string | undefined, visited = 0, unavailable = 0;
    do {
      const batch = await listGoogleGrantInventory({ ...options, authorizedTenantIds: [binding.tenantId], limit: 2, cursor });
      check(batch.visited <= 2 && !batch.atomicProjectRevision, "Inventory work stays bounded and does not claim atomic project revocation");
      collected.push(...batch.items); visited += batch.visited; unavailable += batch.unavailable; cursor = batch.nextCursor || undefined;
    } while (cursor);
    equals(visited, (await readdir(root)).length, "Continuation visits later documents without starvation");
    equals(unavailable, 1, "Corrupt copied document is reported unavailable, never reset");
    equals(collected.length, 6, "Authorized inventory covers exact-project workspace bindings across all client batches");
    check(collected.every(row => row.bindings.every(item => item.tenantId === binding.tenantId)), "Inventory filters out other brand bindings");
    check(!JSON.stringify(collected).includes(tokens.accessToken) && !JSON.stringify(collected).includes(tokens.refreshToken) && !JSON.stringify(collected).includes("scopes"), "Inventory is secret-free metadata");
    const noScope = await listGoogleGrantInventory({ ...options, authorizedTenantIds: [], limit: 100 });
    equals(noScope, { items: [], visited: 0, unavailable: 0, truncated: false, nextCursor: null, atomicProjectRevision: false }, "Empty authority reveals no identities, counts, or cursor");
    equals(await listGoogleGrantInventory({ root: path, env: {}, authorizedTenantIds: [] }), noScope, "Empty authority does not inspect encryption configuration or attempt storage I/O");
    const partial = await listGoogleGrantInventory({ ...options, internalMaintenance: true, limit: 1 });
    const partialEntryCount = (await readdir(root)).length;
    check(Boolean(partial.nextCursor), "Bounded inventory exposes explicit continuation");
    await rejects(listGoogleGrantInventory({ ...options, internalMaintenance: true, root: join(root, "elsewhere"), cursor: partial.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    await rejects(listGoogleGrantInventory({ ...options, authorizedTenantIds: [binding.tenantId], cursor: partial.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    await rejects(listGoogleGrantInventory({ ...options, authorizedTenantIds: ["internal-maintenance"], cursor: partial.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    const sentinelTenant = await listGoogleGrantInventory({ ...options, authorizedTenantIds: ["internal-maintenance"], limit: 1 });
    check(Boolean(sentinelTenant.nextCursor), "A literal maintenance-like tenant label still has a tenant-scoped cursor");
    await rejects(listGoogleGrantInventory({ ...options, internalMaintenance: true, cursor: sentinelTenant.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    await closeGoogleGrantInventory(sentinelTenant.nextCursor!);
    await rejects(listGoogleGrantInventory({ ...options, internalMaintenance: true, cursor: "../../outside" }), "GOOGLE_GRANT_CURSOR_INVALID");
    const invalidScopes: unknown[] = [
      { internalMaintenance: "false" }, { internalMaintenance: "true" }, { internalMaintenance: 1 }, { internalMaintenance: {} }, { internalMaintenance: false },
      { internalMaintenance: undefined }, {}, { authorizedTenantIds: undefined }, { authorizedTenantIds: null }, { authorizedTenantIds: "hot-flash-docs" },
      { internalMaintenance: true, authorizedTenantIds: [] }, { internalMaintenance: false, authorizedTenantIds: [binding.tenantId] },
      { internalMaintenance: "false", authorizedTenantIds: [binding.tenantId] }, { internalMaintenance: true, authorizedTenantIds: undefined },
      { internalMaintenance: undefined, authorizedTenantIds: [binding.tenantId] }, { authorizedTenantIds: [binding.tenantId, binding.tenantId] },
    ];
    for (const invalidScope of invalidScopes) {
      const invalidOptions = { ...options, ...(invalidScope as object), cursor: partial.nextCursor! } as unknown as Parameters<typeof listGoogleGrantInventory>[0];
      await rejects(listGoogleGrantInventory(invalidOptions), "GOOGLE_GRANT_INPUT_INVALID");
      await rejects(listGoogleGrantInventory({ ...invalidOptions, env: {}, root: path }), "GOOGLE_GRANT_INPUT_INVALID");
    }
    await rejects(listGoogleGrantInventory(null as unknown as Parameters<typeof listGoogleGrantInventory>[0]), "GOOGLE_GRANT_INPUT_INVALID");
    equals(await listGoogleGrantInventory({ ...options, authorizedTenantIds: [], cursor: partial.nextCursor! }), noScope, "Empty authority cannot escalate or consume an existing maintenance cursor");
    const guardedContinuation = await listGoogleGrantInventory({ ...options, internalMaintenance: true, cursor: partial.nextCursor!, limit: 100 });
    equals(guardedContinuation.visited, partialEntryCount - partial.visited, "Invalid runtime scopes do not advance the authorized cursor");
    await closeGoogleGrantInventory(partial.nextCursor!);
    await rejects(listGoogleGrantInventory({ ...options, internalMaintenance: true, cursor: partial.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    const abandoned = await listGoogleGrantInventory({ ...options, internalMaintenance: true, limit: 1 });
    const swept = await sweepGoogleGrantInventoryCursors(Date.now() + GOOGLE_GRANT_INVENTORY_IDLE_TTL_MS + 1);
    check(swept.closed >= 1 && swept.remaining === 0, "Abandoned inventory handles expire and free capacity");
    await rejects(listGoogleGrantInventory({ ...options, internalMaintenance: true, cursor: abandoned.nextCursor! }), "GOOGLE_GRANT_CURSOR_INVALID");
    equals(await readFile(copyPath, "utf8"), valid, "Inventory failures preserve corrupt documents");

    const processRoot = join(root, "cross-process"), processOptions = { ...options, root: processRoot };
    await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...processOptions, ...mutation });
    const processResults = await Promise.all([child(processRoot), child(processRoot), child(processRoot)]);
    equals(processResults.filter(value => value === "updated").length, 1, "Independent processes produce one credential CAS winner");
    equals(processResults.filter(value => value === "conflict").length, 2, "Independent process losers see durable optimistic conflict");
    equals((await getGoogleGrantStatus(binding, processOptions)).credentialRevision, 2, "Cross-process writes preserve one durable revision");
    equals((await readdir(processRoot)).filter(name => /\.lock$|\.tmp$/u.test(name)), [], "Cross-process completion releases locks and temporary files");

    const queuedRoot = join(root, "queued-options"), redirectedRoot = join(root, "caller-redirect"), queuedBase = { ...options, root: queuedRoot };
    await mkdir(queuedRoot);
    const mutableConnect = { ...queuedBase, env: { ...env }, ...mutation, now: () => now };
    const queuedConnect = await behindHeldLock(queuedBase,
      () => connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, mutableConnect),
      () => {
        mutableConnect.expectedCredentialRevision = 999; mutableConnect.expectedBindingRevision = 999; mutableConnect.root = redirectedRoot;
        mutableConnect.env.PHANTOMFORCE_OAUTH_VAULT_SECRET = "fixture-mutated-secret-at-least-32-characters";
        mutableConnect.env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = "mutated-key"; mutableConnect.now = () => now + 7200_000; mutableConnect.actor = "altered-caller";
      });
    equals([queuedConnect.state, queuedConnect.credentialRevision, queuedConnect.bindingRevision, queuedConnect.updatedAt, queuedConnect.accessExpired],
      ["stored", 1, 1, new Date(now).toISOString(), false], "Queued connect retains its original revisions, root, encryption key and clock function");
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", queuedBase)).accessToken, tokens.accessToken, "Queued connect remains readable under only its original storage configuration");
    const mutableRefresh = { ...queuedBase, env: { ...env }, actor, expectedCredentialRevision: 1, expectedBindingRevision: 1, now: () => now };
    const queuedRefresh = await behindHeldLock(queuedBase,
      () => refreshGoogleGrantTokens(binding, { accessToken: "fixture-snapshot-refresh", expiresAt: tokens.expiresAt }, mutableRefresh),
      () => {
        mutableRefresh.expectedCredentialRevision = 999; mutableRefresh.expectedBindingRevision = 999; mutableRefresh.root = redirectedRoot;
        mutableRefresh.env.PHANTOMFORCE_OAUTH_VAULT_SECRET = "fixture-mutated-secret-at-least-32-characters";
        mutableRefresh.env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = "mutated-key"; mutableRefresh.now = () => now + 7200_000;
      });
    equals([queuedRefresh.credentialRevision, queuedRefresh.bindingRevision, queuedRefresh.accessExpired], [2, 1, false], "Queued refresh cannot be redirected or have its validated CAS changed in place");
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", queuedBase)).accessToken, "fixture-snapshot-refresh", "Queued refresh persists into the original vault only");
    const mutableDisconnect = { ...queuedBase, env: { ...env }, actor, expectedBindingRevision: 1, now: () => now };
    const queuedDisconnect = await behindHeldLock(queuedBase,
      () => disconnectGoogleGrantBinding(binding, mutableDisconnect),
      () => {
        mutableDisconnect.expectedBindingRevision = 999; mutableDisconnect.root = redirectedRoot;
        mutableDisconnect.env.PHANTOMFORCE_OAUTH_VAULT_SECRET = "fixture-mutated-secret-at-least-32-characters";
        mutableDisconnect.env.PHANTOMFORCE_OAUTH_VAULT_KEY_ID = "mutated-key"; mutableDisconnect.now = () => now + 7200_000;
      });
    equals([queuedDisconnect.state, queuedDisconnect.credentialRevision, queuedDisconnect.bindingRevision, queuedDisconnect.updatedAt],
      ["not_connected", 3, 2, new Date(now).toISOString()], "Queued disconnect uses the original binding revision and storage/clock boundary");
    await assert.rejects(readdir(redirectedRoot), (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"); checks++;
    const staleConnect = { ...queuedBase, ...mutation };
    await rejects(behindHeldLock(queuedBase,
      () => connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, staleConnect),
      () => { staleConnect.expectedCredentialRevision = 3; staleConnect.expectedBindingRevision = 2; }), "GOOGLE_GRANT_CONFLICT");
    equals((await getGoogleGrantStatus(binding, queuedBase)).state, "not_connected", "Changing stale expected revisions while queued cannot resurrect a detached grant");
    const contextRoot = join(root, "channel-contexts"), contextOptions = { ...options, root: contextRoot };
    const channelA = "UC" + "A".repeat(22), channelB = "UC" + "B".repeat(22);
    const identityA: GoogleGrantIdentity = { ...identity, authorizationContext: { kind: "youtube_channel", channelId: channelA } };
    const identityB: GoogleGrantIdentity = { ...identity, authorizationContext: { kind: "youtube_channel", channelId: channelB } };
    const contextBindingA: GoogleGrantBinding = { tenantId: "hot-flash-docs", identity: identityA, resourceType: "youtube_channel", resourceId: channelA };
    const contextBindingB: GoogleGrantBinding = { tenantId: "gridiron-queens", identity: identityB, resourceType: "youtube_channel", resourceId: channelB };
    const legacyId = "ggc_" + createHash("sha256").update(JSON.stringify(["google-credential-v1", identity.projectId, identity.clientId, identity.principal.issuer, identity.principal.subject])).digest("hex");
    equals(googleGrantCredentialId(identity), legacyId, "Optional channel contexts preserve every legacy credential ID");
    equals(new Set([legacyId, googleGrantCredentialId(identityA), googleGrantCredentialId(identityB)]).size, 3, "Gmail and two channel contexts have three independent credential bundles");
    equals([googleGrantRevokeGroupId(identityA), googleGrantRevokeGroupId(identityB)], [googleGrantRevokeGroupId(identity), googleGrantRevokeGroupId(identity)], "Project/principal revocation still spans every channel context");
    throws(() => googleGrantBindingId({ ...binding, identity: identityA }));
    throws(() => googleGrantBindingId({ ...contextBindingA, resourceId: channelB }));
    for (const authorizationContext of [null, { kind: "youtube_channel", channelId: "bad" }, { kind: "gmail_mailbox", channelId: channelA }, { kind: "youtube_channel", channelId: channelA, extra: true }]) {
      throws(() => googleGrantCredentialId({ ...identity, authorizationContext } as GoogleGrantIdentity));
    }
    const channelScopes = ["openid", "https://www.googleapis.com/auth/youtube.readonly"];
    await connectGoogleGrant({ ...binding, capabilities: ["gmail.readonly"] }, tokens, { ...contextOptions, ...mutation });
    await connectGoogleGrant({ ...contextBindingA, capabilities: ["youtube.readonly"] }, { accessToken: "fixture-channel-a-access", refreshToken: "fixture-channel-a-refresh", expiresAt: tokens.expiresAt, scopes: channelScopes }, { ...contextOptions, ...mutation });
    await connectGoogleGrant({ ...contextBindingB, capabilities: ["youtube.readonly"] }, { accessToken: "fixture-channel-b-access", expiresAt: tokens.expiresAt, scopes: channelScopes }, { ...contextOptions, ...mutation });
    equals((await loadGoogleGrantTokens(binding, "gmail.readonly", contextOptions)).accessToken, tokens.accessToken, "Adding channels under the same login/client cannot replace Gmail tokens");
    equals((await loadGoogleGrantTokens(contextBindingA, "youtube.readonly", contextOptions)).accessToken, "fixture-channel-a-access", "Connecting another channel preserves the first channel's access token");
    equals((await loadGoogleGrantTokens(contextBindingB, "youtube.readonly", contextOptions)).refreshToken, null, "An omitted channel refresh token cannot borrow another channel's refresh token");
    await refreshGoogleGrantTokens(contextBindingB, { accessToken: "fixture-channel-b-refreshed", refreshToken: "fixture-channel-b-refresh", expiresAt: tokens.expiresAt }, { ...contextOptions, actor, expectedCredentialRevision: 1, expectedBindingRevision: 1 });
    equals((await loadGoogleGrantTokens(contextBindingA, "youtube.readonly", contextOptions)).refreshToken, "fixture-channel-a-refresh", "Refreshing one channel preserves the other channel's refresh token");
    await disconnectGoogleGrantBinding(contextBindingB, { ...contextOptions, actor, expectedBindingRevision: 1 });
    equals((await getGoogleGrantStatus(contextBindingA, contextOptions)).state, "stored", "Local channel disconnect leaves another channel active");
    equals((await getGoogleGrantStatus(binding, contextOptions)).state, "stored", "Local channel disconnect leaves Gmail active");
    const channelCiphertext = await readFile(googleGrantDocumentPath(identityA, contextOptions), "utf8");
    check(!channelCiphertext.includes(channelA) && !channelCiphertext.includes("fixture-channel-a-refresh"), "Channel context and its tokens are encrypted at rest");
    console.log(`Google grant vault: ${checks} isolated checks passed (synthetic credentials; no provider calls).`);
  } finally {
    await sweepGoogleGrantInventoryCursors(Date.now() + GOOGLE_GRANT_INVENTORY_IDLE_TTL_MS + 1);
    const absolute = resolve(root), temporaryRoot = resolve(tmpdir()) + sep;
    assert.ok(absolute.startsWith(temporaryRoot) && absolute.includes("phantomforce-google-grant-"), "Fixture cleanup stays inside its exact temporary directory");
    await rm(absolute, { recursive: true, force: true });
  }
}
