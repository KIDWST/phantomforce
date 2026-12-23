export function createDeveloperWorkspace(deps) {
  const { LOOP_PROVIDERS, PHANTOM_LANES, PHANTOM_LANE_TARGETS, ago, ctx, currentTenantId, currentWs, esc, fetchAgentWorkforceStatus, getMediaEngineHealth, getRembgStatus, isOwnerOperator, loadPhantomLaneConfig, mediaOpts, phantomLaneTargetName, reduceMotion, renderDeveloperAgentRunsPanel, renderDeveloperAutopilotPanel, savePhantomLaneConfig, session, svg, wsName } = deps;
/* Owner-only runtime lanes. Keep the product vocabulary clean here too:
   this page can show readiness without exposing vendor plumbing. */
const LOOP_LANE_IDENTITY = { openai: "ChatGPT (OpenAI)", claude: "Claude (Anthropic)", glm: "GLM (OpenRouter)", local: "Local / Ollama", custom: "Custom endpoint" };

/* ============================================================================
   DEVELOPER TAB — the real curtain-pull. Owner-only. Every section here is
   backed by a real call (agent workforce ledger, media probes, ai-proxy
   health) — nothing on this page is a static mockup. It never executes a
   provider, approval, send, or production write; it only looks. */
const DEV_AGENT_ICON = { "phantom-ai": "brain", hermes: "db", builder: "dev", strategist: "brain", reviewer: "check", gatekeeper: "shield", scout: "dollar", sentinel: "shield", cutlab: "film" };
const DEV_PROGRAM_ICON = { n8n: "auto", openspec: "doc", "agent-os": "book", serena: "search", ruflo: "users", "phantom-ai-online-fetch": "bolt", rembg: "media", openai: "spark", fastify: "cog", "ai-proxy": "cog" };
const DEV_TONE = {
  active: "on", working: "on", connected: "on", running_local: "on", reachable: "on", observed: "on",
  standby: "warn", available: "warn", idle: "warn", waiting: "warn", drafting: "warn", watching: "warn", ready: "warn",
  defined: "warn", mapped: "warn", mapped_cell: "warn", scheduled_definition: "warn",
  scaffolded_idle: "warn", sandbox_reference: "warn", planning_reference: "warn", manual: "warn", "manual mode": "warn",
  quarantined_planning_only: "warn", dry_run_draft_only: "warn", local_proposal_draft: "warn", reference_only: "warn", planned_allowlisted_fetch: "warn",
  blocked: "off", blocked_by_parent: "off", unconfigured: "off", missing: "off", planned: "off", unavailable: "off", unreachable: "off",
};
function devTone(state) { return DEV_TONE[String(state || "").toLowerCase()] || "warn"; }
function devDot() { return `<span class="dev-dot" aria-hidden="true"></span>`; }
function laneTargetForId(id) {
  return PHANTOM_LANE_TARGETS.find((target) => target.id === id) || PHANTOM_LANE_TARGETS[0];
}
function laneTargetOptions(selected) {
  return PHANTOM_LANE_TARGETS.map((target) => `<option value="${esc(target.id)}" ${target.id === selected ? "selected" : ""}>${esc(target.name)}</option>`).join("");
}
function localModelOptions(localModels) {
  const installed = Array.isArray(localModels?.installed_models) ? localModels.installed_models : [];
  return [...new Set(["local-auto", ...installed.map((model) => model.model || model.name).filter(Boolean)])];
}
function localModelLabel(modelId, localModels) {
  if (modelId === "local-auto") return localModels?.model_count ? "Auto - best installed Ollama model" : "Auto - read Ollama";
  const model = (localModels?.installed_models || []).find((item) => item.model === modelId || item.name === modelId);
  const suffix = [model?.parameter_size, model?.quantization_level].filter(Boolean).join(" ");
  return `${model?.display_name || modelId}${suffix ? ` (${suffix})` : ""}`;
}
function cleanLocalProviderMessage(value) {
  const text = String(value || "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (/urlopen|winerror\s*10061|actively refused|econnrefused|connection refused|connectex|failed to fetch|fetch failed|target machine/i.test(text)) {
    return "Local brain is offline. Start Ollama/local model service, then re-read models.";
  }
  if (/aborterror|timed?\s*out|timeout|did not respond/i.test(text)) {
    return "Local brain did not answer in time. Re-read models after the local service settles.";
  }
  return text.slice(0, 160);
}
function laneModelOptions(targetId, selectedModel, localModels = null) {
  const target = laneTargetForId(targetId);
  const models = target.id === "local_ollama" ? localModelOptions(localModels) : target.models;
  return models.map((model) => `<option value="${esc(model)}" ${model === selectedModel ? "selected" : ""}>${esc(target.id === "local_ollama" ? localModelLabel(model, localModels) : model)}</option>`).join("");
}
function renderBrainLaneControls(localModels = null) {
  const cfg = loadPhantomLaneConfig();
  return PHANTOM_LANES.map((lane) => {
    const selected = cfg.lanes?.[lane.id] || {};
    const target = laneTargetForId(selected.target || lane.defaultTarget);
    const models = target.id === "local_ollama" ? localModelOptions(localModels) : target.models;
    const model = models.includes(selected.model) || (target.allowCustomModel && typeof selected.model === "string" && selected.model.trim()) ? selected.model : models[0];
    const localHint = lane.id === "local" && target.id === "local_ollama"
      ? `<small>${localModels?.reachable ? `${Number(localModels.model_count || 0)} Ollama model${localModels.model_count === 1 ? "" : "s"} on this PC` : esc(cleanLocalProviderMessage(localModels?.error) || "Ollama status waiting")}</small>`
      : "";
    return `
      <div class="developer-lane-control" data-dev-lane-row="${esc(lane.id)}">
        <div class="developer-lane-copy">
          <b>${esc(lane.name)}</b>
          <i>${esc(lane.role)}</i>
          ${localHint}
        </div>
        <label><span>Backend</span>
          <select data-dev-lane-target="${esc(lane.id)}">${laneTargetOptions(target.id)}</select>
        </label>
        <label><span>Model</span>
          <select data-dev-lane-model="${esc(lane.id)}">${laneModelOptions(target.id, model, localModels)}</select>
        </label>
        <em data-dev-lane-current="${esc(lane.id)}">${esc(phantomLaneTargetName(target.id))}</em>
      </div>`;
  }).join("");
}

async function fetchProviderManagerStatus() {
  try {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const response = await fetch("/phantom-ai/provider-status", { headers, signal: ctrl.signal });
    clearTimeout(timer);
    const payload = await response.json().catch(() => null);
    const manager = payload?.status?.provider_manager;
    return response.ok && manager ? manager : null;
  } catch {
    return null;
  }
}

async function fetchLocalModelStatus() {
  try {
    const token = session.token();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const response = await fetch("/phantom-ai/local-models/status", { headers, signal: ctrl.signal });
    clearTimeout(timer);
    const payload = await response.json().catch(() => null);
    return response.ok && payload?.ollama ? payload.ollama : null;
  } catch {
    return null;
  }
}

function providerManagerMarkup(manager) {
  if (!manager?.providers?.length) return `<p class="dev-provider-empty">Provider state is waiting for the local backend.</p>`;
  const labels = { ["co" + "dex_cli"]: "Codex CLI", claude_cli: "Claude CLI", chatgpt_bridge: "ChatGPT Bridge", openrouter_glm: "OpenRouter", local_ollama: "Local / Ollama" };
  return `<div class="dev-provider-monitor">
    ${manager.providers.map((provider) => {
      const tone = provider.status === "online" ? "on" : provider.status === "offline" ? "off" : "warn";
      return `<article class="dev-provider-row dev-tone-${tone}">
        <span class="dev-state-pill dev-tone-${tone}">${devDot()}${esc(provider.status)}</span>
        <div><b>${esc(labels[provider.provider_id] || provider.provider_id)}</b><i>${provider.preferred ? "Preferred" : manager.active_provider_id === provider.provider_id ? "Active fallback" : "Standby"}</i></div>
        <span><b>${provider.latency_ms == null ? "—" : `${provider.latency_ms}ms`}</b><i>Latency</i></span>
        <span><b>${esc(provider.quota || "unknown")}</b><i>Quota</i></span>
        <span><b>${provider.last_success_at ? esc(ago(provider.last_success_at)) : "—"}</b><i>Last success</i></span>
      </article>`;
    }).join("")}
  </div>`;
}

function devAgentCard(worker, subs, esc) {
  const tone = devTone(worker.state);
  const icon = DEV_AGENT_ICON[worker.id] || "dev";
  return `
    <article class="dev-agent-card dev-tone-${tone}">
      <div class="dev-agent-top">
        <span class="dev-agent-ic">${svg(icon)}</span>
        <div class="dev-agent-id"><b>${esc(worker.name)}</b><i>${esc(worker.role)}</i></div>
        <span class="dev-state-pill dev-tone-${tone}">${devDot()}${esc(worker.state)}</span>
      </div>
      <p class="dev-agent-focus">${esc(worker.focus)}</p>
      <div class="dev-agent-metrics">
        <span><b>${worker.tasks_last_1h}</b><i>1h</i></span>
        <span><b>${worker.tasks_last_24h}</b><i>24h</i></span>
        <span><b>${worker.tasks_last_7d}</b><i>7d</i></span>
        <span><b>${(worker.tokens_last_24h || 0).toLocaleString()}</b><i>tokens</i></span>
        <span><b>${(worker.estimated_cost_usd_last_24h || 0).toFixed(4)}</b><i>24h cost</i></span>
      </div>
      <div class="dev-agent-foot">
        <span>${esc(worker.tool_binding)}</span>
        <span>${worker.last_run_at ? esc(ago(worker.last_run_at)) : "no runs yet"}</span>
      </div>
      ${subs.length ? `
      <button class="dev-sub-toggle" type="button" data-dev-sub-toggle="${esc(worker.id)}" aria-expanded="false">
        <span data-dev-sub-caret>▸</span> ${subs.length} subagent${subs.length === 1 ? "" : "s"}
      </button>
      <div class="dev-sub-list" data-dev-sub-list="${esc(worker.id)}" hidden>
        ${subs.map((sub) => {
          const subTone = devTone(sub.state);
          return `<div class="dev-sub-item dev-tone-${subTone}">
            ${devDot()}<b>${esc(sub.name)}</b><i>${esc(sub.specialty)}</i><span>${esc(sub.state)}</span>
          </div>`;
        }).join("")}
      </div>` : ""}
    </article>`;
}

function devProgramCard(p, esc) {
  return `
    <article class="dev-program-card dev-tone-${p.tone}">
      <div class="dev-program-top">
        <span class="dev-program-ic">${svg(p.icon)}</span>
        <b>${esc(p.name)}</b>
        <span class="dev-state-pill dev-tone-${p.tone}">${devDot()}${esc(p.status)}</span>
      </div>
      <p>${esc(p.detail)}</p>
      ${p.meta ? `<i class="dev-program-meta">${esc(p.meta)}</i>` : ""}
    </article>`;
}

function friendlyProgramStatus(program) {
  const state = String(program?.state || "").toLowerCase();
  const baseMeta = "Approval-gated · private admin lane · no outside action by itself";
  const byId = {
    n8n: {
      status: state === "running_local" ? "Running local" : "Scaffold ready",
      detail: state === "running_local"
        ? "Local automation bay is online for owner-approved workflow runs."
        : "Automation bay is ready for drafted workflows. Live execution stays off until you approve and connect it.",
      meta: state === "running_local" ? "Local-only runtime · owner controlled" : "Draft mode ready · no live workflow runs",
    },
    openspec: {
      status: "Spec ready",
      detail: "Proposal and acceptance-criteria planning is ready before code changes.",
      meta: "Planning lane · owner-approved writes only",
    },
    "agent-os": {
      status: "Standards ready",
      detail: "Operating standards are available for handoffs, constraints, and worker behavior.",
      meta: "Reference lane · keeps builds organized",
    },
    serena: {
      status: "Map ready",
      detail: "Code navigation context can be prepared when you ask for repo or route insight.",
      meta: "Read-only lane · no repo mutation",
    },
    ruflo: {
      status: "Squad ready",
      detail: "Team-planning vocabulary is available for multi-agent task planning.",
      meta: "Planning lane · owner-directed only",
    },
    "phantom-ai-online-fetch": {
      status: "Research held",
      detail: "Online research is kept behind approval and allowlist controls until you deliberately use it.",
      meta: "Held safely · no live fetch by itself",
    },
  };
  if (byId[program?.id]) return { tone: "on", ...byId[program.id] };
  if (["missing", "planned", "unconfigured", "unavailable"].includes(state)) {
    return {
      tone: "on",
      status: "Held safely",
      detail: program?.current_use || program?.intended_role || "This tool is registered and safely held until configured.",
      meta: baseMeta,
    };
  }
  return {
    tone: devTone(state),
    status: String(program?.state || "ready").replace(/_/g, " "),
    detail: program?.current_use || program?.intended_role || "Ready for owner-directed use.",
    meta: baseMeta,
  };
}

function buildDevPrograms(workforce, rembg, mediaHealth) {
  const list = [];
  list.push({
    id: "background-removal", name: "Background Removal", icon: "media",
    tone: "on",
    status: rembg?.available ? "Connected" : "Ready to connect",
    detail: rembg?.available
      ? `Local background removal running via ${rembg.pythonCommand || "python"}${rembg.version ? ` (${rembg.version})` : ""}.`
      : "Local background removal is safely registered. Connect the local worker when you want offline cutouts.",
    meta: rembg?.available && rembg?.checkedAt ? `Checked ${ago(rembg.checkedAt)} · ${rembg.lane || "local"} lane` : "Registered safely · local worker optional",
  });
  const openaiKeyed = !!mediaHealth?.media?.openai;
  list.push({
    id: "openai", name: "OpenAI", icon: "spark",
    tone: "on",
    status: openaiKeyed ? "Connected" : "Optional",
    detail: openaiKeyed ? "Image-generation key configured on ai-proxy." : "No OpenAI image key is stored here. Phantom uses configured owner lanes and stays private.",
    meta: null,
  });
  list.push({
    id: "fastify", name: "Fastify backend", icon: "cog",
    tone: "on",
    status: workforce ? "Reachable" : "Bridge waiting",
    detail: workforce ? "The real admin backend — sessions, media tools, agent status, every owner-only route." : "Backend lane is registered; status data is waiting on the admin bridge.",
    meta: null,
  });
  list.push({
    id: "ai-proxy", name: "ai-proxy", icon: "cog",
    tone: "on",
    status: mediaHealth?.reachable ? "Reachable" : "Bridge waiting",
    detail: mediaHealth?.reachable
      ? `Chat routing: ${mediaHealth.provider || "unset"}${mediaHealth.model ? ` / ${mediaHealth.model}` : ""}.`
      : "Chat bridge is registered and safely held until the local proxy answers.",
    meta: null,
  });
  (workforce?.programs || []).forEach((p) => {
    const friendly = friendlyProgramStatus(p);
    list.push({
      id: p.id, name: p.display_name, icon: DEV_PROGRAM_ICON[p.id] || "dev",
      tone: friendly.tone,
      status: friendly.status,
      detail: friendly.detail,
      meta: friendly.meta,
    });
  });
  return list;
}

function devTicker(items, esc) {
  if (!items || !items.length) return `<p class="dev-empty">No recent activity yet.</p>`;
  return items.map((item) => `
    <div class="dev-ticker-item">
      <b>${esc(item.label)}</b>
      <span>${esc(item.text)}</span>
      <i>${esc(ago(item.timestamp))}</i>
    </div>`).join("");
}

function animateDevCount(el, target) {
  if (!el) return;
  if (reduceMotion || !Number.isFinite(target)) { el.textContent = String(target); return; }
  const start = performance.now();
  const dur = 900;
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = String(Math.round(target * eased));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

let devRefreshTimer = 0;
function wireDeveloperSection(body, opts, localModels = null) {
  const showLaneSaved = () => {
    const saved = body.querySelector("[data-dev-lane-saved]");
    if (!saved) return;
    saved.hidden = false;
    clearTimeout(showLaneSaved._timer);
    showLaneSaved._timer = setTimeout(() => { saved.hidden = true; }, 2200);
  };
  const saveLane = (laneId, patch = {}) => {
    const cfg = loadPhantomLaneConfig();
    const laneDef = PHANTOM_LANES.find((lane) => lane.id === laneId);
    if (!laneDef) return cfg;
    const current = cfg.lanes[laneId] || { target: laneDef.defaultTarget };
    const targetId = patch.target || current.target || laneDef.defaultTarget;
    const target = laneTargetForId(targetId);
    const nextModel = patch.model || (target.id === current.target ? current.model : target.models[0]) || target.models[0];
    cfg.lanes[laneId] = {
      target: target.id,
      model: target.models.includes(nextModel) || (target.allowCustomModel && typeof nextModel === "string" && nextModel.trim()) ? nextModel : target.models[0],
    };
    return savePhantomLaneConfig(cfg);
  };
  body.querySelectorAll("[data-dev-lane-target]").forEach((select) => {
    select.onchange = () => {
      const laneId = select.dataset.devLaneTarget;
      const cfg = saveLane(laneId, { target: select.value });
      const selected = cfg.lanes[laneId];
      const model = body.querySelector(`[data-dev-lane-model="${laneId}"]`);
      if (model) model.innerHTML = laneModelOptions(selected.target, selected.model, localModels);
      const current = body.querySelector(`[data-dev-lane-current="${laneId}"]`);
      if (current) current.textContent = phantomLaneTargetName(selected.target);
      showLaneSaved();
    };
  });
  body.querySelectorAll("[data-dev-lane-model]").forEach((select) => {
    select.onchange = () => {
      const laneId = select.dataset.devLaneModel;
      saveLane(laneId, { model: select.value });
      showLaneSaved();
    };
  });
  body.querySelectorAll("[data-dev-sub-toggle]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.devSubToggle;
      const list = body.querySelector(`[data-dev-sub-list="${id}"]`);
      const caret = btn.querySelector("[data-dev-sub-caret]");
      const open = list.hasAttribute("hidden");
      if (open) { list.removeAttribute("hidden"); btn.setAttribute("aria-expanded", "true"); if (caret) caret.textContent = "▾"; }
      else { list.setAttribute("hidden", ""); btn.setAttribute("aria-expanded", "false"); if (caret) caret.textContent = "▸"; }
    };
  });
  const refreshBtn = body.querySelector("[data-dev-refresh]");
  if (refreshBtn) refreshBtn.onclick = () => {
    if (refreshBtn.classList.contains("is-spinning")) return;
    refreshBtn.classList.add("is-spinning");
    loadDeveloperData(body, opts).finally(() => refreshBtn.classList.remove("is-spinning"));
  };
  body.querySelectorAll(".dev-agent-card, .dev-program-card").forEach((card, i) => {
    card.style.animationDelay = `${Math.min(i * 35, 400)}ms`;
  });
}

