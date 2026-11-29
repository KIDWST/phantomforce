import assert from "node:assert/strict";
import type { AccessSession } from "../src/access/session.js";
import { authorizeGmailMailboxAccess, createGmailMailboxAccessPolicy, createGmailMailboxAuthorizer,
  GmailMailboxAccessError, replaceGmailMailboxDelegates } from "../src/connectors/gmail-mailbox-access.js";
import type { GmailInboxBinding } from "../src/connectors/gmail-inbox-reader.js";
import type { GmailMailboxAuthorizationRequest, GmailMailboxOperation } from "../src/connectors/gmail-mailbox-cache.js";

const binding: GmailInboxBinding = { tenantId: "hot-flash-docs", connectionId: "fixture-mailbox-a", principalId: "fixture-principal-a",
  mailboxEmail: "brand@example.test", revision: "binding-revision-1" };
const epoch = "fixture-resource-epoch-1234567890";
function session(userId = "fixture-owner", role: "owner" | "admin" | "member" | "client" = "owner", tenantId = binding.tenantId): AccessSession {
  const authSessionId = "fixture-auth-session-" + userId;
  return { id: "db:" + authSessionId, label: "Fixture", role: "client", canManageAccess: false, userId, authSessionId,
    businessTenantId: tenantId, orgId: tenantId, orgRole: role, subscriptionActive: false,
    memberships: [{ orgId: tenantId, orgName: "Fixture brand", role }] };
}
const owner = session(), policy = createGmailMailboxAccessPolicy(owner, binding, { epoch });
const { revision, ...resource } = binding;
const request = (actorId = owner.userId!, operation: GmailMailboxOperation = "read"): GmailMailboxAuthorizationRequest => ({ actorId, resource: { ...resource }, bindingRevision: revision, operation, epoch });
let checks = 0;
function check(value: unknown, message: string) { assert.ok(value, message); checks++; }
function denies(work: () => unknown, code = "MAILBOX_ACCESS_REQUIRED") {
  assert.throws(work, (error: unknown) => error instanceof GmailMailboxAccessError && error.code === code && !error.message.includes(binding.mailboxEmail)); checks++;
}
async function deniesAsync(work: Promise<unknown>, code = "MAILBOX_ACCESS_REQUIRED") {
  await assert.rejects(work, (error: unknown) => error instanceof GmailMailboxAccessError && error.code === code && !error.message.includes(binding.mailboxEmail)); checks++;
}
for (const role of ["owner", "admin"] as const) {
  const current = session("fixture-" + role, role);
  for (const operation of ["activate_epoch", "read", "sync", "triage", "purge"] as const) {
    const permit = authorizeGmailMailboxAccess(current, policy, request(current.userId, operation));
    check(permit.actorId === current.userId && permit.operation === operation && permit.policyRevision === "1", "Exact workspace managers receive explicit operation permits without a paid-write flag");
  }
}
for (const role of ["member", "client"] as const) {
  const current = session("fixture-" + role, role);
  for (const operation of ["activate_epoch", "read", "sync", "triage", "purge"] as const) denies(() => authorizeGmailMailboxAccess(current, policy, request(current.userId, operation)));
}
const platformOnly = { ...session("platform-owner", "member"), role: "admin" as const, isSuperAdmin: true, canManageAccess: true,
  memberships: [{ orgId: "gridiron-queens", orgName: "Other fixture brand", role: "owner" as const }], orgRole: "owner" as const };
