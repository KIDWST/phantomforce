import { ctx, currentTenantId, session } from './store.js?v=phantom-live-20261211-296';
import { fetchOrgCrm, proposeWorkGraphAction } from './orgs.js?v=phantom-live-20261211-296';
import { buildPromptIntegrityEnvelope } from './prompt-integrity.js?v=phantom-live-20261211-296';

const tenant = 'client-chicagoshots';
const email = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/u;
const escape = value => String(value ?? '').replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const contactName = contact => contact?.name || contact?.company || '';

export function canQueueTemplateEmail(contact) {
  const tags = Array.isArray(contact?.tags) ? contact.tags : [];
  return contact?.ws === tenant && typeof contact.email === 'string' && contact.email.length <= 254 && email.test(contact.email)
    && tags.filter(tag => String(tag).startsWith('consent:')).length === 1 && tags.includes('consent:opt-in');
}

export function readTemplateEmailDraft(result) {
  const content = typeof result === 'string' ? result.trim().replace(/^```(?:json)?\s*|\s*```$/giu, '') : '';
  const draft = JSON.parse(content);
  const subject = typeof draft?.subject === 'string' ? draft.subject.trim() : '';
  const body = typeof draft?.body === 'string' ? draft.body.trim() : '';
  if (!subject || subject.length > 180 || /[\u0000-\u001f\u007f]/u.test(subject) || !body || body.length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) {
    throw new Error('The writer returned an incomplete email.');
  }
  return { subject, body };
}

