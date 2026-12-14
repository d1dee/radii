import { adminSettingsSchema, type Package, type PageSize } from '@radii/shared';
import {
    and,
    asc,
    count,
    desc,
    eq,
    exists,
    getTableColumns,
    ilike,
    inArray,
    isNotNull,
    isNull,
    or,
    sql,
} from 'drizzle-orm';
import { db } from '../db';
import {
    createPackageAudienceContext,
    evaluatePackageEligibility,
} from './packageAudience';
import {
    activatedPackages,
    adminSetting,
    nasDevice,
    packageNasDevice,
    packagePayments,
    packageAudiences,
    packages,
    pppoeServiceAccounts,
    radacct,
    transaction,
    transactionLog,
} from '../db/schema';

type InsertPackage = typeof packages.$inferInsert;
export type PackageRow = typeof packages.$inferSelect;
export type PackageType = 'hotspot' | 'pppoe';
export type PackageLayoutCategory = {
    name: string;
    packageIds: string[];
};

// A connection fee belongs to the customer/provider relationship, not a dialer
// or individual package. Successful free redemptions waive it; failures do not.
export async function getPppoeConnectionFee(
    providerId: string,
    userId: string | null,
    executor: Pick<typeof db, 'select'> = db,
): Promise<number> {
    const [settings] = await executor.select({ settings: adminSetting.settings })
        .from(adminSetting).where(eq(adminSetting.adminUserId, providerId)).limit(1);
    const parsed = adminSettingsSchema.safeParse(settings?.settings ?? {});
    if (!parsed.success || parsed.data.packages.pppoeConnectionFeeAmount === 0) return 0;
    if (await hasPaidPppoePackage(providerId, userId, executor)) return 0;
    return parsed.data.packages.pppoeConnectionFeeAmount;
}

export async function hasPaidPppoePackage(
    providerId: string,
    userId: string | null,
    executor: Pick<typeof db, 'select'> = db,
): Promise<boolean> {
    if (!userId) return false;
    const [purchase] = await executor.select({ id: packagePayments.id })
        .from(packagePayments)
        .innerJoin(packages, eq(packagePayments.packageId, packages.id))
        .leftJoin(nasDevice, eq(packagePayments.nasDeviceId, nasDevice.id))
        .leftJoin(transaction, eq(packagePayments.transaction, transaction.id))
        .where(and(
            eq(packagePayments.userId, userId),
            sql`coalesce(${packagePayments.tenantAdminId}, ${nasDevice.ownerId}) = ${providerId}`,
            eq(packages.type, 'pppoe'),
            eq(packagePayments.status, 'paid'),
            sql`${transaction.status} is distinct from 'reversed'`,
        )).limit(1);
    return Boolean(purchase);
}
export type AdminPackageSortBy =
    | 'title'
    | 'category'
    | 'price'
    | 'sessionLength'
    | 'maxDevices'
    | 'isActive';

