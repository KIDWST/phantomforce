import assert from 'node:assert/strict';
import { gmailMailboxSetupState } from '../app/js/gmail-mailbox-setup-state.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createBusinessConnectionFocus, focusBusinessConnection } from '../app/js/business-connection-focus.js';
import { createBusinessWorkflowFocus } from '../app/js/business-workflow-focus.js';

// Public provider names and synthetic sessions only. No browser or real requests.
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const check = (value, message) => { assert.ok(value, message); checks++; };
function navigation() {
  const events = new EventTarget(), routes = [], identity = {}, context = { tenantId: 'client-chicagoshots', sessionId: 'synthetic-login', identity };
  let permitted = true;
  const client = createBusinessConnectionFocus({ getScope: () => context, eventTarget: events, navigate: route => { routes.push(route); client.routeChanged(route); return permitted; } });
  return { client, context, events, routes, deny() { permitted = false; } };
}
{
  const f = navigation();
  for (const provider of ['youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest']) {
    check(f.client.open(provider)); equal(f.routes.at(-1), 'business-social'); const target = f.client.take('social');
    equal(target.provider, provider); check(target.isCurrent()); equal(f.client.take('social'), null, 'Each explicit navigation intent is consumed once');
    equal(Object.keys(target).sort(), ['isCurrent', 'provider'], 'No session or tenant identity leaks into renderer focus options');
  }
  f.client.open('gmail'); equal(f.routes.at(-1), 'settings'); equal(f.client.take('social'), null); equal(f.client.take('gmail').provider, 'gmail');
  f.client.open('website'); equal(f.routes.at(-1), 'business-channels'); equal(f.client.take('social'), null); equal(f.client.take('gmail'), null);
  const website = f.client.take('website'); equal(website.provider, 'website'); check(website.isCurrent()); equal(f.client.take('website'), null);
  f.client.open('intake'); equal(f.routes.at(-1), 'business-channels'); equal(f.client.take('website'), null); equal(f.client.take('social'), null); equal(f.client.take('gmail'), null);
  const intake = f.client.take('intake'); equal(intake.provider, 'intake'); check(intake.isCurrent()); equal(f.client.take('intake'), null, 'Intake setup focus is an explicit one-shot handoff');
  const calls = f.routes.length; for (const value of ['__proto__', 'google', 'https://example.com', '', null, {}]) equal(f.client.open(value), false);
  equal(f.routes.length, calls, 'Unknown targets cannot navigate or start authorization');
  f.client.destroy(); equal(f.client.open('instagram'), false);
}
for (const mutate of [f => { f.context.tenantId = 'hot-flash-docs'; }, f => { f.context.sessionId = 'another-login'; }, f => { f.context.identity = {}; }]) {
  const f = navigation(); f.client.open('instagram'); mutate(f); equal(f.client.take('social'), null, 'An unconsumed focus cannot cross workspace/login/identity');
  const g = navigation(); g.client.open('youtube'); const target = g.client.take('social'); mutate(g); equal(target.isCurrent(), false, 'Already-consumed async render tickets are fenced too');
  const intake = navigation(); intake.client.open('intake'); const intakeTarget = intake.client.take('intake'); mutate(intake); equal(intakeTarget.isCurrent(), false, 'A delayed intake focus cannot cross workspace/login/identity');
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = navigation(); f.client.open('instagram'); const target = f.client.take('social'); f.events.dispatchEvent(new Event(event));
  equal(target.isCurrent(), false); equal(f.client.take('social'), null);
  const intake = navigation(); intake.client.open('intake'); const intakeTarget = intake.client.take('intake'); intake.events.dispatchEvent(new Event(event)); equal(intakeTarget.isCurrent(), false, 'Intake scope ticket expires on ' + event);
}
{
  const f = navigation(); f.client.open('instagram'); const first = f.client.take('social'); f.client.open('youtube'); const second = f.client.take('social');
  equal(first.isCurrent(), false, 'A slower old import cannot focus after a newer navigation'); check(second.isCurrent());
  f.client.routeChanged('settings'); equal(second.isCurrent(), false, 'Navigating elsewhere invalidates delayed focus');
  f.deny(); equal(f.client.open('gmail'), false); equal(f.client.take('gmail'), null, 'Permission-denied routes leave no queued focus');
}
{
  let focuses = 0, scrolls = 0; const attributes = new Map(), target = { isConnected: true, setAttribute: (key, value) => attributes.set(key, value), focus(options) { equal(options, { preventScroll: true }); focuses++; }, scrollIntoView(options) { equal(options, { block: 'start', behavior: 'auto' }); scrolls++; } };
  equal(focusBusinessConnection(target, { isCurrent: () => false }), false); equal(focuses, 0);
  equal(focusBusinessConnection(target), true); equal(attributes.get('tabindex'), '-1'); equal(focuses, 1); equal(scrolls, 1);
  focusBusinessConnection(target, { scroll: false }); equal(scrolls, 1, 'Metadata rerenders restore focus without another page jump');
  target.isConnected = false; equal(focusBusinessConnection(target), false); equal(focuses, 2);
}

