/** 共享业务类型（与 Prisma 模型和 API 契约对应） */

export interface PoiDto {
  id: string;
  name: string;
  category: string;
  lng: number;
  lat: number;
  adcode: string | null;
  cityKey?: string | null;
  source: string;
  address?: string | null;
}

export interface CandidateDto {
  id: string;
  name: string;
  /** 展示名：同位置重复候选会保留最新的；同名不同点位追加坐标后缀 */
  displayName?: string | null;
  lng: number;
  lat: number;
  cityKey?: string;
  adcode?: string | null;
  address?: string | null;
  status: string;
  note: string | null;
  createdAt: string;
  /** 最近一次六维评分（V2.2：列表直接展示评估状态） */
  latestScore?: { total: number; rank: number | null; model: string; createdAt: string } | null;
  /** 数据完整度（实际采集项/应有项，0~1） */
  dataCompleteness?: number | null;
  metricsComputedAt?: string | null;
}

export interface ScoreMetrics {
  within500: number;
  nearestM: number | null;
  compScore: number;
  distScore: number;
  distances: Array<{ id: string; name: string; distanceM: number }>;
}

export interface ScoreDto {
  id: string;
  candidateId: string;
  caliber: string;
  weights: Record<string, number>;
  metrics: ScoreMetrics;
  total: number;
  createdAt: string;
}

export interface SupplySnapshotDto {
  id: string;
  areaName: string;
  centerLng: number;
  centerLat: number;
  radiusM: number;
  categoryCounts: Record<string, number>;
  subjectCounts: Record<string, number> | null;
  note: string | null;
  collectedAt: string;
}

/** 模型配置对外视图：永不包含密钥明文或密文 */
export interface ModelConfigDto {
  id: string;
  displayName: string;
  modelName: string;
  modelId: string;
  baseUrl: string;
  protocol: string;
  apiKeyHint: string;
  enabled: boolean;
  timeoutMs: number;
  maxTokens: number;
  toolCalling: boolean;
  toolCallingSupported: "supported" | "unsupported" | "unknown";
  toolCallingCheckedAt: string | null;
  capabilities: unknown;
  lastProbeAt: string | null;
  temperature: number;
  contextWindow: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportDto {
  id: string;
  title: string;
  candidateId: string | null;
  content: Record<string, unknown>;
  status: string;
  createdAt: string;
}

export interface DashboardSummary {
  poiCount: number;
  chargingStations: number;
  candidateCount: number;
  scoredCount: number;
  supplySnapshots: number;
  modelConfigured: boolean;
  webserviceConfigured: boolean;
  jsapiConfigured: boolean;
  latestSnapshot: SupplySnapshotDto | null;
}
