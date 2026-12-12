-- Preserve gross calculations for all existing agreement versions and clients.
ALTER TABLE "commission_agreement" ADD COLUMN "include_installation_fee" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
-- Historical collections retain an unknown fee; never backfill from live prices.
ALTER TABLE "confirmed_collection" ADD COLUMN "installation_fee" numeric(10, 2);
