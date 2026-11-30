/* One live workspace/login. Native YouTube records, comments, analytics and OAuth
   responses stay in memory; none enter browser persistence or provider drafts. */
export const YOUTUBE_CALLBACK_PROTOCOL = "phantomforce.gmail-oauth.v1"; // Shared minimal Google relay; source/state/feature remain exact.
const id = value => { if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error("Refresh YouTube connections before continuing."); return value; };
const version = value => { if (!Number.isSafeInteger(value) || value < 0) throw new Error("Refresh this YouTube connection before continuing."); return value; };
const changed = () => Object.assign(new Error("The workspace or sign-in changed. Reopen YouTube connections."), { name: "AbortError", code: "scope_changed" });
export function createYouTubeWorkspaceClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, isActive = () => true, onInvalidate = () => {} }) {
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`, captured = identity(), requests = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === captured;
  const invalidate = () => { if (disposed) return; disposed = true; for (const request of requests) request.abort(); requests.clear(); onInvalidate(); };
  const checkIdentity = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", checkIdentity);
  async function request(path = "", method = "GET", body, record) {
    if (!active()) { invalidate(); throw changed(); }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 25_000); requests.add(controller);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher(`/api/business-workspaces/youtube${path}`, { method, signal: controller.signal, cache: "no-store", headers: {
        "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const payload = await response.json().catch(() => ({}));
      if (!active()) { invalidate(); throw changed(); }
      if (!response.ok || payload.ok !== true) {
        const requiresReconnect = new Set(["GOOGLE_REAUTHORIZATION_REQUIRED", "GOOGLE_SCOPE_REQUIRED", "GOOGLE_GRANT_CAPABILITY_REQUIRED", "YOUTUBE_AUTHENTICATION_REQUIRED", "YOUTUBE_ACCESS_DENIED", "YOUTUBE_PRINCIPAL_MISMATCH", "YOUTUBE_CHANNEL_MISMATCH", "YOUTUBE_NOT_FOUND", "YOUTUBE_SCOPE_REQUIRED", "NATIVE_YOUTUBE_REFRESH_REQUIRED"]);
        const message = requiresReconnect.has(payload.code) ? "Reconnect this channel to renew its Google read permissions." : response.status === 401 ? "Sign in again to open YouTube connections." : response.status === 403 || response.status === 404 ? "This YouTube connection is unavailable to your account."
          : response.status === 409 ? "This YouTube connection changed. Refresh before trying again." : response.status === 429 ? "Please wait before trying YouTube again."
            : response.status === 400 ? "Check the YouTube connection fields and try again." : "YouTube could not be verified. Refresh its saved status before trying again.";
        throw Object.assign(new Error(message), { status: response.status, code: typeof payload.code === "string" && /^[A-Za-z0-9_:-]{1,100}$/.test(payload.code) ? payload.code : "youtube_request_failed" });
      }
      if (payload.tenant_id !== tenantId || record && (payload.recordId !== record.recordId || payload.connectionVersion !== record.version)) throw new Error("The YouTube response did not match this workspace and connection. Nothing was loaded.");
      return payload;
    } finally { clearTimeout(timeout); requests.delete(controller); }
  }
  const path = record => `/${encodeURIComponent(id(record.recordId))}`;
  const connection = record => ({ expectedConnectionVersion: version(record.version) });
  async function attempt(recordId, attemptId, attemptVersion, action) {
    const prefix = `/${encodeURIComponent(id(recordId))}/attempts/${encodeURIComponent(id(attemptId))}`;
    const receipt = await request(prefix + (action ? `/${action}` : `?attemptVersion=${version(attemptVersion)}`), action ? "POST" : "GET", action ? { attemptVersion: version(attemptVersion) } : undefined);
    if (receipt.recordId !== recordId || receipt.attemptId !== attemptId || receipt.attemptVersion !== attemptVersion) throw new Error("This YouTube sign-in attempt changed. Refresh before continuing.");
    return receipt;
  }
  return {
    active, load: () => request(), start: fields => request("/start", "POST", fields), complete: fields => request("/complete", "POST", fields),
    attemptStatus: (recordId, attemptId, attemptVersion) => attempt(recordId, attemptId, attemptVersion),
    cancel: (recordId, attemptId, attemptVersion) => attempt(recordId, attemptId, attemptVersion, "cancel"),
    recover: (recordId, attemptId, attemptVersion) => attempt(recordId, attemptId, attemptVersion, "recover"),
    comments: (record, cursor) => request(`${path(record)}/comments?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, "GET", undefined, record),
    analytics: (record, startDate, endDate) => request(`${path(record)}/analytics${startDate && endDate ? `?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}` : ""}`, "GET", undefined, record),
    sync: record => request(`${path(record)}/sync`, "POST", connection(record), record),
    triage: (record, item, cacheRevision, patch) => request(`${path(record)}/comments/${encodeURIComponent(item.id)}/triage`, "PATCH", { ...connection(record), expectedCacheRevision: version(cacheRevision), expectedItemVersion: version(item.version), patch }, record),
    async disconnect(record) {
      const receipt = await request(`${path(record)}/disconnect`, "POST", connection(record));
      if (receipt.recordId !== record.recordId || receipt.connectionVersion !== record.version + 1 || receipt.disconnected !== true || receipt.providerRevoked !== false || receipt.connection !== null) throw new Error("The YouTube disconnect receipt could not be verified. Refresh its status.");
      return receipt;
    },
    destroy() { invalidate(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", checkIdentity); },
  };
}

