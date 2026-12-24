import { readChicagoShotsMetricoolPerformance } from "./chicagoshots-metricool-performance.js?v=phantom-live-20261224-444";
import { chicagoShotsMetricoolPostSnapshot } from "./chicagoshots-social-attribution.js?v=phantom-live-20261224-444";
import { metricoolVideoValue } from "./metricool-video-library.js?v=phantom-live-20261224-444";

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const campaignIdPattern = /^[a-z0-9][a-z0-9-]{0,119}$/iu;
const networks = new Set(["instagram", "facebook", "youtube", "tiktok"]);
const publicationStatuses = new Set(["PUBLISHED", "PUBLISHING", "PENDING", "AWAITING_CONFIRMATION", "ERROR", "DRAFT"]);
const targetStates = new Set(["pending", "claimed", "scheduled", "attention"]);
const postHosts = Object.freeze({
  instagram: ["instagram.com", "instagr.am"], facebook: ["facebook.com", "fb.watch"],
  youtube: ["youtube.com", "youtu.be"], tiktok: ["tiktok.com"],
});
const esc = value => String(value ?? "").replace(/[&<>"']/gu, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
})[character]);
const count = value => Number.isSafeInteger(value) && value >= 0;

function safePostUrl(value, network) {
  if (typeof value !== "string" || value.length > 2048 || !postHosts[network]) return false;
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash &&
      postHosts[network].some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch { return false; }
}

function checkedCampaigns(payload, tenant, projectId) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenant || payload.project_id !== projectId ||
      payload.client_contact_id !== null && (typeof payload.client_contact_id !== "string" || !uuidPattern.test(payload.client_contact_id)) ||
      !Array.isArray(payload.campaigns) || payload.campaigns.length > 100 ||
      !Array.isArray(payload.linkConflicts) || payload.linkConflicts.length > 100 ||
      !payload.inquiryEvidence || !count(payload.inquiryEvidence.scanned) || payload.inquiryEvidence.scanned > 200 ||
      payload.inquiryEvidence.limit !== 200 || payload.inquiryEvidence.mayBePartial !== (payload.inquiryEvidence.scanned === 200)) {
    throw new Error("Campaign links could not be verified.");
  }
  const ids = new Set();
  const campaigns = payload.campaigns.map(row => {
    const evidence = row?.evidence;
    if (!row || typeof row.id !== "string" || !campaignIdPattern.test(row.id) || ids.has(row.id) ||
        row.projectId !== undefined && row.projectId !== null && !uuidPattern.test(row.projectId) ||
        typeof row.name !== "string" || !row.name.trim() || row.name.length > 120 ||
        typeof row.dateLabel !== "string" || row.dateLabel.length > 80 ||
        !Array.isArray(row.channels) || row.channels.length > 8 || row.channels.some(channel => typeof channel !== "string" || channel.length > 40) ||
        !row.deliverables || !count(row.deliverables.total) || !count(row.deliverables.inProgress) ||
        !count(row.deliverables.readyForReview) || !count(row.deliverables.finished) ||
        !evidence || !count(evidence.mediaAssets) || !count(evidence.recentAttributedInquiries) ||
        !count(evidence.publicationRecords) || !count(evidence.verifiedPublications) ||
        !count(evidence.scheduledPublications) || !count(evidence.attentionPublications) ||
        !count(evidence.inProgressPublications) || typeof row.updatedAt !== "string" || !Number.isFinite(Date.parse(row.updatedAt))) {
      throw new Error("Campaign links could not be verified.");
    }
    ids.add(row.id);
    return row;
  });
  const conflictIds = new Set();
  const linkConflicts = payload.linkConflicts.map(row => {
    if (!row || typeof row.id !== "string" || !campaignIdPattern.test(row.id) || ids.has(row.id) || conflictIds.has(row.id) ||
        typeof row.name !== "string" || !row.name.trim() || row.name.length > 120 ||
        !Number.isSafeInteger(row.candidateProjectCount) || row.candidateProjectCount < 2 || row.candidateProjectCount > 100) {
      throw new Error("Campaign links could not be verified.");
    }
    conflictIds.add(row.id);
    return row;
  });
  return { campaigns, linkConflicts, clientContactId: payload.client_contact_id, inquiryEvidence: payload.inquiryEvidence };
}

