const PAGE_SIZE = 20;
const TENANT_ID = "client-chicagoshots";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CURRENCY = /^[A-Z]{3}$/u;
const RECORD_ID = /^[A-Za-z0-9_-]{1,120}$/u;
const metrics = [
  ["invoiced_minor", "Issued invoices"], ["received_minor", "Collected"],
  ["expenses_minor", "Linked costs"], ["net_cash_minor", "Cash after linked costs"],
  ["outstanding_minor", "Outstanding"],
];
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const invalid = () => new Error("Saved job finances could not be verified.");
const isText = value => typeof value === "string" && value.length <= 180 && Boolean(value.trim());

function checkedReport(raw, tenantId) {
  if (tenantId !== TENANT_ID || raw?.ok !== true || raw.tenant_id !== tenantId ||
      typeof raw.today !== "string" || !DATE.test(raw.today) ||
      typeof raw.sources?.invoices !== "boolean" || typeof raw.sources?.ledger !== "boolean" ||
      !Array.isArray(raw.currencies) || !raw.currencies.every(code => typeof code === "string" && CURRENCY.test(code)) ||
      new Set(raw.currencies).size !== raw.currencies.length ||
      (raw.currencies.length ? !raw.currencies.includes(raw.currency) : raw.currency !== null) ||
      !Number.isSafeInteger(raw.total) || raw.total < 0 || (raw.currency === null && raw.total !== 0) ||
      (!raw.sources.invoices && !raw.sources.ledger && (raw.total !== 0 || raw.currencies.length)) ||
      !Number.isSafeInteger(raw.page) || raw.page < 1 || raw.page > Math.max(1, Math.ceil(raw.total / PAGE_SIZE)) ||
      raw.page_size !== PAGE_SIZE || !Array.isArray(raw.items) ||
      raw.items.length !== Math.min(PAGE_SIZE, raw.total - (raw.page - 1) * PAGE_SIZE)) throw invalid();
  const through = new Date(`${raw.today}T00:00:00Z`);
  if (!Number.isFinite(through.getTime()) || through.toISOString().slice(0, 10) !== raw.today) throw invalid();

  const { invoices, ledger } = raw.sources;
  const paymentSources = invoices && ledger;
  const seen = new Set();
  for (const row of raw.items) {
    if (!row || typeof row.id !== "string" || !RECORD_ID.test(row.id) || seen.has(row.id) || !isText(row.title) ||
        (row.clientLabel !== null && !isText(row.clientLabel))) throw invalid();
    seen.add(row.id);
    for (const [key] of metrics) {
      const value = row[key];
      const signed = key === "net_cash_minor" || key === "invoiced_minor";
      if (value !== null && (!Number.isSafeInteger(value) || (!signed && value < 0))) throw invalid();
    }
    if (invoices !== (row.invoiced_minor !== null) || ledger !== (row.expenses_minor !== null) ||
        paymentSources !== (row.received_minor !== null) || paymentSources !== (row.outstanding_minor !== null)) throw invalid();
    const net = row.received_minor === null || row.expenses_minor === null
      ? null : row.received_minor - row.expenses_minor;
    if (row.net_cash_minor !== net) throw invalid();
  }
  return {
    today: raw.today, through, sources: raw.sources, currencies: raw.currencies, currency: raw.currency,
    page: raw.page, total: raw.total, items: raw.items,
  };
}

const focusSelectors = [
  "[data-cs-job-finance-currency]", "[data-cs-job-finance-refresh]",
  "[data-cs-job-finance-previous]", "[data-cs-job-finance-next]",
];

function statusMarkup(message, alert = false) {
  return `<p class="cs-job-finance-status" data-cs-job-finance-status tabindex="-1" role="${alert ? "alert" : "status"}">${message}</p>`;
}

function resultsMarkup(model) {
  const { today, through, sources, currency, page, total, items } = model;
  const missing = [!sources.invoices && "invoices", !sources.ledger && "ledger records"].filter(Boolean);
  const checked = `Report through <time datetime="${today}">${escape(dateLabel.format(through))}</time> · Chicago`;
  const coverage = missing.length ? statusMarkup(`Some totals are unavailable. Could not verify saved ${missing.join(" or ")}.`) : "";
  if (!items.length) return `${statusMarkup(checked)}${coverage}<p class="cs-job-finance-empty">${missing.length
    ? "No job finances could be verified from the available records."
    : "No jobs have linked issued invoices, matched payments, or expenses."}</p>`;

  const format = new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const showAmount = value => value === null ? "Unavailable" : escape(format.format(value / 100));
  const first = (page - 1) * PAGE_SIZE + 1;
  const last = first + items.length - 1;
  return `${statusMarkup(checked)}${coverage}
    <div class="cs-job-finance-columns" aria-hidden="true"><span>Project</span>${metrics.map(([, label]) => `<span>${label}</span>`).join("")}</div>
    <ul class="cs-job-finance-list" role="list" aria-label="Job finances in ${currency}">${items.map(row => `
      <li class="cs-job-finance-row" data-cs-job-finance-row="${row.id}">
        <div class="cs-job-finance-project"><a href="#page/business-projects" data-cs-job-finance-project="${row.id}">${escape(row.title)}</a>
        ${row.clientLabel ? `<span>${escape(row.clientLabel)}</span>` : ""}</div>
        <dl>${metrics.map(([key, label]) => `<div><dt>${label}</dt><dd data-cs-job-finance-metric="${key}"${row[key] === null
          ? " data-cs-job-finance-unavailable" : key === "net_cash_minor" && row[key] < 0 ? " data-cs-job-finance-negative" : ""}>${showAmount(row[key])}</dd></div>`).join("")}</dl>
      </li>`).join("")}</ul>
    <footer class="cs-job-finance-footer">
      <span>Showing ${first}–${last} of ${total} ${total === 1 ? "job" : "jobs"} in ${currency}. Collected uses matched payments.</span>
      ${total > PAGE_SIZE ? `<div class="cs-job-finance-page-controls">
        <button class="cs-button" type="button" data-cs-job-finance-previous ${page === 1 ? "disabled" : ""}>Previous</button>
        <button class="cs-button" type="button" data-cs-job-finance-next ${last === total ? "disabled" : ""}>Next</button>
      </div>` : ""}
    </footer>`;
}

