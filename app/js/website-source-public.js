/* Owned public installation function. Served with exact-origin configuration by
   the website installation route; opening this file alone collects nothing. */
(function startPhantomForceWebsiteSignals(configuration) {
  'use strict';
  const script = document.currentScript;
  let collector, currentScript;
  try {
    if (!script || !configuration || window.location.origin !== configuration.siteOrigin
      || !/^[A-Za-z0-9_-]{43}$/.test(configuration.publicId)) return;
    collector = new URL(configuration.collectorUrl);
    currentScript = new URL(script.src);
    if (collector.origin !== currentScript.origin || collector.search || collector.hash || collector.username || collector.password
      || collector.pathname !== currentScript.pathname.replace(/\/install\.js$/, '/events')
      || !/\/install\.js$/.test(currentScript.pathname)) return;
  } catch { return; }
  const key = Symbol.for('phantomforce.website-installations.v1');
  if (window[key] && !(window[key] instanceof Set)) return;
  const installed = window[key] || (window[key] = new Set());
  if (installed.has(configuration.publicId)) return;
  installed.add(configuration.publicId);

  function eventId() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function transmit(event) {
    let body;
    try { body = JSON.stringify({ eventId: eventId(), event }); } catch { return; }
    // A network retry uses this same event ID. No cookie, storage identifier,
    // path, query, referrer, contact contents or browser metadata is submitted.
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(collector.href, {
          method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store',
          redirect: 'error', referrerPolicy: 'no-referrer', keepalive: true,
          headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal,
        });
        try { await response.body?.cancel(); } catch {}
        return; // HTTP refusal is authoritative; it is never retried.
      } catch {
        if (attempt === 1) return;
      } finally { clearTimeout(timer); }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
  function pageLoaded() { void transmit('page_view'); }
  if (document.prerendering) document.addEventListener('prerenderingchange', pageLoaded, { once: true });
  else pageLoaded();
  document.addEventListener('click', event => {
    const link = event.target?.closest?.('a[data-phantomforce-contact]');
    if (!link || link.getAttribute('data-phantomforce-contact') !== configuration.publicId || !configuration.contactUrl) return;
    try {
      const href = new URL(link.href);
      if (href.href !== configuration.contactUrl) return;
    } catch { return; }
    void transmit('contact_open');
  });
})
