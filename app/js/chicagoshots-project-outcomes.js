const chicagoShots = "client-chicagoshots";
const metrics = [
  ["projectsStarted", "Projects recorded"],
  ["projectCreationDays", "Days with project records"],
  ["projectsCompleted", "Completed"],
  ["projectsDelivered", "Delivered"],
  ["projectsInvoiced", "Invoiced"],
  ["projectsCollected", "Fully collected"],
];
const metricKeys = [...metrics.map(([key]) => key), "projectsMissingIssueDate"];
const requestSourceLabels = new Map([
  ["/", "Homepage"],
  ["/sports", "Sports"],
  ["/sports/elgin-steelers-playoffs", "Elgin Steelers film"],
  ["/sports/football-coverage", "Football coverage"],
  ["/sports/basketball-coverage", "Basketball coverage"],
  ["/events", "Events"],
  ["/podcasts", "Podcasts"],
  ["/weddings", "Weddings"],
  ["/brands", "Brands"],
  ["/portfolio", "Portfolio"],
  ["/reviews", "Reviews"],
  ["/request", "Quote request"],
  ["landing-unavailable", "Website landing unavailable"],
  ["no-linked-request", "No linked website request"],
]);
const paidCampaignSourceLabels = new Map([
  ["email", "Email"],
  ["instagram", "Instagram"],
  ["tiktok", "TikTok"],
  ["youtube", "YouTube"],
  ["facebook", "Facebook"],
  ["linkedin", "LinkedIn"],
  ["podcast", "Podcast"],
  ["website", "Website"],
  ["other", "Other tracked source"],
  ["unattributed", "Unattributed"],
]);
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const formatCount = new Intl.NumberFormat();
const dayMilliseconds = 86_400_000;

function utcDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

function checkedPaidRequestSources(raw, jobs) {
  if (!(jobs > 0) || !Array.isArray(raw) || raw.length > requestSourceLabels.size) return null;
  const seen = new Set();
  const rows = [];
  let remaining = jobs;
  for (const item of raw) {
    const label = requestSourceLabels.get(item?.source);
    if (!label || seen.has(item.source) || !Number.isSafeInteger(item.jobs) || item.jobs <= 0 || item.jobs > remaining) return null;
    seen.add(item.source);
    rows.push({ label, jobs: item.jobs });
    remaining -= item.jobs;
  }
  return remaining === 0 ? rows : null;
}

