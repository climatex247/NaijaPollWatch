'use strict';

const CACHE_NAME = 'npw-shell-v4';

const APP_FILES = [
    '/',
    '/index.html',
    '/incidents.html',
    '/observations.html',
    '/auth-client.js',
    '/assets/auth-client.js',
    '/assets/js/npw-gps.js',
    '/assets/js/npw-i18n.js',
    '/assets/js/npw-offline.js',
    '/assets/js/npw-incident-offline.js',
    '/assets/js/i18n/en.js'
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(APP_FILES))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys => Promise.all(
            keys
                .filter(key => key.startsWith('npw-shell-') && key !== CACHE_NAME)
                .map(key => caches.delete(key))
        )).then(() => self.clients.claim())
    );
});

// Cache only the explicit static application shell. Never cache arbitrary
// navigation responses or authenticated/private pages returned by the server.
const SHELL_PATHS = new Set(APP_FILES);

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);

    if (request.method !== 'GET' || url.origin !== self.location.origin) {
        return;
    }

    if (url.pathname.startsWith('/api/')) {
        return;
    }

    const isShellFile = SHELL_PATHS.has(url.pathname);

    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).catch(async () => {
                if (isShellFile) {
                    return (await caches.match(url.pathname)) || Response.error();
                }
                // Do not serve a cached authenticated page for an offline
                // navigation. The user can explicitly open the offline shell.
                return (await caches.match('/incidents.html')) ||
                    (await caches.match('/index.html')) ||
                    Response.error();
            })
        );
        return;
    }

    if (!isShellFile) return;

    event.respondWith(
        caches.match(url.pathname).then(cached => cached || fetch(request))
    );
});
