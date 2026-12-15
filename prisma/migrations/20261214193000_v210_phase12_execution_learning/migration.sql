-- Phase 1.2: Strategy Execution & Outcome Learning Engine
-- Additive-only migration. The generated diff also proposed destructive drift cleanup; those statements were removed.

-- CreateTable
CREATE TABLE "StrategyApproval" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "analysisVersion" INTEGER NOT NULL,
    "analysisInputFingerprint" TEXT NOT NULL,
    "baselineFingerprint" TEXT NOT NULL,
    "alternativePlanHash" TEXT NOT NULL,
    "alternativePlan" JSONB NOT NULL,
    "executionLimits" JSONB NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyExecution" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "approvalId" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "planHash" TEXT NOT NULL,
    "planSnapshot" JSONB NOT NULL,
    "approvalSnapshot" JSONB NOT NULL,
    "baselineMetrics" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyExecutionCall" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "strategyTaskId" TEXT,
    "tool" TEXT NOT NULL,
    "args" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "resultSummary" TEXT,
    "resultData" JSONB,
    "evidence" JSONB,
    "sources" JSONB,
    "isSimulated" BOOLEAN NOT NULL DEFAULT false,
    "errorMessage" TEXT,
    "durationMs" INTEGER,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyExecutionCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyOutcome" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "baselineMetrics" JSONB NOT NULL,
    "plannedMetrics" JSONB NOT NULL,
    "actualMetrics" JSONB NOT NULL,
    "differences" JSONB NOT NULL,
    "resultSummary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyOutcome_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyEffectiveness" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "dimensions" JSONB NOT NULL,
    "reasons" JSONB NOT NULL,
    "supportingEvidence" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StrategyEffectiveness_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StrategyLearningRecord" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "scenarioId" TEXT,
    "approvalId" TEXT,
    "executionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'candidate',
    "title" TEXT NOT NULL,
    "originalStrategy" JSONB NOT NULL,
    "alternativeStrategy" JSONB NOT NULL,
    "observedResult" JSONB NOT NULL,
    "effectivenessResult" TEXT NOT NULL,
    "supportingEvidence" JSONB NOT NULL,
    "failureReason" TEXT,
    "applicableConditions" JSONB NOT NULL,
    "inapplicableConditions" JSONB NOT NULL,
    "businessScenario" TEXT NOT NULL,
    "dataVersion" TEXT,
    "confidence" TEXT NOT NULL DEFAULT 'unknown',
    "validationStatus" TEXT NOT NULL DEFAULT 'candidate',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StrategyLearningRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StrategyApproval_taskId_status_createdAt_idx" ON "StrategyApproval"("taskId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyApproval_cityAdcode_status_idx" ON "StrategyApproval"("cityAdcode", "status");

-- CreateIndex
CREATE INDEX "StrategyApproval_scenarioId_createdAt_idx" ON "StrategyApproval"("scenarioId", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyApproval_analysisId_idx" ON "StrategyApproval"("analysisId");

-- CreateIndex
CREATE INDEX "StrategyExecution_taskId_status_createdAt_idx" ON "StrategyExecution"("taskId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyExecution_cityAdcode_status_idx" ON "StrategyExecution"("cityAdcode", "status");

-- CreateIndex
CREATE INDEX "StrategyExecution_scenarioId_createdAt_idx" ON "StrategyExecution"("scenarioId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyExecution_approvalId_attempt_key" ON "StrategyExecution"("approvalId", "attempt");

-- CreateIndex
CREATE INDEX "StrategyExecutionCall_executionId_status_idx" ON "StrategyExecutionCall"("executionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyExecutionCall_executionId_stepIndex_key" ON "StrategyExecutionCall"("executionId", "stepIndex");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyOutcome_executionId_key" ON "StrategyOutcome"("executionId");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyEffectiveness_executionId_key" ON "StrategyEffectiveness"("executionId");

-- CreateIndex
CREATE UNIQUE INDEX "StrategyLearningRecord_executionId_key" ON "StrategyLearningRecord"("executionId");

-- CreateIndex
CREATE INDEX "StrategyLearningRecord_taskId_status_createdAt_idx" ON "StrategyLearningRecord"("taskId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StrategyLearningRecord_cityAdcode_status_idx" ON "StrategyLearningRecord"("cityAdcode", "status");

-- CreateIndex
CREATE INDEX "StrategyLearningRecord_approvalId_idx" ON "StrategyLearningRecord"("approvalId");

-- AddForeignKey
ALTER TABLE "StrategyApproval" ADD CONSTRAINT "StrategyApproval_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyApproval" ADD CONSTRAINT "StrategyApproval_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "CounterfactualScenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyApproval" ADD CONSTRAINT "StrategyApproval_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "CounterfactualAnalysis"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyExecution" ADD CONSTRAINT "StrategyExecution_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyExecution" ADD CONSTRAINT "StrategyExecution_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "CounterfactualScenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyExecution" ADD CONSTRAINT "StrategyExecution_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "StrategyApproval"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyExecutionCall" ADD CONSTRAINT "StrategyExecutionCall_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "StrategyExecution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyOutcome" ADD CONSTRAINT "StrategyOutcome_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "StrategyExecution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyEffectiveness" ADD CONSTRAINT "StrategyEffectiveness_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "StrategyExecution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyLearningRecord" ADD CONSTRAINT "StrategyLearningRecord_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyLearningRecord" ADD CONSTRAINT "StrategyLearningRecord_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "CounterfactualScenario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyLearningRecord" ADD CONSTRAINT "StrategyLearningRecord_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "StrategyApproval"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StrategyLearningRecord" ADD CONSTRAINT "StrategyLearningRecord_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "StrategyExecution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

