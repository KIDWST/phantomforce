/* One customer-facing connection contract for every external account.
   The browser never asks for developer credentials. Connect is enabled only
   when the server can create a real, signed authorization handoff. */

import { renderSocialSettings } from "./social-settings.js?v=phantom-live-20261209-294";
import { currentTenantId, session } from "./store.js?v=phantom-live-20261209-294";
import { renderGmailMailboxSettings } from "./gmail-mailbox-settings.js?v=phantom-live-20261209-294";
import { openGmailProviderSetup } from "./gmail-provider-setup.js?v=phantom-live-20261209-294";

const emptyConnectionState = () => ({ loaded: false, loadedAt: 0, loading: false, error: "", connectors: [], emailExecution: null, notice: "", busyId: "" });
let connectionState = emptyConnectionState();
let connectionScopeKey = "";
let connectionRequest = null;
let connectionMount = null;
let connectionOpts = {};
let mailboxController = null;

function currentConnectionScopeKey() {
  // Auth identity is compared only in memory, never persisted or displayed.
  return JSON.stringify([currentTenantId(), session.token?.() || session.get?.()?.sessionId || ""]);
}

function ensureConnectionScope() {
  const scope = currentConnectionScopeKey();
  if (scope !== connectionScopeKey) {
    mailboxController?.destroy(); mailboxController = null;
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
  if (Number(error?.status) === 401 || Number(error?.status) === 403) {
    return "Sign in with an account-backed workspace to configure inbox automation.";
  }
  if (error?.name === "TimeoutError" || error?.name === "AbortError") {
    return "Inbox status could not be verified. Open Settings to reconnect safely.";
  }
  if (Number(error?.status) >= 500 || Number(error?.status) === 0) {
    return "The connection service is temporarily unavailable. Try again from Settings.";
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
    connectionState = {
      ...connectionState,
      loaded: true,
      loadedAt: Date.now(),
      loading: false,
      error: "",
      connectors: Array.isArray(payload.connectors) ? payload.connectors : [],
      emailExecution: payload.email_execution && typeof payload.email_execution === "object" ? payload.email_execution : null,
    };
  } catch (error) {
    if (!isCurrentConnectionScope(scope)) return null;
    // A failed verification cannot keep a stale "ready" snapshot.
    connectionState = { ...emptyConnectionState(), loaded: true, error: connectionErrorMessage(error) };
  }
  if (connectionMount?.isConnected) renderConnectionCenter(connectionMount, connectionOpts);
  return connectionState;
  })();
  connectionRequest = request;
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

function connectionCard(connector) {
  const connected = connector.state === "connected";
  const needsConfiguration = connector.state === "configuration_required";
  const status = connected ? "Connected" : needsConfiguration ? "Needs configuration" : "Ready to connect";
  const button = connected ? "Reconnect" : needsConfiguration ? (connectionOpts.isOwnerOperator ? "Open owner setup" : "Ask platform owner") : "Connect";
  const busy = connectionState.busyId === connector.id;
  return `<article class="set-connect-card is-${esc(connector.state || "disconnected")}">
    <div class="set-connect-card-top">
      <span class="set-connect-mark" aria-hidden="true">${connected ? "✓" : "+"}</span>
      <span><b>${esc(connector.name)}</b><i>${esc(connector.detail)}</i></span>
    </div>
    <div class="set-connect-state"><span>${esc(status)}</span><i>${esc(connector.customerMessage || "Choose Connect to continue.")}</i>${needsConfiguration ? `<small>${esc(connector.resolution || "The platform owner must finish the secure connection service setup.")}</small>` : ""}</div>
    <button class="btn ${connected || needsConfiguration ? "btn-quiet" : "btn-primary"}" type="button" ${needsConfiguration ? `data-connection-fix="${esc(connector.id)}"` : `data-connection-start="${esc(connector.id)}"`} ${busy ? "disabled" : ""}>${busy ? "Opening…" : esc(button)}</button>
  </article>`;
}

function connectionHealth() {
  const external = connectionState.connectors || [];
  const brains = Array.isArray(connectionOpts.brainRoutes) ? connectionOpts.brainRoutes : [];
  const configured = Array.isArray(connectionOpts.configuredConnections) ? connectionOpts.configuredConnections : [];
  const all = [...brains, ...configured];
  return {
    active: external.filter((item) => item.state === "connected").length + all.filter((item) => item.state === "connected").length,
    ready: external.filter((item) => item.state === "available").length,
    attention: external.filter((item) => item.state === "configuration_required").length + all.filter((item) => item.state === "attention").length,
    checking: all.filter((item) => item.state === "checking").length,
    total: external.length + all.length,
  };
}

