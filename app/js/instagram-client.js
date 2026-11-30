/* One captured workspace and sign-in; all Instagram responses stay in memory. */
export const INSTAGRAM_CALLBACK_PROTOCOL = "phantomforce.instagram-oauth.v1";
const scopeChanged = () => Object.assign(new Error("The workspace or sign-in changed. Reopen Instagram accounts."), { name: "AbortError", code: "scope_changed" });
const invalid = () => { throw new Error("The Instagram response could not be verified. Refresh its saved status."); };
const id = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : invalid();
const number = (value, min = 0) => Number.isSafeInteger(value) && value >= min ? value : invalid();
const text = (value, max = 6000) => typeof value === "string" && value.length <= max ? value : invalid();
const bool = value => typeof value === "boolean" ? value : invalid();
const nullable = (value, check) => value === null ? null : check(value);
const date = value => { const raw = text(value, 100); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw))) invalid(); const day = new Date(raw.slice(0, 10) + "T00:00:00Z"); if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== raw.slice(0, 10)) invalid(); return value; };
const phases = ["pending", "exchanging", "selecting", "installing", "completed", "failed", "cancelled"];
const array = (value, max, check) => { if (!Array.isArray(value) || value.length > max) invalid(); value.forEach(check); return value; };
const unique = (values, key) => { if (new Set(values.map(value => value[key])).size !== values.length) invalid(); };
function features(value) { for (const key of ["comments", "media", "analytics", "liveUpdates"]) bool(value?.[key]); return value; }
function coverage(value) {
  for (const key of ["comments", "media", "analytics"]) { const part = value?.[key]; if (!part || !["not_requested", "not_synced", "partial", "unavailable"].includes(part.state)) invalid(); text(part.detail, 4000); }
  const comments = value.comments, media = value.media, analytics = value.analytics, live = value.liveUpdates;
  for (const part of [comments, media]) { if (part.bounded !== true) invalid(); bool(part.scanComplete); nullable(part.windowStart, date); nullable(part.windowEnd, date); number(part.media); }
  nullable(comments.committedAt, date); number(comments.comments); number(comments.replies); nullable(media.observedAt, date);
  for (const key of ["observedAt", "rangeStart", "rangeEnd"]) nullable(analytics[key], date);
  if (!live || !["not_requested", "not_subscribed", "ready", "attention"].includes(live.state)) invalid(); text(live.detail, 4000); nullable(live.confirmedAt, date); return value;
}
function row(value) {
  id(value?.recordId); number(value.version, 1); if (!["connected", "attention"].includes(value.state)) invalid();
  nullable(value.displayName, value => text(value, 500)); nullable(value.sourceUrl, value => text(value, 2048)); nullable(value.appKey, value => text(value, 180)); nullable(value.cacheRevision, number);
  for (const field of ["verifiedAt", "verificationDeadlineAt", "dataExpiresAt"]) nullable(value[field], date);
  for (const field of ["read", "manage", "sync", "triage"]) bool(value.access?.[field]); bool(value.autoSync?.enabled); bool(value.autoSync?.paused); nullable(value.autoSync.reason, value => text(value, 2000)); bool(value.shareWithWorkspace);
  if (value.sendReady !== false || value.publishReady !== false) invalid(); features(value.features); coverage(value.coverage); return value;
}
function attempt(value) {
  id(value?.attemptId); number(value.attemptVersion, 1); nullable(value.recordId, id); if (!phases.includes(value.phase) || !["connect", "reconnect"].includes(value.intent)) invalid();
  number(value.expiresAt, 1); bool(value.needsRecovery); bool(value.requiresFreshAuthorization); text(value.message, 2000);
  array(value.options, 100, option => { id(option.selectionKey); text(option.displayName, 500); bool(option.commentsAvailable); bool(option.mediaAvailable); bool(option.analyticsAvailable); bool(option.liveUpdatesAvailable); }); unique(value.options, "selectionKey"); return value;
}
function triage(value) { if (!["new", "open", "waiting", "resolved"].includes(value?.status) || !["normal", "high"].includes(value.priority) || typeof value.categoryId !== "string" || !/^[a-z][a-z0-9_-]{0,59}$/.test(value.categoryId)) invalid(); text(value.assignee, 180); text(value.notes, 6000); }
function item(value) { if (typeof value?.id !== "string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(value.id) || !["comment", "reply"].includes(value.kind)) invalid(); number(value.version, 1); nullable(value.parentId, value => text(value, 200)); text(value.title, 500); text(value.body, 12000); bool(value.bodyTruncated); text(value.author, 500); for (const key of ["occurredAt", "observedAt", "expiresAt"]) date(value[key]); nullable(value.sourceUrl, value => text(value, 2048)); if (!["provider_read", "signed_webhook"].includes(value.verification)) invalid(); triage(value); return value; }
function sync(value) { number(value?.committedRevision); nullable(value.committedAt, date); for (const key of ["comments", "media"]) { const part = value[key]; for (const field of ["pending", "canContinue", "paused"]) bool(part?.[field]); nullable(part.reason, value => text(value, 2000)); number(part.processedMedia); } return value; }
function count(value) { if (!value || !["ready", "unavailable", "not_synced"].includes(value.state)) invalid(); nullable(value.reason, value => text(value, 2000));
  if (value.value === null) { if (value.observedAt !== null || value.expiresAt !== null || value.state === "ready") invalid(); }
  else { number(value.value); if (value.value > 1e15 || value.state === "not_synced") invalid(); date(value.observedAt); date(value.expiresAt); if (Date.parse(value.expiresAt) <= Date.parse(value.observedAt)) invalid(); } return value; }
function media(value) { id(value?.mediaRef); number(value.version, 1); if (!["IMAGE", "VIDEO", "CAROUSEL_ALBUM"].includes(value.mediaType)) invalid(); date(value.publishedAt); text(value.sourceUrl, 2048); date(value.observedAt); date(value.expiresAt);
  if (Date.parse(value.publishedAt) > Date.parse(value.observedAt) || Date.parse(value.expiresAt) <= Date.parse(value.observedAt)) invalid(); count(value.likeCount); return value; }
function metric(value) { id(value?.metricRef); if (!["account_reach", "account_views", "account_likes"].includes(value.id) || value.unit !== "count" || value.period !== "day" || !["time_series", "total_value"].includes(value.reportingMode) || !["ready", "unavailable", "not_synced"].includes(value.state)) invalid();
  if ((value.id === "account_reach") !== (value.reportingMode === "time_series")) invalid(); text(value.label, 200); nullable(value.reason, value => text(value, 2000)); date(value.rangeStart); date(value.rangeEnd); if (Date.parse(value.rangeStart) >= Date.parse(value.rangeEnd)) invalid();
  array(value.observations, 31, point => { if (!Number.isFinite(point.value) || point.value < 0 || point.value > 1e15) invalid(); date(point.observedAt); date(point.expiresAt); if (Date.parse(point.expiresAt) <= Date.parse(point.observedAt)) invalid();
    if (value.reportingMode === "total_value") { if (point.periodEndAt !== null) invalid(); } else { date(point.periodEndAt); if (Date.parse(point.periodEndAt) <= Date.parse(value.rangeStart) || Date.parse(point.periodEndAt) > Date.parse(value.rangeEnd)) invalid(); } });
  if (value.reportingMode === "total_value" && value.observations.length > 1 || value.state === "not_synced" && value.observations.length || value.state === "ready" && !value.observations.length) invalid(); if (value.reportingMode === "time_series") unique(value.observations, "periodEndAt"); return value; }
/** Selection only: current encrypted cache resolution and final role/resource
 * fences remain the authority. Range-specific metricRef values never retarget. */
export async function instagramAnalyticsCandidateId(tenantId, kind, reference, metricId) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(tenantId) || !["media", "insights"].includes(kind)) invalid(); id(reference);
  if (kind === "media" ? metricId !== "like_count" : !["account_reach", "account_views", "account_likes"].includes(metricId)) invalid();
  const definition = { kind: "linked", adapterId: kind === "media" ? "native-instagram-media-cache" : "native-instagram-insights-cache", reference, metric: metricId, bindingVersion: kind === "media" ? "native-instagram-media-v1" : "native-instagram-insights-v1", semantics: "snapshot" };
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([tenantId, definition]))); return "acand_" + [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
export function createInstagramClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, isActive = () => true, onInvalidate = () => {} }) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(tenantId)) invalid();
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`, captured = identity(), requests = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  const invalidate = () => { if (disposed) return; disposed = true; for (const controller of requests) controller.abort(); requests.clear();
    for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", check); onInvalidate(); };
  const check = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate); eventTarget?.addEventListener("storage", check);
  async function request(path = "", method = "GET", body) {
    if (!active()) { invalidate(); throw scopeChanged(); }
    const token = getToken(), login = getSessionId(), controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25_000); requests.add(controller);
    // Serialization happens before the first await, so caller mutation cannot
    // change the requested record, version or authorization attempt afterward.
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    try {
      const response = await fetcher(`/api/business-workspaces/instagram${path}`, { method, signal: controller.signal, cache: "no-store", headers: { "x-phantomforce-business": tenantId,
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(login ? { "x-phantomforce-session": login } : {}), ...(encoded !== undefined ? { "Content-Type": "application/json" } : {}) }, ...(encoded !== undefined ? { body: encoded } : {}) });
      const chunks = []; let size = 0; const reader = response.body?.getReader?.();
      if (reader) { try { for (;;) { const part = await reader.read(); if (!active()) { invalidate(); throw scopeChanged(); } if (part.done) break; size += part.value.byteLength; if (size > 4 * 1024 * 1024) { await reader.cancel(); invalid(); } chunks.push(part.value); } } finally { reader.releaseLock(); } }
      else { const encoded = new TextEncoder().encode(await response.text()); size = encoded.byteLength; if (size > 4 * 1024 * 1024) invalid(); chunks.push(encoded); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; } let payload; try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { invalid(); } if (!active()) { invalidate(); throw scopeChanged(); }
      if (!response.ok || payload.ok !== true) {
        const code = typeof payload.code === "string" && /^META_[A-Z_]{1,100}$/.test(payload.code) ? payload.code : "META_UNAVAILABLE";
        const message = code === "META_CONFIGURATION" ? "Instagram needs platform app setup before a professional account can connect." : ["META_AUTH_REQUIRED", "META_SCOPE_REQUIRED", "META_FRESH_AUTHORIZATION_REQUIRED"].includes(code) ? "Reconnect this account to verify its Instagram permissions."
          : response.status === 401 ? "Sign in again to open Instagram accounts." : response.status === 403 || response.status === 404 ? "This account is unavailable to your current workspace account."
            : response.status === 409 ? "This account or sign-in changed. Refresh before trying again." : response.status === 400 ? "Check the Instagram account fields and try again." : "Instagram could not be verified. Refresh its saved status before trying again.";
        throw Object.assign(new Error(message), { status: response.status, code });
      }
      if (payload.tenant_id !== tenantId) invalid(); return payload;
    } finally { clearTimeout(timer); requests.delete(controller); }
  }
  const recordScope = record => Object.freeze({ recordId: id(record.recordId), version: number(record.version, 1) });
  function receiptScope(payload, record, next = false) { if (payload.recordId !== record.recordId || payload.connectionVersion !== record.version + (next ? 1 : 0)) invalid(); return payload; }
  function attemptReceipt(payload, expected) { attempt(payload.attempt); bool(payload.pending); nullable(payload.recordId, id); number(payload.connectionVersion); nullable(payload.record, row);
    if (payload.attempt.attemptId !== expected.attemptId || payload.attempt.attemptVersion !== expected.attemptVersion || payload.attempt.recordId !== payload.recordId || payload.record && (payload.record.recordId !== payload.recordId || payload.record.version !== payload.connectionVersion)
      || payload.attempt.phase === "completed" && (payload.pending || !payload.record) || payload.attempt.phase !== "completed" && payload.record !== null) invalid(); return payload; }
  async function attemptAction(attemptId, attemptVersion, action, extra = {}) { const expected = { attemptId: id(attemptId), attemptVersion: number(attemptVersion, 1) }, prefix = `/attempts/${encodeURIComponent(expected.attemptId)}`;
    return attemptReceipt(await request(prefix + (action ? `/${action}` : `?attemptVersion=${expected.attemptVersion}`), action ? "POST" : "GET", action ? { ...extra, attemptVersion: expected.attemptVersion } : undefined), expected); }
  return { active,
    async load() { const data = await request(); bool(data.canManage); if (!["configuration_required", "ready", "attention"].includes(data.readiness?.state)) invalid(); bool(data.readiness.canConnect); text(data.readiness.message, 4000);
      array(data.apps, 20, app => { text(app.appKey, 180); text(app.label, 200); features(app.features); }); array(data.records, 20, row); unique(data.records, "recordId"); array(data.pendingAuthorizations, 100, attempt); unique(data.pendingAuthorizations, "attemptId"); return data; },
    async start(fields) { const saved = JSON.parse(JSON.stringify(fields)), data = await request("/start", "POST", saved); id(data.attemptId); number(data.attemptVersion, 1); nullable(data.recordId, id); number(data.connectionVersion); number(data.expiresAt, 1); id(data.state); text(data.authorizationUrl, 8192); text(data.callbackOrigin, 300);
      if (data.connectionVersion !== saved.expectedConnectionVersion || saved.recordId && data.recordId !== saved.recordId) invalid(); return data; },
    async complete(fields) { const saved = { ...fields }; return attemptReceipt(await request("/complete", "POST", saved), saved); },
    attemptStatus: (attemptId, attemptVersion) => attemptAction(attemptId, attemptVersion), cancel: (attemptId, attemptVersion) => attemptAction(attemptId, attemptVersion, "cancel"), recover: (attemptId, attemptVersion) => attemptAction(attemptId, attemptVersion, "recover"),
    select: (attemptId, fields) => attemptAction(attemptId, fields.attemptVersion, "select", { selectionKey: id(fields.selectionKey), expectedConnectionVersion: number(fields.expectedConnectionVersion) }),
    async items(raw, cursor) { const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/items?expectedConnectionVersion=${record.version}&limit=50${cursor ? `&cursor=${encodeURIComponent(text(cursor, 8000))}` : ""}`), record);
      number(data.cacheRevision); array(data.items, 50, item); unique(data.items, "id"); array(data.categories, 100, category => { text(category.id, 60); text(category.name, 120); }); nullable(data.page?.nextCursor, value => text(value, 8000)); bool(data.page.truncated); coverage(data.coverage); sync(data.sync); return data; },
    async media(raw, cursor) { const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/media?expectedConnectionVersion=${record.version}&limit=50${cursor ? `&cursor=${encodeURIComponent(text(cursor, 4096))}` : ""}`), record); number(data.cacheRevision); array(data.media, 50, media); unique(data.media, "mediaRef"); nullable(data.page?.nextCursor, value => text(value, 4096)); bool(data.page.truncated); coverage(data.coverage); sync(data.sync); return data; },
    async analytics(raw) { const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/analytics?expectedConnectionVersion=${record.version}`), record); number(data.cacheRevision); coverage(data.coverage); array(data.metrics, 100, metric); unique(data.metrics, "metricRef"); return data; },
    async sync(raw, operation = "all") { if (!["all", "comments", "media", "analytics"].includes(operation)) invalid(); const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/sync`, "POST", { expectedConnectionVersion: record.version, operation }), record); number(data.cacheRevision); coverage(data.coverage); sync(data.sync); return data; },
    async triage(raw, original, cacheRevision, patch) { const record = recordScope(raw), itemId = text(original.id, 200), originalVersion = number(original.version, 1), data = receiptScope(await request(`/${record.recordId}/items/${encodeURIComponent(itemId)}/triage`, "PATCH", { expectedConnectionVersion: record.version, expectedCacheRevision: number(cacheRevision), expectedItemVersion: originalVersion, patch }), record);
      item(data.item); if (data.cacheRevision !== cacheRevision + 1 || data.item.id !== itemId || data.item.version !== originalVersion + 1) invalid(); return data; },
    async settings(raw, fields) { const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/settings`, "PATCH", { ...fields, expectedConnectionVersion: record.version }), record, true); row(data.record); if (data.record.recordId !== record.recordId || data.record.version !== data.connectionVersion) invalid(); return data; },
    async disconnect(raw) { const record = recordScope(raw), data = receiptScope(await request(`/${record.recordId}/disconnect`, "POST", { expectedConnectionVersion: record.version }), record, true); if (data.record !== null) invalid(); return data; },
    destroy() { invalidate(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", check); },
  };
}

