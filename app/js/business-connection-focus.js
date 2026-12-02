/* Explicit navigation intent only: no persistence, provider calls or authorization. */
const TARGETS = new Set(['gmail', 'youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest', 'website', 'intake']);
const surfaceFor = target => ['website', 'intake'].includes(target) ? target : target === 'gmail' ? 'gmail' : 'social';
const SCOPED_EVENTS = ['pf:business-switch-start', 'pf:session-change', 'pagehide'];
export function createBusinessConnectionFocus({ getScope, navigate, eventTarget = globalThis.window }) {
  let pending = null, targetRoute = '', generation = 0, disposed = false;
  const scope = () => {
    try { const value = getScope(); return value && typeof value.tenantId === 'string' && value.tenantId && typeof value.sessionId === 'string' && value.identity ? { tenantId: value.tenantId, sessionId: value.sessionId, identity: value.identity } : null; }
    catch { return null; }
  };
  const same = captured => { const current = scope(); return Boolean(current && current.tenantId === captured.tenantId && current.sessionId === captured.sessionId && current.identity === captured.identity); };
  function clear() { pending = null; targetRoute = ''; generation++; }
  for (const event of SCOPED_EVENTS) eventTarget?.addEventListener(event, clear);
  return {
    open(provider) {
      if (disposed || !TARGETS.has(provider)) return false;
      const captured = scope(); if (!captured) return false;
      const route = ['website', 'intake'].includes(provider) ? 'business-channels' : provider === 'gmail' ? 'settings' : 'business-social';
      const revision = ++generation; pending = { provider, captured, revision }; targetRoute = route;
      try { if (navigate(route) !== false) return true; } catch {}
      clear(); return false;
    },
    take(surface) {
      if (disposed || !pending) return null;
      if (!same(pending.captured)) { clear(); return null; }
      if (surfaceFor(pending.provider) !== surface) return null;
      const { provider, captured, revision } = pending; pending = null;
      return Object.freeze({ provider, isCurrent: () => !disposed && generation === revision && same(captured) });
    },
    routeChanged(route) { if (targetRoute && route !== targetRoute) clear(); },
    clear,
    destroy() { clear(); disposed = true; for (const event of SCOPED_EVENTS) eventTarget?.removeEventListener(event, clear); },
  };
}
export function focusBusinessConnection(target, { isCurrent = () => true, scroll = true } = {}) {
  if (!target || target.isConnected === false || !isCurrent()) return false;
  target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  if (scroll) target.scrollIntoView?.({ block: 'start', behavior: 'auto' });
  return true;
}