async function diagnoseConnections() {
  const scope = ensureConnectionScope();
  connectionState.notice = "Checking every brain route, bridge, API provider, and business account…";
  if (connectionMount?.isConnected) renderConnectionCenter(connectionMount, connectionOpts);
  await refreshConnections({ force: true });
  if (!isCurrentConnectionScope(scope)) return;
  if (connectionState.error) return;
  const health = connectionHealth();
  connectionState.notice = health.attention
    ? `${health.active} active · ${health.ready} ready to connect · ${health.attention} need owner setup. Every blocker now shows its exact next step.`
    : `${health.active} active · ${health.ready} ready to connect · no broken configured connections detected.`;
  if (connectionMount?.isConnected) renderConnectionCenter(connectionMount, connectionOpts);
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
    <section class="set-connect-brains">
      <header class="set-connect-section-head"><div><p class="set-eyebrow">Brain routes</p><h3>What powers your workspace</h3></div><span>${brainRoutes.length} routes</span></header>
      <div class="set-connect-brain-grid">${brainRoutes.map(brainRouteCard).join("") || `<p class="set-empty-state">Brain routing is loading.</p>`}</div>
    </section>
    <section class="set-connect-active">
      <header class="set-connect-section-head"><div><p class="set-eyebrow">Active first</p><h3>Configured connections</h3></div><span>${configured.filter((item) => item.state === "connected").length} active</span></header>
      <div class="set-connect-active-grid">${configured.map(configuredConnectionCard).join("") || `<p class="set-empty-state">No connections are active yet. Use Bridges or choose Connect below.</p>`}</div>
    </section>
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
  const status = checking ? "Checking" : connectionState.error ? "Unverified" : ready ? "Configured" : "Needs owner";
  return `<section class="set-connect-brains set-email-readiness" aria-label="Email automation readiness">
    <header class="set-connect-section-head"><div><p class="set-eyebrow">CRM email autopilot</p><h3>${ready ? "Inbox automation is configured" : "Finish email once. Then run by exception."}</h3></div><span>${esc(status)}</span></header>
    <p class="set-note">${checking ? "Checking inbox authorization, sending, delivery tracking, and reply sync." : ready ? "Approved sends, delivery events, replies, and follow-ups can use verified provider receipts." : "PhantomForce will not send or claim replies until the inbox account and every delivery service are verified."}</p>
    <div class="set-connect-brain-grid">${readiness.map((item) => `<article class="set-connect-brain is-${item.ready && !checking && !connectionState.error ? "connected" : "attention"}"><span class="set-connect-live-dot" aria-hidden="true"></span><div><p>${esc(item.label)}</p><b>${esc(item.detail)}</b></div><span class="set-connect-state-pill">${checking ? "Checking" : connectionState.error ? "Unverified" : item.ready ? "Configured" : "Needed"}</span></article>`).join("")}</div>
    <button class="btn ${ready ? "btn-quiet" : "btn-primary"}" type="button" data-connection-focus-group="Email">${ready ? "Manage email" : "Open email setup"}</button>
  </section>`;
}

const CONNECTION_GROUP_ORDER = Object.freeze(["Email", "Calendar", "Payments", "Accounting", "CRM", "Developer"]);

