import { createCustomRecordsClient } from "./custom-records-client.js?v=phantom-live-20261202-271";

const mounted = new WeakMap(); let mountSequence = 0;
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const clone = value => JSON.parse(JSON.stringify(value));
export const CUSTOM_RECORD_EDITABLE_TYPES = new Set(["short_text", "long_text", "number", "currency", "percentage", "date", "datetime", "checkbox", "select", "multi_select", "email", "phone", "url", "status"]);
const display = value => value === null || value === undefined || value === "" ? "—" : Array.isArray(value) ? value.join(", ") : typeof value === "boolean" ? value ? "Yes" : "No" : String(value);
const at = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString() : "Unavailable"; };
const fieldKey = field => "field_" + field.id;
function localDateTime(value) {
  const date = new Date(value); if (!value || !Number.isFinite(date.getTime())) return "";
  const n = (value, length = 2) => String(value).padStart(length, "0");
  return `${date.getFullYear()}-${n(date.getMonth() + 1)}-${n(date.getDate())}T${n(date.getHours())}:${n(date.getMinutes())}:${n(date.getSeconds())}.${n(date.getMilliseconds(), 3)}`;
}
function rawValues(type, values = {}) { return Object.fromEntries(type.fields.map(field => [field.id, field.type === "checkbox" ? values[field.id] === true : field.type === "multi_select" ? Array.isArray(values[field.id]) ? [...values[field.id]] : [] : field.type === "datetime" ? localDateTime(values[field.id]) : values[field.id] === null || values[field.id] === undefined ? "" : String(values[field.id])])); }
/** UI conversion only. The server validates against the current published type. */
export function customRecordEditableValues(type, raw, original = {}) {
  const values = {};
  for (const field of type.fields) {
    if (field.readOnly || !CUSTOM_RECORD_EDITABLE_TYPES.has(field.type)) continue;
    const value = raw[field.id]; let parsed;
    if (field.type === "checkbox") parsed = value === true;
    else if (field.type === "multi_select") {
      parsed = Array.isArray(value) ? [...value] : [];
      if (parsed.some(value => typeof value !== "string" || !field.options.includes(value)) || new Set(parsed).size !== parsed.length) throw Error(`Choose the published options for ${field.label}.`);
      if (!parsed.length && !field.required) continue;
    } else {
      const text = String(value ?? "").trim();
      if (!text) { if (field.required) throw Error(`${field.label} is required.`); continue; }
      if (["number", "currency", "percentage"].includes(field.type)) { parsed = Number(text); if (!Number.isFinite(parsed) || Math.abs(parsed) > 1e15) throw Error(`Enter a finite number for ${field.label}.`); }
      else if (field.type === "date") { const date = new Date(text + "T00:00:00.000Z"); if (!/^\d{4}-\d{2}-\d{2}$/u.test(text) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) throw Error(`Enter a calendar date for ${field.label}.`); parsed = text; }
      else if (field.type === "datetime") { const date = new Date(text); if (!Number.isFinite(date.getTime())) throw Error(`Enter a local date and time for ${field.label}.`); parsed = text === localDateTime(original[field.id]) ? original[field.id] : date.toISOString(); }
      else if (["select", "status"].includes(field.type)) { if (!field.options.includes(text)) throw Error(`Choose a published option for ${field.label}.`); parsed = text; }
      else if (field.type === "url") { let url; try { url = new URL(text); } catch { throw Error(`Enter an HTTP or HTTPS URL for ${field.label}.`); } if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || text.length > 2048) throw Error(`Enter an HTTP or HTTPS URL without sign-in details for ${field.label}.`); parsed = text; }
      else { const maximum = field.type === "long_text" ? 6000 : field.type === "email" ? 254 : field.type === "phone" ? 80 : 240; if (text.length > maximum) throw Error(`${field.label} exceeds its ${maximum}-character limit.`); parsed = text; }
    }
    if (field.required && (parsed === null || parsed === "" || Array.isArray(parsed) && !parsed.length)) throw Error(`${field.label} is required.`);
    values[field.id] = parsed;
  }
  return values;
}
function readOnlyReason(type) { return type.unsupportedFieldIds.length ? "This type includes unsupported fields. Formulas, linked records, uploads and AI fields are not evaluated here. Existing values remain available." : "Republish this definition in Workspace Studio before editing records. Older definitions need a verified schema identity."; }
function fieldMarkup(field, value, saved, busy) {
  const name = fieldKey(field), required = field.required && field.type !== "checkbox" ? "required" : "", disabled = busy ? "disabled" : "", label = esc(field.label), marker = field.required ? '<span aria-hidden="true">*</span>' : '<small>Optional</small>';
  if (field.readOnly || !CUSTOM_RECORD_EDITABLE_TYPES.has(field.type)) return `<div class="cr-field"><span>${label} <small>Read only</small></span><p class="cr-stored-value">${esc(display(saved))}</p></div>`;
  let control, help = "";
  if (field.type === "checkbox") control = `<label class="cr-checkbox"><input name="${name}" type="checkbox" ${value ? "checked" : ""} ${disabled}>${label}${marker}</label>`;
  else if (field.type === "long_text") control = `<textarea name="${name}" rows="4" maxlength="6000" ${required} ${disabled}>${esc(value)}</textarea>`;
  else if (["select", "status", "multi_select"].includes(field.type)) {
    const multiple = field.type === "multi_select";
    control = `<select name="${name}" ${multiple ? `multiple size="${Math.max(2, Math.min(5, field.options.length))}"` : ""} ${required} ${disabled}>${multiple ? "" : '<option value="">Choose…</option>'}${field.options.map(option => `<option value="${esc(option)}" ${(multiple ? Array.isArray(value) && value.includes(option) : value === option) ? "selected" : ""}>${esc(option)}</option>`).join("")}</select>`;
    if (!field.options.length) help = "No choices published. Add choices to this field in Workspace Studio.";
    else if (multiple) help = "Choose one or more published options.";
  } else {
    const inputType = ["number", "currency", "percentage"].includes(field.type) ? "number" : field.type === "phone" ? "tel" : field.type === "datetime" ? "datetime-local" : ["date", "email", "url"].includes(field.type) ? field.type : "text";
    const maximum = field.type === "url" ? 2048 : field.type === "email" ? 254 : field.type === "phone" ? 80 : 240;
    control = `<input name="${name}" type="${inputType}" value="${esc(value)}" ${inputType === "number" ? 'step="any" min="-1000000000000000" max="1000000000000000"' : inputType === "datetime-local" ? 'step="0.001"' : `maxlength="${maximum}"`} ${required} ${disabled}>`;
    if (field.type === "datetime") help = "Local date and time; saved as an ISO timestamp.";
    if (field.type === "currency") help = "Decimal amount. A currency unit is not inferred.";
    if (field.type === "percentage") help = "Recorded percentage value; no automatic conversion.";
    if (field.type === "url") help = "Saved as text. This workspace does not fetch the URL.";
  }
  if (field.type === "checkbox") return `<div class="cr-field">${control}</div>`;
  return `<label class="cr-field"><span>${label} ${marker}</span>${control}${help ? `<small>${esc(help)}</small>` : ""}</label>`;
}

