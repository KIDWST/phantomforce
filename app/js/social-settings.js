/* Provider-verified social accounts. Public references never imply authorization. */
import { createGenericSocialOAuthClient, createGenericSocialPopupFlow, createGenericSocialAccountFlows, GENERIC_SOCIAL_CHANGED_EVENT } from "./social-oauth-client.js?v=phantom-live-20261211-296";
import { currentTenantId, session as accessSession } from "./store.js?v=phantom-live-20261211-296";
import { loadSocialAccounts, saveSocialAccounts } from "./contenthub.js?v=phantom-live-20261211-296";
import { socialConnectorsFromResponse } from "./social-connection-state.js?v=phantom-live-20261211-296";
import { renderYouTubeWorkspaceSettings } from "./youtube-workspace-settings.js?v=phantom-live-20261211-296";
import { openGmailProviderSetup } from "./gmail-provider-setup.js?v=phantom-live-20261211-296";
import { renderInstagramSettings } from "./instagram-settings.js?v=phantom-live-20261211-296";
import { renderFacebookPagesSettings } from "./facebook-pages-settings.js?v=phantom-live-20261211-296";
import { openMetaProviderSetup } from "./meta-provider-setup.js?v=phantom-live-20261211-296";
import { focusBusinessConnection } from "./business-connection-focus.js?v=phantom-live-20261211-296";
import { createMetricoolAnalyticsClient } from "./metricool-analytics.js?v=phantom-live-20261211-296";

const API = "/phantom-ai/ops/social-oauth";
const esc = (value = "") => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const scopeKey = () => JSON.stringify([currentTenantId(), accessSession.token?.() || "", accessSession.get?.()?.sessionId || "", accessSession.get?.()?.userId || ""]);
const genericProviders = new Set(["tiktok", "x", "linkedin", "pinterest"]);
const nativeProviders = ["instagram", "facebook", "youtube"];
const metricoolNetworks = { instagram: "Instagram", facebook: "Facebook", youtube: "YouTube", tiktok: "TikTok" };
let mounted = null;
function canManageSocialProviderApps() {
  const user = accessSession.get?.();
  return Boolean(user?.canManageAccess || user?.isSuperAdmin);
}

