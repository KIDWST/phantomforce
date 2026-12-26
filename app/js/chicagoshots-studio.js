import { currentWs, session, workspaceStorageSetItem } from "./store.js?v=phantom-live-20261226-449";
import { invalidateOrgCrmCache } from "./workspaces.js?v=phantom-live-20261226-449";
import { mountChicagoShotsDashboard } from "./chicagoshots-dashboard.js?v=phantom-live-20261226-449";
import { createStudioScheduleClient } from "./chicagoshots-studio-schedule-client.js?v=phantom-live-20261226-449";
import { renderStudioSchedule } from "./chicagoshots-studio-schedule.js?v=phantom-live-20261226-449";
import { chicagoShotsPrioritiesView, renderChicagoShotsPriorities } from "./chicagoshots-priorities.js?v=phantom-live-20261226-449";
import { mountChicagoShotsJobFinanceReport } from "./chicagoshots-job-finance-report.js?v=phantom-live-20261226-449";
import { mountChicagoShotsBillingActivity } from "./chicagoshots-billing-activity.js?v=phantom-live-20261226-449";
import { mountChicagoShotsProjectOutcomes, checkedStudioPaidCampaignOutcomes } from "./chicagoshots-project-outcomes.js?v=phantom-live-20261226-449";
import { canManageActiveOrg } from "./orgs.js?v=phantom-live-20261226-449";
import { CHICAGOSHOTS_WEBSITE_SOURCES, renderChicagoShotsTrafficSources, renderChicagoShotsWebsiteActivity } from "./chicagoshots-website-activity.js?v=phantom-live-20261226-449";
import { createFacebookPagesClient } from "./facebook-pages-client.js?v=phantom-live-20261226-449";
import { createInstagramClient } from "./instagram-client.js?v=phantom-live-20261226-449";
import { metricoolVideoValue } from "./metricool-video-library.js?v=phantom-live-20261226-449";
import { chicagoShotsMetricoolPostSnapshot, chicagoShotsPostSnapshot } from "./chicagoshots-social-attribution.js?v=phantom-live-20261226-449";
import { readChicagoShotsMetricoolPerformance } from "./chicagoshots-metricool-performance.js?v=phantom-live-20261226-449";
import { buildChicagoShotsCampaignLink, CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS, isTrackableChicagoShotsCampaignTag, isUniqueChicagoShotsCampaignTag, resolveChicagoShotsCampaignTag } from "./chicagoshots-campaign-link.js?v=phantom-live-20261226-449";

const TENANT_ID = "client-chicagoshots";
const MAX_INLINE_FILE_BYTES = 12 * 1024 * 1024;
const OPEN_INQUIRY = new Set(["new", "reviewing", "qualified"]);
const ACTIVE_PROJECT = new Set(["briefing", "production", "editing", "review"]);
const STUDIO_OPERATIONS = [
  { id: "clients", label: "Clients", detail: "Client history", route: "clients" },
  { id: "projects", label: "Projects", detail: "Active and completed", route: "business-projects" },
  { id: "invoices", label: "Invoices", detail: "Drafts and balances" },
  { id: "receipts", label: "Receipts", detail: "Transaction evidence" },
];
const WEBSITE_ACTIVITY_METRICS = new Set(["page_view", "cta_click", "inquiry_start", "inquiry_submit"]);
const WEBSITE_ACTIVITY_ATTRIBUTE = "data-cs-website-activity-metric";
const WEBSITE_ACTIVITY_CONTROL = `[${WEBSITE_ACTIVITY_ATTRIBUTE}]`;
const websiteMetricSelector = metric => `[${WEBSITE_ACTIVITY_ATTRIBUTE}="${metric}"]`;
const WEBSITE_DAILY_DETAILS = "[data-cs-website-daily]";
const INQUIRY_LABELS = { new: "New", reviewing: "Reviewing", qualified: "Qualified", booked: "Booked", closed: "Closed" };
const BUYER_OUTREACH_STATUS_LABELS = Object.freeze({
  not_contacted: "Not contacted", draft_ready: "Draft ready", sent: "Sent", bounced: "Bounced", replied: "Reply received",
  qualified: "Qualified", quote_requested: "Quote requested", not_now: "Not now", not_a_fit: "Not a fit",
});
const BUYER_OUTREACH_SERVICE_LINES = new Set(["Athletics buyer outreach", "Business buyer discovery"]);
const isBuyerOutreachCampaign = campaign => BUYER_OUTREACH_SERVICE_LINES.has(campaign?.serviceLine);
const isBuyerOutreachTemplate = template => template === "outreach" || template === "business_discovery";
const PAID_CAMPAIGN_SOURCE_LABELS = Object.freeze({
  email: "Email", instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube",
  facebook: "Facebook", linkedin: "LinkedIn", podcast: "Podcast", website: "Website",
  other: "Other tracked source", unattributed: "Channel untracked",
});
const chicagoDay = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "America/Chicago" });
const eventDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const studioNumber = new Intl.NumberFormat("en-US");
const thumbUrls = new Map();
const inquiryCrmStates = new Map();
let studioRoot = null;
let studioOpts = {};
let studioState = { status: "idle", data: null, error: "", upload: null, uploadCampaignId: "", moreOpen: false, gmailSentLookups: new Map(), gmailSentUpdating: "" };
let studioLease = null;
let studioEpoch = 0;
const studioIdentity = () => { const current = session.get?.() || {}; return JSON.stringify([currentWs(), session.token?.() || '', current.sessionId || '', current.userId || '', current.orgRole || '', current.role || '']); };
const studioCurrent = lease => Boolean(lease && lease === studioLease && lease.epoch === studioEpoch && lease.identity === studioIdentity() && lease.workspace === currentWs() && lease.root?.isConnected !== false);
function captureStudio() { if (!studioCurrent(studioLease)) throw new Error('The workspace or sign-in changed. Reopen Studio.'); return studioLease; }
function beginStudioLease(root, opts = {}) {
  if (studioLease && (studioLease.root !== root || studioLease.identity !== studioIdentity())) disposeChicagoShotsStudio();
  studioRoot = root; studioOpts = opts;
  if (!studioLease) { const current = session.get?.() || {}; studioLease = { epoch: ++studioEpoch, root, workspace: currentWs(), identity: studioIdentity(), token: session.token?.() || '', sessionId: current.sessionId || '', controllers: new Set(), sequence: 0, focusCampaignId: typeof opts.focusCampaignId === "string" ? opts.focusCampaignId : "" }; }
  else if (typeof opts.focusCampaignId === "string") studioLease.focusCampaignId = opts.focusCampaignId;
  return studioLease;
}
export function disposeChicagoShotsStudio(root) {
  if (root && root !== studioRoot) return;
  studioEpoch++; const previous = studioLease; studioLease = null;
  previous?.growth?.dispose();
  previous?.schedule?.destroy();
  previous?.jobFinance?.destroy();
  previous?.billingActivity?.destroy();
  previous?.projectOutcomes?.destroy();
  previous?.socialSnapshotClients?.forEach(client => client.destroy());
  previous?.metricoolAnalyticsClients?.forEach(client => client.destroy());
  for (const controller of previous?.controllers || []) controller.abort();
  for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
  thumbUrls.clear(); inquiryCrmStates.clear(); studioState = { status: 'idle', data: null, error: '', upload: null, uploadCampaignId: '', gmailSentLookups: new Map(), gmailSentUpdating: '' };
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

async function api(path, { preserveOnForbidden = false, ...options } = {}, lease = captureStudio(), decode = response => response.json().catch(() => ({}))) {
  if (!studioCurrent(lease)) throw new Error('Current Studio access is required.');
  const controller = new AbortController(); lease.controllers.add(controller);
  try { const response = await fetch(path, {
    ...options,
    headers: authHeaders(options.headers || {}, lease),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000), ...(options.signal ? [options.signal] : [])]), cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  if (!studioCurrent(lease)) { void response.body?.cancel().catch(() => {}); throw new Error('The Studio view changed.'); }
  if (response.status === 403 && preserveOnForbidden) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error("This Studio view is unavailable for this account."), { status: 403 });
  }
  if ([401,403].includes(response.status)) { void response.body?.cancel().catch(() => {}); disposeChicagoShotsStudio(lease.root); lease.root.innerHTML = '<section class="cs-state" role="alert"><h2>Studio access changed.</h2><p>Sign in again or reopen Studio to verify your current access.</p></section>'; throw new Error('Current Studio access is required.'); }
  const payload = await decode(response);
  if (!studioCurrent(lease)) throw new Error('The Studio view changed.');
  if (payload?.tenant_id && payload.tenant_id !== lease.workspace) throw new Error('The response belongs to another workspace.');
  if (!response.ok || payload?.ok === false) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload;
  } finally { lease.controllers.delete(controller); }
}

function hasMetricoolPostForNativeSnapshot(metricool) {
  return (metricool?.submissions || []).some(submission => (submission.targets || []).some(target =>
    target.publication?.status === "PUBLISHED" && ["instagram", "facebook"].includes(target.network)
      && safeMetricoolPostUrl(target.publication.publicUrl, target.network)));
}

async function readNativePostSnapshots(lease, metricool) {
  if (!studioCurrent(lease) || lease.workspace !== TENANT_ID || !hasMetricoolPostForNativeSnapshot(metricool)) return null;
  const options = {
    tenantId: TENANT_ID,
    getTenant: currentWs,
    getToken: () => session.token?.() || "",
    getSessionId: () => session.get?.()?.sessionId || "",
    getIdentity: studioIdentity,
    isActive: () => studioCurrent(lease),
    onInvalidate: () => {},
  };
  const facebook = createFacebookPagesClient(options);
  const instagram = createInstagramClient(options);
  lease.socialSnapshotClients ||= [];
  lease.socialSnapshotClients.push(facebook, instagram);
  const output = { facebook: [], instagram: [] };
  const networks = new Set((metricool?.submissions || []).flatMap(submission => (submission.targets || [])
    .filter(target => target.publication?.status === "PUBLISHED" && safeMetricoolPostUrl(target.publication.publicUrl, target.network))
    .map(target => target.network)));
  async function collect(client, method, destination, accepts) {
    try {
      const index = await client.load();
      for (const record of index.records.filter(row => row.state === "connected" && row.access.read && row.shareWithWorkspace === true && accepts(row)).slice(0, 10)) {
        let cursor = null;
        for (let page = 0; page < 6; page++) {
          if (!studioCurrent(lease)) return;
          const result = await client[method](record, cursor);
          destination.push(...(method === "postReactions" ? result.posts : result.media));
          cursor = result.page.nextCursor;
          if (!cursor) break;
        }
      }
    } catch {
      // Saved native observations are optional; their absence never blocks Studio.
    }
  }
  try {
    const jobs = [];
    if (networks.has("facebook")) jobs.push(collect(facebook, "postReactions", output.facebook, () => true));
    if (networks.has("instagram")) jobs.push(collect(instagram, "media", output.instagram, row => row.features.media === true));
    await Promise.all(jobs);
    return studioCurrent(lease) ? output : null;
  } finally {
    facebook.destroy();
    instagram.destroy();
    lease.socialSnapshotClients = lease.socialSnapshotClients.filter(client => client !== facebook && client !== instagram);
  }
}

function money(value) {
  return `$${Number(value || 0).toLocaleString()}`;
}

const measuredCount = value => Number.isSafeInteger(value) && value >= 0;
const displayCount = value => measuredCount(value) ? studioNumber.format(value) : "—";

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

async function copyCampaignLink(campaignId, name, channel) {
  const lease = captureStudio();
  const savedCampaigns = (studioState.data?.campaigns || []).filter(row => row?.provenance === "saved_plan");
  const campaign = savedCampaigns.find(row => row.id === campaignId);
  if (!campaign || !isUniqueChicagoShotsCampaignTag(savedCampaigns, campaignId, campaign.attributionTag)) {
    notify("Tracked link unavailable: the saved plan needs one unique, supported website tag.", lease);
    return;
  }
  const selectedChannel = CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS.includes(channel) ? channel : "Email";
  const destination = campaign.serviceLine === "Sports + athletes" || isBuyerOutreachCampaign(campaign) ? "sports" : "home";
  const link = buildChicagoShotsCampaignLink(campaign.attributionTag, selectedChannel, "", destination);
  try {
    await navigator.clipboard.writeText(link);
    notify(`${name} ${selectedChannel.toLowerCase()} tracking link copied.`, lease);
  } catch {
    notify(`Copy this tracked link: ${link}`, lease);
  }
}

function paintPriorities(lease) {
  if (!studioCurrent(lease) || !lease.prioritiesRoot?.isConnected) return;
  lease.prioritiesRoot.innerHTML = renderChicagoShotsPriorities(lease.priorities || {});
}

async function loadPriorities(force = false, lease = captureStudio()) {
  if (!studioCurrent(lease) || lease.workspace !== TENANT_ID || !lease.token) return;
  const status = lease.priorities?.state;
  if (status && (status === "loading" || !force)) return;
  lease.priorities = { state: "loading" };
  paintPriorities(lease);
  try {
    const payload = await api("/api/business-workspaces/chicagoshots/studio-priorities", { redirect: "error", preserveOnForbidden: true }, lease);
    if (!studioCurrent(lease)) return;
    const model = chicagoShotsPrioritiesView(payload, { tenantId: lease.workspace, canViewAwaitingQuotes: canManageActiveOrg() });
    lease.priorities = { state: "ready", model };
  } catch (error) {
    if (!studioCurrent(lease)) return;
    lease.priorities = error?.status === 403
      ? { state: "denied" }
      : { state: "error", error: "Studio priorities are unavailable." };
  }
  paintPriorities(lease);
}

