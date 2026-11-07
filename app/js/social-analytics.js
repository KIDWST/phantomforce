const METRIC_ALIASES = Object.freeze({
  reach: ["reach", "accounts reached", "accounts_reached", "account reach", "unique viewers", "unique_viewers"],
  impressions: ["impressions"],
  views: ["views", "video views", "video_views", "profile views", "profile_views"],
  likes: ["likes", "like count", "like_count"],
  comments: ["comments", "comment count", "comment_count"],
  shares: ["shares", "share count", "share_count"],
  saves: ["saves", "saved", "save count", "save_count"],
  followers: ["followers", "follower count", "follower_count", "subscribers", "subscriber count", "subscriber_count"],
  followersGained: ["followers gained", "followers_gained", "new followers", "new_followers", "subscribers gained", "subscribers_gained"],
  engagement: ["engagement", "engagements", "total engagement", "total_engagement"],
});

function normalizedKey(value = "") {
  return String(value).trim().toLowerCase().replace(/[()]/g, "").replace(/[-/]+/g, " ").replace(/\s+/g, " ");
}

function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  const multiplier = text.endsWith("k") ? 1_000 : text.endsWith("m") ? 1_000_000 : 1;
  const parsed = Number(text.replace(/[%,$\s]/g, "").replace(/[km]$/, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed * multiplier : null;
}

function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => String(value).trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  if (row.some((value) => String(value).trim())) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map(normalizedKey);
  return rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

function jsonRows(text) {
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return parsed;
  for (const key of ["data", "items", "rows", "results", "analytics", "insights"]) {
    if (Array.isArray(parsed?.[key])) return parsed[key];
  }
  return parsed && typeof parsed === "object" ? [parsed] : [];
}

function valueFor(row, aliases) {
  const flat = row?.metrics && typeof row.metrics === "object" ? { ...row, ...row.metrics } : row;
  const entries = Object.entries(flat || {});
  for (const alias of aliases) {
    const match = entries.find(([key]) => normalizedKey(key) === normalizedKey(alias));
    if (match) return numericValue(match[1]);
  }
  return null;
}

function labelFor(row, index) {
  const entries = Object.entries(row || {});
  for (const alias of ["date", "day", "period", "published at", "published_at", "timestamp"]) {
    const match = entries.find(([key]) => normalizedKey(key) === alias);
    if (match && String(match[1] || "").trim()) return String(match[1]).trim().slice(0, 32);
  }
  return `Row ${index + 1}`;
}

export function parseAnalyticsReport(text, options = {}) {
  const sourceText = String(text || "").trim();
  if (!sourceText) throw new Error("The report is empty.");
  let rows;
  try {
    rows = sourceText.startsWith("{") || sourceText.startsWith("[")
      ? jsonRows(sourceText)
      : parseDelimited(sourceText, sourceText.includes("\t") && !sourceText.includes(",") ? "\t" : ",");
  } catch {
    throw new Error("Use a CSV, TSV, or JSON analytics export.");
  }
  rows = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === "object");
  if (!rows.length) throw new Error("No analytics rows were found in that report.");

  const totals = Object.fromEntries(Object.keys(METRIC_ALIASES).map((key) => [key, null]));
  const coverage = Object.fromEntries(Object.keys(METRIC_ALIASES).map((key) => [key, 0]));
  const parsedRows = rows.map((row) => Object.fromEntries(Object.entries(METRIC_ALIASES).map(([metric, aliases]) => [metric, valueFor(row, aliases)])));
  const componentKeys = ["likes", "comments", "shares", "saves"];
  const componentsFor = (values) => componentKeys.filter((key) => values[key] !== null);
  const firstFormula = componentsFor(parsedRows[0]);
  const derivedFormula = !parsedRows.some((values) => values.engagement !== null)
    && firstFormula.length >= 2 && parsedRows.every((values) => componentsFor(values).join("+") === firstFormula.join("+")) ? firstFormula : [];
  const series = [];
  let recognized = 0;
  rows.forEach((row, index) => {
    const values = parsedRows[index];
    if (Object.values(values).some((value) => value !== null)) recognized += 1;
    // Explicit provider totals and different component formulas cannot be
    // merged. Derive only one consistently reported formula for this report.
    if (derivedFormula.length) values.engagement = derivedFormula.reduce((sum, key) => sum + values[key], 0);
    for (const [key, value] of Object.entries(values)) {
      if (value === null) continue;
      coverage[key] += 1;
      // Followers are a stock: use the last reported count, including a decline.
      totals[key] = key === "followers" ? value : (totals[key] ?? 0) + value;
    }
    series.push({
      label: labelFor(row, index),
      reach: values.reach,
      impressions: values.impressions,
      views: values.views,
      engagement: values.engagement,
      followers: values.followers,
    });
  });
  if (!recognized) {
    throw new Error("No recognized metrics were found. Include reach, views, impressions, followers, likes, comments, shares, or saves.");
  }
  const source = options.source || "Platform analytics export";
  const fileName = String(options.fileName || "analytics report").slice(0, 120);
  const period = "Imported report · reporting window unverified";
  const labels = { reach: "Reported reach sum", impressions: "Impressions", views: "Reported views", likes: "Likes", comments: "Comments", shares: "Shares", saves: "Saves", followers: "Followers", followersGained: "Followers gained", engagement: "Reported interactions" };
  if (derivedFormula.length) labels.engagement = derivedFormula.map((key) => key[0].toUpperCase() + key.slice(1)).join(" + ");
  const metricDefinitions = Object.fromEntries(Object.entries(totals).filter(([, value]) => value !== null).map(([key]) => [key, {
    label: labels[key], sourceMetric: key === "engagement" && derivedFormula.length ? derivedFormula.join(" + ") : key,
    // Unknown reporting windows and definitions must not be merged across imports.
    comparisonKey: `report:${source}:${fileName}:${options.syncedAt || Date.now()}:${key}`,
    period, reportedItems: coverage[key], totalItems: rows.length, itemLabel: "rows",
  }]));
  return {
    ...totals,
    schemaVersion: 2, metricDefinitions, period,
    // A report's publication dates do not establish daily observation history.
    seriesKind: "report",
    source,
    syncedAt: options.syncedAt || new Date().toISOString(),
    importedRows: rows.length,
    fileName,
    series: series.slice(-90),
  };
}
