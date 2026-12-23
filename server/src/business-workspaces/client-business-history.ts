import { z } from "zod";
import { getFinanceLedger, type FinanceTransaction } from "../finance/finance-ledger-store.js";
import { chicagoDate, invoicePayments, matchedPaymentTotal, recordedDate } from "../finance/invoice-payment-evidence.js";
import { getInvoiceDocument, type Invoice } from "../finance/invoice-store.js";
import { listBusinessRecords, type BusinessRecord } from "./business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";
import { isRecordedProjectExpense } from "./chicagoshots-project-finances.js";

const projectIdentity = z.object({ id: z.string().min(1), title: z.string().min(1), status: z.string() });
const verifiedProjectIdentity = projectIdentity.extend({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/u),
  clientContactId: z.string().uuid().nullish(),
});
const nativeRecordId = z.string().uuid();
const deliveryTitle = z.string().trim().min(1).max(180);
const recordVersion = z.number().int().positive().safe();
const deliveredRecord = z.object({
  id: nativeRecordId, projectId: nativeRecordId, title: deliveryTitle, status: z.string(), deliveredOn: z.string().date(),
  version: recordVersion,
});

type Project = z.infer<typeof projectIdentity> & { due: string | null; completedOn: string | null };
type CurrencyTotals = {
  currency: string;
  billedMinor: number | null;
  collectedMinor: number | null;
  outstandingMinor: number | null;
  costMinor: number | null;
  netCashMinor: number | null;
};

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

function duplicateIds(rows: readonly { id: string }[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) duplicates.add(row.id);
    seen.add(row.id);
  }
  return duplicates;
}

function recordedDeliveries(records: BusinessRecord[], linkedProjects: BusinessRecord[], duplicates: Set<string>, today: string) {
  const projectIds = new Set(linkedProjects.filter(project =>
    verifiedProjectIdentity.safeParse(project).success && nativeRecordId.safeParse(project.id).success
      && deliveryTitle.safeParse(project.title).success && recordVersion.safeParse(project.version).success,
  ).map(project => project.id));
  const rows = records.flatMap(record => {
    if (record.kind !== "delivery" || duplicates.has(record.id)) return [];
    const parsed = deliveredRecord.safeParse(record);
    if (!parsed.success) return [];
    const { id, projectId, title, status, deliveredOn } = parsed.data;
    if (status.trim().toLowerCase() !== "complete" || !projectIds.has(projectId) || deliveredOn.startsWith("0000") || deliveredOn > today) return [];
    return [{ id, projectId, title, deliveredOn }];
  }).sort((left, right) => right.deliveredOn.localeCompare(left.deliveredOn) || left.id.localeCompare(right.id));
  return { count: rows.length, items: rows.slice(0, 50) };
}

async function readHistoryInvoices(tenantId: string, root: string | undefined, chicagoShots: boolean) {
  if (chicagoShots) {
    try {
      const { invoices } = await getInvoiceDocument(tenantId, "system", root, { strictScope: true, strictClientEvidence: true });
      const duplicates = duplicateIds(invoices);
      return {
        rows: duplicates.size ? invoices.filter(row => !duplicates.has(row.id)) : invoices,
        verified: duplicates.size === 0,
      };
    } catch {
      // The earlier direct-link read is still useful without full financial evidence.
    }
  }
  const { invoices } = await getInvoiceDocument(tenantId, "system", root, { strictScope: true });
  const duplicates = chicagoShots ? duplicateIds(invoices) : null;
  return { rows: duplicates?.size ? invoices.filter(row => !duplicates.has(row.id)) : invoices, verified: false };
}

async function readHistoryLedger(tenantId: string, root: string | undefined, chicagoShots: boolean) {
  const read = async (options: { strictMatchedPayment?: boolean; strictProjectEvidence?: boolean }) => {
    const document = await getFinanceLedger(tenantId, "system", root, { strictScope: true, ...options });
    return document.tenantId === tenantId && (!chicagoShots || duplicateIds(document.transactions).size === 0)
      ? document.transactions : null;
  };
  if (!chicagoShots) return { payments: await read({}), costs: null };
  try {
    const transactions = await read({ strictMatchedPayment: true, strictProjectEvidence: true });
    return { payments: transactions, costs: transactions };
  } catch {
    const [payments, costs] = await Promise.allSettled([read({ strictMatchedPayment: true }), read({ strictProjectEvidence: true })]);
    return {
      payments: payments.status === "fulfilled" ? payments.value : null,
      costs: costs.status === "fulfilled" ? costs.value : null,
    };
  }
}