export function checkedPaidCampaigns(raw, jobs) {
  if (!Number.isSafeInteger(jobs) || jobs < 0 || !Array.isArray(raw) || raw.length > 100) return null;
  const seen = new Set();
  const rows = [];
  let remaining = jobs;
  for (const item of raw) {
    if (typeof item?.campaignId !== "string" || !item.campaignId || item.campaignId.length > 180 ||
        /[\x00-\x1f\x7f]/u.test(item.campaignId) || typeof item.name !== "string" || !item.name.trim() ||
        item.name.length > 200 || !Number.isSafeInteger(item.jobs) || item.jobs <= 0 || item.jobs > remaining ||
        seen.has(item.campaignId)) return null;
    let amountsByCurrency = null;
    if (item.amountsByCurrency !== undefined && item.amountsByCurrency !== null) {
      if (!Array.isArray(item.amountsByCurrency) || item.amountsByCurrency.length < 1 || item.amountsByCurrency.length > 10) return null;
      const currencies = new Set();
      amountsByCurrency = [];
      for (const total of item.amountsByCurrency) {
        if (typeof total?.currency !== "string" || !/^[A-Z]{3}$/u.test(total.currency) || currencies.has(total.currency) ||
            !Number.isSafeInteger(total.totalMinor) || total.totalMinor <= 0) return null;
        currencies.add(total.currency);
        amountsByCurrency.push({ currency: total.currency, totalMinor: total.totalMinor });
      }
    }
    let paidChannels = null;
    const allowedSources = new Set(["email", "instagram", "tiktok", "youtube", "facebook", "linkedin", "podcast", "website", "other", "unattributed"]);
    if (item.paidChannels !== undefined && item.paidChannels !== null) {
      if (!Array.isArray(item.paidChannels) || item.paidChannels.length < 1 || item.paidChannels.length > 10) return null;
      const channelIds = new Set();
      let channelJobs = 0;
      paidChannels = [];
      for (const channel of item.paidChannels) {
        if (!allowedSources.has(channel?.source) || channelIds.has(channel.source) || !Number.isSafeInteger(channel.jobs) ||
            channel.jobs <= 0 || channel.jobs > item.jobs - channelJobs) return null;
        let channelAmounts = null;
        if (channel.amountsByCurrency !== undefined && channel.amountsByCurrency !== null) {
          if (!Array.isArray(channel.amountsByCurrency) || channel.amountsByCurrency.length < 1 || channel.amountsByCurrency.length > 10) return null;
          const channelCurrencies = new Set();
          channelAmounts = [];
          for (const total of channel.amountsByCurrency) {
            if (typeof total?.currency !== "string" || !/^[A-Z]{3}$/u.test(total.currency) || channelCurrencies.has(total.currency) ||
                !Number.isSafeInteger(total.totalMinor) || total.totalMinor <= 0) return null;
            channelCurrencies.add(total.currency);
            channelAmounts.push({ currency: total.currency, totalMinor: total.totalMinor });
          }
        }
        channelIds.add(channel.source);
        channelJobs += channel.jobs;
        paidChannels.push({ source: channel.source, jobs: channel.jobs, amountsByCurrency: channelAmounts });
      }
      if (channelJobs !== item.jobs) return null;
    }
    let paidPosts = null;
    if (item.paidPosts !== undefined && item.paidPosts !== null) {
      if (!Array.isArray(item.paidPosts) || item.paidPosts.length < 1 || item.paidPosts.length > 100) return null;
      const postIds = new Set();
      let postJobs = 0;
      paidPosts = [];
      for (const post of item.paidPosts) {
        if (!allowedSources.has(post?.source) ||
            !(post.content === null || (typeof post.content === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(post.content))) ||
            postIds.has(JSON.stringify([post.source, post.content])) || !Number.isSafeInteger(post.jobs) ||
            post.jobs <= 0 || post.jobs > item.jobs - postJobs) return null;
        let postAmounts = null;
        if (post.amountsByCurrency !== undefined && post.amountsByCurrency !== null) {
          if (!Array.isArray(post.amountsByCurrency) || post.amountsByCurrency.length < 1 || post.amountsByCurrency.length > 10) return null;
          const postCurrencies = new Set();
          postAmounts = [];
          for (const total of post.amountsByCurrency) {
            if (typeof total?.currency !== "string" || !/^[A-Z]{3}$/u.test(total.currency) || postCurrencies.has(total.currency) ||
                !Number.isSafeInteger(total.totalMinor) || total.totalMinor <= 0) return null;
            postCurrencies.add(total.currency);
            postAmounts.push({ currency: total.currency, totalMinor: total.totalMinor });
          }
        }
        postIds.add(JSON.stringify([post.source, post.content]));
        postJobs += post.jobs;
        paidPosts.push({ source: post.source, content: post.content, jobs: post.jobs, amountsByCurrency: postAmounts });
      }
      if (postJobs !== item.jobs) return null;
    }
    seen.add(item.campaignId);
    rows.push({ campaignId: item.campaignId, name: item.name.trim(), jobs: item.jobs, amountsByCurrency, paidChannels, paidPosts });
    remaining -= item.jobs;
  }
  return rows;
}

