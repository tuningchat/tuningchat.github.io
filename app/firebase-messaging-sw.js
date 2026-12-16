// Hintergrund-Dienst der Web-App: zeigt Push-Benachrichtigungen, auch wenn TuningChat geschlossen ist
// (iPhone/iPad: ab iOS 16.4, wenn die Web-App über „Zum Home-Bildschirm“ installiert wurde).
// Die Firebase-Konfiguration wird beim Bauen (GitHub Actions) aus config/firebase.json eingesetzt.
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({"apiKey":"AIzaSyAKUKy1Ra0Rk9vw0YI6uAJeuj2wqj8qe7o","authDomain":"tuningchat-5a16a.firebaseapp.com","projectId":"tuningchat-5a16a","messagingSenderId":"214755413523","appId":"1:214755413523:web:1f38663f4e2c651e7db9e6"});
firebase.messaging();

// Antippen öffnet (oder holt) die Web-App
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const scope = self.registration.scope;
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(scope) && 'focus' in c) return c.focus();
      }
      return clients.openWindow(scope);
    }),
  );
});
