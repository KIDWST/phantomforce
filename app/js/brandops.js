/* PhantomBot — Automation control plane.
   Server workflow status and internal scheduled jobs use their own APIs.
   Browser-saved automation records are plans, not execution grants.
   Customer/brand context belongs in the real Memory/Hermes notes layer;
   this file renders only real,
   user-created automation records. No internal lanes or fabricated
   records are shown. */

import { store, uid, visible, pushActivity, ago, currentWs, session } from "./store.js?v=phantom-live-20261203-281";
import {
  DAILY_IDEA_AUTOMATION_ID, dailyIdeaState, refreshDailyIdeas, saveDailyIdeaAutomation,
  DAILY_IDEA_CHANNELS, DAILY_IDEA_CONTENT_TYPES, DAILY_IDEA_FOCUS, DAILY_IDEA_STYLES,
} from "./content-ideas.js?v=phantom-live-20261203-281";
import { renderApprovals, renderRiskWatch, getAutomationRiskSummary } from "./workspaces.js?v=phantom-live-20261203-281";
import { renderOperatorMiniSettings } from "./settings.js?v=phantom-live-20261203-281";
import { renderIntakeWorkflows } from "./intake-workflows.js?v=phantom-live-20261203-281";
const runtimeWorkflowMounts = new WeakMap();

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------------- Autopilot: the real, scheduled server-side automations ----------------
   These are NOT the client-side "agents" records above — they're read-only,
   scheduled (daily/weekly/monthly) jobs that live on the server, each
   logging a real result to the Hermes ledger on every run. Every request
   here is a real network call; unreachable/unauthorized always renders an
   honest error state, never a fabricated job list. */
let autopilotJobs = null;
let autopilotError = null;
let autopilotLoading = false;
let autopilotBusyIds = new Set();

