import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261214-393";
import { sameQuoteProjectSource } from "./proposalpipeline.js?v=phantom-live-20261214-393";
import { PROJECT_BOOKING_SPORTS_COVERAGE_LABELS } from "./project-booking-settings.js?v=phantom-live-20261214-393";

const mounts = new WeakMap();
const MAX_MINOR = 100_000_000;
const ISO_CURRENCY = /^[A-Z]{3}$/u;
const PAYLOAD_HASH = /^[a-f0-9]{64}$/iu;
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const clean = value => String(value ?? "").trim().replace(/\s+/gu, " ");

function exactVersion(quote) {
  return quote?.versions?.find(version => version.id === quote.activeVersionId && PAYLOAD_HASH.test(version.payloadHash));
}

function acceptance(quote) {
  const receipt = quote.acceptanceReceipt;
  return receipt && quote.versions?.some(version => version.id === receipt.versionId && version.payloadHash === receipt.payloadHash)
    ? receipt : null;
}

function activeSentReceipt(quote) {
  const version = exactVersion(quote);
  return version && quote.sentReceipts?.find(receipt => receipt.versionId === version.id && receipt.payloadHash === version.payloadHash);
}

function awaitingReply(quote) {
  return quote?.pkg === "custom" && quote.status === "sent" && !quote.acceptanceReceipt ? activeSentReceipt(quote) : null;
}

function canEdit(quote) {
  return quote?.pkg === "custom" && !quote.acceptanceReceipt && Boolean(exactVersion(quote)) &&
    (quote.status === "draft" || Boolean(awaitingReply(quote)));
}

function canAccept(quote) {
  const version = exactVersion(quote);
  return Boolean(quote?.pkg === "custom" && !quote.acceptanceReceipt &&
    ["draft", "sent-ready", "sent", "won"].includes(quote.status) &&
    Number.isSafeInteger(version?.priceMinor) && version.priceMinor > 0 && Array.isArray(version.scope) && version.scope.length);
}

function canRecordSent(quote) {
  return canAccept(quote) && ["draft", "sent-ready", "sent"].includes(quote.status) && !activeSentReceipt(quote);
}

function invoiceAcceptance(quote) {
  const version = exactVersion(quote);
  const receipt = quote && acceptance(quote);
  return quote?.pkg === "custom" && receipt && receipt.versionId === version?.id &&
    receipt.payloadHash === version.payloadHash && Number.isSafeInteger(receipt.totalMinor) && receipt.totalMinor > 0 &&
    validInvoiceIssuedOn(receipt.acceptedOn) && receipt.evidenceReference?.trim() ? receipt : null;
}

function quoteTerms(quote) {
  return exactVersion(quote) ?? quote;
}

