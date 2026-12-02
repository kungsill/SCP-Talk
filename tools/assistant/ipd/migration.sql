CREATE TABLE "ScpAssistantNonce" (
 "nonce" TEXT NOT NULL,
 "expiresAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ScpAssistantNonce_pkey" PRIMARY KEY ("nonce")
);
CREATE TABLE "ScpAssistantDraft" (
 "id" TEXT NOT NULL,
 "requestId" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
 "kind" TEXT NOT NULL,
 "arguments" JSONB NOT NULL,
 "summary" TEXT NOT NULL,
 "status" TEXT NOT NULL DEFAULT 'prepared',
 "expiresAt" TIMESTAMP(3) NOT NULL,
 "result" JSONB,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ScpAssistantDraft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ScpAssistantDraft_requestId_key" ON "ScpAssistantDraft"("requestId");
CREATE INDEX "ScpAssistantDraft_userId_status_idx" ON "ScpAssistantDraft"("userId", "status");
CREATE TABLE "ScpNotifyLink" (
 "userId" TEXT NOT NULL PRIMARY KEY,
 "connectionId" TEXT,
 "recipientId" TEXT
);
CREATE TABLE "ScpNotifyOutbox" (
 "eventId" TEXT NOT NULL PRIMARY KEY,
 "ownerId" TEXT NOT NULL,
 "payload" JSONB NOT NULL,
 "state" TEXT NOT NULL DEFAULT 'waiting',
 "attempts" INTEGER NOT NULL DEFAULT 0,
 "nextTry" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "claimedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "ScpNotifyOutbox_state_nextTry_idx" ON "ScpNotifyOutbox"("state","nextTry");
