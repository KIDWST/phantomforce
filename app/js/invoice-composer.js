import { invoiceIssuanceToday, validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261224-444";
import { normalizeInvoiceOriginalNumber } from "./invoice-original-number.js?v=phantom-live-20261224-444";

const MAX_ITEMS = 100;
const MAX_MINOR = 100_000_000_000;
const MAX_QUANTITY_HUNDREDTHS = 10_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const COMMON_CURRENCIES = ["USD", "CAD", "EUR", "GBP", "AUD", "MXN"];
const knownCurrencies = new Set(Intl.supportedValuesOf?.("currency") ?? COMMON_CURRENCIES);

const escape = value => String(value ?? "").replace(/[&<>"']/gu, character => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]
));

function text(value, limit, label) {
  const cleaned = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (cleaned.length > limit) throw new Error(`${label} must have at most ${limit} characters.`);
  return cleaned;
}

function dateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value ?? "")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function hundredths(value, maximum, message) {
  const input = String(value ?? "").trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(input)) throw new Error(message);
  const [whole, fraction = ""] = input.split(".");
  const units = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(units) || units > maximum) throw new Error(message);
  return units;
}

function invoiceCurrency(value, existingCurrency) {
  const code = String(value ?? "").trim().toUpperCase();
  if (code === existingCurrency && /^[A-Z]{3}$/u.test(code)) return code;
  if (knownCurrencies.has(code)) {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency: code });
    if (formatter.resolvedOptions().maximumFractionDigits === 2) return code;
  }
  throw new Error("Enter a currency code that uses two decimal places, such as USD.");
}

export function checkedDocumentInvoiceReview(value) {
  if (!value || !Array.isArray(value.lineItems) || value.lineItems.length > MAX_ITEMS ||
      (!value.lineItems.length && !Number.isSafeInteger(value.sourceTotalMinor))) return null;
  const bounded = (input, limit) => typeof input === 'string' ? input.replace(/\s+/gu, ' ').trim().slice(0, limit) : '';
  const number = (input, maximum) => typeof input === 'number' && Number.isFinite(input) && input >= 0 && input <= maximum
    ? String(input) : '';
  let currency = '';
  try { currency = invoiceCurrency(value.currency); } catch { /* Leave uncertain currency for review. */ }
  return {
    defaults: {
      clientName: bounded(value.clientName, 160),
      originalInvoiceNumber: normalizeInvoiceOriginalNumber(value.invoiceNumber),
      purchaseOrderNumber: bounded(value.purchaseOrderNumber, 120),
      issueDate: dateOnly(value.issueDate) ? value.issueDate : '',
      dueDate: dateOnly(value.dueDate) ? value.dueDate : '',
      currency,
      taxRatePct: number(value.taxRatePct, 100),
      notes: typeof value.notes === 'string' ? value.notes.slice(0, 800).trim() : '',
      lineItems: value.lineItems.map(line => ({
        description: bounded(line?.description, 180), quantity: number(line?.quantity, MAX_QUANTITY_HUNDREDTHS / 100),
        unitPrice: number(line?.unitPrice, MAX_MINOR / 100),
      })),
    },
    itemLimitReached: value.itemLimitReached === true,
    sourceTotalMinor: currency && Number.isSafeInteger(value.sourceTotalMinor) && value.sourceTotalMinor >= 0 && value.sourceTotalMinor <= MAX_MINOR
      ? value.sourceTotalMinor : null,
  };
}

