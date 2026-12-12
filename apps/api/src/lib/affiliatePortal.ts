import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { adminUser, affiliateMemberships, affiliatePayoutProfiles, affiliatePortalAudit, affiliateUser, commissionAffiliates } from '../db/schema';
import { CommissionError, ownedAffiliate, type CommissionTx } from './commissions';

// Write authorization: callers performing mutations must use this active-only check.
export async function portalMembership(tx: typeof db | CommissionTx, userId: string, affiliateId: string, lock = false) {
    const row = await findPortalMembership(tx, userId, affiliateId, lock);
    if (row.membership.status !== 'active' || row.affiliate.status !== 'active') {
        throw new CommissionError(403, 'Affiliate portal is read-only. Contact your operator to restore access.');
    }
    return row.membership;
}

// Historical reads keep the permanent identity and tenant binding, not write eligibility.
export async function portalReadMembership(tx: typeof db | CommissionTx, userId: string, affiliateId: string) {
    return (await findPortalMembership(tx, userId, affiliateId)).membership;
}

async function findPortalMembership(tx: typeof db | CommissionTx, userId: string, affiliateId: string, lock = false) {
    const query = tx.select({ membership: affiliateMemberships, affiliate: commissionAffiliates }).from(affiliateMemberships)
        .innerJoin(commissionAffiliates, and(eq(commissionAffiliates.id, affiliateMemberships.affiliateId), eq(commissionAffiliates.tenantAdminId, affiliateMemberships.tenantAdminId)))
        .where(and(eq(affiliateMemberships.userId, userId), eq(affiliateMemberships.affiliateId, affiliateId)));
    const [row] = await (lock ? query.for('update', { of: affiliateMemberships }) : query);
    if (!row) throw new CommissionError(404, 'Affiliate membership not found');
    return row;
}

export async function lockPortalAffiliate(tx: CommissionTx, tenant: string, affiliateId: string) {
    // Same ordering as all ledger writes, avoiding FK/financial lock inversions.
    await tx.select({ id: adminUser.id }).from(adminUser).where(eq(adminUser.id, tenant)).for('no key update');
    const affiliate = await ownedAffiliate(tx, tenant, affiliateId, true);
    return affiliate;
}

export async function latestPayout(tx: typeof db | CommissionTx, membershipId: string) {
    const [row] = await tx.select().from(affiliatePayoutProfiles).where(eq(affiliatePayoutProfiles.membershipId, membershipId))
        .orderBy(desc(affiliatePayoutProfiles.createdAt), desc(affiliatePayoutProfiles.id)).limit(1);
    return row ?? null;
}

export function auditPortal(tx: CommissionTx, membershipId: string, actorType: 'ADMIN' | 'AFFILIATE', actorId: string, action: string, details: Record<string, unknown> = {}) {
    return tx.insert(affiliatePortalAudit).values({ membershipId, actorType, actorId, action, details: sql`${JSON.stringify(details)}::text::jsonb` });
}

export async function linkPortalIdentity(tenant: string, affiliateId: string, email: string) {
    return db.transaction(async tx => {
        const affiliate = await lockPortalAffiliate(tx, tenant, affiliateId);
        if (affiliate.status !== 'active') throw new CommissionError(409, 'Archived affiliates cannot be linked');
        const [identity] = await tx.select().from(affiliateUser).where(and(eq(affiliateUser.email, email.toLowerCase()), eq(affiliateUser.emailVerified, true)));
        if (!identity) throw new CommissionError(404, 'No verified affiliate portal registration for that email');
        const [existing] = await tx.select().from(affiliateMemberships).where(eq(affiliateMemberships.affiliateId, affiliateId)).for('update');
        if (existing && existing.userId !== identity.id) throw new CommissionError(409, 'Affiliate record is permanently linked to another identity; revoke access instead');
        if (existing?.status === 'active') return existing;
        const [row] = existing
            ? await tx.update(affiliateMemberships).set({ status: 'active', updatedAt: new Date() }).where(eq(affiliateMemberships.id, existing.id)).returning()
            : await tx.insert(affiliateMemberships).values({ tenantAdminId: tenant, affiliateId, userId: identity.id }).returning();
        await auditPortal(tx, row!.id, 'ADMIN', tenant, existing ? 'membership_reactivated' : 'membership_linked');
        return row!;
    });
}

export async function authorizeAffiliateWithdrawal(tx: CommissionTx, userId: string, affiliateId: string) {
    const membership = await portalMembership(tx, userId, affiliateId, true);
    const payout = await latestPayout(tx, membership.id);
    if (!payout?.verifiedAt) throw new CommissionError(409, 'An administrator must verify your current payout destination before withdrawal');
    return { profileId: payout.id, method: payout.method, accountName: payout.accountName, destination: payout.destination,
        verifiedAt: payout.verifiedAt.toISOString(), verifiedBy: payout.verifiedBy };
}
