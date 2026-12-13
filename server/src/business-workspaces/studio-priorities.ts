import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAccessSession } from "../access/session.js";
import { getFinanceLedger } from "../finance/finance-ledger-store.js";
import { chicagoDate, invoicePayments, matchedPaymentTotal, recordedDate } from "../finance/invoice-payment-evidence.js";
import { getInvoiceDocument, type Invoice } from "../finance/invoice-store.js";
import { CHICAGOSHOTS_DELIVERY_STAGES, CHICAGOSHOTS_PROJECT_STAGES, listBusinessRecords, type BusinessRecord } from "./business-records.js";
import { readProposalDocument } from "../proposals/proposal-store.js";
import { businessCanManage, CHICAGOSHOTS_TENANT_ID, selectedBusinessTenant } from "./business-scope.js";

const activeProjectStages = new Set<string>(CHICAGOSHOTS_PROJECT_STAGES.filter(stage => stage !== "complete"));
const activeDeliveryStages = new Set<string>(CHICAGOSHOTS_DELIVERY_STAGES.filter(stage => stage !== "complete"));
const projectIdentity = z.object({ id: z.string().min(1), title: z.string().min(1), status: z.string() });
const deliveryLabel = z.string().trim().min(1).max(180);
const recordVersion = z.number().int().positive().safe();
const linkedDelivery = z.object({
  id: z.string().uuid(), projectId: z.string().uuid(), title: deliveryLabel, status: z.string(), version: recordVersion,
});
const contactId = z.string().uuid();
const projectStatuses = new Set<string>(CHICAGOSHOTS_PROJECT_STAGES);
const unbilledProjectLimit = 10_000;
const unverifiedUnbilledProjects = "Saved project and invoice links could not be verified.";
const queueProjectIdentity = projectIdentity.extend({
  id: z.string().uuid(), title: z.string().trim().min(1).max(180), version: recordVersion,
  status: z.string().refine(status => projectStatuses.has(status.trim().toLowerCase())),
  customer: z.string().max(180).nullish(), clientContactId: contactId.nullish(),
});

function priorityLane<T>(rows: T[]) {
  return { count: rows.length, items: rows.slice(0, 3) };
}

function linkedDeliveryPriorities(records: BusinessRecord[], through: string) {
  const recordById = new Map<string, BusinessRecord | null>();
  for (const record of records) {
    recordById.set(record.id, recordById.has(record.id) ? null : record);
  }
  const rows = records.flatMap(record => {
    if (record.kind !== "delivery" || recordById.get(record.id) !== record) return [];
    const delivery = linkedDelivery.safeParse(record);
    if (!delivery.success || !activeDeliveryStages.has(delivery.data.status.trim().toLowerCase())) return [];
    const due = recordedDate(record.due);
    if (!due || due > through) return [];
    const project = recordById.get(delivery.data.projectId);
    const projectTitle = deliveryLabel.safeParse(project?.title);
    if (project?.kind !== "project" || typeof project.status !== "string" || !projectTitle.success || !recordVersion.safeParse(project.version).success) return [];
    return [{ id: delivery.data.id, projectId: project.id, title: delivery.data.title, projectTitle: projectTitle.data, due }];
  }).sort((left, right) => left.due.localeCompare(right.due) || left.id.localeCompare(right.id));
  return priorityLane(rows);
}

function unbilledProjects(projects: BusinessRecord[], invoices: Invoice[], today: string) {
  const linkedProjects = new Set(invoices.filter(row => row.status !== "void").map(row => row.projectId));
  return projects.flatMap(row => {
    if (row.status.trim().toLowerCase() !== "complete" || linkedProjects.has(row.id)) return [];
    const clientLabel = typeof row.customer === "string" ? row.customer.trim() || null : null;
    if (!clientLabel && !contactId.safeParse(row.clientContactId).success) return [];
    const completion = recordedDate(row.completedOn);
    return [{ id: row.id, version: row.version, title: row.title, clientLabel,
      completedOn: completion && completion <= today ? completion : null }];
  }).sort((left, right) => (right.completedOn || "").localeCompare(left.completedOn || "") || left.id.localeCompare(right.id));
}

type UnbilledProjectSourceOptions = {
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
};

