import { haversineM } from "@/services/scoring";
import { nearbyAnalysis } from "@/services/spatial-analysis";
import { CATEGORY_MAP } from "@/config/poi-categories";

/**
 * 六维评分引擎（six_dim_v2）——全部为确定性计算，AI 不参与打分。
 *
 * 设计原则：
 * 1. 每个维度由可解释的原始指标经固定标准化函数映射到 0~100；
 * 2. 缺失数据 → evaluable=false，该维度不计入总分，权重按可评估维度重新归一；
 *    绝不把缺失当满分，也不当零分惩罚；
 * 3. "查询成功但结果为 0" 与 "未取到数据" 严格区分：
 *    前者是有效的 0 值（周边确实没有该类设施），后者必须标记为不可评估；
 * 4. 实时 POI 与库内样本统一按 POI ID 去重，杜绝同站重复计数；
 * 5. 权重强制归一为 100%，每次评分保存权重快照、维度明细与证据引用，可复算复核；
 * 6. 数据完整度 = 可评估权重占比，随分数一并展示。
 */
export const MODEL_VERSION = "six_dim_v2";

export const DIMENSIONS = [
  { key: "demand", label: "潜在需求", defaultWeight: 0.25 },
  { key: "coverage", label: "设施覆盖缺口", defaultWeight: 0.2 },
  { key: "competition", label: "竞争密度", defaultWeight: 0.15 },
  { key: "accessibility", label: "交通可达性", defaultWeight: 0.15 },
  { key: "commercial", label: "商业场景", defaultWeight: 0.15 },
  { key: "feasibility", label: "建设可行性", defaultWeight: 0.1 },
] as const;

export type DimensionKey = (typeof DIMENSIONS)[number]["key"];
export type Weights = Record<DimensionKey, number>;

export const DEFAULT_WEIGHTS: Weights = {
  demand: 0.25, coverage: 0.2, competition: 0.15, accessibility: 0.15, commercial: 0.15, feasibility: 0.1,
};

export interface DimensionResult {
  key: DimensionKey;
  label: string;
  raw: Record<string, number | string | null>;
  normalized: number | null; // 0~100；null=不可评估
  evaluable: boolean;
  evidence: string; // 数据来源与口径（可追溯）
  missingReason?: string;
}

export interface EngineInput {
  candidateId: string;
  /** 周边指标（来自 CandidateMetrics 快照；null=尚未取数） */
  metrics: MetricsSnapshot | null;
  /** 可达性实测（driving 距离/时长；null=未测） */
  access: { anchorName: string; drivingDistanceM: number; drivingDurationS: number }[] | null;
  feasibility: { powerCapacityOk: boolean | null; landLeaseYears: number | null; fireCompliant: boolean | null } | null;
}

export interface MetricsSnapshot {
  /** 各类别 1km 环记录数与主体数 */
  rings1km: Record<string, { records: number; subjects: number }>;
  /** 最近充电站距离（米） */
  nearestChargingM: number | null;
  /** 500m 内充电站数（已按 POI ID 去重） */
  chargingWithin500: number;
  computedAt: string;
  sources: string[];
  /** 本次取数成功的类别 key（旧快照缺省时按 rings1km 键推断） */
  queriedCategories?: string[];
  /** 取数模式：实时高德 / 部分实时 / 库内样本降级 */
  sourceMode?: "amap_webservice" | "partial_amap" | "db_sample_fallback";
  /** 去重后的充电站距离明细（含来源标记） */
  chargingDistancesById?: Array<{ id: string; distanceM: number; source: "live" | "db" }>;
}

