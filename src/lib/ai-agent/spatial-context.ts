/**
 * 空间智能工作台共享类型（阶段二）。
 *
 * 这些字段全部来自真实数据库记录：
 * - POI / 候选 / 空间分析结果 / 证据 / 假设关系 / 策略调整；
 * - 不包含任何前端推导的“投资回报”或伪造坐标。
 */

export interface SpatialMapPoint {
  id: string;
  name: string;
  lng: number;
  lat: number;
  source: string;
  category: string;
}

export interface SpatialCandidateDto {
  id: string;
  rank: number;
  name: string;
  centerLng: number;
  centerLat: number;
  cellM: number;
  score: number;
  grade: string;
  confidence: string;
  districtName: string | null;
  lifecycle: string | null;
  candidateKey: string | null;
  metrics: Record<string, unknown>;
  coverage: Record<string, unknown> | null;
  competition: Record<string, unknown> | null;
  strengths: string[];
  risks: string[];
  evidenceIds: string[];
}

export interface SpatialAnalysisArea {
  key: string;
  centerLng: number;
  centerLat: number;
  cellM: number;
  score: number;
  grade: string;
  confidence: string;
  metrics: Record<string, number | string | null>;
  reasons: string[];
  risks: string[];
}

export interface SpatialBlindspotCell {
  lng: number;
  lat: number;
  cellM: number;
  grade: string;
  reasons: string[];
  totalCount: number;
  demandIndex: number;
}

export interface SpatialDensityHotspot {
  lng: number;
  lat: number;
  cellM: number;
  totalCount: number;
  demandIndex: number;
  demandProxy: number;
  counts: Record<string, number>;
}

export interface SpatialCoverageRadius {
  radiusM: number;
  totalCells: number;
  coveredCells: number;
  uncoveredCells: number;
  coverageRatio: number;
  overlapRatio: number;
  coveredAreaM2: number;
}

export interface SpatialCompetitionRadius {
  radiusM: number;
  nearestM: number | null;
  densityPerKm2: number;
  facilityCount: number;
}

export interface SpatialAnalysisBase {
  resultId: string;
  evidenceId: string | null;
  algorithmVersion: string;
  dataFingerprint: string;
  completeness: number;
  generatedAt: string;
  dataComplete: boolean;
  limitations: string[];
}

export interface SpatialOpportunityAnalysis extends SpatialAnalysisBase {
  areas: SpatialAnalysisArea[];
  totalAreas: number;
  notEvaluableCount: number;
  formula: string | null;
}

export interface SpatialBlindspotAnalysis extends SpatialAnalysisBase {
  cells: SpatialBlindspotCell[];
  /** 分析汇总的格网总数（可能大于实际返回的单元数） */
  totalCells: number;
  /** 数据库/接口实际返回的单元数 */
  storedCells: number;
  truncated: boolean;
  summary: Record<string, number>;
}

export interface SpatialCoverageAnalysis extends SpatialAnalysisBase {
  radii: SpatialCoverageRadius[];
  facilityCount: number;
  totalCells: number;
  target: { lng: number; lat: number } | null;
}

export interface SpatialCompetitionAnalysis extends SpatialAnalysisBase {
  radii: SpatialCompetitionRadius[];
  target: { lng: number; lat: number } | null;
}

export interface SpatialDensityAnalysis extends SpatialAnalysisBase {
  hotspots: SpatialDensityHotspot[];
  totalCells: number;
  maxDemandProxy: number;
}

export interface SpatialAnalysisBundle {
  opportunity: SpatialOpportunityAnalysis | null;
  blindspots: SpatialBlindspotAnalysis | null;
  coverage: SpatialCoverageAnalysis | null;
  competition: SpatialCompetitionAnalysis | null;
  density: SpatialDensityAnalysis | null;
}

export type EvidenceSpatialType = "point" | "area" | "cells" | "candidates" | "city";

export interface EvidenceSpatialRef {
  type: EvidenceSpatialType;
  label: string;
  /** 点/区域中心；cells/candidates/city 可为空 */
  lng: number | null;
  lat: number | null;
  radiusM: number | null;
  candidateIds: string[];
  /** 真实关联路径说明，用于向评委解释“为什么这条证据能定位” */
  basis: string;
}

