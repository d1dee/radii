import { createAuthClient } from 'better-auth/react';
import { emailOTPClient } from 'better-auth/client/plugins';

// Use the Vite proxy in development and the configured API in production.
// Never share the admin or customer auth client/session.
export const authClient = createAuthClient({
    baseURL: import.meta.env.PROD ? import.meta.env.VITE_API_URL : undefined,
    basePath: '/api/affiliates/auth',
    plugins: [emailOTPClient()],
});
