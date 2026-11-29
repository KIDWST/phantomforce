/** Mailbox authority is narrower than ordinary business membership. All inputs
 * here are server-owned: authenticate and bind the request before creating an
 * authorizer. The policy must come from the private authoritative policy store,
 * never a browser payload, email address, display name or billing flag. */
import { z } from "zod";
import type { AccessSession } from "../access/session.js";
import { RETIRED_OCCASIONALLY_ODD_TENANT_ID } from "../business-workspaces/business-scope.js";
import type { GmailInboxBinding } from "./gmail-inbox-reader.js";
import type { GmailMailboxAuthorizationRequest, GmailMailboxPermit, GmailMailboxResource } from "./gmail-mailbox-cache.js";

const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
const tenant = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u).refine(value => value !== RETIRED_OCCASIONALLY_ODD_TENANT_ID);
const mailbox = z.string().max(254).regex(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/u);
const resourceSchema = z.object({ tenantId: tenant, connectionId: reference, principalId: z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/u), mailboxEmail: mailbox }).strict();
const epoch = z.string().min(16).max(180).regex(/^[A-Za-z0-9_-]+$/u);
const operationSchema = z.enum(["activate_epoch", "read", "sync", "triage", "purge"]);
const requestSchema = z.object({ actorId: reference, resource: resourceSchema, bindingRevision: reference, operation: operationSchema, epoch }).strict();
const delegateSchema = z.object({ userId: reference, permissions: z.array(z.enum(["read", "sync", "triage"])).min(1).max(3)
  .refine(values => new Set(values).size === values.length && values.includes("read")) }).strict();
const policySchema = z.object({ version: z.literal(1), resource: resourceSchema, bindingRevision: reference, epoch,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), state: z.enum(["active", "revoked"]),
  delegates: z.array(delegateSchema).max(100).refine(values => new Set(values.map(value => value.userId)).size === values.length),
}).strict();
export type GmailMailboxAccessPolicy = z.infer<typeof policySchema>;
export type GmailMailboxDelegate = z.infer<typeof delegateSchema>;
type AccessCode = "MAILBOX_ACCESS_REQUIRED" | "MAILBOX_POLICY_INVALID" | "MAILBOX_POLICY_CONFLICT" | "MAILBOX_DELEGATION_INVALID";
export class GmailMailboxAccessError extends Error {
  constructor(public readonly code: AccessCode, public readonly statusCode = 403) {
    super({ MAILBOX_ACCESS_REQUIRED: "Current mailbox access is required.", MAILBOX_POLICY_INVALID: "Mailbox access policy needs administrator review.",
      MAILBOX_POLICY_CONFLICT: "Mailbox access changed. Refresh before retrying.", MAILBOX_DELEGATION_INVALID: "Choose current workspace members and explicit mailbox permissions." }[code]);
    this.name = "GmailMailboxAccessError";
  }
}
function fail(code: AccessCode = "MAILBOX_ACCESS_REQUIRED", status = 403): never { throw new GmailMailboxAccessError(code, status); }
function resourceEqual(left: GmailMailboxResource, right: GmailMailboxResource) {
  return left.tenantId === right.tenantId && left.connectionId === right.connectionId && left.principalId === right.principalId && left.mailboxEmail === right.mailboxEmail;
}
function policy(input: unknown): GmailMailboxAccessPolicy {
  const result = policySchema.safeParse(input); if (!result.success) fail("MAILBOX_POLICY_INVALID", 503); return result.data;
}
/** Private policy stores use this before encryption and after authentication. */
export const validateGmailMailboxAccessPolicy = (input: unknown) => policy(input);
function request(input: unknown): GmailMailboxAuthorizationRequest {
  const result = requestSchema.safeParse(input); if (!result.success) fail(); return result.data;
}
/** The current DB-backed login and an exact membership are required even for a
 * platform owner. A platform-management flag is not a tenant mailbox grant. */
function actor(session: AccessSession | undefined, tenantId: string) {
  if (!tenant.safeParse(tenantId).success || !session || !reference.safeParse(session.userId).success || typeof session.authSessionId !== "string"
    || !/^[\x21-\x7e]{16,180}$/u.test(session.authSessionId) || session.id !== "db:" + session.authSessionId
    || session.businessTenantId !== tenantId || session.orgId !== tenantId || !Array.isArray(session.memberships)) fail();
  const memberships = session.memberships.filter(value => value && value.orgId === tenantId);
  if (memberships.length !== 1 || !["owner", "admin", "member", "client"].includes(memberships[0].role)) fail();
  return { id: session.userId!, authSessionId: session.authSessionId, role: memberships[0].role };
}
function manager(session: AccessSession, tenantId: string) {
  const current = actor(session, tenantId); if (current.role !== "owner" && current.role !== "admin") fail(); return current;
}
/** Pure evaluator. Production uses the fresh-session authorizer below so a
 * cached AccessSession or policy does not preserve revoked access. */
