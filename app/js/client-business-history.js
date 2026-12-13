import { financeReceiptAttachmentView, financeReceiptLink } from "./financeledger.js?v=phantom-live-20261212-323";
import { invoiceIssuanceToday, invoiceStatusLabel } from "./invoice-issuance.js?v=phantom-live-20261212-323";

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CURRENCY = /^[A-Z]{3}$/u;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const invoiceStatuses = { draft: "Draft", sent: "Sent · recorded", paid: "Paid · recorded", void: "Void" };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const previewLimit = 3;

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function bounded(value, length, required = true) {
  return typeof value === "string" && value.length <= length && (!required || Boolean(value.trim()));
}

function date(value) {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null;
}

const optionalDate = value => value === null || Boolean(date(value));
const minor = value => Number.isSafeInteger(value) && value >= 0;
const invalid = () => new Error("Saved client history could not be verified.");

function paymentView(raw, seen) {
  if (!bounded(raw?.id, 90) || seen.has(raw.id) || !optionalDate(raw.date) ||
      !minor(raw.amountMinor) || raw.amountMinor === 0) throw invalid();
  seen.add(raw.id);
  let receipt = null;
  if (raw.receipt !== null) {
    if (!bounded(raw.receipt?.reference, 200)) throw invalid();
    const url = financeReceiptLink(raw.receipt.url);
    if (raw.receipt.url !== null && !url) throw invalid();
    const attachment = UUID.test(raw.receipt.id ?? "") ? financeReceiptAttachmentView(raw.receipt.attachment) : null;
    receipt = { reference: raw.receipt.reference, url, ...(attachment ? { id: raw.receipt.id, attachment } : {}) };
  }
  return { id: raw.id, date: raw.date, amountMinor: raw.amountMinor, receipt };
}

export function clientBusinessHistoryView(payload, { tenantId, contactId } = {}) {
  if (!bounded(tenantId, 80) || !bounded(contactId, 90) || payload?.ok !== true ||
      payload.tenant_id !== tenantId || payload.contactId !== contactId ||
      (payload.projects !== null && !Array.isArray(payload.projects)) ||
      (payload.invoices !== null && !Array.isArray(payload.invoices))) throw invalid();

  const projectIds = new Set();
  const projects = payload.projects?.map(raw => {
    if (!bounded(raw?.id, 90) || projectIds.has(raw.id) || !bounded(raw.title, 180) ||
        !bounded(raw.status, 60, false) || !optionalDate(raw.due) || !optionalDate(raw.completedOn)) throw invalid();
    projectIds.add(raw.id);
    return { id: raw.id, title: raw.title, status: raw.status, due: raw.due, completedOn: raw.completedOn };
  }) ?? null;

  const invoiceIds = new Set();
  const paymentIds = new Set();
  const invoices = payload.invoices?.map(raw => {
    if (!bounded(raw?.id, 90) || invoiceIds.has(raw.id) || !bounded(raw.number, 90) ||
        !Object.hasOwn(invoiceStatuses, raw.status) || typeof raw.currency !== "string" || !CURRENCY.test(raw.currency) ||
        !minor(raw.totalMinor) || !optionalDate(raw.issueDate) || !optionalDate(raw.dueDate) ||
        (raw.issuedOn !== undefined && !date(raw.issuedOn)) ||
        (raw.payments !== null && !Array.isArray(raw.payments))) throw invalid();
    invoiceIds.add(raw.id);
    const payments = raw.payments?.map(row => paymentView(row, paymentIds)) ?? null;
    const matchedMinor = payments?.reduce((sum, row) => sum + row.amountMinor, 0) ?? null;
    if (matchedMinor !== null && !minor(matchedMinor)) throw invalid();
    const balanceMinor = matchedMinor === null || raw.status === "void" ? null : Math.max(0, raw.totalMinor - matchedMinor);
    if (raw.matchedMinor !== matchedMinor || raw.balanceMinor !== balanceMinor) throw invalid();
    return {
      id: raw.id, number: raw.number, issueDate: raw.issueDate, dueDate: raw.dueDate, status: raw.status,
      ...(raw.issuedOn ? { issuedOn: raw.issuedOn } : {}),
      currency: raw.currency, totalMinor: raw.totalMinor, balanceMinor, matchedMinor, payments,
    };
  }) ?? null;
  return { projects, invoices };
}

function amount(value, currency) {
  return escape(new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value / 100));
}

function time(value) {
  const parsed = date(value);
  return parsed ? `<time datetime="${escape(value)}">${escape(dateFormat.format(parsed))}</time>` : "";
}

