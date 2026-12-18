import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../app/js/contentpublication.js', import.meta.url), 'utf8').replace(/^import .*;\r?$/gm, '').replace(/^export /gm, '');
const calls = [];
let failCreate = false, failApproval = false, customFetch = null, tenant = 'fixture-business', identity = 'fixture-token';
const api = runInNewContext(source + '\n({ approveAndSubmitContentPublication, persistContentPublication, reconcileContentPublication, listContentPublications, listChicagoShotsCampaignOptions });', {
  currentTenantId: () => tenant, session: { token: () => identity, get: () => ({ sessionId: 'fixture-session' }) }, AbortSignal,
  fetch: async (url, options) => {
    calls.push({ url, method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : null });
    if (customFetch) return customFetch(url, options);
    const create = url === '/api/content-publications';
    const ok = !(create ? failCreate : failApproval);
    const status = create ? calls.at(-1).body.status : 'scheduled';
    return { ok, status: ok ? create ? 201 : 202 : 403, json: async () => ok ? { ok: true, publication: { id: 'publication-1', status, scheduledFor: calls[0].body.scheduled_for, externalSent: false } } : { ok: false, error: 'manager_approval_required' } };
  },
});
const scheduledFor = new Date(Date.now() + 3_600_000).toISOString();
const draft = { id: 'draft-1', status: 'scheduled', platforms: ['facebook'], caption: 'Reviewed client post', postType: 'text', scheduledFor };

const result = await api.approveAndSubmitContentPublication(draft, { scheduled: true });
assert.equal(result.publication.status, 'scheduled');
assert.equal(result.publication.externalSent, false);
assert.equal(calls.length, 2);
assert.deepEqual(calls[0].body.channels, ['facebook']);
assert.equal(calls[0].body.status, 'scheduled', 'The schedule must retain its intended server status.');
assert.equal(calls[0].body.scheduled_for, scheduledFor, 'The future time must survive the approval helper.');
assert.equal(calls[1].url, '/api/content-publications/publication-1/approve');
assert.deepEqual(calls[1].body, { tenant_id: 'fixture-business', approval_id: 'live-post:draft-1' });

calls.length = 0;
await api.approveAndSubmitContentPublication(draft);
assert.equal(calls[0].body.status, 'approval_required');
assert.equal(calls[0].body.scheduled_for, '', 'Immediate approval must not inherit the composer target time.');

for (const value of ['', 'invalid', new Date(Date.now() - 60_000).toISOString()]) {
  calls.length = 0;
  await assert.rejects(api.approveAndSubmitContentPublication({ ...draft, scheduledFor: value }, { scheduled: true }), /future time/);
  assert.equal(calls.length, 0, 'Invalid schedules must fail before any API request.');
}

calls.length = 0; failCreate = true;
await assert.rejects(api.approveAndSubmitContentPublication(draft, { scheduled: true }), error => error.code === 'manager_approval_required' && /owner or administrator/.test(error.message));
assert.equal(calls.length, 1, 'A rejected save must never advance to approval.');
calls.length = 0; failCreate = false; failApproval = true;
await assert.rejects(api.approveAndSubmitContentPublication(draft, { scheduled: true }), error => error.code === 'manager_approval_required' && /owner or administrator/.test(error.message) && error.provider_called === false && error.outbound_action_executed === false && error.publication?.id === 'publication-1' && error.publication?.externalSent === false);
assert.equal(calls.length, 2, 'Approval failure retains the server record for recovery without sending elsewhere.');
calls.length = 0; failApproval = false;
const checked = await api.reconcileContentPublication('publication-1');
assert.equal(checked.id, 'publication-1');
assert.equal(calls.length, 1);
assert.equal(calls[0].url, '/api/content-publications/publication-1/reconcile');
assert.deepEqual(calls[0].body, { tenant_id: 'fixture-business' }, 'A check must not approve or submit another post.');
let finishCheck;
customFetch = () => new Promise(resolve => { finishCheck = resolve; });
const lateCheck = api.reconcileContentPublication('publication-1');
tenant = 'another-business';
finishCheck({ ok: true, json: async () => ({ ok: true, publication: { id: 'publication-1' } }) });
await assert.rejects(lateCheck, /business changed/, 'Late checks must not expose another business publication.');
tenant = 'fixture-business'; calls.length = 0;
customFetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, tenant_id: tenant, publication: { id: 'publication-1', status: 'publishing', dispatchClaimId: 'real-claim' } }) });
const claimed = await api.approveAndSubmitContentPublication(draft);
assert.equal(claimed.already_claimed, true);
assert.equal(calls.length, 1, 'Retrieving an existing claimed request must never send a second approval POST.');
calls.length = 0;
let finishCreate;
customFetch = () => new Promise(resolve => { finishCreate = resolve; });
const lateCreate = api.approveAndSubmitContentPublication(draft);
tenant = 'another-business';
finishCreate({ ok: true, json: async () => ({ ok: true, tenant_id: 'fixture-business', publication: { id: 'publication-1', status: 'approval_required' } }) });
await assert.rejects(lateCreate, /business changed/);
assert.equal(calls.length, 1, 'Changing business during save must prevent approval in the new business.');
tenant = 'fixture-business'; calls.length = 0;
let finishHistory;
customFetch = () => new Promise(resolve => { finishHistory = resolve; });
const history = api.listContentPublications();
identity = 'different-login';
finishHistory({ ok: true, json: async () => ({ ok: true, tenant_id: 'fixture-business', publications: [{ caption: 'private original identity' }] }) });
await assert.rejects(history, /business changed/, 'Changing identity inside one business must reject a late history response.');
tenant = 'client-chicagoshots'; identity = 'campaign-token'; calls.length = 0;
customFetch = async (url) => url === '/api/content-publications'
  ? ({ ok: true, status: 201, json: async () => ({ ok: true, tenant_id: tenant, publication: { id: 'campaign-post-1', status: 'draft', campaignId: 'campaign-saved-1' } }) })
  : ({ ok: true, status: 200, json: async () => ({ ok: true, tenant_id: tenant, campaigns: [{ id: 'campaign-saved-1', name: 'Fall Sports', attributionTag: 'cs-fall-sports' }, { id: 'campaign-unsafe', name: 'Unsafe tag', attributionTag: 'javascript:alert(1)' }] }) });
await api.persistContentPublication({ id: 'campaign-post-draft-1', status: 'draft', platforms: ['instagram'], caption: 'Game day', campaignId: 'campaign-saved-1' });
assert.equal(calls[0].body.campaign_id, 'campaign-saved-1', 'A saved native post sends its campaign link to the server.');
calls.length = 0;
const campaignOptions = await api.listChicagoShotsCampaignOptions();
assert.deepEqual(campaignOptions.map(row => row.id), ['campaign-saved-1', 'campaign-unsafe']);
assert.equal(campaignOptions[0].attributionTag, 'cs-fall-sports', 'Campaign choices preserve only a safe exact website attribution tag.');
assert.equal(campaignOptions[1].attributionTag, '', 'Unsafe attribution tags never reach the tracked-link builder.');
assert.equal(calls[0].url, '/phantom-ai/ops/chicagoshots/campaign-options');
assert.equal(calls[0].headers['x-phantomforce-business'], 'client-chicagoshots');
assert.equal(calls[0].headers['x-phantomforce-session'], 'fixture-session');
console.log(JSON.stringify({ ok: true, suite: 'contentpublication-client', schedulePreserved: true, explicitApproval: true, invalidTimeGate: true, rejectedApprovalRecovery: true, campaignAttribution: true }));
