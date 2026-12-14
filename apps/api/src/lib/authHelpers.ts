// Phone+PIN portal authentication shared by the customer-facing portals
// (hotspot, PPPoE). Both portals authenticate the same better-auth users:
// the username is the phone number and the password a 4-digit PIN, with a
// synthetic per-phone email kept unique so one phone maps to exactly one
// account no matter which portal it registered on.

import {
    forgotPinSchema,
    loginSchema,
    pppoeSignUpSchema,
    resetPinSchema,
    signUpSchema,
} from '@radii/shared';
import { APIError } from 'better-auth/api';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { auth } from '../auth';
import { apiLogger } from '../logging';
import type { AppContext } from '../types';
import { jsonError, jsonFieldErrors } from './error';
import { portalOtpConnection } from './sms';
import { requestPppoeProvisioning } from './pppoeSignups';
import { getAdminIdForNasDevice } from './adminSettings';
import {
    claimPppoeAccount,
    pendingPppoeClaimExists,
} from './pppoeAccounts';

const logger = apiLogger.getChild('auth');

function normalizePhone(phone: string) {
    return phone.replace(/\D/g, '');
}

// Synthetic unique email derived from the phone; shared across portals so a
// phone registers once for all of them. Never receives real mail — it only
// anchors the account and the OTP flows (see lib/sms.ts).
export function portalEmailForPhone(phone: string) {
    return `${normalizePhone(phone)}@hotspot.local`;
}

// --- Per-account PIN brute-force lockout ------------------------------------
// better-auth's HTTP rate limiting is per IP, and the portal login runs
// server-side (auth.api.signInUsername) so it bypasses that limiter entirely.
// A 4-digit PIN is only a 10^4 space, so consecutive sign-in failures are
// additionally bounded per account: after LOCKOUT_MAX_FAILURES consecutive
// failures the normalized phone is locked for LOCKOUT_WINDOW_MS. A locked
// identifier answers with the exact invalid-credentials shape (no oracle) and
// the PIN is never logged. Entries expire and are swept periodically, and the
// Map is hard-capped with oldest-inserted-first eviction, so a flood of
// random phone numbers cannot grow it without bound.

const LOCKOUT_MAX_FAILURES = 10;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_CLEANUP_INTERVAL_MS = 60 * 1000;

// Hard cap on tracked identifiers. Map iteration order is insertion order,
// so eviction drops the oldest-inserted keys first (same pattern as
// MAX_TRACKED_KEYS in middleware/rateLimit.ts).
const LOCKOUT_MAX_TRACKED_KEYS = 10_000;

type LockoutEntry = {
    failures: number;
    lockedUntil: number | null;
    lastFailure: number;
};

const loginLockouts = new Map<string, LockoutEntry>();
let lastLockoutCleanup = Date.now();

function sweepLockouts(now: number) {
    if (now - lastLockoutCleanup < LOCKOUT_CLEANUP_INTERVAL_MS) return;
    lastLockoutCleanup = now;
    for (const [key, entry] of loginLockouts) {
        const expiredLock =
            entry.lockedUntil !== null && entry.lockedUntil <= now;
        const staleFailures =
            entry.lockedUntil === null &&
            now - entry.lastFailure > LOCKOUT_WINDOW_MS;
        if (expiredLock || staleFailures) loginLockouts.delete(key);
    }
}

function isLoginLocked(key: string): boolean {
    const now = Date.now();
    sweepLockouts(now);
    const entry = loginLockouts.get(key);
    if (!entry) return false;
    if (entry.lockedUntil !== null) {
        if (entry.lockedUntil > now) return true;
        // Lock expired — the identifier starts fresh.
        loginLockouts.delete(key);
        return false;
    }
    if (now - entry.lastFailure > LOCKOUT_WINDOW_MS) {
        // Failure window elapsed without a lock — forget the stale counter.
        loginLockouts.delete(key);
    }
    return false;
}

function recordLoginFailure(key: string) {
    const now = Date.now();
    sweepLockouts(now);
    const entry = loginLockouts.get(key) ?? {
        failures: 0,
        lockedUntil: null,
        lastFailure: now,
    };
    entry.failures += 1;
    entry.lastFailure = now;
    if (entry.failures >= LOCKOUT_MAX_FAILURES) {
        entry.lockedUntil = now + LOCKOUT_WINDOW_MS;
        entry.failures = 0;
    }
    if (!loginLockouts.has(key)) {
        while (loginLockouts.size >= LOCKOUT_MAX_TRACKED_KEYS) {
            const oldest = loginLockouts.keys().next().value;
            if (oldest === undefined) break;
            loginLockouts.delete(oldest);
        }
    }
    loginLockouts.set(key, entry);
}

function resetLoginFailures(key: string) {
    loginLockouts.delete(key);
}

