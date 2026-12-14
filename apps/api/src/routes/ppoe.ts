// PPPoE customer portal backend — the same purchase/provision/status surface
// as the hotspot portal (routes/hotspot.ts), adapted to PPPoE: there is no
// captive-portal redirect hop, the deliverable of a paid package is the
// RADIUS dialer credentials plus the client configuration the customer needs
// to set up their PPPoE dialer. Authentication, payments and accounting are
// shared with hotspot (same better-auth users, payment service, FreeRADIUS
// SQL provisioning and radacct usage).

import {
    defaultAdminSettings,
    paymentTransactionCodeSchema,
    pppoeClaimCodeSchema,
    zPhoneNumber,
    type PppoePurchaseActivation,
} from '@radii/shared';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db';
import {
    activatedPackages,
    nasDevice,
    packagePayments,
    packages,
    pppoeSignupRequests,
    user,
} from '../db/schema';
import { env } from '../env';
import { getAdminIdForNasDevice, getAdminSettings } from '../lib/adminSettings';
import { customerVisibleToAdmin } from '../lib/adminUsers';
import {
    forgotPinPhoneOtp,
    loginPhonePin,
    logoutPhonePin,
    registerPppoePhonePin,
    resetPinPhoneOtp,
} from '../lib/authHelpers';
import { jsonError } from '../lib/error';
import { requestPppoeProvisioning } from '../lib/pppoeSignups';
import {
    createPayment,
    getOrderPackageForNas,
    getPackagesGroupedByCategory,
    getPppoeConnectionFee,
    PackageEligibilityError,
} from '../lib/packages';
import { paymentService } from '../lib/payments';
import {
    claimPppoeAccount,
    getPppoeAccountOwnedByCustomer,
} from '../lib/pppoeAccounts';
import { radiusClient } from '../lib/radius';
import { apiLogger } from '../logging';
import { requireAdmin, requireAuth } from '../middleware/auth';
import type { AppVariables } from '../types';

const app = new Hono<{ Variables: AppVariables }>();
const logger = apiLogger.getChild('radius').getChild('pppoe');

// Guards raw uuid parameters before they reach Postgres (invalid input would
// otherwise surface as a 500 uuid-cast error).
const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// --- Packages ---------------------------------------------------------------

// Packages offered by the NAS-scoped portal, grouped by category.
app.get('/packages', async (c) => {
    const nasDeviceId = c.req.query('nas');
    if (!nasDeviceId) return jsonError(c, 400, 'A NAS device is required');
    if (!UUID_RE.test(nasDeviceId)) {
        return jsonError(c, 404, 'Unknown NAS device');
    }
    const [device] = await db
        .select({ id: nasDevice.id })
        .from(nasDevice)
        .where(eq(nasDevice.id, nasDeviceId))
        .limit(1);
    if (!device) {
        return jsonError(c, 404, 'Unknown NAS device');
    }
    const data = await getPackagesGroupedByCategory(nasDeviceId, 'pppoe', c.get('user')?.id ?? null);
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: true, data });
});

// --- Authentication (phone + PIN) -------------------------------------------

app.post('/register', registerPppoePhonePin);

app.post('/signup-request', requireAuth, async (c) => {
    const parsed = z.object({ nasDeviceId: z.uuid().nullish() }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return jsonError(c, 400, 'Open a valid portal link supplied by your admin');
    if (parsed.data.nasDeviceId && !(await getAdminIdForNasDevice(parsed.data.nasDeviceId))) {
        return jsonError(c, 400, 'Unknown NAS device');
    }
    const currentUser = c.get('user')!;
    if (!currentUser.username || !zPhoneNumber.safeParse(currentUser.username).success) {
        return jsonError(c, 400, 'A registered phone number is required');
    }
    return c.json({ success: true, data: await requestPppoeProvisioning(currentUser.id, parsed.data.nasDeviceId) });
});

app.get('/signup-requests', requireAuth, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    const requests = await db.select({ status: pppoeSignupRequests.status, nasDeviceId: pppoeSignupRequests.nasDeviceId, nasName: nasDevice.name })
        .from(pppoeSignupRequests).leftJoin(nasDevice, eq(nasDevice.id, pppoeSignupRequests.nasDeviceId))
        .where(eq(pppoeSignupRequests.customerUserId, c.get('user')!.id));
    return c.json({ success: true, data: requests });
});

