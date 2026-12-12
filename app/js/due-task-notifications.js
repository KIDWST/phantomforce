import { createProjectOwnerTransport } from './project-owner-client.js?v=phantom-live-20261212-297';

const CALENDAR_API = '/api/business-workspaces/project-calendar';
const NOTIFICATIONS = '/due-tasks/notifications';
const WORKER = '/app/due-task-push-sw.js';

function validateSettings(data) {
  if (typeof data.available !== 'boolean' || !Array.isArray(data.deviceFingerprints) ||
      data.deviceFingerprints.some(value => !/^[a-f0-9]{64}$/u.test(value)) ||
      data.available && !/^[A-Za-z0-9_-]{87}$/u.test(data.vapidPublicKey)) {
    throw new Error('Phone alert settings could not be verified.');
  }
  return data;
}

function applicationKey(encoded, win) {
  return Uint8Array.from(win.atob(encoded.replaceAll('-', '+').replaceAll('_', '/') + '='), byte => byte.charCodeAt(0));
}

async function fingerprint(endpoint, win) {
  const hash = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function isAppleMobile(win) {
  return /iPhone|iPad|iPod/u.test(win.navigator.userAgent) ||
    win.navigator.platform === 'MacIntel' && win.navigator.maxTouchPoints > 1;
}

export function renderDueTaskNotifications(root, options) {
  if (!root) return { destroy() {}, update() {} };
  const win = root.ownerDocument.defaultView;
  const navigator = win?.navigator;
  const apple = win && isAppleMobile(win);
  const installed = win?.matchMedia?.('(display-mode: standalone)').matches || navigator?.standalone;
  root.innerHTML = '<div class="wcal-phone-alerts"><button type="button" class="business-button" data-task-phone-toggle hidden></button><p class="business-muted" data-task-phone-status role="status"></p></div>';
  const button = root.querySelector('[data-task-phone-toggle]');
  const status = root.querySelector('[data-task-phone-status]');

  if (apple && !installed) {
    status.textContent = 'For iPhone alerts, add PhantomForce to your Home Screen, then open it from there.';
    return { destroy() { root.replaceChildren(); }, update() {} };
  }
  if (!win?.isSecureContext || !navigator?.serviceWorker || !win.PushManager || !win.Notification || !win.crypto?.subtle) {
    status.textContent = 'Phone alerts are unavailable in this browser. Open PhantomForce on a supported phone browser.';
    return { destroy() { root.replaceChildren(); }, update() {} };
  }

  const transport = createProjectOwnerTransport(CALENDAR_API, options);
  let settings, registration, subscription, enrolled = false, busy = false, notice = '', disposed = false;
  const active = () => !disposed && transport.active();
  const storage = navigator.serviceWorker;
  const isWorker = worker => worker?.scriptURL && new URL(worker.scriptURL).pathname === WORKER;
  function paint() {
    if (!active()) return;
    const denied = win.Notification.permission === 'denied';
    button.hidden = (denied && !enrolled) || !settings?.available || !registration;
    button.disabled = busy;
    button.textContent = enrolled ? 'Turn off alerts on this device' : 'Turn on phone alerts';
    if (notice) status.textContent = notice;
    else if (denied) status.textContent = 'Allow PhantomForce notifications in your browser settings to use phone alerts.';
    else if (!settings) status.textContent = 'Checking phone alerts…';
    else if (!settings.available) status.textContent = 'Phone alerts are temporarily unavailable.';
    else if (enrolled && options.getDueState?.() && options.getDueState() !== 'ready') status.textContent = 'Alerts are on. Connect Google Tasks to start receiving them.';
    else if (enrolled) status.textContent = 'Daily alerts on this device at 8:00 a.m. Chicago time, when tasks are due.';
    else status.textContent = 'Get a daily 8:00 a.m. Chicago-time alert when tasks are due.';
  }
  async function refresh() {
    const value = validateSettings(await transport.request(NOTIFICATIONS));
    if (!active()) return;
    const worker = value.available ? await registerWorker() : null;
    const current = worker ? await worker.pushManager.getSubscription() : null;
    const digest = current && await fingerprint(current.endpoint, win);
    if (!active()) return;
    settings = value;
    registration = worker;
    subscription = current;
    enrolled = Boolean(digest && value.deviceFingerprints.includes(digest));
  }
  async function registerWorker() {
    let registration = await storage.getRegistration('/app/');
    if (!isWorker(registration?.active)) {
      // Leave any other worker and its subscription untouched.
      if (registration?.scope === new URL('/app/', win.location.origin).href &&
          registration.active && !isWorker(registration.active)) {
        throw new Error('This browser uses a different PhantomForce worker.');
      }
      await storage.register(WORKER, { scope: '/app/', updateViaCache: 'none' });
      let timer;
      try {
        registration = await Promise.race([
          storage.ready,
          new Promise((_, reject) => { timer = win.setTimeout(() => reject(new Error('Phone alerts could not start on this device.')), 8000); }),
        ]);
      } finally {
        win.clearTimeout(timer);
      }
    }
    if (!isWorker(registration?.active)) throw new Error('Phone alerts could not start on this device.');
    return registration;
  }
  async function toggle() {
    if (busy || !active() || !settings?.available || !registration) return;
    busy = true;
    notice = '';
    paint();
    try {
      if (enrolled && subscription) {
        await transport.request(NOTIFICATIONS + '/unsubscribe', { endpoint: subscription.endpoint });
        if (!active()) return;
        enrolled = false;
        // The confirmed server removal already stops this device's alerts.
        await subscription.unsubscribe().catch(() => false);
        if (active()) subscription = null;
      } else {
        // Safari requires subscribe to run directly in the tap handler.
        const current = subscription || await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationKey(settings.vapidPublicKey, win),
        });
        if (!active()) return;
        const { endpoint, expirationTime, keys } = current.toJSON();
        subscription = current;
        await transport.request(NOTIFICATIONS + '/subscribe', { endpoint, expirationTime, keys });
        if (!active()) return;
        enrolled = true;
      }
    } catch {
      if (active() && win.Notification.permission !== 'denied') notice = 'Could not verify your phone alert change. Try again.';
    } finally {
      busy = false;
      paint();
    }
  }
  button.addEventListener('click', toggle);
  paint();
  void refresh().catch(() => {
    if (active()) notice = 'Could not check phone alerts. Reload Calendar to try again.';
  }).finally(paint);
  return {
    update() { paint(); },
    destroy() {
      if (disposed) return;
      disposed = true;
      transport.destroy();
      button.removeEventListener('click', toggle);
      root.replaceChildren();
    },
  };
}
