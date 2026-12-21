import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261221-417";

const TENANT_ID = "client-chicagoshots";
const PAGE_SIZE = 20;
const RECORD_ID = /^[A-Za-z0-9_-]{1,90}$/u;
const activityKinds = {
  issued: { source: "invoices", countKey: "issuedCount", records: "invoices", date: "Issue date", label: "Invoices issued" },
  received: { source: "payments", countKey: "receivedCount", records: "payments", date: "Received date", label: "Payments received" },
  spent: { source: "expenses", countKey: "spentCount", records: "expenses", date: "Spent date", label: "Recorded spending" },
};
const CURRENCY = /^[A-Z]{3}$/u;
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const count = value => Number.isSafeInteger(value) && value >= 0;
const isText = (value, max) => typeof value === "string" && value.length <= max &&
  Boolean(value.trim()) && !/[\u0000-\u001f\u007f]/u.test(value);
const dated = value => `<time datetime="${value}">${escape(dateLabel.format(new Date(`${value}T00:00:00Z`)))}</time>`;

function checkedReport(raw, query) {
  const invalid = () => new Error("Saved billing activity could not be verified.");
  if (raw?.ok !== true || raw.tenant_id !== TENANT_ID || raw.kind !== query.kind ||
      raw.from !== query.from || raw.to !== query.to || !validInvoiceIssuedOn(raw.today, raw.today) ||
      !validInvoiceIssuedOn(raw.to, raw.today) ||
      typeof raw.sources?.invoices !== "boolean" || typeof raw.sources?.payments !== "boolean" ||
      typeof raw.sources?.expenses !== "boolean" ||
      (raw.sources.payments && !raw.sources.invoices) ||
      !Array.isArray(raw.currencies) || !Array.isArray(raw.items) || raw.pageSize !== PAGE_SIZE) throw invalid();

  const { invoices, payments, expenses } = raw.sources;
  const { source, countKey } = activityKinds[query.kind];
  if (invoices ? !count(raw.unrecordedIssuanceCount) : raw.unrecordedIssuanceCount !== null) throw invalid();
  const codes = new Set();
  let verifiedCount = 0;
  for (const row of raw.currencies) {
    if (!row || typeof row.currency !== "string" || !CURRENCY.test(row.currency) || codes.has(row.currency) ||
        (invoices ? !Number.isSafeInteger(row.issuedMinor) || !count(row.issuedCount) :
          row.issuedMinor !== null || row.issuedCount !== null) ||
        (payments ? !count(row.receivedMinor) || !count(row.receivedCount) :
          row.receivedMinor !== null || row.receivedCount !== null) ||
        (expenses ? !count(row.spentMinor) || !count(row.spentCount) :
          row.spentMinor !== null || row.spentCount !== null) ||
        (payments && expenses ? !Number.isSafeInteger(row.netMinor) || row.netMinor !== row.receivedMinor - row.spentMinor :
          row.netMinor !== null)) throw invalid();
    codes.add(row.currency);
    verifiedCount += row[countKey] ?? 0;
  }
  const available = raw.sources[source];
  if (available ? !count(raw.total) || raw.total !== verifiedCount : raw.total !== null) throw invalid();
  const lastPage = Math.max(1, Math.ceil((raw.total ?? 0) / PAGE_SIZE));
  if (raw.page !== Math.min(query.page, lastPage) ||
      raw.items.length !== Math.min(PAGE_SIZE, (raw.total ?? 0) - (raw.page - 1) * PAGE_SIZE)) throw invalid();

  const ids = new Set();
  for (const row of raw.items) {
    if (!row || !isText(row.id, 90) || ids.has(row.id) || !codes.has(row.currency) ||
        !validInvoiceIssuedOn(row.date, raw.to) || row.date < raw.from ||
        !Number.isSafeInteger(row.amountMinor) || (query.kind !== "issued" && row.amountMinor <= 0)) throw invalid();
    if (query.kind === "spent") {
      if (!RECORD_ID.test(row.id) || !isText(row.description, 180) || !isText(row.category, 100)) throw invalid();
    } else if (typeof row.invoiceId !== "string" || !RECORD_ID.test(row.invoiceId) ||
        (query.kind === "issued" && row.id !== row.invoiceId) || !isText(row.invoiceNumber, 90) ||
        (row.clientLabel !== null && !isText(row.clientLabel, 180))) throw invalid();
    ids.add(row.id);
  }
  return raw;
}

