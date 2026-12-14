import { zPhoneNumber } from '@radii/shared';
import { and, desc, eq, isNull, ne, or } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { db } from '../db';
import {
    activatedPackages,
    adminUser,
    nasDevice,
    nasSetupScript,
    packagePayments,
    pppoeServiceAccounts,
    pppoeSignupRequests,
    radcheck,
    user,
    userAdminTag,
} from '../db/schema';

const CREDENTIAL_CHARS =
    'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const CLAIM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatedUsername(id: string): string {
    return `PPP-${id.replace(/-/g, '').slice(0, 16).toUpperCase()}`;
}

// Rejection sampling: bytes >= limit would make the first (256 % n)
// characters of the alphabet more likely (modulo bias), so they are
// discarded and redrawn until every character is uniformly probable.
function randomFromAlphabet(length: number, alphabet: string): string {
    const limit = 256 - (256 % alphabet.length);
    const out: string[] = [];
    while (out.length < length) {
        const bytes = randomBytes(length * 2);
        for (const byte of bytes) {
            if (byte >= limit) continue;
            out.push(alphabet[byte % alphabet.length]!);
            if (out.length === length) break;
        }
    }
    return out.join('');
}

function hashClaimCode(code: string): string {
    return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

export async function provisionPppoeAccountByPhone(
    tenantAdminId: string,
    nasDeviceId: string,
    phoneNumber: string,
    label?: string,
    fields: { name?: string; location?: string } = {},
) {
    const normalizedPhone = zPhoneNumber.parse(phoneNumber);
    const claimCode = randomFromAlphabet(8, CLAIM_CODE_CHARS);
    const claimCodeHash = hashClaimCode(claimCode);
    const id = randomUUID();

    const account = await db.transaction(async (tx) => {
        const [device] = await tx
            .select({ id: nasDevice.id })
            .from(nasDevice)
            .where(and(eq(nasDevice.id, nasDeviceId), eq(nasDevice.ownerId, tenantAdminId)))
            .limit(1).for('share');
        if (!device) throw new Error('Unknown NAS device');
        const [customer] = await tx
            .select({ id: user.id })
            .from(user)
            .where(eq(user.username, normalizedPhone))
            .limit(1).for('update');
        const [pendingRequest] = customer ? await tx.select({ id: pppoeSignupRequests.id })
            .from(pppoeSignupRequests).where(and(
                eq(pppoeSignupRequests.customerUserId, customer.id),
                eq(pppoeSignupRequests.requestedPhone, normalizedPhone),
                eq(pppoeSignupRequests.requestedAdminId, tenantAdminId),
                eq(pppoeSignupRequests.nasDeviceId, nasDeviceId),
                eq(pppoeSignupRequests.status, 'pending'),
            )).limit(1).for('update') : [];
        await tx
            .insert(pppoeServiceAccounts)
            .values({
                id,
                customerUserId: null,
                tenantAdminId,
                nasDeviceId,
                normalizedPhone,
                username: generatedUsername(id),
                label: label?.trim() || null,
                customerName: fields.name?.trim() || null,
                location: fields.location?.trim() || null,
                claimCodeHash,
            })
            // No conflict target: re-provisioning a claimed phone can violate
            // both the (NAS, phone) and (customer, NAS) keys at once.
            .onConflictDoNothing();

        let [existing] = await tx
            .select()
            .from(pppoeServiceAccounts)
            .where(
                and(
                    eq(pppoeServiceAccounts.nasDeviceId, nasDeviceId),
                    eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId),
                    eq(pppoeServiceAccounts.normalizedPhone, normalizedPhone),
                    ne(pppoeServiceAccounts.status, 'closed'),
                ),
            )
            .limit(1).for('update');
        if (!existing && customer) {
            [existing] = await tx
                .select()
                .from(pppoeServiceAccounts)
                .where(
                    and(
                        eq(pppoeServiceAccounts.nasDeviceId, nasDeviceId),
                        eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId),
                        eq(pppoeServiceAccounts.customerUserId, customer.id),
                        ne(pppoeServiceAccounts.status, 'closed'),
                    ),
                )
                .limit(1).for('update');
        }
        if (!existing) throw new Error('Could not provision PPPoE account');
        if (
            existing.customerUserId &&
            customer &&
            existing.customerUserId !== customer.id
        ) {
            throw new Error('PPPoE account is linked to another customer');
        }

        // Only an explicit, identity-matched request authorizes admin approval.
        // Portal context and a registered phone alone never authorize adoption.
        const linkedUserId = existing.customerUserId ?? (pendingRequest ? customer!.id : null);
        const nextClaimCode = linkedUserId ? null : claimCode;
        const nextClaimCodeHash = linkedUserId ? null : claimCodeHash;
        const [updated] = await tx
            .update(pppoeServiceAccounts)
            .set({
                customerUserId: linkedUserId,
                claimCodeHash: nextClaimCodeHash,
                label: label?.trim() || existing.label,
                customerName: fields.name?.trim() || existing.customerName,
                location: fields.location?.trim() || existing.location,
                nasDeviceId: existing.nasDeviceId ?? nasDeviceId,
            })
            .where(eq(pppoeServiceAccounts.id, existing.id))
            .returning();

        let [passwordRow] = await tx
            .select({ value: radcheck.value })
            .from(radcheck)
            .where(
                and(
                    eq(radcheck.username, existing.username),
                    eq(radcheck.attribute, 'Cleartext-Password'),
                ),
            )
            .limit(1);
        if (!passwordRow) {
            await tx
                .insert(radcheck)
                .values({
                    username: existing.username,
                    attribute: 'Cleartext-Password',
                    op: ':=',
                    value: randomFromAlphabet(12, CREDENTIAL_CHARS),
                })
                .onConflictDoNothing({
                    target: [radcheck.username, radcheck.attribute],
                });
            [passwordRow] = await tx
                .select({ value: radcheck.value })
                .from(radcheck)
                .where(
                    and(
                        eq(radcheck.username, existing.username),
                        eq(radcheck.attribute, 'Cleartext-Password'),
                    ),
                )
                .limit(1);
        }
        if (!updated || !passwordRow) {
            throw new Error('Could not provision PPPoE credentials');
        }
        if (
            linkedUserId &&
            (fields.name !== undefined || fields.location !== undefined)
        ) {
            await tx
                .insert(userAdminTag)
                .values({
                    adminId: tenantAdminId,
                    userId: linkedUserId,
                    name: fields.name?.trim() || null,
                    location: fields.location?.trim() || null,
                })
                .onConflictDoUpdate({
                    target: [userAdminTag.adminId, userAdminTag.userId],
                    set: {
                        ...(fields.name !== undefined
                            ? { name: fields.name.trim() || null }
                            : {}),
                        ...(fields.location !== undefined
                            ? { location: fields.location.trim() || null }
                            : {}),
                    },
                });
        } else if (linkedUserId) {
            await seedClaimedCustomerTag(tx, updated);
        }
        if (pendingRequest && linkedUserId === customer?.id && updated.normalizedPhone === normalizedPhone) {
            await tx.update(pppoeSignupRequests).set({ status: 'provisioned', provisionedAt: new Date() })
                .where(and(
                    eq(pppoeSignupRequests.id, pendingRequest.id),
                ));
        }
        return {
            account: updated,
            password: passwordRow.value,
            claimCode: nextClaimCode,
        };
    });

    return account;
}

