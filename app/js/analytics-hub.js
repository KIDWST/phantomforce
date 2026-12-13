/* Unified, data-honest analytics. Dated records render as trends; cumulative
   product counters remain explicitly labelled aggregates instead of being
   expanded into invented history. */
import {
  store, session, currentTenantId, moneyView, fmtMoney,
  workspaceStorageGetItem, workspaceStorageSetItem,
} from "./store.js?v=phantom-live-20261213-388";
import { renderAnalytics as renderSocialAnalytics, productAnalyticsRows, kpi, K } from "./contenthub.js?v=phantom-live-20261213-388";
import { mountManagedGrowthReport } from "./managedgrowth.js?v=phantom-live-20261213-388";
import { renderCompetitorIntelligence } from "./competitor-intelligence.js?v=phantom-live-20261213-388";
import { createAnalyticsSourceClient, readAnalyticsBrowserSources, analyticsImportKey } from "./analytics-source-client.js?v=phantom-live-20261213-388";
import { mountWorkflowActivity } from "./workflow-activity.js?v=phantom-live-20261213-388";
import { METRICOOL_APP_ORIGIN, renderMetricoolAnalytics } from "./metricool-analytics.js?v=phantom-live-20261213-388";

const LAST_DOMAIN_KEY = "pf.analytics.lastDomain.v2";
// ChicagoShots starts on its existing Metricool connection. Keep its earlier
// preference separate so the former native default does not carry over.
const CHICAGOSHOTS_LAST_DOMAIN_KEY = "pf.analytics.lastDomain.v3";
const DOMAIN_COLORS = { pulse: "#63e2a9", store: "#39c98f", games: "#7c6cf0", custom: "#4ea1ff", social: "#ffb86b", money: "#f4c95d", intelligence: "#ff687d" };

function esc(value = "") {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmtCustomValue(value, unit) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "Unavailable";
  const n = value;
  if (unit === "dollars") return `$${n.toLocaleString()}`;
  if (unit === "percent") return `${n}%`;
  return n.toLocaleString();
}

function authHeaders(extra = {}) {
  const token = typeof session?.token === "function" ? session.token() : "";
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

async function fetchGamesAnalytics() {
  const params = new URLSearchParams();
  const tenantId = currentTenantId?.();
  if (tenantId) params.set("tenant_id", tenantId);
  const response = await fetch(`/api/phantomplay/v2/developer/analytics?${params.toString()}`, { headers: authHeaders() });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload?.error === "string" ? payload.error : `Games analytics failed (${response.status}).`);
  return payload;
}

function availableDomains(sources = [], tenantId = currentTenantId()) {
  const domains = [
    { id: "social", label: "Social Media" },
    { id: "pulse", label: "Business Overview" },
    { id: "store", label: "Campaign Commerce" },
    { id: "money", label: "Revenue" },
    { id: "intelligence", label: "Competitor Marketing" },
    { id: "games", label: "Game Analytics" },
  ];
  if (tenantId !== "occasionally-odd") domains.push({ id: "workflows", label: "Internal workflows" });
  if (tenantId === "client-chicagoshots") {
    domains[0].label = "Direct social analytics";
    domains.unshift({ id: "metricool", label: "Metricool analytics" });
  }
  for (const source of sources.filter(source => !source.archived)) domains.push({ id: `custom:${source.id}`, label: source.label });
  return domains;
}

function preferredInitialDomain(domains, saved) {
  const ids = new Set(domains.map((domain) => domain.id));
  if (saved && ids.has(saved)) return saved;
  if (ids.has("metricool")) return "metricool";
  return ids.has("social") ? "social" : (domains[0]?.id || "social");
}

function domainBarChart(rows, { emptyTitle, emptyBody, ariaLabel = "Metric comparison" } = {}) {
  if (!rows.length) {
    return `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>${esc(emptyTitle || "No data yet")}</b><span>${esc(emptyBody || "")}</span></div></div>`;
  }
  const max = Math.max(1, ...rows.map((row) => Number(row.value) || 0));
  return `<div class="an-rank-chart" role="list" aria-label="${esc(ariaLabel)}">${rows.map((row, index) => {
    const width = Number(row.value) > 0 ? Math.max(2, Math.round(Number(row.value) / max * 100)) : 0;
    return `<button class="an-rank-row" type="button" role="listitem" data-an-insight="${esc(row.detail || `${row.label}: ${row.display ?? row.value}`)}">
      <span class="an-rank-order">${String(index + 1).padStart(2, "0")}</span>
      <span class="an-rank-label"><i class="ch-dot" style="background:${row.color}"></i>${esc(row.label)}</span>
      <span class="an-rank-track"><span style="width:${width}%;background:${row.color}"></span></span>
      <b>${esc(row.display ?? row.value)}</b>
    </button>`;
  }).join("")}</div>`;
}

function domainFunnel(stages = [], { emptyTitle = "No funnel data yet" } = {}) {
  if (!stages.length) {
    return `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>${esc(emptyTitle)}</b></div></div>`;
  }
  const first = Number(stages[0]?.value) || 0;
  const scale = Math.max(1, ...stages.map((stage) => Number(stage.value) || 0));
  return `<div class="an-funnel" aria-label="Conversion funnel">${stages.map((stage, index) => {
    const value = Number(stage.value) || 0;
    const previous = index ? Number(stages[index - 1].value) || 0 : first;
    const rate = index && previous > 0 ? value / previous * 100 : null;
    return `<div class="an-funnel-stage">
      <div class="an-funnel-copy"><span>${esc(stage.label)}</span><b>${esc(stage.display ?? K(value))}</b><i>${index ? rate === null ? "Rate unavailable" : `${rate.toFixed(1)}% from prior stage` : "Top of funnel"}</i></div>
      <span class="an-funnel-bar"><i style="width:${Math.max(0, Math.min(100, value / scale * 100))}%;background:${stage.color || DOMAIN_COLORS.pulse}"></i></span>
    </div>`;
  }).join("")}</div>`;
}

function rangeDays(range) {
  return range === "7" ? 7 : range === "90" ? 90 : 30;
}

function dayKey(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

function datedBuckets(records = [], range = "30", valueFor = (record) => Number(record.value) || 0) {
  const days = rangeDays(range);
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: days }, (_, index) => {
    const date = new Date(end);
    date.setDate(end.getDate() - (days - index - 1));
    return { date: date.toISOString().slice(0, 10), value: 0 };
  });
  const byDate = new Map(buckets.map((point) => [point.date, point]));
  records.forEach((record) => {
    const point = byDate.get(dayKey(record.date || record.createdAt));
    if (point) point.value += valueFor(record);
  });
  return buckets;
}

