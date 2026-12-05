import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContentDraft, normalizeContentDraft, updateContentDraft, resolveContentDraft, draftQuotaPreview } from '../app/js/content-draft-variants.js';

let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value, message) => { assert.ok(value, message); checks++; };
const rejects = operation => { assert.throws(operation, error => error.code === 'CONTENT_DRAFT_INVALID'); checks++; };
const target = (draft, network) => resolveContentDraft(draft).targets.find(row => row.network === network);
const allFrozen = value => !value || typeof value !== 'object' || Object.isFrozen(value) && Object.values(value).every(allFrozen);

{
  const first = createContentDraft(), second = createContentDraft();
  check(/^[A-Za-z0-9_-]{43}$/u.test(first.id) && first.id !== second.id, 'New drafts have independent secure opaque identities.');
  equal(first.schemaVersion, 1); equal(first.revision, 1);
  check(Number.isSafeInteger(first.createdAt) && first.updatedAt >= first.createdAt);
  equal(resolveContentDraft(first).targets, [], 'Creating a draft does not silently enable a first network.');
  equal(first.shared, { caption: '', mediaIds: [], thumbnailId: '', scheduledFor: '', timezone: 'UTC' });
  check(allFrozen(first), 'Issued snapshots, every network and ordered selections are frozen.');
}
{
  const legacy = { id: 'publish-local:existing-41', caption: 'Original reviewed caption', sourceKey: 'asset:original-31', thumbnailKey: 'asset:cover-27',
    platforms: ['instagram', 'youtube'], postType: 'video', scheduleAt: '2026-12-12T18:30', timezone: 'America/Chicago',
    createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-02T12:00:00.000Z', status: 'draft', serverPublicationId: 'native-publication-1', channelResults: [{ channel: 'youtube', status: 'pending' }] };
  const before = structuredClone(legacy), draft = normalizeContentDraft(legacy);
  equal(legacy, before, 'Legacy migration does not mutate or write its input.');
  equal(draft.id, legacy.id); equal(draft.createdAt, Date.parse(legacy.createdAt));
  equal(draft.shared.mediaIds, ['original-31'], 'An exact old asset selection survives outside any visual source-rail limit.');
  equal(draft.shared.thumbnailId, 'cover-27'); equal(draft.shared.scheduledFor, legacy.scheduleAt, 'A legacy wall-clock value is retained without guessing a time-zone conversion.');
  equal(draft.shared.timezone, 'America/Chicago'); equal(draft.shared.caption, legacy.caption);
  equal(resolveContentDraft(draft).targets.map(row => row.network), ['instagram', 'youtube']);
  equal(draft.sourceKey, legacy.sourceKey); equal(draft.platforms, legacy.platforms); equal(draft.serverPublicationId, legacy.serverPublicationId);
  equal(draft.channelResults, legacy.channelResults); check(draft.channelResults !== legacy.channelResults && allFrozen(draft));
  legacy.channelResults[0].status = 'changed-after-migration'; equal(draft.channelResults[0].status, 'pending', 'Later legacy metadata mutation cannot retarget the issued snapshot.');
  equal(normalizeContentDraft({ sourceKey: 'post:metadata-only', platforms: ['facebook'], caption: 'Metadata is not a media file' }).shared.mediaIds, [], 'A post record never becomes a fabricated original-media identifier.');
  equal(normalizeContentDraft(draft), draft, 'Already canonical snapshots normalize without losing identity or overrides.');
  const oldComposer = normalizeContentDraft({ caption: 'Retained singleton composer', updatedAt: 1700000000000 });
  equal(oldComposer.createdAt, 1700000000000); equal(oldComposer.updatedAt, 1700000000000, 'Legacy composer state with only updatedAt remains readable without claiming a new edit.');
  equal(normalizeContentDraft({ id: 'created-only', createdAt: 1700000000000 }).updatedAt, 1700000000000, 'Normalization alone never advances an old draft modification time.');
}
{
  const input = { shared: { caption: 'Shared original', mediaIds: ['shared-video', 'shared-cover'], thumbnailId: 'cover', scheduledFor: '2026-12-12T18:30:00Z', timezone: 'UTC' },
    networks: { instagram: { enabled: true, format: 'reel', caption: 'Instagram edit', mediaIds: ['instagram-video'] },
      facebook: { enabled: true, format: 'video' }, youtube: { enabled: false, format: 'short', caption: 'Retained YouTube edit', mediaIds: ['youtube-original'], title: 'Reviewed YouTube title', madeForKids: false } } };
  const before = structuredClone(input), draft = createContentDraft(input);
  const changed = updateContentDraft(draft, { shared: { caption: 'Changed shared caption', mediaIds: ['new-shared'] } });
  equal(input, before); equal(draft.shared.caption, 'Shared original'); equal(changed.id, draft.id); equal(changed.createdAt, draft.createdAt);
  equal(changed.revision, draft.revision + 1); check(changed.updatedAt > draft.updatedAt);
  equal(target(changed, 'instagram').caption, 'Instagram edit'); equal(target(changed, 'instagram').mediaIds, ['instagram-video']);
  equal(target(changed, 'facebook').caption, 'Changed shared caption'); equal(target(changed, 'facebook').mediaIds, ['new-shared']);
  equal(changed.networks.youtube.caption, 'Retained YouTube edit', 'Disabled-network edits remain in the saved draft.');
  equal(target(changed, 'youtube'), undefined, 'Disabled destinations do not enter resolved targets or quota.');
  const enabled = updateContentDraft(changed, { networks: { youtube: { enabled: true } } });
  equal(target(enabled, 'youtube').caption, 'Retained YouTube edit'); equal(target(enabled, 'youtube').mediaIds, ['youtube-original']); equal(target(enabled, 'youtube').madeForKids, false);
  equal(resolveContentDraft(enabled).issues, [], 'An explicit false audience decision is valid rather than treated as missing.');
  const disabled = updateContentDraft(enabled, { networks: { instagram: { enabled: false } } });
  const restored = updateContentDraft(disabled, { networks: { instagram: { enabled: true } } });
  equal(restored.networks.instagram, enabled.networks.instagram, 'Disabling/re-enabling a network changes no retained content edits.');
  const inherited = updateContentDraft(restored, { networks: { instagram: { caption: undefined, mediaIds: undefined } } });
  equal(target(inherited, 'instagram').caption, 'Changed shared caption'); equal(target(inherited, 'instagram').mediaIds, ['new-shared']);
  equal(Object.hasOwn(inherited.networks.instagram, 'caption'), false); check(allFrozen(inherited));
}
{
  const draft = createContentDraft({ shared: { caption: 'Shared caption', mediaIds: ['shared-original'], thumbnailId: 'shared-thumb', scheduledFor: '2026-12-12T18:30Z' },
    networks: { instagram: { enabled: true, format: 'image', caption: '', mediaIds: [], thumbnailId: '', scheduledFor: '' } } });
  const row = target(draft, 'instagram');
  equal(row.caption, ''); equal(row.mediaIds, []); equal(row.thumbnailId, ''); equal(row.scheduledFor, '', 'Explicitly empty overrides never inherit a shared value.');
  equal(resolveContentDraft(draft).issues.map(row => [row.network, row.field, row.code]), [['instagram', 'mediaIds', 'media_required']]);
  const textDraft = createContentDraft({ networks: { facebook: { enabled: true, format: 'text', caption: '' } } });
  equal(resolveContentDraft(textDraft).issues, [], 'An unscheduled working draft does not require a time or fabricated media.');
  const youtube = createContentDraft({ shared: { mediaIds: ['exact-youtube-upload'] }, networks: { youtube: { enabled: true, format: 'video' } } });
  equal(resolveContentDraft(youtube).issues.map(row => row.code), ['youtube_title_required', 'youtube_audience_required']);
  const titleOnly = updateContentDraft(youtube, { networks: { youtube: { title: 'Reviewed title' } } });
  equal(resolveContentDraft(titleOnly).issues.map(row => row.code), ['youtube_audience_required']);
  const reviewed = updateContentDraft(titleOnly, { networks: { youtube: { madeForKids: true } } }); equal(resolveContentDraft(reviewed).issues, []);
  const noMedia = updateContentDraft(reviewed, { shared: { mediaIds: [] } }); equal(resolveContentDraft(noMedia).issues.map(row => row.code), ['media_required']);
}
{
  const posts = createContentDraft({ shared: { caption: 'One shared post caption' }, networks: { facebook: { enabled: true, format: 'post' }, instagram: { enabled: true, format: 'post' } } });
  equal(target(posts, 'facebook').format, 'post'); equal(target(posts, 'instagram').format, 'post');
  equal(resolveContentDraft(posts).issues.map(row => [row.network, row.code]), [['instagram', 'media_required']], 'A wire post supports text on Facebook while Instagram still requires actual media.');
  equal(resolveContentDraft(updateContentDraft(posts, { networks: { instagram: { mediaIds: ['exact-IG-original'] } } })).issues, []);
  const limits = createContentDraft({ shared: { caption: 'c'.repeat(8000) }, networks: { youtube: { title: 't'.repeat(100), caption: 'n'.repeat(8000) } } });
  equal(limits.shared.caption.length, 8000); equal(limits.networks.youtube.title.length, 100); equal(limits.networks.youtube.caption.length, 8000);
  rejects(() => updateContentDraft(limits, { shared: { caption: 'c'.repeat(8001) } }));
  rejects(() => updateContentDraft(limits, { networks: { youtube: { caption: 'n'.repeat(8001) } } }));
  rejects(() => updateContentDraft(limits, { networks: { youtube: { title: 't'.repeat(101) } } }));
}
{
  const draft = createContentDraft({ shared: { mediaIds: ['third', 'first', 'second'] }, networks: { instagram: { enabled: true }, facebook: { enabled: true }, youtube: { enabled: false }, tiktok: { enabled: true } }, providerQuota: { remaining: 500 } });
  equal(target(draft, 'instagram').mediaIds, ['third', 'first', 'second'], 'Selections preserve the user order.');
  equal(draftQuotaPreview(draft), { scope: 'shared', limit: 20, selectedTargets: 3, remaining: null, usageKnown: false }, 'Selected networks consume the shared allowance; no provider balance is invented.');
  equal(draftQuotaPreview(updateContentDraft(draft, { networks: { tiktok: { enabled: false } } })).selectedTargets, 2);
  check(allFrozen(resolveContentDraft(draft))); check(allFrozen(draftQuotaPreview(draft)));
  const original = { shared: { mediaIds: ['one'] } }, frozen = createContentDraft(original); original.shared.mediaIds.push('two'); equal(frozen.shared.mediaIds, ['one']);
  assert.throws(() => frozen.shared.mediaIds.push('retargeted'), TypeError); checks++;
}
for (const media of [['duplicate', 'duplicate'], Array.from({ length: 11 }, (_, index) => 'media-' + index), ['https://example.invalid/file.mp4'], ['data:image/png;base64,AAAA'], ['blob:synthetic'], ['javascript:alert(1)'], [''], [null], ['with space'], [{ id: 'not-a-plain-id' }]]) rejects(() => createContentDraft({ shared: { mediaIds: media } }));
for (const value of [null, [], 'draft', { schemaVersion: 2 }, { id: 'https://example.invalid/draft' }, { revision: 0 }, { revision: Infinity }, { shared: { mediaIds: null } }, { shared: { caption: null } }, { shared: { timezone: 'Not/A_Timezone' } }, { shared: { scheduledFor: '2026-02-30T12:00Z' } }, { shared: { scheduledFor: '2026-12-01T25:00Z' } }, { networks: null }, { networks: { instagram: null } }, { networks: { linkedin: { enabled: true } } }, { networks: { instagram: { enabled: null } } }, { networks: { instagram: { format: 'unsupported' } } }, { networks: { youtube: { madeForKids: 'false' } } }]) rejects(() => normalizeContentDraft(value));
{
  const draft = createContentDraft({ id: 'stable-local-identity' });
  for (const patch of [{ id: 'other-identity' }, { revision: 17 }, { createdAt: 1 }, { networks: { instagram: null } }, { networks: { unknown: {} } }, { networks: { instagram: { mediaIds: ['one', 'one'] } } }]) rejects(() => updateContentDraft(draft, patch));
  equal(draft.id, 'stable-local-identity'); equal(draft.revision, 1);
  const cycle = {}; cycle.self = cycle; rejects(() => createContentDraft(cycle));
}
const source = readFileSync(new URL('../app/js/content-draft-variants.js', import.meta.url), 'utf8');
check(!/\bfetch\s*\(|localStorage|sessionStorage|indexedDB|document\.|navigator\.|console\./u.test(source), 'The model has no network, browser persistence, DOM, clipboard or logging side effects.');
console.log(JSON.stringify({ ok: true, suite: 'content-draft-variants', checks, pureModel: true, fixtureOnly: true, retainedOverrides: true, additiveLegacyMigration: true, sharedQuotaUsageUnknown: true }));
