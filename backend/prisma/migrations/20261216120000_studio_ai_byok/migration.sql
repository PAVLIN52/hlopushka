-- CreateTable
CREATE TABLE "StudioAiConnection" (
    "id" UUID NOT NULL,
    "studioId" UUID NOT NULL,
    "provider" VARCHAR(32) NOT NULL DEFAULT 'gemini',
    "encryptedApiKey" TEXT NOT NULL,
    "keyHint" VARCHAR(16) NOT NULL,
    "model" VARCHAR(64) NOT NULL DEFAULT 'gemini-3.5-flash-lite',
    "connectedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudioAiConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StudioAiConnection_studioId_key" ON "StudioAiConnection"("studioId");

-- AddForeignKey
ALTER TABLE "StudioAiConnection" ADD CONSTRAINT "StudioAiConnection_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StudioAiConnection" ADD CONSTRAINT "StudioAiConnection_connectedById_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
