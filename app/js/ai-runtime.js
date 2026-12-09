import { currentTenantId, ctx, session } from "./store.js?v=phantom-live-20261209-295";

export const AI_PUBLIC_TO_BACKEND = Object.freeze({
  deepseek: "deepseek_api",
  local: "local_ollama",
  private: "codex_cli",
  claude: "claude_cli",
  openrouter: "openrouter_glm",
  chatgpt: "chatgpt_bridge",
  hermes: "hermes",
});

export const AI_BACKEND_TO_PUBLIC = Object.freeze(Object.fromEntries(
  Object.entries(AI_PUBLIC_TO_BACKEND).map(([publicId, backendId]) => [backendId, publicId]),
));

const BACKEND_DEFAULT_MODELS = Object.freeze({
  deepseek_api: "deepseek-v4-flash",
  local_ollama: "local-auto",
  codex_cli: "gpt-5.5",
  claude_cli: "default",
  openrouter_glm: "z-ai/glm-5.3",
  chatgpt_bridge: "chatgpt-standard",
  hermes: "automatic",
});

const initialRuntimeState = () => ({
  loaded: false,
  loading: false,
  saving: false,
  refreshing: false,
  error: null,
  errorKind: null,
  source: "default",
  canManage: false,
  tenantId: "",
  config: null,
  providerManager: null,
  providerCredentials: null,
  audit: [],
  usage: {
    loaded: false,
    loading: false,
    error: null,
    range: "30d",
    data: null,
  },
});
const runtimeState = initialRuntimeState();

const providerModelCatalogs = {
  openrouter_glm: {
    loaded: false,
    loading: false,
    error: null,
    configured: false,
    dynamic: false,
    models: [],
  },
};

const initialHermesState = () => ({
  loaded: false,
  loading: false,
  error: null,
  errorKind: null,
  online: false,
  version: "",
  currentProvider: "",
  currentModel: "",
  providers: [],
  toolsets: [],
  toolsAvailable: 0,
  skills: { count: 0, names: [] },
  features: [],
});
const hermesBackendState = initialHermesState();

let pendingHermesBackendLoad = null;

let pendingSave = Promise.resolve(null);
let pendingLoad = null;
let pendingUsageLoad = null;
const AI_USAGE_REQUEST_TIMEOUT_MS = 10_000;
const AI_STATUS_REQUEST_TIMEOUT_MS = 10_000;
const requestControllers = new Set();
let activeScope = null;

// Readiness and model catalogues belong to this exact native sign-in, not to
// the module or the machine. A late response must never populate a new scope.
function readScope() {
  const saved = session.get?.() ?? null;
  const identity = ctx.session ?? null;
  const tenantId = currentTenantId();
  const token = session.token?.() || "";
  const sessionId = identity?.sessionId || saved?.sessionId || "";
  return { tenantId, token, sessionId, key: JSON.stringify([tenantId, token, sessionId, saved, identity]) };
}

function clearRuntimeScope() {
  activeScope = null;
  for (const controller of requestControllers) controller.abort();
  requestControllers.clear();
  Object.assign(runtimeState, initialRuntimeState());
  Object.assign(hermesBackendState, initialHermesState());
  for (const state of Object.values(providerModelCatalogs)) {
    Object.assign(state, { loaded: false, loading: false, error: null, configured: false, dynamic: false, models: [] });
  }
  pendingLoad = pendingUsageLoad = pendingHermesBackendLoad = null;
  pendingSave = Promise.resolve(null);
}

function currentScope() {
  const scope = readScope();
  if (!activeScope || activeScope.key !== scope.key) {
    clearRuntimeScope();
    activeScope = scope;
  }
  return activeScope;
}

function scopeChanged() {
  return Object.assign(new Error("The workspace or sign-in changed. Check AI status again."), { name: "AbortError", code: "AI_SCOPE_CHANGED" });
}

function assertScope(scope) {
  if (currentScope() !== scope) throw scopeChanged();
}

// A UI continuation may retain this guard without receiving any identity or
// credential material. It also fences an A→B→A scope cycle.
export function captureAiRuntimeScope() {
  const scope = currentScope();
  return () => currentScope() === scope;
}

