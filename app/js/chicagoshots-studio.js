import { currentWs, session } from "./store.js?v=phantom-live-20261209-292";
import { invalidateOrgCrmCache } from "./workspaces.js?v=phantom-live-20261209-292";

const TENANT_ID = "client-chicagoshots";
const MAX_INLINE_FILE_BYTES = 12 * 1024 * 1024;
const CONNECTED = new Set(["CONNECTED", "LIMITED_PERMISSIONS"]);
const OPEN_INQUIRY = new Set(["new", "reviewing", "qualified"]);
const INQUIRY_LABELS = { new: "New", reviewing: "Reviewing", qualified: "Qualified", booked: "Booked", closed: "Closed" };
const chicagoDay = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "America/Chicago" });
const eventDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const thumbUrls = new Map();
const inquiryCrmStates = new Map();
let studioRoot = null;
let studioOpts = {};
let studioState = { status: "idle", data: null, error: "", upload: null, uploadCampaignId: "" };
let studioLease = null;
let studioEpoch = 0;
const studioIdentity = () => { const current = session.get?.() || {}; return JSON.stringify([currentWs(), session.token?.() || '', current.sessionId || '', current.userId || '', current.orgRole || '', current.role || '']); };
const studioCurrent = lease => Boolean(lease && lease === studioLease && lease.epoch === studioEpoch && lease.identity === studioIdentity() && lease.workspace === currentWs() && lease.root?.isConnected !== false);
function captureStudio() { if (!studioCurrent(studioLease)) throw new Error('The workspace or sign-in changed. Reopen Studio.'); return studioLease; }
function beginStudioLease(root, opts = {}) {
  if (studioLease && (studioLease.root !== root || studioLease.identity !== studioIdentity())) disposeChicagoShotsStudio();
  studioRoot = root; studioOpts = opts;
  if (!studioLease) { const current = session.get?.() || {}; studioLease = { epoch: ++studioEpoch, root, workspace: currentWs(), identity: studioIdentity(), token: session.token?.() || '', sessionId: current.sessionId || '', controllers: new Set(), sequence: 0 }; }
  return studioLease;
}
export function disposeChicagoShotsStudio(root) {
  if (root && root !== studioRoot) return;
  studioEpoch++; const previous = studioLease; studioLease = null;
  for (const controller of previous?.controllers || []) controller.abort();
  for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
  thumbUrls.clear(); inquiryCrmStates.clear(); studioState = { status: 'idle', data: null, error: '', upload: null, uploadCampaignId: '' };
  studioRoot?.replaceChildren?.(); studioRoot = null; studioOpts = {};
}
for (const event of ['pf:business-switch-start','pf:session-change','pagehide']) globalThis.window?.addEventListener?.(event, () => disposeChicagoShotsStudio());

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character]);
}

function authHeaders(extra = {}, lease = captureStudio()) {
  if (!studioCurrent(lease)) throw new Error('Current Studio access is required.');
  return {
    ...extra,
    'x-phantomforce-business': lease.workspace,
    ...(lease.token ? { Authorization: `Bearer ${lease.token}` } : {}),
    ...(lease.sessionId ? { "x-phantomforce-session": lease.sessionId } : {}),
  };
}

async function api(path, options = {}, lease = captureStudio(), decode = response => response.json().catch(() => ({}))) {
  if (!studioCurrent(lease)) throw new Error('Current Studio access is required.');
  const controller = new AbortController(); lease.controllers.add(controller);
  try { const response = await fetch(path, {
    ...options,
    headers: authHeaders(options.headers || {}, lease),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000), ...(options.signal ? [options.signal] : [])]), cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  if (!studioCurrent(lease)) { void response.body?.cancel().catch(() => {}); throw new Error('The Studio view changed.'); }
  if ([401,403].includes(response.status)) { void response.body?.cancel().catch(() => {}); disposeChicagoShotsStudio(lease.root); lease.root.innerHTML = '<section class="cs-state" role="alert"><h2>Studio access changed.</h2><p>Sign in again or reopen Studio to verify your current access.</p></section>'; throw new Error('Current Studio access is required.'); }
  const payload = await decode(response);
  if (!studioCurrent(lease)) throw new Error('The Studio view changed.');
  if (payload?.tenant_id && payload.tenant_id !== lease.workspace) throw new Error('The response belongs to another workspace.');
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload;
  } finally { lease.controllers.delete(controller); }
}

function money(value) {
  return `$${Number(value || 0).toLocaleString()}`;
}

