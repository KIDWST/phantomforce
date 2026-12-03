/** Pure summaries of existing workspace metadata GET DTOs. This module is not an authority or capability issuer. Callers must use scoped clients and invalidate on workspace/sign-in changes. Output contains fixed labels, counts, coverage states and safe timestamps only; no identities, content, URLs or I/O. */
import { socialConnectorsFromResponse } from "./social-connection-state.js?v=phantom-live-20261202-277";
const LABELS = Object.freeze({ gmail: "Gmail", youtube: "YouTube", facebook: "Facebook Pages", instagram: "Instagram", tiktok: "TikTok", x: "X", linkedin: "LinkedIn", pinterest: "Pinterest" });
const GENERIC = ["tiktok", "x", "linkedin", "pinterest"];
const PHASES = ["pending", "exchanging", "selecting", "installing", "retiring", "completed", "failed", "cancelled"];
const COVERAGE = ["unknown", "not_reported", "not_supported", "limited_access", "not_requested", "not_synced", "cached", "ready", "partial", "unavailable", "attention", "historical_unavailable", "events_not_subscribed", "events_ready", "not_subscribed"];
function bad() { throw new Error("Invalid metadata"); }
function object(value) { if (!value || typeof value !== "object" || Array.isArray(value)) bad(); return value; }
function bool(value) { if (typeof value !== "boolean") bad(); return value; }
function enumOf(value, allowed) { if (!allowed.includes(value)) bad(); return value; }
function array(value, max) { if (!Array.isArray(value) || value.length > max) bad(); return value; }
function context(value) { object(value); if (typeof value.tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(value.tenantId) || !Number.isSafeInteger(value.now) || value.now < 0) bad(); return value; }
function stamp(value, at) { if (value === null || value === undefined || value === "") return null; if (typeof value !== "string" || value.length > 100 || !Number.isFinite(Date.parse(value))) bad(); return Date.parse(value) <= at ? new Date(value).toISOString() : null; }
function latest(values) { return values.filter(Boolean).sort().at(-1) || null; }
function freeze(value) { if (value && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }
function empty(id, state = "unavailable") { return { id, label: LABELS[id], metadata: state, setup: { state: "unknown", reportedCanConnect: null, providerAppAvailable: null }, access: { canManage: null, canStartConnection: null, visibility: "unknown" }, counts: { visibleRecords: null, savedVisible: null, readableVisible: null, attentionVisible: null, pendingVisible: null, waitingVisible: null, freshAuthorizationRequiredVisible: null, recoveryRequiredVisible: null, pendingKnown: false, workspaceTotalsKnown: false }, syncPermittedVisible: null, syncReadyVisible: null, stagedVisible: null, operations: {}, lastSuccessfulSyncAt: null }; }
function native(dto, ctx, id, key, max) {
  context(ctx); object(dto); if (dto.ok !== true || dto.tenant_id !== ctx.tenantId) bad(); bool(dto.canManage); object(dto.readiness);
  const rows = array(dto[key], max); rows.forEach(object);
  const summary = empty(id, "available"); summary.setup = { state: enumOf(dto.readiness.state, ["configuration_required", "ready", "attention"]), reportedCanConnect: bool(dto.readiness.canConnect), providerAppAvailable: null };
  summary.access = { canManage: dto.canManage, canStartConnection: dto.canManage && dto.readiness.canConnect, visibility: dto.canManage ? "workspace_manager" : "accessible_only" };
  // Current metadata DTOs report visible records, not a typed receipt proving
  // a complete workspace inventory. Ready manager pending state is separate.
  const pendingKnown = dto.canManage && dto.readiness.state === "ready";
  summary.counts = { visibleRecords: rows.length, savedVisible: 0, readableVisible: 0, attentionVisible: 0, pendingVisible: 0, waitingVisible: 0, freshAuthorizationRequiredVisible: 0, recoveryRequiredVisible: 0, pendingKnown, workspaceTotalsKnown: false };
  summary.syncReadyVisible = 0; summary.stagedVisible = 0; return { summary, rows };
}
function addAttempt(summary, value, at, format) {
  object(value); enumOf(value.phase, summary.id === 'gmail' ? ['preparing', ...PHASES] : PHASES); if (["completed", "failed", "cancelled"].includes(value.phase)) return;
  const recovery = bool(value.needsRecovery), explicitFresh = value.requiresFreshAuthorization === undefined ? false : bool(value.requiresFreshAuthorization);
  let expiresAt;
  if (format === "iso") { if (typeof value.expiresAt !== "string" || value.expiresAt.length > 100 || !Number.isFinite(Date.parse(value.expiresAt))) bad(); expiresAt = Date.parse(value.expiresAt); }
  else { if (!Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0) bad(); expiresAt = value.expiresAt; }
  // YouTube retiring is synthesized from an already accepted completed
  // authorization. Its original OAuth deadline does not expire local cleanup.
  const retiring = value.phase === "retiring", fresh = explicitFresh || !retiring && expiresAt <= at;
  summary.counts.pendingVisible++;
  summary.counts.waitingVisible += Number(!retiring && !fresh && !recovery);
  // These two attention counts can overlap. They never increase the unique
  // unfinished total or imply that another actor's attempt is actionable.
  summary.counts.freshAuthorizationRequiredVisible += Number(fresh);
  summary.counts.recoveryRequiredVisible += Number(recovery);
}
function add(summary, key, state, { eligible = false, observedAt = null, coverageSince = null } = {}) {
  enumOf(state, COVERAGE); const op = summary.operations[key] ||= { visibleRecords: 0, readReadyVisible: 0, coverage: {}, lastSuccessfulSyncAt: null, coverageSince: null };
  op.visibleRecords++; if (eligible) op.readReadyVisible++; op.coverage[state] = (op.coverage[state] || 0) + 1;
  op.lastSuccessfulSyncAt = latest([op.lastSuccessfulSyncAt, observedAt]); op.coverageSince = latest([op.coverageSince, coverageSince]);
}
function finish(summary) { summary.lastSuccessfulSyncAt = latest([summary.lastSuccessfulSyncAt, ...Object.values(summary.operations).map(op => op.lastSuccessfulSyncAt)]); return freeze(summary); }
function safely(id, run) { try { return run(); } catch { return freeze(empty(id, "invalid")); } }

export function summarizeGmail(dto, ctx) { return safely("gmail", () => {
  const modern = dto?.schemaVersion === 2;
  if (dto?.schemaVersion !== undefined && ![1, 2].includes(dto.schemaVersion)) bad();
  const { summary, rows } = native(dto, ctx, "gmail", "mailboxes", modern ? 16 : 1);
  summary.syncPermittedVisible = 0;
  if (modern) {
    const records = new Set(), connections = new Set();
    for (const row of rows) {
      if (typeof row.recordId !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(row.recordId) || typeof row.id !== 'string' || !row.id || records.has(row.recordId) || connections.has(row.id)) bad();
      records.add(row.recordId); connections.add(row.id);
    }
    if (dto.canManage) {
      const attempts = array(dto.pendingAuthorizations, 16), ids = new Set(), pendingRecords = new Set();
      for (const value of attempts) {
        object(value);
        if (typeof value.recordId !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value.recordId) || typeof value.attemptId !== 'string' || !value.attemptId || ids.has(value.attemptId) || pendingRecords.has(value.recordId)) bad();
        ids.add(value.attemptId); pendingRecords.add(value.recordId); addAttempt(summary, value, ctx.now, 'iso');
      }
    }
  } else if (dto.canManage && dto.pendingAuthorization !== null && dto.pendingAuthorization !== undefined) addAttempt(summary, dto.pendingAuthorization, ctx.now, "iso");
  for (const row of rows) {
    enumOf(row.status, ["connected", "attention", "needs_reauthorization"]); object(row.access); object(row.cache);
    const read = bool(row.access.read) && bool(row.readReady), permitted = bool(row.access.sync), sync = bool(row.syncReady) && permitted;
    enumOf(row.cache.coverage, ["cached", "unavailable"]); bool(row.cache.stagePending);
    summary.counts.savedVisible++; summary.counts.readableVisible += Number(read); summary.counts.attentionVisible += Number(row.status !== "connected"); summary.syncPermittedVisible += Number(permitted); summary.syncReadyVisible += Number(sync); summary.stagedVisible += Number(row.cache.stagePending);
    const successful = read && row.cache.coverage === "cached" ? stamp(row.cache.lastSyncedAt, ctx.now) : null;
    add(summary, "email", read ? row.cache.coverage : "unavailable", { eligible: read, observedAt: successful });
    add(summary, "sending", "not_supported");
  }
  return finish(summary);
}); }

