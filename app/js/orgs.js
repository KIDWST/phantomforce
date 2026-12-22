/* PhantomForce database-auth client.
   Talks to the real multi-tenant backend (PHANTOMFORCE_AUTH_PROVIDER=
   database): email/password login, current-user + entitlements, org
   switching, the server approval queue, and the approval-gated website
   publishing pipeline. Every capability here reflects a server truth —
   when the backend doesn't advertise database auth, none of these
   surfaces render and the app behaves exactly as before. */

import { ctx, session } from "./store.js?v=phantom-live-20261221-427";
import { accountErrorMessage, accountSignInResult } from "./account-errors.js?v=phantom-live-20261221-427";

export const isDatabaseSession = () => !!ctx.session?.database;
export const isCustomerOrgSession = () => !!(ctx.session?.database || ctx.session?.localCustomer);
export const activeOrgId = () => (isCustomerOrgSession() ? ctx.session.orgId || null : null);
export const activeOrgRole = () => (isCustomerOrgSession() ? ctx.session.orgRole || null : null);
export const canManageActiveOrg = () =>
  isCustomerOrgSession() && (ctx.session.isSuperAdmin || ["owner", "admin"].includes(ctx.session.orgRole || ""));

function authHeaders(extra = {}) {
  const token = typeof session?.token === "function" ? session.token() : "";
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function api(path, { method = "GET", body, signal, redirect, businessTenant, legacyCrmEnvelope = false } = {}) {
  const identity = ctx.session, token = session.token();
  const current = () => !businessTenant || (ctx.session === identity && activeOrgId() === businessTenant && session.token() === token);
  if (businessTenant !== undefined && (!businessTenant || !current())) return { status: 403, ok: false, json: { error: "workforce_scope_changed" } };
  const headers = authHeaders({ ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(businessTenant ? { "x-phantomforce-business": businessTenant, ...(identity?.sessionId ? { "x-phantomforce-session": identity.sessionId } : {}) } : {}) });
  const response = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    redirect,
  });
  const json = await response.json().catch(() => ({}));
  if (!current()) return { status: 403, ok: false, json: { error: "workforce_scope_changed" } };
  if (businessTenant && response.ok && (json.tenant_id !== undefined || !legacyCrmEnvelope) && json.tenant_id !== businessTenant) return { status: 502, ok: false, json: { error: "workforce_scope_mismatch" } };
  return { status: response.status, ok: response.ok, json };
}

async function accountApi(path, options, action) {
  try { return await api(path, options); }
  catch { throw new Error(accountErrorMessage(0, null, action)); }
}

export async function proposeWorkGraphAction(action, { idempotencyKey, correlationId, signal } = {}) {
  const tenantId = activeOrgId() || "";
  const { ok, status, json } = await api("/api/workforce/actions", {
    businessTenant: tenantId,
    method: "POST",
    signal,
    body: {
      tenant_id: tenantId,
      action,
      idempotency_key: String(idempotencyKey || "").trim(),
      correlation_id: String(correlationId || "").trim() || undefined,
    },
  });
  return ok ? { ok: true, ...json } : { ok: false, status, error: json?.error || "work_action_create_failed" };
}

export async function fetchWorkGraphAction(actionId) {
  const tenantId = activeOrgId() || "";
  const { ok, status, json } = await api(`/api/workforce/actions/${encodeURIComponent(actionId)}?tenant_id=${encodeURIComponent(tenantId)}`, { businessTenant: tenantId });
  return ok ? { ok: true, ...json } : { ok: false, status, error: json?.error || "work_action_read_failed" };
}

export async function fetchWorkGraphActions({ type = "", status = "", limit = 100 } = {}) {
  const tenantId = activeOrgId() || "";
  const query = new URLSearchParams({ tenant_id: tenantId, limit: String(Math.max(1, Math.min(200, Number(limit) || 100))) });
  if (type) query.set("type", String(type));
  if (status) query.set("status", String(status));
  const { ok, status: responseStatus, json } = await api(`/api/workforce/actions?${query.toString()}`, { businessTenant: tenantId });
  return ok ? { ok: true, ...json } : { ok: false, status: responseStatus, error: json?.error || "work_action_list_failed" };
}

let cachedAuthConfig = null;
export async function fetchAuthConfig({ refresh = false } = {}) {
  if (cachedAuthConfig && !refresh) return cachedAuthConfig;
  try {
    const { json } = await api("/sessions");
    cachedAuthConfig = json?.auth || null;
  } catch {
    cachedAuthConfig = null;
  }
  return cachedAuthConfig;
}