function mountPriorities(root, lease) {
  lease.prioritiesRoot = root;
  root.addEventListener("click", async event => {
    if (!studioCurrent(lease) || !root.isConnected) return;
    const retry = event.target.closest("[data-cs-priorities-retry]");
    if (retry) {
      const owner = root.ownerDocument;
      const restoreFocus = owner.activeElement === retry;
      await loadPriorities(true, lease);
      if (restoreFocus && studioCurrent(lease) && owner.activeElement === owner.body) {
        const next = root.querySelector("[data-cs-priorities-retry]") || root.querySelector("h2");
        if (next?.tagName === "H2") next.tabIndex = -1;
        next?.focus({ preventScroll: true });
      }
      return;
    }

    const model = lease.priorities?.model;
    const quoteLink = event.target.closest("[data-cs-priority-quote]");
    if (quoteLink || event.target.closest("[data-cs-open-awaiting-quotes]")) {
      event.preventDefault();
      if (lease.priorities?.state !== "ready" || !model?.canManageBilling ||
          model.awaitingQuotes === undefined || !canManageActiveOrg()) return;
      if (!quoteLink) {
        studioOpts.onOpenAwaitingQuotes?.();
      } else {
        const { csPriorityQuote: id, csPriorityQuoteVersion: versionId } = quoteLink.dataset;
        if (model.awaitingQuotes?.items.some(row => row.id === id && row.versionId === versionId)) {
          studioOpts.onOpenAwaitingQuotes?.({ id, versionId });
        }
      }
      return;
    }
    if (event.target.closest("[data-cs-open-unbilled-work]")) {
      if (lease.priorities?.state === "ready" && model?.canManageBilling &&
          model.unbilledWork?.count > 0 && canManageActiveOrg()) studioOpts.onOpenUnbilledWork?.();
      return;
    }
    if (event.target.closest("[data-cs-open-invoice-drafts]")) {
      const drafts = model?.invoiceDrafts;
      if (model?.canManageBilling && drafts && drafts.count > drafts.items.length) studioOpts.onOpenInvoiceDrafts?.();
      return;
    }
    if (event.target.closest("[data-cs-open-overdue-invoices]")) {
      if (model?.canManageBilling && model.overdueInvoices?.count > 0) studioOpts.onOpenOverdueInvoices?.();
      return;
    }
    if (event.target.closest("[data-cs-open-invoice-balances]")) {
      if (model?.canManageBilling) studioOpts.onOpenInvoiceBalances?.();
      return;
    }
    if (event.target.closest("[data-cs-open-due-deliveries]")) {
      if (model?.dueDeliveries?.count > 0) studioOpts.onOpenDueDeliveries?.({ today: model.today, through: model.through });
      return;
    }

    const link = event.target.closest("[data-cs-priority-project], [data-cs-priority-invoice], [data-cs-priority-delivery]");
    if (!link) return;
    event.preventDefault();
    const { csPriorityProject: projectId, csPriorityInvoice: invoiceId, csPriorityDelivery: deliveryId } = link.dataset;
    if (deliveryId) {
      const delivery = model?.dueDeliveries?.items.find(row => row.id === deliveryId);
      if (delivery) window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
        detail: { kind: "project", recordId: delivery.projectId, deliveryId: delivery.id, tenantId: lease.workspace },
      }));
      return;
    }
    const recordId = projectId || invoiceId;
    if (!recordId || !model) return;
    const verified = projectId
      ? [model.dueProjects, model.unbilledWork].some(lane => lane?.items.some(row => row.id === projectId))
      : model.canManageBilling && [model.invoiceDrafts, model.overdueInvoices].some(lane => lane?.items.some(row => row.id === invoiceId));
    if (!verified) return;
    window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
      detail: { kind: projectId ? "project" : "invoice", recordId, tenantId: lease.workspace },
    }));
  });
  paintPriorities(lease);
}

function mountJobFinance(root, lease) {
  lease.jobFinanceRoot = root;
  lease.jobFinance = mountChicagoShotsJobFinanceReport(root, {
    tenantId: lease.workspace,
    isCurrent: () => studioCurrent(lease) && root.isConnected && canManageActiveOrg(),
    load({ currency, page, signal }) {
      const query = new URLSearchParams({ page: String(page) });
      if (currency) query.set("currency", currency);
      return api("/api/business-workspaces/chicagoshots/job-finances?" + query, {
        redirect: "error", preserveOnForbidden: true, signal,
      }, lease);
    },
    onOpenProject(recordId) {
      if (!studioCurrent(lease) || !canManageActiveOrg()) return;
      window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
        detail: { kind: "project", recordId, tenantId: lease.workspace },
      }));
    },
  });
}

function mountBillingActivity(root, lease) {
  lease.billingActivityRoot = root;
  const isCurrent = () => studioCurrent(lease) && root.isConnected && canManageActiveOrg();
  lease.billingActivity = mountChicagoShotsBillingActivity(root, {
    isCurrent,
    reviewMissingIssueDates() {
      if (isCurrent()) studioOpts.onReviewMissingIssueDates?.();
    },
    openExpense(expense) {
      if (isCurrent()) studioOpts.onOpenBillingExpense?.(expense);
    },
    loadReport({ from, to, kind, page }, { signal }) {
      const query = new URLSearchParams({ from, to, kind, page: String(page) });
      return api("/api/business-workspaces/chicagoshots/billing-activity?" + query, {
        redirect: "error", preserveOnForbidden: true, signal,
      }, lease);
    },
    openInvoice(recordId) {
      if (!isCurrent() || typeof recordId !== "string" || !/^[A-Za-z0-9_-]{1,90}$/u.test(recordId)) return;
      window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
        detail: { kind: "invoice", recordId, tenantId: lease.workspace },
      }));
    },
  });
}

function mountProjectOutcomes(root, lease) {
  lease.projectOutcomesRoot = root;
  lease.projectOutcomes = mountChicagoShotsProjectOutcomes(root, {
    isCurrent: () => studioCurrent(lease) && root.isConnected && canManageActiveOrg(),
    loadReport(days, { signal }) {
      const query = new URLSearchParams({ days: String(days) });
      return api("/api/business-workspaces/chicagoshots/project-outcomes?" + query, {
        redirect: "error", preserveOnForbidden: true, signal,
      }, lease);
    },
    useCampaignTag(tag) {
      if (!studioCurrent(lease) || !/^[A-Za-z0-9][A-Za-z0-9._/#~ -]{0,179}$/u.test(tag)) return;
      studioState.campaignAttributionTag = tag;
      studioState.showCampaignForm = true;
      rerender();
      studioRoot?.querySelector('[data-cs-campaign-form] [name="attribution_tag"]')?.focus({ preventScroll: true });
    },
  });
}

async function loadCampaignPaidOutcomes(data, lease, sequence) {
  let report = null;
  try {
    report = await api("/api/business-workspaces/chicagoshots/project-outcomes?days=90", {
      redirect: "error", preserveOnForbidden: true,
    }, lease);
  } catch { /* The campaign cards show unavailable rather than assuming zero. */ }
  if (!studioCurrent(lease) || sequence !== lease.sequence || studioState.data?.campaigns !== data.campaigns) return;
  const paidCampaignOutcomes = report ? checkedStudioPaidCampaignOutcomes(report, data.campaigns) : null;
  studioState = { ...studioState, data: { ...studioState.data, paidCampaignOutcomes, paidCampaignOutcomesLoaded: true } };
  rerender();
}

function mountStudioSchedule(root, lease) {
  lease.scheduleRoot = root;
  const doc = root.ownerDocument;
  const current = () => studioCurrent(lease) && root.isConnected;
  const paint = state => {
    if (!current()) return;
    const focused = doc.activeElement;
    const focusedControl = root.contains(focused)
      ? ["[data-cs-schedule-refresh]", "[data-cs-schedule-calendar]", "details > summary"].find(selector => focused.matches(selector))
      : "";
    const focusedDay = focused?.closest("[data-cs-schedule-day]")?.dataset.csScheduleDay;
    const expandedDays = new Set([...root.querySelectorAll("details[open]")].map(details =>
      details.closest("[data-cs-schedule-day]")?.dataset.csScheduleDay));
    root.innerHTML = renderStudioSchedule(state);
    const days = [...root.querySelectorAll("[data-cs-schedule-day]")];
    for (const day of days) {
      const details = day.querySelector("details");
      if (details && expandedDays.has(day.dataset.csScheduleDay)) details.open = true;
    }
    if (focusedControl) {
      const target = focusedDay ? days.find(day => day.dataset.csScheduleDay === focusedDay) : root;
      target?.querySelector(focusedControl)?.focus({ preventScroll: true });
    }
  };
  root.addEventListener("click", event => {
    if (!current()) return;
    if (event.target.closest("[data-cs-schedule-calendar]")) {
      studioOpts.openWorkspace?.("business-calendar");
    } else if (event.target.closest("[data-cs-schedule-refresh]")) {
      const restore = root.contains(doc.activeElement);
      void lease.schedule?.refresh({ force: true }).finally(() => {
        if (current() && restore && doc.activeElement === doc.body) {
          (root.querySelector("[data-cs-schedule-refresh]:not(:disabled)") || root.querySelector("[data-cs-schedule-calendar]"))
            ?.focus({ preventScroll: true });
        }
      });
    }
  });
  const controller = createStudioScheduleClient({
    getTenant: currentWs, getToken: () => session.token?.() || "",
    getSessionId: () => session.get?.()?.sessionId || "", getIdentity: studioIdentity,
    isActive: current, document: doc, onChange: paint,
  });
  lease.schedule = controller;
  paint(controller.getState());
  void controller.refresh();
}

async function loadStudio(force = false) {
  const lease = captureStudio();
  const workspace = currentWs();
  const sameWorkspace = studioState.workspace === workspace;
  if (sameWorkspace && (studioState.status === "loading" || (studioState.status === "ready" && !force))) return;
  const sequence = ++lease.sequence;
  if (!sameWorkspace) inquiryCrmStates.clear();
  const crmStatesAtLoad = new Map(inquiryCrmStates);
  const previousData = sameWorkspace ? studioState.data : null;
  studioState = { ...studioState, workspace, status: "loading", data: {
    ...previousData, newWebsiteRequests: null, sportsLandingRequests: null,
    sportsDateRangeRequests: null, sportsMultiDateRequests: null,
    footballCoverageLandingRequests: null, basketballCoverageLandingRequests: null, nativePostSnapshots: null,
  }, error: "" };
  rerender();
  try {
    const [desk, websiteResult, productionResult, requestSummaryResult, metricoolResult, crmContactResult] = await Promise.allSettled([
      api("/phantom-ai/ops/chicagoshots/studio?limit=12"),
      api("/phantom-ai/ops/chicagoshots/website-metrics"),
      api("/api/business-workspaces/records", {
        headers: { "x-phantomforce-business": workspace },
        signal: AbortSignal.timeout(10_000),
      }),
      api("/api/business-workspaces/project-booking/summary", {
        preserveOnForbidden: true,
        signal: AbortSignal.timeout(8_000),
      }),
      api("/api/business-workspaces/metricool-publisher", {
        preserveOnForbidden: true,
        signal: AbortSignal.timeout(8_000),
      }),
      workspace === TENANT_ID && canManageActiveOrg()
        ? api("/phantom-ai/ops/chicagoshots/campaign-contact-options", { signal: AbortSignal.timeout(8_000) })
        : Promise.resolve(null),
    ]);
    if (!studioCurrent(lease) || sequence !== lease.sequence) return;
    const website = websiteResult.status === 'fulfilled' ? websiteResult.value : null;
    const production = productionResult.status === 'fulfilled' ? productionResult.value : null;
    const requestSummary = requestSummaryResult.status === "fulfilled" ? requestSummaryResult.value : null;
    const contactPayload = crmContactResult.status === "fulfilled" ? crmContactResult.value : null;
    const crmContacts = contactPayload?.ok === true && contactPayload.tenant_id === workspace && Array.isArray(contactPayload.contacts)
      && contactPayload.contacts.every(contact => contact && typeof contact.id === "string" && typeof contact.name === "string" && typeof contact.organization === "string")
      ? contactPayload.contacts.slice(0, 250).map(contact => ({ id: contact.id, name: contact.name, organization: contact.organization }))
      : null;
    const metricool = metricoolResult.status === 'fulfilled' && metricoolResult.value?.ok === true && metricoolResult.value?.tenant_id === workspace
      && Array.isArray(metricoolResult.value.submissions) && metricoolResult.value.submissions.every(row => row && typeof row === 'object' && typeof row.campaignId === 'string' && Array.isArray(row.targets) && row.targets.every(target => target && typeof target === 'object' && ['scheduled', 'attention', 'pending', 'claimed'].includes(target.state)))
      ? { connectionState: metricoolResult.value.connection?.state || 'unavailable', connectionVersion: metricoolResult.value.connection?.version, selectedBrand: metricoolResult.value.connection?.selectedBrand || null, readback: metricoolResult.value.readback || null, submissions: metricoolResult.value.submissions } : null;
    const requestCounts = requestSummary?.counts;
    const verifiedRequestCount = requestSummary?.ok === true && requestSummary.tenant_id === workspace
      && measuredCount(requestCounts?.totalSubmissions);
    const requestCount = key => verifiedRequestCount && measuredCount(requestCounts[key])
      && requestCounts[key] <= requestCounts.totalSubmissions ? requestCounts[key] : null;
    const sources = {
      production, website, metricool, nativePostSnapshots: null, newWebsiteRequests: requestCount("newSubmissions"),
      crmContacts,
      sportsLandingRequests: requestCount("sportsLandingSubmissions"),
      sportsDateRangeRequests: requestCount("sportsDateRangeSubmissions"),
      sportsMultiDateRequests: requestCount("sportsMultiDateSubmissions"),
      footballCoverageLandingRequests: requestCount("footballCoverageLandingSubmissions"),
      basketballCoverageLandingRequests: requestCount("basketballCoverageLandingSubmissions"),
    };
    if (desk.status !== 'fulfilled') {
      if (productionRecords(production, workspace) || website?.ok || verifiedRequestCount) {
        studioState = { ...studioState, status: 'partial', data: sources, error: 'Some Studio sources are unavailable.' };
        rerender();
        return;
      }
      throw new Error('Studio sources unavailable');
    }
    const data = { ...desk.value, ...sources };
    data.paidCampaignOutcomesLoaded = false;
    for (const [id, state] of crmStatesAtLoad) {
      if (!state.pending && inquiryCrmStates.get(id) === state) inquiryCrmStates.delete(id);
    }
    studioState = { ...studioState, status: "ready", data, error: "" };
    if (hasMetricoolPostForNativeSnapshot(metricool)) {
      void readNativePostSnapshots(lease, metricool).then(nativePostSnapshots => {
        if (!nativePostSnapshots || !studioCurrent(lease) || sequence !== lease.sequence || studioState.data !== data) return;
        studioState = { ...studioState, data: { ...data, nativePostSnapshots } };
        rerender();
      }).catch(() => {});
    }
    if (workspace === TENANT_ID && canManageActiveOrg()) void loadCampaignPaidOutcomes(data, lease, sequence);
    else if (workspace === TENANT_ID) data.paidCampaignOutcomesHidden = true;
  } catch (error) {
    if (!studioCurrent(lease) || sequence !== lease.sequence) return;
    studioState = { ...studioState, status: "error", data: null, error: "Studio sources are unavailable. Refresh to try again." };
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
  const template = String(values.get("template") || "");
  const contactIds = values.getAll("contact_ids").map(value => String(value)).filter(Boolean);
  if (isBuyerOutreachTemplate(template) && !contactIds.length) {
    const contacts = studioState.data?.crmContacts;
    notify(Array.isArray(contacts)
      ? contacts.length ? "Choose at least one CRM contact for this buyer outreach plan." : "Add the buyer to ChicagoShots CRM before creating an outreach plan."
      : "Refresh Studio; the CRM contact list is unavailable.", lease);
    return;
  }
  let attributionTag;
  try {
    attributionTag = resolveChicagoShotsCampaignTag(values.get("attribution_tag"));
  } catch (error) {
    notify(error?.message || "Use a campaign tag or an existing ChicagoShots tracked link.", lease);
    return;
  }
  studioState.campaignCreating = true;
  rerender();
  try {
    const payload = await api("/phantom-ai/ops/chicagoshots/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: values.get("name"),
        template,
        date_label: values.get("date_label"),
        target_outcome: values.get("target_outcome"),
        attribution_tag: attributionTag,
        project_id: values.get("project_id") || null,
        contact_ids: contactIds,
        channels: values.getAll("channels"),
      }),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.campaignCreating = false;
    studioState.showCampaignForm = false;
    studioState.campaignAttributionTag = "";
    notify(`${payload.campaign?.name || "Campaign"} is ready with a complete production blueprint. Nothing was published.`);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignCreating = false;
    notify(error?.message || "The campaign could not be created.");
    rerender();
  }
}

async function updateCampaignProjectLink(form) {
  const lease = captureStudio();
  const campaignId = form.dataset.csCampaignProjectForm || "";
  const campaign = studioState.data?.campaigns?.find((row) => row.id === campaignId && row.provenance === "saved_plan");
  if (!campaign) return notify("Refresh Studio before changing that campaign link.", lease);
  const values = new FormData(form);
  const expectedProjectId = String(values.get("expected_project_id") || "") || null;
  const currentProjectId = campaign.projectId || null;
  if (expectedProjectId !== currentProjectId) {
    notify("This campaign link changed. Refresh Studio and review it before saving again.", lease);
    await loadStudio(true);
    return;
  }
  const projectId = String(values.get("project_id") || "") || null;
  if (projectId === currentProjectId) return;
  studioState.campaignLinkUpdating = campaignId;
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/project`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, expected_project_id: expectedProjectId }),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.campaignLinkUpdating = "";
    notify(payload.changed ? "Campaign now links to the selected project. Its media and publishing records remain attached to this campaign." : "Campaign project link is up to date.", lease);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignLinkUpdating = "";
    notify(error?.message || "The campaign project link could not be saved.", lease);
    rerender();
  }
}

async function updateCampaignContacts(form) {
  const lease = captureStudio();
  const campaignId = form.dataset.csCampaignContactForm || "";
  const campaign = studioState.data?.campaigns?.find((row) => row.id === campaignId && row.provenance === "saved_plan");
  if (!campaign || !isBuyerOutreachCampaign(campaign)) return notify("Refresh Studio before changing that contact link.", lease);
  let expectedContactIds;
  try {
    expectedContactIds = JSON.parse(form.elements.namedItem("expected_contact_ids")?.value || "[]");
  } catch {
    return notify("Refresh Studio before changing that contact link.", lease);
  }
  const currentContactIds = Array.isArray(campaign.contactIds) ? [...new Set(campaign.contactIds.filter(id => typeof id === "string"))].sort() : [];
  if (!Array.isArray(expectedContactIds) || JSON.stringify([...expectedContactIds].sort()) !== JSON.stringify(currentContactIds)) {
    notify("These CRM links changed. Refresh Studio and review them before saving again.", lease);
    await loadStudio(true);
    return;
  }
  const contactSelect = form.elements.namedItem("contact_ids");
  const contactIds = contactSelect instanceof HTMLSelectElement
    ? [...contactSelect.selectedOptions].map(option => option.value).filter(Boolean).sort()
    : [];
  if (JSON.stringify(contactIds) === JSON.stringify(currentContactIds)) return;
  studioState.campaignContactLinkUpdating = campaignId;
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/contacts`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contact_ids: contactIds, expected_contact_ids: expectedContactIds }),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.campaignContactLinkUpdating = "";
    notify(payload.changed ? `${contactIds.length} CRM contact${contactIds.length === 1 ? "" : "s"} linked to this outreach plan.` : "Campaign CRM links are up to date.", lease);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignContactLinkUpdating = "";
    notify(error?.message || "Campaign CRM contacts could not be saved.", lease);
    rerender();
  }
}

