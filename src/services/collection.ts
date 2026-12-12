import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { aroundByCategory, type RawPoi } from "@/services/amap-poi";
import { getBoundary, getRegion } from "@/services/region";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { DATASET_BUSINESS_TYPE, refreshDataset } from "@/services/city-dataset";

/**
 * 城市数据采集（V2.3 第 7 步）。
 *
 * 实现方式：数据库任务表 + 进程内 runner（单副本部署下最简可靠，不引入队列中间件）。
 * - 分片单位：网格（2500 m）× POI 类别，逐片调 `place/around`，天然分页、幂等（按 poiId upsert）。
 * - 断点续跑：任务表 `cursor` 记录下一个待处理单元，进程中断后从 cursor 继续，已完成的单元不重做。
 * - 中断恢复：`recoverInterrupted()` 把 running 且心跳超时的任务标记为 interrupted，可重试。
 * - 限频：请求间隔 RATE_LIMIT_MS，避免触发高德 QPS 限制。
 */

const CELL_M = 2500;
const AROUND_RADIUS_M = 1800;
const RATE_LIMIT_MS = 260; // 约 3.8 QPS
const HEARTBEAT_INTERVAL_UNITS = 10;
const HEARTBEAT_TIMEOUT_MS = 5 * 60 * 1000; // 5 分钟无心跳视为中断
const MAX_CELLS = 1500; // 网格上限，防止重庆级城市失控

export type CollectionStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "interrupted" | "cancelled";

export interface GridCell {
  lng: number;
  lat: number;
}

function parseLngLat(polyline: string): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (const seg of polyline.split("|")) {
    for (const pt of seg.split(";")) {
      const [lngRaw, latRaw] = pt.split(",");
      const lng = Number(lngRaw);
      const lat = Number(latRaw);
      if (Number.isFinite(lng) && Number.isFinite(lat)) pts.push([lng, lat]);
    }
  }
  return pts;
}

function bboxFromPolyline(polyline: string) {
  const pts = parseLngLat(polyline);
  if (pts.length === 0) return null;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of pts) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLng, maxLng, minLat, maxLat };
}

/**
 * 计算采集网格中心（确定性：同 adcode 同结果，保证 cursor 语义稳定）。
 * - 优先用真实边界外包框；
 * - 无边界时用中心 ± 估算范围（约 28 km 见方），并在任务里如实标注"估算范围"。
 */
export async function computeGridCells(adcode: string): Promise<{ cells: GridCell[]; estimated: boolean }> {
  const boundary = await getBoundary(adcode);
  let bbox = boundary ? bboxFromPolyline(boundary.polyline) : null;
  let estimated = false;

  if (!bbox) {
    const region = await getRegion(adcode);
    if (region?.centerLng == null || region?.centerLat == null) {
      throw new Error(`城市 ${adcode} 无中心坐标且无边界，无法生成采集网格`);
    }
    const lngHalf = 0.28;
    const latHalf = 0.2;
    bbox = { minLng: region.centerLng - lngHalf, maxLng: region.centerLng + lngHalf, minLat: region.centerLat - latHalf, maxLat: region.centerLat + latHalf };
    estimated = true;
  }

  const mPerDegLat = 111320;
  const midLat = (bbox.minLat + bbox.maxLat) / 2;
  const mPerDegLng = 111320 * Math.cos((midLat * Math.PI) / 180);

  const latStep = CELL_M / mPerDegLat;
  const lngStep = CELL_M / mPerDegLng;

  let cells: GridCell[] = [];
  let stepMul = 1;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const sLat = latStep * stepMul;
    const sLng = lngStep * stepMul;
    const cols = Math.ceil((bbox.maxLng - bbox.minLng) / sLng);
    const rows = Math.ceil((bbox.maxLat - bbox.minLat) / sLat);
    const total = cols * rows;
    if (total <= MAX_CELLS) {
      cells = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          cells.push({ lng: bbox.minLng + (c + 0.5) * sLng, lat: bbox.minLat + (r + 0.5) * sLat });
        }
      }
      break;
    }
    stepMul *= 2;
  }

  if (cells.length === 0) {
    cells = [{ lng: (bbox.minLng + bbox.maxLng) / 2, lat: (bbox.minLat + bbox.maxLat) / 2 }];
  }
  return { cells, estimated };
}

