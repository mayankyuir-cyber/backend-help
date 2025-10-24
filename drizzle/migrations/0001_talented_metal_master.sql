-- 1) Create enum type if missing
DO $$
BEGIN
  CREATE TYPE "sla_status" AS ENUM ('on_time','at_risk','breached_response','breached_resolution');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2) Add the column if missing (with default + NOT NULL)
ALTER TABLE "tickets"
  ADD COLUMN IF NOT EXISTS "sla_status" "sla_status" NOT NULL DEFAULT 'on_time';

-- 3) Backfill using proper enum casts
UPDATE "tickets"
SET "sla_status" = (
  CASE
    WHEN "sla_response_breached_at" IS NOT NULL THEN 'breached_response'
    WHEN "sla_resolution_breached_at" IS NOT NULL THEN 'breached_resolution'
    ELSE 'on_time'
  END
)::"sla_status";
