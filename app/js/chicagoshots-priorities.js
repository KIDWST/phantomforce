const TENANT_ID = "client-chicagoshots";
const PREVIEW_LIMIT = 3;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const SAVED_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const CURRENCY = /^[A-Z]{3}$/u;
const QUOTE_TOKEN = /^[a-z0-9_-]{1,120}$/iu;
const dayLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const historicDayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const invalid = () => new Error("Saved Studio priorities could not be verified.");
const text = (value, max) => typeof value === "string" && value.length <= max && Boolean(value.trim());

function date(value) {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? parsed : null;
}

function laneView(raw, read, seen = new Set(), idLength = 90) {
  if (raw === null) return null;
  if (!raw || !Number.isSafeInteger(raw.count) || raw.count < 0 ||
      !Array.isArray(raw.items) || raw.items.length !== Math.min(raw.count, PREVIEW_LIMIT)) throw invalid();
  return {
    count: raw.count,
    items: raw.items.map(row => {
      if (!text(row?.id, idLength) || seen.has(row.id)) throw invalid();
      seen.add(row.id);
      return read(row);
    }),
  };
}

function awaitingQuotesView(raw, today) {
  try {
    return laneView(raw, row => {
      if (!QUOTE_TOKEN.test(row.id) || !text(row.versionId, 120) || !QUOTE_TOKEN.test(row.versionId) ||
          !text(row.buyer, 140) || row.title !== null && !text(row.title, 180) ||
          !date(row.sentOn) || row.sentOn > today) throw invalid();
      const { id, versionId, buyer, title, sentOn } = row;
      return { id, versionId, buyer, title, sentOn };
    }, undefined, 120);
  } catch {
    return null;
  }
}

export function chicagoShotsPrioritiesView(payload, { tenantId = TENANT_ID, canViewAwaitingQuotes = true } = {}) {
  if (payload?.ok !== true || tenantId !== TENANT_ID || payload.tenant_id !== tenantId ||
      typeof payload.canManageBilling !== "boolean") throw invalid();
  const { today, through, canManageBilling } = payload;
  const weekEnd = date(today);
  if (!weekEnd) throw invalid();
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  if (!date(through) || through !== weekEnd.toISOString().slice(0, 10) ||
      !canManageBilling && [payload.unbilledWork, payload.invoiceDrafts, payload.overdueInvoices].some(lane => lane !== null)) throw invalid();

  const projects = new Set();
  const dueProjects = laneView(payload.dueProjects, row => {
    if (!text(row.title, 180) || !date(row.due) || row.due > through) throw invalid();
    return { id: row.id, title: row.title, due: row.due };
  }, projects);
  const unbilledWork = laneView(payload.unbilledWork, row => {
    if (!text(row.title, 180) || row.completedOn !== null && (!date(row.completedOn) || row.completedOn > today) ||
        row.clientLabel !== null && !text(row.clientLabel, 180)) throw invalid();
    return { id: row.id, title: row.title, completedOn: row.completedOn, clientLabel: row.clientLabel };
  }, projects);
  const dueDeliveries = Object.hasOwn(payload, "dueDeliveries") ? laneView(payload.dueDeliveries, row => {
    if (typeof row.projectId !== "string" || !SAVED_ID.test(row.projectId) || !SAVED_ID.test(row.id) ||
        row.id === row.projectId || !text(row.title, 180) || !text(row.projectTitle, 180) ||
        !date(row.due) || row.due > through) throw invalid();
    return { id: row.id, projectId: row.projectId, title: row.title, projectTitle: row.projectTitle, due: row.due };
  }, new Set(projects)) : undefined;
  const invoices = new Set();
  const invoiceDrafts = laneView(payload.invoiceDrafts, row => {
    if (!text(row.number, 90) || !date(row.issueDate) ||
        !Number.isSafeInteger(row.totalMinor) ||
        typeof row.currency !== "string" || !CURRENCY.test(row.currency) ||
        row.clientLabel !== null && !text(row.clientLabel, 180)) throw invalid();
    const { id, number, issueDate, totalMinor, currency, clientLabel } = row;
    return { id, number, issueDate, totalMinor, currency, clientLabel };
  }, invoices);
  const overdueInvoices = laneView(payload.overdueInvoices, row => {
    if (!text(row.number, 90) || !date(row.dueDate) || row.dueDate >= today ||
        !Number.isSafeInteger(row.balanceMinor) || row.balanceMinor <= 0 ||
        typeof row.currency !== "string" || !CURRENCY.test(row.currency)) throw invalid();
    return { id: row.id, number: row.number, dueDate: row.dueDate, balanceMinor: row.balanceMinor, currency: row.currency };
  }, invoices);
  const awaitingQuotes = canManageBilling && canViewAwaitingQuotes && Object.hasOwn(payload, "awaitingQuotes")
    ? awaitingQuotesView(payload.awaitingQuotes, today) : undefined;
  return {
    today, through, canManageBilling, dueProjects, unbilledWork, invoiceDrafts, overdueInvoices,
    ...(dueDeliveries === undefined ? {} : { dueDeliveries }),
    ...(awaitingQuotes === undefined ? {} : { awaitingQuotes }),
  };
}

