-- Recovery copy of 0005: preserve its legacy/absent branches, but verify an
-- already-renamed domain instead of replaying CREATEs over accounting data.
DO $affiliate_domain$
DECLARE
    legacy_count integer;
    affiliate_count integer;
    shared_count integer;
    item record;
    expected_table oid;
    actual_table oid;
    mismatch text;
BEGIN
    SELECT count(*) INTO legacy_count FROM pg_tables WHERE schemaname = 'public'
        AND tablename = ANY (ARRAY['agent_account','agent_membership','agent_payout_profile',
            'agent_portal_audit','agent_session','agent_user','agent_verification','commission_agent']);
    SELECT count(*) INTO affiliate_count FROM pg_tables WHERE schemaname = 'public'
        AND tablename = ANY (ARRAY['affiliate_account','affiliate_membership','affiliate_payout_profile',
            'affiliate_portal_audit','affiliate_session','affiliate_user','affiliate_verification','commission_affiliate']);
    SELECT count(*) INTO shared_count FROM pg_tables WHERE schemaname = 'public'
        AND tablename = ANY (ARRAY['confirmed_collection','commission_agreement','commission_journal',
            'commission_withdrawal','commission_withdrawal_intent','commission_withdrawal_event']);

    IF legacy_count = 8 AND affiliate_count = 0 AND shared_count = 6 THEN
        FOR item IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
            AND tablename = ANY (ARRAY['agent_account','agent_membership','agent_payout_profile',
                'agent_portal_audit','agent_session','agent_user','agent_verification','commission_agent'])
        LOOP
            EXECUTE format('ALTER TABLE public.%I RENAME TO %I', item.tablename, replace(item.tablename, 'agent', 'affiliate'));
        END LOOP;

        ALTER TABLE public.affiliate_membership RENAME COLUMN agent_id TO affiliate_id;
        ALTER TABLE public.commission_agreement RENAME COLUMN agent_id TO affiliate_id;
        ALTER TABLE public.commission_journal RENAME COLUMN agent_id TO affiliate_id;
        ALTER TABLE public.commission_withdrawal RENAME COLUMN agent_id TO affiliate_id;
        ALTER TABLE public.commission_withdrawal_intent RENAME COLUMN agent_id TO affiliate_id;
        ALTER TABLE public.commission_withdrawal_event RENAME COLUMN actor_agent_user_id TO actor_affiliate_user_id;

        -- PostgreSQL keeps constraint/index names when tables/columns rename.
        -- Renaming constraints also renames their backing unique/primary indexes.
        FOR item IN
            SELECT t.relname AS table_name, c.conname FROM pg_constraint c
            JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE n.nspname = 'public' AND position('agent' in c.conname) > 0
                AND t.relname = ANY (ARRAY['affiliate_account','affiliate_membership','affiliate_payout_profile',
                    'affiliate_portal_audit','affiliate_session','affiliate_user','affiliate_verification','commission_affiliate',
                    'commission_agreement','commission_journal','commission_withdrawal','commission_withdrawal_intent','commission_withdrawal_event'])
        LOOP
            EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I', item.table_name, item.conname, replace(item.conname, 'agent', 'affiliate'));
        END LOOP;
        FOR item IN SELECT indexname FROM pg_indexes WHERE schemaname = 'public'
            AND position('agent' in indexname) > 0
            AND tablename = ANY (ARRAY['affiliate_account','affiliate_membership','affiliate_payout_profile',
                'affiliate_portal_audit','affiliate_session','affiliate_user','affiliate_verification','commission_affiliate',
                'commission_agreement','commission_journal','commission_withdrawal','commission_withdrawal_intent','commission_withdrawal_event'])
        LOOP
            EXECUTE format('ALTER INDEX public.%I RENAME TO %I', item.indexname, replace(item.indexname, 'agent', 'affiliate'));
        END LOOP;

        ALTER TABLE public.commission_withdrawal_event DROP CONSTRAINT commission_withdrawal_actor_check;
        ALTER TABLE public.commission_withdrawal_intent DROP CONSTRAINT commission_withdrawal_intent_actor_check;
        UPDATE public.commission_withdrawal_event SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';
        UPDATE public.commission_withdrawal_intent SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';
        UPDATE public.affiliate_portal_audit SET actor_type = 'AFFILIATE' WHERE actor_type = 'AGENT';
        ALTER TABLE public.commission_withdrawal_event ADD CONSTRAINT commission_withdrawal_actor_check CHECK
            ((actor_type = 'ADMIN' AND actor_admin_id IS NOT NULL AND actor_affiliate_user_id IS NULL)
            OR (actor_type = 'AFFILIATE' AND actor_admin_id IS NULL AND actor_affiliate_user_id IS NOT NULL));
        ALTER TABLE public.commission_withdrawal_intent ADD CONSTRAINT commission_withdrawal_intent_actor_check CHECK
            (actor_type IN ('ADMIN','AFFILIATE') AND (actor_type <> 'ADMIN' OR actor_user_id = tenant_admin_id));
        -- Historical JSON snapshots are audit evidence and remain verbatim.
    ELSIF legacy_count = 0 AND affiliate_count = 8 AND shared_count = 6 THEN
        -- These definitions are the 0005 SQL/snapshot baseline, not the current
        -- application schema. PostgreSQL parses defaults/checks on empty temp
        -- tables so catalog comparisons do not depend on hand-normalized SQL.
        -- Only expected columns/constraints/indexes are required: newer feature
        -- columns and additional constraints/indexes are deliberately permitted.
        FOR item IN SELECT * FROM (VALUES
            ('affiliate_account', $definition$
                id text PRIMARY KEY NOT NULL, user_id text NOT NULL,
                account_id text NOT NULL, provider_id text NOT NULL, password text,
                access_token text, refresh_token text, id_token text, scope text,
                access_token_expires_at timestamptz, refresh_token_expires_at timestamptz,
                created_at timestamptz DEFAULT now() NOT NULL,
                updated_at timestamptz DEFAULT now() NOT NULL
            $definition$),
            ('affiliate_membership', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
                affiliate_id uuid NOT NULL, tenant_admin_id text NOT NULL, user_id text NOT NULL,
                status text DEFAULT 'active' NOT NULL,
                created_at timestamptz DEFAULT now() NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL,
                CONSTRAINT affiliate_membership_affiliate_id_unique UNIQUE (affiliate_id),
                CONSTRAINT affiliate_membership_status_check CHECK (status IN ('active','revoked'))
            $definition$),
            ('affiliate_payout_profile', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, membership_id uuid NOT NULL,
                method text NOT NULL, account_name text NOT NULL, destination text NOT NULL,
                verified_at timestamptz, verified_by text, verification_evidence text,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT affiliate_payout_method_check CHECK (method IN ('mpesa','bank'))
            $definition$),
            ('affiliate_portal_audit', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, membership_id uuid NOT NULL,
                actor_type text NOT NULL, actor_id text NOT NULL, action text NOT NULL, details jsonb NOT NULL,
                created_at timestamptz DEFAULT now() NOT NULL
            $definition$),
            ('affiliate_session', $definition$
                id text PRIMARY KEY NOT NULL, user_id text NOT NULL, token text NOT NULL,
                expires_at timestamptz NOT NULL, ip_address text, user_agent text,
                created_at timestamptz DEFAULT now() NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL,
                CONSTRAINT affiliate_session_token_unique UNIQUE (token)
            $definition$),
            ('affiliate_user', $definition$
                id text PRIMARY KEY NOT NULL, name text NOT NULL, email text NOT NULL,
                email_verified boolean DEFAULT false NOT NULL, image text,
                created_at timestamptz DEFAULT now() NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL,
                CONSTRAINT affiliate_user_email_unique UNIQUE (email)
            $definition$),
            ('affiliate_verification', $definition$
                id text PRIMARY KEY NOT NULL, identifier text NOT NULL, value text NOT NULL,
                expires_at timestamptz NOT NULL, created_at timestamptz DEFAULT now() NOT NULL,
                updated_at timestamptz DEFAULT now() NOT NULL
            $definition$),
            ('confirmed_collection', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, transaction_id uuid NOT NULL,
                package_payment_id uuid NOT NULL, customer_user_id text NOT NULL, tenant_admin_id text,
                nas_device_id uuid, pppoe_service_account_id uuid, package_id uuid NOT NULL,
                amount numeric(10,2) NOT NULL, currency text NOT NULL, provider text NOT NULL,
                provider_reference text, provider_transaction_id text, source text NOT NULL,
                confirmation_source text NOT NULL, recorded_at timestamptz DEFAULT now() NOT NULL,
                CONSTRAINT confirmed_collection_transaction_id_unique UNIQUE (transaction_id)
            $definition$),
            ('commission_affiliate', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, tenant_admin_id text NOT NULL,
                name text NOT NULL, phone text, notes text, status text DEFAULT 'active' NOT NULL,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT commission_affiliate_status_check CHECK (status IN ('active','archived'))
            $definition$),
            ('commission_agreement', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, tenant_admin_id text NOT NULL,
                affiliate_id uuid NOT NULL, actor_admin_id text NOT NULL, scope_type text NOT NULL,
                scope_id uuid NOT NULL, rate_bps integer NOT NULL, basis text NOT NULL,
                effective_from timestamptz NOT NULL, created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT commission_agreement_scope_time_key UNIQUE (tenant_admin_id,scope_type,scope_id,effective_from),
                CONSTRAINT commission_agreement_rate_check CHECK (rate_bps BETWEEN 0 AND 10000),
                CONSTRAINT commission_agreement_basis_check CHECK (basis = 'confirmed_collection_gross'),
                CONSTRAINT commission_agreement_scope_check CHECK (scope_type IN ('nas','service_account'))
            $definition$),
            ('commission_journal', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, tenant_admin_id text NOT NULL,
                affiliate_id uuid NOT NULL, currency text NOT NULL, kind text NOT NULL,
                amount numeric(20,2) NOT NULL, debit_account text NOT NULL, credit_account text NOT NULL,
                collection_id uuid, withdrawal_id uuid, snapshot jsonb NOT NULL,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT commission_journal_collection_id_unique UNIQUE (collection_id),
                CONSTRAINT commission_journal_withdrawal_kind_key UNIQUE (withdrawal_id,kind),
                CONSTRAINT commission_journal_amount_check CHECK (amount >= 0),
                CONSTRAINT commission_journal_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
                CONSTRAINT commission_journal_accounts_check CHECK (
                    (kind = 'accrual' AND debit_account = 'commission_expense' AND credit_account = 'available' AND collection_id IS NOT NULL AND withdrawal_id IS NULL) OR
                    (kind = 'reserve' AND debit_account = 'available' AND credit_account = 'reserved' AND withdrawal_id IS NOT NULL AND collection_id IS NULL) OR
                    (kind = 'release' AND debit_account = 'reserved' AND credit_account = 'available' AND withdrawal_id IS NOT NULL AND collection_id IS NULL) OR
                    (kind = 'paid' AND debit_account = 'reserved' AND credit_account = 'external_payment' AND withdrawal_id IS NOT NULL AND collection_id IS NULL))
            $definition$),
            ('commission_withdrawal_event', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, withdrawal_id uuid NOT NULL,
                status text NOT NULL, actor_admin_id text, actor_type text DEFAULT 'ADMIN' NOT NULL,
                actor_affiliate_user_id text, reason text, reference text, evidence text,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT commission_withdrawal_event_status_key UNIQUE (withdrawal_id,status),
                CONSTRAINT commission_withdrawal_actor_check CHECK (
                    (actor_type = 'ADMIN' AND actor_admin_id IS NOT NULL AND actor_affiliate_user_id IS NULL) OR
                    (actor_type = 'AFFILIATE' AND actor_admin_id IS NULL AND actor_affiliate_user_id IS NOT NULL))
            $definition$),
            ('commission_withdrawal_intent', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, sequence bigserial NOT NULL,
                tenant_admin_id text NOT NULL, affiliate_id uuid NOT NULL, actor_type text NOT NULL,
                actor_user_id text NOT NULL, amount numeric(20,2) NOT NULL, currency text NOT NULL,
                note text, payout_snapshot jsonb, withdrawal_id uuid, resolution text,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL,
                CONSTRAINT commission_withdrawal_intent_withdrawal_id_unique UNIQUE (withdrawal_id),
                CONSTRAINT commission_withdrawal_intent_amount_check CHECK (amount > 0),
                CONSTRAINT commission_withdrawal_intent_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
                CONSTRAINT commission_withdrawal_intent_actor_check CHECK (actor_type IN ('ADMIN','AFFILIATE') AND (actor_type <> 'ADMIN' OR actor_user_id = tenant_admin_id)),
                CONSTRAINT commission_withdrawal_intent_resolution_check CHECK (resolution IS NULL OR (resolution = 'acknowledged' AND withdrawal_id IS NOT NULL) OR (resolution = 'cancelled' AND withdrawal_id IS NULL))
            $definition$),
            ('commission_withdrawal', $definition$
                id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, tenant_admin_id text NOT NULL,
                affiliate_id uuid NOT NULL, idempotency_key uuid NOT NULL, amount numeric(20,2) NOT NULL,
                currency text NOT NULL, note text, status text DEFAULT 'reserved' NOT NULL,
                reference text, evidence text, payout_snapshot jsonb,
                created_at timestamptz DEFAULT clock_timestamp() NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL,
                CONSTRAINT commission_withdrawal_idempotency_key UNIQUE (tenant_admin_id,idempotency_key),
                CONSTRAINT commission_withdrawal_amount_check CHECK (amount > 0),
                CONSTRAINT commission_withdrawal_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
                CONSTRAINT commission_withdrawal_status_check CHECK (status IN ('reserved','approved','rejected','paid')),
                CONSTRAINT commission_withdrawal_paid_evidence_check CHECK (status <> 'paid' OR (length(trim(reference)) > 0 AND length(trim(evidence)) > 0 AND reference IS NOT NULL AND evidence IS NOT NULL))
            $definition$)
        ) AS definitions(table_name, definition)
        LOOP
            -- Pin each public table against concurrent ALTERs until transaction end.
            EXECUTE format('LOCK TABLE public.%I IN ACCESS SHARE MODE', item.table_name);
            actual_table := format('public.%I', item.table_name)::regclass;
            EXECUTE format('CREATE TEMP TABLE %I (%s) ON COMMIT DROP', item.table_name, item.definition);
            expected_table := format('pg_temp.%I', item.table_name)::regclass;

            SELECT e.attname INTO mismatch
            FROM pg_attribute e
            LEFT JOIN pg_attribute a ON a.attrelid = actual_table AND a.attname = e.attname
                AND a.attnum > 0 AND NOT a.attisdropped
            LEFT JOIN pg_attrdef ed ON ed.adrelid = e.attrelid AND ed.adnum = e.attnum
            LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
            WHERE e.attrelid = expected_table AND e.attnum > 0 AND NOT e.attisdropped
                AND (a.attname IS NULL OR a.atttypid <> e.atttypid OR a.atttypmod <> e.atttypmod
                    OR a.attnotnull <> e.attnotnull OR a.attcollation <> e.attcollation
                    OR a.attidentity <> e.attidentity OR a.attgenerated <> e.attgenerated
                    OR CASE WHEN item.table_name = 'commission_withdrawal_intent' AND e.attname = 'sequence'
                        THEN pg_get_serial_sequence(format('public.%I', item.table_name), 'sequence') IS NULL
                            OR pg_get_expr(ad.adbin, ad.adrelid) IS DISTINCT FROM format('nextval(%L::regclass)',
                                pg_get_serial_sequence(format('public.%I', item.table_name), 'sequence')::regclass::text)
                        ELSE pg_get_expr(ad.adbin, ad.adrelid) IS DISTINCT FROM pg_get_expr(ed.adbin, ed.adrelid)
                        END)
            LIMIT 1;
            IF mismatch IS NOT NULL THEN
                RAISE EXCEPTION 'Affiliate recovery: public.%.% differs from the 0005 column/type/nullability/default baseline. Reconcile explicitly before retrying.', item.table_name, mismatch;
            END IF;

            IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = actual_table AND NOT attisdropped
                AND attname IN ('agent_id', 'actor_agent_user_id')) THEN
                RAISE EXCEPTION 'Affiliate recovery: public.% still contains legacy agent columns.', item.table_name;
            END IF;

            SELECT e.conname INTO mismatch
            FROM pg_constraint e
            LEFT JOIN pg_constraint a ON a.conrelid = actual_table AND a.conname = e.conname
            LEFT JOIN pg_index ai ON ai.indexrelid = a.conindid
            WHERE e.conrelid = expected_table
                AND (a.oid IS NULL OR a.contype <> e.contype OR NOT a.convalidated
                    OR a.condeferrable <> e.condeferrable OR a.condeferred <> e.condeferred
                    OR a.connoinherit <> e.connoinherit
                    -- 0006 immediately follows and repairs the two actor checks.
                    OR CASE WHEN e.conname IN ('commission_withdrawal_actor_check', 'commission_withdrawal_intent_actor_check')
                        THEN replace(pg_get_constraintdef(a.oid), '''AGENT''', '''AFFILIATE''') <> pg_get_constraintdef(e.oid)
                        ELSE pg_get_constraintdef(a.oid) <> pg_get_constraintdef(e.oid) END
                    OR (e.contype IN ('p','u') AND (NOT ai.indisvalid OR NOT ai.indisready
                        OR NOT ai.indisunique OR ai.indpred IS NOT NULL OR ai.indexprs IS NOT NULL)))
            LIMIT 1;
            IF mismatch IS NOT NULL THEN
                RAISE EXCEPTION 'Affiliate recovery: public.% constraint % differs from the 0005 baseline.', item.table_name, mismatch;
            END IF;
            EXECUTE format('DROP TABLE pg_temp.%I', item.table_name);
        END LOOP;

        FOR item IN SELECT * FROM (VALUES
            ('affiliate_account','user_id','affiliate_user','cascade'),
            ('affiliate_membership','affiliate_id','commission_affiliate','restrict'),
            ('affiliate_membership','tenant_admin_id','admin_user','restrict'),
            ('affiliate_membership','user_id','affiliate_user','restrict'),
            ('affiliate_payout_profile','membership_id','affiliate_membership','restrict'),
            ('affiliate_portal_audit','membership_id','affiliate_membership','restrict'),
            ('affiliate_session','user_id','affiliate_user','cascade'),
            ('commission_affiliate','tenant_admin_id','admin_user','restrict'),
            ('commission_agreement','tenant_admin_id','admin_user','restrict'),
            ('commission_agreement','affiliate_id','commission_affiliate','restrict'),
            ('commission_journal','tenant_admin_id','admin_user','restrict'),
            ('commission_journal','affiliate_id','commission_affiliate','restrict'),
            ('commission_journal','withdrawal_id','commission_withdrawal','restrict'),
            ('commission_withdrawal_event','withdrawal_id','commission_withdrawal','restrict'),
            ('commission_withdrawal_intent','tenant_admin_id','admin_user','restrict'),
            ('commission_withdrawal_intent','affiliate_id','commission_affiliate','restrict'),
            ('commission_withdrawal_intent','withdrawal_id','commission_withdrawal','restrict'),
            ('commission_withdrawal','tenant_admin_id','admin_user','restrict'),
            ('commission_withdrawal','affiliate_id','commission_affiliate','restrict')
        ) AS foreign_keys(table_name, column_name, target_table, delete_action)
        LOOP
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = item.column_name AND NOT a.attisdropped
                JOIN pg_attribute r ON r.attrelid = c.confrelid AND r.attname = 'id' AND NOT r.attisdropped
                WHERE c.conrelid = format('public.%I', item.table_name)::regclass
                    AND c.confrelid = format('public.%I', item.target_table)::regclass
                    AND c.contype = 'f' AND c.convalidated AND NOT c.condeferrable AND NOT c.condeferred
                    AND c.conkey = ARRAY[a.attnum] AND c.confkey = ARRAY[r.attnum]
                    AND c.confupdtype = 'a' AND c.confmatchtype = 's'
                    AND c.confdeltype = CASE item.delete_action WHEN 'cascade' THEN 'c'::"char" ELSE 'r'::"char" END
            ) THEN
                RAISE EXCEPTION 'Affiliate recovery: public.%.% lacks its validated 0005 foreign key to public.%.id (%).', item.table_name, item.column_name, item.target_table, item.delete_action;
            END IF;
        END LOOP;

        FOR item IN SELECT * FROM (VALUES
            ('affiliate_account','affiliate_account_user_idx',ARRAY['user_id'],false,NULL::text),
            ('affiliate_membership','affiliate_membership_user_idx',ARRAY['user_id'],false,NULL),
            ('affiliate_payout_profile','affiliate_payout_membership_idx',ARRAY['membership_id','created_at'],false,NULL),
            ('affiliate_portal_audit','affiliate_portal_audit_membership_idx',ARRAY['membership_id','created_at'],false,NULL),
            ('affiliate_session','affiliate_session_user_idx',ARRAY['user_id'],false,NULL),
            ('affiliate_verification','affiliate_verification_identifier_idx',ARRAY['identifier'],false,NULL),
            ('confirmed_collection','confirmed_collection_cursor_idx',ARRAY['recorded_at','id'],false,NULL),
            ('confirmed_collection','confirmed_collection_tenant_idx',ARRAY['tenant_admin_id'],false,NULL),
            ('commission_affiliate','commission_affiliate_tenant_idx',ARRAY['tenant_admin_id'],false,NULL),
            ('commission_agreement','commission_agreement_affiliate_idx',ARRAY['tenant_admin_id','affiliate_id','effective_from'],false,NULL),
            ('commission_journal','commission_journal_affiliate_idx',ARRAY['tenant_admin_id','affiliate_id','created_at'],false,NULL),
            ('commission_withdrawal_intent','commission_withdrawal_intent_scope_idx',ARRAY['tenant_admin_id','affiliate_id','actor_type','actor_user_id','sequence'],false,NULL),
            ('commission_withdrawal_intent','commission_withdrawal_intent_unresolved_key',ARRAY['tenant_admin_id','affiliate_id','actor_type','actor_user_id'],true,'(resolution IS NULL)'),
            ('commission_withdrawal','commission_withdrawal_affiliate_idx',ARRAY['tenant_admin_id','affiliate_id','created_at'],false,NULL)
        ) AS indexes(table_name, index_name, columns, is_unique, predicate)
        LOOP
            IF NOT EXISTS (
                SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
                JOIN pg_am am ON am.oid = idx.relam
                WHERE i.indrelid = format('public.%I', item.table_name)::regclass
                    AND idx.relnamespace = 'public'::regnamespace AND idx.relname = item.index_name
                    AND i.indisvalid AND i.indisready AND i.indislive AND am.amname = 'btree'
                    AND i.indisunique = item.is_unique AND i.indimmediate
                    AND i.indnatts = cardinality(item.columns) AND i.indexprs IS NULL
                    AND ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true)
                        FROM generate_series(1, i.indnatts) AS k) = item.columns
                    AND pg_get_expr(i.indpred, i.indrelid) IS NOT DISTINCT FROM item.predicate
            ) THEN
                RAISE EXCEPTION 'Affiliate recovery: public.% index % differs from the 0005 baseline.', item.table_name, item.index_name;
            END IF;
        END LOOP;
    ELSIF legacy_count = 0 AND affiliate_count = 0 AND shared_count = 0 THEN
