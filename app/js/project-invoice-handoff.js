const invoiceDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeZone: "UTC",
});

function draftDetails(draft) {
  const date = invoiceDate.format(new Date(`${draft.issueDate}T00:00:00Z`));
  const amount = new Intl.NumberFormat(undefined, {
    style: "currency", currency: draft.currency, currencyDisplay: "code",
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(draft.totalMinor / 100);
  return `${date} · ${amount}`;
}

export function renderProjectInvoiceHandoff(mount, { drafts, onOpen, onNew, onCancel }) {
  mount.innerHTML = `
    <section class="finance-panel invoice-composer" data-project-invoice-handoff aria-labelledby="project-invoice-handoff-title">
      <h3 id="project-invoice-handoff-title" tabindex="-1">Saved drafts for this project</h3>
      <form>
        <label><span>Invoice draft</span>
          <select data-project-invoice-select></select>
        </label>
        <p data-project-invoice-summary></p>
        <p class="finance-notice" role="status" data-project-invoice-status></p>
        <div class="finance-toolbar">
          <button type="submit" class="btn btn-primary" data-project-invoice-open-draft>Open saved draft</button>
          <button type="button" class="btn" data-project-invoice-new>New invoice for this project</button>
          <button type="button" class="btn btn-quiet" data-project-invoice-cancel>Cancel</button>
        </div>
      </form>
    </section>`;

  const heading = mount.querySelector("h3");
  const form = mount.querySelector("form");
  const select = mount.querySelector("[data-project-invoice-select]");
  const open = mount.querySelector("[data-project-invoice-open-draft]");
  const status = mount.querySelector("[data-project-invoice-status]");
  const current = () => form.isConnected && mount.contains(form);
  const summary = mount.querySelector("[data-project-invoice-summary]");
  const detailsById = new Map();

  if (drafts.length > 1) {
    const placeholder = mount.ownerDocument.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a saved draft";
    select.append(placeholder);
  }
  const options = mount.ownerDocument.createDocumentFragment();
  for (const draft of drafts) {
    const option = mount.ownerDocument.createElement("option");
    option.value = draft.id;
    const details = draftDetails(draft);
    detailsById.set(draft.id, details);
    option.textContent = draft.number + " · " + details;
    options.append(option);
  }
  select.append(options);
  function showSelection() {
    const details = detailsById.get(select.value);
    open.disabled = !details;
    summary.textContent = details || "";
    status.textContent = "";
  }

  showSelection();
  select.addEventListener("change", showSelection);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!current() || !detailsById.has(select.value)) return;
    if (!onOpen(select.value) && current()) {
      status.textContent = "This draft is no longer available here. Check the saved invoices below.";
    }
  });
  mount.querySelector("[data-project-invoice-new]").addEventListener("click", () => {
    if (current() && !onNew() && current()) {
      status.textContent = "Refresh saved invoices before starting a new draft.";
    }
  });
  mount.querySelector("[data-project-invoice-cancel]").addEventListener("click", () => {
    if (current()) onCancel();
  });
  heading.focus({ preventScroll: true });
}
