import { sql } from 'drizzle-orm';
import {
    index,
    pgTable,
    text,
    timestamp,
    uniqueIndex,
    uuid,
} from 'drizzle-orm/pg-core';
import { user } from './auth-schema';
import { nasDevice } from './integrations';

// Routing a request is not a service-account association or authorization.
export const pppoeSignupRequests = pgTable(
    'pppoe_signup_request',
    {
        id: uuid('id').defaultRandom().primaryKey(),
        customerUserId: text('customer_user_id')
            .notNull()
            .references(() => user.id, { onDelete: 'cascade' }),
        nasDeviceId: uuid('nas_device_id').references(() => nasDevice.id, {
            onDelete: 'cascade',
        }),
        requestedPhone: text('requested_phone'),
        requestedAdminId: text('requested_admin_id'),
        status: text('status', { enum: ['pending', 'provisioned'] })
            .notNull()
            .default('pending'),
        createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
            .notNull()
            .defaultNow(),
        provisionedAt: timestamp('provisioned_at', {
            withTimezone: true,
            mode: 'date',
        }),
    },
    (table) => [
        uniqueIndex('pppoe_signup_request_customer_nas_key').on(
            table.customerUserId,
            table.nasDeviceId,
        ),
        uniqueIndex('pppoe_signup_request_unrouted_customer_key')
            .on(table.customerUserId)
            .where(sql`${table.nasDeviceId} IS NULL`),
        index('pppoe_signup_request_pending_nas_idx')
            .on(table.nasDeviceId)
            .where(sql`${table.status} = 'pending'`),
    ],
);
