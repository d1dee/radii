CREATE TABLE "whatsapp_message_history" (
	"admin_id" text NOT NULL,
	"id" text NOT NULL,
	"batch_id" text NOT NULL,
	"phone" text NOT NULL,
	"status" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"started_at" bigint,
	"result" text,
	"priority" text,
	"reminder" jsonb,
	"preview" text,
	"sent_at" bigint,
	"ack" integer,
	"receipt_checked_at" bigint,
	CONSTRAINT "whatsapp_message_history_admin_id_id_pk" PRIMARY KEY("admin_id","id")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_message_history" ADD CONSTRAINT "whatsapp_message_history_admin_id_admin_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_message_history_admin_created_id_idx" ON "whatsapp_message_history" USING btree ("admin_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
--> statement-breakpoint
-- Backfill only the public projection, including valid legacy JSON strings.
-- No queue document, credentials, message identifiers or configuration hashes
-- are copied. Pre-priority short-lived jobs are conservatively redacted.
WITH documents AS (
    SELECT admin_id, CASE
        WHEN jsonb_typeof(state) = 'string' AND pg_input_is_valid(state #>> '{}', 'jsonb')
            THEN (state #>> '{}')::jsonb
        ELSE state END AS document
    FROM whatsapp_outbox
), jobs AS (
    SELECT admin_id, j
    FROM documents CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(document->'jobs') = 'array' THEN document->'jobs' ELSE '[]'::jsonb END
    ) AS entries(j)
), valid AS (
    SELECT * FROM jobs
    WHERE jsonb_typeof(j) = 'object'
        AND jsonb_typeof(j->'id') = 'string' AND length(j->>'id') > 0
        AND jsonb_typeof(j->'batchId') = 'string'
        AND jsonb_typeof(j->'phone') = 'string'
        AND j->>'status' IN ('queued', 'processing', 'accepted', 'failed', 'uncertain', 'cancelled')
        AND j->>'createdAt' ~ '^[0-9]{1,15}$'
        AND j->>'expiresAt' ~ '^[0-9]{1,15}$'
)
INSERT INTO whatsapp_message_history
    (admin_id, id, batch_id, phone, status, created_at, expires_at, started_at, result, priority, reminder, preview, sent_at, ack, receipt_checked_at)
SELECT admin_id, j->>'id', j->>'batchId', j->>'phone', j->>'status',
    (j->>'createdAt')::bigint, (j->>'expiresAt')::bigint,
    CASE WHEN j->>'startedAt' ~ '^[0-9]{1,15}$' THEN (j->>'startedAt')::bigint END,
    CASE WHEN jsonb_typeof(j->'result') = 'string' THEN j->>'result' END,
    CASE WHEN j->>'priority' IN ('normal', 'otp') THEN j->>'priority' END,
    CASE WHEN jsonb_typeof(j->'reminder') = 'object'
        AND jsonb_typeof(j->'reminder'->'activationId') = 'string'
        AND j->'reminder'->>'activatedAt' ~ '^[0-9]{1,15}$'
        AND j->'reminder'->>'expiresAt' ~ '^[0-9]{1,15}$'
        THEN jsonb_build_object('activationId', j->'reminder'->>'activationId',
            'activatedAt', (j->'reminder'->>'activatedAt')::bigint,
            'expiresAt', (j->'reminder'->>'expiresAt')::bigint) END,
    CASE WHEN j->>'priority' = 'otp' OR (
        coalesce(j->>'priority', '') = '' AND jsonb_typeof(j->'reminder') IS DISTINCT FROM 'object'
        AND (j->>'expiresAt')::bigint - (j->>'createdAt')::bigint < 86400000
    ) THEN NULL ELSE coalesce(
        CASE WHEN jsonb_typeof(j->'preview') = 'string' THEN nullif(j->>'preview', '') END,
        CASE WHEN jsonb_typeof(j->'text') = 'string' THEN nullif(j->>'text', '') END
    ) END,
    CASE WHEN j->>'sentAt' ~ '^[0-9]{1,15}$' THEN (j->>'sentAt')::bigint END,
    CASE WHEN pg_input_is_valid(j->>'ack', 'integer') THEN (j->>'ack')::integer END,
    CASE WHEN j->>'receiptCheckedAt' ~ '^[0-9]{1,15}$' THEN (j->>'receiptCheckedAt')::bigint END
FROM valid
ORDER BY (j->>'createdAt')::bigint DESC, j->>'id' DESC
ON CONFLICT (admin_id, id) DO NOTHING;
