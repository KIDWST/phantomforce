import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { recordOrgAuditEvent } from "../access/user-accounts.js";
import { CHICAGOSHOTS_TENANT_ID as orgId } from "../business-workspaces/business-scope.js";
import { assertCurrentJobClientManager, type JobClientActor } from "./chicagoshots-job-client.js";

type ContactWrite = Prisma.ContactCreateManyInput;
type ComparableContact = Omit<ContactWrite, "socials"> & { socials?: unknown };
type ImportReader = Pick<PrismaClient, "contact">;

const eventType = "crm_csv_import_applied";
const targetType = "chicagoshots_crm_import";
const receiptSchema = z.object({
  requestHash: z.string().regex(/^[a-f0-9]{64}$/u),
  created: z.number().int().positive().max(500),
  skipped: z.number().int().nonnegative().max(500),
});

export class ChicagoShotsImportPlanChanged extends Error {}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function exactContact(contact: ComparableContact) {
  const date = (value?: Date | string | null) => value ? new Date(value).toISOString() : null;
  const socials = contact.socials && typeof contact.socials === "object" && !Array.isArray(contact.socials)
    ? Object.entries(contact.socials).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) : [];
  return [
    contact.name, contact.organization ?? "", contact.email ?? "", contact.phone ?? "", contact.status ?? "new",
    contact.type ?? "prospect", contact.value ?? 0, contact.nextStep ?? "", contact.notes ?? "", contact.source ?? "",
    contact.website ?? "", contact.avatarUrl ?? "", socials, contact.tags ?? [], contact.fitScore ?? null,
    contact.qualification ?? [], contact.outreach ?? "", contact.crmStage ?? "Prospect",
    date(contact.dueAt), date(contact.lastTouchAt),
  ];
}

function contactIdentity(contact: ComparableContact) {
  const name = contact.name.trim().replace(/\s+/gu, " ").toLowerCase();
  const organization = contact.organization?.trim().replace(/\s+/gu, " ").toLowerCase();
  const email = contact.email?.trim().toLowerCase() ?? "";
  return {
    email,
    nameAndOrganization: organization ? JSON.stringify([name, organization]) : "",
    exact: !email && !organization ? digest(exactContact(contact)) : "",
  };
}

function sameIdentity(row: ReturnType<typeof contactIdentity>, existing: ReturnType<typeof contactIdentity>) {
  return (row.email !== "" && row.email === existing.email)
    || (row.nameAndOrganization !== "" && row.nameAndOrganization === existing.nameAndOrganization && (!row.email || !existing.email))
    || (row.exact !== "" && row.exact === existing.exact);
}

async function planImport(db: ImportReader, actor: JobClientActor, rows: ContactWrite[], requestHash: string) {
  const contacts = await db.contact.findMany({ where: { orgId }, orderBy: { id: "asc" } });
  const saved = contacts.map(contact => ({ id: contact.id, identity: contactIdentity(contact) }));
  const accepted: ReturnType<typeof contactIdentity>[] = [];
  const toCreate: ContactWrite[] = [];
  const plan = rows.map(row => {
    const identity = contactIdentity(row);
    const matches = saved.filter(contact => sameIdentity(identity, contact.identity)).map(contact => contact.id);
    const status = matches.length ? "existing" : accepted.some(contact => sameIdentity(identity, contact)) ? "duplicate" : "new";
    if (status === "new") {
      accepted.push(identity);
      toCreate.push(row);
    }
    return { name: row.name, organization: row.organization ?? "", status, matches };
  });
  const planId = digest(["chicagoshots-crm-import-v1", orgId, actor.userId, actor.authSessionId, requestHash,
    plan.map(({ status, matches }) => [status, matches])]);
  return { planId, rows: plan.map(({ name, organization, status }) => ({ name, organization, status })), toCreate };
}

function importRequestHash(actor: JobClientActor, rows: ContactWrite[]) {
  return digest([actor.userId, actor.authSessionId, rows.map(exactContact)]);
}

export async function previewChicagoShotsContactImport(db: PrismaClient, actor: JobClientActor, rows: ContactWrite[]) {
  await assertCurrentJobClientManager(db, actor);
  const plan = await planImport(db, actor, rows, importRequestHash(actor, rows));
  await assertCurrentJobClientManager(db, actor);
  return { planId: plan.planId, rows: plan.rows };
}

export async function applyChicagoShotsContactImport(db: PrismaClient, actor: JobClientActor, rows: ContactWrite[], planId: string) {
  const requestHash = importRequestHash(actor, rows);
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(async tx => {
        await assertCurrentJobClientManager(tx, actor, true);
        const receipts = await tx.auditEvent.findMany({
          where: { orgId, actor: actor.userId, targetType, eventType, targetId: planId },
          take: 2,
          select: { payload: true },
        });
        if (receipts.length > 0) {
          const receipt = receiptSchema.safeParse(receipts[0].payload);
          if (receipts.length !== 1 || !receipt.success || receipt.data.requestHash !== requestHash ||
              receipt.data.created + receipt.data.skipped !== rows.length) {
            throw new ChicagoShotsImportPlanChanged();
          }
          return { created: receipt.data.created, skipped: receipt.data.skipped };
        }

        const plan = await planImport(tx, actor, rows, requestHash);
        if (plan.planId !== planId) throw new ChicagoShotsImportPlanChanged();
        if (!plan.toCreate.length) return { created: 0, skipped: rows.length };

        const { count: created } = await tx.contact.createMany({ data: plan.toCreate });
        if (created !== plan.toCreate.length) throw new Error("CRM import count did not match the reviewed plan.");
        const skipped = rows.length - created;
        await recordOrgAuditEvent({
          orgId, actor: actor.userId, targetType, eventType, targetId: planId,
          payload: { requestHash, created, skipped },
        }, tx);
        return { created, skipped };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (attempt >= 4 || (error as { code?: unknown } | null)?.code !== "P2034") throw error;
    }
  }
}
