-- V2.10 Phase 0：DecisionRevision 完整决策快照
-- 可空列，兼容 0018 已创建的历史 revision；不重写既有行。

ALTER TABLE "DecisionRevision" ADD COLUMN "decisionSnapshot" JSONB;
