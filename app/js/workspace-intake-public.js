const kinds = ['question', 'review', 'concern'];
const messages = { 400: 'Check the form fields and try again.', 403: 'Open the original contact form to send your message.', 404: 'This contact form is not accepting messages right now.', 409: 'Your message could not be accepted. The team may need to reopen this form.', 429: 'Too many attempts. Please wait a few minutes before trying again.', 503: 'Delivery is unavailable. Your message has not been confirmed; you can retry.' };
export function intakePublicTarget(search) {
  const query = new URLSearchParams(search), workspace = query.getAll('workspace'), form = query.getAll('form');
  if (workspace.length !== 1 || form.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u.test(workspace[0]) || !/^[A-Za-z0-9_-]{43}$/u.test(form[0])) throw Error('This contact link is incomplete. Ask the team for a new link.');
  return `/api/public/workspace-intake/${encodeURIComponent(workspace[0])}/${encodeURIComponent(form[0])}`;
}
export function createPublicIntakeClient({ search, fetcher = (...args) => fetch(...args) }) {
  const endpoint = intakePublicTarget(search);
  async function request(body) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetcher(endpoint + (body === undefined ? '' : '/submissions'), { method: body === undefined ? 'GET' : 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok !== true) throw Error(messages[response.status] || 'The form could not be reached. Your message has not been confirmed; you can retry.');
      if (body === undefined) {
        const form = payload.form;
        if (!form || typeof form.title !== 'string' || form.title.length > 180 || typeof form.intro !== 'string' || form.intro.length > 2000 || !Array.isArray(form.allowedKinds) || form.allowedKinds.length !== 3 || !kinds.every(kind => form.allowedKinds.includes(kind)) || form.messageMaxLength !== 2000 || typeof form.privacy?.text !== 'string' || form.privacy.text.length > 3000) throw Error('The contact form could not be verified. Please try again later.');
        return { title: form.title, intro: form.intro, privacy: form.privacy.text };
      }
      if (payload.received !== true || typeof payload.receiptId !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/u.test(payload.receiptId) || payload.quotePublished !== false) throw Error('Delivery was not confirmed. Check the form and try again.');
      return { receiptId: payload.receiptId, duplicate: payload.duplicate === true };
    } catch (error) {
      if (error?.name === 'AbortError' || error instanceof TypeError) throw Error('The connection was interrupted. Delivery is unconfirmed; retry the same message to check its receipt.');
      throw error;
    } finally { clearTimeout(timer); }
  }
  return { load: () => request(), submit: body => request(body) };
}
export function mountPublicIntake(root, { search = location.search, fetcher, now = () => Date.now(), key = () => crypto.randomUUID() } = {}) {
  const form = root.querySelector('[data-intake-form]'), status = root.querySelector('[data-intake-status]'), button = form.querySelector('[type=submit]');
  let client, busy = false, loaded = false, completed = false, startedAt = now(), attempt = null;
  const notice = (message, failure = false) => { status.textContent = message; status.setAttribute('role', failure ? 'alert' : 'status'); };
  form.addEventListener('input', () => { if (!busy) attempt = null; });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (!loaded || busy || completed || !form.reportValidity()) return;
    const data = new FormData(form);
    if (!attempt) attempt = Object.freeze({ idempotencyKey: key(), kind: String(data.get('kind')), name: String(data.get('name') || '').trim(), email: String(data.get('email') || '').trim(), message: String(data.get('message') || '').trim(), startedAt, website: String(data.get('website') || '') });
    busy = true; button.disabled = true; for (const control of form.querySelectorAll('input,select,textarea')) control.disabled = true; button.textContent = 'Sending…'; notice('Sending your message…');
    try {
      const result = await client.submit(attempt); completed = true; form.reset(); form.hidden = true; notice('');
      root.querySelector('[data-intake-saved-receipt]').textContent = `Receipt: ${result.receiptId}`;
      root.querySelector('[data-intake-complete]').hidden = false;
    } catch (error) { notice(error.message, true); }
    finally { busy = false; button.disabled = false; for (const control of form.querySelectorAll('input,select,textarea')) control.disabled = false; button.textContent = 'Send privately ↗'; }
  });
  const ready = (async () => {
    try {
      client = createPublicIntakeClient({ search, fetcher }); const config = await client.load();
      root.querySelector('[data-intake-title]').textContent = config.title;
      root.querySelector('[data-intake-intro]').textContent = config.intro;
      root.querySelector('[data-intake-privacy]').textContent = config.privacy;
      document.title = `${config.title} · PhantomForce`; notice(''); loaded = true; startedAt = now(); form.hidden = false;
    } catch (error) { notice(error.message, true); root.querySelector('[data-intake-intro]').textContent = 'Please contact the team through their usual channels.'; }
  })();
  return { ready };
}
if (typeof document !== 'undefined') {
  const root = document.querySelector('[data-workspace-intake]'); if (root) mountPublicIntake(root);
}
