import { TABLE_PAGE_SIZES } from '@radii/shared';
import { and, count, desc, eq, getTableColumns, gt, inArray, lte, min, notExists, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db';
import { adminUser, affiliateMemberships, affiliateUser, commissionAffiliates, commissionAgreements, commissionJournal, commissionWithdrawalEvents, commissionWithdrawals, confirmedCollections, nasDevice, pppoeServiceAccounts, user } from '../db/schema';
import { env } from '../env';
import { addAgreement, addAgreements, agreementBatchSchema, affiliateBalanceFields, affiliateBalances, CommissionError, ownedAffiliate, reserveWithdrawal, resolveWithdrawalIntent, transitionWithdrawal, updateAffiliate, withdrawalIntent } from '../lib/commissions';
import { jsonError } from '../lib/error';
import { apiLogger } from '../logging';
import { requireAdmin } from '../middleware/auth';
import type { AppVariables } from '../types';
import adminAffiliatePortal from './adminAffiliatePortal';

const app = new Hono<{ Variables: AppVariables }>();
const uuid = z.string().uuid();
const affiliateFields = z.object({ name: z.string().trim().min(1).max(200), phone: z.string().trim().max(40).nullable().optional(), notes: z.string().trim().max(4000).nullable().optional() }).strict();
const agreementSchema = z.object({ scopeType: z.enum(['nas', 'service_account']), scopeId: uuid,
    rateBps: z.number().int().min(0).max(10000), basis: z.literal('confirmed_collection_gross'), includeInstallationFee: z.boolean().default(true), effectiveFrom: z.iso.datetime({ offset: true }).optional() }).strict();
const withdrawalSchema = z.object({ intentId: uuid }).strict();
const intentSchema = z.object({ amount: z.string().regex(/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$/), currency: z.string().regex(/^[A-Z]{3}$/), previousIntentId: uuid.nullable(), note: z.string().trim().max(2000).optional() }).strict();
const decisions = {
    approve: z.object({}).strict(),
    reject: z.object({ reason: z.string().trim().min(1).max(2000) }).strict(),
    paid: z.object({ reference: z.string().trim().min(1).max(200), evidence: z.string().trim().min(1).max(4000) }).strict(),
};
const pageSchema = z.object({ page: z.coerce.number().int().min(1).max(1000000).default(1),
    perPage: z.coerce.number().int().refine(v => (TABLE_PAGE_SIZES as readonly number[]).includes(v) && v <= 100).default(25) });

app.use('*', requireAdmin);
app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        const origin = c.req.header('Origin');
        // No-Origin requests support intentional server/API clients. Browser
        // requests must come from an explicitly trusted admin frontend.
        if (origin !== undefined && !env.adminFrontendUrls.includes(origin)) return jsonError(c, 403, 'Untrusted request origin');
        if (c.req.header('Sec-Fetch-Site') === 'cross-site' && origin === undefined) return jsonError(c, 403, 'Untrusted request origin');
        if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return jsonError(c, 400, 'JSON content type required');
    }
    await next();
});
app.onError((error, c) => {
    if (error instanceof CommissionError) return jsonError(c, error.status, error.message);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return jsonError(c, 400, 'Invalid request');
    const cause = error.cause as { errno?: string; code?: string } | undefined;
    if (String(cause?.errno ?? cause?.code) === '23505') return jsonError(c, 409, 'Conflicting accounting request');
    apiLogger.getChild('commissions').error('Commission request failed', { error });
    return jsonError(c, 500, 'Internal server error');
});

async function pageRows(table: PgTable & { id: AnyPgColumn }, where: SQL, order: AnyPgColumn, query: Record<string, string>) {
    const { page, perPage } = pageSchema.parse(query);
    const [total] = await db.select({ value: count() }).from(table).where(where);
    const items = await db.select().from(table).where(where).orderBy(desc(order), desc(table.id)).limit(perPage).offset((page - 1) * perPage);
    return { items, total: total!.value, page, perPage };
}

