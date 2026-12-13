import { createGmailMailboxClient } from "./gmail-mailbox-client.js?v=phantom-live-20261213-392";
export const mailboxEscape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const esc = mailboxEscape;
export function mailboxActivityDescriptor(mailbox, message, cacheRevision) {
  return { id: `mail:${mailbox.id}:${message.id}`, source: "gmail", sourceLabel: "Gmail", kind: "email", title: message.subject || "(No subject)", body: message.body || "", author: message.headers?.from || "Sender not supplied", occurredAt: message.occurredAt,
    ...message.triage, origin: "mailbox", bodyState: message.bodyState, bodyTruncated: message.bodyTruncated === true, headers: message.headers || {}, labels: message.labels || [],
    mailboxAddress: mailbox.address || '', mailboxName: mailbox.displayName || mailbox.address || 'Workspace Gmail',
    mailboxRef: Object.freeze({ connectionId: mailbox.id, connectionVersion: mailbox.version, cacheRevision, itemId: message.id, itemVersion: message.version, canTriage: mailbox.access?.triage === true }) };
}
export function createGmailMailboxFeed(options) {
  let disposed = false, generation = 0, listener = () => {};
  const state = { status: "loading", mailboxes: [], descriptors: [], categories: [], pages: new Map(), failures: new Map(), drafts: new Map(), error: "", busy: false, readiness: null, hadAuthorized: false };
  const clear = () => { state.mailboxes = []; state.descriptors = []; state.categories = []; state.pages.clear(); state.failures.clear(); state.drafts.clear(); state.readiness = null; };
  const client = createGmailMailboxClient({ ...options, onInvalidate: () => { disposed = true; ++generation; clear(); state.busy = false; listener(); options.onInvalidate?.(); } });
  const active = () => !disposed && client.active();
  const current = revision => active() && generation === revision;
  const notify = () => { if (active()) listener(); };
  const failure = operation => ({ operation, message: operation === "sync" ? "Sync did not complete." : operation === "triage" ? "Triage changes could not be verified." : operation === "pagination" ? "More saved mail could not be verified." : "Saved mail could not be verified." });
  const same = (left, right) => left.id === right.id && left.version === right.version && left.recordId === right.recordId;
  function metadata(payload) {
    if (!Array.isArray(payload.mailboxes) || payload.mailboxes.length > 16 || payload.mailboxes.some(row => !row || typeof row.id !== "string" || !row.id || row.id.length > 256 || !Number.isSafeInteger(row.version) || row.version < 0)
      || new Set(payload.mailboxes.map(row => row.id)).size !== payload.mailboxes.length) throw new Error("Mailbox access could not be verified.");
    return { rows: payload.mailboxes.filter(row => row.access?.read === true), readiness: payload.readiness || null };
  }
  function pageFor(mailbox, payload, prior, append = false) {
    if (!Array.isArray(payload.items) || payload.items.length > 50 || payload.items.some(item => !item || typeof item.id !== "string" || !item.id || !Number.isSafeInteger(item.version))
      || !Number.isSafeInteger(payload.cacheRevision) || payload.cacheRevision < 0 || payload.page?.nextCursor != null && typeof payload.page.nextCursor !== "string") throw new Error("The mailbox snapshot was incomplete.");
    const items = append && prior?.cacheRevision === payload.cacheRevision && same(prior, mailbox) ? [...prior.items, ...payload.items] : payload.items;
    return { id: mailbox.id, version: mailbox.version, recordId: mailbox.recordId, items: [...new Map(items.map(item => [item.id, item])).values()],
      cacheRevision: payload.cacheRevision, nextCursor: payload.page?.nextCursor || null, sync: payload.sync || null, categories: Array.isArray(payload.categories) ? payload.categories : [] };
  }
  function publish(revision, value, pages, failures, drafts = new Map()) {
    if (!current(revision)) return;
    clear(); state.mailboxes = value.rows; state.readiness = value.readiness; state.failures = failures;
    for (const mailbox of value.rows) {
      const page = pages.get(mailbox.id);
      if (page && same(page, mailbox)) state.pages.set(mailbox.id, page);
      else if (page) state.failures.set(mailbox.id, failure("read"));
    }
    state.hadAuthorized ||= value.rows.length > 0;
    state.categories = [...new Map([...state.pages.values()].flatMap(page => page.categories).map(row => [row.id, row])).values()];
    state.descriptors = state.mailboxes.flatMap(mailbox => { const page = state.pages.get(mailbox.id); return page ? page.items.map(item => mailboxActivityDescriptor(mailbox, item, page.cacheRevision)) : []; });
    for (const [id, draft] of drafts) {
      const mailbox = state.mailboxes.find(row => row.id === draft.connectionId && row.version === draft.connectionVersion && row.recordId === draft.recordId);
      const item = state.descriptors.find(item => item.id === id);
      if (mailbox?.access?.triage === true && item) state.drafts.set(id, { ...draft, reviewed: draft.reviewed && draft.cacheRevision === item.mailboxRef.cacheRevision && draft.itemVersion === item.mailboxRef.itemVersion,
        cacheRevision: item.mailboxRef.cacheRevision, itemVersion: item.mailboxRef.itemVersion });
    }
    for (const [id, failed] of state.failures) if (failed.conflict && ![...state.drafts.values()].some(draft => draft.connectionId === id)) state.failures.set(id, failure("triage"));
    state.status = state.failures.size || state.drafts.size ? "partial" : "ready"; state.error = ""; notify();
  }
  function hide(revision) {
    if (!current(revision)) return;
    clear(); state.status = "loading"; notify();
  }
  function globalFailure(revision, error) {
    if (!current(revision)) return;
    ++generation; clear(); state.busy = false; state.status = "error";
    state.error = error?.status === 401 ? "Sign in again to open Mail." : "Mail could not be verified. Refresh Mail.";
    if (error?.status === 401) client.destroy();
    else notify();
  }
  async function revalidate(revision, pages, failures, drafts = new Map()) {
    hide(revision);
    try { const value = metadata(await client.load()); if (current(revision)) publish(revision, value, pages, failures, drafts); }
    catch (error) { globalFailure(revision, error); }
  }
  async function collect(revision, failures = new Map(), skip = new Set(), drafts = new Map()) {
    hide(revision);
    try {
      const value = metadata(await client.load()); if (!current(revision)) return;
      state.hadAuthorized ||= value.rows.length > 0;
      const results = await Promise.allSettled(value.rows.filter(mailbox => !skip.has(mailbox.id)).map(async mailbox => {
        try { return { mailbox, page: pageFor(mailbox, await client.messages(mailbox)) }; }
        catch (error) { if (error?.status === 401) globalFailure(revision, error); throw { mailbox, error }; }
      }));
      if (!current(revision)) return;
      const pages = new Map();
      for (const result of results) {
        if (result.status === "fulfilled") pages.set(result.value.mailbox.id, result.value.page);
        else failures.set(result.reason.mailbox.id, failure("read"));
      }
      // A failure can follow another account's successful read and a membership
      // change. Recheck scope before publishing any retained sibling snapshot.
      if (failures.size) await revalidate(revision, pages, failures, drafts);
      else publish(revision, value, pages, failures, drafts);
    } catch (error) { globalFailure(revision, error); }
  }
  async function load() {
    if (!active()) return;
    const revision = ++generation, drafts = new Map(state.drafts); state.busy = false; state.error = ""; await collect(revision, new Map(), new Set(), drafts);
  }
  async function run(mailboxes, operation, action, triageDraft) {
    if (!active() || state.busy) return;
    const revision = ++generation, failures = new Map(), skip = new Set(), drafts = new Map(state.drafts); state.busy = true; state.error = ""; notify();
    try {
      for (const mailbox of mailboxes) {
        if (!current(revision)) return;
        try { await action(mailbox); if (triageDraft) drafts.delete(triageDraft.id); }
        catch (error) {
          if (!current(revision)) return;
          if (error?.status === 401) { globalFailure(revision, error); return; }
          const conflict = operation === "triage" && error?.status === 409 && triageDraft;
          failures.set(mailbox.id, conflict ? { operation, conflict: true, message: "This mailbox changed. Your edits are kept for review." } : failure(operation));
          if (conflict) drafts.set(triageDraft.id, { ...triageDraft, reviewed: false });
          else if (operation !== "sync") { skip.add(mailbox.id); if (triageDraft) drafts.delete(triageDraft.id); }
          hide(revision);
        }
      }
      if (current(revision)) await collect(revision, failures, skip, drafts);
    } finally { if (current(revision)) { state.busy = false; notify(); } }
  }
  return {
    state, active, client, subscribe(fn) { listener = fn; }, load,
    sync: mailbox => run([mailbox], "sync", row => client.sync(row)),
    syncAll: () => run(state.mailboxes.filter(row => row.access?.sync), "sync", row => client.sync(row)),
    async more(mailbox) {
      const page = state.pages.get(mailbox.id); if (!active() || !page?.nextCursor || !same(page, mailbox) || state.busy) return;
      const revision = ++generation, value = { rows: [...state.mailboxes], readiness: state.readiness }, pages = new Map(state.pages), failures = new Map(state.failures), drafts = new Map(state.drafts); state.busy = true; notify();
      try {
        const next = pageFor(mailbox, await client.messages(mailbox, page.nextCursor), page, true); if (!current(revision)) return;
        pages.set(mailbox.id, next); failures.delete(mailbox.id); publish(revision, value, pages, failures, drafts);
      } catch (error) {
        if (!current(revision)) return;
        if (error?.status === 401) { globalFailure(revision, error); return; }
        pages.delete(mailbox.id); failures.set(mailbox.id, failure("pagination")); await revalidate(revision, pages, failures, drafts);
      } finally { if (current(revision)) { state.busy = false; notify(); } }
    },
    async jobDraftSource(ref) {
      const mailbox = state.mailboxes.find(row => row.id === ref.connectionId && row.version === ref.connectionVersion);
      if (!active() || state.busy || mailbox?.access?.read !== true ||
          !state.descriptors.some(item => item.mailboxRef === ref)) {
        throw new Error("Refresh this message before drafting a job.");
      }
      return client.jobDraftSource(mailbox, ref);
    },
    triage(ref, patch) { const mailbox = state.mailboxes.find(row => row.id === ref.connectionId && row.version === ref.connectionVersion), page = state.pages.get(ref.connectionId), item = page?.items.find(row => row.id === ref.itemId && row.version === ref.itemVersion);
      if (!mailbox || !item || !ref.canTriage || page.cacheRevision !== ref.cacheRevision) return Promise.reject(new Error("This message changed. Refresh Mail before saving."));
      const changes = { ...patch };
      // An unchanged saved category may have been archived since triage.
      if (changes.categoryId === item.triage?.categoryId) delete changes.categoryId;
      if (!Object.keys(changes).length) return Promise.resolve();
      const id = `mail:${mailbox.id}:${item.id}`;
      if (state.drafts.has(id) && !state.drafts.get(id).reviewed) return Promise.reject(new Error("Review the latest saved triage before retrying."));
      return run([mailbox], "triage", row => client.triage(row, item, ref.cacheRevision, changes), { id, connectionId: mailbox.id, connectionVersion: mailbox.version, recordId: mailbox.recordId, itemId: item.id, changes }); },
    reviewConflict(ref) {
      const id = `mail:${ref.connectionId}:${ref.itemId}`, draft = state.drafts.get(id);
      if (draft && draft.cacheRevision === ref.cacheRevision && draft.itemVersion === ref.itemVersion && state.descriptors.some(item => item.id === id && item.mailboxRef.connectionVersion === ref.connectionVersion && item.mailboxRef.canTriage)) { draft.reviewed = true; notify(); }
    },
    updateConflict(ref, changes) {
      const id = `mail:${ref.connectionId}:${ref.itemId}`, draft = state.drafts.get(id);
      if (draft && draft.cacheRevision === ref.cacheRevision && draft.itemVersion === ref.itemVersion && state.descriptors.some(item => item.id === id && item.mailboxRef.connectionVersion === ref.connectionVersion && item.mailboxRef.canTriage)) draft.changes = { ...changes };
    },
    destroy() { disposed = true; ++generation; client.destroy(); clear(); state.busy = false; listener = () => {}; },
  };
}