export function summarizeYouTube(dto, ctx) { return safely("youtube", () => {
  const { summary, rows } = native(dto, ctx, "youtube", "records", 20);
  // The actual member branch hardcodes attention solely for manager access.
  // It reports no platform setup evidence, even when the app is healthy.
  if (!dto.canManage) summary.setup.state = "unknown";
  for (const row of rows) {
    enumOf(row.status, ["connected", "attention", "needs_reauthorization"]); object(row.cache);
    const saved = bool(row.hasConnection), read = saved && bool(row.readReady), comments = bool(row.commentsReady), analytics = bool(row.analyticsReady), sync = saved && bool(row.syncReady);
    bool(row.cache.stagePending); if (row.pendingAuthorization) addAttempt(summary, row.pendingAuthorization, ctx.now, "iso");
    summary.counts.savedVisible += Number(saved); summary.counts.readableVisible += Number(read); summary.counts.attentionVisible += Number(saved && row.status !== "connected"); summary.syncReadyVisible += Number(sync); summary.stagedVisible += Number(row.cache.stagePending);
    const commentsCoverage = row.cache.commentsCoverage, analyticsCoverage = row.cache.analyticsCoverage;
    if (commentsCoverage !== null) { object(commentsCoverage); for (const key of ["topLevelWindowExhausted", "repliesExhausted", "communityPostsIncluded", "moderationIncluded", "directMessagesIncluded", "olderThreadsRefreshed"]) bool(commentsCoverage[key]); }
    if (analyticsCoverage !== null) object(analyticsCoverage);
    // Comment coverage is always bounded; exhausted requested pages != all channel history.
    add(summary, "comments", !read ? "unavailable" : !comments ? "not_requested" : commentsCoverage ? "partial" : "not_synced", { eligible: read && comments, observedAt: read && comments && commentsCoverage ? stamp(commentsCoverage.observedAt, ctx.now) : null });
    add(summary, "analytics", !read ? "unavailable" : !analytics ? "not_requested" : analyticsCoverage ? "partial" : "not_synced", { eligible: read && analytics, observedAt: read && analytics && analyticsCoverage ? stamp(analyticsCoverage.observedAt, ctx.now) : null });
    // A row's lastSyncedAt is a real committed sync, but does not identify which feature.
    if (read) summary.lastSuccessfulSyncAt = latest([summary.lastSuccessfulSyncAt, stamp(row.cache.lastSyncedAt, ctx.now)]);
  }
  return finish(summary);
}); }

