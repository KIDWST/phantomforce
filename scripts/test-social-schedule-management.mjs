import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8');
const reconciliation = source.slice(source.indexOf('function reconcileScheduledContent'), source.indexOf('function syncServerPublications'));
const dedup = source.slice(source.indexOf('function savePublishDrafts'), source.indexOf('/* Legacy demo fingerprints'));
let savedDrafts;
const api = runInNewContext(dedup + reconciliation + '\n({ savePublishDrafts, reconcileScheduledContent });', {
  CH_PUBLISH_DRAFTS_KEY: 'fixture-drafts', workspaceStorageSetItem: (_key, value) => { savedDrafts = JSON.parse(value); },
});
api.savePublishDrafts([{ id: 'same', status: 'publishing' }, { id: 'other', status: 'draft' }, { id: 'same', status: 'blocked' }]);
assert.deepEqual(savedDrafts, [{ id: 'same', status: 'publishing' }, { id: 'other', status: 'draft' }]);
const local = { posts: [{ id: 'direct', status: 'scheduled', serverPublicationId: 'server-1' }, { id: 'legacy', status: 'scheduled', sourceDraftId: 'draft-2' }, { id: 'local-only', status: 'scheduled' }] };
const drafts = [{ id: 'draft-2', serverPublicationId: 'server-2' }];
for (const status of ['cancelled', 'published', 'failed', 'blocked', 'publishing']) {
  const result = api.reconcileScheduledContent(local, [{ id: 'server-1', status }, { id: 'server-2', status }], drafts);
  assert.deepEqual(JSON.parse(JSON.stringify(result.posts)), [{ id: 'local-only', status: 'scheduled' }], `${status} server records must not leave ghost schedules, including legacy draft links.`);
}
const retained = api.reconcileScheduledContent(local, [{ id: 'server-2', status: 'scheduled', scheduledFor: '2026-12-03T12:00:00.000Z' }], drafts);
assert.equal(retained.posts.find(row => row.id === 'legacy').serverPublicationId, 'server-2');
assert.equal(retained.posts.find(row => row.id === 'legacy').publishedAt, '2026-12-03T12:00:00.000Z');

// Run the actual click handler, not a test recreation of its success/error logic.
const start = source.indexOf('  body.querySelectorAll("[data-ch-pub-cancel]")');
const cancelHandler = source.slice(start, source.indexOf('\nfunction renderContentLibrary', start)).trimEnd().replace(/\r?\n\}$/, '');
for (const outcome of ['permission', 'claimed', 'cancelled']) {
  let listener, content = structuredClone(local), notices = [];
  const state = { generation: 1, loading: false, publications: [{ id: 'server-1', status: 'scheduled' }] };
  const button = { dataset: { chPubCancel: 'server-1' }, addEventListener: (_event, handler) => { listener = handler; } };
  runInNewContext(reconciliation + cancelHandler, {
    body: { querySelectorAll: () => [button] }, currentTenantId: () => 'fixture-business', session: { token: () => 'fixture-token' }, creatorScope: () => 'fixture-business|fixture-token',
    cancelContentPublication: async () => {
      if (outcome === 'permission') throw new Error('An owner or administrator of this business must manage this publication.');
      if (outcome === 'claimed') throw new Error('Already submitted; PhantomForce cannot cancel it here. Check the destination.');
      return { id: 'server-1', status: 'cancelled' };
    },
    serverPublicationUi: state, loadContent: () => content, loadPublishDrafts: () => drafts,
    saveContent: value => { content = value; return value; },
    addPublishPosts: () => { throw new Error('Cancelled content must never become published content.'); },
    publishAttempts: { current: () => null }, notify: message => notices.push(message), root: { isConnected: true }, opts: {}, renderContentHub: () => {},
  });
  await listener();
  if (outcome === 'cancelled') {
    assert.equal(content.posts.some(row => row.id === 'direct'), false);
    assert.equal(state.publications[0].status, 'cancelled');
    assert.match(notices[0], /cancelled on the server/);
  } else {
    assert.equal(content.posts.some(row => row.id === 'direct'), true, 'A 403/409 cancellation failure must retain the schedule.');
    assert.equal(state.publications[0].status, 'scheduled');
    assert.doesNotMatch(notices[0], /cancelled on the server/);
  }
}
console.log(JSON.stringify({ ok: true, suite: 'social-schedule-management', retryDedup: true, legacyScheduleLinks: true, ghostScheduleRemoval: true, cancellationFailurePreservation: true }));
