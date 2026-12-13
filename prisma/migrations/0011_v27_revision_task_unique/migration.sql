-- V2.7 Phase 1 补丁：AgentRequirementRevision.taskId 唯一（Prisma schema @unique）
CREATE UNIQUE INDEX IF NOT EXISTS "AgentRequirementRevision_taskId_key"
  ON "AgentRequirementRevision"("taskId");
