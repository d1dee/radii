import { bigint, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import type { WhatsAppJob, WhatsAppOutboxState } from '../../lib/wahaOutbox';
import { adminUser } from './admin-auth-schema';

export const whatsappOutbox = pgTable('whatsapp_outbox', {
    sessionKey: text('session_key').primaryKey(),
    adminId: text('admin_id').notNull().references(() => adminUser.id, { onDelete: 'cascade' }),
    state: jsonb('state').$type<WhatsAppOutboxState>().notNull(),
});

export const whatsappMessageHistory = pgTable('whatsapp_message_history', {
    adminId: text('admin_id').notNull().references(() => adminUser.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    batchId: text('batch_id').notNull(),
    phone: text('phone').notNull(),
    status: text('status').$type<WhatsAppJob['status']>().notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    startedAt: bigint('started_at', { mode: 'number' }),
    result: text('result'),
    priority: text('priority').$type<WhatsAppJob['priority']>(),
    reminder: jsonb('reminder').$type<WhatsAppJob['reminder']>(),
    preview: text('preview'),
    sentAt: bigint('sent_at', { mode: 'number' }),
    ack: integer('ack'),
    receiptCheckedAt: bigint('receipt_checked_at', { mode: 'number' }),
}, (table) => [
    primaryKey({ columns: [table.adminId, table.id] }),
    index('whatsapp_message_history_admin_created_id_idx').on(table.adminId, table.createdAt.desc(), table.id.desc()),
    index('whatsapp_message_history_admin_batch_idx').on(table.adminId, table.batchId),
]);
