import { adminSettingsSchema, renderPppoeExpiryReminderTemplate, zPhoneNumber, type AdminSettings } from '@radii/shared';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../db';
import { activatedPackages as a, adminSetting, adminUser, nasDevice, packagePayments as payment, packages, pppoeExpiryReminders, pppoeExpiredReminders, pppoeServiceAccounts as account, user, userAdminTag, whatsappMessageHistory as history } from '../db/schema';
import { adminWhatsAppTextSchema } from './waha';
import type { WhatsAppJob } from './wahaOutbox';

type Executor = Pick<typeof db, 'select' | 'insert' | 'update'>;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Schedule = AdminSettings['messaging']['pppoeExpiryReminderSchedule'];
type ReminderKind = 'expiry' | 'expired';
export const REMINDER_BATCH_SIZE = 100;

export function isPppoeReminderDue(start: number, expiry: number, schedule: Schedule, now: number) {
    if (!schedule.enabled || !Number.isFinite(start) || !Number.isFinite(expiry) || start > now || expiry <= now || expiry <= start) return false;
    const lead = schedule.timingMode === 'percentage'
        ? (expiry - start) * schedule.remainingPercentage / 100
        : schedule.leadTimeHours * 3_600_000;
    // A missed tick may catch up anywhere in the configured pre-expiry window,
    // never after expiry. Short subscriptions can enter the hours window at activation.
    return expiry - now <= lead;
}

export function isPppoeExpiredReminderDue(start: number, expiry: number, schedule: AdminSettings['messaging']['pppoeExpiredReminderSchedule'], now: number) {
    if (!schedule.enabled || !Number.isFinite(start) || !Number.isFinite(expiry) || expiry <= start || expiry > now) return false;
    return true;
}

function isDue(start: number, expiry: number, settings: AdminSettings, now: number, kind: ReminderKind) {
    return kind === 'expired'
        ? isPppoeExpiredReminderDue(start, expiry, settings.messaging.pppoeExpiredReminderSchedule, now)
        : isPppoeReminderDue(start, expiry, settings.messaging.pppoeExpiryReminderSchedule, now);
}