// Only packages explicitly linked to the given NAS device are returned; a
// package without any link rows never shows up. Without a selected NAS, no
// packages are available.
export async function getPackagesGroupedByCategory(
    nasDeviceId: string | null,
    type: PackageType = 'hotspot',
    userId: string | null = null,
): Promise<Array<[string, Package[]]>> {
    if (!nasDeviceId) return [];
    const [device] = await db.select({ ownerId: nasDevice.ownerId })
        .from(nasDevice).where(eq(nasDevice.id, nasDeviceId)).limit(1);
    if (!device) return [];
    const showInstallation = type === 'pppoe'
        && !(await hasPaidPppoePackage(device.ownerId, userId));
    const connectionFee = showInstallation
        ? await getPppoeConnectionFee(device.ownerId, null)
        : 0;
    const rows = await db
        .select()
        .from(packages)
        .where(
            and(
                eq(packages.isActive, true),
                isNull(packages.archivedAt),
                eq(packages.type, type),
                eq(packages.createdBy, device.ownerId),
                exists(
                    db
                        .select()
                        .from(packageNasDevice)
                        .where(
                            and(
                                eq(packageNasDevice.packageId, packages.id),
                                eq(packageNasDevice.nasDeviceId, nasDeviceId),
                            ),
                        ),
                ),
            ),
        )
        .orderBy(
            asc(packages.categorySortOrder),
            asc(packages.category),
            asc(packages.sortOrder),
            asc(packages.title),
        );

    const grouped = new Map<string, Package[]>();
    const audienceContext = createPackageAudienceContext({
        executor: db,
        providerId: device.ownerId,
        userId,
    });
    for (const row of rows) {
        if (!(await evaluatePackageEligibility(audienceContext, row)).eligible) continue;
        const category = row.category;
        if (!grouped.has(category)) {
            grouped.set(category, []);
        }
        grouped.get(category)!.push({
            packageId: row.id,
            title: row.title,
            category: row.category,
            sessionLength: row.sessionLength,
            price: Number(row.price),
            ...(showInstallation ? { connectionFee } : {}),
            maxDevices: row.maxDevices,
            noExpiry: row.noExpiry,
            description: row.description ?? undefined,
            note: row.note ?? undefined,
            uploadRate: row.uploadRate,
            downloadRate: row.downloadRate,
            downloadQuota: row.downloadQuota,
            uploadQuota: row.uploadQuota,
        });
    }
    return Array.from(grouped.entries());
}

// Admin listing: all packages of a given type (or both when omitted).
export async function getPackages(ownerId: string, type?: PackageType) {
    const rows = await db
        .select()
        .from(packages)
        .where(
            and(
                eq(packages.createdBy, ownerId),
                isNull(packages.archivedAt),
                type ? eq(packages.type, type) : undefined,
            ),
        )
        .orderBy(
            packages.type,
            asc(packages.categorySortOrder),
            packages.category,
            asc(packages.sortOrder),
            asc(packages.title),
        );
    return rows;
}

export async function savePackageLayout(
    ownerId: string,
    type: PackageType,
    categories: PackageLayoutCategory[],
) {
    const rows = await db
        .select({ id: packages.id, category: packages.category })
        .from(packages)
        .where(
            and(
                eq(packages.createdBy, ownerId),
                eq(packages.type, type),
                isNull(packages.archivedAt),
            ),
        );

    const expectedIds = new Set(rows.map((row) => row.id));
    const submittedIds = categories.flatMap((category) => category.packageIds);
    const submittedIdSet = new Set(submittedIds);
    const submittedCategories = new Set(
        categories.map((category) => category.name),
    );
    const matchesCurrentLayout =
        submittedIds.length === submittedIdSet.size &&
        submittedIdSet.size === expectedIds.size &&
        submittedCategories.size === categories.length &&
        [...submittedIdSet].every((id) => expectedIds.has(id));

    if (!matchesCurrentLayout) return false;

    await db.transaction(async (tx) => {
        for (const [categoryIndex, category] of categories.entries()) {
            for (const [packageIndex, packageId] of
                category.packageIds.entries()) {
                await tx
                    .update(packages)
                    .set({
                        category: category.name,
                        categorySortOrder: categoryIndex,
                        sortOrder: packageIndex,
                    })
                    .where(
                        and(
                            eq(packages.id, packageId),
                            eq(packages.createdBy, ownerId),
                            eq(packages.type, type),
                            isNull(packages.archivedAt),
                        ),
                    );
            }
        }
    });

    return true;
}

