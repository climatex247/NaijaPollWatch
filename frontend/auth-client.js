import { createAuthClient } from '@neondatabase/auth';

const NEON_AUTH_URL =
  'https://ep-lingering-sun-bcrshuk3.neonauth.c-16.us-east-1.aws.neon.tech/neondb/auth';

const auth = createAuthClient(NEON_AUTH_URL);

window.NPW_AUTH = auth;

console.log('Naija Poll Watch authentication client initialized.');