/* Maps the server's database session onto the local session shape the app
   already uses. Frontend role is presentation only — every real boundary
   is enforced server-side per request. */
function localSessionFromServer(payload) {
  const s = payload.session || {};
  const localCustomer = payload.authMode === "local-customer" || String(s.id || "").startsWith("local:");
  const managesOrg = s.isSuperAdmin || ["owner", "admin"].includes(s.orgRole || "");
  return {
    role: managesOrg ? "admin" : "employee",
    name: s.label || s.email || "Operator",
    label: s.label || "",
    ws: "phantomforce",
    sessionId: s.id,
    canManageAccess: !!s.canManageAccess,
    database: !localCustomer,
    localCustomer,
    email: s.email || "",
    username: s.username || "",
    orgId: s.orgId || null,
    orgRole: s.orgRole || null,
    workspaceProfile: s.workspaceProfile || null,
    memberships: s.memberships || [],
    isSuperAdmin: !!s.isSuperAdmin,
    token: payload.token,
  };
}

export async function databaseLogin(email, password) {
  const { ok, status, json } = await accountApi("/auth/login", { method: "POST", body: { email, password } }, "login");
  if (!ok) throw new Error(accountErrorMessage(status, json, "login"));
  const result = accountSignInResult(json);
  if (result.requires2fa) return result;
  const local = localSessionFromServer(result);
  session.set(local);
  ctx.session = { ...local, token: undefined };
  return ctx.session;
}

export async function databaseVerify2fa(challengeToken, code) {
  const { ok, status, json } = await accountApi("/auth/2fa/verify", { method: "POST", body: { challengeToken, code } }, "twoFactor");
  if (!ok) throw new Error(accountErrorMessage(status, json, "twoFactor"));
  const local = localSessionFromServer(accountSignInResult(json, { allowChallenge: false }));
  session.set(local);
  ctx.session = { ...local, token: undefined };
  return ctx.session;
}

export async function databaseForgotUsername(email) {
  const { ok, status, json } = await accountApi("/auth/forgot-username", { method: "POST", body: { email } }, "username");
  if (!ok) throw new Error(accountErrorMessage(status, json, "username"));
  return json;
}

export async function databaseForgotPassword(identifier) {
  const config = await fetchAuthConfig();
  const localCustomer = !config?.databaseAuthEnabled && config?.customerPasswordResetRequestEndpoint;
  const endpoint = localCustomer || "/auth/forgot-password";
  const body = localCustomer ? { email: identifier } : { identifier };
  const { ok, status, json } = await accountApi(endpoint, { method: "POST", body }, "passwordRequest");
  if (!ok) throw new Error(accountErrorMessage(status, json, "passwordRequest"));
  if (localCustomer && json?.resetToken) return { ...json, preview: { resetToken: json.resetToken } };
  return json;
}

export async function databaseResetPassword(token, password) {
  const config = await fetchAuthConfig();
  const localCustomer = !config?.databaseAuthEnabled && config?.customerPasswordResetCompleteEndpoint;
  const endpoint = localCustomer || "/auth/reset-password";
  const { ok, status, json } = await accountApi(endpoint, { method: "POST", body: { token, password } }, "passwordReset");
  if (!ok) throw new Error(accountErrorMessage(status, json, "passwordReset"));
  return json;
}

export async function databaseAcceptInvitation(token, payload = {}) {
  const { ok, status, json } = await accountApi("/auth/invitations/accept", {
    method: "POST",
    body: {
      token,
      name: String(payload.name || "").trim() || undefined,
      password: String(payload.password || "") || undefined,
    },
  }, "invitation");
  if (!ok) throw new Error(accountErrorMessage(status, json, "invitation"));
  return json;
}

export async function databaseStart2faSetup() {
  const { ok, status, json } = await accountApi("/auth/2fa/setup", { method: "POST", body: {} }, "security");
  if (!ok) throw new Error(accountErrorMessage(status, json, "security"));
  return json;
}

export async function databaseConfirm2fa(code) {
  const { ok, status, json } = await accountApi("/auth/2fa/confirm", { method: "POST", body: { code } }, "twoFactor");
  if (!ok) throw new Error(accountErrorMessage(status, json, "twoFactor"));
  return json;
}

export async function databaseRegenerate2faBackupCodes(code) {
  const { ok, status, json } = await accountApi("/auth/2fa/recovery-codes", { method: "POST", body: { code } }, "twoFactor");
  if (!ok) throw new Error(accountErrorMessage(status, json, "twoFactor"));
  return json;
}

export async function databaseDisable2fa(code) {
  const { ok, status, json } = await accountApi("/auth/2fa/disable", { method: "POST", body: { code } }, "twoFactor");
  if (!ok) throw new Error(accountErrorMessage(status, json, "twoFactor"));
  return json;
}