export async function listAdminPackages(opts: {
    ownerId: string;
    type?: PackageType;
    categories?: string[];
    q?: string;
    archived?: 'current' | 'archived' | 'all';
    sortBy?: AdminPackageSortBy;
    sortDirection?: 'asc' | 'desc';
    page: number;
    perPage: PageSize;
}) {
    const conditions = [eq(packages.createdBy, opts.ownerId)];
    if (opts.archived === 'archived') {
        conditions.push(isNotNull(packages.archivedAt));
    } else if (opts.archived !== 'all') {
        conditions.push(isNull(packages.archivedAt));
    }
    if (opts.type) conditions.push(eq(packages.type, opts.type));
    if (opts.categories?.length) {
        conditions.push(inArray(packages.category, opts.categories));
    }
    if (opts.q) {
        const q = `%${opts.q}%`;
        conditions.push(
            or(
                ilike(packages.title, q),
                ilike(packages.category, q),
                ilike(packages.description, q),
                ilike(packages.note, q),
            )!,
        );
    }
    const where = and(...conditions);
    const direction = opts.sortDirection === 'asc' ? asc : desc;
    const orderBy = (() => {
        switch (opts.sortBy) {
            case 'title':
                return [direction(packages.title), asc(packages.id)];
            case 'category':
                return [direction(packages.category), asc(packages.id)];
            case 'price':
                return [direction(packages.price), asc(packages.id)];
            case 'sessionLength':
                return [direction(packages.sessionLength), asc(packages.id)];
            case 'maxDevices':
                return [direction(packages.maxDevices), asc(packages.id)];
            case 'isActive':
                return [direction(packages.isActive), asc(packages.id)];
            default:
                return [
                    asc(packages.type),
                    asc(packages.category),
                    asc(packages.title),
                    asc(packages.id),
                ];
        }
    })();
    const rowsQuery = db
        .select()
        .from(packages)
        .where(where)
        .orderBy(...orderBy);
    const [countRows, rows] = await Promise.all([
        db.select({ total: count(packages.id) }).from(packages).where(where),
        opts.perPage === 'all'
            ? rowsQuery
            : rowsQuery
                  .limit(opts.perPage)
                  .offset((opts.page - 1) * opts.perPage),
    ]);
    return { total: Number(countRows[0]?.total ?? 0), rows };
}

// Owner scope for a single-package read: an admin id restricts the lookup to
// packages that admin created, the literal 'system' selects the
// unconstrained internal flows. Required — an optional ownerId silently
// disabled the tenant filter when a caller forgot it.
export async function getPackageById(
    id: string,
    ownerScope: string | 'system',
) {
    const [row] = await db
        .select()
        .from(packages)
        .where(
            and(
                eq(packages.id, id),
                ownerScope === 'system'
                    ? undefined
                    : eq(packages.createdBy, ownerScope),
            ),
        )
        .limit(1);
    return row;
}

// Public order authorization: the selected package and NAS must belong to the
// same tenant, and the package must be explicitly linked to that NAS.
export async function getOrderPackageForNas(
    packageId: string,
    nasDeviceId: string,
    type: PackageType,
) {
    const [row] = await db
        .select({ ...getTableColumns(packages) })
        .from(packages)
        .innerJoin(
            packageNasDevice,
            and(
                eq(packageNasDevice.packageId, packages.id),
                eq(packageNasDevice.nasDeviceId, nasDeviceId),
            ),
        )
        .innerJoin(nasDevice, eq(packageNasDevice.nasDeviceId, nasDevice.id))
        .where(
            and(
                eq(packages.id, packageId),
                eq(packages.type, type),
                eq(packages.isActive, true),
                isNull(packages.archivedAt),
                eq(packages.createdBy, nasDevice.ownerId),
            ),
        )
        .limit(1);
    return row;
}

export class PackageEligibilityError extends Error {
    constructor(message = 'This package is not available for your account.') {
        super(message);
        this.name = 'PackageEligibilityError';
    }
}

export class PackageAudienceReferenceError extends Error {
    constructor() {
        super('Unknown customer audience');
        this.name = 'PackageAudienceReferenceError';
    }
}

// A package is available only on explicitly linked NAS devices. Without
// join rows it remains hidden from customer portals.
export async function createPackage(
    data: InsertPackage,
    nasDeviceIds: string[],
) {
    return db.transaction(async (tx) => {
        if (data.audienceId) {
            const [audience] = await tx.select({ id: packageAudiences.id }).from(packageAudiences)
                .where(and(eq(packageAudiences.id, data.audienceId), eq(packageAudiences.ownerId, data.createdBy!)))
                .limit(1).for('key share');
            if (!audience) throw new PackageAudienceReferenceError();
        }
        const [row] = await tx.insert(packages).values(data).returning();
        if (nasDeviceIds.length > 0) {
            await tx.insert(packageNasDevice).values(
                nasDeviceIds.map((nasDeviceId) => ({
                    packageId: row.id,
                    nasDeviceId,
                })),
            );
        }
        return row;
    });
}

