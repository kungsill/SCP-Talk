// SCP Talk service worker: shows browser notifications (Web Push) and opens
// the chat when one is clicked. The server never puts chat content in them.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  event.waitUntil(
    (async () => {
      // Someone looking at SCP Talk right now sees the message there; only DING
      // and calls still pop up.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const looking = windows.some((w) => w.visibilityState === 'visible' && w.focused);
      if (looking && !data.urgent) return;
      await self.registration.showNotification(data.title || 'SCP Talk', {
        body: data.body || 'คุณมีข้อความใหม่',
        icon: '/icon-192.png',
        badge: '/favicon-64.png',
        tag: data.tag || undefined,
        renotify: !!data.tag,
        requireInteraction: !!data.urgent,
        vibrate: data.urgent ? [300, 150, 300, 150, 300] : [120],
        data: { url: data.url || '/chats' },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/chats', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin) {
          await w.focus();
          if ('navigate' in w) await w.navigate(url).catch(() => undefined);
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