export function fieldErrorsFromIssues(
    issues: Array<{ path: Array<unknown>; message: string }>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const issue of issues) {
        const key =
            issue.path
                .map((p) =>
                    typeof p === 'object' && p !== null
                        ? String((p as { key?: unknown }).key)
                        : String(p),
                )
                .join('.') || 'form';
        if (!out[key]) out[key] = issue.message;
    }
    return out;
}

export function forwardCookies(
    c: AppContext,
    headers: Headers,
    body: unknown,
) {
    const res = c.json(body);
    for (const cookie of headers.getSetCookie()) {
        res.headers.append('Set-Cookie', cookie);
    }
    return res;
}

// The single invalid-credentials response shape. The per-account lockout
// returns exactly this too, so a locked identifier is indistinguishable from
// a wrong PIN.
function invalidPhoneOrPin(c: AppContext) {
    return jsonFieldErrors(
        c,
        401,
        { pin: 'Invalid phone number or PIN' },
        'Invalid phone number or PIN',
    );
}

export function respondAuthError(c: AppContext, err: unknown) {
    if (err instanceof APIError) {
        const code = String((err as { code?: string }).code || '').toLowerCase();
        const message = (err.message || '').toLowerCase();
        if (
            code.includes('exists') ||
            code.includes('taken') ||
            message.includes('already') ||
            message.includes('exist')
        ) {
            return jsonFieldErrors(
                c,
                409,
                { phoneNumber: 'Phone number already registered' },
                'Phone number already registered',
            );
        }
        if (
            message.includes('password') ||
            message.includes('credential') ||
            message.includes('invalid')
        ) {
            return invalidPhoneOrPin(c);
        }
        return jsonError(
            c,
            (err.status as ContentfulStatusCode) || 400,
            err.message || 'Authentication failed',
        );
    }
    // Unexpected failure inside better-auth or the OTP/DB layer — keep a
    // structured record (safe fields only, never phone/PIN) before answering
    // the client with the generic envelope.
    logger.error('Portal authentication operation failed unexpectedly', {
        error: err,
    });
    return jsonError(c, 500, 'Authentication failed');
}

// POST /register equivalent: creates the better-auth user (phone = username,
// PIN = password) and forwards the session cookies to the client.
export async function registerPhonePin(c: AppContext) {
    return registerPortalPhonePin(c, false);
}

export async function registerPppoePhonePin(c: AppContext) {
    return registerPortalPhonePin(c, true);
}

async function registerPortalPhonePin(c: AppContext, pppoeSignup: boolean) {
    const parsed = (pppoeSignup ? pppoeSignUpSchema : signUpSchema)
        .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
        return jsonFieldErrors(
            c,
            400,
            fieldErrorsFromIssues(parsed.error.issues),
        );
    }

    const { phoneNumber, pin, claimCode } = parsed.data;
    const nasDeviceId = 'nasDeviceId' in parsed.data && typeof parsed.data.nasDeviceId === 'string'
        ? parsed.data.nasDeviceId : null;
    if (nasDeviceId && !(await getAdminIdForNasDevice(nasDeviceId))) {
        return jsonError(c, 400, 'Unknown NAS device. Open the portal link supplied by your admin.');
    }

    if (
        claimCode &&
        !(await pendingPppoeClaimExists(phoneNumber, claimCode))
    ) {
        return jsonFieldErrors(
            c,
            400,
            { claimCode: 'Claim code does not match this phone number' },
            'Invalid PPPoE claim code',
        );
    }

    try {
        const { headers, response } = await auth.api.signUpEmail({
            body: {
                email: portalEmailForPhone(phoneNumber),
                name: phoneNumber,
                password: pin,
                username: phoneNumber,
            },
            headers: c.req.raw.headers,
            returnHeaders: true,
        });

        if (claimCode) {
            const claimed = await claimPppoeAccount(
                response.user.id,
                phoneNumber,
                claimCode,
            );
            if (!claimed) {
                return jsonFieldErrors(
                    c,
                    409,
                    { claimCode: 'Claim code was already used or replaced' },
                    'Could not claim PPPoE account',
                );
            }
        }

        if (pppoeSignup) {
            try {
                const request = await requestPppoeProvisioning(response.user.id, nasDeviceId);
                return forwardCookies(c, headers, { success: true, data: request });
            } catch (error) {
                // Better Auth has already committed the identity. Keep its
                // session usable so the customer can retry the request safely.
                logger.error('PPPoE signup request persistence failed', { error });
                const result = jsonError(c, 503, 'Your sign-in account was created, but the provisioning request could not be saved. Sign in and use Request admin provisioning under Service account to retry.');
                for (const cookie of headers.getSetCookie()) result.headers.append('Set-Cookie', cookie);
                return result;
            }
        }
        return forwardCookies(c, headers, { success: true, data: null });
    } catch (err) {
        return respondAuthError(c, err);
    }
}