export async function readChicagoShotsUnbilledProjects(options: UnbilledProjectSourceOptions = {}) {
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const [records, invoiceDocument] = await Promise.all([
    listBusinessRecords(tenantId, options.projectsRoot),
    getInvoiceDocument(tenantId, "system", options.invoicesRoot, { strictScope: true, strictProjectEvidence: true }),
  ]);
  const recordCounts = new Map<string, number>();
  for (const record of records) recordCounts.set(record.id, (recordCounts.get(record.id) ?? 0) + 1);
  const projects = records.filter(row => row.kind === "project");
  const { invoices } = invoiceDocument;
  if (projects.some(project => recordCounts.get(project.id) !== 1 || !queueProjectIdentity.safeParse(project).success) ||
      new Set(invoices.map(invoice => invoice.id)).size !== invoices.length) {
    throw new Error(unverifiedUnbilledProjects);
  }
  const unbilled = unbilledProjects(projects, invoices, chicagoDate(options.asOf ?? new Date()));
  if (unbilled.length > unbilledProjectLimit) throw new Error(unverifiedUnbilledProjects);
  return unbilled.map(({ id, version }) => ({ id, version }));
}

export function registerChicagoShotsUnbilledProjectsRoute(app: FastifyInstance, options: UnbilledProjectSourceOptions = {}) {
  app.get("/api/business-workspaces/chicagoshots/unbilled-projects", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
  }, async (request, reply) => {
    const session = requireAccessSession(request, reply);
    if (!session) return reply;
    const tenantId = session.businessTenantId;
    if (tenantId !== CHICAGOSHOTS_TENANT_ID || !businessCanManage(session, tenantId)) {
      return reply.code(403).send({ ok: false, error: "ChicagoShots owner or admin access is required to view unbilled projects." });
    }
    try {
      return { ok: true, tenant_id: tenantId, projects: await readChicagoShotsUnbilledProjects(options) };
    } catch {
      return reply.code(503).send({ ok: false, code: "UNBILLED_PROJECTS_UNAVAILABLE", error: unverifiedUnbilledProjects });
    }
  });
}

const quotePreviewId = z.string().regex(/^[a-z0-9_-]{1,120}$/iu);

async function readAwaitingQuotes(today: string, root?: string) {
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const document = await readProposalDocument(tenantId, root, { strictQuoteFollowUps: true });
  const rows = (document?.proposals ?? []).flatMap(quote => {
    if (quote.tenantId !== tenantId || quote.pkg !== "custom" || quote.status !== "sent" || quote.acceptanceReceipt) return [];
    const version = quote.versions.find(candidate => candidate.id === quote.activeVersionId);
    const receipt = version && quote.sentReceipts?.find(candidate =>
      candidate.tenantId === tenantId && candidate.proposalId === quote.id &&
      candidate.versionId === version.id && candidate.payloadHash === version.payloadHash);
    if (!version || !receipt || receipt.sentOn > today) return [];
    return [{ id: quotePreviewId.parse(quote.id), versionId: quotePreviewId.parse(version.id),
      buyer: version.client, title: version.projectSource?.title ?? null, sentOn: receipt.sentOn }];
  });
  rows.sort((left, right) => left.sentOn.localeCompare(right.sentOn) || left.id.localeCompare(right.id));
  return priorityLane(rows);
}

type StudioPrioritySourceOptions = UnbilledProjectSourceOptions & { ledgerRoot?: string; proposalsRoot?: string };

export function registerChicagoShotsStudioPrioritiesRoute(app: FastifyInstance, options: StudioPrioritySourceOptions = {}) {
  app.get("/api/business-workspaces/chicagoshots/studio-priorities", {
    onRequest: async (_request, reply) => { reply.header("Cache-Control", "private, no-store"); },
  }, async (request, reply) => {
    const session = requireAccessSession(request, reply);
    if (!session) return reply;
    const tenantId = selectedBusinessTenant(session);
    if (tenantId !== CHICAGOSHOTS_TENANT_ID) return reply.code(403).send({ ok: false, error: "business_scope_mismatch" });
    const canManageBilling = businessCanManage(session, tenantId);
    const role = session.memberships?.find(membership => membership.orgId === tenantId)?.role ?? session.orgRole;
    if (!canManageBilling && role !== "member") {
      return reply.code(403).send({ ok: false, error: "studio_staff_required" });
    }
    return { ok: true, tenant_id: tenantId, ...await readStudioPriorities({ ...options, canManageBilling }) };
  });
}

