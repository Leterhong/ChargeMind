import { prisma } from "@/lib/prisma";
import { getDataset } from "@/services/city-dataset";
import { haversineM } from "@/lib/spatial-engine";
import type { DataQualityAssessment, DuplicateAssessment } from "@/lib/ai-agent/types";

/** 需求 POI 类别（与 V2.4 密度权重口径一致；gas_station 只作为替代竞争代理） */
export const DEMAND_CATEGORY_KEYS = [
  "residential",
  "office",
  "mall",
  "transit_hub",
  "consumption",
  "education",
  "sports",
  "parking",
  "gas_station",
] as const;

/**
 * 需求 POI 代表性评估（V2.5 数据质量）。
 *
 * 关键事实：当前需求 POI 来自以站点/候选为中心的周边检索缓存，空间上并不均匀。
 * 该评估**不修改** V2.4 的机会评分，只输出代表性等级与风险说明，供 Agent 降低结论可信度。
 */
export async function assessDataQuality(cityAdcode: string): Promise<DataQualityAssessment> {
  const [facilityRows, demandGroups, dataset, cacheCenters] = await Promise.all([
    prisma.poi.findMany({
      where: { cityKey: cityAdcode, category: "charging_station" },
      select: { lng: true, lat: true },
    }),
    prisma.poi.groupBy({
      by: ["category"],
      where: { cityKey: cityAdcode, category: { in: [...DEMAND_CATEGORY_KEYS] } },
      _count: { _all: true },
    }),
    getDataset(cityAdcode),
    prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(distinct params->>'location') AS n
      FROM "PoiQueryCache"
      WHERE endpoint = '/v3/place/around'
    `.catch(() => [{ n: 0n }]),
  ]);

  const demandCategories: Record<string, number> = {};
  for (const g of demandGroups) demandCategories[g.category] = g._count._all;
  const demandPoiCount = Object.values(demandCategories).reduce((a, b) => a + b, 0);

  const lngs = facilityRows.map((r) => r.lng);
  const lats = facilityRows.map((r) => r.lat);
  const bbox =
    lngs.length > 0
      ? { minLng: Math.min(...lngs), maxLng: Math.max(...lngs), minLat: Math.min(...lats), maxLat: Math.max(...lats) }
      : null;

  // 500m 格网占用率 + 头部集中度
  let occupancy500m = 0;
  let topGridShare = 0;
  if (bbox && demandPoiCount > 0) {
    const cellDeg = 0.0045; // 约 500m
    const demand = await prisma.poi.findMany({
      where: { cityKey: cityAdcode, category: { in: [...DEMAND_CATEGORY_KEYS] } },
      select: { lng: true, lat: true },
    });
    const counts = new Map<string, number>();
    for (const p of demand) {
      const key = `${Math.floor((p.lng - bbox.minLng) / cellDeg)}:${Math.floor((p.lat - bbox.minLat) / cellDeg)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const totalCells = Math.max(1, Math.ceil((bbox.maxLng - bbox.minLng) / cellDeg) * Math.ceil((bbox.maxLat - bbox.minLat) / cellDeg));
    occupancy500m = Math.min(1, counts.size / totalCells);
    const sorted = [...counts.values()].sort((a, b) => b - a);
    const topN = Math.max(1, Math.ceil(sorted.length * 0.05));
    const topSum = sorted.slice(0, topN).reduce((a, b) => a + b, 0);
    topGridShare = demandPoiCount > 0 ? topSum / demandPoiCount : 0;
  }

  const districtsCovered = await prisma.poi
    .findMany({
      where: { cityKey: cityAdcode, category: { in: [...DEMAND_CATEGORY_KEYS] }, adcode: { not: null } },
      select: { adcode: true },
      distinct: ["adcode"],
    })
    .then((rows) => rows.length);

  const level: DataQualityAssessment["level"] =
    occupancy500m >= 0.35 && topGridShare <= 0.6 && districtsCovered >= 3
      ? "high"
      : occupancy500m >= 0.12 && demandPoiCount >= 100
        ? "medium"
        : "low";

  const facilityCount = facilityRows.length;
  // 数据是否"足以做分析"与"代表性是否高"分开判断：
  // 深圳有 4972 站/2037 需求 POI，但需求 POI 空间偏置（代表性 low），仍可分析，只是结论必须降级；
  // 成都 0 站/0 POI，才是真正的"数据不足，拒绝推荐"。
  const sufficient =
    facilityCount >= 30 && demandPoiCount >= 100 && (dataset?.completeness ?? 0) >= 0.5;

  const notes: string[] = [];
  notes.push(
    `需求 POI 来自周边检索缓存（${Number(cacheCenters[0]?.n ?? 0)} 个不同检索中心），空间分布不均匀，不能代表全城真实需求。`,
  );
  if (occupancy500m < 0.12) notes.push(`500m 格网占用率仅 ${(occupancy500m * 100).toFixed(1)}%，大量区域没有需求样本。`);
  if (topGridShare > 0.6) notes.push(`前 5% 有样本格网集中了 ${(topGridShare * 100).toFixed(0)}% 的需求 POI，存在明显空间偏置。`);
  notes.push("完整度是类别覆盖口径，不是空间覆盖率；机会评分不能解释为投资回报。");

  return {
    cityAdcode,
    facilityCount,
    poiTotal: dataset?.recordCount ?? facilityCount + demandPoiCount,
    demandPoiCount,
    demandCategories,
    occupancy500m,
    topGridShare,
    districtsCovered,
    cacheQueryCenters: Number(cacheCenters[0]?.n ?? 0),
    level,
    sufficient,
    notes,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 重复充电设施识别（只标记，不删除）。
 * - exact_duplicate：同名 + 坐标 5 位小数相同
 * - near_coordinate：不同 poiId 且距离 <30m
 * - same_name_diff_coord：同名且 30m~1km（可能是同场站多入口/分站）
 */
export async function detectDuplicateFacilities(cityAdcode: string): Promise<DuplicateAssessment> {
  const pois = await prisma.poi.findMany({
    where: { cityKey: cityAdcode, category: "charging_station" },
    select: { id: true, name: true, lng: true, lat: true },
    take: 8000,
  });

  const groups: DuplicateAssessment["groups"] = [];
  let nearCount = 0;
  let sameNameCount = 0;

  const exact = new Map<string, Array<{ id: string; name: string }>>();
  for (const p of pois) {
    const key = `${p.name}|${p.lng.toFixed(5)}|${p.lat.toFixed(5)}`;
    const arr = exact.get(key) ?? [];
    arr.push({ id: p.id, name: p.name });
    exact.set(key, arr);
  }
  for (const arr of exact.values()) {
    if (arr.length > 1) {
      groups.push({ type: "exact_duplicate", ids: arr.map((x) => x.id), names: [arr[0]!.name], distanceM: 0 });
    }
  }

  // 0.0005° (~55m) 桶内找 <30m 的对，避免 O(n²) 全量比较
  const buckets = new Map<string, Array<{ id: string; name: string; lng: number; lat: number }>>();
  for (const p of pois) {
    const key = `${Math.floor(p.lng / 0.0005)}:${Math.floor(p.lat / 0.0005)}`;
    const arr = buckets.get(key) ?? [];
    arr.push(p);
    buckets.set(key, arr);
  }
  const seen = new Set<string>();
  for (const p of pois) {
    const bx = Math.floor(p.lng / 0.0005);
    const by = Math.floor(p.lat / 0.0005);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (const q of buckets.get(`${bx + dx}:${by + dy}`) ?? []) {
          if (q.id <= p.id) continue;
          const d = haversineM({ lng: p.lng, lat: p.lat }, { lng: q.lng, lat: q.lat });
          const pairKey = `${p.id}|${q.id}`;
          if (seen.has(pairKey)) continue;
          if (d < 30) {
            seen.add(pairKey);
            nearCount += 1;
            if (groups.length < 20) groups.push({ type: "near_coordinate", ids: [p.id, q.id], names: [p.name, q.name], distanceM: Math.round(d) });
          } else if (p.name === q.name && d <= 1000) {
            seen.add(pairKey);
            sameNameCount += 1;
            if (groups.length < 20) groups.push({ type: "same_name_diff_coord", ids: [p.id, q.id], names: [p.name], distanceM: Math.round(d) });
          }
        }
      }
    }
  }

  return {
    nearCoordinatePairs: nearCount,
    sameNamePairs: sameNameCount,
    groups,
    policy: "仅标记，不删除；同名不同坐标可能是同场站多入口或分站，需人工/实地复核。统计口径可按 poiId 去重，不改变原始记录。",
  };
}
