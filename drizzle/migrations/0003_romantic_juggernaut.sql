CREATE INDEX "idx_tickets_status_assigned" ON "tickets" USING btree ("status","assigned_to_id");--> statement-breakpoint
CREATE INDEX "idx_tickets_team_status" ON "tickets" USING btree ("assigned_to_team_id","status");--> statement-breakpoint
CREATE INDEX "idx_tickets_creator_created_at" ON "tickets" USING btree ("created_by_id","created_at");