/** 空间分析引擎配置与算法版本（V2.4）。权重/阈值全部集中在此，便于版本化与解释。 */
import type { AnalysisMeta, OpportunityWeights } from "./types";

export const SPATIAL_ALGORITHM_VERSION = "spatial_v1";

export const DEFAULT_RADII = [500, 800, 1000, 2000, 3000] as const;
export const DEFAULT_GRID_M = 500;
export const DEFAULT_MAX_CELLS = 12000;
export const MAX_RADII_COUNT = 6;

export const DEFAULT_WEIGHTS: OpportunityWeights = {
  demand: 0.35,
  supplyGap: 0.3,
  competition: 0.2,
  completeness: 0.15,
};

export const BLINDSPOT_CONFIG = {
  /** 城市数据完整度低于该值：盲区一律标"数据不足"，不评潜力 */
  minCompleteness: 0.3,
  /** 盲区格网需求代理的分位阈值（0~1） */
  highPercentile: 0.66,
  mediumPercentile: 0.33,
} as const;

export const OPPORTUNITY_CONFIG = {
  minCompleteness: 0.3,
  gradeA: 70,
  gradeB: 50,
  /** 半径内竞品数达到该值视为竞争压力 100% */
  competitionCap: 8,
  maxAreas: 20,
  /** 机会区域要求的最小需求代理值（>0 才可评估） */
  minDemandProxy: 0,
} as const;

/** 权重归一化：非法/缺失回落到默认权重，保证总和为 1 */
export function normalizeWeights(input?: Partial<OpportunityWeights> | null): OpportunityWeights {
  const merged = { ...DEFAULT_WEIGHTS, ...(input ?? {}) };
  const values = [merged.demand, merged.supplyGap, merged.competition, merged.completeness].map((v) =>
    Number.isFinite(v) && v >= 0 ? Number(v) : 0,
  );
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  return {
    demand: values[0]! / sum,
    supplyGap: values[1]! / sum,
    competition: values[2]! / sum,
    completeness: values[3]! / sum,
  };
}

/** 半径归一化：去重、升序、夹在 [100, 10000]，最多 6 档 */
export function normalizeRadii(input?: number[] | null): number[] {
  const raw = (input && input.length > 0 ? input : [...DEFAULT_RADII]).filter((r) => Number.isFinite(r) && r > 0);
  const uniq = [...new Set(raw.map((r) => Math.round(r)))].filter((r) => r >= 100 && r <= 10000).sort((a, b) => a - b);
  const picked = (uniq.length > 0 ? uniq : [...DEFAULT_RADII]).slice(0, MAX_RADII_COUNT);
  return picked.length > 0 ? picked : [...DEFAULT_RADII];
}

/** 网格尺寸归一化：100~2000 m，默认 500 m */
export function normalizeGridM(v?: number | null): number {
  if (!Number.isFinite(v ?? NaN)) return DEFAULT_GRID_M;
  const n = Math.round(Number(v));
  return Math.min(2000, Math.max(100, n));
}

export interface MetaInput {
  dataCompleteness: number;
  dataComplete: boolean;
  caliber: string;
  limitations: string[];
  coordinateSystem?: AnalysisMeta["coordinateSystem"];
}

/** 统一 meta：所有分析结果必须携带口径与限制 */
export function buildMeta(input: MetaInput): AnalysisMeta {
  return {
    algorithmVersion: SPATIAL_ALGORITHM_VERSION,
    coordinateSystem: input.coordinateSystem ?? "GCJ02",
    caliber: input.caliber,
    limitations: input.limitations,
    dataComplete: input.dataComplete,
    dataCompleteness: Math.max(0, Math.min(1, input.dataCompleteness)),
  };
}

export const COMMON_LIMITATIONS = [
  "距离为球面直线距离，不等于驾车/步行可达时间（跨河、快速路会低估）",
  "POI 数量是潜在需求代理指标，不是真实充电需求量（无车辆流量/订单/人口数据）",
  "充电设施数据只反映空间分布，不含枪数、功率、可用率、价格与运营状态",
  "格网面积由格网采样估算，cell 越小越接近真实面积，但不等于圆面积并集",
];
