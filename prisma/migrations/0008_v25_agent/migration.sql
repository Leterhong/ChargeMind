-- V2.5：AI 选址智能体（模型能力字段、Agent 任务/证据/候选/决策）

ALTER TABLE "ModelConfig"
  ADD COLUMN IF NOT EXISTS "timeoutMs" INTEGER NOT NULL DEFAULT 30000,
  ADD COLUMN IF NOT EXISTS "maxTokens" INTEGER NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS "toolCalling" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "toolCallingSupported" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS "toolCallingCheckedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "notes" TEXT;

ALTER TABLE "AgentToolCall"
  ADD COLUMN IF NOT EXISTS "taskId" TEXT,
  ADD COLUMN IF NOT EXISTS "stepIndex" INTEGER,
  ADD COLUMN IF NOT EXISTS "errorMessage" TEXT;

CREATE INDEX IF NOT EXISTS "AgentToolCall_taskId_idx" ON "AgentToolCall"("taskId");

CREATE TABLE IF NOT EXISTS "AgentTask" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT,
  "cityAdcode" TEXT NOT NULL,
  "intent" TEXT NOT NULL DEFAULT 'site_selection',
  "requirement" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "progress" INTEGER NOT NULL DEFAULT 0,
  "plan" JSONB,
  "summary" TEXT,
  "error" TEXT,
  "reportId" TEXT,
  "modelConfigId" TEXT,
  "toolCallCount" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AgentEvidence" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "toolCallId" TEXT,
  "kind" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "sourceId" TEXT,
  "cityAdcode" TEXT NOT NULL,
  "algorithmVersion" TEXT,
  "params" JSONB,
  "summary" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentEvidence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AgentCandidate" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "rank" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "cityAdcode" TEXT NOT NULL,
  "districtName" TEXT,
  "districtBasis" TEXT,
  "centerLng" DOUBLE PRECISION NOT NULL,
  "centerLat" DOUBLE PRECISION NOT NULL,
  "cellM" DOUBLE PRECISION NOT NULL,
  "score" DOUBLE PRECISION NOT NULL,
  "grade" TEXT NOT NULL,
  "confidence" TEXT NOT NULL,
  "metrics" JSONB NOT NULL,
  "coverage" JSONB,
  "competition" JSONB,
  "strengths" JSONB NOT NULL,
  "risks" JSONB NOT NULL,
  "investigations" JSONB NOT NULL,
  "evidenceId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentCandidate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AgentDecision" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "recommendedCandidateId" TEXT,
  "rationale" TEXT NOT NULL,
  "uncertainty" JSONB NOT NULL,
  "evidenceIds" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentDecision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AgentTask_cityAdcode_createdAt_idx" ON "AgentTask"("cityAdcode", "createdAt");
CREATE INDEX IF NOT EXISTS "AgentTask_status_idx" ON "AgentTask"("status");
CREATE INDEX IF NOT EXISTS "AgentTask_conversationId_idx" ON "AgentTask"("conversationId");
CREATE INDEX IF NOT EXISTS "AgentEvidence_taskId_idx" ON "AgentEvidence"("taskId");
CREATE INDEX IF NOT EXISTS "AgentCandidate_taskId_rank_idx" ON "AgentCandidate"("taskId", "rank");
CREATE UNIQUE INDEX IF NOT EXISTS "AgentDecision_taskId_key" ON "AgentDecision"("taskId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentTask_conversationId_fkey') THEN
    ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentToolCall_taskId_fkey') THEN
    ALTER TABLE "AgentToolCall" ADD CONSTRAINT "AgentToolCall_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentEvidence_taskId_fkey') THEN
    ALTER TABLE "AgentEvidence" ADD CONSTRAINT "AgentEvidence_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentCandidate_taskId_fkey') THEN
    ALTER TABLE "AgentCandidate" ADD CONSTRAINT "AgentCandidate_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentDecision_taskId_fkey') THEN
    ALTER TABLE "AgentDecision" ADD CONSTRAINT "AgentDecision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
