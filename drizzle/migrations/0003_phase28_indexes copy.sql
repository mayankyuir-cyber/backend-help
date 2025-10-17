-- Enable trigram extension once
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Speed up ILIKE on title/description
CREATE INDEX IF NOT EXISTS idx_tickets_title_trgm
  ON "tickets" USING GIN ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_tickets_description_trgm
  ON "tickets" USING GIN ("description" gin_trgm_ops);

  -- Partial index for active tickets assigned to an agent
CREATE INDEX IF NOT EXISTS idx_tickets_open_assigned
  ON "tickets" ("assigned_to_id")
  WHERE "status" IN ('open','in_progress','waiting_response');

CREATE INDEX IF NOT EXISTS idx_tickets_open_team
  ON "tickets" ("assigned_to_team_id")
  WHERE "status" IN ('open','in_progress','waiting_response');
