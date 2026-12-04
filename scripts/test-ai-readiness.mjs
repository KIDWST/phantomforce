import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Execute the actual browser modules with only their import/export wrappers
// removed. All HTTP and native identity state are synthetic; no server starts.
const read = name => readFileSync(fileURLToPath(new URL('../' + name, import.meta.url)), 'utf8');
const moduleBody = source => source.replace(/^import\s[\s\S]*?from\s*["'][^"']+["'];\s*/gmu, '').replace(/^export\s+(?=(?:async\s+)?(?:function|const))/gmu, '');
let checks = 0;
const equal = (actual, expected, message) => { assert.equal(actual, expected, message); checks++; };
const match = (actual, expected, message) => { assert.match(actual, expected, message); checks++; };
const rejects = async (promise, expected, message) => { await assert.rejects(promise, expected, message); checks++; };
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const response = (status, payload) => ({ status, ok: status >= 200 && status < 300, json: async () => structuredClone(payload) });
function config(tenant, providers = [], extra = {}) {
  const route = { mode: 'smart', primary_provider_id: 'hermes', allowed_provider_ids: ['hermes'], models: { hermes: 'automatic' }, fallback_enabled: true };
  return { ok: true, tenant_id: tenant, source: 'saved', can_manage: true,
    config: { ...route, tenant_id: tenant, version: 1, phantom_bot: { ...route } },
    provider_manager: { providers }, provider_credentials: {}, audit: [], ...extra };
}
const hermes = (providers = []) => ({ ok: true, backend: { online: true, version: 'test', current_provider: '', current_model: '', providers, toolsets: [], tools_available: 0, skills: { count: 0, names: [] }, features: [] } });
const authenticated = [{ id: 'test', authenticated: true, models: [{ id: 'test-model' }] }];

function fixture(tenant = 'phantomforce') {
  const state = { tenant, token: 'synthetic-token-a', identity: { sessionId: 'synthetic-session-a', userId: 'synthetic-actor-a', role: 'admin', ws: tenant } };
  const calls = [], storage = new Map(), timers = new Map(), events = new EventTarget();
  let timerId = 0, handler = (path, options) => response(200, path.includes('/hermes/backend') ? hermes() : config(options.headers['x-phantomforce-business']));
  const context = vm.createContext({
    console, structuredClone, AbortController, URLSearchParams, Event, window: events,
    setTimeout: fn => { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id),
    currentTenantId: () => state.tenant, ctx: { get session() { return state.identity; } },
    session: { get: () => structuredClone(state.identity), token: () => state.token },
    workspaceStorageGetItem: key => storage.get(state.tenant + '|' + key) ?? null,
    workspaceStorageSetItem: (key, value) => storage.set(state.tenant + '|' + key, value),
    modelDisplayLabel: value => String(value), isOwnerOperator: () => true, isLocalDevHost: () => false,
    fetch: (path, options) => { calls.push({ path, options }); return Promise.resolve().then(() => handler(path, options)); },
  });
  vm.runInContext(moduleBody(read('app/js/ai-runtime.js')), context, { filename: 'app/js/ai-runtime.js' });
  vm.runInContext(moduleBody(read('app/js/settings.js')), context, { filename: 'app/js/settings.js' });
  const api = vm.runInContext('({getAiRuntimeState,getHermesBackendState,getHermesBackendModels,getAiProviderModelCatalog,loadAiRuntimeConfig,loadHermesBackend,loadAiRuntimeUsage,loadAiProviderModels,persistAiRuntimeConfig,saveAiProviderCredential,removeAiProviderCredential,hydrateOperatorRuntimeSettings,hydrateOperatorReadiness,refreshOperatorReadiness,getOperatorInfrastructureStatus,getOperatorBrainChoices,getOperatorBrainMesh,getOperatorSettings,setOperatorBrainChoice,refreshLocalModels,refreshAgentAssistBridge,refreshHiggsfieldBridge})', context);
  const choose = (providers = ['hermes'], mode = 'smart') => storage.set(state.tenant + '|pf.operator.settings.v1', JSON.stringify({ provider: providers[0], providerMode: mode, selectedProviders: providers, phantomBot: { provider: providers[0], providerMode: mode, selectedProviders: providers } }));
  const switchScope = (next, event = 'pf:business-switch-start') => { if (event) events.dispatchEvent(new Event(event)); Object.assign(state, next); };
  return { api, state, calls, timers, events, storage, choose, switchScope, handler: fn => { handler = fn; }, expire: () => { for (const fn of [...timers.values()]) fn(); } };
}

