/*
 * Chickentown cut sheets — service worker.
 *
 * Precaches the app shell so the form works offline after the first visit.
 * Supabase/REST requests are on another origin and are never intercepted.
 *
 * BUMP CACHE_VERSION whenever index.html, styles.css, app.js, the manifest,
 * or config.js changes, so returning visitors get the new shell.
 */
var CACHE_PREFIX = 'chickentown-cutsheets-';
var CACHE_VERSION = CACHE_PREFIX + 'v26';

// config.js is intentionally NOT precached or cached at runtime: it is injected
// at deploy time and the keys can rotate, so it must always be fetched fresh.
var APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      return cache.addAll(APP_SHELL);
    }).then(function () {
      return self.skipWaiting(); // take control without a second reload
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        // Only remove our own old versions, never another app's caches.
        if (key !== CACHE_VERSION && key.indexOf(CACHE_PREFIX) === 0) {
          return caches.delete(key);
        }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // let REST calls go to the network

  // Deploy-time config: bypass the SW cache AND the browser HTTP cache so
  // rotated Supabase keys take effect immediately. The app shell is still
  // precached; config.js was never part of that shell.
  if (url.pathname.split('/').pop() === 'config.js') {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_VERSION).then(function (cache) { cache.put('config.js', copy); });
        }
        return response;
      }).catch(function () { return caches.match('config.js'); })
    );
    return;
  }

  // Navigations: prefer fresh HTML, fall back to the cached shell offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put('./index.html', copy);
          });
        }
        return response;
      }).catch(function () {
        return caches.match('./index.html');
      })
    );
    return;
  }

  // Static assets: cache-first, with a quiet background refresh.
  event.respondWith(
    caches.match(request).then(function (cached) {
      var network = fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put(request, copy);
          });
        }
        return response;
      }).catch(function () {
        return cached; // offline and nothing cached -> resolves undefined
      });
      return cached || network;
    })
  );
});
