CREATE TABLE "pppoe_signup_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_user_id" text NOT NULL,
	"nas_device_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provisioned_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pppoe_signup_request" ADD CONSTRAINT "pppoe_signup_request_customer_user_id_user_id_fk" FOREIGN KEY ("customer_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pppoe_signup_request" ADD CONSTRAINT "pppoe_signup_request_nas_device_id_nas_device_id_fk" FOREIGN KEY ("nas_device_id") REFERENCES "public"."nas_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pppoe_signup_request_customer_nas_key" ON "pppoe_signup_request" USING btree ("customer_user_id","nas_device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pppoe_signup_request_unrouted_customer_key" ON "pppoe_signup_request" USING btree ("customer_user_id") WHERE "pppoe_signup_request"."nas_device_id" IS NULL;--> statement-breakpoint
CREATE INDEX "pppoe_signup_request_pending_nas_idx" ON "pppoe_signup_request" USING btree ("nas_device_id") WHERE "pppoe_signup_request"."status" = 'pending';
