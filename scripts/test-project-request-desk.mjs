import assert from 'node:assert/strict';
import { projectRequestDeskSummary } from '../app/js/project-request-desk.js';
import { projectRequestReplyDraft, projectRequestReplyMailto } from '../app/js/project-request-reply.js';
import { projectDetailFixture, projectFixture } from './test-project-booking-client.mjs';
let checks=0;const check=(value,label)=>{assert.ok(value,label);checks++;};
const raw=projectFixture(),first=raw.submissions[0];
raw.submissions=[{...first,summary:{...first.summary,name:'Original A',projectType:'Sports or athlete',dateStart:'2026-02-28'},stage:'new',sportsCoverage:'multi-date',sourceEvidence:{campaign:'gridiron-queens',source:'instagram',medium:'organic-social',content:'gq-media-reel-1',landingPath:'/sports'}},{...structuredClone(first),id:'T'.repeat(43),summary:{...first.summary,name:'Original B',projectType:'Wedding',dateStart:'2026-02-30'},stage:'reviewing'},{...structuredClone(first),id:'U'.repeat(43),summary:{...first.summary,name:'Original C',dateStart:''},stage:'booked'}];
raw.counts={totalSubmissions:103,returnedSubmissions:3,offset:100,nextOffset:null};
const before=JSON.stringify(raw),summary=projectRequestDeskSummary(raw);
check(summary.totalSaved===103&&summary.loaded===3,'total source coverage and loaded-page counts remain separate');
check(summary.dated===1,'invalid or flexible dates cannot count as dated requests');
check(summary.stages.new===1&&summary.stages.reviewing===1&&summary.stages.booked===1,'stage counts describe only the loaded page and retain booked without reservation inference');
check(projectRequestDeskSummary(raw,{query:'  original b  '}).rows[0].id==='T'.repeat(43),'search is case-insensitive over the loaded page');
check(projectRequestDeskSummary(raw,{query:'wedding',stage:'new'}).rows.length===0,'stage and search combine without changing the saved source');
check(projectRequestDeskSummary(raw,{query:'league or tournament'}).rows[0]?.id===first.id,'Search includes the readable Sports booking path.');
check(projectRequestDeskSummary(raw,{query:'gq-media-reel-1'}).rows[0]?.id===first.id,'Search can find a request by its per-post tracking label.');
check(projectRequestDeskSummary(raw,{query:'one game'}).rows.length===0,'Search does not infer a path from saved dates or legacy project types.');
check(projectRequestDeskSummary(raw,{stage:'booked'}).rows.length===1,'booked remains a readable saved review stage');
check(JSON.stringify(raw)===before,'filtering never mutates original source');
check(projectRequestDeskSummary(null).totalSaved===null,'unavailable source remains unknown');
check(projectRequestDeskSummary({...raw,submissions:[],counts:{totalSubmissions:0}}).totalSaved===0,'verified empty total remains zero');
check(!projectRequestDeskSummary(raw,{query:'unknown'}).rows.length,'no-match does not invent source records');
const original = projectDetailFixture().submission;
const replySource = structuredClone(original);
const savedAddress = 'Casey_O+league@example.invalid';
replySource.formSnapshot.fields.find(field => field.role === 'email').id = 'reply_address';
replySource.answers.reply_address = savedAddress;
replySource.answers.email = 'unrelated@example.invalid';
replySource.summary.email = 'reporting-summary@example.invalid';
replySource.answers.reference = 'https://private.example/schedule';
replySource.answers.phone = '555-0100';
const sourceBefore = structuredClone(replySource);
const draft = projectRequestReplyDraft(replySource);

check(draft.to === savedAddress && draft.subject === 'Your ChicagoShots project request',
  'the draft addresses only the original email-role answer under its snapshot field ID');
check(draft.body.startsWith('Hi Synthetic client,\r\n\r\n') && draft.body.includes('We received your project request'),
  'the reply acknowledges the original request and can greet a plainly formatted contact');
check(draft.body.includes('You listed Jan 3, 2020 to Jan 5, 2020 as your requested dates.') &&
  !draft.body.includes('preferred date') && draft.body.includes('What venue or city'),
  'a valid requested range is acknowledged and only the missing venue is requested');
check(!draft.body.includes('What would you like photographed or filmed') &&
  !draft.body.includes('Full original brief') && !draft.body.includes('private.example') &&
  !draft.body.includes('555-0100') && !draft.body.includes('unrelated@example.invalid') &&
  !draft.body.includes('reporting-summary@example.invalid') &&
  !/reservation|(?:date|dates) confirmed|available|\$[0-9]/iu.test(draft.body),
  'the default reply excludes private answers, links, pricing and reservation claims');
