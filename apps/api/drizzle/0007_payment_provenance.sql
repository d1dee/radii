-- No backfill: current settings and receipt-shaped strings cannot establish
-- historical environment/account provenance. Existing accounting stays intact.
ALTER TABLE "transaction" ADD COLUMN "payment_provenance" jsonb;
--> statement-breakpoint
ALTER TABLE "confirmed_collection" ADD COLUMN "payment_provenance" jsonb;
--> statement-breakpoint
-- Even null (legacy unknown) cannot be upgraded by retries or enrichment.
CREATE FUNCTION protect_payment_provenance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.payment_provenance IS DISTINCT FROM OLD.payment_provenance
        OR NEW.provider IS DISTINCT FROM OLD.provider THEN
        RAISE EXCEPTION 'Payment initiation provenance is immutable';
    END IF;
    RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER transaction_payment_provenance_immutable
BEFORE UPDATE ON "transaction"
FOR EACH ROW EXECUTE FUNCTION protect_payment_provenance();
--> statement-breakpoint
CREATE TRIGGER collection_payment_provenance_immutable
BEFORE UPDATE ON "confirmed_collection"
FOR EACH ROW EXECUTE FUNCTION protect_payment_provenance();