function domainLineChart(series = [], { emptyTitle = "No historical data yet", emptyBody = "", range = "30", recordedDates = false, chartWidth = 920 } = {}) {
  const visibleSeries = series.filter((item) => Array.isArray(item.points) && item.points.some((point) => typeof point.value === "number" && Number.isFinite(point.value) && (recordedDates || point.value !== 0)));
  if (!visibleSeries.length) {
    return `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>${esc(emptyTitle)}</b><span>${esc(emptyBody)}</span></div></div>`;
  }
  const width = recordedDates ? chartWidth : 920;
  const height = recordedDates && width < 620 ? 240 : 300;
  const pad = recordedDates ? { left: 48, right: 16, top: 24, bottom: 46 } : { left: 58, right: 22, top: 24, bottom: 42 };
  const all = visibleSeries.flatMap((item) => item.points.map((point) => Number(point.value) || 0));
  const min = Math.min(0, ...all);
  const max = Math.max(1, ...all);
  const span = Math.max(1, max - min);
  const count = Math.max(2, ...visibleSeries.map((item) => item.points.length));
  const endDay = new Date().toISOString().slice(0, 10), endTime = Date.parse(endDay + "T00:00:00Z"), startTime = endTime - (rangeDays(range) - 1) * 86400000;
  const x = (index, point) => pad.left + (recordedDates ? (Date.parse(point.date + "T00:00:00Z") - startTime) / Math.max(86400000, endTime - startTime) : index / (count - 1)) * (width - pad.left - pad.right);
  const y = (value) => pad.top + (max - Number(value || 0)) / span * (height - pad.top - pad.bottom);
  const ticks = Array.from({ length: 5 }, (_, index) => max - span * index / 4);
  const fmtAxis = (value) => Math.abs(value) >= 1000 ? K(value) : Number(value.toFixed(recordedDates && Math.abs(max) < 10 ? 2 : 0)).toLocaleString();
  return `<div class="an-line-chart" data-an-line-chart${recordedDates ? " data-recorded-dates" : ""}>
    <div class="an-chart-legend">${visibleSeries.map((item) => `<span><i style="background:${item.color}"></i>${esc(item.label)}</span>`).join("")}<output data-an-chart-readout>Hover or focus a point</output></div>
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${rangeDays(range)} day analytics trend">
      ${ticks.map((tick) => `<g class="an-grid-line"><line x1="${pad.left}" y1="${y(tick)}" x2="${width - pad.right}" y2="${y(tick)}"/><text x="${pad.left - 10}" y="${y(tick) + 4}">${esc(fmtAxis(tick))}</text></g>`).join("")}
      ${visibleSeries.map((item) => {
        const path = item.points.map((point, index) => `${index && (!recordedDates || Date.parse(point.date) - Date.parse(item.points[index - 1].date) === 86400000) ? "L" : "M"} ${x(index, point).toFixed(1)} ${y(point.value).toFixed(1)}`).join(" ");
        return `<g class="an-series" style="--series:${item.color}">
          <path d="${path}"/>
          ${item.points.map((point, index) => `<circle cx="${x(index, point)}" cy="${y(point.value)}" r="5" tabindex="0" data-an-point data-label="${esc(item.label)}" data-date="${esc(point.date)}" data-value="${esc(item.format ? item.format(point.value) : K(point.value))}"><title>${esc(item.label)} · ${point.date}: ${item.format ? esc(item.format(point.value)) : esc(K(point.value))}</title></circle>`).join("")}
        </g>`;
      }).join("")}
      <text class="an-axis-start" x="${pad.left}" y="${height - 12}">${esc(recordedDates ? new Date(startTime).toISOString().slice(0, 10) : visibleSeries[0].points[0]?.date || "")}</text>
      <text class="an-axis-end" x="${width - pad.right}" y="${height - 12}">${esc(recordedDates ? endDay : visibleSeries[0].points.at(-1)?.date || "")}</text>
    </svg>
  </div>`;
}

function domainCardHtml({ eyebrow, title, status, chartHtml, secondaryHtml = "", kpisHtml, detailsHtml, coverage = "" }) {
  return `<div class="an">
    <section class="an-analysis-head">
      <div><p class="ch-eyebrow">${esc(eyebrow)}</p><h2>${esc(title)}</h2>${coverage ? `<p>${esc(coverage)}</p>` : ""}</div>
      ${status ? `<span class="an-live-label">${esc(status)}</span>` : ""}
    </section>
    <section class="an-visual-grid ${secondaryHtml ? "has-secondary" : ""}">
      <div class="an-primary-visual">
        ${chartHtml}
      </div>
      ${secondaryHtml ? `<aside class="an-secondary-visual">${secondaryHtml}</aside>` : ""}
    </section>
    ${kpisHtml ? `<div class="ch-kpis an-kpis">${kpisHtml}</div>` : ""}
    <div class="an-insight-strip" aria-live="polite"><span>Explore</span><output data-an-insight-output>Select or hover a data point for detail.</output></div>
    ${detailsHtml || ""}
  </div>`;
}

function wireAnalyticsInteractions(root) {
  const output = root.querySelector("[data-an-insight-output]");
  root.querySelectorAll("[data-an-insight]").forEach((node) => {
    const show = () => { if (output) output.textContent = node.dataset.anInsight || ""; };
    node.addEventListener("mouseenter", show);
    node.addEventListener("focus", show);
    node.addEventListener("click", show);
  });
  root.querySelectorAll("[data-an-point]").forEach((point) => {
    const show = () => {
      const text = `${point.dataset.label} · ${point.dataset.date}: ${point.dataset.value}`;
      const readout = point.closest("[data-an-line-chart]")?.querySelector("[data-an-chart-readout]");
      if (readout) readout.textContent = text;
      if (output) output.textContent = text;
    };
    point.addEventListener("mouseenter", show);
    point.addEventListener("focus", show);
  });
}

function recordedProductSummary(rows) {
  const known = (key) => rows.filter((row) => typeof row[key] === "number" && Number.isFinite(row[key]) && row[key] >= 0);
  const viewRows = known("views");
  const clickRows = known("clicks");
  const paired = viewRows.filter((row) => typeof row.clicks === "number" && Number.isFinite(row.clicks) && row.clicks >= 0);
  const pairedViews = paired.reduce((sum, row) => sum + row.views, 0);
  const pairedClicks = paired.reduce((sum, row) => sum + row.clicks, 0);
  return {
    views: viewRows.length ? viewRows.reduce((sum, row) => sum + row.views, 0) : null,
    clicks: clickRows.length ? clickRows.reduce((sum, row) => sum + row.clicks, 0) : null,
    viewCount: viewRows.length,
    clickCount: clickRows.length,
    pairedCount: paired.length,
    pairedViews,
    pairedClicks,
    clickRate: pairedViews > 0 ? pairedClicks / pairedViews * 100 : null,
  };
}
const productCount = (value) => value === null || value === undefined ? "Unavailable" : K(value);
const productRate = (value) => value === null || value === undefined ? "Unavailable" : `${value.toFixed(1)}%`;

