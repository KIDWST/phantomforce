/* Scoped navigation only. A task/review locator never authorizes reading its
 * private original, deciding a review, or changing the task's saved status. */
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
function reference(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort().join(',');
  if (value.kind === 'review' && keys === 'kind,reviewActionId' && typeof value.reviewActionId === 'string' && UUID.test(value.reviewActionId)) return Object.freeze({ kind: 'review', reviewActionId: value.reviewActionId });
  if (value.kind === 'task' && keys === 'expectedRevision,kind,taskId' && typeof value.taskId === 'string' && UUID.test(value.taskId) && Number.isSafeInteger(value.expectedRevision) && value.expectedRevision > 0) return Object.freeze({ kind: 'task', taskId: value.taskId, expectedRevision: value.expectedRevision });
  return null;
}
export function createBusinessWorkflowFocus({ getScope, navigate, eventTarget = globalThis.window, route = 'business-overview' }) {
  const allowedRoutes = ['business-overview', 'planner', 'phantomai'];
  if (typeof route !== 'function' && !allowedRoutes.includes(route)) throw new Error('Unsupported work destination.');
  let pending = null, generation = 0, targetRoute = '', disposed = false;
  const scope = () => { try { const value = getScope(); return value && typeof value.tenantId === 'string' && value.tenantId && typeof value.sessionId === 'string' && value.identity
    ? { tenantId: value.tenantId, sessionId: value.sessionId, identity: value.identity } : null; } catch { return null; } };
  const same = captured => { const current = scope(); return Boolean(current && current.tenantId === captured.tenantId && current.sessionId === captured.sessionId && current.identity === captured.identity); };
  function clear() { pending = null; targetRoute = ''; generation++; }
  for (const event of EVENTS) eventTarget?.addEventListener(event, clear);
  return Object.freeze({
    open(input) {
      let ref; try { ref = reference(input); } catch { return false; }
      if (disposed || !ref) return false; const captured = scope(); if (!captured) return false;
      let destination; try { destination = typeof route === 'function' ? route() : route; } catch { return false; }
      if (!allowedRoutes.includes(destination)) return false;
      const revision = ++generation; pending = { ref, captured, revision }; targetRoute = destination;
      try { if (navigate(targetRoute) !== false) return true; } catch {}
      clear(); return false;
    },
    take() {
      if (disposed || !pending) return null;
      if (!same(pending.captured)) { clear(); return null; }
      const { ref, captured, revision } = pending; pending = null;
      return Object.freeze({ ...ref, isCurrent: () => !disposed && generation === revision && same(captured) });
    },
    routeChanged(route) { if (targetRoute && route !== targetRoute) clear(); },
    clear,
    destroy() { clear(); disposed = true; for (const event of EVENTS) eventTarget?.removeEventListener(event, clear); },
  });
}
