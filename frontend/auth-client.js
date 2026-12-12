// Browser-safe Neon Auth client bootstrap for static Naija Poll Watch pages.
(function () {
    'use strict';

    if (window.NPW_AUTH_READY) return;

    window.NPW_AUTH_READY = (async function () {
        try {
            const module = await import('https://esm.sh/@neondatabase/auth');
            if (!module || typeof module.createAuthClient !== 'function') {
                throw new Error('Neon Auth browser SDK did not load correctly.');
            }

            const client = module.createAuthClient(
                'https://ep-lingering-sun-bcrshuk3.neonauth.c-16.us-east-1.aws.neon.tech/neondb/auth'
            );

            window.NPW_AUTH = client;
            window.dispatchEvent(new CustomEvent('npw-auth-ready'));
            console.info('Naija Poll Watch authentication client initialized.');
            return client;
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