function bytes(value) {
  const size = Number(value || 0);
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(size > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

function shortDate(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
    : "Review";
}

function calendarDay(value) {
  const day = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? date : null;
}

function statusClass(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

function campaignStatusLabel(value) {
  return ({
    planned: "Planned",
    in_progress: "In progress",
    ready_for_review: "In approvals",
    approved: "Approved",
    published: "Published",
  })[value] || "Planned";
}

function campaignAction(deliverable) {
  if (deliverable.status === "planned") return { label: "Start", next: "in_progress", disabled: false };
  if (deliverable.status === "in_progress") return { label: "Send to approvals", next: "ready_for_review", disabled: false };
  if (deliverable.status === "ready_for_review") return { label: "Review in Approvals", next: "", disabled: false, open: "approvals" };
  return { label: deliverable.status === "published" ? "Published" : "Approved", next: "", disabled: true };
}

function notify(message, lease = studioLease) {
  if (studioCurrent(lease)) studioOpts.notify?.("ChicagoShots Studio", message);
}

async function copyCampaignLink(tag, name) {
  const lease = captureStudio();
  const link = `https://chicagoshots.com/?pf_campaign=${encodeURIComponent(tag)}&utm_campaign=${encodeURIComponent(tag)}#contact`;
  try {
    await navigator.clipboard.writeText(link);
    notify(`${name} tracked inquiry link copied. Add the channel source when you publish.`, lease);
  } catch {
    notify(`Copy this tracked link: ${link}`, lease);
  }
}

async function loadStudio(force = false) {
  const lease = captureStudio();
  const workspace = currentWs();
  const sameWorkspace = studioState.workspace === workspace;
  if (sameWorkspace && (studioState.status === "loading" || (studioState.status === "ready" && !force))) return;
  const sequence = ++lease.sequence;
  if (!sameWorkspace) inquiryCrmStates.clear();
  const crmStatesAtLoad = new Map(inquiryCrmStates);
  studioState = { ...studioState, workspace, status: "loading", error: "" };
  rerender();
  try {
    const [desk, websiteResult, productionResult] = await Promise.allSettled([
      api("/phantom-ai/ops/chicagoshots/studio?limit=12"),
      api("/phantom-ai/ops/chicagoshots/website-metrics"),
      api("/api/business-workspaces/records", {
        headers: { "x-phantomforce-business": workspace },
        signal: AbortSignal.timeout(10_000),
      }),
    ]);
    if (!studioCurrent(lease) || sequence !== lease.sequence) return;
    const website = websiteResult.status === 'fulfilled' ? websiteResult.value : null;
    const production = productionResult.status === 'fulfilled' ? productionResult.value : null;
    if (desk.status !== 'fulfilled') {
      if (production?.ok === true && production.tenant_id === workspace && Array.isArray(production.records)) {
        studioState = { ...studioState, status: 'partial', data: { production, website }, error: '' }; rerender(); return;
      }
      throw new Error('Studio sources unavailable');
    }
    const data = desk.value;
    data.website = website;
    data.production = production;
    for (const [id, state] of crmStatesAtLoad) {
      if (!state.pending && inquiryCrmStates.get(id) === state) inquiryCrmStates.delete(id);
    }
    studioState = { ...studioState, status: "ready", data, error: "" };
  } catch (error) {
    if (!studioCurrent(lease) || sequence !== lease.sequence) return;
    studioState = { ...studioState, status: "error", error: "Studio sources could not be verified. Retry to load your current production desk." };
  }
  rerender();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

async function uploadOne(file, campaignId, lease) {
  const image = await readFileAsDataUrl(file);
  if (!studioCurrent(lease)) return;
  return api("/phantom-ai/content/assets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tenant_id: TENANT_ID, campaign_id: campaignId || undefined, image, filename: file.name }),
  }, lease);
}

async function uploadBatch(files, campaignId = "") {
  const lease = captureStudio();
  const selected = [...files].filter((file) => /^(image|video|audio)\//.test(file.type));
  if (!selected.length) {
    notify("Choose image, video, or audio files.");
    return;
  }
  const oversized = selected.filter((file) => file.size > MAX_INLINE_FILE_BYTES);
  const queue = selected.filter((file) => file.size <= MAX_INLINE_FILE_BYTES);
  const campaign = (studioState.data?.campaigns || []).find((item) => item.id === campaignId);
  const progress = { total: selected.length, completed: 0, failed: oversized.length, current: "Preparing batch", campaignName: campaign?.name || "General media library" };
  studioState.upload = progress;
  rerender();

  const failures = oversized.map((file) => `${file.name} is over the 12 MB cross-device staging limit`);
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length && studioCurrent(lease)) {
      const file = queue[cursor++];
      progress.current = file.name;
      rerender();
      try {
        await uploadOne(file, campaignId, lease);
        if (!studioCurrent(lease)) return;
        progress.completed += 1;
      } catch (error) {
        if (!studioCurrent(lease)) return;
        progress.failed += 1;
        failures.push(`${file.name}: ${error?.message || "upload failed"}`);
      }
      rerender();
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  if (!studioCurrent(lease)) return;
  const success = progress.completed;
  studioState.upload = null;
  notify(`${success} file${success === 1 ? "" : "s"} staged in ${campaign?.name || "the general media library"}${failures.length ? `; ${failures.length} need attention` : " with automatic preview thumbnails"}.`);
  if (failures.length) console.warn("[ChicagoShots Studio] Files not staged", failures);
  await loadStudio(true);
}

async function queueReplyDrafts() {
  const lease = captureStudio();
  const button = studioRoot?.querySelector("[data-cs-queue-replies]");
  if (button) button.disabled = true;
  try {
    const payload = await api("/phantom-ai/ops/chicagoshots/reply-drafts/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ limit: 8 }),
    }, lease);
    if (!studioCurrent(lease)) return;
    notify(`${payload.queued?.length || 0} reply draft${payload.queued?.length === 1 ? "" : "s"} added to Approvals. Nothing was sent.`);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    notify(error?.message || "Reply drafts could not be queued.");
    if (button) button.disabled = false;
  }
}

async function refreshLocalLibrary() {
  const lease = captureStudio();
  const button = studioRoot?.querySelector("[data-cs-scan-folder]");
  if (button) button.disabled = true;
  try {
    const payload = await api("/phantom-ai/local-assets/refresh", { method: "POST" }, lease);
    if (!studioCurrent(lease)) return;
    notify(`${Number(payload.count || 0).toLocaleString()} full-size files indexed from ${payload.root_label || "the local media folder"}.`);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    notify(error?.message || "The local media folder could not be refreshed.");
    if (button) button.disabled = false;
  }
}

async function updateCampaignDeliverable(campaignId, deliverableId, status) {
  const lease = captureStudio();
  const key = `${campaignId}:${deliverableId}`;
  studioState.campaignUpdating = key;
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/deliverables/${encodeURIComponent(deliverableId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    }, lease);
    if (!studioCurrent(lease)) return;
    notify(payload.approval_queued
      ? `${payload.deliverable?.name || "Deliverable"} is in Approvals. Nothing was published.`
      : `${payload.deliverable?.name || "Deliverable"} is now ${campaignStatusLabel(payload.deliverable?.status).toLowerCase()}.`);
    studioState.campaignUpdating = "";
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignUpdating = "";
    notify(error?.message || "The campaign milestone could not be updated.");
    rerender();
  }
}

async function createCampaign(form) {
  const lease = captureStudio();
  const values = new FormData(form);
  studioState.campaignCreating = true;
  rerender();
  try {
    const payload = await api("/phantom-ai/ops/chicagoshots/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: values.get("name"),
        template: values.get("template"),
        date_label: values.get("date_label"),
        target_outcome: values.get("target_outcome"),
        channels: values.getAll("channels"),
      }),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.campaignCreating = false;
    studioState.showCampaignForm = false;
    notify(`${payload.campaign?.name || "Campaign"} is ready with a complete production blueprint. Nothing was published.`);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignCreating = false;
    notify(error?.message || "The campaign could not be created.");
    rerender();
  }
}

async function beginSocialConnection(providerId, providerName) {
  captureStudio();
  if (!["youtube", "facebook", "instagram", "tiktok", "x", "linkedin", "pinterest"].includes(providerId)) return;
  studioOpts.openWorkspace?.("business-social");
  notify(`Connect ${providerName} in this workspace's Social accounts. Its verified account flow will guide authorization.`);
}

function heroMarkup(data) {
  const crm = data.crm?.summary || {};
  return `
    <section class="cs-hero">
      <div class="cs-hero-copy">
        <p class="cs-eyebrow">PHANTOMFORCE × CHICAGOSHOTS</p>
        <h2>One studio. Every growth lane.</h2>
        <p>Bring footage in once, package it for every channel, keep every lead moving, and hold the final send behind your approval.</p>
        <div class="cs-hero-actions">
          <button type="button" class="cs-button cs-button-primary" data-cs-upload-open>Upload a batch</button>
          <button type="button" class="cs-button" data-open-ws="content">Build social posts</button>
          <a class="cs-button" href="https://chicagoshots.com" target="_blank" rel="noreferrer">Open live site</a>
        </div>
      </div>
      <div class="cs-command-score" aria-label="ChicagoShots command score">
        <span>NEXPROSPEX ESTIMATE</span>
        <b>${money(crm.open_pipeline_value)}</b>
        <i>${Number(crm.contacts_total || 0).toLocaleString()} source contacts · legacy estimated opportunity value, not sales</i>
      </div>
    </section>`;
}

function runwayMarkup(production, workspace) {
  const records = production?.records;
  const available = production?.tenant_id === workspace && Array.isArray(records)
    && records.every((record) => (record?.businessId || record?.tenantId || record?.ws) === workspace);
  const today = chicagoDay.format(new Date());
  const upcoming = available
    ? records.filter((record) => record.kind === "shoot" && record.status === "scheduled" && calendarDay(record.due) && record.due >= today)
      .sort((a, b) => a.due.localeCompare(b.due)).slice(0, 3)
    : [];
  return `
    <section class="cs-runway" aria-labelledby="cs-runway-title">
      <header><h3 id="cs-runway-title">Upcoming shoots</h3><button class="cs-button" type="button" data-open-ws="business-bookings">Review client requests</button></header>
      ${upcoming.length
        ? `<div class="cs-runway-shoots">${upcoming.map((record) => `<article><time datetime="${esc(record.due)}">${esc(eventDay.format(calendarDay(record.due)))}</time><div><b>${esc(record.title)}</b>${record.customer ? `<span>${esc(record.customer)}</span>` : ""}</div></article>`).join("")}</div>`
        : `<p class="cs-empty">${available ? "No upcoming shoots are scheduled." : "Shoot plans are unavailable. Open Calendar to review your internal schedule."}</p>`}
    </section>`;
}

function campaignMarkup(data) {
  const campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
  const channelOptions = ["Instagram", "TikTok", "YouTube", "Facebook", "LinkedIn", "Podcast", "Website"];
  return `
    <section class="cs-campaign-engine" aria-labelledby="cs-campaign-title">
      <header class="cs-campaign-head">
        <div><p class="cs-eyebrow">PRODUCTION CAMPAIGNS</p><h3 id="cs-campaign-title">Production plans & deliverables</h3></div>
        <div><b>${campaigns.filter(row => row.provenance === 'saved_plan').length}</b><span>saved campaign plans · ${campaigns.filter(row => row.provenance !== 'saved_plan').length} starter templates</span><button type="button" data-cs-new-campaign>${studioState.showCampaignForm ? "Close builder" : "New campaign"}</button></div>
      </header>
      ${studioState.showCampaignForm ? `<form class="cs-campaign-builder" data-cs-campaign-form>
        <header><div><span>NEW CAMPAIGN ENGINE</span><h4>Choose the lane. PhantomForce builds the operating plan.</h4></div><button type="button" data-cs-cancel-campaign aria-label="Close campaign builder">×</button></header>
        <div class="cs-campaign-form-grid">
          <label><span>Campaign name *</span><input name="name" required minlength="3" maxlength="120" placeholder="Example: Fall Sports Recruitment Push"></label>
          <label><span>Campaign blueprint *</span><select name="template" required><option value="wedding">Wedding + milestone</option><option value="conference">Conference + expert media</option><option value="podcast">Podcast + expert series</option><option value="sports">Sports + athletes</option><option value="brand">Brand + business content</option><option value="custom">Custom campaign</option></select></label>
          <label><span>Date or timing</span><input name="date_label" maxlength="80" placeholder="November 2026 or Ongoing"></label>
          <label class="is-wide"><span>Business outcome *</span><textarea name="target_outcome" required minlength="10" maxlength="320" rows="3" placeholder="What should this media make happen for the client?"></textarea></label>
        </div>
        <fieldset><legend>Channel override <i>Optional—leave blank for blueprint recommendations</i></legend><div>${channelOptions.map((channel) => `<label><input type="checkbox" name="channels" value="${channel}"><span>${channel}</span></label>`).join("")}</div></fieldset>
        <footer><span>Creates an internal plan only. No post, email, or CRM message is sent.</span><button class="cs-button cs-button-primary" type="submit" ${studioState.campaignCreating ? "disabled" : ""}>${studioState.campaignCreating ? "Building…" : "Create campaign engine"}</button></footer>
      </form>` : ""}
      <div class="cs-campaign-grid">
        ${campaigns.map((campaign) => {
          const deliverables = Array.isArray(campaign.deliverables) ? campaign.deliverables : [];
          const reviewReady = deliverables.filter((item) => ["ready_for_review", "approved", "published"].includes(item.status)).length;
          const inProgress = deliverables.filter((item) => item.status === "in_progress").length;
          const assetCount = Number(campaign.outcomes?.assets_total || 0);
          const inquiryCount = Number(campaign.outcomes?.inquiries_total || 0);
          const progress = deliverables.length ? Math.round((reviewReady / deliverables.length) * 100) : 0;
          return `<article class="cs-campaign-card">
            <header><div><span>${campaign.provenance === 'saved_plan' ? 'Saved plan' : 'Starter template · work not verified'} · ${esc(campaign.dateLabel)}</span><h4>${esc(campaign.name)}</h4><i>${esc(campaign.serviceLine)}</i></div><strong>${progress}%</strong></header>
            <p>${esc(campaign.targetOutcome)}</p>
            <div class="cs-campaign-progress" aria-label="${progress}% review-ready"><i style="--progress:${progress}%"></i></div>
            <div class="cs-campaign-counts"><span>${assetCount} assets</span><span>${inquiryCount} attributed inquiries</span><span>${reviewReady} review-ready</span><span>${inProgress} in progress</span><span>${deliverables.length} tasks</span></div>
            <div class="cs-campaign-deliverables">
              ${deliverables.map((deliverable) => {
                const action = campaignAction(deliverable);
                const key = `${campaign.id}:${deliverable.id}`;
                const updating = studioState.campaignUpdating === key;
                const attrs = action.open
                  ? `data-open-ws="${action.open}"`
                  : `data-cs-campaign="${esc(campaign.id)}" data-cs-deliverable="${esc(deliverable.id)}" data-cs-next-status="${esc(action.next)}"`;
                return `<div class="cs-campaign-task is-${statusClass(deliverable.status)}"><i></i><div><b>${esc(deliverable.name)}</b><span>${campaignStatusLabel(deliverable.status)}</span></div><button type="button" ${attrs} ${(action.disabled || updating) ? "disabled" : ""}>${updating ? "Saving…" : esc(action.label)}</button></div>`;
              }).join("")}
            </div>
            <div class="cs-campaign-foot"><div>${campaign.channels.map((channel) => `<span>${esc(channel)}</span>`).join("")}</div><div class="cs-attribution-row"><code>${esc(campaign.attributionTag)}</code><button type="button" data-cs-copy-campaign="${esc(campaign.attributionTag)}" data-cs-campaign-name="${esc(campaign.name)}">Copy tracked link</button></div></div>
          </article>`;
        }).join("") || `<p class="cs-empty">Campaign engines are not available yet.</p>`}
      </div>
      <footer><span>Production updates are internal. Attribution shows real matched inquiries only.</span><b>Review stays in Approvals. Publishing requires a provider receipt.</b></footer>
    </section>`;
}

function metricsMarkup(data) {
  const crm = data.crm?.summary || {};
  return `
    <section class="cs-metrics" aria-label="Business metrics">
      <article><span>NexProspex contacts</span><b>${Number(crm.contacts_total || 0).toLocaleString()}</b><i>${Number(crm.verified_contacts || 0).toLocaleString()} meet the source confidence threshold</i></article>
      <article><span>Organizations</span><b>${Number(crm.organizations_total || 0).toLocaleString()}</b><i>${Number(crm.immediate_opportunities || 0).toLocaleString()} priority opportunities</i></article>
      <article class="is-alert"><span>Follow-ups due</span><b>${Number(crm.follow_ups_due_or_ready || 0).toLocaleString()}</b><i>${Number(crm.follow_ups_overdue || 0).toLocaleString()} overdue in NexProspex</i></article>
      <article><span>Media staged</span><b>${Number(data.media?.assets_total || 0).toLocaleString()}</b><i>${bytes(data.media?.bytes_total || 0)} cross-device</i></article>
      <article><span>Publish records</span><b>${Number(data.publishing?.total || 0).toLocaleString()}</b><i>${Number(data.publishing?.pending_approval || 0)} awaiting approval</i></article>
      <article><span>Website inquiries</span><b>${Number(data.inquiries?.total || 0).toLocaleString()}</b><i>${Number(data.inquiries?.new || 0)} new · reply drafts queued</i></article>
    </section>`;
}

function mediaMarkup(data) {
  const assets = data.media?.recent_assets || [];
  const campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
  const campaignNames = new Map(campaigns.map((campaign) => [campaign.id, campaign.name]));
  const local = data.media?.local_library || {};
  const upload = studioState.upload;
  return `
    <section class="cs-panel cs-media-panel">
      <header><div><p class="cs-eyebrow">01 · INGEST</p><h3>Media intake + auto thumbnails</h3></div><button class="cs-link" type="button" data-open-ws="media">Full Media Lab →</button></header>
      <div class="cs-upload-route"><label><span>Route this batch to</span><select data-cs-upload-campaign ${upload ? "disabled" : ""}><option value="">General media library</option>${campaigns.map((campaign) => `<option value="${esc(campaign.id)}" ${studioState.uploadCampaignId === campaign.id ? "selected" : ""}>${esc(campaign.name)}</option>`).join("")}</select></label><b>${upload ? esc(upload.campaignName) : studioState.uploadCampaignId ? "Campaign-linked ingest" : "Unassigned intake"}</b></div>
      <button class="cs-drop ${upload ? "is-uploading" : ""}" type="button" data-cs-upload-open ${upload ? "disabled" : ""}>
        <strong>${upload ? `${upload.completed + upload.failed} / ${upload.total}` : "Drop the whole social-ready batch here"}</strong>
        <span>${upload ? `Working on ${esc(upload.current)}` : "Photos, short clips, audio · multi-select · automatic preview generation"}</span>
        ${upload ? `<i style="--progress:${Math.round(((upload.completed + upload.failed) / upload.total) * 100)}%"></i>` : ""}
      </button>
      <input type="file" data-cs-upload-input accept="image/*,video/*,audio/*" multiple hidden>
      <p class="cs-fineprint">Cross-device staging accepts files up to 12 MB each. Use Media Lab folder sync for full camera originals; it keeps those large source files local and brings their catalogue into PhantomForce.</p>
      <div class="cs-local-library">
        <div><b>${Number(local.count || 0).toLocaleString()} full-size files indexed</b><span>${esc(local.root_label || "Local media library")} · ${local.generated_at ? `updated ${shortDate(local.generated_at)}` : "ready for first scan"}</span></div>
        <button type="button" data-cs-scan-folder>Rescan camera folder</button>
      </div>
      <div class="cs-assets">
        ${assets.map((asset) => `<article>
          <div class="cs-thumb" data-cs-thumb="${esc(asset.id)}"><span>${esc(asset.mime_type.split("/")[0])}</span></div>
          <div><b>${esc(asset.original_name)}</b><i>${bytes(asset.size_bytes)} · ${shortDate(asset.created_at)}${asset.campaign_id ? ` · ${esc(campaignNames.get(asset.campaign_id) || "Campaign linked")}` : ""}</i></div>
        </article>`).join("") || `<p class="cs-empty">No files staged yet. Your first batch will appear here.</p>`}
      </div>
    </section>`;
}

function socialMarkup(data) {
  const providers = data.socials?.providers || [];
  return `
    <section class="cs-panel">
      <header><div><p class="cs-eyebrow">02 · DISTRIBUTE</p><h3>One post, every connected channel</h3></div><button class="cs-link" type="button" data-open-ws="content">Open publisher →</button></header>
      <div class="cs-social-summary"><b>${data.socials?.available === false ? "Unavailable" : `${data.socials?.connected || 0} / ${data.socials?.total || providers.length}`}</b><span>provider connections live for ChicagoShots</span></div>
      <div class="cs-social-grid">
        ${providers.map((provider) => {
          const connected = CONNECTED.has(provider.connectionStatus);
          return `<article class="${connected ? "is-connected" : ""}">
            <i></i><div><b>${esc(provider.name || provider.provider)}</b><span>${connected ? esc(provider.username || provider.selectedAssetName || "Connected") : esc(provider.customerMessage || "Not connected")}</span></div>
            ${connected ? `<em>LIVE</em>` : `<button type="button" data-cs-connect="${esc(provider.provider)}" data-cs-provider-name="${esc(provider.name || provider.provider)}">Connect</button>`}
          </article>`;
        }).join("") || `<p class="cs-empty">Social status is not available yet. Refresh after the provider service starts.</p>`}
      </div>
      <div class="cs-safe-line"><span>Draft</span><i>→</i><span>Review</span><i>→</i><span>Approve</span><i>→</i><span>Provider receipt</span></div>
    </section>`;
}

function inquiryPriority(inquiry, today) {
  if (!OPEN_INQUIRY.has(inquiry.status)) return 3;
  const date = calendarDay(inquiry.eventDate);
  const days = date && today ? (date - today) / 86_400_000 : Infinity;
  if (days >= 0 && days <= 7) return 0;
  return inquiry.status === "new" ? 1 : 2;
}

function inquiryCrmControls(inquiry, canAdd) {
  const state = inquiryCrmStates.get(inquiry.id);
  if (inquiry.crm_contact_id || state?.contactId) {
    return '<button class="cs-button" type="button" data-cs-inbox-crm>Open CRM</button>';
  }
  if (!canAdd || !inquiry.id || inquiry.status === "closed") return "";
  const pending = state?.pending === true;
  return `<button class="cs-button cs-inquiry-add" type="button" data-cs-inquiry-add="${esc(inquiry.id)}"${pending ? ' aria-disabled="true" aria-busy="true"' : ""}>${pending ? "Adding…" : state?.failed ? "Retry CRM add" : "Add to CRM"}</button>`;
}

function inquiryCrmFeedback(inquiry) {
  const state = inquiryCrmStates.get(inquiry.id);
  if (state?.pending) return "Adding contact to CRM.";
  if (state?.failed) return "Couldn’t add contact. Please try again.";
  if (state?.result === "created") return "Contact added to CRM.";
  if (state?.result === "existing") return "Contact already in CRM.";
  return inquiry.crm_contact_id ? "In CRM" : "";
}

function inquiryRowMarkup(inquiry, canAdd, today) {
  const date = calendarDay(inquiry.eventDate);
  const status = INQUIRY_LABELS[inquiry.status] || "Needs review";
  const comingUp = inquiryPriority(inquiry, today) === 0;
  const followup = inquiry.budget || inquiry.message;
  return `
    <li class="cs-inquiry-row${comingUp ? " is-upcoming" : ""}" data-cs-inquiry="${esc(inquiry.id)}">
      <div class="cs-inquiry-project">
        <div class="cs-inquiry-badges"><span class="cs-inquiry-status${inquiry.status === "new" ? " is-new" : ""}">${esc(status)}</span>${comingUp ? '<span class="cs-inquiry-status is-soon">Within 7 days</span>' : ""}</div>
        <h4>${esc(inquiry.projectType || "Project inquiry")}</h4>
        <p>${esc(inquiry.name || "Name unavailable")}</p>
      </div>
      <dl class="cs-inquiry-details">
        <div><dt>Requested date</dt><dd>${date ? `<time datetime="${esc(inquiry.eventDate.trim())}">${esc(eventDay.format(date))}</time>` : esc(inquiry.eventDate || "Flexible")}</dd></div>
        <div><dt>Location</dt><dd>${esc(inquiry.location || "To be confirmed")}</dd></div>
      </dl>
      <div class="cs-inquiry-action">
        <div data-cs-inquiry-controls>${inquiryCrmControls(inquiry, canAdd)}</div>
        <span role="status" data-cs-inquiry-feedback>${esc(inquiryCrmFeedback(inquiry))}</span>
      </div>
      ${followup ? `<details class="cs-inquiry-brief"><summary>Project brief</summary>${inquiry.budget ? `<p><b>Budget</b> ${esc(inquiry.budget)}</p>` : ""}${inquiry.message ? `<p>${esc(inquiry.message)}</p>` : ""}</details>` : ""}
    </li>`;
}

function websiteInboxMarkup(data) {
  const inbox = data.inquiries;
  const available = Array.isArray(inbox?.recent);
  const today = calendarDay(chicagoDay.format(new Date()));
  const inquiries = available ? [...inbox.recent].sort((a, b) => inquiryPriority(a, today) - inquiryPriority(b, today)) : [];
  const newCount = inbox?.new;
  return `
    <section class="cs-inbox" aria-labelledby="cs-inbox-title" data-cs-inbox>
      <header class="cs-inbox-head">
        <div><p class="cs-eyebrow">CHICAGOSHOTS.COM</p><h2 id="cs-inbox-title">Website inquiries</h2></div>
        ${available && Number.isInteger(newCount) ? `<p class="cs-inbox-count"><b>${newCount.toLocaleString()}</b> new ${newCount === 1 ? "request" : "requests"}</p>` : ""}
        <button class="cs-button" type="button" data-cs-inbox-crm>Open CRM</button>
      </header>
      ${inquiries.length
        ? `<ol class="cs-inquiry-list">${inquiries.map((inquiry) => inquiryRowMarkup(inquiry, inbox.can_add_to_crm === true, today)).join("")}</ol>`
        : `<p class="cs-inbox-empty">${available ? "No website inquiries yet. Requests from your contact form will appear here." : "The website inbox is unavailable. Refresh to try again."}</p>`}
    </section>`;
}

function updateInquiryCrmRow(inquiry, canAdd) {
  const rows = studioRoot?.querySelectorAll("[data-cs-inquiry]") || [];
  const row = Array.from(rows).find((item) => item.dataset.csInquiry === inquiry.id);
  if (!row) return;
  const controls = row.querySelector("[data-cs-inquiry-controls]");
  const focus = controls.contains(document.activeElement);
  controls.innerHTML = inquiryCrmControls(inquiry, canAdd);
  row.querySelector("[data-cs-inquiry-feedback]").textContent = inquiryCrmFeedback(inquiry);
  if (focus) controls.querySelector("button")?.focus({ preventScroll: true });
}

async function addInquiryToCrm(id) {
  const lease = captureStudio();
  const workspace = currentWs();
  const inbox = studioState.status === "ready" && studioState.workspace === workspace ? studioState.data?.inquiries : null;
  const inquiry = inbox?.recent?.find((item) => item.id === id);
  const state = inquiryCrmStates.get(id);
  if (!inquiry || inbox.can_add_to_crm !== true || inquiry.status === "closed" || inquiry.crm_contact_id || state?.pending || state?.contactId) return;
  inquiryCrmStates.set(id, { pending: true });
  updateInquiryCrmRow(inquiry, true);
  try {
    const receipt = await api(`/phantom-ai/ops/chicagoshots/inquiries/${encodeURIComponent(id)}/crm`, { method: "POST", signal: AbortSignal.timeout(20_000) }, lease);
    if (!studioCurrent(lease)) return;
    if (receipt.ok !== true || !["created", "existing"].includes(receipt.result) || typeof receipt.contactId !== "string" || !receipt.contactId) {
      throw new Error("Missing CRM receipt.");
    }
    inquiryCrmStates.set(id, { result: receipt.result, contactId: receipt.contactId });
    invalidateOrgCrmCache(workspace);
  } catch {
    if (!studioCurrent(lease)) return;
    inquiryCrmStates.set(id, { failed: true });
  }
  const currentInbox = studioState.data?.inquiries;
  const currentInquiry = currentInbox?.recent?.find((item) => item.id === id);
  if (currentInquiry) updateInquiryCrmRow(currentInquiry, currentInbox.can_add_to_crm === true);
}

function crmMarkup(data) {
  const drafts = data.response_drafts || [];
  const contacts = data.crm?.contacts || [];
  return `
    <section class="cs-panel cs-crm-panel">
      <header><div><p class="cs-eyebrow">03 · RELATIONSHIPS</p><h3>NexProspex source contacts</h3></div><button class="cs-link" type="button" data-open-ws="leads">Review in CRM →</button></header>
      <div class="cs-crm-proof"><span><b>${Number(data.crm?.summary?.active_sequences || 0)}</b> active sequences</span><span><b>${Number(data.crm?.summary?.responses_received || 0)}</b> responses detected</span><span><b>${Number(data.crm?.summary?.suppressed_contacts || 0)}</b> suppressed safely</span></div>
      <div class="cs-reply-head"><div><b>Automatic response drafts</b><span>PhantomForce writes them; you approve them; nothing auto-sends.</span></div><button class="cs-button cs-button-primary" type="button" data-cs-queue-replies ${drafts.every((draft) => draft.already_queued) ? "disabled" : ""}>Queue next 8 for review</button></div>
      <div class="cs-replies">
        ${drafts.slice(0, 5).map((draft) => `<article>
          <div><b>${esc(draft.contact_name)} · ${esc(draft.organization)}</b><span>${esc(draft.subject)}</span><i>${esc(draft.channel)} · due ${shortDate(draft.due_at)}</i></div>
          <em class="is-${draft.already_queued ? "queued" : "ready"}">${draft.already_queued ? "IN APPROVALS" : "DRAFT READY"}</em>
        </article>`).join("") || `<p class="cs-empty">No follow-up candidates are available from the current NexProspex source.</p>`}
      </div>
      <div class="cs-top-leads">
        <h4>Source priorities · estimated values</h4>
        ${contacts.slice(0, 5).map((contact) => `<article><div><b>${esc(contact.organization)}</b><span>${esc(contact.name)} · ${esc(contact.role)}</span></div><i>${esc(contact.priority_tier)}</i><strong>${contact.pipeline_value ? money(contact.pipeline_value) : `Score ${contact.priority_score}`}</strong></article>`).join("")}
      </div>
    </section>`;
}

function siteMarkup(data) {
  const website=data.website;
  const metrics=website?.ok ? `<div class="cs-crm-proof"><span><b>${Number(website.page_views)}</b> page views</span><span><b>${Number(website.visit_sessions)}</b> visit sessions</span><span><b>${Number(website.cta_clicks)}</b> inquiry / booking clicks</span><span><b>${Number(website.inquiry_submissions)}</b> form success events</span></div><p class="cs-fineprint">Last 30 days · first-party browser events. Counts are not unique people, paying customers, or revenue.${website.last_event_at?` Latest activity ${esc(shortDate(website.last_event_at))}.`:' No measured activity yet.'}</p>` : '<p class="cs-empty">Website measurements are unavailable. Refresh to reconnect; missing data is not a zero.</p>';

  return `
    <section class="cs-panel cs-site-panel">
      <header><div><p class="cs-eyebrow">04 · OWN THE MARKET</p><h3>ChicagoShots.com</h3></div><a class="cs-link" href="https://chicagoshots.com" target="_blank" rel="noreferrer">View site →</a></header>
      ${metrics}<div class="cs-site-preview">
        <span>CHICAGO CREATIVE STUDIO</span>
        <strong>Stories that<br>move people.</strong>
        <p>Weddings · conferences · expert media · sports</p>
      </div>
      <div class="cs-site-actions"><button class="cs-button" type="button" data-open-ws="sites">Open Site Studio</button><button class="cs-button" type="button" data-open-ws="analytics">See performance</button></div>
    </section>`;
}

function renderReady(data) {
  return `<div class="cs-studio">
    ${websiteInboxMarkup(data)}
    ${heroMarkup(data)}
    ${runwayMarkup(data.production, studioState.workspace)}
    ${campaignMarkup(data)}
    ${metricsMarkup(data)}
    <div class="cs-grid">${mediaMarkup(data)}${socialMarkup(data)}${crmMarkup(data)}${siteMarkup(data)}</div>
    <footer class="cs-footer"><b>ChicagoShots runs on PhantomForce.</b><span>NexProspex is read-only. Reply drafts require approval.</span><button type="button" data-cs-refresh>Refresh all</button></footer>
  </div>`;
}

function wire(root) {
  const lease = captureStudio();
  const on = (selector, event, action) => root.querySelectorAll(selector).forEach(node => node.addEventListener(event, (...args) => { if (studioCurrent(lease)) return action(...args); }));
  on("[data-cs-inbox]", "click", (event) => {
    const add = event.target.closest("[data-cs-inquiry-add]");
    if (add?.dataset.csInquiryAdd) void addInquiryToCrm(add.dataset.csInquiryAdd);
    if (event.target.closest("[data-cs-inbox-crm]")) {
      invalidateOrgCrmCache(currentWs());
      studioOpts.openWorkspace?.("leads");
    }
  });
  const input = root.querySelector("[data-cs-upload-input]");
  const campaignSelect = root.querySelector("[data-cs-upload-campaign]");
  on("[data-cs-upload-campaign]", "change", () => {
    studioState.uploadCampaignId = campaignSelect.value;
    rerender();
  });
  on("[data-cs-upload-open]", "click", () => input?.click());
  on("[data-cs-upload-input]", "change", () => {
    const files = input.files;
    input.value = "";
    void uploadBatch(files || [], studioState.uploadCampaignId);
  });
  on("[data-cs-queue-replies]", "click", () => void queueReplyDrafts());
  on("[data-cs-scan-folder]", "click", () => void refreshLocalLibrary());
  on("[data-cs-refresh]", "click", () => void loadStudio(true));
  on("[data-cs-new-campaign]", "click", () => {
    studioState.showCampaignForm = !studioState.showCampaignForm;
    rerender();
  });
  on("[data-cs-cancel-campaign]", "click", () => {
    studioState.showCampaignForm = false;
    rerender();
  });
  on("[data-cs-campaign-form]", "submit", (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    void createCampaign(event.currentTarget);
  });
  on("[data-cs-campaign]", "click", (event) => { const button = event.currentTarget;
    if (!button.dataset.csCampaign || !button.dataset.csDeliverable || !button.dataset.csNextStatus) return;
    void updateCampaignDeliverable(button.dataset.csCampaign, button.dataset.csDeliverable, button.dataset.csNextStatus);
  });
  on("[data-cs-copy-campaign]", "click", (event) => { const button = event.currentTarget;
    if (!button.dataset.csCopyCampaign) return;
    void copyCampaignLink(button.dataset.csCopyCampaign, button.dataset.csCampaignName || "Campaign");
  });
  on("[data-cs-connect]", "click", (event) => { const button = event.currentTarget;
    void beginSocialConnection(button.dataset.csConnect, button.dataset.csProviderName || button.dataset.csConnect);
  });
  void hydrateThumbnails(root, lease);
}

async function hydrateThumbnails(root, lease) {
  const cards = [...root.querySelectorAll("[data-cs-thumb]")];
  let cursor = 0;
  const worker = async () => {
    while (cursor < cards.length && studioCurrent(lease)) {
      const card = cards[cursor++];
      const id = card.dataset.csThumb;
      if (!id || !card.isConnected) continue;
      let url = thumbUrls.get(id);
      if (!url) {
        try {
          const blob = await api(`/phantom-ai/content/assets/${encodeURIComponent(id)}/thumbnail?tenant_id=${encodeURIComponent(TENANT_ID)}`, {}, lease, response => { if (!response.ok) throw new Error('Preview unavailable'); return response.blob(); });
          if (!studioCurrent(lease)) return;
          url = URL.createObjectURL(blob);
          thumbUrls.set(id, url);
        } catch { continue; }
      }
      if (!studioCurrent(lease) || !card.isConnected) continue;
      card.style.backgroundImage = `url("${url}")`;
      card.classList.add("is-ready");
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, cards.length) }, worker));
}