export async function databaseLogout() {
  try {
    await api("/auth/logout", { method: "POST", body: {}, signal: AbortSignal.timeout(10_000) });
  } catch { /* revocation is best-effort from the client; the server owns truth */ }
}

export async function fetchAuthMe() {
  const { ok, json } = await api("/auth/me");
  return ok ? json : null;
}

export async function fetchCustomerPlanPreview() {
  const { ok, json } = await api("/customer/plan-preview");
  return ok ? json : null;
}

export async function switchCustomerPlan(planKey) {
  /* The local-customer control is a deliberate plan simulator. Real database
     organizations must use verified Stripe Checkout; never self-assign a paid
     tier by calling the entitlement route. */
  const endpoint = ctx.session?.localCustomer ? "/customer/plan-preview" : null;
  if (!endpoint) return { ok: false, status: 409, error: "plan_change_requires_billing", available: [] };
  const { ok, status, json } = await api(endpoint, { method: "POST", body: { planKey } });
  return ok
    ? { ok: true, ...json }
    : { ok: false, status, error: json?.error || "plan_switch_failed", available: json?.available || [] };
}

export async function switchOrg(orgId) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let result;
  try {
    result = await api("/auth/switch-org", { method: "POST", body: { orgId }, signal: controller.signal });
  } catch {
    return { ok: false, error: "switch_unconfirmed" };
  } finally { clearTimeout(timeout); }
  const { ok, json } = result;
  if (!ok || !json?.session) return { ok: false, error: json?.error || "switch_failed" };
  /* refresh the local session mirror with the new active org */
  const current = ctx.session || {};
  const updated = {
    ...current,
    role: json.session.isSuperAdmin || ["owner", "admin"].includes(json.session.orgRole || "") ? "admin" : "employee",
    orgId: json.session.orgId || null,
    orgRole: json.session.orgRole || null,
    workspaceProfile: json.session.workspaceProfile || null,
    businessProfile: json.session.businessProfile || null,
    canManageAccess: !!json.session.canManageAccess,
    isSuperAdmin: !!json.session.isSuperAdmin,
    memberships: json.session.memberships || current.memberships || [],
  };
  session.set({ ...updated, token: undefined });
  ctx.session = updated;
  return { ok: true, session: updated };
}

export async function fetchEntitlementsSummary() {
  if (ctx.session?.localCustomer) return fetchCustomerPlanPreview();
  const orgId = activeOrgId();
  if (!orgId) return null;
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/entitlements`);
  return ok ? json : null;
}

export async function fetchStripeBillingSummary() {
  const orgId = activeOrgId();
  if (!orgId || !canManageActiveOrg()) return null;
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/billing/stripe`);
  return ok ? json?.billing || null : null;
}

export async function createStripeCheckout(planKey, interval = "month") {
  const orgId = activeOrgId();
  if (!orgId || !canManageActiveOrg()) return { ok: false, error: "owner_or_admin_required" };
  const { ok, status, json } = await api(`/orgs/${encodeURIComponent(orgId)}/billing/stripe/checkout-session`, {
    method: "POST",
    body: { planKey, interval },
  });
  return ok
    ? { ok: true, checkoutUrl: json?.checkoutUrl, sessionId: json?.sessionId }
    : { ok: false, status, error: json?.error || "stripe_checkout_failed", message: json?.message || "Checkout could not start." };
}

export async function createStripeBillingPortal() {
  const orgId = activeOrgId();
  if (!orgId || !canManageActiveOrg()) return { ok: false, error: "owner_or_admin_required" };
  const { ok, status, json } = await api(`/orgs/${encodeURIComponent(orgId)}/billing/stripe/portal`, { method: "POST", body: {} });
  return ok
    ? { ok: true, portalUrl: json?.portalUrl }
    : { ok: false, status, error: json?.error || "stripe_portal_failed", message: json?.message || "Billing portal could not start." };
}

