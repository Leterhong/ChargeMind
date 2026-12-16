-- V2.11：模型配置按访问者隔离，禁用历史全局配置，避免公共部署共享同一把模型 Key
ALTER TABLE "ModelConfig"
  ADD COLUMN IF NOT EXISTS "visitorId" TEXT,
  ADD COLUMN IF NOT EXISTS "scope" TEXT NOT NULL DEFAULT 'visitor';

-- 历史配置原本是单管理员共享配置：保留密文但不允许继续被访问者使用。
-- 管理员需要在浏览器中重新录入自己的模型配置，才会生成新的 visitor-scoped 配置。
UPDATE "ModelConfig"
SET "scope" = 'legacy_global', "enabled" = false
WHERE "visitorId" IS NULL;

CREATE INDEX IF NOT EXISTS "ModelConfig_visitorId_enabled_idx" ON "ModelConfig"("visitorId", "enabled");
CREATE INDEX IF NOT EXISTS "ModelConfig_scope_idx" ON "ModelConfig"("scope");
