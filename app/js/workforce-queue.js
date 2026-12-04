import { createWorkforceClient } from './workforce-client.js?v=phantom-live-20261203-281';

const esc = v => String(v ?? '').replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPE_LABELS = { 'email.draft': 'Email draft', 'email.send': 'Send email', 'intake.review': 'Intake review', 'intake.task.status': 'Follow-up status', 'task.create': 'Create task', 'note.create': 'Create note', 'contact.upsert': 'Update contact', 'calendar.event.propose': 'Calendar proposal', 'calendar.event.commit': 'Calendar event', 'client.access.update': 'Client access', 'client.module.set': 'Client module', 'client.provision': 'Client setup' };
const typeLabel = type => TYPE_LABELS[type] || type.replace(/[._-]+/gu, ' ');
const title = a => String(a.payload.title || a.payload.subject || typeLabel(a.type)).slice(0, 250);
const statusLabel = { awaiting_approval: 'Needs your review', executing: 'Running', verified_complete: 'Verified complete', blocked: 'Blocked', failed: 'Failed', rejected: 'Rejected' };
const time = value => new Date(value).toLocaleString();

export function mountWorkforceQueue(host, options) {
  let snapshot = null, selected = null, busy = false, disposed = false, generation = 0, notice = '', error = '', bulk = false;
  const client = createWorkforceClient({ ...options, onInvalidate() { snapshot = selected = null; error = 'Workspace access changed. Reopen this page to view work.'; generation++; render(); options.onSnapshot?.(null); options.onInvalidate?.(); } });
  const active = () => !disposed && host.isConnected !== false && client.active();
  const manage = () => { try { return active() && options.canManage?.() === true; } catch { return false; } };
  function navigate(route) { if (active()) options.onNavigate?.(route); }
  function openWorkflow(action) { if (active()) options.onOpenWorkflow?.({ kind: 'review', reviewActionId: action.id }); }
  function row(action) {
    return `<article class="wfq-item is-${esc(action.status)}" data-wfq-row="${esc(action.id)}"><div><span class="wfq-type">${esc(typeLabel(action.type))}</span><h4>${esc(title(action))}</h4><p>${esc(action.receipt?.blockedReason || action.rationale)}</p>${action.receipt ? `<small>${action.receipt.verifiedAt ? 'Verified ' + esc(time(action.receipt.verifiedAt)) : 'Result recorded ' + esc(time(action.receipt.createdAt))}</small>` : ''}</div><button type="button" data-wfq-open="${esc(action.id)}">${action.type === 'intake.review' && action.status === 'awaiting_approval' ? 'Review intake' : action.status === 'awaiting_approval' ? 'Review action' : 'View evidence'}</button></article>`;
  }
  function detail() {
    if (!selected) return '';
    const actionable = manage() && selected.status === 'awaiting_approval' && selected.policy.surface === 'internal' && selected.type !== 'intake.review';
    return `<section class="wfq-detail" aria-label="Selected work item"><div class="wfq-detail-head"><div><span>${esc(statusLabel[selected.status])}</span><h3>${esc(title(selected))}</h3></div><button type="button" data-wfq-close>Close details</button></div><p>${esc(selected.rationale)}</p><dl><div><dt>Action</dt><dd>${esc(selected.id)}</dd></div><div><dt>Execution boundary</dt><dd>${selected.policy.surface === 'internal' ? 'Internal workspace record' : 'External action — review in Automations'}</dd></div><div><dt>Last recorded</dt><dd>${esc(time(selected.updatedAt))}</dd></div>${selected.receipt ? `<div><dt>Receipt</dt><dd>${esc(selected.receipt.id)}</dd></div><div><dt>Result</dt><dd>${esc(selected.receipt.summary)}</dd></div>${selected.receipt.remediation ? `<div><dt>Next step</dt><dd>${esc(selected.receipt.remediation)}</dd></div>` : ''}` : ''}</dl><details><summary>Review proposed fields</summary><pre>${esc(JSON.stringify(selected.payload, null, 2))}</pre></details>${selected.type === 'intake.review' ? '<button type="button" data-wfq-intake>Open protected intake review</button>' : actionable ? `<div class="wfq-confirm"><p>Confirm this exact action after reviewing its fields. Approval runs the internal operation; completion requires a server receipt.</p><button type="button" data-wfq-decision="approve" ${busy ? 'disabled' : ''}>Approve &amp; run</button><button type="button" data-wfq-decision="reject" ${busy ? 'disabled' : ''}>Reject</button></div>` : selected.policy.surface === 'external' ? '<button type="button" data-wfq-automation>Open Automations</button>' : ''}</section>`;
  }
  function render() {
    if (disposed) return;
    host.classList.add('workforce-queue');
    if (!active()) { snapshot = selected = null; host.innerHTML = '<div class="wfq-unavailable"><h2>Work queue unavailable</h2><p>Workspace or sign-in changed. Reopen this page to read current work.</p></div>'; return; }
    host.innerHTML = `<header class="wfq-head"><div><p>YOUR PHANTOM WORKFORCE</p><h2>${snapshot ? 'What needs you' : error ? 'Work queue unavailable' : 'Checking current work'}</h2><span>${snapshot ? 'Saved work, current execution and recorded results' : error || 'Reading current work — counts are unknown until verified'}</span></div><div class="wfq-tools"><button type="button" data-wfq-refresh ${busy ? 'disabled' : ''}>${busy ? 'Checking…' : 'Refresh work'}</button><button type="button" data-wfq-automation>Open Automations</button></div></header>${snapshot && error ? `<p class="wfq-error" role="alert">${esc(error)}</p>` : ''}${notice ? `<p class="wfq-notice" role="status">${esc(notice)}</p>` : ''}${snapshot ? `<div class="wfq-stats" aria-label="Work queue states"><div><b>${snapshot.needsYou.length}</b><span>Needs you</span></div><div><b>${snapshot.inMotion.length}</b><span>Running</span></div><div><b>${snapshot.verified.length}</b><span>Recent verified</span></div><div><b>${snapshot.blocked.length}</b><span>Recent blocked</span></div></div><p class="wfq-proof">${snapshot.openTaskCount} open task${snapshot.openTaskCount === 1 ? '' : 's'}. A clear queue does not confirm app connections.</p><details class="wfq-evidence"><summary>Snapshot evidence</summary><p class="wfq-proof">Checked ${esc(time(snapshot.generatedAt))} · Work graph ${snapshot.version} · ${esc(snapshot.checksum.slice(0, 12))}</p></details>${detail()}<div class="wfq-lanes">${[['needsYou', 'Needs your review', 'No approval requests are waiting.'], ['inMotion', 'Running now', 'No actions are currently executing. Ready agents are not running actions.'], ['blocked', 'Blocked or failed', 'No blockers appear in this recent snapshot.'], ['verified', 'Recent verified receipts', 'No verified execution receipts yet.']].map(([key, label, empty]) => `<section class="wfq-lane"><h3>${label}<span>${snapshot[key].length}</span></h3>${snapshot[key].length ? snapshot[key].slice(0, 20).map(row).join('') : `<p class="wfq-empty">${empty}</p>`}${snapshot[key].length > 20 ? `<p>${snapshot[key].length - 20} more items. Open Automations to review the full queue.</p>` : ''}</section>`).join('')}</div>${manage() && snapshot.canApproveAllSafe ? `<details class="wfq-bulk"><summary>Internal batch operations (${snapshot.safeBulkCount})</summary><p>Approve all currently pending internal actions, excluding protected intake reviews. The server checks current authority. New internal actions may have arrived since this snapshot.</p>${bulk ? `<p>Confirm approval of all current safe internal work?</p><button type="button" data-wfq-bulk-confirm ${busy ? 'disabled' : ''}>Confirm approve all safe</button><button type="button" data-wfq-bulk-cancel>Cancel</button>` : '<button type="button" data-wfq-bulk>Review batch approval</button>'}</details>` : ''}` : ''}`;
  }
  async function refresh() {
    if (disposed || !active()) return; const epoch = ++generation; busy = true; selected = null; bulk = false; error = ''; render();
    try { const result = await client.heartbeat(); if (active() && epoch === generation) { snapshot = result; options.onSnapshot?.(result); } }
    catch (failure) { if (active() && epoch === generation) { snapshot = selected = null; error = failure.status === 401 || failure.status === 403 ? 'Current workspace access is required. Sign in again.' : 'Refresh to check saved work. Nothing was sent or marked complete.'; options.onSnapshot?.(null); } }
    finally { if (epoch === generation) { busy = false; render(); } }
  }
  async function open(actionId) {
    if (busy || !active() || !snapshot) return;
    const known = [...snapshot.needsYou, ...snapshot.inMotion, ...snapshot.verified, ...snapshot.blocked].find(a => a.id === actionId); if (!known) return;
    if (known.type === 'intake.review' && known.status === 'awaiting_approval') { openWorkflow(known); return; }
    const epoch = ++generation; busy = true; error = ''; render();
    try { const action = await client.action(actionId); if (active() && epoch === generation) { selected = action; render(); host.querySelector('.wfq-detail')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); } }
    catch { if (active() && epoch === generation) { selected = null; error = 'This action could not be verified. Refresh before reviewing it.'; } }
    finally { if (epoch === generation) { busy = false; render(); } }
  }
  async function decide(decision) {
    if (busy || !manage() || !selected) return; const action = selected, epoch = ++generation; busy = true; error = ''; notice = ''; render();
    try { const result = await client.decide(action, decision); if (!active() || epoch !== generation) return; notice = result.receipt ? result.receipt.summary : `Decision recorded: ${statusLabel[result.status]}.`; }
    catch { if (active() && epoch === generation) notice = 'Decision response unavailable. Refresh the saved work before trying again. Nothing was marked complete locally.'; }
    finally { if (active() && epoch === generation) { busy = false; await refresh(); } }
  }
  async function approveAll() {
    if (busy || !manage() || !bulk) return; busy = true; bulk = false; const epoch = ++generation; render();
    try { const actions = await client.decideAllSafe(); if (active() && epoch === generation) notice = `${actions.length} internal action result${actions.length === 1 ? '' : 's'} recorded. Review individual receipts below.`; }
    catch { if (active() && epoch === generation) notice = 'Batch response unavailable. Refresh the saved work before retrying; no completion was inferred.'; }
    finally { if (active() && epoch === generation) { busy = false; await refresh(); } }
  }
  function click(event) {
    const button = event.target.closest?.('button'); if (!button || !host.contains(button) || button.disabled || !active()) return;
    if (button.hasAttribute('data-wfq-refresh')) void refresh();
    else if (button.hasAttribute('data-wfq-open')) void open(button.dataset.wfqOpen);
    else if (button.hasAttribute('data-wfq-close')) { selected = null; render(); }
    else if (button.hasAttribute('data-wfq-intake') && selected) openWorkflow(selected);
    else if (button.hasAttribute('data-wfq-automation')) navigate('automation');
    else if (button.hasAttribute('data-wfq-decision')) void decide(button.dataset.wfqDecision);
    else if (button.hasAttribute('data-wfq-bulk')) { bulk = true; render(); }
    else if (button.hasAttribute('data-wfq-bulk-cancel')) { bulk = false; render(); }
    else if (button.hasAttribute('data-wfq-bulk-confirm')) void approveAll();
  }
  host.addEventListener('click', click); render(); void refresh();
  return Object.freeze({ refresh, destroy() { if (disposed) return; disposed = true; generation++; snapshot = selected = null; client.destroy(); host.removeEventListener('click', click); host.replaceChildren(); options.onSnapshot?.(null); } });
}
