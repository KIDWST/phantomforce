const DAY_MS = 86_400_000;
const DAYS = 14;
const METRICS = Object.freeze({
  page_view: "Page views",
  cta_click: "Inquiry clicks",
  inquiry_start: "Forms started",
  inquiry_submit: "Forms submitted",
});
const metricKeys = Object.keys(METRICS);
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const number = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const dateText = value => new Date(value + "T00:00:00.000Z");
const isRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

export const CHICAGOSHOTS_WEBSITE_SOURCES = Object.freeze({
  direct: "Direct", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok",
  youtube: "YouTube", linkedin: "LinkedIn", google: "Google", bing: "Bing",
  email: "Email", referral: "Referral", other: "Other",
});

const sourceMetrics = [
  ["page_views", "Views"], ["cta_clicks", "Quote clicks"],
  ["inquiry_starts", "Forms started"], ["inquiry_submissions", "Forms submitted"],
];

export function renderChicagoShotsTrafficSources(website) {
  if (website?.measurement_state !== "ready" || !isRecord(website.source_activity)) return "";
  const rows = Object.entries(website.source_activity);
  if (!rows.length || rows.some(([source, counts]) =>
    !Object.hasOwn(CHICAGOSHOTS_WEBSITE_SOURCES, source) || !isRecord(counts) ||
    sourceMetrics.some(([key]) => !Number.isSafeInteger(counts[key]) || counts[key] < 0 || counts[key] > 50_000) ||
    !sourceMetrics.some(([key]) => counts[key] > 0))) return "";
  if (sourceMetrics.some(([key]) =>
    rows.reduce((sum, [, counts]) => sum + counts[key], 0) !== website[key])) return "";

  rows.sort(([sourceA, a], [sourceB, b]) => b.page_views - a.page_views || b.inquiry_submissions - a.inquiry_submissions ||
    CHICAGOSHOTS_WEBSITE_SOURCES[sourceA].localeCompare(CHICAGOSHOTS_WEBSITE_SOURCES[sourceB]));
  return `<details class="cs-traffic-breakdown" data-cs-traffic-sources>
    <summary>Quote activity by source</summary>
    <table>
      <caption class="sr-only">Measured website events by traffic source</caption>
      <thead><tr><th scope="col">Source</th>${sourceMetrics.map(([, label]) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
      <tbody>${rows.map(([source, counts]) => `<tr><th scope="row">${CHICAGOSHOTS_WEBSITE_SOURCES[source]}</th>${
        sourceMetrics.map(([key]) => `<td>${number.format(counts[key])}</td>`).join("")}</tr>`).join("")}</tbody>
    </table>
  </details>`;
}

export function parseChicagoShotsWebsiteActivity(activity) {
  if (!isRecord(activity) || activity.timeZone !== "UTC" || typeof activity.atCapacity !== "boolean" ||
      typeof activity.observedAt !== "string" || !timestamp.test(activity.observedAt) ||
      !Array.isArray(activity.days) || activity.days.length > DAYS) return null;
  const observedAt = Date.parse(activity.observedAt);
  if (!Number.isFinite(observedAt) || new Date(observedAt).toISOString() !== activity.observedAt) return null;
  const today = Math.floor(observedAt / DAY_MS) * DAY_MS;
  const dates = Array.from({ length: DAYS }, (_, index) => new Date(today - (DAYS - index) * DAY_MS).toISOString().slice(0, 10));
  if (activity.from !== dates[0] || activity.through !== dates.at(-1)) return null;
  const recordedDays = new Map();
  let countedEvents = 0;
  for (const row of activity.days) {
    if (!isRecord(row) || !dates.includes(row.date) || recordedDays.has(row.date) || !isRecord(row.counts)) return null;
    const counts = {};
    let eventsOnDate = 0;
    for (const metric of metricKeys) {
      const value = row.counts[metric];
      if (!Number.isSafeInteger(value) || value < 0) return null;
      counts[metric] = value === 0 ? 0 : value;
      eventsOnDate += value;
    }
    // The source only publishes a day when its event log contains a record for that date.
    countedEvents += eventsOnDate;
    if (!eventsOnDate || !Number.isSafeInteger(countedEvents)) return null;
    recordedDays.set(row.date, counts);
  }
  return {
    observedAt: activity.observedAt, from: dates[0], through: dates.at(-1), timeZone: "UTC", atCapacity: activity.atCapacity,
    days: dates.map(date => ({ date, counts: recordedDays.get(date) ?? null })),
  };
}