async function updateCampaignContactOutcome(form) {
  const lease = captureStudio();
  const campaignId = form.dataset.csCampaignContactOutcomeForm || "";
  const contactId = form.dataset.csContactId || "";
  const campaign = studioState.data?.campaigns?.find((row) => row.id === campaignId && row.provenance === "saved_plan");
  const currentIds = Array.isArray(campaign?.contactIds) ? campaign.contactIds : [];
  if (!campaign || !isBuyerOutreachCampaign(campaign) || !currentIds.includes(contactId)) {
    return notify("Refresh Studio before changing that buyer status.", lease);
  }
  const expectedValue = form.elements.namedItem("expected_status")?.value || "";
  const expectedStatus = expectedValue || null;
  const status = form.elements.namedItem("status")?.value || "";
  if (!Object.hasOwn(BUYER_OUTREACH_STATUS_LABELS, status)) return notify("Choose a valid buyer status.", lease);
  const key = `${campaignId}:${contactId}`;
  studioState.campaignContactOutcomeUpdating = key;
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/contacts/${encodeURIComponent(contactId)}/outcome`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, expected_status: expectedStatus }),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.campaignContactOutcomeUpdating = "";
    notify(payload.changed ? `Buyer status saved: ${BUYER_OUTREACH_STATUS_LABELS[status]}.` : "Buyer status is up to date.", lease);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.campaignContactOutcomeUpdating = "";
    notify(error?.message || "Buyer status could not be saved.", lease);
    rerender();
  }
}

async function checkSentGmailEvidence(button) {
  const lease = captureStudio(), campaignId = button.dataset.csCheckSentGmail || "", contactId = button.dataset.csContactId || "";
  const campaign = studioState.data?.campaigns?.find(row => row.id === campaignId && row.provenance === "saved_plan");
  if (!campaign || !isBuyerOutreachCampaign(campaign) || !campaign.contactIds?.includes(contactId)) return notify("Refresh Studio before checking that campaign contact.", lease);
  const key = `${campaignId}:${contactId}`, entry = { status: "loading" };
  studioState.gmailSentLookups ||= new Map();
  studioState.gmailSentLookups.set(key, entry);
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/contacts/${encodeURIComponent(contactId)}/sent-evidence`, {}, lease);
    if (!studioCurrent(lease) || studioState.gmailSentLookups.get(key) !== entry) return;
    const validItems = Array.isArray(payload.items) && payload.items.every(item => item && typeof item.connectionId === "string"
      && Number.isSafeInteger(item.connectionVersion) && Number.isSafeInteger(item.cacheRevision) && typeof item.itemId === "string"
      && Number.isSafeInteger(item.itemVersion) && typeof item.subject === "string" && typeof item.occurredAt === "string");
    if (payload.ok !== true || payload.tenant_id !== lease.workspace || !validItems) throw new Error("Saved sent-message evidence could not be verified.");
    studioState.gmailSentLookups.set(key, { status: "ready", items: payload.items.slice(0, 20), partial: payload.partial === true });
  } catch (error) {
    if (!studioCurrent(lease) || studioState.gmailSentLookups.get(key) !== entry) return;
    studioState.gmailSentLookups.set(key, { status: "error", message: error?.message || "Saved sent-message evidence could not be checked." });
  }
  if (studioCurrent(lease)) rerender();
}

async function linkSentGmailEvidence(button) {
  const lease = captureStudio(), campaignId = button.dataset.csCampaignId || "", contactId = button.dataset.csContactId || "";
  const campaign = studioState.data?.campaigns?.find(row => row.id === campaignId && row.provenance === "saved_plan");
  if (!campaign || !isBuyerOutreachCampaign(campaign) || !campaign.contactIds?.includes(contactId)) return notify("Refresh Studio before linking that Gmail message.", lease);
  const candidate = { connectionId: button.dataset.csConnectionId || "", itemId: button.dataset.csLinkSentGmail || "",
    connectionVersion: Number(button.dataset.csConnectionVersion), cacheRevision: Number(button.dataset.csCacheRevision), itemVersion: Number(button.dataset.csItemVersion) };
  if (!candidate.connectionId || !candidate.itemId || !Number.isSafeInteger(candidate.connectionVersion) || !Number.isSafeInteger(candidate.cacheRevision) || !Number.isSafeInteger(candidate.itemVersion)) {
    return notify("Refresh the sent-message list and choose a current message.", lease);
  }
  const key = `${campaignId}:${contactId}`;
  studioState.gmailSentUpdating = key;
  rerender();
  try {
    const payload = await api(`/phantom-ai/ops/chicagoshots/campaigns/${encodeURIComponent(campaignId)}/contacts/${encodeURIComponent(contactId)}/sent-evidence`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(candidate),
    }, lease);
    if (!studioCurrent(lease)) return;
    studioState.gmailSentUpdating = "";
    notify(payload.changed ? "Sent Gmail message linked to this CRM contact. No email was sent." : "That sent Gmail message is already linked. No email was sent.", lease);
    await loadStudio(true);
  } catch (error) {
    if (!studioCurrent(lease)) return;
    studioState.gmailSentUpdating = "";
    notify(error?.message || "Sent Gmail evidence could not be linked. Refresh and retry.", lease);
    rerender();
  }
}

function dashboardHeading() {
  const showSchedule = studioLease?.workspace === TENANT_ID && Boolean(studioLease.token);
  const loading = studioState.status === "loading";
  const mayCreateCampaign = studioState.status === "ready" && canManageActiveOrg();
  return `<header class="cs-dashboard-heading">
    <div><p class="cs-eyebrow">CHICAGOSHOTS</p><h1>Studio</h1></div>
    <div class="cs-dashboard-actions">
      ${showSchedule ? "" : '<button type="button" class="cs-button" data-open-ws="business-calendar">Calendar</button>'}
      <button type="button" class="cs-button" data-open-ws="analytics">Analytics</button>
      ${mayCreateCampaign ? `<button type="button" class="cs-button cs-button-primary" data-cs-new-campaign aria-expanded="${studioState.showCampaignForm ? "true" : "false"}">${studioState.showCampaignForm ? "Close campaign builder" : "New campaign"}</button>` : ""}
      <button type="button" class="cs-button" data-cs-refresh ${loading ? "disabled" : ""}>${loading ? "Refreshing…" : "Refresh dashboard"}</button>
    </div>
  </header>`;
}

