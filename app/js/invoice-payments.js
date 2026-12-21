import { financeReceiptAttachmentView, financeReceiptLink, validateFinanceReceiptFile } from "./financeledger.js?v=phantom-live-20261221-417";
import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261221-417";

const PAYMENT_CATEGORIES = new Set(["Sales income", "Service income"]);
const MAX_MINOR = 100_000_000_000;
const DAY_MS = 86_400_000;
const CURRENCY = /^[A-Z]{3}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

// The invoice and ledger stores both use hundredths, including legacy currencies.
function amountLabel(minor, currency) {
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(minor / 100);
}

function recordId(value) {
  return typeof value === "string" && value.length <= 90 && Boolean(value.trim());
}

export function invoicePaymentMatchView(match) {
  if (!match || !recordId(match.id) || !recordId(match.invoiceId) ||
      typeof match.matchedAt !== "string" || !Number.isFinite(Date.parse(match.matchedAt)) ||
      typeof match.matchedBy !== "string" || !match.matchedBy.trim() || match.matchedBy.length > 120) return null;
  return { id: match.id, invoiceId: match.invoiceId, matchedAt: match.matchedAt, matchedBy: match.matchedBy };
}

export function canMatchInvoicePayment(transaction) {
  return Boolean(transaction && recordId(transaction.id) && transaction.testMode === false && !transaction.voidedAt &&
    PAYMENT_CATEGORIES.has(transaction.category) && Number.isSafeInteger(transaction.amountMinor) && transaction.amountMinor > 0);
}

function evidenceReceipt(receipt) {
  if (typeof receipt?.reference !== "string" || !receipt.reference.trim() || receipt.reference.length > 200) return null;
  const attachment = UUID.test(receipt.id ?? "") ? financeReceiptAttachmentView(receipt.attachment) : null;
  return { reference: receipt.reference, url: financeReceiptLink(receipt.url), ...(attachment ? { id: receipt.id, attachment } : {}) };
}

export function invoicePaymentViews(invoices, transactions) {
  if (!Array.isArray(invoices) || !Array.isArray(transactions)) return null;
  const byInvoice = new Map();
  for (const invoice of invoices) {
    if (!recordId(invoice?.id) || !CURRENCY.test(invoice.currency) ||
        !Number.isSafeInteger(invoice.totalMinor) || invoice.totalMinor < 0) continue;
    byInvoice.set(invoice.id, { invoice, transactions: [], matchedMinor: 0 });
  }
  const seen = new Set();
  for (const row of transactions) {
    if (!canMatchInvoicePayment(row) || seen.has(row.id)) continue;
    const match = invoicePaymentMatchView(row.invoiceMatch);
    const payment = byInvoice.get(match?.invoiceId);
    if (!payment || row.tenantId !== payment.invoice.tenantId || row.currency !== payment.invoice.currency) continue;
    seen.add(row.id);
    payment.matchedMinor += row.amountMinor;
    payment.transactions.push({
      id: row.id, date: row.date, description: row.description, amountMinor: row.amountMinor, receipt: evidenceReceipt(row.receipt),
    });
  }
  return new Map([...byInvoice].map(([id, { invoice, matchedMinor, transactions }]) => {
    transactions.sort((first, second) => String(second.date).localeCompare(String(first.date)) || first.id.localeCompare(second.id));
    const balanceMinor = invoice.status === "void" ? null : Math.max(0, invoice.totalMinor - matchedMinor);
    const status = balanceMinor === null ? "void" : matchedMinor === 0 ? "unmatched" : balanceMinor > 0 ? "partial" : "covered";
    return [id, { matchedMinor, balanceMinor, totalMinor: invoice.totalMinor, transactions, status }];
  }));
}