// The code determines the account and NAS; a portal's ?nas is not adoption.
app.post('/claim', requireAuth, async (c) => {
    const parsed = z.object({ claimCode: pppoeClaimCodeSchema })
        .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return jsonError(c, 400, 'Enter the 8-character claim code from your admin');
    const currentUser = c.get('user')!;
    if (!currentUser.username) return jsonError(c, 400, 'A registered phone number is required');
    const account = await claimPppoeAccount(currentUser.id, currentUser.username, parsed.data.claimCode);
    if (!account) return jsonError(c, 400, 'Claim code does not match your phone number, or was already used or replaced');
    return c.json({ success: true, data: { accountId: account.id } });
});

app.post('/login', loginPhonePin);

app.post('/logout', logoutPhonePin);

// Forget-PIN: request a 6-digit WhatsApp code by phone, then redeem it for a new
// 4-digit PIN (authHelpers; OTP delivery see lib/sms.ts).
app.post('/forgot-pin', forgotPinPhoneOtp);

app.post('/reset-pin', resetPinPhoneOtp);

// --- Current user -----------------------------------------------------------

app.get('/client', requireAuth, async (c) => {
    const user = c.get('user');

    // Phones the user has successfully paid with before, most recent first,
    // offered on the buy screen so they don't retype their number.
    const payments = await db
        .select({
            phoneNumber: packagePayments.phoneNumber,
            createdAt: packagePayments.createdAt,
        })
        .from(packagePayments)
        .where(
            and(
                eq(packagePayments.userId, user!.id),
                eq(packagePayments.status, 'paid'),
            ),
        )
        .orderBy(desc(packagePayments.createdAt))
        .limit(20);

    const seen = new Set<string>();
    const prevPaymentMethods: string[] = [];
    for (const payment of payments) {
        const phone = payment.phoneNumber.trim();
        if (phone && !seen.has(phone)) {
            seen.add(phone);
            prevPaymentMethods.push(phone);
        }
    }

    return c.json({
        success: true,
        data: {
            userId: user!.id,
            name: user!.name,
            email: user!.email,
            role: user!.role,
            phoneNumber: (user as { username?: string }).username || '',
            prevPaymentMethods,
        },
    });
});

// --- Support contacts ---------------------------------------------------------

// Contact details of the admin owning the NAS the portal is scoped to
// (?nas=<nasDeviceId>, optional like /packages). Public: shown on the
// "Having Issues?" card before and after sign-in. Falls back to empty
// defaults when the portal is not linked to a NAS.
app.get('/contacts', async (c) => {
    const adminId = await getAdminIdForNasDevice(c.req.query('nas'));
    const settings = adminId ? await getAdminSettings(adminId) : null;
    return c.json({
        success: true,
        data: settings?.contacts ?? defaultAdminSettings.contacts,
    });
});

// --- Configuration ----------------------------------------------------------

// Service-level dialer defaults the portal shows next to the credentials
// (service name, MTU/MRU, DNS). Empty service name = the NAS accepts any.
app.get('/config', (c) => {
    return c.json({
        success: true,
        data: {
            serviceName: env.pppoe.serviceName,
            mtu: env.pppoe.mtu,
            mru: env.pppoe.mru,
            dns: env.pppoe.dns,
        },
    });
});

// --- PPPoE clients (dialer accounts) -----------------------------------------

