const PREFIX = '/api/business-workspaces/metricool-publisher';
const NETWORKS = ['instagram', 'facebook', 'youtube', 'tiktok'];
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const freeze = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; };
const invalid = () => { throw new Error('The publishing response could not be verified. Check the connection again.'); };
const text = (value, max = 300) => typeof value === 'string' && value.length <= max;
export function canonicalPublisherDraft(draft) {
  const campaignId = draft.campaignId || '';
  if (campaignId && (typeof campaignId !== 'string' || campaignId.length > 180 || !/^[A-Za-z0-9_.:-]+$/.test(campaignId))) invalid();
  return structuredClone({ schemaVersion: draft.schemaVersion, id: draft.id, revision: draft.revision, createdAt: draft.createdAt, updatedAt: draft.updatedAt, campaignId, shared: draft.shared, networks: draft.networks });
}
export function parseMetricoolPublisherStatus(raw, tenant) {
  const c = raw?.connection;
  if (!object(raw) || raw.ok !== true || raw.tenant_id !== tenant || !object(c) || !Number.isSafeInteger(c.version) || c.version < 0
    || !['disconnected', 'authorizing', 'authorized', 'ready', 'attention'].includes(c.state) || !Array.isArray(c.brands) || c.brands.length > 100
    || !Array.isArray(c.accounts) || c.accounts.length > 32 || !Array.isArray(raw.submissions) || raw.submissions.length > 200) invalid();
  for (const brand of [...c.brands, ...(c.selectedBrand ? [c.selectedBrand] : [])]) {
    if (!object(brand) || !text(brand.id, 300) || !brand.id || !text(brand.name)) invalid();
  }
  for (const account of c.accounts) if (!object(account) || !NETWORKS.includes(account.network) || !text(account.accountId, 300) || !account.accountId || !text(account.name)) invalid();
  return freeze(structuredClone(raw));
}
export function createMetricoolPublisherClient({ getTenant, getToken, getSessionId, getIdentity = () => null, isActive = () => true, onInvalidate = () => {}, fetcher = globalThis.fetch, eventTarget = globalThis.window, windowObject = globalThis.window } = {}) {
  let destroyed = false, generation = 0;
  const controllers = new Set();
  const scope = () => JSON.stringify([getTenant(), getToken(), getSessionId(), getIdentity()]);
  const assert = (key, epoch) => { if (destroyed || !isActive() || epoch !== generation || scope() !== key) throw Object.assign(new Error('The workspace or sign-in changed. Reopen Drafts.'), { name: 'AbortError' }); };
  const invalidate = () => { generation++; for (const c of controllers) c.abort(); controllers.clear(); onInvalidate(); };
  const events = ['pf:business-switch-start', 'pf:session-change', 'pagehide', 'storage'];
  for (const name of events) eventTarget?.addEventListener(name, invalidate);
  async function request(path = '', body) {
    const tenant = getTenant(), token = getToken(), session = getSessionId(), key = scope(), epoch = generation;
    assert(key, epoch);
    if (body !== undefined && windowObject?.location?.origin !== 'https://app.phantomforce.online') throw new Error('Open the app workspace to change publishing settings or save drafts.');
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetcher(PREFIX + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'x-phantomforce-business': tenant, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(session ? { 'x-phantomforce-session': session } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(structuredClone(body)) }) });
      assert(key, epoch);
      if ([401, 403].includes(response.status)) {
        // Denial is authoritative even when a proxy returns HTML or leaves its
        // body pending. Purge only after checking the captured request scope.
        try { void response.body?.cancel?.().catch(() => {}); } catch {}
        invalidate();
        throw Object.assign(new Error('Your current account cannot manage publishing in this workspace.'), { status: response.status });
      }
      let rawText = '';
      if (response.body?.getReader) {
        const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true }); let size = 0;
        try { for (;;) { const { done, value } = await reader.read(); assert(key, epoch); if (done) break; size += value.byteLength; if (size > 1024 * 1024) { await reader.cancel(); invalid(); } rawText += decoder.decode(value, { stream: true }); } rawText += decoder.decode(); }
        finally { reader.releaseLock(); }
      } else { rawText = await response.text(); if (new TextEncoder().encode(rawText).byteLength > 1024 * 1024) invalid(); }
      assert(key, epoch);
      let raw; try { raw = JSON.parse(rawText); } catch { invalid(); }
      if (!response.ok || raw?.ok !== true) throw Object.assign(new Error(response.status === 429 ? 'Metricool is busy. Retry later; no automatic retry was made.' : 'Publishing could not finish. Check the current status before trying again.'), { code: raw?.code, status: response.status });
      if (raw.tenant_id !== tenant) invalid();
      return freeze(raw);
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  return Object.freeze({
    status: async () => parseMetricoolPublisherStatus(await request(), getTenant()),
    start: expectedVersion => request('/start', { expectedVersion }),
    complete: (attemptId, state, code) => request('/complete', { attemptId, state, code }),
    cancel: expectedVersion => request('/cancel', { expectedVersion }),
    accounts: expectedVersion => request('/accounts', { expectedVersion }),
    select: (expectedVersion, brandId) => request('/select', { expectedVersion, brandId }),
    disconnect: expectedVersion => request('/disconnect', { expectedVersion }),
    saveDraft: (draftId, expectedRevision, draft) => request('/drafts', { draftId, expectedRevision, draft: canonicalPublisherDraft(draft) }),
    deleteDraft: (draftId, expectedRevision) => request('/drafts/delete', { draftId, expectedRevision }),
    review: (expectedVersion, draft, campaignId = '') => request('/review', { expectedVersion, draft, campaign_id: campaignId || '' }),
    schedule: (expectedVersion, reviewId, digest, requestId) => request('/schedule', { expectedVersion, reviewId, digest, requestId }),
    assertAuthorization(result) {
      const url = new URL(result.authorizationUrl);
      if (url.origin !== 'https://app.metricool.com' || url.pathname !== '/oauth/authorize' || url.username || url.password || url.hash || !opaque(result.state) || !opaque(result.attemptId)) invalid();
      return url.href;
    },
    destroy() { destroyed = true; invalidate(); for (const name of events) eventTarget?.removeEventListener(name, invalidate); },
  });
}
