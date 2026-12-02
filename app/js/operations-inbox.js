/* Durable workspace inbox. A selected business is captured for every request;
   a late response cannot enter another business or become browser-only data. */
import { createGmailMailboxFeed, renderMailboxCoverage, renderMailboxDetail } from "./gmail-mailbox-inbox.js?v=phantom-live-20261202-274";
const STATUS = Object.freeze({ new: "New", open: "In review", waiting: "Waiting", resolved: "Resolved" });
const KINDS = Object.freeze({ note: "Note", inquiry: "Website inquiry", email: "Email", comment: "Comment", reply: "Reply", review: "Review", question: "Question", concern: "Concern", mention: "Mention" });
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const sourceDomains = Object.freeze({
  "website-feedback": ["chicagoshots.com"],
  facebook: ["facebook.com", "fb.com"], "native-facebook": ["facebook.com", "fb.com"], instagram: ["instagram.com"], "native-instagram": ["instagram.com"], youtube: ["youtube.com", "youtu.be"], "youtube-comments": ["youtube.com", "youtu.be"],
  tiktok: ["tiktok.com"], x: ["x.com", "twitter.com"], linkedin: ["linkedin.com"], pinterest: ["pinterest.com"],
  email: ["mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com"],
});
const abortError = () => Object.assign(new Error("The workspace changed. Reopen its inbox."), { name: "AbortError", code: "workspace_changed" });

export function operationsSourceUrl(item = {}) {
  if (!item.url || item.source === "manual") return "";
  try {
    const url = new URL(item.url);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port || !host.includes(".")
      || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
      || /\.(?:localhost|local|internal)$/.test(host)) return "";
    const domains = sourceDomains[item.source];
    if (item.source !== "website" && (!domains || !domains.some(domain => host === domain || host.endsWith(`.${domain}`)))) return "";
    return url.href;
  } catch { return ""; }
}

export function filterOperationsInbox(items = [], filters = {}) {
  const query = String(filters.query || "").trim().toLocaleLowerCase();
  return items.filter(item => (!filters.source || filters.source === "all" || item.source === filters.source)
    && (!filters.status || filters.status === "all" || item.status === filters.status)
    && (filters.categoryId === undefined || filters.categoryId === "all" || (filters.categoryId === "" ? !item.categoryId : item.categoryId === filters.categoryId))
    && (!filters.priority || filters.priority === "all" || item.priority === filters.priority)
    && (!query || [item.title, item.body, item.author, item.sourceLabel, item.notes, item.assignee].some(value => String(value || "").toLocaleLowerCase().includes(query))))
    .slice().sort((left, right) => Number(right.priority === "high") - Number(left.priority === "high")
      || (Date.parse(right.occurredAt || right.createdAt) || 0) - (Date.parse(left.occurredAt || left.createdAt) || 0));
}

export function operationsSourceReadiness(source = {}) {
  if (source.id === "manual") return { label: "Ready", state: "ready" };
  if (source.inboxState === "partial") return { label: "Partial inbox coverage", state: "pending" };
  if (source.inboxState === "error") return { label: "Source needs attention", state: "pending" };
  if (["ready", "active", "connected", "available"].includes(source.inboxState) && source.available === true) return { label: "Inbox source available", state: "ready" };
  if (["authorization_required", "not_connected", "disconnected", "configuration_required", "not_configured"].includes(source.connectionState)) return { label: "Connection needed", state: "pending" };
  if (["unsupported", "adapter_required", "not_implemented", "unavailable", "not_supported"].includes(source.inboxState)) return { label: "Inbox sync not available", state: "pending" };
  if (source.available === true) return { label: "Available", state: "ready" };
  return { label: "Inbox readiness unknown", state: "pending" };
}

