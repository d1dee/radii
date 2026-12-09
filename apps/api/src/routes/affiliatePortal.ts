import { affiliatePayoutSchema } from '@radii/shared';
import {
    and,
    count,
    desc,
    eq,
    gt,
    gte,
    lt,
    lte,
    min,
    notExists,
    sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';
import { z } from 'zod';
import { affiliateAuth } from '../affiliateAuth';
import { db } from '../db';
import {
    adminUser,
    affiliateMemberships,
    affiliatePayoutProfiles,
    affiliatePortalAudit,
    commissionAffiliates,
    commissionAgreements,
    commissionJournal,
    commissionWithdrawalEvents,
    commissionWithdrawals,
} from '../db/schema';
import { env } from '../env';
import {
    auditPortal,
    authorizeAffiliateWithdrawal,
    latestPayout,
    lockPortalAffiliate,
    portalMembership,
    portalReadMembership,
} from '../lib/affiliatePortal';
import { fieldErrorsFromIssues } from '../lib/authHelpers';
import {
    affiliateBalances,
    CommissionError,
    reserveWithdrawal,
    resolveWithdrawalIntent,
    withdrawalIntent,
    type CommissionTx,
} from '../lib/commissions';
import { jsonError, jsonFieldErrors } from '../lib/error';
import { apiLogger } from '../logging';
import type { AppVariables } from '../types';

type AffiliateSession = NonNullable<
    Awaited<ReturnType<typeof affiliateAuth.api.getSession>>
>;
const app = new Hono<{ Variables: AppVariables }>();
const pagination = z.object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    perPage: z.coerce.number().int().min(1).max(100).default(25),
});
const password = z.string().min(1).max(128);
const withdrawalInput = z.object({ intentId: z.uuid(), password }).strict();
const intentInput = z
    .object({
        amount: z.string().regex(/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$/),
        currency: z.string().regex(/^[A-Z]{3}$/),
        previousIntentId: z.uuid().nullable(),
        note: z.string().trim().max(2000).optional(),
    })
    .strict();

// Supplement IP limits with an account-scoped step-up budget. Server-side
// BetterAuth calls do not run its HTTP rate limiter. Bounded, single-process.
const attempts = new Map<string, { count: number; until: number }>();
async function stepUp(
    identity: AffiliateSession,
    headers: Headers,
    value: string,
) {
    const now = Date.now();
    let bucket = attempts.get(identity.user.id);
    if (!bucket || bucket.until < now) {
        if (attempts.size >= 20000)
            attempts.delete(attempts.keys().next().value!);
        bucket = { count: 0, until: now + 60000 };
        attempts.set(identity.user.id, bucket);
    }
    if (++bucket.count > 5)
        throw new PortalError(
            429,
            'Too many password confirmations; retry in a minute',
        );
    try {
        await affiliateAuth.api.verifyPassword({
            headers,
            body: { password: value },
        });
    } catch {
        throw new PortalError(
            403,
            'Invalid password',
        );
    }
}
class PortalError extends Error {
    constructor(
        public status: 401 | 403 | 429,
        message: string,
    ) {
        super(message);
    }
}

app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        const origin = c.req.header('Origin');
        if (
            (origin !== undefined &&
                !env.affiliateFrontendUrls.includes(origin)) ||
            (!origin && c.req.header('Sec-Fetch-Site') === 'cross-site')
        )
            return jsonError(c, 403, 'Untrusted request origin');
        if (
            c.req
                .header('Content-Type')
                ?.split(';')[0]
                ?.trim()
                .toLowerCase() !== 'application/json'
        )
            return jsonError(c, 400, 'JSON content type required');
    }
    const session = await affiliateAuth.api.getSession({
        headers: c.req.raw.headers,
    });
    if (!session)
        return jsonError(c, 401, 'Sign in to your affiliate portal account');
    if (!session.user.emailVerified)
        return jsonError(
            c,
            403,
            'Verify your affiliate email before continuing',
        );
    c.set('affiliateIdentity', session);
    await next();
});
app.onError((error, c) => {
    if (error instanceof CommissionError || error instanceof PortalError)
        return jsonError(c, error.status, error.message);
    if (error instanceof z.ZodError || error instanceof SyntaxError)
        return jsonError(c, 400, 'Invalid request');
    apiLogger
        .getChild('affiliate-portal')
        .error('Affiliate portal request failed', { error });
    return jsonError(c, 500, 'Internal server error');
});

