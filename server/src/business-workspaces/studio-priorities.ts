import { z } from "zod";
import { getFinanceLedger } from "../finance/finance-ledger-store.js";
import { chicagoDate, invoicePayments, matchedPaymentTotal, recordedDate } from "../finance/invoice-payment-evidence.js";
import { getInvoiceDocument } from "../finance/invoice-store.js";
import { CHICAGOSHOTS_PROJECT_STAGES, listBusinessRecords } from "./business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

const activeProjectStages = new Set<string>(CHICAGOSHOTS_PROJECT_STAGES.filter(stage => stage !== "complete"));
const projectIdentity = z.object({ id: z.string().min(1), title: z.string().min(1), status: z.string() });
const contactId = z.string().uuid();

function priorityLane<T>(rows: T[]) {
  return { count: rows.length, items: rows.slice(0, 3) };
}

export async function readStudioPriorities(options: {
  canManageBilling: boolean;
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const { canManageBilling, asOf = new Date() } = options;
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const today = chicagoDate(asOf);
  const horizon = new Date(today + "T00:00:00Z");
  horizon.setUTCDate(horizon.getUTCDate() + 7);
  const through = horizon.toISOString().slice(0, 10);
  const [projectSource, invoiceSource, ledgerSource] = await Promise.allSettled([
    listBusinessRecords(tenantId, options.projectsRoot),
    canManageBilling ? getInvoiceDocument(tenantId, "system", options.invoicesRoot, { strictScope: true }) : null,
    canManageBilling ? getFinanceLedger(tenantId, "system", options.ledgerRoot, { strictScope: true, strictMatchedPayment: true }) : null,
  ]);

  const storedProjects = projectSource.status === "fulfilled" ? projectSource.value.filter(row => row.kind === "project") : null;
  const projects = storedProjects?.every(row => projectIdentity.safeParse(row).success) ? storedProjects : null;
  const invoices = invoiceSource.status === "fulfilled" ? invoiceSource.value?.invoices ?? null : null;
  const ledger = ledgerSource.status === "fulfilled" ? ledgerSource.value : null;

  const dueProjects = projects?.flatMap(row => {
    const due = recordedDate(row.due);
    return activeProjectStages.has(row.status.trim().toLowerCase()) && due && due <= through
      ? [{ id: row.id, title: row.title, due }]
      : [];
  }).sort((left, right) => left.due.localeCompare(right.due) || left.id.localeCompare(right.id));

  const invoicedProjectIds = invoices ? new Set(invoices.filter(row => row.status !== "void").map(row => row.projectId)) : null;
  const unbilledWork = projects && invoicedProjectIds ? projects.flatMap(row => {
    if (row.status.trim().toLowerCase() !== "complete" || invoicedProjectIds.has(row.id)) return [];
    const clientLabel = typeof row.customer === "string" ? row.customer.trim() || null : null;
    if (!clientLabel && !contactId.safeParse(row.clientContactId).success) return [];
    const completion = recordedDate(row.completedOn);
    return [{ id: row.id, title: row.title, clientLabel, completedOn: completion && completion <= today ? completion : null }];
  }).sort((left, right) => (right.completedOn || "").localeCompare(left.completedOn || "") || left.id.localeCompare(right.id)) : null;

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
    unbilledWork: unbilledWork ? priorityLane(unbilledWork) : null,
    invoiceDrafts: invoiceDrafts ? priorityLane(invoiceDrafts) : null,
    overdueInvoices: overdueInvoices ? priorityLane(overdueInvoices) : null,
  };
}
