/* One customer-facing connection contract for every external account.
   The browser never asks for developer credentials. Connect is enabled only
   when the server can create a real, signed authorization handoff. */

import { renderSocialSettings } from "./social-settings.js?v=phantom-live-20261211-296";
import { currentTenantId, session } from "./store.js?v=phantom-live-20261211-296";
import { renderGmailMailboxSettings } from "./gmail-mailbox-settings.js?v=phantom-live-20261211-296";
import { openGmailProviderSetup } from "./gmail-provider-setup.js?v=phantom-live-20261211-296";

const emptyConnectionState = () => ({ loaded: false, loadedAt: 0, loading: false, error: "", connectors: [], emailExecution: null, notice: "", busyId: "" });
let connectionState = emptyConnectionState();
let connectionScopeKey = "";
let connectionRequest = null;
let connectionMount = null;
let connectionOpts = {};
let mailboxController = null;
let socialController = null;

function currentConnectionScopeKey() {
  // Auth identity is compared only in memory, never persisted or displayed.
  return JSON.stringify([currentTenantId(), session.token?.() || session.get?.()?.sessionId || ""]);
}

function ensureConnectionScope() {
  const scope = currentConnectionScopeKey();
  if (scope !== connectionScopeKey) {
    mailboxController?.destroy(); mailboxController = null;
    socialController?.destroy(); socialController = null;
    connectionScopeKey = scope;
    connectionState = emptyConnectionState();
    connectionRequest = null;
    connectionMount = null;
    connectionOpts = {};
  }
  return scope;
}

function isCurrentConnectionScope(scope) {
  return scope === connectionScopeKey && scope === currentConnectionScopeKey();
}

const esc = (value = "") => String(value)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;")
  .replace(/'/g, "&#39;");

function headers(json = false) {
  const token = typeof session?.token === "function" ? session.token() : "";
  const sessionId = typeof session?.get === "function" ? session.get()?.sessionId : "";
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(json ? { "Content-Type": "application/json" } : {}) };
}