function amountLabel(terms) {
  if (!Number.isSafeInteger(terms.priceMinor) || !ISO_CURRENCY.test(terms.currency)) return "Amount unavailable";
  return new Intl.NumberFormat(undefined, {
    style: "currency", currency: terms.currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(terms.priceMinor / 100);
}

function amountMinor(value) {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/u.exec(value.trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor > 0 && minor <= MAX_MINOR ? minor : null;
}

function initialTerms(quote) {
  if (!quote) return { client: "", contact: "", amount: "", currency: "USD", scope: "", timeline: "" };
  const terms = quoteTerms(quote);
  return {
    client: terms.client,
    contact: terms.contact,
    amount: (terms.priceMinor / 100).toFixed(2),
    currency: terms.currency,
    scope: terms.scope.join("\n"),
    timeline: terms.timeline === "Timeline not set." ? "" : terms.timeline,
  };
}

function readTerms(fields) {
  const client = clean(fields.client);
  const contact = clean(fields.contact);
  const currency = clean(fields.currency).toUpperCase();
  const priceMinor = amountMinor(fields.amount);
  const timeline = clean(fields.timeline);
  const scope = fields.scope.split(/\r?\n/u).map(clean).filter(Boolean);
  if (!client || client.length > 140 || contact.length > 140) throw new Error("Enter the buyer and an optional contact, up to 140 characters each.");
  if (priceMinor === null) throw new Error("Enter a positive amount with up to two decimal places, up to 1,000,000.00.");
  if (!ISO_CURRENCY.test(currency)) throw new Error("Enter a three-letter currency code such as USD.");
  if (!scope.length || scope.length > 20 || scope.some(line => line.length > 240)) {
    throw new Error("Enter 1 to 20 scope lines, up to 240 characters per line.");
  }
  if (timeline.length > 240) throw new Error("Keep the timing to 240 characters.");
  return { client, contact, priceMinor, currency, scope, timeline };
}

const matchesTerms = (actual, expected) => actual.client === expected.client &&
  actual.contact === expected.contact && actual.currency === expected.currency &&
  actual.priceMinor === expected.priceMinor && (actual.timeline === expected.timeline || !expected.timeline && actual.timeline === "Timeline not set.") &&
  Array.isArray(actual.scope) && actual.scope.length === expected.scope.length &&
  actual.scope.every((line, index) => line === expected.scope[index]);

function quoteStatus(quote, receipt) {
  if (receipt) return "Acceptance recorded";
  return {
    draft: "Draft", "sent-ready": "Ready to send", sent: awaitingReply(quote) ? "Awaiting reply" : "Send unverified", lost: "Closed",
    won: "Won · acceptance unverified", "invoice-ready": "Invoice-ready · acceptance unverified",
  }[quote.status] || "Status unavailable";
}

function receiptMarkup(receipt) {
  if (!receipt) return "";
  const actualDate = validInvoiceIssuedOn(receipt.acceptedOn)
    ? `<p>Accepted ${calendarTime(receipt.acceptedOn)}</p>`
    : "<p>Actual acceptance date unavailable.</p>";
  const reference = receipt.evidenceReference ? `<p>${escape(receipt.evidenceReference)}</p>` : "";
  return `<div class="cs-quote-receipt" data-cs-quote-receipt>${actualDate}${reference}</div>`;
}

function calendarTime(day) {
  return `<time datetime="${escape(day)}">${escape(dateLabel.format(new Date(`${day}T00:00:00Z`)))}</time>`;
}

function sentMarkup(quote, today) {
  if (!quote.sentReceipts?.length) return "";
  const current = activeSentReceipt(quote);
  const canShowAge = awaitingReply(quote) && validInvoiceIssuedOn(current.sentOn, today);
  const days = canShowAge ? (Date.parse(today) - Date.parse(current.sentOn)) / 86_400_000 : null;
  const age = days === null ? "" : days === 0 ? " · Today" : ` · ${days} day${days === 1 ? "" : "s"} ago`;
  const history = quote.sentReceipts.map(saved => {
    const version = quote.versions.find(item => item?.id === saved.versionId);
    return `<li>Version ${escape(version.versionNumber)} · Sent ${calendarTime(saved.sentOn)}<p>${escape(saved.evidenceReference)}</p></li>`;
  }).join("");
  return `${current ? `<p data-cs-quote-sent>Sent ${calendarTime(current.sentOn)}${age}</p>` : ""}
    <details data-cs-quote-send-history><summary>Send history</summary><ul class="cs-quote-scope">${history}</ul></details>`;
}

function scopeMarkup(terms) {
  const items = terms.scope?.map(line => `<li>${escape(line)}</li>`).join("") || "";
  return items ? `<ul class="cs-quote-scope">${items}</ul>` : "";
}

function originalRequestMarkup(request) {
  if (!request) return "";
  let content = "<p>Original request details are unavailable.</p>";
  if (request.status === "available") {
    const { sportsCoverage, dateStart, dateEnd, timeStart, location, deliverables, brief, reference } = request;
    const dates = [...new Set([dateStart, dateEnd].filter(Boolean))].map(calendarTime).join(" – ");
    const requestedDeliverables = deliverables?.map(item => item.trim()).filter(Boolean) ?? [];
    const values = [
      ["Requested booking path", escape(PROJECT_BOOKING_SPORTS_COVERAGE_LABELS[sportsCoverage])],
      [!dateStart && dateEnd ? "Requested last date" : "Requested dates", dates],
      ["Requested start time", timeStart ? '<time datetime="' + escape(timeStart) + '">' + escape(timeStart) + "</time>" : ""],
      ["Requested location", escape(location?.trim())],
      ["Schedule or references", escape(reference)],
      ["Requested deliverables", requestedDeliverables.length
        ? '<ul class="cs-quote-scope">' + requestedDeliverables.map(item => "<li>" + escape(item) + "</li>").join("") + "</ul>" : ""],
      ["Client’s brief", escape(brief?.trim())],
    ].filter(([, value]) => value);
    content = values.length
      ? "<p>Use these requested details as reference when entering quote terms below.</p><dl>" +
        values.map(([label, value]) => "<div><dt>" + label + "</dt><dd>" + value + "</dd></div>").join("") + "</dl>"
      : "<p>The saved request has no coverage details to show.</p>";
  }
  return '<details class="cs-quote-request" data-cs-quote-original-request><summary>Original request</summary>' + content + "</details>";
}

function projectMarkup(source) {
  return source ? `<p data-cs-quote-project>Job · ${escape(source.title)}</p>` : "";
}

function cardMarkup(quote, locked, invoiceEnabled, emailEnabled, today) {
  const terms = quoteTerms(quote);
  const receipt = acceptance(quote);
  const id = escape(quote.id);
  return `<article class="cs-quote-card" data-cs-quote-id="${id}">
    <div class="cs-quote-top"><div><h4>${escape(terms.client)}</h4><p>${escape(quoteStatus(quote, receipt))}${terms.versionNumber ? ` · Version ${escape(terms.versionNumber)}` : ""}</p></div>
      <strong>${escape(amountLabel(terms))}</strong></div>
    ${projectMarkup(quote.projectSource)}
    ${terms.contact && terms.contact !== terms.client ? `<p>Contact · ${escape(terms.contact)}</p>` : ""}
    ${scopeMarkup(terms)}
    ${terms.timeline && terms.timeline !== "Timeline not set." ? `<p>Timing · ${escape(terms.timeline)}</p>` : ""}
    ${sentMarkup(quote, today)}
    ${receiptMarkup(receipt)}
    <div class="cs-quote-actions">
      <button type="button" class="btn" data-cs-quote-copy="${id}" ${locked ? "disabled" : ""}>Copy quote</button>
      ${emailEnabled && quote.projectSource && canRecordSent(quote) ? `<button type="button" class="btn" data-cs-quote-prepare="${id}" ${locked ? "disabled" : ""}>Prepare email</button>` : ""}
      ${invoiceEnabled && invoiceAcceptance(quote) ? `<button type="button" class="btn btn-primary" data-cs-quote-invoice="${id}" ${locked ? "disabled" : ""}>Create invoice draft</button>` : ""}
      ${canRecordSent(quote) ? `<button type="button" class="btn btn-quiet" data-cs-quote-send="${id}" ${locked ? "disabled" : ""}>Record sent</button>` : ""}
      ${canEdit(quote) ? `<button type="button" class="btn btn-quiet" data-cs-quote-edit="${id}" ${locked ? "disabled" : ""}>${awaitingReply(quote) ? "Revise quote" : "Edit quote"}</button>` : ""}
      ${awaitingReply(quote) ? `<button type="button" class="btn btn-quiet" data-cs-quote-close="${id}" ${locked ? "disabled" : ""}>Close quote</button>` : ""}
      ${canAccept(quote) ? `<button type="button" class="btn btn-quiet" data-cs-quote-accept="${id}" ${locked ? "disabled" : ""}>Record acceptance</button>` : ""}
    </div>
  </article>`;
}

function quoteEmailDraft(quote, recipient) {
  const version = exactVersion(quote);
  const subject = "ChicagoShots quote · " + quote.projectSource.title + " · Version " + version.versionNumber;
  const message = [
    version.contact ? "Hi " + version.contact + "," : "Hi,",
    "",
    "Here’s the ChicagoShots quote for " + quote.projectSource.title + ".",
    "",
    "Total · " + amountLabel(version),
    ...version.scope.map(line => "• " + line),
    ...(version.timeline === "Timeline not set." || !version.timeline ? [] : ["Timing · " + version.timeline]),
    "",
    "Please reply if you’d like to confirm these terms.",
    "",
    "ChicagoShots",
  ].join("\r\n");
  const address = encodeURIComponent(recipient).replace("%40", "@");
  const query = new URLSearchParams({ subject, body: message }).toString().replaceAll("+", "%20");
  const link = "mailto:" + address + "?" + query;
  return { recipient, subject, message, link: link.length <= 1800 ? link : "" };
}

function emailDraftMarkup(pane, busy, error) {
  const draft = pane.draft;
  return `<section class="cs-quote-form" data-cs-quote-email-draft aria-label="Quote email draft" aria-busy="${busy}">
    <h4>Quote email draft</h4>
    ${busy ? '<p role="status">Checking the saved quote and CRM email…</p>' : ""}
    ${error ? `<p role="alert">${escape(error)}</p>` : ""}
    ${draft ? `<div class="cs-quote-fields">
      <label>To<input name="recipient" readonly value="${escape(draft.recipient)}"></label>
      <label>Subject<input name="subject" readonly value="${escape(draft.subject)}"></label>
      <label class="cs-quote-wide">Message<textarea name="message" readonly rows="9">${escape(draft.message)}</textarea></label>
    </div>` : ""}
    ${pane.copied ? '<p role="status">Message copied.</p>' : ""}
    <div class="cs-quote-actions">
      ${draft?.link ? `<a class="btn btn-primary" data-cs-quote-email-open href="${escape(draft.link)}">Open in email app</a>` : ""}
      ${draft ? '<button type="button" class="btn" data-cs-quote-email-copy>Copy message</button>'
        : `<button type="button" class="btn" data-cs-quote-email-reload ${busy ? "disabled" : ""}>${pane.refreshQuotes ? "Refresh quotes" : "Check again"}</button>`}
      <button type="button" class="btn btn-quiet" data-cs-quote-cancel>Close</button>
    </div>
  </section>`;
}

function formMarkup(pane, busy, error) {
  if (!pane) return "";
  if (pane.kind === "invoice") return invoiceDraftMarkup(pane, busy, error);
  if (pane.kind === "email") return emailDraftMarkup(pane, busy, error);
  const disabled = busy || pane.attempt ? "disabled" : "";
  const alert = error ? `<p role="alert">${escape(error)}</p>` : "";
  if (pane.kind === "project") {
    return `<section class="cs-quote-form" data-cs-quote-project-load aria-label="New quote from a job" aria-busy="${busy}">
      <h4>New quote from a job</h4>
      ${busy ? '<p role="status">Checking the saved job and client…</p>' : alert}
      <div class="cs-quote-actions">
        <button type="button" class="btn" data-cs-quote-project-reload ${disabled}>Reload saved job</button>
        <button type="button" class="btn btn-quiet" data-cs-quote-cancel ${disabled}>Cancel</button>
      </div>
    </section>`;
  }
  const accepting = pane.kind === "accept";
  const sending = pane.kind === "send";
  const closing = pane.kind === "close";
  const saveLabel = { accept: "Save acceptance", send: "Save sent record", close: "Confirm close" }[pane.kind] || "Save quote";
  const label = busy ? "Saving…" : pane.attempt ? "Retry exact save" : saveLabel;
  const actions = `<div class="cs-quote-actions">
    <button type="submit" class="btn btn-primary" ${busy ? "disabled" : ""}>${label}</button>
    <button type="button" class="btn btn-quiet" data-cs-quote-cancel ${disabled}>Cancel</button>
  </div>`;
  const { fields } = pane;
  if (accepting || sending || closing) {
    const { version } = pane;
    const title = accepting ? "Record acceptance" : sending ? "Record sent" : "Close quote";
    const formType = accepting ? "accept" : sending ? "send" : "close";
    return `<form class="cs-quote-form" data-cs-quote-${formType}-form aria-label="${title}" aria-busy="${busy}">
      <h4>${title}</h4>
      <p>${escape(version.client)} · Version ${escape(version.versionNumber)} · <strong>${escape(amountLabel(version))}</strong></p>
      ${projectMarkup(pane.projectSource)}
      ${version.contact && version.contact !== version.client ? `<p>Contact · ${escape(version.contact)}</p>` : ""}
      ${scopeMarkup(version)}
      ${version.timeline && version.timeline !== "Timeline not set." ? `<p>Timing · ${escape(version.timeline)}</p>` : ""}
      ${closing ? "<p>Remove this quote from Awaiting reply? Its sent record will stay on the quote.</p>" : `<div class="cs-quote-fields">
        <label>${sending ? "Actual sent date (Chicago)" : "Actual acceptance date (Chicago)"}<input name="${sending ? "sentOn" : "acceptedOn"}" type="date" required max="${invoiceIssuanceToday()}" value="${escape(sending ? fields.sentOn : fields.acceptedOn)}" ${disabled}></label>
        <label>${sending ? "Send reference" : "Acceptance reference"}<input name="evidenceReference" maxlength="240" required value="${escape(fields.evidenceReference)}" placeholder="${sending ? "Email subject or sent message link" : "Email subject, message link, or signed quote reference"}" ${disabled}></label>
      </div>`}
      ${alert}${actions}
    </form>`;
  }
  const readonly = pane.projectSource ? "readonly" : "";
  const title = pane.kind === "create" ? "New quote" : pane.sentReceipt ? "Revise quote" : "Edit quote";
  return `<form class="cs-quote-form" data-cs-quote-form ${pane.projectSource ? "data-cs-quote-project-form" : ""} aria-label="${title}" aria-busy="${busy}">
    <h4>${title}</h4>
    ${projectMarkup(pane.projectSource)}
    ${pane.kind === "create" && pane.projectSource ? originalRequestMarkup(pane.originalRequest) : ""}
    <div class="cs-quote-fields">
      <label>Buyer<input name="client" maxlength="140" required value="${escape(fields.client)}" ${readonly} ${disabled}></label>
      <label>${pane.projectSource ? "Contact" : "Contact (optional)"}<input name="contact" maxlength="140" value="${escape(fields.contact)}" ${readonly} ${disabled}></label>
      <label>Amount<input name="amount" inputmode="decimal" maxlength="10" required value="${escape(fields.amount)}" ${disabled}></label>
      <label>Currency<input name="currency" maxlength="3" required value="${escape(fields.currency)}" ${disabled}></label>
      <label class="cs-quote-wide">Scope<textarea name="scope" maxlength="4820" rows="4" required placeholder="One deliverable per line" ${disabled}>${escape(fields.scope)}</textarea></label>
      <label class="cs-quote-wide">Timing (optional)<input name="timeline" maxlength="240" value="${escape(fields.timeline)}" ${disabled}></label>
    </div>
    ${alert}${actions}
  </form>`;
}

function invoiceDraftMarkup(pane, busy, error) {
  const { version, projects, invoice, receipt, attempt, currencyUnsupported, projectSource } = pane;
  const cancel = `<button type="button" class="btn btn-quiet" data-cs-quote-cancel ${busy || attempt ? "disabled" : ""}>${invoice ? "Close" : "Cancel"}</button>`;
  const alert = error ? `<p role="alert">${escape(error)}</p>` : "";
  const amount = amountLabel({ priceMinor: receipt.totalMinor, currency: receipt.currency });
  const project = projects?.find(item => item.id === pane.projectId);
  const invoiceStatus = invoice && { draft: "Draft", sent: "Sent", paid: "Paid", void: "Void" }[invoice.status];
  let controls;
  if (invoice) {
    controls = `<p role="status">${escape(pane.invoiceNotice)} <strong>${escape(invoice.number)}</strong> · ${invoiceStatus}</p>
      ${alert}<div class="cs-quote-actions">
        <button type="button" class="btn btn-primary" data-cs-quote-invoice-open ${busy ? "disabled" : ""}>${busy ? "Opening…" : "Open invoice"}</button>${cancel}
      </div>`;
  } else if (!projects?.length) {
    controls = `${busy ? '<p role="status">Loading saved jobs…</p>' :
      projects ? projectSource ? '<p>The job or client on this quote is unavailable. Check the saved job before drafting an invoice.</p>'
        : '<p>No saved jobs are linked to a CRM client. Link a client to the job, then reload.</p>' : ""}
      ${alert}<div class="cs-quote-actions">
        <button type="button" class="btn" data-cs-quote-invoice-reload ${busy ? "disabled" : ""}>Reload saved jobs</button>${cancel}
      </div>`;
  } else {
    const options = projects.map(item => `<option value="${escape(item.id)}" ${item.id === pane.projectId ? "selected" : ""}>${escape(item.title)}${item.customer ? ` · ${escape(item.customer)}` : ""}${item.hasInvoices ? " · Linked invoices" : ""}</option>`).join("");
    controls = `<label>Saved job<select name="projectId" required ${busy || attempt || currencyUnsupported || projectSource ? "disabled" : ""}>
        <option value="">Choose a client-linked job</option>${options}
      </select></label>
      ${project ? `<p>Job customer · ${escape(project.customer || "Linked CRM client")}</p>` : ""}
      ${project?.hasInvoices ? '<p>This job already has linked invoices. Review the existing invoices before saving another.</p>' : ""}
      ${alert}<div class="cs-quote-actions">
        <button type="submit" class="btn btn-primary" ${busy || !project || currencyUnsupported ? "disabled" : ""}>${busy ? "Saving…" : attempt ? "Retry exact save" : "Save invoice draft"}</button>${cancel}
      </div>`;
  }
  return `<form class="cs-quote-form" data-cs-quote-invoice-form aria-label="Create invoice draft" aria-busy="${busy}">
    <h4>${invoice ? "Saved invoice" : "Create invoice draft"}</h4>
    <p>Quote buyer · ${escape(version.client)} · Version ${escape(version.versionNumber)} · <strong>${escape(amount)}</strong></p>
    ${projects?.length && projectSource ? "" : projectMarkup(projectSource)}
    ${controls}
  </form>`;
}

export function mountChicagoShotsQuotes(root, {
  isCurrent, loadQuotes, createQuote, editQuote, acceptQuote, recordQuoteSent, closeQuote,
  loadQuoteDraftProject, loadQuoteInvoiceDraft, createQuoteInvoiceDraft, openQuoteInvoice, prepareQuoteEmail,
}) {
  mounts.get(root)?.destroy();
  let loading = false, busy = false, ready = false, pane = null;
  let quotes = [], notice = "", error = "";
  let filter = "all";
  let pendingProjectDraft = null, pendingAwaiting = null;
  const invoiceEnabled = typeof loadQuoteInvoiceDraft === "function" && typeof createQuoteInvoiceDraft === "function" &&
    typeof openQuoteInvoice === "function";
  const emailEnabled = typeof prepareQuoteEmail === "function";
  const active = () => mounts.get(root) === controller && root.isConnected && isCurrent();
  const controller = {
    openProjectDraft(intent) {
      if (!active() || !intent?.isCurrent?.() || pendingProjectDraft || pendingAwaiting || pane ||
          typeof loadQuoteDraftProject !== "function") return false;
      pendingProjectDraft = intent;
      startProjectDraft();
      return true;
    },
    openAwaiting(intent) {
      if (!active() || !intent?.isCurrent?.() || pendingAwaiting || pendingProjectDraft || pane || busy ||
          (intent.id === undefined) !== (intent.versionId === undefined)) return false;
      pendingAwaiting = intent;
      notice = "";
      if (!loading) void refresh();
      return true;
    },
    destroy() {
      if (mounts.get(root) !== controller) return;
      mounts.delete(root);
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("submit", onSubmit);
      root.replaceChildren();
    },
  };

  function paint(focus = "") {
    if (!active()) return;
    const locked = loading || busy || Boolean(pane);
    const today = invoiceIssuanceToday();
    const awaiting = ready ? quotes.map(quote => ({ quote, receipt: awaitingReply(quote) }))
      .filter(item => item.receipt)
      .sort((a, b) => a.receipt.sentOn.localeCompare(b.receipt.sentOn) || a.quote.id.localeCompare(b.quote.id))
      .map(item => item.quote) : [];
    const shown = ready ? filter === "awaiting" ? awaiting : quotes : [];
    root.innerHTML = `<section class="cs-quotes" data-cs-quotes aria-busy="${loading || busy}">
      <div class="cs-quote-top"><h3>ChicagoShots quotes</h3><div class="cs-quote-actions">
        <button type="button" class="btn btn-primary" data-cs-quote-new ${locked || !ready ? "disabled" : ""}>New quote</button>
        <button type="button" class="btn btn-quiet" data-cs-quote-refresh ${locked ? "disabled" : ""}>Refresh</button>
      </div></div>
      ${notice ? `<p role="status">${escape(notice)}</p>` : ""}
      ${error && !pane ? `<p role="alert">${escape(error)}</p>` : ""}
      ${loading ? '<p role="status">Loading saved quotes…</p>' : ""}
      ${ready ? `<div class="cs-quote-actions" role="group" aria-label="Filter quotes">
        <button type="button" class="btn ${filter === "all" ? "" : "btn-quiet"}" data-cs-quote-filter="all" aria-pressed="${filter === "all"}" ${locked ? "disabled" : ""}>All quotes</button>
        <button type="button" class="btn ${filter === "awaiting" ? "" : "btn-quiet"}" data-cs-quote-filter="awaiting" aria-pressed="${filter === "awaiting"}" ${locked ? "disabled" : ""}>Awaiting reply (${awaiting.length})</button>
      </div>` : ""}
      ${formMarkup(pane, busy, error)}
      <div class="cs-quotes-list">${shown.map(quote => cardMarkup(quote, locked, invoiceEnabled, emailEnabled, today)).join("") ||
        (ready ? filter === "awaiting" ? "<p>No quotes awaiting reply.</p>" : "<p>No saved quotes yet.</p>" : "")}</div>
    </section>`;
    if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
  }

  function awaitingHandoffTarget() {
    if (!ready || !pendingAwaiting) return "";
    const intent = pendingAwaiting;
    pendingAwaiting = null;
    if (!intent.isCurrent()) return "";
    filter = "awaiting";
    if (intent.id !== undefined) {
      const quote = quotes.find(row => row.id === intent.id && row.activeVersionId === intent.versionId && awaitingReply(row));
      if (quote) return `[data-cs-quote-id="${CSS.escape(quote.id)}"]`;
      notice = "That quote version is no longer awaiting reply.";
    }
    return '[data-cs-quote-filter="awaiting"]';
  }

  async function refresh() {
    if (!active() || busy || loading || pane) return;
    loading = true;
    ready = false;
    error = "";
    paint();
    try {
      const saved = await loadQuotes();
      if (active()) { quotes = saved; ready = true; }
    } catch (err) {
      if (active() && !clearUnavailable(err)) error = err.message || "Saved quotes could not be loaded.";
    } finally {
      if (active()) {
        loading = false;
        const focus = awaitingHandoffTarget();
        paint();
        const target = focus && root.querySelector(focus);
        if (target) {
          if (target.hasAttribute("data-cs-quote-id")) {
            target.tabIndex = -1;
            target.dataset.csQuoteSelected = "";
          }
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "start" });
        }
        startProjectDraft();
      }
    }
  }

  function clearUnavailable(err) {
    if (err.status !== 401 && err.status !== 403) return false;
    ready = false;
    quotes = [];
    pendingProjectDraft = null;
    pendingAwaiting = null;
    pane = null;
    notice = "";
    error = "Sign in with access to ChicagoShots quotes.";
    return true;
  }

  function openForm(kind, quote) {
    if (locked() || !ready) return;
    if ((kind === "edit" && !canEdit(quote)) || (kind === "accept" && !canAccept(quote)) ||
        (kind === "send" && !canRecordSent(quote)) || (kind === "close" && !awaitingReply(quote))) return;
    pane = {
      kind, id: quote?.id, version: exactVersion(quote), sentReceipt: awaitingReply(quote),
      fields: kind === "accept" ? { acceptedOn: "", evidenceReference: "" }
        : kind === "send" ? { sentOn: "", evidenceReference: "" } : initialTerms(quote),
      projectSource: quote?.projectSource,
    };
    if (kind === "edit" && pane.projectSource) {
      pane.projectBuyer = { client: pane.version.client, contact: pane.version.contact };
    }
    notice = "";
    error = "";
    const focus = { accept: '[name="acceptedOn"]', send: '[name="sentOn"]', close: '[data-cs-quote-cancel]' };
    paint(focus[kind] || (pane.projectSource ? '[name="amount"]' : '[name="client"]'));
  }

  function locked() { return !active() || loading || busy || Boolean(pane); }

  function startProjectDraft() {
    if (!pendingProjectDraft || locked() || !ready) return;
    const intent = pendingProjectDraft;
    pendingProjectDraft = null;
    if (!intent.isCurrent()) return;
    pane = { kind: "project", projectDraftIntent: intent, fields: initialTerms() };
    notice = "";
    void verifyProjectDraft(pane);
  }

  async function verifyProjectDraft(entry) {
    const intent = entry.projectDraftIntent;
    busy = true;
    error = "";
    paint();
    let focus = "[data-cs-quote-project-reload]";
    try {
      const project = intent.isCurrent() && await loadQuoteDraftProject(intent.projectId);
      if (!active()) return;
      if (!project || !intent.isCurrent()) {
        pane = null;
        error = "Open the saved job again to draft its quote.";
        focus = "[data-cs-quote-new]";
        return;
      }
      entry.projectSource = {
        projectId: project.id, clientContactId: project.clientContactId,
        projectUpdatedAt: project.updatedAt, title: project.title,
      };
      entry.originalRequest = project.originalRequest;
      entry.projectBuyer = { client: project.buyer, contact: project.contact };
      entry.fields = { ...entry.fields, ...entry.projectBuyer };
      entry.kind = "create";
      focus = '[name="amount"]';
    } catch (err) {
      if (!active() || clearUnavailable(err)) return;
      error = err.code === "quote_project_client_missing" ? "Link a saved CRM client to this job, then reload."
        : err.code === "quote_project_not_available" ? "This saved job is unavailable. Check the job in Projects."
        : "The saved job and client could not be checked. Reload to try again.";
    } finally {
      if (active()) { busy = false; paint(focus); }
    }
  }

  async function loadInvoiceDraft(entry) {
    busy = true;
    error = "";
    paint();
    let focus = "[data-cs-quote-invoice-reload]";
    try {
      const { invoice, projects } = await loadQuoteInvoiceDraft(entry.id);
      if (!active()) return;
      entry.projects = entry.projectSource ? projects.filter(project => project.id === entry.projectSource.projectId &&
        project.clientContactId === entry.projectSource.clientContactId) : projects;
      if (entry.projectSource && entry.projects.length) entry.projectId = entry.projects[0].id;
      entry.invoice = invoice;
      if (invoice) {
        entry.invoiceNotice = "This quote already has an invoice.";
        focus = "[data-cs-quote-invoice-open]";
      } else if (entry.projects.length) {
        focus = entry.projectSource ? '[data-cs-quote-invoice-form] button[type="submit"]' : '[name="projectId"]';
      }
    } catch (err) {
      if (active() && !clearUnavailable(err)) {
        error = err.code === "QUOTE_INVOICE_PROJECT_CHANGED"
          ? "The job’s CRM client changed after the quote was saved. Review the job before drafting an invoice."
          : "Saved jobs and the invoice could not be checked. Reload to try again.";
      }
    } finally {
      if (active()) { busy = false; paint(focus); }
    }
  }

  function openInvoiceDraft(quote) {
    if (locked() || !ready || !invoiceEnabled) return;
    const receipt = invoiceAcceptance(quote);
    if (!receipt) return;
    pane = { kind: "invoice", id: quote.id, version: exactVersion(quote), receipt,
      projectSource: quote.projectSource, projectId: "", projects: null, invoice: null };
    notice = "";
    void loadInvoiceDraft(pane);
  }

  async function openSavedQuoteInvoice(entry) {
    busy = true;
    error = "";
    paint();
    try {
      if (!await openQuoteInvoice(entry.invoice) && active()) error = "The saved invoice could not be opened. Try opening it again.";
    } catch {
      if (active()) error = "The saved invoice could not be opened. Try opening it again.";
    } finally {
      if (active()) { busy = false; paint("[data-cs-quote-invoice-open]"); }
    }
  }

  async function copyQuote(quote, button) {
    const terms = quoteTerms(quote);
    const shouldRefocus = () => root.ownerDocument.activeElement === button
      ? `[data-cs-quote-copy="${CSS.escape(quote.id)}"]` : "";
    const lines = [
      `Quote for ${terms.client}${terms.versionNumber ? ` · Version ${terms.versionNumber}` : ""}`,
      amountLabel(terms),
      "",
      ...terms.scope.map(line => `• ${line}`),
      terms.timeline && terms.timeline !== "Timeline not set." ? `Timing · ${terms.timeline}` : "",
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n").trim());
      if (active() && !pane) { notice = "Quote copied."; error = ""; paint(shouldRefocus()); }
    } catch {
      if (active() && !pane) { error = "Could not copy the quote."; notice = ""; paint(shouldRefocus()); }
    }
  }

  async function checkQuoteEmail(entry) {
    busy = true;
    entry.draft = null;
    error = "";
    paint('[data-cs-quote-email-draft] [data-cs-quote-cancel]');
    let focus = "[data-cs-quote-email-reload]";
    try {
      const { id, version } = entry;
      const recipient = await prepareQuoteEmail(id, { versionId: version.id, payloadHash: version.payloadHash });
      if (!active() || pane !== entry) return;
      entry.draft = quoteEmailDraft(entry.quote, recipient);
      focus = '[name="recipient"]';
    } catch (err) {
      if (!active() || pane !== entry) return;
      if (clearUnavailable(err)) {
        busy = false;
        paint("[data-cs-quote-refresh]");
        return;
      }
      entry.refreshQuotes = ["proposal_version_changed", "proposal_email_status_conflict"].includes(err.code);
      error = {
        proposal_version_changed: "The quote changed. Refresh to review the current version.",
        proposal_email_status_conflict: "This quote’s status changed. Refresh the saved quotes.",
        proposal_email_recipient_unavailable: "Add a valid email for this client in CRM, then check again.",
        proposal_email_project_changed: "The job or its linked client changed. Review the job before preparing the email.",
      }[err.code] || err.message || "The saved quote and CRM email could not be checked.";
    } finally {
      if (active() && pane === entry) { busy = false; paint(focus); }
    }
  }

  async function copyQuoteEmail(entry) {
    try {
      await navigator.clipboard.writeText(entry.draft.message);
      if (active() && pane === entry) { entry.copied = true; error = ""; }
    } catch {
      if (active() && pane === entry) { entry.copied = false; error = "Could not copy the message."; }
    }
    if (active() && pane === entry) paint("[data-cs-quote-email-copy]");
  }

  function onClick(event) {
    const button = event.target.closest("button");
    if (!active() || !button || !root.contains(button) || button.disabled) return;
    const { csQuoteEdit, csQuoteAccept, csQuoteCopy, csQuoteInvoice, csQuoteSend, csQuoteClose, csQuoteFilter } = button.dataset;
    if (!locked() && emailEnabled && button.dataset.csQuotePrepare) {
      const quote = quotes.find(item => item.id === button.dataset.csQuotePrepare);
      if (!quote?.projectSource || !canRecordSent(quote)) return;
      pane = { kind: "email", id: quote.id, version: exactVersion(quote), quote };
      notice = "";
      void checkQuoteEmail(pane);
    } else if (pane?.kind === "email" && button.hasAttribute("data-cs-quote-cancel")) {
      const selector = '[data-cs-quote-prepare="' + CSS.escape(pane.id) + '"]';
      pane = null; busy = false; error = ""; paint(selector);
    } else if (!busy && pane?.kind === "email" && button.hasAttribute("data-cs-quote-email-reload")) {
      if (pane.refreshQuotes) {
        pane = null;
        void refresh();
      } else {
        void checkQuoteEmail(pane);
      }
    } else if (!busy && pane?.kind === "email" && pane.draft && button.hasAttribute("data-cs-quote-email-copy")) {
      void copyQuoteEmail(pane);
    } else if (!locked() && (csQuoteFilter === "all" || csQuoteFilter === "awaiting")) {
      filter = csQuoteFilter;
      paint(`[data-cs-quote-filter="${filter}"]`);
    } else if (button.hasAttribute("data-cs-quote-cancel") && pane && !pane.attempt && !busy) {
      const selector = pane.kind === "invoice" ? `[data-cs-quote-invoice="${CSS.escape(pane.id)}"]`
        : pane.id ? `[data-cs-quote-id="${CSS.escape(pane.id)}"] button` : "[data-cs-quote-new]";
      pane = null; error = ""; paint(selector);
    } else if (!busy && pane?.kind === "project" && button.hasAttribute("data-cs-quote-project-reload")) {
      void verifyProjectDraft(pane);
    } else if (!busy && pane?.kind === "invoice" && !pane.attempt && !pane.invoice && button.hasAttribute("data-cs-quote-invoice-reload")) {
      void loadInvoiceDraft(pane);
    } else if (!busy && pane?.kind === "invoice" && pane.invoice && button.hasAttribute("data-cs-quote-invoice-open")) {
      void openSavedQuoteInvoice(pane);
    } else if (button.hasAttribute("data-cs-quote-refresh") && !locked()) {
      notice = ""; void refresh();
    } else if (button.hasAttribute("data-cs-quote-new")) openForm("create");
    else if (csQuoteSend) openForm("send", quotes.find(quote => quote.id === csQuoteSend));
    else if (csQuoteClose) openForm("close", quotes.find(quote => quote.id === csQuoteClose));
    else if (csQuoteEdit) openForm("edit", quotes.find(quote => quote.id === csQuoteEdit));
    else if (csQuoteAccept) openForm("accept", quotes.find(quote => quote.id === csQuoteAccept));
    else if (csQuoteInvoice) openInvoiceDraft(quotes.find(quote => quote.id === csQuoteInvoice));
    else if (csQuoteCopy && !locked()) {
      const quote = quotes.find(item => item.id === csQuoteCopy);
      if (quote) void copyQuote(quote, button);
    }
  }

  function onChange(event) {
    const select = event.target;
    if (!active() || busy || pane?.kind !== "invoice" || pane.attempt || pane.currencyUnsupported || pane.projectSource ||
        !select.matches('[data-cs-quote-invoice-form] [name="projectId"]')) return;
    pane.projectId = select.value;
    error = "";
    paint('[name="projectId"]');
  }

  async function saveInvoiceDraft(entry, form) {
    if (entry.invoice || entry.currencyUnsupported) return;
    if (!entry.attempt) {
      const projectId = entry.projectSource?.projectId ?? form.elements.projectId?.value;
      const project = entry.projects?.find(item => item.id === projectId);
      if (!project) return;
      const { receipt } = entry;
      entry.projectId = project.id;
      entry.attempt = {
        versionId: receipt.versionId, payloadHash: receipt.payloadHash, acceptanceReceiptId: receipt.id,
        projectId: project.id, projectUpdatedAt: project.updatedAt, clientContactId: project.clientContactId,
      };
    }
    busy = true;
    error = "";
    paint();
    let focus = '[data-cs-quote-invoice-form] button[type="submit"]';
    try {
      const { invoice, created } = await createQuoteInvoiceDraft(entry.id, entry.attempt);
      if (!active()) return;
      entry.invoice = invoice;
      entry.invoiceNotice = created ? "Invoice draft saved."
        : invoice.projectId && invoice.projectId !== entry.attempt.projectId ? "This quote already has an invoice linked to a different job."
        : "This quote already has an invoice.";
      entry.attempt = null;
      focus = "[data-cs-quote-invoice-open]";
    } catch (err) {
      if (!active()) return;
      if (clearUnavailable(err)) {
        focus = "[data-cs-quote-refresh]";
      } else if (err.code === "QUOTE_INVOICE_CURRENCY") {
        entry.attempt = null;
        entry.currencyUnsupported = true;
        error = "This quote’s currency does not use two decimal places for invoices.";
        focus = "[data-cs-quote-cancel]";
      } else if ([400, 404, 409, 422].includes(err.status)) {
        entry.attempt = null;
        entry.projectId = "";
        entry.projects = null;
        error = err.code === "QUOTE_INVOICE_PROJECT_CHANGED"
          ? "The job’s CRM client changed after the quote was saved. Review the job before drafting an invoice."
          : "The selected job or accepted quote changed. Reload saved jobs and review it before saving.";
        focus = "[data-cs-quote-invoice-reload]";
      } else {
        error = "The draft save could not be confirmed. Retry the exact save.";
      }
    } finally {
      if (active()) { busy = false; paint(focus); }
    }
  }

  function buildAttempt(form, entry) {
    entry.fields = { ...Object.fromEntries(new FormData(form)), ...entry.projectBuyer };
    const version = entry.version && { versionId: entry.version.id, payloadHash: entry.version.payloadHash };
    if (entry.kind === "close") return version;
    if (entry.kind === "send") {
      const { sentOn } = entry.fields;
      const evidenceReference = entry.fields.evidenceReference.trim();
      if (!validInvoiceIssuedOn(sentOn)) throw new Error("Enter the actual sent date through today in Chicago.");
      if (!evidenceReference || evidenceReference.length > 240 || /[\u0000-\u001f\u007f]/u.test(evidenceReference)) {
        throw new Error("Enter a send reference up to 240 characters.");
      }
      return { ...version, sentOn, evidenceReference };
    }
    if (entry.kind === "accept") {
      const { acceptedOn } = entry.fields;
      const evidenceReference = entry.fields.evidenceReference.trim();
      if (!validInvoiceIssuedOn(acceptedOn)) throw new Error("Enter the actual acceptance date through today in Chicago.");
      if (!evidenceReference || evidenceReference.length > 240) throw new Error("Enter an acceptance reference up to 240 characters.");
      return { ...version, acceptedOn, evidenceReference };
    }
    const terms = readTerms(entry.fields);
    if (entry.projectBuyer) Object.assign(terms, entry.projectBuyer);
    if (entry.kind === "edit") return { ...version, patch: terms };
    const { projectId, clientContactId, projectUpdatedAt } = entry.projectSource ?? {};
    return { id: crypto.randomUUID(), ...terms, pkg: "custom", status: "draft", pain: "", retainer: "",
      ...(entry.projectSource ? { projectSource: { projectId, clientContactId, projectUpdatedAt } } : {}) };
  }

  function matchesSaved(entry, saved, attempt) {
    if (saved?.id !== (entry.id ?? attempt.id) || saved.pkg !== "custom") return false;
    if (!sameQuoteProjectSource(saved.projectSource, entry.projectSource)) return false;
    if (entry.kind === "create") {
      const original = saved.versions?.find(version => version.versionNumber === 1);
      return Boolean(original && matchesTerms(original, attempt));
    }
    if (entry.kind === "accept") {
      const receipt = acceptance(saved);
      return Boolean(receipt && receipt.versionId === attempt.versionId && receipt.payloadHash === attempt.payloadHash &&
        receipt.acceptedOn === attempt.acceptedOn && receipt.evidenceReference === attempt.evidenceReference &&
        receipt.totalMinor === entry.version.priceMinor && receipt.currency === entry.version.currency);
    }
    if (entry.kind === "send") {
      return saved.sentReceipts?.some(receipt => receipt.versionId === attempt.versionId && receipt.payloadHash === attempt.payloadHash &&
        receipt.sentOn === attempt.sentOn && receipt.evidenceReference === attempt.evidenceReference);
    }
    const version = exactVersion(saved);
    if (entry.sentReceipt && !saved.sentReceipts?.some(receipt => receipt.id === entry.sentReceipt.id)) return false;
    if (entry.kind === "close") return saved.status === "lost" && !saved.acceptanceReceipt &&
      version?.id === attempt.versionId && version.payloadHash === attempt.payloadHash;
    const unchangedSentVersion = entry.sentReceipt && awaitingReply(saved) && version?.id === attempt.versionId;
    return Boolean(version && (saved.status === "draft" || unchangedSentVersion) && !saved.acceptanceReceipt &&
      matchesTerms(version, attempt.patch));
  }

  async function savedAfterConflict(entry, attempt) {
    const current = await loadQuotes();
    if (!active()) return null;
    quotes = current;
    return current.find(saved => matchesSaved(entry, saved, attempt)) ?? null;
  }

  function applySaved(entry, saved) {
    const index = quotes.findIndex(quote => quote.id === saved.id);
    if (index === -1) quotes.unshift(saved);
    else quotes[index] = saved;
    pane = null;
    error = "";
    notice = { accept: "Acceptance recorded.", send: "Sent record saved.", close: "Quote closed." }[entry.kind] || "Quote saved.";
    return filter === "awaiting" && !awaitingReply(saved) ? '[data-cs-quote-filter="awaiting"]'
      : `[data-cs-quote-id="${CSS.escape(saved.id)}"] button`;
  }

  async function onSubmit(event) {
    const form = event.target;
    if (!form.matches("[data-cs-quote-form], [data-cs-quote-accept-form], [data-cs-quote-invoice-form], [data-cs-quote-send-form], [data-cs-quote-close-form]")) return;
    event.preventDefault();
    if (!active() || busy || !pane) return;
    const entry = pane;
    if (form.hasAttribute("data-cs-quote-invoice-form")) {
      if (entry.kind === "invoice") await saveInvoiceDraft(entry, form);
      return;
    }
    error = "";
    try {
      entry.attempt ??= buildAttempt(form, entry);
    } catch (err) {
      error = err.message;
      paint();
      return;
    }
    const attempt = entry.attempt;
    busy = true;
    paint();
    let focus = 'form button[type="submit"]';
    try {
      let saved;
      if (entry.kind === "accept") saved = await acceptQuote(entry.id, attempt);
      else if (entry.kind === "send") saved = await recordQuoteSent(entry.id, attempt);
      else if (entry.kind === "close") saved = await closeQuote(entry.id, attempt);
      else if (entry.kind === "edit") saved = await editQuote(entry.id, attempt);
      else saved = await createQuote(attempt);
      if (!active()) return;
      if (!matchesSaved(entry, saved, attempt)) throw new Error("The save response did not confirm this exact quote.");
      focus = applySaved(entry, saved);
    } catch (err) {
      if (!active()) return;
      if (clearUnavailable(err)) {
        focus = "[data-cs-quote-refresh]";
      } else if (err.status === 409 || err.status === 404) {
        try {
          const saved = await savedAfterConflict(entry, attempt);
          if (!active()) return;
          if (saved) {
            focus = applySaved(entry, saved);
          } else if (entry.projectDraftIntent && ["proposal_project_changed", "quote_project_not_available", "quote_project_client_missing"].includes(err.code)) {
            entry.kind = "project";
            entry.attempt = null;
            error = "The job or its CRM client changed. Reload the job to review it before saving.";
            focus = "[data-cs-quote-project-reload]";
          } else {
            pane = null;
            notice = "";
            error = "The saved quote changed. Review its current version before trying again.";
            focus = "[data-cs-quote-refresh]";
          }
        } catch {
          if (active()) error = "The current quote could not be checked. Retry the exact save.";
        }
      } else if (err.status === 400 || err.status === 422) {
        entry.attempt = null;
        error = err.message || "Check the quote details.";
      } else {
        error = "The save could not be confirmed. Retry the exact save.";
      }
    } finally {
      if (active()) { busy = false; paint(focus); }
    }
  }

  mounts.set(root, controller);
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("submit", onSubmit);
  void refresh();
  return controller;
}
