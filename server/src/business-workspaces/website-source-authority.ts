/** Current database login and exact workspace role for website setup/readback.
 * Neither a public installation ID nor a platform flag conveys this authority. */
import { z } from "zod";
import { validBusinessTenant, RETIRED_OCCASIONALLY_ODD_TENANT_ID } from "./business-scope.js";

const reference = z.string().min(1).max(180).regex(/^[\x21-\x7e]+$/u);
export const WebsiteSourceActorSchema = z.object({
  tenantId: z.string().refine(value => validBusinessTenant(value) && value !== RETIRED_OCCASIONALLY_ODD_TENANT_ID),
  userId: reference,
  authSessionId: reference.min(16),
}).strict();
export type WebsiteSourceRequestActor = z.infer<typeof WebsiteSourceActorSchema>;
export type WebsiteSourceCurrentLogin = {
  id: string; userId: string; expiresAt: Date; revokedAt: Date | null;
  memberships: Array<{ orgId: string; role: string }>;
};
export type WebsiteSourceAuthorityOptions = {
  loadLogin?: (authSessionId: string) => Promise<WebsiteSourceCurrentLogin | null>;
  now?: () => number;
};
export class WebsiteSourceAccessError extends Error {
  constructor(public readonly code: "WEBSITE_AUTHORITY" | "WEBSITE_UNAVAILABLE" = "WEBSITE_AUTHORITY",
    public readonly statusCode = code === "WEBSITE_AUTHORITY" ? 403 : 503) {
    super(code === "WEBSITE_AUTHORITY" ? "Current workspace permission is required." : "Current website setup access could not be verified.");
    this.name = "WebsiteSourceAccessError";
  }
}
type Action = "read" | "manage";
declare const brand: unique symbol;
export type WebsiteSourceAccessLease = Readonly<{ [brand]: true; canManage: boolean; expiresAt: number }>;
const evidence = new WeakMap<object, { actor: WebsiteSourceRequestActor; action: Action; issuedAt: number; highWater: number; expiresAt: number; deadline: number }>();
const denied = (unavailable = false): never => { throw new WebsiteSourceAccessError(unavailable ? "WEBSITE_UNAVAILABLE" : "WEBSITE_AUTHORITY"); };
async function loadCurrentLogin(authSessionId: string): Promise<WebsiteSourceCurrentLogin | null> {
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) return denied(true);
  return prisma.authSession.findUnique({ where: { id: authSessionId }, select: {
    id: true, userId: true, expiresAt: true, revokedAt: true,
    user: { select: { memberships: { select: { orgId: true, role: true } } } },
  } }).then(row => row ? { id: row.id, userId: row.userId, expiresAt: row.expiresAt, revokedAt: row.revokedAt, memberships: row.user.memberships } : null);
}
export function createWebsiteSourceAuthority(options: WebsiteSourceAuthorityOptions = {}) {
  const load = options.loadLogin || loadCurrentLogin, clock = options.now || Date.now;
  function at() { const value = clock(); if (!Number.isSafeInteger(value) || value <= 0) return denied(true); return value; }
  async function requireCurrent(input: WebsiteSourceRequestActor, action: Action): Promise<WebsiteSourceAccessLease> {
    const parsed = WebsiteSourceActorSchema.safeParse(input);
    if (!parsed.success || !["read", "manage"].includes(action)) return denied();
    const actor = Object.freeze(parsed.data);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let login: WebsiteSourceCurrentLogin | null;
    try {
      login = await Promise.race([Promise.resolve().then(() => load(actor.authSessionId)), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new WebsiteSourceAccessError("WEBSITE_UNAVAILABLE")), 3000);
      })]);
    } catch (error) { if (error instanceof WebsiteSourceAccessError) throw error; return denied(true); }
    finally { clearTimeout(timer); }
    const now = at();
    if (!login || login.id !== actor.authSessionId || login.userId !== actor.userId || login.revokedAt !== null || !(login.expiresAt instanceof Date)
      || !Number.isFinite(login.expiresAt.getTime()) || login.expiresAt.getTime() <= now || !Array.isArray(login.memberships)) return denied();
    const memberships = login.memberships.filter(row => row.orgId === actor.tenantId);
    const role = memberships.length === 1 ? memberships[0].role : "", canManage = role === "owner" || role === "admin";
    if (!["owner", "admin", "member", "client"].includes(role) || action === "manage" && !canManage) return denied();
    const expiresAt = Math.min(login.expiresAt.getTime(), now + 30_000), lease = Object.freeze({ canManage, expiresAt }) as WebsiteSourceAccessLease;
    evidence.set(lease, { actor, action, issuedAt: now, highWater: now, expiresAt, deadline: performance.now() + expiresAt - now });
    return lease;
  }
  function assertCurrent(lease: WebsiteSourceAccessLease, input: WebsiteSourceRequestActor, action: Action) {
    const saved = evidence.get(lease), parsed = WebsiteSourceActorSchema.safeParse(input), now = at();
    if (!saved || !parsed.success || saved.actor.tenantId !== parsed.data.tenantId || saved.actor.userId !== parsed.data.userId
      || saved.actor.authSessionId !== parsed.data.authSessionId || saved.action !== action || now < saved.highWater || now < saved.issuedAt
      || now >= saved.expiresAt || performance.now() >= saved.deadline) return denied();
    saved.highWater = now;
  }
  return { requireCurrent, assertCurrent };
}
export type WebsiteSourceAuthority = ReturnType<typeof createWebsiteSourceAuthority>;