class Node {
  constructor(document, provider = '') { this.document = document; this.provider = provider; this.isConnected = true; this.attributes = new Map(); this.events = new Map(); this.focuses = 0; this.scrolls = 0; this.childElementCount = 1; }
  addEventListener(name, handler) { this.events.set(name, handler); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() { this.document.activeElement = this; this.focuses++; }
  scrollIntoView() { this.scrolls++; }
  replaceWith(node) { this.root.cards.set(this.provider, node); node.root = this.root; node.isConnected = true; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  replaceChildren() { this.innerHTML = ''; }
}
class SocialRoot extends Node {
  constructor(document) { super(document); this.cards = new Map(); this.refresh = new Node(document); }
  set innerHTML(html) {
    for (const node of this.cards.values()) { node.isConnected = false; if (this.document.activeElement === node) this.document.activeElement = this.document.body; }
    this.cards = new Map(); this.html = html;
    for (const [, provider] of html.matchAll(/<article\b[^>]*data-social-card="([^"]+)"/g)) { const node = new Node(this.document, provider); node.root = this; this.cards.set(provider, node); }
  }
  querySelector(selector) {
    if (selector === '[data-social-refresh]') return this.refresh;
    const native = { '[data-native-youtube-settings]': 'youtube', '[data-native-facebook-settings]': 'facebook', '[data-native-instagram-settings]': 'instagram' };
    const provider = native[selector] || selector.match(/^\[data-social-card="([^"]+)"\]$/)?.[1];
    return this.cards.get(provider) || null;
  }
}
const stripImports = text => text.replace(/^import .*;\r?\n/gm, '').replace(/export function /g, 'function ');
async function socialFixture(provider, { current = true, userMoves = false } = {}) {
  const document = { body: {}, activeElement: null }, root = new SocialRoot(document), window = new EventTarget(); document.activeElement = document.body;
  const calls = [], actions = [], tenant = 'client-chicagoshots'; let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const context = {
    document, window, focusBusinessConnection, currentTenantId: () => tenant,
    accessSession: { token: () => 'synthetic-token', get: () => ({ sessionId: 'synthetic-session', userId: 'synthetic-user' }) },
    loadSocialAccounts: () => ['youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest'].map(id => ({ id, name: id, color: '#ffffff' })), saveSocialAccounts() { actions.push('save'); },
    socialConnectorsFromResponse: () => [], GENERIC_SOCIAL_CHANGED_EVENT: 'pf:social-connection-change',
    createGenericSocialOAuthClient: () => ({ destroy() {} }), createGenericSocialPopupFlow: () => ({ destroy() {}, connect() { actions.push('oauth'); }, check() { actions.push('check'); } }),
    createMetricoolAnalyticsClient: options => ({ active: options.isActive, async load() { return { connection: { state: 'disconnected', selectedBrand: null }, reports: [] }; }, destroy() {} }),
    renderYouTubeWorkspaceSettings: () => ({ refresh() {}, destroy() {} }), renderFacebookPagesSettings: () => ({ refresh() {}, destroy() {} }), renderInstagramSettings: () => ({ refresh() {}, destroy() {} }),
    openGmailProviderSetup() { actions.push('dialog'); }, openMetaProviderSetup() { actions.push('dialog'); },
    fetch: async (url, options) => { calls.push({ url, options }); await response; return { ok: true, json: async () => ({ ok: true, tenant_id: tenant, can_manage_accounts: true }) }; },
    AbortController, setTimeout, clearTimeout, console,
  };
  vm.runInNewContext(stripImports(readFileSync(new URL('../app/js/social-settings.js', import.meta.url), 'utf8')) + '\nglobalThis.render = renderSocialSettings;', context);
  const controller = context.render(root, { standalone: true, selectedProvider: provider, isConnectionFocusCurrent: () => current });
  const first = root.cards.get(provider); const before = document.activeElement;
  const other = new Node(document); if (userMoves) other.focus();
  finish(); for (let i = 0; i < 10; i++) await Promise.resolve();
  return { root, document, controller, calls, actions, first, before, other };
}
for (const provider of ['youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest']) {
  const f = await socialFixture(provider);
  equal(f.before.provider, provider, 'Actual Social renderer initially focuses the selected provider: ' + provider);
  equal(f.document.activeElement, f.root.cards.get(provider), 'The selected card retains focus through metadata hydration');
  equal(f.actions, [], 'Navigation cannot start OAuth, sync, save or provider setup'); equal(f.calls.length, 1); check(f.calls[0].url.startsWith('/phantom-ai/ops/social-analytics/status?'));
  f.controller.destroy();
}
{
  const stale = await socialFixture('instagram', { current: false }); equal(stale.document.activeElement, stale.document.body); equal(stale.actions, []); stale.controller.destroy();
  const moved = await socialFixture('tiktok', { userMoves: true }); equal(moved.document.activeElement, moved.other, 'A late status response cannot steal focus after the person moves on'); moved.controller.destroy();
}
{
  const document = { activeElement: null }, root = new Node(document); let html = '', loads = 0, actions = 0;
  Object.defineProperty(root, 'innerHTML', { get: () => html, set: value => { html = value; } });
  const context = { document, focusBusinessConnection, gmailMailboxSetupState, esc: value => String(value ?? ''),
    createGmailMailboxClient: options => ({ active: () => options.isActive(), async load() { loads++; return { mailboxes: [], clients: [], canManage: true, readiness: { state: 'configuration_required', canConnect: false } }; }, destroy() {} }),
    createGmailPopupFlow: () => ({ destroy() {}, connect() { actions++; } }),
  };
  vm.runInNewContext(stripImports(readFileSync(new URL('../app/js/gmail-mailbox-settings.js', import.meta.url), 'utf8')) + '\nglobalThis.render = renderGmailMailboxSettings;', context);
  const controller = context.render(root, { selectedProvider: 'gmail', isConnectionFocusCurrent: () => true, getTenant: () => 'hot-flash-docs' });
  for (let i = 0; i < 6; i++) await Promise.resolve();
  equal(document.activeElement, root); equal(root.getAttribute('aria-label'), 'Workspace Gmail inbox'); equal(root.focuses, 1, 'Gmail focuses its stable region once, after content has mounted');
  equal(loads, 1); equal(actions, 0); check(html.includes('Gmail inbox')); controller.destroy();
}
{
  // Execute the actual main render handoff with only its shell dependencies
  // replaced; deferred imports/stylesheet failures never run the application.
  const main = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8');
  const scopeStart = main.indexOf('const businessConnectionFocus = createBusinessConnectionFocus('), scopeEnd = main.indexOf('window.addEventListener("pf:open-custom-records"', scopeStart);
  const renderStart = main.indexOf('function renderActiveBusinessWorkspace('), renderEnd = main.indexOf('\nconst CUSTOM =', renderStart);
  const settingsStart = main.indexOf('settings: { title: "Business Manager Settings"'), settingsBody = main.indexOf('render: (body) => {', settingsStart) + 'render: (body) => {'.length, settingsEnd = main.indexOf('\n  } },', settingsBody);
  check(scopeStart > 0 && scopeEnd > scopeStart && renderEnd > renderStart && settingsEnd > settingsBody, 'Actual main handoff boundaries remain available');
  check(/"business-overview":\s*\["\/app\/workspace-pulse\.css\?v=/.test(main), 'Overview has its own lazy stylesheet bundle');
  const window = new EventTarget(), routes = [], hubs = [], settings = [], socials = [], styleCalls = [], imports = [], storageRemovals = [], storageWrites = [];
  const ctx = { session: { sessionId: 'synthetic-login', userId: 'synthetic-user' } }; let tenant = 'client-chicagoshots', token = 'synthetic-token', rejectStyle, workflowFocus;
  const style = new Promise((resolve, reject) => { rejectStyle = reject; });
  const context = { ctx, window, businessSwitchPending: false, COMMERCE_SECTIONS: new Set(), currentTenantId: () => tenant, currentWs: () => tenant,
    createBusinessConnectionFocus: options => createBusinessConnectionFocus({ ...options, eventTarget: window }), routeWorkspace: route => { routes.push(route); return true; },
    createBusinessWorkflowFocus: options => { const helper = createBusinessWorkflowFocus({ ...options, eventTarget: window }); if (!options.route) workflowFocus = helper; return helper; }, session: { token: () => token },
    sessionStorage: { removeItem: key => storageRemovals.push(key) }, activeBusinessProfile: () => ({ id: 'client-chicagoshots' }),
    workspaceStorageSetItem: (key, value) => storageWrites.push([key, value]),
    ensureWorkspaceStyles: name => { styleCalls.push(name); return name === 'business-overview' ? style : Promise.resolve(); },
    renderBusinessHub: (body, options) => { hubs.push(options); return { synchronousHub: true }; },
    renderOperatorSettings: (body, options) => { settings.push(options); }, mediaOpts: () => ({ isOwnerOperator: false }),
    loadSocialModule: () => new Promise(resolve => imports.push(resolve)), queuePhantomAiPrompt() {},
  };
  const renderSource = main.slice(renderStart, renderEnd).replace(/import\("\.\/social-settings\.js\?v=[^"]+"\)/, 'loadSocialModule()');
  vm.runInNewContext(main.slice(scopeStart, scopeEnd) + renderSource + '\nglobalThis.qa={open:navigateBusinessConnection,openWorkflow:navigateBusinessWorkflow,render:renderActiveBusinessWorkspace,settings:(body)=>{' + main.slice(settingsBody, settingsEnd) + '}};', context);
  const body = { isConnected: true }, qa = context.qa;
  const result = qa.render(body, 'overview'); equal(result.synchronousHub, true); equal(typeof result.then, 'undefined', 'The customer dashboard remains a synchronous Hub mount'); equal(styleCalls[0], 'business-overview');
  rejectStyle(new Error('synthetic stylesheet unavailable')); for (let i = 0; i < 5; i++) await Promise.resolve();
  hubs[0].onOpenWebsite(); equal(routes.at(-1), 'business-channels'); qa.render(body, 'channels'); equal(hubs.at(-1).initialChannelFocus, 'website'); check(hubs.at(-1).isConnectionFocusCurrent());
  const websiteTicket = hubs.at(-1).isConnectionFocusCurrent; window.dispatchEvent(new Event('pf:session-change')); equal(websiteTicket(), false);
  hubs[0].onOpenIntake(); equal(routes.at(-1), 'business-channels'); qa.render(body, 'channels'); equal(hubs.at(-1).initialChannelFocus, 'intake'); check(hubs.at(-1).isConnectionFocusCurrent(), 'Actual main routes one explicit intake click to the scoped intake surface');
  const intakeTicket = hubs.at(-1).isConnectionFocusCurrent; window.dispatchEvent(new Event('pf:business-switch-start')); equal(intakeTicket(), false, 'A consumed intake focus expires immediately when switching begins');
  const beforeWrongTenant = routes.length, wrongEvent = new Event('pf:open-workspace-intake'); Object.defineProperty(wrongEvent, 'detail', { value: { tenantId: 'another-workspace' } }); window.dispatchEvent(wrongEvent); equal(routes.length, beforeWrongTenant, 'The main intake event ignores another tenant carrier');
  const openEvent = new Event('pf:open-workspace-intake'); Object.defineProperty(openEvent, 'detail', { value: { tenantId: tenant } }); window.dispatchEvent(openEvent); equal(routes.at(-1), 'business-channels'); qa.render(body, 'channels'); equal(hubs.at(-1).initialChannelFocus, 'intake', 'The scoped Automations event uses the same canonical intake handoff');
  qa.open('gmail'); equal(routes.at(-1), 'settings'); qa.settings(body); equal(settings.at(-1).initialTab, 'media'); equal(settings.at(-1).connectionFocus, 'Email'); equal(settings.at(-1).selectedProvider, 'gmail');
  equal(settings.at(-1).isOwnerOperator, false, 'Focused navigation does not upgrade the existing permission options'); check(settings.at(-1).isConnectionFocusCurrent()); check(storageRemovals.includes('pf.settings.connection.focus.v1'));
  qa.open('instagram'); const work = qa.render(body, 'social'); for (let i = 0; i < 5; i++) await Promise.resolve();
  imports.shift()({ renderSocialSettings: (body, options) => socials.push(options) }); await work; equal(socials.at(-1).selectedProvider, 'instagram'); check(socials.at(-1).isConnectionFocusCurrent());
  qa.open('youtube'); const stale = qa.render(body, 'social'); for (let i = 0; i < 5; i++) await Promise.resolve(); ctx.session = { ...ctx.session };
  imports.shift()({ renderSocialSettings: (body, options) => socials.push(options) }); await stale; equal(socials.at(-1).selectedProvider, '', 'A late module import cannot focus an old login target');
  socials.at(-1).onOpenScheduling(); equal(routes.at(-1), 'content'); equal(storageWrites, [['pf.contenthub.openTab.v1', 'publish']]);
  body.isConnected = false; socials.at(-1).onOpenScheduling(); equal(storageWrites.length, 1, 'A detached Social Accounts view cannot route a new scheduling visit'); body.isConnected = true;
  qa.open('website'); tenant = 'hot-flash-docs'; qa.render(body, 'channels'); equal(hubs.at(-1).initialChannelFocus, '', 'A website handoff cannot cross workspaces');
  qa.open('intake'); tenant = 'gridiron-queens'; qa.render(body, 'channels'); equal(hubs.at(-1).initialChannelFocus, '', 'An intake handoff cannot cross workspaces');

  // The new workflow handoff executes the real main code and real scoped
  // helper. It carries locators only, never source content or write authority.
  const review = { kind: 'review', reviewActionId: '11111111-1111-4111-8111-111111111111' };
  const task = { kind: 'task', taskId: '22222222-2222-4222-8222-222222222222', expectedRevision: 7 };
  const plain = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const workflowEvent = detail => { const event = new Event('pf:open-workspace-workflow'); Object.defineProperty(event, 'detail', { value: detail }); window.dispatchEvent(event); };
  check(/businessWorkflowFocus\.routeChanged\(key\)/.test(main), 'Actual main expires workflow locators on route changes');
  equal(qa.openWorkflow(review), true); equal(routes.at(-1), 'business-overview'); qa.render(body, 'overview');
  equal(plain(hubs.at(-1).initialWorkflowFocus), review, 'Main gives the panel the exact selected review locator');
  equal(Object.keys(hubs.at(-1).initialWorkflowFocus).sort(), ['kind', 'reviewActionId'], 'Scope proof remains separate from the strict panel reference');
  const reviewTicket = hubs.at(-1).isWorkflowFocusCurrent; check(reviewTicket());
  ctx.session = { ...ctx.session }; check(reviewTicket(), 'An unchanged authenticated session projection does not discard an explicit focus');
  qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'Workflow focus is consumed only once');
  equal(qa.openWorkflow(task), true); equal(reviewTicket(), false, 'A newer explicit task supersedes a consumed review ticket'); qa.render(body, 'overview');
  equal(plain(hubs.at(-1).initialWorkflowFocus), task, 'Task focus keeps the exact server revision');
  const taskTicket = hubs.at(-1).isWorkflowFocusCurrent; check(taskTicket()); token = 'synthetic-new-token'; equal(taskTicket(), false, 'A changed authenticated token fences already-consumed delayed focus');
  const workflowRouteCount = routes.length; workflowEvent({ tenantId: 'another-workspace', ref: review }); equal(routes.length, workflowRouteCount, 'Tenant event carriers cannot retarget another workspace');
  workflowEvent({ tenantId: tenant, ref: review }); equal(routes.at(-1), 'business-overview'); qa.render(body, 'overview'); equal(plain(hubs.at(-1).initialWorkflowFocus), review);
  const eventTicket = hubs.at(-1).isWorkflowFocusCurrent; window.dispatchEvent(new Event('pf:business-switch-start')); equal(eventTicket(), false, 'A switch expires the actual main event handoff');
  qa.openWorkflow(task); tenant = 'client-chicagoshots'; qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'A pending workflow locator cannot cross tenants');
  qa.openWorkflow(review); ctx.session = { ...ctx.session, sessionId: 'another-synthetic-login' }; qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'A pending workflow locator cannot cross login sessions');
  qa.openWorkflow(task); ctx.session = { ...ctx.session, userId: 'another-synthetic-user' }; qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'An actor change invalidates a pending task locator');
  qa.openWorkflow(review); workflowFocus.routeChanged('settings'); qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'Navigating away discards unconsumed row focus');
  context.businessSwitchPending = true; const beforeSwitch = routes.length; equal(qa.openWorkflow(task), false); workflowEvent({ tenantId: tenant, ref: review }); equal(routes.length, beforeSwitch, 'No workflow handoff is accepted while a switch is pending'); context.businessSwitchPending = false;
  const savedSession = ctx.session; ctx.session = null; equal(qa.openWorkflow(review), false, 'A workflow locator does not authorize an unsigned session'); ctx.session = savedSession;
  qa.openWorkflow(task); qa.openWorkflow(); equal(routes.at(-1), 'business-overview'); qa.render(body, 'overview'); equal(hubs.at(-1).initialWorkflowFocus, undefined, 'Generic Overview navigation supersedes a previous exact target');
  qa.openWorkflow(review); qa.render(body, 'overview'); const beforeGeneric = hubs.at(-1).isWorkflowFocusCurrent; qa.openWorkflow(); equal(beforeGeneric(), false, 'Generic navigation also expires a previously consumed delayed target');
}

console.log(`${checks} scoped connection navigation/focus checks passed; no browser, real credentials or provider operations.`);
