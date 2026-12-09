import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins';
import { db } from './db';
import { affiliateAccount, affiliateSession, affiliateUser, affiliateVerification } from './db/schema/affiliate-portal';
import { env } from './env';
import { sendAffiliateOtpEmail } from './lib/email';

export const affiliateAuth = betterAuth({
    basePath: '/api/affiliates/auth', baseURL: env.apiUrl, secret: env.affiliateBetterAuthSecret,
    trustedOrigins: env.affiliateFrontendUrls,
    database: drizzleAdapter(db, { provider: 'pg', schema: { user: affiliateUser, session: affiliateSession, account: affiliateAccount, verification: affiliateVerification } }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128, requireEmailVerification: true, revokeSessionsOnPasswordReset: true },
    emailVerification: { sendOnSignUp: true, sendOnSignIn: true, autoSignInAfterVerification: true },
    session: { expiresIn: 86400, freshAge: 300, cookieCache: { enabled: false } },
    plugins: [emailOTP({ disableSignUp: true, overrideDefaultEmailVerification: true, sendVerificationOnSignUp: true,
        otpLength: 6, expiresIn: 300, allowedAttempts: 5, storeOTP: 'hashed',
        sendVerificationOTP: async input => { void sendAffiliateOtpEmail(input); },
    })],
    rateLimit: { enabled: true, customRules: { '/sign-in/email': { window: 60, max: 5 }, '/sign-up/email': { window: 60, max: 3 }, '/revoke-session': { window: 60, max: 5 }, '/revoke-other-sessions': { window: 60, max: 5 } } },
    advanced: { cookiePrefix: 'radii-affiliate' },
    hooks: { before: createAuthMiddleware(async ctx => {
        // Do not expose passwordless OTP sign-in or identity-changing/deletion
        // endpoints on a financial identity. Explicitly allow only this surface.
        const allowed = ['/sign-up/email', '/sign-in/email', '/sign-out', '/get-session', '/verify-password',
            '/change-password', '/list-sessions', '/revoke-session', '/revoke-other-sessions',
            '/email-otp/send-verification-otp', '/email-otp/verify-email', '/email-otp/request-password-reset', '/email-otp/reset-password'];
        if (!allowed.includes(ctx.path)) throw new APIError('NOT_FOUND', { message: 'Not found' });
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        if (ctx.path === '/sign-up/email' && Object.keys(body).some(k => !['name', 'email', 'password', 'callbackURL', 'rememberMe'].includes(k))) {
            throw new APIError('BAD_REQUEST', { message: 'Registration cannot claim an affiliate record' });
        }
        if (ctx.path === '/email-otp/send-verification-otp' && body.type !== 'email-verification' && body.type !== 'forget-password') {
            throw new APIError('BAD_REQUEST', { message: 'Password sign-in is required' });
        }
        if (ctx.path === '/list-sessions') {
            // Only listing bypasses freshness; authentication is still required.
            return { context: { context: { sessionConfig: { ...ctx.context.sessionConfig, freshAge: 0 } } } };
        }
        if (ctx.path === '/revoke-session' || ctx.path === '/revoke-other-sessions') {
            const session = await getAuthoritativeSessionFromCtx(ctx);
            if (!session) throw new APIError('UNAUTHORIZED', { message: 'Sign in again to manage sessions' });
            const password = body.password;
            if (typeof password !== 'string' || !password || password.length > 128) {
                throw new APIError('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: 'Enter your current password' });
            }
            const accounts = await ctx.context.internalAdapter.findAccounts(session.user.id);
            const credential = accounts.find(account => account.providerId === 'credential');
            if (!credential?.password || !await ctx.context.password.verify({ hash: credential.password, password })) {
                throw new APIError('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: 'Invalid password' });
            }
        }
    }) },
});
