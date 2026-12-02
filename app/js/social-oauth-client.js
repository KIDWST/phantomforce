/* Generic provider sign-in only. Attempts, state and popup references remain
 * bound to one workspace/login in memory; installed status stays server-owned. */
export const GENERIC_SOCIAL_CALLBACK_PROTOCOL = "phantomforce.generic-social-oauth.v1";
export const GENERIC_SOCIAL_CHANGED_EVENT = "pf:social-connection-change";
const platforms = new Set(["tiktok", "x", "linkedin", "pinterest"]);
const changed = () => Object.assign(new Error("The workspace or sign-in changed. Reopen Social accounts."), { name: "AbortError", code: "social_scope_changed" });
const invalid = () => { throw new Error("The sign-in response could not be verified. Refresh before trying again."); };
const opaque = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : invalid();
const integer = value => Number.isSafeInteger(value) && value > 0 ? value : invalid();
const platform = value => platforms.has(value) ? value : invalid();
const phases = new Set(["pending", "exchanging", "selecting", "completed", "failed", "cancelled"]);
const messages = Object.freeze({ SOCIAL_ACCOUNT_CAPACITY: "This platform has 16 saved or pending accounts. Finish or cancel an unused sign-in first.", SOCIAL_ACCOUNT_ALREADY_CONNECTED: "This account is already saved in the workspace. Use its Reconnect control.", SOCIAL_ACCOUNT_BUSY: "This account already has an unfinished sign-in. Check its saved status first.", SOCIAL_ACCOUNT_MISMATCH: "Sign in to the account shown for this reconnect. The saved account was preserved.", SOCIAL_ACCOUNT_CONTEXT_REVIEW_REQUIRED: "The original provider app could not be verified. The workspace owner needs to review this saved connection.", SOCIAL_ACCOUNT_CONTEXT_CHANGED: "The original provider app could not be verified. The workspace owner needs to review this saved connection.", SOCIAL_IDENTITY_UNVERIFIED: "The provider did not return a verified account ID. Existing accounts were preserved.", SOCIAL_ORGANIZATION_UNAVAILABLE: "LinkedIn could not verify current administrator access to this organization.", SOCIAL_ORGANIZATION_LIMIT: "LinkedIn returned more organizations than this sign-in can verify. Review organization access before trying again." });
function selectionReceipt(value) { if (value === undefined || value === null) return; opaque(value.selectionId); integer(value.expiresAt); if (!Array.isArray(value.organizations) || !value.organizations.length || value.organizations.length > 100) invalid(); const ids = new Set(); for (const row of value.organizations) { if (!row || typeof row.id !== "string" || !/^[0-9]{1,30}$/.test(row.id) || ids.has(row.id) || typeof row.name !== "string" || row.name.length > 16384) invalid(); ids.add(row.id); } }
function attemptReceipt(value, expected) { const attempt = value?.attempt; if (!attempt || attempt.attemptId !== expected.attemptId || attempt.attemptVersion !== expected.attemptVersion || attempt.platform !== expected.platform || !phases.has(attempt.phase) || typeof attempt.freshAuthRequired !== "boolean" || typeof attempt.message !== "string" || attempt.message.length > 2000) invalid(); integer(attempt.expiresAt); if (expected.connectionId !== undefined && opaque(attempt.connectionId) !== expected.connectionId) invalid(); selectionReceipt(attempt.organizationSelection); return value; }
export function newGenericSocialRequestId() { const bytes = new Uint8Array(32); globalThis.crypto.getRandomValues(bytes); return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function providerUrl(raw, expectedPlatform) { const url = new URL(raw), allowed = { tiktok: ["www.tiktok.com", /^\/v2\/auth\/authorize\/?$/], x: ["x.com", /^\/i\/oauth2\/authorize\/?$/], linkedin: ["www.linkedin.com", /^\/oauth\/v2\/authorization\/?$/], pinterest: ["www.pinterest.com", /^\/oauth\/?$/] }[expectedPlatform];
  if (!allowed || url.protocol !== "https:" || url.hostname !== allowed[0] || url.port || url.username || url.password || url.hash || !allowed[1].test(url.pathname)) invalid(); return url; }
export function createGenericSocialOAuthClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, isActive = () => true, onInvalidate = () => {} }) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(tenantId)) invalid();
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`, captured = identity(), requests = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  const invalidate = () => { if (disposed) return; disposed = true; for (const request of requests) request.abort(); requests.clear(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", checkScope); onInvalidate(); };
  const checkScope = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate); eventTarget?.addEventListener("storage", checkScope);
  async function request(path, method = "GET", body) {
    if (!active()) { invalidate(); throw changed(); } const token = getToken(), sessionId = getSessionId(), encoded = body === undefined ? undefined : JSON.stringify(body), controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000); requests.add(controller);
    try { const response = await fetcher("/phantom-ai/ops/social-oauth" + path, { method, cache: "no-store", signal: controller.signal, headers: { "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(encoded !== undefined ? { "Content-Type": "application/json" } : {}) }, ...(encoded !== undefined ? { body: encoded } : {}) });
      let bytes = 0, payload; const chunks = [], reader = response.body?.getReader?.();
      if (reader) { try { for (;;) { const part = await reader.read(); if (!active()) { invalidate(); throw changed(); } if (part.done) break; bytes += part.value.byteLength; if (bytes > 256 * 1024) { await reader.cancel(); invalid(); } chunks.push(part.value); } } finally { reader.releaseLock(); } }
      else { const value = new TextEncoder().encode(await response.text()); bytes = value.byteLength; if (bytes > 256 * 1024) invalid(); chunks.push(value); }
      const data = new Uint8Array(bytes); let position = 0; for (const chunk of chunks) { data.set(chunk, position); position += chunk.byteLength; } try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)); } catch { invalid(); }
      if (!active()) { invalidate(); throw changed(); }
      if (!response.ok || payload?.ok !== true) { const code = typeof payload?.code === "string" && /^SOCIAL_[A-Z_]{1,80}$/.test(payload.code) ? payload.code : "SOCIAL_UNAVAILABLE", message = response.status === 401 ? "Sign in again before connecting an account." : response.status === 403 ? "Current workspace administrator access is required." : Object.hasOwn(messages, code) ? messages[code] : response.status === 409 ? "This sign-in changed or needs secure app setup. Refresh before retrying." : "The sign-in could not be verified. Check its saved status before starting again."; throw Object.assign(new Error(message), { status: response.status, code }); }
      if (payload.tenant_id !== tenantId) invalid(); return payload;
    } finally { clearTimeout(timer); requests.delete(controller); }
  }
  const scope = raw => Object.freeze({ attemptId: opaque(raw.attemptId), attemptVersion: raw.attemptVersion === 1 ? 1 : invalid(), platform: platform(raw.platform), ...(raw.connectionId !== undefined ? { connectionId: opaque(raw.connectionId) } : {}) });
  return { active, destroy: invalidate,
    async start(raw) { const selected = platform(raw.platform), body = { platform: selected }; if (raw.intent !== undefined) { if (!["add", "reconnect"].includes(raw.intent)) invalid(); Object.assign(body, { intent: raw.intent, requestId: opaque(raw.requestId || newGenericSocialRequestId()) }); if (raw.intent === "reconnect") Object.assign(body, { connectionId: opaque(raw.connectionId), expectedRevision: integer(raw.expectedRevision) }); else if (raw.connectionId !== undefined || raw.expectedRevision !== undefined) invalid(); }
      let value; for (let tries = 0; ; tries++) { try { value = await request("/start", "POST", body); break; } catch (error) { if (!body.requestId || tries || !active() || error.name !== "TypeError" && ![502, 503].includes(error.status)) throw error; } }
      if (body.intent && value.recovered === true && value.attempt) { const expected = scope({ ...value.attempt, platform: selected }); opaque(value.attempt.connectionId); if (body.intent === "reconnect" && value.attempt.connectionId !== body.connectionId || value.attempt.intent !== body.intent) invalid(); return attemptReceipt(value, expected); }
      const oauth = value.oauth; if (!oauth || oauth.platform !== selected || oauth.attemptVersion !== 1 || typeof oauth.authorizationUrl !== "string" || oauth.authorizationUrl.length > 8192 || typeof oauth.redirectUri !== "string" || oauth.redirectUri.length > 2048 || typeof oauth.callbackOrigin !== "string" || oauth.callbackOrigin.length > 300) invalid(); opaque(oauth.attemptId); opaque(oauth.state); integer(oauth.expiresAt); if (body.intent) { opaque(oauth.connectionId); if (body.intent === "reconnect" && oauth.connectionId !== body.connectionId) invalid(); } return value; },
    async complete(raw) { const expected = scope(raw), state = opaque(raw.state), code = raw.code; if (typeof code !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(code)) invalid(); return attemptReceipt(await request("/complete", "POST", { attemptId: expected.attemptId, attemptVersion: expected.attemptVersion, state, code }), expected); },
    async status(raw) { const expected = scope(raw); return attemptReceipt(await request(`/attempts/${expected.attemptId}?attemptVersion=${expected.attemptVersion}`), expected); },
    async cancel(raw) { const expected = scope(raw); return attemptReceipt(await request(`/attempts/${expected.attemptId}/cancel`, "POST", { attemptVersion: expected.attemptVersion }), expected); },
    async selectOrganization(raw) { const expected = scope(raw); if (expected.platform !== "linkedin" || !expected.connectionId || typeof raw.organizationId !== "string" || !/^[0-9]{1,30}$/.test(raw.organizationId)) invalid(); return attemptReceipt(await request(`/attempts/${expected.attemptId}/organization`, "POST", { attemptVersion: expected.attemptVersion, selectionId: opaque(raw.selectionId), organizationId: raw.organizationId }), expected); },
  };
}
export function createGenericSocialPopupFlow({ client, windowObject = globalThis.window, onState = () => {}, onReceipt = () => {}, onError = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  let pending = null, destroyed = false;
  const open = () => { try { return windowObject.open("about:blank", "pf-generic-social-" + globalThis.crypto.randomUUID(), "popup,width=760,height=800"); } catch { return null; } };
  const current = value => !destroyed && pending === value && client.active();
  const publish = value => { if (current(value)) onState({ platform: value.platform, attemptId: value.attemptId, attemptVersion: value.attemptVersion, phase: value.phase || (value.accepted ? "exchanging" : "pending"), ...(value.connectionId ? { connectionId: value.connectionId, intent: value.intent } : {}), expiresAt: value.expiresAt, canContinue: !value.accepted && (!value.popup || value.popup.closed), canCheck: value.accepted }); };
  function cleanup(value) { if (pending !== value) return; pending = null; clearInterval(value.timer); windowObject.removeEventListener("message", value.listener); try { value.popup?.close(); } catch {} if (!destroyed && client.active()) onState(null); }
  function receive(value, receipt) { if (!current(value)) return; value.phase = receipt.attempt.phase; if (["exchanging", "selecting"].includes(value.phase)) value.accepted = true; onReceipt(receipt); if (["completed", "failed", "cancelled"].includes(receipt.attempt.phase)) cleanup(value); else publish(value); }
  async function status(value) { if (!current(value) || value.checking) return; value.checking = true; try { receive(value, await client.status(value)); } catch (error) { if (current(value)) { publish(value); onError(error); } } finally { value.checking = false; } }
  async function cancel(value) { if (!current(value) || value.accepted && value.phase !== "selecting" || value.cancelling) return; value.cancelling = true; try { receive(value, await client.cancel(value)); } catch (error) { if (current(value)) { onError(error); await status(value); } } finally { value.cancelling = false; if (current(value)) publish(value); } }
  function navigate(value) { if (!current(value) || !value.popup || value.popup.closed) { publish(value); return; } value.popup.location.replace(value.url); publish(value); }
  return {
    async connect(input) { const raw = typeof input === "string" ? { platform: input } : input, selected = platform(raw.platform); if (destroyed || !client.active()) throw changed(); if (pending) throw new Error("Finish or cancel the current sign-in first."); const value = { ...raw, platform: selected, popup: open(), accepted: false, checking: false, cancelling: false, attemptId: "", attemptVersion: 1, listener: null, timer: null }; pending = value;
      try { const started = await client.start(raw); if (started.recovered === true && started.attempt) { if (!current(value)) { cleanup(value); throw changed(); } Object.assign(value, { attemptId: started.attempt.attemptId, connectionId: started.attempt.connectionId, expiresAt: started.attempt.expiresAt }); receive(value, started); try { value.popup?.close(); } catch {} return started.attempt; } const { oauth } = started; if (!current(value)) { cleanup(value); throw changed(); } const url = providerUrl(oauth.authorizationUrl, selected), callback = new URL(oauth.callbackOrigin), redirect = new URL(oauth.redirectUri), local = ["127.0.0.1", "localhost"].includes(windowObject.location.hostname), origins = new Set(["https://app.phantomforce.online", "https://admin.phantomforce.online", ...(local ? [windowObject.location.origin] : [])]);
        if (callback.href !== callback.origin + "/" || !origins.has(callback.origin) || redirect.origin !== callback.origin || redirect.username || redirect.password || redirect.search || redirect.hash || !["/app/social-callback.html", "/phantom-ai/ops/social-oauth/callback"].includes(redirect.pathname) || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== oauth.state || url.searchParams.getAll("redirect_uri").length !== 1 || url.searchParams.get("redirect_uri") !== oauth.redirectUri || oauth.expiresAt <= now() || oauth.expiresAt > now() + 30 * 60_000) invalid();
        Object.assign(value, { ...(oauth.connectionId ? { connectionId: oauth.connectionId } : {}), attemptId: oauth.attemptId, attemptVersion: oauth.attemptVersion, state: oauth.state, origin: callback.origin, url: url.href, expiresAt: oauth.expiresAt });
        value.listener = async event => { if (!current(value) || value.accepted || value.cancelling || event.source !== value.popup || event.origin !== value.origin) return; if (now() >= value.expiresAt) { await cancel(value); return; } const response = event.data;
          if (!response || response.protocol !== GENERIC_SOCIAL_CALLBACK_PROTOCOL || response.type !== "authorization_response" || response.state !== value.state || Boolean(response.code) === Boolean(response.error) || response.code && (typeof response.code !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(response.code)) || response.error && (typeof response.error !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(response.error))) return;
          if (response.error) { await cancel(value); return; } value.accepted = true; publish(value);
          try { receive(value, await client.complete({ platform: value.platform, attemptId: value.attemptId, attemptVersion: value.attemptVersion, state: value.state, code: response.code, ...(value.connectionId ? { connectionId: value.connectionId } : {}) })); }
          catch (error) { if (current(value)) { if (error.name === "AbortError" && !client.active()) return; onError(new Error("The completion response was interrupted. Checking saved sign-in status; the code will not be sent again.")); } }
          for (let tries = 0; current(value) && value.phase !== "selecting" && tries < 15; tries++) { await status(value); if (current(value)) await wait(1000); }
        };
        windowObject.addEventListener("message", value.listener); value.timer = setInterval(() => { if (!current(value)) { cleanup(value); return; } if (!value.accepted && now() >= value.expiresAt) { void cancel(value); return; } if (value.popup?.closed && !value.accepted) void cancel(value); }, 500); navigate(value); return oauth;
      } catch (error) { cleanup(value); throw error; }
    },
    continue() { const value = pending; if (!value || !current(value) || value.accepted || value.expiresAt <= now()) return; if (!value.popup || value.popup.closed) value.popup = open(); navigate(value); },
    check() { const value = pending; return value ? status(value) : Promise.resolve(); },
    cancel() { const value = pending; return value ? cancel(value) : Promise.resolve(); },
    destroy() { destroyed = true; if (pending) cleanup(pending); },
  };
}

/** Each popup owns its own state, source window and code. Sibling sign-ins never
 * share an OAuth relay or cancel one another. Only safe descriptors leave here. */
export function createGenericSocialAccountFlows({ client, onState = () => {}, onReceipt = () => {}, ...options }) {
  const flows = new Map(), states = new Map(); let destroyed = false;
  const publish = () => onState([...states.values()]);
  const find = id => [...flows.values()].find(value => value.attemptId === id);
  return {
    async connect(raw) {
      if (destroyed || !client.active()) throw changed();
      const requestId = raw.requestId || newGenericSocialRequestId(), key = opaque(requestId);
      if (flows.has(key)) invalid();
      const entry = { attemptId: "", flow: null }; flows.set(key, entry);
      entry.flow = createGenericSocialPopupFlow({ ...options, client,
        onState(value) { if (destroyed) return; if (value) { entry.attemptId = value.attemptId; states.set(key, value); } else { states.delete(key); flows.delete(key); } publish(); },
        onReceipt(value) { if (!destroyed) onReceipt(value); },
      });
      try { return await entry.flow.connect({ ...raw, requestId }); }
      catch (error) { entry.flow.destroy(); flows.delete(key); states.delete(key); if (!destroyed) publish(); throw error; }
    },
    continue(id) { find(id)?.flow.continue(); },
    check(id) { return id ? find(id)?.flow.check() : Promise.allSettled([...flows.values()].map(value => value.flow.check())); },
    cancel(id) { return find(id)?.flow.cancel(); },
    release(id) { const entry = find(id); if (!entry) return; entry.flow.destroy(); for (const [key, value] of flows) if (value === entry) { flows.delete(key); states.delete(key); } if (!destroyed) publish(); },
    destroy() { destroyed = true; for (const entry of flows.values()) entry.flow.destroy(); flows.clear(); states.clear(); },
  };
}
