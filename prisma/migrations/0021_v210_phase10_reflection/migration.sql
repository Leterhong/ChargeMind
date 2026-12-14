-- V2.10 Phase 1.0: AI strategy reflection persistence.
-- Additive only: existing deterministic reflections remain deterministic; no backfill.

ALTER TABLE "StrategyReflection"
  ADD COLUMN "engine" TEXT NOT NULL DEFAULT 'deterministic',
  ADD COLUMN "inputSnapshot" JSONB,
  ADD COLUMN "inputFingerprint" TEXT,
  ADD COLUMN "structuredResult" JSONB,
  ADD COLUMN "rawModelOutput" TEXT,
  ADD COLUMN "modelConfigId" TEXT,
  ADD COLUMN "modelProvider" TEXT,
  ADD COLUMN "modelName" TEXT,
  ADD COLUMN "promptVersion" TEXT,
  ADD COLUMN "inputTokens" INTEGER,
  ADD COLUMN "outputTokens" INTEGER,
  ADD COLUMN "latencyMs" INTEGER,
  ADD COLUMN "validationStatus" TEXT,
  ADD COLUMN "validationErrors" JSONB,
  ADD COLUMN "errorMessage" TEXT,
  ADD COLUMN "startedAt" TIMESTAMP(3),
  ADD COLUMN "finishedAt" TIMESTAMP(3);

ALTER TABLE "ReflectionFinding"
  ADD COLUMN "title" TEXT,
  ADD COLUMN "description" TEXT,
  ADD COLUMN "relatedTaskIds" JSONB,
  ADD COLUMN "relatedHypothesisCodes" JSONB,
  ADD COLUMN "relatedDecisionRevisionIds" JSONB,
  ADD COLUMN "factualBasis" TEXT,
  ADD COLUMN "confidence" TEXT,
  ADD COLUMN "limitation" TEXT;

CREATE INDEX "StrategyReflection_taskId_engine_status_idx"
  ON "StrategyReflection"("taskId", "engine", "status");
