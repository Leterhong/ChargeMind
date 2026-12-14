-- V2.9 Phase 1：AI 策略决策引擎
-- 仅新增策略计划/策略任务/调查假设/策略调整，以及 AgentDecision 的策略化字段；
-- 不删除既有索引、不改动既有列默认值（与 V2.8 线上结构保持兼容）。

-- AlterTable
ALTER TABLE "AgentDecision" ADD COLUMN     "conditions" JSONB,
ADD COLUMN     "decisionType" TEXT NOT NULL DEFAULT 'insufficient_data',
ADD COLUMN     "nextActions" JSONB,
ADD COLUMN     "riskAssessment" JSONB,
ADD COLUMN     "strategyPlanId" TEXT;

-- CreateTable
CREATE TABLE "StrategyPlan" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "investigationId" TEXT,
    "cityAdcode" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "scope" JSONB NOT NULL,
    "constraints" JSONB NOT NULL,
    "focus" JSONB NOT NULL,
    "stopConditions" JSONB NOT NULL,
    "expectedOutputs" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "round" INTEGER NOT NULL DEFAULT 0,
    "maxRounds" INTEGER NOT NULL DEFAULT 3,
    "maxToolCalls" INTEGER NOT NULL DEFAULT 18,
    "timeBudgetMs" INTEGER NOT NULL DEFAULT 180000,
    "source" TEXT NOT NULL DEFAULT 'deterministic',
    "summary" TEXT,
    "blockedReason" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyTask" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "strategyId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "hypothesisCode" TEXT,
    "requiredTools" JSONB NOT NULL,
    "dependencies" JSONB NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 50,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "successCriteria" JSONB NOT NULL,
    "stopConditions" JSONB NOT NULL,
    "evidenceIds" JSONB,
    "round" INTEGER NOT NULL DEFAULT 0,
    "orderIndex" INTEGER NOT NULL,
    "summary" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvestigationHypothesis" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'rule',
    "verificationCriteria" JSONB NOT NULL,
    "toolsPlanned" JSONB NOT NULL,
    "toolsExecuted" JSONB,
    "supportingEvidenceIds" JSONB,
    "opposingEvidenceIds" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "conclusion" TEXT,
    "confidence" TEXT NOT NULL DEFAULT 'low',
    "unresolved" JSONB,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvestigationHypothesis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyAdjustment" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "trigger" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "beforePlan" JSONB NOT NULL,
    "afterPlan" JSONB NOT NULL,
    "triggerEvidenceIds" JSONB,
    "toolCallId" TEXT,
    "modelCall" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StrategyPlan_taskId_key" ON "StrategyPlan"("taskId");

-- CreateIndex
CREATE INDEX "StrategyPlan_investigationId_idx" ON "StrategyPlan"("investigationId");

-- CreateIndex
CREATE INDEX "StrategyPlan_cityAdcode_createdAt_idx" ON "StrategyPlan"("cityAdcode", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyTask_planId_status_idx" ON "StrategyTask"("planId", "status");

-- CreateIndex
CREATE INDEX "StrategyTask_taskId_idx" ON "StrategyTask"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyTask_planId_strategyId_key" ON "StrategyTask"("planId", "strategyId");

-- CreateIndex
CREATE INDEX "InvestigationHypothesis_planId_status_idx" ON "InvestigationHypothesis"("planId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "InvestigationHypothesis_taskId_code_key" ON "InvestigationHypothesis"("taskId", "code");

-- CreateIndex
CREATE INDEX "StrategyAdjustment_planId_createdAt_idx" ON "StrategyAdjustment"("planId", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyAdjustment_taskId_idx" ON "StrategyAdjustment"("taskId");

-- AddForeignKey
ALTER TABLE "StrategyPlan" ADD CONSTRAINT "StrategyPlan_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyTask" ADD CONSTRAINT "StrategyTask_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StrategyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestigationHypothesis" ADD CONSTRAINT "InvestigationHypothesis_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StrategyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyAdjustment" ADD CONSTRAINT "StrategyAdjustment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "StrategyPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