export function renderCustomRecordsWorkspace(root, options) {
  mounted.get(root)?.destroy(false);
  const tenant = options.getTenant(), mountId = String(++mountSequence);
  let disposed = false, listSequence = 0, catalogSequence = 0, observer, controller, client;
  const state = { types: null, categories: null, summary: null, typeId: options.initialObjectId || "", records: null, nextCursor: null, cursor: null, previous: [], category: "", archived: false, busy: false, error: "", notice: "", categoryError: "", summaryError: "", editor: null };
  const ownsRoot = () => root.querySelector('[data-custom-records-workspace]')?.dataset.crMount === mountId;
  const active = () => !disposed && mounted.get(root) === controller && root.isConnected;
  const selected = () => state.types?.find(type => type.objectId === state.typeId);
  function destroy(clear = true) { if (disposed) return; disposed = true; listSequence++; catalogSequence++; observer?.disconnect(); client?.destroy(); if (clear && ownsRoot()) root.replaceChildren(); state.types = null; state.categories = null; state.records = null; state.summary = null; state.editor = null; }
  function invalidate() { destroy(); }
  client = createCustomRecordsClient({ ...options, onInvalidate: invalidate, isActive: active });
  controller = { refresh, destroy }; mounted.set(root, controller);
  function errorMessage(error) {
    if ([401, 403].includes(error.status)) { destroy(); if (root.isConnected) { const message = root.ownerDocument.createElement("p"); message.setAttribute("role", "alert"); message.textContent = "Current workspace permission is required. Reopen Records after checking access."; root.replaceChildren(message); } return false; }
    return active() && error?.name !== "AbortError";
  }
  function captureEditor() {
    const editor = state.editor, form = root.querySelector('[data-cr-editor]'); if (!editor || editor.busy || !form || form.dataset.editorId !== editor.key || form.elements.title?.disabled) return;
    const data = new FormData(form); editor.title = String(data.get("title") || ""); editor.categoryId = String(data.get("categoryId") || editor.categoryId);
    for (const field of editor.type.fields) if (!field.readOnly && CUSTOM_RECORD_EDITABLE_TYPES.has(field.type)) editor.raw[field.id] = field.type === "checkbox" ? data.has(fieldKey(field)) : field.type === "multi_select" ? data.getAll(fieldKey(field)).map(String) : String(data.get(fieldKey(field)) ?? "");
  }
  function editorMarkup() {
    const editor = state.editor; if (!editor) return "";
    const canEdit = editor.mode === "create" ? editor.type.access.create : editor.type.access.edit && !editor.record.archived;
    const fields = editor.type.fields.map(field => fieldMarkup(field, editor.raw[field.id], editor.record?.values[field.id], editor.busy || !canEdit)).join("");
    const categories = state.categories || [], savedCategory = !categories.some(category => category.id === editor.categoryId) ? `<option value="${esc(editor.categoryId)}" selected>Saved category (unavailable)</option>` : "";
    const current = editor.latest;
    return `<section class="cr-editor" aria-labelledby="cr-editor-title"><div class="cr-panel-heading"><div><p class="cr-kicker">${editor.mode === "create" ? "NEW RECORD" : editor.record.archived ? "ARCHIVED RECORD" : "SAVED RECORD"}</p><h2 id="cr-editor-title">${editor.mode === "create" ? `New ${esc(editor.type.singularLabel)}` : esc(editor.record.title)}</h2></div><button type="button" class="cr-button" data-cr-close ${editor.busy ? "disabled" : ""}>Close</button></div>
      ${editor.error ? `<p class="cr-error" role="alert">${esc(editor.error)}</p>` : ""}
      ${editor.conflict ? `<div class="cr-conflict"><p>Your draft is preserved. Review the latest saved version before retrying.</p><button type="button" class="cr-button" data-cr-review ${editor.busy ? "disabled" : ""}>Review latest saved version</button></div>` : ""}
      ${current ? `<section class="cr-latest" aria-label="Latest saved version"><b>Current saved version ${current.record?.version || ""}</b><p>${esc(current.record?.title || current.type.singularLabel)}</p>${current.record ? `<dl>${current.type.fields.map(field => `<div><dt>${esc(field.label)}</dt><dd>${esc(display(current.record.values[field.id]))}</dd></div>`).join("")}</dl>` : ""}<p>Keeping your draft will use this current version. Your edits stay in the form for review.</p><button type="button" class="cr-button" data-cr-rebase ${editor.busy || !(editor.mode === "create" ? current.type.access.create : current.type.access.edit) ? "disabled" : ""}>Keep my edits on latest version</button></section>` : ""}
      <form data-cr-editor data-editor-id="${editor.key}" data-preserve-workspace method="dialog" aria-busy="${editor.busy}"><div class="cr-fields"><label class="cr-field"><span>Record title <span aria-hidden="true">*</span></span><input name="title" maxlength="180" required value="${esc(editor.title)}" ${editor.busy || !canEdit ? "disabled" : ""}></label><label class="cr-field"><span>Workspace category</span><select name="categoryId" ${editor.busy || !canEdit || !state.categories ? "disabled" : ""}>${savedCategory}${categories.map(category => `<option value="${esc(category.id)}" ${editor.categoryId === category.id ? "selected" : ""}>${esc(category.name)}</option>`).join("")}</select></label>${fields}</div>
      ${editor.retained && Object.keys(editor.retained).length ? `<details class="cr-retained"><summary>Retained draft fields outside the current definition</summary><p>These values remain here for reference and will not be included in a save.</p><dl>${Object.entries(editor.retained).map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${esc(display(value))}</dd></div>`).join("")}</dl></details>` : ""}
      ${!canEdit ? '<p class="cr-muted">This record is read only for your current access.</p>' : ""}
      <div class="cr-editor-footer"><span class="cr-muted">${editor.record ? `Version ${editor.record.version} · Updated ${esc(at(editor.record.updatedAt))}` : "Manually recorded workspace data"}</span>${canEdit ? `<button type="submit" class="cr-button cr-primary" ${editor.busy || editor.conflict || !state.categories ? "disabled" : ""}>${editor.busy ? "Saving…" : "Save record"}</button>` : ""}</div></form>
      ${editor.record && editor.type.access.archive && editor.type.definitionState === "ready" ? `<button type="button" class="cr-button cr-archive" data-cr-archive ${editor.busy || editor.conflict ? "disabled" : ""}>${editor.record.archived ? "Restore record" : "Archive record"}</button>` : ""}
    </section>`;
  }
  function paint() {
    if (!active()) return; captureEditor();
    const focused = root.contains(document.activeElement) ? document.activeElement : null, name = focused?.name, start = focused?.selectionStart, end = focused?.selectionEnd;
    const type = selected(), count = state.summary?.types.find(row => row.objectId === state.typeId);
    root.innerHTML = `<div class="cr-workspace" data-custom-records-workspace data-cr-mount="${mountId}"><header class="cr-heading"><div><p class="cr-kicker">${esc(options.workspaceName || "THIS WORKSPACE")} · MANUAL BUSINESS RECORDS</p><h1>Records</h1><p>Use this workspace’s published record types, fields and categories.</p></div><button type="button" class="cr-button" data-cr-refresh ${state.busy || state.editor?.busy ? "disabled" : ""}>Refresh records</button></header>
      ${state.error ? `<p class="cr-error" role="alert">${esc(state.error)}</p>` : ""}${state.notice ? `<p class="cr-notice" role="status">${esc(state.notice)}</p>` : ""}${state.categoryError ? `<p class="cr-error">${esc(state.categoryError)}</p>` : ""}
      ${state.types === null ? `<section class="cr-empty"><h2>${state.busy ? "Loading workspace records…" : "Records unavailable"}</h2><p>Saved records have not been verified. Refresh to retry.</p></section>` : !state.types.length ? `<section class="cr-empty"><h2>No record types published</h2><p>Publish a record type in Workspace Studio to start using its fields here. No sample records have been created.</p>${options.onConfigure ? '<button type="button" class="cr-button cr-primary" data-cr-configure>Open Workspace Studio</button>' : ""}</section>` : `<div class="cr-toolbar"><label><span>Record type</span><select data-cr-type>${state.types.map(type => `<option value="${esc(type.objectId)}" ${type.objectId === state.typeId ? "selected" : ""}>${esc(type.pluralLabel)}</option>`).join("")}</select></label><label><span>Category</span><select data-cr-category><option value="">All categories</option>${(state.categories || []).map(category => `<option value="${esc(category.id)}" ${state.category === category.id ? "selected" : ""}>${esc(category.name)}</option>`).join("")}</select></label><label><span>Records shown</span><select data-cr-archived><option value="false" ${!state.archived ? "selected" : ""}>Active</option><option value="true" ${state.archived ? "selected" : ""}>Archived</option></select></label>${type?.access.create && type.definitionState === "ready" ? `<button type="button" class="cr-button cr-primary" data-cr-new ${state.editor || !state.categories ? "disabled" : ""}>New ${esc(type.singularLabel)}</button>` : ""}</div>
      ${state.category && options.onOpenCategory && state.categories?.some(category => category.id === state.category) ? '<button type="button" class="cr-button" data-cr-open-category>Open this category in Inbox</button>' : ""}
      ${type?.definitionState === "read_only" ? `<p class="cr-readonly" role="status">${esc(readOnlyReason(type))}${options.onConfigure ? ' <button type="button" class="cr-text-button" data-cr-configure>Open Workspace Studio</button>' : ""}</p>` : ""}
      <div class="cr-content ${state.editor ? "has-editor" : ""}"><section class="cr-list" aria-label="Saved records"><div class="cr-panel-heading"><div><h2>${esc(type?.pluralLabel || "Records")}</h2><p class="cr-muted">${count ? `${count.total - count.archived} active · ${count.archived} archived` : state.summaryError ? "Summary unavailable. Saved records below are shown separately." : "Saved records in the current filter"}</p></div></div>
      ${state.records === null ? `<p class="cr-muted" role="status">${state.busy ? "Loading saved records…" : "This record page could not be verified. Refresh before continuing."}</p>` : !state.records.length ? '<div class="cr-empty"><h3>No saved records in this filter</h3><p>Create a record or choose another category.</p></div>' : `<div class="cr-rows">${state.records.map(row => `<button type="button" class="cr-row" data-cr-record="${row.id}"><span><b>${esc(row.title)}</b><small>${esc(state.categories?.find(category => category.id === row.categoryId)?.name || "Saved category")} · ${esc(at(row.updatedAt))}</small></span><span aria-hidden="true">↗</span></button>`).join("")}</div>`}
      <div class="cr-pagination"><button type="button" class="cr-button" data-cr-prev ${!state.previous.length || state.busy ? "disabled" : ""}>Previous page</button><span class="cr-muted">${state.records ? `${state.records.length} on this page` : ""}</span><button type="button" class="cr-button" data-cr-next ${!state.nextCursor || state.busy ? "disabled" : ""}>Next page</button></div></section>${editorMarkup()}</div>`}</div>`;
    bind();
    if (name) { const control = [...root.querySelectorAll("[name]")].find(control => control.name === name && !control.disabled); if (control) { control.focus({ preventScroll: true }); try { control.setSelectionRange(start, end); } catch {} } }
  }
  async function loadPage({ reset = false } = {}) {
    const type = selected(); if (!type || !active()) return;
    const sequence = ++listSequence, selectedId = state.typeId, filters = { categoryId: state.category || undefined, archived: state.archived, cursor: reset ? undefined : state.cursor || undefined };
    if (reset) { state.cursor = null; state.previous = []; } state.busy = true; state.error = ""; paint();
    try { const page = await client.list(selectedId, filters); if (!active() || sequence !== listSequence || selectedId !== state.typeId) return; state.records = page.records; state.nextCursor = page.page.nextCursor; }
    catch (error) { if (!errorMessage(error) || sequence !== listSequence) return; state.error = error.message; state.records = null; state.nextCursor = null; }
    finally { if (active() && sequence === listSequence) { state.busy = false; paint(); } }
  }
  async function refresh() {
    if (!active() || state.editor?.busy) return; const sequence = ++catalogSequence; state.busy = true; state.error = ""; paint();
    const results = await Promise.allSettled([client.types(), client.categories(), client.summary()]); if (!active() || sequence !== catalogSequence) return;
    const denied = results.find(result => result.status === "rejected" && [401, 403].includes(result.reason?.status)); if (denied) { errorMessage(denied.reason); return; }
    if (results[0].status === "rejected") { state.busy = false; if (errorMessage(results[0].reason)) { state.error = results[0].reason.message; state.types = null; state.records = null; paint(); } return; }
    state.types = results[0].value.types;
    if (results[1].status === "fulfilled") { state.categories = results[1].value.categories; state.categoryError = ""; } else { state.categories = null; state.categoryError = "Workspace categories could not be verified. Refresh before saving records."; }
    if (results[2].status === "fulfilled") { state.summary = results[2].value; state.summaryError = ""; } else { state.summary = null; state.summaryError = "unavailable"; }
    if (!state.types.some(type => type.objectId === state.typeId)) { state.typeId = state.types[0]?.objectId || ""; state.records = null; }
    if (state.editor && !state.types.some(type => type.objectId === state.editor.type.objectId)) { state.editor = null; state.notice = "This record type is no longer available. Current workspace permissions were applied."; }
    if (state.editor && state.editor.type.definitionDigest !== selected()?.definitionDigest) { state.editor.conflict = true; state.editor.error = "The published definition changed. Your draft is preserved for review."; }
    state.busy = false; if (state.typeId) await loadPage({ reset: true }); else paint();
  }
  function openEditor(record) {
    if (state.editor) return; const type = selected(); if (!type) return;
    state.editor = { key: String(++mountSequence), mode: record ? "edit" : "create", type: clone(type), record: record ? clone(record) : null, title: record?.title || "", categoryId: record?.categoryId || "general", raw: rawValues(type, record?.values), error: "", conflict: false, latest: null, busy: false, idempotencyKey: (options.key || (() => crypto.randomUUID()))(), lastPayload: null, retained: {} };
    paint(); root.querySelector('[data-cr-editor] [name="title"]')?.focus();
  }
  async function save(archive) {
    const editor = state.editor; if (!editor || editor.busy || !active()) return; captureEditor();
    let fields;
    try {
      if (archive !== undefined) {
        if (!editor.record || !editor.type.access.archive || editor.conflict) return;
        if (!editor.record.archived && (editor.title.trim() !== editor.record.title || editor.categoryId !== editor.record.categoryId || JSON.stringify(customRecordEditableValues(editor.type, editor.raw, editor.record.values)) !== JSON.stringify(customRecordEditableValues(editor.type, rawValues(editor.type, editor.record.values), editor.record.values)))) throw Error("Save or close your edits before archiving this record.");
        fields = { expectedDefinitionDigest: editor.type.definitionDigest, expectedVersion: editor.record.version, archived: archive };
      }
      else {
        if (editor.conflict || !(editor.mode === "create" ? editor.type.access.create : editor.type.access.edit) || !state.categories) return;
        const title = editor.title.trim(); if (!title) throw Error("Add a record title.");
        const values = customRecordEditableValues(editor.type, editor.raw, editor.record?.values), categoryChanged = !editor.record || editor.categoryId !== editor.record.categoryId;
        if (categoryChanged && !state.categories.some(category => category.id === editor.categoryId)) throw Error("Choose an available workspace category.");
        if (editor.record && title === editor.record.title && !categoryChanged && JSON.stringify(values) === JSON.stringify(customRecordEditableValues(editor.type, rawValues(editor.type, editor.record.values), editor.record.values))) { state.notice = "No changes to save."; state.editor = null; paint(); return; }
        fields = { expectedDefinitionDigest: editor.type.definitionDigest, title, values, ...(categoryChanged ? { categoryId: editor.categoryId } : {}) };
        if (editor.mode === "create") { const content = JSON.stringify(fields); if (editor.lastPayload && editor.lastPayload !== content) editor.idempotencyKey = (options.key || (() => crypto.randomUUID()))(); editor.lastPayload = content; fields.idempotencyKey = editor.idempotencyKey; }
        else fields.expectedVersion = editor.record.version;
      }
    } catch (error) { editor.error = error.message; paint(); return; }
    editor.busy = true; editor.error = ""; paint();
    try { const result = editor.mode === "create" ? await client.create(editor.type.objectId, fields) : await client.update(editor.type.objectId, editor.record.id, fields); if (!active() || state.editor !== editor) return; state.editor = null; state.notice = archive === true ? "Record archived. Its values are preserved." : archive === false ? "Record restored." : result.created === false ? "The existing saved record was confirmed." : "Record saved in this workspace."; await refresh(); }
    catch (error) { if (!errorMessage(error) || state.editor !== editor) return; editor.error = error.message; editor.conflict = error.status === 409; }
    finally { if (active()) { if (state.editor === editor) editor.busy = false; paint(); } }
  }
  async function reviewLatest() {
    const editor = state.editor; if (!editor || editor.busy) return; captureEditor(); editor.busy = true; editor.error = ""; paint();
    try { const [catalog, saved] = await Promise.all([client.types(), editor.record ? client.get(editor.type.objectId, editor.record.id) : Promise.resolve(null)]); if (!active() || state.editor !== editor) return; const type = catalog.types.find(type => type.objectId === editor.type.objectId); if (!type) throw Error("This record type is no longer available. Your draft is preserved."); editor.latest = { type, record: saved?.record || null }; }
    catch (error) { if (errorMessage(error) && state.editor === editor) editor.error = error.message; }
    finally { if (active() && state.editor === editor) { editor.busy = false; paint(); } }
  }
  function bind() {
    root.querySelector('[data-cr-refresh]')?.addEventListener("click", () => void refresh());
    root.querySelectorAll('[data-cr-configure]').forEach(button => button.addEventListener("click", () => options.onConfigure?.()));
    root.querySelector('[data-cr-open-category]')?.addEventListener("click", () => { if (!active()) return; if (state.editor) { state.notice = "Save or close this draft before opening its Inbox category."; paint(); return; } if (state.categories?.some(category => category.id === state.category)) options.onOpenCategory?.(state.category); });
    root.querySelector('[data-cr-new]')?.addEventListener("click", () => openEditor());
    root.querySelectorAll('[data-cr-record]').forEach(button => button.addEventListener("click", () => openEditor(state.records.find(record => record.id === button.dataset.crRecord))));
    root.querySelector('[data-cr-close]')?.addEventListener("click", () => { if (!state.editor?.busy) { state.editor = null; paint(); } });
    root.querySelector('[data-cr-editor]')?.addEventListener("input", captureEditor);
    root.querySelector('[data-cr-editor]')?.addEventListener("change", captureEditor);
    root.querySelector('[data-cr-editor]')?.addEventListener("submit", event => { event.preventDefault(); if (event.currentTarget.reportValidity()) void save(); });
    root.querySelector('[data-cr-archive]')?.addEventListener("click", () => void save(!state.editor.record.archived));
    root.querySelector('[data-cr-review]')?.addEventListener("click", () => void reviewLatest());
    root.querySelector('[data-cr-rebase]')?.addEventListener("click", () => {
      const editor = state.editor, latest = editor?.latest; if (!latest || editor.busy) return; captureEditor();
      for (const [id, value] of Object.entries(editor.raw)) if (!latest.type.fields.some(field => field.id === id && !field.readOnly && CUSTOM_RECORD_EDITABLE_TYPES.has(field.type))) editor.retained[id] = value;
      const newRaw = rawValues(latest.type, latest.record?.values); for (const field of latest.type.fields) if (Object.hasOwn(editor.raw, field.id) && editor.type.fields.some(old => old.id === field.id && old.type === field.type)) newRaw[field.id] = editor.raw[field.id];
      editor.raw = newRaw; editor.type = clone(latest.type); editor.record = latest.record ? clone(latest.record) : null; editor.latest = null; editor.conflict = false; editor.error = "Review your retained edits, then save against the current version."; editor.idempotencyKey = (options.key || (() => crypto.randomUUID()))(); editor.lastPayload = null; paint();
    });
    root.querySelector('[data-cr-type]')?.addEventListener("change", event => { if (state.editor) { state.notice = "Close this draft before choosing another record type."; paint(); return; } state.typeId = event.target.value; state.records = null; void loadPage({ reset: true }); });
    root.querySelector('[data-cr-category]')?.addEventListener("change", event => { state.category = event.target.value; state.records = null; void loadPage({ reset: true }); });
    root.querySelector('[data-cr-archived]')?.addEventListener("change", event => { state.archived = event.target.value === "true"; state.records = null; void loadPage({ reset: true }); });
    root.querySelector('[data-cr-next]')?.addEventListener("click", () => { if (!state.nextCursor || state.busy) return; state.previous.push(state.cursor); state.cursor = state.nextCursor; void loadPage(); });
    root.querySelector('[data-cr-prev]')?.addEventListener("click", () => { if (!state.previous.length || state.busy) return; state.cursor = state.previous.pop(); void loadPage(); });
  }
  paint(); observer = new MutationObserver(() => { if (!disposed && mounted.get(root) === controller && (!root.isConnected || !ownsRoot())) destroy(false); }); observer.observe(root.ownerDocument.body || root.parentNode || root, { childList: true, subtree: true });
  void refresh(); return controller;
}

const summaries = new WeakMap();
export function renderCustomRecordsSummary(root, options) {
  summaries.get(root)?.destroy(false);
  let disposed = false, client, observer, revision = 0;
  const mountId = String(++mountSequence), ownsRoot = () => root.querySelector('[data-custom-record-summary]')?.dataset.summaryMount === mountId;
  const active = () => !disposed && root.isConnected && summaries.get(root) === controller && (!options.isActive || options.isActive());
  function destroy(clear = true) { if (disposed) return; disposed = true; revision++; client?.destroy(); observer?.disconnect(); if (clear && ownsRoot()) root.replaceChildren(); }
  const controller = { refresh, destroy }; summaries.set(root, controller);
  client = createCustomRecordsClient({ ...options, isActive: active, onInvalidate: () => destroy() });
  function paint(types, loading = false, unavailable = false) {
    if (!active()) return;
    root.innerHTML = `<section class="business-panel" data-custom-record-summary data-summary-mount="${mountId}"><div class="business-panel-heading"><h2>Custom records</h2><button type="button" class="business-button business-button-small" data-cr-summary-open>Open Records →</button></div>${loading ? '<p class="business-muted" role="status">Loading authorized workspace record counts…</p>' : unavailable ? '<p class="business-alert" role="status">Custom record counts are unavailable. Open Records to retry; no values were substituted.</p>' : !types.length ? '<p class="business-muted">No custom record types are available to your current workspace role.</p>' : `<ul>${types.map(type => `<li><strong>${esc(type.pluralLabel)}</strong> — ${type.total - type.archived} active, ${type.archived} archived</li>`).join("")}</ul>`}</section>`;
    root.querySelector('[data-cr-summary-open]')?.addEventListener("click", () => { if (active()) options.onOpenRecords?.(); });
  }
  async function refresh() {
    if (!active()) return; const started = ++revision; paint([], true);
    try { const result = await client.summary(); if (active() && started === revision) paint(result.types); }
    catch (error) { if (active() && started === revision && error?.name !== "AbortError") paint([], false, true); }
  }
  paint([], true); observer = new MutationObserver(() => { if (!disposed && summaries.get(root) === controller && (!root.isConnected || !ownsRoot())) destroy(false); }); observer.observe(root.ownerDocument.body || root.parentNode || root, { childList: true, subtree: true });
  void refresh(); return controller;
}
