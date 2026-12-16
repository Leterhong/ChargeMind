-- V2.11 security hardening: per-visitor ownership for user-generated workspace data.
-- NULL is treated as legacy/admin-created data and is only visible to administrators.

ALTER TABLE "Investigation" ADD COLUMN "ownerKey" TEXT;
ALTER TABLE "AgentTask" ADD COLUMN "ownerKey" TEXT;
ALTER TABLE "ChatSession" ADD COLUMN "ownerKey" TEXT;
ALTER TABLE "Report" ADD COLUMN "ownerKey" TEXT;
ALTER TABLE "Simulation" ADD COLUMN "ownerKey" TEXT;
ALTER TABLE "SpatialAnalysisTask" ADD COLUMN "ownerKey" TEXT;

CREATE INDEX "Investigation_ownerKey_idx" ON "Investigation"("ownerKey");
CREATE INDEX "AgentTask_ownerKey_idx" ON "AgentTask"("ownerKey");
CREATE INDEX "ChatSession_ownerKey_idx" ON "ChatSession"("ownerKey");
CREATE INDEX "Report_ownerKey_idx" ON "Report"("ownerKey");
CREATE INDEX "Simulation_ownerKey_idx" ON "Simulation"("ownerKey");
CREATE INDEX "SpatialAnalysisTask_ownerKey_idx" ON "SpatialAnalysisTask"("ownerKey");
