/**
 * 充电设施空间竞争分析（V2.4）。
 *
 * 严格口径：这是**空间分布**分析，不含枪数/功率/可用率/价格/运营状态，
 * 因此不能等同于真实竞争强度或市场份额；输出必须携带这些限制。
 */
import { PointIndex, haversineM } from "./geo";
import { buildMeta } from "./config";
import type { AnalysisMeta, CompetitionRadiusStats, CompetitionResult, Facility, LngLat } from "./types";

export interface CompetitionInput {
  target: LngLat;
  facilities: Facility[];
  radii: number[];
  dataCompleteness: number;
  dataComplete: boolean;
}

export function analyzeCompetition(input: CompetitionInput): CompetitionResult {
  const { target, facilities, radii } = input;
  const index = new PointIndex(facilities, 500, target.lat);
  const maxR = Math.max(...radii);

  const radiusStats: CompetitionRadiusStats[] = radii.map((r) => {
    const hits = index.withinRadius(target, r);
    const areaKm2 = (Math.PI * r * r) / 1e6;
    return {
      radiusM: r,
      facilityCount: hits.length,
      densityPerKm2: areaKm2 > 0 ? Number((hits.length / areaKm2).toFixed(3)) : 0,
      nearestM: hits[0] ? Math.round(hits[0].distanceM) : null,
    };
  });

  const near = index.withinRadius(target, maxR).slice(0, 5);

  // 重叠程度：在以 target 为中心、maxR 为半径的方形范围内做 250m 采样，
  // 统计"被 ≥2 个设施覆盖"的采样点占"被覆盖采样点"的比例（采样近似）。
  const sampleCellM = Math.max(100, Math.round(maxR / 6));
  const dLat = sampleCellM / 111320;
  const dLng = sampleCellM / (111320 * Math.max(0.05, Math.cos((target.lat * Math.PI) / 180)));
  const half = Math.ceil(maxR / sampleCellM);
  let covered = 0;
  let overlap = 0;
  for (let dy = -half; dy <= half; dy += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      const p = { lng: target.lng + dx * dLng, lat: target.lat + dy * dLat };
      if (haversineM(target, p) > maxR) continue;
      const n = index.withinRadius(p, maxR).length;
      if (n >= 1) covered += 1;
      if (n >= 2) overlap += 1;
    }
  }

  const meta: AnalysisMeta = buildMeta({
    dataCompleteness: input.dataCompleteness,
    dataComplete: input.dataComplete,
    caliber:
      "以目标点为圆心统计各半径内的充电站数量（球面直线距离），密度=数量/圆面积；" +
      `重叠比例为 ${sampleCellM}m 采样点中被 ≥2 站覆盖的占比（采样近似）`,
    limitations: [
      "只反映空间分布，不代表真实服务能力：无枪数、功率、可用率、价格、运营状态",
      "不考虑道路可达性、出入口、停车限制与排队",
      "设施数据来自库内已采集样本，缺失站点会让竞争强度被低估",
    ],
  });

  return {
    target,
    radii: radiusStats,
    nearestFacilities: near.map((h) => ({ id: h.item.id ?? null, name: h.item.name ?? null, distanceM: Math.round(h.distanceM) })),
    overlapRatio: covered > 0 ? Number((overlap / covered).toFixed(4)) : 0,
    meta,
  };
}
