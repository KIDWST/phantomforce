/* PhantomForce — organization membership and workspace access.
 *
 * Person-first, not module-first: the owner/admin sees everyone in the
 * organization, sets each person's role, invites new people, and decides
 * which parts of PhantomForce each role can open. A dev shop can hire
 * employees with limited access or broad access; that decision belongs to
 * the organization owner, so every control here writes to the real org APIs
 * (database memberships + the published workspace configuration), never
 * to a local mock.
 */

import { currentTenantId, ctx, session, isAdmin, isOwnerOperator } from "./store.js?v=phantom-live-20261212-310";
import { canManageActiveOrg } from "./orgs.js?v=phantom-live-20261212-310";

/* Owner/admin only — legacy local-admin sessions (isAdmin/isOwnerOperator)
   and real database org sessions (canManageActiveOrg) both count. */
const canManageOrganization = () => isAdmin() || isOwnerOperator() || canManageActiveOrg();

const ROLES = [
  { id: "owner", label: "Owner", blurb: "Everything, including billing and this page." },
  { id: "admin", label: "Admin", blurb: "Full workspace control, manages people and modules." },
  { id: "manager", label: "Manager", blurb: "Runs day-to-day operations and approvals." },
  { id: "member", label: "Member", blurb: "Works inside the tools their role can open." },
  { id: "client", label: "Client", blurb: "Portal access only — sees what you publish to them." },
];
/* Membership roles the database accepts today (manager is a module-visibility
   role, not yet a membership role — shown in the matrix, not the dropdown). */
const MEMBERSHIP_ROLES = ["owner", "admin", "member", "client"];
/* Required modules (module-registry.ts required:true) — access, approvals,
   and recovery. Owner can't uncheck their own access to these from the
   matrix: it's how an owner finds their way back if they lock down
   everything else, and there's no recovery path if they lock themselves
   out of it too. */
const OWNER_LOCKED_MODULES = new Set(["dashboard", "approvals", "settings"]);

const initialState = () => ({
  loading: false,
  loaded: false,
  error: "",
  needsDatabase: false,
  org: null,
  members: [],
  invitations: [],
  invitationsKnown: false,
  invitationReceipt: null,
  invitationCopying: false,
  configVersion: 0,
  configVerified: false,
  canManageConfig: false,
  orgType: "business",
  modules: [],
  matrixDirty: false,
  message: "",
  busy: false,
});
const orgState = initialState();
let organizationLoadPromise = null;
let activeScope = null, dataEpoch = 0;
let invitationPanel = null, invitationObserver = null;
const requests = new Set(), panels = new Map();
function clearInvitationReceipt() {
  const targets = new Set([invitationPanel, ...panels.keys()]);
  invitationObserver?.disconnect(); invitationObserver = null; invitationPanel = null;
  orgState.invitationReceipt = null; orgState.invitationCopying = false;
  for (const el of targets) {
    if (!el) continue;
    const field = el.querySelector('[data-org-invite-link]'); if (field) field.value = '';
    el.querySelector('[data-org-invite-ready]')?.remove?.();
  }
}
const scopeChanged = () => Object.assign(new Error("The organization or sign-in changed. Reopen Organization settings."), { name: "AbortError", code: "ORG_SCOPE_CHANGED" });
function readScope() {
  const saved = session.get?.() ?? null, identity = ctx.session ?? null;
  const tenantId = currentTenantId(), token = session.token() || "", sessionId = identity?.sessionId || saved?.sessionId || "";
  return { tenantId, token, sessionId, database: identity?.database === true, key: JSON.stringify([tenantId, token, sessionId, saved, identity]) };
}
function clearScope(message = "Organization access changed. Reopen this panel for the selected workspace.") {
  clearInvitationReceipt();
  activeScope = null; organizationLoadPromise = null; dataEpoch++;
  for (const controller of requests) controller.abort(); requests.clear();
  Object.assign(orgState, initialState());
  for (const [el] of panels) if (el.isConnected) el.innerHTML = `<div class="set-section"><p class="set-note" role="status">${message}</p></div>`;
  panels.clear();
}
function currentScope() {
  const next = readScope();
  if (!activeScope || next.key !== activeScope.key) { clearScope(); activeScope = next; }
  return activeScope;
}
function current(scope) { return currentScope() === scope; }
function assertCurrent(scope) { if (!current(scope)) throw scopeChanged(); }
function knownManager() {
  return Boolean(orgState.org && canManageOrganization() && (["owner", "admin"].includes(orgState.org.role)
    || ctx.session?.database === true && ctx.session?.isSuperAdmin === true));
}
function knownConfigManager() {
  return orgState.configVerified && orgState.canManageConfig && canManageOrganization()
    && (!currentScope().database || knownManager());
}
function denyAccess(scope, error) {
  assertCurrent(scope);
  const message = error.status === 401 ? "Sign in through your native account to check organization access." : "Your current account cannot open this organization's people and access.";
  clearScope(message); activeScope = readScope();
  Object.assign(orgState, { loaded: true, needsDatabase: true, error: message });
}
if (typeof window !== "undefined") {
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, () => clearScope());
  window.addEventListener("storage", () => { currentScope(); });
}