function productionRecords(production, workspace) {
  const records = production?.records;
  return production?.tenant_id === workspace && Array.isArray(records) &&
    records.every(record => (record?.businessId || record?.tenantId || record?.ws) === workspace) ? records : null;
}
function runwayMarkup(production, workspace) {
  const records = productionRecords(production, workspace);
  const today = chicagoDay.format(new Date());
  const upcoming = records
    ? records.filter((record) => record.kind === "shoot" && record.status === "scheduled" && calendarDay(record.due) && record.due >= today)
      .sort((a, b) => a.due.localeCompare(b.due)).slice(0, 3)
    : [];
  return `
    <section class="cs-runway" aria-labelledby="cs-runway-title">
      <header><h2 id="cs-runway-title">Upcoming shoots</h2><button class="cs-button" type="button" data-open-ws="business-projects">Projects</button></header>
      ${upcoming.length
        ? `<div class="cs-runway-shoots">${upcoming.map((record) => `<article><time datetime="${esc(record.due)}">${esc(eventDay.format(calendarDay(record.due)))}</time><div><b>${esc(record.title)}</b>${record.customer ? `<span>${esc(record.customer)}</span>` : ""}</div></article>`).join("")}</div>`
        : `<p class="cs-empty">${records ? "No upcoming shoots are scheduled." : "Shoot plans are unavailable."}</p>`}
    </section>`;
}

