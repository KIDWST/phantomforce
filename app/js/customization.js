import { currentTenantId, ctx, isOwnerOperator, isLocalDevHost, session } from "./store.js?v=phantom-live-20261130-270";
import { WORKSPACE_FONTS, WORKSPACE_SURFACES, FIXED_WORKSPACE_MODULES, composeWorkspaceNavigation, workspaceDisplayName, workspaceModuleId, moveWorkspaceModule } from "./workspace-experience.js?v=phantom-live-20261130-270";

let activeConfiguration = null;
let activeEntitlements = null;
let activeCapabilities = { canManageConfiguration: false, canManageDefinitions: false };
let generation = 0, switching = false;
const requests = new Set(), studios = new Map();
const loginIdentity = () => { const actor = session.get?.() || {}; return JSON.stringify([actor.userId || actor.id || "", actor.sessionId || actor.authSessionId || "", session.token()]); };
const captureScope = () => ({ tenantId: currentTenantId(), login: loginIdentity(), generation });
const isCurrent = (scope) => !switching && scope.generation === generation && scope.tenantId === currentTenantId() && scope.login === loginIdentity();
const staleRequest = () => new DOMException("The workspace changed. Reopen Workspace Studio.", "AbortError");
function invalidateRequests() {
  generation++;
  for (const request of requests) request.abort();
  for (const [element] of studios) element.replaceChildren();
  studios.clear();
}
window.addEventListener("pf:business-switch-start", () => { switching = true; invalidateRequests(); });
window.addEventListener("pf:business-switch-failed", () => { switching = false; });
window.addEventListener("pf:session-change", () => { invalidateRequests(); activeConfiguration = null; activeEntitlements = null; activeCapabilities = { canManageConfiguration: false, canManageDefinitions: false }; });

const clone = (value) => JSON.parse(JSON.stringify(value));
const CANONICAL_MODULES = {
  phantomplay: {
    label: "PhantomPlay",
    roles: ["owner", "admin", "manager", "member", "client"],
    forceEnabled: true,
    accessMode: "entire_organization",
  },
  intelligence: {
    label: "Competitor Intel",
    roles: ["owner", "admin", "manager", "member", "client"],
    forceEnabled: true,
  },
};
function normalizedModuleState(module, moduleId) {
  const canonical = CANONICAL_MODULES[moduleId];
  if (!canonical) return module;
  const roles = Array.from(new Set([...(module?.roles || []), ...canonical.roles]));
  return {
    ...(module || { id: moduleId, order: undefined, accessMode: "entire_organization" }),
    label: canonical.label,
    enabled: canonical.forceEnabled ? true : module?.enabled !== false,
    roles,
    accessMode: canonical.accessMode || module?.accessMode || "entire_organization",
  };
}

const PLATFORM_MODULES = [
  ["dashboard", "Dashboard", true, ["owner", "admin", "manager", "member", "client"]],
  ["crm", "Clients", true, ["owner", "admin", "manager", "member"]],
  ["media", "Media Lab", true, ["owner", "admin", "manager", "member"]],
  ["sites", "Websites", true, ["owner", "admin", "manager", "member"]],
  ["money", "Accounting", true, ["owner", "admin", "manager"]],
  ["planner", "Planner", true, ["owner", "admin", "manager", "member"]],
  ["phantomplay", "PhantomPlay", true, ["owner", "admin", "manager", "member", "client"]],
  ["phantomstore", "PhantomStore", false, ["owner", "admin", "manager", "member", "client"]],
  ["intelligence", "Competitor Intelligence", true, ["owner", "admin", "manager"]],
  ["memory", "Memory", true, ["owner", "admin", "manager"]],
  ["automation", "Automations", true, ["owner", "admin", "manager"]],
  ["approvals", "Approvals", false, ["owner", "admin", "manager", "member"]],
  ["workers", "Workforce", true, ["owner", "admin", "manager"]],
  ["analytics", "Analytics", true, ["owner", "admin", "manager"]],
  ["vacation", "Away Mode", true, ["owner", "admin"]],
  ["customize", "Workspace Studio", false, ["owner", "admin"]],
  ["settings", "Settings", false, ["owner", "admin", "manager", "member", "client"]],
  ["developer", "Developer", false, ["owner"]],
];
const DEFAULT_ENTITLEMENTS = { coBranded: false, whiteLabel: false, internalPhantomForce: false, localFallback: true };
const STRUCTURAL_NAV_MODULES = new Set(["memory", "settings", "developer", "vacation"]);
let moduleDefinitions = PLATFORM_MODULES.map(([id, displayName, customerConfigurable]) => ({ id, displayName, customerConfigurable }));
const internalAdminSurface = () => {
  return isOwnerOperator() || (isLocalDevHost() && ctx.session?.role === "admin");
};
const authHeaders = (json = false) => {
  const token = session.token();
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {}) };
};