function authHeaders(extra = {}) {
  const token = session.token();
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function friendlyBackendError(status, area) {
  if (status === 401 || status === 403) {
    return area === "automations"
      ? "Sign in to load automation jobs."
      : "Sign in to load the run engine.";
  }
  return area === "automations"
    ? `Automation request failed (${status}).`
    : `Run engine request failed (${status}).`;
}

async function fetchAutopilotJobs() {
  try {
    const r = await fetch("/phantom-ai/automations", { headers: authHeaders() });
    const d = await r.json().catch(() => null);
    if (r.ok && d && d.ok) return { ok: true, jobs: d.jobs };
    return { ok: false, error: friendlyBackendError(r.status, "automations") };
  } catch {
    return { ok: false, error: "Could not reach the automation engine." };
  }
}

async function toggleAutopilotJob(id, enabled) {
  try {
    const r = await fetch(`/phantom-ai/automations/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ enabled }),
    });
    const d = await r.json().catch(() => null);
    return r.ok && d && d.ok ? { ok: true } : { ok: false, error: friendlyBackendError(r.status, "automations") };
  } catch {
    return { ok: false, error: "Could not reach the automation engine." };
  }
}

async function runAutopilotJobNow(id) {
  try {
    const r = await fetch(`/phantom-ai/automations/${encodeURIComponent(id)}/run`, { method: "POST", headers: authHeaders() });
    const d = await r.json().catch(() => null);
    return r.ok && d && d.ok ? { ok: true } : { ok: false, error: friendlyBackendError(r.status, "automations") };
  } catch {
    return { ok: false, error: "Could not reach the automation engine." };
  }
}

const AUTOPILOT_CATEGORY_LABEL = {
  health: "System health",
  ops: "Business operations",
  content: "Content & marketing",
  intelligence: "Competitor intelligence",
  security: "Security protection",
  crm: "CRM discovery",
  outreach: "Outreach prep",
};
const AUTOPILOT_CADENCE_LABEL = { hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly" };

const AGENT_STATE = {
  active: { label: "PREPARED PLAN", cls: "on" },
  waiting: { label: "DRAFT PLAN", cls: "gate" },
  "needs-approval": { label: "APPROVAL", cls: "gate" },
  blocked: { label: "BLOCKED", cls: "hold" },
  paused: { label: "DRAFT PLAN", cls: "idle" },
  idle: { label: "DRAFT PLAN", cls: "idle" },
};

/* Starter recipes — real, honest starting points. Using one creates a real
   draft automation record (same path as chat-created automations) that
   lands in Configured as off / approval required; nothing runs on its own. */
const RECIPES = [
  { id: "lead-followup", name: "Follow up with new leads every morning", mission: "Each morning, review new leads from the last 24 hours and draft a personalized follow-up for each one. Replies wait for approval before sending." },
  { id: "weekly-analytics", name: "Send me a weekly analytics report", mission: "Every week, compile a summary of connected-account performance and post it as an activity update." },
  { id: "comment-drafts", name: "Draft replies to comments, don't send", mission: "Watch connected social accounts for new comments and draft a reply for each — nothing sends without approval." },
  { id: "lead-assign", name: "Assign a worker when a new lead comes in", mission: "When a new lead is captured, assign it to an available worker and draft an initial response for review." },
  { id: "daily-digest", name: "Daily digest of what needs my attention", mission: "Each morning, summarize pending approvals, urgent items, and anything blocked so it's one glance instead of a hunt." },
];

const TABS = [
  ["today", "Today"],
  ["configured", "Configured"],
  ["approvals", "Decisions"],
  ["risk", "Exceptions"],
  ["autopilot", "Always-on"],
  ["recipes", "Recipes"],
  ["logs", "Activity"],
  ["safety", "Safety rules"],
];

let auTab = "today";
let expandedAutomationId = null;

export function selectAutomationSection(requested = "automation") {
  const key = String(requested || "").trim().toLowerCase();
  if (key === "automation" || key === "automations") auTab = "today";
  if (key === "approvals" || key === "approval" || key === "decisions") auTab = "approvals";
  if (key === "riskwatch" || key === "protect" || key === "risk" || key === "exceptions") auTab = "risk";
}

function agentCard(a, opts) {
  const st = AGENT_STATE[a.status] || AGENT_STATE.idle;
  const pendingApproval = (store.state.approvals || []).find((app) => app.ref === a.id && app.status === "pending");
  /* Vacation Mode never controls whether this automation exists or runs
     normally — allowedDuringVacation only decides whether away-coverage is
     permitted to invoke it while the owner is away. */
  const allowedDuringVacation = a.allowedDuringVacation !== false;
  return `<div class="au-item">
    <span class="aops-led aops-${st.cls === "on" ? "on" : st.cls === "idle" ? "idle" : st.cls === "hold" ? "hold" : "gate"}"><i></i></span>
    <span class="au-item-main">
      <b>${esc(a.name)}</b>
      <i>${esc(a.mission || a.role || "")}</i>
      <em>Created ${esc(ago(a.createdAt))} · Updated ${esc(ago(a.updatedAt))} · ${esc(a.source || "Dashboard")}</em>
      <em class="au-vacation-flag ${allowedDuringVacation ? "au-vacation-flag-on" : "au-vacation-flag-off"}">${allowedDuringVacation ? "Allowed during Vacation Mode" : "Blocked during Vacation Mode"} · requires approval to run</em>
    </span>
    <span class="aops-agent-mode aops-m-${st.cls === "on" ? "on" : st.cls === "idle" ? "idle" : st.cls === "hold" ? "hold" : "gate"}">${st.label}</span>
    <span class="au-actions">
      ${pendingApproval ? `<button class="btn btn-quiet" data-au-review>Review decision</button>` : ""}
      ${a.status === "active" ? `<button class="btn btn-quiet" data-au-pause="${a.id}">Pause</button>` : ""}
      ${a.status === "paused" || a.status === "waiting" ? `<button class="btn btn-quiet" data-au-resume="${a.id}">Resume</button>` : ""}
      <button class="btn btn-quiet" data-au-vacation-toggle="${a.id}" title="Vacation Mode rules decide whether this can run while you are away.">${allowedDuringVacation ? "Block in Vacation Mode" : "Allow in Vacation Mode"}</button>
    </span>
    <button class="bm-x" data-au-del="${a.id}" aria-label="Remove automation">✕</button>
  </div>`;
}

function autopilotJobCard(job) {
  const busy = autopilotBusyIds.has(job.id);
  const tone = !job.enabled ? "off" : job.last_status === "error" ? "warn" : job.last_status === "ok" ? "on" : "warn";
  return `<article class="ap-job-card ap-tone-${tone}">
    <div class="ap-job-top">
      <label class="ap-switch" title="${job.enabled ? "Turn off" : "Turn on"}">
        <input type="checkbox" data-ap-toggle="${esc(job.id)}" ${job.enabled ? "checked" : ""} ${busy ? "disabled" : ""} />
        <span class="ap-switch-track"><span class="ap-switch-thumb"></span></span>
      </label>
      <div class="ap-job-id">
        <b>${esc(job.name)}</b>
        <i>${esc(AUTOPILOT_CADENCE_LABEL[job.cadence] || job.cadence)} · runs ${job.run_count} time${job.run_count === 1 ? "" : "s"}</i>
      </div>
      <button class="btn btn-quiet ap-run-now" type="button" data-ap-run="${esc(job.id)}" ${busy || !job.enabled ? "disabled" : ""}>${busy ? "Running…" : "Run now"}</button>
    </div>
    <p class="ap-job-desc">${esc(job.description)}</p>
    ${job.benefit ? `<p class="ap-job-benefit">${esc(job.benefit)}</p>` : ""}
    <div class="ap-job-meta">
      ${job.output ? `<span>${esc(job.output)}</span>` : ""}
      ${job.approval_required ? `<span>Approval-gated</span>` : `<span>Read-only</span>`}
      ${job.external_action ? `<span>External action</span>` : `<span>No external writes</span>`}
    </div>
    ${Array.isArray(job.setup_fields) && job.setup_fields.length ? `<div class="ap-job-setup">${job.setup_fields.map((field) => `<i>${esc(field)}</i>`).join("")}</div>` : ""}
    <div class="ap-job-foot">
      <span class="ap-job-status ap-tone-${tone}">${job.last_status ? esc(job.last_status) : "not run yet"}</span>
      <span>${job.last_summary ? esc(job.last_summary) : "No runs logged yet."}</span>
      <i>${job.last_run_at ? esc(ago(job.last_run_at)) : ""}</i>
    </div>
  </article>`;
}

function options(list, selected) {
  return list.map((item) => `<option value="${esc(item)}" ${item === selected ? "selected" : ""}>${esc(item)}</option>`).join("");
}

function automationRow({ id, kicker, name, summary, meta, enabled, disabled = false, expanded = false, switchAttr = "", status = "", plan = false }) {
  const switchLabel = disabled ? "Review this plan before marking it prepared" : plan ? enabled ? "Mark as draft" : "Mark as prepared" : enabled ? "Stop using daily ideas" : "Use daily ideas";
  return `<article class="au-automation-row ${expanded ? "is-expanded" : ""}" data-au-expand="${esc(id)}" role="button" tabindex="0" aria-expanded="${expanded ? "true" : "false"}">
    <label class="ap-switch au-row-switch" title="${esc(switchLabel)}">
      <input type="checkbox" aria-label="${esc(switchLabel + ': ' + name)}" ${switchAttr} ${enabled ? "checked" : ""} ${disabled ? "disabled" : ""} />
      <span class="ap-switch-track"><span class="ap-switch-thumb"></span></span>
    </label>
    <div class="au-row-main">
      <span class="au-row-kicker">${esc(kicker)}</span>
      <b>${esc(name)}</b>
      <p>${esc(summary || "No mission saved yet.")}</p>
    </div>
    <div class="au-row-meta">
      ${status ? `<i>${esc(status)}</i>` : ""}
      <span>${esc(meta || "")}</span>
    </div>
    <button class="au-row-open" type="button" data-au-open="${esc(id)}">${expanded ? "Close" : "Edit"}</button>
  </article>`;
}

function dailyIdeaEditPanel(config, missingProfile) {
  return `<div class="au-edit-panel" data-au-edit-panel="${esc(DAILY_IDEA_AUTOMATION_ID)}">
    <div class="au-config-grid">
      <label class="au-config-wide">Automation name<input data-di-name value="${esc(config.name)}" /></label>
      <label>Number of ideas<input type="number" min="1" max="12" step="1" data-di-count value="${esc(config.count)}" /></label>
      <label>Style<select data-di-style>${options(DAILY_IDEA_STYLES, config.style)}</select></label>
      <label>Content focus<select data-di-focus>${options(DAILY_IDEA_FOCUS, config.focus)}</select></label>
      <label>Refresh hour<input type="number" min="0" max="23" step="1" data-di-hour value="${esc(config.refreshHour)}" /></label>
      <label class="au-config-wide">What content?<input data-di-content-types value="${esc(config.contentTypes.join(", "))}" placeholder="Short video, Carousel, Image post" /></label>
      <label class="au-config-wide">Channels<input data-di-channels value="${esc(config.channels.join(", "))}" placeholder="Instagram, TikTok, LinkedIn" /></label>
    </div>
    <div class="au-profile-box ${missingProfile ? "needs-profile" : ""}">
      <div>
        <b>Business profile for this account</b>
        <p>New accounts should answer these basics on setup so Phantom does not guess wrong. These fields guide the daily ideas only; no provider call happens here.</p>
      </div>
      <div class="au-profile-grid">
        <label>Business name<input data-di-profile="businessName" value="${esc(config.profile.businessName)}" placeholder="e.g. Ultimate Treasures" /></label>
        <label>Audience<input data-di-profile="audience" value="${esc(config.profile.audience)}" placeholder="Who are we trying to reach?" /></label>
        <label>Offer<input data-di-profile="offer" value="${esc(config.profile.offer)}" placeholder="What do we sell or want booked?" /></label>
        <label>Voice<input data-di-profile="voice" value="${esc(config.profile.voice)}" placeholder="Direct, premium, playful, local..." /></label>
        <label class="au-config-wide">Goal<input data-di-profile="goal" value="${esc(config.profile.goal)}" placeholder="Bookings, awareness, sales, leads..." /></label>
      </div>
    </div>
    <div class="au-config-actions">
      <button class="btn btn-primary" data-di-save type="button">Save automation</button>
      <button class="btn btn-quiet" data-di-refresh type="button">Regenerate today's ${esc(config.count)}</button>
    </div>
    <p class="bm-hint">Daily ideas are replaced each day. If the user saves an idea in Creator Hub, that saved idea stays; the disposable batch does not.</p>
  </div>`;
}

function customAutomationEditPanel(a, pendingApproval, allowedDuringVacation) {
  const st = AGENT_STATE[a.status] || AGENT_STATE.idle;
  return `<div class="au-edit-panel" data-au-edit-panel="${esc(a.id)}">
    <div class="au-edit-grid">
      <label>Name<input data-au-edit-name="${esc(a.id)}" value="${esc(a.name)}" /></label>
      <label>Status<input value="${esc(st.label)}" disabled /></label>
      <label class="au-config-wide">Mission<textarea data-au-edit-mission="${esc(a.id)}">${esc(a.mission || a.role || "")}</textarea></label>
      <label>Source<input value="${esc(a.source || "Dashboard")}" disabled /></label>
      <label>Updated<input value="${esc(ago(a.updatedAt))}" disabled /></label>
    </div>
    <div class="au-config-actions">
      <button class="btn btn-primary" data-au-save-agent="${esc(a.id)}" type="button">Save changes</button>
      ${pendingApproval ? `<button class="btn btn-quiet" data-au-review type="button">Review decision</button>` : ""}
      ${a.status === "active" ? `<button class="btn btn-quiet" data-au-pause="${esc(a.id)}" type="button">Mark as draft</button>` : ""}
      ${a.status === "paused" || a.status === "waiting" ? `<button class="btn btn-quiet" data-au-resume="${esc(a.id)}" type="button">Mark as prepared</button>` : ""}
      <button class="btn btn-quiet" data-au-vacation-toggle="${esc(a.id)}" type="button">${allowedDuringVacation ? "Block in Vacation Mode" : "Allow in Vacation Mode"}</button>
      <button class="btn btn-quiet" data-au-del="${esc(a.id)}" type="button">Delete</button>
    </div>
  </div>`;
}

function configuredAutomationTab(agents) {
  const { config, ideas, savedIdeas, missingProfile } = dailyIdeaState();
  const created = agents.filter((a) => a.kind === "automation");
  if (expandedAutomationId && expandedAutomationId !== DAILY_IDEA_AUTOMATION_ID && !created.some((a) => a.id === expandedAutomationId)) {
    expandedAutomationId = null;
  }
  const dailyExpanded = expandedAutomationId === DAILY_IDEA_AUTOMATION_ID;
  const automationRows = [
    {
      id: DAILY_IDEA_AUTOMATION_ID,
      enabled: config.enabled,
      html: `<div class="au-automation-block">
      ${automationRow({
        id: DAILY_IDEA_AUTOMATION_ID,
        kicker: "Creator Hub idea tool",
        name: config.name,
        summary: `Fresh disposable idea batch every day. Today: ${ideas.length} active, ${savedIdeas.length} saved.`,
        meta: `${config.count}/day · ${config.style} · ${config.focus} · ${config.refreshHour}:00`,
        enabled: config.enabled,
        expanded: dailyExpanded,
        switchAttr: "data-di-enabled-quick",
        status: config.enabled ? "Tool enabled" : "Tool disabled",
      })}
      ${dailyExpanded ? dailyIdeaEditPanel(config, missingProfile) : ""}
    </div>`,
    },
    ...created.map((a) => {
      const pendingApproval = (store.state.approvals || []).find((app) => app.ref === a.id && app.status === "pending");
      const st = AGENT_STATE[a.status] || AGENT_STATE.idle;
      const allowedDuringVacation = a.allowedDuringVacation !== false;
      const disabled = !!pendingApproval || a.status === "needs-approval" || a.status === "blocked";
      const expanded = expandedAutomationId === a.id;
      return {
        id: a.id,
        enabled: a.status === "active",
        html: `<div class="au-automation-block">
        ${automationRow({
          id: a.id,
          kicker: "Saved plan · " + (a.source || "User-created"),
          name: a.name,
          summary: a.mission || a.role || "",
          meta: `Updated ${ago(a.updatedAt)} · ${allowedDuringVacation ? "Vacation allowed" : "Vacation blocked"}`,
          enabled: a.status === "active",
          disabled,
          expanded,
          switchAttr: `data-au-enable="${esc(a.id)}"`,
          plan: true,
          status: pendingApproval ? "Approval needed" : st.label,
        })}
        ${expanded ? customAutomationEditPanel(a, pendingApproval, allowedDuringVacation) : ""}
      </div>`,
      };
    }),
  ];
  const onRows = automationRows.slice(1).filter((row) => row.enabled);
  const offRows = automationRows.slice(1).filter((row) => !row.enabled);
  const renderGroup = (label, rows, empty) => `
    <section class="au-automation-group ${rows.length ? "" : "is-empty"}">
      <div class="au-automation-group-head">
        <b>${esc(label)}</b>
        <span>${rows.length}</span>
      </div>
      ${rows.length ? rows.map((row) => row.html).join("") : `<p class="au-empty-note">${esc(empty)}</p>`}
    </section>`;
  return `<div class="au-config-wrap">
    <section class="au-config-card au-config-list-card">
      <div class="au-config-head">
        <div>
          <p class="ch-eyebrow">Saved plans and tools</p>
          <h3>Prepare your workflows</h3>
          <p>Saved plans keep your mission and preferences. Marking a plan prepared does not start a server workflow. Enable supported workflows using their live controls above.</p>
        </div>
      </div>
      <div class="au-automation-list">
        ${automationRows[0].html}
        ${renderGroup("Prepared plans", onRows, "No plans are marked prepared yet.")}
        ${renderGroup("Drafts / review required", offRows, "No draft plans are waiting.")}
      </div>
    </section>
  </div>`;
}

function autopilotDeveloperTab() {
  if (autopilotJobs === null && autopilotError) {
    return `<div class="au-empty"><b>Couldn't load Autopilot.</b><span>${esc(autopilotError)}</span><button class="btn" type="button" data-ap-retry>Retry</button></div>`;
  }
  if (autopilotJobs === null) {
    return `<div class="ap-loading"><p class="au-empty-note">Checking the automation engine…</p></div>`;
  }
  const jobs = autopilotJobs || [];
  const activeCount = jobs.filter((j) => j.enabled).length;
  const categories = ["security", "intelligence", "crm", "outreach", "content", "ops", "health"];
  return `<div class="ap-wrap">
    <p class="bm-hint">Tell Phantom about the business first — website, store, emails, CRM/source, offer, audience, and competitors. These automations start on for every account, but the better the profile, the sharper the results. Sends, posts, spending, uploads, CRM writes, and publishing still require approval.</p>
    <div class="au-summary" aria-label="Autopilot summary">
      <span><b>${jobs.length}</b><i>Jobs defined</i></span>
      <span><b>${activeCount}</b><i>Turned on</i></span>
      <span><b>${jobs.filter((j) => j.last_status === "error").length}</b><i>Last run flagged</i></span>
    </div>
    ${categories.map((cat) => {
      const inCat = jobs.filter((j) => j.category === cat);
      if (!inCat.length) return "";
      return `<section class="ap-category">
        <h4>${esc(AUTOPILOT_CATEGORY_LABEL[cat] || cat)}</h4>
        <div class="ap-job-grid">${inCat.map(autopilotJobCard).join("")}</div>
      </section>`;
    }).join("")}
  </div>`;
}

function loadAutopilotDiagnostics(el, paint) {
  if (autopilotJobs || autopilotLoading || autopilotError) return;
  autopilotLoading = true;
  autopilotError = null;
  fetchAutopilotJobs().then((res) => {
    autopilotLoading = false;
    if (res.ok) { autopilotJobs = res.jobs; autopilotError = null; }
    else { autopilotError = res.error; }
    if (document.body.contains(el)) paint();
  });
}

function wireAutopilotDiagnostics(el, notify, paint) {
  el.querySelector("[data-ap-retry]")?.addEventListener("click", () => {
    autopilotJobs = null;
    autopilotError = null;
    paint();
  });

  el.querySelectorAll("[data-ap-toggle]").forEach((input) => {
    input.onchange = async () => {
      const id = input.dataset.apToggle;
      const nextEnabled = input.checked;
      autopilotBusyIds.add(id);
      paint();
      const res = await toggleAutopilotJob(id, nextEnabled);
      autopilotBusyIds.delete(id);
      if (res.ok && autopilotJobs) {
        const job = autopilotJobs.find((j) => j.id === id);
        if (job) job.enabled = nextEnabled;
        notify("Autopilot", `${nextEnabled ? "Turned on" : "Turned off"} "${job?.name || id}".`);
      } else {
        notify("Autopilot", `Couldn't update "${id}": ${res.error || "unknown error"}.`);
      }
      paint();
    };
  });

  el.querySelectorAll("[data-ap-run]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.apRun;
      autopilotBusyIds.add(id);
      paint();
      const res = await runAutopilotJobNow(id);
      autopilotBusyIds.delete(id);
      if (res.ok) {
        const refreshed = await fetchAutopilotJobs();
        if (refreshed.ok) autopilotJobs = refreshed.jobs;
        notify("Autopilot", `Ran "${id}" now.`);
      } else {
        notify("Autopilot", `Couldn't run "${id}": ${res.error || "unknown error"}.`);
      }
      paint();
    };
  });
}

