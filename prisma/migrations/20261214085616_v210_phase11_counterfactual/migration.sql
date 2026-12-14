-- CreateTable
CREATE TABLE "CounterfactualScenario" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "sourceReflectionId" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "baselineSnapshotId" TEXT NOT NULL,
    "baselineFingerprint" TEXT NOT NULL,
    "scenarioType" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "assumptions" JSONB NOT NULL,
    "constraints" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "inputHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CounterfactualScenario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CounterfactualAnalysis" (
    "id" TEXT NOT NULL,
    "scenarioId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "version" INTEGER NOT NULL,
    "inputFingerprint" TEXT NOT NULL,
    "baselineSnapshotId" TEXT NOT NULL,
    "baselineMetrics" JSONB NOT NULL,
    "alternativePlan" JSONB NOT NULL,
    "deterministicComparison" JSONB NOT NULL,
    "comparisonResult" TEXT,
    "structuredResult" JSONB,
    "rawModelOutput" TEXT,
    "modelConfigId" TEXT,
    "modelProvider" TEXT,
    "modelName" TEXT,
    "promptVersion" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "latencyMs" INTEGER,
    "validationStatus" TEXT NOT NULL DEFAULT 'pending',
    "validationErrors" JSONB,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CounterfactualAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CounterfactualScenario_taskId_createdAt_idx" ON "CounterfactualScenario"("taskId", "createdAt");

-- CreateIndex
CREATE INDEX "CounterfactualScenario_sourceReflectionId_idx" ON "CounterfactualScenario"("sourceReflectionId");

-- CreateIndex
CREATE INDEX "CounterfactualScenario_cityAdcode_status_idx" ON "CounterfactualScenario"("cityAdcode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CounterfactualScenario_taskId_inputHash_key" ON "CounterfactualScenario"("taskId", "inputHash");

-- CreateIndex
CREATE INDEX "CounterfactualAnalysis_scenarioId_status_createdAt_idx" ON "CounterfactualAnalysis"("scenarioId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CounterfactualAnalysis_baselineSnapshotId_idx" ON "CounterfactualAnalysis"("baselineSnapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "CounterfactualAnalysis_scenarioId_version_key" ON "CounterfactualAnalysis"("scenarioId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "CounterfactualAnalysis_scenarioId_inputFingerprint_key" ON "CounterfactualAnalysis"("scenarioId", "inputFingerprint");

-- AddForeignKey
ALTER TABLE "CounterfactualScenario" ADD CONSTRAINT "CounterfactualScenario_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CounterfactualScenario" ADD CONSTRAINT "CounterfactualScenario_sourceReflectionId_fkey" FOREIGN KEY ("sourceReflectionId") REFERENCES "StrategyReflection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CounterfactualAnalysis" ADD CONSTRAINT "CounterfactualAnalysis_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "CounterfactualScenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
