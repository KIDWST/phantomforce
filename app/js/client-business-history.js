import { financeReceiptAttachmentView, financeReceiptLink } from "./financeledger.js?v=phantom-live-20261226-448";
import { invoiceIssuanceToday, invoiceStatusLabel, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261226-448";
import { invoicePaidByMatches } from "./invoice-payments.js?v=phantom-live-20261226-448";

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CURRENCY = /^[A-Z]{3}$/u;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const invoiceStatuses = { draft: "Draft", sent: "Sent · recorded", paid: "Paid · recorded", void: "Void" };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const previewLimit = 3;
const deliveryPreviewLimit = 5;
const deliveryHistoryLimit = 50;
const CHICAGOSHOTS_TENANT = "client-chicagoshots";
const RECORD_ID = /^[a-zA-Z0-9_-]{1,120}$/u;
const financeMetrics = [
  ["billedMinor", "Billed", "invoices"],
  ["collectedMinor", "Collected", "payments"],
  ["outstandingMinor", "Outstanding", "payments"],
  ["costMinor", "Linked costs", "costs"],
  ["netCashMinor", "Cash after linked costs", "netCash"],
];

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

function clientFinanceView(raw) {
  const { through, coverage, totals } = raw ?? {};
  if (!date(through) || !coverage || !["invoices", "payments", "costs"].every(key => typeof coverage[key] === "boolean") ||
      (coverage.payments && !coverage.invoices) || !Array.isArray(totals)) throw invalid();
  const available = { ...coverage, netCash: coverage.payments && coverage.costs };
  const seen = new Set();
  const checkedTotals = totals.map(row => {
    if (!row || typeof row.currency !== "string" || !CURRENCY.test(row.currency) || seen.has(row.currency)) throw invalid();
    seen.add(row.currency);
    const checked = { currency: row.currency };
    for (const [key, , source] of financeMetrics) {
      const value = row[key];
      const validAmount = key === "netCashMinor" ? Number.isSafeInteger(value) : minor(value);
      if (available[source] ? !validAmount : value !== null) throw invalid();
      checked[key] = value;
    }
    if ((available.netCash && checked.netCashMinor !== checked.collectedMinor - checked.costMinor) ||
        (coverage.payments && checked.outstandingMinor > checked.billedMinor)) throw invalid();
    return checked;
  });
  return { through, coverage: { invoices: coverage.invoices, payments: coverage.payments, costs: coverage.costs }, totals: checkedTotals };
}

function clientDeliveriesView(raw, projectIds, asOf) {
  const { count, items } = raw ?? {};
  if (!Number.isSafeInteger(count) || count < 0 || !Array.isArray(items) ||
      items.length !== Math.min(count, deliveryHistoryLimit)) throw invalid();
  const seen = new Set(projectIds);
  const deliveries = items.map(row => {
    if (!row || typeof row.id !== "string" || !UUID.test(row.id) || seen.has(row.id) ||
        typeof row.projectId !== "string" || !UUID.test(row.projectId) || !projectIds.has(row.projectId) ||
        !bounded(row.title, 180) || !validInvoiceIssuedOn(row.deliveredOn, asOf)) throw invalid();
    seen.add(row.id);
    return { id: row.id, projectId: row.projectId, title: row.title, deliveredOn: row.deliveredOn };
  });
  deliveries.sort((a, b) => b.deliveredOn.localeCompare(a.deliveredOn) || a.id.localeCompare(b.id));
  return { count, items: deliveries };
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

  const financeEnabled = tenantId === CHICAGOSHOTS_TENANT;
  const invoiceIds = new Set();
  const paymentIds = new Set();
  const invoices = payload.invoices?.map(raw => {
    if (!bounded(raw?.id, 90) || invoiceIds.has(raw.id) || !bounded(raw.number, 90) ||
        !Object.hasOwn(invoiceStatuses, raw.status) || typeof raw.currency !== "string" || !CURRENCY.test(raw.currency) ||
        !Number.isSafeInteger(raw.totalMinor) || !optionalDate(raw.issueDate) || !optionalDate(raw.dueDate) ||
        (raw.issuedOn !== undefined && !date(raw.issuedOn)) ||
        (raw.payments !== null && !Array.isArray(raw.payments))) throw invalid();
    if (raw.linkedViaProject !== undefined || raw.linkedProjectId !== undefined) {
      if (!financeEnabled || raw.linkedViaProject !== true || typeof raw.linkedProjectId !== "string" ||
          !RECORD_ID.test(raw.linkedProjectId) || !projectIds.has(raw.linkedProjectId)) throw invalid();
    }
    invoiceIds.add(raw.id);
    const payments = raw.payments?.map(row => paymentView(row, paymentIds)) ?? null;
    const matchedMinor = payments?.reduce((sum, row) => sum + row.amountMinor, 0) ?? null;
    if (matchedMinor !== null && !minor(matchedMinor)) throw invalid();
    const balanceMinor = matchedMinor === null || raw.status === "void" ? null : Math.max(0, raw.totalMinor - matchedMinor);
    if (raw.matchedMinor !== matchedMinor || raw.balanceMinor !== balanceMinor) throw invalid();
    return {
      id: raw.id, number: raw.number, issueDate: raw.issueDate, dueDate: raw.dueDate, status: raw.status,
      ...(raw.issuedOn ? { issuedOn: raw.issuedOn } : {}),
      ...(raw.linkedViaProject ? { linkedViaProject: true, linkedProjectId: raw.linkedProjectId } : {}),
      currency: raw.currency, totalMinor: raw.totalMinor, balanceMinor, matchedMinor, payments,
      ...(financeEnabled && invoicePaidByMatches(raw, matchedMinor) ? { paidByMatches: true } : {}),
    };
  }) ?? null;
  let account = null;
  if (payload.account !== null && payload.account !== undefined) {
    const raw = payload.account;
    if (!raw || !bounded(raw.name, 180) ||
        !Number.isSafeInteger(raw.contactCount) || raw.contactCount < 1 || raw.contactCount > 5000) throw invalid();
    account = { name: raw.name.trim(), contactCount: raw.contactCount };
  }
  const history = { projects, invoices, ...(account ? { account } : {}) };
  if (!financeEnabled) return history;
  if (payload.finance !== undefined) {
    try { history.finance = clientFinanceView(payload.finance); } catch { history.finance = null; }
  }
  if (Object.hasOwn(payload, "deliveries")) {
    history.deliveries = null;
    if (payload.deliveries !== null && projects !== null) {
      try { history.deliveries = clientDeliveriesView(payload.deliveries, projectIds, invoiceIssuanceToday()); }
      catch { /* Keep the verified projects and finances visible. */ }
    }
  }
  return history;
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

function renderClientFinances(finance) {
  if (finance === undefined) return "";
  const { through, coverage, totals = [] } = finance ?? {};
  const missing = coverage && [!coverage.invoices && "billed amounts", !coverage.payments && "matched payments",
    !coverage.costs && "linked costs"].filter(Boolean);
  return `<section class="client-history-finances" data-client-history-finances aria-labelledby="client-history-finance-title">
    <div class="client-history-heading"><h4 id="client-history-finance-title">Client finances</h4>
      ${through ? `<span class="client-history-meta">Through ${time(through)} · Chicago</span>` : ""}</div>
    ${!finance || missing.length === 3
      ? '<p class="client-history-meta">Client finances are unavailable. Refresh history to check again.</p>'
      : `${missing.length ? `<p class="client-history-meta">Could not verify ${escape(missing.join(", "))}. Refresh history to check again.</p>` : ""}
        ${totals.length ? `<div class="client-history-finance-currencies">${totals.map(row => `
          <div class="client-history-finance-currency" data-client-history-finance-currency="${row.currency}">
            <h5>${row.currency}</h5>
            <dl>${financeMetrics.map(([key, label]) => `<div><dt>${label}</dt>
              <dd data-client-history-finance-metric="${key}">${row[key] === null ? "Unavailable" : amount(row[key], row.currency)}</dd></div>`).join("")}</dl>
          </div>`).join("")}</div>`
          : `<p class="client-history-meta">${missing.length ? "No amounts could be verified from the available records."
            : "No billed invoices, matched payments or linked project costs."}</p>`}`}
  </section>`;
}

function recordLink(type, id, text, url) {
  const route = type === "invoice" ? "#page/money" : "#page/business-projects";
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
  const statusText = invoice.paidByMatches ? "Paid · matched" : invoiceStatusLabel(invoice);
  const documentDate = issueDate && `${status === "draft" || issuedOn ? "Invoice date" : "Issued"} ${time(issueDate)}`;
  const dates = [issuedOn && `Recorded issue date ${time(issuedOn)}`, documentDate, dueDate && `Due ${time(dueDate)}`].filter(Boolean).join(" \u00b7 ");
  return `<li class="client-history-row" data-client-history-invoice="${escape(id)}">
    <div class="client-history-invoice-heading">${recordLink("invoice", id, number, invoiceHref)}
      <strong>${amount(totalMinor, currency)}</strong></div>
    <span class="client-history-meta">${statusText}${dates ? " · " + dates : ""}${invoice.linkedViaProject ? " · Via linked project" : ""}</span>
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

function preview(rows, render, noun, showAllHook, { limit = previewLimit, plural = noun + "s" } = {}) {
  const first = rows.slice(0, limit);
  const more = rows.slice(limit);
  return `<ul class="client-history-list">${first.map(render).join("")}</ul>${more.length ? `
    <details class="client-history-disclosure" ${showAllHook}>
      <summary>Show ${more.length} more ${more.length === 1 ? noun : plural}</summary>
      <ul class="client-history-list">${more.map(render).join("")}</ul>
    </details>` : ""}`;
}

function deliveryHistory(deliveries, projects, deliveryHref) {
  if (deliveries === undefined) return "";
  const projectTitles = new Map(projects?.map(project => [project.id, project.title]));
  const row = item => `<li class="client-history-row" data-client-history-delivery="${escape(item.id)}">
    ${recordLink("delivery", item.id, item.title, deliveryHref)}
    <span class="client-history-meta">Delivered ${time(item.deliveredOn)} · ${escape(projectTitles.get(item.projectId))}</span>
  </li>`;
  return `<div data-client-history-deliveries><h4>Recorded deliveries</h4>
    <p class="client-history-meta" role="status" data-client-history-delivery-open-status></p>
    ${deliveries === null ? '<p class="client-history-meta">Recorded deliveries are unavailable. Refresh history to check again.</p>'
      : deliveries.count === 0 ? '<p class="client-history-meta">No recorded deliveries linked to this client.</p>'
      : `<p class="client-history-meta" data-client-history-delivery-count>${deliveries.count > deliveries.items.length ? `Newest ${deliveries.items.length} of ` : ""}${deliveries.count} recorded ${deliveries.count === 1 ? "delivery" : "deliveries"}</p>
        ${preview(deliveries.items, row, "delivery", "data-client-history-more-deliveries", { limit: deliveryPreviewLimit, plural: "deliveries" })}`}
  </div>`;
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

export function validClientProjectTargetDate(value) {
  return value === "" || Boolean(date(value) && !value.startsWith("0000"));
}

function renderClientWorkForm({ draft, today = invoiceIssuanceToday(), clientLabel = "" } = {}) {
  if (!draft) return "";
  const starting = draft.mode === "start";
  const { title = "", dueOn = "", completedOn = today, completionDateUnknown = false, notes = "", error = "", busy = false, pending = false } = draft;
  const locked = busy || pending;
  const name = starting ? "client-start-project" : "client-completed-work";
  const hooks = starting
    ? { form: "data-client-start-project-form", error: "data-client-start-project-error", cancel: "data-client-start-project-cancel", submit: "data-client-start-project-submit" }
    : { form: "data-client-completed-work-form", error: "data-client-completed-work-error", cancel: "data-client-completed-work-cancel", submit: "data-client-completed-work-submit" };
  return `<form class="client-completed-work" id="${name}-form" ${hooks.form}
    aria-labelledby="${name}-title" aria-busy="${Boolean(busy)}" data-preserve-workspace>
    <header>
      <h4 id="${name}-title">${starting ? "Start project" : "Log completed work"}</h4>
      ${clientLabel ? `<p class="client-history-meta">For ${escape(clientLabel)}</p>` : ""}
    </header>
    <div class="client-completed-work-fields">
      <label>Project title<input name="title" type="text" maxlength="180" required value="${escape(title)}" ${locked ? "disabled" : ""} /></label>
      ${starting
        ? `<label>Target date (optional)<input name="dueOn" type="date" value="${escape(dueOn)}" ${locked ? "disabled" : ""} /></label>`
        : `<label>Completed on<input name="completedOn" type="date"${completionDateUnknown ? "" : " required"} value="${escape(completedOn)}" max="${escape(today)}" ${completionDateUnknown || locked ? "disabled" : ""} /></label>
          <label class="client-completed-work-unknown"><input name="completionDateUnknown" type="checkbox" value="yes"${completionDateUnknown ? " checked" : ""}${locked ? " disabled" : ""} /> I don’t know the exact completion date</label>`}
    </div>
    <label>${starting ? "Brief (optional)" : "Notes (optional)"}<textarea name="notes" rows="2" maxlength="6000" ${locked ? "disabled" : ""}>${escape(notes)}</textarea></label>
    ${error ? `<p class="client-completed-work-error" role="alert" ${hooks.error}>${escape(error)}</p>` : ""}
    <div class="client-completed-work-actions">
      <button type="button" class="btn btn-quiet" ${hooks.cancel} ${locked ? "disabled" : ""}>Cancel</button>
      <button type="submit" class="btn btn-primary" ${hooks.submit} ${busy ? "disabled" : ""}>${busy ? "Saving…" : pending ? "Retry original save" : starting ? "Save project" : "Save completed work"}</button>
    </div>
  </form>`;
}

function clientWorkFeedback(receipt, projects, projectHref) {
  if (!receipt) return "";
  const started = receipt.mode === "start";
  const notice = `<p class="client-history-meta" role="status" ${started ? "data-client-start-project-notice" : "data-client-completed-work-notice"} tabindex="-1">${started ? "Project started." : "Completed work saved."}</p>`;
  if (projects?.some(row => row.id === receipt.projectId) && projectHref?.(receipt.projectId) === "#page/business-projects") {
    return `<div class="client-history-actions">${notice}${recordLink("project", receipt.projectId, "View saved project", projectHref)}</div>`;
  }
  return notice;
}

export function renderClientBusinessHistory({
  model, state = "idle", error = "", projectHref, invoiceHref, deliveryHref, canDownload = false,
  canSaveWork = false, workDraft = null, workReceipt = null, today, clientLabel,
} = {}) {
  const ready = state === "ready" && Boolean(model);
  const retry = state === "error" || ready;
  const showWorkActions = canSaveWork && ready && !workDraft;
  return `<section class="client-business-history" data-client-business-history aria-label="Work &amp; invoices">
    <div class="client-history-heading"><h3>Work &amp; invoices</h3>
      ${retry || showWorkActions ? `<div class="client-history-actions">
        ${retry ? '<button class="btn btn-quiet" type="button" data-client-history-retry>Refresh history</button>' : ""}
        ${showWorkActions ? '<button class="btn btn-primary" type="button" data-client-history-start-project>Start project</button><button class="btn" type="button" data-client-history-log-work>Log completed work</button>' : ""}
      </div>` : ""}
    </div>
    ${ready && model.account ? `<p class="client-history-account" data-client-history-company="${escape(model.account.name)}"><strong>Company</strong> · ${escape(model.account.name)} · ${model.account.contactCount} linked ${model.account.contactCount === 1 ? "contact" : "contacts"}</p>` : ""}
    ${canSaveWork ? `${clientWorkFeedback(workReceipt, ready ? model.projects : null, projectHref)}
      ${renderClientWorkForm({ draft: workDraft, today, clientLabel })}` : ""}
    ${ready ? `${canDownload && model.invoices?.some(invoice => invoice.payments?.some(row => row.receipt?.attachment))
      ? '<p class="client-history-meta" role="status" data-client-history-download-status></p>' : ""}
    ${renderClientFinances(model.finance)}
    ${model.invoices?.some(row => row.linkedViaProject) ? '<p class="client-history-meta" role="status" data-client-history-invoice-open-status></p>' : ""}
    <div class="client-history-columns">
      <div><h4>Projects</h4>${projectHistory(model.projects, projectHref)}</div>
      ${deliveryHistory(model.deliveries, model.projects, deliveryHref)}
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