denies(() => authorizeGmailMailboxAccess(platformOnly, policy, request(platformOnly.userId)));
denies(() => authorizeGmailMailboxAccess({ ...owner, memberships: [] }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, businessTenantId: "gridiron-queens" }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, orgId: "gridiron-queens" }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, authSessionId: undefined }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, userId: undefined }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, id: "owner-admin", canManageAccess: true }, policy, request()));
denies(() => authorizeGmailMailboxAccess({ ...owner, memberships: [...owner.memberships!, ...owner.memberships!] }, policy, request()));
denies(() => createGmailMailboxAccessPolicy(session("retired-owner", "owner", "occasionally-odd"), { ...binding, tenantId: "occasionally-odd" }, { epoch }));
denies(() => authorizeGmailMailboxAccess(owner, policy, { ...request(), actorId: "someone-else" }));
for (const mismatch of [
  { ...request(), epoch: "other-resource-epoch-12345678" }, { ...request(), bindingRevision: "binding-revision-2" },
  { ...request(), resource: { ...resource, tenantId: "gridiron-queens" } }, { ...request(), resource: { ...resource, connectionId: "fixture-mailbox-b" } },
  { ...request(), resource: { ...resource, principalId: "fixture-principal-b" } }, { ...request(), resource: { ...resource, mailboxEmail: "other@example.test" } },
]) denies(() => authorizeGmailMailboxAccess(owner, policy, mismatch));
const revoked = { ...policy, state: "revoked" as const };
for (const operation of ["read", "sync", "triage"] as const) denies(() => authorizeGmailMailboxAccess(owner, revoked, request(owner.userId, operation)));
check(authorizeGmailMailboxAccess(owner, revoked, request(owner.userId, "purge")).operation === "purge", "An exact current manager may finish local cleanup without reopening reads");
const delegated = replaceGmailMailboxDelegates(owner, policy, { expectedRevision: 1, delegates: [
  { userId: "fixture-reader", permissions: ["read"] }, { userId: "fixture-triager", permissions: ["read", "triage"] },
  { userId: "fixture-sync", permissions: ["read", "sync"] },
] }, { currentMemberUserIds: [owner.userId!, "fixture-reader", "fixture-triager", "fixture-sync"] });
check(delegated.revision === 2 && policy.revision === 1 && policy.delegates.length === 0, "Delegation prepares an immutable revisioned replacement");
for (const [userId, allowed] of [["fixture-reader", ["read"]], ["fixture-triager", ["read", "triage"]], ["fixture-sync", ["read", "sync"]]] as const) {
  const current = session(userId, "member");
  for (const operation of ["activate_epoch", "read", "sync", "triage", "purge"] as const) {
    if ((allowed as readonly string[]).includes(operation)) check(authorizeGmailMailboxAccess(current, delegated, request(userId, operation)).policyRevision === "2", "Delegates receive only the explicitly approved mailbox operations");
    else denies(() => authorizeGmailMailboxAccess(current, delegated, request(userId, operation)));
  }
}
denies(() => authorizeGmailMailboxAccess({ ...session("fixture-reader", "member"), memberships: [] }, delegated, request("fixture-reader")));
check(authorizeGmailMailboxAccess(session("fixture-reader", "client"), delegated, request("fixture-reader")).operation === "read", "A current restricted member needs the same explicit mailbox delegation; its role alone grants nothing");
denies(() => replaceGmailMailboxDelegates(session("fixture-triager", "member"), delegated, { expectedRevision: 2, delegates: [] }, { currentMemberUserIds: ["fixture-triager"] }));
denies(() => replaceGmailMailboxDelegates(owner, delegated, { expectedRevision: 1, delegates: [] }, { currentMemberUserIds: [owner.userId!] }), "MAILBOX_POLICY_CONFLICT");
for (const delegates of [
  [{ userId: "outsider", permissions: ["read"] }], [{ userId: "fixture-reader", permissions: ["sync"] }],
  [{ userId: "fixture-reader", permissions: ["read", "purge"] }], [{ userId: "fixture-reader", permissions: ["read"], role: "owner" }],
  [{ userId: "fixture-reader", permissions: ["read", "read"] }],
  [{ userId: "fixture-reader", permissions: ["read"] }, { userId: "fixture-reader", permissions: ["read"] }],
]) denies(() => replaceGmailMailboxDelegates(owner, delegated, { expectedRevision: 2, delegates }, { currentMemberUserIds: [owner.userId!, "fixture-reader"] }), "MAILBOX_DELEGATION_INVALID");
denies(() => authorizeGmailMailboxAccess(owner, { ...delegated, delegates: [{ userId: "fixture-reader", permissions: ["sync"] }] }, request()), "MAILBOX_POLICY_INVALID");
const permit = authorizeGmailMailboxAccess(owner, policy, request());
check(Object.isFrozen(permit) && Object.isFrozen(permit.resource), "Returned permit and resource are immutable snapshots");
const longPrincipalBinding = { ...binding, principalId: "s".repeat(255) }, longPrincipalPolicy = createGmailMailboxAccessPolicy(owner, longPrincipalBinding, { epoch });
check(authorizeGmailMailboxAccess(owner, longPrincipalPolicy, { ...request(), resource: { ...resource, principalId: longPrincipalBinding.principalId } }).resource.principalId.length === 255, "Opaque Google subjects retain their verified length without aliasing or display-name inference");