let crmScopeEpoch = 0;
const crmRequests = new Set();
if (typeof window !== "undefined") for (const name of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(name, () => {
  crmScopeEpoch++;
  for (const controller of crmRequests) controller.abort();
  crmRequests.clear();
});
function crmIdentity() { return JSON.stringify([ctx.session, session.get?.(), session.token?.()]); }
export function captureOrgCrmScope(orgId = activeOrgId()) {
  if (!isDatabaseSession() || !orgId || orgId !== activeOrgId()) throw Object.assign(new Error("Open CRM in its original organization before saving."), { name: "AbortError", code: "CRM_SCOPE_CHANGED" });
  return Object.freeze({ orgId, epoch: crmScopeEpoch, identity: ctx.session, signature: crmIdentity() });
}
export function isOrgCrmScopeCurrent(scope) { return Boolean(scope && scope.epoch === crmScopeEpoch && scope.orgId === activeOrgId() && scope.identity === ctx.session && scope.signature === crmIdentity()); }
export function assertOrgCrmScope(scope) {
  if (!isOrgCrmScopeCurrent(scope)) throw Object.assign(new Error("The organization or sign-in changed. Reopen CRM before saving."), { name: "AbortError", code: "CRM_SCOPE_CHANGED" });
}
function crmApi(suffix, { scope = captureOrgCrmScope(), ...options } = {}) {
  return scopedCrmRequest("/orgs/" + encodeURIComponent(scope.orgId) + "/crm" + suffix, { ...options, scope, legacyCrmEnvelope: true });
}
async function scopedCrmRequest(path, { scope, method = "GET", body, timeoutMs = 30000, signal, redirect, legacyCrmEnvelope = false, includeErrorCode = false }) {
  assertOrgCrmScope(scope);
  const captured = body === undefined ? undefined : structuredClone(body), controller = new AbortController();
  crmRequests.add(controller); const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { ok, status, json } = await api(path, { businessTenant: scope.orgId, legacyCrmEnvelope, method, redirect, body: captured, signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal });
    assertOrgCrmScope(scope);
    if (!ok || json?.ok !== true) return { ok: false, status, uncertain: method !== "GET" && (status >= 500 || ok), ...(includeErrorCode && typeof json?.code === "string" ? { code: json.code } : {}), error: status === 401 ? "Sign in again before saving CRM changes." : status === 403 ? "Your current account cannot make this CRM change." : typeof json?.error === "string" ? json.error : "The CRM response could not be verified." };
    return { ...json, ok: true, status };
  } catch (error) {
    assertOrgCrmScope(scope);
    return { ok: false, status: 0, uncertain: method !== "GET", error: "CRM could not confirm this request. Check the saved contact before retrying." };
  } finally { clearTimeout(timer); crmRequests.delete(controller); }
}
function crmContactResult(result, scope, contactId = "") {
  if (!result.ok) return result;
  if (!result.contact || result.contact.ws !== scope.orgId || typeof result.contact.id !== "string" || !result.contact.id || contactId && result.contact.id !== contactId) return { ok: false, status: 502, uncertain: true, error: "CRM returned a different contact or organization. Reload before retrying." };
  return result;
}
export async function fetchOrgCrm(options = {}) {
  const scope = options.scope || captureOrgCrmScope();
  const result = await crmApi("", { ...options, scope });
  if (result.ok && (!Array.isArray(result.contacts) || result.contacts.some(contact => contact.ws !== scope.orgId))) return { ok: false, status: 502, error: "CRM returned contacts for a different organization." };
  return result;
}

export async function fetchClientBusinessHistory(contactId, options = {}) {
  if (typeof contactId !== "string" || !contactId) throw new Error("Select a saved client.");
  return crmApi(`/contacts/${encodeURIComponent(contactId)}/business-history`, options);
}

export async function logCompletedClientWork(contactId, attempt, { scope = captureOrgCrmScope(), signal } = {}) {
  assertOrgCrmScope(scope);
  if (scope.orgId !== "client-chicagoshots" || !canManageActiveOrg()) {
    return { ok: false, status: 403, error: "Owner or admin access is required to log completed work." };
  }
  const { title, completedOn, notes, requestId } = attempt;
  const result = await scopedCrmRequest("/api/business-workspaces/projects/completed", {
    scope, method: "POST", signal, redirect: "error",
    body: { tenant_id: scope.orgId, client_contact_id: contactId, title, completed_on: completedOn, notes, request_id: requestId },
  });
  if (!result.ok) return result;
  const record = result.record;
  if (!record || record.tenantId !== scope.orgId || record.businessId !== scope.orgId || record.ws !== scope.orgId ||
      record.kind !== "project" || record.status !== "complete" || record.clientContactId !== contactId ||
      record.completedOn !== completedOn || record.title !== title || record.notes !== notes || record.version !== 1 ||
      typeof record.id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/u.test(record.id) || typeof result.created !== "boolean") {
    return { ok: false, status: 502, uncertain: true, error: "The saved project could not be confirmed." };
  }
  return result;
}