const ORG_TYPES = [
  { id: "dev_only", label: "Dev Only", blurb: "Sandbox for building and testing — every module unlocked, safe to break." },
  { id: "business", label: "Business", blurb: "A normal single-business operator. The standard setup." },
  { id: "full_force", label: "Full Force", blurb: "Multi-business/agency operator running every module at once." },
];

function orgTypeMarkup(esc) {
  return `
    <div class="org-type-picker">
      ${ORG_TYPES.map((type) => `
        <button class="org-type-option ${orgState.orgType === type.id ? "is-active" : ""}" type="button" data-org-type="${type.id}">
          <b>${esc(type.label)}</b>
          <i>${esc(type.blurb)}</i>
        </button>`).join("")}
    </div>
    <p class="set-note">Switching to Dev Only or Full Force unlocks every module for this organization. It never turns modules off for you — switch back to Business and your setup stays as you left it.</p>`;
}

function authHeaders(scope, json = false) {
  return { ...(scope.token ? { Authorization: `Bearer ${scope.token}` } : {}), ...(scope.sessionId ? { "x-phantomforce-session": scope.sessionId } : {}), "x-phantomforce-business": scope.tenantId, ...(json ? { "Content-Type": "application/json" } : {}) };
}

async function api(scope, path, options = {}, admit = () => {}) {
  assertCurrent(scope); admit();
  const controller = new AbortController(); requests.add(controller);
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(path, { ...options, cache: "no-store", signal: controller.signal, headers: authHeaders(scope, Boolean(options.body)) });
    assertCurrent(scope); admit();
    const payload = await response.json().catch(() => null);
    assertCurrent(scope); admit();
    if (!response.ok) {
      const error = Object.assign(new Error(typeof payload?.error === "string" ? payload.error : `Organization request failed (${response.status}).`), { status: response.status });
      if ([401, 403].includes(response.status) || response.status === 400 && payload?.error === 'organization_manager_required') denyAccess(scope, error);
      throw error;
    }
    if (!payload || typeof payload !== "object" || payload.ok !== true) throw new Error("The organization response could not be verified. Check access again.");
    return payload;
  } finally {
    clearTimeout(timeout); requests.delete(controller);
  }
}

