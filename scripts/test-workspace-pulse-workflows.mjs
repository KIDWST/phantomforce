import assert from 'node:assert/strict';
import { summarizeWorkspacePulse } from '../app/js/workspace-pulse-state.js';
import { summarizeChannels } from '../app/js/channel-readiness-state.js';
import { createChannelMetadataFixtures, CHANNEL_METADATA_DEFAULTS } from './fixtures/channel-readiness-metadata.mjs';

const now = CHANNEL_METADATA_DEFAULTS.now, before = new Date(now - 3600_000).toISOString(), after = new Date(now + 60_000).toISOString(), reviewId = '00000000-0000-4000-8000-000000000001', taskId = '00000000-0000-4000-8000-000000000002';
let checks = 0;
const check = (condition, label) => { assert.ok(condition, label); checks++; };
const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const row = (extra = {}) => ({ reviewActionId: reviewId, taskId, state: 'pending_review', createdAt: before, taskStatus: 'open', taskRevision: 3, reviewedAt: null, outcomeAt: null, taskHandledAt: null,
  privateName: 'DO NOT RETAIN PRIVATE NAME', message: 'DO NOT RETAIN PRIVATE BODY', formId: 'DO NOT RETAIN FORM', ...extra });
const metadata = (extra = {}) => ({ canManage: true, taskLifecycleVersion: 1, counters: { pendingReviews: 1, openTasks: 1, handledTasks: 0 }, runs: [row()], ...extra });
const workflow = value => ({ state: 'ready', value });
const site = { state: 'ready', value: { canManage: true, installations: [{ enabled: true, currentPublicLastReceivedAt: before }] } };
const channels = () => { const result = structuredClone(summarizeChannels(createChannelMetadataFixtures('manager_empty'), { tenantId: CHANNEL_METADATA_DEFAULTS.tenantId, now })); return { ...result, providers: result.providers.map(row => ({ ...row, load: { state: 'ready' } })), checkedAt: before }; };
const run = (value, extra = {}) => summarizeWorkspacePulse({ channels: channels(), website: site, workflows: workflow(value), intentChannels: [{ id: 'email' }], now, ...extra });