function candidates(executor: Executor, now: number, activationId?: string, afterId?: string, unqueuedOnly = false, kind: ReminderKind = 'expiry') {
    const expired = kind === 'expired';
    const schedule = sql`${adminSetting.settings}->'messaging'->${expired ? 'pppoeExpiredReminderSchedule' : 'pppoeExpiryReminderSchedule'}`;
    const ledger = expired ? pppoeExpiredReminders : pppoeExpiryReminders;
    return executor.select({ activation: a, account, pkg: packages, settings: adminSetting.settings, customerName: userAdminTag.name, portalName: user.name })
        .from(a)
        .innerJoin(account, eq(a.pppoeServiceAccountId, account.id))
        .innerJoin(payment, and(eq(a.packagePaymentId, payment.id), eq(payment.pppoeServiceAccountId, account.id), eq(payment.tenantAdminId, account.tenantAdminId), eq(payment.userId, a.userId), eq(payment.packageId, a.packageId), eq(payment.status, 'paid')))
        .innerJoin(nasDevice, and(eq(account.nasDeviceId, nasDevice.id), eq(payment.nasDeviceId, nasDevice.id), eq(nasDevice.ownerId, account.tenantAdminId)))
        .innerJoin(adminUser, eq(adminUser.id, account.tenantAdminId))
        .innerJoin(adminSetting, eq(adminSetting.adminUserId, adminUser.id))
        .innerJoin(user, and(eq(a.userId, user.id), eq(account.customerUserId, user.id)))
        .innerJoin(packages, eq(a.packageId, packages.id))
        .leftJoin(userAdminTag, and(eq(userAdminTag.adminId, account.tenantAdminId), eq(userAdminTag.userId, user.id)))
        .where(and(
            activationId ? eq(a.id, activationId) : undefined,
            afterId ? gt(a.id, afterId) : undefined,
            // The initial batch must settle before its one final notice. A final
            // claim permanently closes the cycle, independently of history retention.
            unqueuedOnly ? expired ? sql`not exists (
                select 1 from ${pppoeExpiredReminders}
                left join ${history} on ${history.adminId} = ${pppoeExpiredReminders.adminId}
                    and ${history.batchId} = ${pppoeExpiredReminders.batchId}::text
                where ${pppoeExpiredReminders.activationId} = ${a.id}
                    and ${pppoeExpiredReminders.activatedAt} = ${a.activatedAt}
                    and ${pppoeExpiredReminders.expiresAt} = ${a.expireAt}
                    and (${pppoeExpiredReminders.finalBatchId} is not null or
                        ${history.status} in ('queued', 'processing') or
                        greatest(extract(epoch from ${pppoeExpiredReminders.createdAt}) * 1000,
                            ${history.createdAt}, ${history.startedAt}, ${history.sentAt}) +
                        coalesce(case when jsonb_typeof(${schedule}->'delayHours') = 'number'
                            then (${schedule}->>'delayHours')::numeric end, 24) * 3600000 > ${now})
            )` : sql`not exists (select 1 from ${ledger} where ${ledger.activationId} = ${a.id} and ${ledger.activatedAt} = ${a.activatedAt} and ${ledger.expiresAt} = ${a.expireAt})` : undefined,
            eq(account.status, 'active'), eq(packages.type, 'pppoe'), eq(packages.noExpiry, false),
            // Normal expiry uses markDeactivated:false; a deactivation timestamp
            // denotes cancellation and must not become a renewal solicitation.
            isNull(a.timeAllowanceSeconds), isNull(a.deactivatedAt),
            expired ? sql`${a.expireAt} <= ${new Date(now)}` : gt(a.expireAt, new Date(now)),
            expired ? sql`${a.expireAt} > ${a.activatedAt}` : undefined,
            sql`${a.activatedAt} <= ${new Date(now)}`,
            sql`coalesce(${adminUser.banned}, false) = false`, sql`coalesce(${user.banned}, false) = false`,
            sql`${schedule}->>'enabled' = 'true'`,
            // Settlement commits before provisioning. Any unfulfilled paid purchase
            // for this line blocks reminders, even if its order was created earlier.
            sql`not exists (select 1 from package_payments renewal
                join packages renewal_package on renewal_package.id = renewal.package_id
                where renewal.pppoe_service_account_id = ${account.id}
                and renewal.tenant_admin_id = ${account.tenantAdminId}
                and renewal.user_id = ${a.userId} and renewal.nas_device_id = ${account.nasDeviceId}
                and renewal.status = 'paid' and renewal_package.type = 'pppoe'
                and renewal.id <> ${a.packagePaymentId}
                and not exists (select 1 from activated_packages consumed
                    where consumed.package_payment_id = renewal.id))`,
            // Filter due windows in SQL so large numbers of future subscriptions
            // cannot delay a one-hour reminder until after its expiry. Guard
            // casts against malformed legacy JSON; schema validation still fails closed.
            expired ? undefined : sql`extract(epoch from (${a.expireAt} - ${new Date(now)}::timestamptz)) <=
                case when ${schedule}->>'timingMode' = 'percentage' then
                    extract(epoch from (${a.expireAt} - ${a.activatedAt})) *
                    coalesce(case when jsonb_typeof(${schedule}->'remainingPercentage') = 'number'
                        then (${schedule}->>'remainingPercentage')::numeric end, 10) / 100
                else coalesce(case when jsonb_typeof(${schedule}->'leadTimeHours') = 'number'
                        then (${schedule}->>'leadTimeHours')::numeric end, 24) * 3600 end`,
            // Match the current calendar activation, not an older overlapping purchase.
            expired ? sql`not exists (select 1 from activated_packages newer
                where newer.pppoe_service_account_id = ${account.id}
                and (newer.activated_at > ${a.activatedAt} or (newer.activated_at = ${a.activatedAt} and newer.id > ${a.id})))`
            : sql`not exists (select 1 from activated_packages newer join packages np on np.id = newer.package_id
                where newer.pppoe_service_account_id = ${account.id} and np.type = 'pppoe'
                and newer.deactivated_at is null and newer.expires_at > ${new Date(now)}
                and (newer.activated_at > ${a.activatedAt} or (newer.activated_at = ${a.activatedAt} and newer.id > ${a.id})))`,
            // Any remaining entitlement blocks a lapsed-account reminder, even an
            // older overlapping or time-bank purchase. Invalid rows fail closed.
            expired ? sql`not exists (select 1 from activated_packages entitled join packages ep on ep.id = entitled.package_id
                where entitled.pppoe_service_account_id = ${account.id} and entitled.deactivated_at is null
                and entitled.activated_at <= ${new Date(now)} and (entitled.expires_at > ${new Date(now)} or ep.no_expiry = true))` : undefined,
        )).orderBy(a.id).limit(REMINDER_BATCH_SIZE);
}

