-- Модель «студия» вместо ролей в проекте (specs/001-auth-projects-kanban/data-model.md §1).
-- Уже созданные проекты не теряются: каждый получает свою студию с тем же id и названием,
-- продюсеры проекта становятся её руководителями, остальные участники — сотрудниками.

-- CreateEnum
CREATE TYPE "StudioRole" AS ENUM ('HEAD', 'MEMBER');

-- CreateTable
CREATE TABLE "Studio" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Studio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioMember" (
    "studioId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "StudioRole" NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudioMember_pkey" PRIMARY KEY ("studioId","userId")
);

-- Перенос данных: студия на каждый существующий проект
ALTER TABLE "Project" ADD COLUMN "studioId" UUID;

INSERT INTO "Studio" ("id", "name", "createdAt", "updatedAt")
SELECT "id", LEFT("title", 100), "createdAt", CURRENT_TIMESTAMP FROM "Project";

UPDATE "Project" SET "studioId" = "id";

INSERT INTO "StudioMember" ("studioId", "userId", "role", "joinedAt")
SELECT "projectId", "userId",
       CASE WHEN "role" = 'PRODUCER' THEN 'HEAD'::"StudioRole" ELSE 'MEMBER'::"StudioRole" END,
       "joinedAt"
FROM "ProjectMember";

ALTER TABLE "Project" ALTER COLUMN "studioId" SET NOT NULL;

-- AlterTable
ALTER TABLE "ProjectMember" DROP COLUMN "role";

-- DropEnum
DROP TYPE "Role";

-- CreateIndex
CREATE INDEX "StudioMember_userId_idx" ON "StudioMember"("userId");

-- CreateIndex
CREATE INDEX "Project_studioId_idx" ON "Project"("studioId");

-- AddForeignKey
ALTER TABLE "StudioMember" ADD CONSTRAINT "StudioMember_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioMember" ADD CONSTRAINT "StudioMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
