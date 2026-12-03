-- Down migration for 0174_candidate_boss_provenance. Run by hand if rolling back:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/db/rollbacks/0174_candidate_boss_provenance.down.sql
-- Roll the application back first so running requests do not query the dropped table.
BEGIN;
DROP TABLE IF EXISTS "candidate_boss_provenance";
-- 1796272331554 = "when" of 0174_candidate_boss_provenance in migrations/meta/_journal.json
DELETE FROM "drizzle"."__drizzle_migrations" WHERE "created_at" = 1796272331554;
COMMIT;
