import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261213-365";

const REASON_MAX = 500;
const dateLabel = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });
const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function hasInvoiceId(invoice) {
  return typeof invoice?.id === "string" && invoice.id.length <= 90 && Boolean(invoice.id.trim());
}

export function canVoidSavedInvoice(invoice) {
  return hasInvoiceId(invoice) && (invoice.status === "draft" || invoice.status === "sent") &&
    invoice.voidedOn == null && invoice.voidReason == null;
}

export function validInvoiceVoidReason(value) {
  return typeof value === "string" && value.length <= REASON_MAX && Boolean(value.trim());
}

export function validInvoiceVoidedOn(value, today = invoiceIssuanceToday(), issuedOn) {
  return validInvoiceIssuedOn(value, today) &&
    (issuedOn == null || (validInvoiceIssuedOn(issuedOn, today) && value >= issuedOn));
}

export function invoiceVoidAction({ invoice, canManage = false, disabled = false, protectedByPayment = false } = {}) {
  if (!canManage || !canVoidSavedInvoice(invoice)) return "";
  if (protectedByPayment) {
    return '<p class="invoice-void-protected" data-invoice-void-protected>This invoice has a matched payment and is protected from voiding.</p>';
  }
  const label = invoice.number ? "Void invoice " + invoice.number : "Void invoice";
  return `<button type="button" class="btn btn-quiet" data-act="invoice-void-open" data-id="${escape(invoice.id)}"
    aria-label="${escape(label)}" ${disabled ? "disabled" : ""}>Void invoice</button>`;
}

export function renderInvoiceVoidForm({
  invoice, voidedOn, reason = "", today = invoiceIssuanceToday(), busy = false, pending = false, error = "",
} = {}) {
  if (!hasInvoiceId(invoice) || (!pending && !canVoidSavedInvoice(invoice))) return "";
  const locked = busy || pending;
  const id = escape(invoice.id);
  const number = invoice.number ? " " + invoice.number : "";
  const minimum = validInvoiceIssuedOn(invoice.issuedOn, today) ? invoice.issuedOn : "";
  const next = invoice.status === "draft"
    ? "It stays in Accounting marked Void and can no longer be issued."
    : "It stays in Accounting marked Void and leaves your outstanding balances.";
  const help = pending ? "Retry to check the original void using the same date and reason." : next;
  return `<form class="invoice-void" data-finance-invoice-void-form data-id="${id}" data-preserve-workspace
    aria-labelledby="finance-invoice-void-title" aria-describedby="finance-invoice-void-help" aria-busy="${busy}">
    <h4 id="finance-invoice-void-title">Void invoice${escape(number)}</h4>
    <p id="finance-invoice-void-help">${help}</p>
    <label class="invoice-void-date">Actual void date (Chicago)
      <input name="voidedOn" type="date" required value="${escape(voidedOn ?? today)}" max="${escape(today)}"
        ${minimum ? `min="${escape(minimum)}" aria-describedby="finance-invoice-void-date-help"` : ""} ${locked ? "disabled" : ""}>
    </label>
    ${minimum ? '<p id="finance-invoice-void-date-help">Use the recorded issue date or a later date.</p>' : ""}
    <label>Reason
      <textarea name="reason" rows="3" required maxlength="${REASON_MAX}" ${locked ? "disabled" : ""}>${escape(reason)}</textarea>
    </label>
    ${error ? `<p class="invoice-void-error" role="alert">${escape(error)}</p>` : ""}
    <div class="invoice-void-actions">
      <button type="button" class="btn btn-quiet" data-act="invoice-void-cancel" data-id="${id}" ${locked ? "disabled" : ""}>Cancel</button>
      <button type="submit" class="btn invoice-void-confirm" ${busy ? "disabled" : ""}>${busy ? "Saving…" : pending ? "Retry original void" : "Confirm void"}</button>
    </div>
  </form>`;
}

export function invoiceVoidHistory(invoice, today = invoiceIssuanceToday()) {
  if (invoice?.status !== "void" || !validInvoiceVoidedOn(invoice.voidedOn, today, invoice.issuedOn)) return "";
  const date = dateLabel.format(new Date(invoice.voidedOn + "T00:00:00Z"));
  const reason = validInvoiceVoidReason(invoice.voidReason) ? invoice.voidReason : "";
  return `<dl class="invoice-void-history" data-invoice-void-history>
    <div><dt>Voided on</dt><dd><time datetime="${escape(invoice.voidedOn)}">${escape(date)}</time></dd></div>
    ${reason ? `<div><dt>Reason</dt><dd data-invoice-void-reason>${escape(reason)}</dd></div>` : ""}
  </dl>`;
}
