import { getFinanceLedger, type FinanceTransaction } from "../finance/finance-ledger-store.js";
import { invoicePayments, matchedPaymentTotal } from "../finance/invoice-payment-evidence.js";
import { getInvoiceDocument, type Invoice } from "../finance/invoice-store.js";
import { chicagoDate } from "../finance/recorded-business-date.js";
import { listBusinessRecords } from "./business-records.js";
import { businessError, CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";

const previewLimit = 20;

function preview<T>(rows: T[] | null) {
  return rows ? { count: rows.length, items: rows.slice(0, previewLimit) } : null;
}

function byRecentDate(leftDate: string, rightDate: string, leftId: string, rightId: string) {
  return rightDate.localeCompare(leftDate) || leftId.localeCompare(rightId);
}

function expenseRow(row: FinanceTransaction, asOf: Date) {
  const receipt = row.receipt;
  return {
    id: row.id, date: row.date, description: row.description, category: row.category, currency: row.currency,
    amountMinor: -row.amountMinor,
    ...(receipt && Date.parse(receipt.savedAt) <= asOf.getTime() ? {
      receipt: {
        id: receipt.id, reference: receipt.reference, ...(receipt.attachment ? { attachment: receipt.attachment } : {}),
      },
    } : {}),
  };
}

type CurrencyTotals = {
  currency: string;
  invoiced_minor: number | null;
  received_minor: number | null;
  outstanding_minor: number | null;
  expenses_minor: number | null;
  net_cash_minor: number | null;
  owner_labor_minor: number | null;
  contribution_after_owner_labor_minor: number | null;
};

export async function readChicagoShotsFinancialSources(options: {
  invoicesRoot?: string;
  ledgerRoot?: string;
  strictExportReceipts?: boolean;
}) {
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const [invoiceSource, ledgerSource] = await Promise.allSettled([
    getInvoiceDocument(tenantId, "system", options.invoicesRoot, { strictScope: true, strictProjectEvidence: true }),
    getFinanceLedger(tenantId, "system", options.ledgerRoot, {
      strictScope: true, strictMatchedPayment: true, strictProjectEvidence: true,
      strictExportReceipts: options.strictExportReceipts,
    }),
  ]);
  const invoices = invoiceSource.status === "fulfilled" ? invoiceSource.value.invoices : null;
  const ledger = ledgerSource.status === "fulfilled" ? ledgerSource.value.transactions : null;
  const hasUniqueIds = (rows: ReadonlyArray<{ id: string }>) => new Set(rows.map(row => row.id)).size === rows.length;
  return {
    invoices: invoices && hasUniqueIds(invoices) ? invoices : null,
    ledger: ledger && hasUniqueIds(ledger) ? ledger : null,
  };
}

export function projectInvoiceFacts(
  invoice: Invoice, paymentGroups: ReturnType<typeof invoicePayments> | null, today: string,
) {
  const issuedOn = invoice.issuedOn && invoice.issuedOn <= today ? invoice.issuedOn : undefined;
  const issued = Boolean(issuedOn) && (invoice.status === "sent" || invoice.status === "paid");
  const matchedMinor = paymentGroups && invoice.status !== "void"
    ? matchedPaymentTotal(paymentGroups.get(invoice.id) ?? []) : null;
  const balanceMinor = issued && invoice.status === "sent" && matchedMinor !== null
    ? Math.max(0, invoice.totalMinor - matchedMinor) : null;
  return { issuedOn, issued, matchedMinor, balanceMinor };
}

export function isRecordedProjectExpense(row: FinanceTransaction, today: string): row is FinanceTransaction & { projectId: string } {
  return typeof row.projectId === "string" && !row.testMode && !row.voidedAt && row.date <= today;
}

/** Current evidence for a single saved ChicagoShots job. Omit totals when their sources cannot be verified. */
export async function readChicagoShotsProjectFinances(options: {
  projectId: string;
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const tenantId = CHICAGOSHOTS_TENANT_ID;
  const { projectId, asOf = new Date() } = options;
  const today = chicagoDate(asOf);
  const records = await listBusinessRecords(tenantId, options.projectsRoot);
  const matching = records.filter(row => row.id === projectId);
  if (!matching.length || (matching.length === 1 && matching[0].kind !== "project")) return null;
  if (matching.length > 1) {
    throw businessError("PROJECT_FINANCE_IDENTITY_UNAVAILABLE", "The saved project could not be verified.", 503);
  }

  const project = matching[0];
  const ownerLabor = project.metadata.ownerLabor;
  const { invoices: allInvoices, ledger } = await readChicagoShotsFinancialSources(options);
  const projectInvoices = allInvoices?.filter(invoice => invoice.projectId === projectId) ?? null;
  const conflictingInvoiceClient = Boolean(project.clientContactId && projectInvoices?.some(invoice =>
    invoice.clientContactId && invoice.clientContactId !== project.clientContactId));
  const linkedInvoices = projectInvoices && !conflictingInvoiceClient ? projectInvoices : null;
  const paymentGroups = linkedInvoices && ledger
    ? invoicePayments(linkedInvoices.filter(invoice => invoice.status !== "void"), ledger, asOf, today) : null;
  const projectExpenses = ledger?.filter(row => row.projectId === projectId && isRecordedProjectExpense(row, today)) ?? null;
  const conflictingExpenseClient = Boolean(project.clientContactId && projectExpenses?.some(row =>
    row.clientContactId && row.clientContactId !== project.clientContactId));
  const expenses = projectExpenses && !conflictingExpenseClient
    ? projectExpenses.map(row => expenseRow(row, asOf))
      .sort((left, right) => byRecentDate(left.date, right.date, left.id, right.id))
    : null;

  const currencies = new Map<string, CurrencyTotals>();
  function totalsFor(currency: string) {
    const current = currencies.get(currency);
    if (current) return current;
    const totals = {
      currency, invoiced_minor: linkedInvoices ? 0 : null,
      received_minor: paymentGroups ? 0 : null, outstanding_minor: paymentGroups ? 0 : null,
      expenses_minor: expenses ? 0 : null, net_cash_minor: null,
      owner_labor_minor: ownerLabor?.currency === currency
        ? Math.round(ownerLabor.totalMinutes * ownerLabor.rateMinorPerHour / 60) : null,
      contribution_after_owner_labor_minor: null,
    };
    currencies.set(currency, totals);
    return totals;
  }
  const invoices = linkedInvoices?.map(invoice => {
    const { issuedOn, issued, matchedMinor, balanceMinor } = projectInvoiceFacts(invoice, paymentGroups, today);
    if (invoice.status !== "void") {
      const totals = totalsFor(invoice.currency);
      if (issued && totals.invoiced_minor !== null) totals.invoiced_minor += invoice.totalMinor;
      if (matchedMinor !== null && totals.received_minor !== null) totals.received_minor += matchedMinor;
      if (balanceMinor !== null && totals.outstanding_minor !== null) totals.outstanding_minor += balanceMinor;
    }
    return {
      id: invoice.id, number: invoice.number, status: invoice.status, issueDate: invoice.issueDate,
      ...(issuedOn ? { issuedOn } : {}), dueDate: invoice.dueDate, currency: invoice.currency,
      totalMinor: invoice.totalMinor, matchedMinor, balanceMinor,
    };
  }).sort((left, right) => byRecentDate(left.issueDate, right.issueDate, left.id, right.id)) ?? null;

  for (const expense of expenses ?? []) {
    const totals = totalsFor(expense.currency);
    if (totals.expenses_minor !== null) totals.expenses_minor += expense.amountMinor;
  }

  return {
    today, project_version: project.version,
    owner_labor: ownerLabor ? {
      total_minutes: ownerLabor.totalMinutes,
      rate_minor_per_hour: ownerLabor.rateMinorPerHour,
      currency: ownerLabor.currency,
    } : null,
    invoices: preview(invoices), expenses: preview(expenses),
    client_link_conflicts: { invoices: conflictingInvoiceClient, expenses: conflictingExpenseClient },
    currency_totals: [...currencies.values()].map(row => ({
      ...row,
      net_cash_minor: row.received_minor !== null && row.expenses_minor !== null
        ? row.received_minor - row.expenses_minor : null,
      contribution_after_owner_labor_minor: ownerLabor?.currency === row.currency &&
          row.received_minor !== null && row.expenses_minor !== null
        ? row.received_minor - row.expenses_minor - row.owner_labor_minor! : null,
    })).sort((left, right) => left.currency.localeCompare(right.currency)),
  };
}
