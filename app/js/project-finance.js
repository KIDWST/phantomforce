import { financeReceiptAttachmentView, readFinanceReceiptFile } from "./financeledger.js?v=phantom-live-20261221-422";
import { invoicePaidByMatches } from "./invoice-payments.js?v=phantom-live-20261221-422";

const currencyPattern = /^[A-Z]{3}$/u;
const datePattern = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
const recordIdPattern = /^[a-zA-Z0-9_-]{1,120}$/u;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const statuses = { draft: "Draft", sent: "Sent", paid: "Paid · recorded", void: "Void" };
const totals = [
  ["invoiced_minor", "Issued invoices"],
  ["received_minor", "Matched payments"],
  ["outstanding_minor", "Outstanding"],
  ["expenses_minor", "Linked expenses"],
  ["net_cash_minor", "Cash after expenses"],
];
const dateFormat = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });
const esc = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const text = (value, length) => typeof value === "string" && value.length <= length && Boolean(value.trim());
const recordId = value => typeof value === "string" && recordIdPattern.test(value);
const currency = value => typeof value === "string" && currencyPattern.test(value);
const amount = value => Number.isSafeInteger(value) && value >= 0;
const amountOrUnavailable = value => value === null || amount(value);
const unavailable = () => new Error("Saved project finances could not be verified. Try again.");