export async function updatePackage(
    id: string,
    ownerId: string,
    data: InsertPackage,
    nasDeviceIds: string[],
) {
    return db.transaction(async (tx) => {
        if (data.audienceId) {
            const [audience] = await tx.select({ id: packageAudiences.id }).from(packageAudiences)
                .where(and(eq(packageAudiences.id, data.audienceId), eq(packageAudiences.ownerId, ownerId)))
                .limit(1).for('key share');
            if (!audience) throw new PackageAudienceReferenceError();
        }
        const [existing] = await tx
            .select({
                category: packages.category,
                type: packages.type,
            })
            .from(packages)
            .where(
                and(
                    eq(packages.id, id),
                    eq(packages.createdBy, ownerId),
                    isNull(packages.archivedAt),
                ),
            )
            .limit(1);
        if (!existing) return undefined;
        const movedToAnotherGroup =
            existing.category !== data.category || existing.type !== data.type;
        const [row] = await tx
            .update(packages)
            .set({
                ...data,
                ...(movedToAnotherGroup
                    ? { categorySortOrder: null, sortOrder: null }
                    : {}),
            })
            .where(
                and(
                    eq(packages.id, id),
                    eq(packages.createdBy, ownerId),
                    isNull(packages.archivedAt),
                ),
            )
            .returning();
        if (!row) return row;
        await tx
            .delete(packageNasDevice)
            .where(eq(packageNasDevice.packageId, id));
        if (nasDeviceIds.length > 0) {
            await tx.insert(packageNasDevice).values(
                nasDeviceIds.map((nasDeviceId) => ({
                    packageId: id,
                    nasDeviceId,
                })),
            );
        }
        return row;
    });
}

export type PackageLifecycleResult = 'updated' | 'not_found';

export async function archivePackage(
    id: string,
    ownerId: string,
): Promise<PackageLifecycleResult> {
    const [row] = await db
        .update(packages)
        .set({ archivedAt: new Date(), isActive: false })
        .where(and(eq(packages.id, id), eq(packages.createdBy, ownerId)))
        .returning({ id: packages.id });
    return row ? 'updated' : 'not_found';
}

export async function restorePackage(
    id: string,
    ownerId: string,
): Promise<PackageLifecycleResult> {
    const [row] = await db
        .update(packages)
        .set({ archivedAt: null, isActive: true })
        .where(
            and(
                eq(packages.id, id),
                eq(packages.createdBy, ownerId),
                isNotNull(packages.archivedAt),
            ),
        )
        .returning({ id: packages.id });
    return row ? 'updated' : 'not_found';
}

export async function getNasDeviceIdsForPackage(
    packageId: string,
): Promise<string[]> {
    const rows = await db
        .select({ nasDeviceId: packageNasDevice.nasDeviceId })
        .from(packageNasDevice)
        .where(eq(packageNasDevice.packageId, packageId));
    return rows.map((r) => r.nasDeviceId);
}

// Returns a map of package id -> linked NAS device ids for the given
// packages; packages absent from the map have no NAS links and are hidden.
export async function getNasDeviceIdsByPackage(
    packageIds: string[],
): Promise<Record<string, string[]>> {
    if (packageIds.length === 0) return {};
    const rows = await db
        .select({
            packageId: packageNasDevice.packageId,
            nasDeviceId: packageNasDevice.nasDeviceId,
        })
        .from(packageNasDevice)
        .where(inArray(packageNasDevice.packageId, packageIds));
    const map: Record<string, string[]> = {};
    for (const row of rows) {
        (map[row.packageId] ??= []).push(row.nasDeviceId);
    }
    return map;
}