function campaignMarkup(data) {
  const campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
  const crmContacts = Array.isArray(data.crmContacts) ? data.crmContacts : null;
  const projectRecords = productionRecords(data.production, studioState.workspace);
  const projects = (projectRecords ?? []).filter((record) => record?.kind === "project" &&
    typeof record.id === "string" && typeof record.title === "string" && record.title.trim());
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const projectLabel = (project) => `${project.title}${project.customer ? ` · ${project.customer}` : project.clientContactId ? " · CRM client linked" : " · no CRM client link"}`;
  const metricoolByCampaign = new Map();
  const websiteByCampaign = new Map();
  const website = data.website;
  const websiteTotals = {
    page_views: website?.page_views,
    cta_clicks: website?.cta_clicks,
    inquiry_starts: website?.inquiry_starts,
    inquiry_submissions: website?.inquiry_submissions,
  };
  const websiteMetricsReady = website?.ok === true && website.tenant_id === TENANT_ID
    && website.measurement_state === 'ready'
    && Object.values(websiteTotals).every(value => measuredCount(value) && value <= 50_000);
  const savedCampaigns = campaigns.filter(row => row?.provenance === 'saved_plan');
  const savedCampaignIds = new Set(savedCampaigns.map(row => row.id));
  const websiteAmbiguousCampaigns = new Set();
  const savedCampaignsByTag = new Map();
  for (const campaign of campaigns) {
    if (campaign?.provenance !== 'saved_plan' || typeof campaign.attributionTag !== 'string') continue;
    const campaignIds = savedCampaignsByTag.get(campaign.attributionTag) || [];
    campaignIds.push(campaign.id);
    savedCampaignsByTag.set(campaign.attributionTag, campaignIds);
  }
  for (const campaignIds of savedCampaignsByTag.values()) {
    if (campaignIds.length > 1) campaignIds.forEach(id => websiteAmbiguousCampaigns.add(id));
  }
  const websiteActivityReady = website?.ok === true && website.tenant_id === TENANT_ID
    && website.measurement_state === 'ready' && Array.isArray(website.campaign_activity)
    && Object.values(websiteTotals).every(value => measuredCount(value) && value <= 50_000);
  if (websiteActivityReady) {
    const rowsByCampaign = new Map();
    for (const row of website.campaign_activity) {
      if (!row || typeof row.campaignId !== 'string' || !savedCampaignIds.has(row.campaignId)) continue;
      const rows = rowsByCampaign.get(row.campaignId) || [];
      rows.push(row);
      rowsByCampaign.set(row.campaignId, rows);
    }
    for (const [campaignId, rows] of rowsByCampaign) {
      if (rows.length !== 1) {
        websiteAmbiguousCampaigns.add(campaignId);
        continue;
      }
      const row = rows[0];
      const values = ['page_views', 'cta_clicks', 'inquiry_starts', 'inquiry_submissions'];
      if (!values.every(key => measuredCount(row[key]) && row[key] <= websiteTotals[key])) continue;
      if (!values.some(key => row[key] > 0)) continue;
      websiteByCampaign.set(campaignId, row);
    }
  }
  const unlinkedWebsiteActivity = website?.unlinked_campaign_activity;
  const validUnlinkedWebsiteActivity = websiteMetricsReady && unlinkedWebsiteActivity
    && Array.isArray(unlinkedWebsiteActivity.items) && unlinkedWebsiteActivity.items.length <= 100
    && measuredCount(unlinkedWebsiteActivity.total) && unlinkedWebsiteActivity.total <= 50_000
    && typeof unlinkedWebsiteActivity.truncated === 'boolean'
    && unlinkedWebsiteActivity.total >= unlinkedWebsiteActivity.items.length
    && unlinkedWebsiteActivity.truncated === (unlinkedWebsiteActivity.total > unlinkedWebsiteActivity.items.length)
    && unlinkedWebsiteActivity.items.every(row => row && typeof row.campaignTag === 'string'
      && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(row.campaignTag)
      && ['unlinked', 'ambiguous'].includes(row.reason)
      && ['page_views', 'cta_clicks', 'inquiry_starts', 'inquiry_submissions', 'sports_opening_clicks']
        .every(key => measuredCount(row[key]) && row[key] <= 50_000));
  const unlinkedWebsiteMarkup = validUnlinkedWebsiteActivity
    ? unlinkedWebsiteActivity.items.length
      ? `<details class="cs-campaign-unlinked" open><summary>Website tracking needs a campaign match · ${displayCount(unlinkedWebsiteActivity.total)} ${unlinkedWebsiteActivity.total === 1 ? 'tag' : 'tags'}</summary><p>These are aggregate first-party browser events from the last 30 days. Add the exact tag to one saved plan, or resolve a duplicate tag. PhantomForce does not auto-link them.</p><div>${unlinkedWebsiteActivity.items.map(row => `<article><code>${esc(row.campaignTag)}</code><b>${row.reason === 'ambiguous' ? 'Multiple saved plans use this tag' : 'No saved plan uses this tag'}</b><span>${displayCount(row.page_views)} views · ${displayCount(row.cta_clicks)} CTA clicks · ${displayCount(row.inquiry_starts)} form starts · ${displayCount(row.inquiry_submissions)} form submits${row.sports_opening_clicks ? ` · ${displayCount(row.sports_opening_clicks)} Sports link clicks` : ''}</span></article>`).join('')}</div>${unlinkedWebsiteActivity.truncated ? `<small>Showing the ${unlinkedWebsiteActivity.items.length} tags with the most activity.</small>` : ''}</details>`
      : '<p class="cs-campaign-unlinked-empty">All observed website tracking tags match one saved campaign plan.</p>'
    : website?.ok === true && website.tenant_id === TENANT_ID && website.measurement_state === 'uninitialized'
      ? '<p class="cs-campaign-unlinked-empty">Website campaign matching is ready when the first tracked event arrives.</p>'
      : '<p class="cs-campaign-unlinked-unavailable">Website campaign matching could not be verified.</p>';
  for (const submission of data.metricool?.submissions || []) {
    if (!submission.campaignId) continue;
    const tally = metricoolByCampaign.get(submission.campaignId) || { scheduled: 0, verified: 0, attention: 0, pending: 0, posts: [] };
    for (const target of submission.targets || []) {
      if (target.state === 'scheduled') tally.scheduled++;
      else if (target.state === 'attention') tally.attention++;
      else if (target.state === 'pending' || target.state === 'claimed') tally.pending++;
      const publicUrl = safeMetricoolPostUrl(target.publication?.publicUrl, target.network);
      if (target.publication?.status === 'PUBLISHED' && publicUrl) {
        tally.verified++;
        const saved = chicagoShotsPostSnapshot(target, data.nativePostSnapshots?.[target.network] || []);
        const metricoolPost = chicagoShotsMetricoolPostSnapshot(target, data.metricoolPerformance?.reports || [], Date.now());
        const metrics = [
          ...(saved?.metrics || []).map(metric => ({ ...metric, source: "native" })),
          ...(metricoolPost?.metrics || []).map(metric => ({ ...metric, label: `Metricool ${metric.label}`, source: "metricool" })),
        ];
        tally.posts.push({ network: target.network, publicUrl, metrics });
      }
    }
    metricoolByCampaign.set(submission.campaignId, tally);
  }
  const channelOptions = CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS;
  return `
    <section class="cs-campaign-engine" aria-labelledby="cs-campaign-title">
      <header class="cs-campaign-head">
        <div><p class="cs-eyebrow">CAMPAIGNS</p><h3 id="cs-campaign-title">Plans & outcomes</h3></div>
        <div><b>${campaigns.filter(row => row.provenance === 'saved_plan').length}</b><span>saved campaign plans · ${campaigns.filter(row => row.provenance !== 'saved_plan').length} starter templates</span><button type="button" data-cs-new-campaign>${studioState.showCampaignForm ? "Close builder" : "New campaign"}</button></div>
      </header>
      ${studioState.showCampaignForm ? `<form class="cs-campaign-builder" data-cs-campaign-form>
        <header><div><span>NEW CAMPAIGN ENGINE</span><h4>Choose the lane. PhantomForce builds the operating plan.</h4></div><button type="button" data-cs-cancel-campaign aria-label="Close campaign builder">×</button></header>
        <div class="cs-campaign-form-grid">
          <label><span>Campaign name *</span><input name="name" required minlength="3" maxlength="120" placeholder="Example: Fall Sports Recruitment Push"></label>
          <label><span>Campaign blueprint *</span><select name="template" data-cs-campaign-template required><option value="wedding">Wedding + milestone</option><option value="conference">Conference + expert media</option><option value="podcast">Podcast + expert series</option><option value="sports">Sports + athletes</option><option value="outreach">Athletics buyer outreach</option><option value="business_discovery">Business buyer discovery</option><option value="brand">Brand + business content</option><option value="custom">Custom campaign</option></select></label>
          <label class="is-wide cs-campaign-buyer-picker" data-cs-campaign-buyer-contact-field hidden><span>CRM contacts to track *</span><select multiple size="4" name="contact_ids" data-cs-campaign-buyer-contact-select data-available="${crmContacts?.length ? "true" : "false"}" disabled>${(crmContacts || []).map(contact => `<option value="${esc(contact.id)}">${esc(contact.name)}${contact.organization ? ` · ${esc(contact.organization)}` : ""}</option>`).join("")}</select><small>${crmContacts === null ? "CRM contacts are unavailable. Refresh Studio before creating buyer outreach." : crmContacts.length ? "Choose the buyer contacts now. The saved campaign keeps these CRM links with its tracking tag before you send. PhantomForce will not send email." : "Add the buyer to ChicagoShots CRM first."}</small></label>
          <label><span>Campaign tracking tag or link</span><input name="attribution_tag" maxlength="2048" value="${esc(studioState.campaignAttributionTag || "")}" placeholder="Optional · paste a tag or ChicagoShots tracked link"><small>Paste the full chicagoshots.com link you already sent to reuse its campaign tag, paste a tag, or leave this blank and PhantomForce will create one. The saved plan connects visits and inquiries to this outreach.</small></label>
          <label><span>Date or timing</span><input name="date_label" maxlength="80" placeholder="November 2026 or Ongoing"></label>
          <label class="is-wide"><span>Link to existing project</span><select name="project_id" ${projectRecords === null ? "disabled" : ""}><option value="">${projectRecords === null ? "Project list unavailable" : projects.length ? "No project link" : "No saved projects yet"}</option>${projects.map((project) => `<option value="${esc(project.id)}">${esc(projectLabel(project))}</option>`).join("")}</select><small>Links campaign activity and any resulting paid work to the client project.</small></label>
          <label class="is-wide"><span>Business outcome *</span><textarea name="target_outcome" required minlength="10" maxlength="320" rows="3" placeholder="What business result should this campaign drive?"></textarea></label>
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
          const social = campaign.outcomes?.social_publications || {};
          const metricool = metricoolByCampaign.get(campaign.id) || { scheduled: 0, verified: 0, attention: 0, pending: 0, posts: [] };
          const websiteActivity = websiteByCampaign.get(campaign.id);
          const websiteTagTrackable = isTrackableChicagoShotsCampaignTag(campaign.attributionTag);
          const campaignLinkTrackable = isUniqueChicagoShotsCampaignTag(savedCampaigns, campaign.id, campaign.attributionTag);
          const websiteOutcome = campaign.provenance !== 'saved_plan' ? '' : !websiteTagTrackable
            ? '<span title="Website tracking accepts campaign tags of up to 80 letters, numbers, underscores, or hyphens.">Tracking tag unsupported by website analytics</span>'
            : websiteAmbiguousCampaigns.has(campaign.id)
              ? '<span title="More than one saved campaign or metrics row uses this tracking tag. Counts are hidden until the match is unique.">Website attribution ambiguous</span>'
            : websiteActivityReady
              ? websiteActivity
                ? `<span title="Last 30 days. First-party browser events matched this saved campaign's exact tracking tag; counts are aggregate and do not identify visitors.">${displayCount(websiteActivity.page_views)} site ${websiteActivity.page_views === 1 ? 'view' : 'views'} · ${displayCount(websiteActivity.cta_clicks)} CTA ${websiteActivity.cta_clicks === 1 ? 'click' : 'clicks'} · ${displayCount(websiteActivity.inquiry_starts)} form${websiteActivity.inquiry_starts === 1 ? '' : 's'} started · ${displayCount(websiteActivity.inquiry_submissions)} form${websiteActivity.inquiry_submissions === 1 ? '' : 's'} submitted</span>`
                : '<span title="No first-party website events matched this campaign’s exact tracking tag in the last 30 days.">No tagged site activity · 30d</span>'
              : website?.ok === true && website.tenant_id === TENANT_ID && website.measurement_state === 'uninitialized'
                ? '<span title="First-party website events have not been recorded yet.">Website tracking not initialized</span>'
                : '<span title="Website events or saved campaign tags could not be verified.">Website attribution unavailable</span>';
          const paidJobs = data.paidCampaignOutcomes?.jobsByCampaign?.[campaign.id] ?? 0;
          const paidInvoiceTotals = data.paidCampaignOutcomes?.amountsByCampaign?.[campaign.id];
          const paidValue = paidJobs > 0 && Array.isArray(paidInvoiceTotals) ? paidInvoiceTotals.map(({ currency, totalMinor }) => {
            try { return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(totalMinor / 100); }
            catch { return `${currency} ${(totalMinor / 100).toFixed(2)}`; }
          }).join(" + ") : paidJobs > 0 ? "Invoice value unavailable" : "";
          const paidChannels = data.paidCampaignOutcomes?.channelsByCampaign?.[campaign.id];
          const paidChannelOutcome = Array.isArray(paidChannels) ? paidChannels.map(({ source, jobs, amountsByCurrency }) => {
            const label = PAID_CAMPAIGN_SOURCE_LABELS[source] || "Other tracked source";
            const value = Array.isArray(amountsByCurrency) ? amountsByCurrency.map(({ currency, totalMinor }) => {
              try { return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(totalMinor / 100); }
              catch { return `${currency} ${(totalMinor / 100).toFixed(2)}`; }
            }).join(" + ") : "invoice value unavailable";
            return `<span title="Original website request carried this tracked source and exact campaign tag; the linked work was delivered and fully paid. Tracked attribution is not proof of causation.">Paid from ${label}: ${displayCount(jobs)} ${jobs === 1 ? "job" : "jobs"} · ${esc(value)}</span>`;
          }).join("") : "";
          const paidPosts = data.paidCampaignOutcomes?.postsByCampaign?.[campaign.id];
          const paidPostOutcome = data.paidCampaignOutcomesHidden ? "" : Array.isArray(paidPosts) ? paidPosts.map(({ source, content, jobs, amountsByCurrency }) => {
            const sourceLabel = PAID_CAMPAIGN_SOURCE_LABELS[source] || "Other tracked source";
            const value = Array.isArray(amountsByCurrency) ? amountsByCurrency.map(({ currency, totalMinor }) => {
              try { return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(totalMinor / 100); }
              catch { return `${currency} ${(totalMinor / 100).toFixed(2)}`; }
            }).join(" + ") : "invoice value unavailable";
            const postLabel = content ? esc(content) : "Post label not captured";
            return `<span title="The original request carried this exact post label; the linked work was completed, delivered, and fully paid. Tracked attribution is not proof of causation.">Paid post · ${sourceLabel} · ${postLabel}: ${displayCount(jobs)} ${jobs === 1 ? "job" : "jobs"} · ${esc(value)}</span>`;
          }).join("") : paidJobs > 0 ? '<span title="Exact post-label outcomes could not be verified.">Paid post labels unavailable</span>' : "";
          const paidOutcome = data.paidCampaignOutcomesHidden ? "" : data.paidCampaignOutcomes
            ? `<span title="Last 90 days. Exact saved campaign tag matched to completed, delivered work with all issued invoices paid. Invoice totals are tracked against the campaign; this does not prove the campaign caused the work.">${displayCount(paidJobs)} attributed paid jobs · 90d${paidValue ? ` · ${esc(paidValue)} paid invoice value` : ""}</span>`
            : data.paidCampaignOutcomesLoaded
              ? '<span title="Paid outcomes could not be verified.">Paid outcomes unavailable</span>'
              : '<span aria-label="Checking paid outcomes">Checking paid outcomes…</span>';
          const plannedLinkChannels = campaign.channels.filter(channel => channelOptions.includes(channel));
          const linkChannels = [...plannedLinkChannels, ...channelOptions.filter(channel => !plannedLinkChannels.includes(channel))];
          const linkedProject = projectsById.get(campaign.projectId);
          const isBuyerOutreach = isBuyerOutreachCampaign(campaign);
          const projectLinkUpdating = studioState.campaignLinkUpdating === campaign.id;
          const linkedContactIds = Array.isArray(campaign.contactIds) ? [...new Set(campaign.contactIds.filter(id => typeof id === "string"))].sort() : [];
          const contactOutcomes = Array.isArray(campaign.contactOutcomes) ? campaign.contactOutcomes : [];
          const outcomesByContact = new Map(contactOutcomes.filter(row => row && typeof row.contactId === "string" && Object.hasOwn(BUYER_OUTREACH_STATUS_LABELS, row.status)).map(row => [row.contactId, row]));
          const gmailSentEvidence = Array.isArray(campaign.gmailSentEvidence) ? campaign.gmailSentEvidence : [];
          const sentEvidenceCount = new Set(gmailSentEvidence.filter(row => row && typeof row.contactId === "string").map(row => row.contactId)).size;
          const responseCount = linkedContactIds.filter(id => ["replied", "qualified", "quote_requested"].includes(outcomesByContact.get(id)?.status)).length;
          const qualifiedCount = linkedContactIds.filter(id => ["qualified", "quote_requested"].includes(outcomesByContact.get(id)?.status)).length;
          const crmContacts = Array.isArray(data.crmContacts) ? data.crmContacts : null;
          const contactLinkUpdating = studioState.campaignContactLinkUpdating === campaign.id;
          const progress = deliverables.length ? Math.round((reviewReady / deliverables.length) * 100) : 0;
          return `<article class="cs-campaign-card" data-cs-campaign-card="${esc(campaign.id)}">
            <header><div><span>${campaign.provenance === 'saved_plan' ? 'Saved plan' : 'Starter template · work not verified'} · ${esc(campaign.dateLabel)}</span><h4>${esc(campaign.name)}</h4><i>${esc(campaign.serviceLine)}</i></div><strong>${progress}%</strong></header>
            <p>${esc(campaign.targetOutcome)}</p>
            ${campaign.provenance === 'saved_plan' ? `<section class="cs-campaign-project-link" aria-label="Campaign project link"><div><b>Project connection</b>${linkedProject ? `<button type="button" class="cs-link" data-cs-open-campaign-project="${esc(linkedProject.id)}">${esc(linkedProject.title)} →</button><small>${esc(linkedProject.clientContactId ? linkedProject.customer || "CRM client linked" : "No CRM client is linked to this project yet.")}</small>` : campaign.projectId ? `<small>Linked project is missing from the current project list.</small>` : `<small>No project linked. ${isBuyerOutreach ? "Buyer responses and attributed inquiries are not yet connected to paid project records." : "Campaign media, posts, and attributed inquiries are not yet connected to paid project records."}</small>`}</div>
              <form data-cs-campaign-project-form="${esc(campaign.id)}"><input type="hidden" name="expected_project_id" value="${esc(campaign.projectId || "")}"><label><span>Project</span><select name="project_id" aria-label="Project linked to ${esc(campaign.name)}" ${projectRecords === null || projectLinkUpdating ? "disabled" : ""}><option value=""${campaign.projectId ? "" : " selected"}>No project link</option>${campaign.projectId && !linkedProject ? `<option value="${esc(campaign.projectId)}" selected>Current link unavailable</option>` : ""}${projects.map((project) => `<option value="${esc(project.id)}"${project.id === campaign.projectId ? " selected" : ""}>${esc(projectLabel(project))}</option>`).join("")}</select></label><button type="submit" class="cs-button" ${projectRecords === null || projectLinkUpdating ? "disabled" : ""}>${projectLinkUpdating ? "Saving…" : "Save link"}</button></form>
            </section>` : ""}
            ${campaign.provenance === "saved_plan" && isBuyerOutreach && canManageActiveOrg() ? `<section class="cs-campaign-project-link cs-campaign-contact-link" aria-label="Campaign CRM contacts"><div><b>CRM buyer contacts</b><small>${linkedContactIds.length ? `${linkedContactIds.length} contact${linkedContactIds.length === 1 ? "" : "s"} linked` : "No CRM buyer contacts linked yet."}</small></div>
              <form data-cs-campaign-contact-form="${esc(campaign.id)}"><input type="hidden" name="expected_contact_ids" value="${esc(JSON.stringify(linkedContactIds))}"><label><span>Saved contacts</span><select multiple size="4" name="contact_ids" aria-label="CRM contacts linked to ${esc(campaign.name)}" ${crmContacts === null || contactLinkUpdating ? "disabled" : ""}>${linkedContactIds.filter(id => !crmContacts?.some(contact => contact.id === id)).map(id => `<option value="${esc(id)}" selected>Unavailable CRM contact · ${esc(id.slice(0, 8))}</option>`).join("")}${(crmContacts || []).map(contact => `<option value="${esc(contact.id)}"${linkedContactIds.includes(contact.id) ? " selected" : ""}>${esc(contact.name)}${contact.organization ? ` · ${esc(contact.organization)}` : ""}</option>`).join("")}</select><small>${crmContacts === null ? "CRM contacts could not be loaded. Refresh Studio to retry." : crmContacts.length ? "Select the CRM contacts tied to this outreach." : "Add buyer contacts in CRM first."}</small></label><button type="submit" class="cs-button" ${crmContacts === null || contactLinkUpdating ? "disabled" : ""}>${contactLinkUpdating ? "Saving…" : "Save contacts"}</button></form>
              ${linkedContactIds.length ? `<details class="cs-campaign-buyer-progress"><summary>Buyer progress · ${sentEvidenceCount} sent · ${responseCount} replies · ${qualifiedCount} qualified</summary><p>Outreach status is owner-recorded or verified from PhantomForce email events.</p><p>Sent Gmail messages appear only after an owner links an exact saved SENT message. Replies and paid work require separate evidence.</p>${crmContacts === null ? `<p class="cs-campaign-buyer-unavailable">CRM contacts unavailable. Refresh Studio to retry.</p>` : linkedContactIds.map(id => { const contact = crmContacts.find(row => row.id === id); const outcome = outcomesByContact.get(id); const status = outcome?.status || "not_contacted"; const statusSource = outcome?.source === "verified_gmail_message" ? "Verified sent Gmail message" : outcome?.source === "verified_email_event" ? "Verified email event" : outcome ? "Owner-recorded" : "No status yet"; const key = `${campaign.id}:${id}`; const updating = studioState.campaignContactOutcomeUpdating === key; const lookup = studioState.gmailSentLookups?.get(key); const gmailUpdating = studioState.gmailSentUpdating === key; const linkedEvidence = gmailSentEvidence.filter(row => row && row.contactId === id); const candidateList = lookup?.status === "ready" ? lookup.items.length ? `<ul>${lookup.items.map(item => `<li><span>${esc(item.subject || "(No subject)")} · ${esc(shortDate(item.occurredAt))}</span><button type="button" class="cs-button" data-cs-link-sent-gmail="${esc(item.itemId)}" data-cs-campaign-id="${esc(campaign.id)}" data-cs-contact-id="${esc(id)}" data-cs-connection-id="${esc(item.connectionId)}" data-cs-connection-version="${esc(item.connectionVersion)}" data-cs-cache-revision="${esc(item.cacheRevision)}" data-cs-item-version="${esc(item.itemVersion)}" ${gmailUpdating ? "disabled" : ""}>${gmailUpdating ? "Linking…" : "Link sent message"}</button></li>`).join("")}</ul>` : `<p>No matching message in the latest saved mail for this contact.</p>` : lookup?.status === "error" ? `<p class="cs-campaign-buyer-unavailable" role="alert">${esc(lookup.message)}</p>` : lookup?.status === "loading" ? `<p role="status">Checking saved sent messages…</p>` : ""; return contact ? `<div class="cs-campaign-buyer-contact"><form data-cs-campaign-contact-outcome-form="${esc(campaign.id)}" data-cs-contact-id="${esc(id)}"><input type="hidden" name="expected_status" value="${esc(outcome?.status || "")}"><label><span>${esc(contact.name)}${contact.organization ? ` · ${esc(contact.organization)}` : ""}<small>${statusSource}</small></span><select name="status" aria-label="Outreach status for ${esc(contact.name)}" ${updating ? "disabled" : ""}>${Object.entries(BUYER_OUTREACH_STATUS_LABELS).map(([value, label]) => `<option value="${value}"${status === value ? " selected" : ""}>${label}</option>`).join("")}</select></label><button type="submit" class="cs-button" ${updating ? "disabled" : ""}>${updating ? "Saving…" : "Save"}</button></form><section class="cs-campaign-gmail-evidence" aria-label="Sent Gmail evidence for ${esc(contact.name)}">${linkedEvidence.map(row => `<p><b>Linked sent email</b> · ${esc(row.subject)} · ${esc(shortDate(row.sentAt))}</p>`).join("")}<button type="button" class="cs-button" data-cs-check-sent-gmail="${esc(campaign.id)}" data-cs-contact-id="${esc(id)}" ${gmailUpdating || lookup?.status === "loading" ? "disabled" : ""}>${lookup?.status === "loading" ? "Checking…" : "Check sent Gmail"}</button>${lookup?.partial ? `<small>Some connected mailboxes could not be checked.</small>` : ""}${candidateList}</section></div>` : `<p class="cs-campaign-buyer-unavailable">Linked CRM contact unavailable · ${esc(id.slice(0, 8))}</p>`; }).join("")}</details>` : ""}
            </section>` : ""}
            <div class="cs-campaign-progress" aria-label="${progress}% review-ready"><i style="--progress:${progress}%"></i></div>
            <div class="cs-campaign-counts"><span>${assetCount} assets</span><span>${inquiryCount} attributed inquiries</span>${campaign.provenance === 'saved_plan' && isBuyerOutreach ? `<span title="Outreach statuses are owner-recorded or verified from PhantomForce email events.">${responseCount} replies · ${qualifiedCount} qualified</span>` : ""}<span>${reviewReady} review-ready</span><span>${inProgress} in progress</span><span>${deliverables.length} tasks</span>${campaign.provenance === 'saved_plan' ? `<span>${displayCount(social.verified_posts)} verified posts</span><span>${displayCount(social.scheduled_posts)} direct scheduled</span><span>${displayCount(social.manual_records)} manual records</span><span>${displayCount(social.attention_posts)} direct needs attention</span>${data.metricool ? `<span>${metricool.verified} Metricool verified live</span><span>${metricool.scheduled} Metricool scheduled</span><span>${metricool.attention} Metricool needs attention</span><span>${metricool.pending} Metricool in progress</span>` : ''}${websiteOutcome}${paidOutcome}${paidChannelOutcome}${paidPostOutcome}` : ''}</div>
            ${campaign.provenance === 'saved_plan' && metricool.posts.length ? `<nav class="cs-campaign-social-links" aria-label="Verified Metricool posts">${metricool.posts.map((post) => `<div><a href="${esc(post.publicUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(post.network)} post ↗</a>${post.metrics.length ? `<small>${post.metrics.map(metric => `${esc(metric.label)}: ${esc(metric.source === "metricool" ? metricoolVideoValue(metric) : displayCount(metric.value))} · observed ${esc(shortDate(metric.observedAt))}`).join(' · ')}</small>` : ''}</div>`).join('')}</nav>` : ''}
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
            <div class="cs-campaign-foot"><div>${campaign.channels.map((channel) => `<span>${esc(channel)}</span>`).join("")}</div><div class="cs-attribution-row">${campaign.provenance === 'saved_plan' ? `${isBuyerOutreach ? '' : `<button type="button" data-cs-publish-campaign="${esc(campaign.id)}">Create linked post</button>`}<select data-cs-link-source aria-label="Tracking source for ${esc(campaign.name)}">${linkChannels.map(channel => `<option value="${esc(channel)}">${esc(channel)}</option>`).join("")}</select>${campaignLinkTrackable ? `<code>${esc(campaign.attributionTag)}</code><button type="button" data-cs-copy-campaign="${esc(campaign.id)}" data-cs-campaign-name="${esc(campaign.name)}">Copy tracked link</button>` : `<span class="cs-campaign-untracked" title="${websiteTagTrackable ? 'This tag is shared by multiple saved plans.' : 'Use a unique tag of 1–80 letters, numbers, underscores, or hyphens.'}">${websiteTagTrackable ? 'Resolve duplicate tag' : 'Add a supported tag'}</span>`}` : '<span class="cs-campaign-untracked">Save campaign to create a tracked link</span>'}</div></div>
          </article>`;
        }).join("") || `<p class="cs-empty">Campaign engines are not available yet.</p>`}
      </div>
      ${unlinkedWebsiteMarkup}
      <footer><span>Campaign updates are internal. Attribution shows real matched inquiries only.</span><b>Review stays in Approvals. Publishing requires a provider receipt.</b></footer>
    </section>`;
}

function safeMetricoolPostUrl(value, network) {
  const hosts = { instagram: ['instagram.com', 'instagr.am'], facebook: ['facebook.com', 'fb.watch'], youtube: ['youtube.com', 'youtu.be'], tiktok: ['tiktok.com'] };
  if (!hosts[network] || typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !hosts[network].some(domain => host === domain || host.endsWith('.' + domain))) return '';
    return url.href;
  } catch { return ''; }
}

function metricsMarkup(data) {
  const records = productionRecords(data.production, studioState.workspace);
  const projects = records?.filter(record => record.kind === "project") || null;
  const active = projects?.filter(record => ACTIVE_PROJECT.has(record.status)).length;
  const completed = projects?.filter(record => String(record.status || "").toLowerCase() === "complete").length;
  const metrics = [
    { label: "New website requests", value: data.newWebsiteRequests, detail: "Awaiting review", route: "business-bookings" },
    { label: "Active projects", value: active, detail: "Briefing through review", route: "business-projects" },
    { label: "Completed work", value: completed, detail: "Projects marked complete", route: "business-projects" },
    { label: "Pending approvals", value: data.approvals?.pending_total, detail: "Awaiting a decision", route: "automation" },
  ];
  return `<section class="cs-metrics" aria-label="Studio workload">
    ${metrics.map(({ label, value, detail, route }) => `<button type="button" data-open-ws="${route}">
      <span>${label}</span><strong>${displayCount(value)}</strong>
      <small>${esc(measuredCount(value) ? detail : studioState.status === "loading" ? "Checking source" : "Unavailable")}</small>
    </button>`).join("")}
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
        <strong>${upload ? `${upload.completed + upload.failed} / ${upload.total}` : "Upload a batch"}</strong>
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