// The caller's active PPPoE dialer accounts with the RADIUS credentials to
// configure on their router/phone dialer, plus live online state. Each
// account carries its bound NAS so the portal can act as a NAS selector;
// availableOnPortal is an exact NAS match, not a tenant match.
app.get('/clients', requireAuth, async (c) => {
    const currentUser = c.get('user');
    const nasDeviceId = c.req.query('nas');
    const clients = await radiusClient.getPppoeClients(currentUser!.id);
    const visibilityByTenant = new Map<string, Promise<boolean>>();
    const passwordVisibleFor = (tenantId: string) => {
        let visibility = visibilityByTenant.get(tenantId);
        if (!visibility) {
            visibility = getAdminSettings(tenantId).then(
                (settings) => settings.pppoe.showPasswordsInPortal,
            );
            visibilityByTenant.set(tenantId, visibility);
        }
        return visibility;
    };
    const data = await Promise.all(
        clients.map(async (client) => {
            const passwordVisible = await passwordVisibleFor(client.tenantId);
            const activeActivation = client.activations.find(
                (activation) =>
                    !activation.scheduled &&
                    !activation.expired &&
                    !activation.deactivated,
            );
            return {
                accountId: client.accountId,
                tenantName: client.tenantName,
                nasDeviceId: client.nasDeviceId,
                nasName: client.nasName,
                label: client.label,
                status: client.status,
                username: client.username,
                password: passwordVisible ? client.password : null,
                passwordVisible,
                online: client.online,
                lastUsedAt: client.lastUsedAt?.toISOString() ?? null,
                availableOnPortal:
                    Boolean(nasDeviceId) && client.nasDeviceId === nasDeviceId,
                scheduledActivations: client.activations
                    .filter((activation) => activation.scheduled && !activation.deactivated && !activation.expired)
                    .sort((a, b) => a.activatedAt.getTime() - b.activatedAt.getTime())
                    .map((activation) => ({
                        activationId: activation.activationId,
                        packageTitle: activation.packageTitle,
                        packageCategory: activation.packageCategory,
                        activatedAt: activation.activatedAt.toISOString(),
                        expireAt: activation.expireAt.toISOString(),
                    })),
                activeActivation: activeActivation
                    ? {
                          activationId: activeActivation.activationId,
                          packageTitle: activeActivation.packageTitle,
                          packageCategory: activeActivation.packageCategory,
                          activatedAt:
                              activeActivation.activatedAt.toISOString(),
                          expireAt: activeActivation.expireAt.toISOString(),
                      }
                    : null,
            };
        }),
    );
    return c.json({
        success: true,
        data,
    });
});

app.post('/clients/:id/activations/:activationId/activate', requireAuth, async (c) => {
    const accountId = c.req.param('id');
    const activationId = c.req.param('activationId');
    const nasDeviceId = c.req.query('nas');
    if (!accountId || !activationId || !UUID_RE.test(accountId) || !UUID_RE.test(activationId) || !nasDeviceId || !UUID_RE.test(nasDeviceId)) {
        return jsonError(c, 404, 'Unknown scheduled package');
    }
    const tenantAdminId = await getAdminIdForNasDevice(nasDeviceId);
    if (!tenantAdminId) return jsonError(c, 404, 'Unknown scheduled package');
    const result = await radiusClient.activateScheduledPppoePackage({
        accountId,
        activationId,
        userId: c.get('user')!.id,
        tenantAdminId,
        nasDeviceId,
    });
    if ('error' in result) {
        return result.error === 'not_found'
            ? jsonError(c, 404, 'Unknown scheduled package')
            : jsonError(c, 409, 'This package is no longer scheduled. Refresh your service account.');
    }
    return c.json({ success: true, data: result });
});

// Full configuration for one dialer: credentials + service defaults, ready to
// copy into the customer's PPPoE client.
app.get('/clients/:id/config', requireAuth, async (c) => {
    const accountId = c.req.param('id');
    if (!accountId || !UUID_RE.test(accountId)) {
        return jsonError(c, 404, 'Unknown PPPoE client');
    }

    const currentUser = c.get('user');
    const client = (await radiusClient.getPppoeClients(currentUser!.id)).find(
        (v) => v.accountId === accountId,
    );
    if (!client) return jsonError(c, 404, 'Unknown PPPoE client');
    const activeActivation = client.activations.find(
        (activation) =>
            !activation.scheduled &&
            !activation.expired &&
            !activation.deactivated,
    );
    const passwordVisible = (await getAdminSettings(client.tenantId)).pppoe
        .showPasswordsInPortal;

    return c.json({
        success: true,
        data: {
            accountId: client.accountId,
            username: client.username,
            password: passwordVisible ? client.password : null,
            passwordVisible,
            tenantName: client.tenantName,
            packageTitle: activeActivation?.packageTitle ?? null,
            packageCategory: activeActivation?.packageCategory ?? null,
            expireAt: activeActivation?.expireAt.toISOString() ?? null,
            serviceName: env.pppoe.serviceName,
            mtu: env.pppoe.mtu,
            mru: env.pppoe.mru,
            dns: env.pppoe.dns,
        },
    });
});