export interface CreateTaskInput {
  cityAdcode: string;
  districtAdcode?: string;
  categories: string[];
}

/** 校验类别并返回合法类别集合（去重、只认注册表） */
export function resolveCategories(keys: string[]): string[] {
  const valid = new Set(POI_CATEGORIES.map((c) => c.key));
  const out = [...new Set(keys)].filter((k) => valid.has(k));
  if (out.length === 0) throw new Error("未指定任何合法 POI 类别");
  return out;
}

export async function createTask(input: CreateTaskInput) {
  const categories = resolveCategories(input.categories);
  const scopeAdcode = input.districtAdcode ?? input.cityAdcode;
  const { cells, estimated } = await computeGridCells(scopeAdcode);
  const totalUnits = cells.length * categories.length;

  const task = await prisma.collectionTask.create({
    data: {
      cityAdcode: input.cityAdcode,
      districtAdcode: input.districtAdcode ?? null,
      businessType: DATASET_BUSINESS_TYPE,
      categories: categories,
      status: "queued",
      totalUnits,
      doneUnits: 0,
      failedUnits: 0,
      cursor: 0,
      errorSummary: estimated ? [{ note: "该行政区划无缓存边界，采集网格按中心 ± 估算范围生成" }] : undefined,
    },
  });

  // 标记数据集为采集中
  await prisma.cityDataset.upsert({
    where: { cityAdcode_businessType: { cityAdcode: input.cityAdcode, businessType: DATASET_BUSINESS_TYPE } },
    update: { status: "collecting", lastCollectedAt: new Date() },
    create: { cityAdcode: input.cityAdcode, businessType: DATASET_BUSINESS_TYPE, status: "collecting", lastCollectedAt: new Date() },
  });

  void processTask(task.id); // 异步后台执行，不阻塞创建响应
  return task;
}

