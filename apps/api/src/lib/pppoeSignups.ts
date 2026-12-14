import { zPhoneNumber } from '@radii/shared';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { db } from '../db';
import {
    nasDevice,
    pppoeServiceAccounts,
    pppoeSignupRequests,
    user,
} from '../db/schema';

export async function requestPppoeProvisioning(
    customerUserId: string,
    nasDeviceId?: string | null,
) {
    return db.transaction(async (tx) => {
        // The public NAS identifier routes only to its current owner. No client
        // supplied admin ID or implicit tenant/membership fallback is accepted.
        const [device] = nasDeviceId
            ? await tx
                  .select({ id: nasDevice.id, ownerId: nasDevice.ownerId })
                  .from(nasDevice)
                  .where(eq(nasDevice.id, nasDeviceId))
                  .limit(1)
                  .for('share')
            : [];
        if (nasDeviceId && !device) throw new Error('Unknown NAS device');
        const [customer] = await tx
            .select({ phone: user.username })
            .from(user)
            .where(eq(user.id, customerUserId))
            .limit(1)
            .for('update');
        if (!customer?.phone)
            throw new Error('A registered phone number is required');
        const normalizedPhone = zPhoneNumber.parse(customer.phone);
        let provisioned = false;
        if (device) {
            const [account] = await tx
                .select({
                    id: pppoeServiceAccounts.id,
                    customerUserId: pppoeServiceAccounts.customerUserId,
                })
                .from(pppoeServiceAccounts)
                .where(
                    and(
                        eq(
                            pppoeServiceAccounts.normalizedPhone,
                            normalizedPhone,
                        ),
                        eq(pppoeServiceAccounts.tenantAdminId, device.ownerId),
                        eq(pppoeServiceAccounts.nasDeviceId, device.id),
                        ne(pppoeServiceAccounts.status, 'closed'),
                    ),
                )
                .limit(1);
            if (account?.customerUserId === customerUserId)
                return { status: 'member' as const, routed: true };
            provisioned = Boolean(account);
            await tx
                .delete(pppoeSignupRequests)
                .where(
                    and(
                        eq(pppoeSignupRequests.customerUserId, customerUserId),
                        isNull(pppoeSignupRequests.nasDeviceId),
                    ),
                );
        }
        await tx
            .insert(pppoeSignupRequests)
            .values({
                customerUserId,
                nasDeviceId: device?.id ?? null,
                requestedPhone: normalizedPhone,
                requestedAdminId: device?.ownerId ?? null,
                status: provisioned ? 'provisioned' : 'pending',
                provisionedAt: provisioned ? new Date() : null,
            })
            .onConflictDoNothing();
        const [request] = await tx
            .select({ status: pppoeSignupRequests.status })
            .from(pppoeSignupRequests)
            .where(
                and(
                    eq(pppoeSignupRequests.customerUserId, customerUserId),
                    device
                        ? eq(pppoeSignupRequests.nasDeviceId, device.id)
                        : isNull(pppoeSignupRequests.nasDeviceId),
                ),
            )
            .limit(1);
        const status = provisioned ? 'provisioned' : 'pending';
        if (request!.status === 'pending' && status === 'pending') {
            // An explicit re-request may renew stale routing; a portal read may not.
            await tx
                .update(pppoeSignupRequests)
                .set({
                    requestedPhone: normalizedPhone,
                    requestedAdminId: device?.ownerId ?? null,
                })
                .where(
                    and(
                        eq(pppoeSignupRequests.customerUserId, customerUserId),
                        device
                            ? eq(pppoeSignupRequests.nasDeviceId, device.id)
                            : isNull(pppoeSignupRequests.nasDeviceId),
                    ),
                );
        }
        return { status: request!.status, routed: Boolean(device) };
    });
}

export async function listPendingPppoeSignups(adminId: string) {
    return db
        .select({
            id: pppoeSignupRequests.id,
            phoneNumber: user.username,
            nasDeviceId: nasDevice.id,
            nasName: nasDevice.name,
            createdAt: pppoeSignupRequests.createdAt,
        })
        .from(pppoeSignupRequests)
        .innerJoin(nasDevice, eq(nasDevice.id, pppoeSignupRequests.nasDeviceId))
        .innerJoin(user, eq(user.id, pppoeSignupRequests.customerUserId))
        .where(
            and(
                eq(nasDevice.ownerId, adminId),
                eq(pppoeSignupRequests.requestedAdminId, adminId),
                eq(pppoeSignupRequests.requestedPhone, user.username),
                eq(pppoeSignupRequests.status, 'pending'),
            ),
        )
        .orderBy(desc(pppoeSignupRequests.createdAt));
}