// Rotates the dialer's RADIUS password and cuts its live PPP session(s) so
// the new credential takes effect on the next dial. The package stays active.
app.post('/clients/:id/rotate-password', requireAuth, async (c) => {
    const accountId = c.req.param('id');
    if (!accountId || !UUID_RE.test(accountId)) {
        return jsonError(c, 404, 'Unknown PPPoE client');
    }

    const currentUser = c.get('user');
    const account = await getPppoeAccountOwnedByCustomer(
        accountId,
        currentUser!.id,
    );
    if (!account) return jsonError(c, 404, 'Unknown PPPoE client');
    const passwordVisible = (await getAdminSettings(account.tenantAdminId))
        .pppoe.showPasswordsInPortal;
    if (!passwordVisible) {
        return jsonError(
            c,
            403,
            'PPPoE password self-service is disabled by your provider.',
        );
    }
    try {
        const rotated = await radiusClient.rotatePppoePassword(
            accountId,
            currentUser!.id,
        );
        if (!rotated) {
            return jsonError(
                c,
                404,
                'That PPPoE client is not active anymore — buy a new package.',
            );
        }
        return c.json({
            success: true,
            data: {
                activationId: rotated.activationId,
                username: rotated.username,
                password: rotated.password,
                passwordVisible: true,
            },
        });
    } catch (err) {
        logger.error('PPPoE password rotation failed', {
            accountId,
            error: err,
        });
        return jsonError(c, 502, 'Could not contact the RADIUS system');
    }
});

// --- Status -------------------------------------------------------------------

// Active (non-expired) PPPoE activations enriched with live RADIUS usage:
// remaining time/bytes, live PPP sessions, average speed — everything the
// portal needs to render quota state without talking to RADIUS itself.
app.get('/status', requireAuth, async (c) => {
    const currentUser = c.get('user');
    const accountId = c.req.query('account');
    if (!accountId) return jsonError(c, 400, 'A PPPoE account is required');
    if (!UUID_RE.test(accountId)) {
        return jsonError(c, 404, 'Unknown PPPoE account');
    }
    if (!(await getPppoeAccountOwnedByCustomer(accountId, currentUser!.id))) {
        return jsonError(c, 404, 'Unknown PPPoE account');
    }
    const activations = await radiusClient.getUserPackageStatuses(
        currentUser!.id,
        'pppoe',
        accountId,
    );
    const data = activations
        .filter((v) => v)
        .map((a) => ({
            id: a.activationId,
            sessionLength: Math.ceil(a.sessionLimitSeconds / 60),
            remainingSessionLength:
                a.remainingSeconds === null
                    ? 0
                    : Math.ceil(a.remainingSeconds / 60),
            remainingSeconds: a.remainingSeconds ?? 0,
            price: a.price,
            uploadRate: a.uploadRate,
            downloadRate: a.downloadRate,
            maxDevices: a.maxDevices,
            expiresAt: a.expireAt.toISOString(),
            lastActive: a.lastActive?.toISOString(),
            noExpiry: a.noExpiry,
            // PPPoE dials directly; there is no portal-side device notion.
            thisDevice: false,
            online: a.online,
            // Surface the NAS-assigned IP (or calling id) of the first live
            // session so the sessions table can identify each dialer.
            clientMac:
                a.liveSessions.find((s) => s.framedIpAddress)
                    ?.framedIpAddress ??
                a.liveSessions.find((s) => s.callingStationId)
                    ?.callingStationId ??
                null,
            packageId: a.packageId,
            packageTitle: a.packageTitle,
            packageCategory: a.packageCategory,
            username: a.username,
            usedSeconds: a.usedSeconds,
            sessionLimitSeconds: a.sessionLimitSeconds,
            bankTotalSeconds: a.bankTotalSeconds,
            bankUsedSeconds: a.bankUsedSeconds,
            bankRemainingSeconds: a.bankRemainingSeconds,
            octetsUsed: a.octetsUsed,
            octetsLimit: a.octetsLimit,
            remainingOctets: a.remainingOctets,
            avgSpeedBps: a.avgSpeedBps,
            currentSpeedBps: a.liveSessions[0]?.currentSpeedBps ?? null,
            liveSessions: a.liveSessions,
        }));
    return c.json({ success: true, data });
});

// --- Orders / payments ------------------------------------------------------

const orderSchema = z.object({
    packageId: z.uuid(),
    expectedAmount: z.number().finite().nonnegative().optional(),
    phoneNumber: zPhoneNumber.optional(),
    // Purchase scope must exactly match the explicitly adopted service account.
    nas: z.uuid().nullable(),
    serviceAccountId: z.uuid(),
});

