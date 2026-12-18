import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Actual nested submitPrompt and task handoff/scope functions. Model/native
// transports, conversation storage and DOM callbacks are synthetic only.
const source = readFileSync(new URL('../app/js/phantomai.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('let phantomMountOptions ='), source.indexOf('function applyQueuedOperatorPrompt'));
const submit = source.slice(source.indexOf('  const submitPrompt = async'), source.indexOf('\n  log.addEventListener', source.indexOf('  const submitPrompt = async')));
const taskId = 'c1111111-1111-4111-8111-111111111111';
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
let checks = 0;
async function test(name, fn) { try { await fn(); checks++; } catch (error) { error.message = `${name}: ${error.message}`; throw error; } }
function fixture() {
  const state = { tenant: 'client-chicagoshots', token: 'synthetic-token', identity: { database: true, sessionId: 'synthetic-session', userId: 'synthetic-user', orgId: 'client-chicagoshots', orgRole: 'owner' } };
  const conversation = { id: 'synthetic-conversation', title: 'New session', messages: [] }, taskState = { tasks: [conversation], activeId: conversation.id };
  const events = new EventTarget(), opened = [], saves = [], memories = [], busy = [], paints = [], transports = [];
  let smart = async () => ({ say: 'Task saved.', nextTask: { taskId, expectedRevision: 2 }, isTaskFocusCurrent: () => true }), localCalls = 0, sequence = 0, integrity = async () => ({});
  const context = vm.createContext({ structuredClone, AbortController, console, Date, Event,
    currentTenantId: () => state.tenant, currentWs: () => state.tenant, ctx: { get session() { return state.identity; } }, session: { token: () => state.token },
    window: { addEventListener: (...args) => events.addEventListener(...args) }, documentInvoiceReviews: new Map(), chatBindings: { clearAttachments() {} }, runningRequest: null, taskState,
    MAX_MESSAGES: 80, MAX_TASKS: 30, NEW_TASK_TITLE: 'New session', CHICAGOSHOTS_TENANT: 'client-chicagoshots', promptSizeError: () => '', setComposerStatus() {}, activeTask: () => conversation,
    uid: prefix => `${prefix}-${++sequence}`, normalizedMessage: value => ({ ...value }), titleFromPrompt: value => value,
    persistTaskState: () => saves.push({ tenant: state.tenant, data: structuredClone(taskState) }), input: { value: '' }, resize() {}, stickToBottom: false,
    paint: () => paints.push(state.tenant), setBusy: value => busy.push(value), composeMessage: value => value, buildPromptIntegrityEnvelope: (...args) => integrity(...args),
    isEngineeringPrompt: () => false, getOperatorHermesRuntimeSelection: () => ({}),
    streamHermesChat: async () => { transports.push('synthetic-stream'); throw new Error('Synthetic model unavailable'); },
    operatorApi: async () => { transports.push('synthetic-model'); throw new Error('Synthetic model unavailable'); },
    handleSmartCommand: (...args) => smart(...args), handleCommand: () => { localCalls++; return { say: 'Synthetic local response' }; },
    cleanText: value => String(value), registerContentAsset: () => { throw new Error('No media in this fixture'); }, backgroundNoteFor: () => '',
    rememberConversation: value => memories.push({ tenant: state.tenant, ...value }), readRepliesAloud: false, setCompanionState() {},
  });
  vm.runInContext(helpers + submit + '\nthis.api={submitPrompt,openPhantomSavedTask,capturePhantomRequestScope};phantomMountOptions={onOpenTask:ref=>__open(ref)};', context, { filename: 'phantomai.js:actual-submitPrompt' });
  context.__open = ref => { opened.push({ ref, tenant: state.tenant }); return true; };
  return { ...context.api, state, taskState, conversation, events, opened, saves, memories, busy, paints, transports,
    setSmart(fn) { smart = fn; }, setIntegrity(fn) { integrity = fn; }, setRemember(fn) { context.rememberConversation = fn; }, get localCalls() { return localCalls; },
    get running() { return context.runningRequest; }, set running(value) { context.runningRequest = value; },
  };
}
await test('actual successful composer saves then opens exact immutable task', async () => {
  const f = fixture(); await f.submitPrompt('Create a task to follow up');
  assert.equal(f.opened.length, 1); assert.deepEqual({ ...f.opened[0].ref }, { taskId, expectedRevision: 2 }); assert.equal(Object.isFrozen(f.opened[0].ref), true);
  assert.equal(f.conversation.messages[0].pending, false); assert.equal(f.conversation.messages[0].say, 'Task saved.'); assert.equal(f.localCalls, 0); assert.equal(f.memories.length, 1); assert.equal(f.busy.at(-1), false); assert.equal(f.running, null); assert.equal(f.saves.at(-1).data.tasks[0].messages[0].say, 'Task saved.');
});
await test('held result never navigates or stores success before native ACK', async () => {
  const f = fixture(), held = deferred(); f.setSmart(() => held.promise); const pending = f.submitPrompt('Create a task'); await flush();
  assert.equal(f.opened.length, 0); assert.equal(f.conversation.messages[0].pending, true); assert.equal(f.memories.length, 0);
  held.resolve({ say: 'Task saved.', nextTask: { taskId, expectedRevision: 4 }, isTaskFocusCurrent: () => true }); await pending; assert.equal(f.opened[0].ref.expectedRevision, 4);
});
for (const field of ['tenant', 'token', 'identity', 'sessionId', 'userId', 'orgId', 'orgRole']) await test(`held result cannot cross original ${field}`, async () => {
  const f = fixture(), held = deferred(); f.setSmart(() => held.promise); const pending = f.submitPrompt('Create a task'); await flush(); const saveCount = f.saves.length, paintCount = f.paints.length;
  if (field === 'identity') f.state.identity = { ...f.state.identity }; else if (['tenant', 'token'].includes(field)) f.state[field] = 'different'; else f.state.identity[field] = 'different';
  held.resolve({ say: 'PRIVATE_OLD_SCOPE_RESULT', nextTask: { taskId, expectedRevision: 2 }, isTaskFocusCurrent: () => true }); await pending;
  assert.equal(f.opened.length, 0); assert.equal(f.memories.length, 0); assert.equal(f.saves.length, saveCount); assert.equal(f.paints.length, paintCount); assert.equal(f.conversation.messages[0].say.includes('PRIVATE_OLD_SCOPE_RESULT'), false);
});
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) await test(`${event} invalidates even unchanged identity`, async () => {
  const f = fixture(), held = deferred(); f.setSmart(() => held.promise); const pending = f.submitPrompt('Create a task'); await flush(); const saves = f.saves.length;
  f.events.dispatchEvent(new Event(event)); held.resolve({ say: 'Stale saved task', nextTask: { taskId, expectedRevision: 2 }, isTaskFocusCurrent: () => true }); await pending;
  assert.equal(f.opened.length, 0); assert.equal(f.memories.length, 0); assert.equal(f.saves.length, saves);
});
await test('scope loss during prompt preparation prevents every transport', async () => {
  const f = fixture(), held = deferred(); f.setIntegrity(() => held.promise); const pending = f.submitPrompt('Create a task'); await flush(); f.state.token = 'new-token'; held.resolve({}); await pending;
  assert.equal(f.transports.length, 0); assert.equal(f.opened.length, 0); assert.equal(f.memories.length, 0);
});
await test('explicit noLocalFallback failure never creates browser task', async () => {
  const f = fixture(); f.setSmart(async () => { throw Object.assign(new Error('Uncertain save'), { noLocalFallback: true }); }); await f.submitPrompt('Create a task');
  assert.equal(f.localCalls, 0); assert.equal(f.opened.length, 0); assert.match(f.conversation.messages[0].say, /could not be confirmed/); assert.doesNotMatch(f.conversation.messages[0].say, /nothing.*changed/i);
});
await test('ordinary fallback behavior is preserved without write barrier', async () => {
  const f = fixture(); f.setSmart(async () => { throw new Error('Synthetic ordinary failure'); }); await f.submitPrompt('Hello'); assert.equal(f.localCalls, 1); assert.equal(f.opened.length, 0);
});
await test('failure after a saved result never claims nothing changed', async () => {
  const f = fixture(); f.setRemember(() => { throw new Error('Synthetic local view failure after ACK'); }); await f.submitPrompt('Create a task');
  assert.match(f.conversation.messages[0].say, /could not confirm the result/); assert.doesNotMatch(f.conversation.messages[0].say, /nothing.*changed/i); assert.equal(f.conversation.messages[0].error, true); assert.equal(f.opened.length, 0);
});
for (const result of [
  { say: 'Normal reply' },
  { say: 'Saved', nextTask: { taskId, expectedRevision: 2 } },
  { say: 'Saved', nextTask: { taskId, expectedRevision: 0 }, isTaskFocusCurrent: () => true },
  { say: 'Saved', nextTask: { taskId: 'not-a-task', expectedRevision: 2 }, isTaskFocusCurrent: () => true },
  { say: 'Saved', nextTask: { taskId, expectedRevision: 2 }, isTaskFocusCurrent: () => false },
]) await test('only verified positive exact task reference can hand off: ' + JSON.stringify(result.nextTask), async () => {
  const f = fixture(); f.setSmart(async () => result); await f.submitPrompt('Synthetic command'); assert.equal(f.opened.length, 0);
});
await test('later request is never cleared or repainted by old result', async () => {
  const f = fixture(), held = deferred(); f.setSmart(() => held.promise); const pending = f.submitPrompt('Create a task'); await flush(); f.running = { id: 'newer-request' }; const saves = f.saves.length;
  held.resolve({ say: 'Old reply', nextTask: { taskId, expectedRevision: 2 }, isTaskFocusCurrent: () => true }); await pending;
  assert.equal(f.running.id, 'newer-request'); assert.equal(f.opened.length, 0); assert.equal(f.saves.length, saves);
});
await test('handoff rejects malformed/throwing guards and callback refusal', () => {
  const f = fixture(), result = { nextTask: { taskId, expectedRevision: 1 }, isTaskFocusCurrent: () => true };
  assert.equal(f.openPhantomSavedTask(result, () => true, () => false), false);
  assert.equal(f.openPhantomSavedTask(result, () => true, () => { throw new Error('Navigation unavailable'); }), false);
  assert.equal(f.openPhantomSavedTask({ ...result, isTaskFocusCurrent: () => { throw new Error('Stale'); } }, () => true, () => true), false);
  assert.equal(f.openPhantomSavedTask({ ...result, isTaskFocusCurrent: () => ({}) }, () => true, () => true), false);
});
assert.match(source, /export function mountPhantomAI\(root, options = \{\}\)/u);
console.log(JSON.stringify({ ok: true, suite: 'phantomai-task-handoff', checks, actualComposerFunction: true, heldScopeResponses: true, syntheticOnly: true, providerCalls: 0 }));
