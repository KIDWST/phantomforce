const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const esc = value => String(value ?? "").replace(/[&<>"']/gu, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
})[character]);
function checkedCampaigns(payload, tenant, projectId) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenant || payload.project_id !== projectId || !Array.isArray(payload.campaigns) || payload.campaigns.length > 100) {
    throw new Error("Campaign links could not be verified.");
  }
  const ids = new Set();
  return payload.campaigns.map(row => {
    if (!row || typeof row.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,119}$/iu.test(row.id) || ids.has(row.id) ||
        typeof row.name !== "string" || !row.name.trim() || row.name.length > 120 ||
        typeof row.dateLabel !== "string" || row.dateLabel.length > 80 ||
        !Array.isArray(row.channels) || row.channels.length > 8 || row.channels.some(channel => typeof channel !== "string" || channel.length > 40) ||
        !row.deliverables || !Number.isSafeInteger(row.deliverables.total) || row.deliverables.total < 0 ||
        !Number.isSafeInteger(row.deliverables.inProgress) || row.deliverables.inProgress < 0 ||
        !Number.isSafeInteger(row.deliverables.readyForReview) || row.deliverables.readyForReview < 0 ||
        !Number.isSafeInteger(row.deliverables.finished) || row.deliverables.finished < 0 ||
        typeof row.updatedAt !== "string" || !Number.isFinite(Date.parse(row.updatedAt))) throw new Error("Campaign links could not be verified.");
    ids.add(row.id);
    return row;
  });
}

export function renderProjectCampaigns(root, { tenant, projectId, headers, isActive, onOpenStudio }) {
  let state = "loading", campaigns = null, disposed = false, pending = null;
  const current = () => !disposed && root.isConnected && isActive();
  if (!uuidPattern.test(projectId)) throw new Error("Choose a saved ChicagoShots project.");
  root.dataset.projectCampaigns = projectId;
  root.addEventListener("click", act);

  function paint() {
    if (!current()) return;
    const restoreFocus = root.ownerDocument.activeElement?.matches("[data-project-campaigns-refresh], [data-project-campaigns-open-studio]") && root.contains(root.ownerDocument.activeElement);
    root.setAttribute("aria-busy", String(state === "loading"));
    root.innerHTML = `<header class="project-finance-header"><h3 id="project-campaigns-title">Campaigns & channels</h3><button type="button" class="business-button" data-project-campaigns-refresh aria-disabled="${state === "loading"}">${state === "error" || state === "denied" ? "Try again" : "Refresh"}</button></header>
      <p class="project-finance-item-meta" data-project-campaigns-status role="${state === "error" || state === "denied" ? "alert" : "status"}">${state === "loading" ? "Checking linked campaigns…" : state === "error" ? "Campaign links could not be verified. Try again." : state === "denied" ? "Current workspace access is required to view campaign links." : campaigns.length ? `${campaigns.length} saved campaign${campaigns.length === 1 ? "" : "s"} linked to this project.` : "No saved campaigns are linked to this project yet."}</p>
      ${state === "ready" && campaigns.length ? `<div class="project-campaign-list">${campaigns.map(campaign => {
        const { total, inProgress, readyForReview, finished } = campaign.deliverables;
        const parts = [total ? `${total} tasks` : "No tasks", inProgress ? `${inProgress} in progress` : "", readyForReview ? `${readyForReview} ready for review` : "", finished ? `${finished} approved or published` : ""].filter(Boolean);
        return `<article class="project-finance-evidence project-campaign-row"><div class="project-finance-item-heading"><strong>${esc(campaign.name)}</strong><span>${esc(campaign.dateLabel || "Timing open")}</span></div><p class="project-finance-item-meta">${esc(parts.join(" · "))}</p>${campaign.channels.length ? `<p class="project-finance-item-meta">${campaign.channels.map(esc).join(" · ")}</p>` : ""}</article>`;
      }).join("")}</div>` : ""}
      <div class="project-finance-actions">${typeof onOpenStudio === "function" ? '<button type="button" class="business-button" data-project-campaigns-open-studio>Open Studio campaigns</button>' : ""}</div>`;
    if (restoreFocus) root.querySelector("[data-project-campaigns-refresh], [data-project-campaigns-open-studio]")?.focus({ preventScroll: true });
  }

  async function refresh() {
    if (!current() || pending) return;
    const controller = new AbortController(); pending = controller; state = "loading"; campaigns = null; paint();
    const owns = () => current() && pending === controller && !controller.signal.aborted;
    try {
      const response = await fetch(`/api/business-workspaces/chicagoshots/projects/${encodeURIComponent(projectId)}/campaigns`, {
        headers: headers(), cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!owns()) return;
      if (response.status === 401 || response.status === 403) { state = "denied"; return; }
      if (!response.ok) throw new Error("Campaign links could not be verified.");
      campaigns = checkedCampaigns(await response.json(), tenant, projectId); state = "ready";
    } catch { if (owns()) state = "error"; }
    finally { if (owns()) { pending = null; paint(); } }
  }

  function act(event) {
    if (!current()) return;
    if (event.target.closest("[data-project-campaigns-refresh]")) { void refresh(); return; }
    if (event.target.closest("[data-project-campaigns-open-studio]")) onOpenStudio?.();
  }

  const controller = {
    refresh,
    destroy() { if (disposed) return; disposed = true; pending?.abort(); pending = null; root.removeEventListener("click", act); root.replaceChildren(); delete root.dataset.projectCampaigns; },
  };
  paint(); void refresh();
  return controller;
}