async function api(path, options = {}, scope = captureScope()) {
  if (!isCurrent(scope)) throw staleRequest();
  const controller = new AbortController(); requests.add(controller);
  try {
  const response = await fetch(path, { ...options, signal: controller.signal, cache: "no-store", headers: { ...authHeaders(Boolean(options.body)), ...(options.headers || {}) } });
  const payload = await response.json().catch(() => null);
  if (!isCurrent(scope)) throw staleRequest();
  if (payload?.tenant_id !== undefined && payload.tenant_id !== scope.tenantId) throw staleRequest();
  for (const configuration of [payload?.configuration, payload?.result?.configuration, payload?.preview?.candidate]) {
    if (configuration && configuration.tenantId !== scope.tenantId) throw staleRequest();
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) activeCapabilities = { canManageConfiguration: false, canManageDefinitions: false };
    const message = typeof payload?.error === "string"
      ? payload.error
      : payload?.error?.formErrors?.join?.(" ") || payload?.error?.fieldErrors && Object.values(payload.error.fieldErrors).flat().join(" ") || `Request failed (${response.status}).`;
    throw new Error(message);
  }
  if (typeof payload?.can_manage_configuration === "boolean" && typeof payload?.can_manage_definitions === "boolean") activeCapabilities = { canManageConfiguration: payload.can_manage_configuration, canManageDefinitions: payload.can_manage_definitions };
  return payload;
  } finally { requests.delete(controller); }
}

function defaultConfiguration(tenantId = currentTenantId()) {
  const internal = tenantId === "phantomforce" || tenantId === "phantomforce-owner";
  return {
    schemaVersion: 1,
    tenantId,
    version: 1,
    orgType: internal ? "dev_only" : "business",
    brand: {
      mode: internal ? "internal_phantomforce" : "standard",
      organizationName: internal ? "PhantomForce" : "My Business",
      workspaceName: "Dashboard",
      poweredByPhantomForce: true,
    },
    theme: {
      primary: "#5836f7",
      secondary: "#814af7",
      accent: "#ffd166",
      radius: 14,
      font: "Space Grotesk",
      colorMode: "dark",
      density: "comfortable",
      surfaceStyle: "glass",
    },
    terminology: {},
    modules: PLATFORM_MODULES.map(([id, label, customerConfigurable, roles], order) => ({
      id,
      label,
      enabled: id !== "developer" || internal,
      order,
      roles,
      customerConfigurable,
    })),
    navigation: { homeModuleId: "dashboard" },
    assistant: { tone: "direct" },
    dashboards: [],
    customObjects: [],
    forms: [],
    workflows: [],
    extensions: [],
    policies: { requireApprovalForOutbound: true, requireApprovalForDestructive: true },
    updatedAt: new Date().toISOString(),
    updatedBy: "local-fallback",
    localFallback: true,
  };
}

export function currentCustomization() {
  return activeConfiguration?.tenantId === currentTenantId() ? activeConfiguration : null;
}
export function currentCustomizationCapabilities() {
  return currentCustomization() ? { ...activeCapabilities } : { canManageConfiguration: false, canManageDefinitions: false };
}

export function renderBusinessBrand(profile, tenantId) {
  const name = workspaceDisplayName(profile, activeConfiguration, tenantId);
  document.documentElement.dataset.business = profile.id;
  document.documentElement.style.setProperty("--business-accent", profile.accent);
  document.documentElement.style.setProperty("--business-background", profile.background);
  document.title = `${name} — Workspace`;
  const set = (selector, value) => document.querySelectorAll(selector).forEach((element) => { if (element.textContent !== value) element.textContent = value; });
  set("[data-business-mark]", profile.initials);
  set(".os-identity-name, .side-brand-text b", name.toUpperCase());
  set(".os-identity-sub, .side-brand-text i, .mobile-admin-brand i", profile.kind);
  set(".mobile-admin-brand b", name);
  set("[data-organization-name]", name);
  const configured = activeConfiguration?.tenantId === tenantId ? activeConfiguration.brand?.logoUrl : "";
  const source = configured || (profile.id === "phantomforce" ? "/app/assets/brand-phantom.png" : "");
  const logo = document.querySelector("[data-business-logo]");
  const mark = document.querySelector(".os-business [data-business-mark]");
  if (!logo) return;
  const usable = Boolean(source) && logo.dataset.failedSource !== source;
  logo.hidden = !usable;
  if (mark) mark.hidden = usable;
  logo.alt = `${name} logo`;
  logo.onerror = () => {
    logo.dataset.failedSource = logo.getAttribute("src");
    logo.hidden = true;
    if (mark) mark.hidden = false;
  };
  if (usable && logo.getAttribute("src") !== source) logo.src = source;
}

