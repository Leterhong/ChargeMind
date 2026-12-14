-- V2.9 Phase 2：AI 自主策略推理与动态调查
-- 仅新增列/表，不删除既有结构。

-- ===== StrategyPlan：执行驱动与分项模型预算 =====
ALTER TABLE "StrategyPlan"
ADD COLUMN "driver" TEXT NOT NULL DEFAULT 'deterministic',
ADD COLUMN "modelConfigId" TEXT,
ADD COLUMN "maxStrategyCalls" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "maxHypothesisCalls" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "maxAdjustmentCalls" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN "strategyCalls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "hypothesisCalls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "adjustmentCalls" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "modelInputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "modelOutputTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "modelTimeoutMs" INTEGER NOT NULL DEFAULT 45000;

-- ===== StrategyTask：来源与模型调用关联 =====
ALTER TABLE "StrategyTask"
ADD COLUMN "proposedBy" TEXT NOT NULL DEFAULT 'rule',
ADD COLUMN "rationale" TEXT,
ADD COLUMN "modelCallId" TEXT,
ADD COLUMN "adjustmentId" TEXT;

-- ===== InvestigationHypothesis：理由/依赖/优先级/来源调用 =====
ALTER TABLE "InvestigationHypothesis"
ADD COLUMN "rationale" TEXT,
ADD COLUMN "relatedHypothesisIds" JSONB,
ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 50,
ADD COLUMN "modelCallId" TEXT;

-- ===== StrategyAdjustment：来源/审核/执行 =====
ALTER TABLE "StrategyAdjustment"
ADD COLUMN "source" TEXT NOT NULL DEFAULT 'rule',
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'approved',
ADD COLUMN "validationResult" JSONB,
ADD COLUMN "executionResult" JSONB,
ADD COLUMN "modelCallId" TEXT;

-- ===== AgentDecision：AI 反向复核 =====
ALTER TABLE "AgentDecision" ADD COLUMN "challengeReview" JSONB;

-- ===== 模型调用审计表 =====
CREATE TABLE "StrategyModelCall" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 0,
    "modelConfigId" TEXT NOT NULL,
    "inputSummary" JSONB NOT NULL,
    "rawOutput" TEXT NOT NULL,
    "parsedOutput" JSONB,
    "validationResult" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "accepted" BOOLEAN NOT NULL DEFAULT false,
    "errorMessage" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL DEFAULT 0,
    "timeoutMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyModelCall_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StrategyModelCall_planId_createdAt_idx" ON "StrategyModelCall"("planId", "createdAt");
CREATE INDEX "StrategyModelCall_taskId_purpose_idx" ON "StrategyModelCall"("taskId", "purpose");

ALTER TABLE "StrategyModelCall" ADD CONSTRAINT "StrategyModelCall_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StrategyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