let current: AccessSession | undefined = session("fixture-reader", "member"), currentPolicy = delegated, policyReads = 0, checksOfLifecycle = 0;
const authorizer = createGmailMailboxAuthorizer(session("fixture-reader", "member"), {
  loadCurrentSession: async () => current,
  loadPolicy: async () => { policyReads++; return currentPolicy; },
  assertLifecycle: () => { checksOfLifecycle++; },
});
check((await authorizer(request("fixture-reader"))).actorId === "fixture-reader" && policyReads === 1 && checksOfLifecycle === 3, "Fresh session, authoritative policy and synchronous lifecycle are checked before issuing a permit");
current = undefined;
await deniesAsync(authorizer(request("fixture-reader")));
check(policyReads === 1, "Revoked login cannot read even the private policy");
current = { ...session("fixture-reader", "member"), memberships: [] };
await deniesAsync(authorizer(request("fixture-reader")));
check(policyReads === 1, "Removed membership cannot load policy or private mailbox data");
current = session("fixture-reader", "member");
currentPolicy = replaceGmailMailboxDelegates(owner, delegated, { expectedRevision: 2, delegates: [] }, { currentMemberUserIds: [owner.userId!] });
await deniesAsync(authorizer(request("fixture-reader")));
currentPolicy = delegated;
current = { ...session("different-user", "member"), authSessionId: session("fixture-reader", "member").authSessionId, id: session("fixture-reader", "member").id };
await deniesAsync(authorizer(request("fixture-reader")));
current = session("fixture-reader", "member");
let freshReads = 0;
const revokedDuringPolicy = createGmailMailboxAuthorizer(current, { loadCurrentSession: async () => ++freshReads === 1 ? current : undefined,
  loadPolicy: async () => delegated, assertLifecycle: () => undefined });
await deniesAsync(revokedDuringPolicy(request("fixture-reader")));
const mutableRequest = request("fixture-reader"), mutableSession = session("fixture-reader", "member");
const stableAuthorizer = createGmailMailboxAuthorizer(mutableSession, { loadCurrentSession: async () => session("fixture-reader", "member"),
  loadPolicy: async () => { mutableRequest.resource.tenantId = "gridiron-queens"; mutableRequest.actorId = "other"; mutableSession.userId = "other"; return delegated; },
  assertLifecycle: value => { value.resource.mailboxEmail = "changed@example.test"; } });
const stable = await stableAuthorizer(mutableRequest);
check(stable.actorId === "fixture-reader" && stable.resource.tenantId === binding.tenantId && stable.resource.mailboxEmail === binding.mailboxEmail, "Caller mutation across awaits cannot change the authorized identity or mailbox");
const storageFailure = createGmailMailboxAuthorizer(session("fixture-reader", "member"), { loadCurrentSession: async () => session("fixture-reader", "member"),
  loadPolicy: async () => { throw new Error("fixture-private-storage-path-or-secret"); }, assertLifecycle: () => undefined });
await deniesAsync(storageFailure(request("fixture-reader")));
let gateOpen = true;
const expiredGate = createGmailMailboxAuthorizer(owner, { loadCurrentSession: async () => owner, loadPolicy: async () => { gateOpen = false; return policy; },
  assertLifecycle: () => { if (!gateOpen) throw new Error("fixture-stale-parent-gate"); } });
await deniesAsync(expiredGate(request()));
let lifecycleCalls = 0, currentAtFinalReload: AccessSession | undefined = owner;
const revokedBeforeFinalReload = createGmailMailboxAuthorizer(owner, { loadCurrentSession: async () => currentAtFinalReload,
  loadPolicy: async () => policy, assertLifecycle: () => { if (++lifecycleCalls === 2) currentAtFinalReload = undefined; } });
await deniesAsync(revokedBeforeFinalReload(request()));
const asynchronousHook = createGmailMailboxAuthorizer(owner, { loadCurrentSession: async () => owner, loadPolicy: async () => policy,
  assertLifecycle: async () => undefined });
await deniesAsync(asynchronousHook(request()), "MAILBOX_POLICY_INVALID");
console.log(`Gmail mailbox access: ${checks} checks passed (synthetic sessions and policies; no mailbox/provider calls).`);
