(function () {
    'use strict';

    const DB_NAME = 'NaijaPollWatchOffline';
    const DB_VERSION = 1;
    let dbPromise;

    function openDB() {
        if (dbPromise) return dbPromise;

        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = () => {
                const db = request.result;

                if (!db.objectStoreNames.contains('reports')) {
                    const store = db.createObjectStore('reports', {
                        keyPath: 'id'
                    });
                    store.createIndex('status', 'status');
                    store.createIndex('type', 'type');
                    store.createIndex('createdAt', 'createdAt');
                }

                if (!db.objectStoreNames.contains('geography')) {
                    db.createObjectStore('geography', {
                        keyPath: 'url'
                    });
                }
            };

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });

        return dbPromise;
    }

    function transaction(db, storeName, mode, action) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            let result;

            try {
                result = action(store);
            } catch (error) {
                reject(error);
                return;
            }

            tx.oncomplete = () => resolve(result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    }

    async function saveReport(type, payload) {
        const db = await openDB();

        const record = {
            id: crypto.randomUUID(),
            type,
            payload,
            status: 'pending',
            createdAt: new Date().toISOString(),
            lastError: null
        };

        await transaction(db, 'reports', 'readwrite', store => {
            store.add(record);
        });

        return record;
    }

    async function getReports() {
        const db = await openDB();

        return new Promise((resolve, reject) => {
            const request = db
                .transaction('reports', 'readonly')
                .objectStore('reports')
                .getAll();

            request.onsuccess = () => {
                resolve((request.result || []).sort(
                    (a, b) => a.createdAt.localeCompare(b.createdAt)
                ));
            };

            request.onerror = () => reject(request.error);
        });
    }

    async function saveGeography(url, data) {
        const db = await openDB();

        await transaction(db, 'geography', 'readwrite', store => {
            store.put({
                url,
                data,
                savedAt: new Date().toISOString()
            });
        });
    }

    async function getGeography(url) {
        const db = await openDB();

        return new Promise((resolve, reject) => {
            const request = db
                .transaction('geography', 'readonly')
                .objectStore('geography')
                .get(url);

            request.onsuccess = () => {
                resolve(request.result ? request.result.data : null);
            };

            request.onerror = () => reject(request.error);
        });
    }

    async function geoFetch(url) {
        try {
            const response = await fetch(url);

            if (!response.ok) {
                throw new Error('Geography request failed.');
            }

            const data = await response.json();

            if (data.success === false) {
                throw new Error(data.message || 'Geography request failed.');
            }

            await saveGeography(url, data);
            return data;
        } catch (error) {
            const cached = await getGeography(url);

            if (cached) return cached;

            throw new Error(
                'This location is not cached on this phone yet. Connect to the internet and load it once.'
            );
        }
    }

    async function updateReport(id, changes) {
        const db = await openDB();

        const record = await new Promise((resolve, reject) => {
            const request = db
                .transaction('reports', 'readonly')
                .objectStore('reports')
                .get(id);

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });

        if (!record) return;

        Object.assign(record, changes);

        await transaction(db, 'reports', 'readwrite', store => {
            store.put(record);
        });
    }

    window.NPW_OFFLINE = {
        saveReport,
        getReports,
        geoFetch,
        updateReport
    };

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js')
                .catch(error => console.error(
                    'Offline service worker registration failed:',
                    error
                ));
        });
    }
})();