function verifiedInvoiceBalances(invoices, transactions, { today, asOf = new Date() } = {}, overdueOnly) {
  const cutoff = asOf?.getTime?.();
  if (!Array.isArray(invoices) || !Array.isArray(transactions) || !Number.isFinite(cutoff)) return null;
  const day = today ?? invoiceIssuanceToday(asOf);
  if (!validInvoiceIssuedOn(day, day)) return null;

  const candidates = new Map();
  for (const invoice of invoices) {
    if (invoice?.status !== "sent") continue;
    if (!Number.isSafeInteger(invoice.totalMinor) || Math.abs(invoice.totalMinor) > MAX_MINOR) return null;
    if (invoice.totalMinor <= 0) continue;
    if (!validInvoiceIssuedOn(invoice.dueDate, invoice.dueDate)) return null;
    if (overdueOnly && invoice.dueDate >= day) continue;
    if (!overdueOnly && invoice.issuedOn !== undefined) {
      if (!validInvoiceIssuedOn(invoice.issuedOn, invoice.issuedOn)) return null;
      if (invoice.issuedOn > day) continue;
    }
    if (!recordId(invoice.id) || !recordId(invoice.tenantId) || typeof invoice.currency !== "string" ||
        !CURRENCY.test(invoice.currency) || candidates.has(invoice.id)) return null;
    candidates.set(invoice.id, invoice);
  }

  const eligible = [];
  const seen = new Map();
  for (const row of transactions) {
    const invoice = candidates.get(row?.invoiceMatch?.invoiceId);
    if (!invoice || row.tenantId !== invoice.tenantId || row.currency !== invoice.currency ||
        !PAYMENT_CATEGORIES.has(row.category) || row.testMode === true || row.amountMinor <= 0) continue;
    if (row.voidedAt) {
      if (typeof row.voidedAt !== "string" || !Number.isFinite(Date.parse(row.voidedAt))) return null;
      continue;
    }
    const match = invoicePaymentMatchView(row.invoiceMatch);
    if (!match || !canMatchInvoicePayment(row) || row.amountMinor > MAX_MINOR ||
        !validInvoiceIssuedOn(row.date, row.date)) return null;
    if (row.date > day || Date.parse(match.matchedAt) > cutoff) continue;
    const signature = JSON.stringify([match.invoiceId, match.matchedAt, row.date, row.amountMinor]);
    const duplicate = seen.get(row.id);
    if (duplicate !== undefined) {
      if (duplicate !== signature) return null;
      continue;
    }
    seen.set(row.id, signature);
    eligible.push(row);
  }

  const ordered = [...candidates.values()]
    .sort((first, second) => first.dueDate.localeCompare(second.dueDate) || first.id.localeCompare(second.id));
  const payments = invoicePaymentViews(ordered, eligible);
  const rows = [];
  for (const invoice of ordered) {
    const payment = payments.get(invoice.id);
    if (!Number.isSafeInteger(payment?.matchedMinor)) return null;
    if (payment.balanceMinor > 0) rows.push({ invoice, balanceMinor: payment.balanceMinor });
  }
  return { today: day, rows, payments };
}

export function invoicePaidByMatches(invoice, matchedMinor) {
  return invoice?.status === "sent" && Number.isSafeInteger(invoice.totalMinor) &&
    invoice.totalMinor > 0 && invoice.totalMinor <= MAX_MINOR && matchedMinor === invoice.totalMinor;
}

// Use the same scoped payment evidence and Chicago cutoff as open balances.
export function verifiedPaidInvoiceIds(invoices, transactions, options) {
  const report = verifiedInvoiceBalances(invoices, transactions, options, false);
  if (!report) return null;
  const paid = new Set();
  for (const invoice of invoices) {
    const evidence = report.payments.get(invoice?.id);
    if (invoicePaidByMatches(invoice, evidence?.matchedMinor)) paid.add(invoice.id);
  }
  return paid;
}

// Collections reports which saved sent invoices are already overdue in Chicago.
export function overdueInvoiceBalances(invoices, transactions, options) {
  const report = verifiedInvoiceBalances(invoices, transactions, options, true);
  return report && new Map(report.rows.map(({ invoice, balanceMinor }) => [invoice.id, balanceMinor]));
}

export const RECEIVABLE_AGE_BANDS = Object.freeze([
  { id: "current", label: "Due today or later" },
  { id: "late-1-30", label: "1–30 days late" },
  { id: "late-31-60", label: "31–60 days late" },
  { id: "late-61-90", label: "61–90 days late" },
  { id: "late-91", label: "91+ days late" },
].map(band => Object.freeze(band)));

export function openInvoiceReceivables(invoices, transactions, options) {
  const report = verifiedInvoiceBalances(invoices, transactions, options, false);
  if (!report) return null;
  const { today, rows, payments } = report;
  const businessDay = Date.parse(today + "T00:00:00Z");
  const items = new Map();
  const bands = RECEIVABLE_AGE_BANDS.map(band => ({ ...band, count: 0, totals: new Map() }));
  const totals = new Map();
  for (const { invoice, balanceMinor } of rows) {
    const daysPastDue = (businessDay - Date.parse(invoice.dueDate + "T00:00:00Z")) / DAY_MS;
    const band = bands[Math.max(0, Math.min(bands.length - 1, Math.ceil(daysPastDue / 30)))];
    const currencyTotal = (totals.get(invoice.currency) ?? 0) + balanceMinor;
    const bandTotal = (band.totals.get(invoice.currency) ?? 0) + balanceMinor;
    if (!Number.isSafeInteger(currencyTotal) || !Number.isSafeInteger(bandTotal)) return null;
    items.set(invoice.id, { balanceMinor, ageBand: band.id, daysPastDue });
    totals.set(invoice.currency, currencyTotal);
    band.count++;
    band.totals.set(invoice.currency, bandTotal);
  }
  return { today, items, bands, totals, payments };
}