export async function getPackageAnalytics(
    packageId: string,
    ownerId: string,
    page: number,
    perPage: PageSize,
) {
    const ownedPayments = and(
        eq(packagePayments.packageId, packageId),
        eq(nasDevice.ownerId, ownerId),
    );
    const [paymentStats] = await db
        .select({
            total: count(packagePayments.id),
            pending: sql<number>`count(*) filter (where ${packagePayments.status} = 'pending')`,
            paid: sql<number>`count(*) filter (where ${packagePayments.status} = 'paid')`,
            failed: sql<number>`count(*) filter (where ${packagePayments.status} = 'failed')`,
            revenue: sql<number>`coalesce(sum(${packagePayments.amount}) filter (where ${packagePayments.status} = 'paid'), 0)::float8`,
            uniqueBuyers: sql<number>`count(distinct ${packagePayments.userId}) filter (where ${packagePayments.status} = 'paid')`,
        })
        .from(packagePayments)
        .innerJoin(nasDevice, eq(packagePayments.nasDeviceId, nasDevice.id))
        .where(ownedPayments);

    const repeatBuyers = db
        .select({ userId: packagePayments.userId })
        .from(packagePayments)
        .innerJoin(nasDevice, eq(packagePayments.nasDeviceId, nasDevice.id))
        .where(
            and(
                ownedPayments,
                eq(packagePayments.status, 'paid'),
            ),
        )
        .groupBy(packagePayments.userId)
        .having(sql`count(*) > 1`)
        .as('repeat_buyers');

    const [repeatStats] = await db
        .select({ repeat: count(repeatBuyers.userId) })
        .from(repeatBuyers);

    const [activationStats] = await db
        .select({
            total: count(activatedPackages.id),
            active: sql<number>`count(*) filter (where ${activatedPackages.activatedAt} <= now() and ${activatedPackages.expireAt} > now() and ${activatedPackages.deactivatedAt} is null)`,
        })
        .from(activatedPackages)
        .innerJoin(
            packagePayments,
            eq(activatedPackages.packagePaymentId, packagePayments.id),
        )
        .innerJoin(nasDevice, eq(packagePayments.nasDeviceId, nasDevice.id))
        .where(
            and(
                eq(activatedPackages.packageId, packageId),
                eq(nasDevice.ownerId, ownerId),
            ),
        );

    const recentPaymentsQuery = db
        .select({
            id: packagePayments.id,
            phoneNumber: packagePayments.phoneNumber,
            amount: packagePayments.amount,
            status: packagePayments.status,
            createdAt: packagePayments.createdAt,
        })
        .from(packagePayments)
        .innerJoin(nasDevice, eq(packagePayments.nasDeviceId, nasDevice.id))
        .where(ownedPayments)
        .orderBy(desc(packagePayments.createdAt), desc(packagePayments.id));
    const recentPayments = await (perPage === 'all'
        ? recentPaymentsQuery
        : recentPaymentsQuery
              .limit(perPage)
              .offset((page - 1) * perPage));

    return {
        payments: {
            total: Number(paymentStats.total),
            pending: Number(paymentStats.pending),
            paid: Number(paymentStats.paid),
            failed: Number(paymentStats.failed),
            revenue: Number(paymentStats.revenue),
        },
        buyers: {
            unique: Number(paymentStats.uniqueBuyers),
            repeat: Number(repeatStats.repeat),
        },
        activations: {
            total: Number(activationStats.total),
            active: Number(activationStats.active),
        },
        recentPayments: {
            total: Number(paymentStats.total),
            page,
            perPage,
            payments: recentPayments,
        },
    };
}

