/* Actual main functions extracted by TypeScript AST + actual scoped focus and
 * workforce client. All responses are synthetic in-memory streams: no server,
 * user browser, provider, native launcher or private state is involved. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createBusinessWorkflowFocus } from '../app/js/business-workflow-focus.js';
import { createWorkforceClient } from '../app/js/workforce-client.js';

const source = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8');
const ast = ts.createSourceFile('main.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const fn = name => { const n = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name); assert.ok(n, 'Production function exists: ' + name); return n.getText(ast); };
const variable = name => { const n = ast.statements.find(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(ast) === name)); assert.ok(n, name); return n.getText(ast); };
const epochIndex = ast.statements.findIndex(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(ast) === 'commandScopeEpoch'));
assert.ok(ts.isForOfStatement(ast.statements[epochIndex + 1]), 'Actual lifecycle event handler follows the epoch declaration');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), stamp = '2026-12-05T12:00:00.000Z', tenant = 'client-chicagoshots';
const taskId = uuid(1), actionId = uuid(2), receiptId = uuid(3), reference = { taskId, expectedRevision: 3 };
let checks = 0, requests = 0;
const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const equal = (value, expected, message = '') => { assert.deepEqual(plain(value), plain(expected), message); checks++; };
const check = (value, message = '') => { assert.ok(value, message); checks++; };
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const action = () => ({ id: actionId, tenantId: tenant, type: 'task.create', status: 'verified_complete', payload: { title: 'Explicit synthetic task', priority: 'high' }, rationale: 'Explicit user task', policy: { surface: 'internal', reversible: true, requiresApproval: false }, approval: { required: false, status: 'not_required' }, receipt: { id: receiptId, actionId, outcome: 'verified_complete', summary: 'Created and verified task', artifactType: 'task', artifactId: taskId, verifiedAt: stamp, blockedReason: null, remediation: null, createdAt: stamp }, createdAt: stamp, updatedAt: stamp });
const task = () => ({ id: taskId, actionId, title: 'Explicit synthetic task', status: 'open', revision: 3, priority: 'high', dueAt: null, project: null, createdAt: stamp, updatedAt: stamp, origin: 'ordinary', canManage: true, creationReceiptId: receiptId, lastDecision: null, decisionHistory: [] });
const envelope = row => ({ ok: true, tenant_id: tenant, taskLifecycleVersion: 1, canManage: true, document_version: 4, checksum: 'a'.repeat(64), generated_at: stamp, task: row });
const functions = ['captureCommandScope', 'navigateOrdinaryTask', 'openCommandResult', 'focusEnterpriseOrdinaryTask', 'destroyPlannerWorkQueue', 'renderPlannerPage', 'openDecisionTask', 'runCommand', 'decideDecision', 'decideAllDecisions'];

function fixture() {
  const events = new EventTarget(), state = { tenant, token: 'synthetic-current-token', operator: true, switching: false, identity: { database: true, orgId: tenant, orgRole: 'owner', sessionId: 'synthetic-native-session', userId: 'synthetic-owner' }, activePage: 'planner', routes: [], tabs: [], focused: [], plannerOptions: [], destroyed: 0, localFallbacks: 0, messages: [], histories: [], calls: [], controllers: [], timers: [], feedReloads: 0, heartbeatReloads: 0 };
  let fetcher = async path => path.startsWith('/api/workforce/actions/') ? Response.json({ ok: true, tenant_id: tenant, action: action() }) : Response.json(envelope(task()));
  let smart = async () => ({ say: 'Current verified result', nextTask: reference, open: 'content' });
  let context;
  const globals = { console, Event, EventTarget, structuredClone, JSON, Number, window: events,
    ctx: { get session() { return state.identity; } }, session: { token: () => state.token }, currentTenantId: () => state.tenant, isOwnerOperator: () => state.operator,
    get businessSwitchPending() { return state.switching; }, get activePageId() { return state.activePage; },
    createBusinessWorkflowFocus: options => createBusinessWorkflowFocus({ ...options, eventTarget: events }),
    routeWorkspace: route => { state.routes.push(route); vm.runInContext(`ordinaryTaskFocus.routeChanged(${JSON.stringify(route)})`, context); return true; },
    createWorkforceClient: options => { const client = createWorkforceClient({ ...options, eventTarget: events, fetcher: async (path, init) => { requests++; state.calls.push({ path, init }); return fetcher(path, init); } }); state.controllers.push(client); return client; },
    fetch: async (path, init) => { requests++; state.calls.push({ path, init }); return fetcher(path, init); }, renderDecisions() {}, fetchDecisions: async () => { state.feedReloads++; }, fetchWorkforceHeartbeat: async () => { state.heartbeatReloads++; }, renderWorkforceHeartbeat() {},
    renderPlanner: (_body, options) => { state.plannerOptions.push(options); return { destroy: () => state.destroyed++ }; }, mediaOpts: () => ({}), navigateBusinessWorkflow: () => { throw Error('No workflow navigation expected'); }, activatePhantomAiTab: tab => state.tabs.push(tab),
    loadPhantomLoop: () => ({ enabled: false }), companionMode: () => 'off', inferModeFromText: () => 'ask', modeNamedInText: () => null, looksLikeQuestion: () => false, applyCommandExecutionMode: value => value,
    MODES: { ask: { prefix: '' } }, activeMode: 'ask', phantomHasActed: false, briefingTimer: 0, reduceMotion: true,
    renderChips() {}, renderModePose() {}, ghostFlare() {}, stageReact() {}, setCompanionState() {}, startChatProgress: () => () => {},
    speak: value => state.messages.push(value), rememberConversation: value => state.histories.push(value), renderConsole() {}, chatAttachMedia() {}, chatAttachCards() {}, chatAttachSkillChips() {},
    handleSmartCommand: value => smart(value), handleCommand: () => { state.localFallbacks++; return { say: 'Legacy local result', open: 'planner' }; },
    setTimeout: (callback, delay) => { const timer = { callback, delay }; state.timers.push(timer); return timer; }, clearTimeout: timer => { state.timers = state.timers.filter(item => item !== timer); },
  };
  context = vm.createContext(globals);
  // Getters on the VM's global object must remain live when the test changes
  // a role/scope in-place, exactly as imported ctx/session do in production.
  Object.defineProperties(context, { businessSwitchPending: { get: () => state.switching }, activePageId: { get: () => state.activePage } });
  vm.runInContext([variable('commandScopeEpoch'), ast.statements[epochIndex + 1].getText(ast), variable('ordinaryTaskFocus'), `let plannerWorkQueue=null,decisionFeed={open:[{id:${JSON.stringify(uuid(4))}}]},decisionFeedTenant=currentTenantId(),decisionFeedScope=()=>true,decisionBusyId='',decisionBusyScope=null;`, ...functions.map(fn), '\nvar api={captureCommandScope,navigateOrdinaryTask,openCommandResult,focusEnterpriseOrdinaryTask,renderPlannerPage,openDecisionTask,runCommand,decideDecision,decideAllDecisions,focus:ordinaryTaskFocus};'].join('\n'), context);
  return { state, events, api: context.api, client: () => globals.createWorkforceClient({ tenantId: state.tenant, getTenant: () => state.tenant, getToken: () => state.token, getSessionId: () => state.identity?.sessionId || '', getIdentity: () => state.identity, isActive: context.api.captureCommandScope() }), fetcher(value) { fetcher = value; }, smart(value) { smart = value; }, async timers() { while (state.timers.length) await state.timers.shift().callback(); }, destroy() { context.api.focus.destroy(); state.controllers.forEach(client => client.destroy()); } };
}
const decision = { followThrough: { actionId } };
try {
  for (const operator of [true, false]) {
    const f = fixture(); f.state.operator = operator; f.state.activePage = operator ? 'planner' : 'phantomai';
    try {
      check(await f.api.openDecisionTask(decision, f.api.captureCommandScope()), 'An exact verified task-creation receipt opens its current task');
      equal(f.state.calls.map(call => call.path), ['/api/workforce/actions/' + actionId, '/api/workforce/tasks/' + taskId]);
      equal(f.state.routes, [operator ? 'planner' : 'phantomai']);
      equal(f.state.calls.map(call => call.init.method), ['GET', 'GET'], 'Decision navigation never creates, decides, or reads a private original');
      check(f.state.calls.every(call => call.init.cache === 'no-store' && call.init.headers['x-phantomforce-business'] === tenant && call.init.headers['x-phantomforce-session'] === f.state.identity.sessionId));
      if (operator) {
        const body = { isConnected: true }; f.api.renderPlannerPage(body); equal(f.state.plannerOptions[0].initialTaskFocus, reference); check(f.state.plannerOptions[0].isTaskFocusCurrent()); check(f.state.plannerOptions[0].isActive());
        f.api.renderPlannerPage(body); equal(f.state.plannerOptions[1].initialTaskFocus, undefined); equal(f.state.destroyed, 1, 'Planner re-mount consumes the explicit task intent once');
      } else {
        const controller = { focusTask: (ref, options) => f.state.focused.push({ ...ref, current: options.isCurrent() }) };
        f.api.focusEnterpriseOrdinaryTask(controller, 'content'); equal(f.state.focused.length, 0, 'Another queue cannot consume the customer task target'); equal(f.state.tabs, []);
        f.api.focusEnterpriseOrdinaryTask(controller, 'phantomai'); f.api.focusEnterpriseOrdinaryTask(controller, 'phantomai'); equal(f.state.focused, [{ ...reference, current: true }]); equal(f.state.tabs, ['activity'], 'Only the current explicit ticket reveals Activity; normal chat stays default');
      }
    } finally { f.destroy(); }
  }
  for (const [label, change] of [
    ['wrong creation type', (a, t) => { a.type = 'note.create'; }], ['unverified creation', (a, t) => { a.status = 'blocked'; a.receipt.outcome = 'blocked'; }], ['wrong artifact kind', (a, t) => { a.receipt.artifactType = 'note'; }],
    ['sibling action identity', (a, t) => { a.id = uuid(8); a.receipt.actionId = a.id; }], ['sibling returned task', (a, t) => { t.id = uuid(9); }], ['task belongs to another action', (a, t) => { t.actionId = uuid(7); }],
    ['wrong creation receipt', (a, t) => { t.creationReceiptId = uuid(10); }], ['protected intake task', (a, t) => { t.origin = 'hosted_intake'; t.canManage = false; t.intakeFocus = { kind: 'task', taskId, expectedRevision: t.revision }; }], ['unavailable origin', (a, t) => { t.origin = 'unavailable'; t.canManage = false; }],
  ]) {
    const f = fixture(), a = action(), t = task(); change(a, t); f.fetcher(async path => Response.json(path.includes('/actions/') ? { ok: true, tenant_id: tenant, action: a } : envelope(t)));
    try { equal(await f.api.openDecisionTask(decision, f.api.captureCommandScope()), false, label + ' cannot navigate'); equal(f.state.routes, []); check(f.state.controllers.every(client => !client.active()), 'Temporary exact-read clients are always destroyed'); } finally { f.destroy(); }
  }
  const changes = [
    ['tenant', f => { f.state.tenant = 'hot-flash-docs'; }], ['session', f => { f.state.identity.sessionId = 'new-native-login'; }], ['identity', f => { f.state.identity = { ...f.state.identity }; }], ['actor', f => { f.state.identity.userId = 'different-owner'; }],
    ['role', f => { f.state.identity.orgRole = 'member'; }], ['token', f => { f.state.token = 'new-token'; }], ['business switch pending', f => { f.state.switching = true; }],
    ['epoch A-B-A', f => { f.events.dispatchEvent(new Event('pf:business-switch-start')); f.state.tenant = 'hot-flash-docs'; f.state.tenant = tenant; }],
    ['same login event', f => { f.events.dispatchEvent(new Event('pf:session-change')); }], ['pagehide', f => { f.events.dispatchEvent(new Event('pagehide')); }],
  ];
  for (const [label, change] of changes) for (const phase of ['action-headers', 'task-body']) {
    const f = fixture(), held = deferred(); let stream;
    f.fetcher(async path => {
      if (phase === 'action-headers' && path.includes('/actions/')) return held.promise;
      if (phase === 'task-body' && path.includes('/tasks/')) return new Response(new ReadableStream({ start(controller) { stream = controller; } }));
      return Response.json({ ok: true, tenant_id: tenant, action: action() });
    });
    try {
      const current = f.api.captureCommandScope(), pending = f.api.openDecisionTask(decision, current); await flush(); check(phase === 'action-headers' || stream, 'Held response reached ' + phase);
      change(f); if (phase === 'action-headers') held.resolve(Response.json({ ok: true, tenant_id: tenant, action: action() })); else { stream.enqueue(new TextEncoder().encode(JSON.stringify(envelope(task())))); stream.close(); }
      equal(await pending, false, 'Late ' + phase + ' fenced by ' + label); equal(f.state.routes, []); equal(current(), false, 'Captured command scope invalidated by ' + label);
    } finally { f.destroy(); }
  }
  for (const [label, change] of changes.filter(([label]) => !['business switch pending', 'identity'].includes(label))) {
    const f = fixture(); try { check(f.api.navigateOrdinaryTask(reference)); const taken = f.api.focus.take(); check(taken.isCurrent()); change(f); equal(taken.isCurrent(), false, 'Queued mount fenced by ' + label); } finally { f.destroy(); }
  }
  {
    const f = fixture(), controller = { focusTask: () => f.state.focused.push('unexpected') };
    try { f.api.focusEnterpriseOrdinaryTask(controller, 'phantomai'); equal(f.state.tabs, []); check(f.api.navigateOrdinaryTask(reference)); f.state.identity.orgRole = 'member'; f.api.focusEnterpriseOrdinaryTask(controller, 'phantomai'); equal(f.state.tabs, []); equal(f.state.focused, [], 'Stale or absent tickets cannot reveal Activity or focus private work'); } finally { f.destroy(); }
  }
  {
    const f = fixture(); try {
      equal(f.api.navigateOrdinaryTask({ taskId: 'invalid', expectedRevision: 1 }), false); equal(f.api.navigateOrdinaryTask({ taskId, expectedRevision: 0 }), false); equal(f.state.routes, []);
      const current = f.api.captureCommandScope(); check(f.api.openCommandResult({ nextTask: reference, open: 'content' }, current)); equal(f.state.routes, ['planner'], 'Exact durable task focus takes priority over a generic command route');
      equal(f.api.openCommandResult({ nextTask: reference, isTaskFocusCurrent: () => false }, current), false); equal(f.state.routes.length, 1);
      const taken = f.api.focus.take(); f.api.focus.routeChanged('settings'); equal(taken.isCurrent(), false); equal(f.api.focus.take(), null);
    } finally { f.destroy(); }
  }
  for (const route of ['planner', 'phantomai', 'business-overview', 'settings', 'https://evil.example', '__proto__']) {
    const routes = [], focus = createBusinessWorkflowFocus({ eventTarget: new EventTarget(), getScope: () => ({ tenantId: tenant, sessionId: 'current', identity: 'current' }), navigate: value => routes.push(value), route: () => route });
    try { equal(focus.open({ kind: 'task', ...reference }), ['planner', 'phantomai', 'business-overview'].includes(route)); equal(routes.length, ['planner', 'phantomai', 'business-overview'].includes(route) ? 1 : 0); } finally { focus.destroy(); }
  }
  for (const bad of [false, 'task-id', 'action-id', 'receipt-id']) {
    const f = fixture(), created = action(), saved = task();
    if (bad === 'task-id') saved.id = uuid(9);
    if (bad === 'action-id') saved.actionId = uuid(8);
    if (bad === 'receipt-id') saved.creationReceiptId = uuid(7);
    f.fetcher(async (path, init) => Response.json(init.method === 'POST' ? { ok: true, tenant_id: tenant, action: created } : envelope(saved)));
    try {
      const client = f.client(), pending = client.createTask({ title: created.payload.title, priority: 'high' }, 'X'.repeat(43));
      if (bad) { await assert.rejects(pending); checks++; equal(f.state.routes, [], 'An unverified creation cannot mint task focus'); }
      else { const result = await pending; equal(result.task.id, created.receipt.artifactId); equal(result.task.actionId, created.id); equal(result.task.creationReceiptId, created.receipt.id); equal(f.state.calls.map(call => call.init.method), ['POST', 'GET']); equal(JSON.parse(f.state.calls[0].init.body).idempotency_key, 'ordinary-task:' + 'X'.repeat(43)); equal(f.state.routes, [], 'The client proves receipt identity without automatically navigating'); }
    } finally { f.destroy(); }
  }
  for (const bad of [false, 'foreign-decision', 'wrong-decision-id']) {
    const f = fixture(), returned = { id: uuid(4), tenantId: tenant, followThrough: { actionId } };
    if (bad === 'foreign-decision') returned.tenantId = 'hot-flash-docs';
    if (bad === 'wrong-decision-id') returned.id = uuid(8);
    f.fetcher(async path => Response.json(path.startsWith('/phantom-ai/') ? { ok: true, decision: returned } : path.includes('/actions/') ? { ok: true, tenant_id: tenant, action: action() } : envelope(task())));
    try { await f.api.decideDecision(uuid(4), 'approve'); equal(f.state.routes, bad ? [] : ['planner']); equal(f.state.calls.map(call => call.init.method), bad ? ['POST'] : ['POST', 'GET', 'GET']); equal(JSON.parse(f.state.calls[0].init.body), { action: 'approve', tenant_id: tenant }); equal(f.state.feedReloads, bad ? 0 : 1); } finally { f.destroy(); }
  }
  for (const [label, change] of [['valid', () => {}], ['foreign tenant', value => { value.tenant_id = 'hot-flash-docs'; }], ['missing tenant', value => { delete value.tenant_id; }], ['external executed', value => { value.external_actions_executed = true; }], ['missing external proof', value => { delete value.external_actions_executed; }]]) {
    const f = fixture(), value = { ok: true, tenant_id: tenant, external_actions_executed: false, verified_internal_actions: 2 }; change(value); f.fetcher(async () => Response.json(value));
    try { await f.api.decideAllDecisions(); equal(f.state.feedReloads, label === 'valid' ? 1 : 0, 'Batch reload admission: ' + label); equal(f.state.heartbeatReloads, label === 'valid' ? 1 : 0); equal(f.state.calls.length, 1); equal(JSON.parse(f.state.calls[0].init.body), { tenant_id: tenant }); check(f.state.messages.some(text => label === 'valid' ? /2 follow-up task records created/u.test(text) : /could not be confirmed/u.test(text))); equal(f.state.routes, [], 'Batch never guesses an exact task target from an action count'); } finally { f.destroy(); }
  }
  for (const marked of [true, false]) {
    const f = fixture(); f.smart(async () => { throw Object.assign(Error('Synthetic unknown saved result'), { noLocalFallback: marked }); });
    try { f.api.runCommand('Create a task to review the synthetic file'); await f.timers(); equal(f.state.localFallbacks, marked ? 0 : 1, 'A marked durable request failure never dispatches the legacy local task path'); equal(f.state.routes, marked ? [] : ['planner']); if (marked) check(f.state.messages.some(value => /could not be confirmed/u.test(value))); } finally { f.destroy(); }
  }
  for (const [label, change] of changes) {
    const f = fixture(), held = deferred(); f.smart(() => held.promise);
    try { f.api.runCommand('Create a task to review the synthetic file'); f.state.timers.shift().callback(); const pending = f.state.timers.shift().callback(); await flush(); change(f); held.resolve({ say: 'Late task result', nextTask: reference, open: 'planner' }); await pending; await f.timers(); equal(f.state.routes, [], 'Held command route fenced by ' + label); equal(f.state.histories, []); check(!f.state.messages.includes('Late task result')); } finally { f.destroy(); }
  }
  {
    const f = fixture(); try { f.api.runCommand('Create a task to review the synthetic file'); await f.timers(); equal(f.state.routes, ['planner']); equal(f.state.localFallbacks, 0); equal(f.state.histories.length, 1); } finally { f.destroy(); }
  }
  console.log(JSON.stringify({ ok: true, suite: 'ordinary-task-navigation', checks, syntheticRequests: requests, productionFunctions: functions.length, actualFocusAndClient: true, nativeServerStarted: false, providerCalls: 0, limit: 'Command native creation is tested by its owning implementation suite; these checks execute main result handling and navigation.' }));
} finally {}
