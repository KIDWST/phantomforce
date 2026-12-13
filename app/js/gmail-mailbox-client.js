/* Private mail is scoped to one live workspace/login. This client never persists
   messages, OAuth responses, cursors or connection snapshots in browser storage. */
export const GMAIL_CALLBACK_PROTOCOL = "phantomforce.gmail-oauth.v1";
const changed = () => Object.assign(new Error("The workspace or sign-in changed. Reopen Mail."), { name: "AbortError", code: "scope_changed" });
const version = value => { if (!Number.isSafeInteger(value) || value < 0) throw new Error("Refresh this mailbox before continuing."); return value; };
const recordIdentity = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
function newStartRequestId() {
  if (!globalThis.crypto?.getRandomValues) throw new Error("Secure sign-in is unavailable in this browser.");
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}
export function createGmailMailboxClient({ tenantId, getTenant, getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), isActive = () => true, eventTarget = globalThis.window, onInvalidate = () => {} }) {
  const identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`;
  const capturedIdentity = identity(), controllers = new Set(); let disposed = false;
  const active = () => !disposed && isActive() && getTenant() === tenantId && identity() === capturedIdentity;
  const invalidate = () => { if (!disposed) { disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); onInvalidate(); } };
  const checkIdentity = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", checkIdentity);
  async function request(path = "", method = "GET", body, mailbox) {
    if (!active()) { invalidate(); throw changed(); }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 25_000); controllers.add(controller);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher(`/api/business-workspaces/mailboxes${path}`, { method, signal: controller.signal, cache: "no-store", redirect: "error", credentials: "same-origin", headers: {
        "x-phantomforce-business": tenantId, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const payload = await response.json().catch(() => ({}));
      if (!active()) { invalidate(); throw changed(); }
      if (!response.ok || payload.ok !== true) {
        const message = response.status === 409 && payload.code === 'NATIVE_GMAIL_DUPLICATE' ? 'This Google account is already connected here. Reconnect its existing mailbox in settings.'
          : response.status === 409 && payload.code === 'NATIVE_GMAIL_CAPACITY' ? 'The mailbox limit is reached. Cancel an unfinished sign-in or disconnect a mailbox before adding another.'
          : response.status === 401 ? "Sign in again to open Mail." : response.status === 403 || response.status === 404 ? "This mailbox is unavailable to your account."
          : response.status === 409 ? "This mailbox changed. Refresh before trying again." : response.status === 429 ? "Please wait before trying this mailbox again."
            : response.status === 400 ? "Check the mailbox settings and try again." : "Mail could not be verified. Try again.";
        throw Object.assign(new Error(message), { status: response.status, code: String(payload.code || "mailbox_request_failed") });
      }
      if (payload.tenant_id !== tenantId || (mailbox && (payload.connectionId !== mailbox.id || payload.connectionVersion !== mailbox.version || payload.recordId !== undefined && payload.recordId !== mailbox.recordId))) throw Object.assign(new Error("The mailbox response did not match this workspace. Nothing was loaded."), { code: "response_scope_mismatch" });
      return payload;
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  const path = mailbox => `/${encodeURIComponent(mailbox.id)}`;
  const connection = mailbox => ({ expectedConnectionVersion: version(mailbox.version) });
  async function attemptRequest(attemptId, attemptVersion, action, recordId) {
    if (recordId !== undefined && !recordIdentity(recordId)) throw new Error("Refresh this mailbox before continuing.");
    const receipt = await request(`/attempts/${encodeURIComponent(attemptId)}${action ? `/${action}` : `?attemptVersion=${version(attemptVersion)}`}`, action ? "POST" : "GET", action ? { attemptVersion: version(attemptVersion) } : undefined);
    if (receipt.attemptId !== attemptId || receipt.attemptVersion !== attemptVersion || recordId !== undefined && receipt.recordId !== recordId) throw new Error("This sign-in attempt changed. Refresh mailboxes before continuing.");
    return receipt;
  }
  async function changedConnection(mailbox, route, method, body, disconnect = false) {
    const receipt = await request(`${path(mailbox)}/${route}`, method, { ...connection(mailbox), ...body });
    if (receipt.connectionId !== mailbox.id || receipt.connectionVersion !== mailbox.version + 1 || receipt.recordId !== undefined && receipt.recordId !== mailbox.recordId || (disconnect
      ? receipt.disconnected !== true || receipt.providerRevoked !== false || receipt.mailbox !== null
      : !receipt.mailbox || receipt.mailbox.id !== mailbox.id || receipt.mailbox.version !== receipt.connectionVersion || receipt.mailbox.sendReady !== false || mailbox.recordId !== undefined && receipt.mailbox.recordId !== mailbox.recordId)) throw new Error("The mailbox update receipt could not be verified. Refresh mailboxes.");
    return receipt;
  }
  async function jobDraftSource(mailbox, ref) {
    const itemVersion = version(ref.itemVersion);
    if (tenantId !== "client-chicagoshots" || mailbox.id !== ref.connectionId ||
        mailbox.version !== ref.connectionVersion || !recordIdentity(mailbox.recordId) ||
        typeof ref.itemId !== "string" || !ref.itemId || itemVersion < 1) {
      throw new Error("Refresh this message before drafting a job.");
    }
    const cacheRevision = version(ref.cacheRevision);
    const query = new URLSearchParams({
      expectedConnectionVersion: version(mailbox.version),
      expectedCacheRevision: cacheRevision,
      expectedItemVersion: itemVersion,
    });
    const receipt = await request(`${path(mailbox)}/items/${encodeURIComponent(ref.itemId)}/job-draft?${query}`, "GET", undefined, mailbox);
    if (receipt.recordId !== mailbox.recordId || receipt.cacheRevision !== cacheRevision ||
        receipt.itemId !== ref.itemId || receipt.itemVersion !== itemVersion ||
        typeof receipt.subject !== "string" || typeof receipt.occurredAt !== "string" ||
        !Number.isFinite(Date.parse(receipt.occurredAt))) {
      throw new Error("The source message could not be verified. Refresh Mail and try again.");
    }
    return { subject: receipt.subject, occurredAt: receipt.occurredAt };
  }
  return {
    active, load: () => request(), jobDraftSource,
    messages: (mailbox, cursor) => request(`${path(mailbox)}/messages?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, "GET", undefined, mailbox),
    start: fields => request("/start", "POST", fields), complete: fields => request("/complete", "POST", fields),
    attemptStatus: (attemptId, attemptVersion, recordId) => attemptRequest(attemptId, attemptVersion, undefined, recordId),
    cancel: (attemptId, attemptVersion, recordId) => attemptRequest(attemptId, attemptVersion, "cancel", recordId),
    recover: (attemptId, attemptVersion, recordId) => attemptRequest(attemptId, attemptVersion, "recover", recordId),
    sync: mailbox => request(`${path(mailbox)}/sync`, "POST", connection(mailbox), mailbox),
    triage: (mailbox, item, expectedCacheRevision, patch) => request(`${path(mailbox)}/items/${encodeURIComponent(item.id)}/triage`, "PATCH", { ...connection(mailbox), expectedCacheRevision: version(expectedCacheRevision), expectedItemVersion: version(item.version), patch }, mailbox),
    disconnect: mailbox => changedConnection(mailbox, "disconnect", "POST", {}, true),
    autoSync: (mailbox, enabled) => changedConnection(mailbox, "settings", "PATCH", { autoSync: { enabled: enabled === true } }),
    destroy() { invalidate(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", checkIdentity); },
  };
}