function meta(dto, ctx, id) {
  const result = native(dto, ctx, id, "records", 20); array(dto.pendingAuthorizations, 100);
  for (const value of dto.pendingAuthorizations) addAttempt(result.summary, value, ctx.now, "millis");
  // access.sync is permission to try; these list DTOs expose neither effective
  // per-record sync readiness nor whether a staged scan exists.
  result.summary.syncPermittedVisible = 0; result.summary.syncReadyVisible = null; result.summary.stagedVisible = null;
  return result;
}
function metaRow(summary, row) {
  enumOf(row.state, ["connected", "attention"]); object(row.access); object(row.features); object(row.coverage);
  const read = bool(row.access.read); bool(row.access.manage); bool(row.access.triage); const sync = bool(row.access.sync);
  summary.counts.savedVisible++; summary.counts.readableVisible += Number(read); summary.counts.attentionVisible += Number(row.state === "attention"); summary.syncPermittedVisible += Number(sync); return read;
}
function metaCoverage(summary, row, key, allowed, read, ctx, timeKey, { requested = true, since = false } = {}) {
  const part = object(row.coverage[key]), state = enumOf(part.state, allowed);
  const visibleState = !read ? "unavailable" : !requested ? "not_requested" : state;
  const at = requested && read && ["ready", "partial", "cached", "events_ready"].includes(state) ? stamp(part[timeKey], ctx.now) : null;
  add(summary, key, visibleState, { eligible: read && requested && ["ready", "partial", "events_ready"].includes(state), observedAt: since ? null : at, coverageSince: since ? at : null });
}
export function summarizeFacebook(dto, ctx) { return safely("facebook", () => {
  const { summary, rows } = meta(dto, ctx, "facebook");
  for (const row of rows) {
    const read = metaRow(summary, row), comments = bool(row.features.comments), analytics = bool(row.features.analytics), live = bool(row.features.liveUpdates);
    metaCoverage(summary, row, "comments", ["not_synced", "ready", "partial", "unavailable"], read, ctx, "committedAt", { requested: comments });
    metaCoverage(summary, row, "analytics", ["not_requested", "not_synced", "ready", "partial", "unavailable"], read, ctx, "committedAt", { requested: analytics });
    metaCoverage(summary, row, "reviews", ["historical_unavailable", "events_not_subscribed", "events_ready", "attention"], read, ctx, "eventsSince", { since: true });
    metaCoverage(summary, row, "liveUpdates", ["not_requested", "not_subscribed", "ready", "attention"], read, ctx, "confirmedAt", { requested: live, since: true });
    // Native Page index has NO post-reaction coverage/consent field. Analytics intent is insufficient.
    add(summary, "reactionSnapshots", "not_reported");
  }
  return finish(summary);
}); }
export function summarizeInstagram(dto, ctx) { return safely("instagram", () => {
  const { summary, rows } = meta(dto, ctx, "instagram");
  for (const row of rows) {
    const read = metaRow(summary, row);
    for (const key of ["comments", "media", "analytics"]) {
      const requested = bool(row.features[key]);
      metaCoverage(summary, row, key, ["not_requested", "not_synced", "partial", "unavailable"], read, ctx, key === "comments" ? "committedAt" : "observedAt", { requested });
    }
    metaCoverage(summary, row, "liveUpdates", ["not_requested", "not_subscribed", "ready", "attention"], read, ctx, "confirmedAt", { requested: bool(row.features.liveUpdates), since: true });
    // Media coverage alone does not establish that any individual like_count was returned.
    add(summary, "mediaLikeSnapshots", "not_reported");
  }
  return finish(summary);
}); }

