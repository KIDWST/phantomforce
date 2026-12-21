import { FINANCE_CATEGORIES } from "./store.js?v=phantom-live-20261221-423";
import { validInvoiceIssuedOn } from "./invoice-issuance.js?v=phantom-live-20261221-423";
import { isProjectExpenseCategory } from "./finance-expense-link.js?v=phantom-live-20261221-423";

const categories = FINANCE_CATEGORIES.filter(category => !["Sales income", "Service income"].includes(category));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const currencyCode = /^[A-Z]{3}$/u;
const MAX_MINOR = 100_000_000_000;
const escape = value => String(value ?? "").replace(/[&<>"']/gu, char => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
));

function clean(value, limit, label) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (text.length > limit || /[\u0000-\u001f\u007f]/u.test(text)) throw new Error("Check the " + label + ".");
  return text;
}

export function expenseProjectChoices(data, tenant, projectId) {
  if (data?.ok !== true || data.tenant_id !== tenant || data.canManage !== true || !Array.isArray(data.records)) {
    throw new Error("Saved projects could not be verified.");
  }
  const records = projectId ? data.records.filter(record => record?.id === projectId) : data.records;
  if (projectId && (records.length > 1 || records.some(record => record.localDraft === true))) {
    throw new Error("The saved job could not be verified.");
  }
  const byId = new Map();
  for (const record of records) {
    if (record?.kind !== "project" || !uuid.test(record.id ?? "") ||
        (record.clientContactId != null && !uuid.test(record.clientContactId)) || record.ws !== tenant ||
        ["tenantId", "businessId"].some(key => record[key] !== undefined && record[key] !== tenant) ||
        typeof record.title !== "string" || !record.title.trim() || record.title.length > 180 ||
        !Number.isSafeInteger(record.version) || record.version < 1) continue;
    byId.set(record.id, {
      id: record.id, title: record.title,
      customer: typeof record.customer === "string" ? record.customer.slice(0, 180).trim() : "",
      ...(record.clientContactId ? { clientContactId: record.clientContactId } : {}),
    });
  }
  return [...byId.values()].sort((first, second) => first.title.localeCompare(second.title) || first.id.localeCompare(second.id));
}

export function expenseProjectView(row, tenant) {
  if (tenant !== "client-chicagoshots" || row?.tenantId !== tenant || row.amountMinor >= 0 ||
      !uuid.test(row.projectId ?? "") || typeof row.projectTitle !== "string" ||
      !row.projectTitle.trim() || row.projectTitle.length > 180) return null;
  return { id: row.projectId, title: row.projectTitle };
}

export function validateFinanceExpense(draft, today) {
  if (draft.pinnedProjectId && (draft.project_id !== draft.pinnedProjectId ||
      draft.projectsState !== "ready" || !draft.projects?.some(project => project.id === draft.pinnedProjectId))) {
    throw new Error("Verify the saved job before recording this expense.");
  }
  const entered = String(draft.amount ?? "").trim();
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/u.test(entered)) throw new Error("Enter an amount with up to two decimal places.");
  const [whole, fraction = ""] = entered.split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_MINOR) throw new Error("Enter a supported expense amount greater than zero.");
  if (!validInvoiceIssuedOn(draft.spent_on, today)) throw new Error("Choose a valid expense date through today in Chicago.");
  const description = clean(draft.description, 160, "description");
  if (!description) throw new Error("Enter what the expense was for.");
  const currency = String(draft.currency ?? "").toUpperCase().trim();
  if (!currencyCode.test(currency)) throw new Error("Use a three-letter currency code.");
  if (!categories.includes(draft.category)) throw new Error("Choose an expense category.");
  if (draft.project_id && !isProjectExpenseCategory(draft.category)) {
    throw new Error("Choose an expense category before linking a project.");
  }
  if (draft.project_id && !draft.projects?.some(project => project.id === draft.project_id)) {
    throw new Error("Choose a saved project in this business.");
  }
  const account = clean(draft.account, 120, "payment account");
  const receipt = clean(draft.receipt_reference, 200, "receipt reference");
  return {
    amount_minor: amount, spent_on: draft.spent_on, description, currency, category: draft.category,
    ...(account ? { account } : {}),
    ...(draft.project_id ? { project_id: draft.project_id } : {}),
    ...(receipt ? { receipt_reference: receipt } : {}),
  };
}