async function loadOrganization(scope = currentScope()) {
  assertCurrent(scope);
  clearInvitationReceipt();
  orgState.loading = true;
  orgState.error = "";
  orgState.needsDatabase = false;
  const next = initialState();
  try {
    if (!scope.tenantId || scope.tenantId === "__unselected__") throw new Error("Choose an authorized organization before opening people and access.");
    if (!scope.database) next.needsDatabase = true;
    else {
    const orgsPayload = await api(scope, "/orgs");
    if (!Array.isArray(orgsPayload.organizations)) throw new Error("The organization list could not be verified.");
    const matches = orgsPayload.organizations.filter(org => org?.id === scope.tenantId);
    if (matches.length !== 1) throw new Error("The selected workspace has no unique organization membership. Choose an authorized organization and sign in again; another organization will not be selected for you.");
    next.org = structuredClone(matches[0]);
    const manages = ["owner", "admin"].includes(next.org.role) || ctx.session?.database === true && ctx.session?.isSuperAdmin === true;
    if (!MEMBERSHIP_ROLES.includes(next.org.role) && !manages) throw new Error("Membership for the selected organization could not be verified.");
    const membersPayload = await api(scope, `/orgs/${encodeURIComponent(next.org.id)}/members`);
    if (!Array.isArray(membersPayload.members)) throw new Error("The member list could not be verified.");
    next.members = structuredClone(membersPayload.members);
    if (manages) {
      const invitationsPayload = await api(scope, `/orgs/${encodeURIComponent(next.org.id)}/invitations`);
      if (!Array.isArray(invitationsPayload.invitations)) throw new Error("The invitation list could not be verified.");
      next.invitations = structuredClone(invitationsPayload.invitations).filter(inv => inv.status === "pending");
      next.invitationsKnown = true;
    }
    }
    const configPayload = await api(scope, `/phantom-ai/customization/config?tenant_id=${encodeURIComponent(scope.tenantId)}`);
    const configuration = configPayload.configuration;
    if (configPayload.tenant_id !== scope.tenantId || configuration?.tenantId !== scope.tenantId || !Number.isSafeInteger(configuration.version) || configuration.version < 1 || !Array.isArray(configuration.modules)) throw new Error("The selected workspace configuration could not be verified.");
    next.configVersion = configuration.version;
    next.configVerified = true;
    next.canManageConfig = configPayload.can_manage_configuration === true;
    next.orgType = configuration.orgType || "business";
    next.modules = configuration.modules.map((module) => ({
      id: module.id,
      label: module.label,
      enabled: module.enabled !== false,
      roles: Array.isArray(module.roles) ? [...module.roles] : [],
      raw: structuredClone(module),
    }));
    assertCurrent(scope);
    Object.assign(orgState, next, { loaded: true, loading: false }); dataEpoch++;
  } catch (error) {
    if (!current(scope)) return;
    Object.assign(orgState, initialState(), { loaded: true, error: error.name === "AbortError" ? "Organization access timed out. Check the connection again." : error.message }); dataEpoch++;
  }
}

function initialsFor(nameOrEmail) {
  const source = String(nameOrEmail || "?").trim();
  const parts = source.split(/[\s._@-]+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
}

function roleBlurb(roleId) {
  return ROLES.find((role) => role.id === roleId)?.blurb || "";
}

function membersMarkup(esc, canManage) {
  if (!orgState.members.length) {
    return `<p class="set-note">No one else is in this organization yet. Invite your first teammate below.</p>`;
  }
  return `<div class="org-members">${orgState.members.map((member) => `
    <div class="org-member" data-org-member="${esc(member.userId)}">
      <span class="org-avatar">${esc(initialsFor(member.name || member.email))}</span>
      <span class="org-member-id">
        <b>${esc(member.name || member.email)}</b>
        <i>${esc(member.email)}${member.isSuperAdmin ? " · platform admin" : ""} · joined ${esc(String(member.joinedAt).slice(0, 10))}</i>
      </span>
      <label class="org-role-pick">
        <select data-org-role="${esc(member.userId)}" ${canManage ? "" : "disabled"}>
          ${MEMBERSHIP_ROLES.map((role) => `<option value="${role}" ${member.role === role ? "selected" : ""}>${esc(ROLES.find((r) => r.id === role)?.label || role)}</option>`).join("")}
        </select>
        <i>${esc(roleBlurb(member.role))}</i>
      </label>
      ${canManage ? `<button class="org-remove" type="button" data-org-remove="${esc(member.userId)}" title="Remove from organization">✕</button>` : ""}
    </div>`).join("")}</div>`;
}

function invitationsMarkup(esc) {
  const pending = orgState.invitations;
  return `
    <form class="org-invite" data-org-invite-form>
      <input type="email" required placeholder="teammate@company.com" data-org-invite-email />
      <select data-org-invite-role>
        ${MEMBERSHIP_ROLES.filter((role) => role !== "owner").map((role) => `<option value="${role}" ${role === "member" ? "selected" : ""}>${esc(ROLES.find((r) => r.id === role)?.label || role)}</option>`).join("")}
      </select>
      <button class="btn btn-primary" type="submit">Invite</button>
    </form>
    ${orgState.invitationReceipt ? invitationReceiptMarkup(esc) : ''}
    ${pending.length ? `<div class="org-invite-list">${pending.map((inv) => `
      <div class="org-invite-row">
        <span><b>${esc(inv.email)}</b><i>${esc(ROLES.find((r) => r.id === inv.role)?.label || inv.role)} · expires ${esc(String(inv.expiresAt).slice(0, 10))}</i></span>
        <button class="org-remove" type="button" data-org-revoke="${esc(inv.id)}" title="Revoke invitation">✕</button>
      </div>`).join("")}</div>` : ""}`;
}

function invitationReceipt(value, email, role) {
  const invitation = value?.invitation;
  if (value?.accept_endpoint !== '/auth/invitations/accept' || !invitation || typeof invitation !== 'object' || Array.isArray(invitation)
    || typeof invitation.id !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/u.test(invitation.id) || invitation.email !== email || invitation.role !== role
    || typeof invitation.expiresAt !== 'string' || !Number.isFinite(Date.parse(invitation.expiresAt)) || Date.parse(invitation.expiresAt) <= Date.now()
    || new Date(invitation.expiresAt).toISOString() !== invitation.expiresAt
    || typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value.token)) throw new Error('The invitation link could not be verified. Check current invitations before creating a replacement.');
  return Object.freeze({ id: invitation.id, email, role, expiresAt: invitation.expiresAt,
    url: 'https://app.phantomforce.online/app/#invite_token=' + value.token });
}