function rerender() {
  if (!studioCurrent(studioLease) || !studioRoot?.isConnected) return;
  if (studioState.status === 'partial' && studioState.data) {
    studioRoot.innerHTML = `<section class="cs-state cs-state-partial"><p class="cs-eyebrow">CHICAGOSHOTS / PRODUCTION DESK</p><h2>Your production work is available.</h2><p>Your saved production work is below. Retry to load the remaining Studio data.</p><button class="cs-button cs-button-primary" type="button" data-cs-refresh>Retry Studio sources</button></section>${runwayMarkup(studioState.data.production, studioState.workspace)}<section class="cs-panel"><header><h3>Continue working</h3></header><button class="cs-button" type="button" data-cs-open-production>Open projects</button><button class="cs-button" type="button" data-cs-open-library>Open deliverables library</button><button class="cs-button" type="button" data-cs-open-crm>Open CRM</button></section>`;
    const lease = studioLease;
    studioRoot.querySelector('[data-cs-refresh]')?.addEventListener('click', () => { if (studioCurrent(lease)) void loadStudio(true); });
    for (const [selector,route] of [['[data-cs-open-production]','business-projects'],['[data-cs-open-library]','content'],['[data-cs-open-crm]','leads']]) studioRoot.querySelector(selector)?.addEventListener('click', () => { if (studioCurrent(lease)) studioOpts.openWorkspace?.(route); });
    return;
  }
  if (studioState.status === "ready" && studioState.data) {
    studioRoot.innerHTML = renderReady(studioState.data);
    wire(studioRoot);
    return;
  }
  if (studioState.status === "error") {
    studioRoot.innerHTML = `<div class="cs-state"><p class="cs-eyebrow">CHICAGOSHOTS STUDIO</p><h2>The command center needs attention.</h2><p>${esc(studioState.error)}</p><button class="cs-button cs-button-primary" type="button" data-cs-retry>Try again</button></div>`;
    studioRoot.querySelector("[data-cs-retry]")?.addEventListener("click", () => void loadStudio(true));
    return;
  }
  studioRoot.innerHTML = `<div class="cs-state is-loading"><p class="cs-eyebrow">PHANTOMFORCE × CHICAGOSHOTS</p><h2>Bringing the studio online…</h2><p>Loading media, social connections, publishing, and the live NexProspex pipeline.</p><i></i></div>`;
}

export function renderChicagoShotsStudio(root, opts = {}) {
  beginStudioLease(root, opts);
  if (studioState.status === "loading" && studioState.workspace === currentWs()) rerender();
  void loadStudio(true);
}