/** 标准化函数族（全部单调、有界、可解释） */
const norm = {
  /** 线性饱和：value 在 [0, cap] 线性映射 0~100，超过 cap 封顶 */
  linearCap: (v: number, cap: number) => Math.min(100, Math.max(0, (v / cap) * 100)),
  /** 竞争反向：500m 内每站扣 20 分 */
  competitionPenalty: (count: number) => Math.max(0, 100 - count * 20),
  /** 可达性：10 分钟满分基准，按时长线性衰减，30 分钟归零 */
  durationDecay: (seconds: number) => Math.max(0, Math.min(100, 100 - ((seconds - 600) / 1200) * 100)),
};

/** 权重归一化：保证有效权重之和严格等于 1（100%）。 */
export function normalizeWeights(input?: Partial<Weights> | null): Weights {
  const merged = { ...DEFAULT_WEIGHTS };
  if (input) {
    for (const d of DIMENSIONS) {
      const v = input[d.key];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) merged[d.key] = v;
    }
  }
  const sum = DIMENSIONS.reduce((s, d) => s + merged[d.key], 0);
  if (sum <= 0) throw new Error("权重之和必须大于0");
  const out = {} as Weights;
  for (const d of DIMENSIONS) out[d.key] = merged[d.key] / sum;
  return out;
}