export async function startClientProject(contactId, attempt, { scope = captureOrgCrmScope(), signal } = {}) {
  assertOrgCrmScope(scope);
  if (scope.orgId !== "client-chicagoshots" || !canManageActiveOrg()) {
    return { ok: false, status: 403, error: "Owner or admin access is required to start a project." };
  }
  const { title, dueOn = "", notes = "", requestId } = attempt;
  const result = await scopedCrmRequest("/api/business-workspaces/projects/start", {
    scope, method: "POST", signal, redirect: "error",
    body: { tenant_id: scope.orgId, client_contact_id: contactId, title, ...(dueOn ? { due_on: dueOn } : {}), notes, request_id: requestId },
  });
  if (!result.ok) return [408, 425, 429].includes(result.status) ? { ...result, uncertain: true } : result;
  const record = result.record;
  if (result.tenant_id !== scope.orgId || !record || record.tenantId !== scope.orgId ||
      record.businessId !== scope.orgId || record.ws !== scope.orgId || record.kind !== "project" ||
      record.status !== "briefing" || record.clientContactId !== contactId || record.completedOn !== undefined ||
      record.due !== dueOn || record.title !== title || record.notes !== notes || record.version !== 1 ||
      typeof record.id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/u.test(record.id) || typeof result.created !== "boolean") {
    return { ok: false, status: 502, uncertain: true, error: "The saved project could not be confirmed." };
  }
  return result;
}

export async function fetchOrgBrainPackage() {
  const orgId = activeOrgId();
  if (!orgId) return null;
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/brain-package`);
  return ok ? json : null;
}

export async function saveOrgCrmSettings(settings, options = {}) { return crmApi("/settings", { ...options, method: "POST", body: settings }); }

export async function createOrgCrmContact(contact, options = {}) {
  const scope = options.scope || captureOrgCrmScope();
  return crmContactResult(await crmApi("/contacts", { ...options, scope, method: "POST", body: contact }), scope);
}

export async function previewChicagoShotsCrmImport(rows, { scope = captureOrgCrmScope() } = {}) {
  assertOrgCrmScope(scope);
  if (scope.orgId !== "client-chicagoshots" || !canManageActiveOrg()) return { ok: false, status: 403 };
  const result = await scopedCrmRequest("/orgs/client-chicagoshots/crm/contacts/import/preview", { scope, method: "POST", redirect: "error", body: { rows } });
  if (!result.ok) return result;
  if (!/^[a-f0-9]{64}$/u.test(result.planId) || !Array.isArray(result.rows) || result.rows.length !== rows.length ||
      result.rows.some((row, index) => row?.name !== rows[index].name || row.organization !== rows[index].organization ||
        !["new", "existing", "duplicate"].includes(row.status))) return { ok: false, status: 502 };
  return result;
}

export async function applyChicagoShotsCrmImport(rows, preview, { scope = captureOrgCrmScope() } = {}) {
  assertOrgCrmScope(scope);
  if (scope.orgId !== "client-chicagoshots" || !canManageActiveOrg()) return { ok: false, status: 403 };
  const result = await scopedCrmRequest("/orgs/client-chicagoshots/crm/contacts/import/apply", { scope, method: "POST", redirect: "error", body: { rows, planId: preview.planId } });
  if (!result.ok) return result;
  const expected = preview.rows.filter((row) => row.status === "new").length;
  return result.created === expected && result.skipped === rows.length - expected ? result : { ok: false, status: 502, uncertain: true };
}

export async function createJobClient(contact, { signal, scope = captureOrgCrmScope() } = {}) {
  if (scope.orgId !== "client-chicagoshots") return { ok: false, status: 403, error: "Open the ChicagoShots job to add a client." };
  const result = await scopedCrmRequest("/orgs/client-chicagoshots/crm/contacts/job-client", {
    scope, signal, method: "POST", redirect: "error", body: contact, legacyCrmEnvelope: true, includeErrorCode: true,
  });
  if (!result.ok) return result;
  const checked = crmContactResult(result, scope);
  if (!checked.ok || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(checked.contact.id) ||
      checked.contact.name !== contact.name || checked.contact.organization !== contact.organization ||
      checked.contact.email !== contact.email || checked.contact.type !== "client" ||
      checked.contact.crmStage !== "Active Client" || typeof checked.replayed !== "boolean") {
    return { ok: false, status: 502, uncertain: true, error: "CRM returned a different client. Retry the original save." };
  }
  return checked;
}

export async function pullOrgCrmContacts(payload, options = {}) {
  const scope = options.scope || captureOrgCrmScope(), result = await crmApi("/pull", { ...options, scope, method: "POST", body: payload, timeoutMs: 120000 });
  if (result.ok && (!Array.isArray(result.contacts) || result.contacts.some(contact => contact.ws !== scope.orgId))) return { ok: false, status: 502, error: "CRM returned research for a different organization." };
  return result;
}

export async function updateOrgCrmContact(contactId, patch, options = {}) {
  const scope = options.scope || captureOrgCrmScope(), id = String(contactId);
  return crmContactResult(await crmApi(`/contacts/${encodeURIComponent(id)}`, { ...options, scope, method: "PATCH", body: patch }), scope, id);
}

export async function deleteOrgCrmContact(contactId, options = {}) { return crmApi(`/contacts/${encodeURIComponent(String(contactId))}`, { ...options, method: "DELETE" }); }

/* ---------------- server approval queue (agent runs) ---------------- */

export async function fetchServerApprovals() {
  const orgId = activeOrgId();
  if (!orgId) return [];
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/runs?state=awaiting_approval`);
  return ok ? json.runs || [] : [];
}