function time(value, today) {
  const format = value.slice(0, 4) === today.slice(0, 4) ? dayLabel : historicDayLabel;
  return `<time datetime="${escape(value)}">${escape(format.format(date(value)))}</time>`;
}

function deadlineDetail(value, today) {
  return value === today ? `<time datetime="${escape(value)}">Due today</time>`
    : `${value < today ? "Overdue · " : "Due "}${time(value, today)}`;
}

function amount(value, currency) {
  return escape(new Intl.NumberFormat(undefined, {
    style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value / 100));
}

function link(type, id, label, detail, urgent = false, versionId = "") {
  const route = type === "invoice" || type === "quote" ? "#page/money" : "#page/business-projects";
  const version = versionId ? ` data-cs-priority-quote-version="${escape(versionId)}"` : "";
  return `<li><a class="cs-priority-link" href="${route}" data-cs-priority-${type}="${escape(id)}"${version}>
    <span class="cs-priority-record"><strong>${escape(label)}</strong>
      <span class="cs-priority-detail"${urgent ? ' data-cs-priority-urgent' : ""}>${detail}</span></span>
    <span class="cs-priority-arrow" aria-hidden="true">→</span>
  </a></li>`;
}

function priorityLane({ id, label, subtitle, source, empty, unavailable, restricted, render, footer = "" }) {
  const count = source?.count;
  return `<section class="cs-priority-lane" data-cs-priority-lane="${id}" aria-label="${escape(label)}">
    <header><div><h3>${escape(label)}</h3>${subtitle ? `<p>${subtitle}</p>` : ""}</div>
      ${count === undefined ? "" : `<span class="cs-priority-count" data-cs-priority-count>${count}</span>`}</header>
    ${source?.items.length ? `<ul>${source.items.map(render).join("")}</ul>`
      : `<p class="cs-priority-empty">${escape(restricted ? "Available to workspace owners and admins." : source ? empty : unavailable)}</p>`}
    ${footer}
  </section>`;
}

function priorityLanes({ today, through, canManageBilling, dueProjects, dueDeliveries, unbilledWork, awaitingQuotes, invoiceDrafts, overdueInvoices }) {
  return `<div class="cs-priority-grid">
    ${priorityLane({
      id: "due-projects", label: "Project deadlines", subtitle: `Through ${time(through, today)}`, source: dueProjects,
      empty: "No projects due in this window.", unavailable: "Saved project deadlines are unavailable.",
      render: row => link("project", row.id, row.title, deadlineDetail(row.due, today), row.due < today),
    })}
    ${priorityLane({
      id: "due-deliveries", label: "Deliverables due", subtitle: `Through ${time(through, today)}`, source: dueDeliveries,
      empty: "No deliverables due in this window.", unavailable: "Saved delivery deadlines are unavailable.",
      render: row => link("delivery", row.id, row.title,
        `${deadlineDetail(row.due, today)} · ${escape(row.projectTitle)}`, row.due < today),
      footer: dueDeliveries?.count > 0
        ? '<button class="cs-button cs-priority-more" type="button" data-cs-open-due-deliveries>View all due deliverables</button>' : "",
    })}
    ${priorityLane({
      id: "unbilled-work", label: "Completed work without a linked invoice", source: unbilledWork,
      empty: "No completed projects without a linked invoice.", unavailable: "Saved project and invoice links are unavailable.",
      restricted: !canManageBilling,
      render: row => {
        const completed = row.completedOn ? `Completed ${time(row.completedOn, today)}` : "Completion date unavailable";
        return link("project", row.id, row.title, [completed, escape(row.clientLabel)].filter(Boolean).join(" · "));
      },
      footer: canManageBilling && unbilledWork?.count > 0
        ? '<button class="cs-button cs-priority-more" type="button" data-cs-open-unbilled-work>Review unbilled work</button>' : "",
    })}
    ${canManageBilling && awaitingQuotes !== undefined ? priorityLane({
      id: "awaiting-quotes", label: "Quotes awaiting reply", source: awaitingQuotes, subtitle: "Current versions with recorded sends",
      empty: "No quotes awaiting reply.", unavailable: "Saved quote follow-ups are unavailable.",
      render: row => link("quote", row.id, row.buyer,
        [escape(row.title), `Sent ${time(row.sentOn, today)}`].filter(Boolean).join(" · "), false, row.versionId),
      footer: '<button class="cs-button cs-priority-more" type="button" data-cs-open-awaiting-quotes>Review quotes</button>',
    }) : ""}
    ${canManageBilling ? priorityLane({
      id: "invoice-drafts", label: "Invoice drafts to issue", source: invoiceDrafts,
      empty: "No invoice drafts to issue.", unavailable: "Saved invoice drafts are unavailable.",
      render: row => link("invoice", row.id, row.number, [
        escape(row.clientLabel),
        `<span class="cs-priority-amount">${amount(row.totalMinor, row.currency)}</span>`,
        `Invoice date ${time(row.issueDate, today)}`,
      ].filter(Boolean).join(" · ")),
      footer: invoiceDrafts?.count > PREVIEW_LIMIT
        ? '<button class="cs-button cs-priority-more" type="button" data-cs-open-invoice-drafts>View all drafts</button>' : "",
    }) : ""}
    ${priorityLane({
      id: "overdue-invoices", label: "Overdue invoices", source: overdueInvoices, restricted: !canManageBilling,
      subtitle: overdueInvoices?.count ? "Sent invoices · after matched payments" : "",
      empty: "No overdue sent invoices with a balance.", unavailable: "Saved invoice balances are unavailable.",
      render: row => link("invoice", row.id, row.number,
        `<span class="cs-priority-amount">${amount(row.balanceMinor, row.currency)} remaining</span> · Due ${time(row.dueDate, today)}`),
      footer: canManageBilling ? `
        ${overdueInvoices?.count > 0 ? '<button class="cs-button cs-priority-more" type="button" data-cs-open-overdue-invoices>View overdue invoices</button>' : ""}
        <button class="cs-button cs-priority-more" type="button" data-cs-open-invoice-balances>View open balances</button>` : "",
    })}
  </div>`;
}

export function renderChicagoShotsPriorities({ model, state = "idle", error = "" } = {}) {
  const ready = state === "ready" && Boolean(model);
  const incomplete = ready && (model.dueProjects === null || model.dueDeliveries === null ||
    model.canManageBilling && [model.unbilledWork, model.awaitingQuotes, model.invoiceDrafts, model.overdueInvoices].includes(null));
  const retry = state === "error" || incomplete;
  return `<section class="cs-priorities" data-cs-priorities aria-label="Studio priorities" aria-busy="${state === "loading"}">
    <div class="cs-priorities-heading"><h2>Studio priorities</h2>
      ${retry ? '<button class="cs-button" type="button" data-cs-priorities-retry>Refresh priorities</button>' : ""}</div>
    ${ready ? priorityLanes(model) : state === "error"
      ? `<p class="cs-priority-empty" role="alert">${escape(error || "Saved Studio priorities are unavailable.")}</p>`
      : state === "denied"
        ? '<p class="cs-priority-empty">Saved Studio priorities are unavailable for this account.</p>'
        : '<p class="cs-priority-empty" role="status">Loading saved priorities…</p>'}
  </section>`;
}
