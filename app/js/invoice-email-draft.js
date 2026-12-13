const amountLabel = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const singleAddress = /^[a-z0-9_'%+-]+(?:\.[a-z0-9_'%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/iu;
const mounts = new WeakMap();

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function savedRecipient(value) {
  if (typeof value !== "string" || !/^[\x20-\x7e]+$/u.test(value)) return "";
  const address = value.trim();
  return address.length <= 254 && address.indexOf("@") <= 64 && singleAddress.test(address) ? address : "";
}

function safeLine(value, limit) {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim()) &&
    !/[<>\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(value);
}

function formatDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith("0000")) return "";
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === value ? dateLabel.format(day) : "";
}

function invoiceEmailDraft(invoice) {
  if (!safeLine(invoice?.number, 90) || !/^[A-Z]{3}$/u.test(invoice.currency) || !Number.isSafeInteger(invoice.totalMinor)) {
    throw new Error("The saved invoice details could not be checked. Refresh invoices and try again.");
  }
  const recipient = savedRecipient(invoice.clientEmail);
  const subject = `ChicagoShots invoice ${invoice.number}`;
  const due = formatDate(invoice.dueDate);
  const message = [
    safeLine(invoice.clientName, 160) ? `Hi ${invoice.clientName.trim()},` : "Hello,",
    "",
    `Here are the details for ChicagoShots invoice ${invoice.number}.`,
    `The invoice total is ${invoice.currency} ${amountLabel.format(invoice.totalMinor / 100)}.`,
    ...(due ? [`The invoice due date is ${due}.`] : []),
    "",
    "Please let me know if you have any questions.",
    "",
    "ChicagoShots",
  ].join("\r\n");
  const address = encodeURIComponent(recipient).replace("%40", "@");
  const query = new URLSearchParams({ subject, body: message }).toString().replaceAll("+", "%20");
  const href = recipient ? `mailto:${address}?${query}` : "";
  return { recipient, subject, message, href: href.length <= 1800 ? href : "" };
}

export function mountInvoiceEmailDraft(root, {
  prepare, isCurrent, onClose, printClientCopy, writeClipboard = text => navigator.clipboard.writeText(text),
}) {
  mounts.get(root)?.destroy();
  const request = new AbortController();
  let invoice, draft, error = "", disposed = false;
  const active = () => !disposed && root.isConnected && isCurrent();
  const controller = { destroy };

  function paint(focus) {
    if (!active()) return;
    root.innerHTML = `<section class="cs-quote-form" data-invoice-email-draft aria-label="Invoice email draft" aria-busy="${!draft && !error}">
      <h4>Invoice email draft</h4>
      ${error ? `<p role="alert">${escape(error)}</p>` : ""}
      ${!draft && !error ? '<p role="status">Checking the saved invoice…</p>' : ""}
      ${draft ? `<div class="cs-quote-fields">
        <label>To<input name="recipient" readonly value="${escape(draft.recipient)}"></label>
        <label>Subject<input name="subject" readonly value="${escape(draft.subject)}"></label>
        <label class="cs-quote-wide">Message<textarea name="message" readonly rows="8">${escape(draft.message)}</textarea></label>
      </div>
      ${draft.recipient ? "" : '<p role="alert">Add a valid billing email in Edit draft, then prepare the email again.</p>'}
      ${draft.recipient && !draft.href ? "<p>The message is too long to open in an email app. Copy it and paste it into your email instead.</p>" : ""}
      <p>Save the client copy as a PDF and attach it in your email app. Record issued separately after you send it.</p>
      <p role="status" data-invoice-email-feedback></p>` : ""}
      <div class="cs-quote-actions">
        ${draft?.href ? `<a class="btn btn-primary" data-invoice-email-open href="${escape(draft.href)}">Open in email app</a>` : ""}
        ${draft ? '<button type="button" class="btn" data-invoice-email-copy>Copy message</button><button type="button" class="btn" data-invoice-email-print>Print client copy</button>' : ""}
        <button type="button" class="btn btn-quiet" data-invoice-email-close>Close</button>
      </div>
    </section>`;
    if (focus) {
      const control = root.querySelector(focus);
      control?.focus({ preventScroll: true });
      root.firstElementChild?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }

  function report(message) {
    if (!active()) return;
    const feedback = root.querySelector("[data-invoice-email-feedback]");
    if (feedback) feedback.textContent = message;
  }

  async function onClick(event) {
    const action = event.target.closest("button, a");
    if (!action || !root.contains(action)) return;
    if (action.hasAttribute("data-invoice-email-open")) {
      if (!active() || !draft?.href) event.preventDefault();
      return;
    }
    if (!active()) return;
    if (action.hasAttribute("data-invoice-email-close")) {
      try { onClose(); } finally { destroy(); }
    } else if (draft && action.hasAttribute("data-invoice-email-print")) {
      try {
        if (printClientCopy(invoice) === false) report("The client copy could not open. Try printing again.");
      } catch {
        report("The client copy could not open. Try printing again.");
      }
    } else if (draft && action.hasAttribute("data-invoice-email-copy")) {
      try {
        await writeClipboard(draft.message);
        report("Message copied.");
      } catch {
        report("Could not copy the message. Select and copy it from the preview.");
      }
    }
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    request.abort();
    root.removeEventListener("click", onClick);
    if (mounts.get(root) === controller) {
      mounts.delete(root);
      root.replaceChildren();
    }
  }

  async function load() {
    if (!active()) return;
    paint("[data-invoice-email-close]");
    try {
      const saved = await prepare(request.signal);
      if (!active()) return;
      draft = invoiceEmailDraft(saved);
      invoice = saved;
    } catch (failure) {
      if (!active()) return;
      error = failure?.message || "The saved invoice could not be checked. Try again.";
    }
    const focus = draft?.recipient ? '[name="recipient"]' : draft ? "[data-invoice-email-print]" : "[data-invoice-email-close]";
    paint(root.contains(root.ownerDocument.activeElement) ? focus : "");
  }

  mounts.set(root, controller);
  root.addEventListener("click", onClick);
  void load();
  return controller;
}
