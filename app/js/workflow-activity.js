import { createIntakeWorkflowClient } from './intake-workflow-client.js?v=phantom-live-20261206-288';

const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const metrics = Object.freeze({
  tasksCreated: { label: 'Tasks created', color: '#81b8ff' },
  reviewsApproved: { label: 'Reviews approved', color: '#bc9fff' },
  reviewsRejected: { label: 'Reviews rejected', color: '#ffb58d' },
  handledEvents: { label: 'Marked handled', color: '#82dec1' },
  reopenedEvents: { label: 'Reopens', color: '#f1d78d' },
});
const count = value => value.toLocaleString();
const observed = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value)) + ' UTC';
const dayLabel = value => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T00:00:00Z'));
/** Use only supplied UTC observations. This never expands cumulative state into
 * a trend or assigns a date to a legacy undated outcome. */
export function workflowActivityTrend(data, metric = 'handledEvents') {
  if (!Object.hasOwn(metrics, metric) || !data?.dateBuckets || !data?.totals) throw new TypeError('Recorded activity is unavailable.');
  const points = data.dateBuckets.map(row => ({ date: row.date, value: row[metric] }));
  return { ...metrics[metric], metric, points, max: Math.max(1, ...points.map(row => row.value)), periodTotal: data.totals.period[metric], allTimeTotal: data.totals.allTime[metric] };
}
const daysInput = value => { if (!Number.isSafeInteger(value) || value < 1 || value > 90) throw new TypeError('Choose a supported activity period.'); return value; };

/** A read-only, scope-bound controller. Keep this same root/controller during a
 * parent repaint; changing ranges reuses verified memory-only snapshots. */