function socialMarkup() {
  const metricool = studioState.data?.metricool;
  const ready = metricool?.connectionState === 'ready' && Number.isSafeInteger(metricool.connectionVersion);
  const lastChecked = metricool?.readback?.observedAt;
  const performanceNote = studioState.data?.metricoolPerformance?.note
    || "Refresh post status to check exact published-post performance from Metricool.";
  return `
    <section class="cs-panel cs-metricool-panel">
      <header><h3>Publish with Metricool</h3><span class="cs-metricool-live ${ready ? 'is-ready' : ''}" title="${esc(ready ? `Connected to ${metricool.selectedBrand?.name || 'your selected brand'}` : 'Metricool post status is unavailable')}"><i></i>${ready ? 'CONNECTED' : 'CHECK CONNECTION'}</span></header>
      <p>Review and schedule posts for your Metricool brand. Verified live links are counted only after Metricool returns a public post URL.</p>
      <div class="cs-metricool-actions">
        <button class="cs-button cs-button-primary" type="button" data-cs-open-publishing>Open publishing</button>
        <button class="cs-button" type="button" data-cs-refresh-metricool ${!ready || studioState.metricoolReadbackBusy ? 'disabled' : ''}>${studioState.metricoolReadbackBusy ? 'Checking…' : 'Refresh post status & performance'}</button>
        <button class="cs-button" type="button" data-cs-open-social>Social accounts</button>
      </div>
      <small class="cs-metricool-checked">${lastChecked ? `Last checked ${esc(new Date(lastChecked).toLocaleString())}` : ready ? 'Post status has not been checked yet.' : 'Connect a Metricool brand to check publication status.'}</small>
      <small class="cs-metricool-checked">${esc(performanceNote)}</small>
    </section>`;
}

