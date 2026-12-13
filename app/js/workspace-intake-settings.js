const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const errors = { 400: 'Check the form settings.', 401: 'Sign in again to manage this form.', 403: 'A current workspace owner or administrator can manage this form.', 409: 'These settings changed. Refresh the form before saving again.', 429: 'Please wait before trying again.', 503: 'Form settings are unavailable. Saved submissions were preserved.' };
export function verifiedIntakeShareUrl(form, tenant) {
  const url = new URL(form.shareUrl);
  if (url.origin !== 'https://app.phantomforce.online' || url.pathname !== '/app/intake.html' || url.hash || url.searchParams.getAll('workspace').length !== 1 || url.searchParams.get('workspace') !== tenant || url.searchParams.getAll('form').length !== 1 || url.searchParams.get('form') !== form.formId || [...url.searchParams.keys()].some(key => !['workspace', 'form'].includes(key))) throw Error('The saved contact link could not be verified.');
  return url.href;
}
export function intakeConfigurationView(payload, tenant) {
  if (!payload || payload.ok !== true || payload.tenant_id !== tenant || typeof payload.canManage !== 'boolean') throw Error('The workspace response could not be verified.');
  if (payload.form === null) return { canManage: payload.canManage, form: null };
  const form = payload.form;
  if (!form || !/^[A-Za-z0-9_-]{43}$/u.test(form.formId) || !Number.isSafeInteger(form.version) || form.version < 1 || typeof form.enabled !== 'boolean' || typeof form.title !== 'string' || form.title.length > 120 || typeof form.intro !== 'string' || form.intro.length > 1000 || !Number.isSafeInteger(form.submissionCount) || form.submissionCount < 0 || form.capacity !== 1000 || form.submissionCount > form.capacity || typeof form.privacy?.text !== 'string' || form.privacy.text.length > 3000) throw Error('The form settings could not be verified.');
  if (form.preset !== undefined && form.preset !== 'studio-brief') throw Error('The form type could not be verified.');
  return { canManage: payload.canManage, form: { formId: form.formId, version: form.version, enabled: form.enabled, title: form.title, intro: form.intro, submissionCount: form.submissionCount, capacity: form.capacity, privacy: form.privacy.text, shareUrl: verifiedIntakeShareUrl(form, tenant), ...(form.preset ? { preset: form.preset } : {}) } };
}
export function createWorkspaceIntakeClient({ getTenant, getToken = () => '', getSessionId = () => '', fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {}, key = () => crypto.randomUUID() }) {
  const tenant = getTenant(), identity = () => `${getToken()}|${getSessionId()}`, captured = identity(), controllers = new Set(), createKey = key(); let disposed = false;
  let studioCreateKey;
  const active = () => !disposed && tenant === getTenant() && identity() === captured;
  function destroy() { if (disposed) return; disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.removeEventListener(name, invalidate); eventTarget?.removeEventListener('storage', checkScope); }
  function invalidate() { if (disposed) return; destroy(); onInvalidate(); }
  function checkScope() { if (!active()) invalidate(); }
  for (const name of ['pf:business-switch-start', 'pf:session-change', 'pagehide']) eventTarget?.addEventListener(name, invalidate);
  eventTarget?.addEventListener('storage', checkScope);
  async function request(method, body) {
    if (!active()) { invalidate(); throw Error('The workspace or sign-in changed. Reopen this workspace.'); }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000); controllers.add(controller);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher('/api/business-workspaces/intake', { method, cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { 'x-phantomforce-business': tenant, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { 'x-phantomforce-session': sessionId } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json().catch(() => null);
      if (!active()) { invalidate(); throw Error('The workspace or sign-in changed. Reopen this workspace.'); }
      if (!response.ok || payload?.ok !== true) throw Error(errors[response.status] || 'Form settings could not be loaded. Try again.');
      return intakeConfigurationView(payload, tenant);
    } catch (error) {
      if (error?.name === 'AbortError' || error instanceof TypeError) throw Error('The request was interrupted. Refresh to check saved settings.');
      throw error;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  return {
    load: () => request('GET'),
    create: preset => request('POST', preset === 'studio-brief'
      ? { expectedVersion: 0, idempotencyKey: studioCreateKey ??= key(), preset }
      : { expectedVersion: 0, idempotencyKey: createKey }),
    update: body => request('PATCH', body),
    destroy,
  };
}
export function renderWorkspaceIntakeSettings(root, options) {
  let disposed = false, value = null, busy = false, failure = '', notice = '', draft = null;
  const client = createWorkspaceIntakeClient({ ...options, onInvalidate: () => { disposed = true; root.replaceChildren(); } });
  const active = () => !disposed;

  function sharing(form, brief) {
    return `
      <label class="business-search" style="margin-top:20px;display:block">${brief ? 'Client brief link' : 'Hosted contact form link'}
        <input data-intake-share readonly value="${esc(form.shareUrl)}" style="width:100%;margin-top:8px">
      </label>
      <div class="business-form-footer">
        <button type="button" class="business-button${brief ? ' business-button-primary' : ''}" data-intake-copy>Copy link</button>
        <a class="business-text-button" href="${esc(form.shareUrl)}" target="_blank" rel="noopener noreferrer">${brief ? 'Open brief form' : 'Open hosted form'} ↗</a>
        ${brief ? '<button type="button" class="business-text-button" data-brief-review>Open reviews</button>' : ''}
      </div>
      <p class="business-muted" data-intake-copy-status role="status"></p>`;
  }

  function bindSharing(container, form) {
    container.querySelector('[data-intake-copy]')?.addEventListener('click', async () => {
      if (!active()) return;
      const input = container.querySelector('[data-intake-share]'), status = container.querySelector('[data-intake-copy-status]');
      input.focus(); input.select();
      let message = 'Link copied.';
      try { await navigator.clipboard.writeText(form.shareUrl); }
      catch { message = 'The link is selected. Copy it to share.'; }
      if (active() && status.isConnected) status.textContent = message;
    });
    container.querySelector('[data-brief-review]')?.addEventListener('click', () => { if (active()) options.onOpenReview?.(); });
  }

  function updateReview() {
    if (!active()) return;
    const slot = root.querySelector('[data-brief-next]'), form = value?.form;
    if (!slot || form?.preset !== 'studio-brief') return;
    const state = form.enabled ? options.getReviewState?.(form.formId) || 'unknown' : 'paused';
    if (slot.dataset.state === state) return;
    slot.dataset.state = state;
    if (state === 'ready') {
      slot.innerHTML = `<p class="business-muted">Ready to share. New briefs go to private review.</p>${sharing(form, true)}`;
    } else if (state === 'paused') {
      slot.innerHTML = '<p class="business-muted">Save with the form set to accept briefs. Enable review before sharing it.</p>';
    } else {
      slot.innerHTML = `<p class="business-muted">${state === 'inactive' ? 'Enable review for new submissions before sharing this form.' : 'Check the saved review status before sharing this form.'}</p>
        <button type="button" class="business-button" data-brief-review>Open review setup</button>
        ${form.submissionCount ? '<p class="business-muted">Briefs received before review was enabled are available in Inbox.</p>' : ''}`;
    }
    bindSharing(slot, form);
  }

  function controls(form) {
    const disabled = busy ? 'disabled' : '';
    if (!value) return busy ? '<p role="status">Loading form settings…</p>' : '<p>Refresh to load this workspace’s form settings.</p>';
    if (!value.canManage) return '<p>A workspace owner or administrator can manage the form.</p>';
    if (!form) return `<p class="business-muted">Create one hosted form for this workspace. Use a project brief for client work or a contact form for questions and feedback. It starts paused.</p>
      <div class="business-form-footer">
        <button type="button" class="business-button business-button-primary" data-intake-create="studio-brief" ${disabled}>Draft a project brief form</button>
        <button type="button" class="business-button" data-intake-create="contact" ${disabled}>Create a contact form</button>
      </div>`;
    const fields = draft || form, brief = form.preset === 'studio-brief';
    return `<p class="business-muted"><strong>${form.enabled ? (brief ? 'Accepting briefs' : 'Accepting messages') : 'Paused'}</strong> · ${form.submissionCount} of ${form.capacity} saved submissions</p>
      <form data-intake-settings method="dialog">
        <div class="business-form-grid">
          <label class="business-form-wide">Form title<input name="title" required maxlength="120" value="${esc(fields.title)}" ${disabled}></label>
          <label class="business-form-wide">Introduction<textarea name="intro" rows="3" maxlength="1000" ${disabled}>${esc(fields.intro)}</textarea></label>
          <label class="business-form-wide">${brief ? 'Form availability' : 'Accept new messages'}
            <select name="enabled" ${disabled}>
              <option value="false" ${fields.enabled ? '' : 'selected'}>Paused</option>
              <option value="true" ${fields.enabled ? 'selected' : ''}>${brief ? 'Accept project briefs' : 'Accept questions, reviews and concerns'}</option>
            </select>
          </label>
        </div>
        <p class="business-muted">${esc(form.privacy)}</p>
        <div class="business-form-footer"><button type="submit" class="business-button business-button-primary" ${disabled}>${busy ? 'Saving…' : 'Save form settings'}</button></div>
      </form>
      ${brief ? '<div data-brief-next></div>' : sharing(form, false)}`;
  }

  function paint() {
    if (!active()) return;
    const form = value?.form, brief = form?.preset === 'studio-brief';
    root.innerHTML = `<section class="business-panel" aria-labelledby="workspace-intake-heading">
      <div class="business-panel-heading">
        <div><p class="business-eyebrow">Private website intake</p><h2 id="workspace-intake-heading">${brief ? 'Project brief form' : 'Client intake'}</h2></div>
        ${value || failure ? `<button type="button" class="business-button business-button-small" data-intake-refresh ${busy ? 'disabled' : ''}>Refresh</button>` : ''}
      </div>
      ${failure ? `<p class="business-alert" role="alert">${esc(failure)}</p>` : ''}
      ${notice ? `<p class="business-notice" role="status">${esc(notice)}</p>` : ''}
      ${controls(form)}
    </section>`;
    root.querySelector('[data-intake-refresh]')?.addEventListener('click', () => void refresh());
    root.querySelectorAll('[data-intake-create]').forEach(button => button.addEventListener('click', () => {
      const preset = button.dataset.intakeCreate === 'studio-brief' ? 'studio-brief' : undefined;
      void action(() => client.create(preset), preset ? 'Project brief drafted.' : 'Contact form created and paused.');
    }));
    root.querySelector('[data-intake-settings]')?.addEventListener('submit', event => {
      event.preventDefault(); if (busy || !active() || !value?.form) return;
      const fields = new FormData(event.currentTarget), body = { expectedVersion: value.form.version, title: String(fields.get('title') || '').trim(), intro: String(fields.get('intro') || '').trim(), enabled: fields.get('enabled') === 'true' };
      draft = body; void action(() => client.update(body), brief ? 'Project brief settings saved.' : 'Contact form settings saved.');
    });
    if (brief) updateReview();
    else if (form && value.canManage) bindSharing(root, form);
  }

  async function action(run, message) {
    if (!active() || busy) return; busy = true; failure = ''; notice = ''; paint();
    try {
      const next = await run();
      if (active()) {
        const previous = value?.form;
        value = next; draft = null; notice = message;
        if (next.form?.preset === 'studio-brief' && previous?.enabled !== next.form.enabled) options.onReviewRefresh?.();
      }
    } catch (error) { if (active()) failure = error.message; }
    finally { busy = false; paint(); }
  }
  async function refresh() { await action(() => client.load(), ''); }
  paint(); void refresh();
  return { refresh, updateReview, destroy() { disposed = true; client.destroy(); } };
}