export function createOperationsInboxClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => globalThis.fetch(...args), isActive = () => true }) {
  const capturedIdentity = getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`;
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`;
  const controllers = new Set();
  let disposed = false;
  const active = () => !disposed && isActive() && tenantId && getTenant() === tenantId && identity() === capturedIdentity;
  async function request(path = "", method = "GET", body) {
    if (!active()) throw abortError();
    const controller = new AbortController(); controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher(`/api/business-workspaces/inbox${path}`, {
        method, signal: controller.signal, cache: "no-store",
        headers: { "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await response.json().catch(() => ({}));
      if (!active()) throw abortError();
      if (!response.ok || payload.ok === false) {
        const message = response.status === 409 ? "This item changed elsewhere. Refresh the inbox before saving again."
          : response.status === 403 ? "Your role cannot change this workspace inbox."
            : response.status === 401 ? "Sign in again to open this workspace inbox."
              : response.status === 400 ? "Check the fields and try again." : "The inbox could not be updated. Your saved records are unchanged.";
        throw Object.assign(new Error(message), { status: response.status });
      }
      if (payload.tenant_id !== tenantId || (payload.item && payload.item.tenantId !== tenantId)
        || (Array.isArray(payload.items) && payload.items.some(item => item.tenantId !== tenantId))) throw new Error("The response belongs to another workspace. Nothing was loaded.");
      return payload;
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  const version = value => { if (!Number.isInteger(value) || value < 1) throw new Error("Refresh this record before saving."); return value; };
  return {
    active, load: () => request(), sync: () => request("/sync", "POST", {}),
    createItem: body => request("/items", "POST", body),
    updateItem: (id, changes, expectedVersion) => request(`/items/${encodeURIComponent(id)}`, "PATCH", { ...changes, expectedVersion: version(expectedVersion) }),
    createCategory: name => request("/categories", "POST", { name }),
    updateCategory: (id, name, expectedVersion) => request(`/categories/${encodeURIComponent(id)}`, "PATCH", { name, expectedVersion: version(expectedVersion) }),
    destroy() { disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); },
  };
}

const mounted = new WeakMap();
function dateLabel(value) { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Time unavailable"; }
function optionsHtml(rows, selected) { return rows.map(([id, label]) => `<option value="${esc(id)}"${id === selected ? " selected" : ""}>${esc(label)}</option>`).join(""); }

export function renderOperationsInbox(root, options = {}) {
  mounted.get(root)?.destroy();
  const tenantId = options.getTenant?.();
  let initialCategory = typeof options.initialCategory === "string" && /^[a-z][a-z0-9_-]{0,59}$/u.test(options.initialCategory) ? options.initialCategory : null;
  const state = { items: [], categories: [], sources: [], status: "loading", error: "", notice: "", busy: false, canManage: false, selectedId: "", adding: false, compose: {}, composeKey: "", revision: 0, view: "all", filters: { source: "all", status: "all", categoryId: "all", priority: "all", query: "" } };
  const client = createOperationsInboxClient({ ...options, tenantId, isActive: () => root.isConnected && mounted.get(root) === controller });
  const host = options.eventTarget || globalThis.window;
  let mailFeed;
  const controller = { refresh: refreshAll, destroy() { client.destroy(); mailFeed?.destroy(); state.items = []; state.categories = []; state.sources = []; state.compose = {}; state.selectedId = ""; host?.removeEventListener("pf:business-switch-start", controller.destroy); if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren?.(); } } };
  mounted.set(root, controller);
  mailFeed = createGmailMailboxFeed({ ...options, tenantId, isActive: () => root.isConnected && mounted.get(root) === controller, eventTarget: host, onInvalidate: controller.destroy });
  host?.addEventListener("pf:business-switch-start", controller.destroy, { once: true });
  const active = () => client.active();
  const categoryOptions = selected => optionsHtml(state.categories.map(category => [category.id, category.name]), selected || "general");
  const categoryName = (id, mailbox = false) => [...state.categories, ...mailFeed.state.categories].find(category => category.id === id)?.name || (mailbox && id ? "Saved category (inactive)" : id === "email" ? "Email" : "General");
  function refreshAll() { const activity = refresh(); void mailFeed.load(); return activity; }

  function applySnapshot(payload) {
    if (!Array.isArray(payload.items) || !Array.isArray(payload.categories) || !Array.isArray(payload.sources)) throw new Error("The inbox response was incomplete. Refresh to try again.");
    Object.assign(state, { items: payload.items, categories: payload.categories, sources: payload.sources, canManage: payload.canManage === true, status: "ready", updatedAt: payload.updatedAt });
    if (initialCategory) { if (state.categories.some(category => category.id === initialCategory)) state.filters.categoryId = initialCategory; else state.notice = "The requested category is unavailable in this workspace. All categories are shown."; initialCategory = null; }
    if (state.selectedId && !state.selectedId.startsWith("mail:") && !state.items.some(item => item.id === state.selectedId)) state.selectedId = "";
  }

  async function refresh() {
    if (!active()) return;
    const revision = ++state.revision;
    state.status = "loading"; state.error = ""; paint();
    try {
      const payload = await client.load();
      if (!active() || revision !== state.revision) return;
      applySnapshot(payload);
    } catch (error) {
      if (!active() || revision !== state.revision) return;
      if (error.status === 401) { controller.destroy(); return; }
      state.status = "error"; state.error = error.message || "The inbox could not load. Refresh to try again.";
    }
    paint();
  }

  async function updateItem(item, changes) {
    if (!active() || !state.canManage || state.busy) return;
    const previous = item;
    state.busy = true; state.error = "";
    state.items = state.items.map(row => row.id === item.id ? { ...row, ...changes } : row); paint();
    try {
      const payload = await client.updateItem(item.id, changes, item.version);
      if (!active()) return;
      if (!payload.item || payload.item.id !== item.id) throw new Error("The saved item could not be verified. Refresh the inbox.");
      state.items = state.items.map(row => row.id === item.id ? payload.item : row);
      state.notice = "Saved in this workspace.";
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) { controller.destroy(); return; }
      state.items = state.items.map(row => row.id === item.id ? previous : row); state.error = error.message;
    } finally { if (active()) { state.busy = false; paint(); root.querySelector('[data-oi-triage] button')?.focus({ preventScroll: true }); } }
  }

  function detailHtml(item) {
    if (!item) return '<section class="oi-detail oi-detail-empty"><h2>Choose an item</h2><p>Review its source, context, and next step here.</p></section>';
    if (item.mailboxRef) return renderMailboxDetail(item, mailFeed.state.categories, mailFeed.state.busy, mailFeed.state.drafts.get(item.id));
    const url = operationsSourceUrl(item);
    return `<section class="oi-detail" aria-labelledby="oi-detail-title"><header><div><p class="oi-eyebrow">${esc(item.sourceLabel || item.source)} · ${esc(KINDS[item.kind] || "Activity")}</p><h2 id="oi-detail-title" tabindex="-1">${esc(item.title || "Untitled activity")}</h2></div><span class="oi-status">${esc(STATUS[item.status] || item.status)}</span></header>
      <p class="oi-byline">${esc(item.author || "Author not supplied")} · <time>${esc(dateLabel(item.occurredAt))}</time></p>
      <div class="oi-message">${esc(item.body || "No message text was supplied.")}</div>
      ${url ? `<a class="oi-source-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Open original source</a>` : '<p class="oi-muted">Original source link unavailable.</p>'}
      ${item.origin === "source" ? '<p class="oi-muted">Source text is preserved. Triage changes apply inside this workspace.</p>' : ""}
      ${state.canManage ? `<form class="oi-triage" data-oi-triage><div class="oi-fields"><label>Status<select name="status">${optionsHtml(Object.entries(STATUS), item.status)}</select></label><label>Priority<select name="priority">${optionsHtml([["normal", "Normal"], ["high", "High"]], item.priority)}</select></label><label>Category<select name="categoryId">${categoryOptions(item.categoryId)}</select></label><label>Assigned to<input name="assignee" value="${esc(item.assignee || "")}" maxlength="160" placeholder="Person or team"></label></div><label>Internal notes<textarea name="notes" rows="4" maxlength="6000">${esc(item.notes || "")}</textarea></label><button class="btn btn-primary"${state.busy ? " disabled" : ""}>${state.busy ? "Saving…" : "Save triage"}</button></form>` : `<dl class="oi-readonly"><div><dt>Category</dt><dd>${esc(categoryName(item.categoryId))}</dd></div><div><dt>Assigned to</dt><dd>${esc(item.assignee || "Unassigned")}</dd></div></dl>${item.notes ? `<h3>Internal notes</h3><p class="oi-message">${esc(item.notes)}</p>` : ""}`}</section>`;
  }

  function composeHtml() {
    return `<form class="oi-compose" data-oi-compose><h2>Add an item</h2><p>Save a note, question, review, or concern in this workspace. It will be labeled as manually recorded.</p><label>Title<input name="title" required maxlength="240" value="${esc(state.compose.title || "")}"></label><div class="oi-fields"><label>Type<select name="kind">${optionsHtml(Object.entries(KINDS).filter(([id]) => id !== "email" && id !== "inquiry"), state.compose.kind || "note")}</select></label><label>Category<select name="categoryId">${categoryOptions(state.compose.categoryId || "")}</select></label><label>Priority<select name="priority">${optionsHtml([["normal", "Normal"], ["high", "High"]], state.compose.priority || "normal")}</select></label><label>Author or contact<input name="author" maxlength="240" value="${esc(state.compose.author || "")}"></label></div><label>Message<textarea name="body" rows="4" maxlength="12000">${esc(state.compose.body || "")}</textarea></label><div class="oi-actions"><button class="btn btn-primary"${state.busy ? " disabled" : ""}>${state.busy ? "Saving…" : "Save item"}</button><button class="btn btn-quiet" type="button" data-oi-cancel-add>Cancel</button></div></form>`;
  }

  function paint() {
    if (!active()) return;
    // These descriptors exist only for this render. Private mail never enters
    // generic Inbox storage, its mutations, global search, or outbound drafts.
    const items = state.view === "mail" ? mailFeed.state.descriptors : [...state.items, ...mailFeed.state.descriptors];
    const rows = filterOperationsInbox(items, state.filters);
    if (state.selectedId.startsWith("mail:") && mailFeed.state.status !== "loading" && !mailFeed.state.descriptors.some(item => item.id === state.selectedId)) state.selectedId = "";
    const current = items.find(item => item.id === state.selectedId);
    const counts = { new: items.filter(item => item.status === "new").length, high: items.filter(item => item.priority === "high" && item.status !== "resolved").length, open: items.filter(item => item.status === "open" || item.status === "waiting").length };
    root.innerHTML = `<div class="operations-inbox" aria-busy="${state.status === "loading"}"><header class="oi-heading"><div><p class="oi-eyebrow">${esc(options.workspaceName || "This workspace")}</p><h1>Inbox</h1><p>Messages, website inquiries, feedback, and the work that needs your attention.</p></div><div class="oi-actions">${state.canManage ? `<button class="btn btn-primary" type="button" data-oi-add${state.busy ? " disabled" : ""}>Add item</button><button class="btn" type="button" data-oi-sync${state.busy ? " disabled" : ""}>Sync inbox</button>` : ""}<button class="btn" type="button" data-oi-refresh${state.busy || state.status === "loading" ? " disabled" : ""}>${state.status === "loading" ? "Refreshing…" : "Refresh"}</button></div></header>
      <nav class="gm-feed-tabs" aria-label="Inbox view"><button class="btn${state.view === "all" ? " is-active" : ""}" type="button" data-gm-view="all" aria-pressed="${state.view === "all"}">All activity</button><button class="btn${state.view === "mail" ? " is-active" : ""}" type="button" data-gm-view="mail" aria-pressed="${state.view === "mail"}">Mail</button></nav>
      ${state.view === "mail" || mailFeed.state.mailboxes.length || (mailFeed.state.error && mailFeed.state.hadAuthorized) ? renderMailboxCoverage(mailFeed) : ""}
      ${state.error ? `<p class="oi-notice oi-error" role="alert">${esc(state.error)}</p>` : ""}${state.notice ? `<p class="oi-notice" role="status">${esc(state.notice)}</p>` : ""}
      ${state.status === "loading" && !state.items.length ? '<p class="oi-loading" role="status">Loading this workspace’s inbox…</p>' : ""}
      ${state.status === "ready" || items.length || state.view === "mail" ? `<div class="oi-summary" aria-label="Inbox counts"><span><b>${counts.new}</b> new</span><span><b>${counts.high}</b> high priority · unresolved</span><span><b>${counts.open}</b> in review or waiting</span><span><b>${items.length}</b> loaded items</span></div>
      <details class="oi-sources"><summary>Connected sources and coverage</summary><p>Only supported, authorized sources can bring activity into this inbox. A connected account can have analytics available before inbox sync is available.</p><ul>${state.sources.map(source => { const ready = operationsSourceReadiness(source); return `<li><div><b>${esc(source.label || source.id)}</b><span class="oi-coverage oi-coverage-${ready.state}">${esc(ready.label)}</span></div><p>${esc(source.detail || "No connection details are available.")}</p>${source.lastSyncedAt ? `<small>Last received ${esc(dateLabel(source.lastSyncedAt))}</small>` : ""}</li>`; }).join("") || '<li>Source status is unavailable.</li>'}</ul><div class="oi-actions"><button class="btn" type="button" data-oi-social>Social accounts</button><button class="btn" type="button" data-oi-connections>Email connections</button></div></details>
      ${state.canManage ? `<details class="oi-categories"><summary>Manage categories</summary><p>Categories belong to this workspace.</p><div>${state.categories.map(category => `<form data-oi-category="${esc(category.id)}"><label><span class="oi-sr-only">Category name</span><input name="name" required maxlength="80" value="${esc(category.name)}"></label><button class="btn"${state.busy ? " disabled" : ""}>Save name</button></form>`).join("")}</div><form data-oi-new-category><label><span class="oi-sr-only">New category name</span><input name="name" required maxlength="80" placeholder="New category"></label><button class="btn"${state.busy ? " disabled" : ""}>Add category</button></form></details>` : ""}
      ${state.adding ? composeHtml() : ""}
      <form class="oi-filters" data-oi-filters role="search"><label class="oi-search">Filter loaded items<input type="search" name="query" autocomplete="off" value="${esc(state.filters.query)}" placeholder="Messages, people, or notes"></label><label>Source<select name="source">${optionsHtml([["all", "All sources"], ...[...new Map([...state.sources.map(source => [source.id, source.label || source.id]), ...items.map(item => [item.source, item.sourceLabel || item.source])]).entries()]], state.filters.source)}</select></label><label>Status<select name="status">${optionsHtml([["all", "All statuses"], ...Object.entries(STATUS)], state.filters.status)}</select></label><label>Category<select name="categoryId">${optionsHtml([["all", "All categories"], ...[...new Map([...state.categories, ...mailFeed.state.categories].map(category => [category.id, category.name])).entries()]], state.filters.categoryId)}</select></label><label>Priority<select name="priority">${optionsHtml([["all", "All priorities"], ["high", "High"], ["normal", "Normal"]], state.filters.priority)}</select></label><button class="btn" type="submit">Apply filters</button></form>
      <p class="oi-results" role="status">${rows.length} matching item${rows.length === 1 ? "" : "s"}</p><div class="oi-workbench"><section class="oi-list" aria-label="Inbox items">${rows.map(item => `<button type="button" class="oi-item${item.id === state.selectedId ? " is-selected" : ""}" data-oi-item="${esc(item.id)}" aria-pressed="${item.id === state.selectedId}"><span class="oi-item-meta"><span>${esc(item.sourceLabel || item.source)} · ${esc(KINDS[item.kind] || "Activity")}</span><span>${esc(STATUS[item.status] || item.status)}</span></span><strong>${esc(item.title || "Untitled activity")}</strong><span class="oi-item-preview">${esc(String(item.body || "").slice(0, 160))}</span><span class="oi-item-meta"><span>${item.priority === "high" ? '<b class="oi-priority">High priority</b> · ' : ""}${esc(categoryName(item.categoryId, Boolean(item.mailboxRef)))}</span><time>${esc(dateLabel(item.occurredAt))}</time></span></button>`).join("") || `<div class="oi-empty"><h2>${state.items.length ? "No matching items" : "Your inbox is ready for activity"}</h2><p>${state.items.length ? "Change the filters to see other saved items." : "Website inquiries and supported connected sources appear here. You can also record an item manually."}</p></div>`}</section>${detailHtml(current)}</div>` : ""}
      ${options.renderDrafts ? '<details class="oi-email-drafts"><summary>Email drafts and approved sending</summary><p>Prepare outbound messages and review delivery receipts in the existing communication queue.</p><div data-oi-email-drafts></div></details>' : ""}</div>`;
    wire();
  }

  async function mutate(action, success, snapshot = false) {
    if (!active() || state.busy) return;
    ++state.revision; // An older GET must not replace a completed source sync.
    state.busy = true; state.error = ""; paint();
    let focusItem = false;
    try { const payload = await action(); if (!active()) return; state.notice = success; state.adding = false; if (payload.item) { state.selectedId = payload.item.id; focusItem = true; } if (snapshot) applySnapshot(payload); else await refresh(); }
    catch (error) { if (error.status === 401) controller.destroy(); else if (active()) { state.error = error.message; paint(); } }
    finally { if (active()) { state.busy = false; paint(); if (focusItem) root.querySelector('#oi-detail-title')?.focus(); } }
  }

  function wire() {
    root.querySelector("[data-oi-refresh]")?.addEventListener("click", () => void refreshAll());
    root.querySelector("[data-oi-sync]")?.addEventListener("click", () => void mutate(async () => { const payload = await client.sync(); await mailFeed.syncAll(); return payload; }, "Sync checked. Review each source for completed or partial coverage.", true));
    root.querySelectorAll("[data-gm-view]").forEach(button => button.onclick = () => { state.view = button.dataset.gmView; state.selectedId = ""; state.adding = false; state.filters = { source: "all", status: "all", categoryId: "all", priority: "all", query: "" }; paint(); });
    root.querySelector("[data-gm-settings]")?.addEventListener("click", () => options.navigate?.("settings"));
    root.querySelectorAll("[data-gm-sync]").forEach(button => button.onclick = () => { const mailbox = mailFeed.state.mailboxes.find(row => row.id === button.dataset.gmSync); if (mailbox) void mailFeed.sync(mailbox); });
    root.querySelectorAll("[data-gm-more]").forEach(button => button.onclick = () => { const mailbox = mailFeed.state.mailboxes.find(row => row.id === button.dataset.gmMore); if (mailbox) void mailFeed.more(mailbox); });
    root.querySelector("[data-gm-review-conflict]")?.addEventListener("click", () => { const item = mailFeed.state.descriptors.find(row => row.id === state.selectedId); if (item) mailFeed.reviewConflict(item.mailboxRef); root.querySelector('[data-gm-triage] [name="status"]')?.focus(); });
    root.querySelector("[data-gm-triage]")?.addEventListener("input", event => { const item = mailFeed.state.descriptors.find(row => row.id === state.selectedId); if (item) mailFeed.updateConflict(item.mailboxRef, Object.fromEntries(new FormData(event.currentTarget))); });
    root.querySelector("[data-gm-triage]")?.addEventListener("submit", async event => { event.preventDefault(); const item = mailFeed.state.descriptors.find(row => row.id === state.selectedId); if (item) { try { await mailFeed.triage(item.mailboxRef, Object.fromEntries(new FormData(event.currentTarget))); } catch (error) { if (active()) { state.error = error.message; paint(); } } if (active()) root.querySelector("#oi-detail-title")?.focus({ preventScroll: true }); } });
    root.querySelector("[data-oi-add]")?.addEventListener("click", () => { if (!active()) return; state.adding = true; state.compose = {}; state.composeKey = globalThis.crypto?.randomUUID?.() || `inbox-${Date.now()}-${Math.random().toString(36).slice(2)}`; paint(); root.querySelector('[data-oi-compose] input[name="title"]')?.focus(); });
    root.querySelector("[data-oi-cancel-add]")?.addEventListener("click", () => { state.adding = false; paint(); });
    root.querySelector("[data-oi-social]")?.addEventListener("click", () => { if (active()) options.navigate?.("business-social"); });
    root.querySelector("[data-oi-connections]")?.addEventListener("click", () => { if (active()) options.navigate?.("settings"); });
    root.querySelectorAll("[data-oi-item]").forEach(button => button.onclick = () => { state.selectedId = button.dataset.oiItem; state.adding = false; paint(); root.querySelector("#oi-detail-title")?.focus(); });
    root.querySelector("[data-oi-filters]")?.addEventListener("submit", event => { event.preventDefault(); state.filters = Object.fromEntries(new FormData(event.currentTarget)); paint(); });
    root.querySelector("[data-oi-triage]")?.addEventListener("submit", event => { event.preventDefault(); const item = state.items.find(row => row.id === state.selectedId); if (item) void updateItem(item, Object.fromEntries(new FormData(event.currentTarget))); });
    root.querySelector("[data-oi-compose]")?.addEventListener("input", event => { if (active()) state.compose = Object.fromEntries(new FormData(event.currentTarget)); });
    root.querySelector("[data-oi-compose]")?.addEventListener("submit", event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(event.currentTarget)); state.compose = fields; void mutate(() => client.createItem({ ...fields, idempotencyKey: state.composeKey }), "Item saved in this workspace."); });
    root.querySelector("[data-oi-new-category]")?.addEventListener("submit", event => { event.preventDefault(); const name = String(new FormData(event.currentTarget).get("name") || "").trim(); if (name) void mutate(() => client.createCategory(name), "Category added."); });
    root.querySelectorAll("[data-oi-category]").forEach(form => form.onsubmit = event => { event.preventDefault(); const category = state.categories.find(row => row.id === form.dataset.oiCategory), name = String(new FormData(form).get("name") || "").trim(); if (category && name) void mutate(() => client.updateCategory(category.id, name, category.version), "Category renamed."); });
    const drafts = root.querySelector(".oi-email-drafts"), mount = root.querySelector("[data-oi-email-drafts]");
    if (drafts && mount) drafts.addEventListener("toggle", () => { if (drafts.open && active()) { const rerender = () => { if (active() && drafts.open) options.renderDrafts(mount, rerender); }; rerender(); } });
  }

  mailFeed.subscribe(paint);
  paint(); void refreshAll();
  return controller;
}