assert.deepEqual(replySource, sourceBefore, 'drafting is a pure read');

const complete = structuredClone(replySource);
complete.formSnapshot.fields.push({ id: 'court_name', type: 'text', role: 'location', visible: true });
complete.answers.court_name = 'A supplied venue';
delete complete.answers.last_date;
const completeDraft = projectRequestReplyDraft(complete);
check(completeDraft.body.includes('You listed Jan 3, 2020 as your requested date.') &&
  !completeDraft.body.includes('preferred date') && !completeDraft.body.includes('venue or city') &&
  !completeDraft.body.includes(complete.answers.court_name),
  'the reply acknowledges a single requested date and does not repeat or request the supplied venue');

const missing = structuredClone(original);
missing.answers.name = 'Hi\r\nBcc: other@example.invalid';
missing.answers.date = '2026-02-30';
delete missing.answers.deliverables;
delete missing.answers.brief;
const missingDraft = projectRequestReplyDraft(missing);
check(missingDraft.body.startsWith('Hi,\r\n') && !missingDraft.body.includes('Bcc:') &&
  !missingDraft.body.includes('Feb 30') && missingDraft.body.includes('Could you share your preferred date or date range?') &&
  missingDraft.body.includes('What venue or city should we plan around?') &&
  missingDraft.body.includes('What would you like photographed or filmed?'),
  'invalid dates and unsafe greetings are omitted while the missing details get specific questions');

const briefOnly = structuredClone(missing);
briefOnly.answers.brief = 'Some project detail, kept internal.';
check(!projectRequestReplyDraft(briefOnly).body.includes('What would you like photographed or filmed?'),
  'an original brief alone is enough to omit the broad coverage question');

for (const malformed of [
  item => { delete item.answers.reply_address; },
  item => { item.answers.reply_address = ''; },
  item => { item.answers.reply_address = 'name@example.invalid,other@example.invalid'; },
  item => { item.answers.reply_address = 'name@example.invalid\r\nBcc: other@example.invalid'; },
  item => { item.answers.reply_address = 'Display Name <name@example.invalid>'; },
  item => { item.formSnapshot.fields.find(field => field.role === 'email').visible = false; },
  item => { item.formSnapshot.fields.find(field => field.role === 'email').type = 'text'; },
  item => { delete item.formSnapshot.fields.find(field => field.role === 'email').role; },
  item => { item.formSnapshot.fields.push({ id: 'second_address', type: 'email', role: 'email', visible: true }); },
  item => { item.formSnapshot.fields.push({ id: 'reply_address', type: 'text', visible: true }); },
]) {
  const bad = structuredClone(replySource);
  malformed(bad);
  check(projectRequestReplyDraft(bad) === null, 'missing or ambiguous original address never falls back or guesses');
}
check(projectRequestReplyDraft({ summary: { email: savedAddress } }) === null,
  'an index summary or imported contact is insufficient to make a draft');

const editedMessage = 'Thanks & happy to help.\n\nA second line with + and ?.';
const mailto = new URL(projectRequestReplyMailto(draft, editedMessage));
check(mailto.protocol === 'mailto:' && decodeURIComponent(mailto.pathname) === savedAddress &&
  mailto.pathname.includes('%2B') && Array.from(mailto.searchParams.keys()).join(',') === 'subject,body' &&
  mailto.searchParams.get('subject') === draft.subject &&
  mailto.searchParams.get('body') === editedMessage.replace(/\n/gu, '\r\n'),
  'the explicit email link encodes the one recipient, exact subject and edited plain-text body');

const bodyLikeHeader = new URL(projectRequestReplyMailto(draft, 'A body line\r\nBcc: other@example.invalid'));
check(bodyLikeHeader.searchParams.get('body').endsWith('Bcc: other@example.invalid') &&
  !bodyLikeHeader.searchParams.has('bcc'),
  'a header-shaped line in editable message text remains in the body');

for (const [candidate, body] of [
  [{ ...draft, to: 'name@example.invalid;other@example.invalid' }, draft.body],
  [{ ...draft, subject: 'Valid\r\nBcc: other@example.invalid' }, draft.body],
  [{ ...draft, subject: ' \t' }, draft.body],
  [{ ...draft, subject: 'a'.repeat(161) }, draft.body],
  [draft, 'A body with a \x00 control'],
  [draft, ' '],
  [draft, '🎞'.repeat(170)],
  [null, draft.body],
]) {
  check(projectRequestReplyMailto(candidate, body) === '', 'invalid or overlong mailto uses copy-only handling');
}

console.log(JSON.stringify({ok:true,checks,fixtureOnly:true}));