app.post('/order', requireAuth, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = orderSchema.safeParse(body);
    if (!parsed.success) {
        return jsonError(c, 400, 'Invalid order payload');
    }

    const currentUser = c.get('user');

    const nasDeviceId = parsed.data.nas;
    if (!nasDeviceId) {
        return jsonError(c, 400, 'A NAS device is required');
    }
    const pkg = await getOrderPackageForNas(
        parsed.data.packageId,
        nasDeviceId,
        'pppoe',
    );
    if (!pkg) return jsonError(c, 404, 'Package not found');
    const tenantAdminId = await getAdminIdForNasDevice(nasDeviceId);
    if (!tenantAdminId) return jsonError(c, 404, 'Unknown NAS device');
    const connectionFee = await getPppoeConnectionFee(tenantAdminId, currentUser!.id);
    const isFree = Number(pkg.price) + connectionFee === 0;
    const phoneNumber =
        parsed.data.phoneNumber ??
        (isFree ? currentUser!.username?.trim() || currentUser!.email : null);
    if (!phoneNumber) {
        return jsonError(c, 400, 'Invalid order payload');
    }
    const account = await getPppoeAccountOwnedByCustomer(
        parsed.data.serviceAccountId,
        currentUser!.id,
    );
    if (
        !account ||
        account.tenantAdminId !== tenantAdminId ||
        account.status !== 'active' ||
        // The purchase must land on the account's bound NAS; a mismatch means
        // the portal selected an account from another network.
        account.nasDeviceId !== nasDeviceId
    ) {
        return jsonError(c, 404, 'Unknown PPPoE account');
    }

    const row = await createPayment({
        userId: currentUser!.id,
        pkg,
        phoneNumber,
        nasDeviceId,
        tenantAdminId,
        pppoeServiceAccountId: account.id,
        expectedAmount: parsed.data.expectedAmount,
    }).catch((error: unknown) => {
        if (error instanceof PackageEligibilityError) return error;
        throw error;
    });
    if (row instanceof PackageEligibilityError) return jsonError(c, 403, row.message);

    if (row.status === 'pending') {
        // Paid purchases retain the existing provider flow. Free purchases
        // are already settled internally and must never reach a provider.
        const initiated = await paymentService.initiatePackagePayment(
            row,
            pkg,
            null,
        );
        if (!initiated.success) {
            return jsonError(c, 502, initiated.message);
        }
    }
    const activation =
        row.status === 'paid'
            ? await pppoeActivationForPayment(row.id, tenantAdminId)
            : null;

    return c.json({
        success: true,
        data: {
            paymentId: row.id,
            status: row.status,
            amount: Number(row.amount),
            packageId: pkg.id,
            ...(row.status === 'paid' ? { activation } : {}),
        },
    });
});

// The customer's most recent pending payment, used by the portal's "verify
// transaction" flow when the STK push callback never arrived. Reconciles
// against the provider before answering, so a stale pending row converges.
// Must be registered before /payment/:id.
app.get('/payment/pending/latest', requireAuth, async (c) => {
    const currentUser = c.get('user');
    const tenantAdminId = await getAdminIdForNasDevice(c.req.query('nas'));
    if (!tenantAdminId) return jsonError(c, 404, 'Unknown NAS device');
    const [payment] = await db
        .select()
        .from(packagePayments)
        .innerJoin(packages, eq(packagePayments.packageId, packages.id))
        .where(
            and(
                eq(packagePayments.userId, currentUser!.id),
                eq(packagePayments.status, 'pending'),
                eq(packagePayments.tenantAdminId, tenantAdminId),
                eq(packages.type, 'pppoe'),
            ),
        )
        .orderBy(desc(packagePayments.createdAt))
        .limit(1);

    if (!payment) {
        return c.json({ success: true, data: null });
    }

    const status = await paymentService.refreshPackagePaymentStatus(
        payment.package_payments,
    );
    const activation =
        status === 'paid'
            ? await pppoeActivationForPayment(
                  payment.package_payments.id,
                  tenantAdminId,
              )
            : null;
    return c.json({
        success: true,
        data: {
            paymentId: payment.package_payments.id,
            status,
            message: status === 'failed'
                ? await paymentService.getPaymentFailureMessage(payment.package_payments)
                : undefined,
            amount: Number(payment.package_payments.amount),
            packageId: payment.package_payments.packageId,
            activation,
        },
    });
});