function errorKind(error) {
  if (error?.status === 401) return "auth_required";
  if (error?.status === 403) return "access_required";
  if (error?.code === "BUSINESS_AI_CONNECTION_REQUIRED") return "connection_required";
  if (error?.code === "AI_RESPONSE_INVALID") return "unverified";
  if (error?.status === 409) return "connection_required";
  return "unreachable";
}

function statusError(error) {
  const kind = errorKind(error);
  const messages = {
    auth_required: "Sign in again to check this organization's AI connection.",
    access_required: "Current access does not allow this AI status check.",
    connection_required: "Connect a private AI runtime for this business, or select its own API provider.",
    unverified: "AI status could not be verified. Check the connection again.",
    unreachable: "The AI status service did not respond. Check the connection again.",
  };
  return { error: messages[kind], errorKind: kind };
}

function denyScopeAccess(scope, error) {
  if (![401, 403].includes(error?.status)) return;
  assertScope(scope);
  clearRuntimeScope();
  activeScope = readScope();
  Object.assign(runtimeState, { loaded: true, tenantId: activeScope.tenantId }, statusError(error));
  Object.assign(hermesBackendState, { loaded: true }, statusError(error));
  error.aiAccessDenied = true;
}

if (typeof window !== "undefined") {
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, clearRuntimeScope);
  window.addEventListener("storage", () => { currentScope(); });
}