/* Organization audit receipts are owner/admin evidence, not dashboard
   decoration. Return an explicit result instead of collapsing an outage or
   permission failure into an empty array (which would look like a false zero). */
export async function fetchOrgAuditEvents() {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, status: 400, error: "no_active_org", events: [] };
  const { ok, status, json } = await api(`/orgs/${encodeURIComponent(orgId)}/audit`);
  return ok
    ? { ok: true, status, events: Array.isArray(json?.events) ? json.events : [] }
    : { ok: false, status, error: json?.error || "audit_history_unavailable", events: [] };
}

export async function fetchOrgRuns(limit = 10) {
  const orgId = activeOrgId();
  if (!orgId) return [];
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/runs`);
  return ok ? (json.runs || []).slice(0, limit) : [];
}

export async function decideServerRun(runId, approve, reason) {
  const path = `/phantom-ai/runs/${encodeURIComponent(runId)}/${approve ? "approve" : "reject"}`;
  const { ok, json } = await api(path, { method: "POST", body: approve ? {} : { reason: reason || undefined } });
  return ok ? { ok: true, run: json.run } : { ok: false, error: json?.error || "decision_failed" };
}

export async function fetchServerRun(runId) {
  const { ok, json } = await api(`/phantom-ai/runs/${encodeURIComponent(runId)}`);
  return ok ? json.run : null;
}

/* ---------------- server publishing pipeline ---------------- */

/* Registers a build from the local site record and requests an
   approval-gated publish. Returns the run so the UI can show REAL state. */
export async function requestServerPublish(site, { isCurrent = () => true } = {}) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const identity = ctx.session, token = session.token();
  const scope = () => JSON.stringify([ctx.session?.sessionId || '', ctx.session?.userId || '', ctx.session?.orgRole || '', ctx.session?.role || '']);
  const capturedScope = scope();
  const current = () => ctx.session === identity && activeOrgId() === orgId && session.token() === token && scope() === capturedScope && isCurrent();
  const changed = () => ({ ok: false, error: 'site_publish_scope_changed' });
  if (!current()) return changed();
  const snapshot = {
    ...(site.serverSiteId ? { siteId: site.serverSiteId } : {}),
    title: site.title,
    sections: site.sections?.length ? site.sections : ["Hero", "Contact"],
    design: {
      brand: site.design?.brand || undefined,
      headline: site.design?.headline || undefined,
      subhead: site.design?.subhead || undefined,
      offer: site.design?.offer || undefined,
      cta: site.design?.cta || undefined,
      theme: site.design?.theme || undefined,
      style: site.design?.style || undefined,
    },
    /* template/section copy travels with the build so the published page
       carries the real content, not just section names */
    copy: site.copy && typeof site.copy === "object"
      ? Object.fromEntries(Object.entries(site.copy)
          .filter(([key, value]) => typeof value === "string" && value.trim())
          .slice(0, 12)
          .map(([key, value]) => [String(key).slice(0, 60), String(value).slice(0, 4000)]))
      : undefined,
    products: (site.catalog || []).map((product) => ({
      id: product.id,
      name: product.name,
      price: Number(product.price || 0),
      cadence: ["monthly", "yearly"].includes(product.cadence) ? product.cadence : "one_time",
      type: product.type === "digital" ? "digital" : "physical",
      delivery_url: product.type === "digital" ? String(product.delivery_url || "").slice(0, 600) : "",
      delivery_note: product.type === "digital" ? String(product.delivery_note || "").slice(0, 500) : "",
      desc: product.desc || "",
      visible: product.visible !== false,
    })),
    store: {
      enabled: Boolean(site.store?.enabled || site.design?.storeEnabled),
      currency: site.store?.currency || "USD",
      checkoutMode: "test",
      paymentsConnected: false,
    },
  };
  if (!current()) return changed();
  const build = await api(`/orgs/${encodeURIComponent(orgId)}/sites/builds`, { method: "POST", body: snapshot, businessTenant: orgId, legacyCrmEnvelope: true });
  if (!current()) return changed();
  if (!build.ok) return { ok: false, error: build.json?.error || `build_failed_${build.status}`, detail: build.json };
  if (!build.json.validated) return { ok: false, error: "build_validation_failed", buildLog: build.json.buildLog };

  const publish = await api(
    `/orgs/${encodeURIComponent(orgId)}/sites/${encodeURIComponent(build.json.site.id)}/publish-request`,
    { method: "POST", body: { buildId: build.json.build.id }, businessTenant: orgId, legacyCrmEnvelope: true },
  );
  if (!current()) return changed();
  if (!publish.ok) return { ok: false, error: publish.json?.error || `publish_request_failed_${publish.status}`, detail: publish.json };
  return {
    ok: true,
    serverSiteId: build.json.site.id,
    buildId: build.json.build.id,
    buildVersion: build.json.build.version,
    run: publish.json.run,
  };
}

export async function fetchServerSites() {
  const orgId = activeOrgId();
  if (!orgId) return [];
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/sites`);
  return ok ? json.sites || [] : [];
}

