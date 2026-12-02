/** Pure daily-journey checks. Fixtures establish behavior, not real activation. */
import assert from 'node:assert/strict';
import { summarizeWorkspacePulse } from '../app/js/workspace-pulse-state.js';
import { summarizeChannels } from '../app/js/channel-readiness-state.js';
import { createChannelMetadataFixtures, CHANNEL_METADATA_SCENARIOS, CHANNEL_METADATA_DEFAULTS } from './fixtures/channel-readiness-metadata.mjs';

export function runWorkspacePulseStateChecks() {
  let checks = 0;
  const check = (condition, name) => { assert.ok(condition, name); checks++; };
  const now = CHANNEL_METADATA_DEFAULTS.now, tenantId = CHANNEL_METADATA_DEFAULTS.tenantId;
  const prior = new Date(now - 3600000).toISOString(), future = new Date(now + 60000).toISOString();
  const clone = value => JSON.parse(JSON.stringify(value));
  const intents = ids => ids.map(id => ({ id, name: 'PRIVATE BRAND', detail: 'PRIVATE DETAILS' }));
  const snapshot = scenario => ({ ...summarizeChannels(createChannelMetadataFixtures(scenario), { tenantId, now }), checkedAt: prior }).providers;
  const channels = rows => ({ providers: rows, checkedAt: prior, tenantId: 'PRIVATE TENANT' });
  const find = (rows, id) => rows.find(row => row.id === id);
  const readyRows = scenario => clone(snapshot(scenario)).map(row => ({ ...row, load: { state: 'ready', failure: null } }));
  const website = (installations = [], canManage = true) => ({ state: 'ready', value: { canManage, installations } });
  const site = (enabled = true, current = prior) => ({ enabled, currentPublicLastReceivedAt: current, lastReceivedAt: prior, origin: 'https://private.example', label: 'PRIVATE WEBSITE', install: { snippet: 'PRIVATE INSTALL CODE' } });
  const run = (rows = readyRows('manager_empty'), ids = ['gmail'], web = website([site()])) => summarizeWorkspacePulse({ channels: channels(rows), intentChannels: intents(ids), website: web, now });
  let result = summarizeWorkspacePulse({ now });
  check(result.next.id === 'check-channels' && result.channels.state === 'unchecked', 'fresh workspace asks for metadata without fabricating activation');
  check(result.channels.readableCount === null && result.website.installationCount === null, 'unchecked counts remain unknown');
  check(result.channels.intendedCount === 0 && result.next.action.kind === 'channels', 'no implied requirement to connect all optional providers');
  check(result.links.map(link => link.kind).join(',') === 'inbox,analytics', 'navigation stays available without readiness claims');

  for (const scenario of CHANNEL_METADATA_SCENARIOS) {
    const input = { channels: channels(readyRows(scenario)), website: website([site()]), intentChannels: intents(['email', 'youtube', 'facebook', 'instagram']), now };
    const before = JSON.stringify(input), value = summarizeWorkspacePulse(input);
    check(JSON.stringify(input) === before, scenario + ': input untouched');
    check(Object.isFrozen(value) && Object.isFrozen(value.next.action) && Object.isFrozen(value.channels), scenario + ': immutable output');
    check(!/PRIVATE|synthetic-mailbox|m18-synthetic-google|m18_synthetic|999000000000001|UCaaaaaaaa|displayName|recordId|tenant_id|sourceUrl|clientKey|appKey|address|body|authorizationUrl|grantedCapabilities|customerMessage|snippet|installationId/.test(JSON.stringify(value)), scenario + ': no identities, content, locators, codes, URLs');
    check(value.channels.countsArePartial && value.channels.intendedCount === 4 && value.channels.selectedCount === 4, scenario + ': counts remain scoped and partial');
    check(!/percent|complete|activated|activation/i.test(JSON.stringify(value)), scenario + ': no completion or activation claim');
    check(['provider', 'channels', 'website', 'inbox', 'analytics'].includes(value.next.action.kind) && (value.next.action.kind !== 'provider' || ['gmail', 'youtube', 'facebook', 'instagram', 'tiktok', 'x', 'linkedin', 'pinterest'].includes(value.next.action.providerId)), scenario + ': navigation-only action catalog');
  }

  let rows = readyRows('manager_empty');
  result = run(rows);
  check(result.next.id === 'connect' && result.next.action.providerId === 'gmail', 'ready manager empty intended source gets concrete setup navigation');
  check(result.channels.savedActivityCount === 0 && result.channels.lastSavedActivityAt === null, 'configured empty is not activity');
  result = run(rows, []);
  check(result.next.id !== 'connect', 'optional sources do not become mandatory without declared intent');
  result = run(readyRows('member_empty'));
  check(result.next.id !== 'connect' && !/connect|sign in/i.test(result.next.label), 'reader-only empty never gets a connect claim');
  rows = readyRows('manager_empty'); find(rows, 'gmail').access.canStartConnection = null;
  check(run(rows).next.id !== 'connect', 'unknown start authority is not a connect action');
  rows = readyRows('manager_empty'); find(rows, 'gmail').setup.state = 'configuration_required';
  check(run(rows).next.id === 'setup-required' && run(rows).next.label === 'View provider setup', 'unconfigured app reports its prerequisite without claiming connect readiness');
  find(rows, 'gmail').access.canManage = false;
  check(run(rows).next.id === 'setup-required' && !/connect|sign in/i.test(run(rows).next.label), 'reader-only setup prerequisite uses view navigation');
  rows = readyRows('manager_empty'); find(rows, 'tiktok').setup.state = 'review_pending';
  check(run(rows, ['tiktok']).next.id === 'provider-review', 'provider review blocker is actionable before website setup');
  find(rows, 'tiktok').setup.state = 'app_available';
  check(run(rows, ['tiktok']).next.id === 'app-setup', 'saved app credentials do not silently become accepted authorization');
  find(rows, 'tiktok').counts.pendingVisible = 1;
  check(run(rows, ['tiktok']).next.id === 'pending', 'pending attempt takes precedence over generic app prerequisite');

  rows = readyRows('healthy_attention');
  result = run(rows, ['youtube', 'facebook']);
  check(result.next.id === 'attention' && result.next.action.providerId === 'youtube', 'attention wins in declared intent order');
  check(result.channels.readableCount === 2 && result.channels.attentionCount === 2, 'attention peers preserve readable saved access');
  rows = readyRows('fresh_authorization_required_reconnect');
  result = run(rows, ['facebook']);
  check(result.next.id === 'authorization', 'fresh authorization has specific next action');
  rows = readyRows('recovery_required_reconnect');
  check(run(rows).next.id === 'recovery', 'interrupted install is a recovery journey');
  rows = readyRows('pending_reconnect');
  check(run(rows).next.id === 'pending', 'ordinary pending authorization remains distinct from accepted connection');
  rows = readyRows('manager_empty');
  find(rows, 'gmail').counts.pendingVisible = 1; find(rows, 'gmail').counts.waitingVisible = 1;
  check(run(rows).next.id === 'pending', 'pending sign-in prevents duplicate empty setup prompt');
  find(rows, 'gmail').counts.freshAuthorizationRequiredVisible = 1;
  check(run(rows).next.id === 'authorization', 'expired attempt is not ordinary waiting');
  find(rows, 'gmail').counts.recoveryRequiredVisible = 1;
  check(run(rows).channels.pendingCount === 1 && run(rows).channels.attentionCount === 1, 'overlapping fresh/recovery flags do not double count unique attention providers');

  rows = readyRows('manager_empty'); find(rows, 'gmail').load.state = 'error';
  result = run(rows);
  check(result.next.id === 'check-channels' && result.channels.state === 'error', 'intended metadata error blocks connection assumptions');
  rows = readyRows('manager_empty'); find(rows, 'x').load.state = 'error';
  check(run(rows).next.id === 'connect' && run(rows).channels.state === 'ready', 'optional provider error does not mask intended source setup');
  rows = readyRows('healthy_attention'); find(rows, 'youtube').counts.attentionVisible = 0; find(rows, 'x').load.state = 'error';
  check(run(rows, ['youtube']).next.id !== 'check-channels', 'optional error does not mask usable intended coverage');
  rows = readyRows('healthy_attention'); find(rows, 'gmail').load.state = 'error';
  result = run(rows, ['gmail', 'youtube']);
  check(result.next.id === 'attention' && result.channels.state === 'partial', 'known attention stays actionable beside another source error');
  rows = readyRows('manager_empty'); find(rows, 'gmail').load.state = 'loading';
  check(run(rows).next.id === 'checking' && run(rows).channels.state === 'loading', 'loading never becomes an empty account inventory');
  rows = readyRows('manager_empty').filter(row => row.id !== 'gmail');
  check(run(rows).next.id === 'check-channels' && run(rows).channels.checkedCount === 0, 'missing intended source remains unchecked');
  rows = readyRows('manager_empty'); rows.push(clone(find(rows, 'gmail')));
  check(run(rows).channels.checkedCount === 0, 'oversized catalog fails closed');
  rows = readyRows('manager_empty').filter(row => row.id !== 'x'); rows.push(clone(find(rows, 'gmail')));
  check(run(rows).channels.state === 'error', 'duplicate source identity fails closed');
  rows = readyRows('manager_empty'); find(rows, 'gmail').counts.readableVisible = -1;
  check(run(rows).channels.state === 'error', 'invalid counts cannot create evidence');

  rows = readyRows('manager_empty');
  let row = find(rows, 'gmail'); row.counts.savedVisible = 1; row.counts.readableVisible = 1;
  result = run(rows);
  check(result.next.id === 'coverage' && result.next.action.kind === 'provider', 'readable access without saved activity opens explicit coverage/sync management');
  row.lastSuccessfulSyncAt = future;
  check(run(rows).next.id === 'coverage' && run(rows).channels.lastSavedActivityAt === null, 'future sync timestamp is not saved activity');
  row.lastSuccessfulSyncAt = prior;
  row.operations = { email: { readReadyVisible: 1, lastSuccessfulSyncAt: prior } };
  check(run(rows).next.id === 'inbox', 'real supported saved mail coverage opens Inbox');
  row.operations = { analytics: { readReadyVisible: 1, lastSuccessfulSyncAt: prior } };
  check(run(rows).next.id === 'analytics', 'analytics coverage offers Analytics independently of Inbox');
  row.operations = { comments: { readReadyVisible: 0, lastSuccessfulSyncAt: prior } };
  check(run(rows).next.id !== 'inbox', 'unreadable comment observation cannot establish an Inbox source');

  rows = readyRows('manager_empty'); row = find(rows, 'tiktok');
  row.counts.savedVisible = 1; row.analyticsAuthorization = 'authorized';
  result = run(rows, ['tiktok'], website([]));
  check(result.next.id === 'website' && result.channels.savedActivityCount === 0, 'generic analytics grant does not establish observations or Inbox coverage');
  check(result.channels.readableCount === null, 'generic source keeps unknown readable count');

  rows = readyRows('manager_empty');
  find(rows, 'tiktok').counts.savedVisible = 1;
  result = run(rows, ['tiktok'], website([]));
  check(result.next.id === 'website' && result.website.installationCount === 0, 'empty website routes to actual existing setup');
  result = run(rows, ['tiktok'], website([site(false)]));
  check(result.next.id === 'website' && result.website.enabledCount === 0 && result.website.pausedCount === 1, 'paused website with historical current receipt stays paused');
  check(result.website.currentReceiptCount === 0 && result.website.pausedReceiptCount === 1 && result.website.lastCurrentReceiptAt === null, 'paused receipt is retained separately and never implies enabled collection');
  result = run(rows, ['tiktok'], website([site(true, null)]));
  check(result.next.id === 'website' && result.website.currentReceiptCount === 0 && result.website.waitingCount === 1, 'old history after code rotation cannot prove current installation');
  check(result.website.lastCurrentReceiptAt === null, 'historical lastReceivedAt never leaks into current-code receipt');
  result = run(rows, ['tiktok'], website([site(true, future)]));
  check(result.website.currentReceiptCount === 0, 'future website receipt is not evidence');
  result = run(rows, ['tiktok'], website([site(true)], false));
  check(result.next.id === 'analytics' && result.website.canManage === false, 'reader can review actual measurements without setup mutation claim');
  result = run(rows, ['tiktok'], website([site(true, '2026-01-01T00:00:00Z')], false));
  check(result.next.detail.includes('check available coverage') && !result.next.detail.includes('observations are available'), 'old website receipt cannot claim retained analytics measurements');
  result = run(rows, ['tiktok'], website([], false));
  check(result.next.label === 'View website setup', 'reader-only website prompt describes view access');
  result = run(rows, ['tiktok'], { state: 'error', value: { canManage: true, installations: [site()] } });
  check(result.website.currentReceiptCount === null && result.next.id === 'check-website', 'website failure removes old evidence');
  result = run(rows, ['tiktok'], { state: 'loading', value: null });
  check(result.website.installationCount === null && result.website.label === 'Checking website setup', 'loading website is not no installations');
  result = run(rows, ['tiktok'], website([site(true), site(true, null)]));
  check(result.next.id === 'website' && result.website.currentReceiptCount === 1 && result.website.waitingCount === 1, 'one current receipt does not complete another waiting installation');
  check(result.website.label === 'Some websites are waiting for signals', 'mixed enabled installation state remains visible when another recommendation takes priority');
  result = run(rows, ['tiktok'], website([site(false), site(true, null)]));
  check(result.website.label === 'Waiting for current-code signals' && result.website.currentReceiptCount === 0 && result.website.pausedReceiptCount === 1 && result.website.lastCurrentReceiptAt === null, 'paused sibling receipt cannot mask an enabled waiting installation');
  result = run(rows, ['tiktok'], website([{ enabled: 'yes' }]));
  check(result.website.state === 'error' && result.website.installationCount === null, 'invalid website input cannot establish setup');

  result = summarizeWorkspacePulse({ channels: { providers: readyRows('manager_empty'), checkedAt: future }, intentChannels: intents(['gmail']), now });
  check(result.channels.checkedAt === null, 'future metadata check time is excluded');
  result = summarizeWorkspacePulse({ channels: channels(readyRows('manager_empty')), intentChannels: [...intents(['email', 'gmail', 'unknown']), null], now });
  check(result.channels.intendedCount === 1, 'email alias normalizes, duplicates and unknown intents ignored');
  assert.throws(() => summarizeWorkspacePulse({ now: NaN }), TypeError); checks++;
  return { ok: true, checks, syntheticOnly: true, networkRequests: 0, storageWrites: 0 };
}

console.log(JSON.stringify(runWorkspacePulseStateChecks()));
