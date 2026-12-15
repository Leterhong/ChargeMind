-- Phase 1.2: record AgentTask status before/after execution for audit only.
ALTER TABLE "StrategyExecution" ADD COLUMN "taskStatusBefore" TEXT;
ALTER TABLE "StrategyExecution" ADD COLUMN "taskStatusAfter" TEXT;