function headers(json, scope) {
  return {
    ...(scope.token ? { Authorization: `Bearer ${scope.token}` } : {}),
    ...(scope.sessionId ? { "x-phantomforce-session": scope.sessionId } : {}),
    "x-phantomforce-business": scope.tenantId,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function modelFor(route, publicId, backendId) {
  const selected = String(route?.models?.[publicId] || "").trim();
  if (publicId === "private") {
    if (selected === "private-default") return "gpt-5.5";
    if (selected === "private-fast") return "gpt-5.5-instant";
    if (selected === "private-high") return "gpt-5.6-sol";
  }
  if (publicId === "claude") {
    if (selected === "claude-cli") return "default";
    if (selected === "claude-sonnet") return "sonnet";
    if (selected === "claude-opus") return "opus";
  }
  if (publicId === "openrouter" && selected === "openrouter-auto") return "openrouter/auto";
  return selected || BACKEND_DEFAULT_MODELS[backendId];
}

function selectedPublicProviders(route) {
  const configured = Array.isArray(route?.selectedProviders) && route.selectedProviders.length
    ? route.selectedProviders
    : [route?.provider || "local"];
  const selected = [...new Set(configured.filter((id) => AI_PUBLIC_TO_BACKEND[id]))];
  if (route?.providerMode === "smart") return Object.keys(AI_PUBLIC_TO_BACKEND);
  if (route?.providerMode === "single") return [AI_PUBLIC_TO_BACKEND[route?.provider] ? route.provider : "local"];
  return selected.length ? selected : ["local"];
}

function buildRouteConfig(route = {}) {
  const publicProviders = selectedPublicProviders(route);
  const primaryPublicId = publicProviders.includes(route.provider) ? route.provider : publicProviders[0];
  const primaryProviderId = AI_PUBLIC_TO_BACKEND[primaryPublicId] || "local_ollama";
  const models = Object.fromEntries(Object.entries(AI_PUBLIC_TO_BACKEND).map(([publicId, backendId]) => [
    backendId,
    modelFor(route, publicId, backendId),
  ]));
  return {
    mode: ["single", "multiple", "smart"].includes(route.providerMode) ? route.providerMode : "smart",
    primary_provider_id: primaryProviderId,
    allowed_provider_ids: publicProviders.map((id) => AI_PUBLIC_TO_BACKEND[id]),
    models,
    fallback_enabled: route.providerMode !== "single",
  };
}

export function buildAiRuntimeConfig(settings = {}) {
  return {
    tenant_id: currentTenantId(),
    ...buildRouteConfig(settings),
    phantom_bot: buildRouteConfig(settings.phantomBot || settings),
  };
}

function routeForSurface(config, surface) {
  const normalized = String(surface || "").trim().toLowerCase();
  return normalized === "phantombot" || normalized.startsWith("phantombot:")
    ? config.phantom_bot
    : config;
}

export function buildAiRuntimeRequest(settings, surface) {
  const config = buildAiRuntimeConfig(settings);
  const route = routeForSurface(config, surface);
  const primaryPublicId = AI_BACKEND_TO_PUBLIC[route.primary_provider_id] || "local";
  const laneByPublicId = {
    deepseek: "deepseek_v4",
    local: "local_ollama",
    private: "codex",
    claude: "claude_cli",
    openrouter: "glm_5_2",
    chatgpt: "chatgpt_bridge",
    hermes: "hermes",
  };
  return {
    runtime_config: true,
    runtime_surface: String(surface || "unknown").slice(0, 80),
    provider: route.primary_provider_id === "openrouter_glm" ? "openrouter_glm" : "phantom",
    admin_model: laneByPublicId[primaryPublicId],
    model_lane: laneByPublicId[primaryPublicId],
    requested_model: route.models[route.primary_provider_id],
    allow_provider_fallback: route.fallback_enabled,
    allowed_providers: route.allowed_provider_ids,
  };
}

function applyPayload(payload, scope) {
  assertScope(scope);
  if (payload?.tenant_id !== scope.tenantId || payload?.config?.tenant_id && payload.config.tenant_id !== scope.tenantId) {
    throw Object.assign(new Error("AI status returned a different workspace."), { code: "AI_RESPONSE_INVALID" });
  }
  runtimeState.loaded = true;
  runtimeState.loading = false;
  runtimeState.saving = false;
  runtimeState.refreshing = false;
  runtimeState.error = null;
  runtimeState.errorKind = null;
  runtimeState.source = payload?.source || "default";
  runtimeState.canManage = Boolean(payload?.can_manage);
  runtimeState.tenantId = scope.tenantId;
  runtimeState.config = payload?.config || null;
  runtimeState.providerManager = payload?.provider_manager || null;
  runtimeState.providerCredentials = payload?.provider_credentials || runtimeState.providerCredentials;
  runtimeState.audit = Array.isArray(payload?.audit) ? payload.audit : runtimeState.audit;
  return payload;
}

async function request(path, options = {}, scope = currentScope()) {
  assertScope(scope);
  const { timeoutMs = 0, requireOk = true, ...fetchOptions } = options;
  const timeoutController = new AbortController();
  requestControllers.add(timeoutController);
  let timedOut = false;
  const deadline = timeoutMs > 0 ? timeoutMs : AI_STATUS_REQUEST_TIMEOUT_MS;
  const timeoutId = setTimeout(() => { timedOut = true; timeoutController.abort(); }, deadline);
  try {
    const response = await fetch(path, {
      ...fetchOptions,
      cache: "no-store",
      signal: timeoutController.signal,
      headers: { ...headers(Boolean(fetchOptions.body), scope), ...(fetchOptions.headers || {}) },
    });
    assertScope(scope);
    const payload = await response.json().catch(() => null);
    assertScope(scope);
    if (!response.ok) {
      const error = new Error(typeof payload?.error === "string" ? payload.error : `AI brain request failed (${response.status}).`);
      error.status = response.status;
      error.code = typeof payload?.code === "string" ? payload.code : "";
      throw error;
    }
    if (!payload || typeof payload !== "object" || requireOk && payload.ok !== true) throw Object.assign(new Error("AI status response could not be verified."), { code: "AI_RESPONSE_INVALID" });
    return payload;
  } catch (error) {
    assertScope(scope);
    denyScopeAccess(scope, error);
    if (timedOut) {
      throw Object.assign(new Error("The AI status request timed out. Check the connection again."), { code: "AI_STATUS_TIMEOUT" });
    }
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    requestControllers.delete(timeoutController);
  }
}

// Existing auxiliary AI settings reads share the same abort, identity, denial
// and timeout fences. This narrow surface cannot submit prompts or mutations.
export function requestAiSettingsStatus(path) {
  if (!["/phantom-ai/local-models/status", "/phantom-ai/agent-assist/status", "/api/creative-engine/status"].includes(path)) throw new Error("Unsupported AI status endpoint.");
  return request(path, { requireOk: path !== "/api/creative-engine/status" });
}

export function loadAiRuntimeConfig({ force = false } = {}) {
  const scope = currentScope(), { tenantId } = scope;
  if (!force && runtimeState.loaded && runtimeState.tenantId === tenantId && !runtimeState.error) return Promise.resolve(runtimeState);
  if (runtimeState.loading && pendingLoad) return pendingLoad;
  runtimeState.loading = true;
  runtimeState.error = null;
  runtimeState.errorKind = null;
  const operation = request(`/phantom-ai/runtime/config?tenant_id=${encodeURIComponent(tenantId)}`, {}, scope)
    .then((payload) => applyPayload(payload, scope))
    .catch((error) => {
      if (error?.aiAccessDenied) throw error;
      assertScope(scope);
      Object.assign(runtimeState, initialRuntimeState(), { tenantId });
      runtimeState.loaded = true;
      runtimeState.loading = false;
      Object.assign(runtimeState, statusError(error));
      throw error;
    });
  pendingLoad = operation;
  void operation.finally(() => {
    if (pendingLoad === operation) pendingLoad = null;
  }).catch(() => null);
  return operation;
}

export function persistAiRuntimeConfig(settings) {
  const scope = currentScope();
  const config = buildAiRuntimeConfig(settings);
  runtimeState.saving = true;
  runtimeState.error = null;
  const save = async () => {
    assertScope(scope);
    const expectedVersion = runtimeState.tenantId === config.tenant_id && runtimeState.config?.version
      ? runtimeState.config.version
      : undefined;
    try {
      return applyPayload(await request("/phantom-ai/runtime/config", {
        method: "PUT",
        body: JSON.stringify({ ...config, ...(expectedVersion ? { expected_version: expectedVersion } : {}) }),
      }, scope), scope);
    } catch (error) {
      if (error?.aiAccessDenied) throw error;
      assertScope(scope);
      if (error?.status === 409) {
        await loadAiRuntimeConfig({ force: true });
        assertScope(scope);
        return applyPayload(await request("/phantom-ai/runtime/config", {
          method: "PUT",
          body: JSON.stringify({ ...config, expected_version: runtimeState.config?.version }),
        }, scope), scope);
      }
      runtimeState.saving = false;
      runtimeState.error = error instanceof Error ? error.message : "AI brain settings could not be saved.";
      throw error;
    }
  };
  pendingSave = pendingSave.catch(() => null).then(save);
  return pendingSave;
}

export async function waitForAiRuntimeSave() {
  currentScope();
  try { await pendingSave; } catch { /* The request will surface the saved server state or provider error truthfully. */ }
}

export async function refreshAiRuntimeProviders() {
  const scope = currentScope();
  runtimeState.refreshing = true;
  runtimeState.error = null;
  try {
    const payload = applyPayload(await request("/phantom-ai/runtime/providers/refresh", {
      method: "POST",
      body: JSON.stringify({ tenant_id: scope.tenantId }),
    }, scope), scope);
    assertScope(scope);
    await loadAiRuntimeUsage({ range: runtimeState.usage.range, force: true }).catch(() => null);
    assertScope(scope);
    return payload;
  } catch (error) {
    if (error?.aiAccessDenied) throw error;
    assertScope(scope);
    runtimeState.refreshing = false;
    runtimeState.error = error instanceof Error ? error.message : "Provider health checks could not run.";
    throw error;
  }
}

export async function saveAiProviderCredential(providerId, apiKey) {
  const scope = currentScope();
  const payload = await request("/phantom-ai/runtime/credentials", {
    method: "PUT",
    body: JSON.stringify({ tenant_id: scope.tenantId, provider_id: providerId, api_key: apiKey }),
  }, scope);
  assertScope(scope);
  await loadAiRuntimeConfig({ force: true });
  assertScope(scope);
  await loadAiRuntimeUsage({ range: runtimeState.usage.range, force: true }).catch(() => null);
  assertScope(scope);
  return payload;
}

export async function removeAiProviderCredential(providerId) {
  const scope = currentScope();
  const payload = await request("/phantom-ai/runtime/credentials", {
    method: "DELETE",
    body: JSON.stringify({ tenant_id: scope.tenantId, provider_id: providerId }),
  }, scope);
  assertScope(scope);
  await loadAiRuntimeConfig({ force: true });
  assertScope(scope);
  await loadAiRuntimeUsage({ range: runtimeState.usage.range, force: true }).catch(() => null);
  assertScope(scope);
  return payload;
}

export function loadAiRuntimeUsage({ range = "30d", force = false } = {}) {
  const normalizedRange = ["7d", "30d", "90d"].includes(range) ? range : "30d";
  const scope = currentScope(), { tenantId } = scope;
  if (!force && runtimeState.usage.loaded && runtimeState.tenantId === tenantId && runtimeState.usage.range === normalizedRange && !runtimeState.usage.error) {
    return Promise.resolve(runtimeState.usage.data);
  }
  if (runtimeState.usage.loading && pendingUsageLoad) return pendingUsageLoad;
  runtimeState.usage.loading = true;
  runtimeState.usage.error = null;
  runtimeState.usage.range = normalizedRange;
  const query = new URLSearchParams({ tenant_id: tenantId, range: normalizedRange, refresh: force ? "true" : "false" });
  const operation = request(`/phantom-ai/runtime/usage?${query.toString()}`, { timeoutMs: AI_USAGE_REQUEST_TIMEOUT_MS }, scope)
    .then((payload) => {
      assertScope(scope);
      if (payload.tenant_id !== tenantId) throw Object.assign(new Error("AI usage returned a different workspace."), { code: "AI_RESPONSE_INVALID" });
      runtimeState.usage.loaded = true;
      runtimeState.usage.loading = false;
      runtimeState.usage.error = null;
      runtimeState.usage.data = payload;
      return payload;
    })
    .catch((error) => {
      if (error?.aiAccessDenied) throw error;
      assertScope(scope);
      runtimeState.usage.loaded = true;
      runtimeState.usage.loading = false;
      runtimeState.usage.error = error instanceof Error ? error.message : "AI usage analytics could not be read.";
      throw error;
    });
  pendingUsageLoad = operation;
  void operation.finally(() => {
    if (pendingUsageLoad === operation) pendingUsageLoad = null;
  }).catch(() => null);
  return operation;
}

export function getAiProviderModelCatalog(providerId) {
  currentScope();
  const state = providerModelCatalogs[providerId];
  return state
    ? { ...state, models: state.models.map((model) => ({ ...model, pricing: { ...(model.pricing || {}) } })) }
    : { loaded: false, loading: false, error: "This provider does not publish a model catalogue.", configured: false, dynamic: false, models: [] };
}

export function getHermesBackendState() {
  currentScope();
  return structuredClone(hermesBackendState);
}

function applyHermesBackend(payload, scope) {
  assertScope(scope);
  const backend = payload?.backend;
  if (!backend || typeof backend.online !== "boolean" || !Array.isArray(backend.providers) || !Array.isArray(backend.toolsets)) throw Object.assign(new Error("Hermes status could not be verified."), { code: "AI_RESPONSE_INVALID" });
  hermesBackendState.loaded = true;
  hermesBackendState.loading = false;
  hermesBackendState.error = backend.error || null;
  hermesBackendState.errorKind = backend.online ? null : "unreachable";
  hermesBackendState.online = Boolean(backend.online);
  hermesBackendState.version = String(backend.version || "");
  hermesBackendState.currentProvider = String(backend.current_provider || "");
  hermesBackendState.currentModel = String(backend.current_model || "");
  hermesBackendState.providers = Array.isArray(backend.providers) ? backend.providers : [];
  hermesBackendState.toolsets = Array.isArray(backend.toolsets) ? backend.toolsets : [];
  hermesBackendState.toolsAvailable = Number(backend.tools_available || 0);
  hermesBackendState.skills = backend.skills && typeof backend.skills === "object" ? backend.skills : { count: 0, names: [] };
  hermesBackendState.features = Array.isArray(backend.features) ? backend.features : [];
  return getHermesBackendState();
}

export function loadHermesBackend({ force = false, recheck = false } = {}) {
  const scope = currentScope();
  if (hermesBackendState.loading && pendingHermesBackendLoad) return pendingHermesBackendLoad;
  if (!force && !recheck && hermesBackendState.loaded && hermesBackendState.online) return Promise.resolve(getHermesBackendState());
  hermesBackendState.loading = true;
  hermesBackendState.error = null;
  hermesBackendState.errorKind = null;
  const operation = request(`/phantom-ai/hermes/backend?refresh=${force ? "true" : "false"}`, { timeoutMs: 30_000 }, scope)
    .then((payload) => applyHermesBackend(payload, scope))
    .catch((error) => {
      if (error?.aiAccessDenied) throw error;
      assertScope(scope);
      Object.assign(hermesBackendState, initialHermesState());
      hermesBackendState.loaded = true;
      hermesBackendState.loading = false;
      hermesBackendState.online = false;
      Object.assign(hermesBackendState, statusError(error));
      throw error;
    });
  pendingHermesBackendLoad = operation;
  void operation.finally(() => {
    if (pendingHermesBackendLoad === operation) pendingHermesBackendLoad = null;
  }).catch(() => null);
  return operation;
}

export function getHermesBackendModels() {
  currentScope();
  return hermesBackendState.providers
    .filter((provider) => provider?.authenticated)
    .flatMap((provider) => (Array.isArray(provider.models) ? provider.models : []).map((model) => ({
      ...model,
      providerId: provider.id,
      providerName: provider.name,
      selectionId: `${provider.id}::${model.id}`,
    })));
}

export async function loadAiProviderModels(providerId, { force = false } = {}) {
  const scope = currentScope();
  const state = providerModelCatalogs[providerId];
  if (!state) throw new Error("This provider does not publish a model catalogue.");
  if (state.loading) return getAiProviderModelCatalog(providerId);
  if (!force && state.loaded && !state.error) return getAiProviderModelCatalog(providerId);
  state.loading = true;
  state.error = null;
  try {
    const payload = await request(`/phantom-ai/runtime/models?tenant_id=${encodeURIComponent(scope.tenantId)}&provider_id=${encodeURIComponent(providerId)}`, {}, scope);
    assertScope(scope);
    if (payload.tenant_id !== scope.tenantId) throw Object.assign(new Error("AI models returned a different workspace."), { code: "AI_RESPONSE_INVALID" });
    state.loaded = true;
    state.loading = false;
    state.configured = Boolean(payload.configured);
    state.dynamic = Boolean(payload.dynamic);
    state.models = Array.isArray(payload.models) ? payload.models.filter((model) => model && typeof model.id === "string") : [];
    return getAiProviderModelCatalog(providerId);
  } catch (error) {
    if (error?.aiAccessDenied) throw error;
    assertScope(scope);
    state.loaded = true;
    state.loading = false;
    state.error = error instanceof Error ? error.message : "Provider models could not be loaded.";
    throw error;
  }
}

export function getAiRuntimeState() {
  currentScope();
  return {
    ...runtimeState,
    config: runtimeState.config ? {
      ...runtimeState.config,
      models: { ...runtimeState.config.models },
      phantom_bot: runtimeState.config.phantom_bot ? {
        ...runtimeState.config.phantom_bot,
        models: { ...runtimeState.config.phantom_bot.models },
        allowed_provider_ids: [...(runtimeState.config.phantom_bot.allowed_provider_ids || [])],
      } : null,
    } : null,
    providerManager: runtimeState.providerManager ? { ...runtimeState.providerManager, providers: [...(runtimeState.providerManager.providers || [])] } : null,
    providerCredentials: runtimeState.providerCredentials ? { ...runtimeState.providerCredentials } : null,
    audit: [...runtimeState.audit],
    usage: {
      ...runtimeState.usage,
      data: runtimeState.usage.data ? structuredClone(runtimeState.usage.data) : null,
    },
  };
}

export function settingsFromAiRuntimeConfig(settings, config) {
  if (!config) return settings;
  const applyRoute = (current, route) => {
    const publicProvider = AI_BACKEND_TO_PUBLIC[route?.primary_provider_id] || current?.provider || "local";
    const selectedProviders = (route?.allowed_provider_ids || []).map((id) => AI_BACKEND_TO_PUBLIC[id]).filter(Boolean);
    const models = { ...(current?.models || {}) };
    for (const [backendId, model] of Object.entries(route?.models || {})) {
      const publicId = AI_BACKEND_TO_PUBLIC[backendId];
      if (publicId) models[publicId] = model;
    }
    return {
      ...current,
      provider: publicProvider,
      providerMode: route?.mode || current?.providerMode,
      selectedProviders: selectedProviders.length ? selectedProviders : [publicProvider],
      models,
    };
  };
  const platform = applyRoute(settings, config);
  return {
    ...platform,
    phantomBot: applyRoute(settings.phantomBot || settings, config.phantom_bot || config),
  };
}