const matchStatusLabel = {
  unmatched: "No matched payments",
  partial: "Partial payment matched",
  covered: "Invoice total covered",
  void: "Void invoice",
};

function transactionDate(value) {
  const date = DATE.test(value ?? "") && new Date(value + "T00:00:00Z");
  return date && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? `<time datetime="${escape(value)}">${escape(dateLabel.format(date))}</time>`
    : "Date unavailable";
}

function paymentText(value, limit, label) {
  const cleaned = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (cleaned.length > limit || /[\u0000-\u001f\u007f]/u.test(cleaned)) throw new Error(`Enter a ${label} of up to ${limit} characters.`);
  return cleaned;
}

export function validateInvoicePaymentDraft(draft = {}, { today = invoiceIssuanceToday(), balanceMinor } = {}) {
  const entered = String(draft.amount ?? "").trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(entered)) {
    throw new Error("Enter an amount with up to two decimal places.");
  }
  const [whole, fraction = ""] = entered.split(".");
  const amountMinor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > MAX_MINOR) {
    throw new Error("Enter a supported payment amount greater than zero.");
  }
  if (!Number.isSafeInteger(balanceMinor) || balanceMinor <= 0) throw new Error("Refresh the ledger to check the invoice balance.");
  if (amountMinor > balanceMinor) throw new Error("The payment amount cannot exceed the remaining invoice balance.");
  if (!validInvoiceIssuedOn(draft.receivedOn, today)) throw new Error("Choose a valid received date through today in Chicago.");
  return {
    amountMinor, receivedOn: draft.receivedOn,
    account: paymentText(draft.account, 120, "payment method or account"),
    receiptReference: paymentText(draft.receiptReference, 200, "receipt reference"),
  };
}

export async function readInvoicePaymentReceiptPreview(file) {
  const mediaType = validateFinanceReceiptFile(file);
  const bytes = new Uint8Array(await file.slice(0, 20).arrayBuffer());
  const prefix = String.fromCharCode(...bytes);
  const matchesType = {
    "application/pdf": () => /^%PDF-[12]\.\d[\r\n]/u.test(prefix),
    "image/jpeg": () => bytes.length >= 5 && prefix.startsWith("\xff\xd8\xff"),
    "image/png": () => prefix.startsWith("\x89PNG\r\n\x1a\n"),
    "image/webp": () => bytes.length >= 20 && prefix.startsWith("RIFF") &&
      new DataView(bytes.buffer).getUint32(4, true) === file.size - 8 &&
      /^WEBP(?:VP8 |VP8L|VP8X)/u.test(prefix.slice(8)),
  };
  if (!matchesType[mediaType]()) throw new Error("The receipt contents do not match the selected file type.");
  return file.slice(0, file.size, mediaType);
}