export function createYouTubePopupFlow({ client, windowObject = globalThis.window, onNotice = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let pending = null;
  function cleanup(cancel = false) {
    const current = pending; pending = null; if (!current) return;
    windowObject.removeEventListener("message", current.listener); clearInterval(current.timer);
    try { current.popup.close(); } catch {}
    if (cancel && !current.accepted && current.recordId && current.attemptId && client.active()) void client.cancel(current.recordId, current.attemptId, current.attemptVersion).catch(() => {});
    current.finish?.(Object.assign(new Error("Sign-in was closed. Choose Connect to try again."), { code: "oauth_cancelled" }));
  }
  return {
    async connect(fields) {
      if (pending) throw new Error("Finish or close the current sign-in window first.");
      if (!client.active()) throw changed();
      const popup = windowObject.open("about:blank", `pf-youtube-${globalThis.crypto?.randomUUID?.() || Date.now()}`, "popup,width=540,height=700");
      if (!popup) throw new Error("Allow the sign-in window, then choose Connect again.");
      let resolveResult, rejectResult; const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; }); result.catch(() => {});
      const current = { popup, recordId: "", attemptId: "", attemptVersion: 0, accepted: false, state: "", origin: "", listener: null, timer: null, finish: rejectResult }; pending = current;
      current.listener = async event => {
        if (pending !== current || current.accepted || !client.active() || event.source !== popup || event.origin !== current.origin) return;
        const data = event.data;
        if (!data || data.protocol !== YOUTUBE_CALLBACK_PROTOCOL || data.type !== "authorization_response" || typeof data.state !== "string" || data.state !== current.state) return;
        if (data.code !== undefined && (typeof data.code !== "string" || !data.code || data.code.length > 4096) || data.error !== undefined && typeof data.error !== "string") return;
        if (data.error || !data.code) { current.finish = null; cleanup(true); rejectResult(new Error("Google sign-in was not completed. Your existing channel is unchanged.")); return; }
        current.accepted = true; clearInterval(current.timer);
        try {
          let receipt = await client.complete({ recordId: current.recordId, attemptId: current.attemptId, attemptVersion: current.attemptVersion, expectedConnectionVersion: fields.expectedConnectionVersion, code: data.code, state: data.state });
          for (let tries = 0; receipt.pending === true && tries < 15; tries++) {
            if (pending !== current || !client.active()) throw changed();
            onNotice("Verifying the YouTube connection…"); await wait(1000);
            receipt = await client.attemptStatus(current.recordId, current.attemptId, current.attemptVersion);
          }
          if (pending !== current || !client.active()) throw changed();
          if (receipt.received !== true || receipt.recordId !== current.recordId || receipt.attemptId !== current.attemptId || receipt.attemptVersion !== current.attemptVersion
            || receipt.connectionVersion !== fields.expectedConnectionVersion + 1 || !receipt.connection || receipt.connection.recordId !== current.recordId || receipt.connection.version !== receipt.connectionVersion || receipt.connection.sendReady !== false) throw new Error(receipt.pending ? "The connection is still processing. Refresh YouTube to check its status." : "The YouTube connection receipt could not be verified. Refresh its status.");
          current.finish = null; cleanup(); resolveResult(receipt);
        } catch (error) { if (pending === current) { current.finish = null; cleanup(); } rejectResult(error); }
      };
      windowObject.addEventListener("message", current.listener);
      current.timer = setInterval(() => { if (!client.active() || popup.closed || current.expiresAt && Date.now() >= current.expiresAt) cleanup(true); }, 500);
      try {
        const start = await client.start(fields); if (pending !== current || !client.active()) throw changed();
        const authorization = new URL(start.authorizationUrl), states = authorization.searchParams.getAll("state"), callbackOrigin = new URL(start.callbackOrigin).origin;
        const allowed = new Set([windowObject.location.origin, "https://app.phantomforce.online", "https://admin.phantomforce.online"]);
        if (authorization.origin !== "https://accounts.google.com" || authorization.pathname !== "/o/oauth2/v2/auth" || states.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(states[0])
          || !allowed.has(callbackOrigin) || start.connectionVersion !== fields.expectedConnectionVersion || fields.recordId && start.recordId !== fields.recordId
          || !Number.isSafeInteger(start.attemptVersion) || start.attemptVersion < 1 || start.completionMode !== "authenticated_opener") throw new Error("The secure YouTube sign-in response could not be verified.");
        current.recordId = id(start.recordId); current.attemptId = id(start.attemptId); current.attemptVersion = start.attemptVersion; current.state = states[0]; current.origin = callbackOrigin;
        current.expiresAt = typeof start.expiresAt === "number" && Number.isSafeInteger(start.expiresAt) ? start.expiresAt : Date.parse(start.expiresAt);
        if (!Number.isFinite(current.expiresAt) || current.expiresAt <= Date.now()) throw new Error("The YouTube sign-in request expired. Choose Connect again.");
        popup.location.replace(authorization.href); onNotice("Complete Google sign-in in the opened window.");
      } catch (error) { current.finish = null; cleanup(true); rejectResult(error); }
      return result;
    },
    destroy: () => cleanup(true),
  };
}
