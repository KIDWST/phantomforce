import { normalizeInvoiceOriginalNumber } from "./invoice-original-number.js?v=phantom-live-20261223-438";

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

function invoiceEmailDraft(invoice, reminder) {
  const number = reminder?.originalNumber ?? invoice?.number;
  const validNumber = reminder?.originalNumber == null ? safeLine(number, 90)
    : Boolean(number) && normalizeInvoiceOriginalNumber(number) === number;
  if (!validNumber || !/^[A-Z]{3}$/u.test(invoice?.currency) || !Number.isSafeInteger(invoice.totalMinor)) {
    throw new Error("The saved invoice details could not be checked. Refresh invoices and try again.");
  }
  const recipient = savedRecipient(invoice.clientEmail);
  const due = formatDate(invoice.dueDate);
  if (reminder && (!due || !Number.isSafeInteger(reminder.remainingMinor) ||
      reminder.remainingMinor <= 0 || reminder.remainingMinor > invoice.totalMinor)) {
    throw new Error("The remaining balance or original due date could not be checked. Refresh invoices and try again.");
  }
  const subject = reminder ? `Payment reminder for ChicagoShots invoice ${number}` : `ChicagoShots invoice ${number}`;
  const details = reminder ? [
    `A quick reminder about ChicagoShots invoice ${number}.`,
    `Our records show an outstanding balance of ${invoice.currency} ${amountLabel.format(reminder.remainingMinor / 100)}.`,
    `The original due date is ${due}.`,
  ] : [
    `Here are the details for ChicagoShots invoice ${number}.`,
    `The invoice total is ${invoice.currency} ${amountLabel.format(invoice.totalMinor / 100)}.`,
    ...(safeLine(invoice.purchaseOrderNumber, 120) ? [`The purchase order number is ${invoice.purchaseOrderNumber.trim()}.`] : []),
    ...(due ? [`The invoice due date is ${due}.`] : []),
  ];
  const message = [
    safeLine(invoice.clientName, 160) ? `Hi ${invoice.clientName.trim()},` : "Hello,",
    "",
    ...details,
    "",
    reminder ? "Please reply if you’ve already sent payment or have a question." : "Please let me know if you have any questions.",
    "",
    "ChicagoShots",
  ].join("\r\n");
  const address = encodeURIComponent(recipient).replace("%40", "@");
  const query = new URLSearchParams({ subject, body: message }).toString().replaceAll("+", "%20");
  const href = recipient ? `mailto:${address}?${query}` : "";
  return { recipient, subject, message, href: href.length <= 1800 ? href : "" };
}

export function mountInvoiceEmailDraft(root, {
  mode, prepare, isCurrent, onClose, printClientCopy, writeClipboard = text => navigator.clipboard.writeText(text),
}) {
  mounts.get(root)?.destroy();
  const request = new AbortController();
  const reminder = mode === "reminder";
  const heading = reminder ? "Payment reminder draft" : "Invoice email draft";
  const loading = reminder ? "Checking the saved invoice and remaining balance…" : "Checking the saved invoice…";
  const missingRecipient = reminder ? "This invoice has no valid saved billing email. Copy the message to use with a verified address."
    : "Add a valid billing email in Edit draft, then prepare the email again.";
  let invoice, draft, error = "", disposed = false;
  const active = () => !disposed && root.isConnected && isCurrent();
  const controller = { destroy };

  function paint(focus) {
    if (!active()) return;
    root.innerHTML = `<section class="cs-quote-form" data-invoice-email-draft${reminder ? ' data-invoice-email-mode="reminder"' : ""} aria-label="${heading}" aria-busy="${!draft && !error}">
      <h4>${heading}</h4>
      ${error ? `<p role="alert">${escape(error)}</p>` : ""}
      ${!draft && !error ? `<p role="status">${loading}</p>` : ""}
      ${draft ? `<div class="cs-quote-fields">
        <label>To<input name="recipient" readonly value="${escape(draft.recipient)}"></label>
        <label>Subject<input name="subject" readonly value="${escape(draft.subject)}"></label>
        <label class="cs-quote-wide">Message<textarea name="message" readonly rows="8">${escape(draft.message)}</textarea></label>
      </div>
      ${draft.recipient ? "" : `<p role="alert">${missingRecipient}</p>`}
      ${draft.recipient && !draft.href ? "<p>The message is too long to open in an email app. Copy it and paste it into your email instead.</p>" : ""}
      ${reminder ? "" : "<p>Save the client copy as a PDF and attach it in your email app. Record issued separately after you send it.</p>"}
      <p role="status" data-invoice-email-feedback></p>` : ""}
      <div class="cs-quote-actions">
        ${draft?.href ? `<a class="btn btn-primary" data-invoice-email-open href="${escape(draft.href)}">Open in email app</a>` : ""}
        ${draft ? '<button type="button" class="btn" data-invoice-email-copy>Copy message</button>' : ""}
        ${draft && !reminder ? '<button type="button" class="btn" data-invoice-email-print>Print client copy</button>' : ""}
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
    } else if (draft && !reminder && action.hasAttribute("data-invoice-email-print")) {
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
      invoice = reminder ? saved?.invoice : saved;
      draft = invoiceEmailDraft(invoice, reminder ? { remainingMinor: saved?.remainingMinor, originalNumber: saved?.originalNumber } : undefined);
    } catch (failure) {
      if (!active()) return;
      error = failure?.message || "The saved invoice could not be checked. Try again.";
    }
    const focus = draft?.recipient ? '[name="recipient"]' : draft
      ? reminder ? "[data-invoice-email-copy]" : "[data-invoice-email-print]" : "[data-invoice-email-close]";
    paint(root.contains(root.ownerDocument.activeElement) ? focus : "");
  }

  mounts.set(root, controller);
  root.addEventListener("click", onClick);
  void load();
  return controller;
}
