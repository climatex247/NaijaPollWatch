'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const registerRoutes = require('../incident-evidence');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);

function createApp() {
  const stored = [];
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT incident_reference, reporter_user_id')) {
        return { rowCount: 1, rows: [{ reporter_user_id: 'member-1' }] };
      }
      if (sql.includes('SELECT 1 FROM admin_roles')) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('SELECT evidence')) return { rowCount: 1, rows: [{ evidence: [] }] };
          return { rowCount: 1, rows: [] };
        },
        release() {}
      };
    }
  };
  const s3Client = {
    async send(command) {
      stored.push({ command: command.constructor.name, input: command.input });
      return {};
    }
  };
  const app = express();
  registerRoutes(app, {
    pool,
    authenticate(_req, _res, next) { next(); },
    getUserId() { return 'member-1'; },
    s3Client
  });
  return { app, stored };
}

async function withServer(t, app, run) {
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  return run('http://127.0.0.1:' + address.port);
}

test('real Express multipart upload accepts a valid JPEG and stores it', async t => {
  const { app, stored } = createApp();
  await withServer(t, app, async base => {
    const form = new FormData();
    form.append('photo', new Blob([JPEG], { type: 'image/jpeg' }), 'field.jpg');
    form.append('description', 'Field evidence');
    const response = await fetch(base + '/api/incidents/NPW-INC-TEST/evidence', {
      method: 'POST',
      headers: { 'X-NPW-Evidence-ID': '123e4567-e89b-42d3-a456-426614174000' },
      body: form
    });
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(result.success, true);
    assert.ok(stored.some(item => item.command === 'PutObjectCommand'));
    assert.equal(stored[0].input.ContentType, 'image/jpeg');
  });
});

test('real Express multipart upload rejects a spoofed image payload', async t => {
  const { app, stored } = createApp();
  await withServer(t, app, async base => {
    const form = new FormData();
    form.append('photo', new Blob(['not a jpeg'], { type: 'image/jpeg' }), 'fake.jpg');
    const response = await fetch(base + '/api/incidents/NPW-INC-TEST/evidence', {
      method: 'POST',
      body: form
    });
    assert.equal(response.status, 400);
    assert.equal(stored.length, 0);
  });
});

test('real Express multipart upload enforces the five megabyte limit', async t => {
  const { app, stored } = createApp();
  await withServer(t, app, async base => {
    const form = new FormData();
    form.append('photo', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/jpeg' }), 'large.jpg');
    const response = await fetch(base + '/api/incidents/NPW-INC-TEST/evidence', {
      method: 'POST',
      body: form
    });
    assert.equal(response.status, 413);
    assert.equal(stored.length, 0);
  });
});
