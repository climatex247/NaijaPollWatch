'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { registerGeoRoutes } = require('../geo-routes');

const hierarchy = {
    id: '1',
    name: 'ABIA',
    lgas: [{
        id: '1',
        code: '01',
        name: 'ABA NORTH',
        wards: [{
            id: '1',
            code: '01',
            name: 'EZIAMA',
            pus: [
                { id: '101', code: '001', name: 'RAILWAY QUARTERS I' },
                { id: '102', code: '002', name: 'RAILWAY QUARTERS II' }
            ]
        }]
    }]
};
const coordinates = {
    '101': { lat: 5.124, lng: 7.3702 },
    '102': { lat: null, lng: null }
};

test('polling-unit map endpoint returns the real hierarchy and only valid supplied coordinates', async t => {
    const originalFetch = global.fetch;
    const requested = [];
    global.fetch = async (url, options) => {
        const value = String(url);
        requested.push(value);
        if (value.endsWith('/state_1_abia.json')) {
            return new Response(JSON.stringify(hierarchy), {
                status: 200, headers: { 'content-type': 'application/json' }
            });
        }
        if (value.endsWith('/state_1_abia_coords.json')) {
            return new Response(JSON.stringify(coordinates), {
                status: 200, headers: { 'content-type': 'application/json' }
            });
        }
        return new Response('not found', { status: 404 });
    };

    const app = express();
    registerGeoRoutes(app);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        global.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
    });

    const origin = 'http://127.0.0.1:' + server.address().port;
    const response = await originalFetch(origin + '/api/geo/polling-units-map?stateId=1');
    assert.equal(response.status, 200);
    const data = await response.json();

    assert.equal(data.success, true);
    assert.equal(data.state, 'ABIA');
    assert.equal(data.total, 2);
    assert.equal(data.mapped, 1);
    assert.equal(data.unmapped, 1);
    assert.equal(data.pollingUnits[0].latitude, 5.124);
    assert.equal(data.pollingUnits[0].longitude, 7.3702);
    assert.equal(data.pollingUnits[1].latitude, null);
    assert.equal(data.pollingUnits[1].longitude, null);
    assert.ok(requested.some(url => url.endsWith('/state_1_abia.json')));
    assert.ok(requested.some(url => url.endsWith('/state_1_abia_coords.json')));
});

test('polling-unit map rejects unknown state identifiers without fabricating data', async t => {
    const app = express();
    registerGeoRoutes(app);
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));

    const response = await globalThis.fetch(
        'http://127.0.0.1:' + server.address().port +
        '/api/geo/polling-units-map?stateId=999'
    );
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.success, false);
    assert.match(data.message, /valid INEC state/i);
});
