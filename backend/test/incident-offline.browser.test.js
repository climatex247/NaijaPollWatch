'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..', '..', 'frontend');
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8' };

test('offline incident photo remains queued after failed upload and syncs after reconnect', async t => {
  let evidenceAttempts = 0;
  const evidenceRequestPaths = [];
  let reportPosts = 0;
  const unexpectedPostRequests = [];
  const memberAToken = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({sub:'member-A'})).toString('base64url') + '.test';
  const memberBToken = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({sub:'member-B'})).toString('base64url') + '.test';
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/auth-client.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end("window.NPW_AUTH_READY=Promise.resolve();window.NPW_AUTH={getJWTToken:async()=> window.__npwTestJwt};window.NPW_GET_CACHED_USER_ID=async()=>window.__npwTestCachedUserId||null;");
    }
    if (pathname === '/assets/js/npw-gps.js' || pathname === '/assets/js/npw-i18n.js' || pathname === '/assets/js/i18n/en.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end('');
    }
    const safePath = path.resolve(root, '.' + decodeURIComponent(pathname));
    if (!safePath.startsWith(root + path.sep) && safePath !== root) {
      res.writeHead(403); return res.end('Forbidden');
    }
    fs.readFile(safePath, (error, data) => {
      if (error) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type':mime[path.extname(safePath)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless:true });
  t.after(async () => {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  });

  const context = await browser.newContext({ serviceWorkers:'block' });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await context.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/api/geo/states') {
      return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true,states:[]}) });
    }
    if (url.pathname === '/api/incidents/my-reports') {
      return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true,incidents:[]}) });
    }
    if (url.pathname === '/api/incidents' && method === 'POST') {
      reportPosts++;
      return route.fulfill({ status:201, contentType:'application/json', body:JSON.stringify({success:true,incident:{incident_reference:'NPW-OFFLINE-TEST'}}) });
    }
    if (url.pathname.startsWith('/api/incidents/') && url.pathname.endsWith('/evidence') && method === 'POST') {
      evidenceAttempts++;
      evidenceRequestPaths.push(url.pathname);
      if (evidenceAttempts === 1) {
        return route.fulfill({ status:503, contentType:'application/json', body:JSON.stringify({success:false,message:'Temporary storage outage'}) });
      }
      return route.fulfill({ status:201, contentType:'application/json', body:JSON.stringify({success:true,message:'Evidence stored'}) });
    }
    if (method === 'POST') {
      unexpectedPostRequests.push(url.pathname);
      return route.fulfill({ status:404, contentType:'application/json', body:JSON.stringify({success:false,message:'Unexpected API POST in test: ' + url.pathname}) });
    }
    return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true}) });
  });

  const page = await context.newPage();
  await page.addInitScript(token => { window.__npwTestJwt = token; window.__npwTestCachedUserId = 'member-A'; }, memberAToken);
  const pageErrors = [];
  const postDiagnostics = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST') postDiagnostics.push({event:'request',url:request.url()});
  });
  page.on('requestfailed', request => {
    if (request.method() === 'POST') postDiagnostics.push({event:'failed',url:request.url(),error:request.failure()?.errorText || 'unknown'});
  });
  page.on('response', response => {
    if (response.request().method() === 'POST') postDiagnostics.push({event:'response',url:response.url(),status:response.status()});
  });
  await page.goto(origin + '/incidents.html');
  await page.waitForSelector('#incidentForm');
  await context.setOffline(true);
  // Simulate the SDK retaining the signed-in member identity while no JWT
  // can be obtained for a network request.
  await page.evaluate(() => { window.__npwTestJwt = null; });
  await page.selectOption('#incidentType', 'other');
  await page.fill('#title', 'Offline evidence test');
  await page.fill('#description', 'Testing safe offline evidence queue.');
  await page.fill('#occurredAt', '2026-12-19T08:30');
  await page.locator('#incidentEvidence').setInputFiles({
    name:'field.jpg',
    mimeType:'image/jpeg',
    buffer:Buffer.from([0xff,0xd8,0xff,0x00,0x01])
  });
  await page.locator('#submitButton').click();
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 1 && records[0].evidenceFiles?.[0]?.blob instanceof Blob;
  });

  // Switching accounts while offline must not transfer the queued report.
  await page.evaluate(token => { window.__npwTestJwt = token; window.__npwTestCachedUserId = 'member-B'; }, memberBToken);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 1 &&
      records[0].status === 'pending' &&
      records[0].ownerUserId === 'member-A' &&
      (records[0].lastError || '').includes('Account mismatch');
  });
  assert.equal(reportPosts, 0, 'Member B must not upload Member A report');

  // Returning to the originating account permits the report and evidence sync.
  await page.evaluate(token => { window.__npwTestJwt = token; window.__npwTestCachedUserId = 'member-A'; }, memberAToken);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(async () => {
    const db = await new Promise(resolve => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
    });
    const records = await new Promise(resolve => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    return records.length === 1 && records[0].status === 'sent' && records[0].evidenceFiles?.[0]?.blob instanceof Blob && !records[0].evidenceFiles[0].uploaded && (records[0].lastError || '').startsWith('Evidence upload pending:');
  });
  await page.waitForFunction(() => {
    const message = document.getElementById('npwOfflineMessage');
    return message && message.textContent.includes('1 evidence photo(s) awaiting upload.');
  });
  assert.equal(reportPosts, 1);
  assert.equal(evidenceAttempts, 1);

  // A temporary evidence failure must retry automatically while the app is open.
  // The first retry uses the outbox's bounded exponential backoff (15 seconds).
  // Poll from Node so the assertion observes the server-side route handler's
  // actual request count, independent of browser polling or page-local state.
  const retryDeadline = Date.now() + 25000;
  while (evidenceAttempts < 2 && Date.now() < retryDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(
    evidenceAttempts,
    2,
    'the evidence endpoint must receive a second automatic request within 25 seconds; observed: ' + evidenceRequestPaths.join(', ')
  );
  await page.waitForFunction(async () => {
    const db = await new Promise(resolve => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
    });
    const records = await new Promise(resolve => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
    });
    return records.length === 1 && records[0].evidenceFiles?.[0]?.uploaded === true && records[0].evidenceFiles[0].blob === null;
  }, null, { timeout:5000 });
  assert.equal(reportPosts, 1, 'the report itself must not be duplicated on evidence retry');
  assert.equal(evidenceAttempts, 2, 'the evidence upload should be retried exactly once; observed paths: ' + evidenceRequestPaths.join(', '));
  assert.deepEqual(evidenceRequestPaths, ['/api/incidents/NPW-OFFLINE-TEST/evidence', '/api/incidents/NPW-OFFLINE-TEST/evidence']);

  // After a browser restart, the SDK may have no cached identity. The report
  // must still be saved locally, remain unbound, and wait for explicit claim.
  await context.setOffline(true);
  await page.evaluate(() => {
    window.__npwTestJwt = null;
    window.__npwTestCachedUserId = null;
    // Simulate an auth SDK initialization promise that never settles.
    window.NPW_AUTH_READY = new Promise(() => {});
  });
  await page.selectOption('#incidentType', 'other');
  await page.fill('#title', 'Unbound offline draft test');
  await page.fill('#description', 'This draft must wait for explicit account confirmation.');
  await page.fill('#occurredAt', '2026-12-19T09:15');
  await page.locator('#submitButton').click();
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 2 && records.some(record => record.status === 'unbound' && !record.ownerUserId);
  });
  assert.equal(reportPosts, 1, 'an unbound draft must not upload automatically');
  assert.equal(await page.locator('#submitButton').isDisabled(), false, 'auth initialization must not leave the submit button stuck');

  // Restore auth readiness so the explicit ownership confirmation can proceed.
  await page.evaluate(() => { window.NPW_AUTH_READY = Promise.resolve(); });
  await context.setOffline(false);
  await page.evaluate(token => { window.__npwTestJwt = token; window.__npwTestCachedUserId = 'member-B'; }, memberBToken);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(300);
  assert.equal(reportPosts, 1, 'reconnection alone must not claim or upload an unbound draft');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name:'Confirm my account and send' }).click();
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 2 && records.some(record => ['sent','attention'].includes(record.status) && record.ownerUserId === 'member-B' && record.ownerConfirmedAt);
  });
  const afterClaim = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result.map(record => ({status:record.status,ownerUserId:record.ownerUserId,lastError:record.lastError,serverReference:record.serverReference,ownerConfirmedAt:record.ownerConfirmedAt})));
      request.onerror = () => reject(request.error);
    });
  });
  assert.deepEqual(unexpectedPostRequests, [], 'no unexpected API POST should be treated as a successful incident submission');
  assert.equal(reportPosts, 2, 'explicit owner confirmation should submit the unbound report once; records=' + JSON.stringify(afterClaim) + '; browser POST diagnostics=' + JSON.stringify(postDiagnostics));
  assert.deepEqual(pageErrors, []);
  await context.close();
});


