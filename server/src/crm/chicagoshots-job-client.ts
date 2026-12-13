import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { recordOrgAuditEvent } from "../access/user-accounts.js";
import { isActiveProjectClient } from "../business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID as orgId } from "../business-workspaces/business-scope.js";

const targetType = "chicagoshots_job_client_request";
const eventType = "crm_job_client_created";
const singleLine = /^[^\p{Cc}\u2028\u2029]*$/u;
const requestSchema = z.object({
  requestId: z.string().uuid().transform(value => value.toLowerCase()),
  name: z.string().trim().min(1).max(160).regex(singleLine),
  organization: z.string().trim().max(180).regex(singleLine).default(""),
  email: z.string().trim().max(200).pipe(z.string().email().or(z.literal(""))).default(""),
}).strict();
const receiptSchema = z.object({
  contactId: z.string().uuid(),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

const failures = {
  JOB_CLIENT_SCOPE: [403, "Current ChicagoShots owner or admin access is required."],
  JOB_CLIENT_INPUT: [400, "Check the new client's name, company and billing email."],
  JOB_CLIENT_EXISTS: [409, "A saved ChicagoShots client uses this billing email. Choose that client from the list."],
  JOB_CLIENT_EMAIL_AMBIGUOUS: [409, "More than one ChicagoShots CRM contact uses this billing email. Review the contacts before choosing a client."],
  JOB_CLIENT_EMAIL_NOT_ACTIVE: [409, "This billing email belongs to a prospect or inactive ChicagoShots contact. Review that contact in CRM."],
  JOB_CLIENT_RETRY_CONFLICT: [409, "This request already saved a different client. Consider the existing CRM contacts before starting another request."],
  JOB_CLIENT_REPLAY_UNAVAILABLE: [409, "The client previously saved for this request changed or could not be verified. Review ChicagoShots CRM."],
  JOB_CLIENT_UNAVAILABLE: [503, "The client save could not be confirmed. Retry the same request to check."],
} as const;

export class JobClientError extends Error {
  readonly statusCode: number;
  constructor(readonly code: keyof typeof failures) {
    super(failures[code][1]);
    this.statusCode = failures[code][0];
  }
}

export type JobClientActor = { userId: string; authSessionId: string };
type AuthorityReader = Pick<PrismaClient, "$queryRaw">;

export async function assertCurrentJobClientManager(db: AuthorityReader, actor: JobClientActor, hold = false) {
  // Hold both authority rows through the mutation so a switch, logout or role change serializes with it.
  const rows = await db.$queryRaw<{ allowed: number }[]>`
    SELECT 1 AS allowed FROM "AuthSession" auth
    JOIN "Membership" membership ON membership."userId" = auth."userId" AND membership."orgId" = ${orgId}
    WHERE auth.id = ${actor.authSessionId} AND auth."userId" = ${actor.userId}
      AND auth."activeOrgId" = ${orgId} AND auth."revokedAt" IS NULL AND auth."expiresAt" > CURRENT_TIMESTAMP
      AND membership.role IN ('owner', 'admin')
    ${hold ? Prisma.sql`FOR SHARE OF auth, membership` : Prisma.empty}
  `;
  if (rows.length !== 1) throw new JobClientError("JOB_CLIENT_SCOPE");
}

export async function createChicagoShotsJobClient(db: PrismaClient, actor: JobClientActor, raw: unknown) {
  const input = requestSchema.safeParse(raw);
  if (!input.success) throw new JobClientError("JOB_CLIENT_INPUT");
  const { requestId, name, organization, email } = input.data;
  const requestHash = createHash("sha256").update(JSON.stringify(["chicagoshots-job-client-v1", requestId, name, organization, email])).digest("hex");

  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        await assertCurrentJobClientManager(tx, actor, true);
        const receipts = await tx.auditEvent.findMany({
          where: { orgId, targetType, eventType, targetId: requestId },
          take: 2,
          select: { payload: true },
        });
        if (receipts.length > 1) throw new JobClientError("JOB_CLIENT_REPLAY_UNAVAILABLE");
        if (receipts[0]) {
          const receipt = receiptSchema.safeParse(receipts[0].payload);
          if (!receipt.success) throw new JobClientError("JOB_CLIENT_REPLAY_UNAVAILABLE");
          if (receipt.data.requestHash !== requestHash) throw new JobClientError("JOB_CLIENT_RETRY_CONFLICT");
          const contact = await tx.contact.findFirst({ where: { orgId, id: receipt.data.contactId } });
          if (!contact || !isActiveProjectClient(contact) || contact.type !== "client" || contact.crmStage !== "Active Client" ||
              contact.name !== name || (contact.organization ?? "") !== organization || (contact.email ?? "") !== email) {
            throw new JobClientError("JOB_CLIENT_REPLAY_UNAVAILABLE");
          }
          return { contact, replayed: true };
        }

        if (email) {
          const matches = await tx.contact.findMany({
            where: { orgId, email: { equals: email, mode: "insensitive" } },
            take: 2,
            select: { id: true, orgId: true, name: true, organization: true, status: true, type: true, crmStage: true },
          });
          if (matches.length > 1) throw new JobClientError("JOB_CLIENT_EMAIL_AMBIGUOUS");
          if (matches[0]) {
            throw new JobClientError(isActiveProjectClient(matches[0]) ? "JOB_CLIENT_EXISTS" : "JOB_CLIENT_EMAIL_NOT_ACTIVE");
          }
        }
        const contact = await tx.contact.create({
          data: { orgId, name, organization: organization || null, email: email || null,
            status: "won", type: "client", crmStage: "Active Client", source: "ChicagoShots job entry" },
        });
        await recordOrgAuditEvent({
          orgId, actor: actor.userId, targetType, eventType, targetId: requestId,
          payload: { contactId: contact.id, requestHash },
        }, tx);
        return { contact, replayed: false };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (attempt >= 4 || (error as { code?: unknown } | null)?.code !== "P2034") throw error;
    }
  }
}
