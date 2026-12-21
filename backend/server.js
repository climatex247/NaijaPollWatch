/* Deployment marker: deploy messaging and authenticated community photo access fixes. */
const path = require('path');

require('dotenv').config({
    path: path.resolve(__dirname, '../.env.local')
});

require('dotenv').config({
    path: path.resolve(__dirname, '.env')
});

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const https = require('node:https');
const { registerMemberProfileRoutes } = require('./member-profile');
const { registerGeoRoutes } = require('./geo-routes');
const createAdminRouter = require('./admin');
const createAdminPlatformRouter = require('./admin-platform');

// NEON_SNI_DNS_FIX
let pool = null;
let server = null;

const app = express();
// Render terminates TLS at one trusted reverse-proxy hop. This allows
// Express rate-limit to use the forwarded client IP safely.
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// Log failed HTTP routes without exposing request bodies, credentials, or query strings.
app.use((req, res, next) => {
    res.on('finish', () => {
        if (res.statusCode >= 400) {
            console.warn('[HTTP ERROR]', req.method, req.path, res.statusCode);
        }
    });
    next();
});



app.use(helmet({
    contentSecurityPolicy: false
}));

app.use(cors({
    origin: process.env.CORS_ORIGIN || false
}));

app.use(express.json({
    limit: '2mb',
    verify: (req, res, buffer) => {
        if (req.originalUrl.split('?')[0] === '/api/donations/webhook') {
            req.rawBody = Buffer.from(buffer);
        }
    }
}));
app.use(express.urlencoded({ extended: true }));

app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false
}));

app.use(express.static(
    path.join(__dirname, '../frontend')
));

// Serve the branded SVG favicon for browsers requesting the conventional ICO path.
app.get('/favicon.ico', (req, res) => {
    res.type('image/svg+xml');
    res.sendFile(path.join(__dirname, '../frontend/favicon.svg'));
});

app.get('/api/health', (req, res) => {
    res.json({
        success: true,
        application: 'Naija Poll Watch',
        status: 'operational',
        version: '1.0.0',
        timestamp: new Date().toISOString()
    });
});

app.get('/api/health/db', async (req, res) => {
    if (!pool) {
        return res.status(503).json({
            success: false,
            database: 'not_configured'
        });
    }

    try {
        const result = await pool.query(
            'SELECT current_database() AS database, version() AS version'
        );

        // Public health checks disclose availability only, never database
        // names or engine/build details.
        res.json({
            success: true,
            database: 'connected'
        });
    } catch (error) {
        console.error('Database health check failed:', error.message);

        res.status(503).json({
            success: false,
            database: 'unavailable'
        });
    }
});

app.get('/api', (req, res) => {
    res.json({
        application: 'Naija Poll Watch',
        motto: 'Count it, Check and Confirm Vote.',
        message: 'Welcome to Naija Poll Watch API'
    });
});