function summarizeWeek(days, metric) {
  const values = days.flatMap(day => day.counts ? [day.counts[metric]] : []);
  return { count: values.length, total: values.length ? values.reduce((sum, value) => sum + value, 0) : null };
}

function weekDifference(latest, previous) {
  const change = latest - previous;
  if (change === 0) return "No change";
  if (previous === 0) return "+" + number.format(change) + " from zero";
  const ratio = change / previous;
  if (Math.abs(ratio) < 0.001) return "Less than 0.1% " + (change > 0 ? "higher" : "lower");
  return percent.format(ratio);
}

function displayCount(value) {
  return value === null ? "Unavailable" : number.format(value);
}

export function renderChicagoShotsWebsiteActivity(activity, selectedMetric = "page_view") {
  const source = parseChicagoShotsWebsiteActivity(activity);
  const metric = typeof selectedMetric === "string" && Object.hasOwn(METRICS, selectedMetric) ? selectedMetric : "page_view";
  const header = '<h3 id="cs-website-activity-title">Daily activity</h3>';
  const section = '<section class="cs-website-activity" data-cs-website-activity aria-labelledby="cs-website-activity-title">';
  if (!source) return section + header +
    '<p class="cs-site-note" role="status">Daily website activity is unavailable.</p></section>';

  const period = `<p class="cs-site-note"><time datetime="${source.from}">${shortDate.format(dateText(source.from))}</time>–<time datetime="${source.through}">${fullDate.format(dateText(source.through))}</time> · UTC</p>`;
  const previous = summarizeWeek(source.days.slice(0, 7), metric);
  const latest = summarizeWeek(source.days.slice(7), metric);
  const recorded = previous.count + latest.count;
  if (recorded === 0) return section + header + period +
    '<p class="cs-site-note" role="status">' + (source.atCapacity ? 'Saved event limit reached. ' : '') +
    'No website activity was recorded for these UTC dates.</p></section>';

  const complete = recorded === DAYS && !source.atCapacity;
  const label = METRICS[metric];
  const buttons = metricKeys.map(key => `<button type="button" data-cs-website-activity-metric="${key}" aria-pressed="${key === metric}">${METRICS[key]}</button>`).join("");
  const coverage = source.atCapacity ? "Saved event limit reached. Counts may be incomplete. " : "";
  const comparison = complete ? `Previous 7 days ${number.format(previous.total)} · ${weekDifference(latest.total, previous.total)}`
    : `${coverage}${recorded} of 14 days recorded. Weekly comparison unavailable.`;
  const latestLabel = complete ? "Latest 7 days" : "Latest 7 days · Recorded on " + latest.count + " of 7 days";
  const max = Math.max(1, ...source.days.map(day => day.counts?.[metric] ?? 0));
  const bars = source.days.map((day, index) => {
    const value = day.counts?.[metric] ?? null;
    const state = value === null ? "unknown" : value === 0 ? "zero" : "recorded";
    const height = value === null ? 0 : value / max * 100;
    return `<span data-state="${state}" data-week="${index < 7 ? "previous" : "latest"}" style="--activity-height:${height}%" title="${shortDate.format(dateText(day.date))} · ${displayCount(value)}"></span>`;
  }).join("");
  const daily = source.days.map(day => `<li data-cs-website-day="${day.date}"><time datetime="${day.date}">${shortDate.format(dateText(day.date))}</time>
    <strong data-cs-website-day-value>${displayCount(day.counts?.[metric] ?? null)}</strong></li>`).join("");
  return `${section}
    <div>${header}${period}</div>
    <div class="cs-website-activity-metrics" role="group" aria-label="Website activity metric">${buttons}</div>
    <div class="cs-website-activity-summary">
      <span>${latestLabel}</span>
      <strong data-cs-website-activity-total>${displayCount(latest.total)}</strong>
      <p data-cs-website-activity-delta data-comparison="${complete ? "complete" : "unavailable"}">${comparison}</p>
    </div>
    <div class="cs-website-activity-chart" aria-hidden="true">${bars}</div>
    <details class="cs-website-activity-daily" data-cs-website-daily>
      <summary aria-label="Daily values for ${label}">Daily values</summary>
      <ul>${daily}</ul>
    </details>
  </section>`;
}
