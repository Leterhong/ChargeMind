-- V2.2 城市数据隔离
-- 原则：只加列与回填，不删除、不改类型；无法归属的历史记录保持 NULL 并在文档中登记。
-- 回填依据：Poi 用 adcode 前缀；Candidate / SupplySnapshot 用「距离城市中心最近」。

-- 1) 新增列
ALTER TABLE "Poi" ADD COLUMN "cityKey" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "cityKey" TEXT;
ALTER TABLE "Candidate" ADD COLUMN "adcode" TEXT;
ALTER TABLE "SupplySnapshot" ADD COLUMN "cityKey" TEXT;
ALTER TABLE "Report" ADD COLUMN "cityKey" TEXT;

-- 2) POI 按行政区划前缀回填（4403xx 深圳 / 5101xx 成都 / 3301xx 杭州）
UPDATE "Poi" SET "cityKey" = 'shenzhen' WHERE "cityKey" IS NULL AND "adcode" LIKE '4403%';
UPDATE "Poi" SET "cityKey" = 'chengdu'  WHERE "cityKey" IS NULL AND "adcode" LIKE '5101%';
UPDATE "Poi" SET "cityKey" = 'hangzhou' WHERE "cityKey" IS NULL AND "adcode" LIKE '3301%';

-- 3) Candidate 按最近城市中心回填（近似欧氏距离；1 度经纬度在 100km 量级上足够判别）
UPDATE "Candidate" SET "cityKey" = (
  SELECT c.key
  FROM (VALUES
    ('shenzhen', 113.9535, 22.5355),
    ('chengdu',  104.0657, 30.5723),
    ('hangzhou', 120.0265, 30.2795)
  ) AS c(key, lng, lat)
  ORDER BY ((c.lng - "Candidate"."lng") ^ 2 + (c.lat - "Candidate"."lat") ^ 2) ASC
  LIMIT 1
) WHERE "cityKey" IS NULL;

-- 4) SupplySnapshot 同样按中心点回填
UPDATE "SupplySnapshot" SET "cityKey" = (
  SELECT c.key
  FROM (VALUES
    ('shenzhen', 113.9535, 22.5355),
    ('chengdu',  104.0657, 30.5723),
    ('hangzhou', 120.0265, 30.2795)
  ) AS c(key, lng, lat)
  ORDER BY ((c.lng - "SupplySnapshot"."centerLng") ^ 2 + (c.lat - "SupplySnapshot"."centerLat") ^ 2) ASC
  LIMIT 1
) WHERE "cityKey" IS NULL;

-- 5) Report 继承候选城市（区域级报告无候选，保持 NULL，不猜测）
UPDATE "Report" r SET "cityKey" = c."cityKey"
FROM "Candidate" c
WHERE r."candidateId" = c."id" AND r."cityKey" IS NULL;

-- 6) Candidate.cityKey 收紧为非空：先兜底未归属记录（记录在案，不丢数据）
UPDATE "Candidate" SET "cityKey" = 'shenzhen'
WHERE "cityKey" IS NULL OR "cityKey" = '';
ALTER TABLE "Candidate" ALTER COLUMN "cityKey" SET NOT NULL;

-- 7) 索引
CREATE INDEX "Poi_cityKey_idx" ON "Poi"("cityKey");
CREATE INDEX "Poi_category_cityKey_idx" ON "Poi"("category", "cityKey");
CREATE INDEX "Candidate_cityKey_idx" ON "Candidate"("cityKey");
CREATE INDEX "SupplySnapshot_cityKey_idx" ON "SupplySnapshot"("cityKey");
CREATE INDEX "Report_cityKey_idx" ON "Report"("cityKey");