function checkedMetricool(payload, tenant) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenant ||
      !payload.connection || !["authorizing", "disconnected", "attention", "authorized", "ready"].includes(payload.connection.state) ||
      !Array.isArray(payload.submissions) || payload.submissions.length > 200) throw new Error("Metricool status could not be verified.");
  const byCampaign = new Map(), byProjectCampaign = new Map();
  for (const submission of payload.submissions) {
    if (!submission || typeof submission.campaignId !== "string" || submission.campaignId.length > 180 ||
        submission.projectId !== undefined && submission.projectId !== null && (typeof submission.projectId !== "string" || !uuidPattern.test(submission.projectId)) ||
        submission.clientContactId !== undefined && submission.clientContactId !== null && (typeof submission.clientContactId !== "string" || !uuidPattern.test(submission.clientContactId)) ||
        !Array.isArray(submission.targets) || submission.targets.length > 4) throw new Error("Metricool status could not be verified.");
    const projectId = submission.projectId || null;
    const map = projectId ? byProjectCampaign : byCampaign;
    const key = projectId ? `${projectId}\u0000${submission.campaignId}` : submission.campaignId;
    let tally = map.get(key);
    if (!tally) {
      tally = { verifiedLive: 0, verifiedPosts: [], scheduled: 0, attention: 0, inProgress: 0, lastObservedAt: "" };
      map.set(key, tally);
    }
    for (const target of submission.targets) {
      if (!target || !networks.has(target.network) || !targetStates.has(target.state)) throw new Error("Metricool status could not be verified.");
      const publication = target.publication;
      if (publication !== undefined && (!publication || !publicationStatuses.has(publication.status) ||
          typeof publication.observedAt !== "string" || !Number.isFinite(Date.parse(publication.observedAt)) ||
          publication.publicUrl !== undefined && !safePostUrl(publication.publicUrl, target.network))) throw new Error("Metricool status could not be verified.");
      if (publication?.status === "PUBLISHED" && publication.publicUrl) {
        tally.verifiedLive++;
        tally.verifiedPosts.push({ network: target.network, publicUrl: publication.publicUrl,
          target: { network: target.network, publication: { status: "PUBLISHED", publicUrl: publication.publicUrl } } });
      }
      else if (target.state === "scheduled") tally.scheduled++;
      else if (target.state === "attention") tally.attention++;
      else tally.inProgress++;
      if (publication?.observedAt && (!tally.lastObservedAt || publication.observedAt > tally.lastObservedAt)) tally.lastObservedAt = publication.observedAt;
    }
  }
  return { connectionState: payload.connection.state, byCampaign, byProjectCampaign, submissions: payload.submissions };
}