export function renderDeveloperAutopilotPanel(el, opts = {}) {
  const notify = opts.notify || (() => {});
  const paint = () => renderDeveloperAutopilotPanel(el, opts);
  loadAutopilotDiagnostics(el, paint);
  el.innerHTML = `
    <section class="developer-card ap-dev-panel">
      <p class="developer-kicker">Autopilot diagnostics</p>
      <h4>Scheduled server jobs</h4>
      <p class="set-note">Owner/developer curtain view. These are internal read-only/prep jobs and local health checks; keep this out of client-facing surfaces.</p>
      ${autopilotDeveloperTab()}
    </section>`;
  wireAutopilotDiagnostics(el, notify, paint);
}

/* ---------------- Agent runs: the real server execution lifecycle ----------------
   Every row here is a real backend run record (queued → executing → verifying
   → completed/failed/cancelled) with a persisted event trail, an artifact on
   disk, and a Hermes ledger proof id. The same engine chat uses for "run a
   business snapshot" — one system, two doors. Unreachable/unauthorized renders
   an honest error; nothing is ever shown as running unless the server says so. */
let agentRunsOps = null;
let agentRunsList = null;
let agentRunsError = null;
let agentRunsLoading = false;
let agentRunsBusy = false;
let agentRunsExpandedId = null;
let agentRunsPollTimer = null;
const TERMINAL_RUN_STATES = new Set(["completed", "failed", "cancelled"]);
const RUN_STATE_CLS = { queued: "idle", executing: "on", verifying: "on", completed: "on", failed: "hold", cancelled: "idle" };