function currentActorIds() {
  const raw = session.get?.() || {};
  return [
    raw.userId,
    raw.id,
    raw.email,
    raw.authSessionId,
  ].filter(Boolean).map((value) => String(value).trim());
}

function roleForCustomization(role = "owner") {
  const raw = session.get?.() || {};
  return raw.orgRole || role;
}

export function canAccessConfiguredModule(moduleId, role = "owner") {
  moduleId = workspaceModuleId(moduleId);
  if (!currentCustomization() || activeConfiguration.localFallback) return true;
  if (moduleId === "phantomplay") return true;
  const module = normalizedModuleState(activeConfiguration.modules.find((item) => item.id === moduleId), moduleId);
  if (!module) return true;
  if (!module.enabled) return false;
  const effectiveRole = roleForCustomization(role);
  if (!module.roles.includes(effectiveRole)) return false;
  if (module.id !== "phantomplay") return true;
  if (module.accessMode === "entire_organization") return true;
  if (module.accessMode === "owner_only") return ["owner", "admin"].includes(effectiveRole) || session.get?.()?.canManageAccess === true;
  if (module.accessMode === "selected_members") {
    if (["owner", "admin"].includes(effectiveRole) || session.get?.()?.canManageAccess === true) return true;
    const actorIds = currentActorIds();
    return actorIds.some((id) => module.allowedMemberIds?.includes(id));
  }
  return false;
}

export function applyOrganizationCustomization(configuration = activeConfiguration) {
  if (!configuration || switching || configuration.tenantId !== currentTenantId()) return;
  activeConfiguration = configuration;
  const root = document.documentElement;
  root.style.setProperty("--neon", configuration.theme.primary);
  root.style.setProperty("--neon-2", configuration.theme.secondary);
  root.style.setProperty("--warn", configuration.theme.accent);
  root.style.setProperty("--org-radius", `${configuration.theme.radius}px`);
  root.style.setProperty("--org-font", `"${configuration.theme.font}", "Instrument Sans", sans-serif`);
  root.dataset.orgColorMode = configuration.theme.colorMode;
  root.dataset.orgDensity = configuration.theme.density;
  root.dataset.orgSurface = configuration.theme.surfaceStyle;
  document.body.dataset.brandMode = configuration.brand.mode;
  document.querySelectorAll("[data-organization-name]").forEach((node) => { node.textContent = configuration.brand.organizationName; });
  const sidebarBrand = document.querySelector(".side-brand-text b");
  if (sidebarBrand) sidebarBrand.textContent = configuration.brand.organizationName.toUpperCase();
  const mobileBrand = document.querySelector(".mobile-admin-brand b");
  if (mobileBrand) mobileBrand.textContent = configuration.brand.organizationName;
  if (configuration.brand.logoUrl) document.querySelectorAll(".brand-ghost").forEach((image) => { image.src = configuration.brand.logoUrl; });
}

export function customizeNavigation(baseItems, role = "owner") {
  const navigation = baseItems.map((item) => STRUCTURAL_NAV_MODULES.has(item.id) ? { ...item, navZone: "bottom" } : item);
  return composeWorkspaceNavigation(navigation, currentCustomization(), moduleDefinitions, {
    tenantId: currentTenantId(), operator: internalAdminSurface(), canAccess: (id) => canAccessConfiguredModule(id, role),
  });
}

