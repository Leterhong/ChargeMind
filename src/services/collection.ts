import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { Errors } from "@/lib/errors";
import { aroundByCategory, type RawPoi } from "@/services/amap-poi";
import { getBoundary, getRegion } from "@/services/region";
import { resolveCity } from "@/lib/city";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { DATASET_BUSINESS_TYPE, refreshDataset } from "@/services/city-dataset";
import { acquireQuota, markQuotaError } from "@/services/collection-quota";
import { getUserAmapConfig } from "@/services/user-amap-settings";
import { createCitySnapshot } from "@/services/data-snapshot";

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
  /** 是否位于行政区划边界内；false 的网格不发起高德查询 */
  inBoundary?: boolean;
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

function parseLngLatRings(polyline: string): Array<Array<[number, number]>> {
  const rings: Array<Array<[number, number]>> = [];
  for (const segment of polyline.split("|")) {
    const points = parseLngLat(segment);
    if (points.length >= 3) rings.push(points);
  }
  return rings;
}

/** 射线法判断点是否在单个多边形环内（行政区划可能包含多个岛屿环）。 */
function pointInRing(lng: number, lat: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    const crosses = (yi > lat) !== (yj > lat);
    if (crosses && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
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
export async function computeGridCells(adcode: string): Promise<{ cells: GridCell[]; estimated: boolean; skipped: number }> {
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
  // 高德行政区边界可能是“主城 + 岛屿”的多环结构；任一环内都算本市。
  // 只给网格打标记、不删除网格，保持 totalUnits/cursor 与原任务兼容：
  // 采集循环会跳过市界外网格，避免查询香港/邻市坐标触发 10045，也避免把邻市 POI 当成本市数据。
  const rings = boundary ? parseLngLatRings(boundary.polyline) : [];
  const boundedCells = rings.length
    ? cells.map((cell) => ({ ...cell, inBoundary: rings.some((ring) => pointInRing(cell.lng, cell.lat, ring)) }))
    : cells;
  return { cells: boundedCells, estimated, skipped: boundedCells.filter((cell) => cell.inBoundary === false).length };
}

export interface CreateTaskInput {
  cityAdcode: string;
  districtAdcode?: string;
  categories: string[];
  /** 非空：该任务使用此访问者自己的高德 Web 服务 Key；null/空：平台环境 Key（管理员或历史任务） */
  ownerKey?: string | null;
}

/** 校验类别并返回合法类别集合（去重、只认注册表） */
export function resolveCategories(keys: string[]): string[] {
  const valid = new Set(POI_CATEGORIES.map((c) => c.key));
  const out = [...new Set(keys)].filter((k) => valid.has(k));
  if (out.length === 0) throw Errors.invalid("未指定任何合法 POI 类别");
  return out;
}

export async function createTask(input: CreateTaskInput) {
  const categories = resolveCategories(input.categories);

  // 城市/区县必须真实存在，且区县必须属于该城市：
  // 否则会出现"按 A 城的区县网格采集、却把 POI 标成 B 城"的跨城数据污染
  // （任务书明确禁止"把一个城市的数据复制给另一个城市"）。
  const city = await resolveCity(input.cityAdcode);
  if (!city) throw Errors.invalid(`城市 ${input.cityAdcode} 不存在或未启用`);
  if (city.dataConfidence !== "full") throw Errors.invalid(`${city.name} 数据受限，不允许发起采集任务`);
  if (input.districtAdcode) {
    const districtCity = await resolveCity(input.districtAdcode);
    if (!districtCity || districtCity.adcode !== city.adcode) {
      throw Errors.invalid(`区县 ${input.districtAdcode} 不属于城市 ${city.adcode}（${city.name}）`);
    }
  }

  const scopeAdcode = input.districtAdcode ?? city.adcode;
  const { cells, estimated, skipped } = await computeGridCells(scopeAdcode);
  const totalUnits = cells.length * categories.length;

  const notes: Array<{ note: string }> = [];
  if (estimated) notes.push({ note: "该行政区划无缓存边界，采集网格按中心 ± 估算范围生成" });
  if (skipped > 0) notes.push({ note: `已跳过市界外网格 ${skipped * categories.length} 个（不发起高德查询，避免查询境外/邻市）` });

  const task = await prisma.collectionTask.create({
    data: {
      cityAdcode: city.adcode,
      cityName: city.name,
      scopeType: input.districtAdcode ? "district" : "city",
      districtAdcode: input.districtAdcode ?? null,
      businessType: DATASET_BUSINESS_TYPE,
      categories: categories,
      status: "queued",
      ownerKey: input.ownerKey ?? null,
      dataVersion: `v${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}`,
      totalUnits,
      doneUnits: 0,
      failedUnits: 0,
      cursor: 0,
      errorSummary: notes.length ? notes : undefined,
    },
  });

  // 标记数据集为采集中
  await prisma.cityDataset.upsert({
    where: { cityAdcode_businessType: { cityAdcode: city.adcode, businessType: DATASET_BUSINESS_TYPE } },
    update: { status: "collecting", lastCollectedAt: new Date() },
    create: { cityAdcode: city.adcode, businessType: DATASET_BUSINESS_TYPE, status: "collecting", lastCollectedAt: new Date() },
  });

  // V2.8：不在 Next.js 请求内启动采集；由独立 collection-worker 领取执行
  return task;
}

async function upsertPoi(p: RawPoi, category: string, cityAdcode: string, taskId: string, fromCache: boolean, dataVersion: string) {
  const [lngRaw, latRaw] = p.location.split(",");
  const lng = Number(lngRaw);
  const lat = Number(latRaw);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

  const fingerprint = createHash("sha1").update(JSON.stringify({ name: p.name, category, lng, lat, source: "amap" })).digest("hex");
  const existing = await prisma.poi.findUnique({ where: { id: p.id } });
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
      datasetVersion: dataVersion,
      collectedFromTask: taskId,
      collectedAt: new Date(),
      lastSeenAt: new Date(),
      status: "active",
      rawPayload: p as unknown as object,
      fingerprint,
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
      datasetVersion: dataVersion,
      collectedFromTask: taskId,
      lastSeenAt: new Date(),
      status: "active",
      rawPayload: p as unknown as object,
      fingerprint,
    },
  });
  if (!existing) {
    await prisma.poiChange.create({ data: { poiId: p.id, cityAdcode, taskId, changeType: "insert", after: p as unknown as object } }).catch(() => undefined);
  } else if (existing.name !== p.name || existing.category !== category || existing.lng !== lng || existing.lat !== lat || existing.status === "suspect") {
    await prisma.poiChange.create({ data: { poiId: p.id, cityAdcode, taskId, changeType: existing.status === "suspect" ? "reactivated" : "update", before: { name: existing.name, category: existing.category, lng: existing.lng, lat: existing.lat, status: existing.status } as unknown as object, after: p as unknown as object } }).catch(() => undefined);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 处理一个任务（后台异步），直至成功/失败/取消。 */
export async function processTask(taskId: string): Promise<void> {
  const task = await prisma.collectionTask.findUnique({ where: { id: taskId } });
  if (!task || task.status !== "queued" && task.status !== "running") return;

  // BYOK：任务创建者配置了自己的 Web 服务 Key 时，全程只使用该 Key；不复用平台 Key，
  // 也不占用/污染平台的 DataSourceQuota（每人用自己的高德配额）。
  const ownApiKey = task.ownerKey ? (await getUserAmapConfig(task.ownerKey)).webServiceKey || undefined : undefined;
  if (task.ownerKey && !ownApiKey) {
    await prisma.collectionTask.update({
      where: { id: taskId },
      data: {
        status: "failed",
        finishedAt: new Date(),
        lastError: "任务创建者的高德 Web 服务 Key 已失效或被清除，请在设置页重新配置后重试",
        errorSummary: [{ unit: -1, category: "", reason: "任务创建者的高德 Web 服务 Key 已失效或被清除" }],
      },
    });
    return;
  }
  const usesOwnKey = Boolean(ownApiKey);

  await prisma.collectionTask.update({ where: { id: taskId }, data: { status: "running", startedAt: task.startedAt ?? new Date(), attempts: { increment: task.status === "queued" ? 1 : 0 }, heartbeatAt: new Date() } });

  const categories = resolveCategories(task.categories as string[]);
  const scopeAdcode = task.districtAdcode ?? task.cityAdcode;
  let cells: GridCell[];
  try {
    const grid = await computeGridCells(scopeAdcode);
    cells = grid.cells;
  } catch (e) {
    // 网格都算不出来（区划缺失等）时明确失败，不能把任务永远卡在 running
    const reason = e instanceof Error ? e.message : "网格计算失败";
    logger.error("collection_grid_failed", { taskId, scopeAdcode, reason });
    await prisma.collectionTask.update({
      where: { id: taskId },
      data: { status: "failed", finishedAt: new Date(), heartbeatAt: new Date(), errorSummary: [{ unit: -1, category: "", reason }] },
    });
    await refreshDataset(task.cityAdcode, { force: true, forceStatus: "failed" });
    return;
  }

  let cursor = task.cursor;
  let done = task.doneUnits;
  let failed = task.failedUnits;
  let upserted = task.poiUpserted;
  let cacheHits = task.cacheHits;
  let requests = task.requestCount;
  // 保留任务上的说明项（如"无缓存边界，网格为估算范围"），重试/续跑时不要把口径提示写丢
  const notes: Array<{ note: string }> = Array.isArray(task.errorSummary)
    ? (task.errorSummary as Array<{ note?: unknown }>).filter((e): e is { note: string } => Boolean(e) && typeof (e as { note?: unknown }).note === "string")
    : [];
  if (!notes.some((n) => n.note.startsWith("已跳过市界外网格"))) {
    const skippedUnits = cells.filter((cell) => cell.inBoundary === false).length * categories.length;
    if (skippedUnits > 0) notes.push({ note: `已跳过市界外网格 ${skippedUnits} 个（不发起高德查询，避免查询境外/邻市）` });
  }
  // 续跑时保留既有失败明细（同一 unit 再次失败会追加，不会抹掉历史原因）
  const errors: Array<{ unit: number; category: string; reason: string }> = Array.isArray(task.errorSummary)
    ? (task.errorSummary as Array<{ unit?: number; category?: string; reason?: string }>)
        .filter((e) => e && typeof e.reason === "string")
        .map((e, i) => ({ unit: Number(e.unit ?? i), category: String(e.category ?? ""), reason: String(e.reason) }))
    : [];

  const total = cells.length * categories.length;
  const catDefs = new Map(POI_CATEGORIES.map((c) => [c.key, c]));

  try {
    while (cursor < total) {
      // 取消检查：DELETE /api/collect/tasks/{id} 把状态置为 cancelled 后，
      // 后台 runner 必须在下一个单元前停下，否则会把 cancelled 覆盖成 succeeded/partial。
      const live = await prisma.collectionTask.findUnique({ where: { id: taskId }, select: { status: true } });
      if (live?.status === "paused") {
        await prisma.collectionTask.update({ where: { id: taskId }, data: { cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], status: "paused", heartbeatAt: new Date() } });
        return;
      }
      if (live?.status === "cancelled") {
        await prisma.collectionTask.update({
          where: { id: taskId },
          data: { cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors] },
        });
        await refreshDataset(task.cityAdcode, { force: true });
        logger.info("collection_task_cancelled", { taskId, cursor, total });
        return;
      }

      const cellIndex = Math.floor(cursor / categories.length);
      const catIndex = cursor % categories.length;
      const cat = categories[catIndex]!;
      const def = catDefs.get(cat)!;
      const cell = cells[cellIndex]!;

      if (cell.inBoundary === false) {
        // 市界外网格：不请求高德，也不计入失败；保持 cursor/totalUnits 与旧任务一致。
        done += 1;
        cursor += 1;
        if (cursor % HEARTBEAT_INTERVAL_UNITS === 0 || cursor >= total) {
          await prisma.collectionTask.update({
            where: { id: taskId },
            data: { cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], heartbeatAt: new Date() },
          });
        }
        continue;
      }

      if (!usesOwnKey) {
        const quota = await acquireQuota();
        if (!quota.ok) {
          await prisma.collectionTask.update({
            where: { id: taskId },
            data: { status: "waiting_quota", cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], heartbeatAt: new Date(), lastError: quota.reason ?? "quota waiting" },
          });
          return;
        }
      }
      await prisma.collectionCheckpoint.upsert({
        where: { taskId_unitIndex_page: { taskId, unitIndex: cursor, page: 1 } },
        update: { status: "running", startedAt: new Date(), attempts: { increment: 1 } },
        create: { taskId, unitIndex: cursor, page: 1, cellLng: cell.lng, cellLat: cell.lat, category: cat, status: "running", startedAt: new Date() },
      });
      try {
        const r = await aroundByCategory({ location: `${cell.lng},${cell.lat}`, radiusM: AROUND_RADIUS_M, codes: def.codes, pageDelayMs: 350, apiKey: ownApiKey });
        for (const p of r.pois) await upsertPoi(p, cat, task.cityAdcode, task.id, r.fromCache, task.dataVersion);
        done += 1;
        upserted += r.pois.length;
        if (r.fromCache) cacheHits += 1;
        await prisma.collectionCheckpoint.update({ where: { taskId_unitIndex_page: { taskId, unitIndex: cursor, page: 1 } }, data: { status: "succeeded", finishedAt: new Date(), poiCount: r.pois.length } });
      } catch (e) {
        failed += 1;
        const reason = e instanceof Error ? e.message : "unknown";
        errors.push({ unit: cursor, category: cat, reason });
        await prisma.collectionCheckpoint.update({ where: { taskId_unitIndex_page: { taskId, unitIndex: cursor, page: 1 } }, data: { status: "failed", finishedAt: new Date(), error: reason } }).catch(() => undefined);
        const quotaError = /429|10001|10003|10004|10009|10021|10044|10045|OVER_QUERY_LIMIT|DAILY_QUERY_OVER_LIMIT|USER_ABROAD_DAILY_QUERY_OVER_LIMIT|quota/i.test(reason);
        if (quotaError && usesOwnKey) {
          // 自己的 Key 配额/鉴权错误只让本任务失败，不能污染平台配额或共享数据状态。
          await prisma.collectionTask.update({
            where: { id: taskId },
            data: { status: "failed", finishedAt: new Date(), cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], lastError: `${reason}（请检查设置页中你的高德 Web 服务 Key 是否有效、配额是否充足后重试）`, heartbeatAt: new Date() },
          });
          await refreshDataset(task.cityAdcode, { force: true });
          return;
        }
        if (quotaError) {
          await markQuotaError(reason);
          await prisma.collectionTask.update({ where: { id: taskId }, data: { status: "waiting_quota", cursor, doneUnits: done, failedUnits: failed, errorSummary: [...notes, ...errors], lastError: reason } });
          return;
        }
        if (errors.length > 200) errors.splice(0, errors.length - 200);
      }

      cursor += 1;
      requests += 1;

      // 每 N 个单元写一次进度（含心跳），避免频繁写库
      if (cursor % HEARTBEAT_INTERVAL_UNITS === 0 || cursor >= total) {
        await prisma.collectionTask.update({
          where: { id: taskId },
          data: { cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], heartbeatAt: new Date() },
        });
      }
      await sleep(RATE_LIMIT_MS);
    }
  } catch (e) {
    // 处理过程意外中断：标记失败，保留 cursor 供重试
    logger.error("collection_task_aborted", { taskId, err: e });
    await prisma.collectionTask.update({
      where: { id: taskId },
      data: { status: "failed", cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], finishedAt: new Date() },
    });
    await prisma.cityDataset.update({ where: { cityAdcode_businessType: { cityAdcode: task.cityAdcode, businessType: DATASET_BUSINESS_TYPE } }, data: { status: "failed" } });
    return;
  }

  // 完成
  const status: CollectionStatus = failed > 0 ? (done > 0 ? "partial" : "failed") : "succeeded";
  await prisma.collectionTask.update({
    where: { id: taskId },
    data: { status, cursor, doneUnits: done, failedUnits: failed, poiUpserted: upserted, cacheHits, requestCount: requests, errorSummary: [...notes, ...errors], finishedAt: new Date(), heartbeatAt: new Date() },
  });
  // 任务结束：强制按数据事实重算数据集状态（不再保留 collecting）
  await refreshDataset(task.cityAdcode, { force: true, forceStatus: status === "failed" ? "failed" : undefined });
  await createCitySnapshot({ cityAdcode: task.cityAdcode, taskId, dataVersion: task.dataVersion }).catch(() => undefined);
  await prisma.collectionTask.update({ where: { id: taskId }, data: { lastSuccessAt: new Date(), currentUnit: cursor } });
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

