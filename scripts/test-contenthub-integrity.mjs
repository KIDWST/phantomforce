import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8');
const platformHelpers = source.slice(source.indexOf('export const PLATFORMS'), source.indexOf('/* ---------------- social profiles')).replace(/^export /gm, '');
const contentHelpers = source.slice(source.indexOf('function mulberry'), source.indexOf('function saveContent')).replace(/^export /gm, '');
const plannerHelper = source.slice(source.indexOf('function plannerRows'), source.indexOf('function plannerConnectorMarkup'));
const CONTENT = 'pf.contenthub.v2', QUARANTINE = 'pf.contenthub.legacySeedQuarantine.v1';
let tenant = 'business-a', failWrite = '';
const storage = new Map();
const key = (name) => `${tenant}:${name}`;
const put = (name, value) => storage.set(key(name), JSON.stringify(value));
const stored = (name) => JSON.parse(storage.get(key(name)) || 'null');
const api = runInNewContext(platformHelpers + contentHelpers + plannerHelper + '\n({ loadContent, plannerRows });', {
  DAY: 86_400_000, CH_KEY: CONTENT, CH_LEGACY_SEED_QUARANTINE_KEY: QUARANTINE,
  workspaceStorageGetItem: name => storage.get(key(name)) || null,
  // Match production's swallowed storage error, not just a throwing mock.
  workspaceStorageSetItem: (name, value) => { if (name !== failWrite) storage.set(key(name), value); },
  loadPlannerItems: () => [], isRemoved: () => false,
});
const plain = value => JSON.parse(JSON.stringify(value));

// Frozen record from the old generator. This fixture does not call the new
// classifier/generator, so a weaker or changed fingerprint cannot self-validate.
const seed = { id: 'post-0', platform: 'tiktok', type: 'video', caption: 'Your business, running while you sleep 👻', publishedAt: '2026-11-02T00:00:00.000Z', status: 'scheduled', hue: 229, hashtags: ['#contentcreation', '#productivity', '#phantomforce', '#marketing'], mentions: [], metrics: { reach: 44320, impressions: 62951, likes: 3233, comments: 473, shares: 144, saves: 270, views: 107904, watchAvg: 44, clicks: 1467, followersGained: 202, engagementRate: 9.3, reactions: null }, comments: [{ user: 'marketing_mia', text: 'okay this is actually insane 🔥', sentiment: 'pos', at: '2026-11-02T03:00:00.000Z', likes: 5 }, { user: 'deshawn.builds', text: 'how much is it??', sentiment: 'neu', at: '2026-11-02T01:00:00.000Z', likes: 20 }, { user: 'local_media', text: 'the media lab is unreal 👻', sentiment: 'pos', at: '2026-11-02T03:00:00.000Z', likes: 1 }] };

assert.deepEqual(plain(api.loadContent().posts), [], 'A new business must start without synthetic posts or performance.');
assert.equal(api.plannerRows(api.loadContent()).length, 0, 'A new business must not inherit synthetic scheduled posts.');
assert.equal(stored(QUARANTINE), null);
put(CONTENT, { posts: [], updatedAt: 12 });
assert.deepEqual(plain(api.loadContent()), { posts: [], updatedAt: 12 }, 'An intentionally empty workspace stays empty.');

const user = { id: 'user-post', caption: 'Actual client work', status: 'published', sourceDraftId: 'draft-1' };
const editedCaption = { ...structuredClone(seed), caption: 'My edited caption' };
const editedMetric = structuredClone(seed); editedMetric.metrics.likes++;
const editedComment = structuredClone(seed); editedComment.comments[0].text = 'Actual client comment';
const enriched = { ...structuredClone(seed), sourceDraftId: 'real-draft' };
const input = [seed, user, editedCaption, editedMetric, editedComment, enriched];
put(CONTENT, { posts: input, updatedAt: 12, customMetadata: 'preserve' });
const migrated = api.loadContent();
assert.deepEqual(plain(migrated.posts), [user, editedCaption, editedMetric, editedComment, enriched], 'Only an exact untouched legacy record can leave the live dataset.');
assert.equal(migrated.customMetadata, 'preserve');
assert.deepEqual(stored(QUARANTINE).map(entry => entry.post), [seed], 'The untouched record must remain recoverable before removal.');
assert.equal(api.plannerRows(migrated).length, 4, 'Edited scheduled records must remain in Planner.');
api.loadContent();
assert.equal(stored(QUARANTINE).length, 1, 'Repeated loads must not duplicate quarantine entries.');