function recordPaymentMarkup(view, currency, invoiceId, recording, today) {
  const id = escape(invoiceId);
  if (!recording) {
    return `<button type="button" class="btn" data-act="invoice-record-payment" data-id="${id}">Record payment</button>`;
  }
  const pending = Boolean(recording.attempt);
  const locked = Boolean(pending || recording.busy);
  const disabled = locked ? "disabled" : "";
  const hasBalance = Number.isSafeInteger(view?.balanceMinor) && view.balanceMinor > 0;
  const fileName = recording.attachmentFile?.name;
  return `<form class="invoice-record-payment" data-invoice-record-payment-form data-id="${id}" data-preserve-workspace
    aria-labelledby="invoice-record-payment-title" aria-busy="${Boolean(recording.busy)}" novalidate>
    <h4 id="invoice-record-payment-title">Record received payment</h4>
    <p class="ws-note">Add a payment you already received to the ledger and match it to this invoice.</p>
    <div class="invoice-record-payment-fields">
      <label>Amount received (${escape(currency)})
        <input name="amount" inputmode="decimal" type="text" maxlength="16" required value="${escape(recording.amount ?? "")}"
          ${hasBalance ? 'aria-describedby="invoice-record-payment-balance"' : ""} ${disabled} />
        ${hasBalance ? `<span class="ws-note" id="invoice-record-payment-balance">Up to ${escape(amountLabel(view.balanceMinor, currency))}</span>` : ""}
      </label>
      <label>Received on (Chicago)
        <input name="receivedOn" type="date" required value="${escape(recording.receivedOn ?? "")}" max="${escape(today)}" ${disabled} />
      </label>
      <label>Payment method or account (optional)
        <input name="account" type="text" maxlength="120" value="${escape(recording.account ?? "")}" ${disabled} />
      </label>
      <label>Receipt reference (optional)
        <input name="receiptReference" type="text" maxlength="200" value="${escape(recording.receiptReference ?? "")}" ${disabled} />
      </label>
    </div>
    <div class="finance-receipt-file">
      <label>Receipt file (optional)
        <input name="receipt_attachment" data-invoice-record-payment-file type="file"
          accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp"
          aria-describedby="invoice-record-payment-file-help" ${disabled} />
      </label>
      <p class="ws-note" id="invoice-record-payment-file-help">PDF, JPEG, PNG or WebP, up to 5 MiB.</p>
      ${fileName ? `<div class="finance-receipt-file-selection">
        <p class="ws-note" data-invoice-record-payment-file-name>Selected file · ${escape(fileName)}</p>
        <button type="button" class="btn btn-quiet" data-act="invoice-record-payment-preview-file" data-id="${id}"
          aria-label="Preview receipt in a new tab" ${locked || !recording.attachmentPreview?.blob ? "disabled" : ""}>Preview receipt</button>
        <button type="button" class="btn btn-quiet" data-act="invoice-record-payment-clear-file" data-id="${id}" ${disabled}>Clear selection</button>
      </div>
      <p class="ws-note" role="status" data-invoice-record-payment-preview-status>${escape(recording.attachmentPreview?.status ?? "")}</p>` : ""}
    </div>
    ${recording.error ? `<p role="alert" data-invoice-record-payment-error>${escape(recording.error)}</p>`
      : !hasBalance && !pending ? '<p class="ws-note">A remaining balance is required to record a payment.</p>' : ""}
    <div class="invoice-record-payment-actions">
      <button class="btn btn-quiet" type="button" data-act="invoice-record-payment-cancel" data-id="${id}" ${disabled}>Cancel</button>
      <button class="btn btn-primary" type="submit" data-invoice-record-payment-save ${recording.busy || !hasBalance && !pending ? "disabled" : ""}>
        ${recording.busy ? "Saving…" : pending ? "Retry original payment" : "Save payment"}
      </button>
    </div>
  </form>`;
}

export function renderInvoicePayments(view, currency, invoiceStatus, {
  canDownload = false, canRecord = false, invoiceId, recording, today = invoiceIssuanceToday(),
} = {}) {
  const validCurrency = CURRENCY.test(currency);
  const activeRecord = recording?.invoiceId === invoiceId ? recording : null;
  const canOpen = validCurrency && canRecord && recordId(invoiceId) &&
    (view?.balanceMinor > 0 || Boolean(activeRecord));
  const editor = canOpen ? recordPaymentMarkup(view, currency, invoiceId, activeRecord, today) : "";
  if (!view || !validCurrency) return '<p class="ws-note">Payment evidence is unavailable. Refresh the ledger to check matched payments.</p>' + editor;
  const { matchedMinor, balanceMinor, totalMinor, transactions, status } = view;
  const balanceLabel = invoiceStatus === "paid" ? "Unmatched amount" : "Remaining balance";
  return `<section class="invoice-payment-evidence" aria-label="Matched ledger payments">
    <p class="invoice-payment-label">${matchStatusLabel[status]}</p>
    <dl><div><dt>Matched payments</dt><dd data-invoice-matched-amount>${escape(amountLabel(matchedMinor, currency))}</dd></div>
    <div><dt>${balanceLabel}</dt><dd data-invoice-balance>${balanceMinor === null ? "—" : escape(amountLabel(balanceMinor, currency))}</dd></div></dl>
    ${balanceMinor !== null && matchedMinor > totalMinor ? '<p>Matches exceed the invoice total.</p>' : ""}
    ${transactions.length ? `<ul>${transactions.map(row => {
      const receipt = row.receipt;
      const reference = receipt
        ? receipt.url
          ? `<a href="${escape(receipt.url)}" target="_blank" rel="noopener noreferrer">Receipt ${escape(receipt.reference)}</a>`
          : `<span>Receipt ${escape(receipt.reference)}</span>`
        : "No receipt attached";
      const download = canDownload && receipt?.attachment
        ? `<button type="button" class="btn btn-quiet" data-invoice-payment-receipt-download="${escape(row.id)}"
          data-receipt-id="${escape(receipt.id)}" aria-label="Download receipt file ${escape(receipt.attachment.fileName)}">Download receipt file</button>`
        : "";
      return `<li><span>${transactionDate(row.date)} · ${escape(row.description)}</span>
        <strong>${escape(amountLabel(row.amountMinor, currency))}</strong><small class="finance-receipt-proof">${reference}${download}</small></li>`;
    }).join("")}</ul>` : ""}
    ${editor ? `<div class="invoice-record-payment-slot">${editor}</div>` : ""}
  </section>`;
}

