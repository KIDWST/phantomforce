/** Current login and exact workspace authority for the legacy provider family.
 * A platform-management flag does not convey a brand's connection or metrics. */
import { z } from "zod";
import type { AccessSession } from "../access/session.js";
import { RETIRED_OCCASIONALLY_ODD_TENANT_ID } from "../business-workspaces/business-scope.js";

const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
export const LegacySocialActorSchema = z.object({ tenantId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u).refine(value => value !== RETIRED_OCCASIONALLY_ODD_TENANT_ID),
  actorId: reference, sessionId: reference.min(16) }).strict();
export type LegacySocialActor = z.infer<typeof LegacySocialActorSchema>;
export type LegacySocialCurrentLogin = { id: string; userId: string; expiresAt: Date; revokedAt: Date | null; isPlatformOwner: boolean; memberships: Array<{ orgId: string; role: string }> };
export type LegacySocialAuthorityOptions = { loadLogin?: (sessionId: string) => Promise<LegacySocialCurrentLogin | null>; now?: () => number };
type Action = "read" | "manage" | "platform";
declare const leaseBrand: unique symbol;
export type LegacySocialAuthorityLease = Readonly<{ [leaseBrand]: true; canManage: boolean; isPlatformOwner: boolean; role: string; expiresAt: number }>;
type Evidence = { actor: LegacySocialActor; action: Action; issuedAt: number; highWater: number; deadline: number; expiresAt: number };
const evidence = new WeakMap<object, Evidence>();

export class LegacySocialAuthorityError extends Error {
  constructor(public readonly code: "SOCIAL_AUTHORITY" | "SOCIAL_UNAVAILABLE" = "SOCIAL_AUTHORITY", public readonly statusCode = code === "SOCIAL_AUTHORITY" ? 403 : 503) {
    super(code === "SOCIAL_AUTHORITY" ? "Current workspace permission is required for this social operation." : "Current social account authority could not be verified.");
    this.name = "LegacySocialAuthorityError";
  }
}
function fail(code: "SOCIAL_AUTHORITY" | "SOCIAL_UNAVAILABLE" = "SOCIAL_AUTHORITY"): never { throw new LegacySocialAuthorityError(code); }
export function legacySocialActorFromSession(session: AccessSession, tenantId: string): LegacySocialActor {
  const actor = LegacySocialActorSchema.safeParse({ tenantId, actorId: session.userId, sessionId: session.authSessionId });
  if (!actor.success || session.id !== "db:" + actor.data.sessionId) fail();
  return Object.freeze(actor.data);
}
async function loadLogin(sessionId: string): Promise<LegacySocialCurrentLogin | null> {
  const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) fail("SOCIAL_UNAVAILABLE");
  const row = await prisma.authSession.findUnique({ where: { id: sessionId }, select: { id: true, userId: true, expiresAt: true, revokedAt: true,
    user: { select: { isSuperAdmin: true, memberships: { select: { orgId: true, role: true } } } } } });
  return row ? { id: row.id, userId: row.userId, expiresAt: row.expiresAt, revokedAt: row.revokedAt, isPlatformOwner: row.user.isSuperAdmin === true, memberships: row.user.memberships } : null;
}
export function createLegacySocialAuthority(options: LegacySocialAuthorityOptions = {}) {
  const reader = options.loadLogin || loadLogin, clock = options.now || Date.now;
  function time() { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0) fail("SOCIAL_UNAVAILABLE"); return value; }
  async function requireCurrent(input: LegacySocialActor, action: Action): Promise<LegacySocialAuthorityLease> {
    const parsed = LegacySocialActorSchema.safeParse(input); if (!parsed.success || !["read", "manage", "platform"].includes(action)) fail();
    const actor = structuredClone(parsed.data); let timer: ReturnType<typeof setTimeout> | undefined;
    let login: LegacySocialCurrentLogin | null;
    try { login = await Promise.race([Promise.resolve().then(() => reader(actor.sessionId)), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new LegacySocialAuthorityError("SOCIAL_UNAVAILABLE")), 3000); })]); }
    catch (error) { if (error instanceof LegacySocialAuthorityError) throw error; fail("SOCIAL_UNAVAILABLE"); }
    finally { clearTimeout(timer); }
    const at = time();
    if (!login || login.id !== actor.sessionId || login.userId !== actor.actorId || login.revokedAt !== null || !(login.expiresAt instanceof Date) || !Number.isFinite(login.expiresAt.getTime()) || login.expiresAt.getTime() <= at || !Array.isArray(login.memberships)) fail();
    const memberships = login.memberships.filter(value => value.orgId === actor.tenantId), role = memberships.length === 1 ? memberships[0].role : "", canManage = role === "owner" || role === "admin";
    if (action === "platform" ? login.isPlatformOwner !== true : !["owner", "admin", "member", "client"].includes(role) || action === "manage" && !canManage) fail();
    const expiresAt = Math.min(login.expiresAt.getTime(), at + 30_000), lease = Object.freeze({ canManage, isPlatformOwner: login.isPlatformOwner === true, role, expiresAt }) as LegacySocialAuthorityLease;
    evidence.set(lease, { actor, action, issuedAt: at, highWater: at, expiresAt, deadline: performance.now() + expiresAt - at });
    return lease;
  }
  function assertCurrent(lease: LegacySocialAuthorityLease, input: LegacySocialActor, action: Action) {
    const value = evidence.get(lease), parsed = LegacySocialActorSchema.safeParse(input), at = time();
    if (!value || !parsed.success || value.actor.tenantId !== parsed.data.tenantId || value.actor.actorId !== parsed.data.actorId || value.actor.sessionId !== parsed.data.sessionId
      || value.action !== action || at < value.highWater || at < value.issuedAt || at >= value.expiresAt || performance.now() >= value.deadline) fail();
    value.highWater = at;
  }
  return { requireCurrent, assertCurrent };
}
export type LegacySocialAuthority = ReturnType<typeof createLegacySocialAuthority>;
