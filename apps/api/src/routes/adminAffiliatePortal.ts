import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db';
import { adminUser, affiliateMemberships, affiliatePayoutProfiles, affiliateUser } from '../db/schema';
import { auditPortal, latestPayout, linkPortalIdentity, lockPortalAffiliate } from '../lib/affiliatePortal';
import { CommissionError, ownedAffiliate } from '../lib/commissions';
import type { AppVariables } from '../types';

// Mounted under the existing requireAdmin + origin/JSON-protected router.
const app = new Hono<{ Variables: AppVariables }>();
app.get('/', async c => {
    const tenant = c.var.adminSession.userId, affiliateId = z.uuid().parse(c.req.param('affiliateId'));
    await ownedAffiliate(db, tenant, affiliateId);
    const [row] = await db.select({ membership: affiliateMemberships, email: affiliateUser.email, name: affiliateUser.name }).from(affiliateMemberships)
        .innerJoin(affiliateUser, eq(affiliateUser.id, affiliateMemberships.userId)).where(and(eq(affiliateMemberships.affiliateId, affiliateId), eq(affiliateMemberships.tenantAdminId, tenant)));
    const payoutProfile = row ? await latestPayout(db, row.membership.id) : null;
    const [verifier] = payoutProfile?.verifiedBy
        ? await db.select({ name: adminUser.name }).from(adminUser).where(eq(adminUser.id, payoutProfile.verifiedBy))
        : [];
    return c.json({ success: true, data: { membership: row ? { ...row.membership, email: row.email, name: row.name } : null,
        payoutProfile: payoutProfile ? { ...payoutProfile, verifiedByName: verifier?.name ?? null } : null } });
});
app.post('/', async c => {
    const { email } = z.object({ email: z.email().max(254).transform(s => s.toLowerCase()) }).strict().parse(await c.req.json());
    return c.json({ success: true, data: await linkPortalIdentity(c.var.adminSession.userId, z.uuid().parse(c.req.param('affiliateId')), email) }, 201);
});
app.post('/revoke', async c => {
    z.object({}).strict().parse(await c.req.json());
    const data = await db.transaction(async tx => {
        await lockPortalAffiliate(tx, c.var.adminSession.userId, z.uuid().parse(c.req.param('affiliateId')));
        const [membership] = await tx.update(affiliateMemberships).set({ status: 'revoked', updatedAt: new Date() })
            .where(and(eq(affiliateMemberships.affiliateId, c.req.param('affiliateId')!), eq(affiliateMemberships.tenantAdminId, c.var.adminSession.userId))).returning();
        if (!membership) throw new CommissionError(404, 'Membership not found');
        await auditPortal(tx, membership.id, 'ADMIN', c.var.adminSession.userId, 'membership_revoked');
        return membership;
    });
    return c.json({ success: true, data });
});
app.post('/payout-profiles/:profileId/verify', async c => {
    const { evidence } = z.object({ evidence: z.string().trim().max(2000).optional().default('') }).strict().parse(await c.req.json());
    const data = await db.transaction(async tx => {
        const affiliate = await lockPortalAffiliate(tx, c.var.adminSession.userId, z.uuid().parse(c.req.param('affiliateId')));
        const [membership] = await tx.select().from(affiliateMemberships).where(and(eq(affiliateMemberships.affiliateId, affiliate.id), eq(affiliateMemberships.tenantAdminId, c.var.adminSession.userId))).for('update');
        if (!membership || membership.status !== 'active' || affiliate.status !== 'active') throw new CommissionError(409, 'Active affiliate membership required');
        const profile = await latestPayout(tx, membership.id);
        if (!profile || profile.id !== z.uuid().parse(c.req.param('profileId'))) throw new CommissionError(409, 'Only the current payout profile can be verified');
        if (profile.verifiedAt) return profile;
        const [row] = await tx.update(affiliatePayoutProfiles).set({ verifiedAt: new Date(), verifiedBy: c.var.adminSession.userId, verificationEvidence: evidence }).where(eq(affiliatePayoutProfiles.id, profile.id)).returning();
        await auditPortal(tx, membership.id, 'ADMIN', c.var.adminSession.userId, 'payout_verified', { profileId: profile.id });
        return row!;
    });
    return c.json({ success: true, data });
});
export default app;
