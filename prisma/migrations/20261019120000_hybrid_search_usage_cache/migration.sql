-- CreateTable
CREATE TABLE "UsageLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT,
    "model" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "cached" BOOLEAN NOT NULL DEFAULT false,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "tokensEstimated" BOOLEAN NOT NULL DEFAULT false,
    "ttftMs" INTEGER,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "retrievedChunks" INTEGER NOT NULL DEFAULT 0,
    "groundingWarnings" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SemanticCacheEntry" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "docKey" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "embedding" vector(384),
    "answer" TEXT NOT NULL,
    "sources" JSONB NOT NULL,
    "followUps" JSONB NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "lastHitAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SemanticCacheEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UsageLog_userId_createdAt_idx" ON "UsageLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SemanticCacheEntry_ownerId_docKey_idx" ON "SemanticCacheEntry"("ownerId", "docKey");

-- AddForeignKey
ALTER TABLE "UsageLog" ADD CONSTRAINT "UsageLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SemanticCacheEntry" ADD CONSTRAINT "SemanticCacheEntry_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Full-text index for hybrid search (src/lib/vector.ts). Prisma's schema language
-- cannot express an expression index, so it lives only here. The expression must
-- match the queries exactly: to_tsvector('english', content).
CREATE INDEX IF NOT EXISTS "DocumentChunk_content_fts_idx"
  ON "DocumentChunk" USING GIN (to_tsvector('english', "content"));
