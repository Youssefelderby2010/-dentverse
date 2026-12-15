/* DENTVERSE Web Push Service Worker Extension (Lock-screen privacy safe) */
self.addEventListener('push', (event) => {
  const title = 'DENTVERSE';
  const options = {
    body: 'لديك تحديث جديد في حسابك بالعيادة. افتح التطبيق للاطلاع.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: 'dentverse-update',
    data: { url: '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});