export function renderSocialSettings(el, opts = {}) {
  mounted?.destroy();
  const tenantId = currentTenantId(), scope = scopeKey(), owner = canManageSocialProviderApps();
  const requests = new Set();
  const state = { loaded: false, loading: false, canManage: false, error: "", notice: "", connectors: [], selections: [], setup: null, setupError: "", setupOpen: "", busy: "", pending: "", handoff: null, handoffs: [], confirmDisconnect: "" };
  const nativeStatus = new Map(), showMetricool = opts.standalone && tenantId === "client-chicagoshots";
  let metricoolClient, metricoolRequest, metricoolData = null, metricoolStatus = "Checking Metricool…";
  let disposed = false, oauthClient = null, oauthFlow = null, accountFlows = null, statusRequest = null, youtubeController = null, facebookController = null, instagramController = null;
  const selectedProvider = ['youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest'].includes(opts.selectedProvider) ? opts.selectedProvider : '';
  let directStarted = !showMetricool || Boolean(selectedProvider);
  let selectionFocused = false;
  const active = () => !disposed && mounted === controller && el.isConnected && scope === scopeKey();
  const platformSetupScope = () => ({ getTenant: currentTenantId, getToken: () => accessSession.token?.() || "", getSessionId: () => accessSession.get?.()?.sessionId || "",
    getIdentity: () => JSON.stringify([accessSession.token?.() || "", accessSession.get?.()?.sessionId || "", accessSession.get?.()?.userId || ""]) });
  const controller = { refresh: refreshSocialOAuthStatus, destroy() {
    if (disposed) return; disposed = true;
    oauthFlow?.destroy(); accountFlows?.destroy(); oauthClient?.destroy(); metricoolClient?.destroy();
    requests.forEach(request => request.abort());
    youtubeController?.destroy(); youtubeController = null;
    facebookController?.destroy(); facebookController = null;
    instagramController?.destroy(); instagramController = null;
    window.removeEventListener(GENERIC_SOCIAL_CHANGED_EVENT, onConnectionChange);
    window.removeEventListener("focus", onReturn);
    window.removeEventListener("pf:business-switch-start", controller.destroy);
    window.removeEventListener("pf:session-change", controller.destroy);
    window.removeEventListener("pagehide", controller.destroy);
    state.connectors = []; state.selections = []; state.handoff = null; state.handoffs = []; nativeStatus.clear(); metricoolData = null; metricoolStatus = ""; el.innerHTML = "";
  } };
  mounted = controller;

  async function checkMetricool({ refresh = false } = {}) {
    if (!showMetricool || !active() || metricoolRequest) return;
    metricoolStatus = "Checking Metricool…";
    if (!metricoolClient?.active()) metricoolClient = createMetricoolAnalyticsClient({ ...platformSetupScope(), isActive: active });
    const saved = metricoolData?.connection;
    const canRefresh = refresh && metricoolData?.canManage && saved && !saved.pending && ['authorized', 'ready', 'attention'].includes(saved.state);
    metricoolRequest = canRefresh ? metricoolClient.accounts(saved.version).catch(error => {
      if (active() && error.status === 409) return metricoolClient.load();
      throw error;
    }) : metricoolClient.load();
    updateConnectionSummary();
    try {
      const result = await metricoolRequest;
      if (active()) {
        const { connection } = result;
        metricoolData = result;
        metricoolStatus = connection.state === "disconnected" ? "No Metricool account is authorized for ChicagoShots."
          : connection.pending ? "Metricool sign-in in progress"
          : connection.state === "attention" ? "Metricool needs attention. Refresh accounts to verify the saved coverage."
          : connection.selectedBrand ? "Metricool connected"
          : "Metricool authorized. Choose the ChicagoShots brand in Analytics.";
      }
    } catch (error) {
      if (active()) {
        if (error.status === 401 || error.status === 403) metricoolData = null;
        metricoolStatus = error.status === 401 ? "Sign in again to check Metricool."
          : error.status === 403 ? "Workspace owner or admin access required"
          : metricoolData ? "Metricool status unavailable. Showing saved coverage." : "Metricool status unavailable";
      }
    } finally {
      metricoolRequest = null;
      updateConnectionSummary();
    }
  }

  function updateConnectionSummary() {
    if (!active()) return;
    const generic = state.connectors.filter(row => genericProviders.has(row.id));
    const observed = [...nativeStatus.values()].filter(Boolean);
    const checked = generic.length + observed.length;
    const authorized = generic.flatMap(row => row.multiAccount ? row.accounts : [row]).filter(row => row.configured).length
      + observed.reduce((total, row) => total + row.authorized, 0);
    const setupRequired = generic.filter(row => row.multiAccount ? row.setup.state === "configuration_required" : !row.oauthConfigured).length
      + observed.filter(row => row.setupRequired).length;
    const brand = metricoolData?.connection.selectedBrand;
    const networks = brand ? metricoolData.connection.networks : undefined;
    const values = {
      "social-authorized": checked ? authorized : "—",
      "social-setup-needed": checked ? setupRequired : "—",
      "social-providers-checked": checked,
      "social-metricool-status": metricoolStatus,
      "social-metricool-brand": brand?.name || "",
      "social-metricool-network-count": networks?.length ?? "—",
      "social-metricool-reports": brand ? metricoolData.reports.length : "—",
    };
    for (const [name, value] of Object.entries(values)) {
      const node = el.querySelector(`[data-${name}]`);
      if (node) node.textContent = String(value);
    }
    const refresh = el.querySelector('[data-social-metricool-refresh]');
    if (refresh) {
      refresh.disabled = Boolean(metricoolRequest);
      refresh.textContent = metricoolRequest ? 'Checking Metricool…' : brand && metricoolData.canManage ? 'Refresh Metricool accounts' : 'Check Metricool status';
    }
    const list = el.querySelector('[data-social-metricool-networks]');
    if (!list) return;
    const reported = new Set(metricoolData?.reports.map(report => report.network));
    const known = networks ?? [...reported];
    list.innerHTML = known.length ? `<ul aria-label="Metricool networks">${known.map(network => `<li><strong>${metricoolNetworks[network]}</strong><span>${networks ? 'Linked via Metricool' : 'Saved report'}</span></li>`).join('')}</ul>`
      : brand && networks ? '<p>The saved brand has no linked networks supported here.</p>'
      : brand ? '<p>Refresh accounts to check the linked networks.</p>' : '';
  }

  function onNativeConnectionStatus(provider, summary) {
    if (!active()) return;
    nativeStatus.set(provider, summary);
    updateConnectionSummary();
  }

  async function api(path, body, scoped = true) {
    if (!active()) throw new Error("The business changed. Reopen Social accounts.");
    const abort = new AbortController(); requests.add(abort);
    const timeout = setTimeout(() => abort.abort(), 20000);
    const token = accessSession.token?.(), sessionId = accessSession.get?.()?.sessionId;
    try {
      const response = await fetch(path, { method: body ? "POST" : "GET", cache: "no-store", signal: abort.signal,
        headers: { "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify({ ...body, ...(scoped ? { tenant_id: tenantId } : {}) }) } : {}) });
      const json = await response.json().catch(() => ({}));
      if (!active()) throw new Error("The business changed. Reopen Social accounts.");
      if (scoped && json.tenant_id && json.tenant_id !== tenantId) throw new Error("The connection response belongs to another business.");
      if (!response.ok || json.ok === false) throw Object.assign(new Error(typeof json.error === "string" ? json.error : `The connection could not be updated (${response.status}).`), { status: response.status });
      if (scoped && json.tenant_id !== tenantId) throw new Error("The connection scope could not be verified. Refresh and try again.");
      return json;
    } finally { clearTimeout(timeout); requests.delete(abort); }
  }

  async function refreshSocialOAuthStatus() {
    if (!active() || !directStarted) return;
    if (statusRequest) return statusRequest;
    state.loading = true; state.error = ""; paint();
    statusRequest = (async () => {
      try {
        let json; for (let tries = 0; ; tries++) { try { json = await api(`/phantom-ai/ops/social-analytics/status?tenant_id=${encodeURIComponent(tenantId)}`); break; } catch (error) { if (tries || error.status !== 409 || !active()) throw error; } }
        if (!active()) return;
        state.connectors = socialConnectorsFromResponse(json);
        state.canManage = json.can_manage_accounts === true;
        state.selections = [];
        state.loaded = true;
      } catch (error) {
        if (!active()) return;
        state.connectors = []; state.selections = []; state.loaded = false; state.canManage = false; state.handoffs = []; accountFlows?.destroy(); accountFlows = null;
        state.error = error.name === "AbortError" ? "Connection check timed out. Try again." : error.message;
      } finally { statusRequest = null; if (active()) { state.loading = false; paint(); } }
    })();
    return statusRequest;
  }

  async function refreshSetup() {
    if (!owner || !active()) return;
    try { const json = await api("/phantom-ai/ops/social-oauth/setup", null, false); if (active()) { state.setup = json.setup; state.setupError = ""; } }
    catch (error) { if (active()) state.setupError = error.message; }
    if (active()) paint();
  }
  async function requestSocialOAuthStart(account, target) {
    if (!state.canManage || !genericProviders.has(account.id) || state.busy) return;
    state.busy = account.id; state.error = ""; state.notice = ""; paint();
    try { const connector = state.connectors.find(row => row.id === account.id); if (connector?.multiAccount) { await modernFlows().connect({ platform: account.id, intent: target ? "reconnect" : "add", ...(target ? { connectionId: target.connectionId, expectedRevision: target.revision } : {}) }); await refreshSocialOAuthStatus(); } else await oauthFlow.connect(account.id); }
    catch (error) { if (active()) state.error = error.message; }
    finally { if (active()) { state.busy = ""; paint(); } }
  }
  async function mutate(platform, path, body, notice) {
    if (!state.canManage) return;
    state.busy = platform; state.error = ""; paint();
    try {
      const result = await api(`${API}/${path}`, { platform, ...body });
      if (body.connectionId && (result.connectionId !== body.connectionId || result.revision !== body.expectedRevision)) throw new Error("The account response changed. Refresh its saved status.");
      if (!active()) return;
      state.notice = notice; state.confirmDisconnect = "";
      if (path === "disconnect" && !body.connectionId) {
        state.pending = ""; state.handoff = null;
        const accounts = loadSocialAccounts(), account = accounts.find(row => row.id === platform);
        if (account) { account.enabled = false; account.connectMode = "manual"; delete account.analytics; delete account.insights; delete account.metrics; }
        saveSocialAccounts(accounts);
      }
      await refreshSocialOAuthStatus();
    } catch (error) { if (active()) state.error = error.message; }
    finally { if (active()) { state.busy = ""; paint(); } }
  }
  function onConnectionChange(event) { if (active() && directStarted && event.detail?.tenant_id === tenantId && genericProviders.has(event.detail.platform)) void refreshSocialOAuthStatus(); }
  function onReturn() {
    if (!active()) return;
    void checkMetricool();
    if (directStarted) { void refreshSocialOAuthStatus(); void oauthFlow?.check(); void accountFlows?.check(); }
  }
  oauthClient = createGenericSocialOAuthClient({ tenantId, getTenant: currentTenantId, getToken: () => accessSession.token?.() || "", getSessionId: () => accessSession.get?.()?.sessionId || "", getIdentity: platformSetupScope().getIdentity,
    isActive: active, onInvalidate: () => controller.destroy() });
  oauthFlow = createGenericSocialPopupFlow({ client: oauthClient,
    onState: pending => { if (!active()) return; state.pending = pending?.platform || ""; state.handoff = pending; if (pending) state.notice = pending.canContinue ? "Your browser blocked the sign-in window. Use Continue sign-in below." : pending.canCheck ? "Sign-in is still processing. Check its saved status; the code will not be sent again." : "Finish approval in the opened sign-in window."; paint(); },
    onReceipt: receipt => { if (!active()) return; const attempt = receipt.attempt;
      state.notice = attempt.phase === "completed" ? "Social account connected." : attempt.phase === "failed" ? "Start a fresh sign-in. The earlier code will not be replayed." : attempt.phase === "cancelled" ? "Sign-in cancelled. Existing connections were preserved." : "Sign-in is still processing. Check its saved status before starting another attempt.";
      if (attempt.phase === "completed") window.dispatchEvent(new CustomEvent(GENERIC_SOCIAL_CHANGED_EVENT, { detail: { tenant_id: tenantId, platform: attempt.platform } }));
      else void refreshSocialOAuthStatus(); paint(); },
    onError: error => { if (active()) { state.error = error.message; paint(); } },
  });
  window.addEventListener(GENERIC_SOCIAL_CHANGED_EVENT, onConnectionChange);
  window.addEventListener("focus", onReturn);
  window.addEventListener("pf:business-switch-start", controller.destroy);
  window.addEventListener("pf:session-change", controller.destroy);
  window.addEventListener("pagehide", controller.destroy);

  function modernReceipt(receipt) {
    if (!active()) return;
    const attempt = receipt.attempt;
    state.notice = attempt.phase === "completed" ? "Social account connected." : attempt.phase === "selecting" ? "Choose the LinkedIn organization for this connection." : attempt.phase === "cancelled" ? "This sign-in was cancelled." : attempt.freshAuthRequired ? "Start a fresh sign-in for this account." : "This sign-in is still processing. Check its saved status.";
    if (["completed", "failed", "cancelled"].includes(attempt.phase)) accountFlows?.release(attempt.attemptId);
    if (attempt.phase === "completed") window.dispatchEvent(new CustomEvent(GENERIC_SOCIAL_CHANGED_EVENT, { detail: { tenant_id: tenantId, platform: attempt.platform, connectionId: attempt.connectionId } }));
    else void refreshSocialOAuthStatus();
    paint();
  }
  function modernFlows() {
    if (!accountFlows) accountFlows = createGenericSocialAccountFlows({ client: oauthClient,
      onState: values => { if (!active()) return; state.handoffs = values; paint(); },
      onReceipt: modernReceipt,
      onError: error => { if (active()) { state.error = error.message; void refreshSocialOAuthStatus(); paint(); } },
    });
    return accountFlows;
  }
  function modernAttempts(connector) {
    const merged = new Map(connector.pendingAttempts.map(attempt => [attempt.attemptId, { ...attempt }]));
    for (const handoff of state.handoffs) {
      if (handoff.platform !== connector.id || !handoff.attemptId) continue;
      const saved = merged.get(handoff.attemptId);
      if (saved && (saved.connectionId !== handoff.connectionId || saved.platform !== handoff.platform || saved.intent !== handoff.intent)) continue;
      if (saved) merged.set(handoff.attemptId, { ...saved, hasLocalHandoff: true,
        canContinue: saved.phase === "pending" && !saved.freshAuthRequired && handoff.canContinue === true,
        canCheck: ["exchanging", "selecting"].includes(saved.phase) || handoff.canCheck === true });
      else merged.set(handoff.attemptId, { ...handoff, hasLocalHandoff: true });
    }
    return [...merged.values()];
  }
  function modernPending(attempt) {
    const expired = attempt.freshAuthRequired || attempt.expiresAt <= Date.now() || attempt.organizationSelection && attempt.organizationSelection.expiresAt <= Date.now(), busy = state.busy === attempt.attemptId;
    const title = attempt.intent === "reconnect" ? "Reconnect in progress" : "New account sign-in";
    const choice = !expired && attempt.phase === "selecting" ? attempt.organizationSelection : null;
    return `<section class="social-selection" data-social-attempt="${esc(attempt.attemptId)}"><b>${title}</b><p class="social-account-note">${expired ? "Fresh authorization is required. Cancel this attempt to release its place." : choice ? "Choose the organization this connection should use." : attempt.phase === "exchanging" ? "Approval is processing. Check its saved status before starting over." : attempt.canContinue ? "Continue sign-in in a new window." : !attempt.hasLocalHandoff ? "This sign-in is unfinished. Check its status, or cancel it to start again." : "Finish approval in the provider window, or check its saved status."}</p>
      ${choice ? `<form data-social-organization="${esc(attempt.attemptId)}" data-social-selection-id="${esc(choice.selectionId)}"><label>LinkedIn organization<select name="organizationId" required><option value="">Choose an organization</option>${choice.organizations.map(org => `<option value="${esc(org.id)}">${esc(org.name || `Organization ${org.id}`)}</option>`).join("")}</select></label><button class="btn btn-primary" type="submit" ${busy || !state.canManage ? "disabled" : ""}>Connect organization</button></form>` : ""}
      <div class="social-account-actions">${attempt.canContinue && !expired ? `<button class="btn" data-social-attempt-continue="${esc(attempt.attemptId)}">Continue sign-in</button>` : ""}<button class="btn" data-social-attempt-check="${esc(attempt.attemptId)}" ${busy ? "disabled" : ""}>Check status</button>${attempt.phase !== "exchanging" ? `<button class="btn btn-quiet" data-social-attempt-cancel="${esc(attempt.attemptId)}" ${busy || !state.canManage ? "disabled" : ""}>Cancel this sign-in</button>` : ""}</div></section>`;
  }
  function modernCard(account, connector) {
    const rows = connector.accounts, pending = modernAttempts(connector), managed = state.canManage && state.loaded, configured = connector.oauthConfigured;
    const setupLabel = connector.setup.state === "review_pending" ? "Provider review pending" : !configured ? "App setup required"
      : connector.setup.canConnect === false && connector.setup.remainingSlots > 0 && managed ? "Provider setup needs review" : "Ready to connect";
    return `<article class="social-account-card" data-social-card="${esc(account.id)}"><div class="social-account-heading"><span class="social-platform-dot" style="background:${account.color}"></span><h2>${esc(account.name)}</h2><span class="social-account-state">${rows.length ? rows.length + " saved" : setupLabel}</span></div>
      ${rows.length && setupLabel !== "Ready to connect" ? `<p class="social-account-note">${setupLabel}</p>` : ""}
      ${rows.map(row => { const identity = row.savedConnection.selectedAssetName || row.savedConnection.accountHandle || row.savedConnection.accountName || "Saved account", key = `${row.connectionId}:${row.revision}`, unfinished = pending.some(attempt => attempt.connectionId === row.connectionId && !["completed", "cancelled"].includes(attempt.phase));
        return `<section class="social-selection" data-social-connection="${esc(row.connectionId)}"><p class="social-account-identity">${esc(identity)}</p><span class="social-account-state ${row.configured ? "is-connected" : ""}">${row.connectionStatus === "REAUTH_REQUIRED" ? "Reconnect needed" : row.connectionStatus === "DEGRADED" ? "Needs attention" : row.connectionStatus === "LIMITED_PERMISSIONS" ? "Limited permissions" : row.configured ? "Connected" : "Saved; authorization needs review"}</span><div class="social-capabilities"><span>${row.configured && ["FULL", "ANALYTICS_READY"].includes(row.capabilityStatus) ? "Analytics authorized" : "Analytics permission needed"}</span><span>${row.configured && ["FULL", "PUBLISH_READY"].includes(row.capabilityStatus) ? "Publishing permission granted" : "Publishing permission needed"}</span></div>
        ${!row.canReconnect ? `<p class="social-account-note">${esc(row.reconnectReason || "The original provider app needs review before reconnecting.")}</p>` : ""}${managed ? `<div class="social-account-actions"><button class="btn" data-social-open="${esc(account.id)}" data-connection-id="${esc(row.connectionId)}" ${state.busy || unfinished || !configured || !row.canReconnect ? "disabled" : ""}>Reconnect</button><button class="btn btn-quiet" data-social-disconnect="${esc(account.id)}" data-connection-id="${esc(row.connectionId)}" data-revision="${row.revision}" ${state.busy ? "disabled" : ""}>Disconnect</button></div>` : ""}
        ${state.confirmDisconnect === key ? `<div class="social-disconnect-confirm"><p>Disconnect ${esc(identity)} from this workspace?</p><button class="btn" data-confirm-disconnect="${esc(account.id)}" data-connection-id="${esc(row.connectionId)}" data-revision="${row.revision}">Disconnect this account</button><button class="btn btn-quiet" data-cancel-disconnect>Keep connected</button></div>` : ""}</section>`;
      }).join("")}
      ${pending.map(modernPending).join("")}
      ${managed && configured ? `<div class="social-account-actions"><button class="btn btn-primary" data-social-open="${esc(account.id)}" ${state.busy || connector.setup.remainingSlots === 0 || connector.setup.canConnect === false ? "disabled" : ""}>${rows.length ? "Connect another account" : `Connect ${esc(account.name)}`}</button><span class="social-account-note">${connector.setup.remainingSlots} of 16 places available</span></div>` : !managed && state.loaded ? '<p class="social-account-note">A workspace administrator manages these connections.</p>' : ""}
      ${owner ? `<button class="btn btn-quiet" data-social-setup="${esc(account.id)}">${configured ? "Provider setup" : "Set up provider"}</button>` : ""}${providerSetup(account)}
      ${showMetricool ? "" : '<p class="social-account-note"><a href="#page/analytics">View reported analytics</a> · Publishing requires approval.</p>'}
      <details class="social-profile-reference"><summary>Public profile reference</summary><form data-social-confirm-form="${esc(account.id)}"><label>Handle or profile URL<input name="handle" value="${esc(account.handle || account.url || "")}"></label><button class="btn" type="submit">Save handle</button></form><p>A public reference does not authorize an account.</p></details></article>`;
  }
  function wireModernAttempts() {
    const find = id => state.connectors.filter(row => row.multiAccount).flatMap(modernAttempts).find(attempt => attempt.attemptId === id);
    const run = async (id, method, extra = {}) => {
      const attempt = find(id); if (!attempt || !state.canManage || state.busy || !active()) return;
      state.busy = id; state.error = ""; paint();
      try { modernReceipt(await oauthClient[method]({ ...attempt, ...extra })); }
      catch (error) { if (active()) { await refreshSocialOAuthStatus(); if (active()) state.error = error.message; } }
      finally { if (active()) { state.busy = ""; paint(); } }
    };
    el.querySelectorAll("[data-social-attempt-continue]").forEach(button => button.onclick = () => accountFlows?.continue(button.dataset.socialAttemptContinue));
    el.querySelectorAll("[data-social-attempt-check]").forEach(button => button.onclick = () => void run(button.dataset.socialAttemptCheck, "status"));
    el.querySelectorAll("[data-social-attempt-cancel]").forEach(button => button.onclick = () => void run(button.dataset.socialAttemptCancel, "cancel"));
    el.querySelectorAll("[data-social-organization]").forEach(form => form.onsubmit = event => {
      event.preventDefault(); const attempt = find(form.dataset.socialOrganization); if (!attempt?.organizationSelection) return;
      const organizationId = String(new FormData(form).get("organizationId") || "");
      if (!attempt.organizationSelection.organizations.some(org => org.id === organizationId)) return;
      void run(attempt.attemptId, "selectOrganization", { selectionId: attempt.organizationSelection.selectionId, organizationId });
    });
  }

  function providerSetup(account) {
    if (!owner || state.setupOpen !== account.id) return "";
    const provider = state.setup?.providers?.find(item => item.id === account.id || (account.id === "facebook" && item.id === "instagram"));
    if (!provider) return `<p class="social-account-note">${esc(state.setupError || "Checking provider setup…")}</p>`;
    return `<form class="social-app-form" data-social-provider-form method="dialog"><input type="hidden" name="platform" value="${esc(provider.id)}">
      <p>Register the provider app once, then each business can sign in separately. Secrets stay on the server and are never returned to this page.</p>
      <a href="${esc(provider.consoleUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(provider.name)} app setup ↗</a>
      <label>${esc(provider.idLabel)}<input name="clientId" required autocomplete="off"></label>
      <label>${esc(provider.secretLabel)}<input name="clientSecret" type="password" autocomplete="new-password" required></label>
      <label>Authorized callback URL<input name="redirectUri" type="url" readonly value="${esc(provider.callbackUrl || state.setup.recommendedRedirectUri)}"></label>
      <button class="btn btn-primary" type="submit" ${state.busy ? "disabled" : ""}>Save provider app</button></form>`;
  }
  function card(account) {
    if (account.id === "youtube") return '<article class="social-account-card" data-social-card="youtube" data-native-youtube-settings></article>';
    if (account.id === "instagram") return '<article class="social-account-card" data-social-card="instagram" data-native-instagram-settings></article>';
    if (account.id === "facebook") return '<article class="social-account-card" data-social-card="facebook" data-native-facebook-settings></article>';
    const connector = state.connectors.find(item => item.id === account.id);
    if (connector?.multiAccount) return modernCard(account, connector);
    const connected = Boolean(connector?.configured), capability = connector?.capabilityStatus;
    const status = state.pending === account.id ? "Waiting for sign-in" : !connector ? (state.loading ? "Checking…" : "Status unavailable") : connector.connectionStatus === "REAUTH_REQUIRED" ? "Reconnect needed" : connected ? (connector.connectionStatus === "LIMITED_PERMISSIONS" ? "Limited permissions" : "Connected") : connector.oauthConfigured ? "Ready to connect" : "Provider setup required";
    const identity = connector?.savedConnection?.selectedAssetName || connector?.savedConnection?.accountHandle || connector?.savedConnection?.accountName || "";
    const analytics = connected && ["FULL", "ANALYTICS_READY"].includes(capability), publishing = connected && ["FULL", "PUBLISH_READY"].includes(capability);
    const label = connected || connector?.connectionStatus === "REAUTH_REQUIRED" ? `Reconnect ${account.name}` : `Connect ${account.name}`;
    const hint = account.id === "tiktok" ? "Use a TikTok social profile here. Manage TikTok Shop in Channels." : "";
    return `<article class="social-account-card" data-social-card="${esc(account.id)}"><div class="social-account-heading"><span class="social-platform-dot" style="background:${account.color}"></span><h2>${esc(account.name)}</h2><span class="social-account-state ${connected ? "is-connected" : ""}">${esc(status)}</span></div>
      ${identity && connected ? `<p class="social-account-identity">${esc(identity)}</p>` : ""}
      ${connected ? `<div class="social-capabilities"><span>${analytics ? "Analytics authorized" : "Analytics permission needed"}</span><span>${publishing ? "Publishing permission granted" : "Publishing permission needed"}</span></div><p class="social-account-note">Publishing also requires a configured delivery service and approval.</p>` : connector && !connector.oauthConfigured && !owner ? '<p class="social-account-note">The platform owner can configure this provider.</p>' : ""}
      ${state.loaded && !state.canManage ? '<p class="social-account-note">A business administrator must manage this connection.</p>' : ""}${hint ? `<p class="social-account-note">${esc(hint)}</p>` : ""}
      <div class="social-account-actions">${connector?.oauthConfigured ? `<button class="btn btn-primary" data-social-open="${esc(account.id)}" ${state.busy || state.pending || !state.canManage ? "disabled" : ""}>${esc(label)}</button>` : connector && owner ? `<button class="btn" data-social-setup="${esc(account.id)}">${state.setupOpen === account.id ? "Close setup" : "Set up provider"}</button>` : ""}${state.canManage && connected ? `<button class="btn btn-quiet" data-social-disconnect="${esc(account.id)}" ${state.busy ? "disabled" : ""}>Disconnect</button>` : ""}</div>
      ${state.handoff?.platform === account.id ? `<div class="social-account-actions">${state.handoff.canContinue ? '<button class="btn" type="button" data-social-continue>Continue sign-in</button>' : '<span class="social-account-note">Finish approval in the opened sign-in window.</span>'}${state.handoff.canCheck ? '<button class="btn" type="button" data-social-check>Check sign-in status</button>' : '<button class="btn" type="button" data-social-cancel>Cancel sign-in</button>'}</div>` : ""}
      ${state.confirmDisconnect === account.id ? `<div class="social-disconnect-confirm"><p>Remove this connection from this business? Your posts and other businesses stay unchanged.</p><button class="btn" data-confirm-disconnect="${esc(account.id)}">Disconnect account</button><button class="btn btn-quiet" data-cancel-disconnect>Keep connected</button></div>` : ""}
      ${providerSetup(account)}
      <details class="social-profile-reference"><summary>Public profile reference</summary><form data-social-confirm-form="${esc(account.id)}"><label>Editable handle or profile URL<input name="handle" placeholder="@yourbusiness or https://…" value="${esc(account.enabled || account.lastConnectAt ? account.handle || account.url || "" : "")}"></label><button class="btn" type="submit">Save handle</button></form><p>Saving a reference does not connect an account.</p></details></article>`;
  }
  function paint() {
    if (!active()) return;
    const restoreSelectedFocus = selectedProvider && el.querySelector(`[data-social-card="${selectedProvider}"]`) === document.activeElement;
    const previousOrganizationForms = new Map([...el.querySelectorAll("[data-social-organization]")].map(form => [form.dataset.socialOrganization + ":" + form.dataset.socialSelectionId, form]));
    const previousFocus = typeof document !== "undefined" ? document.activeElement : null;
    const restoreDirectFocus = previousFocus && previousFocus === el.querySelector('[data-social-direct] > summary');
    const previousYouTube = el.querySelector("[data-native-youtube-settings]");
    const previousInstagram = el.querySelector("[data-native-instagram-settings]");
    const previousFacebook = el.querySelector("[data-native-facebook-settings]");
    const listed = loadSocialAccounts();
    const accounts = [...nativeProviders.flatMap(id => listed.filter(account => account.id === id)), ...listed.filter(account => !nativeProviders.includes(account.id))];
    const heading = opts.standalone ? "h1" : "h3";
    const directOpen = el.querySelector('[data-social-direct]')?.open ?? Boolean(selectedProvider);
    const refreshDirect = `<button class="btn" data-social-refresh ${state.loading ? "disabled" : ""}>${state.loading ? "Checking…" : showMetricool ? "Refresh direct account status" : "Refresh status"}</button>`;
    const direct = !directStarted ? "" : `<dl class="social-account-summary" aria-label="Direct social connections">
        <div><dt>Visible authorized accounts</dt><dd data-social-authorized>—</dd></div>
        <div><dt>Providers requiring app setup</dt><dd data-social-setup-needed>—</dd></div>
        <div><dt>Provider statuses verified</dt><dd><span data-social-providers-checked>0</span><small> / ${accounts.length}</small></dd></div>
      </dl>
      ${state.error ? `<p class="social-account-alert" role="alert">${esc(state.error)}</p>` : ""}${state.notice ? `<p class="social-account-notice" role="status">${esc(state.notice)}</p>` : ""}
      <div class="social-accounts-grid">${accounts.map(card).join("")}</div>`;
    el.innerHTML = `<section class="social-accounts" aria-busy="${!showMetricool && state.loading}">
      <header class="social-accounts-heading"><${heading}>Social accounts</${heading}>${showMetricool ? "" : refreshDirect}</header>
      ${showMetricool ? `<section class="social-metricool" aria-label="Metricool">
        <header><div><h2>Metricool</h2><strong data-social-metricool-brand></strong><p data-social-metricool-status role="status"></p></div>
          <div class="social-metricool-actions"><a class="btn" href="?analytics=metricool#page/analytics">Open analytics</a>
            ${opts.onOpenScheduling ? '<button class="btn" type="button" data-social-metricool-scheduling>Open scheduling</button>' : ''}
            <button class="btn btn-quiet" type="button" data-social-metricool-refresh>Check Metricool status</button>
            <a class="btn btn-quiet" href="https://app.metricool.com/" target="_blank" rel="noopener noreferrer">Manage in Metricool ↗</a></div></header>
        <dl class="social-metricool-counts"><div><dt>Linked networks in PhantomForce</dt><dd data-social-metricool-network-count>—</dd></div><div><dt>Saved reports</dt><dd data-social-metricool-reports>—</dd></div></dl>
        <div data-social-metricool-networks></div>
        <p class="social-metricool-coverage">PhantomForce reads ${new Intl.ListFormat('en').format(Object.values(metricoolNetworks))} from Metricool. View other networks in Metricool.</p>
      </section>
      <details class="social-direct-settings" data-social-direct${directOpen ? ' open' : ''}><summary>Optional direct connections</summary><p>Use these accounts for features such as importing comments into Inbox. Metricool handles ChicagoShots analytics and scheduling.</p>${directStarted ? `<div data-social-direct-content aria-busy="${state.loading}">${refreshDirect}${direct}</div>` : ""}</details>`
      : `<h2 class="social-direct-heading">Direct social connections</h2>${direct}`}</section>`;
    updateConnectionSummary();
    const directDisclosure = el.querySelector('[data-social-direct]');
    directDisclosure?.addEventListener('toggle', () => {
      if (!active() || !directDisclosure.open || directStarted) return;
      directStarted = true;
      void refreshSocialOAuthStatus();
    });
    el.querySelector("[data-social-refresh]")?.addEventListener("click", () => { void refreshSocialOAuthStatus(); void accountFlows?.check(); if (state.setupOpen) void refreshSetup(); void youtubeController?.refresh(); void facebookController?.refresh(); void instagramController?.refresh(); });
    el.querySelector('[data-social-metricool-refresh]')?.addEventListener('click', () => { void checkMetricool({ refresh: true }); });
    el.querySelector('[data-social-metricool-scheduling]')?.addEventListener('click', () => { if (active()) opts.onOpenScheduling(); });
    const youtubeMount = el.querySelector("[data-native-youtube-settings]");
    if (youtubeMount && previousYouTube && youtubeController) youtubeMount.replaceWith(previousYouTube);
    else if (youtubeMount) youtubeController = renderYouTubeWorkspaceSettings(youtubeMount, { ...opts, onConnectionStatus: summary => onNativeConnectionStatus("youtube", summary),
      onOpenProviderSetup: owner ? (opts.onOpenProviderSetup || (trigger => openGmailProviderSetup({ trigger, ...platformSetupScope() }))) : undefined });
    const facebookMount = el.querySelector("[data-native-facebook-settings]");
    if (facebookMount && previousFacebook && facebookController) facebookMount.replaceWith(previousFacebook);
    else if (facebookMount) facebookController = renderFacebookPagesSettings(facebookMount, { ...opts, onConnectionStatus: summary => onNativeConnectionStatus("facebook", summary),
      onOpenPlatformSetup: owner ? (opts.onOpenMetaProviderSetup || (trigger => openMetaProviderSetup({ trigger, ...platformSetupScope() }))) : undefined });
    const instagramMount = el.querySelector("[data-native-instagram-settings]");
    if (instagramMount && previousInstagram && instagramController) instagramMount.replaceWith(previousInstagram);
    else if (instagramMount) instagramController = renderInstagramSettings(instagramMount, { ...opts, onConnectionStatus: summary => onNativeConnectionStatus("instagram", summary),
      onOpenPlatformSetup: owner ? (opts.onOpenMetaProviderSetup || (trigger => openMetaProviderSetup({ trigger, ...platformSetupScope() }))) : undefined });
    el.querySelector("[data-social-continue]")?.addEventListener("click", () => oauthFlow.continue());
    el.querySelector("[data-social-check]")?.addEventListener("click", () => { void oauthFlow.check(); });
    el.querySelector("[data-social-cancel]")?.addEventListener("click", () => { void oauthFlow.cancel(); });
    el.querySelectorAll("[data-social-open]").forEach(button => button.onclick = () => { const account = accounts.find(item => item.id === button.dataset.socialOpen); if (account && active()) { const target = button.dataset.connectionId ? state.connectors.find(row => row.id === account.id)?.accounts?.find(row => row.connectionId === button.dataset.connectionId) : undefined; if (button.dataset.connectionId && !target) return; void requestSocialOAuthStart(account, target); } });
    el.querySelectorAll("[data-social-setup]").forEach(button => button.onclick = () => { state.setupOpen = state.setupOpen === button.dataset.socialSetup ? "" : button.dataset.socialSetup; paint(); void refreshSetup(); });
    el.querySelectorAll("[data-social-disconnect]").forEach(button => button.onclick = () => { state.confirmDisconnect = button.dataset.connectionId ? `${button.dataset.connectionId}:${button.dataset.revision}` : button.dataset.socialDisconnect; paint(); });
    el.querySelectorAll("[data-confirm-disconnect]").forEach(button => button.onclick = () => { const platform = button.dataset.confirmDisconnect, connector = state.connectors.find(row => row.id === platform), target = connector?.accounts?.find(row => row.connectionId === button.dataset.connectionId); if (connector?.multiAccount && (!target || target.revision !== Number(button.dataset.revision))) return; void mutate(platform, "disconnect", target ? { connectionId: target.connectionId, expectedRevision: target.revision } : {}, "Connection removed from this business."); });
    el.querySelectorAll("[data-cancel-disconnect]").forEach(button => button.addEventListener("click", () => { state.confirmDisconnect = ""; paint(); }));
    el.querySelectorAll("[data-social-organization]").forEach(form => { const previous = previousOrganizationForms.get(form.dataset.socialOrganization + ":" + form.dataset.socialSelectionId); if (previous && state.canManage) { form.replaceWith(previous); const submit = previous.querySelector("button[type=submit]"); if (submit) submit.disabled = Boolean(state.busy); } });
    wireModernAttempts();
    if (previousFocus?.isConnected && [...previousOrganizationForms.values()].some(form => form.contains?.(previousFocus))) previousFocus.focus({ preventScroll: true });
    if (restoreDirectFocus) directDisclosure.querySelector('summary')?.focus({ preventScroll: true });
    el.querySelectorAll("[data-social-provider-form]").forEach(form => form.onsubmit = async event => {
      event.preventDefault(); if (!owner || !active()) return;
      const data = new FormData(form), platform = String(data.get("platform"));
      state.busy = platform; state.error = ""; form.querySelector("button[type=submit]").disabled = true;
      try {
        const json = await api(`${API}/setup`, Object.fromEntries(data), false);
        if (!active()) return;
        form.reset(); state.setup = json.setup; state.setupOpen = ""; state.notice = "Provider app saved. Connect the account to verify authorization.";
        await refreshSocialOAuthStatus();
      } catch (error) { if (active()) state.error = error.message; }
      finally { if (active()) { state.busy = ""; paint(); } }
    });
    el.querySelectorAll("[data-social-confirm-form]").forEach(form => form.onsubmit = event => {
      event.preventDefault(); if (!active()) return;
      const account = accounts.find(item => item.id === form.dataset.socialConfirmForm), value = String(new FormData(form).get("handle") || "").trim().slice(0, 300);
      if (!account) return;
      account.handle = /^https?:\/\//i.test(value) ? "" : value.replace(/^@/, ""); account.url = /^https?:\/\//i.test(value) ? value : "";
      account.enabled = Boolean(value); account.connectMode = "manual-confirmed"; account.lastConnectAt = new Date().toISOString();
      saveSocialAccounts(accounts); state.notice = `${account.name} handle saved as a public reference.`; paint();
    });
    if (selectedProvider && (!selectionFocused || restoreSelectedFocus)) {
      selectionFocused = focusBusinessConnection(el.querySelector(`[data-social-card="${selectedProvider}"]`), { isCurrent: () => active() && (opts.isConnectionFocusCurrent?.() ?? true), scroll: !selectionFocused }) || selectionFocused;
    }
  }
  paint();
  if (directStarted) void refreshSocialOAuthStatus();
  void checkMetricool();
  return controller;
}
