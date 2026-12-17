/**
 * 股票財務儀表板 PWA - Service Worker (sw.js)
 *
 * 策略：
 * - 導覽（HTML）：network-first，失敗回快取的 index.html
 * - 同源靜態檔：cache-first
 * - CDN GET（字型、Chart.js 等）：runtime cache（stale-while-revalidate）
 * - 絕不快取 POST 與 script.google.com 請求（交易資料一律即時向後端取得）
 */
'use strict';

var CACHE_VERSION = 'v1';
var SHELL_CACHE = 'stock-dashboard-shell-' + CACHE_VERSION;
var RUNTIME_CACHE = 'stock-dashboard-runtime-' + CACHE_VERSION;

var APP_SHELL = [
  './',
  'index.html',
  'api.js',
  'manifest.webmanifest',
  'icon.svg'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function (cache) { return cache.addAll(APP_SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== SHELL_CACHE && key !== RUNTIME_CACHE) {
          return caches.delete(key);
        }
        return Promise.resolve(false);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;

  // 絕不快取 POST（所有 API 寫入與查詢都走 POST）
  if (request.method !== 'GET') return;

  var url = new URL(request.url);

  // 絕不快取 Apps Script 後端請求
  if (url.hostname === 'script.google.com' ||
      url.hostname.endsWith('.googleusercontent.com')) {
    return;
  }

  // 導覽請求：network-first，失敗回快取
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(function (response) {
          var copy = response.clone();
          caches.open(SHELL_CACHE).then(function (cache) {
            cache.put('index.html', copy);
          });
          return response;
        })
        .catch(function () {
          return caches.match('index.html', { ignoreSearch: true });
        })
    );
    return;
  }

  // 同源靜態檔：cache-first
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then(function (cached) {
        if (cached) return cached;
        return fetch(request).then(function (response) {
          if (response && response.ok) {
            var copy = response.clone();
            caches.open(SHELL_CACHE).then(function (cache) {
              cache.put(request, copy);
            });
          }
          return response;
        });
      })
    );
    return;
  }

  // 跨源 CDN GET：runtime cache（stale-while-revalidate）
  event.respondWith(
    caches.open(RUNTIME_CACHE).then(function (cache) {
      return cache.match(request).then(function (cached) {
        var networkFetch = fetch(request).then(function (response) {
          if (response && (response.ok || response.type === 'opaque')) {
            cache.put(request, response.clone());
          }
          return response;
        }).catch(function () {
          return cached;
        });
        return cached || networkFetch;
      });
    })
  );
});
