/*
 * Chickentown staff dashboard — service worker
 *
 * Purpose: cache only the static app shell so the dashboard UI loads when the
 * network is flaky. Supabase REST/Auth calls are NEVER cached or intercepted:
 * they stay network-only so staff always see current submissions and edits.
 *
 * Bump CACHE_VERSION when changing any cached file so old shells are evicted.
 */
'use strict';

var CACHE_PREFIX = 'rbf-staff-shell-';
var CACHE_VERSION = CACHE_PREFIX + 'v42';
var APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './config.example.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(function (cache) { return cache.addAll(APP_SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (key) {
          // Only remove our own old versions, never another app's caches.
          return key !== CACHE_VERSION && key.indexOf(CACHE_PREFIX) === 0;
        }).map(function (key) { return caches.delete(key); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url = new URL(request.url);
  // Supabase (and any other origin) stays network-only — no stale plant data.
  if (url.origin !== self.location.origin) return;
  // Config is injected at deploy time; always fetch it fresh.
  if (url.pathname.split('/').pop() === 'config.js') return;

  event.respondWith(networkFirst(request));
});

function networkFirst(request) {
  var cachePromise = caches.open(CACHE_VERSION);
  return fetch(request).then(function (response) {
    if (response && response.ok) {
      cachePromise.then(function (cache) {
        // A failed cache write must not break the page.
        return cache.put(request, response.clone()).catch(function () { return null; });
      }).catch(function () { return null; });
    }
    return response;
  }).catch(function (error) {
    return cachePromise.then(function (cache) {
      return cache.match(request).then(function (cached) {
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return cache.match('./index.html').then(function (shell) {
            return shell || Response.error();
          });
        }
        return Response.error();
      });
    }).catch(function () { return Response.error(); });
  });
}
