-- V2.9 Phase 2：AI 反向复核独立预算（避免与调整建议共用计数导致复核被挤占）

ALTER TABLE "StrategyPlan"
ADD COLUMN "maxChallengeCalls" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "challengeCalls" INTEGER NOT NULL DEFAULT 0;