export function createGmailPopupFlow({ client, windowObject = globalThis.window, onNotice = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let pending = null;
  function cleanup(cancel = false) {
    const current = pending; pending = null;
    if (!current) return;
    windowObject.removeEventListener("message", current.listener); clearInterval(current.timer);
    try { current.popup.close(); } catch {}
    if (cancel && !current.accepted && current.attemptId && client.active()) void client.cancel(current.attemptId, current.attemptVersion, current.recordId || undefined).catch(() => {});
    current.finish?.(Object.assign(new Error("Sign-in was closed. Choose Connect to try again."), { code: "oauth_cancelled" }));
  }
  return {
    async connect(fields) {
      if (pending) throw new Error("Finish or close the current sign-in window first.");
      if (!client.active()) throw changed();
      const popup = windowObject.open("about:blank", `pf-gmail-${globalThis.crypto?.randomUUID?.() || Date.now()}`, "popup,width=540,height=700");
      if (!popup) throw new Error("Allow the sign-in window, then choose Connect again.");
      let resolveResult, rejectResult;
      const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
      // Attach immediately, including while /start is in flight.
      result.catch(() => {});
      const current = { popup, recordId: "", connectionVersion: fields.expectedConnectionVersion, attemptId: "", attemptVersion: 0, accepted: false, state: "", origin: "", listener: null, timer: null, finish: rejectResult };
      pending = current;
      current.listener = async event => {
        if (pending !== current || current.accepted || !client.active() || event.source !== popup || event.origin !== current.origin) return;
        const data = event.data;
        if (!data || data.protocol !== GMAIL_CALLBACK_PROTOCOL || data.type !== "authorization_response" || typeof data.state !== "string" || data.state !== current.state) return;
        if ((data.code !== undefined && (typeof data.code !== "string" || !data.code || data.code.length > 8192)) || (data.error !== undefined && typeof data.error !== "string")) return;
        current.accepted = true; clearInterval(current.timer);
        if (data.error || !data.code) { current.finish = null; cleanup(true); rejectResult(new Error("Google sign-in was not completed. Your existing mailbox is unchanged.")); return; }
        try {
          let receipt = await client.complete({ attemptId: current.attemptId, attemptVersion: current.attemptVersion, code: data.code, state: data.state, expectedConnectionVersion: current.connectionVersion, ...(current.recordId ? { recordId: current.recordId } : {}) });
          if (current.recordId && receipt.recordId !== current.recordId) throw new Error("The mailbox connection receipt did not match this sign-in. Refresh mailboxes.");
          for (let tries = 0; receipt.pending === true && tries < 15; tries++) {
            if (pending !== current || !client.active()) throw changed();
            onNotice("Finishing the mailbox connection…");
            await wait(1000);
            receipt = await client.attemptStatus(current.attemptId, current.attemptVersion, current.recordId || undefined);
          }
          if (pending !== current || !client.active()) throw changed();
          if (receipt.received !== true || receipt.attemptId !== current.attemptId || receipt.attemptVersion !== current.attemptVersion
            || typeof receipt.connectionId !== "string" || !receipt.connectionId || receipt.connectionVersion !== current.connectionVersion + 1
            || !receipt.mailbox || receipt.mailbox.id !== receipt.connectionId || receipt.mailbox.version !== receipt.connectionVersion || receipt.mailbox.sendReady !== false
            || current.recordId && (receipt.recordId !== current.recordId || receipt.mailbox.recordId !== current.recordId)
            || (fields.connectionId && receipt.connectionId !== fields.connectionId)) throw new Error(receipt.pending ? "The connection is still processing. Refresh mailboxes to check its status." : "The mailbox connection receipt could not be verified. Refresh mailboxes.");
          current.finish = null; cleanup(); resolveResult(receipt);
        } catch (error) { if (pending === current) { current.finish = null; cleanup(); } rejectResult(error); }
      };
      windowObject.addEventListener("message", current.listener);
      current.timer = setInterval(() => { if (!client.active() || popup.closed || (current.expiresAt && Date.now() >= current.expiresAt)) cleanup(true); }, 500);
      try {
        version(fields.expectedConnectionVersion);
        if (fields.recordId !== undefined && !recordIdentity(fields.recordId)) throw new Error("Refresh this mailbox before continuing.");
        if (fields.startRequestId !== undefined && !recordIdentity(fields.startRequestId)) throw new Error("Refresh this mailbox before continuing.");
        const startFields = { ...fields, ...(fields.intent === "connect" ? { startRequestId: fields.startRequestId || newStartRequestId() } : {}) };
        let start;
        for (let retry = 0; ; retry++) {
          try { start = await client.start(startFields); break; }
          catch (error) {
            const interrupted = ["AbortError", "TimeoutError", "TypeError"].includes(error?.name) || error?.status === 502 || error?.status === 503;
            if (retry > 0 || !interrupted || !startFields.startRequestId || pending !== current || !client.active()) throw error;
            onNotice("Checking the sign-in request…"); await wait(250);
            if (pending !== current || !client.active()) throw changed();
          }
        }
        if (pending !== current || !client.active()) throw changed();
        const url = new URL(start.authorizationUrl), states = url.searchParams.getAll("state");
        const callbackOrigin = new URL(start.callbackOrigin).origin;
        const approved = new Set([windowObject.location.origin, "https://app.phantomforce.online", "https://admin.phantomforce.online"]);
        const reservedRecord = fields.intent === "connect" && !fields.connectionId && !fields.recordId && fields.expectedConnectionVersion === 0 && recordIdentity(start.recordId);
        if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth" || states.length !== 1 || !states[0] || states[0].length > 2048 || !approved.has(callbackOrigin) || !Number.isSafeInteger(start.connectionVersion) || start.connectionVersion < 0 || !reservedRecord && start.connectionVersion !== fields.expectedConnectionVersion
          || start.recordId !== undefined && !recordIdentity(start.recordId) || fields.recordId !== undefined && start.recordId !== fields.recordId
          || typeof start.attemptId !== "string" || !Number.isSafeInteger(start.attemptVersion) || start.attemptVersion < 1 || start.completionMode !== "authenticated_opener") throw new Error("The secure sign-in response could not be verified.");
        current.recordId = start.recordId || ""; current.connectionVersion = start.connectionVersion;
        current.attemptId = start.attemptId; current.attemptVersion = start.attemptVersion; current.state = states[0]; current.origin = callbackOrigin; current.expiresAt = typeof start.expiresAt === "number" && Number.isSafeInteger(start.expiresAt) ? start.expiresAt : Date.parse(start.expiresAt);
        if (!Number.isFinite(current.expiresAt) || current.expiresAt <= Date.now()) throw new Error("The sign-in request expired. Choose Connect again.");
        popup.location.replace(url.href); onNotice("Complete Google sign-in in the opened window.");
      } catch (error) { current.finish = null; cleanup(true); rejectResult(error); }
      return result;
    },
    destroy: () => cleanup(true),
  };
}