function eligibleInvoices(transaction, invoices, payments) {
  return invoices.filter(invoice => invoice.tenantId === transaction.tenantId && invoice.currency === transaction.currency &&
    invoice.status !== "void" && (payments.get(invoice.id)?.balanceMinor ?? 0) >= transaction.amountMinor);
}

export function renderInvoicePaymentControl({
  transaction, invoices, payments, canManage = false, editing = false, busy = false, error = "", selection = "", pending = false,
  retryInvoiceId,
}) {
  if (!canMatchInvoicePayment(transaction)) return "";
  const match = invoicePaymentMatchView(transaction.invoiceMatch);
  const id = escape(transaction.id);
  const alert = error ? `<p role="alert">${escape(error)}</p>` : "";
  const invoice = match && invoices?.find(row => row.id === match.invoiceId && row.tenantId === transaction.tenantId);
  const label = invoice ? `Matched to ${escape(invoice.number)} · ${escape(invoice.clientName)}` : "Matched to a saved invoice";
  const reference = `<span data-finance-invoice-match-reference>${label}</span>`;
  if (canManage && pending && (match ? typeof retryInvoiceId === "string" : retryInvoiceId === null)) {
    return `<div class="invoice-match-control" aria-busy="${busy}" data-preserve-workspace>
      ${match ? reference : ""}
      <button class="btn" type="button" data-act="invoice-match-retry" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? "Checking…" : "Retry original match change"}</button>
      ${alert}
    </div>`;
  }
  if (match) {
    return `<div class="invoice-match-control" aria-busy="${busy}"${pending ? ' data-preserve-workspace' : ""}>
      ${reference}
      ${canManage ? `<button class="btn btn-quiet" type="button" data-act="invoice-match-remove" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? "Removing…" : pending ? "Retry remove match" : "Remove match"}</button>` : ""}
      ${alert}
    </div>`;
  }
  if (!canManage) return "";
  const ready = Array.isArray(invoices) && Boolean(payments);
  if (!editing) {
    return `<div class="invoice-match-control">
      <button class="btn btn-quiet" type="button" data-act="invoice-match-edit" data-id="${id}" ${busy || !ready ? "disabled" : ""}>Match invoice</button>
      ${alert}
    </div>`;
  }
  const options = ready ? eligibleInvoices(transaction, invoices, payments) : [];
  const locked = busy || pending;
  const errorOrEmpty = alert || (!ready
    ? '<p role="status">Refresh invoices and the ledger to check available balances.</p>'
    : !options.length ? '<p role="status">No invoices in this currency have room for the full payment.</p>' : "");
  return `<form class="invoice-match-control" data-finance-invoice-match-form data-id="${id}" data-preserve-workspace
    aria-label="Match transaction to invoice" aria-busy="${busy}">
    ${options.length || pending ? `<label>Invoice<select name="invoiceId" required ${locked ? "disabled" : ""}>
      <option value="">Choose an invoice</option>
      ${options.map(invoice => `<option value="${escape(invoice.id)}"${selection === invoice.id ? " selected" : ""}>${escape(invoice.number)} · ${escape(invoice.clientName)}
        · ${escape(amountLabel(payments.get(invoice.id).balanceMinor, invoice.currency))} ${invoice.status === "paid" ? "unmatched · Paid (recorded)" : "remaining"}</option>`).join("")}
      ${pending && selection && !options.some(invoice => invoice.id === selection) ? `<option value="${escape(selection)}" selected>Original invoice selection</option>` : ""}
    </select></label>` : ""}
    ${errorOrEmpty}
    <div>
      <button class="btn" type="submit" ${busy || !options.length && !pending ? "disabled" : ""}>${busy ? "Saving…" : pending ? "Retry match" : "Save match"}</button>
      <button class="btn btn-quiet" type="button" data-act="invoice-match-cancel" data-id="${id}" ${locked ? "disabled" : ""}>Cancel</button>
    </div>
  </form>`;
}
