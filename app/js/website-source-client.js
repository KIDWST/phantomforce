/* Website setup lives in the selected workspace; no browser persistence/fallback. */
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
const version = value => Number.isSafeInteger(value) && value >= 1;
const stamp = value => value === null || typeof value === 'string' && Number.isFinite(Date.parse(value)) && /T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value);
const fail = () => { throw Object.assign(new Error('The website response could not be verified. Refresh this workspace.'), { code: 'website_contract' }); };
const changed = () => Object.assign(new Error('The workspace or sign-in changed. Reopen Channels.'), { name: 'AbortError', code: 'website_scope_changed' });
function canonicalAppOrigin(fixtureOrigin) {
  if (fixtureOrigin === undefined) return 'https://app.phantomforce.online';
  const url = new URL(fixtureOrigin);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password || url.origin !== fixtureOrigin) fail();
  return fixtureOrigin;
}
export function websiteOrigin(value, { allowLoopbackOrigins = false } = {}) {
  let url; try { url = new URL(value); } catch { throw new Error('Enter a full HTTPS website address, such as https://example.com.'); }
  const loopback = allowLoopbackOrigins && url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.length > 253) throw new Error('Use the website origin only, such as https://example.com, without a path or query.');
  return url.origin;
}
export function websiteSourceRow(raw, { tenantId, canManage, fixtureOrigin, allowLoopbackOrigins = false } = {}) {
  if (!raw || !uuid(raw.id) || !version(raw.version) || typeof raw.label !== 'string' || !raw.label.trim() || raw.label.length > 120 || typeof raw.origin !== 'string' || websiteOrigin(raw.origin, { allowLoopbackOrigins }) !== raw.origin || typeof raw.enabled !== 'boolean' || !['paused', 'waiting', 'receiving'].includes(raw.state) || !stamp(raw.lastReceivedAt) || !stamp(raw.currentPublicLastReceivedAt) || raw.createdAt === null || raw.updatedAt === null || !stamp(raw.createdAt) || !stamp(raw.updatedAt)) fail();
  if (raw.installationId !== undefined && !opaque(raw.installationId)) fail();
  const value = { id: raw.id, version: raw.version, label: raw.label, origin: raw.origin, enabled: raw.enabled, state: raw.state, lastReceivedAt: raw.lastReceivedAt, currentPublicLastReceivedAt: raw.currentPublicLastReceivedAt, createdAt: raw.createdAt, updatedAt: raw.updatedAt, contact: null, install: null };
  const contact = raw.contact;
  if (!contact || typeof contact.enabled !== 'boolean' || typeof contact.available !== 'boolean' || !['not_configured', 'paused', 'available'].includes(contact.state)) fail();
  if (contact.available !== (contact.state === 'available') || !raw.enabled && raw.state !== 'paused' || raw.enabled && raw.state === 'paused' || raw.state === 'receiving' && !raw.currentPublicLastReceivedAt) fail();
  value.contact = { enabled: contact.enabled, available: contact.available, state: contact.state, url: null };
  if (!canManage) {
    if (raw.publicId !== undefined || raw.install !== undefined || contact.formId !== undefined || contact.url !== undefined) fail();
    return value;
  }
  if (!opaque(raw.publicId) || !opaque(raw.installationId) || !raw.install || typeof raw.install.snippet !== 'string' || raw.install.snippet.length > 8000 || raw.install.snippet.length < 1 || /\u0000/u.test(raw.install.snippet)) fail();
  const appOrigin = canonicalAppOrigin(fixtureOrigin), scriptUrl = new URL(raw.install.scriptUrl);
  if (scriptUrl.origin !== appOrigin || scriptUrl.pathname !== `/api/public/workspace-websites/${encodeURIComponent(tenantId)}/${raw.publicId}/install.js` || scriptUrl.search || scriptUrl.hash || scriptUrl.username || scriptUrl.password || !raw.install.snippet.includes(scriptUrl.href)) fail();
  if (contact.url !== null) {
    const url = new URL(contact.url);
    if (!opaque(contact.formId) || url.origin !== appOrigin || url.pathname !== '/app/intake.html' || url.hash || url.searchParams.getAll('workspace').length !== 1 || url.searchParams.get('workspace') !== tenantId || url.searchParams.getAll('form').length !== 1 || url.searchParams.get('form') !== contact.formId || [...url.searchParams.keys()].some(key => !['workspace', 'form'].includes(key))) fail();
    value.contact.url = url.href;
  }
  if (contact.available !== (contact.state === 'available') || contact.available && !value.contact.url || raw.install.contactSnippet !== null && (typeof raw.install.contactSnippet !== 'string' || raw.install.contactSnippet.length > 8000 || !contact.available || !raw.install.contactSnippet.includes(value.contact.url.replaceAll('&', '&amp;')))) fail();
  value.install = { scriptUrl: scriptUrl.href, snippet: raw.install.snippet, contactSnippet: raw.install.contactSnippet };
  return value;
}
export function websiteSourceEnvelope(payload, { tenantId, kind = 'list', expectedId, fixtureOrigin, allowLoopbackOrigins = false } = {}) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenantId || typeof payload.canManage !== 'boolean') fail();
  const options = { tenantId, canManage: payload.canManage, fixtureOrigin, allowLoopbackOrigins };
  if (kind === 'remove') { if (payload.canManage !== true || payload.removed !== true || payload.id !== expectedId || !version(payload.version)) fail(); return { canManage: true, removed: true, id: payload.id, version: payload.version }; }
  if (kind === 'write') { if (payload.canManage !== true) fail(); const installation = websiteSourceRow(payload.installation, options); if (expectedId && installation.id !== expectedId) fail(); return { canManage: true, installation }; }
  if (!Number.isSafeInteger(payload.revision) || payload.revision < 0 || !Array.isArray(payload.installations) || payload.installations.length > 20) fail();
  const installations = payload.installations.map(row => websiteSourceRow(row, options));
  if (new Set(installations.map(row => row.id)).size !== installations.length) fail();
  const limits = payload.limits, capacity = payload.capacity;
  if (!limits || limits.installations !== 20 || limits.lifetimeInstallations !== 100 || limits.days !== 30 || limits.dedupReceipts !== 20000) fail();
  if (capacity !== undefined && (!Number.isSafeInteger(capacity.remainingCreations) || capacity.remainingCreations < 0 || capacity.remainingCreations > 100)) fail();
  return { canManage: payload.canManage, revision: payload.revision, installations, remainingCreations: capacity?.remainingCreations ?? null };
}
export function createWebsiteSourceClient({ getTenant, getToken = () => '', getSessionId = () => '', getIdentity, isActive = () => true, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {}, fixtureOrigin, allowLoopbackOrigins = false }) {
  const tenantId = getTenant(), identity = getIdentity || (() => JSON.stringify([getToken(), getSessionId()])), captured = identity(), controllers = new Set(); let disposed = false;
  if (typeof tenantId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(tenantId)) fail();
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  function invalidate() { if (disposed) return; disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener('storage', checkScope); onInvalidate(); }
  function checkScope() { if (!active()) invalidate(); }
  for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.addEventListener(event, invalidate); eventTarget?.addEventListener('storage', checkScope);
  async function request(path = '', method = 'GET', body, kind = 'list', expectedId) {
    if (!active()) { invalidate(); throw changed(); }
    const token = getToken(), sessionId = getSessionId(), encoded = body === undefined ? undefined : JSON.stringify(body), controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000); controllers.add(controller);
    try {
      const response = await fetcher('/api/business-workspaces/websites' + path, { method, cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { 'x-phantomforce-business': tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { 'x-phantomforce-session': sessionId } : {}), ...(encoded === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(encoded === undefined ? {} : { body: encoded }) });
      let size = 0; const chunks = [], reader = response.body?.getReader?.();
      if (reader) { try { for (;;) { const part = await reader.read(); if (!active()) { invalidate(); throw changed(); } if (part.done) break; size += part.value.byteLength; if (size > 512 * 1024) { await reader.cancel(); fail(); } chunks.push(part.value); } } finally { reader.releaseLock(); } }
      else { const bytes = new TextEncoder().encode(await response.text()); size = bytes.length; if (size > 512 * 1024) fail(); chunks.push(bytes); }
      if (!active()) { invalidate(); throw changed(); }
      const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      let payload; try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { fail(); }
      if (!response.ok || payload?.ok !== true) {
        const code = typeof payload?.code === 'string' && /^WEBSITE_[A-Z_]{1,80}$/u.test(payload.code) ? payload.code : 'WEBSITE_UNAVAILABLE';
        throw Object.assign(new Error(code === 'WEBSITE_CONTACT_UNAVAILABLE' ? "Create this workspace's hosted contact form below before enabling its contact button." : code === 'WEBSITE_CAPACITY' ? 'This workspace has reached its website source limit. Existing websites can still be updated.' : response.status === 401 ? 'Sign in again to manage website setup.' : response.status === 403 ? 'Your current access cannot change this website setup.' : response.status === 409 ? 'This website setup changed. Your edits are kept; refresh saved settings before trying again.' : response.status === 400 ? 'Check the website label and HTTPS origin.' : response.status === 429 ? 'Please wait before trying again.' : 'Website setup is unavailable. Saved sources were preserved.'), { status: response.status, code });
      }
      return websiteSourceEnvelope(payload, { tenantId, kind, expectedId, fixtureOrigin, allowLoopbackOrigins });
    } catch (error) { if (!active()) { invalidate(); throw changed(); } if (error.status || error.code) throw error; throw new Error(error.name === 'AbortError' ? 'Website setup timed out. Refresh to check saved settings.' : 'The request was interrupted. Refresh to check saved settings.'); }
    finally { clearTimeout(timer); controllers.delete(controller); }
  }
  function target(row) { if (!uuid(row?.id) || !version(row?.version)) fail(); return { id: row.id, version: row.version }; }
  return { active, load: () => request(),
    create: fields => request('', 'POST', { expectedVersion: 0, idempotencyKey: fields.idempotencyKey, label: fields.label, origin: websiteOrigin(fields.origin, { allowLoopbackOrigins }), contactEnabled: false }, 'write'),
    patch(row, fields) { const value = target(row); return request('/' + value.id, 'PATCH', { ...fields, expectedVersion: value.version }, 'write', value.id); },
    rotate(row) { const value = target(row); return request('/' + value.id + '/rotate', 'POST', { expectedVersion: value.version }, 'write', value.id); },
    remove(row) { const value = target(row); return request('/' + value.id, 'DELETE', { expectedVersion: value.version }, 'remove', value.id); }, destroy: invalidate };
}
