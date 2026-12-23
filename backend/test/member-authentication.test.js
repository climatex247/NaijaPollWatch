'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemberAuthenticator } = require('../member-profile');

async function fixture({ suspended = false } = {}) {
  const jose = await import('jose');
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const jwk = await jose.exportJWK(publicKey);
  const jwks = jose.createLocalJWKSet({
    keys: [{ ...jwk, kid: 'npw-auth-test-key', alg: 'RS256', use: 'sig' }]
  });
  const pool = {
    async query(sql, values) {
      assert.match(sql, /member_account_controls/);
      assert.equal(values[0], 'member-a');
      return suspended
        ? { rowCount: 1, rows: [{ status: 'suspended', reason: 'test' }] }
        : { rowCount: 0, rows: [] };
    }
  };
  const authenticate = await createMemberAuthenticator({ jwks, pool });
  async function token({ subject = 'member-a', expiration = '5m', email = 'member@example.test' } = {}) {
    let builder = new jose.SignJWT({ email, email_verified: true })
      .setProtectedHeader({ alg: 'RS256', kid: 'npw-auth-test-key' })
      .setSubject(subject)
      .setIssuedAt();
    if (expiration !== null) builder = builder.setExpirationTime(expiration);
    return builder.sign(privateKey);
  }
  return { authenticate, token };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

async function invoke(authenticate, authorization) {
  const req = { headers: authorization ? { authorization } : {}, memberUserId: null };
  const res = response();
  let nextCalled = false;
  await authenticate(req, res, () => { nextCalled = true; });
  return { req, res, nextCalled };
}

test('accepts a valid signed member JWT and derives identity from verified sub', async () => {
  const f = await fixture();
  const jwt = await f.token();
  const result = await invoke(f.authenticate, 'Bearer ' + jwt);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.memberUserId, 'member-a');
  assert.equal(result.req.memberEmail, 'member@example.test');
  assert.equal(result.req.memberEmailVerified, true);
});

test('rejects a JWT whose signature has been tampered with', async () => {
  const f = await fixture();
  const jwt = await f.token();
  const parts = jwt.split('.');
  parts[1] = Buffer.from(JSON.stringify({ sub: 'member-b', exp: 9999999999 })).toString('base64url');
  const result = await invoke(f.authenticate, parts.join('.'));
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});

test('rejects an expired signed member JWT', async () => {
  const f = await fixture();
  const jwt = await f.token({ expiration: '0s' });
  const result = await invoke(f.authenticate, 'Bearer ' + jwt);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
});

test('rejects requests without a bearer token', async () => {
  const f = await fixture();
  const result = await invoke(f.authenticate, null);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 401);
  assert.equal(result.res.body.message, 'Authentication required.');
});

test('blocks a valid token belonging to a suspended member account', async () => {
  const f = await fixture({ suspended: true });
  const jwt = await f.token();
  const result = await invoke(f.authenticate, 'Bearer ' + jwt);
  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
  assert.equal(result.res.body.code, 'ACCOUNT_SUSPENDED');
});
