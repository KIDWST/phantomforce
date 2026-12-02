import { createGmailMailboxClient } from "./gmail-mailbox-client.js?v=phantom-live-20261202-271";
export const mailboxEscape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const esc = mailboxEscape;
export function mailboxActivityDescriptor(mailbox, message, cacheRevision) {
  return { id: `mail:${mailbox.id}:${message.id}`, source: "gmail", sourceLabel: "Gmail", kind: "email", title: message.subject || "(No subject)", body: message.body || "", author: message.headers?.from || "Sender not supplied", occurredAt: message.occurredAt,
    ...message.triage, origin: "mailbox", bodyState: message.bodyState, bodyTruncated: message.bodyTruncated === true, headers: message.headers || {}, labels: message.labels || [],
    mailboxRef: Object.freeze({ connectionId: mailbox.id, connectionVersion: mailbox.version, cacheRevision, itemId: message.id, itemVersion: message.version, canTriage: mailbox.access?.triage === true }) };
}
export function createGmailMailboxFeed(options) {
  let disposed = false, generation = 0, listener = () => {};
  const state = { status: "loading", mailboxes: [], descriptors: [], categories: [], pages: new Map(), error: "", busy: false, readiness: null, hadAuthorized: false };
  const clear = () => { state.mailboxes = []; state.descriptors = []; state.categories = []; state.pages.clear(); listener(); };
  const client = createGmailMailboxClient({ ...options, onInvalidate: () => { disposed = true; clear(); options.onInvalidate?.(); } });
  const active = () => !disposed && client.active();
  const notify = () => { if (active()) listener(); };
  function absorb(mailbox, payload, append = false) {
    if (!Array.isArray(payload.items) || !Number.isSafeInteger(payload.cacheRevision) || payload.cacheRevision < 0) throw new Error("The mailbox snapshot was incomplete. Refresh Mail.");
    const prior = state.pages.get(mailbox.id), items = append && prior?.cacheRevision === payload.cacheRevision ? [...prior.items, ...payload.items] : payload.items;
    const unique = [...new Map(items.map(item => [item.id, item])).values()];
    state.pages.set(mailbox.id, { items: unique, cacheRevision: payload.cacheRevision, nextCursor: payload.page?.nextCursor || null, sync: payload.sync || null });
    if (Array.isArray(payload.categories)) state.categories = payload.categories;
    state.descriptors = state.mailboxes.flatMap(row => { const page = state.pages.get(row.id); return page ? page.items.map(item => mailboxActivityDescriptor(row, item, page.cacheRevision)) : []; });
  }
  async function load() {
    if (!active()) return;
    const current = ++generation; state.status = "loading"; state.error = ""; clear();
    try {
      const payload = await client.load(); if (!active() || generation !== current) return;
      if (!Array.isArray(payload.mailboxes) || payload.mailboxes.length > 16) throw new Error("Mailbox access could not be verified.");
      state.readiness = payload.readiness;
      state.mailboxes = payload.mailboxes.filter(row => row.access?.read === true && typeof row.id === "string" && Number.isSafeInteger(row.version));
      state.hadAuthorized = state.mailboxes.length > 0;
      const results = await Promise.allSettled(state.mailboxes.map(async mailbox => ({ mailbox, payload: await client.messages(mailbox) })));
      if (!active() || generation !== current) return;
      for (const result of results) {
        if (result.status === "fulfilled") absorb(result.value.mailbox, result.value.payload);
        else throw result.reason;
      }
      state.status = "ready";
    } catch (error) { if (!active() || generation !== current) return; clear(); state.status = "error"; state.error = error.message || "Mail could not be verified."; }
    notify();
  }
  async function run(action) { if (!active() || state.busy) return; state.busy = true; state.error = ""; notify(); try { await action(); if (active()) await load(); } catch (error) { if (active()) { clear(); state.error = error.message || "Mail could not be saved."; state.status = "error"; } } finally { if (active()) { state.busy = false; notify(); } } }
  return {
    state, active, client, subscribe(fn) { listener = fn; }, load,
    sync: mailbox => run(() => client.sync(mailbox)),
    syncAll: () => run(async () => { for (const mailbox of state.mailboxes.filter(row => row.access?.sync)) await client.sync(mailbox); }),
    async more(mailbox) { const page = state.pages.get(mailbox.id); if (!page?.nextCursor || state.busy) return; state.busy = true; notify(); try { const payload = await client.messages(mailbox, page.nextCursor); if (active()) absorb(mailbox, payload, true); } catch (error) { if (active()) { clear(); state.error = error.message; } } finally { if (active()) { state.busy = false; notify(); } } },
    triage(ref, patch) { const mailbox = state.mailboxes.find(row => row.id === ref.connectionId && row.version === ref.connectionVersion), page = state.pages.get(ref.connectionId), item = page?.items.find(row => row.id === ref.itemId && row.version === ref.itemVersion);
      if (!mailbox || !item || !ref.canTriage || page.cacheRevision !== ref.cacheRevision) return Promise.reject(new Error("This message changed. Refresh Mail before saving."));
      const changes = { ...patch };
      // A saved category may have been archived since this message was triaged.
      // Revalidating that unchanged ID would either reject a notes-only edit or
      // silently replace it with the browser's first active option.
      if (changes.categoryId === item.triage?.categoryId) delete changes.categoryId;
      if (!Object.keys(changes).length) return Promise.resolve();
      return run(() => client.triage(mailbox, item, ref.cacheRevision, changes)); },
    destroy() { disposed = true; ++generation; client.destroy(); clear(); listener = () => {}; },
  };
}
const date = value => { const parsed = new Date(value); return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : "Not yet synced"; };
export function renderMailboxCoverage(feed) {
  const { state } = feed;
  return `<section class="gm-coverage" aria-label="Workspace mailboxes">${state.status === "loading" ? '<p role="status">Checking mailbox access…</p>' : ""}${state.error ? `<p role="alert" class="gm-error">${esc(state.error)}</p>` : ""}
    ${state.mailboxes.map(mailbox => { const page = state.pages.get(mailbox.id), sync = page?.sync, stage = sync?.stage; return `<article><div><b>${esc(mailbox.displayName || mailbox.address)}</b><span>${esc(mailbox.address)}</span><p>${sync?.committedAt ? `Saved mail as of ${esc(date(sync.committedAt))}.` : "No completed mail sync yet."}${mailbox.status === "attention" || (stage?.reason && !stage.pending) ? " Sync needs attention; previously saved mail is unchanged." : ""}${stage?.pending ? ` ${stage.paused ? "Sync paused." : "Import in progress."} New mail appears after the complete batch is saved.` : ""}</p>${mailbox.syncReady === false ? '<small>Reconnect or review mailbox settings to resume sync.</small>' : stage?.paused ? '<small>Review mailbox settings before continuing this import.</small>' : ""}</div><div class="gm-actions">${mailbox.access?.sync ? `<button class="btn" type="button" data-gm-sync="${esc(mailbox.id)}"${state.busy || mailbox.syncReady === false || (stage?.paused && !stage.canContinue) ? " disabled" : ""}>${stage?.pending && stage.canContinue ? "Continue sync" : "Sync mail"}</button>` : ""}${page?.nextCursor ? `<button class="btn" type="button" data-gm-more="${esc(mailbox.id)}"${state.busy ? " disabled" : ""}>Load more saved mail</button>` : ""}</div></article>`; }).join("")}
    ${state.status === "ready" && !state.mailboxes.length ? '<p>No mailboxes are available to your account in this workspace.</p>' : ""}<button class="btn btn-quiet" type="button" data-gm-settings>Mailbox settings</button></section>`;
}
export function renderMailboxDetail(item, categories, busy) {
  const triage = item.mailboxRef.canTriage;
  const categoryChoices = categories.map(row => [row.id, row.name]);
  if (item.categoryId && !categories.some(row => row.id === item.categoryId)) categoryChoices.unshift([item.categoryId, "Saved category (inactive)"]);
  if (!categoryChoices.length) categoryChoices.push(["email", "Email"]);
  const select = (name, choices, value) => `<select name="${name}">${choices.map(([id, label]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
  return `<section class="oi-detail gm-detail" aria-labelledby="oi-detail-title"><p class="oi-eyebrow">Gmail · Read-only message</p><h2 id="oi-detail-title" tabindex="-1">${esc(item.title)}</h2><p class="oi-byline">${esc(item.author)} · ${esc(date(item.occurredAt))}</p><details><summary>Message headers</summary><dl>${["to", "cc", "replyTo", "date"].filter(key => item.headers[key]).map(key => `<div><dt>${esc({ to: "To", cc: "Cc", replyTo: "Reply to", date: "Date" }[key])}</dt><dd>${esc(item.headers[key])}</dd></div>`).join("")}</dl></details>${item.bodyState !== "plain" || item.bodyTruncated ? '<p class="oi-muted">Message preview. Some content may be unavailable or shortened.</p>' : ""}<div class="oi-message">${esc(item.body || "No plain text preview is available.")}</div><p class="oi-muted">Mailbox content is read only. Triage is private to this workspace.</p>
    ${triage ? `<form class="oi-triage" data-gm-triage><div class="oi-fields"><label>Status${select("status", [["new", "New"], ["open", "In review"], ["waiting", "Waiting"], ["resolved", "Resolved"]], item.status)}</label><label>Priority${select("priority", [["normal", "Normal"], ["high", "High"]], item.priority)}</label><label>Category${select("categoryId", categoryChoices, item.categoryId)}</label><label>Assigned to<input name="assignee" maxlength="180" value="${esc(item.assignee || "")}"></label></div><label>Internal notes<textarea name="notes" rows="4" maxlength="6000">${esc(item.notes || "")}</textarea></label><button class="btn btn-primary"${busy ? " disabled" : ""}>Save mail triage</button></form>` : `${item.notes ? `<h3>Internal notes</h3><p class="oi-message">${esc(item.notes)}</p>` : ""}<p class="oi-muted">You have read access to this mailbox.</p>`}</section>`;
}