test('real browser restart preserves the offline report in IndexedDB', async t => {
  const os = require('node:os');
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npw-offline-profile-'));
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/auth-client.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end("window.NPW_AUTH_READY=Promise.resolve();window.NPW_AUTH={getJWTToken:async()=>null};window.NPW_GET_CACHED_USER_ID=async()=>null;");
    }
    if (pathname === '/assets/js/npw-gps.js' || pathname === '/assets/js/npw-i18n.js' || pathname === '/assets/js/i18n/en.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end('');
    }
    const safePath = path.resolve(root, '.' + decodeURIComponent(pathname));
    if (!safePath.startsWith(root + path.sep) && safePath !== root) {
      res.writeHead(403); return res.end('Forbidden');
    }
    fs.readFile(safePath, (error, data) => {
      if (error) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'content-type':mime[path.extname(safePath)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let context;
  const configureRoutes = async browserContext => {
    await browserContext.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/geo/states') {
        return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true,states:[]}) });
      }
      if (url.pathname === '/api/incidents/my-reports') {
        return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true,incidents:[]}) });
      }
      return route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({success:true}) });
    });
  };
  t.after(async () => {
    if (context) await context.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(profileDir, { recursive:true, force:true });
  });

  context = await chromium.launchPersistentContext(profileDir, { headless:true, serviceWorkers:'block' });
  await configureRoutes(context);
  let page = await context.newPage();
  await page.goto(origin + '/incidents.html');
  await page.waitForSelector('#incidentForm');
  await context.setOffline(true);
  await page.selectOption('#incidentType', 'other');
  await page.fill('#title', 'Restart persistence verification');
  await page.fill('#description', 'A locally saved report must survive closing and reopening the browser.');
  await page.fill('#occurredAt', '2026-12-23T08:00');
  await page.locator('#submitButton').click();
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 1 && records[0].status === 'unbound' && records[0].payload.title === 'Restart persistence verification';
  });

  // Close the entire persistent browser context (not just the tab), then
  // launch a fresh context against the same on-disk browser profile.
  await context.close();
  context = null;
  context = await chromium.launchPersistentContext(profileDir, { headless:true, serviceWorkers:'block' });
  await configureRoutes(context);
  page = await context.newPage();
  await page.goto(origin + '/incidents.html');
  await page.waitForSelector('#npwQueueList');
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('NPWIncidentOutbox', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = db.transaction('reports', 'readonly').objectStore('reports').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return records.length === 1 &&
      records[0].status === 'unbound' &&
      records[0].payload.title === 'Restart persistence verification' &&
      !records[0].ownerUserId;
  });
  assert.match(await page.locator('#npwQueueList').innerText(), /Restart persistence verification/);
  assert.match(await page.locator('#npwQueueList').innerText(), /confirm the account/);
});