app.get('/', async c => {
    const tenant = c.var.adminSession.userId;
    const { page, perPage } = pageSchema.parse(c.req.query());
    const where = eq(commissionAffiliates.tenantAdminId, tenant);
    const [total] = await db.select({ value: count() }).from(commissionAffiliates).where(where);
    const affiliates = await db.select({ ...getTableColumns(commissionAffiliates), email: affiliateUser.email }).from(commissionAffiliates)
        .leftJoin(affiliateMemberships, and(eq(affiliateMemberships.affiliateId, commissionAffiliates.id), eq(affiliateMemberships.tenantAdminId, commissionAffiliates.tenantAdminId)))
        .leftJoin(affiliateUser, eq(affiliateUser.id, affiliateMemberships.userId))
        .where(where).orderBy(desc(commissionAffiliates.createdAt), desc(commissionAffiliates.id)).limit(perPage).offset((page - 1) * perPage);
    const balances = affiliates.length ? await db.select({ affiliateId: commissionJournal.affiliateId, ...affiliateBalanceFields })
        .from(commissionJournal).where(and(eq(commissionJournal.tenantAdminId, tenant), inArray(commissionJournal.affiliateId, affiliates.map(affiliate => affiliate.id))))
        .groupBy(commissionJournal.affiliateId, commissionJournal.currency).orderBy(commissionJournal.currency) : [];
    const byAffiliate = new Map<string, Omit<(typeof balances)[number], 'affiliateId'>[]>();
    for (const { affiliateId, ...balance } of balances) {
        const entries = byAffiliate.get(affiliateId) ?? [];
        entries.push(balance);
        byAffiliate.set(affiliateId, entries);
    }
    // Resolve scope versions across all affiliates before filtering to this page,
    // so an agreement reassigned to another affiliate is not counted twice.
    const currentAgreements = db.selectDistinctOn([commissionAgreements.scopeType, commissionAgreements.scopeId], {
        affiliateId: commissionAgreements.affiliateId,
    }).from(commissionAgreements)
        .where(and(eq(commissionAgreements.tenantAdminId, tenant), sql`${commissionAgreements.effectiveFrom} <= now()`))
        .orderBy(commissionAgreements.scopeType, commissionAgreements.scopeId, desc(commissionAgreements.effectiveFrom))
        .as('current_agreements');
    const agreementCounts = affiliates.length ? await db.select({ affiliateId: currentAgreements.affiliateId, value: count() })
        .from(currentAgreements).where(inArray(currentAgreements.affiliateId, affiliates.map(affiliate => affiliate.id)))
        .groupBy(currentAgreements.affiliateId) : [];
    const countsByAffiliate = new Map(agreementCounts.map(row => [row.affiliateId, row.value]));
    const items = affiliates.map(affiliate => ({ ...affiliate, balances: byAffiliate.get(affiliate.id) ?? [], currentAgreementCount: countsByAffiliate.get(affiliate.id) ?? 0 }));
    return c.json({ success: true, data: { items, total: total!.value, page, perPage } });
});
app.post('/', async c => {
    const input = affiliateFields.parse(await c.req.json());
    const [affiliate] = await db.insert(commissionAffiliates).values({ ...input, tenantAdminId: c.var.adminSession.userId }).returning();
    return c.json({ success: true, data: affiliate }, 201);
});

