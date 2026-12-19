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
      !Array.isArray(payload.campaigns) || payload.campaigns.length > 100 ||
      !payload.inquiryEvidence || !count(payload.inquiryEvidence.scanned) || payload.inquiryEvidence.scanned > 200 ||
      payload.inquiryEvidence.limit !== 200 || payload.inquiryEvidence.mayBePartial !== (payload.inquiryEvidence.scanned === 200)) {
    throw new Error("Campaign links could not be verified.");
  }
  const ids = new Set();
  const campaigns = payload.campaigns.map(row => {
    const evidence = row?.evidence;
    if (!row || typeof row.id !== "string" || !campaignIdPattern.test(row.id) || ids.has(row.id) ||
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
  return { campaigns, inquiryEvidence: payload.inquiryEvidence };
}

function checkedMetricool(payload, tenant) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenant ||
      !payload.connection || !["authorizing", "disconnected", "attention", "authorized", "ready"].includes(payload.connection.state) ||
      !Array.isArray(payload.submissions) || payload.submissions.length > 200) throw new Error("Metricool status could not be verified.");
  const byCampaign = new Map();
  for (const submission of payload.submissions) {
    if (!submission || typeof submission.campaignId !== "string" || submission.campaignId.length > 180 ||
        !Array.isArray(submission.targets) || submission.targets.length > 4) throw new Error("Metricool status could not be verified.");
    let tally = byCampaign.get(submission.campaignId);
    if (!tally) {
      tally = { verifiedLive: 0, verifiedPosts: [], scheduled: 0, attention: 0, inProgress: 0, lastObservedAt: "" };
      byCampaign.set(submission.campaignId, tally);
    }
    for (const target of submission.targets) {
      if (!target || !networks.has(target.network) || !targetStates.has(target.state)) throw new Error("Metricool status could not be verified.");
      const publication = target.publication;
      if (publication !== undefined && (!publication || !publicationStatuses.has(publication.status) ||
          typeof publication.observedAt !== "string" || !Number.isFinite(Date.parse(publication.observedAt)) ||
          publication.publicUrl !== undefined && !safePostUrl(publication.publicUrl, target.network))) throw new Error("Metricool status could not be verified.");
      if (publication?.status === "PUBLISHED" && publication.publicUrl) {
        tally.verifiedLive++;
        if (tally.verifiedPosts.length < 12) tally.verifiedPosts.push({ network: target.network, publicUrl: publication.publicUrl });
      }
      else if (target.state === "scheduled") tally.scheduled++;
      else if (target.state === "attention") tally.attention++;
      else tally.inProgress++;
      if (publication?.observedAt && (!tally.lastObservedAt || publication.observedAt > tally.lastObservedAt)) tally.lastObservedAt = publication.observedAt;
    }
  }
  return { connectionState: payload.connection.state, byCampaign };
}