const GENERIC_STATES = ["PLATFORM_UNCONFIGURED", "PROVIDER_REVIEW_PENDING", "AVAILABLE_TO_CONNECT", "CONNECTING", "ASSET_SELECTION_REQUIRED", "CONNECTED", "LIMITED_PERMISSIONS", "DEGRADED", "REAUTH_REQUIRED", "DISCONNECTED"];
export function summarizeGeneric(dto, ctx) {
  if (dto?.social_connections?.schemaVersion !== undefined) {
    try {
      context(ctx); if (dto.tenant_id !== ctx.tenantId) bad();
      const providers = socialConnectorsFromResponse(dto);
      return freeze(GENERIC.map(id => {
        const row = providers.find(value => value.id === id), summary = empty(id, "available");
        if (!row?.multiAccount) bad();
        const accounts = row.accounts, pending = row.pendingAttempts.filter(attempt => !["completed", "cancelled"].includes(attempt.phase));
        summary.setup = { state: row.setup.state, reportedCanConnect: row.setup.canConnect ?? null, providerAppAvailable: row.oauthConfigured };
        summary.access = { canManage: dto.can_manage_accounts, canStartConnection: !dto.can_manage_accounts || !row.oauthConfigured || row.setup.state === "review_pending" || row.setup.remainingSlots === 0 ? false : row.setup.canConnect ?? null, visibility: dto.can_manage_accounts ? "workspace_manager" : "accessible_only" };
        const fresh = pending.filter(attempt => attempt.freshAuthRequired || attempt.expiresAt <= ctx.now).length;
        summary.counts = { visibleRecords: accounts.length, savedVisible: accounts.length, readableVisible: null, attentionVisible: accounts.filter(account => ["REAUTH_REQUIRED", "DEGRADED", "LIMITED_PERMISSIONS"].includes(account.connectionStatus)).length, pendingVisible: pending.length, waitingVisible: pending.length - fresh, freshAuthorizationRequiredVisible: fresh, recoveryRequiredVisible: pending.length ? null : 0, pendingKnown: dto.can_manage_accounts, workspaceTotalsKnown: false };
        summary.connectionState = ["REAUTH_REQUIRED", "DEGRADED", "LIMITED_PERMISSIONS"].find(state => accounts.some(account => account.connectionStatus === state)) || (accounts.some(account => account.configured) ? "CONNECTED" : "DISCONNECTED");
        const analytics = accounts.filter(account => account.configured && ["ANALYTICS_READY", "FULL"].includes(account.capabilityStatus)).length;
        summary.analyticsAuthorization = analytics ? "authorized" : accounts.some(account => account.configured) ? "not_authorized" : "unavailable";
        add(summary, "comments", "not_supported"); add(summary, "reviews", "not_supported"); add(summary, "analytics", "not_reported");
        return finish(summary);
      }));
    } catch { return freeze(GENERIC.map(id => empty(id, "invalid"))); }
  }
  let providers;
  try { context(ctx); object(dto); if (dto.ok !== true || dto.tenant_id !== ctx.tenantId) bad(); bool(dto.can_manage_accounts); providers = array(object(dto.social_connections).providers, 20); }
  catch { return freeze(GENERIC.map(id => empty(id, "invalid"))); }
  return freeze(GENERIC.map(id => safely(id, () => {
    const matches = providers.filter(row => row?.provider === id); if (matches.length !== 1) return empty(id, matches.length ? "invalid" : "unavailable");
    const row = matches[0], state = enumOf(row.connectionStatus, GENERIC_STATES), capability = enumOf(row.capabilityStatus, ["NONE", "IDENTITY_ONLY", "ANALYTICS_READY", "PUBLISH_READY", "FULL"]), configured = bool(row.globallyAvailable), pending = bool(row.authorizationPending);
    const connected = ["CONNECTED", "LIMITED_PERMISSIONS"].includes(state), saved = connected || ["REAUTH_REQUIRED", "DEGRADED"].includes(state), analytic = connected && ["ANALYTICS_READY", "FULL"].includes(capability);
    // globallyAvailable proves credential presence/rollout, not valid callback
    // configuration or secure-custody admission. Those are checked by start().
    const summary = empty(id, "available"); summary.setup = { state: !configured ? "configuration_required" : state === "PROVIDER_REVIEW_PENDING" ? "review_pending" : "app_available", reportedCanConnect: null, providerAppAvailable: configured };
    summary.access = { canManage: dto.can_manage_accounts, canStartConnection: !dto.can_manage_accounts || !configured || state === "PROVIDER_REVIEW_PENDING" ? false : null, visibility: dto.can_manage_accounts ? "workspace_manager" : "accessible_only" };
    const savedCount = saved ? 1 : ["CONNECTING", "ASSET_SELECTION_REQUIRED"].includes(state) ? null : 0;
    const pendingCount = Number(pending || state === "CONNECTING");
    // Generic status exposes a boolean, not attempt lifetime/recovery state.
    summary.counts = { visibleRecords: savedCount, savedVisible: savedCount, readableVisible: null, attentionVisible: ["REAUTH_REQUIRED", "DEGRADED", "LIMITED_PERMISSIONS"].includes(state) ? 1 : 0, pendingVisible: pendingCount, waitingVisible: pendingCount ? null : 0, freshAuthorizationRequiredVisible: pendingCount ? null : 0, recoveryRequiredVisible: pendingCount ? null : 0, pendingKnown: true, workspaceTotalsKnown: false };
    summary.connectionState = state; summary.analyticsAuthorization = analytic ? "authorized" : connected ? "not_authorized" : "unavailable";
    summary.syncReadyVisible = null; summary.stagedVisible = null;
    add(summary, "comments", "not_supported"); add(summary, "reviews", "not_supported"); add(summary, "analytics", "not_reported");
    // Capability/updatedAt prove neither cached metrics nor a successful provider read.
    return finish(summary);
  })));
}
export function summarizeChannels(input, ctx) {
  object(input); context(ctx);
  const summaries = [summarizeGmail(input.gmail, ctx), summarizeYouTube(input.youtube, ctx), summarizeFacebook(input.facebook, ctx), summarizeInstagram(input.instagram, ctx), ...summarizeGeneric(input.generic, ctx)];
  return freeze({ providers: summaries });
}

