/* Shared custom source requests are tenant/login-bound. Browser-only records
   are read solely for explicit migration review, never a shared-data fallback. */
export const LEGACY_ANALYTICS_SOURCES_KEY = "pf.analytics.customSources.v1";
const changed = () => Object.assign(new Error("The workspace or sign-in changed. Reopen Analytics."), { name: "AbortError", code: "analytics_scope_changed" });
export function createAnalyticsSourceClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), isActive = () => true, eventTarget = globalThis.window, onInvalidate = () => {} }) {
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`, captured = identity(), controllers = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  const invalidate = () => { if (disposed) return; disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); onInvalidate(); };
  const storage = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", storage);
  async function request(path = "", method = "GET", body) {
    if (!active()) { invalidate(); throw changed(); }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000); controllers.add(controller);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher(`/api/business-workspaces/analytics/sources${path}`, { method, signal: controller.signal, cache: "no-store", headers: {
        "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json().catch(() => ({}));
      if (!active()) { invalidate(); throw changed(); }
      if (!response.ok || payload.ok !== true) throw Object.assign(new Error(response.status === 401 ? "Sign in again to open shared analytics." : response.status === 403 ? "Current workspace membership and owner or administrator write access are required."
        : response.status === 409 ? "This source changed. Refresh before saving or importing again." : response.status === 400 ? "Check the source definition and recorded values. Browser originals are unchanged."
          : response.status === 413 ? "This import is too large. Browser originals are unchanged." : "Shared analytics could not be verified. Browser copies remain available for review."), { status: response.status });
      if (payload.tenant_id !== tenantId || payload.source && payload.source.tenantId !== tenantId || Array.isArray(payload.sources) && payload.sources.some(source => source.tenantId !== tenantId)) throw Object.assign(new Error("This response belongs to another workspace. No sources were loaded."), { code: "analytics_contract" });
      return payload;
    } catch (error) {
      if (!active()) { invalidate(); throw changed(); }
      if (error.status || error.code === "analytics_contract") throw error;
      throw new Error(error.name === "AbortError" ? "The shared analytics request timed out. Refresh or retry. Browser originals are unchanged." : "Shared analytics could not be verified. Browser copies remain available for review.");
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  const version = value => { if (!Number.isSafeInteger(value) || value < 1) throw new Error("Refresh this source before saving."); return value; };
  return { active, load: () => request(), create: fields => request("", "POST", fields),
    patch: (source, fields) => request(`/${encodeURIComponent(source.id)}`, "PATCH", { ...fields, expectedVersion: version(source.version) }),
    putPoint: (source, fields) => request(`/${encodeURIComponent(source.id)}/points/${encodeURIComponent(fields.date)}`, "PUT", { value: fields.value, note: fields.note || "", expectedVersion: version(source.version) }),
    import: fields => request("/import", "POST", fields),
    destroy() { invalidate(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", storage); },
  };
}
function validDay(value) { const time = new Date(String(value) + "T00:00:00.000Z"); return /^\d{4}-\d{2}-\d{2}$/u.test(String(value)) && Number.isFinite(time.getTime()) && time.toISOString().slice(0, 10) === value; }
export function readAnalyticsBrowserSources({ tenantId, storage = globalThis.localStorage, today = new Date().toISOString().slice(0, 10) }) {
  const entries = [], issues = [], originals = [];
  for (const [namespace, key] of [["workspace", `${LEGACY_ANALYTICS_SOURCES_KEY}::workspace::${encodeURIComponent(tenantId)}`], ["unassigned", LEGACY_ANALYTICS_SOURCES_KEY]]) {
    let raw;
    try { raw = storage?.getItem(key); } catch { issues.push("Browser storage is unavailable. Existing records were not changed."); continue; }
    if (raw === null || raw === undefined) continue;
    originals.push({ namespace, key, raw });
    if (raw.length > 8 * 1024 * 1024) { issues.push("A browser copy is too large to preview. Download a backup before reviewing it separately."); continue; }
    let rows; try { rows = JSON.parse(raw); } catch { issues.push("A browser copy could not be parsed. Its original is unchanged and can be downloaded."); continue; }
    if (!Array.isArray(rows) || rows.length > 2000) { issues.push("A browser copy needs separate review. Its original is unchanged and can be downloaded."); continue; }
    for (const [index, row] of rows.entries()) {
      const label = typeof row?.label === "string" ? row.label.trim().slice(0, 120) : `Browser source ${index + 1}`, unit = ["count", "dollars", "percent"].includes(row?.unit) ? row.unit : "count";
      const legacyId = `${namespace}:${typeof row?.id === "string" ? row.id : `missing-${index}`}`;
      const points = Array.isArray(row?.points) ? row.points : [];
      const problem = !row || typeof row.id !== "string" || !/^[\x21-\x7e]{1,180}$/u.test(row.id) || typeof row.label !== "string" || !label || row.label.length > 120 || !["count", "dollars", "percent"].includes(row.unit) || !Array.isArray(row.points)
        ? "This browser source needs manual review before importing." : points.length > 1000 ? "This source exceeds the shared dated-value limit. The original remains available."
          : points.some(point => !validDay(point?.date) || point.date > today || typeof point.value !== "number" || !Number.isFinite(point.value) || Math.abs(point.value) > 1e15) ? "Review invalid, future or unavailable dated values before importing."
            : new Set(points.map(point => point.date)).size !== points.length ? "This source has repeated dates. Review it before importing." : "";
      entries.push({ legacyId, label, unit, namespace, points: problem ? [] : points.map(point => ({ date: point.date, value: point.value })).sort((left, right) => left.date.localeCompare(right.date)), pointCount: points.length, problem });
    }
  }
  return { entries, issues, originals };
}
export async function analyticsImportKey(sources) {
  const bytes = new TextEncoder().encode(JSON.stringify(sources));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return "browser-import-" + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}