function connectionGroups(focusGroup = "", { onlyFocus = false } = {}) {
  const grouped = new Map();
  connectionState.connectors.filter((connector) => {
    if (onlyFocus && connector.group !== focusGroup) return false;
    return onlyFocus || connector.state !== "connected";
  }).forEach((connector) => {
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
  return groups.map(([group, connectors], index) => `<details class="set-connect-group" data-connection-focused="${group === focusGroup}" data-connection-group="${esc(group)}" ${index === 0 ? "open" : ""}>
    <summary class="set-connect-group-head"><h3>${esc(group)}</h3><span>${connectors.length} available</span></summary>
    <div class="set-connect-grid">${connectors.sort((a, b) => (a.state === "available" ? 0 : 1) - (b.state === "available" ? 0 : 1)).map(connectionCard).join("")}</div>
  </details>`).join("");
}

export function renderConnectionCenter(el, opts = {}) {
  ensureConnectionScope();
  const existingMailboxMount = el.querySelector("[data-gmail-mailbox-settings]");
  const preserveMailbox = Boolean(existingMailboxMount?.childElementCount && mailboxController);
  if (!preserveMailbox) { mailboxController?.destroy(); mailboxController = null; }
  connectionMount = el;
  connectionOpts = opts;
  const health = connectionHealth();
  const focusGroup = String(connectionOpts.focusGroup || "").trim();
  const focusMode = focusGroup === "Email";
  const socialMountId = `social-connect-${Math.random().toString(36).slice(2)}`;
  el.innerHTML = `<div class="set-connection-center ${focusMode ? "is-focus-mode" : ""}">
    <section class="set-section set-connect-hero">
      <div><p class="set-eyebrow">${focusMode ? "Inbox automation · Focused setup" : "One-click connections · Command center"}</p><h3>${focusMode ? "Connect once. Phantom handles the follow-up loop." : "Everything connected to PhantomForce"}</h3><p class="set-note">${focusMode ? "Verify this account's inbox, secure sender, delivery events, and replies without leaving the CRM path." : "Phantom continuously checks every brain route, bridge, API provider, and business account. Broken configured services rise first with the exact owner or user action required."}</p></div>
      <div class="set-connect-hero-actions">${focusMode ? `<button class="btn btn-quiet" type="button" data-connections-clear-focus>Show all connections</button>` : ""}<button class="btn btn-primary" type="button" data-connections-diagnose ${connectionState.loading ? "disabled" : ""}>${connectionState.loading ? "Checking…" : focusMode ? "Recheck inbox" : "Diagnose & recheck all"}</button>${focusMode ? "" : `<button class="btn btn-quiet" type="button" data-connections-refresh ${connectionState.loading ? "disabled" : ""}>Refresh</button>`}</div>
    </section>
    ${focusMode ? "" : `<section class="set-connect-health" aria-label="Connection health"><span><b>${health.active}</b><i>Active</i></span><span><b>${health.ready}</b><i>Ready to connect</i></span><span class="${health.attention ? "is-attention" : "is-clear"}"><b>${health.attention}</b><i>Needs owner</i></span><span><b>${health.checking}</b><i>Checking</i></span></section>`}
    ${!focusMode && currentTenantId() === 'client-chicagoshots' ? '<section class="set-section"><h3>Channel settings</h3><p class="set-note">Check social and mailbox status, website tracking, and intake connections.</p><button type="button" class="btn" data-workspace-channel-settings>Open channel settings</button></section>' : ''}
    ${connectionState.notice ? `<div class="set-social-notice">${esc(connectionState.notice)}</div>` : ""}
    ${connectionState.error ? `<div class="set-social-notice">${esc(connectionState.error)}</div>` : ""}
    <div data-gmail-mailbox-settings></div>
    ${emailAutomationOverview()}
    ${focusMode ? "" : connectionOverview()}
    <header class="set-connect-catalog-head"><p class="set-eyebrow">${focusMode ? "Choose an inbox" : "Available connectors"}</p><h3>${focusMode ? "Email account" : "Add a business account"}</h3><p>${focusMode ? "Gmail leads the list for this workspace. Other providers remain available without mixing in unrelated setup." : "Choose a provider, sign in on its secure page, and return here to confirm it is active."}</p></header>
    ${connectionGroups(focusGroup, { onlyFocus: focusMode })}
    ${focusMode ? "" : `<section class="set-connect-social"><div id="${socialMountId}"></div></section>`}
  </div>`;

  if (preserveMailbox) el.querySelector("[data-gmail-mailbox-settings]").replaceWith(existingMailboxMount);
  else mailboxController = renderGmailMailboxSettings(el.querySelector("[data-gmail-mailbox-settings]"), {
    ...opts, getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => session.get()?.sessionId || "", getIdentity: currentConnectionScopeKey,
    navigate: opts.openWorkspace || opts.navigate, onOpenProviderSetup: opts.onOpenProviderSetup || ((trigger) => { if (opts.isOwnerOperator) openGmailProviderSetup({ trigger,
      getTenant: currentTenantId, getToken: () => session.token(), getSessionId: () => session.get()?.sessionId || "", getIdentity: currentConnectionScopeKey,
      onSaved: () => void refreshConnections({ force: true }),
    }); }),
  });

  el.querySelector("[data-connections-refresh]")?.addEventListener("click", () => void refreshConnections({ force: true }));
  el.querySelector('[data-workspace-channel-settings]')?.addEventListener('click', () => {
    if (currentTenantId() === 'client-chicagoshots') (opts.openWorkspace || opts.navigate)?.('business-channels');
  });
  el.querySelector("[data-connections-diagnose]")?.addEventListener("click", () => void diagnoseConnections());
  el.querySelector("[data-connections-clear-focus]")?.addEventListener("click", () => {
    if (typeof opts.onClearFocus === "function") opts.onClearFocus();
    else renderConnectionCenter(el, { ...opts, focusGroup: "" });
  });
  el.querySelectorAll("[data-connection-focus-group]").forEach((button) => {
    button.addEventListener("click", () => {
      const group = el.querySelector(`[data-connection-group="${button.dataset.connectionFocusGroup || "Email"}"]`);
      if (!group) return;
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
      connectionState.busyId = connectorId;
      connectionState.notice = "Opening secure connection…";
      renderConnectionCenter(el, opts);
      try {
        const payload = await connectionApi("/api/connections/start", {
          method: "POST",
          body: JSON.stringify({ tenant_id: currentTenantId(), connector_id: connectorId }),
        });
        if (!isCurrentConnectionScope(scope)) return;
        if (payload.authorizationUrl) window.open(payload.authorizationUrl, "_blank", "noopener,noreferrer");
        connectionState.notice = payload.customerMessage || "Secure provider sign-in opened. Return here after approval.";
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

  const socialMount = el.querySelector(`#${socialMountId}`);
  if (socialMount && !focusMode) renderSocialSettings(socialMount, opts);
  if (!connectionState.loaded && !connectionState.loading) void refreshConnections();
}
