-- V2.7 Phase 1：投资调查、调查版本、需求变更记录、报告归属

CREATE TABLE IF NOT EXISTS "Investigation" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "cityAdcode" TEXT NOT NULL,
  "cityName" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "rootRequirement" JSONB NOT NULL,
  "currentRevision" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Investigation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AgentRequirementRevision" (
  "id" TEXT NOT NULL,
  "investigationId" TEXT NOT NULL,
  "taskId" TEXT,
  "revision" INTEGER NOT NULL,
  "previousRequirement" JSONB,
  "currentRequirement" JSONB NOT NULL,
  "changedFields" JSONB NOT NULL,
  "changeSummary" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentRequirementRevision_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "AgentTask"
  ADD COLUMN IF NOT EXISTS "investigationId" TEXT,
  ADD COLUMN IF NOT EXISTS "parentTaskId" TEXT,
  ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "rawInput" TEXT,
  ADD COLUMN IF NOT EXISTS "requirementVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "datasetVersion" TEXT,
  ADD COLUMN IF NOT EXISTS "dataFingerprint" TEXT;

ALTER TABLE "Report"
  ADD COLUMN IF NOT EXISTS "taskId" TEXT,
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "supersedesId" TEXT;

-- 只回填“明确关系”的报告：AgentTask.reportId 直接指向该报告；不按城市/名称/时间猜测
UPDATE "Report" r
SET "taskId" = t."id", "version" = 1
FROM "AgentTask" t
WHERE t."reportId" = r."id" AND r."taskId" IS NULL;

CREATE INDEX IF NOT EXISTS "Investigation_cityAdcode_updatedAt_idx" ON "Investigation"("cityAdcode", "updatedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "AgentRequirementRevision_investigationId_revision_key" ON "AgentRequirementRevision"("investigationId", "revision");
CREATE INDEX IF NOT EXISTS "AgentRequirementRevision_investigationId_revision_idx" ON "AgentRequirementRevision"("investigationId", "revision");
CREATE UNIQUE INDEX IF NOT EXISTS "AgentTask_investigationId_revision_key" ON "AgentTask"("investigationId", "revision");
CREATE INDEX IF NOT EXISTS "AgentTask_investigationId_revision_idx" ON "AgentTask"("investigationId", "revision");
CREATE INDEX IF NOT EXISTS "AgentTask_parentTaskId_idx" ON "AgentTask"("parentTaskId");
CREATE INDEX IF NOT EXISTS "Report_taskId_version_idx" ON "Report"("taskId", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "Report_taskId_version_key" ON "Report"("taskId", "version");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentTask_investigationId_fkey') THEN
    ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentTask_parentTaskId_fkey') THEN
    ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentRequirementRevision_investigationId_fkey') THEN
    ALTER TABLE "AgentRequirementRevision" ADD CONSTRAINT "AgentRequirementRevision_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "Investigation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AgentRequirementRevision_taskId_fkey') THEN
    ALTER TABLE "AgentRequirementRevision" ADD CONSTRAINT "AgentRequirementRevision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Report_taskId_fkey') THEN
    ALTER TABLE "Report" ADD CONSTRAINT "Report_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Report_supersedesId_fkey') THEN
    ALTER TABLE "Report" ADD CONSTRAINT "Report_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
