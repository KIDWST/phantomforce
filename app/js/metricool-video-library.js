/* Request-local published-content evidence. No browser persistence or inferred metrics. */
const NETWORKS = Object.freeze({ instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok' });
const RANGES = [14, 30, 90, 365], UNITS = ['count', 'minutes', 'seconds', 'percent', 'per_1000_reached', 'unknown'];
const fail = () => { throw new Error('The video report could not be verified. Refresh the connection before trying again.'); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function text(value, maximum = 2048) { if (typeof value !== 'string' || value.length > maximum || !value.trim()) fail(); return value; }
function date(value) { if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/u.test(value) || !Number.isFinite(Date.parse(value + 'T00:00:00Z')) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) fail(); return value; }
function timestamp(value) { text(value, 80); if (!/^\d{4}-\d\d-\d\dT/u.test(value) || !Number.isFinite(Date.parse(value))) fail(); date(value.slice(0, 10)); return new Date(value).toISOString(); }
function count(value) { if (!Number.isSafeInteger(value) || value < 0) fail(); return value; }
const nullable = (value, maximum) => value === null ? null : text(value, maximum);
export function metricoolVideoSourceUrl(network, value, image = false) {
  if (!value) return '';
  const hosts = image ? ['cdninstagram.com', 'fbcdn.net', 'ytimg.com', 'tiktokcdn.com', 'tiktokcdn-us.com']
    : ({ instagram: ['instagram.com'], facebook: ['facebook.com', 'fb.watch'], youtube: ['youtube.com', 'youtu.be'], tiktok: ['tiktok.com'] })[network] || [];
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && hosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : ''; } catch { return ''; }
}
export function parseMetricoolVideos(value, tenant = 'client-chicagoshots') {
  if (tenant !== 'client-chicagoshots' || !object(value) || value.ok !== true || value.tenant_id !== tenant || typeof value.canManage !== 'boolean' || !object(value.connection)) fail();
  const version = count(value.connection.version), r = value.videoReport;
  if (!object(r) || !Object.hasOwn(NETWORKS, r.network) || !Array.isArray(r.rows) || r.rows.length > 200 || typeof r.truncated !== 'boolean') fail();
  const from = date(r.from), to = date(r.to), observedAt = timestamp(r.observedAt), brandId = text(r.brandId, 180), coverage = r.coverage;
  if (from > to || !RANGES.includes(r.days) || Date.parse(to) - Date.parse(from) !== (r.days - 1) * 86400000 || !object(coverage) || coverage.requestedDays !== r.days || coverage.completeness !== 'bounded_provider_response' || coverage.missingValues !== 'unavailable_not_zero') fail();
  const returnedRows = count(coverage.returnedRows), retainedRows = count(coverage.retainedRows); if (retainedRows !== r.rows.length || returnedRows < retainedRows) fail();
  const unavailableConnectors = coverage.unavailableConnectors === undefined ? [] : coverage.unavailableConnectors;
  if (!Array.isArray(unavailableConnectors) || unavailableConnectors.length > 4) fail();
  const unavailable = Object.freeze(unavailableConnectors.map(item => { if (!object(item)) fail(); return Object.freeze({ connector: text(item.connector, 300), code: text(item.code, 100) }); }));
  let timezone; if (r.timezone !== undefined) { timezone = text(r.timezone, 100); try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch { fail(); } }
  const rows = r.rows.map(row => {
    if (!object(row) || row.network !== r.network || !Array.isArray(row.metrics) || row.metrics.length > 64) fail();
    const metrics = row.metrics.map(metric => {
      if (!object(metric) || !UNITS.includes(metric.unit) || !(metric.value === null || typeof metric.value === 'number' && Number.isFinite(metric.value) || metric.unit === 'unknown' && typeof metric.value === 'string' && metric.value.length <= 300)) fail();
      return Object.freeze({ id: text(metric.id, 180), label: text(metric.label, 300), name: text(metric.name, 300), aggregation: text(metric.aggregation, 100), unit: metric.unit, value: metric.value });
    });
    if (new Set(metrics.map(metric => metric.id)).size !== metrics.length) fail();
    return Object.freeze({ id: text(row.id, 512), network: r.network, contentId: text(row.contentId, 512), publishedAt: row.publishedAt === null ? null : timestamp(row.publishedAt), publishedDate: row.publishedDate === null ? null : date(row.publishedDate), title: nullable(row.title, 2048), caption: nullable(row.caption, 8192), thumbnailUrl: metricoolVideoSourceUrl(r.network, nullable(row.thumbnailUrl, 8192), true), url: metricoolVideoSourceUrl(r.network, nullable(row.url, 8192)), metrics: Object.freeze(metrics) });
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length) fail();
  return Object.freeze({ ok: true, tenant_id: tenant, canManage: value.canManage, connection: Object.freeze({ version }), videoReport: Object.freeze({ brandId, network: r.network, from, to, days: r.days, observedAt, ...(timezone ? { timezone } : {}), truncated: r.truncated, rows: Object.freeze(rows), coverage: Object.freeze({ connector: text(coverage.connector, 300), returnedRows, retainedRows, completeness: coverage.completeness, missingValues: coverage.missingValues, unavailableConnectors: unavailable, detail: text(coverage.detail, 4000) }) }) });
}
export function metricoolVideoMetric(row, kind) {
  const patterns = { views: /\bviews?\b/iu, watch: /watch|view.*time|time.*view|duration/iu, likes: /\blikes?\b/iu, comments: /\bcomments?\b/iu, shares: /\bshares?\b/iu };
  return row.metrics.find(metric => (kind !== 'views' || metric.unit === 'count') && patterns[kind]?.test(metric.label + ' ' + metric.name)) || null;
}
export function metricoolVideoValue(metric) {
  if (!metric || metric.value === null) return 'Unavailable';
  const value = typeof metric.value === 'string' ? metric.value : metric.value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return value + ({ minutes: ' min', seconds: ' sec', percent: '%', per_1000_reached: ' / 1,000 reached' }[metric.unit] || (metric.unit === 'unknown' ? ' · unit not reported' : ''));
}
export function selectMetricoolVideos(reports, { search = '', platform = 'all', sort = 'newest' } = {}) {
  const query = search.trim().toLocaleLowerCase();
  const rows = reports.flatMap(report => report.rows).filter(row => (platform === 'all' || row.network === platform) && (!query || [row.title, row.caption, NETWORKS[row.network]].some(value => value?.toLocaleLowerCase().includes(query))));
  const published = row => row.publishedAt || row.publishedDate || '';
  return rows.sort((a, b) => {
    if (sort === 'views') { const av = metricoolVideoMetric(a, 'views')?.value, bv = metricoolVideoMetric(b, 'views')?.value; if (typeof av !== 'number') { if (typeof bv === 'number') return 1; } else if (typeof bv !== 'number') return -1; else if (av !== bv) return bv - av; }
    return (sort === 'oldest' ? published(a).localeCompare(published(b)) : published(b).localeCompare(published(a))) || a.network.localeCompare(b.network) || a.id.localeCompare(b.id);
  });
}
export function mountMetricoolVideoLibrary(root, options) {
  const document = root.ownerDocument, reports = new Map(), errors = new Map(), client = options.client;
  let disposed = false, generation = 0, scope = '', initialized = false, busy = false, progress = '', notice = '', search = '', platform = 'all', sort = 'newest', days = 30, page = 0, selected = '', context;
  const el = (tag, cls, value) => { const node = document.createElement(tag); if (cls) node.className = cls; if (value !== undefined) node.textContent = value; return node; };
  const active = () => !disposed && (options.isActive?.() ?? true) && client.active();
  const current = () => options.getContext();
  const canRead = value => value?.canManage && value.canWrite && value.connection.selectedBrand && !value.connection.pending;
  const canRefresh = () => canRead(context) && (options.canRefresh?.() ?? true);
  function destroy() { if (disposed) return; disposed = true; generation++; reports.clear(); errors.clear(); root.replaceChildren(); }
  function button(label, action, key, disabled = false) { const node = el('button', 'btn', label); node.type = 'button'; node.disabled = disabled; node.dataset.videoFocus = key; node.addEventListener('click', action); return node; }
  function sync() {
    const next = current(), nextScope = next?.connection.selectedBrand?.id || '';
    if (scope !== nextScope || !canRead(next)) { generation++; reports.clear(); errors.clear(); selected = ''; initialized = false; busy = false; page = 0; }
    scope = nextScope; context = next;
    const networks = next?.connection.networks;
    if (networks) for (const key of reports.keys()) if (!networks.includes(key)) { reports.delete(key); errors.delete(key); }
    if (selected && ![...reports.values()].some(report => report.rows.some(row => row.id === selected))) selected = '';
  }
  async function refresh(network) {
    sync(); if (!active() || busy || !canRefresh()) return;
    const own = ++generation, brandId = scope, range = days; busy = true; notice = ''; progress = 'Checking connected accounts…'; paint(); options.onBusy?.(true);
    const live = () => active() && generation === own && current()?.connection.selectedBrand?.id === brandId;
    try {
      if (!network || context.connection.networks === undefined) { const metadata = await client.accounts(current().connection.version); if (!live()) return; options.onMetadata(metadata); sync(); if (!live() || !canRead(context)) return; }
      const targets = network ? [network] : (context.connection.networks || []).slice();
      if (!targets.length) notice = context.connection.networks === undefined ? 'Metricool has not confirmed the connected networks. Refresh accounts in settings, then retry.' : 'No supported networks were reported for this brand.';
      for (const target of targets) {
        if (!live() || !canRead(current())) break;
        if (!current().connection.networks?.includes(target)) continue;
        progress = 'Loading ' + NETWORKS[target] + ' videos…'; errors.delete(target); paint();
        try {
          const value = await client.videos(current().connection.version, target, range); if (!live()) return;
          if (!value.canManage || value.videoReport.brandId !== brandId || value.videoReport.network !== target) throw new Error('The selected brand or access changed.');
          options.onVersion?.(value.connection.version); reports.set(target, value.videoReport);
        } catch (failure) {
          if (!live() || failure.name === 'AbortError') return;
          let metadata; try { metadata = await client.load(); } catch { reports.clear(); errors.clear(); selected = ''; notice = 'Current access could not be verified. Reopen Analytics.'; break; }
          if (!live()) return; options.onMetadata(metadata); sync(); if (!live() || !canRead(context)) break;
          errors.set(target, failure.status === 409 ? 'The connection changed. Retry after checking its current status.' : failure.status === 429 ? 'Metricool is limiting requests. Try this network again later.' : failure.code === 'metricool_timeout' ? 'The report timed out.' : 'The video report was not returned.');
          if ([409, 429].includes(failure.status)) break;
        }
        paint();
      }
    } catch (failure) {
      if (live() && failure.name !== 'AbortError') { try { const metadata = await client.load(); if (!live()) return; options.onMetadata(metadata); sync(); notice = 'The connected networks could not be refreshed. Previously returned video reports are shown below.'; } catch { reports.clear(); errors.clear(); selected = ''; notice = 'Current access could not be verified. Reopen Analytics.'; } }
    } finally { if (live()) { busy = false; progress = ''; paint(); } options.onBusy?.(false); }
  }
  function field(label, tag, key) { const wrapper = el('label', 'metricool-video-field', label), control = el(tag); control.dataset.videoFocus = key; wrapper.append(control); return [wrapper, control]; }
  function detail(row) {
    const aside = el('aside', 'metricool-video-detail'); aside.dataset.videoDetail = ''; aside.setAttribute('aria-label', 'Selected video details');
    const top = el('div', 'metricool-video-detail-top'); top.append(el('span', 'metricool-video-network', NETWORKS[row.network])); const close = button('Close', () => { const previous = selected; selected = ''; paint(); [...root.querySelectorAll('[data-video-select]')].find(node => node.dataset.videoSelect === previous)?.focus(); }, 'close'); close.dataset.videoClose = ''; top.append(close); const title = el('h3', '', row.title || 'Untitled video'); title.tabIndex = -1; aside.append(top, title);
    if (row.caption && row.caption !== row.title) aside.append(el('p', 'metricool-video-caption', row.caption));
    const report = reports.get(row.network); aside.append(el('p', 'metricool-video-meta', 'Published ' + (row.publishedDate || row.publishedAt?.slice(0, 10) || 'date unavailable') + ' · Observed ' + new Date(report.observedAt).toLocaleString()));
    if (row.url) { const link = el('a', 'metricool-video-source', 'Open published video'); link.href = row.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; aside.append(link); }
    const metrics = el('dl', 'metricool-video-metrics');
    for (const metric of row.metrics) { const item = el('div'), term = el('dt', '', metric.label), value = el('dd', '', metricoolVideoValue(metric)); item.append(term, value); metrics.append(item); }
    aside.append(metrics, el('p', 'metricool-video-note', 'Requested report: ' + report.from + ' – ' + report.to + (report.timezone ? ' · ' + report.timezone : '') + '. ' + report.coverage.detail), el('p', 'metricool-video-note', 'This snapshot does not establish a daily trend.'));
    if (!row.metrics.some(metric => /watch|duration|retention/iu.test(metric.label + metric.name))) aside.append(el('p', 'metricool-video-note', 'Watch time and retention were not returned for this video.'));
    const source = el('details', 'metricool-video-source-details'); source.append(el('summary', '', 'Source details'), el('p', 'metricool-video-note', report.coverage.connector));
    for (const metric of row.metrics) source.append(el('p', 'metricool-video-note', metric.label + ' · Provider field: ' + metric.name + ' · ' + metric.aggregation + ' · ' + (metric.unit === 'unknown' ? 'Unit unavailable' : metric.unit)));
    aside.append(source);
    return aside;
  }
  function paint() {
    if (!active()) { destroy(); return; }
    const focused = document.activeElement, focusKey = root.contains(focused) ? focused?.dataset.videoFocus : '', caret = focusKey && typeof focused.selectionStart === 'number' ? [focused.selectionStart, focused.selectionEnd] : null;
    const section = el('section', 'metricool-video-library'); section.dataset.videoLibrary = ''; section.setAttribute('aria-label', 'Published video library'); section.setAttribute('aria-busy', String(busy));
    const header = el('header', 'metricool-video-heading'), heading = el('div'); heading.append(el('p', 'metricool-eyebrow', 'Content performance'), el('h3', '', 'Published videos')); header.append(heading);
    if (canRead(context)) { const reload = button(busy ? 'Loading…' : '↻ Refresh videos', () => void refresh(), 'refresh-all', busy || !canRefresh()); reload.dataset.videoRefresh = 'all'; header.append(reload); } section.append(header);
    const controls = el('div', 'metricool-video-controls'), [searchField, searchInput] = field('Find a video', 'input', 'search'); searchInput.type = 'search'; searchInput.placeholder = 'Search titles and captions'; searchInput.value = search; searchInput.dataset.videoSearch = ''; searchInput.addEventListener('input', () => { search = searchInput.value; page = 0; paint(); }); controls.append(searchField);
    const [platformField, platformInput] = field('Network', 'select', 'platform'); platformInput.dataset.videoPlatform = ''; for (const key of ['all', ...Object.keys(NETWORKS)]) { const option = el('option', '', key === 'all' ? 'All networks' : NETWORKS[key]); option.value = key; platformInput.append(option); } platformInput.value = platform; platformInput.addEventListener('change', () => { platform = platformInput.value; page = 0; paint(); }); controls.append(platformField);
    const [rangeField, rangeInput] = field('Report window', 'select', 'range'); rangeInput.dataset.videoRange = ''; rangeInput.disabled = busy || !canRefresh(); for (const range of RANGES) { const option = el('option', '', 'Last ' + range + ' days'); option.value = String(range); rangeInput.append(option); } rangeInput.value = String(days); rangeInput.addEventListener('change', () => { days = Number(rangeInput.value); page = 0; reports.clear(); errors.clear(); selected = ''; void refresh(); }); controls.append(rangeField);
    const [sortField, sortInput] = field('Sort', 'select', 'sort'); sortInput.dataset.videoSort = ''; for (const [key, label] of [['newest', 'Newest published'], ['oldest', 'Oldest published'], ['views', 'Reported views']]) { const option = el('option', '', label); option.value = key; sortInput.append(option); } sortInput.value = sort; sortInput.addEventListener('change', () => { sort = sortInput.value; page = 0; paint(); }); controls.append(sortField); section.append(controls);
    const status = el('p', 'metricool-video-status', progress || notice || (!canRead(context) ? 'Video reports require current account access in the PhantomForce app.' : !canRefresh() ? 'Wait for the account reports to finish refreshing.' : 'Showing videos returned by Metricool for the selected window.')); status.setAttribute('role', 'status'); section.append(status);
    section.append(el('p', 'metricool-video-note', 'Available history depends on your Metricool plan and network. A longer report window does not unlock older data.'));
    const coverage = el('div', 'metricool-video-coverage');
    for (const key of context?.connection.networks || []) {
      const report = reports.get(key), error = errors.get(key), block = el('div', 'metricool-video-coverage-item');
      const returned = report && (report.rows.length + ' returned' + (report.truncated ? ' · truncated' : report.coverage.unavailableConnectors.length ? ' · partial coverage' : '') + ' · ' + report.from + ' – ' + report.to);
      block.append(el('strong', '', NETWORKS[key]), el('span', '', error ? error + (returned ? ' Previous report: ' + returned : '') : returned || (busy ? 'Waiting for report' : 'Available to request')));
      if (error && canRead(context)) { const retry = button('Retry', () => void refresh(key), 'retry-' + key, busy || !canRefresh()); retry.dataset.videoRefresh = key; block.append(retry); }
      coverage.append(block);
    }
    section.append(coverage);
    const rows = selectMetricoolVideos([...reports.values()], { search, platform, sort }), pageCount = Math.ceil(rows.length / 25); page = Math.min(page, Math.max(0, pageCount - 1));
    if (reports.size) section.append(el('p', 'metricool-video-result-count', rows.length + ' matching returned videos · ' + reports.size + ' network reports'));
    const layout = el('div', 'metricool-video-layout' + (selected ? ' has-selection' : '')), list = el('div', 'metricool-video-list');
    if (!rows.length) list.append(el('p', 'metricool-video-empty', busy ? 'Returned videos will appear as each network finishes.' : reports.size ? search || platform !== 'all' ? 'No returned videos match these filters.' : 'No video rows were returned for this window. Try a wider publication window or refresh a network.' : errors.size ? 'Retry an individual network to load its report.' : 'Refresh videos to request published-content reports from your connected networks.'));
    else {
      const region = el('div', 'metricool-video-table-wrap'); region.tabIndex = 0; region.setAttribute('role', 'region'); region.setAttribute('aria-label', 'Video performance table');
      const table = el('table', 'metricool-video-table'), head = el('thead'), headings = el('tr'); for (const label of ['Video', 'Published', 'Views', 'Watch time', 'Interactions']) { const th = el('th', '', label); th.scope = 'col'; headings.append(th); } head.append(headings); const body = el('tbody');
      for (const row of rows.slice(page * 25, page * 25 + 25)) { const tr = el('tr'); tr.dataset.videoRow = row.id; tr.classList.toggle('is-selected', selected === row.id); const title = el('td'), select = button(row.title || row.caption?.slice(0, 120) || 'Untitled video', () => { selected = row.id; paint(); }, 'select-' + row.id); select.dataset.videoSelect = row.id; select.setAttribute('aria-pressed', String(selected === row.id)); title.append(el('span', 'metricool-video-network', NETWORKS[row.network]), select); tr.append(title); const values = [row.publishedDate || row.publishedAt?.slice(0, 10) || 'Unavailable', metricoolVideoValue(metricoolVideoMetric(row, 'views')), metricoolVideoValue(metricoolVideoMetric(row, 'watch')), ['likes', 'comments', 'shares'].map(kind => { const metric = metricoolVideoMetric(row, kind); return metric && metric.value !== null ? metricoolVideoValue(metric) + ' ' + kind : ''; }).filter(Boolean).join(' · ') || 'Unavailable']; values.forEach((value, index) => { const td = el('td', '', value); td.dataset.label = ['Published', 'Views', 'Watch time', 'Interactions'][index]; tr.append(td); }); body.append(tr); } table.append(head, body); region.append(table); list.append(region);
      if (pageCount > 1) { const pagination = el('nav', 'metricool-video-pagination'); pagination.setAttribute('aria-label', 'Returned video pages'); pagination.append(button('Previous', () => { page--; paint(); }, 'previous', page === 0), el('span', '', 'Page ' + (page + 1) + ' of ' + pageCount + ' · returned rows only'), button('Next', () => { page++; paint(); }, 'next', page + 1 === pageCount)); list.append(pagination); }
    }
    layout.append(list); const selectedRow = [...reports.values()].flatMap(report => report.rows).find(row => row.id === selected); if (selectedRow) layout.append(detail(selectedRow)); section.append(layout); root.replaceChildren(section);
    if (focusKey) { const next = [...root.querySelectorAll('[data-video-focus]')].find(node => node.dataset.videoFocus === focusKey); next?.focus({ preventScroll: true }); if (caret && next?.setSelectionRange) next.setSelectionRange(...caret); }
  }
  const controller = { active, destroy, refresh, update() {
    if (!active()) return destroy();
    sync(); paint();
    if (!initialized && canRefresh() && options.hydrateOnOpen !== false) queueMicrotask(() => {
      if (!active() || initialized || !canRefresh()) return;
      initialized = true;
      void refresh();
    });
  } };
  controller.update(); return controller;
}
