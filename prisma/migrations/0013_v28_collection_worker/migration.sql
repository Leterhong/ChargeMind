-- V2.8 4A/4B/4C：持久化采集 Worker、检查点、配额、快照、变更、调度
ALTER TABLE "CollectionTask"
  ADD COLUMN IF NOT EXISTS "cityName" TEXT,
  ADD COLUMN IF NOT EXISTS "scopeType" TEXT NOT NULL DEFAULT 'city',
  ADD COLUMN IF NOT EXISTS "priority" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "currentUnit" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "workerId" TEXT,
  ADD COLUMN IF NOT EXISTS "leaseUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastSuccessAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastError" TEXT,
  ADD COLUMN IF NOT EXISTS "dataVersion" TEXT NOT NULL DEFAULT 'v1',
  ADD COLUMN IF NOT EXISTS "stopReason" TEXT,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "Poi"
  ADD COLUMN IF NOT EXISTS "rawPayload" JSONB,
  ADD COLUMN IF NOT EXISTS "fingerprint" TEXT,
  ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active';

CREATE INDEX IF NOT EXISTS "CollectionTask_status_leaseUntil_priority_idx" ON "CollectionTask"("status", "leaseUntil", "priority");
CREATE INDEX IF NOT EXISTS "CollectionTask_workerId_idx" ON "CollectionTask"("workerId");
CREATE INDEX IF NOT EXISTS "Poi_cityKey_status_lastSeenAt_idx" ON "Poi"("cityKey", "status", "lastSeenAt");

CREATE TABLE IF NOT EXISTS "CollectionWorker" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "hostname" TEXT NOT NULL,
  "pid" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'starting',
  "currentTaskId" TEXT,
  "processed" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CollectionWorker_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CollectionWorker_status_heartbeatAt_idx" ON "CollectionWorker"("status", "heartbeatAt");

CREATE TABLE IF NOT EXISTS "CollectionCheckpoint" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "unitIndex" INTEGER NOT NULL,
  "page" INTEGER NOT NULL DEFAULT 1,
  "cellLng" DOUBLE PRECISION NOT NULL,
  "cellLat" DOUBLE PRECISION NOT NULL,
  "category" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "requestCount" INTEGER NOT NULL DEFAULT 0,
  "poiCount" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CollectionCheckpoint_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CollectionCheckpoint_taskId_unitIndex_page_key" ON "CollectionCheckpoint"("taskId", "unitIndex", "page");
CREATE INDEX IF NOT EXISTS "CollectionCheckpoint_taskId_status_idx" ON "CollectionCheckpoint"("taskId", "status");

CREATE TABLE IF NOT EXISTS "CollectionAttempt" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "workerId" TEXT,
  "attemptNo" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "unitsDone" INTEGER NOT NULL DEFAULT 0,
  "error" TEXT,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "CollectionAttempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CollectionAttempt_taskId_attemptNo_idx" ON "CollectionAttempt"("taskId", "attemptNo");

CREATE TABLE IF NOT EXISTS "CollectionLog" (
  "id" TEXT NOT NULL,
  "taskId" TEXT,
  "workerId" TEXT,
  "level" TEXT NOT NULL DEFAULT 'info',
  "message" TEXT NOT NULL,
  "detail" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CollectionLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CollectionLog_taskId_createdAt_idx" ON "CollectionLog"("taskId", "createdAt");
CREATE INDEX IF NOT EXISTS "CollectionLog_createdAt_idx" ON "CollectionLog"("createdAt");

CREATE TABLE IF NOT EXISTS "DataSourceQuota" (
  "id" TEXT NOT NULL DEFAULT 'amap_webservice',
  "minuteLimit" INTEGER NOT NULL DEFAULT 60,
  "dayLimit" INTEGER NOT NULL DEFAULT 5000,
  "concurrencyLimit" INTEGER NOT NULL DEFAULT 2,
  "minuteWindow" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "minuteUsed" INTEGER NOT NULL DEFAULT 0,
  "dayWindow" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dayUsed" INTEGER NOT NULL DEFAULT 0,
  "disabledUntil" TIMESTAMP(3),
  "lastError" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataSourceQuota_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CityDataSnapshot" (
  "id" TEXT NOT NULL,
  "cityAdcode" TEXT NOT NULL,
  "dataVersion" TEXT NOT NULL,
  "taskId" TEXT,
  "poiCount" INTEGER NOT NULL,
  "categoryCounts" JSONB NOT NULL,
  "quality" JSONB NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CityDataSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CityDataSnapshot_cityAdcode_dataVersion_key" ON "CityDataSnapshot"("cityAdcode", "dataVersion");
CREATE INDEX IF NOT EXISTS "CityDataSnapshot_cityAdcode_createdAt_idx" ON "CityDataSnapshot"("cityAdcode", "createdAt");

CREATE TABLE IF NOT EXISTS "PoiChange" (
  "id" TEXT NOT NULL,
  "poiId" TEXT NOT NULL,
  "cityAdcode" TEXT NOT NULL,
  "taskId" TEXT,
  "changeType" TEXT NOT NULL,
  "before" JSONB,
  "after" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PoiChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PoiChange_cityAdcode_createdAt_idx" ON "PoiChange"("cityAdcode", "createdAt");
CREATE INDEX IF NOT EXISTS "PoiChange_poiId_idx" ON "PoiChange"("poiId");
CREATE INDEX IF NOT EXISTS "PoiChange_taskId_idx" ON "PoiChange"("taskId");

CREATE TABLE IF NOT EXISTS "CollectionSchedule" (
  "id" TEXT NOT NULL,
  "cityAdcode" TEXT NOT NULL,
  "districtAdcode" TEXT,
  "categories" JSONB NOT NULL,
  "cadence" TEXT NOT NULL DEFAULT 'daily',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "nextRunAt" TIMESTAMP(3) NOT NULL,
  "lastRunAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CollectionSchedule_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CollectionSchedule_enabled_nextRunAt_idx" ON "CollectionSchedule"("enabled", "nextRunAt");
CREATE INDEX IF NOT EXISTS "CollectionSchedule_cityAdcode_idx" ON "CollectionSchedule"("cityAdcode");
