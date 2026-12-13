import { z } from "zod";
import { listBusinessRecords } from "../business-workspaces/business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "../business-workspaces/business-scope.js";

export const ProjectQuoteSelection = z.object({
  projectId: z.string().uuid(),
  clientContactId: z.string().uuid(),
  projectUpdatedAt: z.string().datetime(),
}).strict();

export const ProjectQuoteSource = ProjectQuoteSelection.extend({ title: z.string().min(1).max(180) }).strict();
export type ProjectQuoteSource = z.output<typeof ProjectQuoteSource>;

export class ProjectQuoteSourceError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number, message: string) {
    super(message);
  }
}

const quoteLabel = (value: string, length: number) =>
  value.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, length).trim();

export async function readProjectQuoteDraftWithJob(projectId: string) {
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const project = (await listBusinessRecords(tenantId)).find(row => row.id === projectId && row.kind === "project");
  if (!project?.clientContactId) {
    throw new ProjectQuoteSourceError("quote_project_not_available", 404, "Choose a saved ChicagoShots job linked to a CRM client.");
  }
  const { prisma } = await import("../access/prisma-runtime.js");
  if (!prisma) throw new ProjectQuoteSourceError("quote_project_client_unavailable", 503, "Saved project clients are unavailable.");
  const client = await prisma.contact.findFirst({
    where: { orgId: tenantId, id: project.clientContactId },
    select: { name: true, organization: true },
  });
  if (!client) throw new ProjectQuoteSourceError("quote_project_client_missing", 409, "The job's CRM client could not be verified.");
  const name = quoteLabel(client.name, 140);
  const buyer = quoteLabel(client.organization ?? "", 140) || name;
  if (!buyer) throw new ProjectQuoteSourceError("quote_project_client_missing", 409, "Give the job's CRM client a buyer name before drafting a quote.");
  return {
    job: project,
    project: {
      id: project.id, title: quoteLabel(project.title, 180) || "Untitled job", updatedAt: project.updatedAt,
      clientContactId: project.clientContactId, buyer, contact: buyer === name ? "" : name,
    },
  };
}

export async function readProjectQuoteDraft(projectId: string) {
  return (await readProjectQuoteDraftWithJob(projectId)).project;
}

export function sameProjectQuoteSelection(left: z.output<typeof ProjectQuoteSelection> | undefined,
  right: z.output<typeof ProjectQuoteSelection> | undefined) {
  return left?.projectId === right?.projectId && left?.clientContactId === right?.clientContactId &&
    left?.projectUpdatedAt === right?.projectUpdatedAt;
}