export async function addServerSiteDomain(siteId, domain) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(
    `/orgs/${encodeURIComponent(orgId)}/sites/${encodeURIComponent(siteId)}/domains`,
    { method: "POST", body: { domain } },
  );
  return ok ? { ok: true, domain: json.domain } : { ok: false, error: json?.error || "domain_add_failed", detail: json };
}

export async function verifyServerSiteDomain(siteId, domainId) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(
    `/orgs/${encodeURIComponent(orgId)}/sites/${encodeURIComponent(siteId)}/domains/${encodeURIComponent(domainId)}/verify`,
    { method: "POST", body: {} },
  );
  return ok ? { ok: true, domain: json.domain, check: json.check } : { ok: false, error: json?.error || "domain_verify_failed", detail: json };
}

export async function rollbackServerSite(siteId) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(
    `/orgs/${encodeURIComponent(orgId)}/sites/${encodeURIComponent(siteId)}/rollback`,
    { method: "POST", body: {} },
  );
  return ok ? { ok: true, deployment: json.deployment } : { ok: false, error: json?.error || "site_rollback_failed", detail: json };
}

/* ---------------- Asset Cloud client ----------------
   The permanent org creative library. Fetches include the bearer token, so
   <img>/<video> must load bytes as blob URLs (assetBlobUrl) — the server
   requires Authorization on every asset route. */

export const assetsAvailable = () => isDatabaseSession() && !!activeOrgId();

export async function uploadAsset(dataUrl, name, opts = {}) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, status, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets`, {
    method: "POST",
    body: {
      data_url: dataUrl,
      name,
      title: opts.title,
      source: opts.source || "upload",
      folder_id: opts.folderId,
      tags: opts.tags,
      brand: opts.brand,
      on_duplicate: opts.onDuplicate,
      version_of: opts.versionOf,
    },
  });
  if (!ok) return { ok: false, error: json?.error || `upload_failed_${status}`, detail: json };
  return { ok: true, ...json };
}

export async function listAssets(query = {}) {
  const orgId = activeOrgId();
  if (!orgId) return { assets: [], next_cursor: null };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets?${params.toString()}`);
  return ok ? { assets: json.assets || [], next_cursor: json.next_cursor || null } : { assets: [], next_cursor: null };
}

export async function fetchAsset(assetId) {
  const orgId = activeOrgId();
  if (!orgId) return null;
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}`);
  return ok ? json : null;
}

export async function patchAsset(assetId, patch) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, status, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}`, { method: "POST", body: patch });
  return ok ? { ok: true, ...json } : { ok: false, error: json?.error || `patch_failed_${status}` };
}

export async function assetLifecycle(assetId, action) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}/lifecycle`, { method: "POST", body: { action } });
  return ok ? { ok: true, ...json } : { ok: false, error: json?.error };
}

export async function deleteAsset(assetId) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}`, { method: "DELETE" });
  return ok ? { ok: true, ...json } : { ok: false, error: json?.error };
}

export async function restoreAssetVersion(assetId, versionNumber) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false, error: "no_active_org" };
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}/versions/${versionNumber}/restore`, { method: "POST", body: {} });
  return ok ? { ok: true, ...json } : { ok: false, error: json?.error };
}

export async function recordAssetUsage(assetId, surface, refId, refLabel) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false };
  const { ok } = await api(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}/usage`, { method: "POST", body: { surface, ref_id: refId, ref_label: refLabel } });
  return { ok };
}

