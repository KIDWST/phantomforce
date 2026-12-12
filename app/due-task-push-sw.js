/* A push-only service worker. Application requests use the network normally. */
const calendarRoute = '/app/index.html#page/business-calendar';

self.addEventListener('push', event => {
  let body;
  try { body = event.data?.json()?.body; } catch { /* Use the generic notification below. */ }
  event.waitUntil(self.registration.showNotification('PhantomForce tasks', {
    body: typeof body === 'string' && body.length > 0 && body.length <= 140 ? body : 'Open Calendar to check your upcoming tasks.',
    tag: 'phantomforce-due-tasks',
    icon: '/app/assets/phantomforce-app-192.png',
    badge: '/app/assets/brand-phantom-favicon.png',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(calendarRoute, self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const calendar = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname === target.pathname && url.hash === target.hash;
    });
    if (calendar) await calendar.focus();
    else await self.clients.openWindow(target.href);
  })());
});
