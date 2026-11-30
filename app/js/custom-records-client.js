/* Workspace-record API client. It owns no durable/browser state and
   never interprets formulas, executes field content, or fetches field URLs. */
const PREFIX = "/api/business-workspaces/custom-records";
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024, MAX_VALUES_BYTES = 64 * 1024;
const FIELD_TYPES = new Set(["short_text", "long_text", "number", "currency", "percentage", "date", "datetime", "checkbox", "select", "multi_select", "email", "phone", "url", "file_reference", "user_reference", "organization_reference", "relationship", "status", "formula", "ai_summary", "calculated"]);
const fail = () => { throw Object.assign(new Error("The saved record response could not be verified. Refresh this workspace before continuing."), { code: "custom_records_response" }); };
const inputFailure = () => { throw Object.assign(new Error("Check the record fields and refresh its current version before saving."), { code: "custom_records_input" }); };
const changed = () => Object.assign(new Error("The workspace or sign-in changed. Reopen Records in the current workspace."), { name: "AbortError", code: "scope_changed" });
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function shape(value, keys, required = keys) { if (!plain(value) || Object.keys(value).some(key => !keys.includes(key)) || required.some(key => !Object.hasOwn(value, key))) fail(); return value; }
function text(value, max, min = 0, multiline = false) { if (typeof value !== "string" || value.trim().length < min || value.length > max || (multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) fail(); return value; }
function match(value, expression, max) { text(value, max, 1); if (!expression.test(value)) fail(); return value; }
const tenant = value => match(value, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u, 80);
const objectId = value => match(value, /^[a-z][a-z0-9_]{1,39}$/u, 40);
const fieldId = value => { const id = objectId(value); if (["constructor", "prototype"].includes(id)) fail(); return id; };
const recordId = value => match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u, 36);
const categoryId = value => match(value, /^[a-z][a-z0-9_-]{0,59}$/u, 60);
const digest = value => match(value, /^[a-f0-9]{64}$/u, 64);
const cursor = value => text(value, 4096, 1).trim() === value && !/\s/u.test(value) ? value : fail();
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min ? value : fail();
const bool = value => typeof value === "boolean" ? value : fail();
function instant(value) { text(value, 40, 20); const date = value.slice(0, 10), calendar = new Date(date + "T00:00:00Z"); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value) || !Number.isFinite(Date.parse(value)) || !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== date) fail(); return value; }
function array(value, max, parse) { if (!Array.isArray(value) || value.length > max) fail(); return value.map(parse); }
function unique(rows, getKey) { if (new Set(rows.map(getKey)).size !== rows.length) fail(); return rows; }
function values(value) {
  if (!plain(value) || Object.keys(value).length > 80) fail();
  const output = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    fieldId(key);
    if (entry === null || typeof entry === "boolean") output[key] = entry;
    else if (typeof entry === "number") { if (!Number.isFinite(entry) || Math.abs(entry) > 1e15) fail(); output[key] = entry; }
    else if (typeof entry === "string") output[key] = text(entry, 6000, 0, true);
    else if (Array.isArray(entry)) output[key] = unique(array(entry, 50, row => text(row, 6000, 1)), row => row);
    else fail();
  }
  if (new TextEncoder().encode(JSON.stringify(output)).byteLength > MAX_VALUES_BYTES) fail();
  return output;
}
function record(raw, expectedTenant, expectedObject) {
  shape(raw, ["id", "objectId", "tenantId", "version", "definitionDigest", "title", "values", "categoryId", "archived", "createdAt", "updatedAt", "updatedBy"]);
  const row = { id: recordId(raw.id), objectId: objectId(raw.objectId), tenantId: tenant(raw.tenantId), version: integer(raw.version, 1), definitionDigest: digest(raw.definitionDigest), title: text(raw.title, 180, 1), values: values(raw.values), categoryId: categoryId(raw.categoryId), archived: bool(raw.archived), createdAt: instant(raw.createdAt), updatedAt: instant(raw.updatedAt), updatedBy: text(raw.updatedBy, 180, 1) };
  if (row.tenantId !== expectedTenant || expectedObject && row.objectId !== expectedObject || Date.parse(row.updatedAt) < Date.parse(row.createdAt)) fail();
  return row;
}
function type(raw) {
  shape(raw, ["objectId", "singularLabel", "pluralLabel", "definitionDigest", "definitionState", "unsupportedFieldIds", "fields", "access"]);
  const fields = unique(array(raw.fields, 80, value => {
    shape(value, ["id", "label", "type", "required", "options", "readOnly"]);
    if (!FIELD_TYPES.has(value.type)) fail();
    return { id: fieldId(value.id), label: text(value.label, 40, 1), type: value.type, required: bool(value.required), options: unique(array(value.options, 50, row => text(row, 40, 1)), row => row), readOnly: bool(value.readOnly) };
  }), value => value.id);
  const unsupportedFieldIds = unique(array(raw.unsupportedFieldIds, 80, fieldId), value => value);
  if (!["ready", "read_only"].includes(raw.definitionState) || unsupportedFieldIds.some(id => !fields.some(field => field.id === id))) fail();
  shape(raw.access, ["view", "create", "edit", "archive"]);
  const access = Object.fromEntries(Object.entries(raw.access).map(([key, value]) => [key, bool(value)]));
  if (!access.view || raw.definitionState === "read_only" && (access.create || access.edit || access.archive)) fail();
  return { objectId: objectId(raw.objectId), singularLabel: text(raw.singularLabel, 40, 1), pluralLabel: text(raw.pluralLabel, 40, 1), definitionDigest: digest(raw.definitionDigest), definitionState: raw.definitionState, unsupportedFieldIds, fields, access };
}
function envelope(raw, expectedTenant, keys) { shape(raw, ["ok", "tenant_id", ...keys]); if (raw.ok !== true || raw.tenant_id !== expectedTenant) fail(); return raw; }
export function customRecordTypesView(raw, expectedTenant) {
  tenant(expectedTenant); envelope(raw, expectedTenant, ["configurationVersion", "types"]);
  const configurationVersion = integer(raw.configurationVersion), types = unique(array(raw.types, 50, type), row => row.objectId);
  if (configurationVersion === 0 && types.length) fail();
  return { configurationVersion, types };
}
export function customRecordPageView(raw, expectedTenant, expectedObject) {
  tenant(expectedTenant); objectId(expectedObject); envelope(raw, expectedTenant, ["objectId", "definitionDigest", "records", "page"]);
  if (raw.objectId !== expectedObject) fail(); shape(raw.page, ["nextCursor"]);
  const definitionDigest = digest(raw.definitionDigest), records = unique(array(raw.records, 50, row => record(row, expectedTenant, expectedObject)), row => row.id);
  if (records.some(row => row.definitionDigest !== definitionDigest)) fail();
  return { objectId: expectedObject, definitionDigest, records, page: { nextCursor: raw.page.nextCursor === null ? null : cursor(raw.page.nextCursor) } };
}
export function customRecordSummaryView(raw, expectedTenant) {
  tenant(expectedTenant); envelope(raw, expectedTenant, ["types", "recent", "updatedAt"]);
  const types = unique(array(raw.types, 50, value => { shape(value, ["objectId", "singularLabel", "pluralLabel", "total", "archived"]); const total = integer(value.total), archived = integer(value.archived); if (archived > total) fail(); return { objectId: objectId(value.objectId), singularLabel: text(value.singularLabel, 40, 1), pluralLabel: text(value.pluralLabel, 40, 1), total, archived }; }), row => row.objectId);
  const recent = unique(array(raw.recent, 20, row => record(row, expectedTenant)), row => row.id);
  if (recent.some(row => !types.some(type => type.objectId === row.objectId))) fail();
  return { types, recent, updatedAt: instant(raw.updatedAt) };
}
export function customRecordCategoriesView(raw, expectedTenant) {
  tenant(expectedTenant); envelope(raw, expectedTenant, ["categories"]);
  const categories = unique(array(raw.categories, 100, value => { shape(value, ["id", "name"]); return { id: categoryId(value.id), name: text(value.name, 120, 1) }; }), row => row.id);
  if (!categories.some(row => row.id === "general")) fail();
  return { categories };
}
async function jsonBody(response, controller) {
  const reader = response.body?.getReader?.(); if (!reader) fail();
  let length = 0; const chunks = [];
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; if (!(value instanceof Uint8Array) || (length += value.byteLength) > MAX_RESPONSE_BYTES) { controller.abort(); fail(); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let position = 0;
  for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return fail(); }
}
const messages = { 400: "Check the record fields and try again.", 401: "Sign in again to open workspace records.", 403: "Current workspace permission is required for this record action.", 404: "This record type or record is unavailable in this workspace.", 409: "This record or definition changed. Refresh before saving again.", 413: "This record exceeds the saved record size limit.", 429: "Please wait before trying Records again." };
export function createCustomRecordsClient({ getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {}, isActive = () => true }) {
  const tenantId = tenant(getTenant()), identity = () => JSON.stringify([getToken(), getSessionId(), getIdentity?.() ?? ""]), captured = identity(), requests = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && tenantId === getTenant() && identity() === captured;
  const checkScope = () => { if (!active()) invalidate(); };
  function destroy() { if (disposed) return; disposed = true; for (const controller of requests) controller.abort(); requests.clear(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", checkScope); }
  function invalidate() { if (disposed) return; destroy(); onInvalidate(); }
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", checkScope);
  async function request(path, method, body, parse) {
    if (!active()) { invalidate(); throw changed(); }
    const serialized = body === undefined ? undefined : JSON.stringify(body), token = getToken(), sessionId = getSessionId(), controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000); requests.add(controller);
    try {
      const response = await fetcher(PREFIX + path, { method, cache: "no-store", redirect: "error", signal: controller.signal, headers: { "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(serialized === undefined ? {} : { "Content-Type": "application/json" }) }, ...(serialized === undefined ? {} : { body: serialized }) });
      const payload = await jsonBody(response, controller);
      if (!active()) { invalidate(); throw changed(); }
      if (!response.ok || payload?.ok !== true) throw Object.assign(new Error(messages[response.status] || "Saved workspace records could not be verified. Retry without clearing your draft."), { status: response.status, code: "custom_records_request" });
      return parse(payload);
    } catch (error) {
      if (!active()) { invalidate(); throw changed(); }
      if (error?.name === "AbortError" || error instanceof TypeError) throw Object.assign(new Error("The request was interrupted. Saved records were not confirmed; retry the same change or refresh its status."), { code: "custom_records_interrupted" });
      throw error;
    } finally { clearTimeout(timeout); requests.delete(controller); }
  }
  const path = id => `/types/${encodeURIComponent(objectId(id))}/records`;
  function mutation(raw, creating) {
    try {
      shape(raw, creating ? ["expectedDefinitionDigest", "idempotencyKey", "title", "values", "categoryId"] : ["expectedDefinitionDigest", "expectedVersion", "title", "values", "categoryId", "archived"], creating ? ["expectedDefinitionDigest", "idempotencyKey", "title", "values"] : ["expectedDefinitionDigest", "expectedVersion"]);
      const result = { expectedDefinitionDigest: digest(raw.expectedDefinitionDigest) };
      if (creating) result.idempotencyKey = text(raw.idempotencyKey, 180, 8); else result.expectedVersion = integer(raw.expectedVersion, 1);
      if (Object.hasOwn(raw, "title")) result.title = text(raw.title, 180, 1);
      if (Object.hasOwn(raw, "values")) result.values = values(raw.values);
      if (Object.hasOwn(raw, "categoryId")) result.categoryId = categoryId(raw.categoryId);
      if (Object.hasOwn(raw, "archived")) result.archived = bool(raw.archived);
      if (!creating && Object.keys(result).length === 2) inputFailure();
      return result;
    } catch { return inputFailure(); }
  }
  function receipt(raw, id, expected, creating, expectedId) {
    envelope(raw, tenantId, creating ? ["objectId", "record", "created"] : ["objectId", "record"]); if (raw.objectId !== id) fail();
    const saved = record(raw.record, tenantId, id); if (saved.definitionDigest !== expected.expectedDefinitionDigest || expectedId && (saved.id !== expectedId || saved.version !== expected.expectedVersion + 1)) fail();
    if (creating) { bool(raw.created); if (raw.created && saved.version !== 1) fail(); return { record: saved, created: raw.created }; }
    return { record: saved };
  }
  return {
    active, destroy,
    types: () => request("/types", "GET", undefined, raw => customRecordTypesView(raw, tenantId)),
    categories: () => request("/categories", "GET", undefined, raw => customRecordCategoriesView(raw, tenantId)),
    summary: () => request("/summary", "GET", undefined, raw => customRecordSummaryView(raw, tenantId)),
    get(id, recordKey) { const base = path(id) + "/" + encodeURIComponent(recordId(recordKey)); return request(base, "GET", undefined, raw => { envelope(raw, tenantId, ["objectId", "record"]); if (raw.objectId !== id) fail(); const saved = record(raw.record, tenantId, id); if (saved.id !== recordKey) fail(); return { record: saved }; }); },
    list(id, options = {}) { const base = path(id); shape(options, ["cursor", "categoryId", "archived"], []); const query = new URLSearchParams({ limit: "50" }); if (options.cursor !== undefined) query.set("cursor", cursor(options.cursor)); if (options.categoryId !== undefined) query.set("categoryId", categoryId(options.categoryId)); if (options.archived !== undefined) query.set("archived", String(bool(options.archived))); return request(base + "?" + query, "GET", undefined, raw => customRecordPageView(raw, tenantId, id)); },
    create(id, raw) { const base = path(id), fields = mutation(raw, true); return request(base, "POST", fields, result => receipt(result, id, fields, true)); },
    update(id, record, raw) { const base = path(id) + "/" + encodeURIComponent(recordId(record)), fields = mutation(raw, false); return request(base, "PATCH", fields, result => receipt(result, id, fields, false, record)); },
  };
}
