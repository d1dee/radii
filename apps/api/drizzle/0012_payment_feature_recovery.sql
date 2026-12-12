-- Recover feature DDL omitted when the released migration journal was restored.
-- Existing provenance and accounting values are evidence: never backfill them.
ALTER TABLE public."transaction" ADD COLUMN IF NOT EXISTS payment_provenance jsonb;
--> statement-breakpoint
ALTER TABLE public.confirmed_collection ADD COLUMN IF NOT EXISTS payment_provenance jsonb;
--> statement-breakpoint
ALTER TABLE public.confirmed_collection ADD COLUMN IF NOT EXISTS installation_fee numeric(10, 2);
--> statement-breakpoint
ALTER TABLE public.commission_agreement ADD COLUMN IF NOT EXISTS include_installation_fee boolean DEFAULT true NOT NULL;
--> statement-breakpoint
-- IF NOT EXISTS supports the known separately deployed feature branch, but must
-- not silently accept a column with incompatible semantics.
DO $feature_columns$
DECLARE
    item record;
BEGIN
    FOR item IN
        SELECT expected.*
        FROM (VALUES
            ('transaction', 'payment_provenance', 'jsonb', false, NULL::text),
            ('confirmed_collection', 'payment_provenance', 'jsonb', false, NULL::text),
            ('confirmed_collection', 'installation_fee', 'numeric(10,2)', false, NULL::text),
            ('commission_agreement', 'include_installation_fee', 'boolean', true, 'true')
        ) AS expected(table_name, column_name, column_type, not_null, column_default)
        LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = 'public'
        LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = expected.table_name
        LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
            AND a.attname = expected.column_name AND a.attnum > 0 AND NOT a.attisdropped
        LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE a.attname IS NULL
            OR pg_catalog.format_type(a.atttypid, a.atttypmod) IS DISTINCT FROM expected.column_type
            OR a.attnotnull IS DISTINCT FROM expected.not_null
            OR pg_catalog.pg_get_expr(d.adbin, d.adrelid) IS DISTINCT FROM expected.column_default
            OR a.attidentity <> '' OR a.attgenerated <> ''
    LOOP
        RAISE EXCEPTION 'Incompatible feature column public.%.%; reconcile the schema on a restored backup before retrying', item.table_name, item.column_name;
    END LOOP;
END
$feature_columns$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_payment_provenance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.payment_provenance IS DISTINCT FROM OLD.payment_provenance
        OR NEW.provider IS DISTINCT FROM OLD.provider THEN
        RAISE EXCEPTION 'Payment initiation provenance is immutable';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER transaction_payment_provenance_immutable
BEFORE UPDATE ON public."transaction"
FOR EACH ROW EXECUTE FUNCTION public.protect_payment_provenance();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER collection_payment_provenance_immutable
BEFORE UPDATE ON public.confirmed_collection
FOR EACH ROW EXECUTE FUNCTION public.protect_payment_provenance();