function renderPulseDomain(root, view = "overview", customSources = [], customReady = true) {
  const productRows = productAnalyticsRows();
  const customPoints = customSources.reduce((sum, source) => sum + (Array.isArray(source.points) ? source.points.length : 0), 0);
  const summary = recordedProductSummary(productRows);
  const rows = productRows.filter((row) => row.views !== null).map((row) => ({
    label: row.name,
    value: row.views,
    display: K(row.views),
    color: DOMAIN_COLORS.store,
    detail: `${row.name}: ${productCount(row.views)} recorded views, ${productCount(row.clicks)} recorded clicks.`,
  }));
  const funnel = domainFunnel(summary.pairedCount ? [
    { label: "Recorded views", value: summary.pairedViews, color: DOMAIN_COLORS.store },
    { label: "Recorded clicks", value: summary.pairedClicks, color: DOMAIN_COLORS.pulse },
  ] : [], { emptyTitle: "No paired view and click counters" });
  const noTrend = domainLineChart([], {
    emptyTitle: "Historical store events are not connected",
    emptyBody: "The current product records contain cumulative counters only. Connect dated storefront events to unlock a real trend.",
  });
  const chartHtml = view === "trend" ? noTrend : domainBarChart(rows, { emptyTitle: "No product activity yet", ariaLabel: "Product views ranking" });
  root.innerHTML = domainCardHtml({
    eyebrow: "Operations overview",
    title: "Performance snapshot",
    status: "Aggregate coverage",
    coverage: "Recorded cumulative product counters. No daily history is inferred from totals.",
    chartHtml,
    secondaryHtml: view === "overview" ? funnel : "",
    kpisHtml: `${kpi("Recorded views", productCount(summary.views), `${summary.viewCount}/${productRows.length} products reporting`)}${kpi("Recorded clicks", productCount(summary.clicks), `${summary.clickCount}/${productRows.length} products reporting`)}${kpi("View → click", productRate(summary.clickRate), `${summary.pairedCount} products with both counters`)}${kpi("Saved sources", customReady ? String(productRows.length + customSources.length) : "Unavailable", customReady ? `${customPoints} saved or linked values` : "Shared custom sources could not be verified")}`,
  });
  wireAnalyticsInteractions(root);
}

function renderStoreDomain(root, view = "overview") {
  const rows = productAnalyticsRows();
  const bars = rows.filter((row) => row.views !== null).map((row) => ({
    label: row.name,
    value: row.views,
    display: K(row.views),
    color: DOMAIN_COLORS.store,
    detail: `${row.name}: ${productCount(row.views)} recorded views, ${productCount(row.clicks)} recorded clicks.`,
  }));
  const summary = recordedProductSummary(rows);
  const trend = domainLineChart([], {
    emptyTitle: "No dated storefront events",
    emptyBody: "Product totals are available, but a trustworthy time series requires dated view and click events.",
  });
  root.innerHTML = domainCardHtml({
    eyebrow: "PhantomStore",
    title: "Product performance",
    status: `${rows.length} products`,
    coverage: "Recorded product counters; customer payments are not connected here.",
    chartHtml: view === "trend" ? trend : domainBarChart(bars, { emptyTitle: "No product views yet", ariaLabel: "Product performance ranking" }),
    secondaryHtml: view === "overview" ? domainFunnel(summary.pairedCount ? [
      { label: "Recorded views", value: summary.pairedViews, color: DOMAIN_COLORS.store },
      { label: "Recorded clicks", value: summary.pairedClicks, color: DOMAIN_COLORS.pulse },
    ] : [], { emptyTitle: "No paired view and click counters" }) : "",
    kpisHtml: `${kpi("Recorded views", productCount(summary.views), `${summary.viewCount}/${rows.length} products reporting`)}${kpi("Recorded clicks", productCount(summary.clicks), `${summary.clickCount}/${rows.length} products reporting`)}${kpi("Click rate", productRate(summary.clickRate), `${summary.pairedCount} products with both counters`)}${kpi("Products", String(rows.length), "saved product records")}`,
    detailsHtml: `<details class="an-connections">
      <summary><b>Product detail</b><span>${rows.length} saved</span></summary>
      <section class="an-channel-list">
        ${rows.map((row) => `<article class="an-channel-row">
          <div class="an-channel-id"><span class="ch-dot" style="background:${DOMAIN_COLORS.store}"></span><span><b>${esc(row.name)}</b><i>${esc(row.lane)}</i></span></div>
          <div class="an-channel-metrics"><span><b>${productCount(row.views)}</b>recorded views</span><span><b>${productCount(row.clicks)}</b>recorded clicks</span><span><b>Unavailable</b>verified customer revenue</span></div>
        </article>`).join("")}
      </section>
    </details>`,
  });
  wireAnalyticsInteractions(root);
}

async function renderGamesDomain(root, view = "overview") {
  root.innerHTML = domainCardHtml({ eyebrow: "PhantomPlay", title: "Loading game analytics…", chartHtml: `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>Loading…</b></div></div>` });
  try {
    const data = await fetchGamesAnalytics();
    const games = Array.isArray(data.games) ? data.games : [];
    const bars = games.map((g) => ({ label: g.title || g.gameId, value: g.plays || 0, display: K(g.plays || 0), color: DOMAIN_COLORS.games }));
    const totalPlays = games.reduce((sum, g) => sum + Number(g.plays || 0), 0);
    const totalPlayers = games.reduce((sum, g) => sum + Number(g.players || 0), 0);
    const avgSession = games.length ? Math.round((games.reduce((sum, g) => sum + Number(g.avgSessionMinutes || 0), 0) / games.length) * 10) / 10 : 0;
    const wishlists = games.reduce((sum, g) => sum + Number(g.wishlists || 0), 0);
    root.innerHTML = domainCardHtml({
      eyebrow: "PhantomPlay",
      title: "Plays by game",
      status: `${games.length} game${games.length === 1 ? "" : "s"}`,
      coverage: "Current developer analytics response",
      chartHtml: view === "trend"
        ? domainLineChart([], { emptyTitle: "No dated play events returned", emptyBody: "The game analytics endpoint currently returns per-game totals." })
        : domainBarChart(bars, { emptyTitle: "No plays yet", emptyBody: "Plays appear here once a game session logs.", ariaLabel: "Game plays ranking" }),
      secondaryHtml: view === "overview" ? domainBarChart(games.map((game) => ({
        label: game.title || game.gameId,
        value: game.players || 0,
        display: K(game.players || 0),
        color: "#42e9ff",
      })), { emptyTitle: "No player data yet", ariaLabel: "Unique players ranking" }) : "",
      kpisHtml: `${kpi("Total plays", K(totalPlays), "all games")}${kpi("Players", K(totalPlayers), "unique across games")}${kpi("Avg session", `${avgSession}m`, "per play")}${kpi("Wishlists", K(wishlists), "saved for later")}`,
    });
    wireAnalyticsInteractions(root);
  } catch (error) {
    root.innerHTML = domainCardHtml({
      eyebrow: "PhantomPlay",
      title: "Game analytics unavailable",
      chartHtml: `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>Could not load</b><span>${esc(error?.message || "Try again shortly.")}</span></div></div>`,
    });
  }
}

