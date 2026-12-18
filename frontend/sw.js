'use strict';

// Increment this when the offline application shell changes.
const CACHE_NAME = 'npw-shell-v4';
const MAP_CACHE_NAME = 'npw-map-assets-v1';
const TILE_CACHE_NAME = 'npw-map-tiles-v1';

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
    '/assets/js/i18n/en.js',
    '/assets/css/npw-brand.css?v=3'
];

// Only cache public, non-personal map libraries and standard OSM raster tiles.
// API responses, authenticated pages, reports and member data are never cached here.
const MAP_ASSETS = [
    'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
    'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'
];
const MAP_ASSET_HOSTS = new Set(['cdn.jsdelivr.net']);
const TILE_HOSTS = new Set([
    'a.tile.openstreetmap.org',
    'b.tile.openstreetmap.org',
    'c.tile.openstreetmap.org'
]);
const MAX_TILE_ENTRIES = 250;

async function trimTileCache(cache) {
    const keys = await cache.keys();
    const excess = keys.length - MAX_TILE_ENTRIES;
    if (excess > 0) {
        await Promise.all(keys.slice(0, excess).map(key => cache.delete(key)));
    }
}

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const shell = await caches.open(CACHE_NAME);
        await shell.addAll(APP_FILES);

        // CDN availability must not prevent the reporting page from installing.
        const mapAssets = await caches.open(MAP_CACHE_NAME);
        await Promise.all(MAP_ASSETS.map(async asset => {
            try {
                const response = await fetch(asset, { mode: 'cors' });
                if (response.ok) await mapAssets.put(asset, response);
            } catch (_) {
                // The map library can still be cached on its first successful visit.
            }
        }));

        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys
            .filter(key => key.startsWith('npw-shell-') && key !== CACHE_NAME)
            .map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    const sameOrigin = url.origin === self.location.origin;

    // Never cache API traffic: incident data and authentication must be live.
    if (sameOrigin && url.pathname.startsWith('/api/')) return;

    // Cache-first for the Leaflet library; network response is stored for later
    // offline visits. Cross-origin caching is limited to the known public CDN.
    if (MAP_ASSET_HOSTS.has(url.hostname) &&
        url.hostname === 'cdn.jsdelivr.net' &&
        /\/leaflet@1\.9\.4\/dist\/leaflet\.(?:css|js)$/.test(url.pathname)) {
        event.respondWith((async () => {
            const cache = await caches.open(MAP_CACHE_NAME);
            const cached = await cache.match(request);
            if (cached) return cached;
            try {
                const response = await fetch(request);
                if (response.ok) await cache.put(request, response.clone());
                return response;
            } catch (_) {
                return new Response('Map library is not cached on this device yet. Connect once to load the map.', {
                    status: 503,
                    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                });
            }
        })());
        return;
    }

    // OSM tiles are cached as they are viewed. A bounded cache avoids unlimited
    // storage growth on phones; cached tiles remain available without a network.
    if (TILE_HOSTS.has(url.hostname) &&
        /^\/\d+\/\d+\/\d+\.png$/.test(url.pathname)) {
        event.respondWith((async () => {
            const cache = await caches.open(TILE_CACHE_NAME);
            const cached = await cache.match(request);
            const network = fetch(request).then(async response => {
                if (response.ok && response.type !== 'opaque') {
                    await cache.put(request, response.clone());
                    await trimTileCache(cache);
                } else if (response.ok && response.type === 'opaque') {
                    // OSM tiles may be opaque depending on browser CORS behavior.
                    await cache.put(request, response.clone());
                    await trimTileCache(cache);
                }
                return response;
            });
            if (cached) {
                event.waitUntil(network.catch(() => {}));
                return cached;
            }
            try {
                return await network;
            } catch (_) {
                return new Response('', { status: 504, statusText: 'Map tile unavailable offline' });
            }
        })());
        return;
    }

    if (!sameOrigin) return;

    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                if (response.ok) {
                    const cache = await caches.open(CACHE_NAME);
                    await cache.put(request, response.clone());
                }
                return response;
            } catch (_) {
                return (await caches.match(request)) ||
                    (await caches.match('/index.html')) ||
                    Response.error();
            }
        })());
        return;
    }

    event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
            const response = await fetch(request);
            if (response.ok) await cache.put(request, response.clone());
            return response;
        } catch (_) {
            return Response.error();
        }
    })());
});
