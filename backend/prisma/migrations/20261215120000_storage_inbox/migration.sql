-- CreateEnum
CREATE TYPE "StorageProvider" AS ENUM ('GOOGLE_DRIVE', 'LOCAL_DEV', 'EXTERNAL_LINK');

-- CreateEnum
CREATE TYPE "InboxSource" AS ENUM ('MANUAL', 'TELEGRAM', 'EMAIL');

-- CreateEnum
CREATE TYPE "InboxStatus" AS ENUM ('NEW', 'FILED', 'CONVERTED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "StudioStorageConnection" (
    "id" UUID NOT NULL,
    "studioId" UUID NOT NULL,
    "provider" "StorageProvider" NOT NULL,
    "encryptedRefreshToken" TEXT,
    "accountEmail" VARCHAR(255),
    "rootFolderId" VARCHAR(255),
    "rootFolderName" VARCHAR(200),
    "connectedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudioStorageConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxItem" (
    "id" UUID NOT NULL,
    "studioId" UUID NOT NULL,
    "projectId" UUID,
    "source" "InboxSource" NOT NULL DEFAULT 'MANUAL',
    "title" VARCHAR(200) NOT NULL,
    "summary" TEXT,
    "rawText" TEXT,
    "sender" VARCHAR(200),
    "externalId" VARCHAR(255),
    "status" "InboxStatus" NOT NULL DEFAULT 'NEW',
    "taskId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID,
    "inboxItemId" UUID,
    "provider" "StorageProvider" NOT NULL,
    "providerFileId" VARCHAR(255) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(150) NOT NULL,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "webViewLink" VARCHAR(1000) NOT NULL,
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StudioStorageConnection_studioId_key" ON "StudioStorageConnection"("studioId");

-- CreateIndex
CREATE INDEX "InboxItem_projectId_status_createdAt_idx" ON "InboxItem"("projectId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "InboxItem_studioId_createdAt_idx" ON "InboxItem"("studioId", "createdAt");

-- CreateIndex
CREATE INDEX "Attachment_projectId_createdAt_idx" ON "Attachment"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "Attachment_taskId_idx" ON "Attachment"("taskId");

-- CreateIndex
CREATE INDEX "Attachment_inboxItemId_idx" ON "Attachment"("inboxItemId");

-- AddForeignKey
ALTER TABLE "StudioStorageConnection" ADD CONSTRAINT "StudioStorageConnection_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioStorageConnection" ADD CONSTRAINT "StudioStorageConnection_connectedById_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboxItem" ADD CONSTRAINT "InboxItem_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_inboxItemId_fkey" FOREIGN KEY ("inboxItemId") REFERENCES "InboxItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
