import { ctx, currentTenantId, session } from './store.js?v=phantom-live-20261221-418';
import { disposeSiteStudio, renderSiteStudio } from './sitestudio.js?v=phantom-live-20261221-418';
import { CHICAGOSHOTS_WEBSITE_SOURCES, renderChicagoShotsTrafficSources } from './chicagoshots-website-activity.js?v=phantom-live-20261221-418';

const tenant = 'client-chicagoshots';
const siteUrl = 'https://chicagoshots.com/';
const stats = [
  ['page_views', 'Page views'],
  ['visit_sessions', 'Visit sessions'],
  ['cta_clicks', 'Booking link clicks'],
  ['inquiry_submissions', 'Form submissions'],
];
const format = new Intl.NumberFormat();
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'America/Chicago' });
const controllers = new WeakMap();

export function renderChicagoShotsWebsite(root, { openWorkspace, openSignals, fetcher = fetch, followDraftHandoff = true } = {}) {
  controllers.get(root)?.abort();
  const token = session.token(), identity = ctx.session;
  const current = () => root.isConnected && currentTenantId() === tenant && ctx.session === identity && session.token() === token;

  root.innerHTML = `<section class="cs-web-desk" aria-labelledby="cs-web-title">
    <header class="cs-web-hero">
      <div class="cs-web-heading">
        <p class="cs-web-domain">chicagoshots.com</p>
        <h1 id="cs-web-title">ChicagoShots website</h1>
        <div class="cs-web-actions">
          <a class="btn btn-primary" href="${siteUrl}" target="_blank" rel="noopener noreferrer">Open website ↗</a>
          <button class="btn" type="button" data-cs-web-open="business-bookings">Client requests</button>
        </div>
      </div>
      <img src="/app/assets/chicagoshots-soldier-field.webp" width="1920" height="1080" alt="Flag football team huddle at Soldier Field">
    </header>
    <section class="cs-web-traffic" aria-labelledby="cs-web-traffic-title">
      <header><div><h2 id="cs-web-traffic-title">Website traffic</h2><p>Last 30 days · first-party browser events</p></div>
        <button class="btn" type="button" data-cs-web-open="analytics">Studio analytics</button></header>
      <div class="cs-web-stats">${stats.map(([key, label]) => `<article><span>${label}</span><strong data-cs-web-stat="${key}">—</strong></article>`).join('')}</div>
      <section class="cs-web-source-chart" data-cs-web-sources aria-label="Page views by source" hidden></section>
      <div data-cs-web-traffic-sources></div>
      <div class="cs-web-report"><p role="status" data-cs-web-status></p><button class="btn btn-quiet" type="button" data-cs-web-refresh>Refresh</button></div>
    </section>
    <footer class="cs-web-actions">
      <button class="btn" type="button" data-cs-web-signals>Tracking settings</button>
      <button class="btn" type="button" data-cs-web-drafts>Open private drafts</button>
    </footer>
  </section>`;

  const status = root.querySelector('[data-cs-web-status]');
  const refresh = root.querySelector('[data-cs-web-refresh]');
  const sourceChart = root.querySelector('[data-cs-web-sources]');
  const trafficSources = root.querySelector('[data-cs-web-traffic-sources]');
  const slots = new Map(stats.map(([key]) => [key, root.querySelector(`[data-cs-web-stat="${key}"]`)]));
  async function update() {
    if (!current()) return;
    controllers.get(root)?.abort();
    const controller = new AbortController();
    controllers.set(root, controller);
    const ownsView = () => current() && controllers.get(root) === controller && status.isConnected;
    refresh.disabled = true;
    status.textContent = 'Checking website traffic…';
    try {
      const response = await fetcher('/phantom-ai/ops/chicagoshots/website-metrics', {
        headers: {
          'x-phantomforce-business': tenant,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(identity?.sessionId ? { 'x-phantomforce-session': identity.sessionId } : {}),
        },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('Website traffic unavailable');
      const report = await response.json();
      if (!ownsView()) return;
      if (report.ok !== true || report.tenant_id !== tenant) throw new Error('Invalid website report');
      if (report.measurement_state === 'uninitialized') {
        for (const slot of slots.values()) slot.textContent = '—';
        sourceChart.hidden = true;
        sourceChart.replaceChildren();
        trafficSources.replaceChildren();
        status.textContent = 'No saved website measurements yet.';
        return;
      }
      if ((report.measurement_state !== undefined && report.measurement_state !== 'ready') ||
          stats.some(([key]) => !Number.isSafeInteger(report[key]) || report[key] < 0 || report[key] > 50_000)) {
        throw new Error('Invalid website report');
      }
      for (const [key, slot] of slots) slot.textContent = format.format(report[key]);
      const breakdown = Object.entries(CHICAGOSHOTS_WEBSITE_SOURCES).map(([key, label]) => [label, report.sources?.[key]])
        .filter(([, value]) => Number.isSafeInteger(value) && value > 0 && value <= report.page_views)
        .sort((a, b) => b[1] - a[1]);
      sourceChart.hidden = !breakdown.length;
      if (breakdown.length) {
        const max = breakdown[0][1];
        sourceChart.innerHTML = `<h3>Page views by source</h3><ul>${breakdown.map(([label, value]) => `<li><span>${label}</span><span aria-hidden="true" class="cs-web-bar"><i style="width:${value / max * 100}%"></i></span><strong>${format.format(value)}</strong></li>`).join('')}</ul>`;
      }
      trafficSources.innerHTML = renderChicagoShotsTrafficSources(report);
      const last = Date.parse(report.last_event_at);
      status.textContent = Number.isFinite(last) ? `Latest event ${dateFormat.format(last)}` : 'No events recorded in this window.';
    } catch {
      if (ownsView()) {
        for (const slot of slots.values()) slot.textContent = '—';
        sourceChart.hidden = true;
        trafficSources.replaceChildren();
        status.textContent = 'Website traffic is unavailable. Refresh to try again.';
      }
    } finally {
      if (ownsView()) refresh.disabled = false;
    }
  }

  root.querySelectorAll('[data-cs-web-open]').forEach(button => button.onclick = () => {
    if (current()) openWorkspace?.(button.dataset.csWebOpen);
  });
  root.querySelector('[data-cs-web-signals]').onclick = () => { if (current()) openSignals?.(); };
  function openDrafts() {
    if (!current()) return;
    controllers.get(root)?.abort();
    root.innerHTML = '<button class="btn cs-web-back" type="button" data-cs-web-back>← Website overview</button><div data-cs-web-studio></div>';
    const studio = root.querySelector('[data-cs-web-studio]');
    root.querySelector('[data-cs-web-back]').onclick = () => {
      if (!current()) return;
      disposeSiteStudio(studio);
      renderChicagoShotsWebsite(root, { openWorkspace, openSignals, fetcher, followDraftHandoff: false });
      const heading = root.querySelector('#cs-web-title');
      heading.tabIndex = -1;
      heading.focus();
    };
    renderSiteStudio(studio);
    root.querySelector('[data-cs-web-back]').focus();
  }
  root.querySelector('[data-cs-web-drafts]').onclick = openDrafts;
  refresh.onclick = () => void update();
  let draftHandoff = false;
  try { draftHandoff = followDraftHandoff && Boolean(sessionStorage.getItem('pf.sites.focus.v1')); } catch {}
  if (draftHandoff) openDrafts();
  else void update();
}
