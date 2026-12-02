import assert from 'node:assert/strict';
import { createBusinessWorkflowFocus } from '../app/js/business-workflow-focus.js';
const reviewActionId = '00000000-0000-4000-8000-000000000001', taskId = '00000000-0000-4000-8000-000000000002';
let checks = 0;
const equal = (value, expected, message) => { assert.deepEqual(value, expected, message); checks++; };
const check = (value, message) => { assert.ok(value, message); checks++; };
function fixture() { const events = new EventTarget(), routes = [], scope = { tenantId: 'hot-flash-docs', sessionId: 'synthetic-current-login', identity: {} }; let allow = true;
  const client = createBusinessWorkflowFocus({ eventTarget: events, getScope: () => scope, navigate: route => { routes.push(route); client.routeChanged(route); return allow; } });
  return { client, scope, events, routes, deny() { allow = false; } }; }
for (const ref of [{ kind: 'review', reviewActionId }, { kind: 'task', taskId, expectedRevision: 7 }]) {
  const f = fixture(); check(f.client.open(ref)); equal(f.routes, ['business-overview']); const target = f.client.take();
  equal(Object.fromEntries(Object.entries(target).filter(([key]) => key !== 'isCurrent')), ref, 'The consumed reference preserves the exact action or task incarnation');
  check(target.isCurrent()); check(Object.isFrozen(target)); equal(f.client.take(), null, 'Each explicit navigation intent is consumed once');
  equal(Object.keys(target).sort(), [...Object.keys(ref), 'isCurrent'].sort(), 'No tenant/login identity or authority is returned to the view');
  f.client.routeChanged('settings'); equal(target.isCurrent(), false); f.client.destroy(); equal(f.client.open(ref), false);
}
for (const bad of [null, {}, [], '__proto__', { kind: 'review', reviewActionId: 'not-an-id' }, { kind: 'review', reviewActionId, tenantId: 'other' },
  { kind: 'review', reviewActionId, taskId }, { kind: 'task', taskId, expectedRevision: 0 }, { kind: 'task', taskId, expectedRevision: 1.5 },
  { kind: 'task', taskId, expectedRevision: '1' }, { kind: 'task', taskId, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { kind: 'send', taskId, expectedRevision: 1 }]) {
  const f = fixture(); equal(f.client.open(bad), false); equal(f.routes.length, 0, 'Invalid locators cannot navigate or invoke an action'); f.client.destroy();
}
for (const mutate of [f => { f.scope.tenantId = 'gridiron-queens'; }, f => { f.scope.sessionId = 'new-login'; }, f => { f.scope.identity = {}; }]) {
  const f = fixture(); f.client.open({ kind: 'review', reviewActionId }); mutate(f); equal(f.client.take(), null, 'Unconsumed review intent cannot cross scope');
  const g = fixture(); g.client.open({ kind: 'task', taskId, expectedRevision: 2 }); const taken = g.client.take(); mutate(g); equal(taken.isCurrent(), false, 'A delayed exact-task mount is fenced by the original scope');
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(); f.client.open({ kind: 'review', reviewActionId }); const taken = f.client.take(); f.events.dispatchEvent(new Event(event)); equal(taken.isCurrent(), false);
  f.client.open({ kind: 'task', taskId, expectedRevision: 2 }); f.events.dispatchEvent(new Event(event)); equal(f.client.take(), null);
}
{
  const f = fixture(), original = { kind: 'task', taskId, expectedRevision: 3 }; f.client.open(original); original.taskId = reviewActionId; original.expectedRevision = 10;
  const taken = f.client.take(); equal([taken.taskId, taken.expectedRevision], [taskId, 3], 'Caller mutation cannot retarget an accepted navigation intent');
  f.client.open({ kind: 'review', reviewActionId }); const next = f.client.take(); equal(taken.isCurrent(), false, 'A later explicit navigation supersedes a slower mount'); check(next.isCurrent());
  f.deny(); equal(f.client.open({ kind: 'task', taskId, expectedRevision: 4 }), false); equal(f.client.take(), null, 'Denied navigation leaves no queued target'); equal(next.isCurrent(), false);
}
console.log(`Business workflow focus: ${checks} exact scoped one-shot navigation checks passed; no requests or mutations.`);
