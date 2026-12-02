import assert from 'node:assert/strict';
import { workflowActivityTrend } from '../app/js/workflow-activity.js';
import { parseIntakeWorkflowActivity } from '../app/js/intake-workflow-client.js';

const tenant = 'synthetic-workflow-activity', generatedAt = '2026-12-02T12:00:00.000Z';
const events = () => ({ tasksCreated: 0, reviewsApproved: 0, reviewsRejected: 0, handledEvents: 0, reopenedEvents: 0 });
const value = { ok: true, tenant_id: tenant, schemaVersion: 1, taskLifecycleVersion: 1, canManage: false, generatedAt,
  period: { days: 7, startAt: '2026-11-26T00:00:00.000Z', endAt: generatedAt, timezone: 'UTC' }, coverage: { state: 'complete', undatedReviews: 0, undatedHandledTasks: 0 },
  totals: { allTime: { tasksCreated: 3, reviewsApproved: 1, reviewsRejected: 1, handledEvents: 2, reopenedEvents: 1 }, period: { tasksCreated: 0, reviewsApproved: 1, reviewsRejected: 1, handledEvents: 2, reopenedEvents: 1 }, current: { openTasks: 2, handledTasks: 1, pendingReviews: 1 } },
  dateBuckets: Array.from({ length: 7 }, (_, index) => ({ date: new Date(Date.parse('2026-11-26T00:00:00Z') + index * 86400000).toISOString().slice(0, 10), ...events() })), externalSend: false };
Object.assign(value.dateBuckets[4], { reviewsApproved: 1, handledEvents: 1 }); Object.assign(value.dateBuckets[6], { reviewsRejected: 1, handledEvents: 1, reopenedEvents: 1 });
let checks = 0;
const check = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const parsed = parseIntakeWorkflowActivity(value, tenant, 7), original = JSON.stringify(parsed);
const trend = workflowActivityTrend(parsed);
check(trend.points.map(row => row.date), value.dateBuckets.map(row => row.date), 'Only exact supplied UTC dates become points');
check(trend.points.map(row => row.value), [0, 0, 0, 0, 1, 0, 1], 'Repeated recorded handles stay on their actual dates');
check(trend.periodTotal, 2, 'The displayed period counts actual handle events');
check(parsed.totals.current.handledTasks, 1, 'Current handled task count remains independent from handle events');
check(parsed.totals.current.openTasks, 2, 'Review outcomes do not close tasks');
check(workflowActivityTrend(parsed, 'tasksCreated').points.map(row => row.value), [0, 0, 0, 0, 0, 0, 0], 'Older task creation is not expanded into fabricated recent history');
check(workflowActivityTrend(parsed, 'reviewsApproved').points.map(row => row.value), [0, 0, 0, 0, 1, 0, 0], 'Review approvals use the issued decision-date series');
check(workflowActivityTrend(parsed, 'reviewsRejected').points.map(row => row.value), [0, 0, 0, 0, 0, 0, 1], 'Rejected reviews remain a distinct metric');
check(workflowActivityTrend(parsed, 'reopenedEvents').periodTotal, 1, 'Reopens remain distinct from current state');
check(workflowActivityTrend(parsed, 'tasksCreated').max, 1, 'A verified zero series has a finite chart scale');
const partial = structuredClone(value); partial.coverage = { state: 'partial', undatedReviews: 1, undatedHandledTasks: 1 }; partial.totals.period.reviewsApproved = 0; partial.dateBuckets[4].reviewsApproved = 0;
check(workflowActivityTrend(parseIntakeWorkflowActivity(partial, tenant, 7), 'reviewsApproved').points.map(row => row.value), [0, 0, 0, 0, 0, 0, 0], 'Undated legacy approvals never receive an invented chart date');
check(JSON.stringify(parsed), original, 'Trend selection cannot mutate the verified shared snapshot');
for (const missing of [null, undefined, {}, { totals: {} }]) { assert.throws(() => workflowActivityTrend(missing)); checks++; }
assert.throws(() => workflowActivityTrend(parsed, 'emailsDelivered')); checks++;
console.log(`Workflow activity model: ${checks} exact UTC/event/state checks passed; synthetic observations only.`);
