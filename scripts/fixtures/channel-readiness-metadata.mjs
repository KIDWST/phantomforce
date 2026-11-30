/* Reusable Channels readiness fixtures. Synthetic metadata only: no credentials, bodies,
 * production reads, storage writes or network/provider requests. */
export const CHANNEL_METADATA_SCENARIOS = Object.freeze([
  'manager_empty', 'healthy_attention', 'member_empty', 'limited',
  'pending_reconnect', 'comments_denied_metrics_available',
  'expired_pending_reconnect', 'fresh_authorization_required_reconnect',
  'recovery_required_reconnect', 'retiring_recovery_after_expiry',
]);
export const CHANNEL_METADATA_DEFAULTS = Object.freeze({
  tenantId: 'm18-synthetic', sessionId: 'm18-synthetic-session', now: Date.UTC(2026, 10, 30, 18),
});
const opaque = character => character.repeat(43);
const clone = value => structuredClone(value);
const iso = value => new Date(value).toISOString();
const ready = () => ({ state: 'ready', canConnect: true, message: 'Synthetic private app setup is ready; no account authorization is implied.' });
const fbFeatures = () => ({ comments: true, analytics: true, liveUpdates: false });
const igFeatures = () => ({ comments: true, media: true, analytics: true, liveUpdates: false });