export function computeDimensions(input: EngineInput): DimensionResult[] {
  const m = input.metrics;
  const results: DimensionResult[] = [];

  // 取数成功但值为 0 ≠ 未取到数据：用 queriedCategories 判定
  const queried = new Set<string>(m?.queriedCategories ?? (m ? Object.keys(m.rings1km ?? {}) : []));
  const hasChargingData = Boolean(
    m && ((m.chargingDistancesById?.length ?? 0) > 0 || m.nearestChargingM !== null),
  );
  const demandQueried = queried.has("residential") || queried.has("office");
  const commercialQueried = queried.has("mall") || queried.has("consumption");

  // 1. 潜在需求：住宅+写字楼主体数（1km），线性饱和 cap=40 主体
  if (m && demandQueried) {
    const residential = m.rings1km["residential"]?.subjects ?? 0;
    const office = m.rings1km["office"]?.subjects ?? 0;
    const raw = residential + office;
    results.push({
      key: "demand", label: "潜在需求",
      raw: { residentialSubjects1km: residential, officeSubjects1km: office, threshold: 40 },
      normalized: Math.round(norm.linearCap(raw, 40) * 10) / 10,
      evaluable: true,
      evidence: `周边真实取数（place/around 1km 环，主体=同名合并）：住宅 ${residential} + 写字楼 ${office}；饱和阈值40主体；取数时间 ${m.computedAt}`,
    });
  } else {
    results.push({
      key: "demand", label: "潜在需求", raw: {}, normalized: null, evaluable: false, evidence: "无周边指标快照",
      missingReason: m ? "住宅/写字楼类别未成功取数" : "尚未执行周边取数（需 Web 服务 Key）",
    });
  }

  // 2. 覆盖缺口：最近充电站距离，越远缺口越大（机会），2km 封顶
  if (m && hasChargingData && m.nearestChargingM !== null) {
    results.push({
      key: "coverage", label: "设施覆盖缺口",
      raw: { nearestChargingM: m.nearestChargingM, cap: 2000 },
      normalized: Math.round(norm.linearCap(m.nearestChargingM, 2000) * 10) / 10,
      evaluable: true,
      evidence: `最近充电站直线距离 ${m.nearestChargingM}m（实时取数与库内样本按 POI ID 去重后合并），2km 封顶；样本口径为缺口下限`,
    });
  } else {
    results.push({
      key: "coverage", label: "设施覆盖缺口", raw: {}, normalized: null, evaluable: false, evidence: "无充电设施距离数据",
      missingReason: m ? "周边无充电站记录且库内无样本" : "尚未取数",
    });
  }

  // 3. 竞争密度：500m 内充电站数反向（已去重）
  if (m && hasChargingData) {
    results.push({
      key: "competition", label: "竞争密度",
      raw: { chargingWithin500: m.chargingWithin500, penaltyPerStation: 20 },
      normalized: norm.competitionPenalty(m.chargingWithin500),
      evaluable: true,
      evidence: `500m 内充电站 ${m.chargingWithin500} 站（实时+库内按 POI ID 去重），每站扣20分；未含功率/价格维度`,
    });
  } else {
    results.push({
      key: "competition", label: "竞争密度", raw: {}, normalized: null, evaluable: false, evidence: "无竞品数据",
      missingReason: m ? "无充电站样本" : "尚未取数",
    });
  }

  // 4. 交通可达性：锚点驾车时长均值衰减；无实测则不可评估（不用直线距离冒充）
  if (input.access && input.access.length > 0) {
    const avgS = input.access.reduce((s, a) => s + a.drivingDurationS, 0) / input.access.length;
    results.push({
      key: "accessibility", label: "交通可达性",
      raw: { avgDrivingSeconds: Math.round(avgS), anchors: input.access.length },
      normalized: Math.round(norm.durationDecay(avgS) * 10) / 10,
      evaluable: true,
      evidence: `${input.access.length} 个需求锚点驾车实测均值 ${Math.round(avgS)}s（速度优先策略）：${input.access.map((a) => a.anchorName).join("、")}；10分钟内满分、30分钟归零`,
    });
  } else {
    results.push({
      key: "accessibility", label: "交通可达性", raw: {}, normalized: null, evaluable: false, evidence: "无驾车实测",
      missingReason: "需执行道路可达性分析（Web 服务 Key 或前端插件通路回传）",
    });
  }

  // 5. 商业场景：商场+消费场景主体数（1km），cap=25
  if (m && commercialQueried) {
    const mall = m.rings1km["mall"]?.subjects ?? 0;
    const consumption = m.rings1km["consumption"]?.subjects ?? 0;
    const raw = mall * 3 + consumption; // 商场权重×3（驻留强度示意，系数为演示口径）
    results.push({
      key: "commercial", label: "商业场景",
      raw: { mallSubjects1km: mall, consumptionSubjects1km: consumption, threshold: 25 },
      normalized: Math.round(norm.linearCap(raw, 25) * 10) / 10,
      evaluable: true,
      evidence: `商场 ${mall}×3 + 消费场景 ${consumption}（1km 主体数；系数3为演示口径未经业务验证），饱和阈值25`,
    });
  } else {
    results.push({
      key: "commercial", label: "商业场景", raw: {}, normalized: null, evaluable: false, evidence: "无商业设施数据",
      missingReason: m ? "商业类别未成功取数" : "尚未取数",
    });
  }

  // 6. 建设可行性：台账回填才可评估；任一硬约束不满足直接 0 分并标记
  const f = input.feasibility;
  if (f && f.powerCapacityOk !== null && f.landLeaseYears !== null && f.fireCompliant !== null) {
    const hardFail = !f.powerCapacityOk || !f.fireCompliant || f.landLeaseYears < 5;
    const leaseScore = norm.linearCap(f.landLeaseYears, 10);
    const score = hardFail ? 0 : Math.round(leaseScore * 10) / 10;
    results.push({
      key: "feasibility", label: "建设可行性",
      raw: { powerOk: f.powerCapacityOk ? 1 : 0, leaseYears: f.landLeaseYears, fireOk: f.fireCompliant ? 1 : 0 },
      normalized: score,
      evaluable: true,
      evidence: `台账：电力${f.powerCapacityOk ? "满足" : "不满足"}、租期${f.landLeaseYears}年（10年满分）、消防${f.fireCompliant ? "合规" : "不合规"}；任一硬约束不满足记0分`,
    });
  } else {
    results.push({
      key: "feasibility", label: "建设可行性", raw: {}, normalized: null, evaluable: false, evidence: "台账未回填完整",
      missingReason: "电力/租期/消防需踏勘回填，未回填不默认满分",
    });
  }

  return results;
}

