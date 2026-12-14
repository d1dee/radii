CREATE INDEX "whatsapp_message_history_admin_batch_idx" ON "whatsapp_message_history" USING btree ("admin_id","batch_id");