export async function loadOrganizationCustomization({ onApplied } = {}) {
  const scope = captureScope();
  try {
    const [configurationResult, modulesResult] = await Promise.allSettled([
      api(`/phantom-ai/customization/config?tenant_id=${encodeURIComponent(scope.tenantId)}`, {}, scope),
      api("/phantom-ai/customization/modules", {}, scope),
    ]);
    if (!isCurrent(scope)) return null;
    if (modulesResult.status === "fulfilled" && Array.isArray(modulesResult.value?.modules)) {
      const known = new Set(PLATFORM_MODULES.map(([id]) => id));
      moduleDefinitions = modulesResult.value.modules.filter((item) => known.has(item.id) && typeof item.displayName === "string" && typeof item.customerConfigurable === "boolean");
    }
    if (configurationResult.status === "rejected") throw configurationResult.reason;
    const payload = configurationResult.value;
    if (!payload?.configuration) throw new Error("Workspace settings are unavailable.");
    activeConfiguration = payload.configuration;
    activeEntitlements = payload.entitlements;
    applyOrganizationCustomization(activeConfiguration);
    if (typeof onApplied === "function") onApplied(activeConfiguration);
    return activeConfiguration;
  } catch (error) {
    if (!isCurrent(scope) || error?.name === "AbortError") return null;
    console.warn("Workspace customization is unavailable; using PhantomForce defaults.");
    activeConfiguration = defaultConfiguration();
    activeEntitlements = { ...DEFAULT_ENTITLEMENTS, internalPhantomForce: ["phantomforce", "phantomforce-owner"].includes(scope.tenantId) };
    applyOrganizationCustomization(activeConfiguration);
    if (typeof onApplied === "function") onApplied(activeConfiguration);
    return activeConfiguration;
  }
}

function esc(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
}

function configurationPatch(configuration) {
  return {
    brand: configuration.brand,
    theme: configuration.theme,
    terminology: configuration.terminology,
    modules: configuration.modules,
    navigation: configuration.navigation,
    assistant: configuration.assistant,
    ...(activeCapabilities.canManageDefinitions ? { dashboards: configuration.dashboards, customObjects: configuration.customObjects, forms: configuration.forms, workflows: configuration.workflows } : {}),
    extensions: configuration.extensions,
    policies: configuration.policies,
  };
}

function issueMarkup(issues = []) {
  if (!issues.length) return `<p class="cust-ok">Ready to preview. No validation problems found.</p>`;
  return `<div class="cust-issues">${issues.map((issue) => `<p class="is-${esc(issue.severity)}"><b>${esc(issue.severity)}</b>${esc(issue.message)}</p>`).join("")}</div>`;
}

function moduleCards(draft) {
  const editable = draft.modules.filter((module) => moduleDefinitions.find((definition) => definition.id === module.id)?.customerConfigurable && !FIXED_WORKSPACE_MODULES.has(module.id)).sort((a, b) => a.order - b.order);
  return draft.modules.filter((module) => module.id !== "developer").sort((a, b) => a.order - b.order).map((module) => {
    const protectedModule = !moduleDefinitions.find((definition) => definition.id === module.id)?.customerConfigurable || FIXED_WORKSPACE_MODULES.has(module.id);
    const index = editable.findIndex((item) => item.id === module.id);
    return `<article class="cust-module" data-cust-module="${esc(module.id)}">
      <span class="cust-module-grip" style="display:grid;gap:4px">${protectedModule ? "·" : `<button class="cust-icon-btn" style="width:22px;height:26px;padding:0" type="button" data-cust-move="${esc(module.id)}" data-direction="-1" aria-label="Move ${esc(module.label)} up" ${index === 0 ? "disabled" : ""}>↑</button><button class="cust-icon-btn" style="width:22px;height:26px;padding:0" type="button" data-cust-move="${esc(module.id)}" data-direction="1" aria-label="Move ${esc(module.label)} down" ${index === editable.length - 1 ? "disabled" : ""}>↓</button>`}</span>
      <div><b>${esc(module.label)}</b><i>${esc(module.id)}${protectedModule ? " · fixed" : ""}</i></div>
      <input data-cust-module-label="${esc(module.id)}" value="${esc(module.label)}" maxlength="40" ${protectedModule ? "disabled" : ""} aria-label="${esc(module.label)} label" />
      <label class="cust-switch"><input type="checkbox" style="opacity:0" data-cust-module-enabled="${esc(module.id)}" aria-label="Show ${esc(module.label)}" ${module.enabled ? "checked" : ""} ${protectedModule ? "disabled" : ""}/><span></span></label>
    </article>`;
  }).join("");
}

function objectCards(draft) {
  if (!draft.customObjects.length) return `<div class="cust-empty"><b>No custom business records yet.</b><span>Create Athletes, Properties, Applicants, Cases, Locations, or anything else your organization manages.</span></div>`;
  return draft.customObjects.map((object) => `<article class="cust-object"><div><b>${esc(object.pluralLabel)}</b><i>${esc(object.id)} · ${object.fields.length} fields</i></div>${!currentCustomization()?.localFallback && currentCustomization()?.customObjects.some(published => published.id === object.id) ? `<button class="cust-secondary" type="button" data-cust-open-records="${esc(object.id)}">Open published records</button>` : ""}<button class="cust-icon-btn" type="button" data-cust-remove-object="${esc(object.id)}" aria-label="Remove ${esc(object.pluralLabel)}" ${activeCapabilities.canManageDefinitions ? "" : "disabled"}>×</button><div class="cust-field-list">${object.fields.map((field) => `<span>${esc(field.label)} · ${esc(field.type.replaceAll("_", " "))}</span>`).join("")}</div></article>`).join("");
}