async function upsertPoi(p: RawPoi, category: string, cityAdcode: string, taskId: string, fromCache: boolean) {
  const [lngRaw, latRaw] = p.location.split(",");
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

  await prisma.poi.upsert({
    where: { id: p.id },
    update: {
      name: p.name,
      category,
      lng,
      lat,
      cityKey: cityAdcode,
      adcode: p.adcode ?? null,
      source: fromCache ? "amap_cache" : "amap_webservice",
      datasetVersion: "v1",
      collectedFromTask: taskId,
      collectedAt: new Date(),
    },
    create: {
      id: p.id,
      name: p.name,
      category,
      lng,
      lat,
      cityKey: cityAdcode,
      adcode: p.adcode ?? null,
      source: fromCache ? "amap_cache" : "amap_webservice",
      datasetVersion: "v1",
      collectedFromTask: taskId,
    },
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 处理一个任务（后台异步），直至成功/失败/取消。 */
export async function processTask(taskId: string): Promise<void> {
  const task = await prisma.collectionTask.findUnique({ where: { id: taskId } });
  if (!task || task.status !== "queued" && task.status !== "running") return;

  await prisma.collectionTask.update({ where: { id: taskId }, data: { status: "running", startedAt: task.startedAt ?? new Date(), attempts: { increment: task.status === "queued" ? 1 : 0 }, heartbeatAt: new Date() } });

  const categories = resolveCategories(task.categories as string[]);
  const scopeAdcode = task.districtAdcode ?? task.cityAdcode;
  const { cells } = await computeGridCells(scopeAdcode);

  let cursor = task.cursor;
  let done = task.doneUnits;
  let failed = task.failedUnits;
  let upserted = task.poiUpserted;
  let cacheHits = task.cacheHits;
  let requests = task.requestCount;
  const errors: Array<{ unit: number; category: string; reason: string }> = [];

  const total = cells.length * categories.length;
  const catDefs = new Map(POI_CATEGORIES.map((c) => [c.key, c]));

  try {
    while (cursor < total) {
      const cellIndex = Math.floor(cursor / categories.length);
      const catIndex = cursor % categories.length;
      const cat = categories[catIndex]!;
      const def = catDefs.get(cat)!;
      const cell = cells[cellIndex]!;

      try {
        const r = await aroundByCategory({ location: `${cell.lng},${cell.lat}`, radiusM: AROUND_RADIUS_M, codes: def.codes, pageDelayMs: 350 });
        for (const p of r.pois) await upsertPoi(p, cat, task.cityAdcode, task.id, r.fromCache);
        done += 1;
        upserted += r.pois.length;
        if (r.fromCache) cacheHits += 1;
      } catch (e) {
        failed += 1;
        errors.push({ unit: cursor, category: cat, reason: e instanceof Error ? e.message : "unknown" });
        if (errors.length > 200) errors.splice(0, errors.length - 200);
      }

      cursor += 1;
      requests += 1;

      // 每 N 个单元写一次进度（含心跳），避免频繁写库
      if (cursor % HEARTBEAT_INTERVAL_UNITS === 0 || cursor >= total) {
        await prisma.collectionTask.update({
          where: { id: taskId },
          data: { cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: errors, heartbeatAt: new Date() },
        });
      }
      await sleep(RATE_LIMIT_MS);
    }
  } catch (e) {
    // 处理过程意外中断：标记失败，保留 cursor 供重试
    logger.error("collection_task_aborted", { taskId, err: e });
    await prisma.collectionTask.update({
      where: { id: taskId },
      data: { status: "failed", cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: errors, finishedAt: new Date() },
    });
    await prisma.cityDataset.update({ where: { cityAdcode_businessType: { cityAdcode: task.cityAdcode, businessType: DATASET_BUSINESS_TYPE } }, data: { status: "failed" } });
    return;
  }

  // 完成
  const status: CollectionStatus = failed > 0 ? (done > 0 ? "partial" : "failed") : "succeeded";
  await prisma.collectionTask.update({
    where: { id: taskId },
    data: { status, cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: errors, finishedAt: new Date(), heartbeatAt: new Date() },
  });
  await refreshDataset(task.cityAdcode);
}

/** 把 running 且心跳超时的任务标记为 interrupted，供重试。 */
export async function recoverInterrupted(): Promise<number> {
  const cutoff = new Date(Date.now() - HEARTBEAT_TIMEOUT_MS);
  const stale = await prisma.collectionTask.findMany({
    where: { status: "running", OR: [{ heartbeatAt: { lt: cutoff } }, { heartbeatAt: null }] },
    select: { id: true },
  });
  if (stale.length === 0) return 0;
  await prisma.collectionTask.updateMany({ where: { id: { in: stale.map((s) => s.id) } }, data: { status: "interrupted" } });
  return stale.length;
}

export async function getTask(taskId: string) {
  return prisma.collectionTask.findUnique({ where: { id: taskId } });
}

export async function listTasks(cityAdcode?: string) {
  return prisma.collectionTask.findMany({
    where: cityAdcode ? { cityAdcode } : undefined,
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

/** 重试：queued 重新入队（cursor 续跑），interrupted/failed/partial 从游标继续。 */
export async function retryTask(taskId: string) {
  const task = await prisma.collectionTask.findUnique({ where: { id: taskId } });
  if (!task) throw new Error(`任务 ${taskId} 不存在`);
  if (task.status === "running") throw new Error("任务正在运行，无需重试");
  if (task.status === "succeeded") throw new Error("任务已成功完成");

  await prisma.collectionTask.update({
    where: { id: taskId },
    data: { status: "queued", finishedAt: null, attempts: { increment: 1 } },
  });
  void processTask(taskId);
  return taskId;
}