export async function listAssetFolders() {
  const orgId = activeOrgId();
  if (!orgId) return [];
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/asset-folders`);
  return ok ? json.folders || [] : [];
}

export async function createAssetFolder(name) {
  const orgId = activeOrgId();
  if (!orgId) return { ok: false };
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/asset-folders`, { method: "POST", body: { name } });
  return ok ? { ok: true, ...json } : { ok: false, error: json?.error };
}

export async function listAssetCollections() {
  const orgId = activeOrgId();
  if (!orgId) return [];
  const { ok, json } = await api(`/orgs/${encodeURIComponent(orgId)}/asset-collections`);
  return ok ? json.collections || [] : [];
}

/* Load asset bytes as an object URL for <img>/<video> — the server needs the
   bearer header, so plain src= can't be used. Callers must revokeObjectURL. */
const blobUrlCache = new Map();
export async function assetBlobUrl(assetId, variant = "thumbnail") {
  const orgId = activeOrgId();
  if (!orgId) return null;
  const cacheKey = `${orgId}:${assetId}:${variant}`;
  if (blobUrlCache.has(cacheKey)) return blobUrlCache.get(cacheKey);
  try {
    const res = await fetch(`/orgs/${encodeURIComponent(orgId)}/assets/${encodeURIComponent(assetId)}/${variant}`, { headers: authHeaders() });
    if (!res.ok) return null;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    blobUrlCache.set(cacheKey, url);
    return url;
  } catch {
    return null;
  }
}

export function clearAssetBlobCache() {
  for (const url of blobUrlCache.values()) URL.revokeObjectURL(url);
  blobUrlCache.clear();
}

/* Save a data URL straight into the library from any editor (Media Lab,
   photo editor, generated media). Returns the created asset or a clear
   unavailable state — callers treat it as best-effort. */
export async function saveToAssetCloud(dataUrl, name, opts = {}) {
  if (!assetsAvailable()) return { ok: false, error: "assets_unavailable" };
  return uploadAsset(dataUrl, name, { source: opts.source || "media-lab", tags: opts.tags, folderId: opts.folderId });
}

/* ---------------- local asset library ----------------
   Read-only desktop asset lane for editor-time assets such as the local
   Motionarray folder. This is intentionally separate from permanent org Asset
   Cloud storage: listing and previewing local assets must not upload or meter
   the whole folder. */

export async function localAssetStatus() {
  try {
    const { ok, json } = await api("/phantom-ai/local-assets/status");
    return ok ? json : { ok: false, count: 0 };
  } catch {
    return { ok: false, count: 0 };
  }
}

export async function listLocalAssets(query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  try {
    const { ok, json } = await api(`/phantom-ai/local-assets?${params.toString()}`);
    return ok ? json : { ok: false, assets: [], count: 0 };
  } catch {
    return { ok: false, assets: [], count: 0 };
  }
}

export async function refreshLocalAssets() {
  try {
    const { ok, json } = await api("/phantom-ai/local-assets/refresh", { method: "POST", body: {} });
    return ok ? json : { ok: false };
  } catch {
    return { ok: false };
  }
}

const localAssetBlobCache = new Map();
const localAssetThumbnailBlobCache = new Map();
export async function localAssetBlobUrl(assetId) {
  const key = String(assetId || "");
  if (!key) return null;
  if (localAssetBlobCache.has(key)) return localAssetBlobCache.get(key);
  try {
    const res = await fetch(`/phantom-ai/local-assets/${encodeURIComponent(key)}/file`, { headers: authHeaders() });
    if (!res.ok) return null;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    localAssetBlobCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}

export async function localAssetThumbnailBlobUrl(assetId) {
  const key = String(assetId || "");
  if (!key) return null;
  if (localAssetThumbnailBlobCache.has(key)) return localAssetThumbnailBlobCache.get(key);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(`/phantom-ai/local-assets/${encodeURIComponent(key)}/thumbnail`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`thumbnail_http_${res.status}`);
      const blob = await res.blob();
      if (!blob.size || !String(blob.type || "").startsWith("image/")) throw new Error("thumbnail_payload_invalid");
      const url = URL.createObjectURL(blob);
      localAssetThumbnailBlobCache.set(key, url);
      return url;
    } catch {
      if (!attempt) await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return null;
}

export function clearLocalAssetBlobCache() {
  for (const url of localAssetBlobCache.values()) URL.revokeObjectURL(url);
  for (const url of localAssetThumbnailBlobCache.values()) URL.revokeObjectURL(url);
  localAssetBlobCache.clear();
  localAssetThumbnailBlobCache.clear();
}
