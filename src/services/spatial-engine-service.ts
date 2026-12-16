import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { resolveCity, type CityInfo } from "@/lib/city";
import { logger } from "@/lib/logger";
import { Errors } from "@/lib/errors";
import { getDataset, computeDatasetStats, type DatasetStats } from "@/services/city-dataset";
import { getBoundary } from "@/services/region";
import { POI_CATEGORIES } from "@/config/poi-categories";
import {
  SPATIAL_ALGORITHM_VERSION,
  DEFAULT_MAX_CELLS,
  analyzeBlindspots,
  analyzeCompetition,
  analyzeCoverage,
  analyzeDensity,
  analyzeOpportunity,
  bboxFromCenter,
  bboxOf,
  buildGrid,
  normalizeGridM,
  normalizeRadii,
  normalizeWeights,
  parseAmapPolyline,
  type AnalysisPoint,
  type BBox,
  type BlindspotResult,
  type CompetitionResult,
  type CoverageResult,
  type DensityResult,
  type Facility,
  type GridSpec,
  type OpportunityResult,
  type OpportunityWeights,
} from "@/lib/spatial-engine";

/**
 * 空间分析服务层（V2.4）：
 * - 装载**当前城市**的真实 POI / 数据集 / 边界（不跨城、不调用高德、不消耗配额）；
 * - 生成数据指纹与缓存键（城市 + 数据指纹 + 归一化参数 + 算法版本）；
 * - 计算结果落 `SpatialAnalysisResult`（cacheKey 唯一），数据更新 → 指纹变化 → 自然失效；
 * - 异步任务复用采集任务的 DB 任务模式，支持取消/重试/去重。
 */

export type SpatialKind = "coverage" | "density" | "competition" | "blindspots" | "opportunity";

export const SPATIAL_KINDS: SpatialKind[] = ["coverage", "density", "competition", "blindspots", "opportunity"];

export interface SpatialParams {
  radii?: number[];
  gridM?: number;
  radiusM?: number;
  target?: { lng: number; lat: number };
  weights?: Partial<OpportunityWeights>;
  /** density/blindspots/opportunity 只统计这些需求类别；缺省=全部需求类别 */
  categories?: string[];
  force?: boolean;
}

/** 需求代理权重：仅影响相对排序，不等于真实需求量 */
const DEMAND_WEIGHTS: Record<string, number> = {
  residential: 1.0,
  office: 1.0,
  mall: 0.9,
  transit_hub: 0.95,
  consumption: 0.6,
  education: 0.6,
  sports: 0.5,
  parking: 0.45,
  gas_station: 0.35,
};

const DEMAND_KEYS = POI_CATEGORIES.filter((c) => c.key !== "charging_station").map((c) => c.key);

export interface NormalizedParams {
  radii: number[];
  gridM: number;
  radiusM: number;
  target: { lng: number; lat: number } | null;
  weights: OpportunityWeights;
  categories: string[];
}

export function normalizeParams(raw: SpatialParams | null | undefined): NormalizedParams {
  const radii = normalizeRadii(raw?.radii);
  const gridM = normalizeGridM(raw?.gridM);
  const radiusM = Math.min(3000, Math.max(200, Math.round(Number(raw?.radiusM ?? 1000) || 1000)));
  const target =
    raw?.target && Number.isFinite(raw.target.lng) && Number.isFinite(raw.target.lat)
      ? { lng: Number(raw.target.lng), lat: Number(raw.target.lat) }
      : null;
  const cats = (raw?.categories ?? []).filter((c) => DEMAND_KEYS.includes(c));
  const categories = (cats.length > 0 ? [...new Set(cats)] : DEMAND_KEYS).sort();
  return { radii, gridM, radiusM, target, weights: normalizeWeights(raw?.weights), categories };
}

export interface CitySpatialData {
  city: CityInfo;
  dataset: DatasetStats | null;
  completeness: number;
  dataComplete: boolean;
  facilities: Facility[];
  demandPoints: AnalysisPoint[];
  poiTotal: number;
  bbox: BBox;
  scopeSource: GridSpec["scopeSource"];
  fingerprint: string;
  center: { lng: number; lat: number };
}

