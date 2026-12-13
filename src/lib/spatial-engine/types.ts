/**
 * 空间智能分析引擎 —— 公共类型（V2.4）。
 *
 * 约定：
 * - 坐标系默认 **GCJ02**（与高德/库内数据一致），只接受显式声明的 WGS84/BD09 输入；
 * - 所有距离单位为米，面积为平方米；
 * - 所有"需求"字段一律命名 demandProxy（代理指标），禁止当作真实充电需求。
 */

export type CoordinateSystem = "GCJ02" | "WGS84" | "BD09";

export interface LngLat {
  lng: number;
  lat: number;
}

export interface BBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export interface AnalysisPoint extends LngLat {
  id?: string;
  category?: string;
  name?: string;
}

export interface GridCell extends LngLat {
  row: number;
  col: number;
  cellM: number;
  areaM2: number;
}

export interface GridSpec {
  rows: number;
  cols: number;
  cellM: number;
  bbox: BBox;
  /** 边界来自真实行政区划 boundary 还是按中心估算 */
  scopeSource: "boundary" | "estimated";
  cells: GridCell[];
}

/** 统一的分析口径与限制说明：所有结果必须携带，前端/导出原样展示。 */
export interface AnalysisMeta {
  algorithmVersion: string;
  coordinateSystem: CoordinateSystem;
  caliber: string;
  limitations: string[];
  /** 数据是否完整到可以下结论 */
  dataComplete: boolean;
  /** 数据完整度 0~1（来自城市数据集统计，缺失数据不按 0 计） */
  dataCompleteness: number;
}

export interface Facility extends AnalysisPoint {
  category: "charging_station" | string;
}

export interface RadiusCoverage {
  radiusM: number;
  totalCells: number;
  coveredCells: number;
  uncoveredCells: number;
  /** 被 ≥2 个设施同时覆盖的格网数（重叠） */
  overlapCells: number;
  coverageRatio: number;
  overlapRatio: number;
  coveredAreaM2: number;
  overlapAreaM2: number;
  /** 该半径下每个设施覆盖的格网数（仅统计 >0 的设施） */
  facilityCoverage: Array<{ id: string | null; name: string | null; cells: number }>;
}

export interface CoverageResult {
  grid: { rows: number; cols: number; cellM: number; scopeSource: GridSpec["scopeSource"] };
  radii: RadiusCoverage[];
  facilityCount: number;
  meta: AnalysisMeta;
}

export interface DensityCell extends GridCell {
  counts: Record<string, number>;
  totalCount: number;
  /** 加权需求代理指数（未归一，单位由权重决定） */
  demandProxy: number;
  /** 0~100 的归一化展示值（按本次分析最大值归一） */
  demandIndex: number;
}

export interface DensityResult {
  grid: { rows: number; cols: number; cellM: number; scopeSource: GridSpec["scopeSource"] };
  cells: DensityCell[];
  categoryTotals: Record<string, number>;
  hotspots: DensityCell[];
  maxDemandProxy: number;
  meta: AnalysisMeta;
}

export interface CompetitionRadiusStats {
  radiusM: number;
  facilityCount: number;
  /** 设施密度：个 / km²（按半径圆面积折算） */
  densityPerKm2: number;
  nearestM: number | null;
}

export interface CompetitionResult {
  target: LngLat;
  radii: CompetitionRadiusStats[];
  nearestFacilities: Array<{ id: string | null; name: string | null; distanceM: number }>;
  /** 目标点周边"覆盖重叠"程度：被 ≥2 设施覆盖的采样点比例（0~1） */
  overlapRatio: number;
  meta: AnalysisMeta;
}

export type BlindspotGrade = "high" | "medium" | "low" | "insufficient";

export interface BlindspotCell extends DensityCell {
  nearestFacilityM: number | null;
  grade: BlindspotGrade;
  /** 分级依据（人可读） */
  reasons: string[];
}

export interface BlindspotResult {
  radiusM: number;
  grid: { rows: number; cols: number; cellM: number; scopeSource: GridSpec["scopeSource"] };
  summary: Record<BlindspotGrade, number> & { total: number; blind: number };
  blindspots: BlindspotCell[];
  config: {
    minCompleteness: number;
    highPercentile: number;
    mediumPercentile: number;
  };
  meta: AnalysisMeta;
}

export interface OpportunityMetrics {
  demandProxy: number;
  demandScore: number;
  supplyGapScore: number;
  competitionPressure: number;
  competitionScore: number;
  completenessScore: number;
  nearestFacilityM: number | null;
  facilityWithinRadius: number;
}

export interface OpportunityArea {
  row: number;
  col: number;
  centerLng: number;
  centerLat: number;
  cellM: number;
  score: number;
  grade: "A" | "B" | "C";
  confidence: "high" | "medium" | "low";
  evaluable: boolean;
  metrics: OpportunityMetrics;
  reasons: string[];
  risks: string[];
}

export interface OpportunityResult {
  radiusM: number;
  grid: { rows: number; cols: number; cellM: number; scopeSource: GridSpec["scopeSource"] };
  areas: OpportunityArea[];
  notEvaluable: Array<{ row: number; col: number; centerLng: number; centerLat: number; reason: string }>;
  weights: OpportunityWeights;
  formula: string;
  meta: AnalysisMeta;
}

export interface OpportunityWeights {
  demand: number;
  supplyGap: number;
  competition: number;
  completeness: number;
}