// Admin-side detail view of one provisioned account, strictly scoped to the
// provisioning tenant. The dialer password lives in radcheck as cleartext
// (FreeRADIUS requirement), so it can be re-shown; the claim code is stored
// hashed only and must be regenerated by re-provisioning.
export async function getPppoeAccountAdminDetail(
    accountId: string,
    tenantAdminId: string,
) {
    const [row] = await db
        .select({
            account: pppoeServiceAccounts,
            nas: { id: nasDevice.id, name: nasDevice.name },
        })
        .from(pppoeServiceAccounts)
        .leftJoin(nasDevice, eq(pppoeServiceAccounts.nasDeviceId, nasDevice.id))
        .where(
            and(
                eq(pppoeServiceAccounts.id, accountId),
                eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId),
            ),
        )
        .limit(1);
    if (!row) return null;
    const { account, nas } = row;

    const [customer] = account.customerUserId
        ? await db
              .select({ id: user.id, name: user.name })
              .from(user)
              .where(eq(user.id, account.customerUserId))
              .limit(1)
        : [];
    const [passwordRow] = await db
        .select({ value: radcheck.value })
        .from(radcheck)
        .where(
            and(
                eq(radcheck.username, account.username),
                eq(radcheck.attribute, 'Cleartext-Password'),
            ),
        )
        .limit(1);

    return {
        id: account.id,
        phoneNumber: account.normalizedPhone,
        label: account.label,
        username: account.username,
        password: passwordRow?.value ?? null,
        status: account.status,
        awaitingClaim: account.customerUserId === null,
        claimCodePending: account.claimCodeHash !== null,
        customer: customer ?? null,
        nasDeviceId: nas?.id ?? null,
        nasName: nas?.name ?? null,
        lastUsedAt: account.lastUsedAt,
        createdAt: account.createdAt,
    };
}

