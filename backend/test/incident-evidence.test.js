'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const registerRoutes = require('../incident-evidence');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const WEBP = Buffer.from('RIFF0000WEBP', 'ascii');

function harness({ evidence = [], owner = true, admin = false, failPut = false } = {}) {
  const routes = { post: null, get: null };
  const storageCalls = [];
  const clientCalls = [];
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT incident_reference, reporter_user_id')) {
        return owner ? { rowCount: 1, rows: [{ reporter_user_id: 'member-1' }] } : { rowCount: 1, rows: [{ reporter_user_id: 'someone-else' }] };
      }
      if (sql.includes('SELECT 1 FROM admin_roles')) return admin ? { rowCount: 1, rows: [{ '?column?': 1 }] } : { rowCount: 0, rows: [] };
      if (sql.includes('SELECT evidence FROM election_incidents')) return { rowCount: 1, rows: [{ evidence }] };
      return { rowCount: 0, rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          clientCalls.push(sql);
          if (sql.includes('SELECT evidence')) return { rowCount: 1, rows: [{ evidence }] };
          return { rowCount: 1, rows: [] };
        },
        release() {}
      };
    }
  };
  const s3Client = {
    async send(command) {
      const name = command.constructor.name;
      storageCalls.push(name);
      if (name === 'PutObjectCommand' && failPut) throw new Error('simulated storage failure');
      if (name === 'GetObjectCommand') return { Body: { transformToByteArray: async () => JPEG } };
      return {};
    }
  };
  const app = {
    post(path, ...handlers) { routes.post = { path, handler: handlers.at(-1) }; },
    get(path, ...handlers) { routes.get = { path, handler: handlers.at(-1) }; },
    use() {}
  };
  registerRoutes(app, { pool, authenticate(_req, _res, next) { next(); }, getUserId() { return 'member-1'; }, s3Client });
  function response() {
    return {
      code: 200, body: null, headers: {},
      status(n) { this.code = n; return this; },
      json(value) { this.body = value; return this; },
      set(k, v) { this.headers[k] = v; return this; },
      type(v) { this.headers.type = v; return this; },
      send(value) { this.body = value; return this; }
    };
  }
  return { routes, storageCalls, clientCalls, response };
}

function postRequest(buffer = JPEG) {
  return {
    params: { reference: 'NPW-INC-TEST' },
    file: { buffer, mimetype: 'image/jpeg', originalname: 'photo.jpg' },
    body: { description: 'Field evidence' },
    get(name) { return name === 'X-NPW-Evidence-ID' ? '123e4567-e89b-42d3-a456-426614174000' : ''; }
  };
}

test('accepts supported image signatures and rejects spoofed content', () => {
  assert.equal(registerRoutes.inspectImage(JPEG).mimeType, 'image/jpeg');
  assert.equal(registerRoutes.inspectImage(PNG).mimeType, 'image/png');
  assert.equal(registerRoutes.inspectImage(WEBP).mimeType, 'image/webp');
  assert.equal(registerRoutes.inspectImage(Buffer.from('not an image')), null);
});

test('stores an authenticated owner photograph and commits its evidence metadata', async () => {
  const h = harness();
  const res = h.response();
  await h.routes.post.handler(postRequest(), res);
  assert.equal(res.code, 201);
  assert.equal(res.body.success, true);
  assert.ok(h.storageCalls.includes('PutObjectCommand'));
  assert.ok(h.clientCalls.includes('COMMIT'));
});

test('does not upload evidence for a report owned by another member', async () => {
  const h = harness({ owner: false });
  const res = h.response();
  await h.routes.post.handler(postRequest(), res);
  assert.equal(res.code, 404);
  assert.equal(h.storageCalls.length, 0);
});

test('does not upload a file with a spoofed image MIME type', async () => {
  const h = harness();
  const res = h.response();
  const req = postRequest(Buffer.from('not a JPEG'));
  await h.routes.post.handler(req, res);
  assert.equal(res.code, 400);
  assert.equal(h.storageCalls.length, 0);
});

test('uses upload ID idempotency and avoids duplicate object writes', async () => {
  const uploadId = '123e4567-e89b-42d3-a456-426614174000';
  const h = harness({ evidence: [{ uploadId, filename: 'photo.jpg', objectKey: 'incident-evidence/existing.jpg' }] });
  const res = h.response();
  await h.routes.post.handler(postRequest(), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.success, true);
  assert.equal(h.storageCalls.length, 0);
});

test('rolls back database work and deletes the object when storage upload fails', async () => {
  const h = harness({ failPut: true });
  const res = h.response();
  await h.routes.post.handler(postRequest(), res);
  assert.equal(res.code, 500);
  assert.ok(h.clientCalls.includes('ROLLBACK'));
  assert.ok(h.storageCalls.includes('DeleteObjectCommand'));
});

test('allows an administrator to retrieve private evidence bytes', async () => {
  const evidence = [{ uploadId: '123e4567-e89b-42d3-a456-426614174000', filename: 'photo.jpg', objectKey: 'incident-evidence/private.jpg', mimeType: 'image/jpeg' }];
  const h = harness({ evidence, owner: false, admin: true });
  const res = h.response();
  await h.routes.get.handler({ params: { reference: 'NPW-INC-TEST', index: '0' } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
  assert.equal(res.headers.type, 'image/jpeg');
  assert.ok(Buffer.isBuffer(res.body));
  assert.ok(h.storageCalls.includes('GetObjectCommand'));
});

test('does not retrieve private evidence for a non-owner non-admin', async () => {
  const evidence = [{ filename: 'photo.jpg', objectKey: 'incident-evidence/private.jpg', mimeType: 'image/jpeg' }];
  const h = harness({ evidence, owner: false, admin: false });
  const res = h.response();
  await h.routes.get.handler({ params: { reference: 'NPW-INC-TEST', index: '0' } }, res);
  assert.equal(res.code, 404);
  assert.equal(h.storageCalls.length, 0);
});
