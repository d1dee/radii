ALTER TABLE "confirmed_collection" ADD COLUMN "installation_fee" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "confirmed_collection" ADD COLUMN "payment_provenance" jsonb;--> statement-breakpoint
ALTER TABLE "commission_agreement" ADD COLUMN "include_installation_fee" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "transaction" ADD COLUMN "payment_provenance" jsonb;