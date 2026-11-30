/** Current database authority for Meta. Platform setup and private workspace
 * grants are distinct checks; neither is inferred from a cached browser role. */
import { NativeMetaActorSchema, type NativeMetaActor } from "./native-meta-foundation.js";
import { RETIRED_OCCASIONALLY_ODD_TENANT_ID } from "../business-workspaces/business-scope.js";

export type NativeMetaCurrentLogin = { userId: string; expiresAt: Date; revokedAt: Date | null; isPlatformOwner: boolean; memberships: Array<{ orgId: string; role: string }> };
export type NativeMetaAuthorityOptions = {
  loadLogin?: (sessionId: string) => Promise<NativeMetaCurrentLogin | null>;
  loadMemberships?: (userId: string, tenantId: string) => Promise<Array<{ role: string }>>;
  now?: () => number;
};
async function loadLogin(sessionId: string): Promise<NativeMetaCurrentLogin | null> {
  const { prisma } = await import("../access/prisma-runtime.js"); if (!prisma) return null;
  const current = await prisma.authSession.findUnique({ where: { id: sessionId }, select: { userId: true, expiresAt: true, revokedAt: true, user: { select: { isSuperAdmin: true, memberships: { select: { orgId: true, role: true } } } } } });
  return current ? { userId: current.userId, expiresAt: current.expiresAt, revokedAt: current.revokedAt, isPlatformOwner: current.user.isSuperAdmin === true, memberships: current.user.memberships } : null;
}
async function loadMemberships(userId: string, tenantId: string) { const { prisma } = await import("../access/prisma-runtime.js"); return prisma ? prisma.membership.findMany({ where: { userId, orgId: tenantId }, select: { role: true }, take: 2 }) : []; }
async function bounded<T>(work: () => Promise<T>, fallback: T) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([Promise.resolve().then(work).catch(() => fallback), new Promise<T>(done => { timer = setTimeout(() => done(fallback), 3000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export function createNativeMetaAuthority(options: NativeMetaAuthorityOptions = {}) {
  const reader = options.loadLogin || loadLogin, memberships = options.loadMemberships || loadMemberships, now = options.now || Date.now;
  async function current(input: NativeMetaActor) {
    const result = NativeMetaActorSchema.safeParse(input); if (!result.success || result.data.tenantId === RETIRED_OCCASIONALLY_ODD_TENANT_ID) return null;
    const actor = structuredClone(result.data), login = await bounded(() => reader(actor.sessionId), null), at = now();
    if (!Number.isSafeInteger(at) || at <= 0 || !login || login.userId !== actor.actorId || login.revokedAt !== null || !(login.expiresAt instanceof Date) || !Number.isFinite(login.expiresAt.getTime()) || login.expiresAt.getTime() <= at) return null;
    return { actor, login };
  }
  return {
    async authorizePlatformOwner(input: NativeMetaActor) { const value = await current(input); return value?.login.isPlatformOwner === true; },
    async authorizeWorkspace(input: NativeMetaActor, action: "read" | "manage") {
      const value = await current(input); if (!value || !Array.isArray(value.login.memberships)) return false;
      const exact = value.login.memberships.filter(row => row.orgId === value.actor.tenantId); if (exact.length !== 1) return false;
      return action === "manage" ? ["owner", "admin"].includes(exact[0].role) : action === "read" && ["owner", "admin", "member", "client"].includes(exact[0].role);
    },
    async authorizeApprover(userId: string, tenantId: string) {
      if (typeof userId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/u.test(userId) || typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(tenantId) || tenantId === RETIRED_OCCASIONALLY_ODD_TENANT_ID) return false;
      const exact = await bounded(() => memberships(userId, tenantId), []); return exact.length === 1 && ["owner", "admin"].includes(exact[0].role);
    },
  };
}
