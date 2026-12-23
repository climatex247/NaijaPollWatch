// Shared Neon Auth JWT bridge for Naija Poll Watch protected API pages.
(function () {
    'use strict';
    if (window.NPW_AUTH_READY) return;

    window.NPW_AUTH_READY = (async function () {
        try {
            const sdk = await import('https://esm.sh/@neondatabase/auth');
            if (typeof sdk.createInternalNeonAuth !== 'function') {
                throw new Error('Neon Auth SDK is missing createInternalNeonAuth.');
            }

            const neonAuth = sdk.createInternalNeonAuth(
                'https://ep-quiet-dawn-beg2jee2.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth'
            );

            if (!neonAuth || !neonAuth.adapter || typeof neonAuth.getJWTToken !== 'function') {
                throw new Error('Neon Auth client could not expose its session adapter.');
            }

            window.NPW_AUTH = neonAuth;
            window.NPW_GET_JWT = async function () {
                // Read the SDK's current session without forcing a network refresh.
                // This lets an already-authenticated member retain an identity
                // token for local offline report ownership when the device is
                // temporarily disconnected. The API still verifies every JWT.
                const session = await neonAuth.adapter.getSession();
                return session && session.data && session.data.session
                    ? session.data.session.token || null
                    : null;
            };

            // Expose only the user ID from the SDK-managed cached session.
            // This is a local queue-binding hint, never an authorization token.
            // The server still verifies a fresh/current JWT and binds the report
            // to the authenticated request identity when synchronization occurs.
            window.NPW_GET_CACHED_USER_ID = async function () {
                const session = await neonAuth.adapter.getSession();
                const data = session && session.data;
                const user = data && data.session && data.session.user
                    ? data.session.user
                    : (data && data.user ? data.user : null);
                return user && typeof user.id === 'string' && user.id.trim()
                    ? user.id.trim()
                    : null;
            };

            window.dispatchEvent(new CustomEvent('npw-auth-ready'));
            console.info('Naija Poll Watch protected-page auth bridge initialized.');
            return neonAuth;
        } catch (error) {
            window.NPW_AUTH_ERROR = error;
            console.error('Naija Poll Watch auth bridge failed:', error);
            window.dispatchEvent(new CustomEvent('npw-auth-error', {
                detail: { message: error && error.message ? error.message : 'Authentication initialization failed.' }
            }));
            return null;
        }
    })();
})();
