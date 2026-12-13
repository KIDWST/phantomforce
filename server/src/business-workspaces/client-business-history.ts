import { z } from "zod";
import { getFinanceLedger } from "../finance/finance-ledger-store.js";
import { chicagoDate, invoicePayments, matchedPaymentTotal, recordedDate } from "../finance/invoice-payment-evidence.js";
import { getInvoiceDocument } from "../finance/invoice-store.js";
import { listBusinessRecords } from "./business-records.js";

const projectIdentity = z.object({ id: z.string().min(1), title: z.string().min(1), status: z.string() });

type Project = z.infer<typeof projectIdentity> & { due: string | null; completedOn: string | null };

function compareProjects(left: Project, right: Project) {
  const leftComplete = left.status === "complete";
  const rightComplete = right.status === "complete";
  if (leftComplete !== rightComplete) return leftComplete ? 1 : -1;
  if (leftComplete) {
    return (right.completedOn || "").localeCompare(left.completedOn || "") || left.id.localeCompare(right.id);
  }
  if (left.due && right.due) return left.due.localeCompare(right.due) || left.id.localeCompare(right.id);
  if (left.due !== right.due) return left.due ? -1 : 1;
  return left.id.localeCompare(right.id);
}

/** Read payment evidence and exact saved contact links for an already verified business contact. */
export async function readClientBusinessHistory(options: {
  tenantId: string;
  contactId: string;
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const { tenantId, contactId, asOf = new Date() } = options;
  const today = chicagoDate(asOf);
  const [projectSource, invoiceSource, ledgerSource] = await Promise.allSettled([
    listBusinessRecords(tenantId, options.projectsRoot),
    getInvoiceDocument(tenantId, "system", options.invoicesRoot, { strictScope: true }),
    getFinanceLedger(tenantId, "system", options.ledgerRoot, { strictScope: true }),
  ]);

  const linkedProjects = projectSource.status === "fulfilled"
    ? projectSource.value.filter(row => row.kind === "project" && row.clientContactId === contactId)
    : null;
  const projects = linkedProjects && linkedProjects.every(row => projectIdentity.safeParse(row).success)
    ? linkedProjects.map(row => {
      const completed = recordedDate(row.completedOn);
      return {
        id: row.id, title: row.title, status: row.status, due: recordedDate(row.due),
        completedOn: completed && completed <= today ? completed : null,
      };
    })
    .sort(compareProjects)
    : null;
  const invoices = invoiceSource.status === "fulfilled"
    ? invoiceSource.value.invoices.filter(row => row.clientContactId === contactId)
    : null;
  const ledger = ledgerSource.status === "fulfilled" && ledgerSource.value.tenantId === tenantId ? ledgerSource.value : null;
  const grouped = invoices && ledger ? invoicePayments(invoices, ledger.transactions, asOf, today) : null;

  return {
    projects,
    invoices: invoices?.map(invoice => {
      const payments = grouped ? (grouped.get(invoice.id) ?? []).sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id)) : null;
      const matchedMinor = payments ? matchedPaymentTotal(payments) : null;
      const issuedOn = recordedDate(invoice.issuedOn);
      return {
        id: invoice.id, number: invoice.number, issueDate: invoice.issueDate, dueDate: invoice.dueDate, status: invoice.status,
        ...(issuedOn && issuedOn <= today ? { issuedOn } : {}),
        totalMinor: invoice.totalMinor, currency: invoice.currency, matchedMinor,
        balanceMinor: matchedMinor === null || invoice.status === "void" ? null : Math.max(0, invoice.totalMinor - matchedMinor),
        payments,
      };
    }).sort((left, right) => right.issueDate.localeCompare(left.issueDate) || left.id.localeCompare(right.id)) ?? null,
  };
}
