import { prisma } from "@/lib/prisma";
import { POI_CATEGORIES } from "@/config/poi-categories";
import { MUNICIPALITY_ADCODES, isLimitedAdcode } from "@/lib/city";

/**
 * 城市独立数据集（V2.3 第 5 步）。
 *
 * 每个「城市 × 业务类型」一条记录（@@unique(cityAdcode, businessType)），
 * 结构上禁止城市间共享数据集 —— 深圳的数据集不是任何其他城市的默认值。
 *
 * 完整度口径：按「应有 POI 类别中已取到数据的比例」计算，**与评分权重无关**。
 * 本次业务类型仅支持 charging，应有类别 = 全量 10 类 POI 注册表。
 */

export const DATASET_BUSINESS_TYPE = "charging";

export type DatasetStatus = "not_started" | "collecting" | "partial" | "completed" | "failed";

const EXPECTED_CATEGORIES = POI_CATEGORIES.map((c) => c.key);

export interface DatasetStats {
  cityAdcode: string;
  businessType: string;
  datasetVersion: string;
  status: DatasetStatus;
  recordCount: number;
  candidatesCount: number;
  categoryCounts: Record<string, number>;
  sourceSummary: Record<string, number>;
  missingCategories: string[];
  /** 库里存在但不在 POI 注册表内的历史类别（如实标注，不删数据） */
  unknownCategories: string[];
  completeness: number;
  lastCollectedAt: string | null;
}

/** 按库内真实数据统计一个城市的数据集（不做任何估算/继承）。 */
export async function computeDatasetStats(cityAdcode: string) {
  const [pois, candidatesCount, lastPoi] = await Promise.all([
    prisma.poi.findMany({ where: { cityKey: cityAdcode }, select: { category: true, source: true } }),
    prisma.candidate.count({ where: { cityKey: cityAdcode } }),
    prisma.poi.findFirst({ where: { cityKey: cityAdcode }, orderBy: { collectedAt: "desc" }, select: { collectedAt: true } }),
  ]);

  const categoryCounts: Record<string, number> = {};
  const sourceSummary: Record<string, number> = {};
  for (const p of pois) {
    categoryCounts[p.category] = (categoryCounts[p.category] ?? 0) + 1;
    sourceSummary[p.source] = (sourceSummary[p.source] ?? 0) + 1;
  }

  const presentCategories = new Set(EXPECTED_CATEGORIES.filter((c) => (categoryCounts[c] ?? 0) > 0));
  const missingCategories = EXPECTED_CATEGORIES.filter((c) => !presentCategories.has(c));
  // 库里存在但不在注册表内的历史类别（如 V1 遗留的 industrial_park / metro_station），如实标注、不删数据
  const unknownCategories = Object.keys(categoryCounts).filter((c) => !EXPECTED_CATEGORIES.includes(c));
  const completeness = EXPECTED_CATEGORIES.length > 0 ? presentCategories.size / EXPECTED_CATEGORIES.length : 0;

  return {
    datasetVersion: "v1",
    recordCount: pois.length,
    candidatesCount,
    categoryCounts,
    sourceSummary,
    missingCategories,
    unknownCategories,
    completeness,
    lastCollectedAt: lastPoi?.collectedAt ?? null,
  };
}

function statusFromStats(stats: Awaited<ReturnType<typeof computeDatasetStats>>): DatasetStatus {
  if (stats.recordCount === 0) return "not_started";
  if (stats.completeness >= 1) return "completed";
  return "partial";
}

/**
 * 重算并落库某城市数据集。
 * - 默认保留 `collecting` / `failed`（由采集任务维护，避免把进行中的任务误判成 partial）；
 * - `force=true`（采集任务结束时）按数据事实重算状态，不保留 collecting。
 */
export async function refreshDataset(cityAdcode: string, opts?: { force?: boolean; forceStatus?: DatasetStatus }): Promise<DatasetStats> {
  const stats = await computeDatasetStats(cityAdcode);
  const derivedStatus = statusFromStats(stats);

  const existing = await prisma.cityDataset.findUnique({
    where: { cityAdcode_businessType: { cityAdcode, businessType: DATASET_BUSINESS_TYPE } },
    select: { status: true },
  });

  let status: DatasetStatus;
  if (opts?.forceStatus) {
    status = opts.forceStatus;
  } else if (opts?.force) {
    status = derivedStatus;
  } else if (existing?.status === "collecting" || existing?.status === "failed") {
    status = existing.status as DatasetStatus;
  } else {
    status = derivedStatus;
  }

  await prisma.cityDataset.upsert({
    where: { cityAdcode_businessType: { cityAdcode, businessType: DATASET_BUSINESS_TYPE } },
    update: {
      status,
      recordCount: stats.recordCount,
      candidatesCount: stats.candidatesCount,
      categoryCounts: stats.categoryCounts,
      sourceSummary: stats.sourceSummary,
      missingCategories: stats.missingCategories,
      completeness: stats.completeness,
      lastCollectedAt: stats.lastCollectedAt,
    },
    create: {
      cityAdcode,
      businessType: DATASET_BUSINESS_TYPE,
      status,
      recordCount: stats.recordCount,
      candidatesCount: stats.candidatesCount,
      categoryCounts: stats.categoryCounts,
      sourceSummary: stats.sourceSummary,
      missingCategories: stats.missingCategories,
      completeness: stats.completeness,
      lastCollectedAt: stats.lastCollectedAt,
    },
  });

  return { cityAdcode, businessType: DATASET_BUSINESS_TYPE, status, ...stats, lastCollectedAt: stats.lastCollectedAt?.toISOString() ?? null };
}

