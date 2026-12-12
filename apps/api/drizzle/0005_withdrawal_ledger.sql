CREATE TABLE "withdrawal_ledger_cutover" (
    "id" integer PRIMARY KEY CHECK (id = 1),
    "created_at" timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO withdrawal_ledger_cutover (id) VALUES (1);
--> statement-breakpoint
CREATE TABLE "withdrawal_journals" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "key" text NOT NULL UNIQUE,
    "admin_id" text NOT NULL CHECK (length(admin_id) > 0),
    "withdrawal_id" uuid,
    "kind" text NOT NULL CHECK (length(kind) > 0),
    "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    "transaction_id" text NOT NULL DEFAULT pg_current_xact_id()::text,
    "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX withdrawal_journals_admin_idx ON withdrawal_journals(admin_id);
CREATE INDEX withdrawal_journals_withdrawal_idx ON withdrawal_journals(withdrawal_id);
CREATE UNIQUE INDEX withdrawal_collection_transaction_unique ON withdrawal_journals ((metadata->>'collectionTransactionId')) WHERE kind = 'collection';
CREATE UNIQUE INDEX withdrawal_collection_receipt_unique ON withdrawal_journals ((metadata->>'providerReceipt')) WHERE kind = 'collection';
--> statement-breakpoint
CREATE TABLE "withdrawal_ledger_lines" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "journal_id" uuid NOT NULL REFERENCES withdrawal_journals(id) ON DELETE RESTRICT,
    "position" integer NOT NULL CHECK (position >= 0),
    "account" text NOT NULL,
    "amount" bigint NOT NULL CONSTRAINT withdrawal_ledger_nonzero CHECK (amount <> 0)
);
CREATE UNIQUE INDEX withdrawal_ledger_line_position_unique ON withdrawal_ledger_lines(journal_id, position);
CREATE INDEX withdrawal_ledger_account_idx ON withdrawal_ledger_lines(account);
--> statement-breakpoint
CREATE TABLE "withdrawal_audit" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "admin_id" text NOT NULL CHECK (length(admin_id) > 0),
    "actor" text NOT NULL CHECK (length(actor) > 0),
    "action" text NOT NULL CHECK (length(action) > 0),
    "withdrawal_id" uuid,
    "data" jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
    "event_hash" text NOT NULL DEFAULT '',
    "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX withdrawal_audit_withdrawal_idx ON withdrawal_audit(withdrawal_id);
