-- CreateEnum
CREATE TYPE "TelegramLinkKind" AS ENUM ('USER', 'STUDIO_CHAT');

-- AlterTable
ALTER TABLE "User"
ADD COLUMN "telegramUserId" BIGINT,
ADD COLUMN "telegramUsername" VARCHAR(100),
ADD COLUMN "telegramNotificationsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "TelegramLinkCode" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "kind" "TelegramLinkKind" NOT NULL,
    "userId" UUID NOT NULL,
    "studioId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramLinkCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramChatLink" (
    "id" UUID NOT NULL,
    "studioId" UUID NOT NULL,
    "chatId" BIGINT NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "linkedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramChatLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramMessageBuffer" (
    "id" UUID NOT NULL,
    "chatId" BIGINT NOT NULL,
    "messageId" INTEGER NOT NULL,
    "senderName" VARCHAR(200) NOT NULL,
    "senderTelegramId" BIGINT,
    "text" TEXT NOT NULL,
    "attachmentsJson" JSONB,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramMessageBuffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramPendingDraft" (
    "id" UUID NOT NULL,
    "studioId" UUID NOT NULL,
    "chatId" BIGINT NOT NULL,
    "replyMessageId" INTEGER,
    "createdByUserId" UUID NOT NULL,
    "suggestedProjectId" UUID,
    "title" VARCHAR(200) NOT NULL,
    "summary" TEXT,
    "rawText" TEXT,
    "sender" VARCHAR(200),
    "suggestedTaskType" "TaskType" NOT NULL DEFAULT 'OTHER',
    "suggestedDeadline" TIMESTAMP(3),
    "filesJson" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramPendingDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_telegramUserId_key" ON "User"("telegramUserId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLinkCode_code_key" ON "TelegramLinkCode"("code");
CREATE INDEX "TelegramLinkCode_userId_kind_idx" ON "TelegramLinkCode"("userId", "kind");
CREATE INDEX "TelegramLinkCode_expiresAt_idx" ON "TelegramLinkCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramChatLink_chatId_key" ON "TelegramChatLink"("chatId");
CREATE INDEX "TelegramChatLink_studioId_idx" ON "TelegramChatLink"("studioId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramMessageBuffer_chatId_messageId_key" ON "TelegramMessageBuffer"("chatId", "messageId");
CREATE INDEX "TelegramMessageBuffer_chatId_sentAt_idx" ON "TelegramMessageBuffer"("chatId", "sentAt");
CREATE INDEX "TelegramMessageBuffer_expiresAt_idx" ON "TelegramMessageBuffer"("expiresAt");

-- CreateIndex
CREATE INDEX "TelegramPendingDraft_studioId_createdAt_idx" ON "TelegramPendingDraft"("studioId", "createdAt");
CREATE INDEX "TelegramPendingDraft_expiresAt_idx" ON "TelegramPendingDraft"("expiresAt");

-- AddForeignKey
ALTER TABLE "TelegramLinkCode" ADD CONSTRAINT "TelegramLinkCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramLinkCode" ADD CONSTRAINT "TelegramLinkCode_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramChatLink" ADD CONSTRAINT "TelegramChatLink_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramChatLink" ADD CONSTRAINT "TelegramChatLink_linkedById_fkey" FOREIGN KEY ("linkedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramPendingDraft" ADD CONSTRAINT "TelegramPendingDraft_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramPendingDraft" ADD CONSTRAINT "TelegramPendingDraft_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