function renderCustomDomain(root, sourceId, state) {
  const source = state.data?.sources.find(item => item.id === sourceId);
  if (!source) {
    root.innerHTML = domainCardHtml({ eyebrow: "Shared custom source", title: state.status === "ready" ? "Source not found" : "Source unavailable", chartHtml: `<div class="an-chart-wrap is-empty"><div class="an-chart-empty"><b>${state.status === "loading" ? "Checking saved sources…" : state.status === "ready" ? "Choose another saved source" : "Shared sources could not be verified"}</b><span>Browser copies remain separate and are available in the review panel.</span></div></div>` }); return;
  }
  const points = source.points || [], today = new Date().toISOString().slice(0, 10), cutoff = new Date(Date.parse(today + "T00:00:00Z") - (rangeDays(state.range) - 1) * 86400000).toISOString().slice(0, 10);
  const rangedPoints = points.filter(point => point.date >= cutoff && point.date <= today), latest = points.at(-1), manual = source.definition.kind === "manual", daily = source.definition.semantics === "daily_total" && source.unit !== "percent";
  const chart = state.view === "compare" ? domainBarChart(rangedPoints.map(point => ({ label: point.date, value: point.value, display: fmtCustomValue(point.value, source.unit), color: DOMAIN_COLORS.custom })), { emptyTitle: "No recorded values in this range" })
    : domainLineChart([{ label: source.label, color: DOMAIN_COLORS.custom, points: rangedPoints, format: value => fmtCustomValue(value, source.unit) }], { emptyTitle: "No recorded values in this range", emptyBody: "Missing dates are unavailable. No values are filled with zero.", range: state.range, recordedDates: true, chartWidth: Math.max(220, Math.round(root.clientWidth - 34)) });
  const draft = state.pointDraft?.sourceId === source.id ? state.pointDraft : { date: today, value: points.find(point => point.date === today)?.value ?? "", note: points.find(point => point.date === today)?.note || "" };
  const editDraft = state.editDraft?.sourceId === source.id ? state.editDraft : source;
  root.innerHTML = domainCardHtml({ eyebrow: manual ? "Shared manual source" : "Linked workspace records", title: source.label,
    status: source.coverage?.state === "unavailable" ? "Source unavailable" : `${points.length} recorded date${points.length === 1 ? "" : "s"}`,
    coverage: `${source.coverage?.detail || ""} ${daily ? "Daily totals are added only for recorded dates." : "Snapshots are not added together."} Missing dates remain gaps.`, chartHtml: chart,
    kpisHtml: `${kpi("Latest recorded", latest ? fmtCustomValue(latest.value, source.unit) : "Unavailable", latest?.date || "No recorded values")}${daily ? kpi("Total on recorded dates", rangedPoints.length ? fmtCustomValue(rangedPoints.reduce((sum, point) => sum + point.value, 0), source.unit) : "Unavailable", `${rangedPoints.length} known dates in this range`) : kpi("Series type", "Snapshots", "Observed values are never summed")}`,
    detailsHtml: `${source.description ? `<p class="an-source-note">${esc(source.description)}</p>` : ""}${state.canManage ? `<section class="ch-card an-custom-form"><div class="ch-card-h"><h3>${manual ? "Record a dated value" : "Source settings"}</h3></div>
      ${manual && !source.archived ? `<p>One value is saved per date. Saving that date again replaces its value after a version check.</p><form method="dialog" data-an-custom-log class="an-custom-log-form"><label>Date<input type="date" name="date" value="${esc(draft.date)}" max="${today}" required></label><label>Value<input type="number" step="any" name="value" value="${esc(draft.value)}" required></label><label>Note<input name="note" maxlength="1000" value="${esc(draft.note)}"></label><button class="btn btn-primary"${state.busy ? " disabled" : ""}>Save dated value</button></form>` : '<p>Linked values come from stored workspace records and cannot be entered manually.</p>'}
      <details${state.editDraft?.sourceId === source.id ? " open" : ""}><summary>Edit source name and description</summary><form method="dialog" data-an-custom-edit class="an-source-edit"><label>Name<input name="label" maxlength="120" value="${esc(editDraft.label)}" required></label><label>Description<textarea name="description" maxlength="1000" rows="2">${esc(editDraft.description)}</textarea></label><p>Unit: ${esc(source.unit)}. Definition and units stay fixed so saved history keeps its meaning.</p><button class="btn"${state.busy ? " disabled" : ""}>Save source settings</button></form></details><button class="btn btn-ghost" type="button" data-an-custom-archive${state.busy ? " disabled" : ""}>Archive source</button></section>` : '<p class="an-source-note">You have read access. Current workspace owners and administrators with write access can record or change values.</p>'}` });
  root.querySelector(".an")?.classList.add("an-custom-source");
  wireAnalyticsInteractions(root);
  root.querySelector("[data-an-custom-log]")?.addEventListener("input", event => { const fields = Object.fromEntries(new FormData(event.currentTarget)); state.pointDraft = { sourceId: source.id, ...fields }; });
  root.querySelector("[data-an-custom-log]")?.addEventListener("submit", event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(event.currentTarget)); state.pointDraft = { sourceId: source.id, ...fields }; void state.run(() => state.client.putPoint(source, { date: fields.date, value: Number(fields.value), note: fields.note }), { selected: `custom:${source.id}`, clearPoint: true, notice: "Dated value saved in this workspace." }); });
  root.querySelector("[data-an-custom-edit]")?.addEventListener("input", event => { state.editDraft = { sourceId: source.id, ...Object.fromEntries(new FormData(event.currentTarget)) }; });
  root.querySelector("[data-an-custom-edit]")?.addEventListener("submit", event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(event.currentTarget)); state.editDraft = { sourceId: source.id, ...fields }; void state.run(() => state.client.patch(source, fields), { selected: `custom:${source.id}`, clearEdit: true, notice: "Source settings saved." }); });
  root.querySelector("[data-an-custom-archive]")?.addEventListener("click", () => void state.run(() => state.client.patch(source, { archived: true }), { selected: "social", notice: "Source archived. Its saved history is retained." }));
}