export function createInstagramPopupFlow({ client, windowObject = globalThis.window, onNotice = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  let pending = null;
  function cleanup(cancel = false) { const current = pending; pending = null; if (!current) return; windowObject.removeEventListener("message", current.listener); clearInterval(current.timer); try { current.popup.close(); } catch {}
    if (cancel && !current.accepted && current.attemptId && client.active()) void client.cancel(current.attemptId, current.attemptVersion).catch(() => {});
    current.reject?.(Object.assign(new Error("Instagram sign-in was closed. Refresh to check its saved status."), { code: "oauth_cancelled" })); }
  return { async connect(rawFields) {
    if (pending) throw new Error("Finish or close the current sign-in window first."); if (!client.active()) throw scopeChanged(); const fields = JSON.parse(JSON.stringify(rawFields));
    const popup = windowObject.open("about:blank", `pf-instagram-${globalThis.crypto?.randomUUID?.() || now()}`, "popup,width=580,height=740"); if (!popup) throw new Error("Allow the sign-in window, then choose Connect again.");
    let resolveResult, rejectResult; const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; }); result.catch(() => {});
    const current = { popup, accepted: false, attemptId: "", attemptVersion: 0, state: "", origin: "", listener: null, timer: null, reject: rejectResult }; pending = current;
    current.listener = async event => {
      if (pending !== current || current.accepted || !client.active() || event.source !== popup || event.origin !== current.origin) return; const value = event.data;
      if (!value || value.protocol !== INSTAGRAM_CALLBACK_PROTOCOL || value.type !== "authorization_response" || value.state !== current.state || Boolean(value.code) === Boolean(value.error)
        || value.code && (typeof value.code !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(value.code)) || value.error && (typeof value.error !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value.error))) return;
      if (value.error) { current.reject = null; cleanup(true); rejectResult(new Error("Instagram sign-in was not completed. Refresh its saved status.")); return; }
      current.accepted = true; clearInterval(current.timer);
      try { let receipt = await client.complete({ attemptId: current.attemptId, attemptVersion: current.attemptVersion, state: current.state, code: value.code });
        for (let tries = 0; receipt.pending === true && ["exchanging", "installing"].includes(receipt.attempt?.phase) && tries < 15; tries++) { if (pending !== current || !client.active()) throw scopeChanged(); onNotice("Verifying Instagram account access..."); await wait(1000); receipt = await client.attemptStatus(current.attemptId, current.attemptVersion); }
        if (pending !== current || !client.active()) throw scopeChanged(); if (receipt.attempt?.attemptId !== current.attemptId || receipt.attempt.attemptVersion !== current.attemptVersion) invalid();
        current.reject = null; cleanup(); resolveResult(receipt);
      } catch (error) { if (pending === current) { current.reject = null; cleanup(); } rejectResult(error); }
    };
    windowObject.addEventListener("message", current.listener); current.timer = setInterval(() => { if (!client.active() || popup.closed || current.expiresAt && now() >= current.expiresAt) cleanup(true); }, 500);
    try { const start = await client.start(fields); if (pending !== current || !client.active()) throw scopeChanged(); const url = new URL(start.authorizationUrl), state = url.searchParams.getAll("state"), origin = new URL(start.callbackOrigin);
      const local = ["127.0.0.1", "localhost"].includes(windowObject.location.hostname), allowed = new Set(["https://app.phantomforce.online", "https://admin.phantomforce.online", ...(local ? [windowObject.location.origin] : [])]);
      if (url.origin !== "https://www.facebook.com" || url.pathname !== "/v27.0/dialog/oauth" || url.username || url.password || url.hash || state.length !== 1 || state[0] !== start.state || !/^[A-Za-z0-9_-]{43}$/.test(start.state)
        || origin.href !== origin.origin + "/" || !allowed.has(origin.origin) || start.connectionVersion !== fields.expectedConnectionVersion || fields.recordId && start.recordId !== fields.recordId || start.expiresAt <= now()) invalid();
      current.attemptId = id(start.attemptId); current.attemptVersion = number(start.attemptVersion, 1); current.state = start.state; current.origin = origin.origin; current.expiresAt = number(start.expiresAt, 1);
      popup.location.replace(url.href); onNotice("Finish Instagram sign-in in the opened window. Then choose one professional account here.");
    } catch (error) { current.reject = null; cleanup(true); rejectResult(error); } return result;
  }, destroy: () => cleanup(true) };
}