// POST /login equivalent: signs in with phone + PIN (better-auth username
// plugin) and forwards the session cookies to the client.
export async function loginPhonePin(c: AppContext) {
    const parsed = loginSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
        return jsonFieldErrors(
            c,
            400,
            fieldErrorsFromIssues(parsed.error.issues),
        );
    }

    const lockKey = normalizePhone(parsed.data.phoneNumber);
    if (isLoginLocked(lockKey)) {
        return invalidPhoneOrPin(c);
    }

    try {
        const { headers } = await auth.api.signInUsername({
            body: {
                username: parsed.data.phoneNumber,
                password: parsed.data.pin,
            },
            headers: c.req.raw.headers,
            returnHeaders: true,
        });

        resetLoginFailures(lockKey);
        return forwardCookies(c, headers, { success: true, data: null });
    } catch (err) {
        // Only credential rejections (better-auth answers UNAUTHORIZED/401
        // with INVALID_USERNAME_OR_PASSWORD) count toward the lockout —
        // validation or server errors must not lock an account.
        if (err instanceof APIError && err.status === 401) {
            recordLoginFailure(lockKey);
        }
        return respondAuthError(c, err);
    }
}

// POST /logout equivalent: ends the better-auth session and forwards the
// cleared session cookies.
export async function logoutPhonePin(c: AppContext) {
    try {
        const { headers } = await auth.api.signOut({
            headers: c.req.raw.headers,
            returnHeaders: true,
        });
        return forwardCookies(c, headers, { success: true, data: null });
    } catch (err) {
        logger.warning('Portal sign-out failed', { error: err });
        return jsonError(c, 400, 'Could not sign out');
    }
}

// --- Forget-PIN (WhatsApp OTP) ------------------------------------------------

function otpFieldError(message: string) {
    return { otp: message };
}

// POST /forgot-pin equivalent: requests a 6-digit reset code for the phone
// number. The code is delivered through the owning admin's WhatsApp session.
// Unknown numbers answer success too, so the endpoint is not enumerable.
export async function forgotPinPhoneOtp(c: AppContext) {
    const parsed = forgotPinSchema.safeParse(
        await c.req.json().catch(() => ({})),
    );
    if (!parsed.success) {
        return jsonFieldErrors(
            c,
            400,
            fieldErrorsFromIssues(parsed.error.issues),
        );
    }

    try {
        await portalOtpConnection.run({
            loginRequestId: c.req.query('login_request'),
            nasDeviceId: c.req.query('nas'),
        }, () => auth.api.requestPasswordResetEmailOTP({
            body: { email: portalEmailForPhone(parsed.data.phoneNumber) },
            headers: c.req.raw.headers,
        }));
        return c.json({ success: true, data: null });
    } catch (err) {
        return respondAuthError(c, err);
    }
}

// POST /reset-pin equivalent: redeems the WhatsApp code for a new 4-digit PIN
// (better-auth emailOTP reset-password, which also revokes stale sessions
// when configured). The user signs in again with the new PIN afterwards.
export async function resetPinPhoneOtp(c: AppContext) {
    const parsed = resetPinSchema.safeParse(
        await c.req.json().catch(() => ({})),
    );
    if (!parsed.success) {
        return jsonFieldErrors(
            c,
            400,
            fieldErrorsFromIssues(parsed.error.issues),
        );
    }

    try {
        await auth.api.resetPasswordEmailOTP({
            body: {
                email: portalEmailForPhone(parsed.data.phoneNumber),
                otp: parsed.data.otp,
                password: parsed.data.pin,
            },
            headers: c.req.raw.headers,
        });
        return c.json({ success: true, data: null });
    } catch (err) {
        if (err instanceof APIError) {
            const code = String((err as { code?: string }).code || '');
            if (code === 'OTP_EXPIRED') {
                return jsonFieldErrors(
                    c,
                    400,
                    otpFieldError('Code expired, request a new one'),
                    'Code expired, request a new one',
                );
            }
            if (code === 'TOO_MANY_ATTEMPTS') {
                return jsonFieldErrors(
                    c,
                    429,
                    otpFieldError('Too many attempts, request a new code'),
                    'Too many attempts, request a new code',
                );
            }
            if (code === 'INVALID_OTP') {
                return jsonFieldErrors(
                    c,
                    400,
                    otpFieldError('Invalid code'),
                    'Invalid code',
                );
            }
            if (code === 'USER_NOT_FOUND') {
                return jsonFieldErrors(
                    c,
                    400,
                    { phoneNumber: 'Phone number not registered' },
                    'Phone number not registered',
                );
            }
        }
        return respondAuthError(c, err);
    }
}
