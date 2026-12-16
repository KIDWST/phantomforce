const TENANT_ID = "client-chicagoshots";
const SUMMARY_PATH = "/api/business-workspaces/project-booking/summary";
const REFRESH_MS = 60_000;

function sameScope(left, right) {
  return left === right || Boolean(left && right && left.tenantId === right.tenantId
    && left.token === right.token && left.sessionId === right.sessionId && left.identity === right.identity);
}

function verifiedCount(payload) {
  const { newSubmissions, totalSubmissions } = payload?.counts ?? {};
  return payload?.ok === true && payload.tenant_id === TENANT_ID
    && Number.isSafeInteger(newSubmissions) && Number.isSafeInteger(totalSubmissions)
    && newSubmissions >= 0 && newSubmissions <= totalSubmissions ? newSubmissions : null;
}

export function createChicagoShotsRequestAttention({
  getScope, isVisible, fetcher = fetch, onChange = () => {}, now = Date.now, timeoutMs = 8000,
}) {
  let scope = null;
  let verified = null;
  let flight = null;
  let lastStarted = null;

  function readScope() {
    const current = getScope();
    if (current?.tenantId !== TENANT_ID || typeof current.token !== "string" || !current.token.trim()
      || typeof current.identity !== "string" || !current.identity.trim()) return null;
    return { tenantId: current.tenantId, token: current.token, sessionId: current.sessionId || "", identity: current.identity };
  }

  function publish(value) {
    if (verified === value) return;
    verified = value;
    onChange(value);
  }

  function changeScope(next) {
    const previous = flight;
    scope = next;
    flight = null;
    lastStarted = null;
    previous?.controller.abort();
    publish(null);
  }

  function count() {
    return sameScope(scope, readScope()) ? verified : null;
  }

  async function readSummary(attempt) {
    const { signal } = attempt.controller;
    const result = await fetcher(SUMMARY_PATH, {
      method: "GET",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        authorization: "Bearer " + attempt.scope.token,
        "x-phantomforce-business": attempt.scope.tenantId,
        ...(attempt.scope.sessionId ? { "x-phantomforce-session": attempt.scope.sessionId } : {}),
      },
      signal,
    });
    return !signal.aborted && result.ok ? verifiedCount(await result.json()) : null;
  }

  async function run(attempt) {
    const { controller } = attempt;
    const cancelled = new Promise(resolve => controller.signal.addEventListener("abort", () => resolve(null), { once: true }));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let next;
    try {
      const reading = Promise.resolve().then(() => {
        if (controller.signal.aborted || !sameScope(attempt.scope, readScope()) || !isVisible()) return undefined;
        return readSummary(attempt);
      });
      next = await Promise.race([reading, cancelled]);
    } catch {
      next = null;
    } finally {
      clearTimeout(timer);
    }
    if (flight !== attempt) return null;
    flight = null;
    if (!sameScope(scope, readScope())) {
      changeScope(null);
      return null;
    }
    if (next === undefined || !isVisible()) {
      lastStarted = null;
      return null;
    }
    publish(next);
    return next;
  }

  function refresh({ force = false } = {}) {
    const current = readScope();
    if (!sameScope(scope, current)) changeScope(current);
    if (!scope || !isVisible()) return Promise.resolve(null);
    if (flight) return flight.promise;
    const at = now();
    if (!force && lastStarted !== null && at >= lastStarted && at - lastStarted < REFRESH_MS) {
      return Promise.resolve(verified);
    }
    lastStarted = at;
    const attempt = { scope, controller: new AbortController() };
    flight = attempt;
    attempt.promise = run(attempt);
    return attempt.promise;
  }

  return { refresh, count, invalidate: () => changeScope(null) };
}
