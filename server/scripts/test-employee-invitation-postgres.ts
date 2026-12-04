/* Synthetic PostgreSQL only. The parent fixture owns schema/container cleanup.
   Never load dotenv or fall back to the application's DATABASE_URL. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const supplied = process.env.PHANTOMFORCE_TEST_DATABASE_URL;
if (!supplied) throw new Error("An explicit synthetic invitation database is required.");
let target: URL;
try { target = new URL(supplied); } catch { throw new Error("Refusing a malformed synthetic invitation database address."); }
if (target.protocol !== "postgresql:" || target.hostname !== "127.0.0.1"
  || !/^pf_m34_invite_[a-f0-9]{32}$/u.test(target.pathname.slice(1))
  || target.username !== "pf_test" || target.password !== "synthetic_test_only"
  || !/^\d{4,5}$/u.test(target.port) || Number(target.port) > 65535
  || target.hash || [...target.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) {
  throw new Error("Refusing a non-fixture invitation database.");
}
process.env.DATABASE_URL = supplied;
process.env.PHANTOMFORCE_ACCESS_REPOSITORY = "prisma";
process.env.PHANTOMFORCE_AUTH_PROVIDER = "database";
process.env.NODE_ENV = "test";

let checks = 0;
function check(value: unknown, message: string): asserts value { assert.ok(value, message); checks++; }
function equal(actual: unknown, expected: unknown, message: string) { check(JSON.stringify(actual) === JSON.stringify(expected), message); }
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const { prisma } = await import("../src/access/prisma-runtime.js");
assert.ok(prisma);
const db = prisma!;
const api = await import("../src/access/user-accounts.js");
const originalTransaction = db.$transaction.bind(db);
type Interceptor = (model: string, method: string, args: any[], next: () => Promise<any>) => Promise<any>;
let interceptor: Interceptor | null = null;
let transactions = 0;
// Only wrap actual SQL calls to place deterministic barriers. No query result,
// transaction option, failure/retry, or production function is replaced.
(db as any).$transaction = (work: any, options: any) => {
  if (typeof work !== "function") return originalTransaction(work, options);
  equal(options?.isolationLevel, "Serializable", "Access writes use a real Serializable transaction.");
  transactions++;
  return originalTransaction(async (tx: any) => work(new Proxy(tx, {
    get(object, model) {
      const delegate = Reflect.get(object, model);
      if (!delegate || typeof delegate !== "object" || typeof model !== "string") return delegate;
      return new Proxy(delegate, { get(record, method) {
        const operation = Reflect.get(record, method);
        if (typeof operation !== "function" || typeof method !== "string") return operation;
        return (...args: any[]) => {
          const next = () => operation.apply(record, args);
          return interceptor ? interceptor(model, method, args, next) : next();
        };
      } });
    },
  })), options);
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function withInterceptor<T>(hook: Interceptor, run: () => Promise<T>) {
  assert.equal(interceptor, null);
  interceptor = hook;
  try { return await run(); } finally { interceptor = null; }
}
function deadline<T>(operation: Promise<T>, label: string) {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), 8000); })])
    .finally(() => clearTimeout(timer!));
}
async function state() {
  const [users, orgs, memberships, sessions, invitations, audits] = await Promise.all([
    db.user.findMany({ orderBy: { id: "asc" } }), db.org.findMany({ orderBy: { id: "asc" } }),
    db.membership.findMany({ orderBy: { id: "asc" } }), db.authSession.findMany({ orderBy: { id: "asc" } }),
    db.invitation.findMany({ orderBy: { id: "asc" } }), db.auditEvent.findMany({ orderBy: { id: "asc" } }),
  ]);
  return { users, orgs, memberships, sessions, invitations, audits };
}
let sequence = 0;
async function user(orgId: string, role: "owner" | "admin" | "member" | "client", label = "person") {
  const row = await db.user.create({ data: { email: `${label}-${++sequence}@synthetic.example.test`, name: "Synthetic fixture", passwordHash: "synthetic-existing-password", activeOrgId: orgId } });
  await db.membership.create({ data: { userId: row.id, orgId, role } });
  const session = await db.authSession.create({ data: { userId: row.id, activeOrgId: orgId, expiresAt: new Date(Date.now() + 3600000) } });
  return { row, actor: { userId: row.id, authSessionId: session.id, email: row.email, memberships: [{ orgId, role }], isSuperAdmin: false } as any };
}
async function invite(orgId: string, actor: any, label: string, role: "owner" | "admin" | "member" | "client" = "member") {
  const result = await api.createInvitation({ orgId, actor, email: `${label}-${++sequence}@synthetic.example.test`, role });
  check(result.ok, "Authorized manager creates an invitation.");
  return result as Extract<typeof result, { ok: true }>;
}
async function rawInvite(orgId: string, actor: any, email: string, role: "owner" | "admin" | "member" | "client") {
  const result = await api.createInvitation({ orgId, actor, email, role });
  check(result.ok, "Authorized manager creates an exact-email invitation.");
  return result as Extract<typeof result, { ok: true }>;
}
const password = "synthetic-invite-password";
const accept = (token: string) => api.acceptInvitation({ token, name: "Synthetic new person", password });

try {
  equal([await db.user.count(), await db.org.count(), await db.invitation.count()], [0, 0, 0], "Fixture database starts empty.");
  const org = await db.org.create({ data: { name: "Synthetic invitation A" } });
  const other = await db.org.create({ data: { name: "Synthetic unrelated B" } });
  const owner = await user(org.id, "owner", "owner");
  const unrelated = await user(other.id, "owner", "unrelated");
  const unrelatedBefore = { user: await db.user.findUnique({ where: { id: unrelated.row.id } }), membership: await db.membership.findUnique({ where: { userId_orgId: { userId: unrelated.row.id, orgId: other.id } } }) };

  // A second invitation or an independent membership grant can make an older
  // invitation stale. It must never become a role/password/active-org command.
  const existing = await user(other.id, "member", "existing");
  const stale = await rawInvite(org.id, owner.actor, existing.row.email, "client");
  const existingMembership = await db.membership.create({ data: { userId: existing.row.id, orgId: org.id, role: "owner" } });
  const userBefore = await db.user.findUnique({ where: { id: existing.row.id } });
  const sessionsBefore = await db.authSession.count();
  const staleResult = await accept(stale.token);
  check(staleResult.ok, "An existing member may consume their old invitation.");
  equal(await db.membership.findUnique({ where: { id: existingMembership.id } }), existingMembership, "Stale invitation preserves exact current owner membership.");
  equal(await db.user.findUnique({ where: { id: existing.row.id } }), userBefore, "Existing password, name and active organization remain unchanged.");
  equal(await db.authSession.count(), sessionsBefore, "Redemption never creates a login session.");
  const staleAudit = await db.auditEvent.findFirst({ where: { targetId: stale.invitation.id, eventType: "invitation.accepted" } });
  check((staleAudit?.payload as any)?.role === "owner" && (staleAudit?.payload as any)?.requestedRole === "client", "Audit distinguishes preserved effective role from requested role.");
  check(!(await accept(stale.token)).ok, "Consumed invitation cannot be reused.");

  const missingPassword = await invite(org.id, owner.actor, "missing-password");
  const beforePassword = await state();
  check(!(await api.acceptInvitation({ token: missingPassword.token })).ok, "A new account requires a password.");
  equal(await state(), beforePassword, "Missing-password refusal consumes nothing.");

  const concurrent = await invite(org.id, owner.actor, "double-accept");
  const bothRead = deferred(); let readers = 0;
  const double = await withInterceptor(async (model, method, args, next) => {
    const result = await next();
    if (model === "invitation" && method === "findUnique" && args[0]?.where?.tokenHash === hash(concurrent.token) && ++readers <= 2) {
      if (readers === 2) bothRead.resolve();
      await deadline(bothRead.promise, "Double acceptance did not overlap.");
    }
    return result;
  }, () => Promise.all([accept(concurrent.token), accept(concurrent.token)]));
  equal(double.filter(result => result.ok).length, 1, "Exactly one simultaneous redemption succeeds.");
  equal(await db.user.count({ where: { email: concurrent.invitation.email } }), 1, "Simultaneous redemption creates one account.");
  const acceptedUser = await db.user.findUniqueOrThrow({ where: { email: concurrent.invitation.email } });
  equal(await db.membership.count({ where: { userId: acceptedUser.id, orgId: org.id } }), 1, "Simultaneous redemption creates one membership.");
  equal(await db.auditEvent.count({ where: { targetId: concurrent.invitation.id, eventType: "invitation.accepted" } }), 1, "Simultaneous redemption records one committed acceptance.");

  const revokeWinner = await invite(org.id, owner.actor, "revoke-wins");
  const read = deferred(), release = deferred(); let held = false;
  await withInterceptor(async (model, method, args, next) => {
    const result = await next();
    if (!held && model === "invitation" && method === "findUnique" && args[0]?.where?.tokenHash === hash(revokeWinner.token)) {
      held = true; read.resolve(); await deadline(release.promise, "Revoke barrier was not released.");
    }
    return result;
  }, async () => {
    const pending = accept(revokeWinner.token);
    try {
      await deadline(read.promise, "Acceptance did not reach the revocation barrier.");
      check((await api.revokeInvitation({ orgId: org.id, invitationId: revokeWinner.invitation.id, actor: owner.actor })).ok, "Revocation commits while acceptance holds an old read.");
    } finally { release.resolve(); }
    check(!(await pending).ok, "Held acceptance refuses after revocation wins.");
  });
  equal(await db.user.count({ where: { email: revokeWinner.invitation.email } }), 0, "Revoked acceptance creates no account.");

  const acceptWinner = await invite(org.id, owner.actor, "accept-wins");
  const revokeRead = deferred(), revokeRelease = deferred(); let revokeHeld = false;
  await withInterceptor(async (model, method, args, next) => {
    const result = await next();
    if (!revokeHeld && model === "invitation" && method === "findFirst" && args[0]?.where?.id === acceptWinner.invitation.id) {
      revokeHeld = true; revokeRead.resolve(); await deadline(revokeRelease.promise, "Acceptance barrier was not released.");
    }
    return result;
  }, async () => {
    const pending = api.revokeInvitation({ orgId: org.id, invitationId: acceptWinner.invitation.id, actor: owner.actor });
    try {
      await deadline(revokeRead.promise, "Revocation did not reach the acceptance barrier.");
      check((await accept(acceptWinner.token)).ok, "Acceptance commits while revocation holds an old read.");
    } finally { revokeRelease.resolve(); }
    check(!(await pending).ok, "Held revocation refuses after acceptance wins.");
  });
  const acceptWinnerRow = await db.invitation.findUniqueOrThrow({ where: { id: acceptWinner.invitation.id } });
  check(Boolean(acceptWinnerRow.acceptedAt) && acceptWinnerRow.revokedAt === null, "An accepted invitation cannot also become revoked.");

  const rollback = await invite(org.id, owner.actor, "rollback");
  const beforeFailure = await state(); let fault = true;
  await withInterceptor(async (model, method, args, next) => {
    const result = await next();
    if (fault && model === "auditEvent" && method === "create" && args[0]?.data?.targetId === rollback.invitation.id) {
      fault = false; throw new Error("Synthetic post-audit transaction failure.");
    }
    return result;
  }, async () => {
    let rejected = false;
    try { await accept(rollback.token); } catch { rejected = true; }
    check(rejected && !fault, "A failure after actual audit SQL aborts redemption.");
  });
  equal(await state(), beforeFailure, "Failed redemption rolls back user, membership, token consumption and audit together.");
  check((await accept(rollback.token)).ok, "The same unconsumed invitation succeeds after rollback.");

  for (const operation of ["demote", "remove"] as const) {
    const raceOrg = await db.org.create({ data: { name: `Synthetic last-owner ${operation}` } });
    const first = await user(raceOrg.id, "owner", operation), second = await user(raceOrg.id, "owner", operation);
    const counts = deferred(); let countReads = 0;
    const results = await withInterceptor(async (model, method, args, next) => {
      const result = await next();
      if (model === "membership" && method === "count" && args[0]?.where?.orgId === raceOrg.id && ++countReads <= 2) {
        if (countReads === 2) counts.resolve();
        await deadline(counts.promise, "Last-owner operations did not overlap.");
      }
      return result;
    }, () => Promise.all([first, second].map(person => operation === "demote"
      ? api.updateMemberRole({ orgId: raceOrg.id, targetUserId: person.row.id, role: "member", actor: person.actor })
      : api.removeMember({ orgId: raceOrg.id, targetUserId: person.row.id, actor: person.actor }))));
    equal(results.filter(result => result.ok).length, 1, `Only one competing last-owner ${operation} succeeds.`);
    equal(await db.membership.count({ where: { orgId: raceOrg.id, role: "owner" } }), 1, `Competing ${operation} retains one owner.`);
    check(countReads >= 2, `Both ${operation} transactions read the pre-write owner count.`);
  }

  const staleActor = await user(org.id, "admin", "stale-manager");
  await db.membership.update({ where: { userId_orgId: { userId: staleActor.row.id, orgId: org.id } }, data: { role: "member" } });
  const beforeDenied = await state();
  check(!(await api.createInvitation({ orgId: org.id, email: "denied@synthetic.example.test", role: "admin", actor: staleActor.actor })).ok, "Cached admin claim cannot override current member role.");
  equal(await state(), beforeDenied, "Denied current authority writes nothing.");
  check(!(await api.createInvitation({ orgId: other.id, email: "cross@synthetic.example.test", role: "member", actor: owner.actor })).ok, "Owner of A cannot invite into B.");
  await db.authSession.update({ where: { id: staleActor.actor.authSessionId }, data: { revokedAt: new Date() } });
  check(!(await api.removeMember({ orgId: org.id, targetUserId: acceptedUser.id, actor: staleActor.actor })).ok, "Revoked original session cannot remove a member.");

  const removedUser = await db.user.create({ data: { email: `removed-${++sequence}@synthetic.example.test`, passwordHash: "synthetic-existing-password", activeOrgId: org.id } });
  const oldAccess = await rawInvite(org.id, owner.actor, removedUser.email, "admin");
  await db.membership.create({ data: { userId: removedUser.id, orgId: org.id, role: "member" } });
  check((await api.removeMember({ orgId: org.id, targetUserId: removedUser.id, actor: owner.actor })).ok, "Manager removes the admitted member.");
  check(!(await accept(oldAccess.token)).ok, "An older pending invitation cannot restore removed membership.");
  equal(await db.membership.count({ where: { userId: removedUser.id, orgId: org.id } }), 0, "Removed access remains absent after stale invitation redemption.");

  equal({ user: await db.user.findUnique({ where: { id: unrelated.row.id } }), membership: await db.membership.findUnique({ where: { userId_orgId: { userId: unrelated.row.id, orgId: other.id } } }) }, unrelatedBefore, "Unrelated organization's user and membership stay unchanged.");
  check(transactions > 20, "Tests executed actual transactional access paths and retries.");
  console.log(`PASS employee invitation PostgreSQL: ${checks} checks (synthetic isolated database; no API/email/provider operations).`);
} catch (error) {
  const safe = error instanceof assert.AssertionError ? error.message.split("\n")[0] : (error as any)?.code || (error as Error)?.name || "Error";
  console.error(`FAIL employee invitation PostgreSQL: ${String(safe).slice(0, 220)}`);
  process.exitCode = 1;
} finally {
  interceptor = null;
  (db as any).$transaction = originalTransaction;
  await db.$disconnect();
}