async function loadBoundaryBBox(adcode: string): Promise<BBox | null> {
  try {
    const boundary = await getBoundary(adcode);
    if (!boundary?.polyline) return null;
    const rings = parseAmapPolyline(boundary.polyline);
    const pts = rings.flat().map(([lng, lat]) => ({ lng, lat }));
    return bboxOf(pts);
  } catch {
    return null;
  }
}

/** 装载城市空间数据（只读库内数据，不触发高德调用） */
export async function loadCitySpatialData(cityAdcode: string): Promise<CitySpatialData> {
  const city = await resolveCity(cityAdcode);
  if (!city) throw Errors.notFound(`城市 ${cityAdcode}`);
  if (city.dataConfidence !== "full") throw Errors.invalid(`${city.name} 数据受限，不支持空间分析`);

  const [dataset, stats, pois, boundaryBbox] = await Promise.all([
    getDataset(city.adcode).catch(() => null),
    computeDatasetStats(city.adcode),
    prisma.poi.findMany({
      where: { cityKey: city.adcode },
      select: { id: true, name: true, category: true, lng: true, lat: true, source: true, collectedAt: true },
    }),
    loadBoundaryBBox(city.adcode),
  ]);

  const facilities: Facility[] = pois
    .filter((p) => p.category === "charging_station")
    .map((p) => ({ id: p.id, name: p.name, category: p.category, lng: p.lng, lat: p.lat }));

  const demandPoints: AnalysisPoint[] = pois
    .filter((p) => DEMAND_KEYS.includes(p.category))
    .map((p) => ({ id: p.id, name: p.name, category: p.category, lng: p.lng, lat: p.lat }));

  const completeness = dataset?.completeness ?? stats.completeness;
  const dataComplete = completeness >= 0.3 && facilities.length > 0;

  const centerFromCity = city.center ? { lng: city.center[0], lat: city.center[1] } : null;
  const centerFromPoints = bboxOf(pois.map((p) => ({ lng: p.lng, lat: p.lat })));
  const center =
    centerFromCity ??
    (centerFromPoints
      ? { lng: (centerFromPoints.minLng + centerFromPoints.maxLng) / 2, lat: (centerFromPoints.minLat + centerFromPoints.maxLat) / 2 }
      : null);
  if (!center) throw Errors.invalid(`城市 ${city.name} 缺少中心坐标与 POI，无法确定分析范围`);

  const bbox = boundaryBbox ?? bboxFromCenter(center, 12000);
  const scopeSource: GridSpec["scopeSource"] = boundaryBbox ? "boundary" : "estimated";

  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        v: SPATIAL_ALGORITHM_VERSION,
        city: city.adcode,
        datasetVersion: dataset?.datasetVersion ?? stats.datasetVersion,
        // 用**实时统计**而不是快照，保证新增/删除 POI 后缓存键立即变化（数据更新 → 自然失效）
        recordCount: stats.recordCount,
        lastCollectedAt: stats.lastCollectedAt,
        poiTotal: pois.length,
        facilities: facilities.length,
        demand: demandPoints.length,
        boundary: Boolean(boundaryBbox),
        bbox: bbox ? [bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat] : null,
      }),
    )
    .digest("hex")
    .slice(0, 24);

  return { city, dataset, completeness, dataComplete, facilities, demandPoints, poiTotal: pois.length, bbox, scopeSource, fingerprint, center };
}

export function buildCacheKey(cityAdcode: string, kind: SpatialKind, params: NormalizedParams, fingerprint: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: SPATIAL_ALGORITHM_VERSION, gridLimit: DEFAULT_MAX_CELLS, cityAdcode, kind, params, fingerprint }))
    .digest("hex")
    .slice(0, 40);
}

