-- Down migration for 0173_candidate_review_status. Drizzle has no down step, so run this by hand:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/rollbacks/0173_candidate_review_status.down.sql
-- It drops the table 0173 created (its indexes and foreign keys go with it), then the check constraint, index and
-- three columns 0173 added to "candidates", and removes 0173's row from drizzle's ledger, so a later `db:migrate`
-- can apply it again. No other table or column is touched.
-- Review statuses and their history written since the deploy are lost; take a database backup first if they matter.
-- Roll the application back first: the previous version does not read these columns, but this version does.
BEGIN;
DROP TABLE IF EXISTS "candidate_status_events";
ALTER TABLE "candidates" DROP CONSTRAINT IF EXISTS "candidates_review_status_check";
DROP INDEX IF EXISTS "candidates_workspace_review_status_idx";
ALTER TABLE "candidates" DROP COLUMN IF EXISTS "review_status";
ALTER TABLE "candidates" DROP COLUMN IF EXISTS "review_status_changed_at";
ALTER TABLE "candidates" DROP COLUMN IF EXISTS "review_hold_until";
-- 1796120861768 = "when" of 0173_candidate_review_status in migrations/meta/_journal.json
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796120861768;
COMMIT;
