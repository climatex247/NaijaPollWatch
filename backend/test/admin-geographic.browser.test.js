'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..', '..', 'frontend');
const leafletPath = require.resolve('leaflet/dist/leaflet.js');
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8' };

let server;
let browser;

test('admin geographic map follows the selected report state and polling-unit state', async t => {
  server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pathname === '/assets/auth-client.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end("window.NPW_AUTH_READY=Promise.resolve();window.NPW_AUTH={getJWTToken:async()=> 'browser-test-token'};window.NPW_GET_JWT=async()=> 'browser-test-token';");
    }
    if (pathname === '/assets/js/auth.js') {
      res.writeHead(200, { 'content-type':'text/javascript' });
      return res.end('');
    }
    const requestPath = pathname.endsWith('/') ? pathname + 'index.html' : pathname;
    const safePath = path.resolve(root, '.' + requestPath);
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
  browser = await chromium.launch({ headless:true });
  t.after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
  });

  const context = await browser.newContext();
  await context.route('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', route =>
    route.fulfill({ path:leafletPath, contentType:'text/javascript' })
  );
  await context.route('https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js', route =>
    route.fulfill({ status:200, contentType:'text/javascript', body:'' })
  );
  await context.route('https://{a,b,c}.tile.openstreetmap.org/**', route =>
    route.fulfill({ status:200, contentType:'image/png', body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n6sAAAAASUVORK5CYII=', 'base64') })
  );
  await context.route('https://{a,b,c,d}.basemaps.cartocdn.com/**', route =>
    route.fulfill({ status:200, contentType:'image/png', body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n6sAAAAASUVORK5CYII=', 'base64') })
  );
  await context.route('https://services3.arcgis.com/**', route =>
    route.fulfill({ status:200, contentType:'application/json', body:JSON.stringify({type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'Polygon',coordinates:[[[3,6],[4,6],[4,7],[3,7],[3,6]]]},properties:{ADM1_EN:'Lagos',ADM2_EN:'Ikeja'}}]}) })
  );

  const pollingRequests = [];
  let page;
  await context.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    let body = { success:true };
    if (pathname === '/api/geo/states') {
      body.states = [{code:'AB',name:'Abia'},{code:'LA',name:'Lagos'}];
    } else if (pathname === '/api/geo/lgas') {
      body.lgas = [{code:'IKE',name:'Ikeja'}];
    } else if (pathname === '/api/geo/polling-units-map') {
      const stateId = url.searchParams.get('stateId');
      pollingRequests.push(stateId);
      if (page) await page.evaluate(id => { window.pollingRequests = window.pollingRequests || []; window.pollingRequests.push(id); }, stateId);
      body.state = stateId === 'AB' ? 'Abia' : 'Lagos';
      body.total = 1; body.mapped = 1; body.unmapped = 0;
      body.pollingUnits = [{id:stateId + '-PU1',code:stateId + '-PU1',name:'Test polling unit',lga:'Test LGA',ward:'Test Ward',latitude:stateId === 'AB' ? 5.1 : 6.5,longitude:stateId === 'AB' ? 7.3 : 3.4,coordinateSource:'Browser fixture',coordinateStatus:'test'}];
    } else if (pathname === '/api/admin/geographic/reports') {
      body.reports = [];
    } else if (pathname === '/api/admin/geographic/coordinate-submissions') {
      body.submissions = [];
    } else if (pathname === '/api/admin/election-situation/map-points') {
      body.points = [];
    }
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });

  page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/admin/geographic/');
  await page.waitForSelector('#map.leaflet-container');
  await page.waitForFunction(() => document.querySelectorAll('#stateFilter option').length >= 3 && document.querySelectorAll('#puState option').length >= 3);

  await page.selectOption('#stateFilter','Lagos');
  await page.waitForFunction(() => document.querySelector('#puState').value === 'LA');
  await page.waitForFunction(() => document.querySelector('#puNotice').textContent.includes('1 polling units loaded') || document.querySelector('#puNotice').textContent.includes('1 polling unit'));
  assert.equal(await page.locator('#puState').inputValue(),'LA');
  assert.ok(pollingRequests.includes('LA'), 'report-state selection should request the same state polling-unit register');

  await page.selectOption('#puState','AB');
  await page.waitForFunction(() => document.querySelector('#stateFilter').value === 'Abia');
  await page.waitForFunction(() => window.pollingRequests?.includes('AB'));
  assert.equal(await page.locator('#stateFilter').inputValue(),'Abia');

  await page.locator('#refreshMap').click();
  await page.waitForFunction(() => document.querySelector('#puState').value === 'AB');
  assert.ok(pollingRequests.filter(id => id === 'AB').length >= 2, 'refresh should retain and reload the selected polling-unit state');
  assert.deepEqual(errors, []);
  await page.close();
});