CREATE INDEX withdrawal_audit_admin_idx ON withdrawal_audit(admin_id);
CREATE TABLE "withdrawal_collection_sources" (
    "transaction_id" uuid PRIMARY KEY,
    "admin_id" text NOT NULL,
    "provider" text NOT NULL CHECK (provider = 'mpesa'),
    "funding_identity" jsonb NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE "withdrawal_ledger_funding" (
    "id" integer PRIMARY KEY CHECK (id = 1),
    "identity" jsonb NOT NULL CHECK (jsonb_typeof(identity) = 'object'),
    "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE FUNCTION withdrawal_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Financial records are append-only: % on %', TG_OP, TG_TABLE_NAME;
END;
$$;
CREATE TRIGGER withdrawal_journals_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_journals FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
CREATE TRIGGER withdrawal_lines_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_ledger_lines FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
CREATE TRIGGER withdrawal_audit_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_audit FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
CREATE TRIGGER withdrawal_sources_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_collection_sources FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
CREATE TRIGGER withdrawal_cutover_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_ledger_cutover FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
CREATE TRIGGER withdrawal_funding_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_ledger_funding FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
--> statement-breakpoint
CREATE FUNCTION withdrawal_journal_created() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.transaction_id := pg_current_xact_id()::text;
    INSERT INTO withdrawal_audit(admin_id,actor,action,withdrawal_id,data)
    VALUES (NEW.admin_id,'System','journal_posted',NEW.withdrawal_id,
        jsonb_build_object('journalId',NEW.id,'key',NEW.key,'kind',NEW.kind));
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_journal_created BEFORE INSERT ON withdrawal_journals FOR EACH ROW EXECUTE FUNCTION withdrawal_journal_created();
CREATE FUNCTION withdrawal_line_created() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE journal withdrawal_journals%ROWTYPE;
BEGIN
    SELECT * INTO STRICT journal FROM withdrawal_journals WHERE id = NEW.journal_id;
    IF journal.transaction_id <> pg_current_xact_id()::text THEN
        RAISE EXCEPTION 'Cannot append to a committed journal';
    END IF;
    IF NEW.account NOT IN ('cash:shared', 'revenue:withdrawal_fees', 'expense:provider_fees', 'accrued:provider_fees', 'equity:opening', 'payable:' || journal.admin_id, 'reserved:' || journal.admin_id) THEN
        RAISE EXCEPTION 'Invalid account or cross-admin ledger line';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_line_created BEFORE INSERT ON withdrawal_ledger_lines FOR EACH ROW EXECUTE FUNCTION withdrawal_line_created();
--> statement-breakpoint
CREATE FUNCTION withdrawal_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE line_count bigint; net numeric; source withdrawal_collection_sources%ROWTYPE; payment record; journal withdrawal_journals%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME = 'withdrawal_ledger_lines' THEN
        SELECT * INTO STRICT journal FROM withdrawal_journals WHERE id = NEW.journal_id;
    ELSE
        journal := NEW;
    END IF;
    SELECT count(*), coalesce(sum(amount), 0) INTO line_count, net FROM withdrawal_ledger_lines WHERE journal_id = journal.id;
    IF line_count < 2 OR net <> 0 THEN
        RAISE EXCEPTION 'Journal requires at least two balanced lines';
    END IF;
    IF journal.kind = 'collection' THEN
        SELECT * INTO source FROM withdrawal_collection_sources WHERE transaction_id::text = journal.metadata->>'collectionTransactionId';
        IF NOT FOUND OR source.admin_id <> journal.admin_id THEN RAISE EXCEPTION 'Unknown collection source'; END IF;
        IF NOT EXISTS (SELECT 1 FROM withdrawal_ledger_funding WHERE id = 1 AND identity = source.funding_identity) THEN RAISE EXCEPTION 'Collection funding identity does not match ledger'; END IF;
        SELECT status, amount, currency, provider, provider_transaction_id INTO STRICT payment FROM "transaction" WHERE id = source.transaction_id;
        IF payment.status <> 'completed' OR payment.currency <> 'KES' OR payment.provider <> source.provider OR payment.provider_transaction_id IS NULL OR
            payment.provider_transaction_id IS DISTINCT FROM journal.metadata->>'providerReceipt' OR payment.amount <= 0 THEN
            RAISE EXCEPTION 'Collection is not finalized with matching provider evidence';
        END IF;
        IF line_count <> 2 OR NOT EXISTS (SELECT 1 FROM withdrawal_ledger_lines WHERE journal_id = journal.id AND account = 'cash:shared' AND amount = payment.amount * 100) OR
            NOT EXISTS (SELECT 1 FROM withdrawal_ledger_lines WHERE journal_id = journal.id AND account = 'payable:' || journal.admin_id AND amount = -payment.amount * 100) THEN
            RAISE EXCEPTION 'Collection entries do not match payment amount';
        END IF;
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER withdrawal_journal_balanced AFTER INSERT ON withdrawal_journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION withdrawal_journal_balanced();
CREATE CONSTRAINT TRIGGER withdrawal_lines_balanced AFTER INSERT ON withdrawal_ledger_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION withdrawal_journal_balanced();
--> statement-breakpoint
CREATE FUNCTION withdrawal_audit_hash() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.event_hash := encode(sha256(convert_to(jsonb_build_object('id', NEW.id, 'adminId', NEW.admin_id, 'actor', NEW.actor, 'action', NEW.action,
        'withdrawalId', NEW.withdrawal_id, 'data', NEW.data, 'createdAt', NEW.created_at)::text, 'UTF8')), 'hex');
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_audit_hash BEFORE INSERT ON withdrawal_audit FOR EACH ROW EXECUTE FUNCTION withdrawal_audit_hash();
--> statement-breakpoint
CREATE FUNCTION withdrawal_capture_collection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.type = 'income' AND NEW.provider = 'mpesa' AND NEW.currency = 'KES' AND
        coalesce(NEW.metadata->>'tenantAdminId', '') <> '' AND
        NEW.metadata->'fundingIdentity'->>'environment' IN ('sandbox', 'production') AND
        coalesce(NEW.metadata->'fundingIdentity'->>'shortcode', '') <> '' AND coalesce(NEW.metadata->'fundingIdentity'->>'sourceAccountId', '') <> '' THEN
        INSERT INTO withdrawal_collection_sources (transaction_id, admin_id, provider, funding_identity) VALUES (NEW.id, NEW.metadata->>'tenantAdminId', NEW.provider, NEW.metadata->'fundingIdentity');
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_capture_collection AFTER INSERT ON "transaction" FOR EACH ROW EXECUTE FUNCTION withdrawal_capture_collection();
CREATE FUNCTION withdrawal_source_created() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF pg_trigger_depth() <> 2 THEN RAISE EXCEPTION 'Collection sources can only originate from new payments'; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_source_created BEFORE INSERT ON withdrawal_collection_sources FOR EACH ROW EXECUTE FUNCTION withdrawal_source_created();
--> statement-breakpoint
CREATE FUNCTION withdrawal_protect_credited_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.status, NEW.amount, NEW.currency, NEW.provider, NEW.provider_transaction_id) IS DISTINCT FROM
        (OLD.status, OLD.amount, OLD.currency, OLD.provider, OLD.provider_transaction_id) AND
        EXISTS (SELECT 1 FROM withdrawal_journals WHERE kind = 'collection' AND metadata->>'collectionTransactionId' = OLD.id::text) THEN
        RAISE EXCEPTION 'Credited collection requires an explicit compensating ledger entry, not payment mutation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER withdrawal_protect_credited_payment BEFORE UPDATE ON "transaction" FOR EACH ROW EXECUTE FUNCTION withdrawal_protect_credited_payment();
CREATE FUNCTION withdrawal_protect_deleted_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM withdrawal_journals WHERE kind='collection' AND metadata->>'collectionTransactionId'=OLD.id::text) THEN
        RAISE EXCEPTION 'Credited financial payment cannot be deleted; retain provider evidence';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER withdrawal_protect_deleted_payment BEFORE DELETE ON "transaction" FOR EACH ROW EXECUTE FUNCTION withdrawal_protect_deleted_payment();