CREATE TABLE "affiliate_account" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"password" text,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"scope" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "affiliate_membership" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliate_membership_affiliate_id_unique" UNIQUE("affiliate_id"),
	CONSTRAINT "affiliate_membership_status_check" CHECK ("affiliate_membership"."status" in ('active','revoked'))
);

CREATE TABLE "affiliate_payout_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"membership_id" uuid NOT NULL,
	"method" text NOT NULL,
	"account_name" text NOT NULL,
	"destination" text NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" text,
	"verification_evidence" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "affiliate_payout_method_check" CHECK ("affiliate_payout_profile"."method" in ('mpesa','bank'))
);

CREATE TABLE "affiliate_portal_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"membership_id" uuid NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"details" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "affiliate_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliate_session_token_unique" UNIQUE("token")
);

CREATE TABLE "affiliate_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "affiliate_user_email_unique" UNIQUE("email")
);

CREATE TABLE "affiliate_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "confirmed_collection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"package_payment_id" uuid NOT NULL,
	"customer_user_id" text NOT NULL,
	"tenant_admin_id" text,
	"nas_device_id" uuid,
	"pppoe_service_account_id" uuid,
	"package_id" uuid NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"currency" text NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text,
	"provider_transaction_id" text,
	"source" text NOT NULL,
	"confirmation_source" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "confirmed_collection_transaction_id_unique" UNIQUE("transaction_id")
);