function versionsMarkup(versions) {
  if (!versions.length) return `<p class="cust-muted">Version history will appear after the first published change.</p>`;
  return versions.slice(0, 10).map((version) => `<article class="cust-version"><div><b>Version ${version.version}</b><i>${esc(version.summary)} · ${new Date(version.createdAt).toLocaleString()}</i></div><button class="cust-secondary" type="button" data-cust-rollback="${version.version}" ${activeCapabilities.canManageDefinitions ? "" : "disabled"}>Restore</button></article>`).join("");
}

function renderStudio(el, state, opts) {
  if (!studioCurrent(el, state)) return;
  const { draft, preview, busy, message } = state;
  if (!activeCapabilities.canManageConfiguration && !draft.localFallback) { el.innerHTML = '<section class="customization-studio"><div class="cust-message" role="status">Workspace settings are read only. A current workspace owner or administrator manages this configuration.</div></section>'; return; }
  const whiteLabelAllowed = activeEntitlements?.whiteLabel;
  el.innerHTML = `<div class="customization-studio">
    <section class="cust-hero">
      <div><p class="cust-kicker">WORKSPACE STUDIO</p><h2>Make PhantomForce fit this business.</h2><p>Change the workspace above the security boundary. Preview first, publish when it looks right, and restore any earlier version.</p></div>
      <div class="cust-scope"><span>Editing</span><b>${esc(draft.brand.organizationName)}</b><i>Version ${draft.version} · Powered by PhantomForce</i></div>
    </section>
    ${draft.localFallback ? `<div class="cust-message">Workspace Studio is using local defaults while the workspace reconnects. Modules remain available; publishing will resume automatically.</div>` : ""}
    ${message ? `<div class="cust-message">${esc(message)}</div>` : ""}
    <section class="cust-ai">
      <div><p class="cust-kicker">ASK PHANTOM</p><h3>Describe the workspace you want.</h3><p>Try “Change Leads to Athletes,” “Use #4422ee,” or “Make the assistant more professional.”</p></div>
      <form data-cust-ai-form><textarea name="message" rows="2" maxlength="1200" placeholder="Make this workspace feel like a football recruiting platform…"></textarea><button class="cust-primary" ${busy || !activeCapabilities.canManageConfiguration ? "disabled" : ""}>Create preview</button></form>
    </section>
    <div class="cust-grid">
      <section class="cust-panel"><div class="cust-panel-head"><div><p class="cust-kicker">BRAND + THEME</p><h3>Make it feel like yours.</h3></div><span class="cust-protected">Protected platform</span></div>
        <div class="cust-form-grid">
          <label>Business name<input data-cust-field="brand.organizationName" value="${esc(draft.brand.organizationName)}" maxlength="40"/></label>
          <label>Workspace name<input data-cust-field="brand.workspaceName" value="${esc(draft.brand.workspaceName)}" maxlength="40"/></label>
          <label>Brand mode<select data-cust-field="brand.mode"><option value="standard" ${draft.brand.mode === "standard" ? "selected" : ""}>Standard</option><option value="co_branded" ${draft.brand.mode === "co_branded" ? "selected" : ""}>Co-branded</option><option value="white_label" ${draft.brand.mode === "white_label" ? "selected" : ""} ${whiteLabelAllowed ? "" : "disabled"}>White-label · enterprise</option><option value="internal_phantomforce" ${draft.brand.mode === "internal_phantomforce" ? "selected" : ""} ${activeEntitlements?.internalPhantomForce ? "" : "disabled"}>Internal PhantomForce</option></select></label>
          <label>Font<select data-cust-field="theme.font">${WORKSPACE_FONTS.map((font) => `<option ${font === draft.theme.font ? "selected" : ""}>${font}</option>`).join("")}</select></label>
          <label>Primary color<input type="color" data-cust-field="theme.primary" value="${esc(draft.theme.primary)}"/></label>
          <label>Accent color<input type="color" data-cust-field="theme.accent" value="${esc(draft.theme.accent)}"/></label>
          <label>Appearance<select data-cust-field="theme.colorMode"><option value="dark" ${draft.theme.colorMode === "dark" ? "selected" : ""}>Dark</option><option value="light" ${draft.theme.colorMode === "light" ? "selected" : ""}>Light</option></select></label>
          <label>Density<select data-cust-field="theme.density"><option value="comfortable" ${draft.theme.density === "comfortable" ? "selected" : ""}>Comfortable</option><option value="compact" ${draft.theme.density === "compact" ? "selected" : ""}>Compact</option></select></label>
          <label>Surface<select data-cust-field="theme.surfaceStyle">${WORKSPACE_SURFACES.map((surface) => `<option value="${surface}" ${surface === draft.theme.surfaceStyle ? "selected" : ""}>${surface[0].toUpperCase() + surface.slice(1)}</option>`).join("")}</select></label>
          <label>Assistant tone<select data-cust-field="assistant.tone">${["direct", "professional", "friendly", "energetic", "concise"].map((tone) => `<option ${tone === draft.assistant.tone ? "selected" : ""}>${tone}</option>`).join("")}</select></label>
        </div>
      </section>
      <section class="cust-panel cust-modules"><div class="cust-panel-head"><div><p class="cust-kicker">NAVIGATION + MODULES</p><h3>Show only what this team needs.</h3></div><button class="cust-secondary" type="button" data-cust-defaults ${activeCapabilities.canManageDefinitions ? "" : "disabled"}>Restore defaults</button></div>${moduleCards(draft)}</section>
      <section class="cust-panel"><div class="cust-panel-head"><div><p class="cust-kicker">BUSINESS RECORDS</p><h3>Model the work your way.</h3></div></div>${objectCards(draft)}
        ${activeCapabilities.canManageDefinitions ? '<form class="cust-object-form" data-cust-object-form><input name="plural" placeholder="Athletes" aria-label="Plural record type name" maxlength="40" required/><input name="singular" placeholder="Athlete" aria-label="Singular record type name" maxlength="40" required/><input name="fields" aria-label="Record fields" placeholder="Name*:text, Stage:status:draft|ready"/><button class="cust-secondary">Add record type</button></form><p class="cust-muted">Fields use Label:type. Add * to require a value; use status:draft|ready to publish choices. Publish the type, then open its records.</p>' : '<p class="cust-muted">Current workspace owner or administrator permission is required to publish record types, forms, workflows and dashboards. Cosmetic changes preserve these definitions.</p>'}
      </section>
      <section class="cust-panel"><div class="cust-panel-head"><div><p class="cust-kicker">VERSION HISTORY</p><h3>Every publish is reversible.</h3></div></div><div data-cust-versions>${versionsMarkup(state.versions)}</div></section>
    </div>
    <section class="cust-publish"><div><p class="cust-kicker">CHANGE REVIEW</p><h3>${preview ? `Preview version ${preview.proposedVersion}` : "Preview before publishing"}</h3>${issueMarkup(preview?.issues)}</div><div class="cust-publish-actions"><button class="cust-secondary" type="button" data-cust-preview ${busy || !activeCapabilities.canManageConfiguration ? "disabled" : ""}>Preview changes</button><button class="cust-primary" type="button" data-cust-publish ${!preview?.valid || busy || !activeCapabilities.canManageConfiguration ? "disabled" : ""}>Publish workspace</button></div></section>
  </div>`;
  bindStudio(el, state, opts);
}