export function financeExpenseForm(draft, today, canWrite) {
  if (!draft) return "";
  const disabled = draft.busy || draft.attempt ? " disabled" : "";
  const file = draft.attachmentFile;
  const pinned = draft.pinnedProjectId;
  const pinnedJob = pinned && draft.projectsState === "ready"
    ? draft.projects?.find(project => project.id === pinned) : null;
  const canRetryProject = pinned && ["missing", "unavailable"].includes(draft.projectsState) && !draft.attempt;
  const pinnedProjectStatus = draft.projectsState === "loading" ? "Checking the saved job…"
    : draft.projectsState === "missing" ? "This job is no longer available."
      : "The saved job could not be verified.";
  const projectOptions = (draft.projects || []).map(project => {
    const label = project.customer ? project.title + " · " + project.customer : project.title;
    return '<option value="' + escape(project.id) + '"' + (draft.project_id === project.id ? " selected" : "") + ">" + escape(label) + "</option>";
  }).join("");
  const projectHelp = draft.projectsState === "loading" ? "Checking saved projects…" :
    draft.projectsState === "unavailable" ? "Saved projects are unavailable. You can still record the expense."
      : draft.projectsState === "ready" && !draft.projects?.length ? "No saved projects." : "";
  return `<form class="finance-expense" data-finance-expense-form data-preserve-workspace aria-labelledby="finance-expense-title" aria-busy="${draft.busy}" novalidate>
    <h4 id="finance-expense-title">Record expense</h4>
    ${pinned ? `<div class="finance-expense-job"><p class="ws-note">Job</p>
      ${pinnedJob ? `<strong data-finance-expense-pinned-project="${escape(pinnedJob.id)}">${escape(pinnedJob.title)}</strong>
        ${pinnedJob.customer ? `<p class="ws-note">${escape(pinnedJob.customer)}</p>` : ""}`
      : `<p role="status" class="ws-note" data-finance-expense-project-status>${pinnedProjectStatus}</p>`}
      ${canRetryProject ? '<button type="button" class="btn btn-quiet" data-act="finance-expense-retry-project">Retry job check</button>' : ""}
    </div>` : ""}
    <div class="finance-expense-fields">
      <label class="finance-expense-wide">Description<input name="description" type="text" maxlength="160" value="${escape(draft.description)}" placeholder="Camera rental, parking, contract editor" required${disabled}></label>
      <label>Amount paid<input name="amount" type="text" inputmode="decimal" maxlength="16" placeholder="0.00" value="${escape(draft.amount)}" required${disabled}></label>
      <label>Currency<input name="currency" type="text" maxlength="3" value="${escape(draft.currency)}" required${disabled}></label>
      <label>Spent on (Chicago)<input name="spent_on" type="date" value="${escape(draft.spent_on)}" max="${escape(today)}" required${disabled}></label>
      <label>Category<select name="category"${disabled}>${categories.map(category => `<option value="${escape(category)}"${draft.category === category ? " selected" : ""}>${escape(category)}</option>`).join("")}</select></label>
      <label>Payment account (optional)<input name="account" type="text" maxlength="120" value="${escape(draft.account)}"${disabled}></label>
      ${!pinned && draft.projectsState ? `<label>Project (optional)<select name="project_id"${disabled || (projectOptions ? "" : " disabled")} ${projectHelp ? 'aria-describedby="finance-expense-project-status"' : ""}><option value="">No project</option>${projectOptions}</select>${projectHelp ? `<span role="status" class="ws-note" id="finance-expense-project-status">${projectHelp}</span>` : ""}</label>` : ""}
      <label class="finance-expense-wide">Receipt reference (optional)<input name="receipt_reference" type="text" maxlength="200" value="${escape(draft.receipt_reference)}"${disabled}></label>
    </div>
    <div class="finance-receipt-file">
      <label class="finance-expense-file-pick"><span>Receipt file (optional)</span>
        <input name="receipt_attachment" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" aria-describedby="finance-expense-file-help"${disabled}>
        <span class="btn" aria-hidden="true">${file ? "Replace file" : "Choose file"}</span>
      </label>
      <p class="ws-note" id="finance-expense-file-help">PDF, JPEG, PNG or WebP, up to 5 MiB.</p>
      ${file || draft.fileError ? `<div class="finance-receipt-file-selection">
        ${file ? `<p class="ws-note">Selected file · ${escape(file.name)}</p>` : ""}
        <button type="button" class="btn btn-quiet" data-act="finance-expense-clear-file"${disabled}>Clear selection</button>
      </div>` : ""}
    </div>
    ${draft.error || draft.fileError ? `<p role="alert" data-finance-expense-error>${escape(draft.error || draft.fileError)}</p>` : ""}
    <div class="finance-toolbar finance-expense-actions">
      <button type="button" class="btn btn-quiet" data-act="finance-expense-cancel"${disabled}>Cancel</button>
      <button type="submit" class="btn btn-primary" data-finance-expense-save${!canWrite || draft.busy || draft.fileError || (pinned && !pinnedJob && !draft.attempt) ? " disabled" : ""}>${draft.busy ? "Saving…" : draft.attempt ? "Retry original expense" : "Save expense"}</button>
    </div>
  </form>`;
}