async function fetchAgentRunsData() {
  try {
    const [opsRes, runsRes] = await Promise.all([
      fetch("/phantom-ai/runs/operations", { headers: authHeaders() }),
      fetch("/phantom-ai/runs", { headers: authHeaders() }),
    ]);
    const ops = await opsRes.json().catch(() => null);
    const runsPayload = await runsRes.json().catch(() => null);
    if (opsRes.ok && ops?.ok && runsRes.ok && runsPayload?.ok) {
      return { ok: true, operations: ops.operations, runs: runsPayload.runs };
    }
    const status = !opsRes.ok ? opsRes.status : runsRes.status;
    return { ok: false, error: friendlyBackendError(status, "runs") };
  } catch {
    return { ok: false, error: "Could not reach the run engine." };
  }
}

function agentRunEventRow(evt) {
  return `<div class="dev-run-event">
    <i>${esc(new Date(evt.at).toLocaleTimeString())}</i>
    ${evt.state ? `<b>${esc(evt.state)}</b>` : `<b class="dev-run-event-note">·</b>`}
    <span>${esc(evt.note)}</span>
  </div>`;
}

function agentRunRow(run) {
  const cls = RUN_STATE_CLS[run.state] || "gate";
  const artifact = (run.artifacts || [])[0];
  const expanded = agentRunsExpandedId === run.id;
  const terminal = TERMINAL_RUN_STATES.has(run.state);
  return `<div class="au-item dev-run-item" data-dev-run="${esc(run.id)}">
    <span class="aops-led aops-${cls}"><i></i></span>
    <span class="au-item-main">
      <b>${esc(run.title)} <em class="dev-run-state dev-run-state-${esc(run.state)}">${esc(run.state)}</em></b>
      <i>${esc(run.request || run.operation)}</i>
      <em>${esc(run.id)} · updated ${esc(ago(run.updated_at))} · workspace ${esc(run.workspace)}</em>
      ${artifact ? `<em class="dev-run-artifact">Artifact: ${esc(artifact.summary)}</em>` : ""}
      ${run.proof_request_id ? `<em class="dev-run-proof">Ledger proof: request ${esc(run.proof_request_id)}</em>` : ""}
      ${run.error ? `<em class="dev-run-error">${esc(run.error)}</em>` : ""}
    </span>
    <span class="dev-run-actions">
      <button class="btn btn-quiet" type="button" data-dev-run-events="${esc(run.id)}">${expanded ? "Hide trail" : `Events (${(run.events || []).length})`}</button>
      ${terminal ? "" : `<button class="btn btn-quiet" type="button" data-dev-run-cancel="${esc(run.id)}">Cancel</button>`}
    </span>
    ${expanded ? `<div class="dev-run-events">${(run.events || []).map(agentRunEventRow).join("")}</div>` : ""}
  </div>`;
}

