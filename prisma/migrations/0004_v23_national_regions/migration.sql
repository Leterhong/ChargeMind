-- V2.3 全国城市体系：行政区划、边界、城市数据集、采集任务、分析留痕
-- 原则：只加表/加列与精确值迁移，不删除、不改类型、不猜测归属。
-- 城市标识：cityKey 值由旧语义（shenzhen/chengdu/hangzhou）统一迁移为 6 位市级 adcode。

-- ========== 1. 全国行政区划 ==========
CREATE TABLE "AdministrativeRegion" (
    "adcode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT,
    "pinyin" TEXT,
    "initials" TEXT,
    "level" TEXT NOT NULL,
    "parentAdcode" TEXT,
    "centerLng" DOUBLE PRECISION,
    "centerLat" DOUBLE PRECISION,
    "citycode" TEXT,
    "boundaryRef" TEXT,
    "source" TEXT NOT NULL DEFAULT 'amap_district',
    "datasetVersion" TEXT NOT NULL,
    "dataConfidence" TEXT NOT NULL DEFAULT 'full',
    "unsupportedReason" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "deprecatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdministrativeRegion_pkey" PRIMARY KEY ("adcode")
);

CREATE INDEX "AdministrativeRegion_level_idx" ON "AdministrativeRegion"("level");
CREATE INDEX "AdministrativeRegion_parentAdcode_idx" ON "AdministrativeRegion"("parentAdcode");
CREATE INDEX "AdministrativeRegion_name_idx" ON "AdministrativeRegion"("name");
CREATE INDEX "AdministrativeRegion_pinyin_idx" ON "AdministrativeRegion"("pinyin");
CREATE INDEX "AdministrativeRegion_initials_idx" ON "AdministrativeRegion"("initials");
CREATE INDEX "AdministrativeRegion_level_parentAdcode_idx" ON "AdministrativeRegion"("level", "parentAdcode");

-- ========== 2. 行政区划边界 ==========
CREATE TABLE "RegionBoundary" (
    "adcode" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'amap_polyline',
    "polyline" TEXT NOT NULL,
    "pointCount" INTEGER NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "simplified" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'amap_district',
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RegionBoundary_pkey" PRIMARY KEY ("adcode")
);

-- ========== 3. 城市独立数据集 ==========
CREATE TABLE "CityDataset" (
    "id" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "businessType" TEXT NOT NULL DEFAULT 'charging',
    "datasetVersion" TEXT NOT NULL DEFAULT 'v1',
    "status" TEXT NOT NULL DEFAULT 'not_started',
    "recordCount" INTEGER NOT NULL DEFAULT 0,
    "candidatesCount" INTEGER NOT NULL DEFAULT 0,
    "categoryCounts" JSONB,
    "completeness" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sourceSummary" JSONB,
    "failedCategories" JSONB,
    "missingCategories" JSONB,
    "lastCollectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CityDataset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CityDataset_cityAdcode_businessType_key" ON "CityDataset"("cityAdcode", "businessType");
CREATE INDEX "CityDataset_status_idx" ON "CityDataset"("status");
CREATE INDEX "CityDataset_lastCollectedAt_idx" ON "CityDataset"("lastCollectedAt");

-- ========== 4. 采集任务 ==========
CREATE TABLE "CollectionTask" (
    "id" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "districtAdcode" TEXT,
    "businessType" TEXT NOT NULL DEFAULT 'charging',
    "categories" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "totalUnits" INTEGER NOT NULL DEFAULT 0,
    "doneUnits" INTEGER NOT NULL DEFAULT 0,
    "failedUnits" INTEGER NOT NULL DEFAULT 0,
    "poiUpserted" INTEGER NOT NULL DEFAULT 0,
    "cacheHits" INTEGER NOT NULL DEFAULT 0,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "errorSummary" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "heartbeatAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectionTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CollectionTask_cityAdcode_status_idx" ON "CollectionTask"("cityAdcode", "status");
CREATE INDEX "CollectionTask_status_idx" ON "CollectionTask"("status");
CREATE INDEX "CollectionTask_createdAt_idx" ON "CollectionTask"("createdAt");

-- ========== 5. 空间分析留痕 ==========
CREATE TABLE "AnalysisRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "datasetVersion" TEXT,
    "params" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalysisRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AnalysisRun_cityAdcode_kind_idx" ON "AnalysisRun"("cityAdcode", "kind");
CREATE INDEX "AnalysisRun_createdAt_idx" ON "AnalysisRun"("createdAt");

-- ========== 6. 现有业务表补列 ==========
ALTER TABLE "Poi" ADD COLUMN "datasetVersion" TEXT;
ALTER TABLE "Poi" ADD COLUMN "collectedFromTask" TEXT;
CREATE INDEX "Poi_datasetVersion_idx" ON "Poi"("datasetVersion");

ALTER TABLE "Candidate" ADD COLUMN "districtAdcode" TEXT;
CREATE INDEX "Candidate_districtAdcode_idx" ON "Candidate"("districtAdcode");

ALTER TABLE "Simulation" ADD COLUMN "cityKey" TEXT;
CREATE INDEX "Simulation_cityKey_idx" ON "Simulation"("cityKey");

ALTER TABLE "AgentToolCall" ADD COLUMN "cityKey" TEXT;
CREATE INDEX "AgentToolCall_cityKey_idx" ON "AgentToolCall"("cityKey");

ALTER TABLE "ApiCallLog" ADD COLUMN "cityKey" TEXT;
ALTER TABLE "ApiCallLog" ADD COLUMN "taskId" TEXT;
CREATE INDEX "ApiCallLog_cityKey_idx" ON "ApiCallLog"("cityKey");
CREATE INDEX "ApiCallLog_taskId_idx" ON "ApiCallLog"("taskId");

-- ========== 7. cityKey 值域迁移：旧英文字段值 → 市级 adcode ==========
-- 只做精确映射，未识别值保持原样（不默认归入深圳；遗留清单由迁移统计脚本输出）。
UPDATE "Poi" SET "cityKey" = '440300' WHERE "cityKey" = 'shenzhen';
UPDATE "Poi" SET "cityKey" = '510100' WHERE "cityKey" = 'chengdu';
UPDATE "Poi" SET "cityKey" = '330100' WHERE "cityKey" = 'hangzhou';

UPDATE "Candidate" SET "cityKey" = '440300' WHERE "cityKey" = 'shenzhen';
UPDATE "Candidate" SET "cityKey" = '510100' WHERE "cityKey" = 'chengdu';
UPDATE "Candidate" SET "cityKey" = '330100' WHERE "cityKey" = 'hangzhou';

UPDATE "SupplySnapshot" SET "cityKey" = '440300' WHERE "cityKey" = 'shenzhen';
UPDATE "SupplySnapshot" SET "cityKey" = '510100' WHERE "cityKey" = 'chengdu';
UPDATE "SupplySnapshot" SET "cityKey" = '330100' WHERE "cityKey" = 'hangzhou';

UPDATE "Report" SET "cityKey" = '440300' WHERE "cityKey" = 'shenzhen';
UPDATE "Report" SET "cityKey" = '510100' WHERE "cityKey" = 'chengdu';
UPDATE "Report" SET "cityKey" = '330100' WHERE "cityKey" = 'hangzhou';

-- POI 的 adcode 为空但城市已知时，用城市码补齐（不改动已有 adcode）
UPDATE "Poi" SET "adcode" = "cityKey" WHERE "adcode" IS NULL AND "cityKey" IS NOT NULL;