function sameDecimal(value, saved, optional = false) {
  const input = String(value ?? "").trim();
  return optional && !input ? saved === 0
    : /^-?(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(input) && Number(input) === saved;
}

function savedCharges(draft, original) {
  if (!original || !Array.isArray(original.lineItems) || draft.lineItems.length !== original.lineItems.length ||
      !["subtotalMinor", "taxMinor", "discountMinor", "totalMinor"].every(key => Number.isSafeInteger(original[key])) ||
      !sameDecimal(draft.taxRatePct, original.taxRatePct, true) ||
      !sameDecimal(draft.discount, original.discountMinor / 100, true)) return null;
  if (!draft.lineItems.every((item, index) => {
    const saved = original.lineItems[index];
    return Number.isSafeInteger(saved?.amountMinor) &&
      sameDecimal(item.quantity, saved.quantity) && sameDecimal(item.unitPrice, saved.unitPriceMinor / 100);
  })) return null;
  const { subtotalMinor, taxMinor, discountMinor, totalMinor, taxRatePct } = original;
  return { amounts: original.lineItems, subtotalMinor, taxMinor, discountMinor, totalMinor, taxRatePct };
}

function calculateCharges(draft, original) {
  if (!Array.isArray(draft.lineItems) || draft.lineItems.length < 1 || draft.lineItems.length > MAX_ITEMS) {
    throw new Error("Include between 1 and 100 line items.");
  }
  const unchanged = savedCharges(draft, original);
  if (unchanged) return unchanged;
  const amounts = draft.lineItems.map((item, index) => {
    const label = `Line item ${index + 1}`;
    const quantity = hundredths(item.quantity, MAX_QUANTITY_HUNDREDTHS, `${label} needs a valid quantity with up to two decimal places.`) / 100;
    if (quantity <= 0) throw new Error(`${label} needs a quantity greater than zero.`);
    const unitPriceMinor = hundredths(item.unitPrice, MAX_MINOR, `${label} needs a valid unit price with up to two decimal places.`);
    return { quantity, unitPriceMinor, amountMinor: Math.round(quantity * unitPriceMinor) };
  });
  const subtotalMinor = amounts.reduce((sum, line) => sum + line.amountMinor, 0);
  const taxRatePct = hundredths(draft.taxRatePct || "0", 10_000, "Enter a tax rate between 0 and 100 percent with up to two decimal places.") / 100;
  const taxMinor = Math.round(subtotalMinor * (taxRatePct / 100));
  const discountMinor = hundredths(draft.discount || "0", MAX_MINOR, "Enter a valid discount with up to two decimal places.");
  const totalMinor = subtotalMinor + taxMinor - discountMinor;
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor > MAX_MINOR || taxMinor > MAX_MINOR || totalMinor > MAX_MINOR) {
    throw new Error("The invoice amount exceeds the supported limit.");
  }
  if (totalMinor < 0) throw new Error("The discount cannot exceed the subtotal and tax.");
  return { amounts, subtotalMinor, taxRatePct, taxMinor, discountMinor, totalMinor };
}

function matchedAmount(edit) {
  return Number.isSafeInteger(edit.matchedMinor) && edit.matchedMinor > 0 ? edit.matchedMinor : 0;
}

function currencyLocked(edit) {
  return edit.currencyLocked === true || matchedAmount(edit) > 0;
}

function buildInvoiceFields(draft, edit) {
  const clientName = text(draft.clientName, 160, "Client name");
  if (!clientName) throw new Error("Enter the client name.");
  const clientEmail = text(draft.clientEmail, 160, "Client email");
  const original = edit?.existingInvoice;
  if (clientEmail && clientEmail !== original?.clientEmail &&
      !/^[^\s@]+@[^.\s@][^\s@]*\.[^\s@]+$/u.test(clientEmail)) throw new Error("Enter a valid client email.");
  const clientCompany = text(draft.clientCompany, 180, "Company");
  const purchaseOrderNumber = text(draft.purchaseOrderNumber, 120, "Purchase order number");
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(purchaseOrderNumber)) {
    throw new Error("Purchase order number must be on one line.");
  }
  const clientAddress = String(draft.clientAddress ?? "").replace(/\r\n/gu, "\n").replace(/[ \t]+/gu, " ").trim();
  if (clientAddress.length > 400) throw new Error("Billing address must have at most 400 characters.");
  if (!dateOnly(draft.issueDate) || !dateOnly(draft.dueDate)) throw new Error("Enter a valid issue date and due date.");
  const datesChanged = draft.issueDate !== original?.issueDate || draft.dueDate !== original?.dueDate;
  if (datesChanged && draft.dueDate < draft.issueDate) throw new Error("The due date must be on or after the issue date.");
  const currency = invoiceCurrency(draft.currency, edit?.existingCurrency);
  const { amounts, subtotalMinor, taxRatePct, taxMinor, discountMinor, totalMinor } = calculateCharges(draft, original);
  const lineItems = amounts.map(({ quantity, unitPriceMinor }, index) => {
    const description = text(draft.lineItems[index].description, 180, `Line item ${index + 1} description`);
    if (!description) throw new Error(`Describe line item ${index + 1}.`);
    return { description, quantity, unitPriceMinor };
  });
  const notes = String(draft.notes ?? "").trim();
  if (notes.length > 800) throw new Error("Notes must have at most 800 characters.");
  const invoice = { clientName, clientEmail, clientCompany, clientAddress,
    ...(purchaseOrderNumber ? { purchaseOrderNumber } : {}),
    issueDate: draft.issueDate, dueDate: draft.dueDate, currency, lineItems, taxRatePct, discountMinor, notes };
  return { invoice, totals: { subtotalMinor, taxMinor, discountMinor, totalMinor } };
}