export interface SpatialAnalysisPayload {
  id?: string;
  kind: SpatialKind;
  cityAdcode: string;
  cityName: string;
  params: NormalizedParams;
  algorithmVersion: string;
  dataFingerprint: string;
  dataCompleteness: number;
  dataComplete: boolean;
  poiTotal: number;
  facilityCount: number;
  grid: { rows: number; cols: number; cellM: number; scopeSource: GridSpec["scopeSource"] };
  result: CoverageResult | DensityResult | CompetitionResult | BlindspotResult | OpportunityResult;
  cached: boolean;
  generatedAt: string;
}

function gridSummary(grid: GridSpec) {
  return { rows: grid.rows, cols: grid.cols, cellM: grid.cellM, scopeSource: grid.scopeSource };
}

async function computeByKind(kind: SpatialKind, data: CitySpatialData, params: NormalizedParams): Promise<{ result: SpatialAnalysisPayload["result"]; grid: GridSpec }> {
  const grid = buildGrid({ bbox: data.bbox, cellM: params.gridM, scopeSource: data.scopeSource });
  const base = { dataCompleteness: data.completeness, dataComplete: data.dataComplete };

  if (kind === "coverage") {
    const result = analyzeCoverage({ grid, facilities: data.facilities, radii: params.radii, ...base });
    return { result, grid };
  }

  if (kind === "density" || kind === "blindspots" || kind === "opportunity") {
    const points = data.demandPoints.filter((p) => params.categories.includes(p.category ?? ""));
    const density = analyzeDensity({ grid, points, categoryWeights: DEMAND_WEIGHTS, ...base });
    if (kind === "density") {
      // 返回体只带"有数据的格网"（城市级 500m 可达上万格，全量下发给地图既慢又没必要）；
      // 空网格数可由 grid.rows×grid.cols − cells.length 得到。
      return { result: { ...density, cells: density.cells.filter((c) => c.totalCount > 0) }, grid };
    }
    if (kind === "blindspots") {
      const result = analyzeBlindspots({ grid, densityCells: density.cells, facilities: data.facilities, radiusM: params.radiusM, ...base });
      return { result, grid };
    }
    const result = analyzeOpportunity({
      grid,
      densityCells: density.cells,
      facilities: data.facilities,
      radiusM: params.radiusM,
      weights: params.weights,
      ...base,
    });
    return { result, grid };
  }

  // competition：目标点默认城市中心，也允许显式传入
  const target = params.target ?? data.center;
  const result = analyzeCompetition({ target, facilities: data.facilities, radii: params.radii, ...base });
  return { result, grid };
}

/** 只读缓存（不计算）；供 API 做"是否有缓存"提示 */
export async function findCachedResult(cacheKey: string) {
  return prisma.spatialAnalysisResult.findUnique({ where: { cacheKey } });
}

/**
 * 同步分析（带缓存）。缓存命中直接返回，未命中则计算并落库。
 */
