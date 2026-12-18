import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { customRecordEditableValues } from '../app/js/custom-records-workspace.js';
let checks = 0;
const equal = (value, expected, message) => { assert.deepEqual(value, expected, message); checks++; };
const field = (id, type, extra = {}) => ({ id, label: id, type, required: false, options: [], readOnly: false, ...extra });
const type = fields => ({ fields });
equal(customRecordEditableValues(type([field('permission', 'checkbox', { required: true })]), { permission: false }), { permission: false }, 'Required checkbox false remains a recorded value');
equal(customRecordEditableValues(type([field('amount', 'currency'), field('percentage', 'percentage')]), { amount: '12.50', percentage: '25' }), { amount: 12.5, percentage: 25 }, 'Decimal amounts and percentages are not converted or inferred');
equal(customRecordEditableValues(type([field('date', 'date')]), { date: '2028-02-29' }), { date: '2028-02-29' }, 'Actual leap-day values are accepted');
equal(customRecordEditableValues(type([field('tags', 'multi_select', { options: ['one', 'two'] }), field('stage', 'status', { options: ['draft', 'ready'] })]), { tags: ['two', 'one'], stage: 'ready' }), { tags: ['two', 'one'], stage: 'ready' }, 'Choice values remain explicit published options');
equal(customRecordEditableValues(type([field('optional', 'short_text'), field('tags', 'multi_select')]), { optional: '', tags: [] }), {}, 'Optional blanks can be absent');
equal(customRecordEditableValues(type([field('note', 'long_text')]), { note: '<img src=x onerror="bad()">\nLiteral manual text' }), { note: '<img src=x onerror="bad()">\nLiteral manual text' }, 'Field text remains literal, never evaluated');
equal(customRecordEditableValues(type([field('link', 'url')]), { link: 'https://example.test/path?manual=1' }), { link: 'https://example.test/path?manual=1' }, 'URL fields remain saved strings');
equal(customRecordEditableValues(type([field('formula', 'formula'), field('relation', 'relationship'), field('internal', 'short_text', { readOnly: true })]), { formula: 'fetch()', relation: 'private-provider-id', internal: 'overwrite' }), {}, 'Unsupported and read-only values are never submitted');
for (const [definition, raw] of [
  [field('required', 'short_text', { required: true }), { required: '' }],
  [field('date', 'date'), { date: '2026-02-30' }], [field('date', 'date'), { date: '2026-2-1' }],
  [field('amount', 'number'), { amount: 'Infinity' }], [field('amount', 'number'), { amount: '1000000000000001' }],
  [field('tags', 'multi_select', { options: ['one'] }), { tags: ['one', 'one'] }], [field('tags', 'multi_select', { options: ['one'], required: true }), { tags: [] }],
  [field('stage', 'status', { options: [] }), { stage: 'approved' }], [field('stage', 'select', { options: ['draft'] }), { stage: 'published' }],
  [field('link', 'url'), { link: 'javascript:fetch()' }], [field('link', 'url'), { link: 'https://user:password@example.test' }],
  [field('name', 'short_text'), { name: 'x'.repeat(241) }], [field('phone', 'phone'), { phone: 'x'.repeat(81) }],
]) { assert.throws(() => customRecordEditableValues(type([definition]), raw)); checks++; }
const datetime = customRecordEditableValues(type([field('recorded', 'datetime')]), { recorded: '2026-11-29T12:30:00' }).recorded;
equal(datetime, new Date('2026-11-29T12:30:00').toISOString(), 'Local date/time input is explicitly converted to ISO');
const source = readFileSync(new URL('../app/js/customization.js', import.meta.url), 'utf8'), parseSource = source.slice(source.indexOf('function parseObjectFields(value)'), source.indexOf('\nfunction studioCurrent'));
const fields = vm.runInNewContext(parseSource + ';parseObjectFields("Name*:text, Stage:status:draft|ready, Topics:multi_select:sports|podcast")');
equal(JSON.parse(JSON.stringify(fields)).map(field => [field.id, field.type, field.required, field.options]), [['name','short_text',true,[]],['stage','status',false,['draft','ready']],['topics','multi_select',false,['sports','podcast']]], 'The actual Studio builder publishes required fields and usable choices');
const main = readFileSync(new URL('../app/js/main.js', import.meta.url), 'utf8'), comms = main.slice(main.indexOf('  comms: { title: "Inbox"'), main.indexOf('\n  account: { title:', main.indexOf('  comms: { title: "Inbox"')));
let selectedTenant = 'hot-flash-docs', received;
const sandbox = { pendingInboxCategory: { tenantId: selectedTenant, categoryId: 'questions' }, currentTenantId: () => selectedTenant, renderOperationsInbox: (_root, options) => { received = options.initialCategory; }, activeBusinessProfile: () => ({ name: 'Fixture' }), routeWorkspace() {}, navigateBusinessConnection() {}, openSavedProjectRequest() {}, canDraftChicagoShotsMailProject() { return false; }, draftChicagoShotsProjectFromMail() {} };
vm.runInNewContext('({' + comms + '}).comms.render({})', sandbox); equal(received, 'questions', 'Actual main Inbox hook consumes the current workspace category'); equal(sandbox.pendingInboxCategory, null, 'Category navigation is one-shot memory state');
sandbox.pendingInboxCategory = { tenantId: selectedTenant, categoryId: 'questions' }; selectedTenant = 'gridiron-queens'; vm.runInNewContext('({' + comms + '}).comms.render({})', sandbox); equal(received, undefined, 'A different tenant cannot inherit the old category shortcut');
const clearing = main.slice(main.indexOf('for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) window.addEventListener(event, () => {'), main.indexOf('\nfunction openCustomRecordInboxCategory'));
for (const event of ['pf:business-switch-start', 'pf:session-change']) { const window = new EventTarget(), scope = { window, pendingInboxCategory: { tenantId: 'a', categoryId: 'questions' }, pendingCustomRecordFocus: { tenantId: 'a', objectId: 'guests' } }; vm.runInNewContext(clearing, scope); window.dispatchEvent(new Event(event)); equal([scope.pendingInboxCategory, scope.pendingCustomRecordFocus], [null,null], 'Actual main lifecycle clears both queued links on ' + event); }
console.log(JSON.stringify({ ok: true, suite: 'custom-records-workspace', checks, typedManualValues: true, noProviderCalls: true }));