export function authorizeGmailMailboxAccess(session: AccessSession | undefined, rawPolicy: unknown, rawRequest: unknown): GmailMailboxPermit {
  const value = request(rawRequest), current = actor(session, value.resource.tenantId), saved = policy(rawPolicy);
  if (value.actorId !== current.id || !resourceEqual(saved.resource, value.resource) || saved.bindingRevision !== value.bindingRevision || saved.epoch !== value.epoch) fail();
  const manages = current.role === "owner" || current.role === "admin";
  if (value.operation === "activate_epoch" || value.operation === "purge") { if (!manages) fail(); }
  else {
    if (saved.state !== "active") fail();
    const delegate = saved.delegates.find(row => row.userId === current.id);
    if (!manages && (!delegate?.permissions.includes("read") || !delegate.permissions.includes(value.operation))) fail();
  }
  return Object.freeze({ ...value, resource: Object.freeze({ ...value.resource }), policyRevision: String(saved.revision) });
}
/** Called only after provider identity/resource verification and lifecycle
 * authorization. Creating a policy never authorizes a provider or reopens a
 * revoked Google project grant by itself. */
export function createGmailMailboxAccessPolicy(session: AccessSession, binding: GmailInboxBinding, input: { epoch: string }): GmailMailboxAccessPolicy {
  const { revision, ...resource } = binding; manager(session, resource.tenantId);
  return policy({ version: 1, resource, bindingRevision: revision, epoch: input.epoch, revision: 1, state: "active", delegates: [] });
}
/** This prepares a replacement. The private registry must CAS the old policy
 * revision under the project/resource gate before persisting the result. */
export function replaceGmailMailboxDelegates(session: AccessSession, rawPolicy: unknown, input: unknown,
  authority: { currentMemberUserIds: string[] }): GmailMailboxAccessPolicy {
  const saved = policy(rawPolicy), current = manager(session, saved.resource.tenantId);
  const update = z.object({ expectedRevision: z.number().int().positive(), delegates: z.array(delegateSchema).max(100)
    .refine(values => new Set(values.map(value => value.userId)).size === values.length) }).strict().safeParse(input);
  const members = z.array(reference).max(10000).refine(values => new Set(values).size === values.length).safeParse(authority?.currentMemberUserIds);
  if (!update.success || !members.success || !members.data.includes(current.id) || update.data.delegates.some(value => !members.data.includes(value.userId))) fail("MAILBOX_DELEGATION_INVALID", 400);
  if (saved.revision !== update.data.expectedRevision || saved.revision >= Number.MAX_SAFE_INTEGER) fail("MAILBOX_POLICY_CONFLICT", 409);
  return policy({ ...saved, delegates: update.data.delegates, revision: saved.revision + 1 });
}
type AuthorizerServices = {
  /** Bypass membership/session caches; revalidate expiry, revocation and user ID. */
  loadCurrentSession: (authSessionId: string) => Promise<AccessSession | undefined>;
  /** Read the authoritative encrypted ACL under the caller's live parent gate;
   * do not reacquire project/resource locks from this callback. */
  loadPolicy: (resource: GmailMailboxResource, bindingRevision: string, epoch: string) => Promise<unknown>;
  /** Assert the coordinator's live, exact project/resource/epoch capability. */
  assertLifecycle: (value: GmailMailboxAuthorizationRequest) => void;
};
/** Construct per authenticated, business-bound request. Cache calls this before
 * decrypting/returning content and while holding its mutation gate. It never
 * grants access from a browser's role, actor ID or policy assertion. */