function renderMoneyDomain(root, view = "overview", range = "30") {
  const money = moneyView();
  const rows = [
    { label: "Recorded inflow", value: money.cashIn, display: fmtMoney(money.cashIn), color: "#63e2a9" },
    { label: "Recorded outflow", value: money.cashOut, display: fmtMoney(money.cashOut), color: "#ff687d" },
    { label: "Pipeline", value: money.pipeline, display: fmtMoney(money.pipeline), color: "#4ea1ff" },
    { label: "Marked won", value: money.wonValue, display: fmtMoney(money.wonValue), color: "#7c6cf0" },
  ];
  const cashInSeries = datedBuckets(money.transactions, range, (transaction) => transaction.amount > 0 ? transaction.amount : 0);
  const cashOutSeries = datedBuckets(money.transactions, range, (transaction) => transaction.amount < 0 ? Math.abs(transaction.amount) : 0);
  const trend = domainLineChart([
    { label: "Recorded inflow", color: "#63e2a9", points: cashInSeries, format: fmtMoney },
    { label: "Recorded outflow", color: "#ff687d", points: cashOutSeries, format: fmtMoney },
  ], {
    emptyTitle: "No ledger activity in this range",
    emptyBody: "Add or import dated transactions to populate the cash trend.",
    range,
  });
  root.innerHTML = domainCardHtml({
    eyebrow: "Accounting",
    title: "Recorded cashflow",
    status: `${money.transactions.length} entries`,
    coverage: `${rangeDays(range)} day ledger window. Entries and marked-won proposals are not verified customer payments.`,
    chartHtml: view === "compare" ? domainBarChart(rows, { emptyTitle: "No ledger activity yet", ariaLabel: "Accounting metric comparison" }) : trend,
    secondaryHtml: view === "overview" ? domainBarChart(rows.slice(0, 2), { emptyTitle: "No cash movement", ariaLabel: "Cash in and out comparison" }) : "",
    kpisHtml: `${kpi("Recorded net", fmtMoney(money.netCash), "ledger inflow minus outflow")}${kpi("Pipeline", fmtMoney(money.pipeline), "open proposal value")}${kpi("Marked won", fmtMoney(money.wonValue), "proposal stage value")}${kpi("Entries", String(money.transactions.length), "ledger activity")}`,
  });
  wireAnalyticsInteractions(root);
}

function mountDomain(root, domainId, state) {
  const view = state.view;
  if (domainId === "pulse") { renderPulseDomain(root, view, state.data?.sources || [], state.status === "ready"); return; }
  if (domainId === "store") { renderStoreDomain(root, view); return; }
  if (domainId === "games") { void renderGamesDomain(root, view); return; }
  if (domainId === "money") { renderMoneyDomain(root, view, state.range); return; }
  if (domainId === "intelligence") { renderCompetitorIntelligence(root, { embedded: true }); return; }
  if (domainId?.startsWith("custom:")) { renderCustomDomain(root, domainId.slice(7), state); return; }
  renderSocialAnalytics(root, mediaOptsFor(root));
}

function mediaOptsFor(root) {
  return { esc };
}