const date = value => { const parsed = new Date(value); return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : "Not yet synced"; };
export function renderMailboxCoverage(feed) {
  const { state } = feed;
  return `<section class="gm-coverage" aria-label="Workspace mailboxes">${state.status === "loading" ? '<p role="status">Checking mailbox access…</p>' : ""}${state.error ? `<p role="alert" class="gm-error">${esc(state.error)}</p>` : ""}
    ${state.status === "partial" ? '<p role="status">Some mailbox requests did not complete. Only currently authorized saved mail is shown.</p>' : ""}
    ${state.mailboxes.map(mailbox => { const page = state.pages.get(mailbox.id), sync = page?.sync, stage = sync?.stage, failed = state.failures.get(mailbox.id); return `<article><div><b>${esc(mailbox.displayName || mailbox.address)}</b><span>${esc(mailbox.address)}</span>${failed ? `<p class="gm-error">${esc(failed.message)}${page ? " Showing saved mail; no completed operation is claimed." : " Refresh Mail or review its settings."}</p>` : ""}<p>${sync?.committedAt ? `Saved mail as of ${esc(date(sync.committedAt))}.` : "No completed mail sync yet."}${mailbox.status === "attention" || (stage?.reason && !stage.pending) ? " Sync needs attention; previously saved mail is unchanged." : ""}${stage?.pending ? ` ${stage.paused ? "Sync paused." : "Import in progress."} New mail appears after the complete batch is saved.` : ""}</p>${mailbox.syncReady === false ? '<small>Reconnect or review mailbox settings to resume sync.</small>' : stage?.paused ? '<small>Review mailbox settings before continuing this import.</small>' : ""}</div><div class="gm-actions">${mailbox.access?.sync ? `<button class="btn" type="button" data-gm-sync="${esc(mailbox.id)}"${state.busy || mailbox.syncReady === false || (stage?.paused && !stage.canContinue) ? " disabled" : ""}>${stage?.pending && stage.canContinue ? "Continue sync" : "Sync mail"}</button>` : ""}${page?.nextCursor ? `<button class="btn" type="button" data-gm-more="${esc(mailbox.id)}"${state.busy ? " disabled" : ""}>Load more saved mail</button>` : ""}</div></article>`; }).join("")}
    ${state.status === "ready" && !state.mailboxes.length ? '<p>No mailboxes are available to your account in this workspace.</p>' : ""}<button class="btn btn-quiet" type="button" data-gm-settings>Mailbox settings</button></section>`;
}
export function renderMailboxDetail(item, categories, busy, draft, jobDraft) {
  const triage = item.mailboxRef.canTriage, edited = draft ? { ...item, ...draft.changes } : item;
  const categoryChoices = categories.map(row => [row.id, row.name]);
  for (const id of [item.categoryId, edited.categoryId]) if (id && !categoryChoices.some(row => row[0] === id)) categoryChoices.unshift([id, "Saved category (inactive)"]);
  if (!categoryChoices.length) categoryChoices.push(["email", "Email"]);
  const select = (name, choices, value) => `<select name="${name}">${choices.map(([id, label]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
  const conflict = draft && triage ? `<section class="gm-confirm" aria-label="Review mail triage conflict"><p role="alert">This mailbox changed. Your edits are kept below. Review the latest saved triage before retrying.</p><details open><summary>Latest saved triage</summary><dl><div><dt>Status</dt><dd>${esc(item.status)}</dd></div><div><dt>Priority</dt><dd>${esc(item.priority)}</dd></div><div><dt>Category</dt><dd>${esc(categories.find(row => row.id === item.categoryId)?.name || "Saved category (inactive)")}</dd></div><div><dt>Assigned to</dt><dd>${esc(item.assignee || "Unassigned")}</dd></div><div><dt>Internal notes</dt><dd class="oi-message">${esc(item.notes || "No saved notes")}</dd></div></dl></details><button class="btn" type="button" data-gm-review-conflict${busy || draft.reviewed ? " disabled" : ""}>${draft.reviewed ? "Latest triage reviewed" : "I reviewed the saved triage"}</button></section>` : "";
  const draftAction = jobDraft ? `<div class="gm-actions"><button class="btn btn-primary" type="button" data-oi-draft-mail-project${busy || jobDraft.pending ? " disabled" : ""}>${jobDraft.pending ? "Checking message…" : "Draft job"}</button></div>
    ${item.body ? '<p class="oi-muted">Select a passage in this message to include it in the brief.</p>' : ""}
    ${jobDraft.error ? `<p class="gm-error" role="alert">${esc(jobDraft.error)}</p>` : ""}` : "";
  return `<section class="oi-detail gm-detail" aria-labelledby="oi-detail-title"><p class="oi-eyebrow">Gmail · Read-only message</p><h2 id="oi-detail-title" tabindex="-1">${esc(item.title)}</h2><p class="oi-byline">Mailbox: ${esc(item.mailboxAddress || item.mailboxName || "Workspace Gmail")}</p><p class="oi-byline">${esc(item.author)} · ${esc(date(item.occurredAt))}</p><details><summary>Message headers</summary><dl>${["to", "cc", "replyTo", "date"].filter(key => item.headers[key]).map(key => `<div><dt>${esc({ to: "To", cc: "Cc", replyTo: "Reply to", date: "Date" }[key])}</dt><dd>${esc(item.headers[key])}</dd></div>`).join("")}</dl></details>${item.bodyState !== "plain" || item.bodyTruncated ? '<p class="oi-muted">Message preview. Some content may be unavailable or shortened.</p>' : ""}<div class="oi-message"${item.body ? " data-gm-original-body" : ""}>${esc(item.body || "No plain text preview is available.")}</div>${draftAction}<p class="oi-muted">Mailbox content is read only. Triage is private to this workspace.</p>${conflict}
    ${triage ? `<form class="oi-triage" data-gm-triage><div class="oi-fields"><label>Status${select("status", [["new", "New"], ["open", "In review"], ["waiting", "Waiting"], ["resolved", "Resolved"]], edited.status)}</label><label>Priority${select("priority", [["normal", "Normal"], ["high", "High"]], edited.priority)}</label><label>Category${select("categoryId", categoryChoices, edited.categoryId)}</label><label>Assigned to<input name="assignee" maxlength="180" value="${esc(edited.assignee || "")}"></label></div><label>Internal notes<textarea name="notes" rows="4" maxlength="6000">${esc(edited.notes || "")}</textarea></label><button class="btn btn-primary"${busy || draft && !draft.reviewed ? " disabled" : ""}>Save mail triage</button></form>` : `${item.notes ? `<h3>Internal notes</h3><p class="oi-message">${esc(item.notes)}</p>` : ""}<p class="oi-muted">You have read access to this mailbox.</p>`}</section>`;
}
