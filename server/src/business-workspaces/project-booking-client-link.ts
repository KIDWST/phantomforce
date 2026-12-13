import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { recordOrgAuditEvent } from "../access/user-accounts.js";
import { isActiveProjectClient } from "./business-records.js";
import { ProjectDigest, projectFail as fail, type ProjectBookingActor, type ProjectSubmission } from "./project-booking-schema.js";

const auditTarget = "chicagoshots_project_request";
const auditEvent = "crm_project_request_client_linked";
const contactSelect = { id: true, orgId: true, name: true, organization: true, status: true, type: true, crmStage: true } as const;
const receiptSchema = z.object({
  contactId: z.string().uuid(),
  formDigest: ProjectDigest,
  contentHash: ProjectDigest,
  formVersion: z.number().int().positive().safe(),
  revision: z.number().int().positive().safe(),
}).strict();

export type ProjectBookingClientLinkResult = { contactId: string; result: "created" | "matched" };
export type ProjectBookingClientLinkWriter = (
  actor: ProjectBookingActor,
  source: Readonly<ProjectSubmission>,
  company: string | undefined,
  admit: () => Promise<void>,
) => Promise<ProjectBookingClientLinkResult>;

function contactField(source: Readonly<ProjectSubmission>, role: "name" | "email" | "phone") {
  const field = source.formSnapshot.fields.find(item => item.role === role && item.visible);
  const value = field ? source.answers[field.id] : undefined;
  return typeof value === "string" ? value.trim() : "";
}

export async function linkProjectBookingClient(
  db: PrismaClient,
  actor: ProjectBookingActor,
  source: Readonly<ProjectSubmission>,
  company: string | undefined,
  admit: () => Promise<void>,
): Promise<ProjectBookingClientLinkResult> {
  const name = contactField(source, "name");
  const email = z.string().email().max(200).safeParse(contactField(source, "email").toLowerCase());
  if (!name || name.length > 160 || !email.success) fail("PROJECT_BOOKING_CLIENT_IDENTITY_REQUIRED", 409);
  const phone = contactField(source, "phone");
  const { formVersion, formDigest, contentHash, revision } = source;
  const orgId = actor.tenantId;

  for (let attempt = 1; ; attempt++) {
    await admit();
    try {
      return await db.$transaction(async tx => {
        const receipts = await tx.auditEvent.findMany({
          where: { orgId, targetType: auditTarget, eventType: auditEvent, targetId: source.id },
          take: 2,
          select: { payload: true },
        });
        if (receipts.length > 1) fail("PROJECT_BOOKING_CLIENT_LINK_CHANGED", 409);
        if (receipts[0]) {
          const receipt = receiptSchema.safeParse(receipts[0].payload);
          if (!receipt.success || receipt.data.formVersion !== formVersion || receipt.data.formDigest !== formDigest ||
              receipt.data.contentHash !== contentHash || receipt.data.revision > revision) {
            fail("PROJECT_BOOKING_CLIENT_LINK_CHANGED", 409);
          }
          const contact = await tx.contact.findFirst({ where: { orgId, id: receipt.data.contactId }, select: contactSelect });
          if (!contact) fail("PROJECT_BOOKING_CLIENT_LINK_CHANGED", 409);
          if (!isActiveProjectClient(contact)) fail("PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE", 409);
          await admit();
          return { contactId: contact.id, result: "matched" as const };
        }

        const matches = await tx.contact.findMany({
          where: { orgId, email: { equals: email.data, mode: "insensitive" } },
          take: 2,
          select: contactSelect,
        });
        if (matches.length > 1) fail("PROJECT_BOOKING_CLIENT_MATCH_AMBIGUOUS", 409);
        const match = matches[0];
        if (match && !receiptSchema.shape.contactId.safeParse(match.id).success) fail("PROJECT_BOOKING_CLIENT_LINK_CHANGED", 409);
        if (match && !isActiveProjectClient(match)) fail("PROJECT_BOOKING_CLIENT_MATCH_NOT_ACTIVE", 409);
        await admit();
        const contact = match ?? await tx.contact.create({
          data: {
            orgId, name, email: email.data, phone: phone.length <= 80 && phone ? phone : null,
            organization: company || null, status: "won", type: "client", crmStage: "Active Client",
            source: "ChicagoShots.com project request",
          },
          select: { id: true },
        });
        await recordOrgAuditEvent({
          orgId,
          actor: actor.userId,
          eventType: auditEvent,
          targetType: auditTarget,
          targetId: source.id,
          payload: { contactId: contact.id, formVersion, formDigest, contentHash, revision },
        }, tx);
        await admit();
        return { contactId: contact.id, result: match ? "matched" as const : "created" as const };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (attempt >= 4 || (error as { code?: unknown } | null)?.code !== "P2034") throw error;
    }
  }
}