CREATE TABLE "commission_affiliate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"notes" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "commission_affiliate_status_check" CHECK ("commission_affiliate"."status" in ('active','archived'))
);

CREATE TABLE "commission_agreement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"actor_admin_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"rate_bps" integer NOT NULL,
	"basis" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "commission_agreement_scope_time_key" UNIQUE("tenant_admin_id","scope_type","scope_id","effective_from"),
	CONSTRAINT "commission_agreement_rate_check" CHECK ("commission_agreement"."rate_bps" between 0 and 10000),
	CONSTRAINT "commission_agreement_basis_check" CHECK ("commission_agreement"."basis" = 'confirmed_collection_gross'),
	CONSTRAINT "commission_agreement_scope_check" CHECK ("commission_agreement"."scope_type" in ('nas','service_account'))
);

CREATE TABLE "commission_journal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(20, 2) NOT NULL,
	"debit_account" text NOT NULL,
	"credit_account" text NOT NULL,
	"collection_id" uuid,
	"withdrawal_id" uuid,
	"snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "commission_journal_collection_id_unique" UNIQUE("collection_id"),
	CONSTRAINT "commission_journal_withdrawal_kind_key" UNIQUE("withdrawal_id","kind"),
	CONSTRAINT "commission_journal_amount_check" CHECK ("commission_journal"."amount" >= 0),
	CONSTRAINT "commission_journal_currency_check" CHECK ("commission_journal"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "commission_journal_accounts_check" CHECK (
        ("commission_journal"."kind" = 'accrual' and "commission_journal"."debit_account" = 'commission_expense' and "commission_journal"."credit_account" = 'available' and "commission_journal"."collection_id" is not null and "commission_journal"."withdrawal_id" is null) or
        ("commission_journal"."kind" = 'reserve' and "commission_journal"."debit_account" = 'available' and "commission_journal"."credit_account" = 'reserved' and "commission_journal"."withdrawal_id" is not null and "commission_journal"."collection_id" is null) or
        ("commission_journal"."kind" = 'release' and "commission_journal"."debit_account" = 'reserved' and "commission_journal"."credit_account" = 'available' and "commission_journal"."withdrawal_id" is not null and "commission_journal"."collection_id" is null) or
        ("commission_journal"."kind" = 'paid' and "commission_journal"."debit_account" = 'reserved' and "commission_journal"."credit_account" = 'external_payment' and "commission_journal"."withdrawal_id" is not null and "commission_journal"."collection_id" is null)
    )
);

