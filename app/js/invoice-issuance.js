const chicagoClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
});
const dateLabel = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function calendarDate(value) {
  if (typeof value !== "string" || !DAY.test(value) || value.startsWith("0000")) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function invoiceIssuanceToday(at = new Date()) {
  const parts = Object.fromEntries(chicagoClock.formatToParts(at).map(part => [part.type, part.value]));
  return [parts.year, parts.month, parts.day].join("-");
}

export function validInvoiceIssuedOn(value, today = invoiceIssuanceToday()) {
  return Boolean(calendarDate(value) && calendarDate(today) && value <= today);
}

export function canRecordInvoiceIssuance(invoice) {
  return invoice?.status === "draft" && invoice.issuedOn === undefined &&
    typeof invoice.id === "string" && invoice.id.length <= 90 && Boolean(invoice.id.trim());
}

export function invoiceStatusLabel(invoice) {
  switch (invoice?.status) {
    case "draft": return "Draft";
    case "sent": return calendarDate(invoice.issuedOn) ? "Issued · recorded" : "Sent · recorded";
    case "paid": return "Paid · recorded";
    case "void": return "Void";
    default: return "Status unavailable";
  }
}

export function renderInvoiceIssuance({
  invoice, canManage = false, editing = false, issuedOn, today = invoiceIssuanceToday(),
  busy = false, pending = false, error = "",
} = {}) {
  const date = calendarDate(invoice?.issuedOn);
  const stamp = date
    ? `<p class="invoice-issuance-stamp">Actual issue date <time data-invoice-issued-on datetime="${escape(invoice.issuedOn)}">${escape(dateLabel.format(date))}</time></p>`
    : "";
  if (!invoice || !canManage) return stamp;
  const id = escape(invoice.id);
  const canRecord = canRecordInvoiceIssuance(invoice);
  const alert = error ? `<p class="invoice-issuance-error" role="alert">${escape(error)}</p>` : "";
  if (!canRecord) {
    if (!pending) return stamp + alert;
    return `<div class="invoice-issuance" aria-busy="${busy}" data-preserve-workspace>
      ${stamp}
      ${alert}
      <button type="button" class="btn" data-act="invoice-issue-retry" data-id="${id}" ${busy ? "disabled" : ""}>${busy ? "Checking…" : "Retry original issuance"}</button>
    </div>`;
  }
  if (!editing && !pending) {
    return `<button type="button" class="btn btn-quiet" data-act="invoice-issue-open" data-id="${id}" ${busy ? "disabled" : ""}>Record issued</button>`;
  }
  const locked = busy || pending;
  const formDate = issuedOn ?? today;
  return `<form class="invoice-issuance" data-finance-invoice-issue-form data-id="${id}" data-preserve-workspace
    aria-label="Record invoice issuance" aria-busy="${busy}">
    <label>Actual issue date (Chicago)
      <input name="issuedOn" type="date" required value="${escape(formDate)}" max="${escape(today)}"
        aria-describedby="finance-invoice-issue-help" ${locked ? "disabled" : ""}>
    </label>
    <p id="finance-invoice-issue-help">Use after sending or handing off the invoice.</p>
    ${alert}
    <div class="invoice-issuance-actions">
      <button type="submit" class="btn btn-primary" ${busy ? "disabled" : ""}>${busy ? "Saving…" : pending ? "Retry original issuance" : "Save issued date"}</button>
      <button type="button" class="btn btn-quiet" data-act="invoice-issue-cancel" data-id="${id}" ${locked ? "disabled" : ""}>Cancel</button>
    </div>
  </form>`;
}
