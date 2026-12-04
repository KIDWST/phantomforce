/* Pure projection of a verified Metricool report. No requests, persistence,
 * aggregation, numeric coercion, interpolation, or inferred comparison rates. */
const DAY = 86400000, WINDOW_DAYS = 14;
const NETWORKS = new Set(['instagram', 'facebook', 'youtube', 'tiktok']);
const DEFAULTS = Object.freeze({
  instagram: ['IGEV05', 'IGEV06', 'IGEV01'],
  facebook: ['FBEV49', 'FBEV17', 'FBEV22'],
  youtube: ['YTEV02', 'YTEV01', 'YTEV05', 'YTEV06'],
  tiktok: [],
});
const CORE_LABELS = Object.freeze({
  IGEV01: 'Followers', IGEV05: 'Views', IGEV06: 'Reach',
  FBEV17: 'Followers', FBEV49: 'Content views', FBEV22: 'Reel video views',
  YTEV01: 'Subscribers', YTEV02: 'Video views', YTEV05: 'Subscribers gained', YTEV06: 'Subscribers lost',
});
const PREFIXES = Object.freeze({ instagram: /^Instagram\s*Evolution\s*>\s*/iu, facebook: /^Facebook\s*Evolution\s*>\s*/iu,
  youtube: /^YouTube\s*Evolution\s*>\s*/iu, tiktok: /^TikTok\s*Evolution\s*>\s*/iu });
const string = value => typeof value === 'string' && value.length > 0 && value.length <= 180 && value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null;
  const at = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value ? at : null;
}
function label(network, id, sourceLabel) {
  if (DEFAULTS[network].includes(id)) return CORE_LABELS[id];
  const stripped = sourceLabel.trim().replace(PREFIXES[network], '').trim();
  const generic = !stripped || stripped === id || /^(?:value|metric|measure|data|field|unknown)(?:\s+\d+)?$/iu.test(stripped);
  return generic ? id : stripped;
}
function freeze(value) { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }

/** Returns null so the caller can retain its raw table when time/number
 * semantics cannot be established. A selected unavailable metric never silently
 * changes into another metric. latest always means the latest returned date,
 * including its null. latestAvailable separately identifies the selected
 * metric's most recent actual numeric observation, including a real zero. */
export function projectMetricoolChart(report, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return null;
  const { metricId } = options;
  if (metricId !== undefined && !string(metricId)) return null;
  if (!report || typeof report !== 'object' || !NETWORKS.has(report.network) || !Array.isArray(report.columns) || report.columns.length < 2 || report.columns.length > 32
    || !Array.isArray(report.rows) || report.rows.length > 1000) return null;
  const from = date(report.from), to = date(report.to);
  if (from === null || to === null || to - from !== (WINDOW_DAYS - 1) * DAY) return null;
  const columns = report.columns;
  if (columns.some(column => !column || typeof column !== 'object' || !string(column.id) || !string(column.label)) || new Set(columns.map(column => column.id)).size !== columns.length) return null;
  const dateIndex = columns.findIndex(column => column.id === 'date');
  if (dateIndex < 0) return null;
  const rows = [], seen = new Set();
  for (const row of report.rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return null;
    const at = date(row[dateIndex]);
    if (at === null || at < from || at > to || seen.has(at)) return null;
    seen.add(at); rows.push({ at, date: row[dateIndex], values: row.slice() });
  }
  rows.sort((left, right) => left.at - right.at);
  const candidates = [];
  for (let index = 0; index < columns.length; index++) {
    if (index === dateIndex) continue;
    const column = columns[index], core = DEFAULTS[report.network].includes(column.id);
    let finite = 0, numeric = true;
    for (const row of rows) {
      const value = row.values[index];
      if (value === null) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15) { numeric = false; break; }
      finite++;
    }
    // A generic all-null/text column does not establish a numeric measure.
    // Reviewed core field IDs may truthfully expose an empty/null series.
    if (numeric && (finite > 0 || core)) candidates.push({ index, id: column.id, label: label(report.network, column.id, column.label), sourceLabel: column.label });
  }
  if (!candidates.length) return null;
  const selected = metricId === undefined
    ? DEFAULTS[report.network].map(id => candidates.find(column => column.id === id)).find(Boolean) || candidates[0]
    : candidates.find(column => column.id === metricId);
  if (!selected) return null;
  const byDate = new Map(rows.map(row => [row.at, row]));
  const points = [];
  for (let index = 0; index < WINDOW_DAYS; index++) {
    const at = from + index * DAY, row = byDate.get(at), value = row ? row.values[selected.index] : null;
    points.push({ date: new Date(at).toISOString().slice(0, 10), value: value === 0 ? 0 : value, reported: !!row });
  }
  const segments = []; let segment = [];
  for (const point of points) {
    if (point.value === null) { if (segment.length) segments.push(segment); segment = []; }
    else segment.push(point);
  }
  if (segment.length) segments.push(segment);
  const finiteCount = points.filter(point => point.value !== null).length, latestRow = rows.at(-1);
  const latest = latestRow ? { date: latestRow.date, value: latestRow.values[selected.index] === 0 ? 0 : latestRow.values[selected.index] } : null;
  let latestAvailable = null;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index].values[selected.index] === null) continue;
    latestAvailable = { date: rows[index].date, value: rows[index].values[selected.index] };
    break;
  }
  return freeze({ network: report.network, from: report.from, to: report.to,
    metrics: candidates.map(({ id, label, sourceLabel }) => ({ id, label, sourceLabel })), metricId: selected.id, metricLabel: selected.label,
    points, segments, latest, latestReturned: latest, latestAvailable, finiteCount, reportedCount: rows.length, singlePoint: finiteCount === 1, hasLine: segments.some(segment => segment.length >= 2) });
}