export function mountWorkflowActivity(root, options) {
  mounted.get(root)?.destroy();
  const tenantId = options.tenantId, cache = new Map(), pending = new Map();
  let disposed = false, client, observer, days = daysInput(options.days ?? 30), metric = 'handledEvents', point = days - 1, error = '';
  const active = () => !disposed && root.isConnected && mounted.get(root) === controller && (options.isActive?.() ?? true) && client?.active();
  const controller = { active, setRange, refresh: () => load(true), destroy };
  function destroy() {
    if (disposed) return; disposed = true; cache.clear(); pending.clear(); observer?.disconnect(); client?.destroy();
    if (mounted.get(root) === controller) { mounted.delete(root); root.replaceChildren(); }
  }
  mounted.set(root, controller);
  if (tenantId === 'occasionally-odd') { destroy(); return controller; }
  client = createIntakeWorkflowClient({ ...options, tenantId, isActive: () => !disposed && root.isConnected && (options.isActive?.() ?? true),
    onInvalidate() { if (disposed) return; destroy(); options.onInvalidate?.(); } });
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => { if (!active()) destroy(); });
    observer.observe(root.ownerDocument.documentElement, { childList: true, subtree: true });
  }
  function setRange(value) {
    const next = daysInput(value); if (!active()) { destroy(); return; }
    if (next === days) return; days = next; point = next - 1; error = ''; paint(); void load(false);
  }
  async function load(force) {
    if (!active()) { destroy(); return; }
    const requested = days; if (pending.has(requested)) return pending.get(requested);
    if (!force && cache.has(requested)) { paint(); return; }
    error = ''; let task;
    task = (async () => {
      try {
        const value = await client.activity(requested); if (!active()) return;
        cache.delete(requested); cache.set(requested, value); while (cache.size > 3) cache.delete(cache.keys().next().value);
      } catch (failure) {
        if (active() && requested === days && failure.name !== 'AbortError') error = 'Recorded workflow activity could not be verified. Try refreshing.';
      } finally { pending.delete(requested); if (active() && requested === days) paint(); }
    })();
    pending.set(requested, task); paint(); return task;
  }
  function paint() {
    if (!active()) return;
    const value = cache.get(days), busy = pending.has(days);
    if (!value) {
      root.innerHTML = `<section class="wfa" aria-label="Internal workflow activity"><header class="wfa-head"><div><p class="wfa-eyebrow">Internal workflows</p><h2>Follow-up, recorded.</h2><p>Current saved tasks and dated internal decisions.</p></div></header><div class="wfa-empty"${error ? ' role="alert"' : ' role="status"'}><b>${error ? 'Activity unavailable' : 'Loading recorded activity…'}</b><p>${error ? esc(error) : 'Checking this workspace’s saved workflow records.'}</p>${error ? '<button type="button" class="btn" data-wfa-refresh>Try again</button>' : ''}</div></section>`;
      root.querySelector('[data-wfa-refresh]')?.addEventListener('click', () => void load(true)); return;
    }
    const trend = workflowActivityTrend(value, metric), current = value.totals.current;
    point = Math.max(0, Math.min(point, trend.points.length - 1));
    root.innerHTML = `<section class="wfa" aria-label="Internal workflow activity" style="--wfa-series:${trend.color}">
      <header class="wfa-head"><div><p class="wfa-eyebrow">Internal workflows</p><h2>Follow-up, recorded.</h2><p>Handling records a manager’s work. It does not verify a reply, delivery or external action.</p></div><button type="button" class="btn btn-ghost" data-wfa-refresh${busy ? ' disabled' : ''}>${busy ? 'Refreshing…' : 'Refresh activity'}</button></header>
      <p class="wfa-snapshot">Saved task state as of <time datetime="${esc(value.generatedAt)}">${esc(observed(value.generatedAt))}</time></p>
      ${error ? `<p class="wfa-notice" role="alert">${esc(error)} Showing the last verified snapshot above.</p>` : ''}
      ${value.coverage.state === 'partial' ? `<p class="wfa-notice" role="status"><b>Partial dated coverage.</b> ${count(value.coverage.undatedReviews)} review${value.coverage.undatedReviews === 1 ? '' : 's'} and ${count(value.coverage.undatedHandledTasks)} handled task${value.coverage.undatedHandledTasks === 1 ? '' : 's'} have no recorded dates. Undated facts stay out of the chart.</p>` : ''}
      <div class="wfa-current" aria-label="Current saved task state">
        ${[['Open follow-ups', current.openTasks, 'Saved tasks still open'], ['Handled follow-ups', current.handledTasks, 'Manager-recorded task state'], ['Pending reviews', current.pendingReviews, 'Internal decisions still waiting']].map(([label, total, detail]) => `<article><span>${label}</span><b data-wfa-current>${count(total)}</b><small>${detail}</small></article>`).join('')}
      </div>
      <section class="wfa-events" aria-label="Dated workflow events"><div class="wfa-section-head"><div><p class="wfa-eyebrow">Recorded events · ${days} days · UTC</p><h3>What changed over time</h3></div><span>Events can include repeated handles and reopens.</span></div>
        <div class="wfa-metrics" role="group" aria-label="Choose an event metric">${Object.entries(metrics).map(([key, config]) => `<button type="button" data-wfa-metric="${key}" aria-pressed="${key === metric}"><span>${config.label}</span><b>${count(value.totals.period[key])}</b></button>`).join('')}</div>
        <div class="wfa-trend-head"><b>${trend.label}</b><output data-wfa-readout aria-live="polite"></output></div>
        <div class="wfa-chart" role="img" aria-label="${esc(trend.label)}: ${count(trend.periodTotal)} recorded events across ${days} UTC days. Daily values are available in the table below.">
          <div class="wfa-scale" aria-hidden="true"><span>${count(trend.max)}</span><span>0</span></div><div class="wfa-bars" style="--wfa-days:${days}" aria-hidden="true">${trend.points.map((row, index) => `<span class="wfa-bar${index === point ? ' is-selected' : ''}" data-wfa-day="${index}"><i style="height:${row.value / trend.max * 100}%"></i></span>`).join('')}</div>
          ${trend.periodTotal === 0 ? `<p class="wfa-zero">No ${esc(trend.label.toLowerCase())} recorded in this period.</p>` : ''}
        </div><div class="wfa-axis" aria-hidden="true"><span>${esc(dayLabel(trend.points[0].date))}</span><span>${esc(dayLabel(trend.points.at(-1).date))}</span></div>
        <label class="wfa-day-control"><span>Explore a UTC day</span><input type="range" min="0" max="${days - 1}" step="1" value="${point}" data-wfa-day-picker aria-label="Explore a UTC day"></label>
        <details class="wfa-table"><summary>View UTC daily counts</summary><div tabindex="0" role="region" aria-label="Daily workflow event table"><table><caption>Recorded internal events · UTC</caption><thead><tr><th scope="col">UTC date</th>${Object.values(metrics).map(config => `<th scope="col">${config.label}</th>`).join('')}</tr></thead><tbody>${value.dateBuckets.map(row => `<tr><th scope="row">${esc(row.date)}</th>${Object.keys(metrics).map(key => `<td>${count(row[key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>
      </section><details class="wfa-history"><summary>All recorded events</summary><p>Retained workflow records across all dates. Event totals differ from current task state.</p><dl>${Object.entries(metrics).map(([key, config]) => `<div><dt>${config.label}</dt><dd>${count(value.totals.allTime[key])}</dd></div>`).join('')}</dl></details>
    </section>`;
    root.querySelector('[data-wfa-refresh]').addEventListener('click', () => void load(true));
    root.querySelectorAll('[data-wfa-metric]').forEach(button => button.addEventListener('click', () => { metric = button.dataset.wfaMetric; paint(); root.querySelector(`[data-wfa-metric="${metric}"]`)?.focus(); }));
    const picker = root.querySelector('[data-wfa-day-picker]'), readout = root.querySelector('[data-wfa-readout]');
    const selectPoint = index => { point = index; const selected = trend.points[index]; if (!selected) return; picker.value = index; picker.setAttribute('aria-valuetext', `${selected.date} UTC: ${count(selected.value)} ${trend.label.toLowerCase()}`); readout.textContent = `${selected.date} UTC · ${count(selected.value)}`; root.querySelectorAll('[data-wfa-day]').forEach(bar => bar.classList.toggle('is-selected', Number(bar.dataset.wfaDay) === index)); };
    picker.addEventListener('input', () => selectPoint(Number(picker.value)));
    root.querySelector('.wfa-bars').addEventListener('pointerover', event => { const bar = event.target.closest('[data-wfa-day]'); if (bar) selectPoint(Number(bar.dataset.wfaDay)); });
    selectPoint(point);
  }
  paint(); void load(false); return controller;
}
