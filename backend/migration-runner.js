'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function runMigrations(pool, options = {}) {
    const directory = options.directory || path.join(__dirname, 'migrations');
    const files = (await fs.readdir(directory))
        .filter(name => /^\d{3}-.*\.sql$/.test(name))
        .sort((a, b) => a.localeCompare(b));

    const client = await pool.connect();
    try {
        await client.query('SELECT pg_advisory_lock($1)', [741205120]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS public.npw_schema_migrations (
                migration_name TEXT PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);

        for (const name of files) {
            const sql = await fs.readFile(path.join(directory, name), 'utf8');
            const checksum = crypto.createHash('sha256').update(sql).digest('hex');
            const existing = await client.query(
                'SELECT checksum FROM public.npw_schema_migrations WHERE migration_name = $1',
                [name]
            );

            if (existing.rowCount) {
                if (existing.rows[0].checksum !== checksum) {
                    throw new Error('Applied migration was modified: ' + name);
                }
                continue;
            }

            await client.query('BEGIN');
            try {
                await client.query(sql);
                await client.query(
                    'INSERT INTO public.npw_schema_migrations (migration_name, checksum) VALUES ($1, $2)',
                    [name, checksum]
                );
                await client.query('COMMIT');
                console.log('[DB MIGRATION] Applied', name);
            } catch (error) {
                await client.query('ROLLBACK');
                throw new Error('Migration failed (' + name + '): ' + error.message);
            }
        }
    } finally {
        try {
            await client.query('SELECT pg_advisory_unlock($1)', [741205120]);
        } finally {
            client.release();
        }
    }
}

module.exports = { runMigrations };
