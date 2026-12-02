/* Executed in a fresh process for EACH real phase checkout. The data root is
 * shared in place; only these synthetic fixture-control receipts are JSON. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { checkpointGoogleProvider } from './checkpoint-google-provider.mjs';

const [phase, sourceInput, dataInput] = process.argv.slice(2), source = resolve(sourceInput), data = resolve(dataInput), within = relative(resolve(tmpdir()), data);
assert.ok(within && !within.startsWith('..') && !isAbsolute(within), 'Only an OS-temp synthetic state root is permitted');
const load = name => import(pathToFileURL(join(source, 'server/src', name + '.ts')).href);
const [graph, intake, authorityModule, storage, gmailModule] = await Promise.all([load('workforce/work-graph'), load('business-workspaces/workspace-intake-store'), load('workforce/workforce-authority'), load('workforce/work-graph-storage'), load('connectors/native-gmail-runtime')]);
const controlPath = join(data, 'fixture-control.json'), control = phase === 'base' ? { clock: Date.now(), authority: { role: 'owner', expired: false }, bindings: {}, keys: {} } : JSON.parse(await readFile(controlPath, 'utf8'));
const nonce = () => randomBytes(32).toString('base64url'), tenantId = 'hot-flash-docs', graphRoot = join(data, 'graph'), intakeRoot = join(data, 'intake'), userId = 'fixture-owner', authSessionId = 'fixture-owner-session-123456';
let checks = 0;
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; }, check = (value, message) => { assert.ok(value, message); checks++; };
const denied = async work => { await assert.rejects(work); checks++; };
const session = () => !control.authority.expired ? { id: 'db:' + authSessionId, authSessionId, userId, label: 'Synthetic checkpoint owner', role: 'client', memberships: ['hot-flash-docs', 'gridiron-queens'].map(orgId => ({ orgId, orgName: 'Synthetic', role: control.authority.role })) } : undefined;
const authority = authorityModule.createWorkforceAuthority({ now: () => control.clock, loadLogin: async () => session(), loadEnablingUser: async (id, tenant) => ({ userId: id, tenantId: tenant, role: control.authority.role, canWrite: true }) });
const actor = tenant => ({ tenantId: tenant, userId, authSessionId });
async function lease(tenant = tenantId) { return authority.interactive(actor(tenant), 'manage'); }
async function newTask(label, tenant = tenantId) {
  const access = { root: intakeRoot, authorize: async () => (await lease(tenant)).authorize() };
  let form = await intake.getWorkspaceIntake(tenant, access);
  if (!form) { form = (await intake.createWorkspaceIntake(tenant, { expectedVersion: 0, idempotencyKey: nonce() }, access)).form; await intake.patchWorkspaceIntake(tenant, { expectedVersion: form.version, enabled: true }, access); }
  const formId = form.formId, receipt = await intake.submitWorkspaceIntake(tenant, formId, { idempotencyKey: nonce(), kind: 'question', name: 'Private synthetic visitor', email: 'synthetic@example.test', message: 'Private synthetic submission ' + label, startedAt: Date.now() - 3000, website: '' }, { root: intakeRoot });
  const current = await lease(tenant);
  const result = await intake.withHostedIntakeSource({ tenantId: tenant, formId, root: intakeRoot, authorize: current.authorize }, snapshot => { const proof = snapshot.source(receipt.receiptId); return graph.commitHostedIntakeFollowup({ tenantId: tenant, root: graphRoot, actorId: userId, activationId: 'A'.repeat(43), workflowId: 'hosted_followup', definitionDigest: 'e'.repeat(64), formId, submissionId: proof.submissionId, sourceDigest: proof.contentHash, sourceProof: proof, admit: async () => { await current.authorize(); }, assertCurrent: snapshot.assertCurrent }); });
  control.bindings[result.taskId] = { tenantId: tenant, formId, submissionId: result.submissionId, sourceDigest: result.sourceDigest }; return result;
}
async function guard(taskId) {
  const binding = control.bindings[taskId], current = await lease(binding.tenantId), expectedHostedSource = { formId: binding.formId, submissionId: binding.submissionId, sourceDigest: binding.sourceDigest };
  const original = await intake.readHostedIntakeWorkflowSubmission({ tenantId: binding.tenantId, formId: binding.formId, submissionId: binding.submissionId, contentHash: binding.sourceDigest }, { root: intakeRoot, authorize: current.authorize });
  const fence = await intake.prepareHostedIntakeSubmissionViewFence(original);
  return { current, expectedHostedSource, assertCurrent() { current.assertCurrent(); fence.assertCurrent(); } };
}
async function command(taskId, decision, expectedRevision, requestId, crash = false) {
  const binding = control.bindings[taskId], proof = await guard(taskId); let admissions = 0;
  return graph.decideHostedIntakeFollowupTask({ tenantId: binding.tenantId, root: graphRoot, actorId: userId, taskId, decision, expectedRevision, requestId, expectedHostedSource: proof.expectedHostedSource,
    admit: async () => { await proof.current.authorize(); if (crash && ++admissions === 3) process.exit(77); }, assertCurrent: proof.assertCurrent });
}
if (phase === 'crash') { await command(control.peer.taskId, 'handle', 1, control.keys.crash, true); throw Error('Expected interrupted writer exit'); }
const gmail = await checkpointGoogleProvider({ root: join(data, 'google'), createRuntime: gmailModule.createNativeGmailRuntime, authority: control.authority, now: () => control.clock });
const savedFetch = globalThis.fetch; globalThis.fetch = async () => { throw Error('No external network is permitted'); };
try {
  if (phase === 'base') {
    control.mailA = await gmail.connect('mailbox-a'); control.mailB = await gmail.connect('mailbox-b');
    await gmail.runtime.sync(gmail.ctx, control.mailA.connectionId, { expectedConnectionVersion: control.mailA.connectionVersion });
    await gmail.runtime.sync(gmail.ctx, control.mailB.connectionId, { expectedConnectionVersion: control.mailB.connectionVersion });
    control.pending = await gmail.runtime.start(gmail.ctx, { ...gmail.startBody, startRequestId: nonce() });
    control.first = await newTask('original'); control.sibling = await newTask('sibling'); control.peer = await newTask('interrupted-peer', 'gridiron-queens');
    control.keys = { handle: nonce(), reopen: nonce(), crash: nonce() };
    equal((await gmail.runtime.list(gmail.ctx)).mailboxes.map(row => row.id).sort(), [control.mailA.connectionId, control.mailB.connectionId].sort(), 'Base installed two independently identified encrypted mailbox records');
    equal((await graph.listHostedIntakeFollowups({ tenantId, root: graphRoot })).length, 2, 'Base saved both canonical follow-ups');
  } else {
    control.clock += 1000;
    const listing = await gmail.runtime.list(gmail.adminCtx), expected = phase === 'candidate' ? [control.mailA.connectionId, control.mailB.connectionId] : [control.mailB.connectionId];
    equal(listing.mailboxes.map(row => row.id).sort(), expected.sort(), 'Actual phase runtime preserves current installed sibling identity without resurrecting a disconnected mailbox');
    check((await gmail.runtime.messages(gmail.adminCtx, control.mailB.connectionId)).items.length === 1, 'Current phase reads the original encrypted sibling cache');
    check((await graph.listHostedIntakeFollowups({ tenantId, root: graphRoot })).some(row => row.taskId === control.sibling.taskId), 'An independent canonical task survives each source-code phase');
    if (phase === 'candidate') {
      const proof = await guard(control.first.taskId);
      await graph.decideWorkAction({ tenantId, root: graphRoot, actor: userId, actionId: control.first.reviewActionId, decision: 'approve', expectedHostedSource: proof.expectedHostedSource, admit: async () => { await proof.current.authorize(); }, assertCurrent: proof.assertCurrent });
      const handled = await command(control.first.taskId, 'handle', 1, control.keys.handle); control.handleReceipt = handled.decision;
      equal([handled.replayed, handled.run.taskStatus, handled.run.taskRevision], [false, 'done', 2], 'Candidate records a genuine handled task and immutable original nonce receipt');
      control.unrelated = await graph.proposeWorkAction({ tenantId, root: graphRoot, actor: userId, idempotencyKey: 'checkpoint-unrelated-task', action: { type: 'task.create', proposedBy: 'system', rationale: 'Synthetic unrelated work', policy: { surface: 'internal', reversible: true, requiresApproval: false }, payload: { title: 'Unrelated current work', priority: 'medium' } } });
      await gmail.runtime.disconnect(gmail.ctx, control.mailA.connectionId, { expectedConnectionVersion: control.mailA.connectionVersion });
      await denied(gmail.runtime.messages(gmail.ctx, control.mailA.connectionId));
      equal((await gmail.runtime.list(gmail.ctx)).mailboxes.map(row => row.id), [control.mailB.connectionId], 'Disconnect and cache deletion do not retire the sibling mailbox');
    } else {
      const runs = await graph.listHostedIntakeFollowups({ tenantId, root: graphRoot }), first = runs.find(row => row.taskId === control.first.taskId);
      equal(first.taskStatus, phase === 'rollback' ? 'done' : 'open', 'Rollback/return read genuine current task status rather than prior deployment state');
      equal(first.taskDecisions.find(row => row.requestId === control.keys.handle), control.handleReceipt, 'The original handled command and receipt survive rollback and return');
      check((await graph.getWorkGraphDocument(tenantId, 'fixture', graphRoot)).tasks.some(row => row.title === 'Unrelated current work'), 'Later unrelated work is never replaced by a deployment snapshot');
      const plan = storage.inspectHostedIntakeGraphRecovery({ tenantId: 'gridiron-queens', root: graphRoot }); equal(plan.status, 'attention', 'Interrupted manual-command residue stays Attention, never borrowed creation recovery');
      const residue = (await readdir(graphRoot)).filter(name => name.startsWith('gridiron-queens.json') && name.endsWith('.pending')); equal(residue.length, 1, 'The interrupted pending bytes remain present across both phases');
      if (phase === 'rollback') {
        const replay = await command(control.first.taskId, 'handle', 1, control.keys.handle); equal([replay.replayed, replay.decision], [true, control.handleReceipt], 'Actual rollback code replays the original receipt without repeating the action');
        const reopened = await command(control.first.taskId, 'reopen', 2, control.keys.reopen); equal([reopened.run.taskStatus, reopened.run.taskRevision], ['open', 3], 'Rollback code can record new canonical work using compatible schemas');
        const original = await command(control.first.taskId, 'handle', 1, control.keys.handle); equal([original.run.taskStatus, original.run.taskRevision, original.decision], ['open', 3, control.handleReceipt], 'Lost original response returns CURRENT reopened state and its original command receipt');
        control.clock += 20 * 60_000;
        await denied(gmail.runtime.complete(gmail.ctx, { recordId: control.pending.recordId, attemptId: control.pending.attemptId, attemptVersion: control.pending.attemptVersion, expectedConnectionVersion: control.pending.connectionVersion, state: new URL(control.pending.authorizationUrl).searchParams.get('state'), code: 'fixture-expired-code-must-never-exchange' }));
        control.authority.role = 'member';
      } else {
        await denied(command(control.first.taskId, 'handle', 3, nonce()));
        await denied(gmail.runtime.messages(gmail.ctx, control.mailB.connectionId));
        equal(control.authority.role, 'member', 'Return does not restore an older owner membership');
        control.authority.expired = true; await denied(authority.interactive(actor(tenantId), 'read')); await denied(gmail.runtime.list(gmail.ctx));
      }
    }
    equal(gmail.calls.length, 0, 'Reopening, rollback, disconnect and authority refusals perform no token refresh/code replay/provider operation');
  }
  await writeFile(controlPath, JSON.stringify(control));
  console.log(JSON.stringify({ ok: true, phase, checks, source, persistentStore: data, syntheticOnly: true }));
} finally { globalThis.fetch = savedFetch; await gmail.runtime.close(); }