function checkedReport(raw, days) {
  const invalid = () => new Error("Saved project outcomes are unavailable.");
  if (raw?.ok !== true || raw.tenant_id !== chicagoShots || raw.days !== days) throw invalid();
  const from = utcDay(raw.from);
  const to = utcDay(raw.to);
  if (!from || !to || to - from !== (days - 1) * dayMilliseconds) throw invalid();

  const counts = {};
  for (const key of metricKeys) {
    const value = raw[key];
    if (value !== null && (!Number.isSafeInteger(value) || value < 0 ||
        raw.projectsStarted === null || value > raw.projectsStarted)) throw invalid();
    counts[key] = value;
  }
  const { projectsStarted, projectCreationDays, projectsInvoiced, projectsCollected } = counts;
  if ((projectsStarted === null) !== (projectCreationDays === null) ||
      projectCreationDays > days || (projectsStarted > 0 && projectCreationDays === 0) ||
      (projectsCollected !== null && (projectsInvoiced === null || projectsCollected > projectsInvoiced))) throw invalid();

  const paid = raw.paidWork;
  const validCount = count => Number.isSafeInteger(count) && count >= 0;
  const paidWork = paid && validCount(paid.jobs) && validCount(paid.repeatClients) && paid.repeatClients <= paid.jobs
    ? paid : null;
  const paidRequestSources = checkedPaidRequestSources(raw.paidRequestSources, paidWork?.jobs);
  const paidCampaigns = checkedPaidCampaigns(raw.paidCampaigns, paidWork?.jobs);
  let unlinkedCampaignTags = null;
  if (Array.isArray(raw.unlinkedCampaignTags) && raw.unlinkedCampaignTags.length <= 100) {
    const seenTags = new Set();
    const rows = [];
    let totalRequests = 0;
    for (const item of raw.unlinkedCampaignTags) {
      if (typeof item?.tag !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/#~ -]{0,179}$/u.test(item.tag) ||
          (!/[._/#~-]/u.test(item.tag) && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(item.tag)) ||
          seenTags.has(item.tag) || !validCount(item.requests) ||
          !validCount(item.matchingPlans) || item.matchingPlans === 1 || !validCount(item.paidJobs) ||
          item.paidJobs > (paidWork?.jobs ?? 0) || (item.paidJobs > 0 && !paidWork) ||
          (item.requests === 0 && item.paidJobs === 0)) throw invalid();
      seenTags.add(item.tag);
      totalRequests += item.requests;
      if (totalRequests > 1000) throw invalid();
      let amountsByCurrency = null;
      let paidPosts = [];
      if (item.paidJobs > 0) {
        const checkedPaid = checkedPaidCampaigns([{
          campaignId: item.tag,
          name: item.tag,
          jobs: item.paidJobs,
          amountsByCurrency: item.amountsByCurrency,
          paidPosts: item.paidPosts,
        }], item.paidJobs);
        if (!checkedPaid) throw invalid();
        amountsByCurrency = checkedPaid[0].amountsByCurrency;
        paidPosts = checkedPaid[0].paidPosts;
      } else if (item.amountsByCurrency !== null || !Array.isArray(item.paidPosts) || item.paidPosts.length !== 0) throw invalid();
      rows.push({ tag: item.tag, requests: item.requests, matchingPlans: item.matchingPlans,
        paidJobs: item.paidJobs, amountsByCurrency, paidPosts });
    }
    if (rows.reduce((sum, row) => sum + row.paidJobs, 0) > (paidWork?.jobs ?? 0)) throw invalid();
    unlinkedCampaignTags = rows;
  } else if (raw.unlinkedCampaignTags !== null) throw invalid();
  return { from, to, counts, paidWork, paidRequestSources, paidCampaigns, unlinkedCampaignTags };
}

/** Return campaign paid-job counts only from the same verified 90-day report
 * used by Project outcomes, and only for currently saved campaign identities. */
export function checkedStudioPaidCampaignOutcomes(raw, campaigns) {
  if (!Array.isArray(campaigns)) return null;
  const savedIds = new Set(campaigns
    .filter(campaign => campaign?.provenance === "saved_plan" && typeof campaign.id === "string")
    .map(campaign => campaign.id));
  if (savedIds.size > 100 || savedIds.size !== campaigns.filter(campaign => campaign?.provenance === "saved_plan").length) return null;
  let report;
  try { report = checkedReport(raw, 90); } catch { return null; }
  if (!report.paidWork || report.paidCampaigns === null) return null;
  const jobsByCampaign = Object.create(null);
  const amountsByCampaign = Object.create(null);
  const channelsByCampaign = Object.create(null);
  const postsByCampaign = Object.create(null);
  let matchedJobs = 0;
  for (const row of report.paidCampaigns) {
    if (!savedIds.has(row.campaignId)) return null;
    jobsByCampaign[row.campaignId] = row.jobs;
    if (row.amountsByCurrency) amountsByCampaign[row.campaignId] = row.amountsByCurrency;
    if (row.paidChannels) channelsByCampaign[row.campaignId] = row.paidChannels;
    if (row.paidPosts) postsByCampaign[row.campaignId] = row.paidPosts;
    matchedJobs += row.jobs;
  }
  if (matchedJobs > report.paidWork.jobs) return null;
  return { jobsByCampaign, amountsByCampaign, channelsByCampaign, postsByCampaign };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function paidInvoiceValue(amountsByCurrency) {
  if (!Array.isArray(amountsByCurrency) || !amountsByCurrency.length) return "Invoice value unavailable";
  return amountsByCurrency.map(({ currency, totalMinor }) => {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(totalMinor / 100);
    } catch { return `${currency} ${(totalMinor / 100).toFixed(2)}`; }
  }).join(" + ");
}

export function unlinkedCampaignTagsMarkup(rows) {
  if (rows === null) return '<section class="cs-project-outcomes-cohort" data-cs-unlinked-campaign-tags><p class="cs-job-finance-status">Recent request tags could not be checked against saved campaigns.</p></section>';
  if (!rows.length) return "";
  return `<section class="cs-project-outcomes-cohort" data-cs-unlinked-campaign-tags aria-labelledby="cs-unlinked-campaign-tags-title">
    <h3 id="cs-unlinked-campaign-tags-title">Campaign tags without one saved plan</h3>
    <dl class="cs-project-outcomes-counts">${rows.map(({ tag, requests, matchingPlans, paidJobs, amountsByCurrency, paidPosts }) => `<div data-cs-unlinked-campaign-tag>
      <dt><code>${escapeHtml(tag)}</code> · ${formatCount.format(requests)} ${requests === 1 ? "request" : "requests"} in this period</dt>
      <dd>${matchingPlans === 0 ? `<button class="cs-button" type="button" data-cs-use-campaign-tag="${escapeHtml(tag)}">Create a campaign with this tag</button>` : `${formatCount.format(matchingPlans)} plans use this tag; review the duplicates.`}
      ${paidJobs > 0 ? `<p class="cs-job-finance-status">${formatCount.format(paidJobs)} fully paid ${paidJobs === 1 ? "job" : "jobs"} · ${escapeHtml(paidInvoiceValue(amountsByCurrency))}</p>
        ${Array.isArray(paidPosts) ? `<ul class="cs-paid-post-breakdown" aria-label="${escapeHtml(tag)} paid post labels">${paidPosts.map(({ source, content, jobs, amountsByCurrency: postAmounts }) =>
          `<li>${paidCampaignSourceLabels.get(source) || "Other tracked source"} · ${content ? escapeHtml(content) : "Post label not captured"}: ${formatCount.format(jobs)} ${jobs === 1 ? "job" : "jobs"} · ${escapeHtml(paidInvoiceValue(postAmounts))}</li>`).join("")}</ul>`
          : '<p class="cs-job-finance-status">Post-label breakdown unavailable.</p>'}` : ""}</dd>
    </div>`).join("")}</dl>
    <p class="cs-job-finance-status">Paid jobs use the exact tracked tag on the original linked request and matched paid invoice evidence. This is tracked attribution, not proof of causation. Create one saved plan per tag to connect future social posts and avoid duplicate tags.</p>
  </section>`;
}

function metricMarkup(key, label, count) {
  return `<div><dt>${label}</dt>
    <dd data-cs-outcomes-metric="${key}"${count === null ? " data-cs-outcomes-unavailable" : ""}>${count === null
      ? "Unavailable" : formatCount.format(count)}</dd></div>`;
}

function recordedProjectMarkup(counts) {
  if (Object.values(counts).every(value => value === 0)) {
    return '<p class="cs-job-finance-empty">No projects were recorded in this period.</p>';
  }
  const { projectsMissingIssueDate } = counts;
  return `
    <dl class="cs-project-outcomes-counts" aria-label="Outcomes for projects recorded in this period">
      ${metrics.map(([key, label]) => metricMarkup(key, label, counts[key])).join("")}
    </dl>
    <p class="cs-job-finance-status">Fully collected requires recorded issue dates and matched payments that cover all positive issued invoices.</p>
    ${projectsMissingIssueDate > 0 ? `<p class="cs-job-finance-status" data-cs-outcomes-missing-date>
      ${formatCount.format(projectsMissingIssueDate)} ${projectsMissingIssueDate === 1 ? "project has" : "projects have"} an active invoice without a verified issue date.
    </p>` : ""}`;
}

function paidRequestSourcesMarkup(rows) {
  return `<section class="cs-project-outcomes-cohort" data-cs-paid-request-sources aria-labelledby="cs-paid-request-sources-title">
    <h3 id="cs-paid-request-sources-title">Paid jobs by website entry page</h3>
    ${rows ? `<dl class="cs-project-outcomes-counts">${rows.map(({ label, jobs }) =>
      `<div data-cs-paid-request-source><dt>${label}</dt><dd>${formatCount.format(jobs)}</dd></div>`).join("")}</dl>`
      : '<p class="cs-job-finance-status">Saved request sources are unavailable.</p>'}
  </section>`;
}

export function paidCampaignsMarkup(rows) {
  return `<section class="cs-project-outcomes-cohort" data-cs-paid-campaigns aria-labelledby="cs-paid-campaigns-title">
    <h3 id="cs-paid-campaigns-title">Paid jobs with a tracked campaign</h3>
    ${rows === null ? '<p class="cs-job-finance-status">Saved campaign attribution is unavailable.</p>'
      : rows.length ? `<dl class="cs-project-outcomes-counts">${rows.map(({ name, jobs, amountsByCurrency, paidPosts }) =>
        `<div data-cs-paid-campaign><dt>${escapeHtml(name)}</dt><dd>${formatCount.format(jobs)} ${jobs === 1 ? "job" : "jobs"} · ${escapeHtml(paidInvoiceValue(amountsByCurrency))}</dd>
          ${!Array.isArray(paidPosts) ? '<p class="cs-job-finance-status">Post-label breakdown unavailable.</p>'
            : `<ul class="cs-paid-post-breakdown" aria-label="${escapeHtml(name)} paid post labels">${paidPosts.map(({ source, content, jobs: postJobs, amountsByCurrency: postAmounts }) =>
              `<li data-cs-paid-post-label>${paidCampaignSourceLabels.get(source) || "Other tracked source"} · ${content ? escapeHtml(content) : "Post label not captured"}: ${formatCount.format(postJobs)} ${postJobs === 1 ? "job" : "jobs"} · ${escapeHtml(paidInvoiceValue(postAmounts))}</li>`).join("")}</ul>`}</div>`).join("")}</dl>`
        : '<p class="cs-job-finance-status">No paid jobs matched a current saved campaign tag.</p>'}
    <p class="cs-job-finance-status">Jobs require an exact campaign tag on the original linked request and all issued invoices paid. Post labels come from the request’s exact tracked link. Values are paid invoice totals, grouped by currency. This is tracked attribution, not proof of causation.</p>
  </section>`;
}

function reportMarkup({ from, to, counts, paidWork, paidRequestSources, paidCampaigns, unlinkedCampaignTags }) {
  return `<p class="cs-job-finance-status" data-cs-outcomes-range>
    <time datetime="${from.toISOString().slice(0, 10)}">${dateLabel.format(from)}</time>
    to <time datetime="${to.toISOString().slice(0, 10)}">${dateLabel.format(to)}</time> · Chicago
  </p>
  <dl class="cs-project-outcomes-counts" aria-label="Paid work in this period">
    ${metricMarkup("paidDeliveredJobs", "Delivered and paid jobs", paidWork?.jobs ?? null)}
    ${metricMarkup("repeatPaidClients", "Repeat paying clients", paidWork?.repeatClients ?? null)}
  </dl>
  <p class="cs-job-finance-status">Jobs count once they’re completed, delivered, and all issued invoices are paid. Repeat clients also have a qualifying job on an earlier date.</p>
  ${paidWork?.jobs > 0 ? paidRequestSourcesMarkup(paidRequestSources) + paidCampaignsMarkup(paidCampaigns) : ""}
  ${unlinkedCampaignTagsMarkup(unlinkedCampaignTags)}
  <div class="cs-project-outcomes-cohort">
    <h3>Projects recorded in PhantomForce</h3>
    ${recordedProjectMarkup(counts)}
  </div>`;
}

export function mountChicagoShotsProjectOutcomes(root, { isCurrent, loadReport, useCampaignTag = () => {} }) {
  let pending = null;
  let disposed = false;
  root.hidden = false;
  root.innerHTML = `<details class="cs-job-finance" data-cs-project-outcomes>
    <summary>Project outcomes</summary>
    <div class="cs-job-finance-body" data-cs-outcomes-body>
      <div class="cs-job-finance-toolbar">
        <label>Period <select data-cs-outcomes-period>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </select></label>
        <button class="cs-button" type="button" data-cs-outcomes-refresh>Refresh</button>
      </div>
      <p class="cs-job-finance-status" data-cs-outcomes-status role="status" hidden></p>
      <div data-cs-outcomes-results></div>
    </div>
  </details>`;
  const details = root.querySelector("[data-cs-project-outcomes]");
  const body = details.querySelector("[data-cs-outcomes-body]");
  const period = body.querySelector("[data-cs-outcomes-period]");
  const refreshButton = body.querySelector("[data-cs-outcomes-refresh]");
  const status = body.querySelector("[data-cs-outcomes-status]");
  const results = body.querySelector("[data-cs-outcomes-results]");
  const doc = root.ownerDocument;
  const current = () => !disposed && details.isConnected && isCurrent();

  function showStatus(message = "") {
    status.textContent = message;
    status.hidden = !message;
  }

  function setLoading(loading) {
    body.setAttribute("aria-busy", String(loading));
    refreshButton.disabled = loading;
  }

  function clear() {
    pending?.controller.abort();
    pending = null;
    showStatus();
    setLoading(false);
    results.replaceChildren();
  }

  async function refresh() {
    if (!current() || !details.open || root.hidden) return;
    const days = Number(period.value);
    if (![30, 90].includes(days) || pending?.days === days) return;
    clear();
    const request = { controller: new AbortController(), days };
    pending = request;
    const restoreFocus = doc.activeElement === refreshButton;
    const owns = () => current() && details.open && pending === request && !request.controller.signal.aborted;
    showStatus("Checking saved project outcomes…");
    setLoading(true);
    try {
      const report = checkedReport(await loadReport(days, { signal: request.controller.signal }), days);
      if (!owns()) return;
      if (report.counts.projectsStarted === null) {
        showStatus("Saved project outcomes are unavailable.");
      } else {
        const partial = Object.values(report.counts).includes(null);
        showStatus(partial ? "Some project outcomes are unavailable." : "");
        results.innerHTML = reportMarkup(report);
      }
    } catch (error) {
      if (!owns()) return;
      if (error?.status === 401 || error?.status === 403) {
        destroy();
        root.hidden = true;
      } else showStatus("Saved project outcomes are unavailable.");
    } finally {
      if (pending === request) {
        pending = null;
        setLoading(false);
        if (current() && details.open && restoreFocus && doc.activeElement === doc.body) {
          refreshButton.focus({ preventScroll: true });
        }
      }
    }
  }

  function toggle() {
    if (details.open) void refresh();
    else clear();
  }

  function destroy() {
    disposed = true;
    clear();
    details.removeEventListener("toggle", toggle);
    period.removeEventListener("change", refresh);
    refreshButton.removeEventListener("click", refresh);
    details.remove();
  }

  details.addEventListener("toggle", toggle);
  period.addEventListener("change", refresh);
  refreshButton.addEventListener("click", refresh);
  results.addEventListener("click", event => {
    const button = event.target.closest("[data-cs-use-campaign-tag]");
    const tag = button?.dataset.csUseCampaignTag;
    if (tag && /^[A-Za-z0-9][A-Za-z0-9._/#~ -]{0,179}$/u.test(tag) && isCurrent()) useCampaignTag(tag);
  });
  return { refresh, destroy };
}
