ALTER TABLE "pppoe_expired_reminder" ADD COLUMN "final_batch_id" uuid;
--> statement-breakpoint
-- Adopt the first two distinct notices from the former recurring scheduler.
-- Cancelled, failed and uncertain jobs still consumed a notice; tenant, kind
-- and exact cycle matching keep pre-expiry/foreign history out of this cap.
WITH history_batches AS (
    SELECT r.activation_id, r.activated_at, r.expires_at, h.batch_id,
        min(h.created_at) AS created_at, min(h.id) AS first_id
    FROM "pppoe_expired_reminder" r
    JOIN "whatsapp_message_history" h ON h.admin_id = r.admin_id
        AND h.reminder->>'kind' = 'expired'
        AND h.reminder->>'activationId' = r.activation_id::text
        AND h.reminder->>'activatedAt' = (extract(epoch FROM r.activated_at) * 1000)::bigint::text
        AND h.reminder->>'expiresAt' = (extract(epoch FROM r.expires_at) * 1000)::bigint::text
    WHERE pg_input_is_valid(h.batch_id, 'uuid')
    GROUP BY r.activation_id, r.activated_at, r.expires_at, h.batch_id
), ranked AS (
    SELECT *, row_number() OVER (
        PARTITION BY activation_id, activated_at, expires_at
        ORDER BY created_at, first_id, batch_id
    ) AS notice_number FROM history_batches
), adopted AS (
    SELECT activation_id, activated_at, expires_at,
        max(batch_id) FILTER (WHERE notice_number = 1) AS initial_batch_id,
        max(created_at) FILTER (WHERE notice_number = 1) AS initial_created_at,
        max(batch_id) FILTER (WHERE notice_number = 2) AS final_batch_id
    FROM ranked GROUP BY activation_id, activated_at, expires_at
)
UPDATE "pppoe_expired_reminder" r SET
    batch_id = adopted.initial_batch_id::uuid,
    created_at = least(r.created_at, to_timestamp(adopted.initial_created_at / 1000.0)),
    final_batch_id = adopted.final_batch_id::uuid
FROM adopted WHERE r.activation_id = adopted.activation_id
    AND r.activated_at = adopted.activated_at AND r.expires_at = adopted.expires_at;
