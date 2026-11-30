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
const phases = new Set(["pending", "exchanging", "completed", "failed", "cancelled"]);
function attemptReceipt(value, expected) { const attempt = value?.attempt; if (!attempt || attempt.attemptId !== expected.attemptId || attempt.attemptVersion !== expected.attemptVersion || attempt.platform !== expected.platform || !phases.has(attempt.phase) || typeof attempt.freshAuthRequired !== "boolean" || typeof attempt.message !== "string" || attempt.message.length > 2000) invalid(); integer(attempt.expiresAt); return value; }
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
      if (!response.ok || payload?.ok !== true) { const message = response.status === 401 ? "Sign in again before connecting an account." : response.status === 403 ? "Current workspace administrator access is required." : response.status === 409 ? "This sign-in changed or needs secure app setup. Refresh before retrying." : "The sign-in could not be verified. Check its saved status before starting again."; throw Object.assign(new Error(message), { status: response.status, code: typeof payload?.code === "string" && /^SOCIAL_[A-Z_]{1,80}$/.test(payload.code) ? payload.code : "SOCIAL_UNAVAILABLE" }); }
      if (payload.tenant_id !== tenantId) invalid(); return payload;
    } finally { clearTimeout(timer); requests.delete(controller); }
  }
  const scope = raw => Object.freeze({ attemptId: opaque(raw.attemptId), attemptVersion: raw.attemptVersion === 1 ? 1 : invalid(), platform: platform(raw.platform) });
  return { active, destroy: invalidate,
    async start(raw) { const selected = platform(raw.platform), value = await request("/start", "POST", { platform: selected }), oauth = value.oauth; if (!oauth || oauth.platform !== selected || oauth.attemptVersion !== 1 || typeof oauth.authorizationUrl !== "string" || oauth.authorizationUrl.length > 8192 || typeof oauth.redirectUri !== "string" || oauth.redirectUri.length > 2048 || typeof oauth.callbackOrigin !== "string" || oauth.callbackOrigin.length > 300) invalid(); opaque(oauth.attemptId); opaque(oauth.state); integer(oauth.expiresAt); return value; },
    async complete(raw) { const expected = scope(raw), state = opaque(raw.state), code = raw.code; if (typeof code !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(code)) invalid(); return attemptReceipt(await request("/complete", "POST", { attemptId: expected.attemptId, attemptVersion: expected.attemptVersion, state, code }), expected); },
    async status(raw) { const expected = scope(raw); return attemptReceipt(await request(`/attempts/${expected.attemptId}?attemptVersion=${expected.attemptVersion}`), expected); },
    async cancel(raw) { const expected = scope(raw); return attemptReceipt(await request(`/attempts/${expected.attemptId}/cancel`, "POST", { attemptVersion: expected.attemptVersion }), expected); },
  };
}
export function createGenericSocialPopupFlow({ client, windowObject = globalThis.window, onState = () => {}, onReceipt = () => {}, onError = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  let pending = null, destroyed = false;
  const open = () => { try { return windowObject.open("about:blank", "pf-generic-social-" + globalThis.crypto.randomUUID(), "popup,width=760,height=800"); } catch { return null; } };
  const current = value => !destroyed && pending === value && client.active();
  const publish = value => { if (current(value)) onState({ platform: value.platform, attemptId: value.attemptId, attemptVersion: value.attemptVersion, phase: value.accepted ? "exchanging" : "pending", expiresAt: value.expiresAt, canContinue: !value.accepted && (!value.popup || value.popup.closed), canCheck: value.accepted }); };
  function cleanup(value) { if (pending !== value) return; pending = null; clearInterval(value.timer); windowObject.removeEventListener("message", value.listener); try { value.popup?.close(); } catch {} if (!destroyed && client.active()) onState(null); }
  function receive(value, receipt) { if (!current(value)) return; if (receipt.attempt.phase === "exchanging") value.accepted = true; onReceipt(receipt); if (["completed", "failed", "cancelled"].includes(receipt.attempt.phase)) cleanup(value); else publish(value); }
  async function status(value) { if (!current(value) || value.checking) return; value.checking = true; try { receive(value, await client.status(value)); } catch (error) { if (current(value)) { publish(value); onError(error); } } finally { value.checking = false; } }
  async function cancel(value) { if (!current(value) || value.accepted || value.cancelling) return; value.cancelling = true; try { receive(value, await client.cancel(value)); } catch (error) { if (current(value)) { onError(error); await status(value); } } finally { value.cancelling = false; if (current(value)) publish(value); } }
  function navigate(value) { if (!current(value) || !value.popup || value.popup.closed) { publish(value); return; } value.popup.location.replace(value.url); publish(value); }
  return {
    async connect(selected) { platform(selected); if (destroyed || !client.active()) throw changed(); if (pending) throw new Error("Finish or cancel the current sign-in first."); const value = { platform: selected, popup: open(), accepted: false, checking: false, cancelling: false, attemptId: "", attemptVersion: 1, listener: null, timer: null }; pending = value;
      try { const { oauth } = await client.start({ platform: selected }); if (!current(value)) { cleanup(value); throw changed(); } const url = providerUrl(oauth.authorizationUrl, selected), callback = new URL(oauth.callbackOrigin), redirect = new URL(oauth.redirectUri), local = ["127.0.0.1", "localhost"].includes(windowObject.location.hostname), origins = new Set(["https://app.phantomforce.online", "https://admin.phantomforce.online", ...(local ? [windowObject.location.origin] : [])]);
        if (callback.href !== callback.origin + "/" || !origins.has(callback.origin) || redirect.origin !== callback.origin || redirect.username || redirect.password || redirect.search || redirect.hash || !["/app/social-callback.html", "/phantom-ai/ops/social-oauth/callback"].includes(redirect.pathname) || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== oauth.state || url.searchParams.getAll("redirect_uri").length !== 1 || url.searchParams.get("redirect_uri") !== oauth.redirectUri || oauth.expiresAt <= now() || oauth.expiresAt > now() + 30 * 60_000) invalid();
        Object.assign(value, { attemptId: oauth.attemptId, attemptVersion: oauth.attemptVersion, state: oauth.state, origin: callback.origin, url: url.href, expiresAt: oauth.expiresAt });
        value.listener = async event => { if (!current(value) || value.accepted || value.cancelling || event.source !== value.popup || event.origin !== value.origin) return; if (now() >= value.expiresAt) { await cancel(value); return; } const response = event.data;
          if (!response || response.protocol !== GENERIC_SOCIAL_CALLBACK_PROTOCOL || response.type !== "authorization_response" || response.state !== value.state || Boolean(response.code) === Boolean(response.error) || response.code && (typeof response.code !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(response.code)) || response.error && (typeof response.error !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(response.error))) return;
          if (response.error) { await cancel(value); return; } value.accepted = true; publish(value);
          try { receive(value, await client.complete({ platform: value.platform, attemptId: value.attemptId, attemptVersion: value.attemptVersion, state: value.state, code: response.code })); }
          catch (error) { if (current(value)) { if (error.name === "AbortError" && !client.active()) return; onError(new Error("The completion response was interrupted. Checking saved sign-in status; the code will not be sent again.")); } }
          for (let tries = 0; current(value) && tries < 15; tries++) { await status(value); if (current(value)) await wait(1000); }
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