export function renderProjectCampaigns(root, { tenant, projectId, headers, isActive, onOpenStudio,
  getTenant = () => tenant, getToken, getSessionId, getIdentity }) {
  let state = "loading", campaigns = null, linkConflicts = [], linkedClientContactId = null, inquiryEvidence = null;
  let metricoolState = "loading", metricool = null, metricoolPerformance = null, metricoolPerformanceState = "loading", disposed = false;
  let projectMetricoolSubmissions = [];
  let campaignRequest = null, metricoolRequest = null;
  const metricoolClients = new Set();
  const current = () => !disposed && root.isConnected && isActive();
  if (!uuidPattern.test(projectId)) throw new Error("Choose a saved ChicagoShots project.");
  root.dataset.projectCampaigns = projectId;
  root.addEventListener("click", act);

  function paint() {
    if (!current()) return;
    const focusedElement = root.ownerDocument.activeElement;
    const restoreFocus = focusedElement?.matches("[data-project-campaigns-refresh], [data-project-campaigns-open-studio]") && root.contains(focusedElement);
    const focusedCampaignId = focusedElement?.dataset?.projectCampaignsOpenStudio || "";
    root.setAttribute("aria-busy", String(state === "loading" || metricoolState === "loading" || metricoolPerformanceState === "loading"));
    root.innerHTML = `<header class="project-finance-header"><h3 id="project-campaigns-title">Campaigns & channels</h3><button type="button" class="business-button" data-project-campaigns-refresh aria-disabled="${state === "loading" || metricoolState === "loading"}">${state === "error" || state === "denied" || metricoolState === "error" ? "Try again" : "Refresh"}</button></header>
      <p class="project-finance-item-meta" data-project-campaigns-status role="${state === "error" || state === "denied" ? "alert" : "status"}">${state === "loading" ? "Checking linked campaigns…" : state === "error" ? "Campaign links could not be verified. Try again." : state === "denied" ? "Current workspace access is required to view campaign links." : campaigns.length ? `${campaigns.length} saved campaign${campaigns.length === 1 ? "" : "s"} linked to this project.` : linkConflicts.length ? "No campaign links could be verified for this project yet." : "No saved campaigns are linked to this project yet."}</p>
      ${state === "ready" && linkConflicts.length ? `<section class="project-finance-evidence project-campaign-link-warning" aria-label="Campaign link review"><strong>Campaigns needing a project link</strong><p class="project-finance-item-meta">Evidence for these campaigns spans multiple projects. They are left out of this project’s results to prevent double attribution.</p>${linkConflicts.map(campaign => `<article class="project-campaign-link-conflict"><strong>${esc(campaign.name)}</strong><p class="project-finance-item-meta">Evidence appears in ${esc(campaign.candidateProjectCount)} projects. Choose the right project in Studio.</p>${typeof onOpenStudio === "function" ? `<button type="button" class="business-button" data-project-campaigns-open-studio="${esc(campaign.id)}" aria-label="Review ${esc(campaign.name)} in Studio">Review project link</button>` : ""}</article>`).join("")}</section>` : ""}
      ${state === "ready" && campaigns.length ? `<div class="project-campaign-list">${campaigns.map(campaign => {
        const { total, inProgress, readyForReview, finished } = campaign.deliverables;
        const progress = [total ? `${total} tasks` : "No tasks", inProgress ? `${inProgress} in progress` : "", readyForReview ? `${readyForReview} ready for review` : "", finished ? `${finished} approved or published` : ""].filter(Boolean).join(" · ");
        const evidence = campaign.evidence;
        const inquiryLabel = inquiryEvidence.mayBePartial ? `${evidence.recentAttributedInquiries} tagged in newest ${inquiryEvidence.limit} inquiry records` : `${evidence.recentAttributedInquiries} tagged inquiries`;
        const publication = [`${evidence.publicationRecords} saved publication record${evidence.publicationRecords === 1 ? "" : "s"}`, `${evidence.verifiedPublications} reported published`, `${evidence.scheduledPublications} scheduled`, `${evidence.attentionPublications} needing attention`].join(" · ");
        const clientLinkMismatch = projectMetricoolSubmissions.some(submission => submission.campaignId === campaign.id
          && (submission.clientContactId || null) !== linkedClientContactId);
        const directMetricool = metricoolState === "ready" ? metricool.byProjectCampaign.get(`${projectId}\u0000${campaign.id}`) : null;
        const legacyMetricool = metricoolState === "ready" && (campaign.projectId === projectId || campaign.projectId === undefined)
          ? metricool.byCampaign.get(campaign.id) : null;
        const mergedPosts = [...(directMetricool?.verifiedPosts || []), ...(legacyMetricool?.verifiedPosts || [])];
        const uniquePosts = mergedPosts.filter((post, index, rows) => rows.findIndex(item => item.network === post.network && item.publicUrl === post.publicUrl) === index);
        const metricoolSources = [directMetricool, legacyMetricool].filter(Boolean);
        const projectMetricool = metricoolSources.length ? {
          verifiedLive: uniquePosts.length,
          verifiedPosts: uniquePosts,
          scheduled: metricoolSources.reduce((sum, value) => sum + value.scheduled, 0),
          attention: metricoolSources.reduce((sum, value) => sum + value.attention, 0),
          inProgress: metricoolSources.reduce((sum, value) => sum + value.inProgress, 0),
          lastObservedAt: metricoolSources.map(value => value.lastObservedAt).sort().at(-1) || "",
        } : null;
        const postEvidence = (projectMetricool?.verifiedPosts || []).slice(0, 12).map(post => ({
          ...post,
          snapshot: metricoolPerformance?.reports ? chicagoShotsMetricoolPostSnapshot(post.target, metricoolPerformance.reports, Date.now()) : null,
        }));
        const matchedPostCount = postEvidence.filter(post => post.snapshot).length;
        const metricoolMarkup = metricoolState === "loading" ? "Checking Metricool status…" : metricoolState === "error" ? "Metricool status unavailable" : metricool.connectionState === "disconnected" ? "Metricool not connected" : metricool.connectionState === "authorizing" || metricool.connectionState === "authorized" ? "Metricool setup incomplete" : (() => {
          const result = projectMetricool;
          if (!result) return "No Metricool posts saved for this campaign";
          const checked = result.lastObservedAt ? ` · last checked ${new Date(result.lastObservedAt).toLocaleString()}` : " · not checked yet";
          const connection = metricool.connectionState === "ready" ? "" : ` · connection ${metricool.connectionState}`;
          const performance = result.verifiedLive ? metricoolPerformanceState === "loading" ? " · checking exact post metrics" :
            metricoolPerformanceState === "error" ? " · post metrics unavailable" : ` · fresh post metrics ${matchedPostCount}/${postEvidence.length}` : "";
          return `${result.verifiedLive} provider-confirmed live · ${result.scheduled} scheduled · ${result.attention} attention · ${result.inProgress} in progress${checked}${connection}${performance}`;
        })();
        const postLinks = postEvidence.length ? `<nav class="project-campaign-social-links" aria-label="Verified Metricool posts">${postEvidence.map(post => {
          const metrics = post.snapshot?.metrics?.slice(0, 6) || [];
          const observed = post.snapshot?.observedAt ? ` · observed ${new Date(post.snapshot.observedAt).toLocaleString()}` : "";
          return `<div><a href="${esc(post.publicUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(post.network)} post ↗</a>${metrics.length ? `<small>${metrics.map(metric => `Metricool ${esc(metric.label)}: ${esc(metricoolVideoValue(metric))}`).join(" · ")}${esc(observed)}</small>` : ""}</div>`;
        }).join("")}</nav>` : "";
        const openCampaign = typeof onOpenStudio === "function"
          ? `<button type="button" class="business-button" data-project-campaigns-open-studio="${esc(campaign.id)}" aria-label="Open ${esc(campaign.name)} in Studio">Open this campaign in Studio</button>`
          : "";
        return `<article class="project-finance-evidence project-campaign-row"><div class="project-finance-item-heading"><strong>${esc(campaign.name)}</strong><span>${esc(campaign.dateLabel || "Timing open")}</span></div><p class="project-finance-item-meta">${esc(progress)}</p><p class="project-finance-item-meta">${esc(evidence.mediaAssets)} saved media assets · ${esc(inquiryLabel)} · ${esc(publication)}</p>${campaign.channels.length ? `<p class="project-finance-item-meta">Planned channels: ${campaign.channels.map(esc).join(" · ")}</p>` : ""}${clientLinkMismatch ? '<p class="project-finance-item-meta" data-project-campaign-client-link-conflict>Metricool history has a different or missing CRM client link from this project’s current client. Keep the saved history in mind before counting it for the current client.</p>' : ""}<p class="project-finance-item-meta">Metricool: ${esc(metricoolMarkup)}</p>${postLinks}${openCampaign}</article>`;
      }).join("")}</div>` : ""}
      <div class="project-finance-actions">${typeof onOpenStudio === "function" ? '<button type="button" class="business-button" data-project-campaigns-open-studio>Open Studio campaigns</button>' : ""}</div>`;
    if (restoreFocus) {
      const campaignButton = focusedCampaignId && Array.from(root.querySelectorAll("[data-project-campaigns-open-studio]"))
        .find(button => button.dataset.projectCampaignsOpenStudio === focusedCampaignId);
      const target = campaignButton || (focusedElement.matches("[data-project-campaigns-open-studio]")
        ? root.querySelector(".project-finance-actions [data-project-campaigns-open-studio]")
        : root.querySelector("[data-project-campaigns-refresh]"));
      target?.focus({ preventScroll: true });
    }
  }

  async function loadCampaigns(controller) {
    const owns = () => current() && campaignRequest === controller && !controller.signal.aborted;
    try {
      const response = await fetch(`/api/business-workspaces/chicagoshots/projects/${encodeURIComponent(projectId)}/campaigns`, {
        headers: headers(), cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!owns()) return;
      if (response.status === 401 || response.status === 403) { state = "denied"; return; }
      if (!response.ok) throw new Error("Campaign links could not be verified.");
      const data = checkedCampaigns(await response.json(), tenant, projectId);
      if (!owns()) return;
      campaigns = data.campaigns; linkConflicts = data.linkConflicts; linkedClientContactId = data.clientContactId;
      inquiryEvidence = data.inquiryEvidence; state = "ready";
    } catch { if (owns()) state = "error"; }
    finally { if (owns()) { campaignRequest = null; paint(); } }
  }

  async function loadMetricool(controller, campaignLoad) {
    const owns = () => current() && metricoolRequest === controller && !controller.signal.aborted;
    try {
      const response = await fetch("/api/business-workspaces/metricool-publisher", {
        headers: headers(), cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!owns()) return;
      if (!response.ok) throw new Error("Metricool status is unavailable.");
      const payload = await response.json();
      if (!owns()) return;
      metricool = checkedMetricool(payload, tenant);
      metricoolState = "ready";
      await campaignLoad;
      if (!owns()) return;
      const campaignsById = new Map((campaigns || []).map(campaign => [campaign.id, campaign]));
      const projectSubmissions = metricool.submissions.filter(submission => {
        const campaign = campaignsById.get(submission.campaignId);
        if (!campaign) return false;
        if (submission.projectId) return submission.projectId === projectId;
        return campaign.projectId === undefined || campaign.projectId === projectId;
      });
      projectMetricoolSubmissions = projectSubmissions;
      metricoolPerformanceState = "loading";
      paint();
      metricoolPerformance = await readChicagoShotsMetricoolPerformance({
        submissions: projectSubmissions,
        getTenant, getToken, getSessionId, getIdentity,
        isActive: () => owns() && current(),
        registerClient: client => metricoolClients.add(client),
        unregisterClient: client => metricoolClients.delete(client),
      });
      if (!owns()) return;
      metricoolPerformanceState = metricoolPerformance ? "ready" : "error";
    } catch { if (owns()) metricoolState = "error"; }
    finally { if (owns()) { if (metricoolState === "error") metricoolPerformanceState = "error"; metricoolRequest = null; paint(); } }
  }

  function refresh() {
    if (!current()) return;
    campaignRequest?.abort(); metricoolRequest?.abort();
    for (const client of metricoolClients) client.destroy(); metricoolClients.clear();
    const campaignsController = new AbortController(), metricoolController = new AbortController();
    campaignRequest = campaignsController; metricoolRequest = metricoolController;
    state = "loading"; campaigns = null; inquiryEvidence = null;
    linkConflicts = []; linkedClientContactId = null; projectMetricoolSubmissions = [];
    metricoolState = "loading"; metricool = null; metricoolPerformance = null; metricoolPerformanceState = "loading"; paint();
    const campaignLoad = loadCampaigns(campaignsController);
    void loadMetricool(metricoolController, campaignLoad);
  }

  function act(event) {
    if (!current()) return;
    if (event.target.closest("[data-project-campaigns-refresh]")) { refresh(); return; }
    const openStudio = event.target.closest("[data-project-campaigns-open-studio]");
    if (openStudio) { onOpenStudio?.(openStudio.dataset.projectCampaignsOpenStudio || ""); return; }
  }

  const controller = {
    refresh,
    destroy() {
      if (disposed) return; disposed = true;
      campaignRequest?.abort(); metricoolRequest?.abort(); campaignRequest = null; metricoolRequest = null;
      for (const client of metricoolClients) client.destroy(); metricoolClients.clear();
      root.removeEventListener("click", act); root.replaceChildren(); delete root.dataset.projectCampaigns;
    },
  };
  paint(); refresh();
  return controller;
}