{
  const f = fixture(); f.choose();
  const status = f.api.getOperatorInfrastructureStatus();
  equal(status.state, 'unchecked', 'Unloaded Hermes must not be offline.');
  equal(status.configured, false, 'Unchecked state cannot trigger legacy ready labels.');
  equal(f.calls.length, 0, 'Reading the indicator alone does not send requests.');
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'hermes').state, 'unchecked');
  equal(f.api.getOperatorBrainMesh().routes[0].status, 'Not checked');
}
{
  const f = fixture('client-chicagoshots'); f.choose(['deepseek']);
  const row = { display_id: 'deepseek', status: 'offline', truth_state: 'configured', credential_configured: true };
  f.handler((path, options) => response(200, config(options.headers['x-phantomforce-business'], [row])));
  await f.api.loadAiRuntimeConfig();
  const status = f.api.getOperatorInfrastructureStatus();
  equal(status.state, 'configured', 'Customer credentials remain configured despite shared-provider isolation.');
  equal(status.connectionConfigured, true);
  equal(status.verified, false);
  equal(status.configured, false, 'Stored credentials cannot make old chat callers claim ready.');
  equal(status.chatReady, false);
  match(status.label, /Not verified/u);
  for (const card of f.api.getOperatorBrainMesh().routes.slice(1)) { equal(card.state, 'configured'); equal(card.status, status.label, 'Both brain route cards settle on the actual final configured state.'); }
  assert.doesNotMatch(status.label, /unavailable|ready|connected/iu); checks++;
  equal(f.calls[0].options.headers['x-phantomforce-business'], 'client-chicagoshots');
  equal(f.calls[0].options.headers['x-phantomforce-session'], 'synthetic-session-a');
  equal(f.calls[0].options.cache, 'no-store');
}
{
  const f = fixture(); f.choose();
  f.handler((path, options) => response(200, path.includes('/hermes/backend') ? hermes(authenticated) : config(options.headers['x-phantomforce-business'], [], { source: 'default' })));
  await f.api.hydrateOperatorReadiness();
  equal(f.calls.length, 2, 'Initial read-only hydration reads config and scoped Hermes inventory once.');
  equal(f.calls.every(c => (c.options.method || 'GET') === 'GET' && !c.options.body), true, 'No automatic PUT, provider sweep, prompt, or model execution.');
  equal(f.calls[1].path, '/phantom-ai/hermes/backend?refresh=false', 'Status hydration does not force model catalogue refresh.');
  equal(f.api.getOperatorInfrastructureStatus().state, 'configured');
  equal(f.api.getOperatorInfrastructureStatus().configured, false, 'Authenticated runtime inventory is not a model execution receipt.');
  equal(f.api.getOperatorInfrastructureStatus().verified, false);
  match(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'hermes').detail, /model response has not been verified/iu);
  await f.api.loadHermesBackend(); equal(f.calls.length, 2, 'Same exact scope may reuse its inventory.');
  await f.api.hydrateOperatorReadiness({ recheck: true });
  equal(f.calls.length, 4, 'Explicit recheck rereads both sources.');
  equal(f.calls[3].path, '/phantom-ai/hermes/backend?refresh=false');
  await f.api.refreshOperatorReadiness();
  equal(f.calls.at(-1).path, '/phantom-ai/hermes/backend?refresh=true', 'An explicit manual gesture preserves actual live catalogue refresh.');
  equal(f.calls.filter(c => c.path.endsWith('refresh=true')).length, 1, 'Forced catalogue refresh never occurs during initial or status-only hydration.');
  equal(f.calls.every(c => (c.options.method || 'GET') === 'GET' && !c.options.body), true, 'Manual catalogue refresh sends no model prompt or credential mutation.');
}
{
  const f = fixture(); f.choose();
  await f.api.hydrateOperatorReadiness();
  equal(f.api.getHermesBackendState().online, true, 'Runtime reachability remains separate from model readiness.');
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'hermes').state, 'credentials_required');
  equal(f.api.getOperatorInfrastructureStatus().state, 'connection_required');
  equal(f.api.getOperatorInfrastructureStatus().configured, false);
  match(f.api.getOperatorInfrastructureStatus().label, /Connect/u);
}
for (const [http, body, kind] of [
  [401, { error: 'Unauthorized' }, 'auth_required'],
  [403, { error: 'Forbidden' }, 'access_required'],
  [409, { code: 'BUSINESS_AI_CONNECTION_REQUIRED', error: 'Conflict' }, 'connection_required'],
  [503, { error: 'Unavailable' }, 'unreachable'],
  [200, null, 'unverified'],
]) {
  const f = fixture('client-chicagoshots'); f.choose();
  f.handler((path, options) => response(path.includes('/hermes/backend') ? http : 200, path.includes('/hermes/backend') ? body : config(options.headers['x-phantomforce-business'])));
  await f.api.hydrateOperatorReadiness();
  equal(f.api.getHermesBackendState().errorKind, kind, `Hermes HTTP${http} must retain a truthful category.`);
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'hermes').state, kind);
  equal(f.api.getOperatorInfrastructureStatus().configured, false);
  equal(f.api.getHermesBackendModels().length, 0, 'Error states expose no prior-scope model inventory.');
}
for (const [http, kind] of [[401, 'auth_required'], [403, 'access_required'], [503, 'unreachable']]) {
  const f = fixture(); f.choose(); f.handler(() => response(http, { error: 'test' }));
  await f.api.hydrateOperatorReadiness();
  equal(f.calls.length, 1, 'Denied config does not continue into backend discovery.');
  equal(f.api.getOperatorInfrastructureStatus().state, kind);
  equal(f.api.getAiRuntimeState().config, null);
}
{
  const f = fixture(); f.choose(['private']);
  f.handler((path, options) => response(200, config(options.headers['x-phantomforce-business'], [{ display_id: 'private', status: 'online', truth_state: 'real' }])));
  await f.api.loadAiRuntimeConfig();
  equal(f.api.getOperatorInfrastructureStatus().state, 'real');
  equal(f.api.getOperatorInfrastructureStatus().verified, true, 'Provider health remains explicitly verified.');
  match(f.api.getOperatorInfrastructureStatus().label, /Health verified/u);
  equal(f.api.getOperatorInfrastructureStatus().configured, false, 'A health check alone does not assert chat execution readiness.');
  equal(f.api.getOperatorInfrastructureStatus().chatReady, false);
  for (const card of f.api.getOperatorBrainMesh().routes.slice(1)) { equal(card.state, 'available'); match(card.status, /Health verified/u); }
}
{
  const f = fixture('client-chicagoshots'); f.choose(['deepseek'], 'single');
  f.handler((path, options) => response(200, config(options.headers['x-phantomforce-business'], [{ display_id: 'deepseek', status: 'offline', truth_state: 'unavailable', credential_configured: false }])));
  await f.api.loadAiRuntimeConfig();
  equal(f.api.getOperatorInfrastructureStatus().state, 'connection_required');
  match(f.api.getOperatorInfrastructureStatus().detail, /organization's own/iu);
}
{
  const f = fixture(); f.choose(['local'], 'single');
  f.handler((path, options) => response(200, config(options.headers['x-phantomforce-business'], [{ display_id: 'local', status: 'offline', truth_state: 'unavailable' }])));
  await f.api.loadAiRuntimeConfig();
  equal(f.api.getOperatorInfrastructureStatus().state, 'unreachable', 'A failed local health check is not invented missing credentials.');
}

for (const change of [
  state => { state.tenant = 'client-chicagoshots'; },
  state => { state.token = 'synthetic-token-b'; },
  state => { state.identity.sessionId = 'synthetic-session-b'; },
  state => { state.identity.userId = 'synthetic-actor-b'; },
  state => { state.identity.role = 'member'; },
]) {
  const f = fixture(); f.choose();
  f.handler((path, options) => response(200, path.includes('/hermes/backend') ? hermes(authenticated) : config(options.headers['x-phantomforce-business'])));
  await f.api.hydrateOperatorReadiness();
  equal(f.api.getHermesBackendModels().length, 1);
  change(f.state);
  equal(f.api.getHermesBackendState().loaded, false, 'Every exact scope change invalidates prior backend truth, even without an event.');
  equal(f.api.getHermesBackendModels().length, 0);
  equal(f.api.getAiRuntimeState().config, null);
  await f.api.loadHermesBackend();
  equal(f.calls.length, 3, 'A changed scope cannot reuse the old online cache.');
  equal(f.calls[2].options.headers.Authorization, 'Bearer ' + f.state.token);
}
for (const event of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) {
  const f = fixture(); const held = defer(); f.handler(() => held.promise);
  const old = f.api.loadAiRuntimeConfig(); const oldResult = old.catch(error => error);
  await flush();
  equal(f.calls.length, 1);
  f.events.dispatchEvent(new Event(event));
  equal(f.calls[0].options.signal.aborted, true, `${event} aborts the owned request.`);
  equal(f.api.getAiRuntimeState().loaded, false);
  held.resolve(response(200, config('phantomforce')));
  equal((await oldResult).code, 'AI_SCOPE_CHANGED', 'Even an abort-ignoring fetch cannot publish a pre-event response.');
  equal(f.api.getAiRuntimeState().config, null);
}
{
  const f = fixture(); const held = defer();
  f.handler(() => held.promise);
  const old = f.api.loadAiRuntimeConfig().catch(error => error); await flush();
  f.switchScope({ tenant: 'client-chicagoshots' });
  f.handler((path, options) => response(200, config(options.headers['x-phantomforce-business'])));
  await f.api.loadAiRuntimeConfig();
  held.resolve(response(200, config('phantomforce')));
  equal((await old).code, 'AI_SCOPE_CHANGED');
  equal(f.api.getAiRuntimeState().config.tenant_id, 'client-chicagoshots', 'Old config cannot overwrite newer tenant data.');
  equal(f.calls[1].options.headers['x-phantomforce-business'], 'client-chicagoshots');
}
{
  const f = fixture(); const json = defer();
  f.handler(() => ({ ok: true, status: 200, json: () => json.promise }));
  const old = f.api.loadHermesBackend().catch(error => error); await flush();
  f.events.dispatchEvent(new Event('pf:session-change'));
  f.state.token = 'synthetic-token-b';
  f.handler(() => response(200, hermes()));
  await f.api.loadHermesBackend();
  json.resolve(hermes(authenticated));
  equal((await old).code, 'AI_SCOPE_CHANGED', 'Scope is checked again after response-body parsing.');
  equal(f.api.getHermesBackendModels().length, 0);
  equal(f.api.getHermesBackendState().online, true, 'New-scope result survives the stale completion.');
}
{
  const f = fixture(); const held = defer(); f.handler(() => held.promise);
  const a = f.api.loadHermesBackend().catch(error => error); await flush();
  f.switchScope({ tenant: 'client-chicagoshots' }); f.api.getHermesBackendState();
  f.switchScope({ tenant: 'phantomforce' });
  held.resolve(response(200, hermes(authenticated)));
  equal((await a).code, 'AI_SCOPE_CHANGED', 'A→B→A does not revive the original pending request.');
  equal(f.api.getHermesBackendState().loaded, false);
}
for (const method of ['loadAiRuntimeUsage', 'loadAiProviderModels']) {
  const f = fixture(); const held = defer(); f.handler(() => held.promise);
  const old = f.api[method](method === 'loadAiProviderModels' ? 'openrouter_glm' : undefined).catch(error => error);
  await flush(); f.state.identity.userId = 'synthetic-actor-b';
  held.resolve(response(200, { ok: true, tenant_id: 'phantomforce', models: [{ id: 'private-model' }], configured: true }));
  equal((await old).code, 'AI_SCOPE_CHANGED', 'Auxiliary private caches have the same identity fence.');
  equal(f.api.getAiRuntimeState().usage.data, null);
  equal(f.api.getAiProviderModelCatalog('openrouter_glm').models.length, 0);
}
{
  const f = fixture(); const held = defer(); f.handler(() => held.promise);
  const settings = { provider: 'local', selectedProviders: ['local'], providerMode: 'single' };
  const first = f.api.persistAiRuntimeConfig(settings).catch(error => error);
  const second = f.api.persistAiRuntimeConfig(settings).catch(error => error);
  await flush(); equal(f.calls.length, 1);
  f.state.token = 'synthetic-token-b';
  held.resolve(response(200, config('phantomforce')));
  equal((await first).code, 'AI_SCOPE_CHANGED');
  equal((await second).code, 'AI_SCOPE_CHANGED', 'A queued prior-login mutation never sends with the new token.');
  equal(f.calls.length, 1);
}
{
  const f = fixture(); const held = defer(); f.handler(() => held.promise);
  const saving = f.api.saveAiProviderCredential('deepseek_api', 'synthetic-not-a-real-key').catch(error => error);
  await flush(); f.state.tenant = 'client-chicagoshots';
  held.resolve(response(200, { ok: true }));
  equal((await saving).code, 'AI_SCOPE_CHANGED');
  equal(f.calls.length, 1, 'A completed old credential request cannot trigger reads under the new scope.');
}
{
  const f = fixture(); f.handler(() => response(200, config('wrong-tenant')));
  await rejects(f.api.loadAiRuntimeConfig(), /different workspace/u);
  equal(f.api.getAiRuntimeState().errorKind, 'unverified');
  equal(f.api.getAiRuntimeState().config, null);
}
{
  const f = fixture();
  f.handler((path, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
  const pending = f.api.loadHermesBackend(); await flush(); f.expire();
  await rejects(pending, /timed out/u);
  equal(f.api.getHermesBackendState().errorKind, 'unreachable');
  equal(f.api.getHermesBackendState().loading, false);
  equal(f.timers.size, 0, 'Owned request deadlines are disposed after errors.');
}
const command = read('app/js/command-os.js');
{
  const f = fixture(), held = defer(); f.choose(); f.handler(() => held.promise);
  const pending = f.api.refreshOperatorReadiness(); await flush();
  f.state.token = 'synthetic-token-b'; held.resolve(response(200, config('phantomforce'))); await pending;
  equal(f.calls.length, 1, 'A stale manual gesture cannot force catalogue refresh under a newer sign-in.');
}
{
  const body = command.slice(command.indexOf('function maybePowerOn()'), command.indexOf('/* ---- living HUD:'));
  const created = [], timers = [], context = vm.createContext({
    sessionStorage: { getItem: () => null, setItem: () => {} },
    osShellVisible: () => true, reduceMotionOS: () => false, liveBridgeState: () => 'Waiting', liveWorkerCount: () => null,
    memoryStats: () => ({ total: 0 }), getOperatorInfrastructureStatus: () => ({ label: 'Sign in to check AI <test>', verified: false }),
    document: { createElement: () => ({ setAttribute: () => {}, addEventListener: () => {} }), body: { appendChild: element => created.push(element) } },
    osSound: () => {}, setTimeout: (fn, delay) => timers.push({ fn, delay }),
  });
  vm.runInContext(`let poweredOn=false;const POWERON_KEY='synthetic';${body};maybePowerOn();`, context);
  equal(created.length, 1, 'Actual power-on animation still mounts.');
  match(created[0].innerHTML, /0 saved records/u, 'Boot uses actual local memory count without a floor.');
  match(created[0].innerHTML, /Execution not checked/u, 'Unchecked workforce is not running or verified.');
  match(created[0].innerHTML, /Sign in to check AI &lt;test&gt;/u, 'Boot reads and escapes current scoped AI status.');
  match(created[0].innerHTML, /WORKSPACE LOADED · CHECK AI/u);
  assert.doesNotMatch(created[0].innerHTML, /ALL SYSTEMS NOMINAL|operating intelligence online|<u>OK<\/u>/iu); checks++;
  equal(timers[0].delay, 2200, 'Existing bounded animation timing is preserved.');
}
{
  const f = fixture(); f.choose(['local'], 'single');
  const original = f.storage.get('phantomforce|pf.operator.settings.v1'), held = defer(); f.handler(() => held.promise);
  const save = f.api.setOperatorBrainChoice({ provider: 'private', model: 'synthetic-model' }).catch(error => error); await flush();
  f.switchScope({ tenant: 'client-chicagoshots' }); f.choose(['deepseek'], 'single');
  const current = f.storage.get('client-chicagoshots|pf.operator.settings.v1');
  held.resolve(response(500, { error: 'synthetic failure' }));
  equal((await save).code, 'AI_SCOPE_CHANGED');
  equal(f.storage.get('client-chicagoshots|pf.operator.settings.v1'), current, 'An old failed save cannot roll A preferences back into current B storage.');
  assert.notEqual(f.storage.get('phantomforce|pf.operator.settings.v1'), original, 'The original optimistic choice stays in its original workspace only.'); checks++;
}
{
  const f = fixture(); f.choose(['local'], 'single'); const original = JSON.stringify(f.api.getOperatorSettings());
  f.handler(() => response(500, { error: 'synthetic failure' }));
  await rejects(f.api.setOperatorBrainChoice({ provider: 'private', model: 'synthetic-model' }), /synthetic failure/u);
  equal(JSON.stringify(f.api.getOperatorSettings()), original, 'A same-scope failed save still restores the original normalized preferences.');
}
{
  const f = fixture(); f.choose(['local']);
  f.handler(() => response(200, { ok: true, ollama: { installed_models: [{ model: 'private-owner-model' }] } }));
  await f.api.refreshLocalModels(null, null, false);
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'local').models.some(m => m.id === 'private-owner-model'), true);
  equal(f.calls[0].options.headers['x-phantomforce-business'], 'phantomforce');
  f.switchScope({ tenant: 'client-chicagoshots' }); f.choose(['local'], 'single');
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'local').models.some(m => m.id === 'private-owner-model'), false, 'Installed owner models do not cross business scope.');
  const before = f.calls.length; await f.api.refreshLocalModels(null, null, false);
  equal(f.calls.length, before, 'A customer check does not query the shared host catalogue.');
}
for (const method of ['refreshLocalModels', 'refreshAgentAssistBridge', 'refreshHiggsfieldBridge']) {
  const f = fixture(), held = defer(); f.handler(() => held.promise);
  const pending = f.api[method](null, null, false); await flush();
  f.switchScope({ tenant: 'client-chicagoshots' });
  equal(f.calls[0].options.signal.aborted, true, 'Auxiliary AI status reads are owned and aborted with their scope.');
  held.resolve(response(200, { ok: true, ollama: { installed_models: [{ model: 'private-owner-model' }] }, status: method === 'refreshAgentAssistBridge' ? { executable: true } : 'connected' }));
  await pending;
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'local').models.some(m => m.id === 'private-owner-model'), false);
  equal(f.api.getOperatorBrainMesh().bridges.some(b => b.state === 'connected'), false, 'A held owner bridge response cannot populate a customer connection.');
}
for (const http of [401, 403]) {
  const f = fixture();
  f.handler((path, options) => response(200, path.includes('hermes/backend') ? hermes(authenticated) : path.includes('local-models') ? { ok: true, ollama: { installed_models: [{ model: 'private-owner-model' }] } } : path.includes('agent-assist') ? { ok: true, status: { executable: true } } : path.includes('creative-engine') ? { status: 'connected' } : config(options.headers['x-phantomforce-business'])));
  await f.api.hydrateOperatorReadiness(); await f.api.refreshLocalModels(null, null, false); await f.api.refreshAgentAssistBridge(null, null, false); await f.api.refreshHiggsfieldBridge(null, null, false);
  equal(f.api.getOperatorBrainMesh().bridges.some(b => b.state === 'connected'), true);
  f.handler(() => response(http, { error: 'denied' }));
  await f.api.refreshLocalModels(null, null, false);
  equal(f.api.getAiRuntimeState().errorKind, http === 401 ? 'auth_required' : 'access_required', 'Current denial clears the whole old AI truth set.');
  equal(f.api.getAiRuntimeState().config, null);
  equal(f.api.getHermesBackendModels().length, 0);
  equal(f.api.getOperatorBrainChoices().providers.find(p => p.id === 'local').models.some(m => m.id === 'private-owner-model'), false);
  equal(f.api.getOperatorBrainMesh().bridges.some(b => b.state === 'connected'), false);
}
match(command, /void hydrateOperatorReadiness\(\)/u, 'The actual shell uses the read-only scoped readiness hydration.');
const businessGuard = read('server/src/business-workspaces/business-scope.ts');
match(businessGuard, /url === \(env\.PHANTOMBOT_HERMES_API_URL \|\| "http:\/\/127\.0\.0\.1:8642"\)/u, 'Dedicated customer runtime isolation remains unchanged.');
console.log(`AI readiness: ${checks} checks passed. Built-in VM only; synthetic fetches; no providers, native API, or services.`);
