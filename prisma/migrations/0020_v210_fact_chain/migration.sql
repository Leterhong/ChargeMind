-- V2.10 Phase 0.1: explicit evidence/hypothesis and decision/hypothesis attribution.
-- Historical rows are preserved. No evidence/hypothesis relationship is inferred or backfilled.

-- 1) Strategy task type. Existing tasks use the deterministic strategyId classification already
--    present in the codebase: S9/S10 are synthesis, all other historical seeds are investigation.
ALTER TABLE "StrategyTask" ADD COLUMN "taskType" TEXT NOT NULL DEFAULT 'investigation';
UPDATE "StrategyTask" SET "taskType" = 'synthesis' WHERE "strategyId" IN ('S9', 'S10');

-- 2) Evidence attribution state. All rows that exist before this migration are historical and
--    cannot be attributed without guessing, so they are marked legacy_unknown.
ALTER TABLE "AgentEvidence" ADD COLUMN "attributionStatus" TEXT NOT NULL DEFAULT 'legacy_unknown';
ALTER TABLE "AgentEvidence" ADD COLUMN "attributionReason" TEXT;
ALTER TABLE "AgentEvidence" ADD COLUMN "attributedAt" TIMESTAMP(3);
ALTER TABLE "AgentEvidence" ALTER COLUMN "attributionStatus" SET DEFAULT 'pending';
CREATE INDEX "AgentEvidence_attributionStatus_idx" ON "AgentEvidence"("attributionStatus");

-- 3) Decision revision snapshot now carries the explicit decision-hypothesis relations.
ALTER TABLE "DecisionRevision" ADD COLUMN "decisionHypotheses" JSONB;

-- 4) Explicit evidence -> hypothesis relations.
CREATE TABLE "EvidenceHypothesisRelation" (
    "id" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "hypothesisId" TEXT NOT NULL,
    "relationType" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'rule',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EvidenceHypothesisRelation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EvidenceHypothesisRelation_evidenceId_hypothesisId_key"
    ON "EvidenceHypothesisRelation"("evidenceId", "hypothesisId");
CREATE INDEX "EvidenceHypothesisRelation_hypothesisId_relationType_idx"
    ON "EvidenceHypothesisRelation"("hypothesisId", "relationType");
CREATE INDEX "EvidenceHypothesisRelation_relationType_idx"
    ON "EvidenceHypothesisRelation"("relationType");

ALTER TABLE "EvidenceHypothesisRelation"
    ADD CONSTRAINT "EvidenceHypothesisRelation_evidenceId_fkey"
    FOREIGN KEY ("evidenceId") REFERENCES "AgentEvidence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EvidenceHypothesisRelation"
    ADD CONSTRAINT "EvidenceHypothesisRelation_hypothesisId_fkey"
    FOREIGN KEY ("hypothesisId") REFERENCES "InvestigationHypothesis"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5) Explicit decision -> hypothesis usage relations.
CREATE TABLE "DecisionHypothesis" (
    "id" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "hypothesisId" TEXT NOT NULL,
    "usageType" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "evidenceIds" JSONB NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'rule',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DecisionHypothesis_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DecisionHypothesis_decisionId_hypothesisId_key"
    ON "DecisionHypothesis"("decisionId", "hypothesisId");
CREATE INDEX "DecisionHypothesis_hypothesisId_usageType_idx"
    ON "DecisionHypothesis"("hypothesisId", "usageType");

ALTER TABLE "DecisionHypothesis"
    ADD CONSTRAINT "DecisionHypothesis_decisionId_fkey"
    FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DecisionHypothesis"
    ADD CONSTRAINT "DecisionHypothesis_hypothesisId_fkey"
    FOREIGN KEY ("hypothesisId") REFERENCES "InvestigationHypothesis"("id") ON DELETE CASCADE ON UPDATE CASCADE;
