-- V2.3 历史数据城市归属回填（第 6 步）
-- 原则：只做「能可靠判断」的回填，无法判断的保持 NULL 并输出异常清单，禁止猜测。

-- Simulation 有 candidateId → 继承候选城市（可靠）
UPDATE "Simulation" s SET "cityKey" = c."cityKey"
FROM "Candidate" c
WHERE s."candidateId" = c."id" AND s."cityKey" IS NULL;

-- Report 无候选但有 cityKey 为空的（区域级报告）不猜测，保持 NULL。
-- AgentToolCall / ApiCallLog 历史记录无可靠城市来源，保持 NULL（V2.3 起新记录由工具层写入）。
-- 未归属清单由迁移统计脚本 scripts/verify-v23-migration.ts 输出，不在此删除任何数据。
