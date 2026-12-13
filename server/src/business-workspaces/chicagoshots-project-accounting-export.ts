import { createHash } from "node:crypto";
import { z } from "zod";
import { invoicePayments, matchedPaymentTotal } from "../finance/invoice-payment-evidence.js";
import { chicagoDate } from "../finance/recorded-business-date.js";
import { isProjectExpenseCategory, type FinanceTransaction } from "../finance/finance-ledger-store.js";
import { OriginalInvoiceNumber, type Invoice } from "../finance/invoice-store.js";
import { listBusinessRecords } from "./business-records.js";
import { businessError, CHICAGOSHOTS_TENANT_ID as tenantId } from "./business-scope.js";
import { isRecordedProjectExpense, readChicagoShotsFinancialSources } from "./chicagoshots-project-finances.js";

const exportProject = z.object({
  title: z.string().min(1).max(180).refine(value => Boolean(value.trim())),
  version: z.number().int().positive().safe(),
  clientContactId: z.string().uuid().nullish(),
});

function unverified() {
  return businessError("PROJECT_ACCOUNTING_EXPORT_UNAVAILABLE", "Saved project accounting records could not be verified.", 503);
}

function transactionView(row: FinanceTransaction, asOf: Date) {
  const receipt = row.receipt && Date.parse(row.receipt.savedAt) <= asOf.getTime() ? row.receipt : undefined;
  return {
    id: row.id, tenantId: row.tenantId, date: row.date, description: row.description,
    category: row.category, account: row.account, currency: row.currency, amountMinor: row.amountMinor,
    source: row.source, reconciliationStatus: row.reconciliationStatus, testMode: row.testMode, voidedAt: row.voidedAt,
    ...(row.projectId ? { projectId: row.projectId, projectTitle: row.projectTitle } : {}),
    ...(row.clientContactId ? { clientContactId: row.clientContactId } : {}),
    ...(row.invoiceMatch ? { invoiceMatch: row.invoiceMatch } : {}),
    ...(receipt ? { receipt: {
      id: receipt.id, reference: receipt.reference,
      ...(receipt.attachment ? { attachment: receipt.attachment } : {}),
    } } : {}),
  };
}

function invoiceView(row: Invoice) {
  const legacyNumber = row.source === "document_analysis"
    ? /^Original invoice number: ([^\r\n]*)/u.exec(row.notes)?.[1]
    : undefined;
  const originalNumber = OriginalInvoiceNumber.safeParse(
    row.originalInvoiceNumber === undefined ? legacyNumber : row.originalInvoiceNumber,
  );
  return {
    id: row.id, tenantId: row.tenantId, number: row.number, status: row.status,
    clientName: row.clientName, clientCompany: row.clientCompany, clientContactId: row.clientContactId,
    projectId: row.projectId, issueDate: row.issueDate, issuedOn: row.issuedOn, dueDate: row.dueDate,
    currency: row.currency, totalMinor: row.totalMinor,
    ...(row.originalAttachment ? { originalAttachment: row.originalAttachment } : {}),
    ...(originalNumber.success ? { originalInvoiceNumber: originalNumber.data } : {}),
  };
}

/** Full saved evidence for this job. The archive date range is applied after reading the verified source. */
export async function readChicagoShotsProjectAccountingExport(options: {
  projectId: string;
  asOf?: Date;
  projectsRoot?: string;
  invoicesRoot?: string;
  ledgerRoot?: string;
}) {
  const { projectId, asOf = new Date() } = options;
  const today = chicagoDate(asOf);
  const records = await listBusinessRecords(tenantId, options.projectsRoot);
  const matching = records.filter(row => row.id === projectId);
  if (matching.length === 0 || (matching.length === 1 && matching[0].kind !== "project")) return null;
  if (matching.length !== 1) throw unverified();
  const saved = exportProject.safeParse(matching[0]);
  if (!saved.success) throw unverified();

  const { invoices: allInvoices, ledger } = await readChicagoShotsFinancialSources({ ...options, strictExportReceipts: true });
  if (!allInvoices || !ledger) throw unverified();

  const linked = allInvoices.filter(invoice => invoice.projectId === projectId && invoice.status !== "void");
  const matches = invoicePayments(linked, ledger, asOf, today);
  if (linked.some(row => {
    const payments = matches.get(row.id);
    return payments && matchedPaymentTotal(payments) > row.totalMinor;
  })) throw unverified();
  const paymentIds = new Set([...matches.values()].flatMap(rows => rows.map(row => row.id)));
  const project = { id: projectId, title: saved.data.title };
  const transactions = ledger.filter(row => paymentIds.has(row.id) ||
    (row.projectId === projectId && row.amountMinor < 0 && isRecordedProjectExpense(row, today)
      && isProjectExpenseCategory(row.category)));
  const invoices = linked.filter(row => matches.has(row.id) ||
    ((row.status === "sent" || row.status === "paid") && (row.issuedOn ?? row.issueDate) <= today));

  // Explicit client links must agree with current project identity. Older rows may have no client ID.
  if ([...transactions, ...invoices].some(row => row.clientContactId && row.clientContactId !== saved.data.clientContactId)) {
    throw unverified();
  }
  const document = {
    schemaVersion: 1 as const, tenantId,
    transactions: transactions.sort((a, b) => a.id.localeCompare(b.id)).map(row => transactionView(row, asOf)),
  };
  const invoiceRows = invoices.sort((a, b) => a.id.localeCompare(b.id)).map(invoiceView);
  const exportRevision = createHash("sha256").update(JSON.stringify({
    project, version: saved.data.version, document, invoices: invoiceRows,
  })).digest("hex");
  return {
    project, export_revision: exportRevision, as_of: asOf.toISOString(), today,
    document, invoices: invoiceRows,
  };
}