app.get('/payment/:id', requireAuth, async (c) => {
    const id = c.req.param('id');
    if (!id || !UUID_RE.test(id)) {
        return jsonError(c, 404, 'Payment not found');
    }
    const currentUser = c.get('user');
    // Same package-type guard as the hotspot twin: this portal must never
    // surface (or hand out activation data for) another service's payment.
    const [paymentResult] = await db
        .select({ payment: packagePayments })
        .from(packagePayments)
        .innerJoin(packages, eq(packagePayments.packageId, packages.id))
        .where(
            and(
                eq(packagePayments.id, id),
                eq(packagePayments.userId, currentUser!.id),
                eq(packages.type, 'pppoe'),
            ),
        )
        .limit(1);
    const payment = paymentResult?.payment;
    if (!payment) {
        return jsonError(c, 404, 'Payment not found');
    }
    const tenantAdminId = await getAdminIdForNasDevice(c.req.query('nas'));
    if (!tenantAdminId || payment.tenantAdminId !== tenantAdminId) {
        return jsonError(c, 404, 'Payment not found');
    }
    // While pending, reconcile against the provider so clients converge even
    // when the gateway webhook has not arrived yet.
    const status = await paymentService.refreshPackagePaymentStatus(payment);
    // Once paid, make sure the package is activated on RADIUS (idempotent)
    // and hand the portal the dialer credentials.
    const activation =
        status === 'paid'
            ? await pppoeActivationForPayment(
                  payment.id,
                  payment.tenantAdminId,
              )
            : null;
    return c.json({
        success: true,
        data: {
            paymentId: payment.id,
            status,
            message: status === 'failed'
                ? await paymentService.getPaymentFailureMessage(payment)
                : undefined,
            amount: Number(payment.amount),
            packageId: payment.packageId,
            activation,
        },
    });
});

// Ensures a paid payment has its package activated and returns the dialer
// credentials for the portal. Never fails the request: activation errors
// leave `activation` null and the client keeps polling.
async function pppoeActivationForPayment(
    paymentId: string,
    tenantAdminId: string,
): Promise<PppoePurchaseActivation | null> {
    try {
        const [provisioned, settings] = await Promise.all([
            radiusClient.ensureProvisioned(paymentId),
            getAdminSettings(tenantAdminId),
        ]);
        if (!provisioned) return null;
        const [activation] = await db
            .select({
                activatedAt: activatedPackages.activatedAt,
                expireAt: activatedPackages.expireAt,
            })
            .from(activatedPackages)
            .where(eq(activatedPackages.id, provisioned.activationId))
            .limit(1);
        if (!activation) return null;
        const passwordVisible = settings.pppoe.showPasswordsInPortal;
        return {
            activationId: provisioned.activationId,
            username: provisioned.username,
            password: passwordVisible ? provisioned.password : null,
            passwordVisible,
            activatedAt: activation.activatedAt.toISOString(),
            expireAt: activation.expireAt.toISOString(),
            scheduled: activation.activatedAt.getTime() > Date.now(),
        };
    } catch (err) {
        logger.error('PPPoE payment activation failed', {
            paymentId,
            error: err,
        });
        return null;
    }
}

