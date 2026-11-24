import assert from 'node:assert/strict';
import { createPublishAttemptController } from '../app/js/social-publish-attempt.js';

let tenant = 'business-a', failWrites = false;
const storage = new Map();
const options = { tenantId: () => tenant,
  getItem: key => storage.get(`${tenant}:${key}`) || null,
  setItem: (key, value) => { if (!failWrites) storage.set(`${tenant}:${key}`, value); },
  removeItem: key => storage.delete(`${tenant}:${key}`),
};
const draft = { id: 'intent-1', platforms: ['facebook'], caption: 'Reviewed caption', postType: 'text', sourceKey: '', thumbnailKey: '', scheduledFor: '2026-12-01T12:00:00.000Z' };
const media = async () => ({ serverSourceAssetId: '', serverThumbnailAssetId: '' });
const records = new Map(), createIds = [];
let approvals = 0;
const unknownThenReadExisting = async frozen => {
  createIds.push(frozen.id);
  if (records.has(frozen.id)) return { ok: true, publication: records.get(frozen.id), already_claimed: true };
  approvals++;
  records.set(frozen.id, { id: 'publication-1', status: 'publishing', dispatchClaimId: 'claim-1', channelResults: [{ status: 'submitted' }] });
  throw new TypeError('Approval response disconnected after provider dispatch');
};
let controller = createPublishAttemptController(options);
await assert.rejects(controller.execute(draft, false, media, unknownThenReadExisting), /disconnected/);
assert.equal(controller.current().state, 'uncertain');
await assert.rejects(controller.execute({ ...draft, id: 'new-random-id', caption: 'Edited caption' }, false, media, unknownThenReadExisting), /edited caption has been kept/);
await assert.rejects(controller.execute({ ...draft, id: 'new-media-id', sourceRevision: 'changed-original' }, false, media, unknownThenReadExisting), /earlier attempt may already have posted/);
await assert.rejects(controller.execute({ ...draft, id: 'new-thumbnail-id', thumbnailRevision: 'changed-thumbnail' }, false, media, unknownThenReadExisting), /earlier attempt may already have posted/);
await assert.rejects(controller.execute(draft, true, media, unknownThenReadExisting), /earlier attempt may already have posted/);
assert.equal(approvals, 1, 'Editing an unresolved composer must not create another publication.');
controller = createPublishAttemptController(options); // Reload, same workspace storage.
const retried = await controller.execute({ ...draft, id: 'random-after-reload' }, false, media, unknownThenReadExisting);
assert.equal(retried.draft.id, 'intent-1');
assert.deepEqual(createIds, ['intent-1', 'intent-1']);
assert.equal(approvals, 1, 'An existing dispatch claim must stop any second approval.');
await assert.rejects(controller.execute(draft, false, media, unknownThenReadExisting), /already has an approved schedule or submission/);
assert.equal(approvals, 1);

controller.clear(); // The product calls this only after explicit New post review.
let release;
const held = controller.execute({ ...draft, id: 'intent-2' }, false, media, () => new Promise(resolve => { release = resolve; }));
await assert.rejects(controller.execute({ ...draft, id: 'double-click-id' }, false, media, unknownThenReadExisting), /already being checked/);
await new Promise(resolve => setImmediate(resolve));
release({ publication: { id: 'publication-2', status: 'published', dispatchClaimId: 'claim-2' } });
await held;
assert.equal(controller.current().draft.id, 'intent-2');

tenant = 'business-b'; failWrites = true;
let externalCalls = 0;
await assert.rejects(controller.execute(draft, false, media, async () => { externalCalls++; }), /could not save/);
assert.equal(externalCalls, 0, 'A swallowed browser storage failure must block approval HTTP.');
failWrites = false;
await assert.rejects(controller.execute(draft, true, async () => { throw new Error('Original media missing'); }, async () => { externalCalls++; }), /Original media missing/);
assert.equal(controller.current().state, 'rejected');
assert.equal(externalCalls, 0);
await controller.execute({ ...draft, id: 'fixed-local-preflight', caption: 'Corrected before any approval' }, false, media,
  async frozen => ({ publication: { id: frozen.id, status: 'published', dispatchClaimId: 'claim-fixed' } }));
assert.equal(controller.current().draft.id, 'fixed-local-preflight', 'A proven local preflight rejection may accept a corrected payload.');
tenant = 'business-a';
assert.equal(controller.current().draft.id, 'intent-2', 'Attempts are isolated by business.');
tenant = 'business-photo';
const photo = { ...draft, id: 'photo-intent', sourceKey: 'asset:original-photo', sourceRevision: 'edited-2', thumbnailKey: 'asset:thumbnail', thumbnailRevision: 'thumbnail-3', thumbnailUrl: `data:image/jpeg;base64,${'A'.repeat(6 * 1024 * 1024)}` };
let largestWrite = 0;
const photoController = createPublishAttemptController({ ...options, setItem: (key, value) => { largestWrite = Math.max(largestWrite, value.length); assert.ok(value.length < 20_000, 'The attempt journal must not duplicate inline photo bytes.'); options.setItem(key, value); } });
await photoController.execute(photo, false, async () => ({ serverSourceAssetId: 'private-original' }), async () => ({ publication: { id: 'photo-publication', status: 'published', dispatchClaimId: 'photo-claim' } }));
assert.ok(largestWrite < 20_000);
assert.equal(photoController.current().draft.thumbnailUrl, '');
assert.equal(photoController.current().draft.sourceRevision, 'edited-2');
assert.equal(photoController.current().draft.thumbnailRevision, 'thumbnail-3');
assert.equal(photoController.current().draft.serverSourceAssetId, 'private-original');
console.log(JSON.stringify({ ok: true, suite: 'social-publish-attempt', stableRetryIdentity: true, frozenPayload: true, reloadRecovery: true, doubleClickGuard: true, storageFailureGate: true, tenantIsolation: true }));
