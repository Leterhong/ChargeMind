-- 默认最大输出 tokens 从 2000 提升到 4096。
-- 旧 DeepSeek V3（deepseek-chat）官方最大输出为 8K，因此这一条历史配置升到 8192；
-- 其他模型先统一升到较稳妥的 4096，用户可在设置页按供应商能力继续调高（当前上限 32000）。
ALTER TABLE "ModelConfig" ALTER COLUMN "maxTokens" SET DEFAULT 4096;
UPDATE "ModelConfig" SET "maxTokens" = 8192 WHERE "maxTokens" = 2000 AND "modelId" = 'deepseek-chat';
UPDATE "ModelConfig" SET "maxTokens" = 4096 WHERE "maxTokens" = 2000;