// Verify a gateway transaction code (e.g. M-Pesa receipt) supplied by the
// customer. Idempotent and pollable: known receipts report their current
// state; unknown ones are submitted to the provider and stay 'pending' until
// the provider's status callback arrives. GET observes that callback without
// submitting another provider request; POST initiates verification.
app.on(['POST', 'GET'], '/payment/:id/verify', requireAuth, async (c) => {
    c.header('Cache-Control', 'no-store');
    const id = c.req.param('id');
    const parsed = paymentTransactionCodeSchema.safeParse({
        transactionCode: id ?? '',
    });
    if (!parsed.success) {
        return jsonError(
            c,
            400,
            parsed.error.issues[0]?.message ?? 'Invalid transaction code.',
        );
    }

    const currentUser = c.get('user');
    const tenantAdminId = await getAdminIdForNasDevice(c.req.query('nas'));
    if (!tenantAdminId) return jsonError(c, 404, 'Unknown NAS device');
    const rawBody: unknown = c.req.method !== 'POST' ? {} : await c.req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) return jsonError(c, 400, 'Invalid receipt claim');
    const body = rawBody as { serviceAccountId?: unknown };
    const queryAccount = c.req.query('account');
    if ((!body.serviceAccountId && !queryAccount) ||
        (body.serviceAccountId !== undefined && (typeof body.serviceAccountId !== 'string' || !UUID_RE.test(body.serviceAccountId))) ||
        (queryAccount && !UUID_RE.test(queryAccount)) ||
        (queryAccount && body.serviceAccountId && queryAccount !== body.serviceAccountId)) {
        return jsonError(c, 400, 'Invalid service account');
    }
    const result = await paymentService.verifyTransactionCode(
        currentUser!.id,
        parsed.data.transactionCode,
        tenantAdminId,
        'pppoe',
        { nasDeviceId: c.req.query('nas')!, serviceAccountId: (body.serviceAccountId as string | undefined) ?? queryAccount },
        c.req.method !== 'POST',
    );

    if (result === null) {
        return jsonError(c, 404, 'Payment not found');
    }
    if (result.error) {
        return jsonError(c, result.errorStatus ?? 502, result.message);
    }

    return c.json({
        success: true,
        data: {
            paymentId: result.paymentId,
            status: result.status,
            message: result.message,
            activation: null,
            claimOutcome: result.claimOutcome,
            activationDetails: result.activationDetails,
        },
    });
});

// Disconnects a dialer's live PPP session of an activated package WITHOUT
// deactivating the package: provisioning stays in the RADIUS tables and the
// activation keeps its validity, so the client can dial straight back in.
// The session is terminated by a Disconnect-Request sent directly to the NAS
// holding it (keyed on Acct-Session-Id), and its accounting record is closed.
// ?session=<radacctId> targets one session; without it every live session of
// the package is disconnected.
app.post('/deauth/:activationId', requireAuth, async (c) => {
    const activationId = c.req.param('activationId');
    if (!activationId || !UUID_RE.test(activationId)) {
        return jsonError(c, 404, 'Unknown activation');
    }

    const currentUser = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as {
        accountId?: string;
    };
    if (!body.accountId || !UUID_RE.test(body.accountId)) {
        return jsonError(c, 404, 'Unknown PPPoE account');
    }
    const [activation] = await db
        .select({
            activationId: activatedPackages.id,
            packageType: packages.type,
        })
        .from(activatedPackages)
        .innerJoin(packages, eq(activatedPackages.packageId, packages.id))
        .where(
            and(
                eq(activatedPackages.id, activationId),
                eq(activatedPackages.userId, currentUser!.id),
                eq(activatedPackages.pppoeServiceAccountId, body.accountId),
            ),
        )
        .limit(1);
    if (!activation) return jsonError(c, 404, 'Unknown PPPoE client');
    if (activation.packageType !== 'pppoe') {
        return jsonError(c, 400, 'Activation is not a PPPoE package');
    }

    const sessionId = c.req.query('session') || undefined;
    try {
        const result = await radiusClient.disconnectDeviceSessions(
            activationId,
            { sessionId },
        );
        return c.json({
            success: result.ok,
            message: result.message,
            data: {
                activationId,
                sessionsFound: result.sessionsFound,
                sessionsDisconnected: result.sessionsDisconnected,
            },
        });
    } catch (err) {
        logger.error('PPPoE session disconnect failed', { error: err });
        return jsonError(c, 502, 'Could not contact the RADIUS system');
    }
});

// --- Admin ------------------------------------------------------------------

// Registered portal customers from the customer instance's `user` table,
// scoped to those who interacted with the requesting admin's NAS devices.
// Queried directly: admin sessions live on the separate admin auth instance,
// so the customer instance's session-bound listUsers API cannot be called
// cross-instance.
app.get('/users', requireAdmin, async (c) => {
    const users = await db
        .select({
            id: user.id,
            name: user.name,
            email: user.email,
            username: user.username,
            createdAt: user.createdAt,
            banned: user.banned,
        })
        .from(user)
        .where(customerVisibleToAdmin(c.get('adminSession').userId))
        .orderBy(desc(user.createdAt))
        .limit(100);
    return c.json({
        success: true,
        data: { users, total: users.length, limit: 100, offset: 0 },
    });
});

export default app;