function date(value) {
  if (typeof value !== "string" || !datePattern.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function checkedList(source, read) {
  if (source === null) return null;
  if (!source || !Array.isArray(source.items) || source.items.length > 20 ||
      !Number.isSafeInteger(source.count) || source.items.length !== Math.min(source.count, 20)) throw unavailable();
  const items = source.items.map(read);
  if (new Set(items.map(item => item.id)).size !== items.length) throw unavailable();
  return { count: source.count, items };
}

function checkedInvoice(row) {
  if (!row || !recordId(row.id) || !text(row.number, 90) || !Object.hasOwn(statuses, row.status) ||
      !date(row.issueDate) || !date(row.dueDate) || (row.issuedOn != null && !date(row.issuedOn)) ||
      !currency(row.currency) || !Number.isSafeInteger(row.totalMinor) || !amountOrUnavailable(row.matchedMinor) ||
      !amountOrUnavailable(row.balanceMinor)) throw unavailable();
  return row;
}

function checkedExpense(row, today) {
  if (!row || !recordId(row.id) || !date(row.date) || row.date > today || !text(row.description, 180) ||
      !text(row.category, 100) || !currency(row.currency) || !amount(row.amountMinor) || row.amountMinor === 0) throw unavailable();
  if (row.receipt == null) return row;
  const { id, reference } = row.receipt;
  if (!recordId(id) || !text(reference, 200)) throw unavailable();
  const attachment = uuidPattern.test(id) ? financeReceiptAttachmentView(row.receipt.attachment) : null;
  return { ...row, receipt: { id, reference, attachment } };
}

function checkedFinances(payload, tenant, projectId) {
  if (payload?.ok !== true || payload.tenant_id !== tenant || payload.project_id !== projectId ||
      !date(payload.today) || !Array.isArray(payload.currency_totals)) throw unavailable();
  const rawConflicts = payload.client_link_conflicts;
  const clientLinkConflicts = rawConflicts === undefined
    ? { invoices: false, expenses: false }
    : rawConflicts && typeof rawConflicts.invoices === "boolean" && typeof rawConflicts.expenses === "boolean"
      ? { invoices: rawConflicts.invoices, expenses: rawConflicts.expenses }
      : null;
  if (!clientLinkConflicts) throw unavailable();
  const invoices = checkedList(payload.invoices, checkedInvoice);
  const expenses = checkedList(payload.expenses, item => checkedExpense(item, payload.today));
  const currencies = new Set();
  for (const row of payload.currency_totals) {
    if (!row || !currency(row.currency) || currencies.has(row.currency) ||
        totals.some(([key]) => {
          if (key === "net_cash_minor" && row[key] === undefined) return false;
          return row[key] !== null &&
            !(key === "invoiced_minor" || key === "net_cash_minor" ? Number.isSafeInteger(row[key]) : amount(row[key]));
        })) throw unavailable();
    currencies.add(row.currency);
  }
  return { today: payload.today, invoices, expenses, clientLinkConflicts, currencyTotals: payload.currency_totals.map(row => ({
    ...row,
    // A newly deployed UI can safely read an older API during a rolling release.
    net_cash_minor: row.net_cash_minor === undefined ? null : row.net_cash_minor,
  })) };
}

function money(minor, code) {
  if (minor === null) return "Unavailable";
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency: code, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(minor / 100);
}

function dateMarkup(value) {
  return `<time datetime="${esc(value)}">${esc(dateFormat.format(new Date(value + "T00:00:00Z")))}</time>`;
}

function invoiceMarkup(row, canOpenInvoice) {
  const id = esc(row.id);
  const number = esc(row.number);
  const linkedInvoice = canOpenInvoice
    ? `<a href="#page/money" data-project-finance-open-invoice="${id}">${number}</a>` : number;
  return `<li data-project-finance-invoice="${id}">
    <div class="project-finance-item-heading"><strong>${linkedInvoice}</strong><span>${esc(money(row.totalMinor, row.currency))}</span></div>
    <div class="project-finance-item-meta">${esc(invoicePaidByMatches(row, row.matchedMinor) ? "Paid · matched" : statuses[row.status])}${row.issuedOn ? " · Issued " + dateMarkup(row.issuedOn) : ""}</div>
    ${row.status === "void" ? "" : `<p class="project-finance-item-meta">${row.matchedMinor === null ? "Matched payments unavailable" : esc(money(row.matchedMinor, row.currency)) + " received"}${row.balanceMinor !== null ? " · " + esc(money(row.balanceMinor, row.currency)) + " outstanding" : ""}</p>`}
  </li>`;
}

function expenseMarkup(row) {
  const id = esc(row.id);
  const receipt = row.receipt;
  return `<li data-project-finance-expense="${id}">
    <div class="project-finance-item-heading"><strong>${esc(row.description)}</strong><span>${esc(money(row.amountMinor, row.currency))}</span></div>
    <div class="project-finance-item-meta">${dateMarkup(row.date)} · ${esc(row.category)}</div>
    ${receipt ? `<p class="project-finance-item-meta">Receipt · ${esc(receipt.reference)}</p>` : ""}
    ${receipt?.attachment ? `<button type="button" class="business-button" data-project-finance-download="${id}" aria-label="Download receipt for ${esc(row.description)}">Download receipt</button>` : ""}
  </li>`;
}

function listMarkup(source, label, singular, renderItem) {
  if (source === null) return `<p class="project-finance-item-meta">${label} are unavailable.</p>`;
  if (source.count === 0) return `<p class="project-finance-item-meta">No ${label.toLowerCase()} linked to this project.</p>`;
  return `<details class="project-finance-evidence" data-project-finance-group="${singular}"${source.count <= 3 ? " open" : ""}>
    <summary>${label} <span>${source.count}</span></summary>
    <ul>${source.items.map(renderItem).join("")}</ul>
    ${source.count > source.items.length ? `<p class="project-finance-item-meta">Showing ${source.items.length} of ${source.count}. See Accounting for the full list.</p>` : ""}
  </details>`;
}

const labelForState = {
  loading: "Loading saved project finances…",
  denied: "Current workspace access is required to view these finances.",
  error: "Saved project finances could not be verified. Try again.",
};

export function renderProjectFinance(root, { tenant, projectId, headers, isActive, onOpenInvoice, onOpenAccounting, onRecordExpense, onExport }) {
  let state = "loading";
  let model = null, pendingRead = null, pendingDownload = null;
  let disposed = false, closeExport = null;
  const expanded = new Map();
  const current = () => !disposed && root.isConnected && isActive();
  const canRecordExpense = typeof onRecordExpense === "function" && uuidPattern.test(projectId);
  root.dataset.projectFinance = projectId;
  root.addEventListener("click", act);

  function paint() {
    if (!current()) return;
    const refreshFocused = root.ownerDocument.activeElement?.matches("[data-project-finance-refresh]") &&
      root.contains(root.ownerDocument.activeElement);
    for (const detail of root.querySelectorAll("[data-project-finance-group]")) {
      expanded.set(detail.dataset.projectFinanceGroup, detail.open);
    }
    root.setAttribute("aria-busy", String(state === "loading"));
    const clientLinkConflict = Boolean(model && (model.clientLinkConflicts.invoices || model.clientLinkConflicts.expenses));
    root.innerHTML = `<header class="project-finance-header">
      <h3 id="project-finance-title">Project finances</h3>
      <button type="button" class="business-button" data-project-finance-refresh aria-disabled="${state === "loading"}">${state === "error" || state === "denied" ? "Try again" : "Refresh"}</button>
    </header>
    <p class="project-finance-item-meta" data-project-finance-status role="${state === "error" || state === "denied" || clientLinkConflict ? "alert" : "status"}">${model
      ? clientLinkConflict
        ? "A saved invoice or expense points to a different client than this project. Review the client link in Accounting before relying on these totals."
        : "Saved records through " + dateMarkup(model.today) + " (Chicago)."
      : esc(labelForState[state] || "")}</p>
    ${model ? `${model.currencyTotals.map(row => `<section class="project-finance-currency" data-project-finance-currency="${esc(row.currency)}" aria-label="${esc(row.currency)} project totals">
      <h4>${esc(row.currency)}</h4>
      <dl>${totals.map(([key, label]) => `<div${key === "net_cash_minor" ? ' title="Matched payments minus saved project expenses. Excludes unpaid invoices and unrecorded costs."' : ""}><dt>${label}</dt><dd data-project-finance-total="${key}">${esc(money(row[key], row.currency))}</dd></div>`).join("")}</dl>
    </section>`).join("")}
    ${listMarkup(model.invoices, "Invoices", "invoices", row => invoiceMarkup(row, typeof onOpenInvoice === "function"))}
    ${listMarkup(model.expenses, "Expenses", "expenses", expenseMarkup)}
    <div class="project-finance-actions">
      ${canRecordExpense ? '<button type="button" class="business-button" data-project-finance-record-expense>Record job expense</button>' : ""}
      ${typeof onExport === "function"
        ? '<button type="button" class="business-button" data-project-finance-export>Export job ZIP</button>' : ""}
      ${typeof onOpenAccounting === "function" && clientLinkConflict
        ? `${model.clientLinkConflicts.invoices ? '<button type="button" class="business-button" data-project-finance-accounting="invoices">Review invoice link</button>' : ""}
          ${model.clientLinkConflicts.expenses ? '<button type="button" class="business-button" data-project-finance-accounting="receipts">Review expense link</button>' : ""}`
        : typeof onOpenAccounting === "function" && ((model.invoices?.count ?? 0) || (model.expenses?.count ?? 0))
          ? '<button type="button" class="business-button" data-project-finance-accounting>Open Accounting</button>' : ""}
    </div>
    <p class="project-finance-item-meta" data-project-finance-download-status role="status"></p>` : ""}`;
    for (const detail of root.querySelectorAll("[data-project-finance-group]")) {
      const open = expanded.get(detail.dataset.projectFinanceGroup);
      if (open !== undefined) detail.open = open;
    }
    if (refreshFocused) root.querySelector("[data-project-finance-refresh]")?.focus({ preventScroll: true });
  }

  async function refresh() {
    if (!current() || pendingRead) return;
    pendingDownload?.abort();
    pendingDownload = null;
    const controller = new AbortController();
    pendingRead = controller;
    state = "loading";
    model = null;
    paint();
    const owns = () => current() && pendingRead === controller && !controller.signal.aborted;
    try {
      const response = await fetch(`/api/business-workspaces/chicagoshots/projects/${encodeURIComponent(projectId)}/finances`, {
        headers: headers(), cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!owns()) return;
      if (response.status === 401 || response.status === 403) { state = "denied"; return; }
      if (!response.ok) throw unavailable();
      const payload = await response.json();
      if (!owns()) return;
      model = checkedFinances(payload, tenant, projectId);
      state = "ready";
    } catch {
      if (owns()) state = "error";
    } finally {
      if (owns()) {
        pendingRead = null;
        paint();
      }
    }
  }

  function downloadBlob(blob, name) {
    const document = root.ownerDocument;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    try { link.click(); }
    finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
  }

  async function download(button) {
    const row = model?.expenses?.items.find(item => item.id === button.dataset.projectFinanceDownload);
    if (!row?.receipt?.attachment || pendingDownload) return;
    const controller = new AbortController();
    pendingDownload = controller;
    const status = root.querySelector("[data-project-finance-download-status]");
    const owns = () => current() && pendingDownload === controller && !controller.signal.aborted;
    button.setAttribute("aria-disabled", "true");
    status.textContent = "Reading saved expense receipt…";
    try {
      const blob = await readFinanceReceiptFile(row.id, row.receipt, tenant, { signal: controller.signal });
      if (!owns()) return;
      downloadBlob(blob, row.receipt.attachment.fileName);
      status.textContent = "Receipt downloaded.";
    } catch {
      if (owns()) status.textContent = "The receipt could not be downloaded. Refresh project finances to check the current file.";
    } finally {
      if (owns()) {
        pendingDownload = null;
        button.removeAttribute("aria-disabled");
      }
    }
  }

  function act(event) {
    if (!current()) return;
    if (event.target.closest("[data-project-finance-refresh]")) { void refresh(); return; }
    const invoice = event.target.closest("[data-project-finance-open-invoice]");
    if (invoice && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const invoiceId = invoice.dataset.projectFinanceOpenInvoice;
      if (model?.invoices?.items.some(item => item.id === invoiceId)) onOpenInvoice?.(invoiceId, projectId);
      return;
    }
    const receipt = event.target.closest("[data-project-finance-download]");
    if (receipt) { void download(receipt); return; }
    if (event.target.closest("[data-project-finance-record-expense]") && model && canRecordExpense) {
      onRecordExpense(projectId);
      return;
    }
    if (event.target.closest("[data-project-finance-export]") && model) {
      closeExport = onExport?.({
        document: root.ownerDocument, today: model.today,
        isCurrent: () => current() && state === "ready",
        restoreFocus: () => root.querySelector("[data-project-finance-export]")?.focus({ preventScroll: true }),
      }) ?? null;
      return;
    }
    const accounting = event.target.closest("[data-project-finance-accounting]");
    if (accounting) onOpenAccounting?.(accounting.dataset.projectFinanceAccounting || undefined);
  }

  void refresh();

  return {
    destroy() {
      disposed = true;
      pendingRead?.abort();
      pendingDownload?.abort();
      closeExport?.({ restoreFocus: false });
      model = null;
      root.removeEventListener("click", act);
      root.replaceChildren();
    },
  };
}
