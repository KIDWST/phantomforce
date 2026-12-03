import type { AccessSession } from "../access/session.js";
import { getPaywallDecision } from "../access/paywall.js";
import { loadCurrentGmailMailboxSession } from "../connectors/gmail-mailbox-access.js";
import { definitionFailure as fail, exactDefinitionTenant } from "../customization/definition-gate.js";
import type { CustomRecordStoreOptions } from "./custom-records-store.js";

export type CustomRecordRequestActor = { tenantId: string; userId: string; authSessionId: string };
export type CustomRecordAccessOptions = {
  loadCurrentSession?: typeof loadCurrentGmailMailboxSession;
  canWrite?: (session: AccessSession, tenantId: string) => boolean | Promise<boolean>;
};

/** Shared current-account authority for Records and its aggregate Analytics
 * view. Published object permissions remain the record store's responsibility. */
export function createCustomRecordAuthority(raw: CustomRecordRequestActor, options: CustomRecordAccessOptions = {}): CustomRecordStoreOptions["authorize"] {
  const actor = Object.freeze({ ...raw }), load = options.loadCurrentSession || loadCurrentGmailMailboxSession,
    canWrite = options.canWrite || ((session: AccessSession) => getPaywallDecision(session).canWrite);
  if (!exactDefinitionTenant(actor.tenantId) || actor.tenantId === "occasionally-odd" || !actor.userId || !actor.authSessionId) fail("CUSTOM_RECORDS_AUTHORITY", 403);
  return async (_objectId, action) => {
    const initial = await load(actor.authSessionId);
    if (!initial || initial.id !== "db:" + actor.authSessionId || initial.userId !== actor.userId || initial.authSessionId !== actor.authSessionId) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    const writable = await canWrite({ ...initial, businessTenantId: actor.tenantId, orgId: actor.tenantId, clientId: actor.tenantId }, actor.tenantId);
    const fresh = await load(actor.authSessionId), memberships = fresh?.memberships?.filter(row => row.orgId === actor.tenantId) || [];
    if (!fresh || fresh.id !== "db:" + actor.authSessionId || fresh.authSessionId !== actor.authSessionId || fresh.userId !== actor.userId || memberships.length !== 1
      || !["owner", "admin", "manager", "member", "client"].includes(memberships[0].role)) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    if (action !== "view" && (!["owner", "admin"].includes(memberships[0].role) || writable !== true)) fail("CUSTOM_RECORDS_AUTHORITY", 403);
    return { actorId: actor.userId, sessionId: actor.authSessionId, role: memberships[0].role as "owner" | "admin" | "manager" | "member" | "client", canWrite: writable === true };
  };
}