export function mountChicagoShotsJobFinanceReport(root, { tenantId, isCurrent, load, onOpenProject }) {
  let model = null, pending = null, query = { currency: null, page: 1 }, disposed = false;
  root.hidden = false;
  root.innerHTML = `<details class="cs-job-finance" data-cs-job-finance-report>
    <summary>Job finances</summary>
    <div class="cs-job-finance-body" data-cs-job-finance-body></div>
  </details>`;
  const details = root.querySelector("details");
  const body = root.querySelector("[data-cs-job-finance-body]");
  const doc = root.ownerDocument;
  const current = () => !disposed && details.isConnected && tenantId === TENANT_ID && isCurrent();

  function paint(state) {
    const ready = state === "ready" && model;
    body.setAttribute("aria-busy", String(state === "loading"));
    body.innerHTML = `<div class="cs-job-finance-toolbar">
      ${ready && model.currencies.length > 1 ? `<label>Currency <select data-cs-job-finance-currency>
        ${model.currencies.map(code => `<option value="${code}"${code === model.currency ? " selected" : ""}>${code}</option>`).join("")}
      </select></label>` : ""}
      <button class="cs-button" type="button" data-cs-job-finance-refresh ${state === "loading" ? "disabled" : ""}>${state === "error"
        ? "Try again" : "Refresh"}</button>
    </div>${ready ? resultsMarkup(model) : state === "error" ? statusMarkup("Saved job finances are unavailable.", true)
      : statusMarkup("Checking saved job finances…")}`;
  }

  async function refresh(next = query) {
    if (!current() || !details.open || details.hidden || pending) return;
    const focusedControl = body.contains(doc.activeElement) && focusSelectors.find(selector => doc.activeElement.matches(selector));
    const controller = new AbortController();
    pending = controller;
    query = next;
    model = null;
    paint("loading");
    const owns = () => current() && pending === controller && !controller.signal.aborted;
    try {
      const payload = await load({ ...query, signal: controller.signal });
      if (!owns()) return;
      model = checkedReport(payload, tenantId);
      query = { currency: model.currency, page: model.page };
      paint("ready");
    } catch (error) {
      if (!owns()) return;
      if (error?.status === 403) {
        root.hidden = true;
        details.hidden = true;
        body.replaceChildren();
      } else paint("error");
    } finally {
      if (owns()) {
        pending = null;
        if (focusedControl && details.open && !details.hidden && doc.activeElement === doc.body) {
          (body.querySelector(`${focusedControl}:not(:disabled)`) || body.querySelector("[data-cs-job-finance-status]"))
            ?.focus({ preventScroll: true });
        }
      }
    }
  }

  function toggle() { if (details.open) void refresh(); }
  function change(event) {
    if (!current() || !event.target.matches("[data-cs-job-finance-currency]")) return;
    const currency = event.target.value;
    if (model?.currencies.includes(currency) && model.currency !== currency) void refresh({ currency, page: 1 });
  }
  function click(event) {
    if (!current() || !details.open || details.hidden) return;
    const target = event.target;
    const project = target.closest("[data-cs-job-finance-project]");
    if (project && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const projectId = project.dataset.csJobFinanceProject;
      if (model?.items.some(row => row.id === projectId)) onOpenProject(projectId);
    } else if (target.closest("[data-cs-job-finance-refresh]")) void refresh();
    else if (target.closest("[data-cs-job-finance-next]:not(:disabled)")) void refresh({ ...query, page: query.page + 1 });
    else if (target.closest("[data-cs-job-finance-previous]:not(:disabled)")) void refresh({ ...query, page: query.page - 1 });
  }

  details.addEventListener("toggle", toggle);
  body.addEventListener("click", click);
  body.addEventListener("change", change);
  return {
    refresh: () => refresh(),
    destroy() {
      disposed = true;
      pending?.abort();
      pending = null;
      model = null;
      details.removeEventListener("toggle", toggle);
      body.removeEventListener("click", click);
      body.removeEventListener("change", change);
      details.remove();
    },
  };
}
