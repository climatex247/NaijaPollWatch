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
                'https://ep-lingering-sun-bcrshuk3.neonauth.c-16.us-east-1.aws.neon.tech/neondb/auth'
            );

            if (!neonAuth || !neonAuth.adapter || typeof neonAuth.getJWTToken !== 'function') {
                throw new Error('Neon Auth client could not expose its session adapter.');
            }

            window.NPW_AUTH = neonAuth;
            window.NPW_GET_JWT = async function () {
                const session = await neonAuth.adapter.getSession({
                    fetchOptions: { headers: { 'X-Force-Fetch': 'true' } }
                });
                return session && session.data && session.data.session
                    ? session.data.session.token || null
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