function agentRunsBody() {
  if (agentRunsError) {
    return `<div class="dev-error-banner"><b>Run engine unavailable.</b><span>${esc(agentRunsError)}</span><button type="button" data-dev-runs-retry>Retry</button></div>`;
  }
  if (!agentRunsList) return `<p class="au-empty-note">Checking the run engine…</p>`;
  const active = agentRunsList.filter((r) => !TERMINAL_RUN_STATES.has(r.state)).length;
  return `
    <div class="dev-run-ops">
      ${(agentRunsOps || []).map((op) => `
        <article class="ap-curtain-card dev-run-op">
          <b>${esc(op.title)}</b>
          <p>${esc(op.description)}</p>
          <button class="btn" type="button" data-dev-run-start="${esc(op.id)}" ${agentRunsBusy ? "disabled" : ""}>Run now</button>
        </article>`).join("")}
    </div>
    ${agentRunsList.length ? `
      <div class="au-summary" aria-label="Run summary">
        <span><b>${agentRunsList.length}</b><i>Runs this session</i></span>
        <span><b>${active}</b><i>In flight</i></span>
        <span><b>${agentRunsList.filter((r) => r.state === "failed").length}</b><i>Failed</i></span>
      </div>
      <div class="au-list dev-run-list">${agentRunsList.map(agentRunRow).join("")}</div>`
    : `<p class="au-empty-note">No runs yet since the server started. Start one above, or tell Phantom "run a business snapshot" in chat — both land here.</p>`}`;
}

function scheduleAgentRunsPoll(el, paint) {
  clearTimeout(agentRunsPollTimer);
  const hasActive = (agentRunsList || []).some((r) => !TERMINAL_RUN_STATES.has(r.state));
  if (!hasActive) return;
  agentRunsPollTimer = setTimeout(async () => {
    if (!document.body.contains(el)) return;
    const res = await fetchAgentRunsData();
    if (!document.body.contains(el)) return;
    if (res.ok) { agentRunsOps = res.operations; agentRunsList = res.runs; agentRunsError = null; }
    paint();
  }, 1200);
}

function wireAgentRunsPanel(el, notify, paint) {
  el.querySelector("[data-dev-runs-retry]")?.addEventListener("click", () => {
    agentRunsList = null;
    agentRunsError = null;
    agentRunsLoading = false;
    paint();
  });
  el.querySelectorAll("[data-dev-run-start]").forEach((btn) => {
    btn.onclick = async () => {
      agentRunsBusy = true;
      paint();
      try {
        const r = await fetch("/phantom-ai/runs", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ operation: btn.dataset.devRunStart, request: "Started from Developer → Agent runs", workspace: currentWs() }),
        });
        const d = await r.json().catch(() => null);
        if (r.ok && d?.ok) notify("Agent runs", `Started ${d.run.title} (${d.run.id}).`);
        else notify("Agent runs", `Couldn't start the run: ${(d && d.error) || `request failed (${r.status})`}.`);
      } catch {
        notify("Agent runs", "Couldn't reach the run engine.");
      }
      agentRunsBusy = false;
      const res = await fetchAgentRunsData();
      if (res.ok) { agentRunsOps = res.operations; agentRunsList = res.runs; agentRunsError = null; }
      if (document.body.contains(el)) paint();
    };
  });
  el.querySelectorAll("[data-dev-run-events]").forEach((btn) => {
    btn.onclick = () => {
      agentRunsExpandedId = agentRunsExpandedId === btn.dataset.devRunEvents ? null : btn.dataset.devRunEvents;
      paint();
    };
  });
  el.querySelectorAll("[data-dev-run-cancel]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await fetch(`/phantom-ai/runs/${encodeURIComponent(btn.dataset.devRunCancel)}/cancel`, { method: "POST", headers: authHeaders() });
      } catch {}
      const res = await fetchAgentRunsData();
      if (res.ok) { agentRunsOps = res.operations; agentRunsList = res.runs; agentRunsError = null; }
      if (document.body.contains(el)) paint();
    };
  });
}

export function renderDeveloperAgentRunsPanel(el, opts = {}) {
  const notify = opts.notify || (() => {});
  const paint = () => renderDeveloperAgentRunsPanel(el, opts);
  if (!agentRunsList && !agentRunsLoading && !agentRunsError) {
    agentRunsLoading = true;
    fetchAgentRunsData().then((res) => {
      agentRunsLoading = false;
      if (res.ok) { agentRunsOps = res.operations; agentRunsList = res.runs; agentRunsError = null; }
      else agentRunsError = res.error;
      if (document.body.contains(el)) paint();
    });
  }
  el.innerHTML = `
    <section class="developer-card ap-dev-panel">
      <p class="developer-kicker">Agent runs</p>
      <h4>Real execution lifecycle</h4>
      <p class="set-note">Every run walks queued → executing → verifying → completed/failed with a persisted event trail, an artifact on disk, and a Hermes ledger proof entry. Same engine chat uses for "run a business snapshot". Read-only executors — no sends, no spend.</p>
      ${agentRunsBody()}
    </section>`;
  wireAgentRunsPanel(el, notify, paint);
  scheduleAgentRunsPoll(el, paint);
}

function recipesTab() {
  return `<div class="au-recipes">
    <p class="bm-hint au-recipes-note">Using a recipe adds a real automation to Configured as off / approval required. Nothing runs until you turn it on or approve it.</p>
    <div class="au-recipe-grid">
      ${RECIPES.map((r) => `<article class="au-recipe-card">
        <b>${esc(r.name)}</b>
        <p>${esc(r.mission)}</p>
        <button class="btn btn-quiet" type="button" data-au-recipe="${esc(r.id)}">Use this recipe</button>
      </article>`).join("")}
    </div>
  </div>`;
}