// Renames the customer-visible tag on a provisioned account. Tenant-scoped;
// returns null when the account does not belong to this admin.
export async function setPppoeAccountLabel(
    accountId: string,
    tenantAdminId: string,
    label: string | null,
) {
    const [account] = await db
        .update(pppoeServiceAccounts)
        .set({ label: label?.trim() || null })
        .where(
            and(
                eq(pppoeServiceAccounts.id, accountId),
                eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId),
            ),
        )
        .returning({ id: pppoeServiceAccounts.id, label: pppoeServiceAccounts.label });
    return account ?? null;
}

export async function pendingPppoeClaimExists(
    phoneNumber: string,
    claimCode: string,
): Promise<boolean> {
    const normalizedPhone = zPhoneNumber.parse(phoneNumber);
    const rows = await db
        .select({ id: pppoeServiceAccounts.id })
        .from(pppoeServiceAccounts)
        .where(
            and(
                eq(pppoeServiceAccounts.normalizedPhone, normalizedPhone),
                eq(pppoeServiceAccounts.claimCodeHash, hashClaimCode(claimCode)),
                isNull(pppoeServiceAccounts.customerUserId),
                ne(pppoeServiceAccounts.status, 'closed'),
            ),
        )
        .limit(1);
    return rows.length > 0;
}

export async function claimPppoeAccount(
    customerUserId: string,
    phoneNumber: string,
    claimCode: string,
) {
    const normalizedPhone = zPhoneNumber.parse(phoneNumber);
    return db.transaction(async (tx) => {
        const [account] = await tx
            .update(pppoeServiceAccounts)
            .set({ customerUserId, claimCodeHash: null })
            .where(
                and(
                    eq(pppoeServiceAccounts.normalizedPhone, normalizedPhone),
                    eq(pppoeServiceAccounts.claimCodeHash, hashClaimCode(claimCode)),
                    isNull(pppoeServiceAccounts.customerUserId),
                    ne(pppoeServiceAccounts.status, 'closed'),
                ),
            )
            .returning();
        if (account) await seedClaimedCustomerTag(tx, account);
        return account ?? null;
    });
}

async function seedClaimedCustomerTag(
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    account: typeof pppoeServiceAccounts.$inferSelect,
) {
    if (
        !account.customerUserId ||
        (!account.customerName && !account.location)
    ) return;
    // Never replace a name/location the admin has already edited.
    await tx
        .insert(userAdminTag)
        .values({
            adminId: account.tenantAdminId,
            userId: account.customerUserId,
            name: account.customerName,
            location: account.location,
        })
        .onConflictDoNothing({ target: [userAdminTag.adminId, userAdminTag.userId] });
}