/** Build the canonical payload and preview using the invoice store's rounding order. */
export function buildInvoiceDraft(draft, { fixedProjectId } = {}) {
  const { invoice: fields, totals } = buildInvoiceFields(draft);
  const invoice = { status: "draft", source: "manual", ...fields };
  const links = [["clientContactId", draft.clientContactId, "client"], ["projectId", fixedProjectId ?? draft.projectId, "project"]];
  for (const [key, id, label] of links) {
    if (!id) continue;
    if (!UUID.test(id)) throw new Error(`Choose a valid saved ${label}.`);
    invoice[key] = id;
  }
  return { invoice, totals };
}

export function buildInvoiceEdit(draft, edit = {}) {
  const result = buildInvoiceFields(draft, edit);
  if (currencyLocked(edit) && result.invoice.currency !== edit.existingCurrency) {
    throw new Error("Keep the invoice currency while payments are matched.");
  }
  const matched = matchedAmount(edit);
  if (matched > 0 && result.totals.totalMinor < matched) {
    throw new Error("The invoice total must cover the matched payments.");
  }
  return result;
}

function chicagoDay(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  return ["year", "month", "day"].map(key => parts.find(part => part.type === key).value).join("-");
}

function initialDates(defaults) {
  const issueDate = dateOnly(defaults.issueDate) ? defaults.issueDate : chicagoDay(new Date());
  const dueDate = dateOnly(defaults.dueDate) ? defaults.dueDate
    : new Date(Date.parse(`${issueDate}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
  return { issueDate, dueDate };
}

function lineMarkup(item = {}) {
  const unitPrice = item.unitPrice ?? (Number.isSafeInteger(item.unitPriceMinor) ? (item.unitPriceMinor / 100).toFixed(2) : "");
  return `<div class="invoice-composer-line" data-invoice-line>
    <label><span>Description</span><input name="description" maxlength="180" value="${escape(item.description)}" required></label>
    <label><span>Quantity</span><input name="quantity" inputmode="decimal" value="${escape(item.quantity ?? "1")}" required></label>
    <label><span>Unit price</span><input name="unitPrice" inputmode="decimal" value="${escape(unitPrice)}" required></label>
    <div class="invoice-composer-line-total"><span>Amount</span><output data-invoice-line-total>—</output></div>
    <button type="button" class="btn btn-quiet" data-invoice-remove-line>Remove</button>
  </div>`;
}

function safeOptions(items, labelFor) {
  const byId = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item?.id !== "string" || !UUID.test(item.id)) continue;
    const label = labelFor(item);
    if (label) byId.set(item.id, { ...item, label });
  }
  return byId;
}

export function mountInvoiceComposer(root, {
  clients = [], projects = [], defaults = {}, fixedProjectId, saveDraft, isCurrent = () => true,
  onClose, onReload, edit, disabled = false, directoryStatus = "", documentReview = null, retryInvoice = null,
  originalImport = null,
} = {}) {
  const boundProjectId = edit ? undefined : fixedProjectId || undefined;
  const { issueDate, dueDate } = documentReview ? defaults : initialDates(defaults);
  const editRules = edit ? { ...edit, existingCurrency: defaults.currency, existingInvoice: defaults } : null;
  const invoiceNumber = edit?.number || defaults.number;
  const heading = originalImport ? "Review customer invoice" : documentReview ? "Review invoice from document"
    : edit ? (invoiceNumber ? `Edit draft · ${invoiceNumber}` : "Edit invoice draft") : "New invoice draft";
  const saveLabel = originalImport ? "Save draft and original" : edit ? "Save changes" : "Save invoice draft";
  const lockedCurrency = editRules && currencyLocked(editRules);
  const minimum = editRules ? matchedAmount(editRules) : 0;
  const matchedDescription = minimum > 0 && /^[A-Z]{3}$/u.test(defaults.currency)
    ? `${defaults.currency} ${(minimum / 100).toFixed(2)} in matched payments. The invoice total must cover this amount.`
    : "";
  root.innerHTML = `
    <section class="finance-panel invoice-composer" data-invoice-composer${edit ? " data-invoice-edit-mode" : ""}${documentReview ? ' data-invoice-document-review' : ''}${originalImport ? ' data-invoice-import-review' : ''} aria-label="${escape(heading)}">
      <header class="finance-panel-head"><h3 tabindex="-1">${escape(heading)}</h3>
        ${onClose ? '<button type="button" class="btn btn-quiet" data-invoice-close>Cancel</button>' : ""}
      </header>
      <form data-invoice-draft>
        ${originalImport ? `<p class="ws-note">Original file · ${escape(originalImport.fileName)}</p>` : ''}
        ${originalImport?.needsManualDetails
          ? '<p class="ws-note">Enter the invoice details from the original file.</p>'
          : documentReview ? '<p class="ws-note">Check the recipient, dates, currency and amounts against the original invoice.</p>' : ''}
        ${documentReview?.itemLimitReached ? `<p class="finance-notice">This draft can hold ${MAX_ITEMS} line items. Review the remaining items against the original invoice.</p>` : ''}
        <fieldset class="invoice-composer-inputs" data-invoice-fields>
          <p class="ws-note" data-invoice-directory-status hidden></p>
          ${edit ? `<dl class="invoice-composer-links">
            <div><dt>Linked client</dt><dd data-invoice-edit-client>${escape(edit.clientLabel || (defaults.clientContactId ? "Saved CRM contact" : "None"))}</dd></div>
            <div><dt>Linked project</dt><dd data-invoice-edit-project>${escape(edit.projectLabel || (defaults.projectId ? "Saved project" : "None"))}</dd></div>
          </dl>` : ""}
          <div class="invoice-composer-details">
            ${edit ? "" : `<label><span>Saved client</span><select name="clientContactId"><option value="">Enter a client manually</option></select></label>
            <label><span>Project</span><select name="projectId"${boundProjectId ? " disabled" : ""}><option value="${escape(boundProjectId)}">${boundProjectId ? "Saved project" : "No project"}</option></select></label>`}
            <label><span>Client name</span><input name="clientName" maxlength="160" value="${escape(defaults.clientName)}" required></label>
            <label><span>Company</span><input name="clientCompany" maxlength="180" value="${escape(defaults.clientCompany)}"></label>
            <label><span>Purchase order number</span><input name="purchaseOrderNumber" maxlength="120" value="${escape(defaults.purchaseOrderNumber)}" autocomplete="off"></label>
            <label><span>Client email</span><input ${edit ? 'type="text" inputmode="email"' : 'type="email"'} name="clientEmail" maxlength="160" value="${escape(defaults.clientEmail)}"></label>
            <label><span>Currency</span><input name="currency" value="${escape(documentReview ? defaults.currency : defaults.currency || "USD")}" maxlength="3" spellcheck="false" required${lockedCurrency ? ' readonly aria-describedby="invoice-composer-matched-note"' : ""}></label>
            ${originalImport ? `<label><span>Original invoice number (optional)</span><input name="originalInvoiceNumber" maxlength="90" value="${escape(defaults.originalInvoiceNumber)}"></label>` : ""}
            <label><span>${originalImport ? "Document issue date" : "Issue date"}</span><input type="date" name="issueDate" value="${escape(issueDate)}" required></label>
            <label><span>Due date</span><input type="date" name="dueDate" value="${escape(dueDate)}" required></label>
            ${originalImport ? `<label class="invoice-import-issued-choice">
              <input type="checkbox" name="alreadyIssued" data-invoice-import-already-issued>
              <span>Already issued</span>
            </label>
            <label data-invoice-import-issued-date hidden><span>Actual issue date (Chicago)</span>
              <input type="date" name="issuedOn" data-invoice-import-issued-on max="${invoiceIssuanceToday()}" required disabled>
            </label>` : ""}
            <label class="invoice-composer-wide"><span>Billing address</span><textarea name="clientAddress" maxlength="400" rows="2">${escape(defaults.clientAddress)}</textarea></label>
          </div>
          <fieldset class="invoice-composer-items">
            <legend>Line items</legend>
            <div class="invoice-composer-lines" data-invoice-lines></div>
            <button type="button" class="btn btn-quiet" data-invoice-add-line>Add line item</button>
          </fieldset>
          <div class="invoice-composer-details">
            <label><span>Tax rate (%)</span><input name="taxRatePct" inputmode="decimal" value="${escape(defaults.taxRatePct ?? "0")}"></label>
            <label><span>Discount amount</span><input name="discount" inputmode="decimal" value="${escape(defaults.discount ?? ((defaults.discountMinor ?? 0) / 100).toFixed(2))}"></label>
            <label class="invoice-composer-wide"><span>Notes</span><textarea name="notes" maxlength="800" rows="2">${escape(defaults.notes)}</textarea></label>
          </div>
        </fieldset>
        <dl class="invoice-composer-totals">
          <div><dt>Subtotal</dt><dd data-invoice-total="subtotalMinor">—</dd></div>
          <div><dt>Tax</dt><dd data-invoice-total="taxMinor">—</dd></div>
          <div><dt>Discount</dt><dd data-invoice-total="discountMinor">—</dd></div>
          <div><dt>Total</dt><dd data-invoice-total="totalMinor">—</dd></div>
        </dl>
        ${documentReview?.sourceTotalMinor != null ? '<p class="ws-note" data-invoice-document-total></p>' : ''}
        ${lockedCurrency ? `<p class="ws-note" id="invoice-composer-matched-note" data-invoice-edit-matched>${escape(matchedDescription)}${matchedDescription ? " " : ""}Matched payments lock the currency.</p>` : ""}
        <p class="ws-note" data-invoice-save-status role="status">${retryInvoice ? 'Retry the original draft to confirm its save.' : ''}</p>
        <p class="finance-notice" data-invoice-error role="alert" hidden></p>
        ${edit && onReload ? '<button type="button" class="btn" data-invoice-reload-draft hidden>Reload saved draft</button>' : ""}
        <button type="submit" class="btn btn-primary" data-invoice-save>${saveLabel}</button>
      </form>
    </section>`;

  const form = root.querySelector("[data-invoice-draft]");
  const fieldset = form.querySelector("[data-invoice-fields]");
  const lines = form.querySelector("[data-invoice-lines]");
  const add = form.querySelector("[data-invoice-add-line]");
  const submit = form.querySelector("[data-invoice-save]");
  const close = root.querySelector("[data-invoice-close]");
  const reload = form.querySelector("[data-invoice-reload-draft]");
  const status = form.querySelector("[data-invoice-save-status]");
  const alert = form.querySelector("[data-invoice-error]");
  const directory = form.querySelector("[data-invoice-directory-status]");
  const alreadyIssued = form.elements.alreadyIssued;
  const issuedOnField = form.elements.issuedOn;
  const clientFields = ["clientName", "clientEmail", "clientCompany"];
  const edited = new Set();
  let clientOptions = new Map(), projectOptions = new Map();
  let pendingClient = defaults.clientContactId || "", pendingProject = defaults.projectId || "";
  let disposed = false, busy = false, saved = false, reloadRequired = false;
  let retryPayload = retryInvoice ? { invoice: retryInvoice } : null;
  const active = () => !disposed && root.isConnected && isCurrent();
  const locked = () => disabled || busy || saved || reloadRequired || Boolean(retryPayload);
  const lineRows = () => [...lines.querySelectorAll("[data-invoice-line]")];

  function draft() {
    const formFields = ["clientContactId", "projectId", ...clientFields, "purchaseOrderNumber", "clientAddress", "issueDate", "dueDate", "currency", "taxRatePct", "discount", "notes"];
    return {
      ...Object.fromEntries(formFields.filter(name => form.elements[name]).map(name => [name, form.elements[name].value])),
      lineItems: lineRows().map(row => Object.fromEntries(["description", "quantity", "unitPrice"].map(name => (
        [name, row.querySelector(`input[name="${name}"]`).value]
      )))),
    };
  }

  function showError(message = "") {
    alert.textContent = message;
    alert.hidden = !message;
  }

  function syncControls() {
    fieldset.disabled = locked();
    form.setAttribute("aria-busy", String(busy));
    submit.disabled = disabled || busy || saved || reloadRequired;
    submit.hidden = reloadRequired && Boolean(reload);
    const issuedImport = retryPayload ? Boolean(retryPayload.issuedOn) : Boolean(alreadyIssued?.checked);
    if (issuedOnField) {
      issuedOnField.disabled = !issuedImport;
      issuedOnField.closest("label").hidden = !issuedImport;
      issuedOnField.max = invoiceIssuanceToday();
    }
    submit.textContent = issuedImport
      ? (busy ? "Saving issued invoice…" : retryPayload ? "Retry original import" : "Save issued invoice and original")
      : busy ? (edit ? "Saving changes…" : "Saving draft…")
        : retryPayload ? (edit ? "Retry original changes" : "Retry original draft") : saveLabel;
    if (close) close.disabled = busy || Boolean(retryPayload);
    if (reload) {
      reload.hidden = !reloadRequired;
      reload.disabled = busy || disabled;
      reload.textContent = busy ? "Reloading…" : "Reload saved draft";
    }
    const rows = lineRows();
    add.disabled = rows.length >= MAX_ITEMS;
    rows.forEach((row, index) => {
      const remove = row.querySelector("[data-invoice-remove-line]");
      remove.disabled = rows.length === 1;
      remove.setAttribute("aria-label", `Remove line item ${index + 1}`);
    });
  }

  function preview() {
    let currency, charges;
    try {
      const values = draft();
      currency = invoiceCurrency(values.currency, editRules?.existingCurrency);
      charges = calculateCharges(values, editRules?.existingInvoice);
    } catch { /* An unfinished amount stays blank in the preview. */ }
    const format = value => value === undefined ? "—" : new Intl.NumberFormat(undefined, {
      style: "currency", currency, ...(edit ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {}),
    }).format(value / 100);
    lineRows().forEach((row, index) => {
      row.querySelector("[data-invoice-line-total]").textContent = format(charges?.amounts[index]?.amountMinor);
    });
    for (const cell of form.querySelectorAll("[data-invoice-total]")) {
      cell.textContent = format(charges?.[cell.dataset.invoiceTotal]);
    }
    const detectedTotal = form.querySelector('[data-invoice-document-total]');
    if (detectedTotal) {
      const sourceCurrency = documentReview.defaults.currency;
      const total = new Intl.NumberFormat(undefined, { style: 'currency', currency: sourceCurrency, currencyDisplay: 'code' })
        .format(documentReview.sourceTotalMinor / 100);
      const differs = charges && (currency !== sourceCurrency || charges.totalMinor !== documentReview.sourceTotalMinor);
      detectedTotal.textContent = `Detected document total ${total}.${differs ? ' Check the currency and line items against the original.' : ''}`;
    }
  }

  function fillClient(client, explicit = false) {
    for (const [field, value] of Object.entries({ clientName: client.name, clientEmail: client.email, clientCompany: client.company })) {
      const input = form.elements[field];
      if (explicit || (!edited.has(field) && !input.value.trim())) input.value = value || "";
    }
  }

  function fillProject(project) {
    if (!project) return;
    const clientSelect = form.elements.clientContactId;
    const client = clientOptions.get(project.clientContactId);
    if (client && !clientSelect.value && !edited.has("clientContactId")) {
      clientSelect.value = client.id;
      fillClient(client);
    }
    if (!edited.has("clientName") && !form.elements.clientName.value.trim()) form.elements.clientName.value = project.customer || "";
  }

  function update(options = {}) {
    if (disposed) return;
    if ("disabled" in options) disabled = options.disabled === true;
    if ("directoryStatus" in options) {
      directory.textContent = options.directoryStatus || "";
      directory.hidden = !directory.textContent;
    }
    if (!edit && !busy && !retryPayload && !saved) {
      for (const [field, items, previous, labelFor] of [
        ["clientContactId", options.clients, clientOptions, item => [item.name, item.company !== item.name ? item.company : ""].filter(Boolean).join(" · ")],
        ["projectId", options.projects, projectOptions, item => item.title],
      ]) {
        if (items === undefined) continue;
        const select = form.elements[field];
        const bound = field === "projectId" && boundProjectId;
        const selected = bound || select.value;
        const next = safeOptions(items, labelFor);
        if (selected && !next.has(selected) && previous.has(selected)) next.set(selected, previous.get(selected));
        select.replaceChildren(select.options[0]);
        if (bound) {
          select.options[0].value = boundProjectId;
          select.options[0].textContent = next.get(boundProjectId)?.label || "Saved project";
          select.value = boundProjectId;
          projectOptions = next;
          continue;
        }
        for (const option of next.values()) {
          const node = root.ownerDocument.createElement("option");
          node.value = option.id;
          node.textContent = option.label;
          select.append(node);
        }
        select.value = selected;
        if (field === "clientContactId") clientOptions = next;
        else projectOptions = next;
      }
      if (clientOptions.has(pendingClient)) {
        form.elements.clientContactId.value = pendingClient;
        fillClient(clientOptions.get(pendingClient));
        pendingClient = "";
      }
      const initialProjectId = boundProjectId || pendingProject;
      if (projectOptions.has(initialProjectId)) {
        form.elements.projectId.value = initialProjectId;
        fillProject(projectOptions.get(initialProjectId));
        pendingProject = "";
      }
    }
    syncControls();
  }

  const initialItems = Array.isArray(defaults.lineItems) && defaults.lineItems.length ? defaults.lineItems.slice(0, MAX_ITEMS) : [{}];
  lines.innerHTML = initialItems.map(lineMarkup).join("");

  function onInput(event) {
    if (locked() || !active()) return;
    edited.add(event.target.name);
    if (issuedOnField && event.target === issuedOnField) issuedOnField.max = invoiceIssuanceToday();
    preview();
  }

  function onChange(event) {
    if (edit || locked() || !active()) return;
    if (alreadyIssued && event.target === alreadyIssued) {
      if (!alreadyIssued.checked) issuedOnField.value = "";
      showError();
      syncControls();
    }
    if (event.target.name === "clientContactId") {
      pendingClient = "";
      const client = clientOptions.get(event.target.value);
      if (client) fillClient(client, !originalImport);
    }
    if (!boundProjectId && event.target.name === "projectId") {
      pendingProject = "";
      fillProject(projectOptions.get(event.target.value));
    }
  }

  function onClick(event) {
    if (locked() || !active()) return;
    if (event.target.closest("[data-invoice-add-line]") && lineRows().length < MAX_ITEMS) {
      lines.insertAdjacentHTML("beforeend", lineMarkup());
      lines.lastElementChild.querySelector("input")?.focus();
    }
    const remove = event.target.closest("[data-invoice-remove-line]");
    if (remove && lineRows().length > 1) {
      const row = remove.closest("[data-invoice-line]");
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      next?.querySelector("input")?.focus();
    }
    syncControls();
    preview();
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (!active() || disabled || busy || saved || reloadRequired) return;
    showError("");
    let payload = retryPayload;
    try {
      if (!payload) {
        const values = draft();
        const linkedClient = projectOptions.get(boundProjectId ?? values.projectId)?.clientContactId;
        if (linkedClient && values.clientContactId && linkedClient !== values.clientContactId) {
          throw new Error(boundProjectId ? "Choose the saved client linked to this project." : "Choose the saved client linked to this project, or remove the project from the draft.");
        }
        const issuedOn = alreadyIssued?.checked ? issuedOnField.value : undefined;
        if (issuedOn !== undefined && !validInvoiceIssuedOn(issuedOn)) {
          throw new Error("Choose the actual issue date, through today in Chicago.");
        }
        const invoice = editRules ? buildInvoiceEdit(values, editRules).invoice : buildInvoiceDraft(values, { fixedProjectId: boundProjectId }).invoice;
        const printedNumber = form.elements.originalInvoiceNumber?.value.trim();
        const originalInvoiceNumber = normalizeInvoiceOriginalNumber(printedNumber) || undefined;
        if (printedNumber && !originalInvoiceNumber) throw new Error("Enter the original invoice number on one line, up to 90 characters.");
        payload = { invoice, issuedOn, originalInvoiceNumber };
      }
    } catch (error) {
      showError(error.message);
      return;
    }
    busy = true;
    status.textContent = payload.issuedOn ? "Saving issued invoice…" : edit ? "Saving changes…" : "Saving invoice draft…";
    syncControls();
    try {
      const result = await saveDraft(payload.invoice, { issuedOn: payload.issuedOn, originalInvoiceNumber: payload.originalInvoiceNumber });
      if (!active()) return;
      if (result?.ok !== true) throw Object.assign(new Error("The save result could not be verified."), { retryExact: true });
      retryPayload = null;
      saved = true;
      status.textContent = payload.issuedOn ? "Issued invoice saved." : edit ? "Invoice changes saved." : "Invoice draft saved.";
    } catch (error) {
      if (!active()) return;
      if (edit && error?.reloadRequired === true) {
        reloadRequired = true;
        retryPayload = null;
      } else if (error?.retryResolved === true) {
        retryPayload = null;
      } else if (retryPayload || error?.retryExact === true) {
        retryPayload = payload;
      }
      status.textContent = "";
      showError(retryPayload
        ? (retryPayload.issuedOn ? "The save result could not be verified. Retry the original import to check it."
          : edit ? "The save result could not be verified. Retry the original changes to check it."
            : "The save result could not be verified. Retry the original draft to check it.")
        : error?.message || (reloadRequired ? "This draft changed. Reload the saved draft." : "The invoice draft could not be saved."));
    } finally {
      busy = false;
      if (active()) {
        syncControls();
        if (reloadRequired) (reload || close)?.focus();
      }
    }
  }

  function onCancel() {
    if (active() && !busy && !retryPayload) onClose?.();
  }

  async function onReloadClick() {
    if (!active() || disabled || busy || !reloadRequired) return;
    busy = true;
    status.textContent = "Reloading saved draft…";
    syncControls();
    try {
      await onReload();
    } catch (error) {
      if (active()) showError(error?.message || "The saved draft could not be reloaded.");
    } finally {
      busy = false;
      if (active()) {
        status.textContent = "";
        syncControls();
        reload?.focus();
      }
    }
  }

  form.addEventListener("input", onInput);
  form.addEventListener("change", onChange);
  form.addEventListener("click", onClick);
  form.addEventListener("submit", onSubmit);
  close?.addEventListener("click", onCancel);
  reload?.addEventListener("click", onReloadClick);
  update({ clients, projects, directoryStatus });
  preview();

  return {
    draft,
    update,
    focus() {
      if (active()) root.querySelector("h3")?.focus();
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onChange);
      form.removeEventListener("click", onClick);
      form.removeEventListener("submit", onSubmit);
      close?.removeEventListener("click", onCancel);
      reload?.removeEventListener("click", onReloadClick);
      root.replaceChildren();
    },
  };
}