export async function runSpatialAnalysis(cityAdcode: string, kind: SpatialKind, raw: SpatialParams): Promise<SpatialAnalysisPayload> {
  const data = await loadCitySpatialData(cityAdcode);
  const params = normalizeParams(raw);
  const cacheKey = buildCacheKey(data.city.adcode, kind, params, data.fingerprint);

  if (!raw.force) {
    const cached = await findCachedResult(cacheKey);
    if (cached) {
      return { ...(cached.result as unknown as SpatialAnalysisPayload), id: cached.id, cached: true };
    }
  }

  const { result, grid } = await computeByKind(kind, data, params);
  const payload: SpatialAnalysisPayload = {
    kind,
    cityAdcode: data.city.adcode,
    cityName: data.city.name,
    params,
    algorithmVersion: SPATIAL_ALGORITHM_VERSION,
    dataFingerprint: data.fingerprint,
    dataCompleteness: data.completeness,
    dataComplete: data.dataComplete,
    poiTotal: data.poiTotal,
    facilityCount: data.facilities.length,
    grid: gridSummary(grid),
    result,
    cached: false,
    generatedAt: new Date().toISOString(),
  };

  // 用 upsert：缓存命中被 force 绕过时，直接刷新同一条结果（cacheKey 唯一），
  // 既避免唯一键异常，也保证"重算"不会产生重复记录。
  const stored = await prisma.spatialAnalysisResult.upsert({
    where: { cacheKey },
    update: {
      cityAdcode: data.city.adcode,
      kind,
      algorithmVersion: SPATIAL_ALGORITHM_VERSION,
      dataFingerprint: data.fingerprint,
      params: params as unknown as object,
      result: payload as unknown as object,
      completeness: data.completeness,
      createdAt: new Date(),
    },
    create: {
      cityAdcode: data.city.adcode,
      kind,
      algorithmVersion: SPATIAL_ALGORITHM_VERSION,
      dataFingerprint: data.fingerprint,
      cacheKey,
      params: params as unknown as object,
      result: payload as unknown as object,
      completeness: data.completeness,
    },
  });

  if (kind === "opportunity") {
    await persistOpportunityAreas(stored.id, data.city.adcode, result as OpportunityResult);
  }
  await prisma.analysisRun
    .create({
      data: {
        kind: `spatial_${kind}`,
        cityAdcode: data.city.adcode,
        datasetVersion: data.dataset?.datasetVersion ?? null,
        params: params as unknown as object,
        summary: { resultId: stored.id, grid: gridSummary(grid), algorithmVersion: SPATIAL_ALGORITHM_VERSION },
      },
    })
    .catch((e: unknown) => logger.warn("spatial_analysis_run_log_failed", { err: e }));

  return { ...payload, id: stored.id };
}

async function persistOpportunityAreas(resultId: string, cityAdcode: string, result: OpportunityResult): Promise<void> {
  await prisma.spatialOpportunityArea.deleteMany({ where: { resultId } });
  if (result.areas.length === 0) return;
  await prisma.spatialOpportunityArea.createMany({
    data: result.areas.map((a) => ({
      resultId,
      cityAdcode,
      districtAdcode: null,
      centerLng: a.centerLng,
      centerLat: a.centerLat,
      gridRow: a.row,
      gridCol: a.col,
      score: a.score,
      grade: a.grade,
      confidence: a.confidence,
      evaluable: a.evaluable,
      metrics: a.metrics as unknown as object,
      reasons: a.reasons as unknown as object,
      risks: a.risks as unknown as object,
    })),
  });
}

// ===== 异步任务 =====

export interface SpatialTaskInput {
  cityAdcode: string;
  kind: SpatialKind;
  params: SpatialParams;
  ownerKey?: string | null;
}

/** 创建任务（同缓存键的 queued/running 任务直接复用，避免重复计算） */
export async function createSpatialTask(input: SpatialTaskInput) {
  const city = await resolveCity(input.cityAdcode);
  if (!city) throw Errors.notFound(`城市 ${input.cityAdcode}`);
  if (city.dataConfidence !== "full") throw Errors.invalid(`${city.name} 数据受限，不支持空间分析`);

  const params = normalizeParams(input.params);
  const data = await loadCitySpatialData(city.adcode);
  const cacheKey = buildCacheKey(city.adcode, input.kind, params, data.fingerprint);

  const running = await prisma.spatialAnalysisTask.findFirst({
    where: { cacheKey, status: { in: ["queued", "running"] }, ownerKey: input.ownerKey ?? null },
    orderBy: { createdAt: "desc" },
  });
  if (running) return running;

  const task = await prisma.spatialAnalysisTask.create({
    data: {
      cityAdcode: city.adcode,
      ownerKey: input.ownerKey ?? null,
      kind: input.kind,
      params: params as unknown as object,
      status: "queued",
      algorithmVersion: SPATIAL_ALGORITHM_VERSION,
      dataFingerprint: data.fingerprint,
      cacheKey,
    },
  });
  void processSpatialTask(task.id);
  return task;
}

