import { expenseProjectLinkOptions as projectOptions } from "./finance-expense-link.js?v=phantom-live-20261221-430";

const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));
const contactId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const canEdit = invoice => invoice?.tenantId === "client-chicagoshots" &&
  ["draft", "sent", "paid"].includes(invoice.status) && Number.isFinite(Date.parse(invoice.updatedAt));

export function mountInvoiceProjectLink(root, { invoice, isCurrent, loadProjects, reloadInvoice, save, onClose, onLogCompletedWork, preferredProjectId = "" }) {
  const invoiceId = invoice.id;
  const current = () => !disposed && root.isConnected && isCurrent();
  let projects = [], projectsState = "loading", projectsRead = null, request = null, disposed = false;
  let attempt = null, mustRefresh = false, projectClientChanged = false, error = "";
  const selection = { search: "", projectId: invoice.projectId || "", choices: [] };

  const hasSameClient = project => !invoice.clientContactId || project.clientContactId === invoice.clientContactId;
  const currentProject = () => invoice.projectId ? projects.find(row => row.id === invoice.projectId) : null;
  const clientRepairProject = () => {
    const project = currentProject();
    return project && contactId.test(project.clientContactId || "") && project.clientContactId !== (invoice.clientContactId || "")
      ? project : null;
  };
  const fieldsLocked = () => Boolean(request || attempt || mustRefresh || !canEdit(invoice));
  const canLogCompletedWork = () => !invoice.projectId && !fieldsLocked() && projectsState === "ready" && typeof onLogCompletedWork === "function";
  const canSave = () => !request && canEdit(invoice) && !mustRefresh && !attempt?.repairClientLink && Boolean(attempt ||
    (projectsState === "ready" && selection.projectId !== invoice.projectId &&
      selection.choices.some(row => row.id === selection.projectId)));
  const canRepairClientLink = () => !request && canEdit(invoice) && !mustRefresh && Boolean(attempt?.repairClientLink ||
    (projectsState === "ready" && clientRepairProject()));

  function paint() {
    if (!current()) return;
    selection.choices = projects.filter(hasSameClient);
    const project = projects.find(row => row.id === invoice.projectId);
    const currentLabel = invoice.projectId ? "Current project · " + (project?.title || "Saved project") : "No project linked";
    const clientLabel = [...new Set([invoice.clientName, invoice.clientCompany].filter(Boolean))].join(" · ");
    const empty = invoice.clientContactId ? "No projects match this invoice’s saved client." : "No saved projects.";
    const repairProject = clientRepairProject();
    const repairingClient = Boolean(attempt?.repairClientLink);
    const status = projectsState === "loading" ? "Checking saved projects…"
      : projectsState === "unavailable" ? "Saved projects could not be loaded." : selection.choices.length ? "" : empty;
    const submitLabel = request && attempt && !attempt.repairClientLink ? "Saving…" : attempt && !attempt.repairClientLink ? "Retry original change" : "Save project link";
    const fields = fieldsLocked() || projectsState !== "ready";
    root.innerHTML = `<form class="finance-expense" data-finance-invoice-project-editor data-preserve-workspace
      aria-labelledby="finance-invoice-project-title" aria-busy="${Boolean(request) || projectsState === "loading"}">
      <h4 id="finance-invoice-project-title">${invoice.projectId ? "Change invoice project" : "Link invoice to a project"}</h4>
      <p class="ws-note">${escape(invoice.number)}${clientLabel ? " · " + escape(clientLabel) : ""}</p>
      <p class="ws-note">${escape(currentLabel)}</p>
      <div class="finance-expense-fields">
        <label>Find a project<input type="search" name="search" maxlength="120" value="${escape(selection.search)}" ${fields ? "disabled" : ""}></label>
        <label>Project<select name="projectId" ${fields ? "disabled" : ""}>${projectOptions(selection)}</select></label>
      </div>
      ${status ? `<p class="ws-note" role="status">${escape(status)}</p>` : ""}
      ${repairProject || repairingClient ? `<p class="ws-note" role="alert">This invoice’s CRM client does not match the CRM client on its linked project. Repairing the link keeps the billed name, amount, dates, and payment history unchanged.</p>
        <button type="button" class="btn" data-act="invoice-client-link-repair" ${canRepairClientLink() ? "" : "disabled"}>${request && repairingClient ? "Saving client link…" : repairingClient ? "Retry original repair" : "Repair client link"}</button>` : ""}
      ${error ? `<p data-finance-invoice-project-error role="alert">${escape(error)}</p>` : ""}
      <div class="finance-toolbar finance-expense-actions">
        <button type="button" class="btn btn-quiet" data-act="invoice-project-link-cancel" ${request || attempt ? "disabled" : ""}>Cancel</button>
        ${mustRefresh ? `<button type="button" class="btn" data-act="invoice-project-link-reload" ${request ? "disabled" : ""}>Refresh invoice</button>` : ""}
        ${projectsState === "unavailable" && !fieldsLocked() ? '<button type="button" class="btn" data-act="invoice-project-link-retry-projects">Retry projects</button>' : ""}
        ${invoice.projectId && !attempt ? `<button type="button" class="btn" data-act="invoice-project-link-remove" ${fieldsLocked() ? "disabled" : ""}>Remove project link</button>` : ""}
        ${onLogCompletedWork && !invoice.projectId && !attempt ? '<button type="button" class="btn" data-act="invoice-project-link-completed-work"' + (canLogCompletedWork() ? '' : ' disabled') + '>Log completed work</button>' : ""}
        <button type="submit" class="btn btn-primary" ${canSave() ? "" : "disabled"}>${submitLabel}</button>
      </div>
    </form>`;
  }

  function focus() {
    if (!current()) return;
    const selector = attempt?.repairClientLink ? '[data-act="invoice-client-link-repair"]' : attempt ? 'button[type="submit"]' : mustRefresh ? '[data-act="invoice-project-link-reload"]'
      : projectsState === "unavailable" ? '[data-act="invoice-project-link-retry-projects"]' : 'input[name="search"]';
    const next = root.querySelector(selector + ":not(:disabled)") || root.querySelector("button:not(:disabled)");
    next?.focus({ preventScroll: true });
  }

  async function readProjects() {
    if (!current() || projectsRead) return;
    const controller = new AbortController();
    projectsRead = controller;
    projectsState = "loading";
    paint();
    try {
      const rows = await loadProjects({ signal: controller.signal });
      if (current()) {
        projects = rows;
        projectsState = "ready";
        if (preferredProjectId) {
          if (projects.some(row => row.id === preferredProjectId && hasSameClient(row))) {
            selection.projectId = preferredProjectId;
          } else {
            error = "The saved job could not be verified for this invoice. Check the project before linking.";
          }
          preferredProjectId = "";
        }
        if (projectClientChanged) {
          projectClientChanged = false;
          error = "";
        }
      }
    } catch {
      if (current()) projectsState = "unavailable";
    } finally {
      if (projectsRead === controller) projectsRead = null;
      if (current()) {
        const active = root.ownerDocument.activeElement;
        paint();
        if (active === root.ownerDocument.body || !active?.isConnected) focus();
      }
    }
  }

  async function refreshInvoice() {
    if (!current() || request || attempt) return;
    const controller = new AbortController();
    request = controller;
    projectClientChanged = false;
    error = "";
    paint();
    try {
      const latest = await reloadInvoice({ signal: controller.signal });
      if (!current()) return;
      if (latest?.id !== invoiceId || latest.tenantId !== invoice.tenantId) throw new Error("The saved invoice could not be verified.");
      invoice = latest;
      selection.projectId = latest.projectId || "";
      selection.search = "";
      mustRefresh = false;
      error = canEdit(invoice) ? "" : "This saved invoice no longer has a project-link action.";
    } catch {
      if (!current()) return;
      error = "The saved invoice could not be refreshed. Try again.";
    } finally {
      if (request === controller) request = null;
      if (current()) {
        paint();
        focus();
        if (!mustRefresh && canEdit(invoice)) void readProjects();
      }
    }
  }

  async function write(projectId, repairClientLink = false) {
    if (!current() || request || !canEdit(invoice) || mustRefresh ||
        (attempt ? attempt.projectId !== projectId || Boolean(attempt.repairClientLink) !== repairClientLink
          : repairClientLink ? !canRepairClientLink() || projectId !== invoice.projectId
            : projectId === null ? !invoice.projectId : !canSave())) return;
    const wasRetry = Boolean(attempt);
    const targetProject = repairClientLink ? clientRepairProject() : null;
    if (repairClientLink && !targetProject && !wasRetry) return;
    attempt ||= Object.freeze({ projectId, ...(repairClientLink ? { clientContactId: targetProject.clientContactId, repairClientLink: true } : {}),
      expectedUpdatedAt: invoice.updatedAt, requestId: crypto.randomUUID() });
    const controller = new AbortController();
    request = controller;
    projectClientChanged = false;
    error = "";
    paint();
    try {
      await save({ ...attempt, signal: controller.signal });
      if (current()) onClose();
    } catch (cause) {
      if (!current()) return;
      if (cause.code === "INVOICE_PROJECT_LINK_CLIENT_CONFLICT") {
        attempt = null;
        projectClientChanged = true;
        projectsState = "unavailable";
        error = "The project’s client changed. Refresh saved projects before choosing another link.";
      } else if (cause.code === "INVOICE_PROJECT_LINK_REPAIR_NOT_APPLICABLE" || cause.code === "INVOICE_PROJECT_LINK_CLIENT_INACTIVE" ||
          cause.code === "INVOICE_PROJECT_LINK_CLIENT_NOT_FOUND") {
        attempt = null;
        mustRefresh = true;
        error = "The saved project or CRM client changed. Refresh the invoice before trying again.";
      } else if (cause.code === "INVOICE_PROJECT_LINK_UNAVAILABLE" && !wasRetry) {
        attempt = null;
        mustRefresh = true;
        error = "The saved records could not be verified. Refresh the invoice before trying again.";
      } else if (cause.status === 409 && cause.code !== "INVOICE_PROJECT_LINK_CAPACITY" || cause.status === 404) {
        attempt = null;
        mustRefresh = true;
        error = "The saved invoice or project changed. Refresh the invoice before trying again.";
      } else if (cause.status >= 400 && cause.status < 500 && ![408, 425, 429].includes(cause.status)) {
        attempt = null;
        error = cause.message || "The project link could not be changed.";
      } else {
        error = "The change could not be confirmed. Retry the original change.";
      }
    } finally {
      if (request === controller) request = null;
      if (current()) {
        paint();
        focus();
      }
    }
  }

  function updateSelection(event) {
    if (!current() || fieldsLocked() || projectsState !== "ready") return;
    const { name, value } = event.target;
    if (event.type === "input" && name === "search") {
      selection.search = value;
      root.querySelector('select[name="projectId"]').innerHTML = projectOptions(selection);
    } else if (event.type === "change" && name === "projectId") selection.projectId = value;
    root.querySelector('button[type="submit"]').disabled = !canSave();
  }

  function submit(event) {
    event.preventDefault();
    event.stopPropagation();
    if (canSave()) void write(attempt ? attempt.projectId : selection.projectId);
  }

  function act(event) {
    if (!current()) return;
    const button = event.target.closest("button[data-act]");
    if (!button || button.disabled) return;
    switch (button.dataset.act) {
      case "invoice-project-link-cancel": if (!request && !attempt) onClose(); break;
      case "invoice-project-link-completed-work":
        if (canLogCompletedWork() && !onLogCompletedWork()) {
          error = "Could not open completed work. Refresh the invoice and try again.";
          paint();
          root.querySelector('[data-act="invoice-project-link-completed-work"]')?.focus();
        }
        break;
      case "invoice-project-link-remove": void write(null); break;
      case "invoice-client-link-repair": {
        const project = clientRepairProject();
        if (project && canRepairClientLink()) void write(invoice.projectId, true);
        break;
      }
      case "invoice-project-link-reload": void refreshInvoice(); break;
      case "invoice-project-link-retry-projects": void readProjects(); break;
    }
    event.stopPropagation();
  }

  root.addEventListener("input", updateSelection);
  root.addEventListener("change", updateSelection);
  root.addEventListener("submit", submit);
  root.addEventListener("click", act);
  void readProjects();
  return {
    focus,
    destroy() {
      disposed = true;
      projectsRead?.abort();
      request?.abort();
      root.removeEventListener("input", updateSelection);
      root.removeEventListener("change", updateSelection);
      root.removeEventListener("submit", submit);
      root.removeEventListener("click", act);
      root.replaceChildren();
    },
  };
}