async function resolveNeonIPv4(hostname) {
    const endpoint = new URL('https://cloudflare-dns.com/dns-query');
    endpoint.searchParams.set('name', hostname);
    endpoint.searchParams.set('type', 'A');

    const data = await new Promise((resolve, reject) => {
        const req = https.get(endpoint, {
            headers: { accept: 'application/dns-json' },
            timeout: 15000
        }, res => {
            let body = '';

            res.setEncoding('utf8');
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                if (res.statusCode !== 200) {
                    return reject(new Error(
                        'Cloudflare DNS HTTP ' + res.statusCode
                    ));
                }

                try {
                    resolve(JSON.parse(body));
                } catch (error) {
                    reject(error);
                }
            });
        });

        req.on('timeout', () => {
            req.destroy(new Error('Cloudflare DNS timeout'));
        });

        req.on('error', reject);
    });

    if (data.Status !== 0) {
        throw new Error('Cloudflare DNS returned status ' + data.Status);
    }

    const addresses = (data.Answer || [])
        .filter(record => record.type === 1)
        .map(record => record.data);

    if (!addresses.length) {
        throw new Error('No IPv4 addresses returned for Neon');
    }

    return [...new Set(addresses)];
}
async function startServer() {
    if (!process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL is missing');
    }

    const databaseUrl = new URL(process.env.DATABASE_URL);
    const hostname = databaseUrl.hostname;

    console.log('Resolving Neon database hostname...');

    const addresses = await resolveNeonIPv4(hostname);

    console.log('Neon IP addresses discovered:', addresses.length);

    let lastError;

    for (const ip of addresses) {
        console.log('Testing Neon database endpoint:', ip);

        const candidate = new Pool({
            host: ip,
            port: Number(databaseUrl.port || 5432),
            database: decodeURIComponent(databaseUrl.pathname.slice(1)),
            user: decodeURIComponent(databaseUrl.username),
            password: decodeURIComponent(databaseUrl.password),
            ssl: {
                servername: hostname,
                rejectUnauthorized: true
            },
            max: 10,
            connectionTimeoutMillis: 15000,
            idleTimeoutMillis: 30000
        });

        candidate.on('error', error => {
            console.error('PostgreSQL pool error:', error.message);
        });

        try {
            await candidate.query('SELECT 1');

            pool = candidate;

            console.log('NEON DATABASE CONNECTION: SUCCESS');

            break;
        } catch (error) {
            lastError = error;

            console.error('Neon endpoint connection failed:', error.message);

            await candidate.end().catch(() => {});
        }
    }

    if (!pool) {
        throw lastError || new Error('Unable to connect to Neon');
    }

    const { runMigrations } = require('./migration-runner');
    await runMigrations(pool);

    const geoRouteControls = registerGeoRoutes(app, { pool });

    const authContext = await registerMemberProfileRoutes(app, () => pool);
    const { authenticate, getUserId } = authContext;

    // Profile avatars are used by the authenticated messaging and community interfaces.
    const registerProfilePhotoRoutes = require('./profile-photo');
    registerProfilePhotoRoutes(app, { pool, authenticate, getUserId });

    const registerObserverVerificationRoutes = require('./observer-verification');
    registerObserverVerificationRoutes(app, { pool, authenticate, getUserId });

    const createAIAssistantRouter = require('./ai-assistant');
    app.use('/api/ai-assistant', createAIAssistantRouter(pool, authenticate, getUserId));

    // Member-facing community and private messaging APIs.
    // Both use the same verified Neon JWT authentication as the other member services.
    const createCommunityRouter = require('./community');
    app.use('/api/community', createCommunityRouter(pool, authenticate, getUserId));

    const createMessagingRouter = require('./messaging');
    app.use('/api/messages', createMessagingRouter(pool, authenticate, getUserId));

    // Member records and notifications were implemented but not mounted.
    const createMemberRecordsRouter = require('./member-records');
    app.use('/api/member-records', createMemberRecordsRouter(pool, authenticate, getUserId));

    const createNotificationsRouter = require('./notifications');
    app.use('/api/notifications', createNotificationsRouter(pool, authenticate, getUserId));


    const registerPaystackDonationRoutes = require('./paystack-donations');
    registerPaystackDonationRoutes(app, { pool });

    const registerReferralRoutes = require('./referral-routes');
    registerReferralRoutes(app, {
        pool,
        authenticate,
        getUserId
    });

    async function requireAdmin(req, res, next) {
        try {
            const result = await pool.query(
                'SELECT role FROM admin_roles WHERE user_id = $1',
                [getUserId(req)]
            );

            if (!result.rowCount) {
                return res.status(403).json({
                    success: false,
                    message: 'Administrator access required.'
                });
            }

            req.adminRole = result.rows[0].role;
            next();
        } catch (error) {
            console.error('Admin authorization failed:', error.message);
            return res.status(500).json({
                success: false,
                message: 'Could not verify administrator access.'
            });
        }
    }

    

const registerObserverAssignmentRoutes = require('./observer-assignments');
registerObserverAssignmentRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
});

const registerObserverDeploymentIntelligenceRoutes = require('./observer-deployment-intelligence');
registerObserverDeploymentIntelligenceRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
});

const registerElectionSituationRoutes = require('./election-situation');
registerElectionSituationRoutes(app, {
    pool,
    authenticate,
    requireAdmin,
    getUserId
});

const registerElectionObservationRoutes = require('./election-observations');
    registerElectionObservationRoutes(app, {
        pool,
        authenticate,
        getUserId,
        requireAdmin
    });
    const registerIncidentEvidenceRoutes = require('./incident-evidence');
    registerIncidentEvidenceRoutes(app, { pool, authenticate, getUserId });

    const registerEvidenceVerificationRoutes = require('./evidence-verification');
    registerEvidenceVerificationRoutes(app, { pool, authenticate, requireAdmin, getUserId });

    const registerElectionIncidentRoutes = require('./election-incidents');
    registerElectionIncidentRoutes(app, {
        pool,
        authenticate,
        getUserId,
        requireAdmin
    });

    const registerEducationRoutes = require('./education-centre');
    registerEducationRoutes(app, { pool, authenticate, getUserId });

    // Member feedback submission and personal feedback history.
    const createFeedbackRouter = require('./feedback');
    app.use('/api/feedback', createFeedbackRouter(pool, authenticate, getUserId));
    // Member coordinate evidence submissions and administrator review.
    const createPollingUnitCoordinateRouter = require('./polling-unit-coordinate-verification');
    const coordinateRouters = createPollingUnitCoordinateRouter({
        pool, authenticate, requireAdmin, getUserId,
        invalidatePollingUnitCache: geoRouteControls.invalidatePollingUnitCache
    });
    app.use('/api/geo/polling-unit-coordinates', coordinateRouters.memberRouter);
    app.use('/api/admin', coordinateRouters.adminRouter);


    app.use('/api/admin', createAdminRouter(pool, authenticate, getUserId));

    app.use('/api/admin', createAdminPlatformRouter({
        pool,
        authenticate,
        requireAdmin,
        getUserId
    }));


    app.use((req, res) => {
        res.status(404).json({
            success: false,
            message: 'Resource not found'
        });
    });

    server = app.listen(PORT, '0.0.0.0', () => {
        console.log('====================================');
        console.log('       NAIJA POLL WATCH');
        console.log('====================================');
        console.log('Backend running on port', PORT);
        console.log('PostgreSQL: CONNECTED');
        console.log('====================================');
    });
}

startServer().catch(error => {
    console.error('APPLICATION STARTUP FAILED:', error.message);
    process.exit(1);
});

async function shutdown() {
    console.log('Shutting down Naija Poll Watch...');

    server.close(async () => {
        if (pool) await pool.end();
        process.exit(0);
    });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