function setPath(target, path, value) {
  const parts = path.split(".");
  let cursor = target;
  while (parts.length > 1) cursor = cursor[parts.shift()];
  cursor[parts[0]] = value;
}

function parseObjectFields(value) {
  const typeMap = { text: "short_text", notes: "long_text", email: "email", phone: "phone", number: "number", date: "date", datetime: "datetime", status: "status", select: "select", multi_select: "multi_select", url: "url", money: "currency", percentage: "percentage", checkbox: "checkbox" };
  return String(value || "").split(",").map((entry) => entry.trim()).filter(Boolean).map((entry, index) => {
    const [labelRaw, typeRaw, choices] = entry.split(":").map((part) => part.trim());
    const required = labelRaw?.endsWith("*") || false, label = (required ? labelRaw.slice(0, -1).trim() : labelRaw) || `Field ${index + 1}`;
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || `field_${index + 1}`;
    const type = typeMap[typeRaw?.toLowerCase()] || "short_text";
    return { id, label, type, required, options: ["select", "multi_select", "status"].includes(type) ? String(choices || "").split("|").map(value => value.trim()).filter(Boolean) : [], readOnly: false };
  });
}

function studioCurrent(el, state) {
  return studios.get(el) === state && el.isConnected && isCurrent(state.scope);
}

async function studioApi(el, state, path, options = {}) {
  if (!studioCurrent(el, state)) throw staleRequest();
  const payload = await api(path, options, state.scope);
  if (!studioCurrent(el, state)) throw staleRequest();
  return payload;
}

