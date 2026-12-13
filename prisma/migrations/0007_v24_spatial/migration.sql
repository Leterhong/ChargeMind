-- V2.4 统一空间智能分析引擎：任务、结果（缓存）、机会区域
-- 原则：只新增表与索引，不改动已有结构与数据。

CREATE TABLE "SpatialAnalysisTask" (
    "id" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "algorithmVersion" TEXT NOT NULL,
    "dataFingerprint" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "resultId" TEXT,
    "error" TEXT,
    "heartbeatAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpatialAnalysisTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SpatialAnalysisTask_cityAdcode_kind_idx" ON "SpatialAnalysisTask"("cityAdcode", "kind");
CREATE INDEX "SpatialAnalysisTask_status_idx" ON "SpatialAnalysisTask"("status");
CREATE INDEX "SpatialAnalysisTask_cacheKey_idx" ON "SpatialAnalysisTask"("cacheKey");

CREATE TABLE "SpatialAnalysisResult" (
    "id" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "algorithmVersion" TEXT NOT NULL,
    "dataFingerprint" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "completeness" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpatialAnalysisResult_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SpatialAnalysisResult_cacheKey_key" ON "SpatialAnalysisResult"("cacheKey");
CREATE INDEX "SpatialAnalysisResult_cityAdcode_kind_idx" ON "SpatialAnalysisResult"("cityAdcode", "kind");
CREATE INDEX "SpatialAnalysisResult_createdAt_idx" ON "SpatialAnalysisResult"("createdAt");

CREATE TABLE "SpatialOpportunityArea" (
    "id" TEXT NOT NULL,
    "resultId" TEXT NOT NULL,
    "cityAdcode" TEXT NOT NULL,
    "districtAdcode" TEXT,
    "centerLng" DOUBLE PRECISION NOT NULL,
    "centerLat" DOUBLE PRECISION NOT NULL,
    "gridRow" INTEGER NOT NULL,
    "gridCol" INTEGER NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "grade" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "evaluable" BOOLEAN NOT NULL DEFAULT true,
    "metrics" JSONB NOT NULL,
    "reasons" JSONB NOT NULL,
    "risks" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpatialOpportunityArea_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SpatialOpportunityArea_resultId_idx" ON "SpatialOpportunityArea"("resultId");
CREATE INDEX "SpatialOpportunityArea_cityAdcode_grade_idx" ON "SpatialOpportunityArea"("cityAdcode", "grade");
