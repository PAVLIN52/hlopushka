-- Безопасный перевод перечисления Stage с 6 колонок на 4 без потери существующих задач.
-- PREPRODUCTION -> TODO; SHOOTING/EDITING/COLOR/SOUND -> IN_PROGRESS; DELIVERY -> DONE; + REVISIONS.

CREATE TYPE "Stage_new" AS ENUM ('TODO', 'IN_PROGRESS', 'DONE', 'REVISIONS');

DROP INDEX IF EXISTS "Task_projectId_stage_rank_idx";

ALTER TABLE "Task"
  ALTER COLUMN "stage" TYPE "Stage_new"
  USING (
    CASE "stage"::text
      WHEN 'PREPRODUCTION' THEN 'TODO'
      WHEN 'DELIVERY' THEN 'DONE'
      ELSE 'IN_PROGRESS'
    END
  )::"Stage_new";

DROP TYPE "Stage";
ALTER TYPE "Stage_new" RENAME TO "Stage";

CREATE INDEX "Task_projectId_stage_rank_idx" ON "Task"("projectId", "stage", "rank");