tenant = 'business-b';
assert.equal(api.loadContent().posts.length, 0);
assert.equal(stored(QUARANTINE), null, 'Quarantine must not leak between businesses.');
put(CONTENT, { posts: [seed] });
failWrite = QUARANTINE;
assert.deepEqual(plain(api.loadContent().posts), [seed], 'If the archive cannot persist, keep the original records.');
assert.deepEqual(stored(CONTENT).posts, [seed]);
failWrite = CONTENT;
assert.deepEqual(plain(api.loadContent().posts), [seed], 'If the live write silently fails, do not claim migration succeeded.');
assert.deepEqual(stored(QUARANTINE).map(entry => entry.post), [seed]);
failWrite = '';
assert.equal(api.loadContent().posts.length, 0);
assert.equal(stored(QUARANTINE).length, 1);

tenant = 'business-c';
put(CONTENT, { posts: [seed] });
put(QUARANTINE, { unexpected: 'preserve this value' });
assert.equal(api.loadContent().posts.length, 1, 'An unrecognized archive format must not be overwritten or permit deletion.');
assert.deepEqual(stored(QUARANTINE), { unexpected: 'preserve this value' });

const syncHelpers = source.slice(source.indexOf('function syncAnalyticsTenant'), source.indexOf('async function refreshLiveAnalytics'));
let identity = 'fixture-session-a', pendingSync, saves = 0;
const connectorState = { scope: '', identity: '', generation: 0, sync: {} };
const identityHelper = source.match(/^const analyticsIdentity = .+;$/m)?.[0];
assert.ok(identityHelper, 'Analytics request identity must include the current login.');
const syncApi = runInNewContext(identityHelper + '\n' + syncHelpers + '\n({ syncAnalyticsTenant, syncLiveAnalyticsAccount });', {
  analyticsConnectorState: connectorState, analyticsNotice: '',
  audienceInsightsState: { loaded: false, loading: false, requestId: 0, data: null, error: '' },
  analyticsTenantId: () => tenant, session: { token: () => identity },
  analyticsApi: () => new Promise(resolve => { pendingSync = resolve; }),
  connectorStatus: () => ({ configured: true }), saveSocialAccounts: () => { saves++; },
});
tenant = 'business-a'; syncApi.syncAnalyticsTenant();
const firstGeneration = connectorState.generation;
connectorState.loaded = true; connectorState.connectors = [{ id: 'youtube', configured: true }];
syncApi.syncAnalyticsTenant();
assert.equal(connectorState.generation, firstGeneration, 'The same tenant and session must retain verified state.');
const account = { id: 'youtube' };
const lateSync = syncApi.syncLiveAnalyticsAccount(account, [account]);
tenant = 'business-b'; syncApi.syncAnalyticsTenant();
assert.equal(connectorState.loaded, false);
assert.equal(connectorState.connectors.length, 0, 'Changing business must clear the previous business connection state.');
pendingSync({ analytics: { schemaVersion: 2, syncedAt: new Date().toISOString(), views: 17 } });
assert.equal(await lateSync, null);
assert.equal(saves, 0, 'A late previous-business response must not write workspace storage.');
assert.equal(account.analytics, undefined);
assert.deepEqual(plain(connectorState.sync), {});
const businessGeneration = connectorState.generation;
identity = 'fixture-session-b'; syncApi.syncAnalyticsTenant();
assert.ok(connectorState.generation > businessGeneration, 'A changed login must reverify even inside the same business.');
console.log(JSON.stringify({ ok: true, suite: 'contenthub-integrity', emptyWorkspaces: true, conservativeMigration: true, storageFailureRecovery: true, tenantIsolation: true }));