function reminderText(row: Awaited<ReturnType<typeof candidates>>[number], settings: AdminSettings, kind: ReminderKind) {
    const { timezone, timeFormat, currencyLabel } = settings.appearance;
    const expiry = row.activation.expireAt;
    const date = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric' }).format(expiry);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: timeFormat === '12h' }).format(expiry);
    return renderPppoeExpiryReminderTemplate(kind === 'expired' ? settings.messaging.pppoeExpiredReminderTemplate : settings.messaging.pppoeExpiryReminderTemplate, {
        customer_name: row.customerName?.trim() || row.account.customerName?.trim() || row.portalName?.trim() || 'Customer',
        account_label: row.account.label?.trim() || '',
        location: row.account.location?.trim() || '',
        username: row.account.username, package_name: row.pkg.title, expiry_date: date, expiry_time: time,
        amount: `${currencyLabel} ${new Intl.NumberFormat('en-KE', { maximumFractionDigits: 2 }).format(Number(row.pkg.price))}`,
        whatsapp_support: settings.contacts.adminWhatsapp || 'your service provider',
        tel_support: settings.contacts.adminTel || 'your service provider',
    });
}

export async function isPppoeReminderCurrent(executor: Executor, adminId: string, job: WhatsAppJob, now = Date.now()) {
    if (!job.reminder || job.expiresAt <= now || (job.reminder.kind !== undefined && job.reminder.kind !== 'expired')) return false;
    const kind = job.reminder.kind === 'expired' ? 'expired' : 'expiry';
    const [row] = await candidates(executor, now, job.reminder.activationId, undefined, false, kind);
    if (!row || !zPhoneNumber.safeParse(row.account.normalizedPhone).success || row.account.tenantAdminId !== adminId || row.activation.activatedAt.getTime() !== job.reminder.activatedAt || row.activation.expireAt.getTime() !== job.reminder.expiresAt || row.account.normalizedPhone.replace(/^\+/, '') !== job.phone) return false;
    const parsed = adminSettingsSchema.safeParse(row.settings);
    if (!parsed.success || !isDue(job.reminder.activatedAt, job.reminder.expiresAt, parsed.data, now, kind)) return false;
    if (kind === 'expired') {
        // Migration retains the first two legacy batches. Reject already queued
        // third/further notices even if their outbox/history survives deployment.
        const [claim] = await executor.select({ batchId: pppoeExpiredReminders.batchId, finalBatchId: pppoeExpiredReminders.finalBatchId })
            .from(pppoeExpiredReminders).where(and(
                eq(pppoeExpiredReminders.activationId, job.reminder.activationId),
                eq(pppoeExpiredReminders.activatedAt, new Date(job.reminder.activatedAt)),
                eq(pppoeExpiredReminders.expiresAt, new Date(job.reminder.expiresAt)),
                eq(pppoeExpiredReminders.adminId, adminId),
            ));
        return !!claim && (job.batchId === claim.batchId || job.batchId === claim.finalBatchId);
    }
    return true;
}