async function refreshMetricoolPostStatus() {
  const metricool = studioState.data?.metricool;
  if (!metricool || !Number.isSafeInteger(metricool.connectionVersion) || studioState.metricoolReadbackBusy) return;
  const lease = captureStudio();
  studioState.metricoolReadbackBusy = true;
  rerender();
  try {
    const result = await api('/api/business-workspaces/metricool-publisher/readback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedVersion: metricool.connectionVersion }),
    }, lease);
    if (!studioCurrent(lease) || result.tenant_id !== lease.workspace || !Array.isArray(result.submissions)) return;
    studioState.data.metricool = { ...metricool, connectionState: result.connection?.state || metricool.connectionState,
      connectionVersion: result.connection?.version, selectedBrand: result.connection?.selectedBrand || metricool.selectedBrand,
      readback: result.readback || metricool.readback, submissions: result.submissions };
    const performance = await readChicagoShotsMetricoolPerformance({
      submissions: result.submissions, getTenant: currentWs, getToken: () => session.token?.() || "",
      getSessionId: () => session.get?.()?.sessionId || "", getIdentity: studioIdentity,
      isActive: () => studioCurrent(lease),
      registerClient: client => { lease.metricoolAnalyticsClients ||= []; lease.metricoolAnalyticsClients.push(client); },
      unregisterClient: client => { lease.metricoolAnalyticsClients = lease.metricoolAnalyticsClients.filter(value => value !== client); },
    });
    if (!studioCurrent(lease)) return;
    studioState.data.metricoolPerformance = performance;
    const checked = result.readback?.matchedTargets || 0;
    notify(`Metricool checked ${checked} saved post${checked === 1 ? '' : 's'}; matched ${performance?.matchedPosts || 0} to fresh content metrics.`);
  } catch (error) {
    if (studioCurrent(lease)) notify(error?.message || 'Metricool post status could not be checked.');
  } finally {
    if (studioCurrent(lease)) { studioState.metricoolReadbackBusy = false; rerender(); }
  }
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
  if (available && inbox.recent.length === 0) return "";
  const today = calendarDay(chicagoDay.format(new Date()));
  const inquiries = available ? [...inbox.recent].sort((a, b) => inquiryPriority(a, today) - inquiryPriority(b, today)) : [];
  const newCount = inbox?.new;
  return `
    <section class="cs-inbox" aria-labelledby="cs-inbox-title" data-cs-inbox>
      <header class="cs-inbox-head">
        <div><p class="cs-eyebrow">CHICAGOSHOTS.COM</p><h2 id="cs-inbox-title">Earlier website inquiries</h2></div>
        ${available && Number.isInteger(newCount) ? `<p class="cs-inbox-count"><b>${newCount.toLocaleString()}</b> new ${newCount === 1 ? "request" : "requests"}</p>` : ""}
        <button class="cs-button" type="button" data-cs-inbox-crm>Open CRM</button>
      </header>
      ${inquiries.length
        ? `<ol class="cs-inquiry-list">${inquiries.map((inquiry) => inquiryRowMarkup(inquiry, inbox.can_add_to_crm === true, today)).join("")}</ol>`
        : `<p class="cs-inbox-empty">Earlier website inquiries are unavailable. Refresh to try again.</p>`}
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

function clientWorkMarkup(data) {
  const records = productionRecords(data.production, studioState.workspace);
  const projects = records?.filter((record) => record?.kind === "project" &&
    typeof record.id === "string" && typeof record.title === "string" && record.title.trim()) || null;
  const active = projects?.filter((project) => ACTIVE_PROJECT.has(project.status)).length;
  const completed = projects?.filter((project) => String(project.status || "").toLowerCase() === "complete").length;
  const linkedClientIds = new Set(projects?.map((project) => project.clientContactId).filter((id) => typeof id === "string" && id.trim()) || []);
  const unlinkedProjects = projects?.filter((project) => typeof project.clientContactId !== "string" || !project.clientContactId.trim()).length;
  const recent = projects ? [...projects].sort((a, b) => {
    const aTime = Date.parse(a.updatedAt || a.completedOn || a.createdAt || "") || 0;
    const bTime = Date.parse(b.updatedAt || b.completedOn || b.createdAt || "") || 0;
    return bTime - aTime || a.title.localeCompare(b.title);
  }).slice(0, 5) : [];
  const stageLabel = (project) => String(project.status || "saved").replace(/[-_]+/g, " ").replace(/^\w/, letter => letter.toUpperCase());
  const linkedClientLabel = linkedClientIds.size === 1 ? "client with linked work" : "clients with linked work";
  const activeLabel = active === 1 ? "active project" : "active projects";
  const completedLabel = completed === 1 ? "completed project" : "completed projects";
  const unlinkedLabel = unlinkedProjects === 1 ? "project without a client link" : "projects without a client link";
  return `
    <section class="cs-panel cs-client-work-panel" aria-label="ChicagoShots clients and work">
      <header><div><p class="cs-eyebrow">03 · CLIENTS &amp; WORK</p><h3>Client relationships</h3></div><div class="cs-client-work-actions"><button class="cs-link" type="button" data-open-ws="clients">Open clients →</button><button class="cs-link" type="button" data-open-ws="business-projects">Open projects →</button></div></header>
      <div class="cs-client-work-stats"><span><b>${displayCount(projects ? linkedClientIds.size : undefined)}</b> ${linkedClientLabel}</span><span><b>${displayCount(active)}</b> ${activeLabel}</span><span><b>${displayCount(completed)}</b> ${completedLabel}</span><span><b>${displayCount(unlinkedProjects)}</b> ${unlinkedLabel}</span></div>
      ${projects === null
        ? `<p class="cs-empty">ChicagoShots project records are unavailable. Refresh to check them again.</p>`
        : projects.length
          ? `<div class="cs-client-work-list" aria-label="Recent ChicagoShots projects">${recent.map((project) => `<article><div><button class="cs-link" type="button" data-cs-open-client-work-project="${esc(project.id)}">${esc(project.title)} →</button><span>${esc(project.customer || (project.clientContactId ? "Saved client link" : "No client linked"))}</span></div><em>${esc(stageLabel(project))}</em></article>`).join("")}</div>`
          : `<p class="cs-empty">No ChicagoShots project records are saved yet. Add clients and log work in Projects.</p>`}
    </section>`;
}

function siteMarkup(website, sportsLandingRequests, sportsDateRangeRequests, sportsMultiDateRequests, footballCoverageLandingRequests, basketballCoverageLandingRequests) {
  const belongsToStudio = website?.ok === true && website.tenant_id === TENANT_ID;
  const uninitialized = belongsToStudio && website.measurement_state === "uninitialized";
  const metrics = [
    ["Visit sessions", website?.visit_sessions], ["Page views", website?.page_views],
    ["Inquiry clicks", website?.cta_clicks], ["Forms started", website?.inquiry_starts],
    ["Browser form submissions", website?.inquiry_submissions],
  ];
  const available = belongsToStudio && (website.measurement_state === undefined || website.measurement_state === "ready")
    && metrics.every(([, count]) => measuredCount(count) && count <= 50_000);
  const page = available ? website.sports_page : null;
  const sportViews = measuredCount(page?.page_views) && page.page_views <= website.page_views ? page.page_views : null;
  const sportClicks = measuredCount(page?.cta_clicks) && page.cta_clicks <= website.cta_clicks ? page.cta_clicks : null;
  const observedPage = (key) => {
    const row = available && studioState.status !== "loading" ? website[key] : null;
    return measuredCount(row?.page_views) && row.page_views <= website.page_views
      && measuredCount(row.cta_clicks) && row.cta_clicks <= website.cta_clicks
      && typeof row.at_capacity === "boolean" && (row.page_views > 0 || row.cta_clicks > 0) ? row : null;
  };
  const observedFunnel = (key) => {
    const row = available && studioState.status !== "loading" ? website[key] : null;
    return measuredCount(row?.page_views) && row.page_views <= website.page_views
      && measuredCount(row.cta_clicks) && row.cta_clicks <= website.cta_clicks
      && measuredCount(row.inquiry_starts) && row.inquiry_starts <= website.inquiry_starts
      && measuredCount(row.inquiry_submissions) && row.inquiry_submissions <= website.inquiry_submissions
      && typeof row.at_capacity === "boolean"
      && (row.page_views > 0 || row.cta_clicks > 0 || row.inquiry_starts > 0 || row.inquiry_submissions > 0) ? row : null;
  };
  const film = observedPage("elgin_film");
  const sportsBusiness = observedFunnel("sports_business");
  const brandBusiness = observedFunnel("brand_business");
  const coverage = [
    { label: "Football", key: "football", browser: observedPage("football_coverage"), requests: footballCoverageLandingRequests },
    { label: "Basketball", key: "basketball", browser: observedPage("basketball_coverage"), requests: basketballCoverageLandingRequests },
  ].filter(({ browser, requests }) => studioState.status !== "loading"
    && (browser || (measuredCount(requests) && requests > 0)));
  const opening = available && studioState.status !== "loading" ? website.sports_opening : null;
  const openingMeasured = measuredCount(opening?.clicks) && opening.clicks <= 50_000
    && typeof opening.at_capacity === "boolean"
    && (opening.home_views === null || (measuredCount(opening.home_views) && opening.home_views <= website.page_views))
    && (opening.clicks > 0 || opening.home_views > 0);
  const openingAwaiting = available && website.measurement_state === "ready" && website.sports_opening === null;
  const sportsTraffic = [
    ["Homepage Sports link clicks", openingMeasured ? opening.clicks : null, openingAwaiting ? "Awaiting website activity" : null],
    ["Page views", sportViews], ["Booking link clicks", sportClicks],
  ];
  const sportsRequests = [
    ["Saved requests from Sports landing", sportsLandingRequests],
    ["Sports requests with a date range", sportsDateRangeRequests],
    ["League or tournament requests", sportsMultiDateRequests],
  ];
  const sportsBusinessRows = [
    ["Route page views", sportsBusiness?.page_views, "Awaiting tagged route activity"],
    ["Sports-page CTA clicks", sportsBusiness?.cta_clicks, "Awaiting tagged route activity"],
    ["Forms started", sportsBusiness?.inquiry_starts, "Awaiting tagged route activity"],
    ["Browser form submissions", sportsBusiness?.inquiry_submissions, "Awaiting tagged route activity"],
  ];
  const brandBusinessRows = [
    ["Tracked page views", brandBusiness?.page_views, "Awaiting tagged route activity"],
    ["Business-page CTA clicks", brandBusiness?.cta_clicks, "Awaiting tagged route activity"],
    ["Forms started", brandBusiness?.inquiry_starts, "Awaiting tagged route activity"],
    ["Browser form submissions", brandBusiness?.inquiry_submissions, "Awaiting tagged route activity"],
  ];
  const sportsMetrics = (rows) => rows.map(([label, value, status]) =>
    `<div><dt>${label}</dt>${measuredCount(value) ? `<dd>${displayCount(value)}</dd>`
      : `<dd data-unavailable>${studioState.status === "loading" ? "Checking…" : status || "Unavailable"}</dd>`}</div>`).join("");
  const sources = available ? Object.entries(website.sources || {})
    .filter(([source, count]) => Object.hasOwn(CHICAGOSHOTS_WEBSITE_SOURCES, source) && measuredCount(count) && count > 0 && count <= website.page_views)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 4) : [];
  return `<section class="cs-site-panel" aria-labelledby="cs-site-performance">
    <header><div><h2 id="cs-site-performance">Website performance</h2><p>ChicagoShots.com · Last 30 days</p></div><button class="cs-button" type="button" data-open-ws="sites">Website</button></header>
    ${available ? `<dl class="cs-site-metrics">${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd>${displayCount(value)}</dd></div>`).join("")}</dl>` : ""}
    <details class="cs-site-details">
      <summary>Sports coverage &amp; traffic sources</summary>
      <section class="cs-sports-activity" data-cs-sports-activity aria-labelledby="cs-sports-activity-title">
        <h3 id="cs-sports-activity-title">Sports coverage</h3>
        <dl class="cs-site-metrics cs-sports-metrics" aria-label="Sports website activity">${sportsMetrics(sportsTraffic)}</dl>
        <dl class="cs-site-metrics cs-sports-metrics cs-sports-requests" aria-label="Saved sports requests">${sportsMetrics(sportsRequests)}</dl>
        <section class="cs-sports-requests" data-cs-sports-business-funnel aria-label="Sports-business inquiry activity">
          <h3>Sports-business inquiries</h3>
          <p class="cs-site-note">Route-tagged browser activity. Form submissions are not confirmed saved requests.</p>
          <dl class="cs-site-metrics">${sportsMetrics(sportsBusinessRows)}</dl>
        </section>
        <section class="cs-sports-requests" data-cs-brand-business-funnel aria-label="Business-page inquiry activity">
          <h3>Business-page inquiries</h3>
          <p class="cs-site-note">Brand-page and inquiry-route activity. Form submissions are not confirmed saved requests.</p>
          <dl class="cs-site-metrics">${sportsMetrics(brandBusinessRows)}</dl>
        </section>
        ${film ? `<dl class="cs-site-metrics cs-sports-requests" aria-label="Elgin Steelers film activity">${sportsMetrics([
          ["Elgin film page views", film.page_views], ["Elgin film booking clicks", film.cta_clicks],
        ])}</dl>` : ""}
        ${coverage.map(({ label, key, browser, requests }) => `<dl class="cs-site-metrics cs-sports-metrics cs-sports-requests" data-cs-${key}-activity aria-label="${label} coverage landing">${sportsMetrics([
          [`${label} page views`, browser?.page_views], [`${label} booking link clicks`, browser?.cta_clicks],
          [`Saved requests from ${label} landing`, requests],
        ])}</dl>`).join("")}
        ${page?.at_capacity === true || (openingMeasured && opening.at_capacity) || sportsBusiness?.at_capacity || film?.at_capacity || coverage.some(({ browser }) => browser?.at_capacity)
          ? '<p class="cs-site-note">Saved website event limit reached. Browser counts may be incomplete.</p>' : ""}
      </section>
      ${available ? `<div data-cs-website-activity-slot></div>
        ${sources.length ? `<div class="cs-site-sources"><h3>Top sources by page views</h3><ul>
            ${sources.map(([source, count]) => `<li><span>${CHICAGOSHOTS_WEBSITE_SOURCES[source]}</span><i aria-hidden="true" style="--cs-source-width:${count / sources[0][1] * 100}%"></i><strong>${displayCount(count)}</strong></li>`).join("")}
          </ul></div>` : '<p class="cs-site-note">No traffic sources recorded in this period.</p>'}
        ${renderChicagoShotsTrafficSources(website)}
        <p class="cs-site-note">First-party browser activity${Number.isFinite(Date.parse(website.last_event_at)) ? " · Last recorded " + esc(shortDate(website.last_event_at)) : ""}</p>` : ""}
    </details>
    ${!available ? `<p class="cs-site-note" role="status">${uninitialized ? "No saved website measurements yet."
        : studioState.status === "loading" ? "Checking website measurements…" : "Website measurements are unavailable."}</p>` : ""}
  </section>`;
}

function operationsMarkup() {
  return `<nav class="cs-operations cs-home-shortcuts" aria-labelledby="cs-operations-title">
    <h2 id="cs-operations-title">Operations</h2>
    <div class="cs-operations-grid">${STUDIO_OPERATIONS.map(({ id, label, detail }) => `
      <button type="button" class="cs-operation" data-cs-operation="${id}">
        <span><strong>${label}</strong><small>${detail}</small></span>
        <span class="cs-operation-arrow" aria-hidden="true">→</span>
      </button>`).join("")}
    </div>
  </nav>`;
}

function renderDashboard(data = {}) {
  const ready = studioState.status === "ready";
  const partial = studioState.status === "partial";
  return `<div class="cs-studio cs-studio-home${studioState.error ? " has-status" : ""}">
    ${dashboardHeading()}
    ${studioState.error ? `<p class="cs-dashboard-note" role="status">${esc(studioState.error)}</p>` : ""}
    ${operationsMarkup()}
    <section class="cs-home-grid" aria-label="Studio overview">
      <div class="cs-home-left">
        <section class="cs-home-calendar" aria-label="Upcoming calendar and tasks"><div data-cs-schedule-slot></div></section>
        <section class="cs-home-metrics" aria-label="Business workload">${metricsMarkup(data)}</section>
      </div>
      <section class="cs-home-analytics" aria-label="Business performance">
        <div class="cs-dashboard-performance"><section class="cs-growth" data-cs-studio-analytics aria-label="Social performance"></section>${siteMarkup(
          data.website, data.sportsLandingRequests, data.sportsDateRangeRequests, data.sportsMultiDateRequests,
          data.footballCoverageLandingRequests, data.basketballCoverageLandingRequests,
        )}</div>
      </section>
    </section>
    <details class="cs-studio-more" data-cs-studio-more ${studioState.moreOpen ? "open" : ""}>
      <summary>More Studio activity and tools</summary>
      <div class="cs-studio-more-body">
        <div data-cs-priorities-slot></div>
        ${partial && data.production ? runwayMarkup(data.production, studioState.workspace) : ""}
        <div data-cs-project-outcomes-slot></div>
        <div data-cs-billing-activity-slot></div>
        <div data-cs-job-finance-slot></div>
        ${ready ? runwayMarkup(data.production, studioState.workspace) : ""}
        ${ready ? clientWorkMarkup(data) : ""}
        ${ready ? `${websiteInboxMarkup(data)}
          <details class="cs-studio-tools" data-cs-studio-tools ${studioState.toolsOpen ? "open" : ""}>
            <summary>Production &amp; publishing tools</summary>
            <div class="cs-studio-tool-body">${campaignMarkup(data)}<div class="cs-grid">${mediaMarkup(data)}${socialMarkup()}</div></div>
          </details>` : partial ? `<section class="cs-panel"><header><h3>Continue working</h3></header>
            <button class="cs-button" type="button" data-open-ws="business-deliverables">Open deliverables library</button>
            <button class="cs-button" type="button" data-open-ws="leads">Open CRM</button></section>` : ""}
      </div>
    </details>
  </div>`;
}

function paintWebsiteActivity(slot, lease) {
  slot.innerHTML = renderChicagoShotsWebsiteActivity(studioState.data?.website?.activity, lease.websiteMetric);
  const details = slot.querySelector(WEBSITE_DAILY_DETAILS);
  if (details) details.open = Boolean(lease.websiteDailyOpen);
}

