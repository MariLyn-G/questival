// Service worker: only shows daily quest reminders. No offline caching.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* plain text */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Your quest is ready', {
    body: data.body || 'A new quest just dropped.',
    tag: 'daily-quest', // a newer reminder replaces an older one
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(c.url).origin === self.location.origin) return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});
