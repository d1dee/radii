-- Legacy requests lack a trustworthy identity snapshot and cannot authorize linking.
ALTER TABLE "pppoe_signup_request" ADD COLUMN "requested_phone" text;--> statement-breakpoint
ALTER TABLE "pppoe_signup_request" ADD COLUMN "requested_admin_id" text;