export async function readStudioPriorities(options: StudioPrioritySourceOptions & { canManageBilling: boolean }) {
  const { canManageBilling, asOf = new Date() } = options;
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const today = chicagoDate(asOf);
  const horizon = new Date(today + "T00:00:00Z");
  horizon.setUTCDate(horizon.getUTCDate() + 7);
  const through = horizon.toISOString().slice(0, 10);
  const [projectSource, invoiceSource, ledgerSource, quoteSource] = await Promise.allSettled([
    listBusinessRecords(tenantId, options.projectsRoot),
    canManageBilling ? getInvoiceDocument(tenantId, "system", options.invoicesRoot, { strictScope: true }) : null,
    canManageBilling ? getFinanceLedger(tenantId, "system", options.ledgerRoot, { strictScope: true, strictMatchedPayment: true }) : null,
    canManageBilling ? readAwaitingQuotes(today, options.proposalsRoot) : null,
  ]);

  const records = projectSource.status === "fulfilled" ? projectSource.value : null;
  const storedProjects = records?.filter(row => row.kind === "project") ?? null;
  const projects = storedProjects?.every(row => projectIdentity.safeParse(row).success) ? storedProjects : null;
  const invoices = invoiceSource.status === "fulfilled" ? invoiceSource.value?.invoices ?? null : null;
  const ledger = ledgerSource.status === "fulfilled" ? ledgerSource.value : null;

  const dueProjects = projects?.flatMap(row => {
    const due = recordedDate(row.due);
    return activeProjectStages.has(row.status.trim().toLowerCase()) && due && due <= through
      ? [{ id: row.id, title: row.title, due }]
      : [];
  }).sort((left, right) => left.due.localeCompare(right.due) || left.id.localeCompare(right.id));

  const unbilledWork = projects && invoices ? unbilledProjects(projects, invoices, today)
    .map(({ id, title, clientLabel, completedOn }) => ({ id, title, clientLabel, completedOn })) : null;

  const invoiceDrafts = invoices && new Set(invoices.map(row => row.id)).size === invoices.length
    ? invoices.filter(row => row.status === "draft" && !row.issuedOn).map(row => ({
      id: row.id, number: row.number, issueDate: row.issueDate, currency: row.currency,
      totalMinor: row.totalMinor, clientLabel: row.clientCompany || row.clientName || null,
    })).sort((left, right) => left.issueDate.localeCompare(right.issueDate) || left.id.localeCompare(right.id))
    : null;

  const sentOverdue = invoices?.filter(invoice => invoice.status === "sent" && invoice.dueDate < today && invoice.totalMinor > 0);
  const payments = sentOverdue && ledger ? invoicePayments(sentOverdue, ledger.transactions, asOf, today) : null;
  const overdueInvoices = sentOverdue && payments
    ? sentOverdue.flatMap(invoice => {
      const balanceMinor = invoice.totalMinor - matchedPaymentTotal(payments.get(invoice.id) ?? []);
      return balanceMinor > 0 ? [{
        id: invoice.id, number: invoice.number, dueDate: invoice.dueDate, balanceMinor, currency: invoice.currency,
      }] : [];
    }).sort((left, right) => left.dueDate.localeCompare(right.dueDate) || left.id.localeCompare(right.id))
    : null;

  return {
    today, through, canManageBilling,
    dueProjects: dueProjects ? priorityLane(dueProjects) : null,
    dueDeliveries: records ? linkedDeliveryPriorities(records, through) : null,
    unbilledWork: unbilledWork ? priorityLane(unbilledWork) : null,
    invoiceDrafts: invoiceDrafts ? priorityLane(invoiceDrafts) : null,
    overdueInvoices: overdueInvoices ? priorityLane(overdueInvoices) : null,
    awaitingQuotes: quoteSource.status === "fulfilled" ? quoteSource.value : null,
  };
}