app.get('/scopes', async c => {
    const type = z.enum(['nas', 'service_account']).parse(c.req.query('scopeType') ?? 'nas');
    const { page, perPage } = pageSchema.parse(c.req.query());
    const tenant = c.var.adminSession.userId;
    if (type === 'nas') {
        const where = eq(nasDevice.ownerId, tenant);
        const [total] = await db.select({ value: count() }).from(nasDevice).where(where);
        const items = await db.select({ id: nasDevice.id, label: nasDevice.name, scopeType: sql<'nas'>`'nas'` }).from(nasDevice).where(where).orderBy(nasDevice.name, nasDevice.id).limit(perPage).offset((page - 1) * perPage);
        return c.json({ success: true, data: { items, total: total!.value, page, perPage } });
    }
    const where = eq(pppoeServiceAccounts.tenantAdminId, tenant);
    const [total] = await db.select({ value: count() }).from(pppoeServiceAccounts).where(where);
    const items = await db.select({ id: pppoeServiceAccounts.id, label: sql<string>`coalesce(${pppoeServiceAccounts.label},${pppoeServiceAccounts.username})`, scopeType: sql<'service_account'>`'service_account'` }).from(pppoeServiceAccounts).where(where).orderBy(pppoeServiceAccounts.username, pppoeServiceAccounts.id).limit(perPage).offset((page - 1) * perPage);
    return c.json({ success: true, data: { items, total: total!.value, page, perPage } });
});