export async function getPppoeAccountForPayment(
    payment: typeof packagePayments.$inferSelect,
) {
    if (payment.pppoeServiceAccountId) {
        const [account] = await db
            .select()
            .from(pppoeServiceAccounts)
            .where(eq(pppoeServiceAccounts.id, payment.pppoeServiceAccountId))
            .limit(1);
        if (
            !account ||
            account.customerUserId !== payment.userId ||
            account.tenantAdminId !== payment.tenantAdminId ||
            account.nasDeviceId === null ||
            account.nasDeviceId !== payment.nasDeviceId
        )
            return null;
        return account;
    }
    // A payment without an adopted account cannot create or claim a line.
    return null;
}

export async function getPppoeAccountForActivation(activationId: string) {
    const [row] = await db
        .select({ account: pppoeServiceAccounts })
        .from(activatedPackages)
        .innerJoin(
            pppoeServiceAccounts,
            eq(
                activatedPackages.pppoeServiceAccountId,
                pppoeServiceAccounts.id,
            ),
        )
        .where(eq(activatedPackages.id, activationId))
        .limit(1);
    return row?.account ?? null;
}

export async function getPppoeAccountOwnedByCustomer(
    accountId: string,
    customerUserId: string,
) {
    const [account] = await db
        .select()
        .from(pppoeServiceAccounts)
        .where(
            and(
                eq(pppoeServiceAccounts.id, accountId),
                eq(pppoeServiceAccounts.customerUserId, customerUserId),
            ),
        )
        .limit(1);
    return account ?? null;
}

export async function listPppoeServiceAccounts(
    customerUserId: string,
    tenantAdminId?: string | null,
) {
    return db
        .select({
            account: pppoeServiceAccounts,
            tenantName: adminUser.name,
            nas: { id: nasDevice.id, name: nasDevice.name },
        })
        .from(pppoeServiceAccounts)
        .innerJoin(adminUser, eq(pppoeServiceAccounts.tenantAdminId, adminUser.id))
        .leftJoin(nasDevice, eq(pppoeServiceAccounts.nasDeviceId, nasDevice.id))
        .where(
            and(
                eq(pppoeServiceAccounts.customerUserId, customerUserId),
                tenantAdminId
                    ? eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId)
                    : undefined,
            ),
        )
        .orderBy(desc(pppoeServiceAccounts.lastUsedAt), pppoeServiceAccounts.createdAt);
}

export async function resolvePppoeServiceAccountByUsername(username: string) {
    const [account] = await db
        .select()
        .from(pppoeServiceAccounts)
        .where(eq(pppoeServiceAccounts.username, username.trim().toUpperCase()))
        .limit(1);
    return account ?? null;
}

// Resolves a RADIUS NAS-IP-Address (direct address or WireGuard tunnel
// address) to the single NAS device that owns it. NULL when the address is
// unknown or claimed by more than one device.
export async function resolveNasDeviceByIp(nasIpAddress: string) {
    const normalized = nasIpAddress.replace(/\/\d+$/, '');
    const rows = await db
        .select({
            id: nasDevice.id,
            ownerId: nasDevice.ownerId,
            name: nasDevice.name,
        })
        .from(nasDevice)
        .leftJoin(nasSetupScript, eq(nasSetupScript.nasDeviceId, nasDevice.id))
        .where(
            or(
                eq(nasDevice.ipAddress, normalized),
                eq(nasSetupScript.wgClientIp, normalized),
            ),
        );
    const unique = new Set(rows.map((row) => row.id));
    return unique.size === 1 ? rows[0]! : null;
}

// Bonds an account to the NAS it just appeared at (RADIUS authorize). Only
// fills a NULL nas_device_id; an already-bound account is never moved here —
// rebinding is an explicit admin migration.
export async function bondPppoeAccountToNas(
    accountId: string,
    nasDeviceId: string,
) {
    const [bonded] = await db
        .update(pppoeServiceAccounts)
        .set({ nasDeviceId, lastUsedAt: new Date() })
        .where(
            and(
                eq(pppoeServiceAccounts.id, accountId),
                isNull(pppoeServiceAccounts.nasDeviceId),
            ),
        )
        .returning();
    return bonded ?? null;
}
