import { validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261218-410";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const nonProjectCategories = new Set(["transfer", "owner draw", "refund", "sales income", "service income"]);
const sourceTypes = new Set(["manual", "file_import", "provider_sync"]);
const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

export function projectLinkRevision(row) {
  const value = row?.projectLinkRevision;
  if (value == null) return null;
  return typeof value === "string" && uuid.test(value) ? value : undefined;
}

export function isProjectExpenseCategory(category) {
  return typeof category === "string" && Boolean(category.trim()) && !nonProjectCategories.has(category.trim().toLowerCase());
}

export function canEditExpenseProject(row, tenant) {
  return tenant === "client-chicagoshots" && row?.tenantId === tenant && Number.isSafeInteger(row.amountMinor) &&
    row.amountMinor < 0 && row.testMode === false && !row.voidedAt && !row.invoiceMatch && sourceTypes.has(row.source) &&
    typeof row.id === "string" && Boolean(row.id) && projectLinkRevision(row) !== undefined;
}

export function canLinkExpenseProject(row, tenant, today) {
  return canEditExpenseProject(row, tenant) && isProjectExpenseCategory(row.category) && validInvoiceIssuedOn(row.date, today);
}

export function expenseProjectLinkOptions(draft) {
  const terms = draft.search.toLocaleLowerCase().trim().split(/\s+/u).filter(Boolean);
  const options = draft.choices.filter(project => {
    const label = (project.title + " " + project.customer).toLocaleLowerCase();
    return project.id === draft.projectId || terms.every(word => label.includes(word));
  });
  return '<option value="">Choose a project</option>' + options.map(project => {
    const label = project.customer ? project.title + " · " + project.customer : project.title;
    return '<option value="' + escape(project.id) + '"' + (draft.projectId === project.id ? " selected" : "") + ">" + escape(label) + "</option>";
  }).join("");
}

export function canSaveExpenseProjectLink(draft) {
  if (draft.busy || draft.mustRefreshLedger) return false;
  if (draft.attempt) return true;
  return draft.projectsState === "ready" &&
    (draft.projectId !== draft.currentProject?.id || draft.clientLinkRepair === true) &&
    draft.choices.some(project => project.id === draft.projectId);
}

export function expenseProjectLinkMarkup(draft, canWrite) {
  if (!draft) return "";
  const fieldsDisabled = draft.busy || draft.attempt || draft.mustRefreshLedger || draft.projectsState !== "ready";
  const currentLabel = draft.currentProject ? "Current project · " + draft.currentProject.title : "No project linked";
  const repairingClient = draft.clientLinkRepair && draft.projectId === draft.currentProject?.id;
  const status = repairingClient
    ? "This expense points to a different CRM client than its project. Reapply the project link to reconcile it."
    : draft.projectsState === "loading" ? "Checking saved projects…" :
    draft.projectsState === "unavailable" ? "Saved projects could not be loaded." : !draft.choices.length ? "No saved projects." : "";
  return `<form class="finance-expense finance-expense-link-editor" data-finance-expense-link-editor data-preserve-workspace
    aria-labelledby="finance-expense-link-title" aria-busy="${draft.busy || draft.projectsState === "loading"}">
    <h4 id="finance-expense-link-title">${draft.currentProject ? "Change expense project" : "Link expense to a project"}</h4>
    <p class="ws-note">${escape(draft.description)} · ${escape(draft.amountLabel)} · ${escape(draft.dateLabel)}</p>
    <p class="ws-note">${escape(currentLabel)}</p>
    ${draft.canAssign ? `<div class="finance-expense-fields">
      <label>Find a project<input type="search" name="search" maxlength="120" value="${escape(draft.search)}" ${fieldsDisabled ? "disabled" : ""}></label>
      <label>Project<select name="projectId" ${fieldsDisabled ? "disabled" : ""}>${expenseProjectLinkOptions(draft)}</select></label>
    </div><p class="ws-note" role="${repairingClient ? "alert" : "status"}">${escape(status)}</p>` : ""}
    ${draft.error ? `<p data-finance-expense-link-error role="alert">${escape(draft.error)}</p>` : ""}
    <div class="finance-toolbar finance-expense-actions">
      <button type="button" class="btn btn-quiet" data-act="finance-expense-link-cancel" ${draft.busy || draft.attempt ? "disabled" : ""}>Cancel</button>
      ${draft.mustRefreshLedger ? `<button type="button" class="btn" data-act="finance-expense-link-reload" ${draft.busy ? "disabled" : ""}>Refresh expense</button>` : ""}
      ${!draft.attempt && draft.canAssign && draft.projectsState === "unavailable" ? `<button type="button" class="btn" data-act="finance-expense-link-retry-projects">Retry projects</button>` : ""}
      ${draft.currentProject && !draft.attempt ? `<button type="button" class="btn" data-act="finance-expense-link-remove" ${!canWrite || draft.busy || draft.mustRefreshLedger ? "disabled" : ""}>Remove project link</button>` : ""}
      ${draft.canAssign || draft.attempt ? `<button type="submit" class="btn btn-primary" ${canWrite && canSaveExpenseProjectLink(draft) ? "" : "disabled"}>${draft.busy ? "Saving…" : draft.attempt ? "Retry original change" : repairingClient ? "Repair client link" : "Save project link"}</button>` : ""}
    </div>
  </form>`;
}
