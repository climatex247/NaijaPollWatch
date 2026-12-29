(function () {
  'use strict';
  const DB = 'NPWObservationOutbox';
  const STORE = 'observations';
  let syncing = false;
  let dbPromise;

  function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: 'clientReportId' });
        store.createIndex('status', 'status');
        store.createIndex('createdAt', 'createdAt');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function all() {
    const database = await db();
    return new Promise((resolve, reject) => {
      const request = database.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  async function save(record) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function getToken() {
    try {
      if (window.NPW_AUTH_READY) await window.NPW_AUTH_READY;
      if (window.NPW_AUTH && typeof window.NPW_AUTH.getJWTToken === 'function') {
        const jwt = await window.NPW_AUTH.getJWTToken();
        if (jwt) return jwt;
      }
      if (typeof window.NPW_GET_JWT === 'function') {
        const jwt = await window.NPW_GET_JWT();
        if (jwt) return jwt;
      }
    } catch (_) {}
    return sessionStorage.getItem('npw_token') ||
      localStorage.getItem('npw_token') ||
      localStorage.getItem('accessToken') ||
      localStorage.getItem('authToken') ||
      localStorage.getItem('token');
  }

  function jwtSubject(jwt) {
    try {
      const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const claims = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
      return String(claims.sub || claims.userId || claims.user_id || '');
    } catch (_) { return ''; }
  }

  function panel() {
    let box = document.getElementById('npwObservationOffline');
    if (box) return box;
    box = document.createElement('section');
    box.className = 'card';
    box.id = 'npwObservationOffline';
    box.innerHTML = '<h2>Offline observation queue</h2>' +
      '<p id="npwObservationNetwork" role="status"></p>' +
      '<p id="npwObservationStatus" class="notice" aria-live="polite"></p>' +
      '<p id="npwObservationCount"></p><div id="npwObservationList"></div>' +
      '<button type="button" class="secondary" id="npwObservationSync">Sync saved observations</button>' +
      '<p class="muted">“Saved on this phone” does not mean the command centre has received it. Wait for “Received by server”. Protect this device with a screen lock.</p>';
    document.querySelector('main').insertBefore(box, document.querySelector('main').firstChild);
    document.getElementById('npwObservationSync').addEventListener('click', sync);
    return box;
  }

  function status(message) {
    const el = document.getElementById('npwObservationStatus');
    if (el) el.textContent = message;
  }

  async function render() {
    const records = await all();
    const count = document.getElementById('npwObservationCount');
    const list = document.getElementById('npwObservationList');
    if (!count || !list) return;
    count.textContent = records.length + ' saved observation(s); ' +
      records.filter(x => x.status !== 'sent').length + ' awaiting server receipt.';
    list.replaceChildren();
    records.sort((a,b) => a.createdAt.localeCompare(b.createdAt)).forEach(record => {
      const row = document.createElement('p');
      row.className = 'report';
      row.textContent = record.payload.title + ' — ' +
        (record.status === 'sent' ? 'Received by server: ' + record.serverReference :
        record.status === 'attention' ? 'Needs attention: ' + record.lastError :
        'Saved on this phone; pending upload' + (record.lastError ? ': ' + record.lastError : ''));
      list.appendChild(row);
    });
  }

  async function send(record, jwt) {
    try {
      const response = await fetch('/api/observations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + jwt },
        body: JSON.stringify({ ...record.payload, clientReportId: record.clientReportId })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.success === false) {
        const permanent = response.status >= 400 && response.status < 500 &&
          ![401,403,408,429].includes(response.status);
        record.status = permanent ? 'attention' : 'pending';
        record.lastError = data.message || 'Upload failed (' + response.status + ')';
      } else {
        record.status = 'sent';
        record.serverReference = data.observation && data.observation.observation_reference || 'Confirmed';
        record.receivedAt = new Date().toISOString();
        record.lastError = null;
      }
    } catch (_) {
      record.status = 'pending';
      record.lastError = 'Network unavailable; retry when connected.';
    }
    await save(record);
  }

  async function sync() {
    if (!navigator.onLine) {
      status('Offline. Observations remain saved on this phone and have not been sent.');
      return;
    }
    if (syncing) return;
    syncing = true;
    try {
      const jwt = await getToken();
      if (!jwt) {
        status('Sign in again to send queued observations. They remain saved on this phone.');
        await render();
        return;
      }
      const currentOwner = jwtSubject(jwt);
      if (!currentOwner) {
        status('Could not verify the signed-in account. Saved observations were kept on this phone and not uploaded.');
        return;
      }
      const records = await all();
      for (const record of records) {
        if (record.ownerSub && record.ownerSub !== currentOwner) continue;
        if (!record.ownerSub) {
          record.status = 'attention';
          record.lastError = 'Account ownership could not be confirmed. Sign in with the original account or contact support.';
          await save(record);
          continue;
        }
        if (record.status === 'pending') await send(record, jwt);
      }
      await render();
      const latest = await all();
      const sent = latest.filter(x => x.status === 'sent').length;
      const pending = latest.filter(x => x.status === 'pending').length;
      const attention = latest.filter(x => x.status === 'attention').length;
      status(sent + ' observation(s) received by server; ' + pending +
        ' pending; ' + attention + ' need attention.');
    } finally {
      syncing = false;
    }
  }

  function payloadFromForm() {
    const value = id => document.getElementById(id).value;
    const observed = new Date(value('observedAt'));
    if (!Number.isFinite(observed.getTime())) throw new Error('Enter a valid observation date and time.');
    if (!value('observationType') || !value('title').trim() || !value('description').trim()) {
      throw new Error('Complete the observation category, title and details.');
    }
    if (!value('pollingUnitCode')) throw new Error('Select the polling unit before saving this observation.');
    const voterCount = value('voterCount');
    const accredited = value('accreditedVoterCount');
    return {
      observationType: value('observationType'),
      title: value('title').trim(),
      description: value('description').trim(),
      stateCode: value('stateCode'),
      lgaCode: value('lgaCode'),
      wardCode: value('wardCode'),
      pollingUnitCode: value('pollingUnitCode'),
      observedAt: observed.toISOString(),
      voterCount: voterCount === '' ? null : Number(voterCount),
      accreditedVoterCount: accredited === '' ? null : Number(accredited),
      severity: value('severity'),
      latitude: window.NPW_OBSERVATION_LATITUDE ?? null,
      longitude: window.NPW_OBSERVATION_LONGITUDE ?? null,
      evidence: []
    };
  }

  function install() {
    panel();
    const network = document.getElementById('npwObservationNetwork');
    const updateNetwork = () => {
      network.textContent = navigator.onLine
        ? 'Connection available; server receipt will be confirmed after sync.'
        : 'OFFLINE: observations can be saved locally and queued.';
    };
    updateNetwork();
    window.addEventListener('online', () => { updateNetwork(); sync(); });
    window.addEventListener('offline', updateNetwork);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) sync();
    });
    const form = document.getElementById('observationForm');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const button = document.getElementById('submitButton');
      button.disabled = true;
      try {
        const payload = payloadFromForm();
        const jwt = await getToken();
        const ownerSub = jwt ? jwtSubject(jwt) : '';
        const record = {
          clientReportId: crypto.randomUUID(),
          ownerSub,
          payload,
          status: 'pending',
          createdAt: new Date().toISOString(),
          serverReference: null,
          lastError: null
        };
        await save(record);
        await render();
        if (!navigator.onLine) {
          status('Saved on this phone. NOT YET SENT to the command centre; it will sync when connection returns.');
        } else {
          await sync();
        }
        form.reset();
        window.NPW_OBSERVATION_LATITUDE = null;
        window.NPW_OBSERVATION_LONGITUDE = null;
        if (typeof window.NPW_CLEAR_OBSERVATION_LOCATION === 'function') window.NPW_CLEAR_OBSERVATION_LOCATION();
        document.getElementById('gpsStatus').textContent = 'GPS not captured.';
        document.getElementById('gpsMap').replaceChildren();
        document.getElementById('gpsMap').hidden = true;
      } catch (error) {
        status('Could not save observation on this phone: ' + error.message);
      } finally {
        button.disabled = false;
        button.textContent = 'Submit Observation';
      }
    }, true);
    render().catch(error => status('Offline storage unavailable: ' + error.message));
    if (navigator.onLine) sync();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();