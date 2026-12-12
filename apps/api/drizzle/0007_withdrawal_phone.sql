ALTER TABLE "withdrawal_destination" ALTER COLUMN "paybill" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "withdrawal_destination" ALTER COLUMN "account_reference" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "withdrawal_destination" ADD COLUMN "type" text DEFAULT 'paybill' NOT NULL;--> statement-breakpoint
ALTER TABLE "withdrawal_destination" ADD COLUMN "phone_number" text;--> statement-breakpoint
ALTER TABLE "withdrawal_destination" ADD CONSTRAINT "withdrawal_destination_kind_check" CHECK ((
    ("withdrawal_destination"."type" = 'paybill' AND "withdrawal_destination"."paybill" IS NOT NULL AND "withdrawal_destination"."paybill" ~ '^[0-9]{5,7}$' AND "withdrawal_destination"."account_reference" IS NOT NULL AND length("withdrawal_destination"."account_reference") BETWEEN 1 AND 13 AND "withdrawal_destination"."phone_number" IS NULL)
    OR ("withdrawal_destination"."type" = 'b2c' AND "withdrawal_destination"."phone_number" IS NOT NULL AND "withdrawal_destination"."phone_number" ~ '^254[17][0-9]{8}$' AND "withdrawal_destination"."paybill" IS NULL AND "withdrawal_destination"."account_reference" IS NULL)
));