function clientFinanceSummary(
  today: string, invoices: Invoice[] | null, payments: ReturnType<typeof invoicePayments> | null,
  costs: FinanceTransaction[] | null,
) {
  const billable = invoices?.filter(invoice => {
    const issuedOn = invoice.issuedOn ?? recordedDate(invoice.issueDate);
    return (invoice.status === "sent" || invoice.status === "paid") && issuedOn && issuedOn <= today;
  });
  const invoiceCoverage = Boolean(billable && billable.every(invoice => invoice.totalMinor >= 0));
  const coverage = { invoices: invoiceCoverage, payments: invoiceCoverage && payments !== null, costs: costs !== null };
  const totals = new Map<string, CurrencyTotals>();
  function totalsFor(currency: string) {
    const found = totals.get(currency);
    if (found) return found;
    const row = {
      currency, billedMinor: coverage.invoices ? 0 : null, collectedMinor: coverage.payments ? 0 : null,
      outstandingMinor: coverage.payments ? 0 : null, costMinor: coverage.costs ? 0 : null, netCashMinor: null,
    };
    totals.set(currency, row);
    return row;
  }

  if (coverage.invoices && billable) {
    for (const invoice of billable) {
      const row = totalsFor(invoice.currency);
      if (row.billedMinor !== null) row.billedMinor += invoice.totalMinor;
      if (invoice.status === "sent" && row.outstandingMinor !== null) {
        row.outstandingMinor += Math.max(0, invoice.totalMinor - matchedPaymentTotal(payments?.get(invoice.id) ?? []));
      }
    }
  }
  if (coverage.payments && invoices && payments) {
    for (const invoice of invoices) {
      if (invoice.status === "void") continue;
      const matched = matchedPaymentTotal(payments.get(invoice.id) ?? []);
      if (matched === 0) continue;
      const row = totalsFor(invoice.currency);
      if (row.collectedMinor !== null) row.collectedMinor += matched;
    }
  }
  for (const cost of costs ?? []) {
    const row = totalsFor(cost.currency);
    if (row.costMinor !== null) row.costMinor -= cost.amountMinor;
  }
  for (const row of totals.values()) {
    if (row.collectedMinor !== null && row.costMinor !== null) row.netCashMinor = row.collectedMinor - row.costMinor;
  }

  return { through: today, coverage, totals: [...totals.values()].sort((left, right) => left.currency.localeCompare(right.currency)) };
}

/** Read payment evidence and exact saved contact links for an already verified business contact. */
export async function readClientBusinessHistory(options: {
  tenantId: string;
  contactId: string;
  relatedContactIds?: string[];
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const { tenantId, contactId, asOf = new Date() } = options;
  const contactIds = new Set([contactId, ...(options.relatedContactIds ?? [])].filter(value => nativeRecordId.safeParse(value).success));
  const today = chicagoDate(asOf);
  const chicagoShots = tenantId === CHICAGOSHOTS_TENANT_ID;
  const [projectSource, invoiceSource, ledgerSource] = await Promise.allSettled([
    listBusinessRecords(tenantId, options.projectsRoot),
    readHistoryInvoices(tenantId, options.invoicesRoot, chicagoShots),
    readHistoryLedger(tenantId, options.ledgerRoot, chicagoShots),
  ]);

  const projectRecords = projectSource.status === "fulfilled" ? projectSource.value : null;
  const projectDuplicates = chicagoShots && projectRecords ? duplicateIds(projectRecords) : null;
  const projectEvidence = chicagoShots && projectRecords !== null && projectDuplicates?.size === 0
    && projectRecords.every(row => row.kind !== "project" || verifiedProjectIdentity.safeParse(row).success);
  const linkedProjects = projectRecords
    ? projectRecords.filter(row => row.kind === "project" && row.clientContactId && contactIds.has(row.clientContactId) && !projectDuplicates?.has(row.id))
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
  const deliveries = projectRecords && linkedProjects && projectDuplicates && projects
    ? recordedDeliveries(projectRecords, linkedProjects, projectDuplicates, today) : null;
  const projectIds = new Set(projectEvidence ? linkedProjects?.map(row => row.id) : undefined);
  const invoiceEvidence = invoiceSource.status === "fulfilled" && invoiceSource.value.verified;
  const attributedProject = (invoice: Invoice) => invoiceEvidence && !invoice.clientContactId
    && invoice.projectId && projectIds.has(invoice.projectId) ? invoice.projectId : undefined;
  const invoices = invoiceSource.status === "fulfilled"
    ? invoiceSource.value.rows.filter(row => (row.clientContactId && contactIds.has(row.clientContactId)) || attributedProject(row))
    : null;
  const ledger = ledgerSource.status === "fulfilled" ? ledgerSource.value : null;
  const grouped = invoices && ledger?.payments ? invoicePayments(invoices, ledger.payments, asOf, today) : null;
  const costs = projectEvidence && ledger?.costs
    ? ledger.costs.filter(row => isRecordedProjectExpense(row, today) && projectIds.has(row.projectId))
    : null;
  const verifiedCosts = costs?.every(row => !row.clientContactId || contactIds.has(row.clientContactId)) ? costs : null;

  return {
    projects,
    ...(chicagoShots ? { deliveries } : {}),
    invoices: invoices?.map(invoice => {
      const payments = grouped ? (grouped.get(invoice.id) ?? []).sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id)) : null;
      const matchedMinor = payments ? matchedPaymentTotal(payments) : null;
      const issuedOn = recordedDate(invoice.issuedOn);
      const linkedProjectId = attributedProject(invoice);
      return {
        id: invoice.id, number: invoice.number, issueDate: invoice.issueDate, dueDate: invoice.dueDate, status: invoice.status,
        ...(issuedOn && issuedOn <= today ? { issuedOn } : {}),
        ...(linkedProjectId ? { linkedViaProject: true as const, linkedProjectId } : {}),
        totalMinor: invoice.totalMinor, currency: invoice.currency, matchedMinor,
        balanceMinor: matchedMinor === null || invoice.status === "void" ? null : Math.max(0, invoice.totalMinor - matchedMinor),
        payments,
      };
    }).sort((left, right) => right.issueDate.localeCompare(left.issueDate) || left.id.localeCompare(right.id)) ?? null,
    ...(chicagoShots ? { finance: clientFinanceSummary(today, projectEvidence && invoiceEvidence ? invoices : null, grouped, verifiedCosts) } : {}),
  };
}