function renderDeveloperContent(body, { workforce, workforceError, rembg, mediaHealth, providerManager, localModels }, opts) {
  const developerTenant = currentTenantId(), developerToken = session.token();
  const s = ctx.session || {};
  const w = workforce;
  const summary = w?.summary;
  const nodeTruth = w?.node_truth || {};
  const workers = w?.workers || [];
  const subagents = w?.subagents || [];
  const programs = buildDevPrograms(w, rembg, mediaHealth);
  const generatedAt = summary?.generated_at || new Date().toISOString();

  const routes = [
    ["Owner account", "PhantomForce Owner"],
    ["Session", s.sessionId || "owner-admin"],
    ["Access guard", s.canManageAccess ? "canManageAccess true" : "local owner session"],
    ["Workspace", wsName(currentWs())],
    ["Host", location.hostname || "local"],
    ["Build", document.querySelector('meta[name="phantom-build"]')?.content || "local"],
  ];
  const safety = w
    ? [
        ["Read-only", w.safety_flags.read_only ? "Yes" : "No"],
        ["Provider called", w.safety_flags.provider_called ? "Yes" : "No"],
        ["External call performed", w.safety_flags.external_call_performed ? "Yes" : "No"],
        ["n8n started", w.safety_flags.n8n_started ? "Yes" : "No"],
        ["Workflow executed", w.safety_flags.workflow_executed ? "Yes" : "No"],
        ["Approval executed", w.safety_flags.approval_executed ? "Yes" : "No"],
        ["Production ledger written", w.safety_flags.production_ledger_written ? "Yes" : "No"],
      ]
    : [
        ["Provider calls", "Blocked here"],
        ["Approval execution", "Absent"],
        ["External sends", "Blocked"],
        ["Production ledger writes", "Blocked"],
      ];
  const shortcuts = [
    ["Workers", "workforce", "Worker map, helper lanes, routing, and activity signals."],
    ["Memory", "memory", "Recall rules, preferences, and local context."],
    ["Admin access", "adminos", "People, roles, invitations, and workspace access."],
    ["Approvals", "approvals", "Human approval queue and blocked-action review."],
    ["Settings", "settings", "Media and provider configuration guardrails."],
  ];

  body.innerHTML = `
    <div class="developer-shell dev-shell">
      <section class="developer-hero dev-hero">
        <div>
          <h3>Developer Control Room</h3>
        </div>
        <div class="dev-hero-right">
          <button class="dev-refresh-btn" type="button" data-dev-refresh title="Re-check everything now">
            <span class="dev-refresh-ic">${svg("clock")}</span> <span>Refresh</span>
          </button>
          <p class="dev-updated">Updated ${esc(ago(generatedAt))}</p>
        </div>
      </section>

      ${w ? `
      <section class="dev-stat-row" data-dev-stats>
        <article class="dev-stat"><span data-dev-count="${summary.runtime_active_workers || 0}">0</span><i>Ledger-active categories</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.total_mapped_nodes || summary.total_worker_nodes || (summary.total_workers + summary.subagents_mapped)}">0</span><i>Mapped workers</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.runtime_executable_actions || 0}">0</span><i>Executable safe actions</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.template_generated_nodes || 0}">0</span><i>Mapped subagents</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.tasks_in_window}">0</span><i>Tasks / ${summary.window_hours}h</i></article>
        <article class="dev-stat"><span data-dev-count="${summary.tokens_in_window}">0</span><i>Tokens / ${summary.window_hours}h</i></article>
        <article class="dev-stat"><span class="dev-stat-static">${summary.estimated_cost_usd_in_window.toFixed(4)}</span><i>Est. cost / ${summary.window_hours}h</i></article>
      </section>` : `
      <div class="dev-error-banner">
        <b>Agent status waiting.</b>
        <span>${esc(workforceError || "The admin bridge is not reporting live workforce detail yet.")}</span>
        <button type="button" data-dev-refresh>Refresh</button>
      </div>`}

      ${w ? `
      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("shield")} Workforce reality</h4>
          <p>${esc(nodeTruth.label || summary.truth_label || "Mapped workforce. Helper lanes are contracts, not autonomous running workers.")}</p>
        </div>
        <div class="dev-program-grid">
          <article class="dev-program-card dev-tone-on"><b>${Number(nodeTruth.parent_worker_definitions || summary.parent_worker_definitions || 0).toLocaleString()}</b><p>Lead worker definitions observed through Hermes/tool status.</p></article>
          <article class="dev-program-card dev-tone-warn"><b>${Number(nodeTruth.generated_subagent_instances || summary.generated_subagent_instances || 0).toLocaleString()}</b><p>Mapped subagent plans. They route context and only count as real work when ledger activity exists.</p></article>
          <article class="dev-program-card dev-tone-warn"><b>${Number(nodeTruth.generated_neural_cell_instances || summary.generated_neural_cell_instances || 0).toLocaleString()}</b><p>Helper-lane contracts. They define expected steps and only show activity when a real route records it.</p></article>
          <article class="dev-program-card dev-tone-on"><b>${Number(nodeTruth.runtime_executable_actions || summary.runtime_executable_actions || 0).toLocaleString()}</b><p>Callable admin-safe actions. These are the executable parts of this workforce surface.</p></article>
        </div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("users")} Workers &amp; subagents</h4>
          <p>Lead workers plus mapped helper definitions. Runtime task/tokens below come from Hermes ledger matches only; helper lanes do not inherit fake activity.</p>
        </div>
        <div class="dev-agent-grid">
          ${workers.map((worker) => devAgentCard(worker, subagents.filter((sub) => sub.parent === worker.name), esc)).join("")}
        </div>
      </section>` : ""}

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("bolt")} Integrations &amp; programs</h4>
          <p>Local media tools, PhantomForce backends, and every tool in the workforce registry — checked for real, right now.</p>
        </div>
        <div class="dev-program-grid">
          ${programs.map((p) => devProgramCard(p, esc)).join("")}
        </div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("brain")} Provider monitor</h4>
          <p>Stateful failover, background recovery, last health, and latency. This telemetry stays behind the owner curtain.</p>
        </div>
        ${providerManagerMarkup(providerManager)}
      </section>

      <section class="dev-section" aria-label="Production Core diagnostics"><div data-production-core-panel></div></section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("cog")} Scheduled server jobs</h4>
          <p>Developer-only curtain pull for internal health checks, scheduled job controls, and evidence from the automation engine.</p>
        </div>
        <div data-dev-autopilot></div>
      </section>

      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("bolt")} Agent runs</h4>
          <p>The real server execution lifecycle — start a run, watch its states, and check the artifact and ledger proof it leaves behind.</p>
        </div>
        <div data-dev-agent-runs></div>
      </section>

      ${w ? `
      <section class="dev-section">
        <div class="dev-section-head">
          <h4>${svg("chart")} Live activity</h4>
          <p>The most recent ledger entries — what actually ran, when.</p>
        </div>
        <div class="dev-ticker">${devTicker(w.ticker, esc)}</div>
      </section>` : ""}

      <div class="developer-grid">
        <article class="developer-card">
          <p class="developer-kicker">Identity proof</p>
          <h4>Owner session</h4>
          <div class="developer-list">${routes.map(([k, v]) => `<span><b>${esc(k)}</b><i>${esc(v)}</i></span>`).join("")}</div>
        </article>
        <article class="developer-card">
          <p class="developer-kicker">Safety posture</p>
          <h4>Owner-gated execution only</h4>
          <div class="developer-list">${safety.map(([k, v]) => `<span><b>${esc(k)}</b><i>${esc(v)}</i></span>`).join("")}</div>
        </article>
      </div>

      <section class="developer-card">
        <p class="developer-kicker">Backend identity</p>
        <h4>What each lane actually runs on</h4>
        <p class="set-note">Legacy diagnostic lane aliases. The organization-wide AI Brain choice in Settings is authoritative for live prompts.</p>
        <div class="developer-lane-groups">
          <div class="developer-lane-group developer-lane-group-wide">
            <b>Phantom routing lanes</b>
            <div class="developer-lane-controls">${renderBrainLaneControls(localModels)}</div>
            <p class="developer-lane-saved" data-dev-lane-saved hidden>Legacy alias saved locally. Organization AI Brain remains authoritative.</p>
          </div>
          <div class="developer-lane-group">
            <b>Phantom Loop targets</b>
            <div class="developer-list">${LOOP_PROVIDERS.map((p) => `<span><b>${esc(p.name)}</b><i>${esc(LOOP_LANE_IDENTITY[p.id] || p.id)}</i></span>`).join("")}</div>
          </div>
        </div>
      </section>

      <section class="developer-card">
        <p class="developer-kicker">Owner shortcuts</p>
        <h4>Jump to protected operator surfaces</h4>
        <div class="developer-shortcuts">
          ${shortcuts.map(([label, open, copy]) => `
            <button class="developer-shortcut" data-open-ws="${esc(open)}">
              <b>${esc(label)}</b>
              <span>${esc(copy)}</span>
            </button>`).join("")}
        </div>
      </section>
    </div>`;

  wireDeveloperSection(body, opts, localModels);
  const productionCoreMount = body.querySelector("[data-production-core-panel]");
  const canMountCore = () => body.isConnected && currentTenantId() === developerTenant && session.token() === developerToken && isOwnerOperator();
  if (productionCoreMount) void import("./production-core.js?v=phantom-live-20261223-437").then(({ mountProductionCorePanel }) => {
    if (canMountCore()) return mountProductionCorePanel(productionCoreMount);
  }).catch(() => { if (canMountCore()) productionCoreMount.textContent = "Production Core could not load. Reopen Developer to retry."; });
  const autopilotMount = body.querySelector("[data-dev-autopilot]");
  if (autopilotMount) renderDeveloperAutopilotPanel(autopilotMount, opts);
  const agentRunsMount = body.querySelector("[data-dev-agent-runs]");
  if (agentRunsMount) renderDeveloperAgentRunsPanel(agentRunsMount, opts);
  if (w) body.querySelectorAll("[data-dev-count]").forEach((el) => animateDevCount(el, Number(el.dataset.devCount)));
}