/** 执行任务（后台）。取消只在计算前后检查：单次计算是同步 CPU 任务，无法中途打断。 */
export async function processSpatialTask(taskId: string): Promise<void> {
  const task = await prisma.spatialAnalysisTask.findUnique({ where: { id: taskId } });
  if (!task || !["queued", "running"].includes(task.status)) return;

  await prisma.spatialAnalysisTask.update({
    where: { id: taskId },
    data: { status: "running", startedAt: task.startedAt ?? new Date(), heartbeatAt: new Date(), progress: 5 },
  });

  try {
    const before = await prisma.spatialAnalysisTask.findUnique({ where: { id: taskId }, select: { status: true } });
    if (before?.status === "cancelled") return;

    const payload = await runSpatialAnalysis(task.cityAdcode, task.kind as SpatialKind, task.params as unknown as SpatialParams);

    const after = await prisma.spatialAnalysisTask.findUnique({ where: { id: taskId }, select: { status: true } });
    if (after?.status === "cancelled") return;

    await prisma.spatialAnalysisTask.update({
      where: { id: taskId },
      data: {
        status: "succeeded",
        progress: 100,
        resultId: payload.id ?? null,
        finishedAt: new Date(),
        heartbeatAt: new Date(),
      },
    });
  } catch (e) {
    logger.error("spatial_task_failed", { taskId, err: e });
    await prisma.spatialAnalysisTask.update({
      where: { id: taskId },
      data: {
        status: "failed",
        error: e instanceof Error ? e.message : "分析失败",
        finishedAt: new Date(),
        heartbeatAt: new Date(),
      },
    });
  }
}

export async function retrySpatialTask(taskId: string) {
  const task = await prisma.spatialAnalysisTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("空间分析任务");
  // CAS：只有失败/取消的任务能被抢占重试，并发请求不会重复入队
  const claimed = await prisma.spatialAnalysisTask.updateMany({
    where: { id: taskId, status: { in: ["failed", "cancelled"] } },
    data: { status: "queued", error: null, finishedAt: null, progress: 0 },
  });
  if (claimed.count !== 1) throw Errors.invalid(`任务状态 ${task.status} 不可重试`);
  void processSpatialTask(taskId);
  return prisma.spatialAnalysisTask.findUniqueOrThrow({ where: { id: taskId } });
}

export async function cancelSpatialTask(taskId: string) {
  const task = await prisma.spatialAnalysisTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("空间分析任务");
  if (!["queued", "running"].includes(task.status)) throw Errors.invalid(`任务状态 ${task.status} 不可取消`);
  const claimed = await prisma.spatialAnalysisTask.updateMany({
    where: { id: taskId, status: { in: ["queued", "running"] } },
    data: { status: "cancelled", finishedAt: new Date() },
  });
  if (claimed.count !== 1) throw Errors.invalid("任务状态已变化，不可取消");
  return prisma.spatialAnalysisTask.findUniqueOrThrow({ where: { id: taskId } });
}

// ===== 导出 =====

