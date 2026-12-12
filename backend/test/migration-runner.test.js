'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { runMigrations } = require('../migration-runner');

class FakeClient {
    constructor() {
        this.ledger = new Map();
        this.applied = [];
        this.calls = [];
        this.released = false;
        this.failMigration = false;
    }

    async query(sql, params = []) {
        const statement = String(sql).trim();
        this.calls.push(statement);

        if (statement.startsWith('SELECT checksum FROM')) {
            const checksum = this.ledger.get(params[0]);
            return checksum
                ? { rowCount: 1, rows: [{ checksum }] }
                : { rowCount: 0, rows: [] };
        }
        if (statement.startsWith('INSERT INTO public.npw_schema_migrations')) {
            this.ledger.set(params[0], params[1]);
            return { rowCount: 1, rows: [] };
        }
        if (statement === 'BEGIN' || statement === 'COMMIT' ||
            statement === 'ROLLBACK' ||
            statement.startsWith('SELECT pg_advisory_lock') ||
            statement.startsWith('SELECT pg_advisory_unlock') ||
            statement.startsWith('CREATE TABLE IF NOT EXISTS public.npw_schema_migrations')) {
            return { rowCount: 0, rows: [] };
        }
        if (this.failMigration && statement.includes('CREATE TABLE migration_failure')) {
            throw new Error('simulated SQL failure');
        }
        if (statement.includes('CREATE TABLE migration_')) {
            this.applied.push(statement);
        }
        return { rowCount: 0, rows: [] };
    }

    release() {
        this.released = true;
    }
}

async function fixture(t, migrations) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'npw-migrations-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    for (const [name, sql] of Object.entries(migrations)) {
        await fs.writeFile(path.join(directory, name), sql, 'utf8');
    }
    const client = new FakeClient();
    const pool = { connect: async () => client };
    return { directory, client, pool };
}

test('applies numbered migrations once and skips them on repeat startup', async t => {
    const { directory, client, pool } = await fixture(t, {
        '002-second.sql': 'CREATE TABLE migration_second (id INTEGER);',
        '001-first.sql': 'CREATE TABLE migration_first (id INTEGER);'
    });

    await runMigrations(pool, { directory });
    assert.deepEqual(client.applied, [
        'CREATE TABLE migration_first (id INTEGER);',
        'CREATE TABLE migration_second (id INTEGER);'
    ]);
    assert.equal(client.ledger.size, 2);

    const appliedBeforeRestart = client.applied.length;
    await runMigrations(pool, { directory });
    assert.equal(client.applied.length, appliedBeforeRestart);
    assert.equal(client.ledger.size, 2);
    assert.equal(client.calls.filter(sql => sql === 'SELECT pg_advisory_lock($1)').length, 2);
    assert.equal(client.calls.filter(sql => sql === 'SELECT pg_advisory_unlock($1)').length, 2);
    assert.equal(client.released, true);
});

test('rejects a changed checksum for an already-applied migration', async t => {
    const { directory, client, pool } = await fixture(t, {
        '001-first.sql': 'CREATE TABLE migration_first (id INTEGER);'
    });
    client.ledger.set(
        '001-first.sql',
        crypto.createHash('sha256').update('different SQL').digest('hex')
    );

    await assert.rejects(
        runMigrations(pool, { directory }),
        /Applied migration was modified: 001-first\.sql/
    );
    assert.equal(client.applied.length, 0);
    assert.equal(client.released, true);
});

test('rolls back a failed migration and releases the database client', async t => {
    const { directory, client, pool } = await fixture(t, {
        '001-failure.sql': 'CREATE TABLE migration_failure (id INTEGER);'
    });
    client.failMigration = true;

    await assert.rejects(
        runMigrations(pool, { directory }),
        /Migration failed \(001-failure\.sql\): simulated SQL failure/
    );
    assert.ok(client.calls.includes('ROLLBACK'));
    assert.equal(client.ledger.size, 0);
    assert.equal(client.released, true);
});