export async function getDataset(cityAdcode: string): Promise<DatasetStats | null> {
  const row = await prisma.cityDataset.findUnique({
    where: { cityAdcode_businessType: { cityAdcode, businessType: DATASET_BUSINESS_TYPE } },
  });
  if (!row) return null;
  return {
    cityAdcode: row.cityAdcode,
    businessType: row.businessType,
    datasetVersion: row.datasetVersion,
    status: row.status as DatasetStatus,
    recordCount: row.recordCount,
    candidatesCount: row.candidatesCount,
    categoryCounts: (row.categoryCounts ?? {}) as Record<string, number>,
    sourceSummary: (row.sourceSummary ?? {}) as Record<string, number>,
    missingCategories: (row.missingCategories ?? []) as string[],
    // 未知类别仅由实时统计返回（快照表无此列）；读取快照时为空，展示可调 refresh
    unknownCategories: [],
    completeness: row.completeness,
    lastCollectedAt: row.lastCollectedAt?.toISOString() ?? null,
  };
}

export interface CityDatasetRow {
  cityAdcode: string;
  cityName: string;
  provinceName: string | null;
  status: DatasetStatus;
  recordCount: number;
  completeness: number;
  lastCollectedAt: string | null;
  qualityLevel: string | null;
  qualityUpdatedAt: string | null;
}

/** 全国可选城市（389 地级市 + 4 直辖市）及各自数据集现状，供全国概览。 */
export async function listAllCityDatasets(): Promise<CityDatasetRow[]> {
  const cities = await prisma.administrativeRegion.findMany({
    where: {
      enabled: true,
      OR: [
        { level: "city", NOT: { parentAdcode: { in: [...MUNICIPALITY_ADCODES] } } },
        { adcode: { in: [...MUNICIPALITY_ADCODES] } },
      ],
    },
    select: { adcode: true, name: true, parentAdcode: true },
  });

  const [datasets, snapshots] = await Promise.all([
    prisma.cityDataset.findMany({
      where: { businessType: DATASET_BUSINESS_TYPE },
      select: { cityAdcode: true, status: true, recordCount: true, completeness: true, lastCollectedAt: true },
    }),
    prisma.cityDataSnapshot.findMany({ orderBy: { createdAt: "desc" }, select: { cityAdcode: true, quality: true, createdAt: true } }),
  ]);
  const qualityMap = new Map<string, { level: string | null; at: string }>();
  for (const s of snapshots) {
    if (qualityMap.has(s.cityAdcode)) continue;
    const q = (s.quality ?? {}) as { level?: string };
    qualityMap.set(s.cityAdcode, { level: q.level ?? null, at: s.createdAt.toISOString() });
  }
  const dsMap = new Map(datasets.map((d) => [d.cityAdcode, d]));

  const provinceCodes = new Set(cities.map((c) => c.parentAdcode).filter((x): x is string => Boolean(x)));
  const provinceRows = provinceCodes.size
    ? await prisma.administrativeRegion.findMany({ where: { adcode: { in: [...provinceCodes] } }, select: { adcode: true, name: true } })
    : [];
  const provinceName = new Map(provinceRows.map((p) => [p.adcode, p.name]));

  return cities
    // 港澳台（71/81/82）不进入"可分析城市"清单：它们可以浏览区划/边界，但不参与数据集统计
    .filter((c) => !isLimitedAdcode(c.adcode))
    .map((c) => {
    const ds = dsMap.get(c.adcode);
    const isMunicipality = MUNICIPALITY_ADCODES.includes(c.adcode as (typeof MUNICIPALITY_ADCODES)[number]);
    return {
      cityAdcode: c.adcode,
      cityName: c.name,
      provinceName: isMunicipality ? c.name : (c.parentAdcode ? (provinceName.get(c.parentAdcode) ?? null) : null),
      status: (ds?.status as DatasetStatus) ?? "not_started",
      recordCount: ds?.recordCount ?? 0,
      completeness: ds?.completeness ?? 0,
      lastCollectedAt: ds?.lastCollectedAt?.toISOString() ?? null,
      qualityLevel: qualityMap.get(c.adcode)?.level ?? null,
      qualityUpdatedAt: qualityMap.get(c.adcode)?.at ?? null,
    };
  });
}

export { EXPECTED_CATEGORIES };