function recordLink(type, id, text, url) {
  const route = type === "project" ? "#page/business-projects" : "#page/money";
  return url?.(id) === route
    ? `<a href="${route}" data-client-history-open-${type}="${escape(id)}">${escape(text)}</a>`
    : `<strong>${escape(text)}</strong>`;
}

function projectRow(project, projectHref) {
  const stage = project.status === "complete" ? "Completed"
    : project.status.replace(/-/gu, " ").replace(/^./u, char => char.toUpperCase()) || "Stage unavailable";
  const dateDetail = project.status === "complete"
    ? project.completedOn ? time(project.completedOn) : "Completion date unavailable"
    : project.due ? `Due ${time(project.due)}` : "";
  return `<li class="client-history-row" data-client-history-project="${escape(project.id)}">
    ${recordLink("project", project.id, project.title, projectHref)}
    <span class="client-history-meta">${escape(stage)}${dateDetail ? " · " + dateDetail : ""}</span>
  </li>`;
}

function paymentRow(payment, currency, canDownload) {
  const receipt = payment.receipt;
  const reference = receipt
    ? receipt.url
      ? `<a data-client-history-receipt href="${escape(receipt.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Receipt ${escape(receipt.reference)}</a>`
      : `<span data-client-history-receipt>Receipt ${escape(receipt.reference)}</span>`
    : '<span class="client-history-meta">No receipt attached</span>';
  const download = canDownload && receipt?.attachment
    ? `<button type="button" class="btn btn-quiet" data-client-history-receipt-download="${escape(payment.id)}"
      data-receipt-id="${escape(receipt.id)}" aria-label="Download receipt file ${escape(receipt.attachment.fileName)}">Download receipt file</button>`
    : "";
  return `<li class="client-history-payment-row" data-client-history-payment="${escape(payment.id)}">
    <span>${time(payment.date) || "Payment date unavailable"}</span><strong>${amount(payment.amountMinor, currency)}</strong>
    <span class="finance-receipt-proof">${reference}${download}</span>
  </li>`;
}

function invoiceRow(invoice, invoiceHref, canDownload) {
  const { id, number, totalMinor, status, currency, dueDate, issueDate, issuedOn, matchedMinor, balanceMinor, payments } = invoice;
  const label = status === "paid" ? "Unmatched amount" : "Remaining balance";
  const documentDate = issueDate && `${status === "draft" || issuedOn ? "Invoice date" : "Issued"} ${time(issueDate)}`;
  const dates = [issuedOn && `Recorded issue date ${time(issuedOn)}`, documentDate, dueDate && `Due ${time(dueDate)}`].filter(Boolean).join(" \u00b7 ");
  return `<li class="client-history-row" data-client-history-invoice="${escape(id)}">
    <div class="client-history-invoice-heading">${recordLink("invoice", id, number, invoiceHref)}
      <strong>${amount(totalMinor, currency)}</strong></div>
    <span class="client-history-meta">${invoiceStatusLabel(invoice)}${dates ? " · " + dates : ""}</span>
    ${payments === null ? '<p class="client-history-meta">Matched payments are unavailable.</p>' : `
      <dl class="client-history-balance">
        <div><dt>Matched payments</dt><dd data-client-history-matched>${amount(matchedMinor, currency)}</dd></div>
        ${balanceMinor === null ? "" : `<div><dt>${label}</dt><dd data-client-history-balance>${amount(balanceMinor, currency)}</dd></div>`}
      </dl>
      ${payments.length ? `<details class="client-history-disclosure">
        <summary>${payments.length} matched payment${payments.length === 1 ? "" : "s"}</summary>
        <ul>${payments.map(row => paymentRow(row, currency, canDownload)).join("")}</ul>
      </details>` : ""}
    `}
  </li>`;
}

function preview(rows, render, noun, showAllHook) {
  const first = rows.slice(0, previewLimit);
  const more = rows.slice(previewLimit);
  return `<ul class="client-history-list">${first.map(render).join("")}</ul>${more.length ? `
    <details class="client-history-disclosure" ${showAllHook}>
      <summary>Show ${more.length} more ${noun}${more.length === 1 ? "" : "s"}</summary>
      <ul class="client-history-list">${more.map(render).join("")}</ul>
    </details>` : ""}`;
}

function projectHistory(projects, projectHref) {
  if (projects === null) return '<p class="client-history-meta">Saved projects are unavailable.</p>';
  if (!projects.length) return '<p class="client-history-meta">No saved projects linked to this client.</p>';
  const active = projects.filter(project => project.status !== "complete");
  const completed = projects.filter(project => project.status === "complete");
  return `${active.length ? preview(active, project => projectRow(project, projectHref), "project", "data-client-history-more-projects") : ""}
    ${completed.length ? `<details class="client-history-disclosure" data-client-history-completed${!active.length ? " open" : ""}>
      <summary>Completed projects (${completed.length})</summary>
      ${preview(completed, project => projectRow(project, projectHref), "completed project", "data-client-history-more-completed")}
    </details>` : ""}`;
}