function publicProfile(p: typeof affiliatePayoutProfiles.$inferSelect | null) {
    return p
        ? {
              id: p.id,
              method: p.method,
              accountName: p.accountName,
              destination: p.destination,
              verifiedAt: p.verifiedAt,
              createdAt: p.createdAt,
          }
        : null;
}
function publicWithdrawal(w: typeof commissionWithdrawals.$inferSelect) {
    const payout = w.payoutSnapshot;
    return {
        id: w.id,
        amount: w.amount,
        currency: w.currency,
        idempotencyKey: w.idempotencyKey,
        note: w.note,
        status: w.status,
        reference: w.reference,
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
        payout: payout
            ? {
                  method: payout.method,
                  accountName: payout.accountName,
                  destination: payout.destination,
              }
            : null,
    };
}
async function membershipFor(userId: string, affiliateId: string) {
    return portalReadMembership(db, userId, z.uuid().parse(affiliateId));
}
async function writeMembershipFor(userId: string, affiliateId: string) {
    return portalMembership(db, userId, z.uuid().parse(affiliateId));
}
function withdrawalActor(userId: string, affiliateId: string) {
    return {
        userId,
        authorize: (tx: CommissionTx) =>
            portalMembership(tx, userId, affiliateId, true),
        payout: (tx: CommissionTx) =>
            authorizeAffiliateWithdrawal(tx, userId, affiliateId),
    };
}

