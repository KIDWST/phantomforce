import { invoicePayments } from "../finance/invoice-payment-evidence.js";
import { chicagoDate } from "../finance/recorded-business-date.js";
import { listBusinessRecords } from "./business-records.js";
import { CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";
import { isRecordedProjectExpense, projectInvoiceFacts, readChicagoShotsFinancialSources } from "./chicagoshots-project-finances.js";

const pageSize = 20;
const projectIdPattern = /^[A-Za-z0-9_-]{1,120}$/u;
const byTitle = new Intl.Collator("en-US", { sensitivity: "base" });

type OwnerLabor = { totalMinutes: number; rateMinorPerHour: number; currency: string };
type Job = { id: string; title: string; clientLabel: string | null };
type JobTotals = Job & {
  invoiced_minor: number | null;
  received_minor: number | null;
  outstanding_minor: number | null;
  expenses_minor: number | null;
  owner_labor_minor: number | null;
};

export async function readChicagoShotsJobFinanceReport(options: {
  currency?: string;
  page?: number;
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const { asOf = new Date() } = options;
  const today = chicagoDate(asOf);
  const [records, { invoices, ledger }] = await Promise.all([
    listBusinessRecords(CHICAGOSHOTS_TENANT_ID, options.projectsRoot),
    readChicagoShotsFinancialSources(options),
  ]);
  const sources = { invoices: invoices !== null, ledger: ledger !== null };
  const projects = new Map<string, Job>();
  const projectOwnerLabor = new Map<string, OwnerLabor | null>();
  const ids = new Set<string>();
  for (const row of records) {
    if (ids.has(row.id)) throw new Error("Saved project identity is ambiguous.");
    ids.add(row.id);
    if (row.kind !== "project") continue;
    if (typeof row.id !== "string" || !projectIdPattern.test(row.id) ||
        typeof row.title !== "string" || !row.title.trim() || row.title.length > 180) {
      throw new Error("Saved project identity could not be verified.");
    }
    const clientLabel = typeof row.customer === "string" ? row.customer.trim() || null : null;
    projects.set(row.id, { id: row.id, title: row.title, clientLabel });
    projectOwnerLabor.set(row.id, row.metadata.ownerLabor ?? null);
  }

  const projectInvoices = invoices?.filter(row => row.projectId && projects.has(row.projectId) && row.status !== "void") ?? [];
  const paymentGroups = invoices && ledger ? invoicePayments(projectInvoices, ledger, asOf, today) : null;
  const byCurrency = new Map<string, Map<string, JobTotals>>();

  function totalsFor(currency: string, project: Job) {
    let jobs = byCurrency.get(currency);
    if (!jobs) {
      jobs = new Map();
      byCurrency.set(currency, jobs);
    }
    const found = jobs.get(project.id);
    if (found) return found;
    const ownerLabor = projectOwnerLabor.get(project.id);
    const totals = {
      ...project, invoiced_minor: sources.invoices ? 0 : null,
      received_minor: paymentGroups ? 0 : null, outstanding_minor: paymentGroups ? 0 : null,
      expenses_minor: sources.ledger ? 0 : null,
      owner_labor_minor: ownerLabor?.currency === currency
        ? Math.round(ownerLabor.totalMinutes * ownerLabor.rateMinorPerHour / 60) : null,
    };
    jobs.set(project.id, totals);
    return totals;
  }

  for (const invoice of projectInvoices) {
    const project = invoice.projectId && projects.get(invoice.projectId);
    if (!project) continue;
    const { issued, matchedMinor, balanceMinor } = projectInvoiceFacts(invoice, paymentGroups, today);
    if (!issued && !(matchedMinor && matchedMinor > 0)) continue;
    const totals = totalsFor(invoice.currency, project);
    if (issued && totals.invoiced_minor !== null) totals.invoiced_minor += invoice.totalMinor;
    if (matchedMinor !== null && totals.received_minor !== null) totals.received_minor += matchedMinor;
    if (balanceMinor !== null && totals.outstanding_minor !== null) totals.outstanding_minor += balanceMinor;
  }

  for (const row of ledger ?? []) {
    if (!isRecordedProjectExpense(row, today)) continue;
    const project = projects.get(row.projectId);
    if (!project) continue;
    const totals = totalsFor(row.currency, project);
    if (totals.expenses_minor !== null) totals.expenses_minor -= row.amountMinor;
  }

  for (const [projectId, project] of projects) {
    const ownerLabor = projectOwnerLabor.get(projectId);
    if (ownerLabor) totalsFor(ownerLabor.currency, project);
  }

  const currencies = [...byCurrency.keys()].sort();
  const currency = options.currency && byCurrency.has(options.currency)
    ? options.currency : byCurrency.has("USD") ? "USD" : currencies[0] ?? null;
  const rows = currency ? [...(byCurrency.get(currency)?.values() ?? [])] : [];
  rows.sort((left, right) => byTitle.compare(left.title, right.title) || left.id.localeCompare(right.id));
  const total = rows.length;
  const page = Math.min(Math.max(1, options.page ?? 1), Math.max(1, Math.ceil(total / pageSize)));
  const items = rows.slice((page - 1) * pageSize, page * pageSize).map(row => ({
    ...row, net_cash_minor: row.received_minor !== null && row.expenses_minor !== null
      ? row.received_minor - row.expenses_minor : null,
    contribution_after_owner_labor_minor: row.owner_labor_minor !== null &&
        row.received_minor !== null && row.expenses_minor !== null &&
        Number.isSafeInteger(row.received_minor - row.expenses_minor - row.owner_labor_minor)
      ? row.received_minor - row.expenses_minor - row.owner_labor_minor : null,
  }));
  return { today, sources, currencies, currency, page, page_size: pageSize, total, items };
}