const mounts = new WeakMap();
function linkedSourceDetails(state, candidateId) {
  const candidate = state.data?.candidates.find(row => row.id === candidateId);
  return {
    description: candidate ? candidate.description : state.data?.candidates.length
      ? "Choose the saved data and measure you want to link."
      : "No linked data sources are available for your current workspace access. Refresh shared sources after checking setup.",
    meaning: !candidate ? "The selected source fixes its unit and value meaning."
      : candidate.semantics === "snapshot" ? "Snapshot · current observed value, never summed. Past daily values are not inferred."
      : candidate.semantics === "daily_total" ? "Daily total · only recorded dates are added. Missing dates remain gaps."
      : "Value meaning is fixed by this source. Review its coverage after linking.",
  };
}
function sourceCreationForm(state) {
  const draft = state.addDraft || {}, linked = draft.kind === "linked";
  const selectedId = draft.candidateId || "", details = linkedSourceDetails(state, selectedId);
  return `<form method="dialog" class="an-add-source-form an-shared-form" data-an-add-source-form${state.addOpen ? "" : " hidden"}>
    <label>Source name<input name="label" maxlength="120" value="${esc(draft.label || "")}" required></label>
    <label>Source type<select name="kind"><option value="manual"${linked ? "" : " selected"}>Manual dated values</option><option value="linked"${linked ? " selected" : ""}>Link saved workspace records</option></select></label>
    ${linked ? `<label>Stored data and measure<select name="candidateId" required><option value=""${!state.data?.candidates.some(row => row.id === selectedId) ? " selected" : ""}>Choose a linked data source…</option>${(state.data?.candidates || []).map(row => `<option value="${esc(row.id)}"${row.id === selectedId ? " selected" : ""}>${esc(row.label)}</option>`).join("")}</select></label><p data-an-linked-description aria-live="polite">${esc(details.description)}</p><p data-an-linked-meaning>${esc(details.meaning)}</p><p>These are saved workspace observations. They do not verify delivery, publication, payment or a live social connection.</p>` : `<label>Unit<select name="unit">${["count", "dollars", "percent"].map(unit => `<option value="${unit}"${unit === (draft.unit || "count") ? " selected" : ""}>${unit === "count" ? "Count" : unit === "dollars" ? "Dollars" : "Percent"}</option>`).join("")}</select></label><label>Value meaning<select name="semantics"><option value="snapshot"${draft.semantics !== "daily_total" || draft.unit === "percent" ? " selected" : ""}>Snapshot · never summed</option>${draft.unit === "percent" ? "" : `<option value="daily_total"${draft.semantics === "daily_total" ? " selected" : ""}>Daily total · sum recorded dates</option>`}</select></label><p>Use snapshots for balances, audience sizes and percentages. Use daily totals only for activity measured separately on each date.</p>`}
    ${linked && state.data?.candidateCoverage?.partial === true ? '<p role="status">This picker shows a bounded selection of available sources. Existing saved links remain separate.</p>' : ''}
    <label class="an-field-wide">Description<textarea name="description" rows="2" maxlength="1000">${esc(draft.description || "")}</textarea></label><p>Saved sources are shared with current members of this workspace. Units and value meaning stay fixed.</p><div class="an-source-actions"><button class="btn btn-primary"${state.busy ? " disabled" : ""}>Save shared source</button><button type="button" class="btn btn-ghost" data-an-add-source-cancel>Cancel</button></div></form>`;
}
function browserReview(state) {
  if (!state.reviewOpen) return "";
  const legacy = state.legacy, rows = legacy?.entries.slice(0, 64) || [];
  return `<section class="an-browser-review" aria-label="Review browser copies"><h3>Review browser copies</h3><p>These records are private to this browser until you choose to share them. Unassigned copies have no verified workspace. Check every dated value before selecting it.</p>
    ${(legacy?.issues || []).map(issue => `<p role="status">${esc(issue)}</p>`).join("")}${legacy?.entries.length > 64 ? '<p>Only the first 64 copies are shown. Download the originals to review the rest.</p>' : ""}
    ${rows.length ? `<form method="dialog" data-an-browser-import>${rows.map((row, index) => `<article class="an-browser-copy"><label><input type="checkbox" data-an-import-row="${index}"${state.reviewSelection.has(index) ? " checked" : ""}${row.problem ? " disabled" : ""}><span><b>${esc(row.label)}</b><small>${row.namespace === "workspace" ? "This workspace’s browser copy" : "Unassigned browser copy"} · ${esc(row.unit)} · ${row.pointCount} dated values</small></span></label>${row.problem ? `<p>${esc(row.problem)}</p>` : `<details><summary>Inspect dated values</summary><p>Imported as snapshots; values will not be added together.</p>${row.points.length ? `<ol>${row.points.map(point => `<li>${esc(point.date)}: ${esc(fmtCustomValue(point.value, row.unit))}</li>`).join("")}</ol>` : "<p>No dated values.</p>"}</details>`}</article>`).join("")}
    <label class="an-review-consent"><input type="checkbox" data-an-import-consent${state.reviewConsent ? " checked" : ""}><span>I reviewed the selected copies and want to share them with authorized members of <b>${esc(state.workspaceName)}</b>.</span></label><button class="btn btn-primary" data-an-import-submit${!state.canManage || state.busy || !state.reviewConsent || !state.reviewSelection.size ? " disabled" : ""}>Import reviewed copies</button></form>` : '<p>No previewable browser copies were found. Shared sources are loaded separately.</p>'}
    ${!state.canManage ? '<p>Import requires verified current workspace owner or administrator write access. You can still inspect and back up browser originals.</p>' : ""}<div class="an-source-actions">${legacy?.originals.length ? '<button type="button" class="btn" data-an-browser-backup>Download browser originals</button>' : ""}<button type="button" class="btn btn-ghost" data-an-browser-close>Close review</button></div><p>Import keeps the original browser records unchanged.</p></section>`;
}
export function renderUnifiedAnalytics(body, options = {}) {
  mounts.get(body)?.destroy();
  const getTenant = options.getTenant || currentTenantId, getToken = options.getToken || (() => session.token()), getSessionId = options.getSessionId || (() => session.get()?.sessionId || "");
  const tenantId = getTenant();
  const domainKey = tenantId === "client-chicagoshots" ? CHICAGOSHOTS_LAST_DOMAIN_KEY : LAST_DOMAIN_KEY;
  const search = new URLSearchParams(globalThis.location?.search || "");
  const metricoolLink = tenantId === "client-chicagoshots" && !options.initialDomain && search.get("analytics") === "metricool";
  const metricoolSettingsLink = metricoolLink && search.get("metricoolSettings") === "1" &&
    (options.windowObject?.location.origin || globalThis.location?.origin) === METRICOOL_APP_ORIGIN;
  const savedDomain = workspaceStorageGetItem(domainKey, { migrateGlobal: false });
  const legacyDomain = domainKey === CHICAGOSHOTS_LAST_DOMAIN_KEY && !savedDomain
    ? workspaceStorageGetItem(LAST_DOMAIN_KEY, { migrateGlobal: false }) : null;
  const initialDomain = options.initialDomain || (metricoolLink ? "metricool" : savedDomain || (legacyDomain !== "social" ? legacyDomain : null));
  const state = { status: "loading", data: null, error: "", notice: "", canManage: false, busy: false, range: "30", view: "overview", selected: initialDomain, workspaceName: options.workspaceName || tenantId, addDraft: null, pointDraft: null, addOpen: false, reviewOpen: false, legacy: null, reviewSelection: new Set(), reviewConsent: false };
  let disposed = false, generation = 0, resizeObserver, workflowMount, metricoolMount;
  let openMetricoolSettings = metricoolSettingsLink;
  const active = () => !disposed && mounts.get(body) === controller && body.isConnected;
  function destroy() { if (disposed) return; disposed = true; generation++; resizeObserver?.disconnect(); workflowMount?.controller.destroy(); workflowMount = null; metricoolMount?.controller.destroy(); metricoolMount = null; state.data = null; state.legacy = null; state.addDraft = state.pointDraft = state.editDraft = null; state.reviewSelection.clear(); state.client?.destroy(); if (mounts.get(body) === controller) { mounts.delete(body); body.replaceChildren(); } }
  const controller = { destroy, refresh: () => load() }; mounts.set(body, controller);
  state.client = createAnalyticsSourceClient({ tenantId, getTenant, getToken, getSessionId, getIdentity: options.getIdentity, fetcher: options.fetcher, eventTarget: options.eventTarget, isActive: active, onInvalidate: destroy });
  async function load() {
    const request = ++generation; state.status = "loading"; state.data = null; state.canManage = false; paint();
    try { const data = await state.client.load(); if (!active() || request !== generation) return;
      if (!Array.isArray(data.sources) || !Array.isArray(data.candidates) || data.sources.some(source => !Number.isSafeInteger(source.version) || source.version < 1 || !Array.isArray(source.points) || source.points.some(point => typeof point.value !== "number" || !Number.isFinite(point.value)))) throw new Error("The shared analytics response could not be verified. Browser originals are unchanged.");
      state.data = data; state.canManage = data.canManage === true; state.status = "ready"; state.error = "";
    } catch (error) { if (!active() || request !== generation || error.name === "AbortError") return; if ([401, 403].includes(error.status)) { destroy(); return; } state.status = "unavailable"; state.error = error.message; }
    if (active() && request === generation) paint();
  }
  state.run = async (operation, result = {}) => {
    if (!active() || state.busy || !state.canManage) return;
    state.busy = true; state.error = state.notice = ""; paint();
    try { await operation(); if (!active()) return; if (result.selected) state.selected = result.selected; if (result.clearPoint) state.pointDraft = null; if (result.clearEdit) state.editDraft = null; if (result.clearAdd) { state.addDraft = null; state.addOpen = false; } state.notice = result.notice || "Saved."; await load(); }
    catch (error) { if (active() && error.name !== "AbortError") state.error = error.message; }
    finally { if (active()) { state.busy = false; paint(); } }
  };
  function paint() {
    if (!active()) return;
    const domains = availableDomains(state.data?.sources || [], tenantId);
    // Keep a requested custom source while its availability is being checked.
    const awaitingCustom = state.status !== "ready" && state.selected?.startsWith("custom:");
    const selected = awaitingCustom ? state.selected : preferredInitialDomain(domains, state.selected);
    const metricoolView = selected === "metricool" && tenantId === "client-chicagoshots";
    if (state.status === "ready") state.selected = selected;
    // Keep the private read-only component and its verified in-memory snapshot
    // through shared-source/parent repaints. Domain changes explicitly dispose it.
    const retainedWorkflowRoot = selected === "workflows" && workflowMount?.controller.active() ? workflowMount.root : null;
    if (retainedWorkflowRoot) retainedWorkflowRoot.remove();
    else if (workflowMount) { workflowMount.controller.destroy(); workflowMount = null; }
    const retainedMetricoolRoot = selected === "metricool" && metricoolMount?.controller.active() ? metricoolMount.root : null;
    const metricoolFocus = retainedMetricoolRoot?.contains(body.ownerDocument.activeElement) ? body.ownerDocument.activeElement : null;
    if (retainedMetricoolRoot) retainedMetricoolRoot.remove();
    else if (metricoolMount) { metricoolMount.controller.destroy(); metricoolMount = null; }
    body.innerHTML = `
    <div class="an-domain-shell${metricoolView ? " an-metricool-view" : ""}">
      <section class="${metricoolView ? "an-metricool-sourcebar" : "ch-card an-domain-picker"}">
        <div class="${metricoolView ? "an-metricool-sourcebar-inner" : "ch-card-h"}">
          ${metricoolView ? '<span class="an-metricool-source-label">Analytics</span>' : '<div><p class="ch-eyebrow">Media &amp; marketing</p><h3>Social analytics first</h3></div>'}
          <div class="an-domain-controls${metricoolView ? " an-metricool-source-controls" : ""}">
            <select data-an-domain aria-label="Analytics source">${domains.map(domain => `<option value="${esc(domain.id)}"${domain.id === selected ? " selected" : ""}>${esc(domain.label)}</option>`).join("")}</select>
            <select data-an-range aria-label="Time range"${metricoolView ? " hidden" : ""}>
              <option value="7">7 days</option>
              <option value="30" selected>30 days</option>
              <option value="90">90 days</option>
            </select>
            <select data-an-view aria-label="Visualization"${metricoolView ? " hidden" : ""}>
              <option value="overview" selected>Overview</option>
              <option value="trend">Trend</option>
              <option value="compare">Breakdown</option>
            </select>
            ${state.canManage ? `<button class="an-icon-button" type="button" data-an-add-source title="Add a data source" aria-label="Add a data source"${state.busy ? " disabled" : ""}${metricoolView ? " hidden" : ""}>+</button>` : ""}
          </div>
        </div>
        ${metricoolView ? '<div data-an-source-management hidden>' : ''}
        <div class="an-shared-status" aria-live="polite"><p${state.error ? ' role="alert"' : ""}>${esc(state.error || state.notice || (state.status === "loading" ? "Loading shared workspace sources…" : `${state.data?.sources.filter(source => !source.archived).length ?? "Unavailable"} shared custom sources · ${state.workspaceName}`))}</p><div class="an-source-actions"><button type="button" class="btn btn-ghost" data-an-shared-refresh${state.busy ? " disabled" : ""}>Refresh shared sources</button><button type="button" class="btn btn-ghost" data-an-browser-review>Review browser copies</button></div></div>
        ${state.canManage ? sourceCreationForm(state) : ""}${browserReview(state)}
        ${state.data?.sources.some(source => source.archived) ? `<details class="an-archived"><summary>Archived sources</summary>${state.data.sources.filter(source => source.archived).map(source => `<div><span>${esc(source.label)} · saved history retained</span>${state.canManage ? `<button type="button" class="btn btn-ghost" data-an-restore="${esc(source.id)}"${state.busy ? " disabled" : ""}>Restore</button>` : ""}</div>`).join("")}</details>` : ""}
        ${metricoolView ? '</div>' : ''}
      </section>
      <div data-analytics-domain-root></div>
      <details class="an-connections an-ops-report"${metricoolView ? " hidden" : ""}>
        <summary title="Open operations report"><b>Operations</b><span aria-hidden="true">↗</span></summary>
        <div data-managed-growth-report></div>
      </details>
    </div>`;
    body.querySelector("[data-an-range]").value = state.range; body.querySelector("[data-an-view]").value = state.view;
    for (const selector of ["[data-an-range]", "[data-an-view]"]) body.querySelector(selector).disabled = selected === "metricool";
    body.querySelector("[data-an-domain]").onchange = event => {
      if (!state.client.active()) return;
      state.selected = event.currentTarget.value;
      workspaceStorageSetItem(domainKey, state.selected);
      if (metricoolLink) {
        // An explicit choice takes over from the incoming link on later visits.
        const url = new URL(globalThis.location.href);
        if (url.searchParams.get("analytics") === "metricool") {
          url.searchParams.delete("analytics");
          url.searchParams.delete("metricoolSettings");
          try { globalThis.history.replaceState(globalThis.history.state, "", url); } catch {}
        }
      }
      paint();
    };
    for (const [selector, key] of [["[data-an-range]", "range"], ["[data-an-view]", "view"]]) body.querySelector(selector).onchange = event => { state[key] = event.currentTarget.value; paint(); };
    body.querySelector("[data-an-shared-refresh]").onclick = () => { if (!state.busy) void load(); };
    body.querySelector("[data-an-add-source]")?.addEventListener("click", () => { state.addOpen = !state.addOpen; paint(); body.querySelector('[name="label"]')?.focus(); });
    body.querySelector("[data-an-add-source-cancel]")?.addEventListener("click", () => { state.addOpen = false; state.addDraft = null; paint(); });
    const form = body.querySelector("[data-an-add-source-form]");
    form?.addEventListener("input", () => { state.addDraft = { ...Object.fromEntries(new FormData(form)), idempotencyKey: undefined }; });
    form?.addEventListener("change", event => {
      state.addDraft = { ...Object.fromEntries(new FormData(form)), idempotencyKey: undefined };
      if (["kind", "unit"].includes(event.target.name)) {
        const name = event.target.name; paint(); body.querySelector(`[data-an-add-source-form] [name="${name}"]`)?.focus({ preventScroll: true });
      } else if (event.target.name === "candidateId") {
        // Keep the native selector, focus and unsaved text in place while its
        // exact server-issued candidate explains its immutable value meaning.
        const details = linkedSourceDetails(state, state.addDraft.candidateId);
        form.querySelector('[data-an-linked-description]').textContent = details.description;
        form.querySelector('[data-an-linked-meaning]').textContent = details.meaning;
      }
    });
    form?.addEventListener("submit", event => { event.preventDefault(); const fields = Object.fromEntries(new FormData(form)); const idempotencyKey = state.addDraft?.idempotencyKey || crypto.randomUUID(); state.addDraft = { ...fields, idempotencyKey }; void state.run(async () => { const result = await state.client.create({ ...fields, idempotencyKey }); state.selected = `custom:${result.source.id}`; }, { clearAdd: true, notice: "Shared workspace source saved." }); });
    body.querySelectorAll("[data-an-restore]").forEach(button => button.onclick = () => { const source = state.data.sources.find(row => row.id === button.dataset.anRestore); void state.run(() => state.client.patch(source, { archived: false }), { selected: `custom:${source.id}`, notice: "Source restored with its saved history." }); });
    body.querySelector("[data-an-browser-review]").onclick = () => { state.reviewOpen = true; if (!state.legacy) { try { state.legacy = readAnalyticsBrowserSources({ tenantId, storage: options.storage || globalThis.localStorage }); } catch { state.legacy = { entries: [], originals: [], issues: ["Browser storage is unavailable. Originals were not changed."] }; } } paint(); body.querySelector(".an-browser-review h3")?.scrollIntoView({ block: "nearest" }); };
    body.querySelector("[data-an-browser-close]")?.addEventListener("click", () => { state.reviewOpen = false; paint(); body.querySelector("[data-an-browser-review]")?.focus(); });
    const importButton = body.querySelector("[data-an-import-submit]"), updateImport = () => { if (importButton) importButton.disabled = !state.canManage || state.busy || !state.reviewConsent || !state.reviewSelection.size; };
    body.querySelectorAll("[data-an-import-row]").forEach(input => input.onchange = () => { const index = Number(input.dataset.anImportRow); input.checked ? state.reviewSelection.add(index) : state.reviewSelection.delete(index); updateImport(); });
    body.querySelector("[data-an-import-consent]")?.addEventListener("change", event => { state.reviewConsent = event.currentTarget.checked; updateImport(); });
    body.querySelector("[data-an-browser-import]")?.addEventListener("submit", event => { event.preventDefault(); if (!state.reviewConsent || !state.reviewSelection.size) return; const sources = [...state.reviewSelection].sort((a,b) => a-b).map(index => { const row = state.legacy.entries[index]; return { legacyId: row.legacyId, label: row.label, unit: row.unit, points: row.points }; }); void state.run(async () => { const idempotencyKey = await analyticsImportKey(sources); if (!state.client.active()) return; await state.client.import({ reviewed: true, idempotencyKey, sources }); }, { notice: "Reviewed browser copies imported. Browser originals remain unchanged." }); });
    body.querySelector("[data-an-browser-backup]")?.addEventListener("click", () => { if (!active()) return; const url = URL.createObjectURL(new Blob([JSON.stringify({ workspace: tenantId, originals: state.legacy.originals }, null, 2)], { type: "application/json" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = "analytics-browser-originals.json"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
    if (selected === "workflows") {
      let domainRoot = body.querySelector("[data-analytics-domain-root]");
      if (retainedWorkflowRoot) { domainRoot.replaceWith(retainedWorkflowRoot); domainRoot = retainedWorkflowRoot; }
      if (!workflowMount) workflowMount = { root: domainRoot, controller: mountWorkflowActivity(domainRoot, { tenantId, getTenant, getToken, getSessionId,
        getIdentity: options.getIdentity, fetcher: options.fetcher, eventTarget: options.eventTarget, days: rangeDays(state.range), isActive: active, onInvalidate: destroy }) };
      else workflowMount.controller.setRange(rangeDays(state.range));
    } else if (selected === "metricool" && tenantId === "client-chicagoshots") {
      let domainRoot = body.querySelector("[data-analytics-domain-root]");
      if (retainedMetricoolRoot) {
        domainRoot.replaceWith(retainedMetricoolRoot);
        domainRoot = retainedMetricoolRoot;
        metricoolFocus?.focus({ preventScroll: true });
      }
      if (!metricoolMount) {
        metricoolMount = { root: domainRoot, controller: renderMetricoolAnalytics(domainRoot, { getTenant, getToken, getSessionId,
          getIdentity: options.getIdentity, fetcher: options.fetcher, eventTarget: options.eventTarget, windowObject: options.windowObject,
          openSettingsOnLoad: openMetricoolSettings, hydrateOnOpen: options.hydrateOnOpen, isActive: active }) };
        openMetricoolSettings = false;
      }
    } else mountDomain(body.querySelector("[data-analytics-domain-root]"), selected, state);
  const opsRoot = body.querySelector("[data-managed-growth-report]");
  const opsDetails = body.querySelector(".an-ops-report");
  opsDetails.addEventListener("toggle", () => {
    if (opsDetails.open && !opsRoot.dataset.mounted) {
      opsRoot.dataset.mounted = "1";
      mountManagedGrowthReport(opsRoot);
    }
  }, { once: false });
  }
  let lastWidth = Math.round(body.getBoundingClientRect().width);
  if (typeof ResizeObserver === "function") { resizeObserver = new ResizeObserver(() => { const width = Math.round(body.getBoundingClientRect().width); if (width !== lastWidth) { lastWidth = width;
    // Resize the chart without replacing the separate source-creation form.
    // A scrollbar appearing as candidate help wraps can also change this width.
    if (active() && state.status === "ready" && state.selected.startsWith("custom:")) mountDomain(body.querySelector('[data-analytics-domain-root]'), state.selected, state);
  } }); resizeObserver.observe(body); }
  paint(); void load(); return controller;
}