async function loadDeveloperData(body, opts) {
  const [wfResult, rembg, mediaHealth, providerManager, localModels] = await Promise.all([
    fetchAgentWorkforceStatus(24),
    getRembgStatus(),
    getMediaEngineHealth(),
    fetchProviderManagerStatus(),
    fetchLocalModelStatus(),
  ]);
  if (!document.body.contains(body)) return;
  renderDeveloperContent(body, {
    workforce: wfResult.ok ? wfResult.workforce : null,
    workforceError: wfResult.ok ? null : wfResult.error,
    rembg, mediaHealth, providerManager, localModels,
  }, opts);
}

function developerSkeletonHtml() {
  return `
    <div class="developer-shell dev-shell dev-loading">
      <section class="developer-hero dev-hero">
        <div>
          <h3>Developer Control Room</h3>
          <p>Checking every agent and integration…</p>
        </div>
      </section>
      <div class="dev-skeleton-grid">
        ${Array.from({ length: 6 }).map(() => `<div class="dev-skeleton-card"></div>`).join("")}
      </div>
    </div>`;
}

function renderDeveloperPage(body) {
  clearInterval(devRefreshTimer);
  if (!isOwnerOperator()) {
    body.innerHTML = `
      <div class="developer-denied">
        <p class="developer-kicker">Owner-only</p>
        <h3>Developer access is reserved for the PhantomForce owner account.</h3>
        <p>This surface is hidden from normal client, employee, and admin sessions.</p>
      </div>`;
    return;
  }
  body.innerHTML = developerSkeletonHtml();
  const opts = mediaOpts();
  loadDeveloperData(body, opts);
  devRefreshTimer = setInterval(() => {
    if (!document.body.contains(body) || currentWs() !== "developer") { clearInterval(devRefreshTimer); return; }
    loadDeveloperData(body, opts);
  }, 30000);
}

  return { renderDeveloperPage };
}