function recordTime(value) {
  const parsed = new Date(value || 0).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function dueFollowups() {
  const now = Date.now();
  return visible(store.state.leads || [])
    .filter((lead) => ["new", "follow-up"].includes(lead.status) && lead.due && recordTime(lead.due) <= now)
    .sort((left, right) => recordTime(left.due) - recordTime(right.due));
}

function communicationName(record) {
  const lead = (store.state.leads || []).find((item) => item.id === record.leadId);
  return lead?.name || lead?.company || "CRM contact";
}

function communicationSummary() {
  const records = visible(store.state.communications || []);
  const receipts = records.filter((item) => Boolean(item.providerReceipt?.messageId));
  return {
    records,
    receipts,
    replies: receipts.reduce((sum, item) => sum + Number(item.providerReceipt?.replyCount || (item.status === "replied" ? 1 : 0)), 0),
    blocked: records.filter((item) => ["bounced", "failed", "blocked"].includes(item.status)).length,
    sendReady: records.filter((item) => item.status === "send-ready").length,
  };
}

function todayTab({ pendingApprovals, risk }) {
  const followups = dueFollowups();
  const comms = communicationSummary();
  const attentionCount = pendingApprovals.length + risk.open + followups.length + comms.blocked + comms.sendReady + comms.replies;
  const attention = [
    ...pendingApprovals.slice(0, 4).map((item) => ({
      tone: "decision", label: "Decision", title: item.title, detail: item.detail || "Owner decision required before work continues.", at: item.at || item.createdAt,
      action: `<button class="btn btn-primary" type="button" data-au-today="approvals">Review</button>`,
    })),
    ...(risk.open ? [{
      tone: risk.critical ? "critical" : "warning", label: "Exception", title: `${risk.open} open automation exception${risk.open === 1 ? "" : "s"}`,
      detail: risk.critical ? `${risk.critical} critical signal${risk.critical === 1 ? "" : "s"} needs immediate attention.` : "Review the recorded issue and create remediation if needed.",
      at: new Date().toISOString(), action: `<button class="btn" type="button" data-au-today="risk">Open exceptions</button>`,
    }] : []),
    ...comms.records.filter((item) => item.status === "replied").slice(0, 4).map((item) => ({
      tone: "reply", label: "Reply", title: `${communicationName(item)} replied`,
      detail: "A signed provider event is on file. Review the thread before the next response.", at: item.providerReceipt?.lastEventAt || item.updatedAt,
      action: `<button class="btn" type="button" data-open-ws="leads">Open Relationships</button>`,
    })),
    ...comms.records.filter((item) => ["bounced", "failed", "blocked"].includes(item.status)).slice(0, 4).map((item) => ({
      tone: "critical", label: "Delivery", title: `${communicationName(item)} · ${item.status}`,
      detail: "Outbound work stopped. Inspect the verified delivery state before retrying.", at: item.providerReceipt?.lastEventAt || item.updatedAt,
      action: `<button class="btn" type="button" data-open-ws="leads">Inspect</button>`,
    })),
    ...comms.records.filter((item) => item.status === "send-ready").slice(0, 4).map((item) => ({
      tone: "ready", label: "Send-ready", title: `${communicationName(item)} is approved`,
      detail: "The message is approved, but no provider delivery receipt exists yet.", at: item.updatedAt,
      action: `<button class="btn" type="button" data-open-ws="leads">Open queue</button>`,
    })),
    ...followups.slice(0, 6).map((lead) => ({
      tone: "followup", label: "Follow-up", title: lead.name || lead.company || "Relationship",
      detail: lead.next || "The next step is due and has not been completed.", at: lead.due,
      action: `<button class="btn" type="button" data-open-ws="leads">Open Relationships</button>`,
    })),
  ].sort((left, right) => recordTime(right.at) - recordTime(left.at)).slice(0, 10);

  return `
    <div class="au-today">
      <section class="au-today-hero ${attentionCount ? "has-attention" : "is-clear"}">
        <div><p class="ch-eyebrow">Daily command center</p><h3>${attentionCount ? `${attentionCount} signal${attentionCount === 1 ? "" : "s"} need a look` : "Everything recorded is moving"}</h3><p>${attentionCount ? "PhantomBot keeps routine work in motion and brings decisions, replies, failures, and overdue follow-ups here." : "No decisions, exceptions, delivery failures, replies, or overdue follow-ups are recorded for this account."}</p></div>
        <span class="au-today-status"><i></i>${attentionCount ? "Needs you" : "Clear"}</span>
      </section>
      <div class="au-today-metrics" aria-label="Today's operating status">
        <button type="button" data-au-today="approvals"><span>Decisions</span><b>${pendingApprovals.length}</b><i>waiting on owner</i></button>
        <button type="button" data-au-today="risk"><span>Exceptions</span><b>${risk.open}</b><i>${risk.critical ? `${risk.critical} critical` : "recorded signals"}</i></button>
        <button type="button" data-open-ws="leads"><span>Follow-ups</span><b>${followups.length}</b><i>due now</i></button>
        <button type="button" data-open-ws="leads"><span>Replies</span><b>${comms.replies}</b><i>provider verified</i></button>
      </div>
      <section class="au-attention">
        <header><div><p class="ch-eyebrow">Attention queue</p><h3>Only what can change the outcome</h3></div><button class="btn btn-quiet" type="button" data-au-today="logs">View all activity</button></header>
        ${attention.length ? `<div class="au-attention-list">${attention.map((item) => `<article class="au-attention-item is-${esc(item.tone)}"><span class="au-attention-mark"></span><div><small>${esc(item.label)}</small><b>${esc(item.title)}</b><p>${esc(item.detail)}</p><i>${esc(ago(item.at))}</i></div>${item.action}</article>`).join("")}</div>` : `<div class="au-clear-state"><span>✓</span><div><b>No intervention needed</b><p>New provider receipts, replies, decisions, exceptions, and due follow-ups will appear here automatically from real account records.</p></div></div>`}
      </section>
    </div>`;
}

function activityKind(row) {
  const value = `${row.who || ""} ${row.text || ""}`.toLowerCase();
  if (/reply|replied/.test(value)) return "Reply";
  if (/sent|delivered|submitted|provider/.test(value)) return "Delivery";
  if (/approval|decision|approve|declin/.test(value)) return "Decision";
  if (/fail|blocked|bounce|exception|risk/.test(value)) return "Exception";
  if (/lead|relationship|follow-up|crm|comms/.test(value)) return "CRM";
  return "Workflow";
}

function logsTab() {
  const providerRows = communicationSummary().receipts.map((record) => ({
    key: `receipt:${record.id}`,
    who: "Provider receipt",
    kind: record.status === "replied" ? "Reply" : ["bounced", "failed"].includes(record.status) ? "Exception" : "Delivery",
    text: `${communicationName(record)} · ${record.providerReceipt?.deliveryStatus || record.status} · ${Number(record.providerReceipt?.replyCount || 0)} replies`,
    at: record.providerReceipt?.lastEventAt || record.updatedAt || record.createdAt,
    verified: true,
  }));
  const activityRows = visible(store.state.activity || []).map((record) => ({
    key: `activity:${record.id}`,
    who: record.who || "Workspace",
    kind: activityKind(record),
    text: record.text || "Activity recorded.",
    at: record.at,
    verified: false,
  }));
  const rows = [...providerRows, ...activityRows].sort((left, right) => recordTime(right.at) - recordTime(left.at)).slice(0, 60);
  return `<div class="au-activity">
    <header class="au-activity-head"><div><p class="ch-eyebrow">Account activity</p><h3>What happened, in order</h3><p>Provider receipts are marked verified. Workspace activity is an account record and never presented as proof of external delivery.</p></div><span>${rows.length} recent</span></header>
    <div class="au-logs">${rows.length ? rows.map((row) => `<div class="au-log-row"><em class="au-log-kind">${esc(row.kind)}</em><div><b>${esc(row.who)}</b><span>${esc(row.text)}</span></div><i>${row.verified ? "Verified · " : ""}${esc(ago(row.at))}</i></div>`).join("") : `<div class="au-clear-state"><span>·</span><div><b>No account activity yet</b><p>Real workflow changes and provider receipts will appear here as they are recorded.</p></div></div>`}</div>
  </div>`;
}

function safetyTab() {
  const rules = [
    ["Saved plans are preparation", "Saving or marking a plan prepared keeps your mission and preferences. Enable supported server workflows with their live controls above."],
    ["Review the original", "The intake workflow creates internal tasks and review receipts. It sends and publishes nothing. Read the protected original before recording your review."],
    ["Pause new processing", "The live workflow's Pause control stops new processing. Existing tasks and reviews remain saved; an internal review does not complete the follow-up task."],
    ["Vacation preferences stay separate", "A saved plan's Vacation Mode preference does not start, pause or grant permission to a server workflow."],
    ["Workspace and source scope", "Each intake workflow belongs to its selected workspace and hosted form. Current owner or administrator access is required to manage it or inspect private originals."],
  ];
  return `<div class="au-safety">${rules.map(([t, d]) => `<article class="au-safety-card"><b>${esc(t)}</b><p>${esc(d)}</p></article>`).join("")}</div>`;
}

export function renderAutomation(el, opts = {}) {
  const priorWorkflow = runtimeWorkflowMounts.get(el), workflowIdentity = JSON.stringify([currentWs(), session.token?.() || '', session.get?.()?.sessionId || '', session.get?.()?.userId || '']);
  const retainWorkflow = priorWorkflow?.identity === workflowIdentity && priorWorkflow.controller.active();
  if (priorWorkflow && !retainWorkflow) priorWorkflow.controller.destroy();
  const notify = opts.notify || (() => {});
  const paint = () => renderAutomation(el, opts);
  const allowedTabIds = new Set(TABS.map(([id]) => id));
  if (!allowedTabIds.has(auTab)) auTab = "today";
  const agents = visible(store.state.agents || []);
  const automationAgents = agents.filter((a) => a.kind === "automation");
  const count = automationAgents.length;
  const prepared = automationAgents.filter((a) => a.status === "active").length;
  const pendingApprovals = visible(store.state.approvals || []).filter((approval) => approval.status === "pending");
  const risk = getAutomationRiskSummary();

  const panel = auTab === "today" ? todayTab({ pendingApprovals, risk })
    : auTab === "configured" ? configuredAutomationTab(agents)
    : auTab === "approvals" ? `<div class="au-embedded-workspace" data-au-decisions></div>`
    : auTab === "risk" ? `<div class="au-embedded-workspace" data-au-exceptions></div>`
    : auTab === "autopilot" ? autopilotDeveloperTab()
    : auTab === "recipes" ? recipesTab()
    : auTab === "logs" ? logsTab()
    : safetyTab();

  el.innerHTML = `
    <div class="au">
      <section class="au-control-plane">
        <div class="au-control-copy">
          <p class="ch-eyebrow">PhantomBot / unified control plane</p>
          <h2>One brain. Every workflow.</h2>
          <p>Choose the AI route once, then see what needs you, what ran, and what happened across every connected workflow.</p>
        </div>
        <details class="au-brain-details">
          <summary><span>AI routing & execution</span><small>PhantomBot Hybrid · models, loop, and action rules</small></summary>
          <div class="au-brain-control" data-au-brain-control></div>
        </details>
      </section>
      <div class="au-summary" aria-label="Automation summary">
        <span><b>${count}</b><i>Saved plans</i></span>
        <span><b>${prepared}</b><i>Marked prepared</i></span>
        <span><b>${pendingApprovals.length}</b><i>Decisions</i></span>
        <span><b>${risk.open}</b><i>Exceptions</i></span>
      </div>
      <div class="au-tabs-shell">
        <nav class="ml-tabs au-tabs" role="tablist">
          ${TABS.map(([id, label]) => {
            const total = id === "approvals" ? pendingApprovals.length : id === "risk" ? risk.open : null;
            return `<button class="ml-tab ${auTab === id ? "is-active" : ""}" type="button" role="tab" data-au-tab="${id}">${label}${total == null ? "" : `<b>${total}</b>`}</button>`;
          }).join("")}
        </nav>
        <button class="au-tabs-more" type="button" data-au-tabs-more hidden aria-label="Show more Automation sections">More <span>→</span></button>
      </div>
      <section class="bm-card au-card">${panel}</section>
      <div data-intake-workflow-manager></div>
    </div>`;

  const workflowSlot = el.querySelector('[data-intake-workflow-manager]');
  if (workflowSlot) {
    if (retainWorkflow) workflowSlot.replaceWith(priorWorkflow.node);
    else { const controller = renderIntakeWorkflows(workflowSlot, { getTenant: currentWs, getToken: () => session.token?.() || '', getSessionId: () => session.get?.()?.sessionId || '',
      getIdentity: () => JSON.stringify([session.token?.() || '', session.get?.()?.sessionId || '', session.get?.()?.userId || '']),
      onOpenIntake: () => window.dispatchEvent(new CustomEvent('pf:open-workspace-intake', { detail: { tenantId: currentWs() } })) }); runtimeWorkflowMounts.set(el, { node: workflowSlot, controller, identity: workflowIdentity }); }
  }
  renderOperatorMiniSettings(el.querySelector("[data-au-brain-control]"), { notify });
  if (auTab === "approvals") renderApprovals(el.querySelector("[data-au-decisions]"), paint);
  if (auTab === "risk") renderRiskWatch(el.querySelector("[data-au-exceptions]"), paint);

  if (auTab === "autopilot") loadAutopilotDiagnostics(el, paint);
  if (auTab === "autopilot") wireAutopilotDiagnostics(el, notify, paint);

  const tabRail = el.querySelector(".au-tabs");
  const tabShell = el.querySelector(".au-tabs-shell");
  const tabMore = el.querySelector("[data-au-tabs-more]");
  const syncTabOverflow = () => {
    if (!tabRail) return;
    const remaining = tabRail.scrollWidth - tabRail.clientWidth - tabRail.scrollLeft;
    tabRail.classList.toggle("can-scroll-left", tabRail.scrollLeft > 2);
    tabRail.classList.toggle("can-scroll-right", remaining > 2);
    tabShell?.classList.toggle("can-scroll-right", remaining > 2);
    if (tabMore) tabMore.hidden = remaining <= 2;
  };
  tabRail?.addEventListener("scroll", syncTabOverflow, { passive: true });
  tabMore?.addEventListener("click", () => {
    tabRail?.scrollBy({ left: Math.max(180, tabRail.clientWidth * .72), behavior: "smooth" });
  });
  window.requestAnimationFrame(syncTabOverflow);

  el.querySelectorAll("[data-au-tab]").forEach((btn) => btn.onclick = () => { auTab = btn.dataset.auTab; paint(); });
  el.querySelectorAll("[data-au-today]").forEach((btn) => btn.onclick = () => { auTab = btn.dataset.auToday; paint(); });
  el.querySelectorAll("[data-au-review]").forEach((btn) => btn.onclick = () => { auTab = "approvals"; paint(); });

  const toggleExpandedAutomation = (id) => {
    expandedAutomationId = expandedAutomationId === id ? null : id;
    paint();
  };
  el.querySelectorAll("[data-au-expand]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest(".au-row-switch, button, input, label, select, textarea, a")) return;
      toggleExpandedAutomation(row.dataset.auExpand);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest(".au-row-switch, button, input, label, select, textarea, a")) return;
      event.preventDefault();
      toggleExpandedAutomation(row.dataset.auExpand);
    });
  });
  el.querySelectorAll(".au-row-switch").forEach((sw) => {
    sw.addEventListener("click", (event) => event.stopPropagation());
    sw.addEventListener("pointerdown", (event) => event.stopPropagation());
    sw.addEventListener("keydown", (event) => event.stopPropagation());
  });
  el.querySelectorAll("[data-au-open]").forEach((btn) => {
    btn.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleExpandedAutomation(btn.dataset.auOpen);
    };
  });

  el.querySelector("[data-di-enabled-quick]")?.addEventListener("change", (event) => {
    const current = dailyIdeaState().config;
    const next = saveDailyIdeaAutomation({ ...current, enabled: !!event.target.checked });
    pushActivity("Automation", `${next.enabled ? "enabled" : "disabled"} ${next.name}.`, currentWs());
    store.save();
    notify("Automation", `${next.enabled ? "Turned on" : "Turned off"} "${next.name}".`);
    paint();
  });

  el.querySelectorAll("[data-au-enable]").forEach((input) => {
    input.onchange = () => {
      const agent = (store.state.agents || []).find((a) => a.id === input.dataset.auEnable);
      if (!agent) return;
      const nextStatus = input.checked ? "active" : "paused";
      agent.status = nextStatus;
      agent.updatedAt = new Date().toISOString();
      pushActivity("Automation", `marked saved plan "${agent.name}" as ${nextStatus === "active" ? "prepared" : "draft"}.`, agent.ws || currentWs());
      store.save();
      notify("Automation", `Saved "${agent.name}" as ${nextStatus === "active" ? "prepared" : "draft"}. Server workflow status is unchanged.`);
      paint();
    };
  });

  el.querySelector("[data-di-save]")?.addEventListener("click", () => {
    const current = dailyIdeaState().config;
    const profile = { ...current.profile };
    el.querySelectorAll("[data-di-profile]").forEach((input) => { profile[input.dataset.diProfile] = input.value || ""; });
    const next = saveDailyIdeaAutomation({
      ...current,
      name: (el.querySelector("[data-di-name]")?.value || current.name).trim().slice(0, 90) || current.name,
      enabled: current.enabled,
      count: Number(el.querySelector("[data-di-count]")?.value || current.count),
      style: el.querySelector("[data-di-style]")?.value || current.style,
      focus: el.querySelector("[data-di-focus]")?.value || current.focus,
      refreshHour: Number(el.querySelector("[data-di-hour]")?.value || current.refreshHour),
      contentTypes: String(el.querySelector("[data-di-content-types]")?.value || "").split(","),
      channels: String(el.querySelector("[data-di-channels]")?.value || "").split(","),
      autoClearDaily: true,
      profile,
    });
    refreshDailyIdeas();
    pushActivity("Automation", `updated ${next.name}: ${next.count} daily ideas, ${next.style} style, ${next.focus} focus.`, currentWs());
    store.save();
    notify("Automation", `Saved "${next.name}" and regenerated today's idea batch.`);
    paint();
  });

  el.querySelectorAll("[data-au-save-agent]").forEach((btn) => {
    btn.onclick = () => {
      const agent = (store.state.agents || []).find((a) => a.id === btn.dataset.auSaveAgent);
      if (!agent) return;
      const name = el.querySelector(`[data-au-edit-name="${CSS.escape(agent.id)}"]`)?.value.trim();
      const mission = el.querySelector(`[data-au-edit-mission="${CSS.escape(agent.id)}"]`)?.value.trim();
      if (name) agent.name = name.slice(0, 90);
      agent.mission = (mission || agent.mission || agent.role || "").slice(0, 500);
      agent.updatedAt = new Date().toISOString();
      pushActivity("Automation", `updated automation "${agent.name}".`, agent.ws || currentWs());
      store.save();
      notify("Automation", `Saved "${agent.name}".`);
      paint();
    };
  });

  el.querySelector("[data-di-refresh]")?.addEventListener("click", () => {
    const next = refreshDailyIdeas();
    pushActivity("Automation", `refreshed ${next.name} for today's Creator Hub ideas.`, currentWs());
    store.save();
    notify("Automation", `Refreshed today's ${next.count} ideas.`);
    paint();
  });

  el.querySelectorAll("[data-au-recipe]").forEach((btn) => {
    btn.onclick = () => {
      const recipe = RECIPES.find((r) => r.id === btn.dataset.auRecipe);
      if (!recipe) return;
      const ws = currentWs() === "phantomforce" ? "phantomforce" : currentWs();
      const a = {
        id: uid("agt"), ws, kind: "automation", source: "Recipe",
        name: recipe.name, mission: recipe.mission, status: "idle",
        allowedDuringVacation: true, requiresApprovalDuringVacation: true,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      };
      store.state.agents.unshift(a);
      store.state.approvals.unshift({
        id: uid("app"), ws, type: "automation",
        title: `Review saved plan: ${a.name}`, detail: a.mission,
        ref: a.id, status: "pending", requestedBy: "Recipe", at: new Date().toISOString(),
      });
      pushActivity("Automation", `drafted automation "${a.name}" from a recipe — waiting on approval.`, ws);
      // Switch tab and re-render on this closure's live element before store.save()/notify() —
      // notify() triggers a global store-change listener that can fully remount this page,
      // which would otherwise leave this call updating an already-detached DOM reference.
      auTab = "configured";
      expandedAutomationId = a.id;
      paint();
      store.save();
      notify("Automation", `Saved "${a.name}" as a draft plan. Review the plan before marking it prepared; server workflows use their own enable controls.`);
    };
  });

  el.querySelectorAll("[data-au-pause]").forEach((btn) => {
    btn.onclick = () => {
      const agent = (store.state.agents || []).find((a) => a.id === btn.dataset.auPause);
      if (!agent) return;
      agent.status = "paused";
      agent.updatedAt = new Date().toISOString();
      pushActivity("Automation", `marked saved plan "${agent.name}" as draft.`, agent.ws || currentWs());
      paint();
      store.save();
      notify("Automation", `Saved "${agent.name}" as draft. Server workflow status is unchanged.`);
    };
  });
  el.querySelectorAll("[data-au-resume]").forEach((btn) => {
    btn.onclick = () => {
      const agent = (store.state.agents || []).find((a) => a.id === btn.dataset.auResume);
      if (!agent) return;
      agent.status = "active";
      agent.updatedAt = new Date().toISOString();
      pushActivity("Automation", `marked saved plan "${agent.name}" as prepared.`, agent.ws || currentWs());
      paint();
      store.save();
      notify("Automation", `Saved "${agent.name}" as prepared. Server workflow status is unchanged.`);
    };
  });
  el.querySelectorAll("[data-au-vacation-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const agent = (store.state.agents || []).find((a) => a.id === btn.dataset.auVacationToggle);
      if (!agent) return;
      const nextAllowed = !(agent.allowedDuringVacation !== false);
      agent.allowedDuringVacation = nextAllowed;
      agent.updatedAt = new Date().toISOString();
      pushActivity("Automation", `${nextAllowed ? "allowed" : "blocked"} "${agent.name}" during Vacation Mode.`, agent.ws || currentWs());
      paint();
      store.save();
      notify("Automation", nextAllowed ? `"${agent.name}" is now allowed during Vacation Mode.` : `"${agent.name}" is now blocked during Vacation Mode.`);
    };
  });
  el.querySelectorAll("[data-au-del]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.auDel;
      const removed = (store.state.agents || []).find((a) => a.id === id);
      store.state.agents = (store.state.agents || []).filter((a) => a.id !== id);
      store.state.approvals = (store.state.approvals || []).filter((a) => a.ref !== id);
      if (removed) pushActivity("Automation", `removed automation "${removed.name}".`, removed.ws);
      paint();
      store.save();
    };
  });
}