// Aggregated analytics for a single NAS device: payments, buyers and
// activations across all packages linked to the device, plus RADIUS session
// accounting matched by the device's IP address.
export async function getNasDeviceAnalytics(
    nasDeviceId: string,
    nasIpAddresses: string[],
    page: number,
    perPage: PageSize,
) {
    const linkedPackageIds = () =>
        db
            .select({ packageId: packageNasDevice.packageId })
            .from(packageNasDevice)
            .where(eq(packageNasDevice.nasDeviceId, nasDeviceId));

    const [packageStats] = await db
        .select({
            total: count(packages.id),
            active: sql<number>`count(*) filter (where ${packages.isActive})`,
        })
        .from(packages)
        .where(
            and(
                isNull(packages.archivedAt),
                exists(
                    db
                        .select()
                        .from(packageNasDevice)
                        .where(
                            and(
                                eq(packageNasDevice.packageId, packages.id),
                                eq(packageNasDevice.nasDeviceId, nasDeviceId),
                            ),
                        ),
                ),
            ),
        );

    const [paymentStats] = await db
        .select({
            total: count(packagePayments.id),
            pending: sql<number>`count(*) filter (where ${packagePayments.status} = 'pending')`,
            paid: sql<number>`count(*) filter (where ${packagePayments.status} = 'paid')`,
            failed: sql<number>`count(*) filter (where ${packagePayments.status} = 'failed')`,
            revenue: sql<number>`coalesce(sum(${packagePayments.amount}) filter (where ${packagePayments.status} = 'paid'), 0)::float8`,
            uniqueBuyers: sql<number>`count(distinct ${packagePayments.userId}) filter (where ${packagePayments.status} = 'paid')`,
        })
        .from(packagePayments)
        .where(eq(packagePayments.nasDeviceId, nasDeviceId));

    const repeatBuyers = db
        .select({ userId: packagePayments.userId })
        .from(packagePayments)
        .where(
            and(
                eq(packagePayments.nasDeviceId, nasDeviceId),
                eq(packagePayments.status, 'paid'),
            ),
        )
        .groupBy(packagePayments.userId)
        .having(sql`count(*) > 1`)
        .as('repeat_buyers');

    const [repeatStats] = await db
        .select({ repeat: count(repeatBuyers.userId) })
        .from(repeatBuyers);

    const [activationStats] = await db
        .select({
            total: count(activatedPackages.id),
            active: sql<number>`count(*) filter (where ${activatedPackages.activatedAt} <= now() and ${activatedPackages.expireAt} > now() and ${activatedPackages.deactivatedAt} is null)`,
        })
        .from(activatedPackages)
        .innerJoin(
            packagePayments,
            eq(activatedPackages.packagePaymentId, packagePayments.id),
        )
        .where(eq(packagePayments.nasDeviceId, nasDeviceId));

    const [sessionStats] = await db
        .select({
            total: count(radacct.radacctid),
            active: sql<number>`count(*) filter (where ${radacct.acctstoptime} is null)`,
        })
        .from(radacct)
        .where(
            nasIpAddresses.length > 0
                ? inArray(radacct.nasipaddress, nasIpAddresses)
                : sql`false`,
        );

    const recentPaymentsQuery = db
        .select({
            id: packagePayments.id,
            phoneNumber: packagePayments.phoneNumber,
            amount: packagePayments.amount,
            status: packagePayments.status,
            packageTitle: packages.title,
            packageCategory: packages.category,
            packageArchivedAt: packages.archivedAt,
            createdAt: packagePayments.createdAt,
        })
        .from(packagePayments)
        .innerJoin(packages, eq(packagePayments.packageId, packages.id))
        .where(eq(packagePayments.nasDeviceId, nasDeviceId))
        .orderBy(desc(packagePayments.createdAt), desc(packagePayments.id));
    const recentPayments = await (perPage === 'all'
        ? recentPaymentsQuery
        : recentPaymentsQuery
              .limit(perPage)
              .offset((page - 1) * perPage));

    return {
        packages: {
            total: Number(packageStats.total),
            active: Number(packageStats.active),
        },
        payments: {
            total: Number(paymentStats.total),
            pending: Number(paymentStats.pending),
            paid: Number(paymentStats.paid),
            failed: Number(paymentStats.failed),
            revenue: Number(paymentStats.revenue),
        },
        buyers: {
            unique: Number(paymentStats.uniqueBuyers),
            repeat: Number(repeatStats.repeat),
        },
        activations: {
            total: Number(activationStats.total),
            active: Number(activationStats.active),
        },
        sessions: {
            total: Number(sessionStats.total),
            active: Number(sessionStats.active),
        },
        recentPayments: {
            total: Number(paymentStats.total),
            page,
            perPage,
            payments: recentPayments,
        },
    };
}