CREATE TABLE "commission_withdrawal_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"withdrawal_id" uuid NOT NULL,
	"status" text NOT NULL,
	"actor_admin_id" text,
	"actor_type" text DEFAULT 'ADMIN' NOT NULL,
	"actor_affiliate_user_id" text,
	"reason" text,
	"reference" text,
	"evidence" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "commission_withdrawal_event_status_key" UNIQUE("withdrawal_id","status"),
	CONSTRAINT "commission_withdrawal_actor_check" CHECK (("commission_withdrawal_event"."actor_type" = 'ADMIN' and "commission_withdrawal_event"."actor_admin_id" is not null and "commission_withdrawal_event"."actor_affiliate_user_id" is null) or ("commission_withdrawal_event"."actor_type" = 'AFFILIATE' and "commission_withdrawal_event"."actor_admin_id" is null and "commission_withdrawal_event"."actor_affiliate_user_id" is not null))
);

CREATE TABLE "commission_withdrawal_intent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigserial NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"actor_type" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"amount" numeric(20, 2) NOT NULL,
	"currency" text NOT NULL,
	"note" text,
	"payout_snapshot" jsonb,
	"withdrawal_id" uuid,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "commission_withdrawal_intent_withdrawal_id_unique" UNIQUE("withdrawal_id"),
	CONSTRAINT "commission_withdrawal_intent_amount_check" CHECK ("commission_withdrawal_intent"."amount" > 0),
	CONSTRAINT "commission_withdrawal_intent_currency_check" CHECK ("commission_withdrawal_intent"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "commission_withdrawal_intent_actor_check" CHECK ("commission_withdrawal_intent"."actor_type" in ('ADMIN','AFFILIATE') and ("commission_withdrawal_intent"."actor_type" <> 'ADMIN' or "commission_withdrawal_intent"."actor_user_id" = "commission_withdrawal_intent"."tenant_admin_id")),
	CONSTRAINT "commission_withdrawal_intent_resolution_check" CHECK ("commission_withdrawal_intent"."resolution" is null or ("commission_withdrawal_intent"."resolution" = 'acknowledged' and "commission_withdrawal_intent"."withdrawal_id" is not null) or ("commission_withdrawal_intent"."resolution" = 'cancelled' and "commission_withdrawal_intent"."withdrawal_id" is null))
);

