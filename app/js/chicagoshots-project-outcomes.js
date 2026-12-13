const chicagoShots = "client-chicagoshots";
const metrics = [
  ["projectsStarted", "Projects started"],
  ["projectCreationDays", "Days with project starts"],
  ["projectsCompleted", "Completed"],
  ["projectsDelivered", "Delivered"],
  ["projectsInvoiced", "Invoiced"],
  ["projectsCollected", "Fully collected"],
];
const metricKeys = [...metrics.map(([key]) => key), "projectsMissingIssueDate"];
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const formatCount = new Intl.NumberFormat();
const dayMilliseconds = 86_400_000;

function utcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

function checkedReport(raw, days) {
  const invalid = () => new Error("Saved project outcomes are unavailable.");
  if (raw?.ok !== true || raw.tenant_id !== chicagoShots || raw.days !== days) throw invalid();
  const from = utcDay(raw.from);
  const to = utcDay(raw.to);
  if (!from || !to || to - from !== (days - 1) * dayMilliseconds) throw invalid();

  const counts = {};
  for (const key of metricKeys) {
    const value = raw[key];
    if (value !== null && (!Number.isSafeInteger(value) || value < 0 ||
        raw.projectsStarted === null || value > raw.projectsStarted)) throw invalid();
    counts[key] = value;
  }
  const { projectsStarted, projectCreationDays, projectsInvoiced, projectsCollected } = counts;
  if ((projectsStarted === null) !== (projectCreationDays === null) ||
      projectCreationDays > days || (projectsStarted > 0 && projectCreationDays === 0) ||
      (projectsCollected !== null && (projectsInvoiced === null || projectsCollected > projectsInvoiced))) throw invalid();

  return { from, to, counts };
}

function reportMarkup({ from, to, counts }) {
  const range = `<p class="cs-job-finance-status" data-cs-outcomes-range>
    Projects started <time datetime="${from.toISOString().slice(0, 10)}">${dateLabel.format(from)}</time>
    to <time datetime="${to.toISOString().slice(0, 10)}">${dateLabel.format(to)}</time> · Chicago
  </p>`;
  if (Object.values(counts).every(value => value === 0)) {
    return `${range}<p class="cs-job-finance-empty">No projects were started in this period.</p>`;
  }
  const { projectsMissingIssueDate } = counts;
  return `${range}
    <dl class="cs-project-outcomes-counts" aria-label="Outcomes for projects started in this period">
      ${metrics.map(([key, label]) => `<div><dt>${label}</dt>
        <dd data-cs-outcomes-metric="${key}"${counts[key] === null ? " data-cs-outcomes-unavailable" : ""}>${counts[key] === null
          ? "Unavailable" : formatCount.format(counts[key])}</dd></div>`).join("")}
    </dl>
    <p class="cs-job-finance-status">Fully collected requires recorded issue dates and matched payments that cover all positive issued invoices.</p>
    ${projectsMissingIssueDate > 0 ? `<p class="cs-job-finance-status" data-cs-outcomes-missing-date>
      ${formatCount.format(projectsMissingIssueDate)} ${projectsMissingIssueDate === 1 ? "project has" : "projects have"} an active invoice without a verified issue date.
    </p>` : ""}`;
}

export function mountChicagoShotsProjectOutcomes(root, { isCurrent, loadReport }) {
  let pending = null;
  let disposed = false;
  root.hidden = false;
  root.innerHTML = `<details class="cs-job-finance" data-cs-project-outcomes>
    <summary>Project outcomes</summary>
    <div class="cs-job-finance-body" data-cs-outcomes-body>
      <div class="cs-job-finance-toolbar">
        <label>Period <select data-cs-outcomes-period>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </select></label>
        <button class="cs-button" type="button" data-cs-outcomes-refresh>Refresh</button>
      </div>
      <p class="cs-job-finance-status" data-cs-outcomes-status role="status" hidden></p>
      <div data-cs-outcomes-results></div>
    </div>
  </details>`;
  const details = root.querySelector("[data-cs-project-outcomes]");
  const body = details.querySelector("[data-cs-outcomes-body]");
  const period = body.querySelector("[data-cs-outcomes-period]");
  const refreshButton = body.querySelector("[data-cs-outcomes-refresh]");
  const status = body.querySelector("[data-cs-outcomes-status]");
  const results = body.querySelector("[data-cs-outcomes-results]");
  const doc = root.ownerDocument;
  const current = () => !disposed && details.isConnected && isCurrent();

  function showStatus(message = "") {
    status.textContent = message;
    status.hidden = !message;
  }

  function setLoading(loading) {
    body.setAttribute("aria-busy", String(loading));
    refreshButton.disabled = loading;
  }

  function clear() {
    pending?.controller.abort();
    pending = null;
    showStatus();
    setLoading(false);
    results.replaceChildren();
  }

  async function refresh() {
    if (!current() || !details.open || root.hidden) return;
    const days = Number(period.value);
    if (![30, 90].includes(days) || pending?.days === days) return;
    clear();
    const request = { controller: new AbortController(), days };
    pending = request;
    const restoreFocus = doc.activeElement === refreshButton;
    const owns = () => current() && details.open && pending === request && !request.controller.signal.aborted;
    showStatus("Checking saved project outcomes…");
    setLoading(true);
    try {
      const report = checkedReport(await loadReport(days, { signal: request.controller.signal }), days);
      if (!owns()) return;
      if (report.counts.projectsStarted === null) {
        showStatus("Saved project outcomes are unavailable.");
      } else {
        const partial = Object.values(report.counts).includes(null);
        showStatus(partial ? "Some project outcomes are unavailable." : "");
        results.innerHTML = reportMarkup(report);
      }
    } catch (error) {
      if (!owns()) return;
      if (error?.status === 401 || error?.status === 403) {
        destroy();
        root.hidden = true;
      } else showStatus("Saved project outcomes are unavailable.");
    } finally {
      if (pending === request) {
        pending = null;
        setLoading(false);
        if (current() && details.open && restoreFocus && doc.activeElement === doc.body) {
          refreshButton.focus({ preventScroll: true });
        }
      }
    }
  }

  function toggle() {
    if (details.open) void refresh();
    else clear();
  }

  function destroy() {
    disposed = true;
    clear();
    details.removeEventListener("toggle", toggle);
    period.removeEventListener("change", refresh);
    refreshButton.removeEventListener("click", refresh);
    details.remove();
  }

  details.addEventListener("toggle", toggle);
  period.addEventListener("change", refresh);
  refreshButton.addEventListener("click", refresh);
  return { refresh, destroy };
}
