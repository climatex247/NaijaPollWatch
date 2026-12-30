(function () {
  'use strict';
  const DB = 'NPWIncidentOutbox';
  const VERSION = 2;
  const STORE = 'reports';
  let dbPromise;
  let evidenceRetryTimer = null;
  let evidenceRetryAttempt = 0;
  let syncInProgress = false;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORE)) {
          const store = database.createObjectStore(STORE, { keyPath: 'clientReportId' });
          store.createIndex('status', 'status');
          store.createIndex('createdAt', 'createdAt');
        }
        if (!database.objectStoreNames.contains('geo')) {
          database.createObjectStore('geo', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function allReports() {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const req = database.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function putReport(report) {
    const database = await openDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(report);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  function scheduleEvidenceRetry(record) {
    const delay = Math.min(5 * 60 * 1000, 15000 * (2 ** evidenceRetryAttempt));
    evidenceRetryAttempt = Math.min(evidenceRetryAttempt + 1, 5);
    if (record) {
      record.nextEvidenceRetryAt = Date.now() + delay;
      putReport(record).catch(() => {});
    }
    if (evidenceRetryTimer) return;
    evidenceRetryTimer = setTimeout(() => {
      evidenceRetryTimer = null;
      if (navigator.onLine) syncQueue();
    }, delay);
  }

  async function token() {
    if (window.NPW_AUTH_READY && typeof window.NPW_AUTH_READY.then === 'function') {
      try { await window.NPW_AUTH_READY; } catch (_) {}
    }
    // Prefer the adapter helper that reads the current cached session without
    // forcing a network refresh. Fall back to the SDK token helper only if the
    // cached-session bridge is unavailable or returns no token.
    if (typeof window.NPW_GET_JWT === 'function') {
      try {
        const current = await window.NPW_GET_JWT();
        if (current) return current;
      } catch (_) {}
    }
    if (window.NPW_AUTH && typeof window.NPW_AUTH.getJWTToken === 'function') {
      try {
        const current = await window.NPW_AUTH.getJWTToken();
        if (current) return current;
      } catch (_) {}
    }
    // Never recover credentials from localStorage/sessionStorage. Only the
    // authenticated Neon bridge may provide a token for server submission.
    return null;
  }

  function userIdFromToken(jwt) {
    try {
      const parts = String(jwt || '').split('.');
      if (parts.length !== 3) return null;
      const encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = encoded + '='.repeat((4 - encoded.length % 4) % 4);
      const payload = JSON.parse(atob(padded));
      return typeof payload.sub === 'string' && payload.sub.trim()
        ? payload.sub.trim()
        : null;
    } catch (_) {
      return null;
    }
  }

  function message(text, kind) {
    const box = document.getElementById('npwOfflineMessage');
    if (!box) return;
    box.textContent = text;
    box.dataset.kind = kind || 'info';
    box.hidden = false;
  }

  function ensurePanel() {
    const main = document.querySelector('main');
    if (!main || document.getElementById('npwOfflinePanel')) return;
    const panel = document.createElement('section');
    panel.className = 'card';
    panel.id = 'npwOfflinePanel';
    panel.innerHTML =
      '<h2>Offline reporting and sync</h2>' +
      '<p id="npwNetworkState" role="status">Checking connection…</p>' +
      '<p id="npwOfflineMessage" class="notice" hidden></p>' +
      '<p id="npwQueueCount">Checking saved reports…</p>' +
      '<button type="button" id="npwSyncNow">Sync saved reports when online</button>' +
      '<div id="npwQueueList" aria-live="polite"></div>' +
      '<p class="muted">Reports saved in this browser are not received by Naija Poll Watch until they show “Received by server”. Device storage is not encrypted by this feature; protect your phone with a screen lock.</p>';
    main.insertBefore(panel, main.firstChild);
    document.getElementById('npwSyncNow').addEventListener('click', syncQueue);
  }

  function setNetworkState() {
    const el = document.getElementById('npwNetworkState');
    if (el) el.textContent = navigator.onLine
      ? 'Connection appears available. Server confirmation is still required.'
      : 'OFFLINE: reports can be saved on this device and queued for upload.';
  }

  function renderQueue() {
    return allReports().then(reports => {
      const count = document.getElementById('npwQueueCount');
      const list = document.getElementById('npwQueueList');
      if (!count || !list) return;
      const pending = reports.filter(r => r.status !== 'sent').length;
      count.textContent = reports.length + ' saved report(s); ' + pending + ' awaiting successful server receipt.';
      list.replaceChildren();
      reports.sort((a,b) => a.createdAt.localeCompare(b.createdAt)).forEach(report => {
        const item = document.createElement('p');
        item.className = 'report';
        const title = document.createElement('strong');
        title.textContent = report.payload.title || 'Election incident';
        const detail = document.createElement('span');
        detail.textContent = ' — ' + (
          report.status === 'sent' ? ((report.evidenceFiles || []).some(f => !f.uploaded) ? 'Report received; evidence photos still syncing' : 'Received by server') :
          report.status === 'unbound' ? 'Saved offline — confirm the account that owns this report before it can be sent' :
          report.status === 'attention' ? 'Needs your attention: ' + (report.lastError || 'check report') :
          report.ownerUserId ? ('Pending upload' + (report.lastError ? ': ' + report.lastError : '')) :
          'Saved without account confirmation; it has not been uploaded'
        ) + ' · ' + new Date(report.createdAt).toLocaleString();
        item.append(title, detail);
        const legacyNeedsClaim = !report.ownerUserId &&
          report.status === 'attention' &&
          String(report.lastError || '').includes('older saved report has no account binding');
        if (report.status === 'unbound' || legacyNeedsClaim) {
          const claim = document.createElement('button');
          claim.type = 'button';
          claim.textContent = legacyNeedsClaim ? 'I created this report — confirm account' : 'Confirm my account and send';
          claim.addEventListener('click', () => claimAndSync(report.clientReportId));
          item.appendChild(claim);
        }
        list.appendChild(item);
      });
    }).catch(error => message('Local offline storage is unavailable: ' + error.message, 'error'));
  }

  async function cacheGeoResponse(url, response) {
    try {
      if (!response.ok) return;
      const copy = response.clone();
      const data = await copy.json();
      const database = await openDB();
      const key = new URL(url, location.href).pathname + new URL(url, location.href).search;
      await new Promise((resolve, reject) => {
        const tx = database.transaction('geo', 'readwrite');
        tx.objectStore('geo').put({ key, data, savedAt: new Date().toISOString() });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  function offlineGeoResponse(saved) {
    return new Response(JSON.stringify(saved.data), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'X-NPW-Offline-Cache': '1',
        'X-NPW-Geo-Saved-At': saved.savedAt || ''
      }
    });
  }

  async function readCachedGeo(key) {
    try {
      const database = await openDB();
      return await new Promise((resolve, reject) => {
        const req = database.transaction('geo', 'readonly').objectStore('geo').get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (_) {
      return null;
    }
  }

  // Geography dropdown data previously fetched online remains available offline.
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function(input, init) {
    const url = typeof input === 'string' ? input : input.url;
    const parsed = new URL(url, location.href);
    if (parsed.origin === location.origin && parsed.pathname.startsWith('/api/geo/') &&
        (!init || !init.method || init.method.toUpperCase() === 'GET')) {
      const key = parsed.pathname + parsed.search;
      try {
        const response = await originalFetch(input, init);
        await cacheGeoResponse(url, response);
        if (response.status >= 500) {
          const saved = await readCachedGeo(key);
          if (saved) return offlineGeoResponse(saved);
        }
        return response;
      } catch (error) {
        const saved = await readCachedGeo(key);
        if (saved) return offlineGeoResponse(saved);
        throw error;
      }
    }
    return originalFetch(input, init);
  };

  async function saveAndSend(payload, evidenceFiles) {
    // Persist the complete report and evidence before waiting for Neon Auth.
    // A stalled SDK import/session request must never block local capture.
    const record = {
      ownerUserId: null,
      clientReportId: (crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, ch => (ch ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> ch / 4).toString(16))),
      payload,
      evidenceFiles: (evidenceFiles || []).map(file => ({ uploadId: crypto.randomUUID(), filename: file.name, type: file.type, blob: file, uploaded: false })),
      status: 'unbound',
      createdAt: new Date().toISOString(),
      lastError: null,
      serverReference: null
    };
    await putReport(record);
    await renderQueue();
    message('Saved securely in this browser. Checking the signed-in account before any upload; it has not yet been sent.', 'info');

    // Resolve identity only after the durable local write. Bound the wait so a
    // never-settling auth-ready promise cannot trap the submit button or form.
    let captureJwt = null;
    let ownerUserId = null;
    let identityTimedOut = false;
    let timeoutId;
    const timeout = new Promise(resolve => {
      timeoutId = setTimeout(() => {
        identityTimedOut = true;
        resolve(null);
      }, 2500);
    });
    const identity = (async () => {
      const jwt = await token();
      let userId = userIdFromToken(jwt);
      if (!userId && typeof window.NPW_GET_CACHED_USER_ID === 'function') {
        try { userId = await window.NPW_GET_CACHED_USER_ID(); } catch (_) {}
      }
      return userId ? { jwt, userId } : null;
    })().catch(() => null);
    const resolved = await Promise.race([identity, timeout]);
    clearTimeout(timeoutId);

    if (resolved && resolved.userId) {
      captureJwt = resolved.jwt;
      ownerUserId = resolved.userId;
      record.ownerUserId = ownerUserId;
      record.status = 'pending';
      await putReport(record);
    } else {
      record.status = 'unbound';
      record.lastError = identityTimedOut
        ? 'Authentication took too long. Saved locally; confirm the account before sending.'
        : 'No signed-in account could be verified. Confirm the account before sending.';
      await putReport(record);
      await renderQueue();
      message('Saved on this phone, but NOT SENT. Authentication did not confirm the report owner. Sign in with the account that created it and explicitly confirm ownership before upload.', 'info');
      return;
    }

    if (!navigator.onLine) {
      message('Saved on this phone. NOT YET SENT to the command centre. It will upload when connection returns under the same signed-in account.', 'info');
      return;
    }
    await syncOne(record, captureJwt);
    await renderQueue();
    if (record.status === 'sent') {
      const waitingEvidence = (record.evidenceFiles || []).filter(file => !file.uploaded).length;
      message('Report received by the Naija Poll Watch server. Reference: ' + (record.serverReference || 'check My Reports') + (waitingEvidence ? '. ' + waitingEvidence + ' evidence photo(s) still awaiting upload.' : ''), waitingEvidence ? 'info' : 'success');
    } else {
      message('Report saved on this phone but not yet received by the command centre. ' + (record.lastError || 'It will retry when a connection is available.'), 'info');
    }
  }

  async function claimAndSync(clientReportId) {
    if (!navigator.onLine) {
      message('Reconnect before confirming the account for this saved report.', 'info');
      return;
    }
    const reports = await allReports();
    const record = reports.find(item => item.clientReportId === clientReportId);
    if (!record || record.ownerUserId) return;
    const isLegacy = record.status === 'attention' &&
      String(record.lastError || '').includes('older saved report has no account binding');
    if (record.status !== 'unbound' && !isLegacy) return;
    const warning = isLegacy
      ? 'Older report: ' + (record.payload.title || 'Election incident') + '. Saved: ' + new Date(record.createdAt).toLocaleString() + '. This report has no saved account ID, so its original owner cannot be verified automatically. Only continue if you personally created this report and its evidence. It will be assigned to the account currently signed in and sent to the server. Do not claim another member’s report.'
      : 'Confirm that this report and its evidence belong to the account currently signed in on this device. The report will be sent to the Naija Poll Watch server.';
    if (!window.confirm(warning)) return;
    const jwt = await token();
    const ownerUserId = userIdFromToken(jwt);
    if (!jwt || !ownerUserId) {
      message('Sign in successfully before confirming ownership of this saved report.', 'error');
      return;
    }
    record.ownerUserId = ownerUserId;
    record.status = 'pending';
    record.lastError = null;
    record.ownerConfirmedAt = new Date().toISOString();
    if (isLegacy) {
      record.legacyOwnerClaimConfirmed = true;
      record.ownerClaimSource = 'explicit-user-confirmation';
    }
    await putReport(record);
    await syncOne(record, jwt);
    await renderQueue();
    if (record.status === 'sent') {
      message('Report received by the server. Reference: ' + (record.serverReference || 'check My Reports'), 'success');
    } else {
      message('Account confirmed. The report remains saved and will retry automatically: ' + (record.lastError || 'waiting for server confirmation.'), 'info');
    }
  }

  async function syncOne(record, jwt) {
    if (!record.ownerUserId) {
      record.status = 'attention';
      record.lastError = 'This older saved report has no account binding. It was not uploaded to avoid sending it under the wrong member account.';
      await putReport(record);
      return;
    }
    const currentUserId = userIdFromToken(jwt);
    if (!jwt || !currentUserId) {
      record.lastError = 'Secure sign-in is unavailable. This report remains on this device.';
      record.status = 'pending';
      await putReport(record);
      return;
    }
    if (currentUserId !== record.ownerUserId) {
      record.lastError = 'Account mismatch. Switch back to the account that created this report; it has not been uploaded.';
      record.status = 'pending';
      await putReport(record);
      return;
    }
    try {
      const response = await originalFetch('/api/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt },
        body: JSON.stringify({ ...record.payload, clientReportId: record.clientReportId })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.success === false) {
        const permanent = response.status >= 400 && response.status < 500 &&
          response.status !== 401 && response.status !== 403 && response.status !== 408 && response.status !== 429;
        record.status = permanent ? 'attention' : 'pending';
        record.lastError = data.message || ('Upload failed (' + response.status + ')');
      } else {
        record.status = 'sent';
        record.lastError = null;
        record.serverReference = data.incident && data.incident.incident_reference || record.serverReference || null;
        record.receivedAt = record.receivedAt || new Date().toISOString();
        await putReport(record);
        await syncEvidence(record, jwt);
      }
    } catch (error) {
      record.status = 'pending';
      record.lastError = 'No server connection. Will retry.';
    }
    await putReport(record);
  }

  async function syncEvidence(record, jwt) {
    const files = record.evidenceFiles || [];
    if (!record.serverReference || !files.length) return;
    for (const file of files) {
      if (file.uploaded || !file.blob) continue;
      try {
        const body = new FormData();
        body.append('photo', file.blob, file.filename || 'evidence');
        body.append('description', 'Member-submitted incident evidence');
        const response = await originalFetch('/api/incidents/' + encodeURIComponent(record.serverReference) + '/evidence', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + jwt, 'X-NPW-Evidence-ID': file.uploadId },
          body
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.success === false) {
          record.lastError = 'Evidence upload pending: ' + (result.message || response.status);
          scheduleEvidenceRetry(record);
          await putReport(record);
          return;
        }
        file.uploaded = true;
        file.uploadedAt = new Date().toISOString();
        record.nextEvidenceRetryAt = null;
        // The server has confirmed receipt; release the local Blob to conserve device storage.
        file.blob = null;
        evidenceRetryAttempt = 0;
        await putReport(record);
      } catch (_) {
        record.lastError = 'Report received; evidence photo remains queued until connection returns.';
        scheduleEvidenceRetry(record);
        await putReport(record);
        return;
      }
    }
    if (files.length && files.every(file => file.uploaded)) {
      record.lastError = null;
      await putReport(record);
    } else {
      scheduleEvidenceRetry(record);
    }
  }

  async function syncQueue() {
    if (!navigator.onLine) {
      message('This phone is offline. Reports remain safely queued on this device.', 'info');
      return;
    }
    // The online event, page visibility, auth-ready event and manual button can
    // all fire together. Serialize queue processing to prevent duplicate POSTs.
    if (syncInProgress) return;
    syncInProgress = true;
    try {
      message('Checking saved reports and attempting upload…', 'info');
      const reports = await allReports();
      const jwt = await token();
      for (const report of reports) {
        if (report.status === 'pending' || report.status === 'attention') {
          // Only an account-bound report may leave this device. Older
          // unbound records are quarantined by syncOne, never auto-claimed.
          if (report.status === 'pending') await syncOne(report, jwt);
        } else if (report.status === 'sent' && jwt &&
                   userIdFromToken(jwt) === report.ownerUserId &&
                   (!report.nextEvidenceRetryAt || Date.now() >= report.nextEvidenceRetryAt)) {
          await syncEvidence(report, jwt);
        }
      }
      await renderQueue();
      const latest = await allReports();
      const pending = latest.filter(r => r.status === 'pending').length;
      const attention = latest.filter(r => r.status === 'attention').length;
      const sent = latest.filter(r => r.status === 'sent').length;
      const evidencePending = latest.reduce((count, report) => count + (report.evidenceFiles || []).filter(file => !file.uploaded).length, 0);
      message(sent + ' report(s) confirmed received by server; ' + pending + ' reports pending; ' + attention + ' need attention; ' + evidencePending + ' evidence photo(s) awaiting upload.', pending || attention || evidencePending ? 'info' : 'success');
    } finally {
      syncInProgress = false;
    }
  }

  function formPayload() {
    const value = id => document.getElementById(id).value;
    const location = {
      stateCode: value('stateCode'), lgaCode: value('lgaCode'),
      wardCode: value('wardCode'), pollingUnitCode: value('pollingUnitCode')
    };
    const chosen = Object.values(location).filter(Boolean).length;
    if (chosen > 0 && chosen < 4) throw new Error('Select the complete State, LGA, Ward and Polling Unit, or clear all four and submit using GPS/location description.');
    const date = new Date(value('occurredAt'));
    if (!Number.isFinite(date.getTime())) throw new Error('Enter when the incident happened.');
    return {
      incidentType: value('incidentType'),
      title: value('title').trim(),
      description: value('description').trim(),
      ...location,
      occurredAt: date.toISOString(),
      severity: value('severity'),
      latitude: window.NPW_INCIDENT_LATITUDE ?? null,
      longitude: window.NPW_INCIDENT_LONGITUDE ?? null,
      evidence: []
    };
  }

  function installFormHandler() {
    const form = document.getElementById('incidentForm');
    if (!form) return;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const button = document.getElementById('submitButton');
      button.disabled = true;
      try {
        const payload = formPayload();
        const evidenceInput = document.getElementById('incidentEvidence');
        const evidenceFiles = evidenceInput ? Array.from(evidenceInput.files || []) : [];
        if (evidenceFiles.length > 5) throw new Error('Choose no more than five evidence photographs.');
        if (evidenceFiles.some(file => !['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)) throw new Error('Each evidence photograph must be JPG, PNG or WebP and no larger than 5 MB.');
        if (!payload.incidentType || !payload.title || !payload.description) {
          throw new Error('Complete the incident category, title and details.');
        }
        await saveAndSend(payload, evidenceFiles);
        form.reset();
        if (typeof window.NPW_CLEAR_INCIDENT_LOCATION === 'function') window.NPW_CLEAR_INCIDENT_LOCATION();
        window.NPW_INCIDENT_LATITUDE = null;
        window.NPW_INCIDENT_LONGITUDE = null;
      } catch (error) {
        message(error.message || 'Could not save this report on this phone.', 'error');
      } finally {
        button.disabled = false;
        button.textContent = 'Submit Incident Report';
      }
    }, true);
  }

  // Use the incident page's direct GPS/map coordinate values.
  // Do not parse translated status text or retain stale coordinates.


  window.addEventListener('online', () => { setNetworkState(); syncQueue(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) syncQueue(); });
  window.addEventListener('npw-auth-ready', () => { if (navigator.onLine) syncQueue(); });
  window.addEventListener('offline', setNetworkState);
  document.addEventListener('DOMContentLoaded', () => {
    ensurePanel();
    setNetworkState();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().then(granted => {
        const note = document.getElementById('npwOfflineMessage');
        if (!granted && note) {
          note.textContent = 'Browser storage may be cleared by the device. Keep the phone protected and reconnect regularly to upload queued reports.';
          note.hidden = false;
        }
      }).catch(() => {});
    }
    installFormHandler();
    renderQueue();
    if (navigator.onLine) syncQueue();
  });
  if (document.readyState !== 'loading') {
    ensurePanel(); setNetworkState(); installFormHandler(); renderQueue();
  }
})();