export interface EngineOutput {
  dimensions: DimensionResult[];
  total: number;
  evaluableWeight: number;
  /** 实际生效的归一化权重（和恒为 1） */
  weights: Weights;
  /** 输入权重是否被归一化调整 */
  weightsNormalized: boolean;
  modelVersion: string;
}

/** 综合评分 = Σ(可评估维度标准化分×权重) / Σ(可评估维度权重)，权重先归一为 100% */
export function scoreWithWeights(dimensions: DimensionResult[], weights: Weights): EngineOutput {
  const normalized = normalizeWeights(weights);
  const rawSum = Object.values(weights).reduce((s, w) => s + (Number.isFinite(w) && w > 0 ? w : 0), 0);
  const weightsNormalized = Math.abs(rawSum - 1) > 1e-6;

  let acc = 0;
  let wsum = 0;
  for (const d of dimensions) {
    const w = normalized[d.key];
    if (d.evaluable && d.normalized !== null && w > 0) {
      acc += d.normalized * w;
      wsum += w;
    }
  }
  const total = wsum > 0 ? Math.round((acc / wsum) * 10) / 10 : 0;
  return {
    dimensions,
    total,
    evaluableWeight: Math.round((wsum / 1) * 1000) / 1000,
    weights: normalized,
    weightsNormalized,
    modelVersion: MODEL_VERSION,
  };
}

/**
 * 从周边分析结果构建指标快照（确定性转换）。
 * 实时 POI 与库内样本按 POI ID 统一去重：实时优先，库内仅补充实时未返回的记录，
 * 避免同一充电站被同时计入两条通路导致竞争密度翻倍。
 */
export function buildMetricsSnapshot(
  nearby: Awaited<ReturnType<typeof nearbyAnalysis>>,
  库内Charging: Array<{ id?: string; lng: number; lat: number }>,
): MetricsSnapshot {
  const rings1km: MetricsSnapshot["rings1km"] = {};
  const queriedKeys: string[] = [];
  for (const cat of nearby.byCategory) {
    // 未取到的类别绝不写入 rings1km，否则会被误判为"查询成功且为0"而给出未评估的高分
    if (cat.queried === false) continue;
    queriedKeys.push(cat.key);
    const ring = cat.rings.find((r) => r.radiusM === 1000) ?? cat.rings[cat.rings.length - 1];
    if (ring) rings1km[cat.key] = { records: ring.records, subjects: ring.subjects };
  }

  const chargingCat = nearby.byCategory.find((c) => c.key === "charging_station");
  const byId = new Map<string, { distanceM: number; source: "live" | "db" }>();
  for (const p of chargingCat?.pois ?? []) {
    byId.set(p.id, { distanceM: p.distanceM, source: "live" });
  }
  for (const p of 库内Charging) {
    const id = p.id ?? `db:${p.lng.toFixed(6)},${p.lat.toFixed(6)}`;
    if (byId.has(id)) continue; // 实时已覆盖，跳过避免重复计数
    byId.set(id, {
      distanceM: Math.round(haversineM(nearby.center.lng, nearby.center.lat, p.lng, p.lat)),
      source: "db",
    });
  }
  const distancesById = [...byId.entries()].map(([id, v]) => ({ id, distanceM: v.distanceM, source: v.source }));
  const distances = distancesById.map((d) => d.distanceM);

  const sourceMode = nearby.sourceMode ?? "amap_webservice";

  return {
    rings1km,
    nearestChargingM: distances.length ? Math.min(...distances) : null,
    chargingWithin500: distances.filter((d) => d <= 500).length,
    computedAt: new Date().toISOString(),
    sources: [
      sourceMode === "amap_webservice" ? "amap_place_around" : sourceMode === "partial_amap" ? "amap_place_around_partial" : "db_sample_fallback",
      "db_poi_sample_deduped",
      ...Array.from(CATEGORY_MAP.keys()),
    ],
    queriedCategories: queriedKeys,
    sourceMode,
    chargingDistancesById: distancesById,
  };
}
