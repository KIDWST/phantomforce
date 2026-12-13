import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAccessSession } from "../access/session.js";
import { readFinanceBillingEvidence } from "../finance/finance-ledger-store.js";
import { invoicePayments, matchedPaymentTotal } from "../finance/invoice-payment-evidence.js";
import { chicagoDate, recordedDate } from "../finance/recorded-business-date.js";
import type { Invoice } from "../finance/invoice-store.js";
import { listBusinessRecords, type BusinessRecord } from "./business-records.js";
import { businessCanManage, CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

const tenantId = CHICAGOSHOTS_TENANT_ID;
const recordId = /^[A-Za-z0-9_-]{1,120}$/u;
const createdAt = z.string().datetime({ offset: true });
const outcomesQuery = z.object({
  tenant_id: z.literal(tenantId).optional(),
  days: z.enum(["30", "90"]).default("30").transform(value => value === "90" ? 90 as const : 30 as const),
}).strict();

type OutcomesOptions = {
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
  asOf?: Date;
  days?: 30 | 90;
};

function hasUniqueIds(rows: readonly { id: string }[]) {
  return new Set(rows.map(row => row.id)).size === rows.length;
}

function projectCohort(records: readonly BusinessRecord[], from: string, to: string, asOf: Date) {
  if (records.length > 10_000 || !hasUniqueIds(records)) return null;
  const projects: BusinessRecord[] = [];
  const creationDays = new Set<string>();
  for (const record of records) {
    if (record.kind !== "project") continue;
    const timestamp = createdAt.safeParse(record.createdAt);
    if (typeof record.id !== "string" || !recordId.test(record.id) || !timestamp.success) return null;
    const created = new Date(timestamp.data);
    if (!Number.isFinite(created.getTime())) return null;
    const day = chicagoDate(created);
    if (day < from || day > to || created > asOf) continue;
    projects.push(record);
    creationDays.add(day);
  }
  return { projects, creationDays };
}

function datedOutcome(value: unknown, to: string) {
  if (value == null || value === "") return false;
  const day = recordedDate(value);
  return day && !day.startsWith("0000") ? day <= to : null;
}

function completedProjects(projects: readonly BusinessRecord[], to: string) {
  let completed = 0;
  for (const project of projects) {
    if (typeof project.status !== "string") return null;
    if (project.status.trim().toLowerCase() !== "complete") continue;
    const recorded = datedOutcome(project.completedOn, to);
    if (recorded === null) return null;
    if (recorded) completed += 1;
  }
  return completed;
}

function projectsWithDelivery(records: readonly BusinessRecord[], projectIds: Set<string>, to: string) {
  const delivered = new Set<string>();
  for (const row of records) {
    if (row.kind !== "delivery" || !row.projectId || !projectIds.has(row.projectId)) continue;
    if (typeof row.id !== "string" || !recordId.test(row.id) || typeof row.status !== "string") return null;
    if (row.status.trim().toLowerCase() !== "complete") continue;
    const recorded = datedOutcome(row.deliveredOn, to);
    if (recorded === null) return null;
    if (recorded) delivered.add(row.projectId);
  }
  return delivered.size;
}

export async function readChicagoShotsProjectOutcomes(options: OutcomesOptions = {}) {
  const { asOf = new Date(), days = 30, projectsRoot, invoicesRoot, ledgerRoot } = options;
  const to = chicagoDate(asOf);
  const start = new Date(to + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - days + 1);
  const from = start.toISOString().slice(0, 10);
  const [projectSource, [invoiceSource, ledgerSource]] = await Promise.all([
    listBusinessRecords(tenantId, projectsRoot).catch(() => null),
    readFinanceBillingEvidence({ tenantId, invoicesRoot, ledgerRoot }),
  ]);
  const cohort = projectSource && projectCohort(projectSource, from, to, asOf);
  const projects = cohort?.projects;
  const result = {
    days, from, to,
    projectsStarted: projects?.length ?? null,
    projectCreationDays: cohort?.creationDays.size ?? null,
    projectsCompleted: null as number | null,
    projectsDelivered: null as number | null,
    projectsInvoiced: null as number | null,
    projectsCollected: null as number | null,
    projectsMissingIssueDate: null as number | null,
  };

  if (!projects || !projectSource) return result;
  const projectIds = new Set(projects.map(project => project.id));
  result.projectsCompleted = completedProjects(projects, to);
  result.projectsDelivered = projectsWithDelivery(projectSource, projectIds, to);
  if (invoiceSource.status !== "fulfilled" || !hasUniqueIds(invoiceSource.value.invoices)) return result;

  const invoices = invoiceSource.value.invoices.filter(invoice =>
    invoice.totalMinor > 0 && (invoice.status === "sent" || invoice.status === "paid") &&
    invoice.projectId && projectIds.has(invoice.projectId),
  );
  const transactions = ledgerSource.status === "fulfilled" ? ledgerSource.value.transactions : null;
  const payments = transactions && hasUniqueIds(transactions) &&
    hasUniqueIds(transactions.flatMap(row => row.invoiceMatch ? [row.invoiceMatch] : []))
    ? invoicePayments(invoices, transactions, asOf, to) : null;
  const invoicesByProject = new Map<string, Invoice[]>();
  for (const invoice of invoices) {
    if (!invoice.projectId) continue;
    const group = invoicesByProject.get(invoice.projectId) ?? [];
    group.push(invoice);
    invoicesByProject.set(invoice.projectId, group);
  }

  result.projectsInvoiced = 0;
  result.projectsMissingIssueDate = 0;
  result.projectsCollected = payments ? 0 : null;
  for (const invoices of invoicesByProject.values()) {
    const dated = invoices.filter(invoice => datedOutcome(invoice.issuedOn, to));
    if (dated.length) result.projectsInvoiced += 1;
    if (dated.length !== invoices.length) {
      result.projectsMissingIssueDate += 1;
      continue;
    }
    if (payments && result.projectsCollected !== null && dated.every(invoice =>
      matchedPaymentTotal(payments.get(invoice.id) ?? []) >= invoice.totalMinor,
    )) result.projectsCollected += 1;
  }
  return result;
}

export function registerChicagoShotsProjectOutcomesRoutes(app: FastifyInstance, options: Omit<OutcomesOptions, "asOf" | "days"> & {
  now?: () => Date;
} = {}) {
  app.get("/api/business-workspaces/chicagoshots/project-outcomes", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
  }, async (request, reply) => {
    const session = requireAccessSession(request, reply);
    if (!session) return reply;
    if (session.businessTenantId !== tenantId || !businessCanManage(session, tenantId)) {
      return reply.code(403).send({ ok: false, error: "ChicagoShots owner or admin access is required to view project outcomes." });
    }
    const query = outcomesQuery.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ ok: false, error: "Choose a 30-day or 90-day window." });
    }
    try {
      const outcomes = await readChicagoShotsProjectOutcomes({ ...options, days: query.data.days, asOf: options.now?.() });
      return { ok: true, tenant_id: tenantId, ...outcomes };
    } catch {
      return reply.code(503).send({ ok: false, error: "Saved project outcomes could not be verified." });
    }
  });
}
