const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env.local') });
require('dotenv').config({ path: __dirname + '/.env' });

const fs = require('fs');
const dns = require('dns').promises;
const { Pool } = require('pg');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');


async function resolveNeonIPv4(hostname) {
    const addresses = await dns.resolve4(hostname);

    if (!addresses.length) {
        throw new Error('No IPv4 addresses returned for Neon');
    }

    return [...new Set(addresses)];
}

async function connectDatabase() {
    if (!process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL is missing');
    }

    const url = new URL(process.env.DATABASE_URL);
    const hostname = url.hostname;

    console.log('Resolving Neon database...');

    const addresses = await resolveNeonIPv4(hostname);

    let lastError;

    for (const ip of addresses) {
        const pool = new Pool({
            host: ip,
            port: Number(url.port || 5432),
            database: decodeURIComponent(url.pathname.slice(1)),
            user: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
            ssl: {
                servername: hostname,
                rejectUnauthorized: true
            },
            max: 1,
            connectionTimeoutMillis: 15000,
            idleTimeoutMillis: 30000
        });

        try {
            await pool.query('SELECT 1');

            console.log('NEON CONNECTION: SUCCESS');

            return pool;
        } catch (error) {
            lastError = error;
            await pool.end().catch(() => {});
            console.log('Endpoint failed:', error.message);
        }
    }

    throw lastError || new Error('Neon connection failed');
}

async function main() {
    const mode = process.argv[2];

    if (!['--status', '--apply'].includes(mode)) {
        console.log('Usage:');
        console.log('node migrate.js --status');
        console.log('node migrate.js --apply');
        return;
    }

    const pool = await connectDatabase();
    const client = await pool.connect();

    let locked = false;

    try {
        const files = fs.readdirSync(MIGRATIONS_DIR)
            .filter(file => /^\d{3}-.+\.sql$/.test(file))
            .sort();

        const migrations = files.map(file => ({
            name: file,
            sql: fs.readFileSync(
                path.join(MIGRATIONS_DIR, file),
                'utf8'
            )
        }));

        const expectedTables = [
            ...new Set(
                migrations.flatMap(migration =>
                    [...migration.sql.matchAll(
                        /CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)/gi
                    )].map(match => match[1])
                )
            )
        ];

        const tableResult = await client.query(
            `SELECT tablename
             FROM pg_tables
             WHERE schemaname = 'public'
             AND tablename = ANY($1::text[])
             ORDER BY tablename`,
            [expectedTables]
        );

        const historyResult = await client.query(
            `SELECT to_regclass('public.schema_migrations') AS name`
        );

        const historyExists = !!historyResult.rows[0].name;

        console.log('\n===== DATABASE SCHEMA =====');

        console.log(
            'Existing application tables:',
            tableResult.rows.length
        );

        tableResult.rows.forEach(row =>
            console.log(' -', row.tablename)
        );

        console.log(
            'Migration history:',
            historyExists ? 'EXISTS' : 'NOT CREATED'
        );

        if (!historyExists && tableResult.rows.length > 0) {
            console.log('\nMIGRATION SAFETY CHECK FAILED.');
            console.log(
                'Existing tables were found without migration history.'
            );
            console.log(
                'No changes have been made. Schema adoption must be reviewed first.'
            );
            return;
        }

        let applied = new Map();

        if (historyExists) {
            const result = await client.query(
                `SELECT migration_name, checksum
                 FROM schema_migrations`
            );

            applied = new Map(
                result.rows.map(row => [
                    row.migration_name,
                    row.checksum
                ])
            );
        }

        console.log('\n===== MIGRATION STATUS =====');

        for (const migration of migrations) {
            const crypto = require('crypto');

            const checksum = crypto
                .createHash('sha256')
                .update(migration.sql)
                .digest('hex');

            const previous = applied.get(migration.name);

            if (previous && previous !== checksum) {
                throw new Error(
                    `Migration changed after application: ${migration.name}`
                );
            }

            console.log(
                previous ? '[APPLIED]' : '[PENDING]',
                migration.name
            );
        }

        if (mode === '--status') {
            console.log('\nSTATUS CHECK COMPLETE.');
            return;
        }

        await client.query(
            'SELECT pg_advisory_lock(74120261109)'
        );

        locked = true;

        await client.query('BEGIN');

        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                migration_name TEXT PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);

        await client.query('COMMIT');

        console.log('\n===== APPLYING MIGRATIONS =====');

        for (const migration of migrations) {
            const crypto = require('crypto');

            const checksum = crypto
                .createHash('sha256')
                .update(migration.sql)
                .digest('hex');

            const previous = await client.query(
                `SELECT checksum
                 FROM schema_migrations
                 WHERE migration_name = $1`,
                [migration.name]
            );

            if (previous.rowCount) {
                if (previous.rows[0].checksum !== checksum) {
                    throw new Error(
                        `Checksum mismatch: ${migration.name}`
                    );
                }

                console.log('SKIPPED:', migration.name);
                continue;
            }

            console.log('APPLYING:', migration.name);

            await client.query('BEGIN');

            try {
                await client.query(migration.sql);

                await client.query(
                    `INSERT INTO schema_migrations
                     (migration_name, checksum)
                     VALUES ($1, $2)`,
                    [migration.name, checksum]
                );

                await client.query('COMMIT');

                console.log('SUCCESS:', migration.name);

            } catch (error) {
                await client.query('ROLLBACK');

                console.error(
                    'FAILED:',
                    migration.name,
                    error.message
                );

                throw error;
            }
        }

        console.log('\nALL MIGRATIONS COMPLETED.');

    } finally {
        if (locked) {
            await client.query(
                'SELECT pg_advisory_unlock(74120261109)'
            ).catch(() => {});
        }

        client.release();
        await pool.end();
    }
}

main().catch(error => {
    console.error('\nMIGRATION ERROR:', error.message);
    process.exitCode = 1;
});