CREATE TABLE "commission_withdrawal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_admin_id" text NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"amount" numeric(20, 2) NOT NULL,
	"currency" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'reserved' NOT NULL,
	"reference" text,
	"evidence" text,
	"payout_snapshot" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commission_withdrawal_idempotency_key" UNIQUE("tenant_admin_id","idempotency_key"),
	CONSTRAINT "commission_withdrawal_amount_check" CHECK ("commission_withdrawal"."amount" > 0),
	CONSTRAINT "commission_withdrawal_currency_check" CHECK ("commission_withdrawal"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "commission_withdrawal_status_check" CHECK ("commission_withdrawal"."status" in ('reserved','approved','rejected','paid')),
	CONSTRAINT "commission_withdrawal_paid_evidence_check" CHECK ("commission_withdrawal"."status" <> 'paid' or (length(trim("commission_withdrawal"."reference")) > 0 and length(trim("commission_withdrawal"."evidence")) > 0 and "commission_withdrawal"."reference" is not null and "commission_withdrawal"."evidence" is not null))
);

ALTER TABLE "affiliate_account" ADD CONSTRAINT "affiliate_account_user_id_affiliate_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."affiliate_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "affiliate_membership" ADD CONSTRAINT "affiliate_membership_affiliate_id_commission_affiliate_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."commission_affiliate"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "affiliate_membership" ADD CONSTRAINT "affiliate_membership_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "affiliate_membership" ADD CONSTRAINT "affiliate_membership_user_id_affiliate_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."affiliate_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "affiliate_payout_profile" ADD CONSTRAINT "affiliate_payout_profile_membership_id_affiliate_membership_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."affiliate_membership"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "affiliate_portal_audit" ADD CONSTRAINT "affiliate_portal_audit_membership_id_affiliate_membership_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."affiliate_membership"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "affiliate_session" ADD CONSTRAINT "affiliate_session_user_id_affiliate_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."affiliate_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "commission_affiliate" ADD CONSTRAINT "commission_affiliate_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_agreement" ADD CONSTRAINT "commission_agreement_affiliate_id_commission_affiliate_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."commission_affiliate"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_journal" ADD CONSTRAINT "commission_journal_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_journal" ADD CONSTRAINT "commission_journal_affiliate_id_commission_affiliate_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."commission_affiliate"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_journal" ADD CONSTRAINT "commission_journal_withdrawal_id_commission_withdrawal_id_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."commission_withdrawal"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal_event" ADD CONSTRAINT "commission_withdrawal_event_withdrawal_id_commission_withdrawal_id_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."commission_withdrawal"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal_intent" ADD CONSTRAINT "commission_withdrawal_intent_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal_intent" ADD CONSTRAINT "commission_withdrawal_intent_affiliate_id_commission_affiliate_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."commission_affiliate"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal_intent" ADD CONSTRAINT "commission_withdrawal_intent_withdrawal_id_commission_withdrawal_id_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."commission_withdrawal"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal" ADD CONSTRAINT "commission_withdrawal_tenant_admin_id_admin_user_id_fk" FOREIGN KEY ("tenant_admin_id") REFERENCES "public"."admin_user"("id") ON DELETE restrict ON UPDATE no action;
ALTER TABLE "commission_withdrawal" ADD CONSTRAINT "commission_withdrawal_affiliate_id_commission_affiliate_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."commission_affiliate"("id") ON DELETE restrict ON UPDATE no action;
CREATE INDEX "affiliate_account_user_idx" ON "affiliate_account" USING btree ("user_id");
CREATE INDEX "affiliate_membership_user_idx" ON "affiliate_membership" USING btree ("user_id");
CREATE INDEX "affiliate_payout_membership_idx" ON "affiliate_payout_profile" USING btree ("membership_id","created_at");
CREATE INDEX "affiliate_portal_audit_membership_idx" ON "affiliate_portal_audit" USING btree ("membership_id","created_at");
CREATE INDEX "affiliate_session_user_idx" ON "affiliate_session" USING btree ("user_id");
CREATE INDEX "affiliate_verification_identifier_idx" ON "affiliate_verification" USING btree ("identifier");
CREATE INDEX "confirmed_collection_cursor_idx" ON "confirmed_collection" USING btree ("recorded_at","id");
CREATE INDEX "confirmed_collection_tenant_idx" ON "confirmed_collection" USING btree ("tenant_admin_id");
CREATE INDEX "commission_affiliate_tenant_idx" ON "commission_affiliate" USING btree ("tenant_admin_id");
CREATE INDEX "commission_agreement_affiliate_idx" ON "commission_agreement" USING btree ("tenant_admin_id","affiliate_id","effective_from");
CREATE INDEX "commission_journal_affiliate_idx" ON "commission_journal" USING btree ("tenant_admin_id","affiliate_id","created_at");
CREATE INDEX "commission_withdrawal_intent_scope_idx" ON "commission_withdrawal_intent" USING btree ("tenant_admin_id","affiliate_id","actor_type","actor_user_id","sequence");
CREATE UNIQUE INDEX "commission_withdrawal_intent_unresolved_key" ON "commission_withdrawal_intent" USING btree ("tenant_admin_id","affiliate_id","actor_type","actor_user_id") WHERE "commission_withdrawal_intent"."resolution" is null;
CREATE INDEX "commission_withdrawal_affiliate_idx" ON "commission_withdrawal" USING btree ("tenant_admin_id","affiliate_id","created_at");
    ELSE
        RAISE EXCEPTION 'Affiliate recovery requires a complete legacy domain, a validated complete affiliate domain, or no domain tables; found legacy %, affiliate %, shared %. Reconcile schema/history explicitly before retrying.', legacy_count, affiliate_count, shared_count;
    END IF;
END
$affiliate_domain$;
