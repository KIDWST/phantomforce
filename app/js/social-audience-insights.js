const PLATFORMS = { youtube: 'YouTube', instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest' };
const CONTENT_HOSTS = { youtube: ['youtube.com', 'youtu.be'], instagram: ['instagram.com'], facebook: ['facebook.com', 'fb.watch'], tiktok: ['tiktok.com'], x: ['x.com', 'twitter.com'], linkedin: ['linkedin.com'], pinterest: ['pinterest.com', 'pin.it'] };
const METRICS = ['views', 'engagement', 'likes', 'comments', 'shares', 'saves'];
const LABELS = { views: 'Views', engagement: 'Interactions', likes: 'Likes', comments: 'Comments', shares: 'Shares', saves: 'Saves' };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const observed = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function contentEvidenceUrl(platform, value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || !CONTENT_HOSTS[platform]?.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) return '';
    return url.href;
  } catch { return ''; }
}

export function audienceContentGroups(insights = {}) {
  return (Array.isArray(insights?.accounts) ? insights.accounts : []).flatMap(account => {
    if (account.fresh !== true || !PLATFORMS[account.platform] || !account.latestObservationId || !Number.isFinite(Date.parse(account.observedAt))) return [];
    const items = (Array.isArray(account.topContent) ? account.topContent : []).filter(item => item?.contentId
      && item.observationId === account.latestObservationId
      && (!item.period || item.period === account.period));
    const metric = METRICS.includes(account.rankingMetric)
      ? account.rankingMetric : METRICS.find(key => items.some(item => observed(item.metrics?.[key])));
    if (!metric) return [];
    const reported = items.filter(item => observed(item.metrics?.[metric]));
    if (!reported.length) return [];
    return [{
      platform: account.platform, accountId: account.accountId || '', platformName: PLATFORMS[account.platform],
      accountLabel: typeof account.accountLabel === 'string' ? account.accountLabel.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 160) : '',
      observationId: account.latestObservationId, observedAt: account.observedAt,
      period: account.period || 'Reporting window not supplied', metric,
      metricLabel: account.metricDefinitions?.[metric]?.label || LABELS[metric],
      retainedItems: items.length, reportedItems: reported.length,
      items: reported.slice().sort((a, b) => b.metrics[metric] - a.metrics[metric] || String(a.contentId).localeCompare(String(b.contentId))).slice(0, 6).map(item => ({
        contentId: String(item.contentId), title: item.title || 'Untitled content',
        publishedAt: Number.isFinite(Date.parse(item.publishedAt)) ? item.publishedAt : '',
        url: contentEvidenceUrl(account.platform, item.url), value: item.metrics[metric],
      })),
    }];
  });
}

export function renderAudienceContentEvidence(insights = {}) {
  const groups = audienceContentGroups(insights);
  const intro = '<div class="ch-card-h"><div><p class="ch-eyebrow">Content evidence</p><h3>Recent content comparisons</h3></div></div>';
  if (!groups.length) return `<section class="ch-card ch-audience-evidence">${intro}<p>No current post comparisons yet. Sync a connected account that reports individual post or video counts.</p></section>`;
  return `<section class="ch-card ch-audience-evidence">${intro}<p>Compare recent posts from each account using the reported metric and time window. Rankings apply to this recent sample only.</p>${groups.map(group => `<article class="ch-card">
    <div class="ch-card-h"><h4>${escapeHtml(group.platformName)}${group.accountLabel ? ` · ${escapeHtml(group.accountLabel)}` : ''} · recent ${['youtube', 'tiktok'].includes(group.platform) ? 'videos' : 'posts'}</h4><span class="ch-src">${escapeHtml(group.period)}</span></div>
    <p>Ranked by ${escapeHtml(group.metricLabel)} · ${group.reportedItems}/${group.retainedItems} recent items report this count. Up to six shown.</p>
    <ol>${group.items.map(item => `<li>${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)} · <b>${escapeHtml(item.value.toLocaleString())}</b>${item.publishedAt ? ` · published ${escapeHtml(item.publishedAt.slice(0, 10))}` : ''}${item.url ? '' : ' · public source URL unavailable'}</li>`).join('')}</ol>
    <small>Synced ${escapeHtml(new Date(group.observedAt).toLocaleString())}. Read these counts using the reporting window above.</small>
  </article>`).join('')}</section>`;
}
