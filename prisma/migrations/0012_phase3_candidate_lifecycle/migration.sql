-- V2.7 Phase 3：候选身份、跨版本匹配、变化记录
-- 历史 AgentCandidate 不回填；candidateKey/lifecycle 保持 NULL

ALTER TABLE "AgentCandidate"
  ADD COLUMN IF NOT EXISTS "candidateKey" TEXT,
  ADD COLUMN IF NOT EXISTS "identityId" TEXT,
  ADD COLUMN IF NOT EXISTS "lifecycle" TEXT,
  ADD COLUMN IF NOT EXISTS "matchConfidence" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "matchStatus" TEXT;

CREATE TABLE IF NOT EXISTS "CandidateIdentity" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "candidateKey" TEXT NOT NULL,
  "currentLifecycle" TEXT NOT NULL DEFAULT 'new',
  "firstTaskId" TEXT NOT NULL,
  "firstRevision" INTEGER NOT NULL,
  "lastTaskId" TEXT,
  "lastRevision" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CandidateIdentity_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CandidateMatch" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "fromTaskId" TEXT NOT NULL,
  "toTaskId" TEXT NOT NULL,
  "fromCandidateId" TEXT NOT NULL,
  "toCandidateId" TEXT NOT NULL,
  "candidateKey" TEXT,
  "confidence" DOUBLE PRECISION NOT NULL,
  "method" TEXT NOT NULL DEFAULT 'spatial_square_v1',
  "status" TEXT NOT NULL DEFAULT 'auto',
  "distanceM" DOUBLE PRECISION,
  "overlapRatio" DOUBLE PRECISION,
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CandidateMatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CandidateChange" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "candidateKey" TEXT NOT NULL,
  "fromTaskId" TEXT,
  "toTaskId" TEXT NOT NULL,
  "changeType" TEXT NOT NULL,
  "before" JSONB,
  "after" JSONB,
  "fields" JSONB NOT NULL,
  "summary" TEXT NOT NULL,
  "cause" TEXT NOT NULL DEFAULT 'unknown',
  "causeConfidence" TEXT NOT NULL DEFAULT 'low',
  "decisionImpact" TEXT NOT NULL DEFAULT 'unknown',
  "evidenceIds" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CandidateChange_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CandidateIdentity_candidateKey_key" ON "CandidateIdentity"("candidateKey");
CREATE INDEX IF NOT EXISTS "CandidateIdentity_investigationId_currentLifecycle_idx" ON "CandidateIdentity"("investigationId", "currentLifecycle");
CREATE INDEX IF NOT EXISTS "AgentCandidate_candidateKey_idx" ON "AgentCandidate"("candidateKey");
CREATE INDEX IF NOT EXISTS "AgentCandidate_identityId_idx" ON "AgentCandidate"("identityId");
CREATE UNIQUE INDEX IF NOT EXISTS "CandidateMatch_toCandidateId_key" ON "CandidateMatch"("toCandidateId");
CREATE UNIQUE INDEX IF NOT EXISTS "CandidateMatch_fromCandidateId_toTaskId_key" ON "CandidateMatch"("fromCandidateId", "toTaskId");
CREATE INDEX IF NOT EXISTS "CandidateMatch_investigationId_toTaskId_idx" ON "CandidateMatch"("investigationId", "toTaskId");
CREATE INDEX IF NOT EXISTS "CandidateChange_investigationId_toTaskId_idx" ON "CandidateChange"("investigationId", "toTaskId");
CREATE INDEX IF NOT EXISTS "CandidateChange_candidateKey_idx" ON "CandidateChange"("candidateKey");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CandidateIdentity_investigationId_fkey') THEN
    ALTER TABLE "CandidateIdentity" ADD CONSTRAINT "CandidateIdentity_investigationId_fkey"
      FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentCandidate_identityId_fkey') THEN
    ALTER TABLE "AgentCandidate" ADD CONSTRAINT "AgentCandidate_identityId_fkey"
      FOREIGN KEY ("identityId") REFERENCES "CandidateIdentity"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