/**
 * 重试任务。
 * - `interrupted`（心跳超时）→ **从游标续跑**，已完成的单元不重做；
 * - `failed` / `partial` / `cancelled` → **从 0 重跑整城**（upsert 幂等，不会产生重复数据），
 *   因为失败单元可能分散在游标之前，只从游标继续会漏掉它们；
 * - `attempts` 由 processTask 在执行入口统一 +1，避免重复计数。
 */
export async function retryTask(taskId: string) {
  const task = await prisma.collectionTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("采集任务");
  if (task.status === "running") throw Errors.invalid("任务正在运行，无需重试");
  if (task.status === "succeeded") throw Errors.invalid("任务已成功完成，无需重试");

  const resume = task.status === "interrupted" || task.status === "waiting_quota" || task.status === "paused";
  await prisma.collectionTask.update({
    where: { id: taskId },
    data: resume
      ? { status: "queued", finishedAt: null, attempts: 0, lastError: null }
      : {
          status: "queued",
          finishedAt: null,
          attempts: 0,
          lastError: null,
          cursor: 0,
          doneUnits: 0,
          failedUnits: 0,
          poiUpserted: 0,
          cacheHits: 0,
          requestCount: 0,
          errorSummary: [],
        },
  });
  // V2.8：仅入队，由独立 worker 领取
  return taskId;
}
