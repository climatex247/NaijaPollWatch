// Browser-safe Neon Auth bootstrap for the static Naija Poll Watch frontend.
// createInternalNeonAuth exposes the JWT helper required by the API middleware.
(function () {
    'use strict';

    if (window.NPW_AUTH_READY) return;

    window.NPW_AUTH_READY = (async function () {
        try {
            const module = await import('https://esm.sh/@neondatabase/auth');
            if (!module || typeof module.createInternalNeonAuth !== 'function') {
                throw new Error('Neon Auth browser SDK does not expose the required JWT client.');
            }

            const auth = module.createInternalNeonAuth(
                'https://ep-lingering-sun-bcrshuk3.neonauth.c-16.us-east-1.aws.neon.tech/neondb/auth'
            );

            if (!auth || typeof auth.getJWTToken !== 'function' || !auth.adapter) {
                throw new Error('Neon Auth JWT client initialization was incomplete.');
            }

            window.NPW_AUTH = auth;
            window.dispatchEvent(new CustomEvent('npw-auth-ready'));
            console.info('Naija Poll Watch authentication client initialized.');
            return auth;
        } catch (error) {
            window.NPW_AUTH_ERROR = error;
            console.error('Naija Poll Watch authentication client failed to initialize:', error);
            window.dispatchEvent(new CustomEvent('npw-auth-error', {
                detail: { message: error && error.message ? error.message : 'Authentication client failed.' }
            }));
            return null;
        }
    })();
})();