export function createGmailMailboxAuthorizer(session: AccessSession, services: AuthorizerServices) {
  const tenantId = session.businessTenantId, initial = actor(session, tenantId || "");
  const loadCurrentSession = services.loadCurrentSession, loadPolicy = services.loadPolicy, assertLifecycle = services.assertLifecycle;
  if (typeof loadCurrentSession !== "function" || typeof loadPolicy !== "function" || typeof assertLifecycle !== "function") fail("MAILBOX_POLICY_INVALID", 503);
  function lifecycle(value: GmailMailboxAuthorizationRequest) {
    // A live WeakMap gate assertion is synchronous and side-effect-free. Never
    // let an asynchronous hook suspend after the final membership reload.
    const result: unknown = assertLifecycle(structuredClone(value));
    if (result && typeof (result as { then?: unknown }).then === "function") {
      void Promise.resolve(result).catch(() => undefined);
      fail("MAILBOX_POLICY_INVALID", 503);
    }
  }
  async function freshSession() {
    const fresh = await loadCurrentSession(initial.authSessionId);
    if (!fresh || fresh.userId !== initial.id || fresh.authSessionId !== initial.authSessionId || fresh.id !== "db:" + initial.authSessionId) fail();
    // Rebind the original validated request selector only after reloading its
    // exact membership. Global active-org selection is not an extra permission.
    const scoped = { ...fresh, memberships: fresh.memberships?.map(value => ({ ...value })), businessTenantId: tenantId, orgId: tenantId };
    actor(scoped, tenantId!);
    return scoped;
  }
  return async (rawRequest: GmailMailboxAuthorizationRequest): Promise<GmailMailboxPermit> => {
    const value = request(rawRequest);
    if (value.actorId !== initial.id || value.resource.tenantId !== tenantId) fail();
    try {
      lifecycle(value);
      await freshSession(); // Denied members cannot inspect even encrypted ACLs.
      const saved = policy(await loadPolicy({ ...value.resource }, value.bindingRevision, value.epoch));
      lifecycle(value);
      const current = await freshSession();
      lifecycle(value);
      return authorizeGmailMailboxAccess(current, saved, value);
    } catch (error) {
      if (error instanceof GmailMailboxAccessError) throw error;
      // Never forward policy storage paths, provider text or raw diagnostics.
      fail();
    }
  };
}

/** Read-only adapter for the services.loadCurrentSession hook. The caller has
 * already authenticated this login; a raw session-row ID is not a credential.
 * Avoid the ordinary 15-second session cache and billing/entitlement lookups.
 * No email address, password material or Google credential is selected. */
export async function loadCurrentGmailMailboxSession(authSessionId: string): Promise<AccessSession | undefined> {
  if (!/^[\x21-\x7e]{16,180}$/u.test(authSessionId)) fail();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = (async () => {
      const { prisma } = await import("../access/prisma-runtime.js");
      if (!prisma) fail("MAILBOX_POLICY_INVALID", 503);
      const row = await prisma.authSession.findUnique({ where: { id: authSessionId }, select: {
        id: true, userId: true, expiresAt: true, revokedAt: true, activeOrgId: true,
        user: { select: { memberships: { where: { orgId: { not: RETIRED_OCCASIONALLY_ODD_TENANT_ID } }, select: { orgId: true, role: true, org: { select: { name: true } } } } } },
      } });
      if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return undefined;
      return { id: "db:" + row.id, label: "Authenticated mailbox request", role: "client" as const, canManageAccess: false,
        userId: row.userId, authSessionId: row.id, orgId: row.activeOrgId,
        memberships: row.user.memberships.map(value => ({ orgId: value.orgId, orgName: value.org.name, role: value.role })) };
    })();
    return await Promise.race([query, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GmailMailboxAccessError("MAILBOX_POLICY_INVALID", 503)), 3000);
    })]);
  } catch (error) {
    if (error instanceof GmailMailboxAccessError) throw error;
    fail("MAILBOX_POLICY_INVALID", 503);
  } finally { if (timer) clearTimeout(timer); }
}

/** Server-worker service only. A live execution capability and the encrypted
 * connection approval identify this user; a browser-supplied user ID is not an
 * authorization. No human login is borrowed for recurring read-only sync. */
export async function loadCurrentGmailMailboxApprover(userId: string, tenantId: string) {
  if (!reference.safeParse(userId).success || !tenant.safeParse(tenantId).success) fail();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = (async () => {
      const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) fail("MAILBOX_POLICY_INVALID", 503);
      const current = await prisma.user.findUnique({ where: { id: userId }, select: { id: true,
        memberships: { where: { orgId: tenantId }, select: { orgId: true, role: true } } } });
      if (!current || current.memberships.length !== 1 || !["owner", "admin"].includes(current.memberships[0].role)) return undefined;
      return Object.freeze({ userId: current.id, tenantId: current.memberships[0].orgId, role: current.memberships[0].role as "owner" | "admin" });
    })();
    return await Promise.race([query, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GmailMailboxAccessError("MAILBOX_POLICY_INVALID", 503)), 3000);
    })]);
  } catch (error) { if (error instanceof GmailMailboxAccessError) throw error; fail("MAILBOX_POLICY_INVALID", 503); }
  finally { if (timer) clearTimeout(timer); }
}
