CREATE INDEX "idx_team_members_team_role" ON "team_members" USING btree ("team_id","role");--> statement-breakpoint
CREATE INDEX "idx_team_members_team_active" ON "team_members" USING btree ("team_id","is_active");--> statement-breakpoint
CREATE INDEX "idx_teams_tenant_active" ON "teams" USING btree ("tenant_id","is_active");