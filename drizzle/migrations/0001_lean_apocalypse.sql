ALTER TABLE "teams" DROP CONSTRAINT "teams_slug_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_team_members_team_user" ON "team_members" USING btree ("team_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_teams_tenant_slug" ON "teams" USING btree ("tenant_id","slug");