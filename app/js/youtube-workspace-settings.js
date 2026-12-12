/* Native channel connections use their own versioned records. No provider data
   is copied into the legacy social-account catalog or browser persistence. */
import { currentTenantId, session } from "./store.js?v=phantom-live-20261212-297";
import { createYouTubeWorkspaceClient, createYouTubePopupFlow } from "./youtube-workspace-client.js?v=phantom-live-20261212-297";

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const date = value => { const time = Date.parse(value || ""); return Number.isFinite(time) ? new Date(time).toLocaleString() : "Not synced yet"; };
export function renderYouTubeWorkspaceSettings(el, opts = {}) {
  const getTenant = opts.getTenant || currentTenantId, tenantId = getTenant(); let disposed = false, flow = null;
  const state = { loading: true, data: null, error: "", notice: "", busy: "", confirm: "" };
  const client = createYouTubeWorkspaceClient({ tenantId, getTenant, getToken: opts.getToken || (() => session.token?.() || ""), getSessionId: opts.getSessionId || (() => session.get?.()?.sessionId || ""), isActive: () => !disposed && el.isConnected, onInvalidate: () => { flow?.destroy(); state.data = null; state.error = ""; if (!disposed) { disposed = true; el.replaceChildren(); opts.onConnectionStatus?.(null); } } });
  flow = createYouTubePopupFlow({ client, onNotice: notice => { if (client.active()) { state.notice = notice; paint(); } } });
  const rows = () => Array.isArray(state.data?.records) ? state.data.records : [];
  const controller = { refresh, destroy() { if (disposed) return; disposed = true; flow.destroy(); client.destroy(); state.data = null; el.replaceChildren(); } };
  async function refresh() {
    if (!client.active()) return;
    state.loading = true; state.error = ""; paint();
    try { const data = await client.load(); if (client.active()) state.data = data; }
    catch (error) { if (client.active()) { state.data = null; state.error = error.message; } }
    finally { if (client.active()) {
      state.loading = false; paint();
      opts.onConnectionStatus?.(state.data ? {
        authorized: rows().filter(record => record.hasConnection && record.readReady && record.status === "connected").length,
        setupRequired: state.data.readiness?.state === "configuration_required",
      } : null);
    } }
  }
  async function action(key, run, notice) {
    if (!client.active() || state.busy) return;
    state.busy = key; state.error = ""; state.notice = ""; paint();
    try { await run(); if (client.active()) { state.notice = notice; state.confirm = ""; await refresh(); } }
    catch (error) { if (client.active()) { const message = error.message; await refresh(); if (client.active()) state.error = message; } }
    finally { if (client.active()) { state.busy = ""; paint(); } }
  }
  function recordMarkup(record) {
    const pending = record.pendingAuthorization, stage = record.sync?.stage;
    const unavailable = record.status !== "connected" || Boolean(stage?.reason);
    return `<section class="social-native-record" data-youtube-record="${esc(record.recordId)}"><h3 class="social-account-identity">${esc(record.readReady ? record.title || record.channelId || "YouTube channel" : "YouTube connection")}</h3>
      <p class="social-account-note">${record.status === "needs_reauthorization" ? "Reconnect required" : unavailable ? "Connection needs attention" : "Read access verified"}${record.readReady ? ` · Last committed sync: ${esc(date(record.cache?.lastSyncedAt))}` : ". Saved data is unavailable until this connection is verified."}</p>
      ${record.verificationPaused ? '<p class="social-account-note">Automatic access checks are paused. Sync or reconnect to verify continued access.</p>' : ""}
      ${stage?.pending || record.cache?.stagePending ? `<p class="social-account-note">A bounded sync is incomplete. The saved feed still shows the last committed data.${stage?.reason ? ` ${esc(stage.reason)}` : ""}</p>` : ""}
      <div class="social-capabilities"><span>${record.commentsReady || record.readReady ? "Comments read access" : "Comments unavailable"}</span><span>${!record.readReady ? "Analytics unavailable" : record.analyticsReady ? "Analytics read access" : "Analytics permission needed"}</span></div>
      <p class="social-account-note">Comments cover the selected channel's published video threads within the synced window.${record.analyticsReady ? " Daily analytics use Pacific dates; missing days remain unknown." : ""}</p>
      ${pending ? `<p class="social-account-note">Sign-in: ${esc(pending.phase)}.</p><div class="social-account-actions">${pending.needsRecovery ? `<button class="btn" data-yt-recover="${esc(record.recordId)}" ${state.busy ? "disabled" : ""}>Recover sign-in</button>` : ["preparing", "pending"].includes(pending.phase) ? `<button class="btn" data-yt-cancel="${esc(record.recordId)}" ${state.busy ? "disabled" : ""}>Cancel sign-in</button>` : `<button class="btn" data-yt-status="${esc(record.recordId)}" ${state.busy ? "disabled" : ""}>Check sign-in</button>`}</div>` : ""}
      ${record.channelId || record.hasConnection ? `<div class="social-account-actions"><button class="btn" data-yt-sync="${esc(record.recordId)}" ${state.busy || !record.syncReady ? "disabled" : ""}>Sync YouTube</button><button class="btn" data-yt-reconnect="${esc(record.recordId)}" ${state.busy || !state.data?.readiness?.canConnect ? "disabled" : ""}>Reconnect</button><button class="btn" data-yt-disconnect="${esc(record.recordId)}" ${state.busy ? "disabled" : ""}>Disconnect</button></div>` : ""}
      ${state.confirm === record.recordId ? `<div class="social-disconnect-confirm"><p>Remove this channel's connection and saved data from this workspace?</p><button class="btn" data-yt-confirm="${esc(record.recordId)}" ${state.busy ? "disabled" : ""}>Disconnect channel</button><button class="btn btn-quiet" data-yt-keep>Keep connected</button></div>` : ""}</section>`;
  }
  function paint() {
    if (!client.active()) return;
    const data = state.data, records = rows(), clients = Array.isArray(data?.clients) ? data.clients : [], canManage = data?.canManage === true;
    el.innerHTML = `<div class="social-account-heading"><span class="social-platform-dot" style="background:#ff0033"></span><h2>YouTube</h2><span class="social-account-state ${records.length && records.every(row => row.readReady && row.status === "connected") ? "is-connected" : ""}">${state.loading ? "Checking…" : state.error && !data ? "Not verified" : records.some(row => row.status !== "connected") ? "Needs attention" : records.length ? `${records.length} channel${records.length === 1 ? "" : "s"}` : data?.readiness?.state === "ready" ? "Ready to connect" : "Configuration required"}</span></div>
      <p class="social-account-note">Connect a selected channel to this workspace. Read access covers comments and the analytics permissions you approve.</p>
      <p class="social-account-note">While YouTube connections are enabled, PhantomForce rechecks channel access about once a week. Choose Sync YouTube to load comments and reports.</p>
      ${state.error ? `<p class="social-account-alert" role="alert">${esc(state.error)}</p>` : ""}${state.notice ? `<p class="social-account-notice" role="status">${esc(state.notice)}</p>` : ""}
      ${data?.readiness?.message ? `<p class="social-account-note">${esc(data.readiness.message)}</p>` : ""}
      ${records.map(recordMarkup).join("")}
      ${data && !canManage ? '<p class="social-account-note">A current workspace owner or administrator manages these connections.</p>' : ""}
      ${canManage ? `<form data-yt-connect><label class="social-account-note">Google account app<select name="clientKey" ${state.busy || !data.readiness?.canConnect ? "disabled" : ""}>${clients.map(row => `<option value="${esc(row.clientKey || row.key)}">${esc(row.label || row.clientKey || row.key)}</option>`).join("")}</select></label><div class="social-account-actions"><button class="btn btn-primary" ${state.busy || !data.readiness?.canConnect || !clients.length || records.length >= 20 ? "disabled" : ""}>Connect YouTube channel</button></div></form>` : ""}
      <div class="social-account-actions"><button class="btn" data-yt-refresh ${state.loading || state.busy ? "disabled" : ""}>Refresh saved status</button>${opts.onOpenProviderSetup ? '<button class="btn btn-quiet" data-yt-provider>Google app setup</button>' : ""}</div>`;
    el.querySelector("[data-yt-refresh]")?.addEventListener("click", refresh);
    el.querySelector("[data-yt-provider]")?.addEventListener("click", event => opts.onOpenProviderSetup(event.currentTarget));
    el.querySelector("[data-yt-connect]")?.addEventListener("submit", event => { event.preventDefault(); const clientKey = String(new FormData(event.currentTarget).get("clientKey") || ""); if (clientKey) void action("connect", () => flow.connect({ clientKey, intent: "connect", expectedConnectionVersion: 0 }), "YouTube connected. Sync to load its comments and analytics."); });
    for (const [attribute, callback] of [
      ["sync", record => action(record.recordId, () => client.sync(record), "YouTube sync checked. Incomplete batches keep the prior committed feed.")],
      ["reconnect", record => action(record.recordId, () => flow.connect({ recordId: record.recordId, clientKey: record.clientKey, intent: "reconnect", expectedConnectionVersion: record.version }), "YouTube reconnected.")],
      ["disconnect", record => { state.confirm = record.recordId; paint(); }],
      ["confirm", record => action(record.recordId, () => client.disconnect(record), "Channel disconnected from this workspace.")],
      ["recover", record => action(record.recordId, () => client.recover(record.recordId, record.pendingAuthorization.attemptId, record.pendingAuthorization.attemptVersion), "Sign-in recovery checked. Refresh its status before continuing.")],
      ["cancel", record => action(record.recordId, () => client.cancel(record.recordId, record.pendingAuthorization.attemptId, record.pendingAuthorization.attemptVersion), "Sign-in cancelled.")],
      ["status", record => action(record.recordId, () => client.attemptStatus(record.recordId, record.pendingAuthorization.attemptId, record.pendingAuthorization.attemptVersion), "Sign-in status checked.")],
    ]) el.querySelectorAll(`[data-yt-${attribute}]`).forEach(button => button.addEventListener("click", () => { const record = rows().find(row => row.recordId === button.getAttribute(`data-yt-${attribute}`)); if (record) void callback(record); }));
    el.querySelector("[data-yt-keep]")?.addEventListener("click", () => { state.confirm = ""; paint(); });
  }
  paint(); void refresh(); return controller;
}