export function createPppoeExpiryReminderScheduler(database: typeof db, options: {
    enqueue: (tx: Transaction, adminId: string, input: { phones: string[]; text: string; requestId: string }, reminder: NonNullable<WhatsAppJob['reminder']>) => Promise<unknown>;
    now?: () => number;
}) {
    const now = options.now ?? Date.now;
    const cursors: Partial<Record<ReminderKind, string>> = {};
    let expiredFirst = false;
    return {
        async tick() {
            let queued = 0; let failed = 0; let scanned = 0;
            const kinds: ReminderKind[] = expiredFirst ? ['expired', 'expiry'] : ['expiry', 'expired'];
            expiredFirst = !expiredFirst;
            for (const kind of kinds) {
                const rows = await candidates(database, now(), undefined, cursors[kind], true, kind);
                cursors[kind] = rows.length === REMINDER_BATCH_SIZE ? rows.at(-1)!.activation.id : undefined;
                scanned += rows.length;
                for (const candidate of rows) {
                    try {
                        queued += await database.transaction(async (tx) => {
                            // Serialize the cycle with activation edits, then re-read status,
                            // tenant settings and current subscription immediately before enqueue.
                            await tx.select({ id: a.id }).from(a).where(eq(a.id, candidate.activation.id)).for('update');
                            // Recheck the last batch after obtaining the cycle lock: another
                            // worker may have queued this cycle while discovery was running.
                            const [row] = await candidates(tx, now(), candidate.activation.id, undefined, true, kind);
                            if (!row) return 0;
                            const parsed = adminSettingsSchema.safeParse(row.settings);
                            if (!parsed.success || !isDue(row.activation.activatedAt.getTime(), row.activation.expireAt.getTime(), parsed.data, now(), kind)) return 0;
                            const text = reminderText(row, parsed.data, kind);
                            if (!zPhoneNumber.safeParse(row.account.normalizedPhone).success || !adminWhatsAppTextSchema.safeParse({ phone: row.account.normalizedPhone, text }).success) return 0;
                            const requestId = randomUUID();
                            const values = {
                                activationId: row.activation.id, activatedAt: row.activation.activatedAt, expiresAt: row.activation.expireAt,
                                adminId: row.account.tenantAdminId, batchId: requestId, createdAt: new Date(now()),
                            };
                            // Keep the initial batch and anchor forever; a final claim is
                            // irrevocable once its queue write commits, even if sending fails.
                            const [claim] = kind === 'expired'
                                ? await tx.insert(pppoeExpiredReminders).values(values).onConflictDoUpdate({
                                    target: [pppoeExpiredReminders.activationId, pppoeExpiredReminders.activatedAt, pppoeExpiredReminders.expiresAt],
                                    set: { finalBatchId: requestId },
                                    setWhere: isNull(pppoeExpiredReminders.finalBatchId),
                                }).returning({ id: pppoeExpiredReminders.activationId })
                                : await tx.insert(pppoeExpiryReminders).values(values).onConflictDoNothing().returning({ id: pppoeExpiryReminders.activationId });
                            if (!claim) return 0;
                            // The ledger and durable queue commit together. Queue-full,
                            // unconfigured transport or database errors roll back the claim.
                            await options.enqueue(tx, row.account.tenantAdminId, { phones: [row.account.normalizedPhone], text, requestId }, {
                                ...(kind === 'expired' ? { kind } : {}),
                                activationId: row.activation.id, activatedAt: row.activation.activatedAt.getTime(), expiresAt: row.activation.expireAt.getTime(),
                            });
                            return 1;
                        });
                    } catch { failed++; }
                }
            }
            return { scanned, queued, failed };
        },
    };
}