function invitationReceiptMarkup(esc) {
  const receipt = orgState.invitationReceipt;
  return `<section class="set-section" data-org-invite-ready aria-label="New invitation link">
    <h5>Share this invitation</h5>
    <p class="set-note">No email has been sent. Copy this link and share it privately with ${esc(receipt.email)}. It expires ${esc(receipt.expiresAt.slice(0, 10))} and can be accepted once. The link is shown only in this current view.</p>
    <label class="set-field"><span>Invitation link</span><input type="text" readonly autocomplete="off" spellcheck="false" data-org-invite-link aria-label="Invitation link" value="${esc(receipt.url)}" /></label>
    <div class="set-actions-row"><button class="btn btn-primary" type="button" data-org-invite-copy ${orgState.invitationCopying ? 'disabled' : ''}>${orgState.invitationCopying ? 'Copying…' : 'Copy link'}</button><button class="btn btn-quiet" type="button" data-org-invite-dismiss>Dismiss link</button></div>
  </section>`;
}

function matrixMarkup(esc, canManage) {
  if (!orgState.modules.length) return `<p class="set-note">The workspace configuration hasn't loaded, so the access matrix is unavailable right now.</p>`;
  return `
    <div class="org-matrix-wrap">
      <table class="org-matrix">
        <thead><tr><th>Module</th>${ROLES.map((role) => `<th title="${esc(role.blurb)}">${esc(role.label)}</th>`).join("")}</tr></thead>
        <tbody>
          ${orgState.modules.map((module) => `
            <tr class="${module.enabled ? "" : "is-off"}">
              <td><b>${esc(module.label)}</b>${module.enabled ? "" : `<i>module off</i>`}</td>
              ${ROLES.map((role) => `<td><input type="checkbox" data-org-matrix="${esc(module.id)}:${role.id}" ${module.roles.includes(role.id) ? "checked" : ""} ${!canManage || (OWNER_LOCKED_MODULES.has(module.id) && role.id === "owner") ? "disabled" : ""} /></td>`).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <div class="set-actions-row">
      ${canManage ? `<button class="btn btn-primary" type="button" data-org-matrix-save ${orgState.matrixDirty ? "" : "disabled"}>Publish access changes</button>` : ""}
      <span class="set-note">${canManage
        ? (orgState.matrixDirty ? "Unpublished changes — nothing applies until you publish." : "Checked = that role can open the module. Publishing creates a reversible workspace version.")
        : "This access map is read-only for your role. An owner or admin can publish changes."}</span>
    </div>`;
}

export function renderOrganizationPanel(el, opts = {}) {
  const scope = currentScope();
  if (orgState.invitationReceipt && invitationPanel !== el) clearInvitationReceipt();
  for (const [panel] of panels) if (!panel.isConnected) panels.delete(panel);
  const view = { scope, epoch: dataEpoch, orgId: orgState.org?.id || "" }; panels.set(el, view);
  const esc = opts.esc || ((value) => String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])));
  const canManage = knownManager() && !orgState.busy;
  const canViewStudioPilot = () => ctx.session?.database === true && ctx.session?.isSuperAdmin === true;
  if (!knownManager() || orgState.invitationReceipt && Date.parse(orgState.invitationReceipt.expiresAt) <= Date.now()) clearInvitationReceipt();
  const canManageConfiguration = knownConfigManager() && !orgState.busy;
  if (!orgState.loaded && !orgState.loading) {
    organizationLoadPromise = loadOrganization(scope);
  }
  if (!orgState.loaded && organizationLoadPromise) {
    organizationLoadPromise.then(() => {
      if (current(scope) && panels.get(el) === view && el.isConnected) renderOrganizationPanel(el, opts);
    }).catch(() => {});
  }
  if (orgState.loading || (!orgState.loaded && !orgState.error)) {
    el.innerHTML = `<div class="set-section"><p class="set-note">Loading your organization…</p></div>`;
    return;
  }

  const previousLink = el.querySelector('[data-org-invite-link]'); if (previousLink) previousLink.value = '';
  el.innerHTML = `
    <div class="set-section">
      <p class="set-eyebrow">Workspace organization</p>
      <h3>People &amp; access</h3>
      <p class="set-note">Manage the organization behind this workspace: employees, invitations, roles, and the PhantomForce modules each role can open. Client leads and pipeline remain in Clients.</p>
      <div class="org-summary" aria-label="Organization summary">
        <span><b>Organization</b><i>${esc(orgState.org?.name || "Current workspace")}</i></span>
        <span><b>Members</b><i>${orgState.org ? orgState.members.length : "Not available"}</i></span>
        <span><b>Pending invites</b><i>${orgState.invitationsKnown ? orgState.invitations.length : "Not available"}</i></span>
        <span><b>Workspace type</b><i>${esc(ORG_TYPES.find((type) => type.id === orgState.orgType)?.label || orgState.orgType)}</i></span>
      </div>
      ${orgState.message ? `<p class="org-message">${esc(orgState.message)}</p>` : ""}
      ${orgState.error ? `<p class="org-message is-error">${esc(orgState.error)}</p>` : ""}
      ${orgState.error ? `<button class="btn btn-quiet" type="button" data-org-retry>Check organization access</button>` : ""}
    </div>

    ${canManageConfiguration ? `
    <div class="set-section org-type-card">
      <p class="set-eyebrow">Workspace profile</p>
      <h4>Choose how this organization operates</h4>
      ${orgTypeMarkup(esc)}
    </div>` : ""}

    ${orgState.needsDatabase ? `
      <div class="set-section org-db-note">
        <h4>People management needs the database connection</h4>
        <p class="set-note">Sign in to your organization account. This page needs a verified native database session; local preview access does not verify membership.</p>
      </div>` : orgState.org ? `
      <div class="set-section">
        <h4>Members (${orgState.members.length})</h4>
        <p class="set-note">These are people with access to this organization, not CRM prospects or clients.</p>
        ${membersMarkup(esc, canManage)}
      </div>
      ${canManage ? `<div class="set-section">
        <h4>Invite someone</h4>
        <p class="set-note">Invite an employee or collaborator, choose their starting role, and adjust their access at any time.</p>
        ${invitationsMarkup(esc)}
      </div>` : ""}` : ""}

    <div class="set-section">
      <h4>Role access</h4>
      <p class="set-note">Control which PhantomForce modules each organization role can open.</p>
      ${matrixMarkup(esc, canManageConfiguration)}
    </div>
    ${canViewStudioPilot() ? `
    <div class="set-section">
      <h4>Studio pilot</h4>
      <button class="btn btn-quiet" type="button" data-studio-pilot-load>Check pilot results</button>
      <p class="set-note" data-studio-pilot-status role="status"></p>
      <ul data-studio-pilot-contacts hidden></ul>
      <div data-studio-pilot-usage hidden>
        <h5>Intake completion in the first 14 days</h5>
        <p class="set-note" data-studio-pilot-usage-status role="status"></p>
        <div data-studio-pilot-usage-results hidden>
          <ul>
            <li>First submission completed <b data-studio-pilot-first-submission></b></li>
            <li>Second submission completed on a later day <b data-studio-pilot-second-submission></b></li>
          </ul>
          <p class="set-note">Completion requires an approved review and a handled follow-up. Days use UTC. Confirm real client work with the studio.</p>
        </div>
      </div>
    </div>` : ""}`;

  const viewCurrent = () => current(scope) && panels.get(el) === view && el.isConnected && dataEpoch === view.epoch && (orgState.org?.id || "") === view.orgId;
  const rerender = () => { if (current(scope) && panels.get(el)?.scope === scope && el.isConnected) renderOrganizationPanel(el, opts); };
  const pilotButton = el.querySelector("[data-studio-pilot-load]");
  pilotButton?.addEventListener("click", async () => {
    const allowed = () => viewCurrent() && canViewStudioPilot();
    if (pilotButton.disabled || !allowed()) return;
    const readReport = part => api(scope, `/admin/studio-pilot/${part}`, {}, () => { if (!allowed()) throw scopeChanged(); });
    const status = el.querySelector("[data-studio-pilot-status]");
    const contacts = el.querySelector("[data-studio-pilot-contacts]");
    const usage = el.querySelector("[data-studio-pilot-usage]");
    const usageStatus = el.querySelector("[data-studio-pilot-usage-status]");
    const usageResults = el.querySelector("[data-studio-pilot-usage-results]");
    const firstSubmission = el.querySelector("[data-studio-pilot-first-submission]");
    const secondSubmission = el.querySelector("[data-studio-pilot-second-submission]");
    pilotButton.disabled = true;
    contacts.replaceChildren();
    contacts.hidden = true;
    status.textContent = "Checking pilot signups…";
    usage.hidden = false;
    usageResults.hidden = true;
    firstSubmission.textContent = secondSubmission.textContent = "";
    usageStatus.textContent = "Checking intake completion…";
    const acquisitionRead = Promise.all([readReport("cohort"), readReport("contact-requests")]).then(([cohort, { requests }]) => {
      if (!allowed()) return;
      const trials = `${cohort.signup_count} trial ${cohort.signup_count === 1 ? "signup" : "signups"}`;
      const optIns = `${cohort.contact_request_count} ${cohort.contact_request_count === 1 ? "request" : "requests"} for setup help`;
      status.textContent = `Last ${cohort.window_days} days · ${trials} · ${optIns}`;
      for (const contact of requests) {
        const item = document.createElement("li");
        item.textContent = `${contact.organization_name} · ${contact.email} · ${new Date(contact.requested_at).toLocaleDateString()}`;
        contacts.append(item);
      }
      contacts.hidden = requests.length === 0;
    }).catch(() => {
      if (allowed()) status.textContent = "Pilot signups are unavailable. Try again.";
    });
    const usageRead = readReport("usage").then(result => {
      if (!allowed()) return;
      const { observation_days: days, eligible_workspace_count: eligible, covered_eligible_workspace_count: covered,
        activated_workspace_count: first, repeat_workspace_count: second } = result;
      if (days !== 14 || ![eligible, covered, first, second].every(count => Number.isSafeInteger(count) && count >= 0)
        || second > first || first > covered || covered > eligible) throw new Error("Invalid pilot usage counts.");
      if (eligible === 0) {
        usageStatus.textContent = "No trials have reached 14 days yet.";
        return;
      }
      const coverage = `${covered} of ${eligible} mature ${eligible === 1 ? "trial" : "trials"} with complete 14-day data.`;
      usageStatus.textContent = covered === eligible ? coverage : `Coverage is incomplete. ${coverage}`;
      if (covered === 0) return;
      const coveredTrials = `${covered} covered mature ${covered === 1 ? "trial" : "trials"}`;
      firstSubmission.textContent = `${first} of ${coveredTrials}`;
      secondSubmission.textContent = `${second} of ${coveredTrials}`;
      usageResults.hidden = false;
    }).catch(() => {
      if (allowed()) usageStatus.textContent = "Intake completion data is unavailable. Try again.";
    });
    await Promise.all([acquisitionRead, usageRead]);
    if (allowed()) pilotButton.disabled = false;
  });
  el.querySelector("[data-org-retry]")?.addEventListener("click", () => {
    if (!current(scope) || panels.get(el) !== view) return;
    orgState.loaded = false; orgState.error = "";
    organizationLoadPromise = loadOrganization(scope); rerender();
  });
  const withBusy = async (work, doneMessage, configuration = false, afterReload = null) => {
    const allowed = () => configuration ? knownConfigManager() : knownManager();
    if (!viewCurrent() || !allowed() || orgState.busy) return;
    const orgId = view.orgId, epoch = view.epoch;
    const admit = () => { assertCurrent(scope); if (dataEpoch !== epoch || (orgState.org?.id || "") !== orgId || !allowed()) throw scopeChanged(); };
    const operation = { orgId, tenantId: scope.tenantId, assertCurrent: admit, request: (path, options) => api(scope, path, options, admit) };
    clearInvitationReceipt();
    orgState.busy = true;
    orgState.message = "Working…";
    rerender();
    try {
      admit(); const result = await work(operation); admit();
      await loadOrganization(scope);
      if (!current(scope)) return;
      if ((orgState.org?.id || "") === orgId && !orgState.error && allowed()) {
        if (afterReload) { if (dataEpoch !== epoch + 1) throw scopeChanged(); afterReload(result); }
        orgState.message = doneMessage;
      }
    } catch (error) {
      if (!current(scope)) return;
      clearInvitationReceipt();
      orgState.message = "";
      orgState.error = error.message;
    }
    if (!current(scope)) return;
    orgState.busy = false;
    rerender();
  };

  el.querySelectorAll("[data-org-role]").forEach((select) => select.onchange = () => {
    if (!viewCurrent() || !knownManager()) return;
    const member = orgState.members.find((m) => m.userId === select.dataset.orgRole);
    const role = select.value;
    if (!member || !MEMBERSHIP_ROLES.includes(role)) return;
    const userId = member.userId;
    withBusy(
      operation => operation.request(`/orgs/${encodeURIComponent(operation.orgId)}/members/${encodeURIComponent(userId)}/role`, { method: "POST", body: JSON.stringify({ role }) }),
      `${member.name || member.email} is now ${role}.`,
    );
  });

  el.querySelectorAll("[data-org-remove]").forEach((button) => button.onclick = () => {
    if (!viewCurrent() || !knownManager()) return;
    const member = orgState.members.find((m) => m.userId === button.dataset.orgRemove);
    if (!member) return;
    if (!window.confirm(`Remove ${member.name || member.email} from ${orgState.org?.name || "this organization"}? They lose access immediately.`)) return;
    const userId = member.userId;
    withBusy(
      operation => operation.request(`/orgs/${encodeURIComponent(operation.orgId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
      `${member.name || member.email} was removed.`,
    );
  });

  const inviteForm = el.querySelector("[data-org-invite-form]");
  if (inviteForm) inviteForm.onsubmit = (event) => {
    event.preventDefault();
    if (!viewCurrent() || !knownManager()) return;
    const email = inviteForm.querySelector("[data-org-invite-email]")?.value?.trim().toLowerCase();
    const role = inviteForm.querySelector("[data-org-invite-role]")?.value || "member";
    if (!email || !MEMBERSHIP_ROLES.includes(role) || role === "owner") return;
    withBusy(
      async operation => invitationReceipt(await operation.request(`/orgs/${encodeURIComponent(operation.orgId)}/invitations`, { method: "POST", body: JSON.stringify({ email, role }) }), email, role),
      `Invitation created for ${email}.`,
      false,
      receipt => {
        const matches = orgState.invitations.filter(inv => inv.status === 'pending' && inv.id === receipt.id && inv.email === receipt.email && inv.role === receipt.role && inv.expiresAt === receipt.expiresAt);
        if (!orgState.invitationsKnown || matches.length !== 1) throw new Error('The new invitation could not be confirmed in the current organization. Check invitations before creating a replacement.');
        orgState.invitationReceipt = receipt; invitationPanel = el;
        if (typeof MutationObserver !== 'undefined') {
          invitationObserver = new MutationObserver(() => { if (!el.isConnected || !current(scope) || !knownManager()) clearInvitationReceipt(); });
          invitationObserver.observe(el.ownerDocument.documentElement, { childList: true, subtree: true });
        }
      },
    );
  };

  el.querySelector('[data-org-invite-dismiss]')?.addEventListener('click', () => { if (!viewCurrent()) return; clearInvitationReceipt(); rerender(); });
  el.querySelector('[data-org-invite-copy]')?.addEventListener('click', async () => {
    const receipt = orgState.invitationReceipt;
    if (!viewCurrent() || !knownManager() || orgState.busy || orgState.invitationCopying || !receipt || Date.parse(receipt.expiresAt) <= Date.now()) return;
    orgState.invitationCopying = true; orgState.message = ''; rerender();
    const live = () => current(scope) && knownManager() && orgState.invitationReceipt === receipt && !orgState.busy;
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await globalThis.navigator.clipboard.writeText(receipt.url);
      if (live()) orgState.message = 'Invitation link copied. Share it privately with the invited person.';
    } catch { if (live()) orgState.message = 'Clipboard copy is unavailable. Select and copy the invitation link above.'; }
    finally {
      if (live()) { orgState.invitationCopying = false; rerender(); }
    }
  });

  el.querySelectorAll("[data-org-revoke]").forEach((button) => button.onclick = () => {
    if (!viewCurrent() || !knownManager() || !orgState.invitations.some(invitation => invitation.id === button.dataset.orgRevoke)) return;
    const invitationId = button.dataset.orgRevoke;
    withBusy(
      operation => operation.request(`/orgs/${encodeURIComponent(operation.orgId)}/invitations/${encodeURIComponent(invitationId)}/revoke`, { method: "POST" }),
      "Invitation revoked.",
    );
  });

  el.querySelectorAll("[data-org-type]").forEach((button) => button.onclick = () => {
    if (!viewCurrent() || !knownConfigManager()) return;
    const orgType = button.dataset.orgType;
    if (orgType === orgState.orgType || !ORG_TYPES.some(type => type.id === orgType)) return;
    const expectedVersion = orgState.configVersion;
    const label = ORG_TYPES.find((type) => type.id === orgType)?.label || orgType;
    withBusy(async operation => {
      const patch = { orgType };
      await operation.request("/phantom-ai/customization/publish", { method: "POST", body: JSON.stringify({ tenant_id: operation.tenantId, patch, expected_version: expectedVersion, summary: `Organization set up as ${label}` }) });
    }, `Organization set up as ${label}.`, true);
  });

  el.querySelectorAll("[data-org-matrix]").forEach((input) => input.onchange = () => {
    if (!viewCurrent() || !knownConfigManager() || orgState.busy) return;
    const [moduleId, roleId] = input.dataset.orgMatrix.split(":");
    const module = orgState.modules.find((m) => m.id === moduleId);
    if (!module || !ROLES.some(role => role.id === roleId) || OWNER_LOCKED_MODULES.has(moduleId) && roleId === "owner") return;
    module.roles = input.checked ? [...new Set([...module.roles, roleId])] : module.roles.filter((r) => r !== roleId);
    orgState.matrixDirty = true;
    const saveButton = el.querySelector("[data-org-matrix-save]");
    if (saveButton) saveButton.disabled = false;
  });

  const matrixSave = el.querySelector("[data-org-matrix-save]");
  if (matrixSave) matrixSave.onclick = () => {
    if (!viewCurrent() || !knownConfigManager() || !orgState.matrixDirty) return;
    /* Same contract Workspace Studio uses: validate as a preview, then
       publish a reversible version. The patch carries the full modules list
       with the edited roles arrays. */
    const patch = structuredClone({ modules: orgState.modules.map((module) => ({ ...module.raw, roles: module.roles })) });
    const expectedVersion = orgState.configVersion;
    return withBusy(async operation => {
    const preview = await operation.request("/phantom-ai/customization/preview", { method: "POST", body: JSON.stringify({ tenant_id: operation.tenantId, patch }) });
    if (!preview.preview?.valid) {
      const issues = (preview.preview?.issues || []).map((issue) => issue.message).join(" ");
      throw new Error(issues || "The access change failed validation.");
    }
    operation.assertCurrent();
    await operation.request("/phantom-ai/customization/publish", { method: "POST", body: JSON.stringify({ tenant_id: operation.tenantId, patch, expected_version: expectedVersion, summary: "Role access updated from Organization settings" }) });
    }, "Access changes are live for the whole organization.", true);
  };
}

/* Test hook: lets harnesses reset the module-level cache between scenarios. */
export function __resetOrganizationPanel() {
  clearScope();
}