function asCurrency(minor, code) {
  if (minor === null) return "Unavailable";
  return escape(new Intl.NumberFormat(undefined, {
    style: "currency", currency: code, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(minor / 100));
}

function totalsMarkup(report) {
  if (!report.currencies.length) return "";
  return `<ul class="cs-billing-totals" role="list" aria-label="Billing totals by currency">
    ${report.currencies.map(row => `<li data-cs-billing-currency="${row.currency}">
      <span class="cs-billing-code">${row.currency}</span>
      <dl>
        <div><dt>Invoices issued</dt><dd data-cs-billing-issued>${asCurrency(row.issuedMinor, row.currency)}</dd></div>
        <div><dt>Payments received</dt><dd data-cs-billing-received>${asCurrency(row.receivedMinor, row.currency)}</dd></div>
        <div><dt>Recorded spending</dt><dd data-cs-billing-spent>${asCurrency(row.spentMinor, row.currency)}</dd></div>
        <div><dt>After spending</dt><dd data-cs-billing-net>${asCurrency(row.netMinor, row.currency)}</dd></div>
      </dl>
    </li>`).join("")}
  </ul>
  <p class="cs-billing-total-note">After spending subtracts recorded spending from matched customer payments.</p>`;
}

function rowsMarkup(report) {
  const { label, records, date: dateTitle } = activityKinds[report.kind];
  const spending = report.kind === "spent";
  if (report.total === null) return "";
  const empty = spending ? "recorded expenses" : report.kind === "issued" ? "invoices issued" : "matched payments received";
  if (report.total === 0) return `<p class="cs-job-finance-empty">No ${empty} in this period.</p>`;

  const first = (report.page - 1) * PAGE_SIZE + 1;
  const last = first + report.items.length - 1;
  return `<div class="cs-billing-record-labels" aria-hidden="true"><span>${spending ? "Expense" : "Invoice"}</span><span>${dateTitle}</span><span>Amount</span></div>
    <ul class="cs-billing-records" role="list" aria-label="${label}">
      ${report.items.map(row => `<li data-cs-billing-row="${escape(row.id)}">
        <div class="cs-billing-invoice">
          ${spending
            ? `<button type="button" data-cs-billing-expense="${row.id}" aria-label="Open expense ${escape(row.description)}">${escape(row.description)}</button>
               <span>${escape(row.category)}</span>`
            : `<button type="button" data-cs-billing-invoice="${row.invoiceId}" aria-label="Open invoice ${escape(row.invoiceNumber)}">${escape(row.invoiceNumber)}</button>
               ${row.clientLabel ? `<span>${escape(row.clientLabel)}</span>` : ""}`}
        </div>
        <div class="cs-billing-record-date"><span class="cs-billing-mobile-label">${dateTitle}</span> ${dated(row.date)}</div>
        <strong class="cs-billing-record-amount">${asCurrency(row.amountMinor, row.currency)}</strong>
      </li>`).join("")}
    </ul>
    <footer class="cs-job-finance-footer">
      <span>Showing ${first}–${last} of ${report.total} ${records}</span>
      ${report.total > PAGE_SIZE ? `<div class="cs-job-finance-page-controls" aria-label="Billing activity pages">
        <button type="button" class="cs-button" data-cs-billing-previous${report.page === 1 ? " disabled" : ""}>Previous</button>
        <button type="button" class="cs-button" data-cs-billing-next${last >= report.total ? " disabled" : ""}>Next</button>
      </div>` : ""}
    </footer>`;
}

function monthPeriod(preset, today) {
  if (preset === "this-month") return { from: `${today.slice(0, 7)}-01`, to: today };
  const lastDay = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  lastDay.setUTCDate(0);
  const to = lastDay.toISOString().slice(0, 10);
  return { from: `${to.slice(0, 7)}-01`, to };
}

export function mountChicagoShotsBillingActivity(root, {
  isCurrent, loadReport, openInvoice, openExpense, reviewMissingIssueDates, now = () => new Date(),
}) {
  root.innerHTML = `<details class="cs-job-finance cs-billing-activity" data-cs-billing-activity>
    <summary>Billing activity</summary>
    <div class="cs-job-finance-body cs-billing-body" data-cs-billing-body>
      <div class="cs-billing-toolbar">
        <label>Period
          <select data-cs-billing-period>
            <option value="this-month">This month</option>
            <option value="last-month">Last month</option>
            <option value="custom">Custom dates</option>
          </select>
        </label>
        <button class="cs-button" type="button" data-cs-billing-refresh>Refresh</button>
      </div>
      <form class="cs-billing-period-form" data-cs-billing-dates novalidate hidden>
        <label>From <input type="date" name="from" required aria-describedby="cs-billing-date-message"></label>
        <label>To <input type="date" name="to" required aria-describedby="cs-billing-date-message"></label>
        <button class="cs-button" type="submit" data-cs-billing-apply>Apply</button>
        <p id="cs-billing-date-message" class="cs-billing-date-message" role="alert"></p>
      </form>
      <div class="cs-billing-kinds" role="group" aria-label="Billing records">
        ${Object.entries(activityKinds).map(([kind, { label }]) =>
          `<button type="button" class="cs-button" data-cs-billing-kind="${kind}" aria-pressed="${kind === "issued"}">${label}</button>`,
        ).join("")}
      </div>
      <p class="cs-job-finance-status" data-cs-billing-status tabindex="-1" role="status"></p>
      <div class="cs-billing-results" data-cs-billing-results></div>
    </div>
  </details>`;
  const details = root.querySelector("[data-cs-billing-activity]");
  const body = details.querySelector("[data-cs-billing-body]");
  const period = body.querySelector("[data-cs-billing-period]");
  const form = body.querySelector("[data-cs-billing-dates]");
  const fromInput = form.elements.namedItem("from");
  const toInput = form.elements.namedItem("to");
  const formError = form.querySelector("[role=alert]");
  const refreshButton = body.querySelector("[data-cs-billing-refresh]");
  const status = body.querySelector("[data-cs-billing-status]");
  const results = body.querySelector("[data-cs-billing-results]");
  const kindButtons = [...body.querySelectorAll("[data-cs-billing-kind]")];
  const doc = root.ownerDocument;
  const chicagoToday = () => invoiceIssuanceToday(new Date(typeof now === "function" ? now() : now));
  const initial = monthPeriod("this-month", chicagoToday());
  let query = { ...initial, kind: "issued", page: 1 };
  let activeRequest = null, model = null, disposed = false, denied = false;
  const available = () => !disposed && !denied && details.isConnected && isCurrent();

  function clearDateError() {
    formError.textContent = "";
    fromInput.removeAttribute("aria-invalid");
    toInput.removeAttribute("aria-invalid");
  }

  function editDates(range) {
    clearDateError();
    fromInput.value = range.from;
    toInput.value = range.to;
    fromInput.max = toInput.max = chicagoToday();
  }

  function visibleQuery() {
    return period.value === "custom" ? query : { ...query, ...monthPeriod(period.value, chicagoToday()) };
  }

  function selectKind(kind) {
    for (const button of kindButtons) button.setAttribute("aria-pressed", String(button.dataset.csBillingKind === kind));
  }

  function showStatus(text) {
    status.textContent = text;
  }

  function paint(report) {
    const { invoices, payments, expenses } = report.sources;
    const messages = [];
    if (!invoices) messages.push("Saved invoice records and matched payments are unavailable.");
    else if (!payments) messages.push("Matched payment records are unavailable.");
    if (!expenses) messages.push("Recorded spending is unavailable.");
    if (report.kind === "spent" && expenses) messages.push("Spending uses saved transaction dates. Entries categorized as transfers, owner draws, or loans are excluded.");
    if (!messages.length) {
      messages.push(report.kind === "issued" ? "Showing active invoices by actual issue date." : "Showing matched payments by actual received date.");
    }
    showStatus(messages.join(" "));

    const missingDate = report.unrecordedIssuanceCount > 0 ? `<div class="cs-billing-missing-date">
      <p class="cs-job-finance-status">Across ChicagoShots, ${report.unrecordedIssuanceCount} active ${report.unrecordedIssuanceCount === 1
        ? "invoice has" : "invoices have"} no recorded issue date.</p>
      <button class="cs-button" type="button" data-cs-billing-missing-issue-review>Review invoices missing a date</button>
    </div>` : "";
    results.innerHTML = `<p class="cs-billing-active-range">${dated(report.from)} – ${dated(report.to)} · Chicago</p>
      ${totalsMarkup(report)}${missingDate}${rowsMarkup(report)}`;
  }

  async function load(next = visibleQuery(), focusSelector) {
    if (!available() || !details.open) return;
    if (activeRequest && Object.keys(next).every(key => next[key] === query[key])) return;
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    query = next;
    model = null;
    body.setAttribute("aria-busy", "true");
    selectKind(query.kind);
    refreshButton.disabled = true;
    results.replaceChildren();
    showStatus("Checking saved billing activity…");

    const owns = () => available() && details.open && activeRequest === request && !request.signal.aborted;
    try {
      const payload = await loadReport(next, { signal: request.signal });
      if (!owns()) return;
      model = checkedReport(payload, next);
      query = { ...next, page: model.page };
      paint(model);
    } catch (error) {
      if (!owns()) return;
      if (error?.status === 401 || error?.status === 403) {
        root.hidden = true;
        denied = true;
        details.remove();
      } else showStatus("Saved billing activity could not be verified. Try refreshing.");
    } finally {
      if (activeRequest === request) {
        activeRequest = null;
        body.removeAttribute("aria-busy");
        refreshButton.disabled = false;
        if (available() && details.open && focusSelector && doc.activeElement === doc.body) {
          (body.querySelector(`${focusSelector}:not(:disabled)`) || status).focus({ preventScroll: true });
        }
      }
    }
  }

  function toggle() {
    if (details.open) void load();
    else {
      activeRequest?.abort();
      activeRequest = null;
      model = null;
      results.replaceChildren();
      status.textContent = "";
      body.removeAttribute("aria-busy");
      refreshButton.disabled = false;
    }
  }

  function changePeriod() {
    if (!available() || !details.open) return;
    form.hidden = period.value !== "custom";
    const next = visibleQuery();
    editDates(next);
    if (form.hidden) void load({ ...next, page: 1 });
  }

  function applyDates(event) {
    event.preventDefault();
    if (!available() || !details.open || period.value !== "custom") return;
    clearDateError();
    const from = fromInput.value, to = toInput.value, today = chicagoToday();
    const missing = !validInvoiceIssuedOn(from, today) ? fromInput : !validInvoiceIssuedOn(to, today) ? toInput : null;
    if (missing || from > to) {
      const invalidInput = missing || toInput;
      invalidInput.setAttribute("aria-invalid", "true");
      formError.textContent = missing ? "Choose two dates through today in Chicago." : "Choose an end date on or after the start date.";
      invalidInput.focus();
      return;
    }
    void load({ ...query, from, to, page: 1 });
  }

  function click(event) {
    if (!available() || !details.open) return;
    const target = event.target.closest("button");
    if (!target || target.disabled) return;
    const { csBillingInvoice: id, csBillingExpense: expenseId, csBillingKind: kind } = target.dataset;
    const expense = expenseId && model?.kind === "spent" ? model.items.find(row => row.id === expenseId) : null;
    if (expense) openExpense(expense);
    else if (id && model?.kind !== "spent" && model?.items.some(row => row.invoiceId === id)) openInvoice(id);
    else if (model?.unrecordedIssuanceCount > 0 && target.matches("[data-cs-billing-missing-issue-review]")) {
      reviewMissingIssueDates();
    } else if (kind && kind !== query.kind) void load({ ...visibleQuery(), kind, page: 1 });
    else if (target === refreshButton) {
      void load(visibleQuery(), "[data-cs-billing-refresh]");
    } else if (model && target.matches("[data-cs-billing-next]")) {
      void load({ ...query, page: query.page + 1 }, "[data-cs-billing-next]");
    } else if (model && target.matches("[data-cs-billing-previous]")) {
      void load({ ...query, page: query.page - 1 }, "[data-cs-billing-previous]");
    }
  }

  editDates(initial);
  details.addEventListener("toggle", toggle);
  period.addEventListener("change", changePeriod);
  form.addEventListener("submit", applyDates);
  form.addEventListener("input", clearDateError);
  body.addEventListener("click", click);
  return {
    refresh: () => load(),
    destroy() {
      disposed = true;
      activeRequest?.abort();
      activeRequest = null;
      model = null;
      details.removeEventListener("toggle", toggle);
      period.removeEventListener("change", changePeriod);
      form.removeEventListener("submit", applyDates);
      form.removeEventListener("input", clearDateError);
      body.removeEventListener("click", click);
      details.remove();
    },
  };
}