// Best-effort NAS attribution for a purchase when the portal could not
// identify the device: the package's NAS links resolve it. Package links can
// only be created/updated by the admin owning every linked device
// (ownsAllNasDevices in routes/admin.ts), so a link set with a single owner
// attributes the payment to that admin's network unambiguously. Returns null
// when unlinked or when links ever span multiple owners.
async function resolvePackageNasDevice(
    packageId: string,
): Promise<string | null> {
    const links = await db
        .select({
            nasDeviceId: packageNasDevice.nasDeviceId,
            ownerId: nasDevice.ownerId,
        })
        .from(packageNasDevice)
        .innerJoin(nasDevice, eq(packageNasDevice.nasDeviceId, nasDevice.id))
        .where(eq(packageNasDevice.packageId, packageId));
    if (links.length === 0) return null;
    const owners = new Set(links.map((l) => l.ownerId));
    if (owners.size !== 1) return null;
    return links[0].nasDeviceId;
}

export async function createPayment(data: {
    userId: string;
    pkg: PackageRow;
    phoneNumber: string;
    loginRequestId?: string | null;
    // The NAS device the purchase happened through; tenant attribution for
    // admin-scoped views. Falls back to the package's NAS links when omitted.
    nasDeviceId?: string | null;
    tenantAdminId?: string | null;
    pppoeServiceAccountId?: string | null;
    expectedAmount?: number;
}) {
    const nasDeviceId =
        data.nasDeviceId ?? (await resolvePackageNasDevice(data.pkg.id));
    let tenantAdminId = data.tenantAdminId ?? null;
    if (!tenantAdminId && nasDeviceId) {
        const [device] = await db
            .select({ ownerId: nasDevice.ownerId })
            .from(nasDevice)
            .where(eq(nasDevice.id, nasDeviceId))
            .limit(1);
        tenantAdminId = device?.ownerId ?? null;
    }
    const values = {
        userId: data.userId,
        packageId: data.pkg.id,
        phoneNumber: data.phoneNumber,
        nasDeviceId,
        tenantAdminId,
        pppoeServiceAccountId: data.pppoeServiceAccountId ?? null,
    };

    // Free purchases are settled entirely inside the database. The completed
    // internal transaction keeps the same audit/metadata shape that RADIUS
    // activation consumes, without resolving or invoking a payment provider.
    return db.transaction(async (tx) => {
        if (!tenantAdminId || !nasDeviceId) throw new PackageEligibilityError();
        if (data.pkg.type === 'pppoe') {
            const [account] = data.pppoeServiceAccountId ? await tx.select({ id: pppoeServiceAccounts.id })
                .from(pppoeServiceAccounts)
                .where(and(
                    eq(pppoeServiceAccounts.id, data.pppoeServiceAccountId),
                    eq(pppoeServiceAccounts.customerUserId, data.userId),
                    eq(pppoeServiceAccounts.tenantAdminId, tenantAdminId),
                    eq(pppoeServiceAccounts.nasDeviceId, nasDeviceId),
                    eq(pppoeServiceAccounts.status, 'active'),
                )).limit(1).for('share') : [];
            if (!account) throw new PackageEligibilityError('Claim a PPPoE service account from your admin for this network before purchasing.');
        }
        // Serialize this customer's orders within the provider so concurrent
        // requests cannot consume the same limited offer more than once.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${tenantAdminId}:${data.userId}`}, 0))`);
        const [currentPackage] = await tx.select({ ...getTableColumns(packages) })
            .from(packages)
            .innerJoin(packageNasDevice, and(
                eq(packageNasDevice.packageId, packages.id),
                eq(packageNasDevice.nasDeviceId, nasDeviceId),
            ))
            .innerJoin(nasDevice, eq(nasDevice.id, packageNasDevice.nasDeviceId))
            .where(and(
                eq(packages.id, data.pkg.id),
                eq(packages.createdBy, tenantAdminId),
                eq(nasDevice.ownerId, tenantAdminId),
                eq(packages.type, data.pkg.type),
                eq(packages.isActive, true),
                isNull(packages.archivedAt),
            )).limit(1).for('share', { of: packages });
        if (!currentPackage || currentPackage.price !== data.pkg.price) {
            throw new PackageEligibilityError('This package changed. Reload the available packages and try again.');
        }
        const eligibility = await evaluatePackageEligibility(
            createPackageAudienceContext({ executor: tx, providerId: tenantAdminId, userId: data.userId, reservePending: true }),
            currentPackage,
        );
        if (!eligibility.eligible) throw new PackageEligibilityError();
        let connectionFee = 0;
        if (currentPackage.type === 'pppoe') {
            // Read pending orders before paid history: a callback can complete
            // between statements, and must not make an old fee quote billable.
            const [pending] = await tx.select({ id: packagePayments.id })
                .from(packagePayments)
                .innerJoin(packages, eq(packagePayments.packageId, packages.id))
                .leftJoin(transaction, eq(packagePayments.transaction, transaction.id))
                .where(and(
                    eq(packagePayments.userId, data.userId),
                    eq(packagePayments.tenantAdminId, tenantAdminId),
                    eq(packages.type, 'pppoe'),
                    eq(packagePayments.status, 'pending'),
                    or(
                        // An order abandoned before provider initiation cannot
                        // collect money and must not reserve the fee forever.
                        and(isNull(transaction.id), sql`${packagePayments.createdAt} > now() - interval '2 minutes'`),
                        eq(transaction.status, 'pending'),
                    ),
                )).limit(1);
            connectionFee = await getPppoeConnectionFee(tenantAdminId, data.userId, tx);
            if (connectionFee > 0 && pending) throw new PackageEligibilityError('Your first package payment is still pending. Wait for it to finish before buying another package.');
        }
        const amount = Number(currentPackage.price) + connectionFee;
        if ((data.expectedAmount !== undefined && data.expectedAmount !== amount)
            || (connectionFee > 0 && data.expectedAmount === undefined)) {
            throw new PackageEligibilityError('The package price changed. Reload the available packages and confirm the new total.');
        }
        const [payment] = await tx
            .insert(packagePayments)
            .values({ ...values, amount: String(amount) })
            .returning();
        if (amount !== 0) return payment;
        const internalReference = `free:${payment.id}`;
        const [internalTransaction] = await tx
            .insert(transaction)
            .values({
                userId: data.userId,
                type: 'income',
                amount: '0',
                provider: 'internal',
                status: 'completed',
                providerTransactionId: internalReference,
                providerReference: internalReference,
                description: `Free package purchase: ${data.pkg.title}`,
                metadata: {
                    packagePaymentId: payment.id,
                    packageId: data.pkg.id,
                    settlement: 'free_package',
                    ...(data.loginRequestId
                        ? { loginRequestId: data.loginRequestId }
                        : {}),
                },
            })
            .returning();
        const [paidPayment] = await tx
            .update(packagePayments)
            .set({ status: 'paid', transaction: internalTransaction.id })
            .where(
                and(
                    eq(packagePayments.id, payment.id),
                    eq(packagePayments.status, 'pending'),
                ),
            )
            .returning();
        if (!paidPayment) {
            throw new Error('Failed to settle free package payment');
        }
        await tx.insert(transactionLog).values({
            transactionId: internalTransaction.id,
            provider: 'internal',
            eventType: 'payment_completed_free_package',
            payload: {
                message: 'Free package order completed internally.',
                packagePaymentId: payment.id,
            },
        });
        return paidPayment;
    });
}

export async function getPaymentById(paymentId: string, userId: string) {
    const [payment] = await db
        .select()
        .from(packagePayments)
        .where(
            and(
                eq(packagePayments.id, paymentId),
                eq(packagePayments.userId, userId),
            ),
        )
        .limit(1);
    return payment;
}
export async function getPaymentByTransactionCode(transactionCode: string) {
    const [payment] = await db
        .select({
            ...getTableColumns(packagePayments),
        })
        .from(packagePayments)
        .innerJoin(transaction, eq(transaction.id, packagePayments.transaction))
        .where(eq(transaction.providerTransactionId, transactionCode));
    return payment;
}

export async function getUsersPaidPackages(userId: string) {
    const [payment] = await db
        .select()
        .from(packagePayments)
        .where(and(eq(packagePayments.userId, userId)))
        .orderBy(desc(packagePayments.createdAt));
    return payment;
}