export function mountTemplateEmail(root, template, { isActive, navigate, returnFocus }) {
  if (root.querySelector('fieldset:disabled') && root.querySelector('[data-template-email-close]:disabled')) return;
  const identity = ctx.session, token = session.token(), database = identity?.database === true;
  const active = () => root.isConnected && isActive() && currentTenantId() === tenant && ctx.session === identity && session.token() === token;
  root.innerHTML = `<section class="template-email" aria-labelledby="template-email-title">
    <header><div><h2 id="template-email-title">Personalize an email</h2><p>${escape(template.title)}</p></div>
    <button type="button" class="business-text-button" data-template-email-close>Close</button></header>
    <form class="template-email-form">
      <fieldset>
        ${database ? '<label>CRM recipient<select name="contact" disabled><option value="">Checking CRM…</option></select></label>' : ''}
        <label>Person, team, or topic<input name="topic" required maxlength="120" placeholder="Example: Lincoln Park girls’ flag football"></label>
        <label>What should this email cover?<textarea name="context" maxlength="600" rows="3" placeholder="Add the details they should recognize and the next step you want them to take."></textarea></label>
        <button type="submit" class="business-button business-button-primary">Write with Phantom</button>
        <label>Email subject<input name="subject" maxlength="180"></label>
        <label>Message<textarea name="body" maxlength="5000" rows="7"></textarea></label>
      </fieldset>
      <p data-template-email-status role="status"></p>
      <div class="template-email-actions"><button type="button" class="business-button" data-template-email-copy>Copy draft</button>
        ${database ? '<button type="button" class="business-button" data-template-email-queue disabled>Queue for approval</button>' : ''}
        <button type="button" class="business-text-button" data-template-email-approvals hidden>Open Studio approvals →</button></div>
      ${database ? '<p class="template-email-note" data-template-email-destination>Select an opted-in CRM contact to queue a reviewed email.</p>' : ''}
    </form>
  </section>`;
  const form = root.querySelector('form'), fields = form.elements, fieldset = form.querySelector('fieldset');
  const status = root.querySelector('[data-template-email-status]');
  const queue = root.querySelector('[data-template-email-queue]');
  const copy = root.querySelector('[data-template-email-copy]');
  const approvals = root.querySelector('[data-template-email-approvals]');
  const destination = root.querySelector('[data-template-email-destination]');
  const close = root.querySelector('[data-template-email-close]');
  let contacts = [], busy = false, queued = false;
  const selected = () => contacts.find(row => row.id === fields.contact?.value);
  const message = () => ({ subject: fields.subject.value.trim(), body: fields.body.value.trim() });
  function updateActions() {
    if (!active()) return;
    const contact = selected(), draft = message();
    const valid = Boolean(draft.subject && draft.body);
    fieldset.disabled = busy || queued;
    close.disabled = busy;
    copy.disabled = busy || !valid;
    if (queue) queue.disabled = busy || queued || !valid || !canQueueTemplateEmail(contact);
    if (destination && contact) destination.textContent = canQueueTemplateEmail(contact)
      ? `Recipient ${contact.email} · Delivery requires approval and a verified email sender.`
      : 'This contact needs an email address and recorded opt-in in CRM.';
    else if (destination) destination.textContent = 'Select an opted-in CRM contact to queue a reviewed email.';
  }

  if (database) void fetchOrgCrm().then(result => {
    if (!active()) return;
    if (!result.ok) throw new Error('CRM is unavailable');
    contacts = result.contacts.filter(row => contactName(row));
    fields.contact.replaceChildren(new Option(contacts.length ? 'Type a topic or choose a CRM contact' : 'No saved CRM contacts', ''));
    for (const contact of contacts) fields.contact.append(new Option(contactName(contact), contact.id));
    fields.contact.disabled = !contacts.length;
  }).catch(() => {
    if (active()) fields.contact.replaceChildren(new Option('CRM recipients unavailable', ''));
  });

  form.oninput = updateActions;
  if (fields.contact) fields.contact.onchange = () => {
    fields.topic.value = contactName(selected());
    fields.subject.value = '';
    fields.body.value = '';
    status.textContent = '';
    updateActions();
  };
  close.onclick = () => { if (active() && !busy) { root.replaceChildren(); returnFocus?.focus(); } };
  approvals.onclick = () => { if (active()) navigate('approvals'); };
  copy.onclick = async () => {
    if (!active() || busy || copy.disabled) return;
    const draft = message();
    try {
      await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`);
      if (active()) status.textContent = 'Draft copied.';
    } catch { if (active()) status.textContent = 'Select the email text to copy it.'; }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!active() || busy || queued || !form.reportValidity()) return;
    const topic = fields.topic.value.trim();
    if (!topic) { status.textContent = 'Enter a person, team, or topic.'; return; }
    busy = true;
    updateActions();
    status.textContent = 'Writing a draft…';
    const brief = JSON.stringify({ template: template.title, topic, details: fields.context.value.trim() });
    const prompt = `Write a short, natural email from ChicagoShots based on this brief. Use the topic to personalize it. Use only supplied facts and omit unconfirmed commitments. Return only JSON with subject and body strings. Brief: ${brief}`;
    try {
      const integrity = await buildPromptIntegrityEnvelope(prompt, { messageId: crypto.randomUUID(), conversationId: tenant });
      if (!active()) return;
      const response = await fetch('/phantom-ai/chat', {
        method: 'POST', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(45_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-phantomforce-business': tenant,
          ...(identity?.sessionId ? { 'x-phantomforce-session': identity.sessionId } : {}) },
        body: JSON.stringify({ template_email_draft: true, tenant_id: tenant, workspace_id: tenant, business_name: 'ChicagoShots', message: prompt, prompt_integrity: integrity }),
      });
      const result = await response.json();
      if (!active()) return;
      if (!response.ok || result.ok !== true || result.tenant_id !== tenant) throw new Error('Writer unavailable');
      const draft = readTemplateEmailDraft(result.draft_text);
      fields.subject.value = draft.subject;
      fields.body.value = draft.body;
      status.textContent = 'Draft ready to review.';
    } catch { if (active()) status.textContent = 'The local writer is unavailable. Try again or edit the email below.'; }
    finally { busy = false; updateActions(); }
  };
  if (queue) queue.onclick = async () => {
    if (!active() || busy || queued || queue.disabled) return;
    const contact = selected(), draft = message();
    busy = true;
    updateActions();
    status.textContent = 'Checking recipient and saving for approval…';
    try {
      const crm = await fetchOrgCrm();
      if (!active()) return;
      const current = crm.ok && crm.contacts.find(row => row.id === contact.id);
      if (!canQueueTemplateEmail(current) || current.email !== contact.email) {
        status.textContent = 'Could not confirm this recipient’s current address and permission. Reopen the template to refresh CRM.';
        return;
      }
      const exact = { ...draft, to: [current.email], crmContactId: current.id };
      const hash = await buildPromptIntegrityEnvelope(JSON.stringify(exact), { messageId: crypto.randomUUID(), conversationId: tenant });
      if (!active()) return;
      const result = await proposeWorkGraphAction({
        type: 'email.send', proposedBy: 'user', rationale: 'Send the reviewed ChicagoShots template email.',
        policy: { surface: 'external', reversible: false, requiresApproval: true }, payload: exact,
      }, { idempotencyKey: `template-email:${hash.full_sha256}`, correlationId: `crm-contact:${current.id}`, signal: AbortSignal.timeout(20_000) });
      if (!active()) return;
      const action = result.action;
      if (!result.ok || action?.tenantId !== tenant || !action.id || action.type !== 'email.send' || action.approval?.required !== true) throw new Error('Approval receipt unavailable');
      queued = true;
      approvals.hidden = false;
      status.textContent = action.status === 'awaiting_approval' ? 'Queued for approval.' : 'This exact email is already in Studio approvals. Open it to check its status.';
    } catch { if (active()) status.textContent = 'Could not confirm the approval. Retry this draft to check the same request.'; }
    finally { busy = false; updateActions(); }
  };
  updateActions();
  fields.topic.focus();
}
