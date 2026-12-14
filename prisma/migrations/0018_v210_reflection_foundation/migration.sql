-- V2.10 Phase 0：复盘数据底座与调查事实链补齐
-- 只新增可空关联字段与三张复盘表；不改写任何历史业务行。
-- 历史 AgentToolCall / AgentEvidence 的新增关联字段保持 NULL，不做猜测回填。

-- AlterTable：历史记录保持 NULL
ALTER TABLE "AgentEvidence" ADD COLUMN     "dataFingerprint" TEXT,
ADD COLUMN     "datasetVersion" TEXT,
ADD COLUMN     "strategyPlanId" TEXT,
ADD COLUMN     "strategyTaskId" TEXT;

ALTER TABLE "AgentToolCall" ADD COLUMN     "strategyTaskId" TEXT;

-- CreateTable：决策追加快照
CREATE TABLE "DecisionRevision" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "investigationId" TEXT,
    "revision" INTEGER NOT NULL,
    "previousDecisionId" TEXT,
    "decisionType" TEXT NOT NULL,
    "recommendedCandidateId" TEXT,
    "rationale" TEXT NOT NULL,
    "evidenceIds" JSONB NOT NULL,
    "hypothesisStates" JSONB NOT NULL,
    "changedHypothesisCodes" JSONB NOT NULL,
    "newEvidenceIds" JSONB NOT NULL,
    "triggerAdjustmentIds" JSONB NOT NULL,
    "triggerModelCallIds" JSONB NOT NULL,
    "ruleIds" JSONB NOT NULL,
    "changeSummary" TEXT NOT NULL,
    "sourceOperation" TEXT NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DecisionRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable：复盘版本
CREATE TABLE "StrategyReflection" (
    "id" TEXT NOT NULL,
    "investigationId" TEXT,
    "taskId" TEXT,
    "cityAdcode" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "supersedesId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "metrics" JSONB NOT NULL,
    "assumptionSummary" JSONB NOT NULL,
    "aiAnalysis" JSONB,
    "aiModelCallId" TEXT,
    "validation" JSONB NOT NULL,
    "evidenceSnapshot" JSONB,
    "confirmedById" TEXT,
    "inputHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyReflection_pkey" PRIMARY KEY ("id")
);

-- CreateTable：确定性/后续 AI 复盘发现
CREATE TABLE "ReflectionFinding" (
    "id" TEXT NOT NULL,
    "reflectionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "evidenceIds" JSONB NOT NULL,
    "impact" TEXT NOT NULL,
    "suggestion" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'rule',
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "modelCallId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReflectionFinding_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DecisionRevision_investigationId_createdAt_idx" ON "DecisionRevision"("investigationId", "createdAt");
CREATE INDEX "DecisionRevision_taskId_createdAt_idx" ON "DecisionRevision"("taskId", "createdAt");
CREATE UNIQUE INDEX "DecisionRevision_taskId_revision_key" ON "DecisionRevision"("taskId", "revision");
CREATE UNIQUE INDEX "DecisionRevision_taskId_snapshotHash_key" ON "DecisionRevision"("taskId", "snapshotHash");

CREATE INDEX "StrategyReflection_cityAdcode_createdAt_idx" ON "StrategyReflection"("cityAdcode", "createdAt");
CREATE INDEX "StrategyReflection_taskId_createdAt_idx" ON "StrategyReflection"("taskId", "createdAt");
CREATE INDEX "StrategyReflection_investigationId_createdAt_idx" ON "StrategyReflection"("investigationId", "createdAt");
CREATE UNIQUE INDEX "StrategyReflection_scopeKey_kind_version_key" ON "StrategyReflection"("scopeKey", "kind", "version");
CREATE UNIQUE INDEX "StrategyReflection_scopeKey_kind_inputHash_key" ON "StrategyReflection"("scopeKey", "kind", "inputHash");

CREATE INDEX "ReflectionFinding_reflectionId_kind_severity_idx" ON "ReflectionFinding"("reflectionId", "kind", "severity");
CREATE UNIQUE INDEX "ReflectionFinding_reflectionId_code_key" ON "ReflectionFinding"("reflectionId", "code");

CREATE INDEX "AgentEvidence_strategyPlanId_idx" ON "AgentEvidence"("strategyPlanId");
CREATE INDEX "AgentEvidence_strategyTaskId_idx" ON "AgentEvidence"("strategyTaskId");

ALTER TABLE "AgentToolCall" ADD CONSTRAINT "AgentToolCall_strategyTaskId_fkey" FOREIGN KEY ("strategyTaskId") REFERENCES "StrategyTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentEvidence" ADD CONSTRAINT "AgentEvidence_strategyPlanId_fkey" FOREIGN KEY ("strategyPlanId") REFERENCES "StrategyPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentEvidence" ADD CONSTRAINT "AgentEvidence_strategyTaskId_fkey" FOREIGN KEY ("strategyTaskId") REFERENCES "StrategyTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DecisionRevision" ADD CONSTRAINT "DecisionRevision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DecisionRevision" ADD CONSTRAINT "DecisionRevision_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DecisionRevision" ADD CONSTRAINT "DecisionRevision_previousDecisionId_fkey" FOREIGN KEY ("previousDecisionId") REFERENCES "DecisionRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StrategyReflection" ADD CONSTRAINT "StrategyReflection_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StrategyReflection" ADD CONSTRAINT "StrategyReflection_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StrategyReflection" ADD CONSTRAINT "StrategyReflection_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "StrategyReflection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ReflectionFinding" ADD CONSTRAINT "ReflectionFinding_reflectionId_fkey" FOREIGN KEY ("reflectionId") REFERENCES "StrategyReflection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