async function connectionApi(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...headers(Boolean(options.body)), ...(options.headers || {}) } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(typeof payload?.error === "string" ? payload.error : `Connection request failed (${response.status}).`);
    error.code = String(payload?.code || `HTTP_${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function connectionErrorMessage(error) {
  if (Number(error?.status) === 401) {
    return "Sign in to check connections for this workspace.";
  }
  if (Number(error?.status) === 403) return "Your account does not have permission to manage these connections.";
  if (error?.code === "CONNECTION_BROKER_CONFIGURATION_REQUIRED") return "The platform owner needs to enable account sign-in for this provider.";
  if (error?.name === "TimeoutError" || error?.name === "AbortError") {
    return "The status check timed out. Check again in a moment.";
  }
  if (Number(error?.status) >= 500 || Number(error?.status) === 0 || error?.name === "TypeError") {
    return "The connection service is temporarily unavailable. Check again in a moment.";
  }
  const message = error instanceof Error ? error.message : "";
  if (/authorization|bearer|token|credential|secret|api[_ -]?key/i.test(message)) {
    return "The inbox connection needs owner attention in Settings.";
  }
  return message || "Connections could not be checked. Try again from Settings.";
}

async function refreshConnections({ force = false } = {}) {
  const scope = ensureConnectionScope();
  if (connectionRequest) return connectionRequest;
  if (!force && connectionState.loaded && !connectionState.error && Date.now() - connectionState.loadedAt < 30_000) return connectionState;
  connectionState = { ...connectionState, loading: true, error: "" };
  const request = (async () => {
  try {
    const tenant = encodeURIComponent(currentTenantId());
    const payload = await connectionApi(`/api/connections/status?tenant_id=${tenant}`, { signal: AbortSignal.timeout(4_000) });
    if (!isCurrentConnectionScope(scope)) return null;
    if (!Array.isArray(payload?.connectors) || payload.connectors.some((item) => !item || typeof item !== "object")) {
      throw new Error("Account status could not be verified. Check again in a moment.");
    }
    connectionState = {
      ...connectionState,
      loaded: true,
      loadedAt: Date.now(),
      loading: false,
      error: "",
      connectors: payload.connectors,
      emailExecution: payload.email_execution && typeof payload.email_execution === "object" ? payload.email_execution : null,
    };
  } catch (error) {
    if (!isCurrentConnectionScope(scope)) return null;
    // A failed verification cannot keep a stale "ready" snapshot.
    connectionState = { ...emptyConnectionState(), loaded: true, notice: connectionState.notice, busyId: connectionState.busyId, error: connectionErrorMessage(error) };
  }
  if (connectionMount?.isConnected) renderConnectionCenter(connectionMount, connectionOpts);
  return connectionState;
  })();
  connectionRequest = request;
  if (connectionMount?.isConnected) renderConnectionCenter(connectionMount, connectionOpts);
  try { return await request; }
  finally { if (connectionRequest === request) connectionRequest = null; }
}

export async function getEmailConnectionSnapshot({ force = false } = {}) {
  const scope = ensureConnectionScope();
  await refreshConnections({ force });
  if (!isCurrentConnectionScope(scope)) return { state: "error", provider: "", message: "Workspace changed. Check inbox status again.", sendReady: false, trackingReady: false, replySyncReady: false };
  const email = connectionState.connectors.filter((connector) => connector.group === "Email");
  const connected = email.find((connector) => connector.state === "connected") || null;
  const available = email.find((connector) => connector.state === "available") || null;
  const configurationRequired = email.length > 0 && email.every((connector) => connector.state === "configuration_required");
  const executionReady = connectionState.emailExecution?.sendReady === true
    && connectionState.emailExecution?.trackingReady === true
    && connectionState.emailExecution?.replySyncReady === true;
  const connectedAndReady = Boolean(connected && executionReady && !connectionState.error);
  const executionMessage = "Secure sending, delivery tracking, and reply sync still need platform activation.";
  return {
    state: connectionState.error
      ? "error"
      : connectedAndReady
        ? "connected"
        : available && executionReady
          ? "available"
          : "configuration_required",
    provider: connected?.name || available?.name || "",
    message: connectionState.error || (connected && !executionReady
      ? `Inbox authorization exists, but verified automation is not ready. ${executionMessage}`
      : connected?.customerMessage
        || available?.customerMessage
        || (configurationRequired ? "The secure account connection service needs owner setup before provider sign-in can open." : "")
        || (!executionReady ? executionMessage : "")
        || "No inbox connection is available for this workspace yet."),
    sendReady: connectedAndReady,
    trackingReady: connectedAndReady,
    replySyncReady: connectedAndReady,
  };
}

function providerSignInAvailable(connector) {
  return connector?.brokerConfigured !== false && ["available", "connected"].includes(connector?.state);
}

function connectionCard(connector) {
  const connected = connector.state === "connected";
  const needsConfiguration = connector.state === "configuration_required";
  const canStart = providerSignInAvailable(connector);
  const status = connected ? "Connected" : needsConfiguration ? "Needs configuration" : canStart ? "Sign-in available" : "Unavailable";
  const button = connected ? "Reconnect" : needsConfiguration ? (connectionOpts.isOwnerOperator ? "Open owner setup" : "Ask platform owner") : "Connect";
  const busy = connectionState.busyId === connector.id;
  const disabled = connectionState.loading || Boolean(connectionState.busyId);
  return `<article class="set-connect-card is-${esc(connector.state || "disconnected")}">
    <div class="set-connect-card-top">
      <span class="set-connect-mark" aria-hidden="true">${connected ? "✓" : "+"}</span>
      <span><b>${esc(connector.name)}</b><i>${esc(connector.detail)}</i></span>
    </div>
    <div class="set-connect-state"><span>${esc(status)}</span>${connector.customerMessage ? `<i>${esc(connector.customerMessage)}</i>` : ""}${needsConfiguration && connectionOpts.isOwnerOperator ? `<small>${esc(connector.resolution || "The platform owner must finish the secure connection service setup.")}</small>` : ""}</div>
    ${needsConfiguration || canStart ? `<button class="btn ${connected || needsConfiguration ? "btn-quiet" : "btn-primary"}" type="button" ${needsConfiguration ? `data-connection-fix="${esc(connector.id)}"` : `data-connection-start="${esc(connector.id)}"`} ${disabled ? "disabled" : ""}>${busy ? "Opening…" : esc(button)}</button>` : ""}
  </article>`;
}

function connectionHealth() {
  const configured = Array.isArray(connectionOpts.configuredConnections) ? connectionOpts.configuredConnections : [];
  return {
    active: connectionState.connectors.filter((item) => item.state === "connected").length,
    attention: configured.filter((item) => item.state === "attention").length,
  };
}

function overviewStatus(state) {
  if (state === "connected") return "Active";
  if (state === "attention") return "Needs attention";
  if (state === "checking") return "Checking";
  return "Configured";
}

function brainRouteCard(route) {
  return `<article class="set-connect-brain is-${esc(route.state || "checking")}">
    <span class="set-connect-live-dot" aria-hidden="true"></span>
    <div><p>${esc(route.name)}</p><b>${esc(route.detail)}</b><i>${esc(route.message || "")}</i></div>
    <span class="set-connect-state-pill">${esc(route.status || overviewStatus(route.state))}</span>
    ${route.settingsTab ? `<button class="btn btn-quiet" type="button" data-connection-settings-tab="${esc(route.settingsTab)}">Manage</button>` : ""}
  </article>`;
}

function configuredConnectionCard(connector) {
  return `<article class="set-connect-active-card is-${esc(connector.state || "checking")}">
    <span class="set-connect-mark" aria-hidden="true">${connector.state === "connected" ? "✓" : "!"}</span>
    <div><b>${esc(connector.name)}</b><i>${esc(connector.detail || "Configured connection")}</i><small>${esc(connector.message || "")}</small></div>
    <span class="set-connect-state-pill">${esc(connector.status || overviewStatus(connector.state))}</span>
    ${connector.settingsTab ? `<button class="btn btn-quiet" type="button" data-connection-settings-tab="${esc(connector.settingsTab)}">Manage</button>` : ""}
  </article>`;
}

function connectionOverview() {
  const brainRoutes = Array.isArray(connectionOpts.brainRoutes) ? connectionOpts.brainRoutes : [];
  const supplied = Array.isArray(connectionOpts.configuredConnections) ? connectionOpts.configuredConnections : [];
  const connectedAccounts = connectionState.connectors
    .filter((connector) => connector.state === "connected")
    .map((connector) => ({
      id: connector.id,
      name: connector.name,
      state: "connected",
      status: "Active",
      detail: connector.detail,
      message: connector.customerMessage,
    }));
  const seen = new Set();
  const configured = [...supplied, ...connectedAccounts]
    .filter((connector) => connector?.id && !seen.has(connector.id) && seen.add(connector.id))
    .sort((a, b) => {
      const priority = { connected: 0, checking: 1, attention: 2 };
      return (priority[a.state] ?? 3) - (priority[b.state] ?? 3) || String(a.name).localeCompare(String(b.name));
    });
  return `<div class="set-connect-overview">
    <section class="set-connect-active">
      <header class="set-connect-section-head"><h3>Configured connections</h3></header>
      <div class="set-connect-active-grid">${configured.map(configuredConnectionCard).join("") || `<p class="set-empty-state">${connectionState.error ? "Account status is unavailable." : connectionState.loading || !connectionState.loaded ? "Checking account status…" : "No connected accounts or configured services were reported."}</p>`}</div>
    </section>
    ${brainRoutes.length ? `<details class="set-connect-group" data-connection-brain-routes><summary>Brain routes</summary><div class="set-connect-brain-grid">${brainRoutes.map(brainRouteCard).join("")}</div></details>` : ""}
  </div>`;
}

function emailAutomationOverview() {
  const email = connectionState.connectors.filter((connector) => connector.group === "Email");
  const connected = email.find((connector) => connector.state === "connected") || null;
  const available = email.find((connector) => connector.state === "available") || null;
  const execution = connectionState.emailExecution || {};
  const checking = connectionState.loading || !connectionState.loaded;
  const readiness = [
    { label: "Inbox account", ready: Boolean(connected), detail: connected ? `${connected.name} connected` : available ? "Provider sign-in ready" : "Owner setup required" },
    { label: "Secure sending", ready: execution.sendReady === true, detail: execution.sendReady === true ? "Sending configured" : "Executor required" },
    { label: "Delivery tracking", ready: execution.trackingReady === true, detail: execution.trackingReady === true ? "Tracking configured" : "Webhook required" },
    { label: "Reply sync", ready: execution.replySyncReady === true, detail: execution.replySyncReady === true ? "Reply sync configured" : "Webhook required" },
  ];
  const ready = !checking && !connectionState.error && readiness.every((item) => item.ready);
  const needsOwner = !ready && (!execution.sendReady || !execution.trackingReady || !execution.replySyncReady || !connected && !available);
  const status = checking ? "Checking" : connectionState.error ? "Unverified" : ready ? "Configured" : needsOwner ? "Needs owner" : "Inbox sign-in available";
  return `<section class="set-connect-brains set-email-readiness" aria-label="Email automation readiness">
    <header class="set-connect-section-head"><div><p class="set-eyebrow">CRM email autopilot</p><h3>Email automation</h3></div><span>${esc(status)}</span></header>
    <p class="set-note">${checking ? "Checking inbox authorization, sending, delivery tracking, and reply sync." : ready ? "Approved sends, delivery events, replies, and follow-ups can use verified provider receipts." : "PhantomForce will not send or claim replies until the inbox account and every delivery service are verified."}</p>
    ${checking || connectionState.error ? "" : `<div class="set-connect-brain-grid">${readiness.map((item) => `<article class="set-connect-brain is-${item.ready ? "connected" : "attention"}"><span class="set-connect-live-dot" aria-hidden="true"></span><div><p>${esc(item.label)}</p><b>${esc(item.detail)}</b></div><span class="set-connect-state-pill">${item.ready ? "Configured" : "Needed"}</span></article>`).join("")}</div>`}
    ${!checking && !connectionState.error && email.length ? `<button class="btn btn-quiet" type="button" data-connection-focus-group="Email">${ready ? "Manage email" : "Open email setup"}</button>` : ""}
  </section>`;
}

const CONNECTION_GROUP_ORDER = Object.freeze(["Email", "Calendar", "Payments", "Accounting", "CRM", "Developer"]);

function connectionGroups(focusGroup = "", { onlyFocus = false, expanded = [] } = {}) {
  const grouped = new Map();
  connectionState.connectors.filter((connector) => !onlyFocus || connector.group === focusGroup).forEach((connector) => {
    const group = connector.group || "Accounts";
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(connector);
  });
  if (!grouped.size && connectionState.loading) return `<div class="set-connect-loading">Checking your connections…</div>`;
  const groups = [...grouped.entries()].sort(([groupA], [groupB]) => {
    if (focusGroup) {
      if (groupA === focusGroup) return -1;
      if (groupB === focusGroup) return 1;
    }
    const rank = (group) => {
      const index = CONNECTION_GROUP_ORDER.indexOf(group);
      return index < 0 ? CONNECTION_GROUP_ORDER.length : index;
    };
    return rank(groupA) - rank(groupB) || groupA.localeCompare(groupB);
  });
  return groups.map(([group, connectors]) => `<details class="set-connect-group" data-connection-focused="${group === focusGroup}" data-connection-group="${esc(group)}" ${group === focusGroup || expanded.includes(group) ? "open" : ""}>
    <summary class="set-connect-group-head"><h3>${esc(group)}</h3></summary>
    <div class="set-connect-grid">${connectors.sort((a, b) => (a.state === "configuration_required" ? 1 : 0) - (b.state === "configuration_required" ? 1 : 0)).map(connectionCard).join("")}</div>
  </details>`).join("");
}

export function renderConnectionCenter(el, opts = {}) {
  ensureConnectionScope();
  const sameMount = connectionMount === el;
  const existingMailboxMount = sameMount && el.querySelector("[data-gmail-mailbox-settings]");
  const existingSocialMount = sameMount && el.querySelector("[data-social-connection-settings]");
  if (!existingMailboxMount) { mailboxController?.destroy(); mailboxController = null; }
  if (!existingSocialMount) { socialController?.destroy(); socialController = null; }
  connectionMount = el;
  connectionOpts = opts;
  const health = connectionHealth();
  const focusGroup = String(connectionOpts.focusGroup || "").trim();
  const focusMode = focusGroup === "Email";
  const catalogOpen = Boolean(focusGroup || sameMount && el.querySelector("[data-connection-catalog]")?.open);
  const mailboxOpen = opts.selectedProvider === "gmail" || Boolean(sameMount && el.querySelector("[data-connection-mailboxes]")?.open);
  const socialOpen = Boolean(sameMount && el.querySelector("[data-connection-social]")?.open);
  const routesOpen = Boolean(sameMount && el.querySelector("[data-connection-brain-routes]")?.open);
  const expandedGroups = sameMount ? Array.from(el.querySelectorAll("[data-connection-group][open]"), (group) => group.dataset.connectionGroup) : [];
  const groups = connectionGroups(focusGroup, { onlyFocus: focusMode, expanded: expandedGroups });
  const checkButton = connectionState.loading ? "Checking…" : focusMode ? "Recheck inbox" : "Check connection status";
  const openWorkspace = opts.openWorkspace || opts.navigate;
  const chicagoShots = currentTenantId() === "client-chicagoshots";
  const useWorkspaceSocial = chicagoShots && typeof openWorkspace === "function";
  const mailbox = `<div data-gmail-mailbox-settings></div>${emailAutomationOverview()}`;
  el.innerHTML = `<div class="set-connection-center ${focusMode ? "is-focus-mode" : ""}">
    <section class="set-section set-connect-hero">
      <div><h3>${focusMode ? "Inbox automation · Focused setup" : "Connections"}</h3></div>
      <div class="set-connect-hero-actions">${focusMode ? `<button class="btn btn-quiet" type="button" data-connections-clear-focus>Show all connections</button>` : ""}<button class="btn btn-quiet" type="button" data-connections-diagnose ${connectionState.loading ? "disabled" : ""}>${checkButton}</button></div>
    </section>
    ${!focusMode && !connectionState.error && connectionState.loaded && !connectionState.loading ? `<section class="set-connect-health" aria-label="Connection health"><span><b>${health.active}</b><i>Connected accounts</i></span>${health.attention ? `<span class="is-attention"><b>${health.attention}</b><i>Configured services needing attention</i></span>` : ""}</section>` : ""}
    ${connectionState.notice ? `<div class="set-social-notice" role="status">${esc(connectionState.notice)}</div>` : ""}
    ${connectionState.error ? `<div class="set-social-notice" role="alert">${esc(connectionState.error)}</div>` : ""}
    ${focusMode ? mailbox : connectionOverview()}
    ${!focusMode && chicagoShots ? `<section class="set-section"><h3>Workspace channels</h3><div class="set-connect-hero-actions">${useWorkspaceSocial ? '<button type="button" class="btn btn-quiet" data-workspace-social-accounts>Social accounts</button>' : ""}<button type="button" class="btn btn-quiet" data-workspace-channel-settings>Channel settings</button></div></section>` : ""}
    ${focusMode ? groups : `<details class="set-connect-group" data-connection-mailboxes${mailboxOpen ? " open" : ""}><summary>Gmail and email automation</summary>${mailbox}</details>
      <details class="set-connect-group" data-connection-catalog${catalogOpen ? " open" : ""}><summary>Browse account providers</summary>${groups}</details>
      ${useWorkspaceSocial ? "" : `<details class="set-connect-group" data-connection-social${socialOpen ? " open" : ""}><summary>Social account settings</summary><div data-social-connection-settings></div></details>`}`}
  </div>`;

  const mailboxDisclosure = el.querySelector("[data-connection-mailboxes]");
  if (existingMailboxMount && mailboxController) el.querySelector("[data-gmail-mailbox-settings]").replaceWith(existingMailboxMount);
  function mountMailbox() {
    if (mailboxController) return;
    mailboxController = renderGmailMailboxSettings(el.querySelector("[data-gmail-mailbox-settings]"), {
      ...opts, getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => session.get()?.sessionId || "", getIdentity: currentConnectionScopeKey,
      navigate: openWorkspace, onOpenProviderSetup: opts.onOpenProviderSetup || ((trigger) => { if (opts.isOwnerOperator) openGmailProviderSetup({ trigger,
        getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => session.get()?.sessionId || "", getIdentity: currentConnectionScopeKey,
        onSaved: () => void refreshConnections({ force: true }),
      }); }),
    });
  }
  if (focusMode || mailboxOpen) mountMailbox();
  mailboxDisclosure?.addEventListener("toggle", () => { if (mailboxDisclosure.isConnected && mailboxDisclosure.open) mountMailbox(); });

  const socialDisclosure = el.querySelector("[data-connection-social]");
  if (socialDisclosure) {
    if (existingSocialMount && socialController) el.querySelector("[data-social-connection-settings]").replaceWith(existingSocialMount);
    const mountSocial = () => { socialController ||= renderSocialSettings(el.querySelector("[data-social-connection-settings]"), opts); };
    if (socialOpen) mountSocial();
    socialDisclosure.addEventListener("toggle", () => { if (socialDisclosure.isConnected && socialDisclosure.open) mountSocial(); });
  } else {
    socialController?.destroy(); socialController = null;
  }
  if (routesOpen) el.querySelector("[data-connection-brain-routes]")?.setAttribute("open", "");

  el.querySelector("[data-workspace-social-accounts]")?.addEventListener("click", () => {
    if (currentTenantId() === "client-chicagoshots") openWorkspace?.("business-social");
  });
  el.querySelector('[data-workspace-channel-settings]')?.addEventListener('click', () => {
    if (currentTenantId() === 'client-chicagoshots') openWorkspace?.('business-channels');
  });
  el.querySelector("[data-connections-diagnose]")?.addEventListener("click", () => {
    const scope = currentConnectionScopeKey();
    connectionState.notice = "";
    const restoreFocus = globalThis.document?.activeElement === el.querySelector("[data-connections-diagnose]");
    void refreshConnections({ force: true }).then(() => {
      if (restoreFocus && isCurrentConnectionScope(scope) && connectionMount === el && globalThis.document?.activeElement === document.body) {
        el.querySelector("[data-connections-diagnose]")?.focus({ preventScroll: true });
      }
    });
    if (focusMode || mailboxDisclosure?.open) void mailboxController?.refresh();
  });
  el.querySelector("[data-connections-clear-focus]")?.addEventListener("click", () => {
    if (typeof opts.onClearFocus === "function") opts.onClearFocus();
    else renderConnectionCenter(el, { ...opts, focusGroup: "" });
  });
  el.querySelectorAll("[data-connection-focus-group]").forEach((button) => {
    button.addEventListener("click", () => {
      const group = el.querySelector(`[data-connection-group="${button.dataset.connectionFocusGroup || "Email"}"]`);
      if (!group) return;
      const catalog = el.querySelector("[data-connection-catalog]");
      if (catalog) catalog.open = true;
      group.open = true;
      group.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
      group.querySelector("summary")?.focus({ preventScroll: true });
    });
  });
  el.querySelectorAll("[data-connection-fix]").forEach((button) => {
    button.addEventListener("click", () => {
      if (connectionOpts.isOwnerOperator && typeof connectionOpts.openWorkspace === "function") {
        connectionState.notice = "Opening owner diagnostics. The connection broker must be healthy before secure account sign-in can start.";
        connectionOpts.openWorkspace("developer");
      } else {
        connectionState.notice = "The PhantomForce platform owner must finish this secure connection service. No API key belongs in this screen.";
        renderConnectionCenter(el, opts);
      }
    });
  });
  el.querySelectorAll("[data-connection-settings-tab]").forEach((button) => {
    button.addEventListener("click", () => connectionOpts.onOpenSettingsTab?.(button.dataset.connectionSettingsTab || "model"));
  });
  el.querySelectorAll("[data-connection-start]").forEach((button) => {
    button.addEventListener("click", async () => {
      const scope = ensureConnectionScope();
      const connectorId = button.dataset.connectionStart || "";
      const connector = connectionState.connectors.find((item) => item.id === connectorId);
      if (connectionState.loading || connectionState.busyId || !providerSignInAvailable(connector)) return;
      connectionState.busyId = connectorId;
      connectionState.notice = "Opening secure connection…";
      renderConnectionCenter(el, opts);
      try {
        const payload = await connectionApi("/api/connections/start", {
          method: "POST",
          body: JSON.stringify({ tenant_id: currentTenantId(), connector_id: connectorId }),
        });
        if (!isCurrentConnectionScope(scope)) return;
        if (typeof payload.authorizationUrl !== "string" || !payload.authorizationUrl) {
          connectionState.notice = "Provider sign-in could not be opened. Check connection status and try again.";
          return;
        }
        window.open(payload.authorizationUrl, "_blank", "noopener,noreferrer");
        connectionState.notice = payload.customerMessage || "Complete provider sign-in, then return to check connection status.";
        connectionState.loaded = false;
        await refreshConnections({ force: true });
      } catch (error) {
        if (isCurrentConnectionScope(scope)) connectionState.notice = connectionErrorMessage(error);
      } finally {
        if (isCurrentConnectionScope(scope)) {
          connectionState.busyId = "";
          if (el.isConnected) renderConnectionCenter(el, opts);
        }
      }
    });
  });

  if (!connectionState.loaded && !connectionState.loading) void refreshConnections();
}