async function fetchVersions(el, state) {
  const payload = await studioApi(el, state, `/phantom-ai/customization/versions?tenant_id=${encodeURIComponent(state.scope.tenantId)}`);
  state.versions = payload.versions || [];
}

function bindStudio(el, state, opts) {
  el.querySelectorAll("[data-cust-open-records]").forEach(button => button.addEventListener("click", () => { if (studioCurrent(el, state)) window.dispatchEvent(new CustomEvent("pf:open-custom-records", { detail: { tenantId: state.scope.tenantId, objectId: button.dataset.custOpenRecords } })); }));
  el.querySelectorAll("[data-cust-field]").forEach((input) => {
    input.onchange = () => {
      setPath(state.draft, input.dataset.custField, input.value);
      state.preview = null;
    };
  });
  el.querySelectorAll("[data-cust-module-label]").forEach((input) => { input.onchange = () => { const module = state.draft.modules.find((item) => item.id === input.dataset.custModuleLabel); if (module) module.label = input.value; state.preview = null; }; });
  el.querySelectorAll("[data-cust-module-enabled]").forEach((input) => { input.onchange = () => { const module = state.draft.modules.find((item) => item.id === input.dataset.custModuleEnabled); if (module) module.enabled = input.checked; state.preview = null; }; });
  el.querySelectorAll("[data-cust-move]").forEach((button) => { button.onclick = () => {
    state.draft.modules = moveWorkspaceModule(state.draft.modules, button.dataset.custMove, Number(button.dataset.direction), moduleDefinitions);
    state.preview = null; renderStudio(el, state, opts);
    const next = el.querySelector(`[data-cust-move="${button.dataset.custMove}"][data-direction="${button.dataset.direction}"]`);
    (next && !next.disabled ? next : el.querySelector(`[data-cust-move="${button.dataset.custMove}"]:not(:disabled)`))?.focus();
  }; });
  el.querySelector("[data-cust-object-form]")?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!activeCapabilities.canManageDefinitions) return;
    const data = new FormData(event.currentTarget);
    const plural = String(data.get("plural") || "").trim();
    const singular = String(data.get("singular") || "").trim();
    const id = plural.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
    if (!id) return;
    state.draft.customObjects.push({ id, singularLabel: singular, pluralLabel: plural, icon: "db", fields: parseObjectFields(data.get("fields")), rolePermissions: { owner: ["view", "create", "edit", "delete", "export"], admin: ["view", "create", "edit"] } });
    state.preview = null;
    renderStudio(el, state, opts);
  });
  el.querySelectorAll("[data-cust-remove-object]").forEach((button) => { button.onclick = () => { if (!activeCapabilities.canManageDefinitions) return; state.draft.customObjects = state.draft.customObjects.filter((object) => object.id !== button.dataset.custRemoveObject); state.preview = null; renderStudio(el, state, opts); }; });
  const runPreview = async (patch = configurationPatch(state.draft)) => {
    if (state.busy || !studioCurrent(el, state) || !activeCapabilities.canManageConfiguration) return;
    state.busy = true; state.message = "Checking the workspace change…"; renderStudio(el, state, opts);
    try {
      const payload = await studioApi(el, state, "/phantom-ai/customization/preview", { method: "POST", body: JSON.stringify({ tenant_id: state.scope.tenantId, patch }) });
      state.preview = payload.preview; state.pendingPatch = patch; state.draft = clone(payload.preview.candidate); state.message = payload.preview.valid ? "Preview ready. Nothing has changed for the organization yet." : "Fix the highlighted items before publishing.";
    } catch (error) { state.preview = null; state.message = error.message; }
    state.busy = false; renderStudio(el, state, opts);
  };
  el.querySelector("[data-cust-preview]")?.addEventListener("click", () => runPreview());
  el.querySelector("[data-cust-publish]")?.addEventListener("click", async () => {
    if (state.busy || !state.preview?.valid || !studioCurrent(el, state) || !activeCapabilities.canManageConfiguration) return;
    state.busy = true; state.message = "Publishing this organization version…"; renderStudio(el, state, opts);
    try {
      const payload = await studioApi(el, state, "/phantom-ai/customization/publish", { method: "POST", body: JSON.stringify({ tenant_id: state.scope.tenantId, patch: state.pendingPatch || configurationPatch(state.draft), expected_version: state.baseVersion, summary: "Published from Workspace Studio" }) });
      activeConfiguration = payload.result.configuration; state.baseVersion = activeConfiguration.version; state.draft = clone(activeConfiguration); state.preview = null; state.pendingPatch = null; state.message = `Version ${activeConfiguration.version} is live for this organization.`; applyOrganizationCustomization(activeConfiguration); if (typeof opts.onApplied === "function") opts.onApplied(activeConfiguration); await fetchVersions(el, state).catch(() => {});
    } catch (error) { state.message = error.message; }
    state.busy = false; renderStudio(el, state, opts);
  });
  el.querySelector("[data-cust-ai-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault(); if (state.busy || !studioCurrent(el, state) || !activeCapabilities.canManageConfiguration) return; const message = new FormData(event.currentTarget).get("message"); if (!String(message || "").trim()) return;
    state.busy = true; state.message = "Phantom is mapping that request to safe workspace settings…"; renderStudio(el, state, opts);
    try { const payload = await studioApi(el, state, "/phantom-ai/customization/assistant-plan", { method: "POST", body: JSON.stringify({ tenant_id: state.scope.tenantId, message }) }); if (!activeCapabilities.canManageDefinitions && ["customObjects", "forms", "workflows", "dashboards"].some(key => Object.hasOwn(payload.plan.patch, key))) throw Error("Current workspace permission is required to change record definitions."); state.preview = payload.preview; state.pendingPatch = payload.plan.patch; state.draft = clone(payload.preview.candidate); state.message = payload.plan.explanations.join(" "); }
    catch (error) { state.message = error.message; }
    state.busy = false; renderStudio(el, state, opts);
  });
  el.querySelectorAll("[data-cust-rollback]").forEach((button) => { button.onclick = async () => { if (state.busy || !studioCurrent(el, state) || !activeCapabilities.canManageDefinitions) return; state.busy = true; state.message = `Restoring version ${button.dataset.custRollback}…`; renderStudio(el, state, opts); try { const payload = await studioApi(el, state, "/phantom-ai/customization/rollback", { method: "POST", body: JSON.stringify({ tenant_id: state.scope.tenantId, version: Number(button.dataset.custRollback) }) }); activeConfiguration = payload.result.configuration; state.baseVersion = activeConfiguration.version; state.draft = clone(activeConfiguration); state.preview = null; state.pendingPatch = null; applyOrganizationCustomization(activeConfiguration); state.message = `Restored as version ${activeConfiguration.version}.`; if (typeof opts.onApplied === "function") opts.onApplied(activeConfiguration); await fetchVersions(el, state).catch(() => {}); } catch (error) { state.message = error.message; } state.busy = false; renderStudio(el, state, opts); }; });
  el.querySelector("[data-cust-defaults]")?.addEventListener("click", async () => {
    if (state.busy || !studioCurrent(el, state) || !activeCapabilities.canManageDefinitions) return;
    if (!window.confirm("Restore the PhantomForce workspace layout? Organization records and files will stay intact.")) return;
    state.busy = true; state.message = "Restoring safe defaults…"; renderStudio(el, state, opts);
    try { const payload = await studioApi(el, state, "/phantom-ai/customization/reset", { method: "POST", body: JSON.stringify({ tenant_id: state.scope.tenantId }) }); activeConfiguration = payload.result.configuration; state.baseVersion = activeConfiguration.version; state.draft = clone(activeConfiguration); state.preview = null; state.pendingPatch = null; applyOrganizationCustomization(activeConfiguration); state.message = "PhantomForce defaults restored. Organization data was not deleted."; if (typeof opts.onApplied === "function") opts.onApplied(activeConfiguration); await fetchVersions(el, state).catch(() => {}); } catch (error) { state.message = error.message; }
    state.busy = false; renderStudio(el, state, opts);
  });
}

export async function renderCustomizationStudio(el, opts = {}) {
  for (const [element] of studios) if (!element.isConnected) studios.delete(element);
  const state = { scope: captureScope(), draft: null, baseVersion: null, versions: [], preview: null, pendingPatch: null, busy: false, message: "" };
  studios.set(el, state);
  el.innerHTML = `<div class="cust-loading">Loading this organization’s workspace settings…</div>`;
  if (!activeConfiguration || activeConfiguration.tenantId !== currentTenantId()) await loadOrganizationCustomization();
  if (!studioCurrent(el, state)) return;
  if (!activeConfiguration || activeConfiguration.tenantId !== state.scope.tenantId) activeConfiguration = defaultConfiguration();
  state.draft = clone(activeConfiguration); state.baseVersion = activeConfiguration.version;
  try { await fetchVersions(el, state); } catch { state.versions = []; }
  renderStudio(el, state, opts);
}