app.get('/:affiliateId', async c => c.json({ success: true, data: await ownedAffiliate(db, c.var.adminSession.userId, c.req.param('affiliateId')) }));
app.put('/:affiliateId', async c => {
    const input = affiliateFields.partial().extend({ status: z.enum(['active', 'archived']).optional() }).strict().refine(v => Object.keys(v).length > 0).parse(await c.req.json());
    return c.json({ success: true, data: await updateAffiliate(c.var.adminSession.userId, c.req.param('affiliateId'), input) });
});
app.get('/:affiliateId/agreements', async c => {
    const tenant = c.var.adminSession.userId, affiliateId = c.req.param('affiliateId');
    await ownedAffiliate(db, tenant, affiliateId);
    const { page, perPage } = pageSchema.parse(c.req.query());
    const where = and(eq(commissionAgreements.tenantAdminId, tenant), eq(commissionAgreements.affiliateId, affiliateId));
    const [total] = await db.select({ value: count() }).from(commissionAgreements).where(where);
    const agreements = db.select().from(commissionAgreements).where(where).orderBy(desc(commissionAgreements.effectiveFrom), desc(commissionAgreements.id)).limit(perPage).offset((page - 1) * perPage).as('agreements');
    const newer = alias(commissionAgreements, 'newer');
    // Scope successors span all affiliates and pages; keep correlated columns qualified.
    const sameTargetSuccessor = and(
        eq(newer.tenantAdminId, agreements.tenantAdminId),
        eq(newer.scopeType, agreements.scopeType),
        eq(newer.scopeId, agreements.scopeId),
        gt(newer.effectiveFrom, agreements.effectiveFrom),
    );
    const replacement = db.select({ id: newer.id }).from(newer).where(and(sameTargetSuccessor, lte(newer.effectiveFrom, sql`now()`)));
    const effectiveTo = db.select({ value: min(newer.effectiveFrom) }).from(newer).where(sameTargetSuccessor);
    const items = await db.select({ id: agreements.id, tenantAdminId: agreements.tenantAdminId, affiliateId: agreements.affiliateId, actorAdminId: agreements.actorAdminId,
        scopeType: agreements.scopeType, scopeId: agreements.scopeId, rateBps: agreements.rateBps, basis: agreements.basis, effectiveFrom: agreements.effectiveFrom, createdAt: agreements.createdAt,
        includeInstallationFee: agreements.includeInstallationFee,
        effectiveTo: sql<string | null>`${effectiveTo}`,
        isCurrent: sql<boolean>`${agreements.effectiveFrom} <= now() and ${notExists(replacement)}`,
        scopeLabel: sql<string | null>`coalesce(${nasDevice.name},${pppoeServiceAccounts.label},${pppoeServiceAccounts.username})`,
        scopeDetail: sql<string | null>`coalesce(${nasDevice.ipAddress}::text,${pppoeServiceAccounts.username})`,
        actorName: adminUser.name, actorEmail: adminUser.email,
    }).from(agreements)
        .leftJoin(nasDevice, and(eq(agreements.scopeType, 'nas'), eq(nasDevice.id, agreements.scopeId), eq(nasDevice.ownerId, tenant)))
        .leftJoin(pppoeServiceAccounts, and(eq(agreements.scopeType, 'service_account'), eq(pppoeServiceAccounts.id, agreements.scopeId), eq(pppoeServiceAccounts.tenantAdminId, tenant)))
        .leftJoin(adminUser, and(eq(adminUser.id, agreements.actorAdminId), eq(adminUser.id, tenant)))
        .orderBy(desc(agreements.effectiveFrom), desc(agreements.id));
    return c.json({ success: true, data: { items, total: total!.value, page, perPage } });
});
app.post('/:affiliateId/agreements', async c => c.json({ success: true, data: await addAgreement(c.var.adminSession.userId, c.req.param('affiliateId'), agreementSchema.parse(await c.req.json())) }, 201));
app.post('/:affiliateId/agreements/batch', async c => c.json({ success: true, data: await addAgreements(c.var.adminSession.userId, c.req.param('affiliateId'), agreementBatchSchema.parse(await c.req.json())) }, 201));
app.get('/:affiliateId/statement', async c => {
    const tenant = c.var.adminSession.userId, affiliateId = c.req.param('affiliateId');
    // One repeatable-read snapshot keeps page and balances consistent while
    // reservations/accruals happen concurrently.
    const data = await db.transaction(async tx => {
        await ownedAffiliate(tx, tenant, affiliateId);
        const { page, perPage } = pageSchema.parse(c.req.query());
        const where = and(eq(commissionJournal.tenantAdminId, tenant), eq(commissionJournal.affiliateId, affiliateId));
        const [total] = await tx.select({ value: count() }).from(commissionJournal).where(where);
        const journal = tx.select().from(commissionJournal).where(where).orderBy(desc(commissionJournal.createdAt), desc(commissionJournal.id)).limit(perPage).offset((page - 1) * perPage).as('journal');
        const rows = await tx.select({ journal: { id: journal.id, tenantAdminId: journal.tenantAdminId, affiliateId: journal.affiliateId, currency: journal.currency,
            kind: journal.kind, amount: journal.amount, debitAccount: journal.debitAccount, creditAccount: journal.creditAccount,
            collectionId: journal.collectionId, withdrawalId: journal.withdrawalId, snapshot: journal.snapshot, createdAt: journal.createdAt },
            collection: { amount: confirmedCollections.amount, currency: confirmedCollections.currency, provider: confirmedCollections.provider,
                reference: sql<string | null>`coalesce(${confirmedCollections.providerTransactionId},${confirmedCollections.providerReference})`, recordedAt: confirmedCollections.recordedAt },
            customerName: user.name, customerPhone: user.username, nasName: nasDevice.name, serviceLabel: pppoeServiceAccounts.label, serviceUsername: pppoeServiceAccounts.username,
            withdrawal: { amount: commissionWithdrawals.amount, currency: commissionWithdrawals.currency, status: commissionWithdrawals.status,
                reference: commissionWithdrawals.reference, createdAt: commissionWithdrawals.createdAt, note: commissionWithdrawals.note },
        }).from(journal)
            .leftJoin(confirmedCollections, and(eq(confirmedCollections.id, journal.collectionId), eq(confirmedCollections.tenantAdminId, tenant)))
            .leftJoin(user, eq(user.id, confirmedCollections.customerUserId))
            .leftJoin(nasDevice, and(eq(nasDevice.id, confirmedCollections.nasDeviceId), eq(nasDevice.ownerId, tenant)))
            .leftJoin(pppoeServiceAccounts, and(eq(pppoeServiceAccounts.id, confirmedCollections.pppoeServiceAccountId), eq(pppoeServiceAccounts.tenantAdminId, tenant)))
            .leftJoin(commissionWithdrawals, and(eq(commissionWithdrawals.id, journal.withdrawalId), eq(commissionWithdrawals.tenantAdminId, tenant), eq(commissionWithdrawals.affiliateId, affiliateId)))
            .orderBy(desc(journal.createdAt), desc(journal.id));
        const items = rows.map(({ journal, collection, withdrawal, customerName, customerPhone, nasName, serviceLabel, serviceUsername }) => ({
            ...journal, collection: collection ? { ...collection, customerName, customerPhone, nasName, serviceLabel, serviceUsername } : null, withdrawal,
        }));
        return { items, total: total!.value, page, perPage, balances: await affiliateBalances(tx, tenant, affiliateId) };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    return c.json({ success: true, data });
});
app.get('/:affiliateId/withdrawals', async c => {
    const tenant = c.var.adminSession.userId, affiliateId = c.req.param('affiliateId');
    await ownedAffiliate(db, tenant, affiliateId);
    return c.json({ success: true, data: await pageRows(commissionWithdrawals, and(eq(commissionWithdrawals.tenantAdminId, tenant), eq(commissionWithdrawals.affiliateId, affiliateId))!, commissionWithdrawals.createdAt, c.req.query()) });
});
app.get('/:affiliateId/withdrawal-intent', async c => c.json({ success: true, data: await withdrawalIntent(c.var.adminSession.userId, c.req.param('affiliateId')) }));
app.post('/:affiliateId/withdrawal-intent', async c => {
    const input = intentSchema.parse(await c.req.json());
    return c.json({ success: true, data: await withdrawalIntent(c.var.adminSession.userId, c.req.param('affiliateId'), undefined, { ...input, previousIntentId: input.previousIntentId }) });
});
for (const action of ['acknowledge', 'cancel'] as const) {
    app.post(`/:affiliateId/withdrawal-intent/:intentId/${action}`, async c => {
        z.object({}).strict().parse(await c.req.json());
        await resolveWithdrawalIntent(c.var.adminSession.userId, c.req.param('affiliateId'), c.req.param('intentId'), action === 'acknowledge' ? 'acknowledged' : 'cancelled');
        return c.json({ success: true, data: null });
    });
}
app.post('/:affiliateId/withdrawals', async c => c.json({ success: true, data: await reserveWithdrawal(c.var.adminSession.userId, c.req.param('affiliateId'), withdrawalSchema.parse(await c.req.json())) }, 201));
app.get('/:affiliateId/withdrawals/:withdrawalId', async c => {
    const tenant = c.var.adminSession.userId, affiliateId = c.req.param('affiliateId');
    await ownedAffiliate(db, tenant, affiliateId);
    const [withdrawal] = await db.select().from(commissionWithdrawals).where(and(eq(commissionWithdrawals.id, uuid.parse(c.req.param('withdrawalId'))), eq(commissionWithdrawals.tenantAdminId, tenant), eq(commissionWithdrawals.affiliateId, affiliateId)));
    if (!withdrawal) return jsonError(c, 404, 'Withdrawal not found');
    const events = await db.select().from(commissionWithdrawalEvents).where(eq(commissionWithdrawalEvents.withdrawalId, withdrawal.id)).orderBy(commissionWithdrawalEvents.createdAt, commissionWithdrawalEvents.id);
    return c.json({ success: true, data: { withdrawal, events } });
});
for (const action of ['approve', 'reject', 'paid'] as const) {
    app.post(`/:affiliateId/withdrawals/:withdrawalId/${action}`, async c => c.json({ success: true,
        data: await transitionWithdrawal(c.var.adminSession.userId, c.req.param('affiliateId'), c.req.param('withdrawalId'), action, decisions[action].parse(await c.req.json())),
    }));
}

app.route('/:affiliateId/portal-membership', adminAffiliatePortal);
export default app;
