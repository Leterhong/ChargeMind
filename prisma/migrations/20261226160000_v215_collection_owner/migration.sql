-- 个人 BYOK 采集任务：记录使用哪一位访问者的高德 Web 服务 Key（不存 Key 明文）
ALTER TABLE "CollectionTask" ADD COLUMN IF NOT EXISTS "ownerKey" TEXT;
CREATE INDEX IF NOT EXISTS "CollectionTask_ownerKey_idx" ON "CollectionTask"("ownerKey");