app.get('/memberships', async (c) => {
    const items = await db
        .select({
            affiliateId: commissionAffiliates.id,
            name: commissionAffiliates.name,
            tenantName: adminUser.name,
            membershipStatus: affiliateMemberships.status,
            affiliateStatus: commissionAffiliates.status,
        })
        .from(affiliateMemberships)
        .innerJoin(
            commissionAffiliates,
            and(
                eq(commissionAffiliates.id, affiliateMemberships.affiliateId),
                eq(
                    commissionAffiliates.tenantAdminId,
                    affiliateMemberships.tenantAdminId,
                ),
            ),
        )
        .innerJoin(
            adminUser,
            eq(adminUser.id, affiliateMemberships.tenantAdminId),
        )
        .where(
            and(
                eq(
                    affiliateMemberships.userId,
                    c.var.affiliateIdentity.user.id,
                ),
            ),
        )
        .orderBy(commissionAffiliates.name, commissionAffiliates.id);
    return c.json({ success: true, data: { items } });
});
app.get('/:affiliateId/statement', async (c) => {
    const data = await db.transaction(
        async (tx) => {
            const m = await portalReadMembership(
                tx,
                c.var.affiliateIdentity.user.id,
                z.uuid().parse(c.req.param('affiliateId')),
            );
            const { page, perPage } = pagination.parse(c.req.query());
            const where = and(
                eq(commissionJournal.tenantAdminId, m.tenantAdminId),
                eq(commissionJournal.affiliateId, m.affiliateId),
            );
            const [total] = await tx
                .select({ value: count() })
                .from(commissionJournal)
                .where(where);
            const rows = await tx
                .select()
                .from(commissionJournal)
                .where(where)
                .orderBy(
                    desc(commissionJournal.createdAt),
                    desc(commissionJournal.id),
                )
                .limit(perPage)
                .offset((page - 1) * perPage);
            // Explicit whitelist: never return customer IDs, transaction IDs,
            // service credentials, accounting account names or raw source metadata.
            const items = rows.map((r) => ({
                id: r.id,
                kind: r.kind,
                amount: r.amount,
                currency: r.currency,
                withdrawalId: r.withdrawalId,
                createdAt: r.createdAt,
                source:
                    r.kind === 'accrual'
                        ? {
                              rateBps: r.snapshot.rateBps,
                              basis: r.snapshot.basis,
                              scopeType: r.snapshot.scopeType,
                              collectionAmount: r.snapshot.collectionAmount,
                              includeInstallationFee: typeof r.snapshot.includeInstallationFee === 'boolean' ? r.snapshot.includeInstallationFee : null,
                              installationFee: typeof r.snapshot.installationFee === 'string' ? r.snapshot.installationFee : null,
                              commissionableAmount: typeof r.snapshot.commissionableAmount === 'string' ? r.snapshot.commissionableAmount : null,
                              collectionRecordedAt:
                                  r.snapshot.collectionRecordedAt,
                              agreementEffectiveFrom:
                                  typeof r.snapshot.effectiveFrom === 'string'
                                      ? r.snapshot.effectiveFrom
                                      : null,
                              rounding:
                                  typeof r.snapshot.rounding === 'string'
                                      ? r.snapshot.rounding
                                      : null,
                              entitlementRule:
                                  typeof r.snapshot.entitlementTime === 'string'
                                      ? r.snapshot.entitlementTime
                                      : null,
                          }
                        : null,
            }));
            return {
                items,
                total: total!.value,
                page,
                perPage,
                balances: await affiliateBalances(
                    tx,
                    m.tenantAdminId,
                    m.affiliateId,
                ),
            };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return c.json({ success: true, data });
});
app.get('/:affiliateId/earnings', async (c) => {
    const data = await db.transaction(
        async (tx) => {
            const m = await portalReadMembership(
                tx,
                c.var.affiliateIdentity.user.id,
                z.uuid().parse(c.req.param('affiliateId')),
            );
            const { page, perPage } = pagination.parse(c.req.query());
            // Aggregate the complete accrual ledger, not a page of statement rows.
            // Explicit UTC conversion makes month boundaries independent of DB timezone.
            const month = sql<string>`to_char(${commissionJournal.createdAt} at time zone 'UTC', 'YYYY-MM')`;
            const scopeType = sql<
                string | null
            >`${commissionJournal.snapshot}->>'scopeType'`;
            const rateBps = sql<
                number | null
            >`(${commissionJournal.snapshot}->>'rateBps')::integer`;
            const groups = tx
                .select({
                    month: month.as('month'),
                    scopeType: scopeType.as('scope_type'),
                    rateBps: rateBps.as('rate_bps'),
                    currency: commissionJournal.currency,
                    collections: count().as('collections'),
                    collectionAmount:
                        sql<string>`coalesce(sum((${commissionJournal.snapshot}->>'collectionAmount')::numeric), 0.00)::text`.as(
                            'collection_amount',
                        ),
                    earned: sql<string>`sum(${commissionJournal.amount})::text`.as(
                        'earned',
                    ),
                    firstEarnedAt:
                        sql<string>`to_char(min(${commissionJournal.createdAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`.as(
                            'first_earned_at',
                        ),
                    lastEarnedAt:
                        sql<string>`to_char(max(${commissionJournal.createdAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`.as(
                            'last_earned_at',
                        ),
                })
                .from(commissionJournal)
                .where(
                    and(
                        eq(commissionJournal.tenantAdminId, m.tenantAdminId),
                        eq(commissionJournal.affiliateId, m.affiliateId),
                        eq(commissionJournal.kind, 'accrual'),
                    ),
                )
                .groupBy(month, scopeType, rateBps, commissionJournal.currency)
                .as('earnings');
            const [total] = await tx.select({ value: count() }).from(groups);
            const rows = await tx
                .select()
                .from(groups)
                .orderBy(
                    desc(groups.month),
                    groups.currency,
                    groups.scopeType,
                    groups.rateBps,
                )
                .limit(perPage)
                .offset((page - 1) * perPage);
            const items = rows.map((r) => ({
                id: JSON.stringify([
                    r.month,
                    r.currency,
                    r.scopeType,
                    r.rateBps,
                ]),
                ...r,
            }));
            return { items, total: total!.value, page, perPage };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return c.json({ success: true, data });
});
app.get('/:affiliateId/earnings-chart', async (c) => {
    const data = await db.transaction(
        async (tx) => {
            const m = await portalReadMembership(
                tx,
                c.var.affiliateIdentity.user.id,
                z.uuid().parse(c.req.param('affiliateId')),
            );
            const now = new Date();
            const end = new Date(
                Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
            );
            const start = new Date(
                Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
            );
            const day = sql<string>`to_char(${commissionJournal.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
            // Aggregate every accrual in the UTC month; keep numeric sums out of JS numbers.
            const items = await tx
                .select({
                    day,
                    currency: commissionJournal.currency,
                    earned: sql<string>`sum(${commissionJournal.amount})::text`,
                })
                .from(commissionJournal)
                .where(
                    and(
                        eq(commissionJournal.tenantAdminId, m.tenantAdminId),
                        eq(commissionJournal.affiliateId, m.affiliateId),
                        eq(commissionJournal.kind, 'accrual'),
                        gte(commissionJournal.createdAt, start),
                        lt(commissionJournal.createdAt, end),
                    ),
                )
                .groupBy(day, commissionJournal.currency)
                .orderBy(day, commissionJournal.currency);
            return { month: start.toISOString().slice(0, 7), items };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return c.json({ success: true, data });
});
app.get('/:affiliateId/notifications', async (c) => {
    const data = await db.transaction(
        async (tx) => {
            const m = await portalReadMembership(
                tx,
                c.var.affiliateIdentity.user.id,
                z.uuid().parse(c.req.param('affiliateId')),
            );
            const { page, perPage } = pagination.parse(c.req.query());
            const feed = tx
                .select({
                    id: sql<string>`'portal:' || ${affiliatePortalAudit.id}::text`.as(
                        'id',
                    ),
                    createdAt: affiliatePortalAudit.createdAt,
                    code: affiliatePortalAudit.action,
                    withdrawalId: sql<string | null>`null::text`.as(
                        'withdrawal_id',
                    ),
                })
                .from(affiliatePortalAudit)
                .where(eq(affiliatePortalAudit.membershipId, m.id))
                .unionAll(
                    tx
                        .select({
                            id: sql<string>`'withdrawal:' || ${commissionWithdrawalEvents.id}::text`,
                            createdAt: commissionWithdrawalEvents.createdAt,
                            code: sql<string>`'withdrawal_' || ${commissionWithdrawalEvents.status}`,
                            withdrawalId: sql<
                                string | null
                            >`${commissionWithdrawals.id}::text`,
                        })
                        .from(commissionWithdrawalEvents)
                        .innerJoin(
                            commissionWithdrawals,
                            eq(
                                commissionWithdrawals.id,
                                commissionWithdrawalEvents.withdrawalId,
                            ),
                        )
                        .where(
                            and(
                                eq(
                                    commissionWithdrawals.tenantAdminId,
                                    m.tenantAdminId,
                                ),
                                eq(
                                    commissionWithdrawals.affiliateId,
                                    m.affiliateId,
                                ),
                            ),
                        ),
                )
                .as('notifications');
            const [total] = await tx.select({ value: count() }).from(feed);
            const rows = await tx
                .select()
                .from(feed)
                .orderBy(desc(feed.createdAt), desc(feed.id))
                .limit(perPage)
                .offset((page - 1) * perPage);
            // Only fixed, human-facing text. Never interpolate audit details, actor
            // identities, withdrawal reasons, references or internal evidence.
            const messages: Record<string, [string, string]> = {
                membership_linked: [
                    'Portal access enabled',
                    'Your affiliate account was linked to this portal.',
                ],
                membership_reactivated: [
                    'Portal access restored',
                    'Your access to this affiliate account was restored.',
                ],
                membership_revoked: [
                    'Portal is read-only',
                    'Your operator revoked action access. You can still view your affiliate records.',
                ],
                payout_submitted: [
                    'Payout destination submitted',
                    'Your payout destination was submitted for verification.',
                ],
                payout_verified: [
                    'Payout destination verified',
                    'Your payout destination was verified.',
                ],
                withdrawal_reserved: [
                    'Withdrawal requested',
                    'Your withdrawal request was received and the funds were reserved.',
                ],
                withdrawal_approved: [
                    'Withdrawal approved',
                    'Your withdrawal request was approved.',
                ],
                withdrawal_rejected: [
                    'Withdrawal rejected',
                    'Your withdrawal request was rejected and the reserved funds were released.',
                ],
                withdrawal_paid: [
                    'Withdrawal paid',
                    'Your withdrawal was marked as paid.',
                ],
            };
            const items = rows.map((r) => {
                const [title, message] = Object.hasOwn(messages, r.code)
                    ? messages[r.code]!
                    : [
                          'Account activity',
                          'An update was recorded for your affiliate account.',
                      ];
                return {
                    id: r.id,
                    createdAt: r.createdAt,
                    title,
                    message,
                    withdrawalId: r.withdrawalId,
                };
            });
            return { items, total: total!.value, page, perPage };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    return c.json({ success: true, data });
});
app.get('/:affiliateId/agreements', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    const { page, perPage } = pagination.parse(c.req.query());
    const where = and(
        eq(commissionAgreements.tenantAdminId, m.tenantAdminId),
        eq(commissionAgreements.affiliateId, m.affiliateId),
    );
    const [total] = await db
        .select({ value: count() })
        .from(commissionAgreements)
        .where(where);
    const newer = alias(commissionAgreements, 'newer');
    // Keep correlated columns inside a subquery so Drizzle preserves their table qualifiers.
    const sameTargetSuccessor = and(
        eq(newer.tenantAdminId, commissionAgreements.tenantAdminId),
        eq(newer.scopeType, commissionAgreements.scopeType),
        eq(newer.scopeId, commissionAgreements.scopeId),
        gt(newer.effectiveFrom, commissionAgreements.effectiveFrom),
    );
    const replacement = db
        .select({ id: newer.id })
        .from(newer)
        .where(and(sameTargetSuccessor, lte(newer.effectiveFrom, sql`now()`)));
    const effectiveTo = db
        .select({ value: min(newer.effectiveFrom) })
        .from(newer)
        .where(sameTargetSuccessor);
    const items = await db
        .select({
            id: commissionAgreements.id,
            scopeType: commissionAgreements.scopeType,
            rateBps: commissionAgreements.rateBps,
            basis: commissionAgreements.basis,
            includeInstallationFee: commissionAgreements.includeInstallationFee,
            effectiveFrom: commissionAgreements.effectiveFrom,
            createdAt: commissionAgreements.createdAt,
            effectiveTo: sql<string | null>`${effectiveTo}`,
            isCurrent: sql<boolean>`${commissionAgreements.effectiveFrom} <= now() and ${notExists(replacement)}`,
        })
        .from(commissionAgreements)
        .where(where)
        .orderBy(
            desc(sql`${effectiveTo} is null`),
            desc(commissionAgreements.effectiveFrom),
            desc(commissionAgreements.id),
        )
        .limit(perPage)
        .offset((page - 1) * perPage);
    return c.json({
        success: true,
        data: { items, total: total!.value, page, perPage },
    });
});
app.get('/:affiliateId/payout-profile', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    return c.json({
        success: true,
        data: { profile: publicProfile(await latestPayout(db, m.id)) },
    });
});
app.post('/:affiliateId/payout-profile', async (c) => {
    const parsed = affiliatePayoutSchema.safeParse(await c.req.json());
    if (!parsed.success)
        return jsonFieldErrors(
            c,
            400,
            fieldErrorsFromIssues(parsed.error.issues),
        );
    const input = parsed.data;
    const m = await writeMembershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    try {
        await stepUp(
            c.var.affiliateIdentity,
            c.req.raw.headers,
            input.password,
        );
    } catch (error) {
        if (error instanceof PortalError && error.status === 403) {
            return jsonFieldErrors(
                c,
                403,
                { password: error.message },
                error.message,
            );
        }
        throw error;
    }
    const profile = await db.transaction(async (tx) => {
        await lockPortalAffiliate(tx, m.tenantAdminId, m.affiliateId);
        await portalMembership(tx, m.userId, m.affiliateId, true);
        const { password: _, ...fields } = input;
        const [row] = await tx
            .insert(affiliatePayoutProfiles)
            .values({ ...fields, membershipId: m.id })
            .returning();
        await auditPortal(tx, m.id, 'AFFILIATE', m.userId, 'payout_submitted', {
            profileId: row!.id,
        });
        return row!;
    });
    return c.json(
        { success: true, data: { profile: publicProfile(profile) } },
        201,
    );
});
app.get('/:affiliateId/withdrawals', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    const { page, perPage } = pagination.parse(c.req.query());
    const where = and(
        eq(commissionWithdrawals.tenantAdminId, m.tenantAdminId),
        eq(commissionWithdrawals.affiliateId, m.affiliateId),
    );
    const [total] = await db
        .select({ value: count() })
        .from(commissionWithdrawals)
        .where(where);
    const rows = await db
        .select()
        .from(commissionWithdrawals)
        .where(where)
        .orderBy(
            desc(commissionWithdrawals.createdAt),
            desc(commissionWithdrawals.id),
        )
        .limit(perPage)
        .offset((page - 1) * perPage);
    return c.json({
        success: true,
        data: {
            items: rows.map(publicWithdrawal),
            total: total!.value,
            page,
            perPage,
        },
    });
});
app.get('/:affiliateId/withdrawal-intent', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    return c.json({
        success: true,
        data: await withdrawalIntent(
            m.tenantAdminId,
            m.affiliateId,
            {
                ...withdrawalActor(m.userId, m.affiliateId),
                // This call only reads recovery state; mutations retain strict authorization.
                authorize: (tx: CommissionTx) => portalReadMembership(tx, m.userId, m.affiliateId),
            },
        ),
    });
});
app.post('/:affiliateId/withdrawal-intent', async (c) => {
    const input = intentInput.parse(await c.req.json());
    const m = await writeMembershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    return c.json({
        success: true,
        data: await withdrawalIntent(
            m.tenantAdminId,
            m.affiliateId,
            withdrawalActor(m.userId, m.affiliateId),
            { ...input, previousIntentId: input.previousIntentId },
        ),
    });
});
for (const action of ['acknowledge', 'cancel'] as const) {
    app.post(
        `/:affiliateId/withdrawal-intent/:intentId/${action}`,
        async (c) => {
            z.object({})
                .strict()
                .parse(await c.req.json());
            const m = await writeMembershipFor(
                c.var.affiliateIdentity.user.id,
                c.req.param('affiliateId'),
            );
            await resolveWithdrawalIntent(
                m.tenantAdminId,
                m.affiliateId,
                c.req.param('intentId'),
                action === 'acknowledge' ? 'acknowledged' : 'cancelled',
                withdrawalActor(m.userId, m.affiliateId),
            );
            return c.json({ success: true, data: null });
        },
    );
}
app.post('/:affiliateId/withdrawals', async (c) => {
    const input = withdrawalInput.parse(await c.req.json());
    const m = await writeMembershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    await stepUp(c.var.affiliateIdentity, c.req.raw.headers, input.password);
    const { password: _, ...fields } = input;
    const row = await reserveWithdrawal(
        m.tenantAdminId,
        m.affiliateId,
        fields,
        withdrawalActor(m.userId, m.affiliateId),
    );
    return c.json({ success: true, data: publicWithdrawal(row) }, 201);
});
app.get('/:affiliateId/withdrawals/by-key/:idempotencyKey', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    const [row] = await db
        .select()
        .from(commissionWithdrawals)
        .where(
            and(
                eq(
                    commissionWithdrawals.idempotencyKey,
                    z.uuid().parse(c.req.param('idempotencyKey')),
                ),
                eq(commissionWithdrawals.affiliateId, m.affiliateId),
                eq(commissionWithdrawals.tenantAdminId, m.tenantAdminId),
            ),
        );
    if (!row) throw new CommissionError(404, 'Withdrawal not found');
    return c.json({ success: true, data: publicWithdrawal(row) });
});
app.get('/:affiliateId/withdrawals/:withdrawalId', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    const [row] = await db
        .select()
        .from(commissionWithdrawals)
        .where(
            and(
                eq(
                    commissionWithdrawals.id,
                    z.uuid().parse(c.req.param('withdrawalId')),
                ),
                eq(commissionWithdrawals.affiliateId, m.affiliateId),
                eq(commissionWithdrawals.tenantAdminId, m.tenantAdminId),
            ),
        );
    if (!row) throw new CommissionError(404, 'Withdrawal not found');
    const events = await db
        .select({
            id: commissionWithdrawalEvents.id,
            status: commissionWithdrawalEvents.status,
            actorType: commissionWithdrawalEvents.actorType,
            reason: commissionWithdrawalEvents.reason,
            reference: commissionWithdrawalEvents.reference,
            createdAt: commissionWithdrawalEvents.createdAt,
        })
        .from(commissionWithdrawalEvents)
        .where(eq(commissionWithdrawalEvents.withdrawalId, row.id))
        .orderBy(
            commissionWithdrawalEvents.createdAt,
            commissionWithdrawalEvents.id,
        );
    return c.json({
        success: true,
        data: { withdrawal: publicWithdrawal(row), events },
    });
});
app.get('/:affiliateId/audit', async (c) => {
    const m = await membershipFor(
        c.var.affiliateIdentity.user.id,
        c.req.param('affiliateId'),
    );
    const { page, perPage } = pagination.parse(c.req.query());
    const where = eq(affiliatePortalAudit.membershipId, m.id);
    const [total] = await db
        .select({ value: count() })
        .from(affiliatePortalAudit)
        .where(where);
    const items = await db
        .select({
            id: affiliatePortalAudit.id,
            action: affiliatePortalAudit.action,
            actorType: affiliatePortalAudit.actorType,
            createdAt: affiliatePortalAudit.createdAt,
        })
        .from(affiliatePortalAudit)
        .where(where)
        .orderBy(
            desc(affiliatePortalAudit.createdAt),
            desc(affiliatePortalAudit.id),
        )
        .limit(perPage)
        .offset((page - 1) * perPage);
    return c.json({
        success: true,
        data: { items, total: total!.value, page, perPage },
    });
});
export default app;