export function renderProjectCampaigns(root, { tenant, projectId, headers, isActive, onOpenStudio }) {
  let state = "loading", campaigns = null, inquiryEvidence = null;
  let metricoolState = "loading", metricool = null, disposed = false;
  let campaignRequest = null, metricoolRequest = null;
  const current = () => !disposed && root.isConnected && isActive();
  if (!uuidPattern.test(projectId)) throw new Error("Choose a saved ChicagoShots project.");
  root.dataset.projectCampaigns = projectId;
  root.addEventListener("click", act);

  function paint() {
    if (!current()) return;
    const restoreFocus = root.ownerDocument.activeElement?.matches("[data-project-campaigns-refresh], [data-project-campaigns-open-studio]") && root.contains(root.ownerDocument.activeElement);
    root.setAttribute("aria-busy", String(state === "loading" || metricoolState === "loading"));
    root.innerHTML = `<header class="project-finance-header"><h3 id="project-campaigns-title">Campaigns & channels</h3><button type="button" class="business-button" data-project-campaigns-refresh aria-disabled="${state === "loading" || metricoolState === "loading"}">${state === "error" || state === "denied" || metricoolState === "error" ? "Try again" : "Refresh"}</button></header>
      <p class="project-finance-item-meta" data-project-campaigns-status role="${state === "error" || state === "denied" ? "alert" : "status"}">${state === "loading" ? "Checking linked campaigns…" : state === "error" ? "Campaign links could not be verified. Try again." : state === "denied" ? "Current workspace access is required to view campaign links." : campaigns.length ? `${campaigns.length} saved campaign${campaigns.length === 1 ? "" : "s"} linked to this project.` : "No saved campaigns are linked to this project yet."}</p>
      ${state === "ready" && campaigns.length ? `<div class="project-campaign-list">${campaigns.map(campaign => {
        const { total, inProgress, readyForReview, finished } = campaign.deliverables;
        const progress = [total ? `${total} tasks` : "No tasks", inProgress ? `${inProgress} in progress` : "", readyForReview ? `${readyForReview} ready for review` : "", finished ? `${finished} approved or published` : ""].filter(Boolean).join(" · ");
        const evidence = campaign.evidence;
        const inquiryLabel = inquiryEvidence.mayBePartial ? `${evidence.recentAttributedInquiries} tagged in newest ${inquiryEvidence.limit} inquiry records` : `${evidence.recentAttributedInquiries} tagged inquiries`;
        const publication = [`${evidence.publicationRecords} saved publication record${evidence.publicationRecords === 1 ? "" : "s"}`, `${evidence.verifiedPublications} reported published`, `${evidence.scheduledPublications} scheduled`, `${evidence.attentionPublications} needing attention`].join(" · ");
        const metricoolMarkup = metricoolState === "loading" ? "Checking Metricool status…" : metricoolState === "error" ? "Metricool status unavailable" : metricool.connectionState === "disconnected" ? "Metricool not connected" : metricool.connectionState === "authorizing" || metricool.connectionState === "authorized" ? "Metricool setup incomplete" : (() => {
          const result = metricool.byCampaign.get(campaign.id);
          if (!result) return "No Metricool posts saved for this campaign";
          const checked = result.lastObservedAt ? ` · last checked ${new Date(result.lastObservedAt).toLocaleString()}` : " · not checked yet";
          const connection = metricool.connectionState === "ready" ? "" : ` · connection ${metricool.connectionState}`;
          return `${result.verifiedLive} provider-confirmed live · ${result.scheduled} scheduled · ${result.attention} attention · ${result.inProgress} in progress${checked}${connection}`;
        })();
        const links = metricoolState === "ready" ? metricool.byCampaign.get(campaign.id)?.verifiedPosts || [] : [];
        const postLinks = links.length ? `<nav class="project-campaign-social-links" aria-label="Verified Metricool posts">${links.map(post => `<a href="${esc(post.publicUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(post.network)} post ↗</a>`).join("")}</nav>` : "";
        return `<article class="project-finance-evidence project-campaign-row"><div class="project-finance-item-heading"><strong>${esc(campaign.name)}</strong><span>${esc(campaign.dateLabel || "Timing open")}</span></div><p class="project-finance-item-meta">${esc(progress)}</p><p class="project-finance-item-meta">${esc(evidence.mediaAssets)} saved media assets · ${esc(inquiryLabel)} · ${esc(publication)}</p>${campaign.channels.length ? `<p class="project-finance-item-meta">Planned channels: ${campaign.channels.map(esc).join(" · ")}</p>` : ""}<p class="project-finance-item-meta">Metricool: ${esc(metricoolMarkup)}</p>${postLinks}</article>`;
      }).join("")}</div>` : ""}
      <div class="project-finance-actions">${typeof onOpenStudio === "function" ? '<button type="button" class="business-button" data-project-campaigns-open-studio>Open Studio campaigns</button>' : ""}</div>`;
    if (restoreFocus) root.querySelector("[data-project-campaigns-refresh], [data-project-campaigns-open-studio]")?.focus({ preventScroll: true });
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
      campaigns = data.campaigns; inquiryEvidence = data.inquiryEvidence; state = "ready";
    } catch { if (owns()) state = "error"; }
    finally { if (owns()) { campaignRequest = null; paint(); } }
  }

  async function loadMetricool(controller) {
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
    } catch { if (owns()) metricoolState = "error"; }
    finally { if (owns()) { metricoolRequest = null; paint(); } }
  }

  function refresh() {
    if (!current()) return;
    campaignRequest?.abort(); metricoolRequest?.abort();
    const campaignsController = new AbortController(), metricoolController = new AbortController();
    campaignRequest = campaignsController; metricoolRequest = metricoolController;
    state = "loading"; campaigns = null; inquiryEvidence = null;
    metricoolState = "loading"; metricool = null; paint();
    void loadCampaigns(campaignsController);
    void loadMetricool(metricoolController);
  }

  function act(event) {
    if (!current()) return;
    if (event.target.closest("[data-project-campaigns-refresh]")) { refresh(); return; }
    if (event.target.closest("[data-project-campaigns-open-studio]")) onOpenStudio?.();
  }

  const controller = {
    refresh,
    destroy() {
      if (disposed) return; disposed = true;
      campaignRequest?.abort(); metricoolRequest?.abort(); campaignRequest = null; metricoolRequest = null;
      root.removeEventListener("click", act); root.replaceChildren(); delete root.dataset.projectCampaigns;
    },
  };
  paint(); refresh();
  return controller;
}
