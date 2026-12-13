const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const PROJECT_ID = /^[A-Za-z0-9_-]{1,120}$/u;

function dateOnly(value) {
  if (typeof value !== "string" || !DATE.test(value) || value.startsWith("0000")) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function openAccountingExportDialog({
  document, today, businessLabel, project, runExport, isCurrent = () => true, restoreFocus, onClose,
}) {
  if (!isCurrent()) return () => {};
  if (!dateOnly(today)) throw new Error("The current Accounting date is unavailable.");
  const projectId = project?.id;
  const projectTitle = typeof project?.title === "string" ? project.title.trim() : "";
  if (project != null && (typeof projectId !== "string" || !PROJECT_ID.test(projectId) || !projectTitle || projectTitle.length > 180)) {
    throw new Error("The saved job could not be verified.");
  }

  const dialog = document.createElement("dialog");
  dialog.className = "accounting-export-dialog";
  dialog.dataset.accountingExportDialog = "";
  dialog.setAttribute("aria-labelledby", "accounting-export-title");
  dialog.setAttribute("aria-describedby", projectId ? "accounting-export-job accounting-export-description" : "accounting-export-description");
  dialog.innerHTML = `
    <header>
      <p data-accounting-export-business></p>
      <h2 id="accounting-export-title"></h2>
      <p id="accounting-export-job" data-accounting-export-job hidden></p>
      <p id="accounting-export-description"></p>
    </header>
    <form data-accounting-export-form novalidate>
      ${projectId ? `
      <label class="accounting-export-range">Dates
        <select name="date-mode" aria-describedby="accounting-export-date-help">
          <option value="all">All saved dates</option>
          <option value="range">Date range</option>
        </select>
      </label>` : ""}
      <div class="accounting-export-dates">
        <label>From<input type="date" name="from" required aria-describedby="accounting-export-date-help" /></label>
        <label>Through<input type="date" name="through" required aria-describedby="accounting-export-date-help" /></label>
      </div>
      <p id="accounting-export-date-help">Includes both dates in Chicago time.</p>
      <p data-accounting-export-status role="status"></p>
      <p data-accounting-export-error role="alert"></p>
      <div class="accounting-export-actions">
        <button type="button" class="btn btn-quiet" data-accounting-export-cancel>Cancel</button>
        <button type="submit" class="btn btn-primary" data-accounting-export-submit>Download ZIP</button>
      </div>
    </form>`;

  const business = dialog.querySelector("[data-accounting-export-business]");
  business.textContent = businessLabel || "";
  business.hidden = !business.textContent;
  dialog.querySelector("#accounting-export-title").textContent = projectId ? "Export job records" : "Export Accounting";
  dialog.querySelector("#accounting-export-description").textContent = projectId
    ? "Download accounting CSVs, receipts, and original invoices for this job in one ZIP."
    : "Download Accounting CSVs and attached files in one ZIP.";
  const job = dialog.querySelector("[data-accounting-export-job]");
  job.textContent = projectTitle;
  job.hidden = !projectId;
  const form = dialog.querySelector("form");
  const dateMode = form.elements.namedItem("date-mode");
  const dates = form.querySelector(".accounting-export-dates");
  const dateHelp = form.querySelector("#accounting-export-date-help");
  const from = form.elements.namedItem("from");
  const through = form.elements.namedItem("through");
  const cancel = form.querySelector("[data-accounting-export-cancel]");
  const submit = form.querySelector("[data-accounting-export-submit]");
  const status = form.querySelector("[data-accounting-export-status]");
  const error = form.querySelector("[data-accounting-export-error]");
  from.value = `${today.slice(0, 7)}-01`;
  through.value = from.max = through.max = today;

  let closed = false;
  let completed = false;
  let attempt = null;

  function close({ restoreFocus: shouldRestore = true } = {}) {
    if (closed) return;
    closed = true;
    attempt?.abort();
    if (dialog.open) dialog.close();
    dialog.remove();
    try {
      if (shouldRestore && isCurrent()) restoreFocus?.();
    } finally {
      onClose?.();
    }
  }

  function clearError() {
    error.textContent = "";
    from.removeAttribute("aria-invalid");
    through.removeAttribute("aria-invalid");
  }

  function setError(message, invalid) {
    error.textContent = message;
    invalid?.setAttribute("aria-invalid", "true");
    invalid?.focus();
  }

  function syncDates() {
    const allDates = dateMode?.value === "all";
    dates.hidden = allDates;
    from.disabled = through.disabled = allDates || Boolean(attempt) || completed;
    dateHelp.textContent = allDates ? "Includes saved records through today in Chicago time." : "Includes both dates in Chicago time.";
  }

  function setBusy(busy) {
    submit.disabled = busy;
    if (dateMode) dateMode.disabled = busy;
    syncDates();
    submit.textContent = busy ? "Preparing ZIP…" : "Download ZIP";
    cancel.textContent = busy ? "Cancel export" : "Cancel";
  }

  syncDates();
  form.addEventListener("input", clearError);
  dateMode?.addEventListener("change", () => {
    clearError();
    syncDates();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (attempt || completed || closed || !isCurrent()) return;
    clearError();
    const allDates = dateMode?.value === "all";
    const first = allDates ? null : from.value;
    const last = allDates ? today : through.value;
    if (!allDates && (!dateOnly(first) || first > today)) {
      setError("Choose a start date through today.", from);
      return;
    }
    if (!allDates && (!dateOnly(last) || last > today || last < first)) {
      setError("Choose an end date from the start date through today.", through);
      return;
    }

    const controller = new AbortController();
    attempt = controller;
    const current = () => !closed && !controller.signal.aborted && isCurrent();
    setBusy(true);
    status.textContent = "Checking saved records…";
    cancel.focus();
    try {
      await runExport({
        from: first,
        through: last,
        ...(projectId ? { projectId, allDates } : {}),
        signal: controller.signal,
        onProgress(message) {
          if (current() && typeof message === "string" && message.trim()) status.textContent = message;
        },
      });
      if (!current()) return;
      completed = true;
      status.textContent = "ZIP download started.";
      cancel.textContent = "Done";
      submit.hidden = true;
      cancel.focus();
    } catch (failure) {
      if (!current()) return;
      status.textContent = "";
      setError(failure instanceof Error && failure.message ? failure.message : "The export could not be completed. Try again.");
    } finally {
      if (attempt === controller) attempt = null;
      if (current() && !completed) {
        setBusy(false);
        if (document.activeElement === cancel) submit.focus();
      }
      if (!closed && !isCurrent()) close({ restoreFocus: false });
    }
  });
  cancel.addEventListener("click", () => close());
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("close", () => close());
  document.body.append(dialog);
  try {
    dialog.showModal();
    (dateMode || from).focus({ preventScroll: true });
  } catch (failure) {
    close({ restoreFocus: false });
    throw failure;
  }
  return close;
}