function wire(root) {
  const lease = captureStudio();
  const on = (selector, event, action) => root.querySelectorAll(selector).forEach(node => node.addEventListener(event, (...args) => { if (studioCurrent(lease)) return action(...args); }));
  on(".cs-site-details", "toggle", ({ currentTarget }) => { lease.websitePanelOpen = currentTarget.open; });
  on("[data-cs-website-activity-slot]", "click", event => {
    const button = event.target.closest(WEBSITE_ACTIVITY_CONTROL);
    const selected = button?.dataset.csWebsiteActivityMetric;
    if (!WEBSITE_ACTIVITY_METRICS.has(selected) || button.getAttribute("aria-pressed") === "true") return;
    const slot = event.currentTarget;
    lease.websitePanelOpen = Boolean(root.querySelector(".cs-site-details")?.open);
    lease.websiteDailyOpen = Boolean(slot.querySelector(WEBSITE_DAILY_DETAILS)?.open);
    lease.websiteMetric = selected;
    paintWebsiteActivity(slot, lease);
    setTimeout(() => {
      const live = studioCurrent(lease) && root.isConnected;
      const target = live && root.querySelector("[data-cs-website-activity-slot]")
        ?.querySelector(websiteMetricSelector(selected));
      target?.focus({ preventScroll: true });
    }, 0);
  });
  on("[data-cs-operation]", "click", ({ currentTarget }) => {
    const operation = STUDIO_OPERATIONS.find(({ id }) => id === currentTarget.dataset.csOperation);
    if (!operation) return;
    if (operation.route) studioOpts.openWorkspace?.(operation.route);
    else studioOpts.onOpenAccounting?.(operation.id);
  });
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
  on("[data-cs-scan-folder]", "click", () => void refreshLocalLibrary());
  on("[data-cs-refresh]", "click", async ({ currentTarget }) => {
    const restoreFocus = currentTarget === root.ownerDocument?.activeElement;
    void lease.growth?.refresh();
    await Promise.all([
      loadStudio(true), loadPriorities(true, lease), lease.schedule?.refresh({ force: true }),
      lease.jobFinance?.refresh(), lease.billingActivity?.refresh(), lease.projectOutcomes?.refresh(),
    ]);
    if (restoreFocus && studioCurrent(lease) && root.ownerDocument.activeElement === root.ownerDocument.body) {
      root.querySelector("[data-cs-refresh]")?.focus({ preventScroll: true });
    }
  });
  on("[data-cs-studio-tools]", "toggle", ({ currentTarget }) => { studioState.toolsOpen = currentTarget.open; });
  on("[data-cs-studio-more]", "toggle", ({ currentTarget }) => { studioState.moreOpen = currentTarget.open; });
  on("[data-cs-new-campaign]", "click", () => {
    studioState.showCampaignForm = !studioState.showCampaignForm;
    studioState.moreOpen = true;
    studioState.toolsOpen = true;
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
  on("[data-cs-campaign-template]", "change", ({ currentTarget }) => {
    const form = currentTarget.closest("[data-cs-campaign-form]");
    const field = form?.querySelector("[data-cs-campaign-buyer-contact-field]");
    const select = form?.querySelector("[data-cs-campaign-buyer-contact-select]");
    const isBuyerOutreach = isBuyerOutreachTemplate(currentTarget.value);
    if (field) field.hidden = !isBuyerOutreach;
    if (select) {
      select.disabled = !isBuyerOutreach || select.dataset.available !== "true";
      select.required = isBuyerOutreach && !select.disabled;
    }
  });
  on("[data-cs-campaign-project-form]", "submit", (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    void updateCampaignProjectLink(event.currentTarget);
  });
  on("[data-cs-campaign-contact-form]", "submit", (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    void updateCampaignContacts(event.currentTarget);
  });
  on("[data-cs-campaign-contact-outcome-form]", "submit", (event) => {
    event.preventDefault();
    if (!event.currentTarget.reportValidity()) return;
    void updateCampaignContactOutcome(event.currentTarget);
  });
  on("[data-cs-check-sent-gmail]", "click", (event) => { void checkSentGmailEvidence(event.currentTarget); });
  on("[data-cs-link-sent-gmail]", "click", (event) => { void linkSentGmailEvidence(event.currentTarget); });
  on("[data-cs-open-campaign-project]", "click", ({ currentTarget }) => {
    const projectId = currentTarget.dataset.csOpenCampaignProject || "";
    const project = productionRecords(studioState.data?.production, lease.workspace)
      ?.find((record) => record.kind === "project" && record.id === projectId);
    if (!project) return notify("Refresh Studio before opening that project link.", lease);
    window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
      detail: { kind: "project", recordId: project.id, tenantId: lease.workspace },
    }));
  });
  on("[data-cs-open-client-work-project]", "click", ({ currentTarget }) => {
    const projectId = currentTarget.dataset.csOpenClientWorkProject || "";
    const project = productionRecords(studioState.data?.production, lease.workspace)
      ?.find((record) => record.kind === "project" && record.id === projectId);
    if (!project) return notify("Refresh Studio before opening that project link.", lease);
    window.dispatchEvent(new CustomEvent("pf:open-studio-priority-record", {
      detail: { kind: "project", recordId: project.id, tenantId: lease.workspace },
    }));
  });
  on("[data-cs-campaign]", "click", (event) => { const button = event.currentTarget;
    if (!button.dataset.csCampaign || !button.dataset.csDeliverable || !button.dataset.csNextStatus) return;
    void updateCampaignDeliverable(button.dataset.csCampaign, button.dataset.csDeliverable, button.dataset.csNextStatus);
  });
  on("[data-cs-copy-campaign]", "click", (event) => { const button = event.currentTarget;
    if (!button.dataset.csCopyCampaign) return;
    const channel = button.closest(".cs-campaign-foot")?.querySelector("[data-cs-link-source]")?.value || "Email";
    void copyCampaignLink(button.dataset.csCopyCampaign, button.dataset.csCampaignName || "Campaign", channel);
  });
  on("[data-cs-publish-campaign]", "click", (event) => {
    const button = event.currentTarget;
    const campaignId = button.dataset.csPublishCampaign || "";
    const campaign = studioState.data?.campaigns?.find((row) => row.id === campaignId && row.provenance === "saved_plan");
    if (!campaign) return notify("Refresh Studio before opening a post for that campaign.");
    try {
      const requestedSource = button.closest(".cs-campaign-foot")?.querySelector("[data-cs-link-source]")?.value || "Email";
      const source = CHICAGOSHOT_CAMPAIGN_LINK_CHANNELS.includes(requestedSource) ? requestedSource : "Email";
      workspaceStorageSetItem("pf.contenthub.openCampaign.v1", campaign.id);
      workspaceStorageSetItem("pf.contenthub.openCampaignSource.v1", source);
      workspaceStorageSetItem("pf.contenthub.openTab.v1", "publish");
      studioOpts.openWorkspace?.("content");
      notify(`${campaign.name}: opening the publisher with its ${source} tracking link selected.`);
    } catch (error) {
      notify(error?.message || "The linked publisher could not be opened.");
    }
  });
  on("[data-cs-open-publishing]", "click", () => studioOpts.onOpenScheduling?.());
  on("[data-cs-refresh-metricool]", "click", () => void refreshMetricoolPostStatus());
  on("[data-cs-open-social]", "click", () => studioOpts.openWorkspace?.("business-social"));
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
  const lease = studioLease;
  const growth = lease.growth?.root;
  const focused = studioRoot.ownerDocument?.activeElement;
  const focusedOperation = focused?.dataset?.csOperation;
  const focusedWebsiteMetric = focused?.dataset?.csWebsiteActivityMetric;
  const websitePanel = studioRoot.querySelector(".cs-site-details");
  if (websitePanel) lease.websitePanelOpen = websitePanel.open;
  const websiteDetails = studioRoot.querySelector(WEBSITE_DAILY_DETAILS);
  const focusedWebsiteDaily = focused === websiteDetails?.querySelector("summary");
  if (websiteDetails) lease.websiteDailyOpen = websiteDetails.open;
  const campaignFocusExists = lease.focusCampaignId && studioState.data?.campaigns?.some(campaign => campaign?.id === lease.focusCampaignId);
  if (campaignFocusExists) studioState.toolsOpen = true;
  else if (lease.focusCampaignId && studioState.status === "ready") lease.focusCampaignId = "";
  studioRoot.innerHTML = renderDashboard(studioState.data || {});
  const nextWebsitePanel = studioRoot.querySelector(".cs-site-details");
  if (nextWebsitePanel) nextWebsitePanel.open = Boolean(lease.websitePanelOpen);
  if (lease.focusCampaignId) {
    const campaignCard = Array.from(studioRoot.querySelectorAll("[data-cs-campaign-card]"))
      .find(card => card.dataset.csCampaignCard === lease.focusCampaignId);
    if (campaignCard) {
      lease.focusCampaignId = "";
      campaignCard.scrollIntoView({ behavior: "smooth", block: "center" });
      const heading = campaignCard.querySelector("h4");
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
    }
  }
  const activitySlot = studioRoot.querySelector("[data-cs-website-activity-slot]");
  if (activitySlot) {
    paintWebsiteActivity(activitySlot, lease);
    if (WEBSITE_ACTIVITY_METRICS.has(focusedWebsiteMetric)) {
      activitySlot.querySelector(websiteMetricSelector(focusedWebsiteMetric))?.focus({ preventScroll: true });
    } else if (focusedWebsiteDaily) {
      activitySlot.querySelector(WEBSITE_DAILY_DETAILS + " > summary")?.focus({ preventScroll: true });
    }
  }
  const prioritiesSlot = studioRoot.querySelector("[data-cs-priorities-slot]");
  if (prioritiesSlot && lease.prioritiesRoot) {
    prioritiesSlot.replaceWith(lease.prioritiesRoot);
    if (focused && lease.prioritiesRoot.contains(focused)) focused.focus({ preventScroll: true });
  } else if (prioritiesSlot && lease.workspace === TENANT_ID && lease.token) {
    mountPriorities(prioritiesSlot, lease);
  }

  const scheduleSlot = studioRoot.querySelector("[data-cs-schedule-slot]");
  if (scheduleSlot && lease.scheduleRoot) {
    scheduleSlot.replaceWith(lease.scheduleRoot);
    if (focused && lease.scheduleRoot.contains(focused)) focused.focus({ preventScroll: true });
  } else if (scheduleSlot && lease.workspace === TENANT_ID && canManageActiveOrg()) {
    mountStudioSchedule(scheduleSlot, lease);
  } else {
    scheduleSlot?.remove();
  }

  const mayViewBilling = lease.workspace === TENANT_ID && lease.token && canManageActiveOrg();
  const projectOutcomesSlot = studioRoot.querySelector("[data-cs-project-outcomes-slot]");
  if (projectOutcomesSlot && mayViewBilling) {
    if (lease.projectOutcomesRoot) {
      projectOutcomesSlot.replaceWith(lease.projectOutcomesRoot);
      if (focused && lease.projectOutcomesRoot.contains(focused)) focused.focus({ preventScroll: true });
    } else mountProjectOutcomes(projectOutcomesSlot, lease);
  } else {
    lease.projectOutcomes?.destroy();
    lease.projectOutcomes = null;
    lease.projectOutcomesRoot = null;
    projectOutcomesSlot?.remove();
  }

  const billingSlot = studioRoot.querySelector("[data-cs-billing-activity-slot]");
  if (billingSlot && mayViewBilling) {
    if (lease.billingActivityRoot) {
      billingSlot.replaceWith(lease.billingActivityRoot);
      if (focused && lease.billingActivityRoot.contains(focused)) focused.focus({ preventScroll: true });
    } else mountBillingActivity(billingSlot, lease);
  } else {
    lease.billingActivity?.destroy();
    lease.billingActivity = null;
    lease.billingActivityRoot = null;
    billingSlot?.remove();
  }

  const jobFinanceSlot = studioRoot.querySelector("[data-cs-job-finance-slot]");
  if (jobFinanceSlot && mayViewBilling) {
    if (lease.jobFinanceRoot) {
      jobFinanceSlot.replaceWith(lease.jobFinanceRoot);
      if (focused && lease.jobFinanceRoot.contains(focused)) focused.focus({ preventScroll: true });
    } else {
      mountJobFinance(jobFinanceSlot, lease);
    }
  } else {
    lease.jobFinance?.destroy();
    lease.jobFinance = null;
    lease.jobFinanceRoot = null;
    jobFinanceSlot?.remove();
  }

  const slot = studioRoot.querySelector("[data-cs-studio-analytics]");
  if (slot && growth) {
    slot.replaceWith(growth);
    if (focused && growth.contains(focused)) focused.focus({ preventScroll: true });
  } else if (slot && lease.workspace === TENANT_ID) {
    lease.growth = mountChicagoShotsDashboard(slot, {
      getTenant: currentWs, getToken: () => session.token?.() || "",
      getSessionId: () => session.get?.()?.sessionId || "", getIdentity: studioIdentity,
      isActive: () => studioCurrent(lease),
    });
  }
  wire(studioRoot);
  if (focusedOperation) {
    [...studioRoot.querySelectorAll("[data-cs-operation]")].find(button => button.dataset.csOperation === focusedOperation)?.focus({ preventScroll: true });
  }
}

export function renderChicagoShotsStudio(root, opts = {}) {
  const lease = beginStudioLease(root, opts);
  if (studioState.status === "loading" && studioState.workspace === currentWs()) rerender();
  void loadStudio(true);
  void loadPriorities(false, lease);
}
