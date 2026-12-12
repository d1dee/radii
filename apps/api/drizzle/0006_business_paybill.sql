CREATE TABLE withdrawal_destination (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), admin_id text NOT NULL,
 label text NOT NULL, paybill text NOT NULL CHECK (paybill ~ '^[0-9]{5,7}$'),
 account_reference text NOT NULL CHECK (length(account_reference) BETWEEN 1 AND 13),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX withdrawal_destination_admin_idx ON withdrawal_destination(admin_id);
CREATE TABLE withdrawal (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), admin_id text NOT NULL, requested_by text NOT NULL,
 idempotency_key text NOT NULL, request_hash text NOT NULL,
 destination_id uuid NOT NULL REFERENCES withdrawal_destination(id), destination jsonb NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor > 0 AND amount_minor % 100 = 0),
 fee_minor bigint NOT NULL CHECK(fee_minor >= 0), policy jsonb NOT NULL,
 source_fingerprint text NOT NULL, source jsonb NOT NULL, schedule_id uuid,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX withdrawal_admin_idempotency_idx ON withdrawal(admin_id,idempotency_key);
CREATE INDEX withdrawal_admin_created_idx ON withdrawal(admin_id,created_at);
CREATE TABLE withdrawal_state (
 withdrawal_id uuid PRIMARY KEY REFERENCES withdrawal(id),
 status text NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','dispatching','accepted','uncertain','paid','failed')),
 conversation_id text, originator_conversation_id text, receipt text,
 completed_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX withdrawal_receipt_idx ON withdrawal_state(receipt);
CREATE INDEX withdrawal_pending_idx ON withdrawal_state(status);
CREATE TABLE withdrawal_attempt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), withdrawal_id uuid NOT NULL REFERENCES withdrawal(id),
 kind text NOT NULL CHECK(kind IN ('payment','status')), callback_token_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX withdrawal_attempt_intent_idx ON withdrawal_attempt(withdrawal_id);
CREATE UNIQUE INDEX withdrawal_single_payment_attempt_idx ON withdrawal_attempt(withdrawal_id) WHERE kind='payment';
CREATE TABLE withdrawal_schedule (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), admin_id text NOT NULL,
 destination_id uuid NOT NULL REFERENCES withdrawal_destination(id), enabled boolean NOT NULL,
 frequency text NOT NULL CHECK(frequency IN ('daily','weekly','monthly')), time text NOT NULL CHECK(time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
 weekday integer NOT NULL CHECK(weekday BETWEEN 0 AND 6), month_day integer NOT NULL CHECK(month_day BETWEEN 1 AND 31),
 mode text NOT NULL CHECK(mode IN ('sweep','percentage')), percentage_bps integer NOT NULL CHECK(percentage_bps BETWEEN 1 AND 10000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE withdrawal_schedule_control (
 admin_id text PRIMARY KEY, schedule_id uuid NOT NULL REFERENCES withdrawal_schedule(id), next_run_at timestamptz NOT NULL
);
CREATE TABLE withdrawal_occurrence (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), schedule_id uuid NOT NULL REFERENCES withdrawal_schedule(id),
 due_at timestamptz NOT NULL, withdrawal_id uuid REFERENCES withdrawal(id), reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX withdrawal_occurrence_unique_idx ON withdrawal_occurrence(schedule_id,due_at);
CREATE TABLE withdrawal_archive (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL,
 object_key text NOT NULL, version_id text NOT NULL, sha256 text NOT NULL,
 retain_until timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX withdrawal_archive_event_idx ON withdrawal_archive(event_id);
-- Operational projections may change; original instructions, attempts, versions,
-- occurrence decisions and external evidence receipts cannot be rewritten.
CREATE FUNCTION withdrawal_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Withdrawal evidence is append-only'; END $$;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['withdrawal_destination','withdrawal','withdrawal_attempt','withdrawal_schedule','withdrawal_occurrence','withdrawal_archive'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION withdrawal_reject_mutation()',name);
  EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_reject_mutation()',name);
 END LOOP;
END $$;
