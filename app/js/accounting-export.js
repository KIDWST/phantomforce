import { financeReceiptAttachmentView } from "./financeledger.js?v=phantom-live-20261212-333";
import { canMatchInvoicePayment, invoicePaymentMatchView } from "./invoice-payments.js?v=phantom-live-20261212-333";

const tenantPattern = /^[a-z0-9][a-z0-9_.-]{0,79}$/iu;
const currencyPattern = /^[A-Z]{3}$/u;
const datePattern = /^\d{4}-\d{2}-\d{2}$/u;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const invoiceStatuses = new Set(["draft", "sent", "paid", "void"]);
const reconciliationStatuses = new Set(["unreconciled", "matched", "reconciled"]);
const receiptExtensions = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
};
const transactionHeader = [
  "transaction_id", "date", "description", "category", "account", "currency", "amount_minor", "amount",
  "reconciliation_status", "invoice_id", "receipt_id", "receipt_reference", "receipt_file",
  "receipt_original_filename", "source", "workspace_id", "project_id", "project_title", "client_contact_id",
];
const invoiceHeader = [
  "invoice_id", "invoice_number", "client_name", "client_company", "status", "issue_date", "issued_on", "due_date",
  "currency", "total_minor", "total", "workspace_id",
];
const utf8 = new TextEncoder();

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDate(value) {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const at = new Date(value + "T00:00:00Z");
  return Number.isFinite(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function isTenant(value) {
  return typeof value === "string" && tenantPattern.test(value);
}

function isCurrency(value) {
  return typeof value === "string" && currencyPattern.test(value);
}

function isId(value) {
  return typeof value === "string" && value.length <= 120 && Boolean(value.trim());
}

function unavailable() {
  return new Error("Some saved accounting records could not be verified for this export. Refresh Accounting and try again.");
}

function recordsInTenant(rows, tenantId) {
  const scoped = [];
  for (const row of rows) {
    if (!isRecord(row) || !isTenant(row.tenantId)) throw unavailable();
    if (row.tenantId === tenantId) scoped.push(row);
  }
  return scoped;
}

function within(date, from, through) {
  return date >= from && date <= through;
}

function csvText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") throw unavailable();
  const formulaStart = /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u;
  return /^[\t\r\n]/u.test(value) || formulaStart.test(value) ? "'" + value : value;
}

function exactHundredths(amountMinor) {
  const digits = String(Math.abs(amountMinor)).padStart(3, "0");
  const sign = amountMinor < 0 ? "-" : "";
  return sign + digits.slice(0, -2) + "." + digits.slice(-2);
}

function csvEntry(name, header, rows) {
  const lines = rows.map(row => row.map(value => '"' + String(value).replace(/"/gu, '""') + '"').join(","));
  return { name, bytes: utf8.encode("\uFEFF" + [header.join(","), ...lines, ""].join("\r\n")) };
}

function receiptDetails(row, receipts) {
  const receipt = row.receipt;
  if (receipt === null || receipt === undefined) return ["", "", "", ""];
  if (!isRecord(receipt) || !isId(receipt.id) || typeof receipt.reference !== "string" || !receipt.reference.trim()) throw unavailable();
  if (receipt.attachment === null || receipt.attachment === undefined) return [csvText(receipt.id), csvText(receipt.reference), "", ""];
  const attachment = financeReceiptAttachmentView(receipt.attachment);
  if (!attachment || !uuidPattern.test(receipt.id)) throw unavailable();
  const serial = String(receipts.length + 1).padStart(4, "0");
  const name = "receipts/" + serial + "-" + receipt.id.toLowerCase() + "." + receiptExtensions[attachment.mediaType];
  receipts.push({ transactionId: row.id, receipt: { id: receipt.id, reference: receipt.reference, attachment }, name });
  return [csvText(receipt.id), csvText(receipt.reference), name, csvText(attachment.fileName)];
}

/** Plan a date-only export from saved records. File bytes must be fetched separately. */
export function planAccountingExport({ tenantId, from, through, ledger, invoices } = {}) {
  if (!isDate(from) || !isDate(through) || from > through) throw new Error("Choose a valid start and end date for the export.");
  if (!isTenant(tenantId) || !isRecord(ledger) || ledger.schemaVersion !== 1 || ledger.tenantId !== tenantId
    || !Array.isArray(ledger.transactions) || !Array.isArray(invoices)) {
    throw new Error("Refresh the saved Accounting and Invoices records for this workspace before exporting.");
  }

  const invoicesById = new Map();
  const includedInvoices = new Set();
  for (const invoice of recordsInTenant(invoices, tenantId)) {
    if (!isId(invoice.id) || invoicesById.has(invoice.id)) throw unavailable();
    invoicesById.set(invoice.id, invoice);
    if (invoice.issuedOn === null || invoice.issuedOn === undefined) continue;
    if (!isDate(invoice.issuedOn)) throw unavailable();
    if (within(invoice.issuedOn, from, through)) includedInvoices.add(invoice.id);
  }

  const ledgerRows = recordsInTenant(ledger.transactions, tenantId).filter(row => {
    if (row.testMode === true || (typeof row.voidedAt === "string" && row.voidedAt)) return false;
    if (row.testMode !== false || (row.voidedAt !== null && row.voidedAt !== undefined) || !isDate(row.date)) throw unavailable();
    return within(row.date, from, through);
  });
  const transactionIds = new Set();
  for (const row of ledgerRows) {
    if (!isId(row.id) || transactionIds.has(row.id) || !isCurrency(row.currency) || !Number.isSafeInteger(row.amountMinor)
      || (row.reconciliationStatus !== undefined && !reconciliationStatuses.has(row.reconciliationStatus))) throw unavailable();
    transactionIds.add(row.id);
  }
  ledgerRows.sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));

  const receipts = [];
  const transactions = ledgerRows.map(row => {
    let invoiceId = "";
    if (row.invoiceMatch !== null && row.invoiceMatch !== undefined) {
      const match = invoicePaymentMatchView(row.invoiceMatch);
      const invoice = match && invoicesById.get(match.invoiceId);
      if (!invoice || !canMatchInvoicePayment(row) || invoice.currency !== row.currency) throw unavailable();
      invoiceId = invoice.id;
      includedInvoices.add(invoiceId);
    }
    if ((row.projectId != null && !isId(row.projectId)) || (row.clientContactId != null && !isId(row.clientContactId))
      || (!row.projectId && (row.projectTitle != null || row.clientContactId != null))) throw unavailable();
    return [
      csvText(row.id), row.date, csvText(row.description), csvText(row.category), csvText(row.account), row.currency,
      row.amountMinor, exactHundredths(row.amountMinor), row.reconciliationStatus ?? "", csvText(invoiceId),
      ...receiptDetails(row, receipts), csvText(row.source), tenantId,
      csvText(row.projectId), csvText(row.projectTitle), csvText(row.clientContactId),
    ];
  });

  const exportInvoices = [...includedInvoices].map(id => invoicesById.get(id));
  for (const invoice of exportInvoices) {
    if (!invoiceStatuses.has(invoice.status) || !isDate(invoice.issueDate) || !isDate(invoice.dueDate)
      || !isCurrency(invoice.currency) || !Number.isSafeInteger(invoice.totalMinor) || !isId(invoice.number)) throw unavailable();
  }
  exportInvoices.sort((left, right) => (left.issuedOn || left.issueDate).localeCompare(right.issuedOn || right.issueDate)
    || left.id.localeCompare(right.id));
  const invoiceRows = exportInvoices.map(invoice => [
    csvText(invoice.id), csvText(invoice.number), csvText(invoice.clientName), csvText(invoice.clientCompany), invoice.status,
    invoice.issueDate, invoice.issuedOn ?? "", invoice.dueDate, invoice.currency, invoice.totalMinor, exactHundredths(invoice.totalMinor), tenantId,
  ]);

  return {
    entries: [
      csvEntry("transactions.csv", transactionHeader, transactions),
      csvEntry("invoices.csv", invoiceHeader, invoiceRows),
    ],
    receipts,
  };
}
