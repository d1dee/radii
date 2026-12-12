CREATE TABLE "withdrawal_b2c_binding" (
	"id" integer PRIMARY KEY NOT NULL,
	"source_fingerprint" text NOT NULL,
	"provenance" text DEFAULT 'operator:PAYOUT_B2C_ENABLED=true' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withdrawal_b2c_binding_singleton" CHECK ("withdrawal_b2c_binding"."id" = 1),
	CONSTRAINT "withdrawal_b2c_binding_fingerprint" CHECK ("withdrawal_b2c_binding"."source_fingerprint" ~ '^[a-f0-9]{64}$')
);--> statement-breakpoint
CREATE TRIGGER withdrawal_b2c_binding_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON withdrawal_b2c_binding FOR EACH STATEMENT EXECUTE FUNCTION withdrawal_immutable();
