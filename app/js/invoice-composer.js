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

function invoiceCurrency(value) {
  const code = String(value ?? "").trim().toUpperCase();
  if (knownCurrencies.has(code)) {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency: code });
    if (formatter.resolvedOptions().maximumFractionDigits === 2) return code;
  }
  throw new Error("Enter a currency code that uses two decimal places, such as USD.");
}

function calculateCharges(draft) {
  if (!Array.isArray(draft.lineItems) || draft.lineItems.length < 1 || draft.lineItems.length > MAX_ITEMS) {
    throw new Error("Include between 1 and 100 line items.");
  }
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

/** Build the canonical payload and preview using the invoice store's rounding order. */
export function buildInvoiceDraft(draft) {
  const clientName = text(draft.clientName, 160, "Client name");
  if (!clientName) throw new Error("Enter the client name.");
  const clientEmail = text(draft.clientEmail, 160, "Client email");
  if (clientEmail && !/^[^\s@]+@[^.\s@][^\s@]*\.[^\s@]+$/u.test(clientEmail)) throw new Error("Enter a valid client email.");
  const clientCompany = text(draft.clientCompany, 180, "Company");
  const clientAddress = String(draft.clientAddress ?? "").replace(/\r\n/gu, "\n").replace(/[ \t]+/gu, " ").trim();
  if (clientAddress.length > 400) throw new Error("Billing address must have at most 400 characters.");
  if (!dateOnly(draft.issueDate) || !dateOnly(draft.dueDate)) throw new Error("Enter a valid issue date and due date.");
  if (draft.dueDate < draft.issueDate) throw new Error("The due date must be on or after the issue date.");
  const currency = invoiceCurrency(draft.currency);
  const { amounts, subtotalMinor, taxRatePct, taxMinor, discountMinor, totalMinor } = calculateCharges(draft);
  const lineItems = amounts.map(({ quantity, unitPriceMinor }, index) => {
    const description = text(draft.lineItems[index].description, 180, `Line item ${index + 1} description`);
    if (!description) throw new Error(`Describe line item ${index + 1}.`);
    return { description, quantity, unitPriceMinor };
  });
  const notes = String(draft.notes ?? "").trim();
  if (notes.length > 800) throw new Error("Notes must have at most 800 characters.");
  const invoice = { status: "draft", source: "manual", clientName, clientEmail, clientCompany, clientAddress,
    issueDate: draft.issueDate, dueDate: draft.dueDate, currency, lineItems, taxRatePct, discountMinor, notes };
  for (const [key, label] of [["clientContactId", "client"], ["projectId", "project"]]) {
    if (!draft[key]) continue;
    if (!UUID.test(draft[key])) throw new Error(`Choose a valid saved ${label}.`);
    invoice[key] = draft[key];
  }
  return { invoice, totals: { subtotalMinor, taxMinor, discountMinor, totalMinor } };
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
  clients = [], projects = [], defaults = {}, saveDraft, isCurrent = () => true,
  onClose, disabled = false, directoryStatus = "",
} = {}) {
  const { issueDate, dueDate } = initialDates(defaults);
  root.innerHTML = `
    <section class="finance-panel invoice-composer" data-invoice-composer aria-label="New invoice draft">
      <header class="finance-panel-head"><h3 tabindex="-1">New invoice draft</h3>
        ${onClose ? '<button type="button" class="btn btn-quiet" data-invoice-close>Cancel</button>' : ""}
      </header>
      <form data-invoice-draft>
        <fieldset class="invoice-composer-inputs" data-invoice-fields>
          <p class="ws-note" data-invoice-directory-status hidden></p>
          <div class="invoice-composer-details">
            <label><span>Saved client</span><select name="clientContactId"><option value="">Enter a client manually</option></select></label>
            <label><span>Project</span><select name="projectId"><option value="">No project</option></select></label>
            <label><span>Client name</span><input name="clientName" maxlength="160" value="${escape(defaults.clientName)}" required></label>
            <label><span>Company</span><input name="clientCompany" maxlength="180" value="${escape(defaults.clientCompany)}"></label>
            <label><span>Client email</span><input type="email" name="clientEmail" maxlength="160" value="${escape(defaults.clientEmail)}"></label>
            <label><span>Currency</span><input name="currency" value="${escape(defaults.currency || "USD")}" maxlength="3" spellcheck="false" required></label>
            <label><span>Issue date</span><input type="date" name="issueDate" value="${issueDate}" required></label>
            <label><span>Due date</span><input type="date" name="dueDate" value="${dueDate}" required></label>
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
        <p class="ws-note" data-invoice-save-status role="status"></p>
        <p class="finance-notice" data-invoice-error role="alert" hidden></p>
        <button type="submit" class="btn btn-primary" data-invoice-save>Save invoice draft</button>
      </form>
    </section>`;

  const form = root.querySelector("[data-invoice-draft]");
  const fieldset = form.querySelector("[data-invoice-fields]");
  const lines = form.querySelector("[data-invoice-lines]");
  const add = form.querySelector("[data-invoice-add-line]");
  const submit = form.querySelector("[data-invoice-save]");
  const close = root.querySelector("[data-invoice-close]");
  const status = form.querySelector("[data-invoice-save-status]");
  const alert = form.querySelector("[data-invoice-error]");
  const directory = form.querySelector("[data-invoice-directory-status]");
  const clientFields = ["clientName", "clientEmail", "clientCompany"];
  const edited = new Set();
  let clientOptions = new Map(), projectOptions = new Map();
  let pendingClient = defaults.clientContactId || "", pendingProject = defaults.projectId || "";
  let disposed = false, busy = false, saved = false, retryPayload = null;
  const active = () => !disposed && root.isConnected && isCurrent();
  const locked = () => disabled || busy || saved || Boolean(retryPayload);
  const lineRows = () => [...lines.querySelectorAll("[data-invoice-line]")];

  function draft() {
    const formFields = ["clientContactId", "projectId", ...clientFields, "clientAddress", "issueDate", "dueDate", "currency", "taxRatePct", "discount", "notes"];
    return {
      ...Object.fromEntries(formFields.map(name => [name, form.elements[name].value])),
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
    submit.disabled = disabled || busy || saved;
    submit.textContent = busy ? "Saving draft…" : retryPayload ? "Retry original draft" : "Save invoice draft";
    if (close) close.disabled = busy || Boolean(retryPayload);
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
      currency = invoiceCurrency(values.currency);
      charges = calculateCharges(values);
    } catch { /* An unfinished amount stays blank in the preview. */ }
    const format = value => value === undefined ? "—" : new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value / 100);
    lineRows().forEach((row, index) => {
      row.querySelector("[data-invoice-line-total]").textContent = format(charges?.amounts[index]?.amountMinor);
    });
    for (const cell of form.querySelectorAll("[data-invoice-total]")) {
      cell.textContent = format(charges?.[cell.dataset.invoiceTotal]);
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
    if (!busy && !retryPayload && !saved) {
      for (const [field, items, previous, labelFor] of [
        ["clientContactId", options.clients, clientOptions, item => [item.name, item.company !== item.name ? item.company : ""].filter(Boolean).join(" · ")],
        ["projectId", options.projects, projectOptions, item => item.title],
      ]) {
        if (items === undefined) continue;
        const select = form.elements[field];
        const selected = select.value;
        const next = safeOptions(items, labelFor);
        if (selected && !next.has(selected) && previous.has(selected)) next.set(selected, previous.get(selected));
        select.replaceChildren(select.options[0]);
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
      if (projectOptions.has(pendingProject)) {
        form.elements.projectId.value = pendingProject;
        fillProject(projectOptions.get(pendingProject));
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
    preview();
  }

  function onChange(event) {
    if (locked() || !active()) return;
    if (event.target.name === "clientContactId") {
      pendingClient = "";
      const client = clientOptions.get(event.target.value);
      if (client) fillClient(client, true);
    }
    if (event.target.name === "projectId") {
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
    if (!active() || disabled || busy || saved) return;
    showError("");
    let invoice;
    try {
      if (retryPayload) {
        invoice = retryPayload;
      } else {
        const values = draft();
        const linkedClient = projectOptions.get(values.projectId)?.clientContactId;
        if (linkedClient && values.clientContactId && linkedClient !== values.clientContactId) {
          throw new Error("Choose the saved client linked to this project, or remove the project from the draft.");
        }
        invoice = buildInvoiceDraft(values).invoice;
      }
    } catch (error) {
      showError(error.message);
      return;
    }
    busy = true;
    status.textContent = "Saving invoice draft…";
    syncControls();
    try {
      const result = await saveDraft(invoice);
      if (!active()) return;
      if (result?.ok !== true) throw Object.assign(new Error("The save result could not be verified."), { retryExact: true });
      retryPayload = null;
      saved = true;
      status.textContent = "Invoice draft saved.";
    } catch (error) {
      if (!active()) return;
      if (retryPayload || error?.retryExact === true) retryPayload = invoice;
      status.textContent = "";
      showError(retryPayload ? "The save result could not be verified. Retry the original draft to check it."
        : error?.message || "The invoice draft could not be saved.");
    } finally {
      busy = false;
      if (active()) syncControls();
    }
  }

  function onCancel() {
    if (active() && !busy && !retryPayload) onClose?.();
  }

  form.addEventListener("input", onInput);
  form.addEventListener("change", onChange);
  form.addEventListener("click", onClick);
  form.addEventListener("submit", onSubmit);
  close?.addEventListener("click", onCancel);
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
      root.replaceChildren();
    },
  };
}
