-- V2.9 Phase 2.1：区分真正的策略调整与普通工具调用建议
ALTER TABLE "StrategyAdjustment"
  ADD COLUMN "eventType" TEXT NOT NULL DEFAULT 'strategy_change';

-- 历史兼容：Phase 2 模型路径把每次 Tool Calling 都写成 trigger=model_tool_call，
-- 这些记录本质是工具调用建议，不是策略改变；保留记录，仅修正事件语义。
UPDATE "StrategyAdjustment"
SET "eventType" = 'tool_invocation'
WHERE "trigger" = 'model_tool_call'
  AND "source" = 'model';

CREATE INDEX "StrategyAdjustment_planId_eventType_round_idx"
  ON "StrategyAdjustment"("planId", "eventType", "round");