function csvEscape(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  // 防 CSV 公式注入：以 = + - @ 或制表/回车开头的单元格加前导单引号，Excel 等按文本处理
  if (/^[=+\-@]/.test(s) || /^[\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 结果转 CSV（带 BOM，Excel 直接打开不乱码） */
export function resultToCsv(payload: SpatialAnalysisPayload): string {
  const meta = payload.result.meta;
  const lines: string[] = [];
  lines.push(
    csvEscape(`# ChargeMind 空间分析导出 kind=${payload.kind} city=${payload.cityName}(${payload.cityAdcode}) algorithm=${payload.algorithmVersion} generated=${payload.generatedAt}`),
  );
  lines.push(csvEscape(`# 口径：${meta.caliber}`));
  lines.push(csvEscape(`# 数据完整度=${(meta.dataCompleteness * 100).toFixed(0)}% 限制=${meta.limitations.join(" / ")}`));

  if (payload.kind === "coverage") {
    lines.push("radiusM,totalCells,coveredCells,uncoveredCells,overlapCells,coverageRatio,overlapRatio,coveredAreaM2,overlapAreaM2");
    for (const r of (payload.result as CoverageResult).radii) {
      lines.push([r.radiusM, r.totalCells, r.coveredCells, r.uncoveredCells, r.overlapCells, r.coverageRatio, r.overlapRatio, r.coveredAreaM2, r.overlapAreaM2].join(","));
    }
  } else if (payload.kind === "density") {
    lines.push("row,col,lng,lat,cellM,totalCount,demandProxy,demandIndex");
    for (const c of (payload.result as DensityResult).cells.filter((x) => x.totalCount > 0).slice(0, 2000)) {
      lines.push([c.row, c.col, c.lng, c.lat, c.cellM, c.totalCount, c.demandProxy, c.demandIndex].join(","));
    }
  } else if (payload.kind === "blindspots") {
    lines.push("row,col,lng,lat,grade,nearestFacilityM,demandProxy,demandIndex,reasons");
    for (const c of (payload.result as BlindspotResult).blindspots) {
      lines.push([c.row, c.col, c.lng, c.lat, c.grade, c.nearestFacilityM ?? "", c.demandProxy, c.demandIndex, csvEscape(c.reasons.join("；"))].join(","));
    }
  } else if (payload.kind === "opportunity") {
    lines.push("rank,row,col,lng,lat,score,grade,confidence,nearestFacilityM,facilityWithinRadius,demandScore,supplyGapScore,competitionScore,completenessScore,reasons,risks");
    (payload.result as OpportunityResult).areas.forEach((a, i) => {
      lines.push(
        [
          i + 1,
          a.row,
          a.col,
          a.centerLng,
          a.centerLat,
          a.score,
          a.grade,
          a.confidence,
          a.metrics.nearestFacilityM ?? "",
          a.metrics.facilityWithinRadius,
          a.metrics.demandScore,
          a.metrics.supplyGapScore,
          a.metrics.competitionScore,
          a.metrics.completenessScore,
          csvEscape(a.reasons.join("；")),
          csvEscape(a.risks.join("；")),
        ].join(","),
      );
    });
  } else {
    lines.push("radiusM,facilityCount,densityPerKm2,nearestM");
    for (const r of (payload.result as CompetitionResult).radii) {
      lines.push([r.radiusM, r.facilityCount, r.densityPerKm2, r.nearestM ?? ""].join(","));
    }
  }
  return "\uFEFF" + lines.join("\n");
}

/** 结果转 GeoJSON（格网点/机会区域点；无坐标属性不带几何） */
export function resultToGeoJson(payload: SpatialAnalysisPayload): object {
  const features: Array<{ type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: Record<string, unknown> }> = [];
  const push = (lng: number, lat: number, props: Record<string, unknown>) => {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: [lng, lat] }, properties: props });
  };
  if (payload.kind === "blindspots") {
    for (const c of (payload.result as BlindspotResult).blindspots) push(c.lng, c.lat, { grade: c.grade, nearestM: c.nearestFacilityM, demandIndex: c.demandIndex, row: c.row, col: c.col });
  } else if (payload.kind === "opportunity") {
    for (const a of (payload.result as OpportunityResult).areas) push(a.centerLng, a.centerLat, { score: a.score, grade: a.grade, confidence: a.confidence, ...a.metrics });
  } else if (payload.kind === "density") {
    for (const c of (payload.result as DensityResult).cells.filter((x) => x.totalCount > 0)) push(c.lng, c.lat, { total: c.totalCount, demandProxy: c.demandProxy, demandIndex: c.demandIndex });
  }
  // coverage / competition 是半径统计，不含逐点结果：GeoJSON 只带属性，逐点数据请用 CSV
  return {
    type: "FeatureCollection",
    properties: {
      kind: payload.kind,
      cityAdcode: payload.cityAdcode,
      cityName: payload.cityName,
      algorithmVersion: payload.algorithmVersion,
      generatedAt: payload.generatedAt,
      caliber: payload.result.meta.caliber,
      limitations: payload.result.meta.limitations,
    },
    features,
  };
}

export const __DEMAND_WEIGHTS = DEMAND_WEIGHTS;
