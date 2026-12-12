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

test('member and admin incident maps work with mocked API responses', async t => {
    server = http.createServer((req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (pathname === '/auth-client.js') {
            res.writeHead(200, { 'content-type':'text/javascript' });
            return res.end("window.NPW_AUTH_READY=Promise.resolve();window.NPW_AUTH={getJWTToken:async()=> 'browser-test-token'};window.NPW_GET_JWT=async()=> 'browser-test-token';");
        }
        if (pathname === '/assets/js/npw-gps.js') {
            res.writeHead(200, { 'content-type':'text/javascript' });
            return res.end("window.NPW_GPS={getCurrentPosition:async()=>({latitude:9.08,longitude:8.67,accuracy:10})};");
        }
        if (pathname === '/assets/js/npw-i18n.js' || pathname === '/assets/js/i18n/en.js') {
            res.writeHead(200, { 'content-type':'text/javascript' });
            return res.end('');
        }
        const safePath = path.resolve(root, '.' + pathname);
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
    await context.route('https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', route =>
        route.fulfill({ path:leafletPath, contentType:'text/javascript' })
    );
    await context.route('https://{a,b,c}.tile.openstreetmap.org/**', route =>
        route.fulfill({ status:200, contentType:'image/png', body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n6sAAAAASUVORK5CYII=', 'base64') })
    );
    await context.route('**/api/**', async route => {
        const url = new URL(route.request().url());
        const pathname = url.pathname;
        let body = { success:true };
        if (pathname === '/api/geo/states') {
            body.states = [{code:'AB',name:'Abia'},{code:'LA',name:'Lagos'}];
        } else if (pathname === '/api/geo/lgas') {
            body.lgas = [{code:'ABA',name:'Aba North'}];
        } else if (pathname === '/api/geo/wards') {
            body.wards = [{code:'WARD1',name:'Eziukwu'}];
        } else if (pathname === '/api/geo/polling-units') {
            body.pollingUnits = [{code:'PU001',name:'Community Primary School'}];
        } else if (pathname === '/api/incidents/my-reports') {
            body.incidents = [];
        } else if (pathname === '/api/incidents' && route.request().method() === 'GET') {
            body.incidents = [
                {incident_reference:'NPW-TEST-1',title:'Test incident with GPS',description:'Browser fixture',incident_type:'violence',status:'submitted',severity:'high',latitude:9.08,longitude:8.67,state_code:'AB',lga_code:'ABA',ward_code:'WARD1',polling_unit_code:'PU001',occurred_at:'2026-12-12T10:00:00Z',created_at:'2026-12-12T10:00:00Z'},
                {incident_reference:'NPW-TEST-2',title:'Report without GPS',description:'No coordinates',incident_type:'other',status:'submitted',severity:'low',latitude:null,longitude:null,occurred_at:'2026-12-12T10:00:00Z',created_at:'2026-12-12T10:00:00Z'}
            ];
        } else if (pathname === '/api/geo/polling-units-map') {
            body.state='Abia'; body.total=2; body.mapped=1; body.unmapped=1; body.source='Browser test fixture';
            body.pollingUnits=[{id:'1',name:'Mapped unit',latitude:5.1,longitude:7.3},{id:'2',name:'Unmapped unit',latitude:null,longitude:null}];
        } else if (pathname === '/api/incidents' && route.request().method() === 'POST') {
            body.incident={incident_reference:'NPW-TEST-3'};
        }
        await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
    });

    await t.test('member page initializes map and loads geographic selectors', async () => {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/incidents.html');
        await page.waitForSelector('#gpsMap.leaflet-container');
        await page.waitForFunction(() => document.querySelectorAll('#stateCode option').length >= 3);
        await page.selectOption('#stateCode','AB');
        await page.waitForFunction(() => document.querySelectorAll('#lgaCode option').length >= 2);
        await page.selectOption('#lgaCode','ABA');
        await page.waitForFunction(() => document.querySelectorAll('#wardCode option').length >= 2);
        await page.selectOption('#wardCode','WARD1');
        await page.waitForFunction(() => document.querySelectorAll('#pollingUnitCode option').length >= 2);
        assert.equal(await page.locator('#pollingUnitCode option').nth(1).textContent(),'Community Primary School');
        await page.locator('#gpsMap').click({position:{x:100,y:100}});
        await page.waitForFunction(() => document.querySelector('#gpsStatus').textContent.includes('Incident location selected on map'));
        assert.deepEqual(errors,[]);
        await page.close();
    });

    await t.test('admin page plots incident and polling-unit markers and clears them', async () => {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/admin-incidents.html');
        await page.waitForSelector('#incidentMap.leaflet-container');
        await page.selectOption('#filterState','AB');
        await page.locator('#loadButton').click();
        await page.waitForFunction(() => document.querySelector('#mapSummary').textContent.includes('1 incident location(s) plotted'));
        assert.match(await page.locator('#mapSummary').textContent(),/1 report\(s\) have no valid GPS coordinates/);
        await page.locator('#showPollingUnits').click();
        await page.waitForFunction(() => document.querySelector('#pollingUnitSummary').textContent.includes('1 mapped polling units of 2'));
        await page.locator('#clearPollingUnits').click();
        assert.match(await page.locator('#pollingUnitSummary').textContent(),/markers hidden/i);
        assert.deepEqual(errors,[]);
        await page.close();
    });
});
