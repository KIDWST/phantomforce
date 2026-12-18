import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { createContentDraft, normalizeContentDraft } from '../app/js/content-draft-variants.js';
import { remapDraftMedia } from '../app/js/content-draft-composer.js';
const source = readFileSync(new URL('../app/js/contenthub.js', import.meta.url), 'utf8'), ast = ts.createSourceFile('contenthub.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const fn = name => { const node = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === name); assert.ok(node, name); return node.getText(ast).replace(/^export /, ''); };
let checks = 0;
const equal = (a, b, message) => { assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), message); checks++; };
const flush = async () => { for (let n = 0; n < 60; n++) await Promise.resolve(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const nodes = () => { const handlers = new Map(); return { handlers, addEventListener(type, callback) { handlers.set(type, callback); }, fire(type, event = {}) { return handlers.get(type)?.(event); } }; };
{
  const assets = Array.from({ length: 35 }, (_, i) => ({ id: 'asset-' + i, title: 'Original ' + i, type: 'image', url: 'private-fixture', source: 'PC upload' }));
  const context = vm.createContext({ contentAssetDisplayUrl: a => a.url, isRemoved: () => false, plat: id => ({ name: id }), TYPES: {}, sourceMediaMarkup: () => '' });
  vm.runInContext([fn('publishSources'), fn('publishSourceFromState'), fn('publishSourceRail')].join('\n'), context);
  const data = { posts: [] };
  equal(context.publishSourceFromState(data, assets, { sourceKey: 'asset:asset-34' }).asset.id, 'asset-34', 'An exact media choice beyond24 remains exact.');
  equal(context.publishSourceFromState(data, assets, { sourceKey: 'asset:deleted' }), null, 'Deleted explicit media never falls back to a different file.');
  equal(context.publishSourceFromState(data, assets, { sourceKey: '' }), null, 'A new post does not silently choose the first file.');
  const markup = context.publishSourceRail(context.publishSources(data, assets), { sourceKey: 'asset:asset-34' }, value => value);
  equal(markup.includes('data-ch-pub-source="asset:asset-34"'), true, 'The explicit old selection remains visible in the bounded source rail.');
  equal((markup.match(/data-ch-pub-source=/g) || []).length, 24, 'The rail remains bounded without truncating resolution.');
}
function wireFixture() {
  const state = { tenant: 'business-a', token: 'synthetic-token', identity: { userId: 'synthetic-owner', role: 'owner' }, writes: [], notices: [], rerenders: 0 };
  const held = deferred(), save = nodes(), now = nodes(), input = nodes(), drop = nodes();
  const body = { querySelectorAll: () => [], querySelector: selector => ({ '[data-ch-pub-save]': save, '[data-ch-pub-post-now]': now, '[data-ch-pub-file]': input, '[data-ch-pub-drop]': drop }[selector] || null) };
  const context = vm.createContext({ structuredClone, Date, Math, Set, Map, currentTenantId: () => state.tenant, session: { token: () => state.token, get: () => ({ userId: state.identity.userId }) }, ctx: { get session() { return state.identity; } },
    readPublishForm: () => ({ caption: 'Actual owner caption', platforms: ['facebook'], sourceKey: '', postType: 'text' }), publishSourceFromState: () => null, publishThumbnailFromState: () => null,
    buildPublishDraft: (draft, source, status) => ({ ...draft, id: 'synthetic-draft', status }), persistContentPublication: () => held.promise,
    savePublishState: value => value, savePublishDrafts: rows => state.writes.push(structuredClone(rows)), loadPublishDrafts: () => [],
    loadSocialAccounts: () => [], defaultPublishPlatforms: () => [], normalizePlatformIds: value => value, localDateTimeValue: () => '',
    renderContentHub: () => state.rerenders++, addPublishPosts: () => state.writes.push('post'), registerContentAsset: () => { throw Error('No import in this fixture'); },
  });
  vm.runInContext([fn('creatorScope'), fn('assertCreatorScope'), fn('wirePostPublish')].join('\n'), context);
  context.wirePostPublish(body, { posts: [] }, [], value => value, { isConnected: true }, { notify: (_title, message) => state.notices.push(message) });
  return { state, held, save };
}
for (const change of [f => { f.state.tenant = 'business-b'; }, f => { f.state.token = 'new-login'; }, f => { f.state.identity.userId = 'another-owner'; }, f => { f.state.identity.role = 'member'; }]) {
  const f = wireFixture(); f.save.fire('click'); await flush(); change(f); f.held.resolve({ id: 'old-business-publication', status: 'draft' }); await flush();
  equal(f.state.writes, [], 'A late native Save draft cannot write into a new workspace or identity.'); equal(f.state.notices, []); equal(f.state.rerenders, 0);
}
{
  const f = wireFixture(); f.save.fire('click'); await flush(); f.held.resolve({ id: 'same-workspace', status: 'draft' }); await flush();
  equal(f.state.writes.length, 1, 'A current successful save still preserves its local draft.'); equal(f.state.writes[0][0].serverPublicationId, 'same-workspace');
}
{
  const button = nodes(), state = { tab: 'ideas' }, rows = [], working = [];
  button.dataset = { chAction: 'draft', ideaId: 'idea-1' };
  const context = vm.createContext({ createContentDraft: input => createContentDraft(JSON.parse(JSON.stringify(input))), normalizeContentDraft, activeIdeas: () => [{ id: 'idea-1', title: 'Actual shoot', angle: 'Original shoot caption' }], savedIdeas: () => [],
    saveCompositionDraft: d => rows.push(d), saveWorkingComposition: d => working.push(d), chState: state, renderContentHub() {} });
  vm.runInContext(fn('wireCreatorActions'), context);
  context.wireCreatorActions({ querySelectorAll: selector => selector === '[data-ch-action]' ? [button] : [], querySelector: () => null }, {}, {});
  button.fire('click'); equal(rows.length, 1); equal(working[0].id, rows[0].id); equal(rows[0].shared.caption, 'Original shoot caption'); equal(state.tab, 'drafts'); equal(state.openDraftId, rows[0].id, 'Idea actions create and open a real retained draft.');
}
function mediaFixture() {
  const state = { tenant: 'business-a', identity: { userId: 'owner-a' }, local: [], remote: [], updates: [], uploads: [], listHandler: null, uploadHandler: null };
  const record = (id, title = id) => ({ id, original_name: title, owner_scope: 'business-a', version: 1, checksum_sha256: 'a'.repeat(64), mime_type: 'image/png', size_bytes: 100, status: 'active', expires_at: new Date(Date.now() + 86400000).toISOString() });
  const context = vm.createContext({ Date, Map, Set, JSON, structuredClone, normalizeContentDraft, remapDraftMedia,
    currentTenantId: () => state.tenant, session: { token: () => 'synthetic-token', get: () => state.identity }, ctx: { get session() { return state.identity; } }, compositionAssets: { scope: '', assets: [] },
    loadContentAssets: () => state.local, saveContentAssets: value => { state.local = structuredClone(value); state.updates.push(value); }, contentAssetDisplayUrl: asset => asset.url,
    listSyncedAssets: () => state.listHandler?.() || Promise.resolve({ ok: true, assets: structuredClone(state.remote) }),
    syncAssetUpload: async (_url, title) => { state.uploads.push(title); return state.uploadHandler ? state.uploadHandler(title) : { ok: true, asset: record('server-' + title) }; },
  });
  vm.runInContext(['creatorScope', 'assertCreatorScope', 'compositionCatalog', 'loadCompositionAssets', 'canonicalizeCompositionDraft', 'prepareCompositionDraft'].map(fn).join('\n'), context);
  const scope = context.creatorScope(), admit = () => context.assertCreatorScope(scope);
  return { state, context, record, admit, run: draft => context.prepareCompositionDraft(draft, admit) };
}
{
  const f = mediaFixture(); f.state.local = ['one', 'two', 'three'].map(id => ({ id: 'local-' + id, title: id, type: 'image', url: 'data:image/png;base64,SYNTHETIC' }));
  const draft = createContentDraft({ shared: { mediaIds: ['local-one', 'local-two'], thumbnailId: 'local-three' }, networks: { instagram: { enabled: true }, youtube: { enabled: false, mediaIds: ['local-two', 'local-one'] } } });
  const prepared = await f.run(draft);
  equal(prepared.shared.mediaIds, ['server-one', 'server-two'], 'Verified upload receipts determine durable shared media IDs.');
  equal(prepared.shared.thumbnailId, 'server-three'); equal(prepared.networks.youtube.mediaIds, ['server-two', 'server-one'], 'Disabled versions and ordered media are remapped too.');
  equal(draft.shared.mediaIds, ['local-one', 'local-two'], 'Preparation cannot mutate its input.');
  equal(f.state.updates.length, 1, 'Local catalog remapping is published atomically after every original is verified.');
  equal(f.context.compositionCatalog().map(a => a.id), ['server-one', 'server-two', 'server-three']);
}
{
  const f = mediaFixture(); f.state.remote = [f.record('existing-server', 'Actual other-device original')];
  const prepared = await f.run(createContentDraft({ shared: { mediaIds: ['existing-server'] } }));
  equal(prepared.shared.mediaIds, ['existing-server'], 'A draft on another device resolves its exact server original without a browser-local file.');
  equal(f.state.uploads.length, 0); equal(f.context.compositionCatalog()[0].title, 'Actual other-device original');
}
{
  const f = mediaFixture(); f.state.local = ['one', 'two'].map(id => ({ id, title: id, url: 'data:image/png;base64,SYNTHETIC' }));
  f.state.uploadHandler = title => title === 'one' ? { ok: true, asset: f.record('server-one') } : { ok: false };
  await assert.rejects(f.run(createContentDraft({ shared: { mediaIds: ['one', 'two'] } })), /backed up/); checks++;
  equal(f.state.updates.length, 0, 'A partial failed backup does not partially rewrite media references.');
}
{
  const f = mediaFixture(), held = deferred(); f.state.local = [{ id: 'one', title: 'one', url: 'data:image/png;base64,SYNTHETIC' }]; f.state.uploadHandler = () => held.promise;
  const pending = f.run(createContentDraft({ shared: { mediaIds: ['one'] } })); await flush(); f.state.identity.userId = 'owner-b'; held.resolve({ ok: true, asset: f.record('server-one') });
  await assert.rejects(pending, /changed/); checks++; equal(f.state.updates.length, 0, 'A late private upload receipt cannot rewrite a new identity’s catalog.');
}
{
  const storage = new Map(), state = { tenant: 'workspace-a', userId: 'native-a', token: 'sensitive-fixture-token', authSessionId: 'native-session-a' };
  const context = vm.createContext({ JSON, encodeURIComponent, normalizeContentDraft, loadContentAssets: () => [],
    CH_COMPOSITION_KEY: 'working', CH_COMPOSITION_DRAFTS_KEY: 'saved', currentTenantId: () => state.tenant,
    ctx: { get session() { return { database: true, userId: state.userId, sessionId: state.authSessionId }; } }, session: { get: () => ({ userId: state.userId }), token: () => state.token },
    workspaceStorageGetItem: key => storage.get(state.tenant + ':' + key) || null, workspaceStorageSetItem: (key, value) => { if (!state.failWrites) storage.set(state.tenant + ':' + key, value); },
  });
  vm.runInContext(['compositionUserKey', 'loadCompositionDrafts', 'saveCompositionDraft', 'loadWorkingComposition', 'saveWorkingComposition', 'deleteCompositionDraft'].map(fn).join('\n'), context);
  storage.set('workspace-a:pf.contenthub.publish.drafts.v1', '[{"id":"legacy-linkedin","platforms":["linkedin","x"]}]');
  const beforeLegacy = storage.get('workspace-a:pf.contenthub.publish.drafts.v1'), draft = createContentDraft({ shared: { caption: 'Private native A draft' } });
  context.saveCompositionDraft(draft); context.saveWorkingComposition(draft);
  equal(context.loadCompositionDrafts()[0].shared.caption, 'Private native A draft');
  equal([...storage.keys()].some(key => key.includes(state.token) || key.includes(state.authSessionId)), false, 'Backup keys contain stable user and workspace scope, never login credentials or session tokens.');
  state.userId = 'native-b'; equal(context.loadCompositionDrafts(), [], 'Another login in the same workspace cannot discover new private draft backups.'); equal(context.loadWorkingComposition(), null);
  state.userId = 'native-a'; state.tenant = 'workspace-b'; equal(context.loadCompositionDrafts(), []); equal(context.loadWorkingComposition(), null);
  state.tenant = 'workspace-a'; state.token = 'new-login-token'; state.authSessionId = 'new-native-session'; equal(context.loadWorkingComposition().id, draft.id, 'The same native user can resume their backup after a new sign-in.');
  equal(storage.get('workspace-a:pf.contenthub.publish.drafts.v1'), beforeLegacy, 'Legacy native/shared backups are preserved byte-for-byte and are never migrated into another private actor.');
  state.failWrites = true;
  assert.throws(() => context.saveCompositionDraft(createContentDraft()), /backup could not/); checks++;
  assert.throws(() => context.saveWorkingComposition(createContentDraft()), /backup could not/); checks++;
  equal(context.loadCompositionDrafts().length, 1, 'Swallowed browser quota failures never overwrite a previous draft or claim a successful backup.');
  state.failWrites = false;
  context.deleteCompositionDraft(draft.id); equal(context.loadCompositionDrafts(), [], 'Delete affects only the current actor’s private draft backup.');
  equal(storage.get('workspace-a:pf.contenthub.publish.drafts.v1'), beforeLegacy, 'Delete does not touch native publications or other legacy records.');
  const fifty = Array.from({ length: 50 }, (_, i) => createContentDraft({ id: 'existing-' + i }));
  const privateKey = 'workspace-a:' + context.compositionUserKey('saved'); storage.set(privateKey, JSON.stringify(fifty)); const prior = storage.get(privateKey);
  assert.throws(() => context.saveCompositionDraft(createContentDraft()), /50 saved drafts/); checks++;
  equal(storage.get(privateKey), prior, 'A full local draft list cannot silently evict another saved draft.');
}
for (const [tenant, identity, enabled] of [
  ['client-chicagoshots', { database: true, orgRole: 'owner' }, true],
  ['client-chicagoshots', { database: true, orgRole: 'admin' }, true],
  ['client-chicagoshots', { database: true, orgRole: 'member' }, false],
  ['client-chicagoshots', { database: false, role: 'admin' }, false],
  ['client-hotflashdocs', { database: true, orgRole: 'owner' }, false],
  ['client-gridironqueens', { database: true, orgRole: 'admin' }, false],
]) {
  let mounted;
  const noop = () => [], context = vm.createContext({ currentTenantId: () => tenant, usesMetricoolPublishing: () => tenant === 'client-chicagoshots', ctx: { session: identity }, session: { token: () => 'synthetic' }, chState: {}, campaignOptionsUi: { scope: '', state: 'idle', campaigns: [], loading: false, lastAt: 0, reason: '' },
    creatorScope: () => 'synthetic-scope', mountContentDraftWorkspace: (_body, options) => { mounted = options; return {}; },
    loadCompositionDrafts: noop, loadPublishDrafts: noop, saveCompositionDraft() {}, deleteCompositionDraft() {}, loadWorkingComposition() {}, saveWorkingComposition() {}, compositionCatalog: noop, canonicalizeCompositionDraft: value => value, prepareCompositionDraft: async value => value, loadCompositionAssets: async () => [],
  });
  vm.runInContext(fn('renderDraftQueue'), context); context.renderDraftQueue({}, {}, value => value, {}, {});
  equal(mounted.publisherEnabled, enabled, 'Actual ContentHub mode respects the exact ChicagoShots/native manager boundary.');
  equal(mounted.metricoolFirst, tenant === 'client-chicagoshots', 'The ChicagoShots entry remains Metricool-first without granting missing publishing access.');
  assert.equal(mounted.legacyDrafts, context.loadPublishDrafts, 'Native legacy drafts remain a separate source instead of becoming private publisher records.'); checks++;
}
console.log(`Content draft integration: ${checks} checks passed (actual Content Hub functions; synthetic storage and held native saves).`);
