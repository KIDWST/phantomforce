import { Prisma, type PrismaClient } from "@prisma/client";
import { recordOrgAuditEvent } from "../access/user-accounts.js";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";
import type { ChicagoShotsInquiry } from "./chicagoshots-inquiry-store.js";

export { CHICAGOSHOTS_TENANT_ID as CHICAGOSHOTS_WORKSPACE_ID };
const AUDIT_TARGET = "chicagoshots_inquiry";
const AUDIT_EVENT = "crm_website_inquiry_linked";
const MAX_TRANSACTION_ATTEMPTS = 4;

type InquiryIdentity = Pick<ChicagoShotsInquiry, "id" | "email">;
type CrmReader = Pick<PrismaClient, "auditEvent" | "contact">;
type InquiryContactMatch = { contactId: string; hasReceipt: boolean };

function emailKey(email: string | null | undefined) {
  return (email ?? "").trim().toLowerCase();
}

export async function findChicagoShotsInquiryContacts(db: CrmReader, inquiries: InquiryIdentity[]) {
  const knownContacts = new Map<string, InquiryContactMatch>();
  if (!inquiries.length) return knownContacts;

  const receipts = await db.auditEvent.findMany({
    where: {
      orgId: CHICAGOSHOTS_TENANT_ID,
      eventType: AUDIT_EVENT,
      targetType: AUDIT_TARGET,
      targetId: { in: inquiries.map((inquiry) => inquiry.id) },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { targetId: true, payload: true },
  });
  const emails = [...new Set(inquiries.map((inquiry) => emailKey(inquiry.email)).filter(Boolean))];
  const links = receipts.flatMap(({ targetId, payload }) => {
    const contactId = payload && typeof payload === "object" && !Array.isArray(payload) ? payload.contactId : undefined;
    return typeof contactId === "string" ? [{ inquiryId: targetId, contactId }] : [];
  });
  if (!emails.length && !links.length) return knownContacts;

  const contacts = await db.contact.findMany({
    where: {
      orgId: CHICAGOSHOTS_TENANT_ID,
      OR: [
        { id: { in: links.map((link) => link.contactId) } },
        ...emails.map((email) => ({ email: { equals: email, mode: "insensitive" as const } })),
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, email: true },
  });
  const contactIds = new Set(contacts.map((contact) => contact.id));
  const contactsByEmail = new Map<string, string>();
  for (const contact of contacts) {
    const email = emailKey(contact.email);
    if (email && !contactsByEmail.has(email)) contactsByEmail.set(email, contact.id);
  }
  for (const link of links) {
    if (contactIds.has(link.contactId) && !knownContacts.has(link.inquiryId)) {
      knownContacts.set(link.inquiryId, { contactId: link.contactId, hasReceipt: true });
    }
  }
  for (const inquiry of inquiries) {
    const contactId = contactsByEmail.get(emailKey(inquiry.email));
    if (contactId && !knownContacts.has(inquiry.id)) {
      knownContacts.set(inquiry.id, { contactId, hasReceipt: false });
    }
  }
  return knownContacts;
}

export async function addChicagoShotsInquiryToCrm(db: PrismaClient, inquiry: ChicagoShotsInquiry, actor: string) {
  const email = emailKey(inquiry.email);
  const details = [
    inquiry.projectType && `Project: ${inquiry.projectType}`,
    inquiry.eventDate && `Event date: ${inquiry.eventDate}`,
    inquiry.location && `Location: ${inquiry.location}`,
    inquiry.budget && `Budget: ${inquiry.budget}`,
    inquiry.message,
  ].filter(Boolean).join("\n");

  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const contacts = await findChicagoShotsInquiryContacts(tx, [inquiry]);
        const existing = contacts.get(inquiry.id);
        if (existing) {
          if (!existing.hasReceipt) await recordInquiryLink(tx, inquiry.id, existing.contactId, actor);
          return { result: "existing" as const, contactId: existing.contactId };
        }

        const contact = await tx.contact.create({
          data: {
            orgId: CHICAGOSHOTS_TENANT_ID,
            name: inquiry.name,
            email,
            phone: inquiry.phone || null,
            notes: details || null,
            source: "ChicagoShots.com",
            nextStep: "Review the inquiry and confirm availability",
            crmStage: "Prospect",
          },
          select: { id: true },
        });
        await recordInquiryLink(tx, inquiry.id, contact.id, actor);
        return { result: "created" as const, contactId: contact.id };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // Postgres may abort a competing conversion after both transactions read the same email.
      if (attempt >= MAX_TRANSACTION_ATTEMPTS || (error as { code?: string } | null)?.code !== "P2034") throw error;
    }
  }
}

function recordInquiryLink(db: CrmReader, inquiryId: string, contactId: string, actor: string) {
  return recordOrgAuditEvent({
    orgId: CHICAGOSHOTS_TENANT_ID,
    actor,
    eventType: AUDIT_EVENT,
    targetType: AUDIT_TARGET,
    targetId: inquiryId,
    payload: { contactId },
  }, db);
}
