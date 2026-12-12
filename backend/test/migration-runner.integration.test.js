'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { runMigrations } = require('../migration-runner');

test('runs all numbered migrations against PostgreSQL and is safe on restart', {
    skip: !process.env.TEST_DATABASE_URL
}, async () => {
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
        const migrationDirectory = path.join(__dirname, '..', 'migrations');
        const expected = (await fs.readdir(migrationDirectory))
            .filter(name => /^\d{3}-.*\.sql$/.test(name));

        // Production already has the core member_profiles table; migrations
        // in this repository extend that baseline schema rather than create it.
        await pool.query('CREATE TABLE public.member_profiles (id TEXT PRIMARY KEY)');
        await runMigrations(pool);
        const first = await pool.query(
            'SELECT migration_name, checksum FROM public.npw_schema_migrations ORDER BY migration_name'
        );
        assert.equal(first.rowCount, expected.length);
        assert.ok(first.rows.every(row => /^[a-f0-9]{64}$/.test(row.checksum)));

        await runMigrations(pool);
        const second = await pool.query(
            'SELECT migration_name, checksum FROM public.npw_schema_migrations ORDER BY migration_name'
        );
        assert.deepEqual(second.rows, first.rows);

        const requiredTables = [
            'member_profiles',
            'election_incidents',
            'messages',
            'member_records',
            'observer_assignments',
            'observer_attendance',
            'observer_applications',
            'polling_unit_observations'
        ];
        const tableResult = await pool.query(
            'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = ANY($2::text[])',
            ['public', requiredTables]
        );
        const found = new Set(tableResult.rows.map(row => row.table_name));
        for (const table of requiredTables) {
            assert.ok(found.has(table), 'Expected migration-created table: ' + table);
        }
    } finally {
        await pool.end();
    }
});
