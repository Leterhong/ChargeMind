-- Phase 1.1 Closure: make analysis attempts explicit and traceable.
-- inputFingerprint remains stable for the same deterministic input; attempt distinguishes retries/force versions.
ALTER TABLE "CounterfactualAnalysis" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 1;

-- Backfill existing rows: existing version sequence is the audit attempt sequence.
UPDATE "CounterfactualAnalysis" SET "attempt" = "version";

DROP INDEX IF EXISTS "CounterfactualAnalysis_scenarioId_inputFingerprint_key";

CREATE UNIQUE INDEX "CounterfactualAnalysis_scenarioId_attempt_key"
  ON "CounterfactualAnalysis"("scenarioId", "attempt");

CREATE INDEX "CounterfactualAnalysis_scenarioId_inputFingerprint_idx"
  ON "CounterfactualAnalysis"("scenarioId", "inputFingerprint");