let result = run(metadata());
equal(result.next.id, 'intake-review', 'Actual pending work precedes otherwise available provider setup');
equal(result.next.action, { kind: 'workflow', focus: { kind: 'review', reviewActionId: reviewId } }, 'The next move carries only the exact visible review locator');
equal([result.workflows.pendingReviewCount, result.workflows.openTaskCount, result.workflows.handledTaskCount], [1, 1, 0]);
check(!JSON.stringify(result).includes('DO NOT RETAIN'), 'No private identity, body or form source leaks into the daily projection');
check(Object.isFrozen(result.next.action.focus) && Object.isFrozen(result.workflows), 'The navigation target and safe aggregate are immutable');
result = run(metadata({ runs: [row({ taskStatus: 'done', taskRevision: 4, taskHandledAt: before })], counters: { pendingReviews: 1, openTasks: 0, handledTasks: 1 } }));
equal(result.next.id, 'intake-review', 'A task handled manually never waives its separate pending review');
result = run(metadata({ runs: [row({ state: 'approved', reviewedAt: before, outcomeAt: before })], counters: { pendingReviews: 0, openTasks: 1, handledTasks: 0 } }));
equal(result.next.action, { kind: 'workflow', focus: { kind: 'task', taskId, expectedRevision: 3 } }, 'A reviewed but unfinished task remains the exact next action');
equal(result.workflows.lastReviewAt, before);
result = run(metadata({ runs: [row({ state: 'rejected' })], counters: { pendingReviews: 0, openTasks: 1, handledTasks: 0 } }));
equal(result.next.id, 'intake-followup', 'A declined review does not fabricate task completion');
result = run(metadata({ runs: [row({ state: 'approved', taskStatus: 'done', taskHandledAt: before, reviewedAt: before })], counters: { pendingReviews: 0, openTasks: 0, handledTasks: 1 } }));
check(result.next.id !== 'intake-review' && result.next.id !== 'intake-followup', 'Completed independent states do not manufacture open work');
equal(result.workflows.lastHandledAt, before);
result = run(metadata({ canManage: false, runs: [], counters: { pendingReviews: 2, openTasks: 4, handledTasks: 1 } }));
equal(result.next.action, { kind: 'workflow' }, 'A member aggregate never invents a private exact-action target');
equal([result.workflows.pendingReviewCount, result.workflows.openTaskCount], [2, 4], 'Explicit safe member counts remain usable without private rows');
result = run(metadata({ canManage: false, runs: [], counters: { pendingReviews: 0 } }));
equal([result.workflows.openTaskCount, result.workflows.handledTaskCount], [null, null], 'Legacy redacted rows do not become zero canonical tasks');
check(result.workflows.label !== 'No pending internal work', 'An unknown task count cannot claim the queue is empty');
result = run(metadata({ counters: { pendingReviews: null, openTasks: null, handledTasks: null } }));
equal(result.next.action.focus, { kind: 'review', reviewActionId: reviewId }, 'A known exact pending review stays actionable beside unknown aggregate counts');
equal(result.workflows.pendingReviewCount, null, 'Known individual work does not fabricate an aggregate total');
result = run(metadata({ counters: { pendingReviews: 0, openTasks: null }, runs: [row({ state: 'approved' })] }));
equal(result.next.action.focus, { kind: 'task', taskId, expectedRevision: 3 }, 'Known exact open task remains useful with unknown total coverage');
result = run(metadata({ taskLifecycleVersion: undefined, counters: { pendingReviews: 0 }, runs: [row({ state: 'approved' })] }));
check(!result.next.action.focus, 'Unversioned legacy fields cannot silently grant canonical task controls');
result = run(metadata({ runs: [row({ reviewedAt: after, taskHandledAt: after, taskStatus: 'done' })] }));
equal([result.workflows.lastReviewAt, result.workflows.lastHandledAt], [null, null], 'Future timestamps cannot create activity evidence');
const older = { ...row(), reviewActionId: '00000000-0000-4000-8000-000000000003', taskId: '00000000-0000-4000-8000-000000000004', createdAt: new Date(now - 7200_000).toISOString() };
equal(run(metadata({ runs: [row(), older], counters: { pendingReviews: 2, openTasks: 2, handledTasks: 0 } })).next.action.focus.reviewActionId, older.reviewActionId, 'The oldest valid pending review is chosen deterministically');
for (const state of ['unchecked', 'loading', 'error', 'unsupported']) {
  const rows = channels(), gmail = rows.providers.find(value => value.id === 'gmail'); gmail.load.state = 'ready'; gmail.counts.savedVisible = 1; gmail.counts.readableVisible = 1; gmail.lastSuccessfulSyncAt = before; gmail.operations = { email: { readReadyVisible: 1, lastSuccessfulSyncAt: before } };
  result = summarizeWorkspacePulse({ channels: rows, website: site, workflows: { state }, intentChannels: [{ id: 'email' }], now });
  equal(result.workflows.pendingReviewCount, null, state + ': workflow counts remain unknown');
  equal(result.next.id, 'inbox', state + ': workflow uncertainty does not suppress independently known incoming coverage');
}
{
  const unsupported = run(metadata(), { workflows: { state: 'unsupported', value: metadata() } });
  const noWorkflow = run(metadata(), { workflows: null });
  equal(unsupported.workflows.state, 'unsupported', 'The retired-workspace marker remains explicit instead of claiming a checked empty queue');
  equal([unsupported.workflows.pendingReviewCount, unsupported.workflows.openTaskCount, unsupported.workflows.handledTaskCount], [null, null, null], 'Unsupported input ignores otherwise actionable workflow data');
  equal(unsupported.next, noWorkflow.next, 'Unsupported workflows leave other source recommendations unchanged');
  equal([unsupported.channels, unsupported.website], [noWorkflow.channels, noWorkflow.website], 'Provider and website projections are independent of workflow support');
}
for (const broken of [metadata({ counters: { pendingReviews: -1 } }), metadata({ runs: [row(), row()] }), metadata({ runs: [row(), row({ reviewActionId: '00000000-0000-4000-8000-000000000003' })] }), metadata({ runs: [row({ reviewActionId: 'forged' })] })]) {
  result = run(broken); equal(result.workflows.state, 'error'); equal(result.workflows.pendingReviewCount, null, 'Corrupt metadata cannot establish activity'); check(result.next.action.kind !== 'workflow');
}
console.log(`Workspace pulse internal work: ${checks} current-evidence/navigation-only checks passed; no requests or mutations.`);
