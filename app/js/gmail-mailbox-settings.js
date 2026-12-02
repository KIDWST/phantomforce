import { createGmailMailboxClient, createGmailPopupFlow } from "./gmail-mailbox-client.js?v=phantom-live-20261202-271";
import { mailboxEscape as esc } from "./gmail-mailbox-inbox.js?v=phantom-live-20261202-271";
import { focusBusinessConnection } from "./business-connection-focus.js?v=phantom-live-20261202-271";
const mounted = new WeakMap();
export function renderGmailMailboxSettings(root, options = {}) {
  mounted.get(root)?.destroy();
  const tenantId = options.getTenant?.(), state = { loaded: false, busy: false, data: null, error: "", notice: "", autoSync: false, dedicated: false, confirming: "" };
  let disposed = false;
  let selectionFocused = false;
  const controller = { destroy() { if (disposed) return; disposed = true; popup.destroy(); client.destroy(); state.data = null; if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); } }, refresh };
  const client = createGmailMailboxClient({ ...options, tenantId, isActive: () => root.isConnected && mounted.get(root) === controller, onInvalidate: controller.destroy });
  const popup = createGmailPopupFlow({ client, onNotice: notice => { if (client.active()) { state.notice = notice; paint(); } } });
  mounted.set(root, controller);
  async function refresh() {
    if (!client.active()) return;
    state.loaded = false; state.data = null; state.error = ""; paint();
    try { const data = await client.load(); if (!client.active()) return; if (!Array.isArray(data.mailboxes)) throw new Error("Mailbox access could not be verified."); state.data = data; }
    catch (error) { if (client.active()) state.error = error.message; }
    finally { if (client.active()) { state.loaded = true; paint(); } }
  }
  async function action(run, notice) {
    if (!client.active() || state.busy) return;
    state.busy = true; state.error = ""; state.notice = ""; paint();
    try { const result = await run(); if (!client.active()) return; state.notice = typeof notice === "function" ? notice(result) : notice; state.confirming = ""; await refresh(); }
    catch (error) { if (client.active()) state.error = error.message; }
    finally { if (client.active()) { state.busy = false; paint(); } }
  }
  function paint() {
    if (!client.active()) return;
    const data = state.data, rows = (data?.mailboxes || []).filter(row => row.access?.read === true || row.access?.manage === true), canManage = data?.canManage === true, ready = data?.readiness?.canConnect === true;
    const clients = Array.isArray(data?.clients) ? data.clients : [], selectedClient = clients.find(row => row.default === true) || clients[0], selectedClientKey = selectedClient?.clientKey || selectedClient?.key;
    const pending = canManage && data?.pendingAuthorization && typeof data.pendingAuthorization.attemptId === "string" && Number.isSafeInteger(data.pendingAuthorization.attemptVersion) ? data.pendingAuthorization : null;
    root.innerHTML = `<section class="gm-settings" aria-label="Workspace Gmail mailboxes" aria-busy="${state.busy || !state.loaded}"><header><p class="set-eyebrow">Workspace mailboxes</p><h3>Gmail inbox · Read only</h3><p>Read mail and organize follow-up in this workspace. Sending is managed separately.</p></header>
      ${state.error ? `<p class="gm-error" role="alert">${esc(state.error)}</p>` : ""}${state.notice ? `<p role="status">${esc(state.notice)}</p>` : ""}${!state.loaded ? '<p role="status">Checking mailbox access…</p>' : ""}
      ${pending ? `<section class="gm-confirm" aria-label="Mailbox connection in progress"><h4>${pending.needsRecovery ? "A mailbox connection was interrupted" : ["preparing", "pending"].includes(pending.phase) ? "Waiting for Google sign-in" : "Finishing the mailbox connection"}</h4><p>${pending.needsRecovery ? "Continue recovery to verify what was saved. Your existing mailbox stays available until a replacement is verified." : ["preparing", "pending"].includes(pending.phase) ? "Finish the opened sign-in window, or cancel this attempt before starting again." : "Check its status before starting another sign-in. Authorization codes are exchanged only once."}</p><div class="gm-actions">${pending.needsRecovery ? `<button class="btn btn-primary" type="button" data-gm-recover${state.busy ? " disabled" : ""}>Recover connection</button>` : ""}<button class="btn" type="button" data-gm-attempt-status${state.busy ? " disabled" : ""}>Check connection status</button>${["preparing", "pending"].includes(pending.phase) ? `<button class="btn btn-quiet" type="button" data-gm-attempt-cancel${state.busy ? " disabled" : ""}>Cancel sign-in</button>` : ""}</div></section>` : ""}
      ${["configuration_required", "attention"].includes(data?.readiness?.state) ? `<div class="gm-empty"><b>${data.readiness.state === "attention" ? "Gmail setup needs attention" : "Gmail setup is required"}</b><p>${esc(data.readiness.message || "The platform owner needs to finish Gmail setup before account sign-in is available.")}</p>${options.isOwnerOperator ? '<button class="btn" type="button" data-gm-platform-setup>Open platform setup</button>' : ""}</div>` : ""}
      ${rows.map(row => `<article class="gm-account"><div><h4>${esc(row.displayName || row.address)}</h4><p>${esc(row.address)}</p><span class="gm-status">${row.status === "connected" ? "Connected for reading" : row.status === "needs_reauthorization" ? "Reconnect needed" : "Needs attention"}</span><p>${row.cache?.lastSyncedAt ? `Last saved sync ${esc(new Date(row.cache.lastSyncedAt).toLocaleString())}.` : "No completed sync yet."}${row.cache?.stagePending ? " New mail import is in progress." : ""}</p></div><div class="gm-actions"><button type="button" class="btn" data-gm-open>Open Inbox</button>${row.access?.sync ? `<button type="button" class="btn" data-gm-sync="${esc(row.id)}"${state.busy ? " disabled" : ""}>Sync mail</button>` : ""}${row.access?.manage ? `<button type="button" class="btn" data-gm-reconnect="${esc(row.id)}"${state.busy || !ready || pending ? " disabled" : ""}>Reconnect</button><button type="button" class="btn btn-quiet" data-gm-disconnect="${esc(row.id)}"${state.busy ? " disabled" : ""}>Disconnect</button>` : ""}</div>${row.access?.manage ? `<label class="gm-check"><input type="checkbox" data-gm-auto="${esc(row.id)}"${row.autoSync?.enabled ? " checked" : ""}${state.busy ? " disabled" : ""}><span>Keep this workspace inbox up to date<small>Runs with workspace authorization. ${row.autoSync?.state === "paused" ? "Automatic sync is paused; reconnect or review workspace access." : "You can turn this off at any time."}</small></span></label>` : ""}${state.confirming === row.id ? `<div class="gm-confirm" role="group" aria-label="Confirm mailbox disconnect"><p>Disconnect ${esc(row.address)} from this workspace? Saved mail and private triage will be removed. Other workspace connections are handled separately.</p><button class="btn" type="button" data-gm-confirm-disconnect="${esc(row.id)}"${state.busy ? " disabled" : ""}>Disconnect and remove saved mail</button><button class="btn btn-quiet" type="button" data-gm-cancel-disconnect>Cancel</button></div>` : ""}</article>`).join("")}
      ${canManage && !rows.length && ready && !pending ? `<form data-gm-connect><p>Connect a mailbox dedicated to ${esc(options.workspaceName || "this workspace")}. Its mail will be available to this workspace’s owners, admins, and people they explicitly authorize.</p><label class="gm-check"><input name="dedicated" type="checkbox" required${state.dedicated ? " checked" : ""}><span>This mailbox is dedicated to this workspace.</span></label><label class="gm-check"><input name="autoSync" type="checkbox"${state.autoSync ? " checked" : ""}><span>Keep this workspace inbox up to date<small>Optional. Sync mail automatically with workspace authorization. This does not allow sending.</small></span></label><button class="btn btn-primary"${state.busy || !selectedClient ? " disabled" : ""}>${state.busy ? "Connecting…" : "Connect Gmail"}</button></form>` : ""}
      ${state.loaded && !rows.length && !canManage && !state.error ? '<p>No mailbox has been shared with your account in this workspace.</p>' : ""}<button class="btn btn-quiet" type="button" data-gm-refresh${state.busy ? " disabled" : ""}>Refresh mailboxes</button></section>`;
    root.querySelector("[data-gm-refresh]")?.addEventListener("click", () => void refresh());
    const attemptNotice = receipt => receipt.received === true ? "The saved mailbox connection was verified. Review its sync status below." : receipt.pending === true ? "The connection is still processing. Check its status again shortly." : "The previous attempt has ended. Choose Connect or Reconnect to authorize again.";
    root.querySelector("[data-gm-recover]")?.addEventListener("click", () => void action(() => client.recover(pending.attemptId, pending.attemptVersion), attemptNotice));
    root.querySelector("[data-gm-attempt-status]")?.addEventListener("click", () => void action(() => client.attemptStatus(pending.attemptId, pending.attemptVersion), attemptNotice));
    root.querySelector("[data-gm-attempt-cancel]")?.addEventListener("click", () => void action(() => client.cancel(pending.attemptId, pending.attemptVersion), "Sign-in cancelled. You can start a fresh connection."));
    root.querySelector("[data-gm-platform-setup]")?.addEventListener("click", event => options.onOpenProviderSetup?.(event.currentTarget));
    root.querySelectorAll("[data-gm-open]").forEach(button => button.onclick = () => options.navigate?.("comms"));
    root.querySelector("[data-gm-connect]")?.addEventListener("input", event => { const form = new FormData(event.currentTarget); state.autoSync = form.has("autoSync"); state.dedicated = form.has("dedicated"); });
    root.querySelector("[data-gm-connect]")?.addEventListener("submit", event => { event.preventDefault(); if (!state.dedicated || !selectedClientKey) return; void action(() => popup.connect({ clientKey: selectedClientKey, intent: "connect", expectedConnectionVersion: Number.isSafeInteger(data.connectionVersion) ? data.connectionVersion : 0, routing: { mode: "dedicated" }, autoSync: { enabled: state.autoSync } }), "Mailbox connected. Sync mail to load its messages."); });
    const rowFor = id => rows.find(row => row.id === id);
    root.querySelectorAll("[data-gm-reconnect]").forEach(button => button.onclick = () => { const row = rowFor(button.dataset.gmReconnect); if (row) void action(() => popup.connect({ clientKey: row.clientKey || selectedClientKey, intent: "reconnect", connectionId: row.id, expectedConnectionVersion: row.version, routing: { mode: "dedicated" }, autoSync: { enabled: row.autoSync?.enabled === true } }), "Mailbox reconnected. Review its saved mail and sync status."); });
    root.querySelectorAll("[data-gm-sync]").forEach(button => button.onclick = () => { const row = rowFor(button.dataset.gmSync); if (row) void action(() => client.sync(row), "Mail sync checked. Partial imports remain in progress until complete."); });
    root.querySelectorAll("[data-gm-auto]").forEach(input => input.onchange = () => { const row = rowFor(input.dataset.gmAuto); if (row) void action(() => client.autoSync(row, input.checked), input.checked ? "Automatic workspace sync enabled." : "Automatic workspace sync disabled."); });
    root.querySelectorAll("[data-gm-disconnect]").forEach(button => button.onclick = () => { state.confirming = button.dataset.gmDisconnect; paint(); root.querySelector("[data-gm-confirm-disconnect]")?.focus(); });
    root.querySelector("[data-gm-cancel-disconnect]")?.addEventListener("click", () => { state.confirming = ""; paint(); });
    root.querySelectorAll("[data-gm-confirm-disconnect]").forEach(button => button.onclick = () => { const row = rowFor(button.dataset.gmConfirmDisconnect); if (row) void action(() => client.disconnect(row), "Mailbox disconnected from this workspace. Saved mail and triage were removed."); });
    if (options.selectedProvider === 'gmail' && !selectionFocused && (options.isConnectionFocusCurrent?.() ?? true)) {
      root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Workspace Gmail inbox');
      selectionFocused = focusBusinessConnection(root, { isCurrent: () => client.active() && (options.isConnectionFocusCurrent?.() ?? true) });
    }
  }
  paint(); void refresh(); return controller;
}