export interface SpatialEvidenceHypothesisLink {
  hypothesisId: string;
  relationType: string;
  reason: string;
}

export interface SpatialEvidenceAdjustmentLink {
  adjustmentId: string;
  status: string;
  source: string;
  reason: string;
}

export interface SpatialEvidenceTool {
  id: string;
  tool: string;
  status: string;
  resultSummary: string;
  durationMs: number;
  createdAt: string;
}

export interface SpatialEvidenceDto {
  id: string;
  kind: string;
  label: string;
  source: string;
  sourceId: string | null;
  toolCallId: string | null;
  strategyTaskId: string | null;
  algorithmVersion: string | null;
  datasetVersion: string | null;
  dataFingerprint: string | null;
  attributionStatus: string;
  attributionReason: string | null;
  createdAt: string;
  summary: unknown;
  params: unknown;
  tool: SpatialEvidenceTool | null;
  spatial: EvidenceSpatialRef | null;
  candidateIds: string[];
  hypotheses: SpatialEvidenceHypothesisLink[];
  adjustments: SpatialEvidenceAdjustmentLink[];
}

export interface SpatialDatasetInfo {
  cityDatasetVersion: string | null;
  datasetStatus: string | null;
  completeness: number | null;
  lastCollectedAt: string | null;
  sourceSummary: unknown;
  failedCategories: unknown;
  missingCategories: unknown;
  recordCount: number | null;
}

export interface SpatialQualityInfo {
  level: string | null;
  sufficient: boolean | null;
  notes: string[];
  demandPoiCount: number | null;
  demandCategories: Record<string, number> | null;
  occupancy500m: number | null;
  topGridShare: number | null;
  facilityCount: number | null;
  poiTotal: number | null;
  districtsCovered: number | null;
  cacheQueryCenters: number | null;
  updatedAt: string | null;
  duplicateSummary: {
    nearCoordinatePairs: number | null;
    sameNamePairs: number | null;
    policy: string | null;
  } | null;
}

export interface SpatialMeta {
  /** 任务快照里记录的版本；历史任务可能为空 */
  taskDatasetVersion: string | null;
  taskDataFingerprint: string | null;
  /** 当前城市数据集版本（只作对照，不冒充任务快照） */
  cityDatasetVersion: string | null;
  algorithmVersions: string[];
  generatedAt: string | null;
  dataCompleteness: number | null;
}

export interface SpatialContextDto {
  taskId: string;
  investigationId: string | null;
  revision: number;
  cityAdcode: string;
  hasSpatialData: boolean;
  coordinateSystem: string;
  radiusM: number;
  bbox: { minLng: number; minLat: number; maxLng: number; maxLat: number } | null;
  charging: SpatialMapPoint[];
  demand: SpatialMapPoint[];
  counts: { charging: number; demand: number; chargingLoaded: number; demandLoaded: number };
  truncated: boolean;
  quality: SpatialQualityInfo | null;
  dataset: SpatialDatasetInfo | null;
  candidates: SpatialCandidateDto[];
  evidence: SpatialEvidenceDto[];
  analysis: SpatialAnalysisBundle;
  meta: SpatialMeta;
  note: string;
}

export type MapSelection =
  | {
      type: "candidate";
      id: string;
      rank: number;
      name: string;
      lng: number;
      lat: number;
    }
  | {
      type: "charging" | "demand";
      id: string;
      name: string;
      lng: number;
      lat: number;
      category: string;
      source: string;
    }
  | {
      type: "opportunity";
      id: string;
      name: string;
      lng: number;
      lat: number;
      score: number;
      grade: string;
      confidence: string;
    }
  | {
      type: "blindspot";
      id: string;
      name: string;
      lng: number;
      lat: number;
      grade: string;
      reasons: string[];
    }
  | {
      type: "coverage";
      id: string;
      name: string;
      lng: number;
      lat: number;
      radiusM: number;
      coverageRatio: number;
    }
  | {
      type: "evidence";
      id: string;
      name: string;
      lng: number;
      lat: number;
    };