function facebookCoverage(at) {
  return {
    comments: { state: 'partial', committedAt: iso(at - 60000), windowStart: iso(at - 7 * 86400000), windowEnd: iso(at - 60000), posts: 1, comments: 2, replies: 1, bounded: true, detail: 'Synthetic bounded saved comment coverage; not complete Page history.' },
    reviews: { state: 'historical_unavailable', historicalBackfill: false, eventsSince: null, detail: 'Historical recommendations are unavailable. Forward events were not requested.' },
    analytics: { state: 'ready', committedAt: iso(at - 60000), detail: 'Synthetic saved provider periods; no zero filling or Page total inference.' },
    liveUpdates: { state: 'not_requested', confirmedAt: null, detail: 'Forward events were not requested.' },
  };
}
function instagramCoverage(at) {
  const start = iso(Math.floor(at / 86400000) * 86400000 - 7 * 86400000), end = iso(Math.floor(at / 86400000) * 86400000);
  return {
    comments: { state: 'partial', committedAt: iso(at - 60000), windowStart: iso(at - 7 * 86400000), windowEnd: iso(at - 60000), media: 1, comments: 2, replies: 1, scanComplete: false, bounded: true, detail: 'Synthetic verified bounded sample; unseen history is not claimed complete.' },
    media: { state: 'partial', observedAt: iso(at - 60000), windowStart: iso(at - 7 * 86400000), windowEnd: iso(at - 60000), media: 1, scanComplete: false, bounded: true, detail: 'Individually observed media snapshots; no account or daily sum.' },
    analytics: { state: 'partial', observedAt: iso(at - 60000), rangeStart: start, rangeEnd: end, detail: 'Synthetic exact-range reports; range totals are not daily points.' },
    liveUpdates: { state: 'not_requested', confirmedAt: null, detail: 'Forward delivery is not activated; polling is independent.' },
  };
}
function metaRow(kind, at, attention = false, manager = true) {
  const facebook = kind === 'facebook', label = facebook ? 'Page' : 'Instagram account';
  const row = {
    recordId: opaque(facebook ? attention ? 'B' : 'A' : attention ? 'D' : 'C'), version: attention ? 3 : 2,
    state: attention ? 'attention' : 'connected', features: facebook ? fbFeatures() : igFeatures(),
    displayName: attention ? null : `Synthetic ${label} A`, sourceUrl: attention ? null : facebook ? 'https://www.facebook.com/999000000000001' : 'https://www.instagram.com/m18_synthetic_account_a/',
    appKey: manager ? 'm18-synthetic-meta-app' : null, cacheRevision: attention ? null : 4,
    verifiedAt: attention ? null : iso(at - 60000), verificationDeadlineAt: attention ? null : iso(at + 23 * 3600000), dataExpiresAt: attention ? null : iso(at + 28 * 86400000),
    access: { read: !attention, manage: manager, sync: manager, triage: manager && !attention },
    autoSync: { enabled: false, paused: attention, reason: attention ? 'Synthetic verification needs attention.' : null },
    shareWithWorkspace: true, coverage: facebook ? facebookCoverage(at) : instagramCoverage(at), sendReady: false, publishReady: false,
  };
  if (attention) {
    row.coverage.comments.state = 'unavailable'; row.coverage.comments.detail = 'Current verification is unavailable; saved content is hidden.';
    row.coverage.analytics.state = 'unavailable';
    if (facebook) row.coverage.reviews.state = 'attention';
    else row.coverage.media.state = 'unavailable';
  }
  return row;
}
function gmailRow(at, manager = true) {
  return { id: 'm18-synthetic-mailbox', version: 2, provider: 'gmail', ...(manager ? { clientKey: 'm18-synthetic-google' } : {}), address: 'synthetic-mailbox@example.invalid', displayName: 'Workspace Gmail', status: 'connected',
    access: { read: true, sync: manager, triage: manager, manage: manager }, readReady: true, syncReady: manager, sendReady: false,
    routing: { mode: 'dedicated' }, cache: { revision: 4, lastSyncedAt: iso(at - 60000), stagePending: false, coverage: 'cached' }, autoSync: { enabled: false, state: 'disabled', reason: null } };
}
function youtubeRow(at, attention = false) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at)).map(part => [part.type, part.value]));
  const reportingEnd = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - 86400000;
  return { recordId: opaque(attention ? 'F' : 'E'), version: attention ? 3 : 2, provider: 'youtube', clientKey: 'm18-synthetic-google', status: attention ? 'needs_reauthorization' : 'connected', verificationPaused: false,
    channelId: attention ? null : 'UC' + 'a'.repeat(22), title: attention ? null : 'Synthetic YouTube channel A', hasConnection: true,
    readReady: !attention, commentsReady: !attention, analyticsReady: !attention, syncReady: !attention, sendReady: false,
    cache: { revision: attention ? 0 : 4, lastSyncedAt: attention ? null : iso(at - 60000), stagePending: false,
      commentsCoverage: attention ? null : { windowStart: iso(at - 7 * 86400000), observedAt: iso(at - 60000), topLevelWindowExhausted: false, repliesExhausted: false, communityPostsIncluded: false, moderationIncluded: false, directMessagesIncluded: false, olderThreadsRefreshed: false },
      analyticsCoverage: attention ? null : { startDate: iso(reportingEnd - 6 * 86400000).slice(0, 10), endDate: iso(reportingEnd).slice(0, 10), observedAt: iso(at - 60000), timeZone: 'America/Los_Angeles', missingDays: 'unavailable_not_zero', providerProcessingLagPossible: true } } };
}
function provider(provider, connectionStatus = 'AVAILABLE_TO_CONNECT', at) {
  const connected = ['CONNECTED', 'LIMITED_PERMISSIONS'].includes(connectionStatus), reauth = ['REAUTH_REQUIRED', 'DEGRADED'].includes(connectionStatus);
  return { provider, name: ({ tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest', youtube: 'YouTube', facebook: 'Facebook', instagram: 'Instagram' })[provider],
    globallyAvailable: connectionStatus !== 'PLATFORM_UNCONFIGURED', connectionStatus,
    capabilityStatus: !connected ? 'NONE' : connectionStatus === 'LIMITED_PERMISSIONS' ? 'IDENTITY_ONLY' : 'ANALYTICS_READY',
    displayName: connected ? `Synthetic ${provider} account` : '', username: connected ? `m18_synthetic_${provider}` : '', avatarUrl: '', selectedAssetName: '',
    grantedCapabilities: connected ? ['canConnect', 'canReadIdentity', ...(connectionStatus === 'CONNECTED' ? ['canReadAnalytics'] : [])] : [],
    reconnectRequired: reauth, authorizationPending: false, connectionUpdatedAt: connected || reauth ? iso(at - 60000) : '', savedHandleReference: '',
    action: reauth ? 'Permission required' : connected ? 'Connected' : 'Connect account', customerMessage: `Synthetic saved ${provider} metadata only; no live provider check was made.` };
}
function updateGenericCounts(value) {
  const rows = value.social_connections.providers;
  value.social_connections.counts = { live: rows.filter(row => ['CONNECTED', 'LIMITED_PERMISSIONS'].includes(row.connectionStatus)).length,
    ready: rows.filter(row => ['ANALYTICS_READY', 'PUBLISH_READY', 'FULL'].includes(row.capabilityStatus)).length,
    available: rows.filter(row => row.connectionStatus === 'AVAILABLE_TO_CONNECT').length, total: rows.length };
}

/** Fresh independent full response objects. Gmail is intentionally single-slot;
 * healthy+attention peers exist only in the multi-record native families. */
export function createChannelMetadataFixtures(scenario = 'manager_empty', { tenantId = CHANNEL_METADATA_DEFAULTS.tenantId, now = CHANNEL_METADATA_DEFAULTS.now } = {}) {
  if (!CHANNEL_METADATA_SCENARIOS.includes(scenario) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(tenantId) || !Number.isSafeInteger(now) || now <= 0) throw new Error('Invalid synthetic fixture context.');
  const canManage = !['member_empty', 'limited'].includes(scenario), envelope = () => ({ ok: true, tenant_id: tenantId, canManage, readiness: ready() });
  const gmail = { ...envelope(), mailboxes: [], ...(canManage ? { connectionVersion: 0, clients: [{ clientKey: 'm18-synthetic-google', key: 'm18-synthetic-google', label: 'Synthetic Gmail app' }], pendingAuthorization: null } : {}) };
  const youtube = { ...envelope(), records: [], ...(canManage ? { clients: [{ clientKey: 'm18-synthetic-google', label: 'Synthetic YouTube app', feature: 'youtube-analytics' }] } : {}) };
  const facebook = { ...envelope(), apps: canManage ? [{ appKey: 'm18-synthetic-meta-app', label: 'Facebook Pages', features: fbFeatures() }] : [], records: [], pendingAuthorizations: [] };
  const instagram = { ...envelope(), apps: canManage ? [{ appKey: 'm18-synthetic-meta-app', label: 'Configured Instagram professional app', features: igFeatures() }] : [], records: [], pendingAuthorizations: [] };
  const generic = { ok: true, tenant_id: tenantId, read_only: true, social_connect_v2: true, can_manage_accounts: canManage, asset_selections: [],
    social_connections: { mode: 'customer_safe', featureFlag: 'SOCIAL_CONNECT_V2', providers: ['youtube', 'instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'pinterest'].map(id => provider(id, 'AVAILABLE_TO_CONNECT', now)), counts: {}, asset_selections: [] } };
  if (scenario !== 'manager_empty' && scenario !== 'member_empty') {
    gmail.mailboxes = [gmailRow(now, canManage)]; if (canManage) gmail.connectionVersion = 2;
    if (canManage) youtube.records = [youtubeRow(now)];
    facebook.records = [metaRow('facebook', now, false, canManage)]; instagram.records = [metaRow('instagram', now, false, canManage)];
    generic.social_connections.providers = generic.social_connections.providers.map(row => provider(row.provider, 'CONNECTED', now));
  }
  if (!canManage) {
    gmail.readiness.canConnect = false;
    youtube.readiness = { state: 'attention', canConnect: false, message: 'A current workspace owner or administrator manages YouTube connections.' };
    // Meta canConnect is app readiness, not permission to start authorization.
    // Its true value here deliberately requires the UI to also use canManage.
  }
  if (scenario === 'healthy_attention') {
    youtube.records.push(youtubeRow(now, true)); facebook.records.push(metaRow('facebook', now, true)); instagram.records.push(metaRow('instagram', now, true));
    generic.social_connections.providers = generic.social_connections.providers.map(row => row.provider === 'x' ? provider('x', 'REAUTH_REQUIRED', now) : row);
  }
  if (scenario === 'limited') {
    youtube.records = []; facebook.records[0].features.comments = false; facebook.records[0].features.analytics = true;
    facebook.records[0].coverage.comments = { ...facebook.records[0].coverage.comments, state: 'not_synced', committedAt: null, windowStart: null, windowEnd: null, posts: 0, comments: 0, replies: 0, detail: 'Comments were not requested; analytics remains independent.' };
    instagram.records[0].features.comments = false; instagram.records[0].features.media = false;
    instagram.records[0].coverage.comments = { ...instagram.records[0].coverage.comments, state: 'not_requested', committedAt: null, windowStart: null, windowEnd: null, media: 0, comments: 0, replies: 0, detail: 'Comments were not requested.' };
    instagram.records[0].coverage.media = { ...instagram.records[0].coverage.media, state: 'not_requested', observedAt: null, windowStart: null, windowEnd: null, media: 0, detail: 'Media snapshots were not requested.' };
    generic.social_connections.providers = generic.social_connections.providers.map(row => row.provider === 'tiktok' ? provider('tiktok', 'LIMITED_PERMISSIONS', now) : row);
  }
  const reconnectScenarios = ['pending_reconnect', 'expired_pending_reconnect', 'fresh_authorization_required_reconnect', 'recovery_required_reconnect', 'retiring_recovery_after_expiry'];
  if (reconnectScenarios.includes(scenario)) {
    const pending = { attemptId: opaque('G'), attemptVersion: 3, phase: 'pending', expiresAt: iso(now + 600000), needsRecovery: false };
    gmail.pendingAuthorization = clone(pending); youtube.records[0].pendingAuthorization = { ...clone(pending), attemptId: opaque('H') };
    for (const [kind, data, character] of [['facebook', facebook, 'I'], ['instagram', instagram, 'J']]) {
      data.pendingAuthorizations = [{ attemptId: opaque(character), attemptVersion: 1, intent: 'reconnect', recordId: data.records[0].recordId, phase: 'selecting', expiresAt: now + 300000, needsRecovery: false, requiresFreshAuthorization: false,
        message: 'Choose the synthetic account; the existing accepted connection remains available.', options: [{ selectionKey: opaque(kind === 'facebook' ? 'K' : 'L'), displayName: `Synthetic ${kind} selection`, commentsAvailable: true, ...(kind === 'instagram' ? { mediaAvailable: true } : { reviews: 'unavailable' }), analyticsAvailable: true, liveUpdatesAvailable: false }] }];
    }
    generic.social_connections.providers.find(row => row.provider === 'tiktok').authorizationPending = true;
  }
  if (scenario === 'expired_pending_reconnect') {
    gmail.pendingAuthorization.expiresAt = iso(now - 1); youtube.records[0].pendingAuthorization.expiresAt = iso(now - 1);
    Object.assign(facebook.pendingAuthorizations[0], { phase: 'pending', expiresAt: now - 1, requiresFreshAuthorization: true, options: [], message: 'Synthetic authorization expired. Start fresh sign-in; no code replay.' });
    // Unlike Facebook, the actual Instagram list omits expired attempts.
    instagram.pendingAuthorizations = [];
  }
  if (scenario === 'fresh_authorization_required_reconnect') {
    for (const data of [facebook, instagram]) Object.assign(data.pendingAuthorizations[0], { requiresFreshAuthorization: true, options: [], message: 'Synthetic selection expired before the attempt deadline. Fresh authorization is required.' });
    // Gmail/YouTube list DTOs have no requiresFreshAuthorization field. Their
    // ordinary live pending metadata remains unchanged in this scenario.
  }
  if (scenario === 'recovery_required_reconnect') {
    Object.assign(gmail.pendingAuthorization, { phase: 'installing', needsRecovery: true });
    Object.assign(youtube.records[0].pendingAuthorization, { phase: 'installing', needsRecovery: true });
    for (const data of [facebook, instagram]) Object.assign(data.pendingAuthorizations[0], { phase: 'installing', needsRecovery: true, options: [], message: 'Synthetic install was interrupted. Verify saved status before starting another sign-in.' });
  }
  if (scenario === 'retiring_recovery_after_expiry') {
    gmail.pendingAuthorization = null; facebook.pendingAuthorizations = []; instagram.pendingAuthorizations = [];
    generic.social_connections.providers.find(row => row.provider === 'tiktok').authorizationPending = false;
    Object.assign(youtube.records[0].pendingAuthorization, { phase: 'retiring', expiresAt: iso(now - 86400000), needsRecovery: true });
    // Actual YouTube descriptor can report post-publication retirement from a
    // completed accepted attempt. Recovery has no OAuth attempt-expiry check;
    // this is not evidence that the installed connection needs fresh consent.
  }
  if (scenario === 'comments_denied_metrics_available') {
    for (const data of [facebook, instagram]) {
      data.records[0].coverage.comments = { ...data.records[0].coverage.comments, state: 'unavailable', detail: 'Actual comment permission is unavailable. Independently authorized metrics remain available.' };
      data.records[0].access.triage = false;
    }
    // Requested intent stays true. Neither the accepted connection nor the
    // independent metrics are fabricated as lost with the comment permission.
  }
  updateGenericCounts(generic);
  return { gmail, youtube, facebook, instagram, generic };
}

/** A closed GET-only fixture router. No fallback to global fetch exists. */
export function createChannelMetadataGetFetcher(fixtures, { sessionId = CHANNEL_METADATA_DEFAULTS.sessionId, onRequest = () => {} } = {}) {
  const routes = new Map([
    ['/api/business-workspaces/mailboxes', fixtures.gmail], ['/api/business-workspaces/youtube', fixtures.youtube],
    ['/api/business-workspaces/facebook-pages', fixtures.facebook], ['/api/business-workspaces/instagram', fixtures.instagram],
    ['/phantom-ai/ops/social-analytics/status', fixtures.generic],
  ]);
  const captured = new Map([...routes].map(([route, value]) => [route, clone(value)])), tenantId = fixtures.gmail.tenant_id;
  return async (input, init = {}) => {
    if ((init.method || 'GET') !== 'GET' || init.body !== undefined) throw new Error('Synthetic metadata fetcher accepts GET without a body only.');
    if (typeof input !== 'string' || !input.startsWith('/') || input.startsWith('//')) throw new Error('Synthetic metadata fetcher accepts fixed relative paths only.');
    const url = new URL(input, 'https://m18-fixture.invalid'), response = captured.get(url.pathname), headers = new Headers(init.headers);
    if (!response || url.hash || [...url.searchParams].some(([key, value]) => url.pathname !== '/phantom-ai/ops/social-analytics/status' || key !== 'tenant_id' || value !== tenantId) || url.searchParams.getAll('tenant_id').length > 1) throw new Error('Unknown synthetic metadata route.');
    if (headers.get('x-phantomforce-business') !== tenantId || headers.get('x-phantomforce-session') !== sessionId || headers.has('authorization')) throw new Error('Synthetic tenant/session scope mismatch.');
    if (init.signal?.aborted) throw Object.assign(new Error('Synthetic request aborted.'), { name: 'AbortError' });
    onRequest(Object.freeze({ path: url.pathname, method: 'GET', tenantId, sessionId }));
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  };
}

/** Actual current client validation, all transport injected. Safe to import
 * without running; call explicitly or execute this helper with --validate. */
export async function validateChannelMetadataFixtures() {
  const priorFetch = globalThis.fetch; let unexpectedNetworkRequests = 0;
  globalThis.fetch = () => { unexpectedNetworkRequests++; throw new Error('No network is permitted in synthetic metadata validation.'); };
  try {
    const { default: assert } = await import('node:assert/strict');
    const [{ createGmailMailboxClient }, { createYouTubeWorkspaceClient }, { createFacebookPagesClient }, { createInstagramClient }, { socialConnectorsFromResponse }] = await Promise.all([
      import('../../app/js/gmail-mailbox-client.js'), import('../../app/js/youtube-workspace-client.js'), import('../../app/js/facebook-pages-client.js'), import('../../app/js/instagram-client.js'), import('../../app/js/social-connection-state.js'),
    ]);
    const factories = { gmail: createGmailMailboxClient, youtube: createYouTubeWorkspaceClient, facebook: createFacebookPagesClient, instagram: createInstagramClient };
    let nativeLoads = 0, genericNormalizations = 0, deniedMutations = 0, deniedScopes = 0, deniedSessions = 0, deniedCredentialHeaders = 0, deniedUnknownRoutes = 0, rejectedWrongTenantResponses = 0;
    const scenarios = [];
    for (const scenario of CHANNEL_METADATA_SCENARIOS) {
      const fixtures = createChannelMetadataFixtures(scenario), requests = [], fetcher = createChannelMetadataGetFetcher(fixtures, { onRequest: value => requests.push(value) });
      const context = { tenantId: CHANNEL_METADATA_DEFAULTS.tenantId, getTenant: () => CHANNEL_METADATA_DEFAULTS.tenantId, getToken: () => '', getSessionId: () => CHANNEL_METADATA_DEFAULTS.sessionId, getIdentity: () => 'm18-synthetic-captured-identity', eventTarget: new EventTarget(), fetcher };
      for (const [kind, create] of Object.entries(factories)) {
        const client = create(context); try { assert.deepEqual(await client.load(), fixtures[kind]); nativeLoads++; } finally { client.destroy(); }
      }
      const headers = { 'x-phantomforce-business': context.tenantId, 'x-phantomforce-session': CHANNEL_METADATA_DEFAULTS.sessionId };
      const payload = await (await fetcher('/phantom-ai/ops/social-analytics/status?tenant_id=' + context.tenantId, { headers })).json();
      assert.deepEqual(payload, fixtures.generic);
      const normalized = socialConnectorsFromResponse(payload), generic = normalized.filter(row => ['tiktok', 'x', 'linkedin', 'pinterest'].includes(row.id));
      assert.equal(normalized.length, 7); assert.equal(generic.length, 4); genericNormalizations++;
      assert.equal(requests.length, 5); assert.ok(requests.every(row => row.method === 'GET'));
      await assert.rejects(() => fetcher('/api/business-workspaces/mailboxes', { method: 'POST', headers }), /GET/); deniedMutations++;
      await assert.rejects(() => fetcher('/api/business-workspaces/mailboxes', { headers: { ...headers, 'x-phantomforce-business': 'm18-other' } }), /scope/); deniedScopes++;
      await assert.rejects(() => fetcher('/api/business-workspaces/mailboxes', { headers: { ...headers, 'x-phantomforce-session': 'different-synthetic-session' } }), /scope/); deniedSessions++;
      await assert.rejects(() => fetcher('/api/business-workspaces/mailboxes', { headers: { ...headers, authorization: 'Bearer SYNTHETIC-NOT-A-CREDENTIAL' } }), /scope/); deniedCredentialHeaders++;
      await assert.rejects(() => fetcher('/api/business-workspaces/mailboxes/m18-synthetic-mailbox/messages', { headers }), /route/); deniedUnknownRoutes++;
      if (scenario === 'manager_empty') assert.ok([fixtures.gmail.mailboxes, fixtures.youtube.records, fixtures.facebook.records, fixtures.instagram.records].every(rows => rows.length === 0));
      if (scenario === 'healthy_attention') { assert.equal(fixtures.gmail.mailboxes.length, 1); for (const kind of ['youtube', 'facebook', 'instagram']) assert.equal(fixtures[kind].records.length, 2); assert.equal(generic.find(row => row.id === 'x').connectionStatus, 'REAUTH_REQUIRED'); }
      if (scenario === 'member_empty') { assert.equal(fixtures.gmail.canManage, false); assert.equal(fixtures.gmail.clients, undefined); assert.equal(fixtures.youtube.records.length, 0); assert.equal(fixtures.youtube.readiness.canConnect, false); assert.equal(fixtures.facebook.readiness.canConnect, true); assert.equal(fixtures.facebook.apps.length, 0); assert.equal(fixtures.instagram.records.length, 0); }
      if (scenario === 'limited') { assert.equal(fixtures.gmail.mailboxes[0].access.manage, false); assert.equal(fixtures.gmail.mailboxes[0].readReady, true); assert.equal(fixtures.facebook.records[0].appKey, null); assert.equal(fixtures.facebook.records[0].access.read, true); assert.equal(generic.find(row => row.id === 'tiktok').configured, true); assert.equal(generic.find(row => row.id === 'tiktok').capabilityStatus, 'IDENTITY_ONLY'); }
      if (scenario === 'pending_reconnect') { assert.equal(fixtures.gmail.mailboxes[0].status, 'connected'); assert.equal(fixtures.youtube.records[0].readReady, true); for (const kind of ['facebook', 'instagram']) { assert.equal(fixtures[kind].records[0].state, 'connected'); assert.equal(fixtures[kind].pendingAuthorizations[0].intent, 'reconnect'); } assert.equal(generic.find(row => row.id === 'tiktok').authorizationPending, true); }
      if (['expired_pending_reconnect', 'fresh_authorization_required_reconnect', 'recovery_required_reconnect', 'retiring_recovery_after_expiry'].includes(scenario)) {
        assert.equal(fixtures.gmail.mailboxes[0].readReady, true); assert.equal(fixtures.youtube.records[0].hasConnection, true); assert.equal(fixtures.youtube.records[0].readReady, true);
        assert.ok([fixtures.facebook, fixtures.instagram].every(value => value.records[0].state === 'connected' && value.records[0].access.read));
      }
      if (scenario === 'expired_pending_reconnect') { assert.ok(Date.parse(fixtures.gmail.pendingAuthorization.expiresAt) < CHANNEL_METADATA_DEFAULTS.now); assert.ok(Date.parse(fixtures.youtube.records[0].pendingAuthorization.expiresAt) < CHANNEL_METADATA_DEFAULTS.now); assert.equal(fixtures.facebook.pendingAuthorizations[0].requiresFreshAuthorization, true); assert.equal(fixtures.instagram.pendingAuthorizations.length, 0); }
      if (scenario === 'fresh_authorization_required_reconnect') for (const kind of ['facebook', 'instagram']) { const attempt = fixtures[kind].pendingAuthorizations[0]; assert.ok(attempt.expiresAt > CHANNEL_METADATA_DEFAULTS.now); assert.equal(attempt.requiresFreshAuthorization, true); assert.equal(attempt.options.length, 0); }
      if (scenario === 'recovery_required_reconnect') { assert.equal(fixtures.gmail.pendingAuthorization.needsRecovery, true); assert.equal(fixtures.youtube.records[0].pendingAuthorization.needsRecovery, true); assert.ok([fixtures.facebook, fixtures.instagram].every(value => value.pendingAuthorizations[0].needsRecovery && !value.pendingAuthorizations[0].requiresFreshAuthorization)); }
      if (scenario === 'retiring_recovery_after_expiry') { const attempt = fixtures.youtube.records[0].pendingAuthorization; assert.equal(attempt.phase, 'retiring'); assert.equal(attempt.needsRecovery, true); assert.ok(Date.parse(attempt.expiresAt) < CHANNEL_METADATA_DEFAULTS.now); assert.equal(fixtures.gmail.pendingAuthorization, null); assert.equal(fixtures.facebook.pendingAuthorizations.length, 0); assert.equal(fixtures.instagram.pendingAuthorizations.length, 0); }
      if (scenario === 'comments_denied_metrics_available') for (const kind of ['facebook', 'instagram']) { const row = fixtures[kind].records[0]; assert.equal(row.features.comments, true); assert.equal(row.coverage.comments.state, 'unavailable'); assert.notEqual(row.coverage.analytics.state, 'unavailable'); assert.equal(row.access.read, true); assert.equal(row.access.triage, false); }
      scenarios.push({ scenario, nativeLoads: 4, genericProviders: generic.length, getOnly: true });
    }
    for (const [kind, create] of Object.entries(factories)) {
      const fixtures = createChannelMetadataFixtures('healthy_attention'), response = { ...fixtures[kind], tenant_id: 'm18-wrong-workspace' }, client = create({ tenantId: CHANNEL_METADATA_DEFAULTS.tenantId, getTenant: () => CHANNEL_METADATA_DEFAULTS.tenantId,
        getSessionId: () => CHANNEL_METADATA_DEFAULTS.sessionId, eventTarget: new EventTarget(), fetcher: async () => new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } }) });
      try { await assert.rejects(() => client.load()); rejectedWrongTenantResponses++; } finally { client.destroy(); }
    }
    assert.equal(unexpectedNetworkRequests, 0, 'No client may fall back to actual network transport.');
    return { ok: true, syntheticOnly: true, scenarios, nativeLoads, genericNormalizations, deniedMutations, deniedScopes, deniedSessions, deniedCredentialHeaders, deniedUnknownRoutes, rejectedWrongTenantResponses, networkRequests: unexpectedNetworkRequests, providerOperations: 0, productionReads: 0, productWrites: 0 };
  } finally { globalThis.fetch = priorFetch; }
}

if (typeof process !== 'undefined' && process.argv[1]) {
  const { pathToFileURL } = await import('node:url');
  if (pathToFileURL(process.argv[1]).href === import.meta.url) {
    if (process.argv[2] !== '--validate' || process.argv.length !== 3) throw new Error('Use --validate for the isolated synthetic client check.');
    console.log(JSON.stringify(await validateChannelMetadataFixtures()));
  }
}