export function renderClientCompletedWork({ draft, today = invoiceIssuanceToday(), clientLabel = "" } = {}) {
  if (!draft) return "";
  const { title = "", completedOn = today, notes = "", error = "", busy = false, pending = false } = draft;
  const locked = busy || pending;
  return `<form class="client-completed-work" id="client-completed-work-form" data-client-completed-work-form
    aria-labelledby="client-completed-work-title" aria-busy="${Boolean(busy)}" data-preserve-workspace>
    <header>
      <h4 id="client-completed-work-title">Log completed work</h4>
      ${clientLabel ? `<p class="client-history-meta">For ${escape(clientLabel)}</p>` : ""}
    </header>
    <div class="client-completed-work-fields">
      <label>Project title<input name="title" type="text" maxlength="180" required value="${escape(title)}" ${locked ? "disabled" : ""} /></label>
      <label>Completed on<input name="completedOn" type="date" required value="${escape(completedOn)}" max="${escape(today)}" ${locked ? "disabled" : ""} /></label>
    </div>
    <label>Notes (optional)<textarea name="notes" rows="2" maxlength="6000" ${locked ? "disabled" : ""}>${escape(notes)}</textarea></label>
    ${error ? `<p class="client-completed-work-error" role="alert" data-client-completed-work-error>${escape(error)}</p>` : ""}
    <div class="client-completed-work-actions">
      <button type="button" class="btn btn-quiet" data-client-completed-work-cancel ${locked ? "disabled" : ""}>Cancel</button>
      <button type="submit" class="btn btn-primary" data-client-completed-work-submit ${busy ? "disabled" : ""}>${busy ? "Saving…" : pending ? "Retry original save" : "Save completed work"}</button>
    </div>
  </form>`;
}

export function renderClientBusinessHistory({
  model, state = "idle", error = "", projectHref, invoiceHref, canDownload = false,
  canLogCompletedWork = false, completedWorkDraft = null, today, clientLabel, completedWorkNotice = "", completedWorkProjectId,
} = {}) {
  const ready = state === "ready" && Boolean(model);
  const retry = state === "error" || ready;
  const showLogAction = canLogCompletedWork && ready && !completedWorkDraft;
  const notice = `<p class="client-history-meta" role="status" data-client-completed-work-notice tabindex="-1">${escape(completedWorkNotice)}</p>`;
  const savedProjectUrl = ready && completedWorkNotice && model.projects?.some(row => row.id === completedWorkProjectId)
    ? projectHref?.(completedWorkProjectId) : null;
  const workFeedback = savedProjectUrl === "#page/business-projects"
    ? `<div class="client-history-actions">${notice}${recordLink("project", completedWorkProjectId, "View saved project", () => savedProjectUrl)}</div>`
    : notice;
  return `<section class="client-business-history" data-client-business-history aria-label="Work &amp; invoices">
    <div class="client-history-heading"><h3>Work &amp; invoices</h3>
      ${retry || showLogAction ? `<div class="client-history-actions">
        ${retry ? '<button class="btn btn-quiet" type="button" data-client-history-retry>Refresh history</button>' : ""}
        ${showLogAction ? '<button class="btn" type="button" data-client-history-log-work>Log completed work</button>' : ""}
      </div>` : ""}
    </div>
    ${canLogCompletedWork ? `${workFeedback}
      ${renderClientCompletedWork({ draft: completedWorkDraft, today, clientLabel })}` : ""}
    ${ready ? `${canDownload && model.invoices?.some(invoice => invoice.payments?.some(row => row.receipt?.attachment))
      ? '<p class="client-history-meta" role="status" data-client-history-download-status></p>' : ""}
    <div class="client-history-columns">
      <div><h4>Projects</h4>${projectHistory(model.projects, projectHref)}</div>
      <div><h4>Saved invoices</h4>${model.invoices === null ? '<p class="client-history-meta">Saved invoices are unavailable.</p>'
        : model.invoices.length ? preview(model.invoices, invoice => invoiceRow(invoice, invoiceHref, canDownload), "invoice", "data-client-history-more-invoices")
          : '<p class="client-history-meta">No saved invoices linked to this client.</p>'}</div>
    </div>` : state === "error"
      ? `<p role="alert" class="client-history-meta">${escape(error || "Saved client history is unavailable.")}</p>`
      : state === "denied"
        ? '<p class="client-history-meta">Saved client history is unavailable for this account.</p>'
        : '<p role="status" class="client-history-meta">Loading saved client history…</p>'}
  </section>`;
}
